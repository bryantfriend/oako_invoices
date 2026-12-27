import { auth, db } from '../core/firebase.js';
import { store } from '../core/store.js';
import { collection, getCountFromServer, query, where, orderBy, limit, Timestamp, and, or } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';
import { readServerSnapshot } from '../core/firestoreServerRead.js';
import { openOfflineDexieDatabase } from './offlineDexieDb.js';
import { getLocalDateKey, getOrderDateKey } from '../core/dailyOrders.js';
import { normalizeArchivedRecord } from '../core/archiveRecordHelpers.js';
import { runSingleFlight } from '../core/singleFlight.js';

// Cache only confirmed server documents. Pending device writes are overlaid by
// orderService after the read so they never advance a server cursor.
var DAY_MS = 86400000;
var MAX_WAIT_MS = 25000;
var FIELDS = ['orderDate', 'deliveryDate', 'date', 'createdAt', 'fulfilledAt'];

function assertStaff(owner) {
    var state = store.getState();
    if (!owner || !auth.currentUser || auth.currentUser.uid !== owner || !state.isAdmin ||
        !state.currentUser || state.currentUser.uid !== owner) {
        var error = new Error('The staff session changed while loading orders.');
        error.code = 'unauthenticated';
        throw error;
    }
}

function isDenied(error) {
    return /permission-denied|unauthenticated/.test(String(error && error.code || ''));
}

async function readRows(reference, stats) {
    var result = await readServerSnapshot(reference, MAX_WAIT_MS, function timeout() {
        return new Error('Order synchronization timed out.');
    });
    if (result.metadata && (result.metadata.fromCache || result.metadata.hasPendingWrites)) {
        throw new Error('Waiting for confirmed server orders.');
    }
    stats.returned += result.docs.length;
    stats.queries += 1;
    return result.docs.map(function unpack(row) {
        return Object.assign({}, row.data(), { id: row.id });
    });
}

async function count(reference, stats) {
    var timer;
    try {
        stats.counts += 1;
        var deadline = new Promise(function schedule(_, reject) {
            timer = setTimeout(function expire() { reject(new Error('Order count timed out.')); }, MAX_WAIT_MS);
        });
        var result = await Promise.race([getCountFromServer(reference), deadline]);
        return result.data().count;
    } finally {
        clearTimeout(timer);
    }
}

function millis(value) {
    if (value && typeof value.toMillis === 'function') return value.toMillis();
    if (value && typeof value.seconds === 'number') return value.seconds * 1000 + (value.nanoseconds || 0) / 1000000;
    if (value instanceof Date) return value.getTime();
    return 0;
}

function latest(rows, previous) {
    var cursor = previous || 0;
    rows.forEach(function advance(row) {
        var stamp = millis(row.updatedAt);
        if (stamp > cursor && stamp <= Date.now() + 60000) cursor = Math.floor(stamp);
    });
    return cursor;
}

// A complete Firestore query includes the entire commit, even for a batch
// of documents with one server timestamp. Preserve nanoseconds across Dexie.
// Millisecond-only clocks use inclusive replay because they can collide.
function exactCursor(rows, previous) {
    var stamp = previous || null;
    rows.forEach(function advance(row) {
        var value = row.updatedAt;
        if (!value || typeof value.seconds !== 'number' || millis(value) > Date.now() + 60000) return;
        if (!stamp || value.seconds > stamp.seconds ||
            (value.seconds === stamp.seconds && value.nanoseconds > stamp.nanoseconds)) {
            stamp = { seconds: value.seconds, nanoseconds: value.nanoseconds || 0 };
        }
    });
    return stamp;
}

function onDay(row, date) {
    if (getOrderDateKey(row) === date) return true;
    return FIELDS.some(function matches(field) {
        var value = row[field];
        if (!value) return false;
        if (typeof value === 'string' && value.slice(0, 10) === date) return true;
        return getLocalDateKey(new Date(millis(value) || value)) === date;
    });
}

function isActive(row) {
    return !normalizeArchivedRecord(row, 'draft').archived;
}

function combine(groups) {
    var result = new Map();
    groups.forEach(function merge(rows) {
        rows.forEach(function take(row) {
            var old = result.get(row.id);
            if (!old || millis(old.updatedAt) <= millis(row.updatedAt)) result.set(row.id, row);
        });
    });
    return Array.from(result.values());
}

// Local business dates may be stored as date strings or Firestore timestamps.
// Independent ranges also work on legacy databases without composite indexes.
async function readDay(ref, date, stats) {
    var start = new Date(date + 'T00:00:00');
    var end = new Date(start);
    end.setDate(end.getDate() + 1);
    var tomorrow = getLocalDateKey(end);
    var groups = await Promise.all(FIELDS.map(function readField(field) {
        return readRows(query(ref, or(
            and(where(field, '>=', date), where(field, '<', tomorrow)),
            and(where(field, '>=', start), where(field, '<', end))
        )), stats);
    }));
    return combine(groups);
}

function indexRows(rows) {
    return new Map(rows.map(function key(row) { return [row.id, row]; }));
}

function applyDelta(previous, changed, scope, date) {
    var byId = indexRows(previous);
    changed.forEach(function apply(row) {
        if (scope === 'history' || isActive(row) || onDay(row, date)) byId.set(row.id, row);
        else byId.delete(row.id);
    });
    return Array.from(byId.values());
}

async function bootstrap(owner, scope, date, stats) {
    var orders = collection(db, 'orders');
    var archive = collection(db, 'orders_archive');
    var full = scope === 'history';
    // Anchor before reading so a concurrent edit is included on the next refresh.
    var anchor = await readRows(query(orders, orderBy('updatedAt', 'desc'), limit(1)), stats);
    assertStaff(owner);
    var rows;
    var legacy;
    var unflagged = false;
    if (full) {
        [rows, legacy] = await Promise.all([readRows(orders, stats), readRows(archive, stats)]);
    } else {
        var groups = await Promise.all([
            readRows(query(orders, where('archived', '==', false)), stats),
            count(orders, stats), count(query(orders, where('archived', '==', true)), stats)
        ]);
        assertStaff(owner);
        // A missing archive flag cannot be queried directly. Only the exceptional
        // dataset needs reconciliation. Never treat an omitted order as deleted.
        unflagged = groups[0].length + groups[2] !== groups[1];
        if (unflagged) {
            var all = await readRows(orders, stats);
            rows = all.filter(function keep(row) { return isActive(row) || onDay(row, date); });
        } else {
            rows = combine([groups[0], await readDay(orders, date, stats)]);
        }
        legacy = await readDay(archive, date, stats);
    }
    return {
        rows: rows, legacy: legacy, date: date, unflagged: unflagged,
        cursor: latest(anchor), precise: exactCursor(anchor), baselineAt: Date.now()
    };
}

async function synchronize(owner, scope, date, previous, stats, repair) {
    var full = scope === 'history';
    var age = previous ? Date.now() - previous.baselineAt : Infinity;
    if (!previous || !previous.cursor || repair || age < 0 || age >= (full ? 7 : 1) * DAY_MS ||
        (!full && date !== previous.date)) {
        return bootstrap(owner, scope, date, stats);
    }
    var ref = collection(db, 'orders');
    var stamp = previous.precise;
    var exact = stamp && stamp.nanoseconds % 1000000 !== 0;
    var after = exact ? new Timestamp(stamp.seconds, stamp.nanoseconds) : new Date(previous.cursor);
    var changed = await readRows(query(ref, where('updatedAt', exact ? '>' : '>=', after)), stats);
    var rows = applyDelta(previous.rows, changed, scope, date);
    var checkRef = full ? ref : query(ref, where('archived', '==', false));
    var expected = full ? rows.length : rows.filter(function flagged(row) { return row.archived === false; }).length;
    var actual = await count(checkRef, stats);
    assertStaff(owner);
    // Count drift catches hard deletes and missed creations. Periodic snapshots
    // also cover replacements with the same count and old writers without clocks.
    if (expected !== actual) return bootstrap(owner, scope, date, stats);
    var legacy = previous.legacy;
    if (full) {
        var archive = collection(db, 'orders_archive');
        if (date !== previous.date || await count(archive, stats) !== legacy.length) {
            legacy = await readRows(archive, stats);
        }
    }
    return Object.assign({}, previous, {
        rows: rows, legacy: legacy, cursor: latest(changed, previous.cursor),
        precise: exactCursor(changed, previous.precise), date: date
    });
}

async function readSaved(key, owner) {
    try {
        var database = await openOfflineDexieDatabase();
        var saved = await database.sessionRecords.get(key);
        if (saved && saved.ownerKey === owner && Array.isArray(saved.rows) && Array.isArray(saved.legacy)) return saved;
    } catch (error) {
        console.warn('[orders] Local order cache unavailable.', error);
    }
    return null;
}

async function load(owner, scope, date, options) {
    assertStaff(owner);
    var key = 'server-orders-v1:' + scope + ':' + owner;
    var previous = await readSaved(key, owner);
    assertStaff(owner);
    var stats = { returned: 0, queries: 0, counts: 0 };
    try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('Offline');
        var result = await synchronize(owner, scope, date, previous, stats, options.repair === true);
        assertStaff(owner);
        var entry = Object.assign({}, result, {
            cacheKey: key, collectionName: 'server-orders-' + scope, ownerKey: owner,
            loadedAt: Date.now()
        });
        try {
            var database = await openOfflineDexieDatabase();
            assertStaff(owner);
            await database.sessionRecords.put(entry);
        } catch (error) {
            if (isDenied(error)) throw error;
            console.warn('[orders] Could not persist the latest confirmed orders.', error);
        }
        assertStaff(owner);
        console.info('[orders] Server read totals', scope, stats);
        return Object.assign({}, entry, { source: 'server', stats: stats });
    } catch (error) {
        assertStaff(owner);
        if (isDenied(error) || !previous || options.repair) throw error;
        return Object.assign({}, previous, { source: 'cache', stats: stats });
    }
}

export function readOrderProjection(owner, scope, options) {
    var date = getLocalDateKey(new Date());
    var settings = options || {};
    var key = ['projection', owner, scope, date, Boolean(settings.repair)].join(':');
    return runSingleFlight(key, function read() { return load(owner, scope, date, settings); });
}

export function readOrdersOnDate(owner, date) {
    assertStaff(owner);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || getLocalDateKey(new Date(date + 'T00:00:00')) !== date) {
        throw new Error('Choose a valid order date.');
    }
    return runSingleFlight('order-date:' + owner + ':' + date, async function loadDate() {
        var stats = { returned: 0, queries: 0, counts: 0 };
        var key = 'order-date-v1:' + owner + ':' + date;
        var previous = await readSaved(key, owner);
        assertStaff(owner);
        try {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('Offline');
            var groups = await Promise.all([
                readDay(collection(db, 'orders'), date, stats),
                readDay(collection(db, 'orders_archive'), date, stats)
            ]);
            assertStaff(owner);
            var entry = {
                cacheKey: key, ownerKey: owner, collectionName: 'order-date',
                date: date, rows: groups[0], legacy: groups[1], loadedAt: Date.now()
            };
            try {
                var database = await openOfflineDexieDatabase();
                assertStaff(owner);
                await database.sessionRecords.put(entry);
            } catch (error) {
                if (isDenied(error)) throw error;
                console.warn('[orders] Could not cache daily orders.', error);
            }
            assertStaff(owner);
            return Object.assign({}, entry, { source: 'server', stats: stats });
        } catch (error) {
            assertStaff(owner);
            if (isDenied(error)) throw error;
            var cached = previous || await readSaved('server-orders-v1:history:' + owner, owner);
            assertStaff(owner);
            if (!cached) throw error;
            return Object.assign({}, cached, { source: 'cache', stats: stats });
        }
    });
}
