import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load-isolated-module.mjs';
import * as dailyOrders from '../js/core/dailyOrders.js';
import * as archiveRecordHelpers from '../js/core/archiveRecordHelpers.js';
import * as singleFlight from '../js/core/singleFlight.js';

async function harness() {
    var day = dailyOrders.getLocalDateKey(new Date());
    var owner = { uid: 'staff-a' };
    var auth = { currentUser: owner };
    var store = { getState: function get() { return { currentUser: auth.currentUser, isAdmin: true }; } };
    var records = new Map();
    var now = Date.now() - 180000;
    var rows = [
        { id: 'old', orderDate: '2024-01-01', archived: true, updatedAt: new Date(now) },
        { id: 'sold', orderDate: day, archived: true, updatedAt: new Date(now + 1) },
        { id: 'unpaid', orderDate: '2024-01-05', archived: false, updatedAt: new Date(now + 2) },
        { id: 'new', orderDate: day, archived: false, updatedAt: new Date(now + 2) }
    ];
    var data = {
        orders: rows,
        orders_archive: [
            { id: 'legacy', date: '2024-01-01' }, { id: 'today-legacy', deliveryDate: day }
        ]
    };
    var log = [];
    var state = { fail: null };
    function evaluate(reference) {
        var list = data[reference.name].slice();
        function matches(row, c) {
            if (c.any) return c.any.some(function any(part) { return matches(row, part); });
            if (c.all) return c.all.every(function all(part) { return matches(row, part); });
            var value = row[c.field];
            if (typeof value !== typeof c.value) return false;
            if (c.op === '==') return value === c.value;
            if (c.op === '>=') return value >= c.value;
            if (c.op === '>') return value > c.value;
            return value < c.value;
        }
        (reference.constraints || []).forEach(function filter(c) {
            if (c.sort) list.sort(function desc(a,b) { return (b[c.sort] || 0) - (a[c.sort] || 0); });
            else if (c.limit) list = list.slice(0, c.limit);
            else list = list.filter(function match(row) { return matches(row, c); });
        });
        return list;
    }
    var disk = {
        get: async function get(key) { return records.get(key); },
        put: async function save(entry) { records.set(entry.cacheKey, structuredClone(entry)); }
    };
    var sdk = {
        or: function or(...any) { return { any }; },
        and: function and(...all) { return { all }; },
        collection: function collection(_, name) { return { name: name }; },
        query: function query(ref, ...constraints) { return { name: ref.name, constraints: constraints }; },
        where: function where(field, op, value) { return { field: field, op: op, value: value }; },
        orderBy: function sort(field) { return { sort: field }; },
        limit: function limit(n) { return { limit: n }; },
        getCountFromServer: async function count(ref) {
            return { data: function summary() { return { count: evaluate(ref).length }; } };
        }
    };
    var service = await loadModule('js/services/orderProjectionService.js', {
        firebase: {auth: auth, db: {}}, store: {store: store}, dailyOrders, singleFlight, archiveRecordHelpers,
        'firebase-firestore': sdk,
        offlineDexieDb: { openOfflineDexieDatabase: async function db() { return {sessionRecords: disk}; } },
        firestoreServerRead: { readServerSnapshot: async function snapshot(ref) {
            if (state.fail) throw state.fail;
            if (state.beforeRead) state.beforeRead();
            var list = evaluate(ref);
            log.push({ref:ref, size:list.length});
            return {docs:list.map(function doc(row) {
                return { id:row.id, data:function get() { return Object.assign({}, row, {id:'bad-import'}); } };
            })};
        } }
    });
    return {state, auth, now, rows, data, records, log, service,
        read: function read(scope) {return service.readOrderProjection(owner.uid, scope || 'active');}
    };
}

function ids(snapshot) {
    return Array.from(snapshot.rows, function id(row) { return row.id; }).sort();
}

test('ordinary Orders load includes active unpaid and archived reservations today, without downloading the archive', async function() {
    var h = await harness();
    for (var i = 0; i < 6990; i++) h.rows.push({id:'archived-'+i, archived:true, updatedAt:new Date(h.now), orderDate:'2024-08-02'});
    var [a,b] = await Promise.all([h.read(), h.read()]);
    assert.equal(a,b);
    assert.deepEqual(ids(a), ['new','sold','unpaid']);
    assert.equal(a.legacy.length,1);
    assert.equal(a.legacy[0].id,'today-legacy');
    assert.ok(a.stats.returned < 10);
    assert.equal(h.log.some(function unbounded(event) { return !event.ref.constraints; }),false);
    var daily = await h.service.readOrdersOnDate('staff-a','2024-01-01');
    assert.deepEqual(ids(daily),['old']);
    assert.equal(daily.legacy[0].id,'legacy');
});

test('incremental refresh replays ties and handles edits, archives, restores, and hard delete reconciliation', async function() {
    var h = await harness();
    await h.read();
    h.rows[2].customerName = 'edited-at-same-time';
    var second = await h.read();
    assert.equal(second.stats.queries, 1);
    assert.equal(second.stats.returned, 2);
    assert.equal(second.rows.find(function unpaid(row) {return row.id === 'unpaid';}).customerName, 'edited-at-same-time');
    h.rows[0].archived = false;
    h.rows[2].archived = true;
    h.rows[0].updatedAt = h.rows[2].updatedAt = new Date(h.now + 1000);
    assert.deepEqual(ids(await h.read()), ['new','old','sold']);
    h.rows.pop();
    assert.deepEqual(ids(await h.read()), ['old','sold']);
});

test('missing flags trigger legacy recovery, full history never becomes the active cache', async function() {
    var h = await harness();
    h.rows.push({id:'missing',status:'confirmed',orderDate:'2019-02-11'});
    h.rows.push({id:'legacy-closed',status:'archived',orderDate:'2019-02-11'});
    assert.deepEqual(ids(await h.read()),['missing','new','sold','unpaid']);
    var full = await h.read('history');
    assert.equal(full.rows.length,6);
    assert.equal(full.legacy.length,2);
    assert.equal(h.records.size,2);
    h.rows[0].updatedAt = new Date(h.now + 3000);
    h.rows[0].status = 'paid';
    var refreshed = await h.read('history');
    assert.equal(refreshed.stats.queries,1);
    assert.equal(refreshed.rows[0].status, 'paid');
    assert.deepEqual(ids(await h.read()),['missing','new','sold','unpaid']);
});

test('offline data stays scoped, failures never advance cursors, access errors and account switches fail closed', async function() {
    var h = await harness();
    var first = await h.read();
    h.state.fail = new Error('offline');
    var cached = await h.read();
    assert.equal(cached.source,'cache');
    assert.equal(first.cursor,cached.cursor);
    await assert.rejects(h.read('history'), /offline/);
    h.state.fail = Object.assign(new Error('denied'), { code:'permission-denied' });
    await assert.rejects(h.read(), /denied/);
    h.state.fail = null;
    h.state.beforeRead = function changeAccount() { h.auth.currentUser = {uid:'staff-b'}; };
    await assert.rejects(h.read(), /session changed/);
    assert.equal(h.records.size,1);
});

test('one edit among 6000 orders reuses the confirmed history and skips archive downloads', async () => {
    const h = await harness();
    for (let n = h.rows.length; n < 6000; n++) {
        h.rows.push({ id: 'order-' + n, updatedAt: new Date(h.now + n), archived: true });
    }
    const initial = await h.read('history');
    assert.equal(initial.rows.length, 6000);
    h.rows[10].updatedAt = new Date(h.now + 10000);
    h.rows[10].quantity = 17;
    h.log.length = 0;
    const refreshed = await h.read('history');
    assert.equal(refreshed.rows.length, 6000);
    assert.equal(refreshed.rows[10].quantity, 17);
    assert.equal(refreshed.stats.counts, 2);
    // Include the previous millisecond boundary to avoid losing tied edits.
    assert.deepEqual(h.log.map(entry => [entry.ref.name, entry.size]), [['orders', 2]]);
    h.state.fail = Object.assign(new Error('Quota exceeded.'), {code: 'resource-exhausted'});
    const offline = await h.read('history');
    assert.equal(offline.source, 'cache');
    assert.equal(offline.rows[10].quantity, 17);
});
