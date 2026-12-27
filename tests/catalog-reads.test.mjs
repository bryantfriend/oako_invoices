import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadModule } from './helpers/load-isolated-module.mjs';

const sdk = 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';
const firestore = {
    collection(db, name) { return name; },
    query(name, ...filters) { return { name, filters }; },
    where(field, operator, value) { return { field, operator, value }; },
    documentId() { return '__name__'; },
    orderBy(field, sort) { return { field, sort }; },
    limit(value) { return { limit: value }; }
};

function snapshot(rows, fromCache = false) {
    return {
        docs: rows.map(function toDoc(row) {
            return { id: row.id, data() { return row; } };
        }),
        metadata: { fromCache: fromCache }
    };
}

async function fixture() {
    const records = new Map();
    const auth = { currentUser: { uid: 'alice' } };
    const state = { auth, records, storeId: 'store-a', calls: 0, online: true,
        response() { return snapshot([{ id: 'first', name: auth.currentUser.uid }]); } };
    state.reader = await loadModule('js/core/firestoreRead.js', {
        firebase: { auth },
        store: { store: { getState() {
            return { isAdmin: true, currentUser: auth.currentUser, adminProfile: { storeId: state.storeId } };
        } } },
        [sdk]: { getDocsFromCache() { assert.fail('staff data must not use the global SDK fallback'); } },
        offlineDexieDb: { async openOfflineDexieDatabase() {
            return { sessionRecords: { async get(key) { return records.get(key); },
                async put(entry) { records.set(entry.cacheKey, structuredClone(entry)); } } };
        } },
        firestoreServerRead: { async readServerSnapshot() {
            state.calls += 1;
            return state.response();
        } },
        connectionStateService: { connectionStateService: {
            getSnapshot() { return { checkedAt: 'now', browserOnline: state.online,
                firestoreReachable: state.online, mode: state.online ? 'online' : 'offline' }; },
            markSuccessfulFirestoreRead() {}
        } }
    });
    state.read = function read(preferServer = false) {
        return state.reader.getDocsWithCache({}, {
            collectionName: 'customers', cacheKey: 'customers:all', preferServer
        });
    };
    return state;
}

test('the directory shares pending requests and durable rows only within the same staff and store', async function() {
    const f = await fixture();
    f.records.set('firestore-read:customers:all', { records: [{ id: 'unowned' }], cachedAt: new Date().toISOString() });
    assert.equal((await f.reader.readCachedRowsAsync('customers:all')).length, 0);
    const rows = await Promise.all([f.read(), f.read(), f.read()]);
    assert.equal(rows[1][0].name, 'alice');
    assert.equal((await f.read())[0].name, 'alice');
    assert.equal(f.calls, 1);
    await f.read(true);
    assert.equal(f.calls, 2);
    f.auth.currentUser = { uid: 'bob' };
    f.online = false;
    assert.equal((await f.read()).length, 0);
    f.online = true;
    assert.equal((await f.read())[0].name, 'bob');
    f.storeId = 'store-b';
    await f.read();
    assert.equal(f.calls, 4);
    assert.equal(f.reader.getServerReadCounts().customers.documents, 4);
    f.auth.currentUser = null;
    assert.equal((await f.reader.readCachedRowsAsync('customers:all')).length, 0);
});

test('expired rows stay stale when offline or during server failure, and successful empty reads replace them', async function() {
    const f = await fixture();
    await f.read();
    const record = Array.from(f.records.values())[0];
    const old = new Date(Date.now() - 20 * 60000).toISOString();
    record.extras.cachedAt = old;
    f.online = false;
    assert.equal((await f.read())[0].name, 'alice');
    f.online = true;
    f.response = function failed() { throw new Error('unavailable'); };
    assert.equal((await f.read())[0].name, 'alice');
    assert.equal((await f.reader.getCachedRowsInfoAsync('customers:all')).cachedAt, old);
    await assert.rejects(f.read(true), /unavailable/);
    f.response = function empty() { return snapshot([]); };
    await f.read();
    assert.equal((await f.read()).length, 0);
    assert.equal(f.calls, 4);
    assert.equal(f.reader.getServerReadCounts().customers.documents, 1);
});

test('a login change during an in-flight read does not deliver or cache the old response', async function() {
    const f = await fixture();
    let complete, started;
    const beginning = new Promise(function wait(resolve) { started = resolve; });
    f.response = function stalled() {
        started();
        return new Promise(function wait(resolve) { complete = resolve; });
    };
    const pending = f.read();
    await beginning;
    f.auth.currentUser = { uid: 'bob' };
    complete(snapshot([{ id: 'alice-private' }]));
    await assert.rejects(pending, /Account changed/);
    assert.equal(f.records.size, 0);
});

test('staff history, invoices and product mappings cannot fall back to another account', async function() {
    const f = await fixture();
    const keys = ['orders:all:createdAt_desc', 'orders_archive:all', 'invoices:v2:list', 'invoice-print-orders:ids', 'settings:product-name-mappings'];
    for (const cacheKey of keys) {
        await f.reader.getDocsWithCache({}, { cacheKey });
        assert.equal((await f.reader.readCachedRowsAsync(cacheKey))[0].name, 'alice');
    }
    f.online = false;
    f.auth.currentUser = { uid: 'bob' };
    for (const cacheKey of keys) assert.equal((await f.reader.getDocsWithCache({}, { cacheKey })).length, 0);
});

test('SDK cache snapshots do not renew directory freshness or inflate server read counters', async function() {
    const f = await fixture();
    f.response = function cached() { return snapshot([{ id: 'old' }], true); };
    await f.read();
    assert.equal(f.records.size, 0);
    assert.equal(f.reader.getServerReadCounts().customers, undefined);
    f.response = function fresh() { return snapshot([{ id: 'new' }]); };
    assert.equal((await f.read())[0].id, 'new');
    assert.equal(f.calls, 2);
});

test('explicit customer saves patch the account cache immediately including normalized PINs and archives', async function() {
    const f = await fixture();
    const service = (await loadModule('js/services/customerService.js', {
        firebase: { db: {} },
        [sdk]: Object.assign({}, firestore, {
            doc(db, collection, id) { return id; },
            serverTimestamp() { return {}; },
            async addDoc() { return { id: 'new' }; },
            async updateDoc() {}
        }),
        firestoreRead: f.reader,
        offlineStatusService: { offlineStatusService: { canAttemptCloudRead() { return true; } } }
    })).customerService;
    await service.getAllCustomers();
    await service.createCustomer({ name: 'Bakery', pinCode: '123456' });
    await service.updateCustomer('new', { pinCode: '223455' });
    assert.equal((await service.getCustomerByName('bakery')).pinCode, '123455');
    await service.deleteCustomer('new');
    assert.equal(await service.getCustomerByNameCached('bakery'), null);
    assert.equal(f.calls, 1);
});

test('one bounded history query serves basket, pricing and suggestions, with an index rollout fallback', async function() {
    const calls = [];
    let fallback = 0;
    const service = await loadModule('js/services/recentOrderHistory.js', {
        firebase: { db: {} }, [sdk]: firestore,
        archiveRecordHelpers: { normalizeArchivedRecord(row) { return row; } },
        firestoreRead: { getReferenceOwner() { return 'staff'; },
            async getDocsWithCache(q) {
                calls.push(q);
                if (calls.length > 1) throw Object.assign(new Error('index'), { code: 'failed-precondition' });
                return [{ id: 'recent' }];
            } },
        orderService: { orderService: { async getOrdersByCustomerName() {
            fallback += 1;
            return Array.from({ length: 35 }, function row(value, id) { return { id }; });
        } } }
    });
    const load = service.loadRecentCustomerOrders;
    const results = await Promise.all([load('Bakery'), load('Bakery'), load('Bakery')]);
    assert.equal(results[1][0].id, 'recent');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].filters[0].field, 'customerName');
    assert.equal(calls[0].filters[1].sort, 'desc');
    assert.equal(calls[0].filters[2].limit, 12);
    assert.equal((await load('Bakery')).length, 12);
    assert.equal(fallback, 1);
    const form = readFileSync('js/views/createOrderView.js', 'utf8');
    assert.doesNotMatch(form, /server refresh background=true/);
});

test('QR invoices use complete snapshots including zero prices and look up only missing legacy products after PIN', async function() {
    const calls = [];
    const products = (await loadModule('js/services/productService.js', {
        firebase: { db: {} }, [sdk]: firestore,
        firestoreRead: { async getDocsWithCache(q, options) {
            assert.equal(options.transient, true);
            calls.push(q.filters[0].value);
            return [];
        } }
    })).productService;
    const complete = { productId: 'included', name: 'Bread', unitPrice: 0, categoryName: 'Bread', imageUrl: '' };
    await products.getMissingInvoiceProducts([complete]);
    assert.equal(calls.length, 0);
    await products.getMissingInvoiceProducts([complete, { productId: 'legacy' }, { productId: 'legacy' }]);
    assert.deepEqual(Array.from(calls[0]), ['legacy']);
    const view = readFileSync('js/views/mobileInvoiceView.js', 'utf8');
    assert.doesNotMatch(view, /getAllProducts/);
    assert.ok(view.indexOf('qrService.validatePayload') < view.indexOf('settingsService.getInvoiceSettings'));
    assert.ok(view.indexOf('session = result;') < view.indexOf('getMissingInvoiceProducts'));
});
