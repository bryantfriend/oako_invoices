import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as firestore from 'firebase/firestore';
import * as helpers from '../js/core/workingOrders.js';
import * as invoiceLinkedOrders from '../js/core/invoiceLinkedOrders.js';
import { loadModule } from './helpers/load-isolated-module.mjs';

const projectId = 'demo-oako-working-orders';
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
assert.equal(process.env.GCLOUD_PROJECT, projectId);

test('signed-in staff sees legacy unpaid and recent rows under actual Firestore queries; no archive scan', async function() {
    firestore.setLogLevel('silent');
    var environment = await initializeTestEnvironment({
        projectId: projectId,
        firestore: { rules: await readFile('firebase/firestore.rules', 'utf8') }
    });
    var snapshotEntry;
    var dataQueries = [];
    var countQueries = [];
    var actor = { uid: 'fixture-staff' };
    var queue = {};
    var online = true;
    function createDate(day) { return firestore.Timestamp.fromMillis(Date.UTC(2024, 0, day)); }
    try {
        await environment.clearFirestore();
        await environment.withSecurityRulesDisabled(async function seed(context) {
            var db = context.firestore();
            var batch = firestore.writeBatch(db);
            batch.set(firestore.doc(db, 'users', actor.uid), { role: 'admin' });
            batch.set(firestore.doc(db, 'orders', 'old-unpaid'), { status: 'fullfilled', createdAt: createDate(0) });
            batch.set(firestore.doc(db, 'orders', 'undated-unpaid'), { status: 'fulfilled' });
            batch.set(firestore.doc(db, 'orders', 'missing-status'), { customerName: 'Missing status fixture' });
            batch.set(firestore.doc(db, 'orders', 'null-status'), { status: null });
            batch.set(firestore.doc(db, 'orders', 'explicit-archive'), { status: 'confirmed', archived: true });
            batch.set(firestore.doc(db, 'orders', 'legacy-archive'), { status: 'archived', previousStatus: 'pending' });
            batch.set(firestore.doc(db, 'orders_archive', 'cold-archive'), { status: 'pending' });
            batch.set(firestore.doc(db, 'orders', 'paid-staff-return'), {
                status: 'paid', returnRequested: true, createdAt: createDate(0),
                items: [{ productId: 'bread', quantity: 5, returnedQuantity: 1 }]
            });
            batch.set(firestore.doc(db, 'orders', 'paid-mobile-return'), {
                status: 'paid', createdAt: createDate(0), items: [{ productId: 'bread', quantity: 5 }]
            });
            batch.set(firestore.doc(db, 'invoices', 'mobile-return'), {
                status: 'return_pending', orderId: 'paid-mobile-return', returnRequested: true,
                returnItems: [{ productId: 'bread', quantity: 2 }]
            });
            batch.set(firestore.doc(db, 'invoices', 'archived-mobile-return'), {
                status: 'return_pending', orderId: 'cold-archive'
            });
            for (var n = 1; n <= 155; n++) {
                batch.set(firestore.doc(db, 'orders', 'paid-' + n), { status: 'paid', createdAt: createDate(n) });
            }
            await batch.commit();
        });
        var db = environment.authenticatedContext(actor.uid).firestore();
        var module = await loadModule('js/services/workingOrdersService.js', {
            firebase: { db: db, auth: { currentUser: actor } },
            store: { store: { getState: function() { return { currentUser: actor, authReady: true, isAdmin: true }; } } },
            workingOrders: helpers,
            invoiceLinkedOrders: invoiceLinkedOrders,
            offlineQueueService: { offlineQueueService: { getLocalEntitySnapshots: async function(_, owner) {
                assert.equal(owner, actor.uid);
                return queue;
            } } },
            offlineStatusService: { offlineStatusService: { canAttemptCloudRead: function() { return online; } } },
            offlineDexieDb: { openOfflineDexieDatabase: async function() {
                return { sessionRecords: {
                    get: async function() { return snapshotEntry; },
                    put: async function(entry) { snapshotEntry = entry; }
                } };
            } },
            firestoreServerRead: { readServerSnapshot: async function(ref) {
                dataQueries.push(ref);
                return firestore.getDocsFromServer(ref);
            } },
            'firebase-firestore': Object.assign({}, firestore, {
                getCountFromServer: function(ref) {
                    countQueries.push(ref);
                    return firestore.getCountFromServer(ref);
                }
            })
        });
        var result = await module.loadWorkingOrders();
        var ids = Array.from(result.rows, function id(row) { return row.id; });
        assert.equal(result.source, 'server');
        assert.equal(result.coverage, 'review', 'legacy fields missing from the query must not be certified complete');
        assert.ok(ids.includes('old-unpaid'));
        assert.ok(ids.includes('undated-unpaid'));
        assert.ok(ids.includes('paid-staff-return'));
        assert.ok(ids.includes('paid-mobile-return'));
        assert.ok(ids.includes('paid-155'));
        assert.ok(!ids.includes('paid-1'));
        assert.ok(!ids.includes('cold-archive'));
        assert.ok(!ids.includes('legacy-archive'));
        assert.ok(!ids.includes('explicit-archive'));
        assert.ok(!ids.includes('missing-status'));
        assert.equal(dataQueries.length, 5);
        assert.equal(countQueries.length, 2);
        assert.equal(snapshotEntry.recent.length, 150);
        assert.equal(snapshotEntry.unfinished.filter(function find(row) { return row.id === 'old-unpaid'; }).length, 1);
        assert.ok(snapshotEntry.unfinished.every(function noPaid(row) { return row.status !== 'paid'; }));
        assert.ok([...dataQueries, ...countQueries].every(function fromOrders(ref) {
            return ['orders', 'invoices'].includes(ref._query.path.canonicalString()); // Local fixture inspection only.
        }));

        online = false;
        queue = { 'local-draft': { status: 'draft', syncStatus: 'pending' } };
        var offline = await module.loadWorkingOrders({ forceRefresh: true });
        assert.equal(offline.source, 'saved');
        assert.ok(offline.rows.some(function find(row) { return row.id === 'local-draft'; }));
        assert.equal(dataQueries.length, 5);
        assert.equal((await module.getSavedWorkingOrder('undated-unpaid')).id, 'undated-unpaid');
    } finally {
        await environment.cleanup();
    }
});
