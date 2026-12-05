import { normalizeArchivedRecord } from './archiveRecordHelpers.js';
import { getMillis } from './orderRecordHelpers.js';

export const WORKING_ORDERS_RECENT_LIMIT = 150;
export const WORKING_ORDERS_CLOSED_STATUSES = Object.freeze(['paid', 'cancelled']);

export function isWorkingOrdersPilot(browser) {
    if (!browser || !browser.location || browser.desktopApp) return false;
    if (!/^https?:$/.test(browser.location.protocol)) return false;
    var parameters = new URLSearchParams(browser.location.search || '');
    var values = parameters.getAll('workingOrders');
    return values.length === 1 && values[0] === '1' && !parameters.has('liveOrderStreams');
}

export function getWorkingOrdersCoverage(totalCount, closedCount, unfinishedCount) {
    if (!Number.isInteger(totalCount) || !Number.isInteger(closedCount) || !Number.isInteger(unfinishedCount)
        || totalCount < 0 || closedCount < 0 || unfinishedCount < 0) return 'unchecked';
    if (totalCount === closedCount + unfinishedCount) return 'matched';
    return 'review';
}

function getRowUpdateTime(row) {
    return Math.max(getMillis(row.updatedAt), getMillis(row.localUpdatedAt), getMillis(row.createdAt));
}

function addNewestRows(byId, rows) {
    rows.forEach(function addRow(row) {
        if (!row || typeof row.id !== 'string' || !row.id) return;
        var current = byId.get(row.id);
        if (!current || getRowUpdateTime(row) >= getRowUpdateTime(current)) byId.set(row.id, row);
    });
}

export function mergeWorkingOrders(recent, unfinished, pending) {
    var byId = new Map();
    addNewestRows(byId, recent || []);
    addNewestRows(byId, unfinished || []);
    Object.keys(pending || {}).forEach(function overlay(id) {
        // Local draft/return/archive changes take precedence until the existing queue syncs.
        byId.set(id, Object.assign({}, byId.get(id) || {}, pending[id], { id: id }));
    });

    return Array.from(byId.values()).map(function normalize(row) {
        return normalizeArchivedRecord(row, 'draft');
    }).filter(function includeActive(row) {
        return row.archived !== true;
    }).sort(function newest(first, second) {
        return getMillis(second.createdAt) - getMillis(first.createdAt)
            || getMillis(second.orderDate) - getMillis(first.orderDate)
            || first.id.localeCompare(second.id);
    });
}
