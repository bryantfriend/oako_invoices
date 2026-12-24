import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

var bulkSource = fs.readFileSync(new URL('../js/services/bulkInvoicePrintService.js', import.meta.url), 'utf8');
function section(source, start, end) { return source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start))); }

test('individual two-up sheets duplicate each paginated page from one render', function() {
    var source = fs.readFileSync(new URL('../js/views/invoiceView.js', import.meta.url), 'utf8');
    var calls = 0;
    var context = vm.createContext({
        is2UpMode: true, currentPage: 1, currentLang: 'en',
        renderDocument: function() { calls += 1; return ['<p>Items 1–7</p>', '<p>Items 8–14</p>']; }
    });
    vm.runInContext('(function renderSheets() {\n' + section(source, "        let finalHtml = '';", '        container.innerHTML = `') + '\nglobalThis.html = finalHtml;\n}());', context);
    assert.equal(calls, 1);
    var halves = Array.from(context.html.matchAll(/class="sheet-half">(.*?)<\/div>/g)).map(function(match) { return match[1]; });
    assert.deepEqual(halves, ['<p>Items 1–7</p>', '<p>Items 1–7</p>', '<p>Items 8–14</p>', '<p>Items 8–14</p>']);
});

test('rotated copies are contained so physical page breaks cannot fragment their unrotated contents', function() {
    var individual = fs.readFileSync(new URL('../js/views/invoiceView.js', import.meta.url), 'utf8');
    var printCss = individual.slice(individual.indexOf('@media print {', individual.indexOf('const refreshBody =')));
    assert.match(printCss, /\.sheet-half\s*\{[^}]*contain:\s*strict\s*!important/);
    var native = fs.readFileSync(new URL('../js/services/nativeInvoicePrintService.js', import.meta.url), 'utf8');
    var context = vm.createContext({ escapeHtml: String });
    vm.runInContext(section(native, 'export function buildNativePrintDocument(', 'async function waitForPrintAssets(').replace('export function', 'function'), context);
    var document = context.buildNativePrintDocument(['<p>Page one</p>', '<p>Page two</p>'], 'two-up-portrait', '/', 'a4');
    assert.match(document, /\.print-slot\{[^}]*contain:strict/);
});

test('invoice pages repeat complete details and identical copies with bounded item pagination', async function() {
    globalThis.localStorage = { getItem: function() { return 'en'; } };
    var template = await import('../js/services/invoicePrintTemplate.js');
    for (var count of [0, 7, 8, 15, 41]) {
        var invoice = {
            invoiceNumber: 'INV-2026-000697', customerName: 'Repeated customer',
            customerAddress: 'Repeated address', notes: 'Repeated invoice note',
            invoiceQrDataUrl: 'data:image/png;base64,test', totalAmount: 1437,
            items: Array.from({ length: count }, function(value, index) {
                return { name: 'Product-' + index + '-end', quantity: 2, price: 92, weight: '300g' };
            })
        };
        var options = { invoice: invoice, settings: { invoiceItemsPerPage: 30, bankInfo: 'Repeated bank', footerText: 'Repeated footer' }, showAllPages: true };
        var pages = template.buildInvoicePrintPages(options);
        assert.equal(pages.length, Math.max(1, Math.ceil(count / 7)));
        assert.deepEqual(template.buildInvoicePrintPages(Object.assign({}, options, { isCopy: true })), pages);
        pages.forEach(function(page, index) {
            for (var label of ['Repeated customer', 'Repeated address', 'Repeated invoice note', 'Repeated bank', 'Repeated footer', 'Payment QR', 'Customer signature:', 'TOTAL DUE']) {
                assert.ok(page.includes(label), label + ' must appear on every page');
            }
            if (pages.length > 1) assert.ok(page.includes('Page ' + (index + 1) + ' of ' + pages.length));
            var expected = invoice.items.slice(index * 7, (index + 1) * 7);
            assert.equal((page.match(/Product-\d+-end/g) || []).length, expected.length);
            expected.forEach(function(item) { assert.ok(page.includes(item.name)); });
        });
    }
});

test('wrapped descriptions reduce items per page without losing any items', async function() {
    globalThis.localStorage = { getItem: function() { return 'en'; } };
    var template = await import('../js/services/invoicePrintTemplate.js');
    var items = Array.from({ length: 7 }, function(value, index) {
        return { name: 'Long-' + index + ' ' + 'Whole grain bread '.repeat(8), quantity: 2, price: 92, weight: '300g', returnedQuantity: 1 };
    });
    var pages = template.buildInvoicePrintPages({ invoice: { items: items, invoiceQrDataUrl: 'data:image/png;base64,test' }, showAllPages: true });
    assert.ok(pages.length > 1);
    items.forEach(function(item) { assert.equal(pages.join('').split(item.name).length - 1, 1); });
});

test('Quick Print paints the prepared QR into the raster at its measured offscreen position', function() {
    var draw;
    var canvas = { width: 1600, height: 2240, getContext: function() { return { save: function() {}, setTransform: function() { assert.deepEqual(Array.from(arguments), [1, 0, 0, 1, 0, 0]); }, restore: function() {}, drawImage: function() { draw = Array.from(arguments); } }; } };
    var page = { scrollWidth: 800, scrollHeight: 1120, getBoundingClientRect: function() { return { left: -12000, top: 0 }; } };
    var qr = { getBoundingClientRect: function() { return { left: -11670, top: 40, width: 132, height: 132 }; } };
    var context = vm.createContext({});
    vm.runInContext(section(bulkSource, 'function drawInvoiceQrOnCapture(', 'function addFullPage('), context);
    context.drawInvoiceQrOnCapture(canvas, page, qr);
    assert.equal(draw[0], qr);
    assert.deepEqual(draw.slice(1), [660, 80, 264, 264]);
});

test('Quick Print renders two copies of each invoice page for single, odd, even and multipage batches', async function() {
    for (var labels of [['A1'], ['A1', 'B1'], ['A1', 'B1', 'C1'], ['A1,A2,A3', 'B1']]) {
        var sheets = [[]];
        var invoices = labels.map(function(label) { return { invoiceNumber: label, pages: label.split(',') }; });
        var pdf = {
            getNumberOfPages: function() { return sheets.length; },
            setProperties: function() {},
            addPage: function() { sheets.push([]); },
            addImage: function(canvas, format, x, y) { sheets[sheets.length - 1].push({ label: canvas, y: y }); },
            setDrawColor: function() {}, setLineDashPattern: function() {}, line: function() {}
        };
        var context = vm.createContext({
            settingsService: { getInvoiceSettings: async function() { return {}; } },
            preparePrintSettings: async function() { return {}; },
            generationActive: false, activeOperationId: 0,
            loadPrintableInvoices: async function() { return invoices; }, validateInvoice: function() {},
            createPdf: function() { return pdf; }, getPageSize: function() { return { width: 210, height: 297 }; },
            createRotatedHalfCanvas: function(canvas) { return canvas; },
            prepareInvoiceQr: async function(invoice) { return invoice; },
            buildInvoicePrintPages: function(options) { return options.invoice.pages; },
            capturePage: async function(label) { return label; },
            emitProgress: function() {}, getInvoiceLabel: function(invoice) { return invoice.invoiceNumber; },
            buildFilename: function() { return 'test.pdf'; }, openPdfBlob: function() { return {}; },
            yieldToBrowser: async function() {}, console: { info: function() {}, error: function() {} }
        });
        vm.runInContext(section(bulkSource, 'function addTwoUpSheet(', 'function yieldToBrowser(') + section(bulkSource, 'async function generateCombinedPdf(', 'function isGenerationActive('), context);
        await context.generateCombinedPdf(labels, 'two-up-portrait', {}, {});
        assert.equal(sheets.length, labels.join(',').split(',').length);
        sheets.forEach(function(sheet) {
            assert.equal(sheet.length, 2);
            assert.equal(sheet[0].label, sheet[1].label);
            assert.deepEqual(sheet.map(function(image) { return image.y; }), [0, 148.5]);
        });
    }
});

test('individual full-page printing waits for afterprint and blocks duplicate print requests', async function() {
    var source = fs.readFileSync(new URL('../js/views/invoiceView.js', import.meta.url), 'utf8');
    var handlers = {};
    var calls = 0;
    var finished = 0;
    var timers = [];
    var qr = { complete: true, naturalWidth: 132 };
    var context = vm.createContext({
        settingsService: { getInvoiceSettings: async function() { return {}; } },
        preparePrintSettings: (await import('../js/services/invoiceBranding.js')).preparePrintSettings,
        invoice: {}, liveSettings: {}, refreshBody: function() {},
        printInProgress: false, is2UpMode: false,
        document: { querySelectorAll: function() { return [qr, qr]; }, querySelector: function() { return qr; }, fonts: { ready: Promise.resolve() } },
        window: { addEventListener: function(event, callback) { handlers[event] = callback; }, removeEventListener: function(event) { delete handlers[event]; }, print: function() { calls += 1; } },
        requestAnimationFrame: function(callback) { callback(); }, setTimeout: function(callback) { timers.push(callback); },
        notificationService: {
            show: function(message) { assert.match(message, /company name.*bank details/); },
            error: function(message) { assert.fail(message); }
        }, console: console
    });
    vm.runInContext(section(source, '            const printWithAfterprint =', "            document.getElementById('btn-print-portrait')") + '\nglobalThis.printJob = printWithAfterprint;', context);
    await context.printJob(function() { finished += 1; });
    assert.match(context.liveSettings.printWarning, /company name.*bank details/);
    timers.forEach(function(callback) { callback(); });
    assert.equal(finished, 0, 'No elapsed-time fallback may remove the duplicate pages');
    await context.printJob(function() { finished += 1; });
    assert.equal(calls, 1);
    handlers.afterprint();
    assert.equal(finished, 1);
    assert.equal(context.printInProgress, false);
});

test('individual browser two-up printing uses the displayed invoice in a fixed PDF and blocks double clicks', async function() {
    var source = fs.readFileSync(new URL('../js/views/invoiceView.js', import.meta.url), 'utf8');
    var completePdf;
    var calls = [];
    var confirmations = 0;
    var popup = { closed: false, document: { body: {} } };
    var displayedInvoice = { id: 'invoice', orderId: 'order', settings: { companyName: 'Saved bakery', paperSize: 'a4' } };
    var context = vm.createContext({
        printInProgress: false, is2UpMode: true, invoice: displayedInvoice,
        liveSettings: { companyName: 'Current bakery' }, currentLang: 'ru',
        window: { print: function() { assert.fail('Two-up must not print the rotated HTML'); } },
        document: { body: { classList: { remove: function() {} } } },
        reserveInvoicePrintWindow: function() { return popup; }, refreshBody: function() {},
        notificationService: { error: function(message) { assert.fail(message); } },
        bulkInvoicePrintService: { generateCombinedPdf: function() {
            calls.push(Array.from(arguments));
            return new Promise(function(resolve) { completePdf = resolve; });
        } }
    });
    vm.runInContext(section(source, '            const printWithAfterprint =', "            document.getElementById('btn-print-portrait')") + '\nglobalThis.printJob = printWithAfterprint;', context);
    var job = context.printJob(function() { confirmations += 1; });
    await context.printJob(function() { assert.fail('Duplicate click must be ignored'); });
    assert.equal(calls.length, 1);
    assert.deepEqual(Array.from(calls[0][0]), ['order']);
    assert.equal(calls[0][1], 'two-up-portrait');
    assert.equal(calls[0][2].language, 'ru');
    assert.equal(calls[0][2].settings.companyName, 'Current bakery');
    assert.equal(calls[0][2].settings.paperSize, 'a4');
    assert.equal(calls[0][3].invoiceSnapshots[0], displayedInvoice);
    assert.equal(calls[0][3].previewWindow, popup);
    assert.equal(confirmations, 0, 'Do not offer paper confirmation for an unfinished PDF');
    completePdf({});
    await job;
    assert.equal(confirmations, 1);
    assert.equal(context.printInProgress, false);
    assert.equal(context.is2UpMode, false);
});

test('failed individual two-up PDFs keep print status unconfirmed and allow retry', async function() {
    var source = fs.readFileSync(new URL('../js/views/invoiceView.js', import.meta.url), 'utf8');
    var popup = { closed: false, document: { body: {} } };
    var errors = [];
    var context = vm.createContext({
        printInProgress: false, is2UpMode: true,
        invoice: { orderId: 'order', settings: { companyName: 'Saved bakery' } },
        liveSettings: { __fromFallback: true }, currentLang: 'en', window: {},
        document: { body: { classList: { remove: function() {} } } },
        reserveInvoicePrintWindow: function() { return popup; }, refreshBody: function() {},
        notificationService: { error: function(message) { errors.push(message); } },
        bulkInvoicePrintService: { generateCombinedPdf: async function(ids, layout, settings) {
            assert.equal(settings.settings.companyName, 'Saved bakery');
            throw new Error('PDF image failed');
        } }
    });
    vm.runInContext(section(source, '            const printWithAfterprint =', "            document.getElementById('btn-print-portrait')") + '\nglobalThis.printJob = printWithAfterprint;', context);
    await context.printJob(function() { assert.fail('Failed PDFs cannot confirm paper printing'); });
    assert.deepEqual(errors, ['PDF image failed']);
    assert.equal(popup.document.body.textContent, 'PDF image failed');
    assert.equal(context.printInProgress, false);
    assert.equal(context.is2UpMode, false);
});

test('long Daily Orders paginate with two complete copies of every item', function() {
    var source = fs.readFileSync(new URL('../js/views/dailyOrdersView.js', import.meta.url), 'utf8');
    var context = vm.createContext({ escapeHtml: String, getProductName: function(item) { return item.name; }, formatQuantity: String, formatDateLabel: String });
    vm.runInContext(section(source, 'function renderPrintSlip(', 'function openPrintWindow('), context);
    var items = Array.from({ length: 41 }, function(value, index) { return { name: 'Item-' + index + '-end', quantity: 3 }; });
    var html = context.getPrintDocument({ items: items, customerName: 'Cafe', orderDate: '2026-09-13', notes: 'Last-page note' }, {}, 'two-up');
    assert.equal((html.match(/class="sheet"/g) || []).length, 4);
    assert.equal((html.match(/class="order-slip"/g) || []).length, 8);
    items.forEach(function(item) { assert.equal(html.split(item.name).length - 1, 2); });
    assert.equal(html.split('Last-page note').length - 1, 2);
});

test('a queued archive of a server-confirmed missing order completes without discarding updates or restores', async function() {
    var source = fs.readFileSync(new URL('../js/services/syncService.js', import.meta.url), 'utf8');
    var context = vm.createContext({
        db: {}, doc: function() { return {}; }, getLocalOrderSnapshot: function() { return {}; },
        getDocFromServer: async function() { return { exists: function() { return false; } }; }
    });
    vm.runInContext(section(source, 'async function writeOrderArchive(', 'async function processOrderQueueItem('), context);
    await context.writeOrderArchive({ actionType: 'archiveOrder', entityId: 'gone' });
    await assert.rejects(context.writeOrderArchive({ actionType: 'updateOrder', entityId: 'gone' }), /not found/);
    await assert.rejects(context.writeOrderArchive({ actionType: 'unarchiveOrder', entityId: 'gone' }), /not found/);
    context.getDocFromServer = async function() { throw new Error('unavailable'); };
    await assert.rejects(context.writeOrderArchive({ actionType: 'archiveOrder', entityId: 'gone' }), /unavailable/);
});
