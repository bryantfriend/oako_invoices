import { getDocsFromCache } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { readServerSnapshot } from "./firestoreServerRead.js";
import { createCollectionTimeoutError, logCollectionError } from "./firestoreDiagnostics.js";
import { openOfflineDexieDatabase } from "../services/offlineDexieDb.js";
import { connectionStateService } from "../services/connectionStateService.js";
import { auth } from "./firebase.js";
import { store } from "./store.js";

const DEFAULT_TIMEOUT_MS = 25000;
const DEFAULT_ATTEMPTS = 1;

const CACHE_PREFIX = 'kyrgyz-organics-read-cache:';
const MAX_LOCAL_CACHE_ENTRY_BYTES = 180000;
const MAX_LOCAL_CACHE_TOTAL_BYTES = 900000;
const DEXIE_CACHE_PREFIX = 'firestore-read:';
const MAX_SERVER_READS = 2;
var activeServerReads = 0;
var queuedServerReads = [];
const REFERENCE_MAX_AGE_MS = 5 * 60 * 1000;
const referenceLoads = new Map();
const referenceChanges = new Map();
const referenceUpdates = new Map();
const collectionReads = new Map();

function isReferenceList(key) {
    return key === 'customers:all' || key === 'products:all' || key === 'categories:all';
}

function isStaffCache(key) {
    return isReferenceList(key) || key === 'settings:product-name-mappings'
        || key === 'orders:all:createdAt_desc' || key === 'orders_archive:all'
        || /^(invoices:|invoice-print-orders:|customers:search:|orders:(customer|last|recent):)/.test(key);
}

// Old unowned rows cannot establish whose data is safe to display offline.
export function getReferenceOwner() {
    var user = auth && auth.currentUser;
    var state = store && store.getState();
    if (!user || !user.uid || !state || !state.isAdmin || !state.currentUser || state.currentUser.uid !== user.uid) {
        return '';
    }
    var profile = state.adminProfile || {};
    return JSON.stringify([user.uid, profile.storeId || '']);
}

function scopedKey(key) {
    if (!isStaffCache(key)) return key;
    var owner = getReferenceOwner();
    return owner ? 'staff:' + owner + ':' + key : '';
}

// Process-local diagnostics only. Never retain filters, names, or document IDs.
function countRead(collectionName, count) {
    var name = String(collectionName || '').split(':')[0];
    if (!/^[a-zA-Z_]{1,48}$/.test(name)) name = 'other';
    var counters = collectionReads.get(name) || { requests: 0, documents: 0 };
    counters.requests += 1;
    counters.documents += count;
    collectionReads.set(name, counters);
}

export function getServerReadCounts() {
    var result = {};
    collectionReads.forEach(function copyCounts(counters, key) {
        result[key] = Object.assign({}, counters);
    });
    return result;
}


function getReadPriority(options) {
    if (options && options.priority) {
        return options.priority;
    }
    var collectionName = String(options && options.collectionName ? options.collectionName : '').toLowerCase();
    if (collectionName === 'inventory' || collectionName.indexOf('analytics') !== -1) {
        return 'low';
    }
    return 'current-route';
}

function compareReadPriority(a, b) {
    var weights = {
        'current-route': 0,
        'medium': 1,
        'low': 2
    };
    var left = weights[a.priority] === undefined ? 1 : weights[a.priority];
    var right = weights[b.priority] === undefined ? 1 : weights[b.priority];
    return left - right;
}

function pumpServerReadQueue() {
    if (activeServerReads >= MAX_SERVER_READS || queuedServerReads.length === 0) {
        return;
    }
    queuedServerReads.sort(compareReadPriority);
    var next = queuedServerReads.shift();
    activeServerReads = activeServerReads + 1;
    Promise.resolve()
        .then(next.worker)
        .then(next.resolve)
        .catch(next.reject)
        .finally(function() {
            activeServerReads = activeServerReads - 1;
            pumpServerReadQueue();
        });
}

function enqueueFirestoreRead(worker, options) {
    var priority = getReadPriority(options || {});
    console.info('[RECONNECT_SCHEDULER] running priority=' + priority);
    return new Promise(function(resolve, reject) {
        queuedServerReads.push({
            worker: worker,
            resolve: resolve,
            reject: reject,
            priority: priority
        });
        pumpServerReadQueue();
    });
}
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function getCacheKey(key) {
    return CACHE_PREFIX + String(key || '').trim();
}

function getStorageEntries() {
    if (typeof window === 'undefined' || !window.localStorage) {
        return [];
    }

    const entries = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
        const key = window.localStorage.key(index);
        if (!key || !key.startsWith(CACHE_PREFIX)) {
            continue;
        }

        const value = window.localStorage.getItem(key) || '';
        let cachedAt = '';
        try {
            cachedAt = JSON.parse(value).cachedAt || '';
        } catch (_) {
            cachedAt = '';
        }
        entries.push({
            key,
            bytes: key.length + value.length,
            cachedAt
        });
    }
    return entries;
}

function pruneCacheStorage(targetBytes = MAX_LOCAL_CACHE_TOTAL_BYTES) {
    if (typeof window === 'undefined' || !window.localStorage) {
        return;
    }

    const entries = getStorageEntries().sort((a, b) => {
        return String(a.cachedAt || '').localeCompare(String(b.cachedAt || ''));
    });
    let totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);

    for (let index = 0; index < entries.length && totalBytes > targetBytes; index += 1) {
        window.localStorage.removeItem(entries[index].key);
        totalBytes -= entries[index].bytes;
    }
}

function normalizeCachedRows(rows) {
    return Array.isArray(rows) ? rows : [];
}



function getDexieCacheKey(cacheKey) {
    return DEXIE_CACHE_PREFIX + String(cacheKey || '').trim();
}

async function readDexieCachedEntry(cacheKey) {
    if (!cacheKey) {
        return { rows: [], cachedAt: '' };
    }

    try {
        const database = await openOfflineDexieDatabase();
        if (!database.sessionRecords) {
            return { rows: [], cachedAt: '' };
        }
        const record = await database.sessionRecords.get(getDexieCacheKey(cacheKey));
        if (!record) {
            return { rows: [], cachedAt: '' };
        }
        return {
            rows: normalizeCachedRows(record.records),
            cachedAt: record.extras && record.extras.cachedAt ? record.extras.cachedAt : (record.cachedAt || '')
        };
    } catch (error) {
        console.warn('[firestore-read] Could not read Dexie cache.', { code: error && error.code || 'cache-unavailable' });
        return { rows: [], cachedAt: '' };
    }
}

async function writeDexieCachedRows(cacheKey, rows, cachedAt) {
    if (!cacheKey || !Array.isArray(rows)) {
        return;
    }

    try {
        const database = await openOfflineDexieDatabase();
        if (!database.sessionRecords) {
            return;
        }
        await database.sessionRecords.put({
            cacheKey: getDexieCacheKey(cacheKey),
            ownerKey: 'firestore-read',
            collectionName: 'firestore-read',
            records: normalizeCachedRows(rows),
            extras: { cachedAt: cachedAt || new Date().toISOString() },
            loadedAt: Date.now(),
            cachedAt: cachedAt || new Date().toISOString()
        });
    } catch (error) {
        console.warn('[firestore-read] Could not write Dexie cache.', { code: error && error.code || 'cache-unavailable' });
    }
}

function readCachedEntry(cacheKey) {
    if (!cacheKey || typeof window === 'undefined' || !window.localStorage) {
        return { rows: [], cachedAt: '' };
    }

    try {
        const raw = window.localStorage.getItem(getCacheKey(cacheKey));
        if (!raw) {
            return { rows: [], cachedAt: '' };
        }
        const cached = JSON.parse(raw);
        return {
            rows: normalizeCachedRows(cached.rows),
            cachedAt: cached.cachedAt || ''
        };
    } catch (error) {
        console.warn('[firestore-read] Could not read cache metadata.', { code: error && error.code || 'cache-unavailable' });
        return { rows: [], cachedAt: '' };
    }
}

function getCachedRowsInfo(cacheKey) {
    const entry = readCachedEntry(scopedKey(cacheKey));
    return {
        rows: entry.rows,
        count: entry.rows.length,
        cachedAt: entry.cachedAt,
        source: entry.cachedAt ? 'localStorage' : ''
    };
}
async function getCachedRowsInfoAsync(cacheKey) {
    const key = scopedKey(cacheKey);
    const dexieEntry = await readDexieCachedEntry(key);
    if (key !== scopedKey(cacheKey)) return { rows: [], count: 0, cachedAt: '', source: '' };
    if (dexieEntry.cachedAt || dexieEntry.rows.length > 0) {
        return {
            rows: dexieEntry.rows,
            count: dexieEntry.rows.length,
            cachedAt: dexieEntry.cachedAt,
            source: 'dexie'
        };
    }
    const entry = readCachedEntry(key);
    return {
        rows: entry.rows,
        count: entry.rows.length,
        cachedAt: entry.cachedAt,
        source: entry.cachedAt ? 'localStorage' : ''
    };
}
function readCachedRows(cacheKey) {
    return readCachedEntry(scopedKey(cacheKey)).rows;
}
async function readCachedRowsAsync(cacheKey) {
    const entry = await getCachedRowsInfoAsync(cacheKey);
    return entry.rows;
}

function writeCachedRows(key, rows, serverTime) {
    var cacheKey = scopedKey(key);
    if (!cacheKey || !Array.isArray(rows)) {
        return;
    }

    // Editing a single row must not renew the freshness of the whole directory.
    const cachedAt = serverTime || (isReferenceList(key) ? new Date(0).toISOString() : new Date().toISOString());
    const stored = writeDexieCachedRows(cacheKey, rows, cachedAt);
    try {
        writeLocalRows(cacheKey, rows, cachedAt);
    } catch (error) {
        console.warn('[firestore-read] Local storage unavailable.', error);
    }
    return stored;
}

function writeLocalRows(cacheKey, rows, cachedAt) {
    if (typeof window === 'undefined' || !window.localStorage) {
        return;
    }

    const storageKey = getCacheKey(cacheKey);
    const serialized = JSON.stringify({
        rows,
        cachedAt: cachedAt
    });

    if (serialized.length > MAX_LOCAL_CACHE_ENTRY_BYTES) {
        window.localStorage.removeItem(storageKey);
        pruneCacheStorage();
        return;
    }

    try {
        pruneCacheStorage(MAX_LOCAL_CACHE_TOTAL_BYTES - serialized.length);
        window.localStorage.setItem(storageKey, serialized);
    } catch (error) {
        if (error && (error.name === 'QuotaExceededError' || error.code === 22)) {
            pruneCacheStorage(Math.floor(MAX_LOCAL_CACHE_TOTAL_BYTES / 2));
            try {
                window.localStorage.setItem(storageKey, serialized);
            } catch (_) {
                window.localStorage.removeItem(storageKey);
            }
            return;
        }
        console.debug('[firestore-read] Skipped local fallback cache write.', { code: error && error.code || 'cache-unavailable' });
    }
}

function mapSnapshotRows(snapshot) {
    return snapshot.docs.map(function(documentSnapshot) {
        // Firestore's document path is authoritative, even for legacy records with an id field.
        return Object.assign({}, documentSnapshot.data(), { id: documentSnapshot.id });
    });
}

function getConnectionSnapshot() {
    try {
        return connectionStateService.getSnapshot();
    } catch (_) {
        return { browserOnline: true, firestoreReachable: false, mode: 'unknown', checkedAt: '' };
    }
}

function shouldReadCacheFirst(options = {}) {
    if (options.preferServer === true) {
        return false;
    }
    const connection = getConnectionSnapshot();
    return connection.browserOnline === false
        || connection.mode === 'offline'
        || connection.mode === 'degraded'
        || (connection.checkedAt && connection.firestoreReachable !== true);
}

function shouldSkipServerRead(options = {}) {
    if (options.allowServerWhenDegraded === true || options.preferServer === true) {
        return false;
    }
    const connection = getConnectionSnapshot();
    return connection.browserOnline === false || (connection.checkedAt && connection.mode === 'offline');
}

async function readRowsFromAnyCache(queryRef, collectionName, cacheKey, reason) {
    const cachedRows = await readCachedRowsAsync(cacheKey);
    if (cachedRows.length > 0) {
        console.warn('[firestore-read] Using cached rows before server read.', {
            collection: collectionName,
            cacheKey,
            rows: cachedRows.length,
            reason: reason || ''
        });
        return { hit: true, rows: cachedRows };
    }

    try {
        const cachedSnapshot = await getDocsFromCache(queryRef);
        const rows = mapSnapshotRows(cachedSnapshot);
        if (rows.length > 0) {
            writeCachedRows(cacheKey, rows);
        }
        return { hit: rows.length > 0, rows };
    } catch (cacheError) {
        return { hit: false, rows: [], error: cacheError };
    }
}

async function requestServerRows(queryRef, options, collectionName, timeoutMs) {
    // Start the deadline when a scheduler slot opens, not while waiting in the queue.
    const snapshot = await enqueueFirestoreRead(function readQueuedCollection() {
        return readServerSnapshot(queryRef, timeoutMs, function createReadTimeout() {
            return createCollectionTimeoutError(collectionName, timeoutMs);
        });
    }, options);
    connectionStateService.markSuccessfulFirestoreRead();
    const rows = mapSnapshotRows(snapshot);
    const confirmed = Boolean(snapshot.metadata && snapshot.metadata.fromCache === false);
    if (confirmed) countRead(collectionName, rows.length);
    return { rows: rows, source: confirmed ? 'server' : 'cache' };
}

function verifyStaffKey(cacheKey, key) {
    if (!key || scopedKey(cacheKey) !== key) {
        throw Object.assign(new Error('Account changed during the read.'), { code: 'unauthenticated' });
    }
}

export function isFreshReference(entry) {
    var age = Date.now() - Date.parse(entry && entry.cachedAt);
    return age >= 0 && age < REFERENCE_MAX_AGE_MS;
}

async function readStaffRows(queryRef, options, cacheKey, collectionName, timeoutMs) {
    const key = scopedKey(cacheKey);
    const force = options.preferServer === true;
    if (referenceUpdates.has(key)) await referenceUpdates.get(key);
    verifyStaffKey(cacheKey, key);
    const revision = referenceChanges.get(key);
    const entry = await getCachedRowsInfoAsync(cacheKey);
    verifyStaffKey(cacheKey, key);
    if (revision !== referenceChanges.get(key)) {
        return readStaffRows(queryRef, options, cacheKey, collectionName, timeoutMs);
    }
    if (!force && (shouldSkipServerRead(options) || (entry.cachedAt && shouldReadCacheFirst(options))
        || (isReferenceList(cacheKey) && isFreshReference(entry)))) {
        if (typeof options.onReadSource === 'function') options.onReadSource('cache');
        return entry.rows;
    }
    // The SDK's in-memory fallback can contain partial results from another login.
    // Only a server snapshot or this account's own complete cached query is usable.
    var pending = key && referenceLoads.get(key);
    if (!pending) {
        pending = requestServerRows(queryRef, options, collectionName, timeoutMs).then(async function save(result) {
            verifyStaffKey(cacheKey, key);
            if (result.source === 'server' && revision === referenceChanges.get(key)) {
                await writeCachedRows(cacheKey, result.rows, new Date().toISOString());
            }
            return result;
        }).finally(function release() {
            if (referenceLoads.get(key) === pending) referenceLoads.delete(key);
        });
        if (key) referenceLoads.set(key, pending);
    }
    var result;
    try {
        result = await pending;
    } catch (error) {
        verifyStaffKey(cacheKey, key);
        if (force || !entry.cachedAt || error.code === 'permission-denied' || error.code === 'unauthenticated') throw error;
        result = { source: 'cache', rows: entry.rows };
    }
    verifyStaffKey(cacheKey, key);
    if (revision !== referenceChanges.get(key)) {
        return readStaffRows(queryRef, options, cacheKey, collectionName, timeoutMs);
    }
    if (typeof options.onReadSource === 'function') options.onReadSource(result.source);
    return result.rows;
}

export function patchCachedCustomer(owner, customer) {
    if (!owner || owner !== getReferenceOwner()) return Promise.resolve();
    const key = scopedKey('customers:all');
    referenceLoads.delete(key);
    referenceChanges.set(key, (referenceChanges.get(key) || 0) + 1);
    const previous = referenceUpdates.get(key) || Promise.resolve();
    const pending = previous.then(async function applyCustomerChange() {
        const entry = await getCachedRowsInfoAsync('customers:all');
        if (!entry.cachedAt || owner !== getReferenceOwner()) return;
        const rows = entry.rows.slice();
        const index = rows.findIndex(function sameId(row) { return row.id === customer.id; });
        if (index === -1) rows.push(customer);
        else rows[index] = Object.assign({}, rows[index], customer);
        await writeCachedRows('customers:all', rows, entry.cachedAt);
    }).catch(function failed(error) {
        console.warn('Customer saved, but local cache could not be refreshed.', error);
    }).finally(function release() {
        if (referenceUpdates.get(key) === pending) referenceUpdates.delete(key);
    });
    referenceUpdates.set(key, pending);
    return pending;
}

export async function getDocsWithCache(queryRef, options = {}) {
    const collectionName = options.collectionName || options.cacheKey || 'collection';
    const cacheKey = options.cacheKey || collectionName;
    const cacheFirst = shouldReadCacheFirst(options);
    const skipServerRead = shouldSkipServerRead(options);
    const requestedTimeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;
    const timeoutMs = Math.min(requestedTimeoutMs, DEFAULT_TIMEOUT_MS);
    if (options.transient === true) {
        const result = await requestServerRows(queryRef, options, collectionName, timeoutMs);
        if (typeof options.onReadSource === 'function') options.onReadSource(result.source);
        return result.rows;
    }
    if (isStaffCache(cacheKey)) {
        return readStaffRows(queryRef, options, cacheKey, collectionName, timeoutMs);
    }
    const attempts = cacheFirst ? 1 : Math.max(1, Math.min(Number(options.attempts) || DEFAULT_ATTEMPTS, DEFAULT_ATTEMPTS));
    let lastError = null;

    if (cacheFirst) {
        const cached = await readRowsFromAnyCache(queryRef, collectionName, cacheKey, 'connection-not-ready');
        if (cached.hit || skipServerRead) {
            return cached.rows;
        }
    }

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
            const result = await requestServerRows(queryRef, options, collectionName, timeoutMs);
            const rows = result.rows;
            writeCachedRows(cacheKey, rows);
            if (typeof options.onReadSource === 'function') {
                options.onReadSource(result.source);
            }
            return rows;
        } catch (error) {
            lastError = error;
            logCollectionError(collectionName, error, attempt === 1 ? 'fetch' : `retry ${attempt} fetch`);
            if (attempt < attempts) {
                await sleep(600 * attempt);
            }
        }
    }

    try {
        const cachedSnapshot = await getDocsFromCache(queryRef);
        const rows = mapSnapshotRows(cachedSnapshot);
        if (rows.length === 0) {
            const durableRows = await readCachedRowsAsync(cacheKey);
            if (durableRows.length > 0) return durableRows;
            throw lastError || createCollectionTimeoutError(collectionName, timeoutMs);
        }
        writeCachedRows(cacheKey, rows);
        console.warn('[firestore-read] Using Firestore local cache after server read failed.', {
            collection: collectionName,
            cacheKey,
            rows: rows.length,
            message: lastError?.message || ''
        });
        return rows;
    } catch (cacheError) {
        console.warn('[firestore-read] Firestore local cache unavailable after server read failed.', {
            collection: collectionName,
            cacheKey,
            message: cacheError?.message || ''
        });
    }

    const cachedRows = await readCachedRowsAsync(cacheKey);
    if (cachedRows.length > 0) {
        console.warn('[firestore-read] Using cached rows after Firestore read failed.', {
            collection: collectionName,
            cacheKey,
            rows: cachedRows.length,
            message: lastError?.message || ''
        });
        return cachedRows;
    }

    throw lastError || createCollectionTimeoutError(collectionName, timeoutMs);
}

export {
    readCachedRows,
    readCachedRowsAsync,
    getCachedRowsInfo,
    getCachedRowsInfoAsync,
    writeCachedRows
};


