import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ROUTES } from '../js/core/constants.js';

var source = fs.readFileSync(new URL('../js/views/invoiceView.js', import.meta.url), 'utf8');
function buildFixture(options) {
    var safe = options || {};
    var view = { current: true, navigation: 17 };
    var invoice = { id: 'invoice-1', orderId: safe.orderId === undefined ? 'legacy-order.42' : safe.orderId, status: 'draft' };
    var calls = { writes: [], renders: 0, toasts: [], paths: [], handlers: {} };
    var sandbox = vm.createContext({
        invoice: invoice,
        container: { querySelector: function(selector) {
            if (!sandbox.renderBrowserPrintActions().includes('id="' + selector.slice(1) + '"')) return null;
            return { addEventListener: function(_, callback) { calls.handlers[selector] = callback; } };
        } },
        window: { desktopApp: safe.desktop },
        ROUTES: ROUTES,
        router: { navigate: function(path) { calls.paths.push(path); } },
        isCurrentInvoiceRoute: function() { return view.current; },
        isNavigationStillCurrent: function(id, routeName) { return view.navigation === id && routeName === 'invoice-detail'; },
        printNavigationId: 17,
        printRecordedHere: false,
        refreshBody: function() { calls.renders++; sandbox.bindBrowserPrintActions(); },
        t: String,
        escapeHtml: String,
        escapeAttribute: String,
        notificationService: {
            success: function(label) { calls.toasts.push(label); },
            error: function(label) { calls.toasts.push(label); }
        },
        invoiceController: { markPrinted: async function(id, orderId, context) {
            calls.writes.push({ id: id, orderId: orderId, invoice: context.invoice });
            if (safe.markPrinted) return safe.markPrinted();
            return { invoiceStatus: 'approved', invoicePatch: { printedAt: new Date(1000) } };
        } },
        console: { error: function() {} }
    });
    vm.runInContext(source.slice(source.indexOf('    function isCurrentPrintView()'),source.indexOf("    let currentLang = 'ru';")), sandbox);
    return { calls: calls, sandbox: sandbox, invoice: invoice, view: view };
}

test('browser paper confirmation writes existing print status and stays on the same invoice', async function() {
    var f = buildFixture();
    assert.equal(f.sandbox.renderBrowserPrintActions(), '');
    await f.sandbox.confirmBrowserPaperPrint();
    assert.equal(f.calls.writes.length, 1);
    assert.equal(f.calls.writes[0].id, 'invoice-1');
    assert.equal(f.calls.writes[0].invoice, f.invoice);
    assert.equal(f.calls.paths.length, 0);
    assert.equal(f.calls.renders, 1);
    assert.equal(f.invoice.status, 'approved');
    assert.equal(f.invoice.isPrinted, true);
    assert.equal(f.invoice.printedAt.getTime(), 1000);
    assert.match(f.sandbox.renderBrowserPrintActions(), /no-print/);
    f.calls.handlers['#invoice-printed-view-order']();
    f.calls.handlers['#invoice-printed-new-order']();
    assert.deepEqual(f.calls.paths, ['/orders/legacy-order.42', '/orders/create']);
});

test('failed print status does not offer follow-up actions or navigate', async function() {
    var f = buildFixture({ markPrinted: async function() { return null; } });
    await f.sandbox.confirmBrowserPaperPrint();
    assert.equal(f.sandbox.renderBrowserPrintActions(), '');
    assert.equal(f.calls.renders, 0);
    assert.deepEqual(f.calls.paths, []);
});

test('late confirmation does not replace or navigate over a newer view', async function() {
    var release;
    var f = buildFixture({ markPrinted: function() { return new Promise(function(resolve) { release = resolve; }); } });
    var processing = f.sandbox.confirmBrowserPaperPrint();
    f.view.navigation++;
    release({ invoiceStatus: 'approved' });
    await processing;
    await f.sandbox.confirmBrowserPaperPrint();
    assert.equal(f.calls.writes.length, 1);
    assert.equal(f.calls.renders, 0);
    assert.deepEqual(f.calls.paths, []);
});

test('expired post-print buttons do not navigate and malformed IDs have no View order action', async function() {
    var f = buildFixture();
    await f.sandbox.confirmBrowserPaperPrint();
    f.view.current = false;
    f.calls.handlers['#invoice-printed-new-order']();
    f.calls.handlers['#invoice-printed-view-order']();
    assert.deepEqual(f.calls.paths, []);
    for (var orderId of ['', '../create', '.', '..']) {
        var invalid = buildFixture({ orderId: orderId });
        await invalid.sandbox.confirmBrowserPaperPrint();
        assert.ok(invalid.calls.handlers['#invoice-printed-new-order']);
        assert.equal(invalid.calls.handlers['#invoice-printed-view-order'], undefined);
    }
});

test('browser modal uses the new handler; device-native print keeps its existing destination', function() {
    var browser = source.slice(source.indexOf('            const handlePrintSuccess'), source.indexOf('            const printWithAfterprint'));
    var desktop = source.slice(source.indexOf('onConfirmed: function desktopPaperConfirmed()'), source.indexOf('onConfirmed: function desktopPaperConfirmed()') + 320);
    assert.match(browser, /onConfirm: withOvenLoading\(confirmBrowserPaperPrint/);
    assert.doesNotMatch(browser, /ROUTES\.DASHBOARD/);
    assert.match(desktop, /router\.navigate\(ROUTES\.DASHBOARD\)/);
});
