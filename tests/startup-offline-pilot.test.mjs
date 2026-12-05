import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { loadModule } from './helpers/load-isolated-module.mjs';
import * as offlineDexieDb from '../js/services/offlineDexieDb.js';
import * as syncRetryPolicy from '../js/services/syncRetryPolicy.js';
import { APP_CONFIG } from '../js/config.js';

test('a queued draft survives a new session and reaches the normal sync processor without Orders preload', async function() {
    var auth = { currentUser: { uid: 'offline-pilot-fixture-admin' } };
    var database = await offlineDexieDb.openOfflineDexieDatabase();
    var queueModules = {
        firebase: { auth: auth },
        config: { APP_CONFIG: APP_CONFIG },
        offlineDexieDb: offlineDexieDb,
        syncRetryPolicy: syncRetryPolicy,
        deviceIdService: { deviceIdService: { getDeviceId: async function() { return 'pilot-fixture-browser'; } } }
    };
    var firstSession = (await loadModule('js/services/offlineQueueService.js', queueModules)).offlineQueueService;
    var draft = { id: 'pilot-fixture-draft', workflowRequestId: 'pilot-req-001',
        createdBy: auth.currentUser.uid, status: 'draft', customerName: 'Synthetic customer',
        items: [{ productId: 'fixture-bread', quantity: 2 }], syncStatus: 'pending' };
    var queued = await firstSession.enqueue('createOrder', 'order', draft.id, {
        localOrderSnapshot: draft
    }, { intentId: 'pilot-fixture-intent' });
    assert.equal(queued.status, 'pending');
    assert.equal(await database.sessionRecords.count(), 0, 'no Orders or Invoices preload before queue persistence');

    database.close();
    var reopenedQueue = (await loadModule('js/services/offlineQueueService.js', queueModules)).offlineQueueService;
    var pending = await reopenedQueue.getLocalEntitySnapshots('order', auth.currentUser.uid);
    assert.equal(pending[draft.id].items[0].quantity, 2);
    assert.equal(Object.keys(await reopenedQueue.getLocalEntitySnapshots('order', 'other-fixture-user')).length, 0);

    var online = false;
    var writes = [];
    var status = {
        isOnline: function() { return online; },
        getSnapshot: function() { return { pendingCount: 1 }; },
        refresh: async function() {},
        setSyncing: function() {},
        setSyncError: function() {},
        setLastSuccessfulSyncAt: function() {}
    };
    var sync = (await loadModule('js/services/syncService.js', {
        firebase: { auth: auth, db: {} },
        offlineQueueService: { offlineQueueService: reopenedQueue },
        offlineStatusService: { offlineStatusService: status },
        googleSheetsService: { googleSheetsService: { syncOrderLifecycle: async function() {} } },
        'firebase-firestore': {
            doc: function(_, collection, id) { return [collection, id]; },
            getDoc: async function() { return { exists: function() { return false; } }; },
            serverTimestamp: function() { return new Date(0); },
            setDoc: async function(ref, data) { writes.push({ ref: ref, data: data }); }
        }
    }, { setInterval: setInterval, clearInterval: clearInterval })).syncService;
    assert.equal((await sync.processQueue()).synced, 0);
    assert.equal(writes.length, 0);
    assert.equal((await reopenedQueue.getQueueItem(queued.id)).status, 'pending');

    online = true;
    assert.equal((await sync.processQueue()).synced, 1);
    assert.equal((await sync.processQueue()).synced, 0);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].ref.join('/'), 'orders/' + draft.id);
    assert.equal(writes[0].data.customerName, draft.customerName);
    assert.equal(writes[0].data.items[0].quantity, 2);
    assert.equal((await reopenedQueue.getQueueItem(queued.id)).status, 'acknowledged');
    assert.equal(await database.sessionRecords.count(), 0, 'queue sync remained independent of history caching');
    database.close();
});

test('offline setup can still intentionally download Orders, Invoices and reference data', async function() {
    var calls = [];
    var online = false;
    function mark(name) { return async function() { calls.push(name); }; }
    function markOfflineRefresh(name) {
        return async function(options) { assert.equal(options.source, 'offline-cache-manager'); calls.push(name); };
    }
    var status = {
        canAttemptCloudRead: function() { return online; },
        getSnapshot: function() { return { online: online }; }
    };
    var service = (await loadModule('js/services/offlineCacheService.js', {
        firestoreRead: { getCachedRowsInfoAsync: async function() { return {}; }, readCachedRowsAsync: async function() { return []; } },
        offlineStatusService: { offlineStatusService: status },
        offlineQueueService: { offlineQueueService: { getSummary: async function() { return {}; } } },
        customerService: { customerService: { getAllCustomers: mark('customers') } },
        productService: { productService: { getAllProducts: mark('products'), getAllCategories: mark('categories') } },
        dashboardController: { dashboardController: { refreshDashboard: markOfflineRefresh('orders'), getCachedDashboard: function() { return null; } } },
        invoiceController: { invoiceController: { refreshInvoiceList: markOfflineRefresh('invoices'), getCachedInvoiceList: function() { return null; } } }
    })).offlineCacheService;
    assert.equal((await service.refreshOfflineData()).ok, false);
    assert.deepEqual(calls, []);
    online = true;
    assert.equal((await service.refreshOfflineData()).ok, true);
    assert.deepEqual(calls, ['customers', 'products', 'categories', 'orders', 'invoices']);
});
