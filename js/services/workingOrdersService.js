import { auth, db } from '../core/firebase.js';
import { store } from '../core/store.js';
import { collection, documentId, getCountFromServer, limit, orderBy, query, where } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';
import { createCollectionTimeoutError } from '../core/firestoreDiagnostics.js';
import { readServerSnapshot } from '../core/firestoreServerRead.js';
import {
    WORKING_ORDERS_CLOSED_STATUSES,
    WORKING_ORDERS_RECENT_LIMIT,
    getWorkingOrdersCoverage,
    mergeWorkingOrders
} from '../core/workingOrders.js';
import { getInvoiceOrderIds, readInvoiceOrderGroups } from '../core/invoiceLinkedOrders.js';
import { offlineQueueService } from './offlineQueueService.js';
import { offlineStatusService } from './offlineStatusService.js';
import { openOfflineDexieDatabase } from './offlineDexieDb.js';

var COLLECTION = 'orders';
var SNAPSHOT_COLLECTION = 'working-orders-pilot';
var CACHE_MAX_AGE_MS = 30 * 1000;
var READ_TIMEOUT_MS = 15000;
var pendingLoads = new Map();

function getVerifiedOwner() {
    var current = auth.currentUser;
    var state = store.getState();
    if (!current || !current.uid || !state.authReady || !state.isAdmin || !state.currentUser
        || state.currentUser.uid !== current.uid) return '';
    return current.uid;
}

function assertOwner(owner) {
    if (!owner || getVerifiedOwner() !== owner) {
        var error = new Error('The staff account changed. Open Orders again.');
        error.code = 'unauthenticated';
        throw error;
    }
}

function getCacheKey(owner) {
    return 'working-orders-v2:' + owner;
}

async function readCache(owner) {
    try {
        var database = await openOfflineDexieDatabase();
        var entry = await database.sessionRecords.get(getCacheKey(owner));
        if (!entry || entry.ownerKey !== owner || entry.collectionName !== SNAPSHOT_COLLECTION) return null;
        if (!Array.isArray(entry.recent) || !Array.isArray(entry.unfinished)
            || !Array.isArray(entry.returnOrders)) return null;
        return entry;
    } catch (error) {
        console.warn('[working-orders] Could not read the saved working list.', error);
        return null;
    }
}

async function saveCache(owner, recent, unfinished, returnOrders, coverage) {
    var entry = {
        cacheKey: getCacheKey(owner),
        ownerKey: owner,
        collectionName: SNAPSHOT_COLLECTION,
        loadedAt: new Date().toISOString(),
        recent: recent,
        unfinished: unfinished,
        returnOrders: returnOrders,
        coverage: coverage
    };
    try {
        var database = await openOfflineDexieDatabase();
        assertOwner(owner);
        await database.sessionRecords.put(entry);
    } catch (error) {
        console.warn('[working-orders] Could not save the working list to this device.', error);
    }
    return entry;
}

function readRows(reference) {
    return readServerSnapshot(reference, READ_TIMEOUT_MS, function timeout() {
        return createCollectionTimeoutError(COLLECTION, READ_TIMEOUT_MS);
    }).then(function unpack(snapshot) {
        return snapshot.docs.map(function record(document) {
            return Object.assign({}, document.data(), { id: document.id });
        });
    });
}

async function readCount(reference) {
    var timer;
    try {
        var request = getCountFromServer(reference);
        var deadline = new Promise(function schedule(_, reject) {
            timer = setTimeout(function rejectLateCount() { reject(new Error('Orders coverage check timed out.')); }, READ_TIMEOUT_MS);
        });
        var snapshot = await Promise.race([request, deadline]);
        return snapshot.data().count;
    } finally {
        clearTimeout(timer);
    }
}

async function readOrdersForOpenReturns(orders, pendingInvoices, knownRows, owner) {
    var knownIds = new Set(knownRows.map(function rowId(row) { return row.id; }));
    var missingIds = getInvoiceOrderIds(pendingInvoices).filter(function missing(id) {
        return !knownIds.has(id);
    });
    // An external return request can be saved on its invoice before its order
    // mirror succeeds. Read only its linked current order, never a whole archive.
    var linked = await readInvoiceOrderGroups(missingIds, function readLinkedOrders(batch) {
        return readRows(query(orders, where(documentId(), 'in', batch)));
    }, function skipArchive() { return []; }, function checkOwner() { assertOwner(owner); });
    return linked.current;
}

async function readFromCloud(owner) {
    var orders = collection(db, COLLECTION);
    // Single-field queries only. A server limit is never applied to unfinished rows.
    // Older archived documents in orders_archive are not read by this view.
    var recent = query(orders, orderBy('createdAt', 'desc'), limit(WORKING_ORDERS_RECENT_LIMIT));
    var unfinished = query(orders, where('status', 'not-in', WORKING_ORDERS_CLOSED_STATUSES));
    var closed = query(orders, where('status', 'in', WORKING_ORDERS_CLOSED_STATUSES));
    var coveragePromise = Promise.all([readCount(orders), readCount(closed)]).catch(function countUnavailable() {
        return [null, null];
    });
    var flaggedReturns = query(orders, where('returnRequested', '==', true));
    var pendingReturns = query(collection(db, 'invoices'), where('status', '==', 'return_pending'));
    var results = await Promise.all([
        readRows(recent), readRows(unfinished), coveragePromise, readRows(flaggedReturns), readRows(pendingReturns)
    ]);
    assertOwner(owner);
    var knownRows = results[0].concat(results[1], results[3]);
    var linked = await readOrdersForOpenReturns(orders, results[4], knownRows, owner);
    assertOwner(owner);
    // A mismatch may indicate missing legacy status fields or concurrent changes.
    // Never treat an incomplete worklist as evidence an older order is missing.
    var coverage = getWorkingOrdersCoverage(results[2][0], results[2][1], results[1].length);
    return saveCache(owner, results[0], results[1], results[3].concat(linked), coverage);
}

function isAccessDenied(error) {
    var code = error && error.code ? String(error.code) : '';
    return /(^|\/)(permission-denied|unauthenticated)$/.test(code);
}

async function getSnapshot(owner, forceRefresh) {
    var cache = await readCache(owner);
    assertOwner(owner);
    var source = 'saved';
    var entry = cache;
    var readError = null;
    var isFresh = cache && Date.now() - Date.parse(cache.loadedAt) < CACHE_MAX_AGE_MS;
    if (offlineStatusService.canAttemptCloudRead() && (forceRefresh || !isFresh)) {
        try {
            entry = await readFromCloud(owner);
            source = 'server';
        } catch (error) {
            if (isAccessDenied(error)) throw error;
            readError = error;
        }
    }
    var pending = await offlineQueueService.getLocalEntitySnapshots('order', owner);
    assertOwner(owner);
    var recent = entry ? entry.recent : [];
    var unfinished = entry ? entry.unfinished.concat(entry.returnOrders) : [];
    return {
        rows: mergeWorkingOrders(recent, unfinished, pending),
        source: entry ? source : 'device-queue-only',
        coverage: entry ? entry.coverage : 'unchecked',
        savedAt: entry ? entry.loadedAt : null,
        refreshFailed: Boolean(readError)
    };
}

export function loadWorkingOrders(options) {
    var owner = getVerifiedOwner();
    assertOwner(owner);
    if (pendingLoads.has(owner)) return pendingLoads.get(owner);
    var promise = getSnapshot(owner, Boolean(options && options.forceRefresh)).finally(function clearFinishedLoad() {
        pendingLoads.delete(owner);
    });
    pendingLoads.set(owner, promise);
    return promise;
}

export async function getSavedWorkingOrder(id) {
    var owner = getVerifiedOwner();
    if (!owner) return null;
    var cache = await readCache(owner);
    assertOwner(owner);
    if (!cache) return null;
    return mergeWorkingOrders(cache.recent, cache.unfinished.concat(cache.returnOrders), {}).find(function match(row) {
        return row.id === id;
    }) || null;
}
