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
        window: { desktopApp: safe.desktop },
        ROUTES: ROUTES,
        router: { navigate: function(path) { calls.paths.push(path); } },
        isCurrentInvoiceRoute: function() { return view.current; },
        isNavigationStillCurrent: function(id, routeName) { return view.navigation === id && routeName === 'invoice-detail'; },
        printNavigationId: 17,
        refreshBody: function() { calls.renders++; },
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

test('browser paper confirmation writes existing print status and returns to Orders', async function() {
    var f = buildFixture();
    await f.sandbox.confirmBrowserPaperPrint();
    assert.equal(f.calls.writes.length, 1);
    assert.equal(f.calls.writes[0].id, 'invoice-1');
    assert.equal(f.calls.writes[0].invoice, f.invoice);
    assert.deepEqual(f.calls.paths, [ROUTES.DASHBOARD]);
    assert.equal(f.sandbox.window.confirmedPrintOrderId, f.invoice.orderId);
    assert.equal(f.calls.renders, 0);
    assert.equal(f.invoice.status, 'approved');
    assert.equal(f.invoice.isPrinted, true);
    assert.equal(f.invoice.printedAt.getTime(), 1000);

});

test('failed print status does not offer follow-up actions or navigate', async function() {
    var f = buildFixture({ markPrinted: async function() { return null; } });
    await f.sandbox.confirmBrowserPaperPrint();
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

test('cached confirmed print skips the Orders background download once', function() {
    const dashboard = fs.readFileSync(new URL('../js/views/dashboardView.js', import.meta.url), 'utf8');
    const check = dashboard.slice(dashboard.indexOf('    const returningFromPrint'), dashboard.indexOf('    var displayedDashboardRevision'));
    for (const id of ['order-1', 'other', undefined]) {
        const context = { confirmedPrintOrderId: id, hasCachedDashboard: true,
            cachedDashboard: { orders: [{ id: 'order-1', isPrinted: true }] }, initialMeta: { shouldRefresh: true } };
        vm.runInNewContext(check, context);
        assert.equal(context.shouldRunBackgroundRefresh, id !== 'order-1');
    }
    assert.match(dashboard, /delete window\.confirmedPrintOrderId/);
});

test('browser modal uses the new handler; device-native print keeps its existing destination', function() {
    var browser = source.slice(source.indexOf('            const handlePrintSuccess'), source.indexOf('            const printWithAfterprint'));
    assert.match(browser, /onConfirm: withOvenLoading\(confirmBrowserPaperPrint/);
    assert.doesNotMatch(browser, /ROUTES\.DASHBOARD/);
    assert.match(source, /onConfirmed: returnToOrdersAfterPrint/);
});
