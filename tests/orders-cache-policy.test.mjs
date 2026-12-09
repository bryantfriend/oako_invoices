import assert from 'node:assert/strict';
import test from 'node:test';
import { runSingleFlight } from '../js/core/singleFlight.js';
import { loadModule } from './helpers/load-isolated-module.mjs';

const minute = 60 * 1000;
const orderId = 'order-1';
const originalOrder = { id: orderId, status: 'draft', isPrinted: true };
const invoice = { id: 'invoice-1', orderId };

function deferred() {
    var resolve;
    var promise = new Promise(function(register) { resolve = register; });
    return { promise, resolve };
}

function mockIntent(collectionName, actionName) {
    return function createIntent(actor, payload) {
        return { collectionName, actionName, payload };
    };
}

async function createHarness() {
    var now = Date.parse('2026-12-09T06:00:00Z');
    var disk = new Map();
    var cloud = { reads: 0, linkedReads: 0, source: 'server', rows: [originalOrder], pause: null };
    var account = { currentUser: { uid: 'staff-1' } };
    class TestDate extends Date {
        constructor(...args) {
            super(...(args.length ? args : [now]));
        }
        static now() {
            return now;
        }
    }
    var modules = {
        firebase: { auth: account },
        store: { store: { getState: function() { return { isAdmin: true }; } } },
        pipeline: {
            run: async function(intent) {
                var payload = intent.payload;
                var data = await payload.storeApi.processSessionIntent({
                    collectionName: intent.collectionName,
                    actionName: intent.actionName,
                    options: payload.options
                });
                return { ok: true, data };
            }
        },
        LoadOrdersIntent: { createLoadOrdersIntent: mockIntent('orders', 'load') },
        RefreshOrdersIntent: { createRefreshOrdersIntent: mockIntent('orders', 'refresh') },
        InvalidateOrdersCacheIntent: { createInvalidateOrdersCacheIntent: mockIntent('orders', 'invalidate') },
        LoadInvoicesIntent: { createLoadInvoicesIntent: mockIntent('invoices', 'load') },
        orderService: {
            orderService: {
                async getOrdersForInvoicePrintStatus() { cloud.linkedReads += 1; return cloud.rows; },
                async getAllOrders(options) {
                    cloud.reads += 1;
                    var rows = cloud.rows;
                    var source = cloud.source;
                    var pause = cloud.pause;
                    if (pause) {
                        pause.started.resolve();
                        await pause.resume.promise;
                    }
                    if (options && options.onReadSource) {
                        options.onReadSource(source);
                    }
                    return rows;
                }
            }
        },
        invoiceService: {
            invoiceService: {
                async getWorkingInvoices() { return [invoice]; },
                async getReturnedInvoicesForAnalytics() { return []; }
            }
        },
        customerService: { customerService: { async getAllCustomers() { return []; } } },
        productService: { productService: {} },
        settingsService: { settingsService: { async getInvoiceSettings() { return {}; } } },
        offlineDexieDb: {
            async openOfflineDexieDatabase() {
                return {
                    sessionRecords: {
                        async get(key) { return disk.get(key); },
                        async put(record) { disk.set(record.cacheKey, record); },
                        async delete(key) { disk.delete(key); }
                    }
                };
            }
        },
        firestoreRead: { async readCachedRowsAsync() { return []; } },
        singleFlight: { runSingleFlight }
    };
    var loaded = await loadModule('js/services/sessionDataStore.js', modules, { Date: TestDate });
    return {
        store: loaded.default,
        cloud,
        account,
        disk,
        advance: function(milliseconds) { now += milliseconds; }
    };
}

test('Orders reuse a fresh server snapshot across automatic refreshes and refresh on demand', async function() {
    var { store, cloud, advance } = await createHarness();
    var initial = await store.loadOrders();
    assert.equal(initial.records[0].id, orderId);
    assert.equal(cloud.reads, 1);

    advance(4 * minute);
    store.updateOrderRecord(orderId, { status: 'paid' }, 'local-payment');
    var cached = await store.refreshOrders({ background: true });
    assert.equal(cached.records[0].status, 'paid');
    assert.equal(cloud.reads, 1);

    advance(2 * minute);
    assert.equal(store.getOrdersSnapshot().shouldRefresh, true);
    await store.refreshOrders({ background: true });
    assert.equal(cloud.reads, 2);

    await store.refreshOrders({ forceRefresh: true });
    assert.equal(cloud.reads, 3);
});

test('an empty authoritative Orders snapshot hydrates from disk without a cloud read', async function() {
    var { store, cloud, advance } = await createHarness();
    cloud.rows = [];
    await store.loadOrders();
    assert.equal(cloud.reads, 1);

    advance(1 * minute);
    store.clearUserScopedMemory('reopen-session');
    var restored = await store.loadOrders();
    assert.equal(restored.records.length, 0);
    assert.equal(restored.meta.shouldRefresh, false);
    assert.equal(cloud.reads, 1);

    var invoices = await store.loadInvoices();
    assert.equal(invoices.records.length, 1);
    assert.equal(cloud.reads, 1);
});

test('an older disk snapshot still renders immediately and requests a background refresh', async function() {
    var { store, cloud, disk } = await createHarness();
    disk.set('session-v1:staff-1:orders', {
        rowsJson: JSON.stringify([originalOrder]),
        loadedAt: '2026-12-09T05:59:00Z'
    });

    var restored = await store.loadOrders();
    assert.equal(restored.records[0].id, orderId);
    assert.equal(restored.meta.shouldRefresh, true);
    assert.equal(cloud.reads, 0);

    await store.refreshOrders({ background: true });
    assert.equal(cloud.reads, 1);
});

test('an order edited before the first complete read does not defer that read', async function() {
    var { store, cloud } = await createHarness();
    store.updateOrderRecord('local-order', { status: 'draft' }, 'local-create');

    cloud.rows = [originalOrder, { id: 'local-order', status: 'draft' }];
    var result = await store.loadOrders();
    assert.equal(cloud.reads, 1);
    assert.equal(result.records.length, 2);
});

test('cold Invoices look up linked orders without duplicating an in-flight history read', async function() {
    var { store, cloud } = await createHarness();
    cloud.pause = { started: deferred(), resume: deferred() };
    var ordersPromise = store.loadOrders();
    await cloud.pause.started.promise;
    var invoicesPromise = store.loadInvoices();
    await new Promise(function(resolve) { setImmediate(resolve); });
    cloud.pause.resume.resolve();
    var [orders, invoices] = await Promise.all([ordersPromise, invoicesPromise]);

    assert.equal(cloud.reads, 1);
    assert.equal(cloud.linkedReads, 1);
    assert.equal(orders.records[0].id, orderId);
    assert.equal(invoices.records[0].isPrinted, true);
});

test('a cache fallback retains last known Orders and briefly backs off automatic reads', async function() {
    var { store, cloud, advance } = await createHarness();
    await store.loadOrders();
    advance(6 * minute);
    cloud.rows = [];
    cloud.source = 'cache';

    var fallback = await store.refreshOrders({ background: true });
    assert.equal(fallback.records[0].id, orderId);
    assert.equal(cloud.reads, 2);

    await store.refreshOrders({ background: true });
    assert.equal(cloud.reads, 2);

    advance(minute);
    cloud.source = 'server';
    var recovered = await store.refreshOrders({ background: true });
    assert.equal(recovered.records.length, 0);
    assert.equal(cloud.reads, 3);
});

test('a write made during a shared background refresh survives its older server response', async function() {
    var { store, cloud, advance } = await createHarness();
    await store.loadOrders();
    advance(6 * minute);
    cloud.pause = { started: deferred(), resume: deferred() };
    var first = store.refreshOrders({ background: true });
    await cloud.pause.started.promise;
    var second = store.refreshOrders({ background: true });
    store.updateOrderRecord(orderId, { archived: true }, 'local-archive');
    cloud.pause.resume.resolve();
    var [firstResult, secondResult] = await Promise.all([first, second]);

    assert.equal(firstResult.records[0].archived, true);
    assert.equal(secondResult.records[0].archived, true);
    assert.equal(cloud.reads, 2);
});

test('an in-flight read cannot replace a different account’s Orders snapshot', async function() {
    var { store, cloud, account } = await createHarness();
    var firstAccountRead = { started: deferred(), resume: deferred() };
    cloud.pause = firstAccountRead;
    var firstLoad = store.loadOrders().catch(function() {});
    await firstAccountRead.started.promise;

    account.currentUser = { uid: 'staff-2' };
    cloud.pause = null;
    cloud.rows = [{ id: 'order-for-staff-2' }];
    var currentAccountLoad = store.loadOrders();
    await new Promise(function(resolve) { setImmediate(resolve); });
    firstAccountRead.resume.resolve();
    var [currentLoad] = await Promise.all([currentAccountLoad, firstLoad]);

    assert.equal(currentLoad.records[0].id, 'order-for-staff-2');
    assert.equal(store.getOrdersSnapshot().records[0].id, 'order-for-staff-2');
    assert.equal(cloud.reads, 2);
});
