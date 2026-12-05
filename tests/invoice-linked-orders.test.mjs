import test from 'node:test';
import assert from 'node:assert/strict';
import { getInvoiceOrderIds, readInvoiceOrderGroups } from '../js/core/invoiceLinkedOrders.js';

test('visible invoice order IDs are unique and omit malformed references', function() {
    assert.deepEqual(getInvoiceOrderIds([
        { orderId: 'o-1' }, { orderId: 'o-1' }, null, { orderId: 'path/other' },
        { orderId: '..' }, { orderId: ' ' }, { orderId: 10 }, { orderId: 'legacy' }
    ]), ['o-1', 'legacy']);
});

test('lookups use bounded batches and only check archive for missing order IDs', async function() {
    var ids = Array.from({ length: 300 }, function(_, index) { return 'order-' + index; });
    var currentReads = [];
    var archiveReads = [];
    var result = await readInvoiceOrderGroups(ids, async function(batch) {
        currentReads.push(batch);
        return batch.filter(function(id) { return id !== 'order-35'; }).map(function(id) { return { id: id, isPrinted: true }; });
    }, async function(batch) {
        archiveReads.push(batch);
        return [{ id: 'order-35', isPrinted: true }];
    }, function() {});
    assert.equal(currentReads.length, 10);
    assert.ok(currentReads.every(function(batch) { return batch.length <= 30; }));
    assert.equal(new Set(currentReads.flat()).size, 300);
    assert.deepEqual(archiveReads, [['order-35']]);
    assert.equal(result.current.length, 299);
    assert.equal(result.archive[0].isPrinted, true);
});

test('empty invoice list makes no order request', async function() {
    var never = function() { assert.fail('order read was attempted'); };
    assert.deepEqual(await readInvoiceOrderGroups([], never, never, never), { current: [], archive: [] });
});

test('permission failures and account switches do not become not-printed results', async function() {
    var never = function() { assert.fail('archive fallback was attempted'); };
    var error = new Error('permission denied');
    await assert.rejects(readInvoiceOrderGroups(['o-1'], async function() { throw error; }, never, function() {}), error);
    var currentOwner = 'expected';
    await assert.rejects(readInvoiceOrderGroups(['o-1'], async function() {
        currentOwner = 'other';
        return [];
    }, never, function() { assert.equal(currentOwner, 'expected'); }), /expected/);
});
