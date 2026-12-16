import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load-isolated-module.mjs';

async function approvals(error) {
    const calls = [];
    const sdk = {
        collection: (_, name) => name, where: (...args) => args,
        orderBy: (...args) => args, limit: n => n, query: (...args) => args,
        async getDocs(args) {
            calls.push(args);
            if (error && args.at(-1) === 1) throw error;
            const records = args.at(-1) === 1 ? [2] : [1, 2];
            return { docs: records.map(n => ({ id: String(n), exists: () => true, data: () => ({ createdAt: new Date(n) }) })) };
        }
    };
    const { invoiceApprovalService } = await loadModule('js/services/invoiceApprovalService.js', {
        'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js': sdk
    });
    return { calls, service: invoiceApprovalService };
}

test('invoice banner requests just the newest approval link', async () => {
    const { calls, service } = await approvals();
    assert.equal((await service.getLatestApprovalLinkForInvoice('abc')).id, '2');
    assert.deepEqual(calls, [['invoiceApprovalLinks', ['invoiceId', '==', 'abc'], ['createdAt', 'desc'], 1]]);
});

test('missing index keeps the approval banner working without repeated index attempts', async () => {
    const { calls, service } = await approvals({ code: 'failed-precondition', message: 'Query requires an index' });
    for (const id of ['abc', 'def']) assert.equal((await service.getLatestApprovalLinkForInvoice(id)).id, '2');
    assert.deepEqual(calls.map(args => args.at(-1)), [1, 25, 25]);
});

test('authorization failures never trigger another approval read', async () => {
    const { calls, service } = await approvals({ code: 'permission-denied' });
    await assert.rejects(service.getLatestApprovalLinkForInvoice('abc'), { code: 'permission-denied' });
    assert.equal(calls.length, 1);
});
