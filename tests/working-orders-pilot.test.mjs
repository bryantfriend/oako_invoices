import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as helpers from '../js/core/workingOrders.js';
import * as invoiceLinkedOrders from '../js/core/invoiceLinkedOrders.js';
import { loadModule } from './helpers/load-isolated-module.mjs';

function createRow(id, status, fields) {
    return Object.assign({ id: id, status: status }, fields || {});
}

function browser(search, extras) {
    return Object.assign({ location: { protocol: 'https:', search: search } }, extras || {});
}

test('worklist selects only explicit browser opt-in, never desktop or the full-stream experiment', function() {
    assert.equal(helpers.isWorkingOrdersPilot(browser('')), false);
    assert.equal(helpers.isWorkingOrdersPilot(browser('?workingOrders=1')), true);
    assert.equal(helpers.isWorkingOrdersPilot(browser('?workingOrders=1&liveOrderStreams=0')), false);
    assert.equal(helpers.isWorkingOrdersPilot(browser('?workingOrders=1&workingOrders=1')), false);
    assert.equal(helpers.isWorkingOrdersPilot(browser('?workingOrders=1', { desktopApp: {} })), false);
});

test('merge keeps older unpaid and legacy undated statuses, prefers fresh updates and overlays drafts', function() {
    var recent = [
        createRow('overlap', 'fulfilled', { updatedAt: '2026-12-01', items: [{ returnedQuantity: 0 }] }),
        createRow('recent-paid', 'paid'), createRow('archive', 'paid', { archived: true }),
        createRow('queued-archive', 'confirmed')
    ];
    var unfinished = [
        createRow('older-unpaid', 'fullfilled', { createdAt: '2023-01-01' }),
        createRow('undated', 'fulfilled'),
        createRow('legacy-archived', 'archived', { previousStatus: 'confirmed' }),
        createRow('overlap', 'partially_returned', { updatedAt: '2026-12-02', items: [{ returnedQuantity: 2 }] })
    ];
    var pending = {
        'queued-archive': { archived: true },
        'new-draft': { status: 'draft', syncStatus: 'pending' }
    };
    var rows = helpers.mergeWorkingOrders(recent, unfinished, pending);
    assert.deepEqual(rows.map(function id(row) { return row.id; }).sort(),
        ['new-draft', 'older-unpaid', 'overlap', 'recent-paid', 'undated']);
    assert.equal(rows.find(function match(row) { return row.id === 'overlap'; }).items[0].returnedQuantity, 2);
});

test('coverage comparison is conservative when aggregate results are missing or unaccounted', function() {
    assert.equal(helpers.getWorkingOrdersCoverage(15, 5, 10), 'matched');
    assert.equal(helpers.getWorkingOrdersCoverage(15, 4, 10), 'review');
    assert.equal(helpers.getWorkingOrdersCoverage(15, 6, 10), 'review');
    assert.equal(helpers.getWorkingOrdersCoverage(null, 5, 10), 'unchecked');
});

async function createHarness() {
    var entries = new Map();
    var calls = [];
    var auth = { currentUser: { uid: 'staff-a' } };
    var online = true;
    var verified = true;
    var beforeRow;
    var nextError;
    var queued = { 'staff-a': { local: createRow('local', 'draft', { syncStatus: 'pending' }) } };
    var records = {
        recent: [createRow('recent', 'paid')],
        unfinished: [createRow('unpaid', 'fulfilled')],
        flaggedReturns: [createRow('old-paid-with-staff-return', 'paid', { returnRequested: true })],
        pendingReturns: [{ id: 'mobile-return', orderId: 'old-paid-with-external-return' }],
        linkedReturns: [createRow('old-paid-with-external-return', 'paid')]
    };
    var database = { sessionRecords: {
        get: async function(key) { return entries.get(key); },
        put: async function(value) { entries.set(value.cacheKey, value); }
    } };
    var modules = {
        firebase: { auth: auth, db: {} },
        store: { store: { getState: function() {
            return { authReady: verified, isAdmin: verified, currentUser: auth.currentUser };
        } } },
        workingOrders: helpers,
        invoiceLinkedOrders: invoiceLinkedOrders,
        offlineStatusService: { offlineStatusService: { canAttemptCloudRead: function() { return online; } } },
        offlineDexieDb: { openOfflineDexieDatabase: async function() { return database; } },
        offlineQueueService: { offlineQueueService: { getLocalEntitySnapshots: async function(kind, owner) {
            assert.equal(kind, 'order');
            assert.ok(owner);
            return queued[owner] || {};
        } } },
        'firebase-firestore': {
            collection: function(_, name) { return { name: name }; },
            query: function(base, ...constraints) { return Object.assign({}, base, { constraints: constraints }); },
            orderBy: function(field, direction) { return { field: field, direction: direction }; },
            limit: function(size) { return { size: size }; },
            documentId: function() { return '__name__'; },
            where: function(field, operator, values) { return { field: field, operator: operator, values: values }; },
            getCountFromServer: async function(ref) {
                calls.push(['count', ref]);
                return { data: function() { return { count: ref.constraints ? 1 : 3 }; } };
            }
        },
        firestoreServerRead: { readServerSnapshot: async function(ref) {
            calls.push(['rows', ref]);
            if (beforeRow) await beforeRow();
            if (nextError) throw nextError;
            var constraint = ref.constraints[0];
            var rows = records.recent;
            if (constraint.operator === 'not-in') rows = records.unfinished;
            if (constraint.field === 'returnRequested') rows = records.flaggedReturns;
            if (ref.name === 'invoices') rows = records.pendingReturns;
            if (constraint.field === '__name__') rows = records.linkedReturns;
            return { docs: rows.map(function(row) {
                return { id: row.id, data: function() { return Object.assign({}, row, { id: 'bad-imported-id' }); } };
            }) };
        } }
    };
    var service = await loadModule('js/services/workingOrdersService.js', modules);
    return {
        service: service, entries: entries, calls: calls, auth: auth, modules: modules,
        setOnline: function(value) { online = value; },
        setVerified: function(value) { verified = value; },
        setReadError: function(value) { nextError = value; },
        onRead: function(value) { beforeRow = value; }
    };
}

test('working read uses two query shapes, skips archive, and caches only by staff UID', async function() {
    var harness = await createHarness();
    var result = await harness.service.loadWorkingOrders();
    assert.equal(result.source, 'server');
    assert.equal(result.coverage, 'review');
    assert.deepEqual(Array.from(result.rows, function(row) { return row.id; }).sort(), ['local', 'old-paid-with-external-return', 'old-paid-with-staff-return', 'recent', 'unpaid']);
    assert.deepEqual(harness.calls.map(function(call) { return [call[0], call[1].name, call[1].constraints]; }), [
        ['count', 'orders', undefined],
        ['count', 'orders', [{ field: 'status', operator: 'in', values: ['paid', 'cancelled'] }]],
        ['rows', 'orders', [{ field: 'createdAt', direction: 'desc' }, { size: 150 }]],
        ['rows', 'orders', [{ field: 'status', operator: 'not-in', values: ['paid', 'cancelled'] }]],
        ['rows', 'orders', [{ field: 'returnRequested', operator: '==', values: true }]],
        ['rows', 'invoices', [{ field: 'status', operator: '==', values: 'return_pending' }]],
        ['rows', 'orders', [{ field: '__name__', operator: 'in', values: ['old-paid-with-external-return'] }]]
    ]);
    assert.deepEqual(Array.from(harness.entries.keys()), ['working-orders-v2:staff-a']);
    assert.equal(JSON.stringify(harness.entries.get('working-orders-v2:staff-a')).includes('"local"'), false,
        'pending queue state must not be baked into server projection');
    assert.equal(harness.calls.length, 7);
    assert.equal((await harness.service.loadWorkingOrders()).source, 'saved');
    assert.equal(harness.calls.length, 7);
});

test('a reopened offline staff profile reads its snapshot and overlays its own durable queue; another has none', async function() {
    var harness = await createHarness();
    await harness.service.loadWorkingOrders();
    harness.setOnline(false);
    var reopened = await loadModule('js/services/workingOrdersService.js', harness.modules);
    var result = await reopened.loadWorkingOrders();
    assert.equal(result.source, 'saved');
    assert.equal((await reopened.getSavedWorkingOrder('unpaid')).id, 'unpaid');
    assert.equal(result.rows.some(function match(row) { return row.id === 'local'; }), true);
    harness.auth.currentUser = { uid: 'staff-b' };
    assert.equal((await reopened.loadWorkingOrders()).source, 'device-queue-only');
    assert.equal((await reopened.loadWorkingOrders()).rows.length, 0);
    assert.equal(await reopened.getSavedWorkingOrder('unpaid'), null);
    harness.setVerified(false);
    assert.throws(function() { reopened.loadWorkingOrders(); }, { code: 'unauthenticated' });
});

test('server access denial must not return old rows and account changes cannot publish an in-flight snapshot', async function() {
    var harness = await createHarness();
    await harness.service.loadWorkingOrders();
    harness.setReadError(Object.assign(new Error('role removed'), { code: 'permission-denied' }));
    await assert.rejects(harness.service.loadWorkingOrders({ forceRefresh: true }), { code: 'permission-denied' });
    harness.setReadError(null);
    harness.entries.clear();
    harness.onRead(function switchAccount() { harness.auth.currentUser = { uid: 'staff-b' }; });
    await assert.rejects(harness.service.loadWorkingOrders({ forceRefresh: true }), { code: 'unauthenticated' });
    assert.equal(harness.entries.size, 0);
});

test('browser pilot does not seed full history; explicit history request uses original controller', async function() {
    var fullReads = 0;
    var window = browser('?workingOrders=1');
    var controller = await loadModule('js/controllers/dashboardController.js', {
        workingOrders: helpers,
        invoiceLinkedOrders: invoiceLinkedOrders,
        sessionDataStore: { async loadOrders() { fullReads += 1; return { meta: { cacheHit: true }, records: [] }; } },
        productReconciliationService: { productReconciliationService: {
            getContext() { return { products: ['fixture'] }; },
            projectRecords(rows) { return rows; }
        } },
        statsService: { statsService: {} }
    }, { window: window });
    controller.dashboardController.calculateMetrics = function() { return {}; };
    assert.equal(await controller.dashboardController.loadDashboard({ source: 'startup-preload' }), null);
    assert.equal(fullReads, 0);
    await controller.dashboardController.loadDashboard({ source: 'orders-view' });
    assert.equal(fullReads, 1);
    var source = await readFile(new URL('../js/views/workingOrdersView.js', import.meta.url), 'utf8');
    assert.match(source, /url\.searchParams\.delete\('workingOrders'\);/);
    assert.match(source, /router\.handleLocationChange\(\)/);
});

test('the existing targeted order detail reflects staff and external invoice return mirrors without history reads', async function() {
    var invoiceItem = null;
    var orderReads = [];
    var linkedInvoiceReads = [];
    var module = await loadModule('js/controllers/orderDetailController.js', {
        orderService: { orderService: { getOrderById: async function(id) {
            orderReads.push(id);
            return createRow(id, 'fulfilled', { items: [{ lineItemId: 'line-id', productId: 'bread', quantity: 5 }] });
        } } },
        invoiceService: { invoiceService: { getInvoiceByOrderId: async function(id) {
            linkedInvoiceReads.push(id);
            return invoiceItem ? { items: [invoiceItem], returnSummary: { totalReturnedQuantity: invoiceItem.returnedQuantity } } : null;
        } } }
    });
    var detail = module.orderDetailController;
    assert.equal((await detail.loadOrder('older-unpaid')).items[0].returnedQuantity, undefined);
    invoiceItem = { lineItemId: 'line-id', productId: 'bread', returnedQuantity: 1 };
    assert.equal((await detail.loadOrder('older-unpaid')).items[0].returnedQuantity, 1);
    invoiceItem = { lineItemId: 'line-id', productId: 'bread', returnedQuantity: 3 };
    var mobileMirror = await detail.loadOrder('older-unpaid');
    assert.equal(mobileMirror.items[0].returnedQuantity, 3);
    assert.equal(mobileMirror.returnSummary.totalReturnedQuantity, 3);
    assert.deepEqual(orderReads, ['older-unpaid', 'older-unpaid', 'older-unpaid']);
    assert.deepEqual(linkedInvoiceReads, orderReads);
});
