import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../js/services/bulkInvoicePrintService.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace('export const bulkInvoicePrintService', 'const bulkInvoicePrintService')
    .replace('export default bulkInvoicePrintService;', '');

function harness(invoices) {
    var sheets = [[]];
    var opened = 0;
    var pdf = {
        getNumberOfPages: function() { return sheets.length; },
        deletePage: function(number) { sheets.splice(number - 1, 1); },
        addPage: function() { sheets.push([]); },
        setProperties: function() {},
        addImage: function(canvas) { sheets[sheets.length - 1].push(canvas); },
        internal: { pageSize: { getWidth: function() { return 210; }, getHeight: function() { return 297; } } },
        setDrawColor: function() {}, setLineDashPattern: function() {}, line: function() {}
    };
    var context = vm.createContext({
        console: { info: function() {}, error: function() {} },
        settingsService: { getInvoiceSettings: async function() { return {}; } },
        preparePrintSettings: async function() { return {}; },
        syncSupportService: { recordIssue: async function() {} },
        sessionDataStore: {
            getInvoicesSnapshot: function() { return { records: invoices }; },
            updateInvoiceRecord: function() {}
        },
        invoiceService: {
            getInvoicesByOrderIds: async function() { throw new Error('sync unavailable'); },
            getInvoiceByOrderId: async function() { throw new Error('sync unavailable'); }
        },
        qrService: {
            ensureInvoiceToken: async function() { throw new Error('token sync failed'); },
            generateQrDataUrl: async function() { return 'data:image/png;base64,test'; }
        },
        buildInvoicePrintPages: function(options) { return options.invoice.pages; }
    });
    vm.runInContext(source, context);
    context.createPdf = function() { return pdf; };
    context.capturePage = async function(label) {
        if (label === 'broken') throw new Error('image failed');
        return label;
    };
    context.createRotatedHalfCanvas = function(canvas) { return canvas; };
    context.yieldToBrowser = async function() {};
    context.openPdfBlob = function(pdf, filename, popup, images) {
        opened += 1;
        return { previewImages: Array.from(images) };
    };
    return { context: context, sheets: sheets, opened: function() { return opened; } };
}
function invoice(id, overrides) {
    return Object.assign({ id: id, orderId: id, invoiceNumber: id, items: [], secureToken: 'token', pages: [id] }, overrides);
}

test('detail two-up PDFs use current invoice snapshots instead of stale cache or cloud lookups', async function() {
    var h = harness([invoice('order', { pages: ['old-items'] })]);
    var current = invoice('order', { pages: ['updated-page-1', 'updated-page-2'] });
    var result = await h.context.generateCombinedPdf(['order'], 'two-up-portrait', {}, { invoiceSnapshots: [current] });
    assert.deepEqual(h.sheets, [['updated-page-1', 'updated-page-1'], ['updated-page-2', 'updated-page-2']]);
    assert.deepEqual(result.previewImages, current.pages);
    assert.equal(result.includedInvoices[0], current);
    assert.equal(h.opened(), 1);

    var uncached = harness([]);
    await uncached.context.generateCombinedPdf(['order'], 'two-up-portrait', {}, { invoiceSnapshots: [current] });
    assert.deepEqual(uncached.sheets, h.sheets);
});

for (const layout of ['full', 'two-up-portrait']) {
    test('Quick Print skips sync and data failures and removes partial invoices: ' + layout, async function() {
        var invoices = [invoice('token-failure', { secureToken: '' }), invoice('good'), invoice('partial', { pages: ['partial-page', 'broken'] }), invoice('invalid', { items: null }), invoice('last', { syncStatus: 'error' })];
        var h = harness(invoices);
        var result = await h.context.generateCombinedPdf(['token-failure', 'good', 'partial', 'invalid', 'missing', 'last'], layout, {}, {});
        assert.equal(result.invoiceCount, 2);
        assert.equal(result.failedInvoices.length, 4);
        assert.deepEqual(Array.from(result.includedInvoices, function(record) { return record.id; }), ['good', 'last']);
        assert.match(result.failedInvoices.join(';'), /token sync failed/);
        assert.match(result.failedInvoices.join(';'), /Order missing: sync unavailable/);
        assert.deepEqual(h.sheets, layout === 'full' ? [['good'], ['last']] : [['good', 'good'], ['last', 'last']]);
        assert.deepEqual(result.previewImages, ['good', 'last']);
        assert.equal(h.opened(), 1);
        assert.equal(h.context.isGenerationActive(), false);
    });
}

test('Quick Print fails clearly without opening an empty PDF when every invoice fails', async function() {
    var h = harness([invoice('bad', { secureToken: '' })]);
    await assert.rejects(h.context.generateCombinedPdf(['bad'], 'full', {}, {}), /token sync failed/);
    assert.equal(h.opened(), 0);
    assert.equal(h.context.isGenerationActive(), false);
});

for (const layout of ['full', 'two-up-portrait']) {
    test('Quick Print prepares a new saved order and preserves cached invoices: ' + layout, async function() {
        var h = harness([invoice('cached')]);
        var prepared = [];
        var linked = [];
        h.context.invoiceService.getInvoicesByOrderIds = async function() { return []; };
        h.context.invoiceService.preparePrintableInvoice = async function(id, snapshot, options) {
            prepared.push(id);
            assert.equal(snapshot.id, 'new-order');
            assert.equal(options.source, 'orders-quick-print');
            return { ok: true, data: { invoice: invoice(id, { syncState: 'offline_created' }) } };
        };
        h.context.sessionDataStore.updateOrderRecord = function(id, patch) { linked.push([id, patch.invoiceGenerated]); };
        var result = await h.context.generateCombinedPdf(['new-order', 'cached'], layout, {}, {
            orderSnapshots: [{ id: 'new-order', invoiceGenerated: false, items: [] }]
        });
        assert.equal(result.invoiceCount, 2);
        assert.equal(result.failedInvoices.length, 0);
        assert.deepEqual(prepared, ['new-order']);
        assert.deepEqual(linked, [['new-order', true]]);
        assert.equal(h.opened(), 1);
    });
}

test('a missing invoice preparation failure and unavailable diagnostics cannot stop other invoices', async function() {
    var h = harness([invoice('cached')]);
    h.context.console.warn = function() {};
    h.context.invoiceService.getInvoicesByOrderIds = async function() { return []; };
    h.context.invoiceService.preparePrintableInvoice = async function() { throw new Error('Order still needs correction'); };
    h.context.syncSupportService.recordIssue = async function() { throw new Error('Storage unavailable'); };
    var result = await h.context.generateCombinedPdf(['new-order', 'cached'], 'full', {}, {});
    assert.equal(result.invoiceCount, 1);
    assert.match(result.failedInvoices[0], /Order still needs correction/);
    assert.deepEqual(h.sheets, [['cached']]);
});

test('failed invoice lookups are reported rather than treated as permission to create another invoice', async function() {
    var h = harness([invoice('cached')]);
    h.context.invoiceService.preparePrintableInvoice = async function() { assert.fail('Uncertain lookup must not create an invoice'); };
    var result = await h.context.generateCombinedPdf(['unavailable', 'cached'], 'full', {}, {});
    assert.equal(result.invoiceCount, 1);
    assert.match(result.failedInvoices[0], /sync unavailable/);
});

test('Windows Quick Print skips raster capture and keeps incomplete invoices visible without confirming paper', async function() {
    var h = harness([invoice('cached'), invoice('invalid', { secureToken: '' })]);
    var nativeRecords;
    var nativeOptions;
    h.context.window = { desktopApp: {} };
    h.context.createPdf = function() { assert.fail('Windows printing must not construct a raster PDF'); };
    h.context.capturePage = function() { assert.fail('Windows printing must not capture canvases'); };
    h.context.showNativeInvoicePrint = async function(popup, records, settings, options) {
        nativeRecords = records;
        nativeOptions = options;
        return { pageCount: 1 };
    };
    var result = await h.context.generateCombinedPdf(['cached', 'invalid'], 'two-up-portrait', {}, { previewWindow: {} });
    assert.equal(result.nativePrint, true);
    assert.equal(result.invoiceCount, 1);
    assert.equal(nativeRecords[0].id, 'cached');
    assert.equal(nativeOptions.preparedLanguage, 'en');
    assert.equal(nativeOptions.preparedPages.length, 1);
    assert.equal(nativeOptions.preparedPages[0][0], 'cached');
    assert.equal(nativeOptions.autoPrint, false);
    assert.equal(nativeOptions.layout, 'two-up-portrait');
    assert.equal(nativeOptions.skippedInvoices.length, 1);
    assert.equal(h.opened(), 0);
});

test('Windows delivery run stops before printing when a selected invoice cannot be prepared', async function() {
    var h = harness([invoice('cached'), invoice('invalid', { secureToken: '' })]);
    h.context.window = { desktopApp: {} };
    h.context.showNativeInvoicePrint = async function() { assert.fail('No partial delivery run may reach a printer'); };
    await assert.rejects(h.context.generateCombinedPdf(['cached', 'invalid'], 'full', {}, { deliveryRun: true }), /Delivery run stopped before printing/);
    assert.equal(h.context.isGenerationActive(), false);
    assert.equal(h.opened(), 0);
});

test('two-up encodes the rotated page once and draws both copies', function() {
    const h = harness([]);
    let rotations = 0;
    let encodes = 0;
    h.context.createRotatedHalfCanvas = () => {
        rotations++;
        return { toDataURL() { encodes++; return 'jpeg'; } };
    };
    const page = {};
    h.context.addTwoUpSheet(h.context.createPdf(), page, page, false);
    assert.equal(rotations, 1);
    assert.equal(encodes, 1);
    assert.deepEqual(h.sheets, [['jpeg', 'jpeg']]);
});
