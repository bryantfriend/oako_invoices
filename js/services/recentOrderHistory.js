import { db } from '../core/firebase.js';
import { collection, query, where, orderBy, limit } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';
import { normalizeArchivedRecord } from '../core/archiveRecordHelpers.js';
import { getDocsWithCache, getReferenceOwner } from '../core/firestoreRead.js';
import { orderService } from './orderService.js';

const RECENT_ORDER_LIMIT = 12;
const requests = new Map();

async function readHistory(owner, name) {
    var rows;
    try {
        var recentQuery = query(collection(db, 'orders'),
            where('customerName', '==', name), orderBy('createdAt', 'desc'), limit(RECENT_ORDER_LIMIT));
        rows = await getDocsWithCache(recentQuery, {
            collectionName: 'orders', cacheKey: 'orders:recent:' + name, timeoutMs: 15000
        });
    } catch (error) {
        // Older deployments may still be building the composite index.
        if (error.code !== 'failed-precondition' || owner !== getReferenceOwner()) throw error;
        rows = await orderService.getOrdersByCustomerName(name);
    }
    if (owner !== getReferenceOwner()) return [];
    return rows.slice(0, RECENT_ORDER_LIMIT).map(function normalizeRow(row) {
        return normalizeArchivedRecord(row, 'draft');
    });
}

// One selection supplies the usual basket, eight prices and twelve return samples.
// Coalesce simultaneous handlers, but always allow an explicit later refresh.
export function loadRecentCustomerOrders(customerName) {
    var name = String(customerName || '').trim();
    var owner = getReferenceOwner();
    if (!name || !owner) return Promise.resolve([]);
    var key = JSON.stringify([owner, name]);
    if (requests.has(key)) return requests.get(key);
    var pending = readHistory(owner, name).finally(function release() {
        requests.delete(key);
    });
    requests.set(key, pending);
    return pending;
}
