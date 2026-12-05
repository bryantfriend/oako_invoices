// Keep the invoice print-status join bounded to the orders shown by the invoice list.
var ORDER_ID_BATCH_SIZE = 30;
var ORDER_LOOKUP_WORKERS = 3;

export function getInvoiceOrderIds(invoices) {
    var ids = new Set();
    (invoices || []).forEach(function(invoice) {
        var id = invoice && invoice.orderId;
        if (typeof id !== 'string' || !id.trim() || id.indexOf('/') !== -1 || id === '.' || id === '..') return;
        ids.add(id);
    });
    return Array.from(ids);
}

export async function readInvoiceOrderGroups(ids, readCurrent, readArchive, assertOwner) {
    var batches = [];
    var offset = 0;
    while (offset < ids.length) {
        batches.push(ids.slice(offset, offset + ORDER_ID_BATCH_SIZE));
        offset += ORDER_ID_BATCH_SIZE;
    }

    var nextBatch = 0;
    var currentRows = [];
    var archiveRows = [];
    var failed = false;
    async function readBatch() {
        while (!failed && nextBatch < batches.length) {
            var batch = batches[nextBatch];
            nextBatch += 1;
            try {
                assertOwner();
                var current = await readCurrent(batch);
                assertOwner();
                var foundIds = new Set(current.map(function(order) { return order.id; }));
                var missing = batch.filter(function(id) { return !foundIds.has(id); });
                var archived = missing.length ? await readArchive(missing) : [];
                assertOwner();
                currentRows = currentRows.concat(current);
                archiveRows = archiveRows.concat(archived);
            } catch (error) {
                failed = true;
                throw error;
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(ORDER_LOOKUP_WORKERS, batches.length) }, readBatch));
    return { current: currentRows, archive: archiveRows };
}
