import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { getLocalDateKey } from '../js/core/dailyOrders.js';
import { buildInventoryOrderTotals, getInventoryProductQuantities } from '../js/core/inventoryQuantities.js';

var source = fs.readFileSync(new URL('../js/views/dashboardView.js', import.meta.url), 'utf8');

function section(start, end) {
    var startIndex = source.indexOf(start);
    var endIndex = source.indexOf(end, startIndex);
    assert.ok(startIndex >= 0 && endIndex > startIndex, 'Find the actual Orders view workflow');
    return source.slice(startIndex, endIndex);
}

// Execute the actual view's private load/render functions with controlled I/O and clock.
function createHarness() {
    var state = {
        now: Date.parse('2026-09-05T19:30:00Z'),
        orders: [], calls: [], rendered: [], timers: [], currentRoute: true,
        navigations: [], listeners: {}, refreshBarrier: null, inventoryError: null, errors: [], options: [],
        inventoryBarrier: null, dashboardOptions: [], renderedOrders: []
    };
    class BishkekDate extends Date {
        constructor(value) { super(value === undefined ? state.now : value); }
        getFullYear() { return new Date(this.getTime() + 6 * 3600000).getUTCFullYear(); }
        getMonth() { return new Date(this.getTime() + 6 * 3600000).getUTCMonth(); }
        getDate() { return new Date(this.getTime() + 6 * 3600000).getUTCDate(); }
    }
    var products = Array.from({ length: 41 }, function(value, index) {
        return { id: 'product-' + index, displayName: 'Product ' + index };
    });
    var mount = { innerHTML: '' };
    function button(id) {
        return { addEventListener: function(event, callback) { state.listeners[id] = callback; } };
    }
    var context = vm.createContext({
        Date: BishkekDate,
        getLocalDateKey: getLocalDateKey,
        mountProductReconciliation: function() {},
        container: {},
        console: { info: function() {}, warn: function() {} },
        dashboardController: {
            refreshDashboard: async function(options) {
                state.dashboardOptions.push(options);
                if (state.refreshBarrier) await state.refreshBarrier;
                state.orders = [{ orderDate: '2026-09-06', status: 'draft', items: products.map(function(product) {
                    return { productId: product.id, quantity: 3 };
                }) }];
                return { orders: state.orders, meta: { revision: state.dashboardOptions.length } };
            }
        },
        inventoryController: {
            loadInventoryData: async function(date, options) {
                state.options.push(options);
                if (state.inventoryBarrier) await state.inventoryBarrier;
                if (state.inventoryError) throw state.inventoryError;
                state.calls.push(date);
                var totals = buildInventoryOrderTotals(state.orders, date);
                return [{ name: 'Products', products: products.map(function(product) {
                    return Object.assign({}, product, getInventoryProductQuantities({ totalBaked: 20 }, totals[product.id]));
                }) }];
            }
        },
        document: { getElementById: function(id) {
            if (id === 'inventory-strip-wrapper') return mount;
            if (id === 'orders-attention-stock') return null;
            return button(id);
        } },
        router: { navigate: function(route) { state.navigations.push(route); } },
        withOvenLoading: function(handler) { return handler; },
        startOvenLoading: function() { return { finish: function() {}, fail: function() {}, update: function() {} }; },
        ROUTES: { INVENTORY: 'inventory' },
        isNavigationStillCurrent: function() { return state.currentRoute; },
        ignoreStaleRouteResult: function() {},
        getScrollPosition: function() { return 0; },
        restoreScrollPosition: function() {},
        getActiveOrders: function(orders) { return orders; },
        refreshPrintableInvoiceMap: async function() {},
        notificationService: { error: function(message) { state.errors.push(message); } },
        escapeHtml: function(value) { return String(value); },
        window: { setTimeout: function(callback) { state.timers.push(callback); } },
        recordRender: function(categories, orders) {
            state.rendered.push(categories);
            state.renderedOrders.push(orders);
        }
    });
    var initialDate = source.match(/const today = [^;]+;/);
    vm.runInContext(`
        var navigationId = 1, expectedRoute = 'orders';
        var reconciliationUnavailable = false;
        var dashboardRefreshRequestId = 0, inventoryRequestId = 0, displayedDashboardRevision = 0;
        var stockRefreshActive = false;
        var allOrders = [], activeOrders = [], returnOrders = [], returnInvoices = [];
        var intelligenceSettings = {}, inventoryCategories = [], inventoryDate = '';
        var pendingCheckmarkUpdates = new Set(), updatedCheckmarkUpdates = new Set();
        var renderUI = function() { recordRender(inventoryCategories, allOrders); };
        ${initialDate ? initialDate[0] : ''}
        ${section('    function applyDashboardResult', '    function schedulePaidOrderRender')}
        ${section('    const renderInventoryStrip', '    const renderBreakdownRow')}
        globalThis.workflow = {
            refresh: refreshDashboardDataPreservingState,
            strip: refreshInventoryStrip,
            empty: function() { return renderInventoryStrip([]); },
            initial: function(shouldRunBackgroundRefresh) {
                ${source.slice(source.includes('    // Initial stock refresh') ? source.indexOf('    // Initial stock refresh') : source.lastIndexOf('    window.setTimeout(function() {'), source.lastIndexOf('\n};'))}
            }
        };
    `, context);
    return { state: state, workflow: context.workflow, mount: mount };
}

test('Orders stock uses the same local day as Inventory before 06:00 in Bishkek', async function() {
    var harness = createHarness();
    await harness.workflow.strip();
    assert.deepEqual(harness.state.calls, ['2026-09-06']);
});

test('Orders stock recalculates today when refreshed after local midnight', async function() {
    var harness = createHarness();
    await harness.workflow.strip();
    harness.state.now += 86400000;
    await harness.workflow.strip();
    assert.deepEqual(harness.state.calls, ['2026-09-06', '2026-09-07']);
});

test('Orders refresh calculates all 41 remaining quantities after the orders refresh finishes', async function() {
    var harness = createHarness();
    var release;
    harness.state.refreshBarrier = new Promise(function(resolve) { release = resolve; });
    var pending = harness.workflow.refresh();
    var earlyCalls = harness.state.calls.length;
    release();
    await pending;
    assert.equal(earlyCalls, 0, 'Stock must wait for refreshed order quantities');
    assert.equal((harness.mount.innerHTML.match(/>\s*17\s*<\/div>/g) || []).length, 41);
});

test('Updated Orders render while the stock request is still pending', async function() {
    var harness = createHarness();
    var completeStock;
    harness.state.inventoryBarrier = new Promise(function(resolve) { completeStock = resolve; });
    var pending = harness.workflow.refresh();
    await new Promise(function(resolve) { setImmediate(resolve); });
    assert.equal(harness.state.renderedOrders[0].length, 1);
    assert.equal(harness.mount.innerHTML, '');
    completeStock();
    await pending;
    assert.ok(harness.mount.innerHTML);
});

test('Leaving Orders during its refresh does not start an Inventory request for the old route', async function() {
    var harness = createHarness();
    var release;
    harness.state.refreshBarrier = new Promise(function(resolve) { release = resolve; });
    var pending = harness.workflow.refresh();
    harness.state.currentRoute = false;
    release();
    await pending;
    assert.equal(harness.state.calls.length, 0);
    assert.equal(harness.state.rendered.length, 0);
});

test('Initial background order refresh does not launch a competing stock-only refresh', function() {
    var harness = createHarness();
    harness.state.refreshBarrier = new Promise(function() {});
    harness.workflow.initial(true);
    assert.equal(harness.state.timers.length, 0);
    assert.equal(harness.state.calls.length, 0);
});

test('Open Inventory works after the stock strip is inserted asynchronously', async function() {
    var harness = createHarness();
    await harness.workflow.strip();
    assert.equal(typeof harness.state.listeners['open-inventory-btn'], 'function');
    harness.state.listeners['open-inventory-btn']();
    assert.deepEqual(harness.state.navigations, ['inventory']);
});

test('Refresh Orders & Stock updates orders before showing the remaining quantities', async function() {
    var harness = createHarness();
    await harness.workflow.strip();
    assert.equal(typeof harness.state.listeners['refresh-stock-btn'], 'function');
    await harness.state.listeners['refresh-stock-btn']();
    assert.equal((harness.mount.innerHTML.match(/>\s*17\s*<\/div>/g) || []).length, 41);
    assert.match(harness.mount.innerHTML, /2026-09-06/);
});

test('Stock refresh requests fresh production without duplicating the Orders refresh', async function() {
    var harness = createHarness();
    await harness.workflow.refresh();
    assert.equal(harness.state.options[0].forceRefresh, true);
    assert.equal(harness.state.options[0].ordersAlreadyRefreshed, true);
    await harness.workflow.strip();
    assert.equal(harness.state.options[1].forceRefresh, false);
    assert.equal(harness.state.options[1].ordersAlreadyRefreshed, true);
    assert.equal(harness.state.options[1].preferCachedCatalog, true);
});

test('A stale Orders entry requests a background refresh and reuses its Orders for stock', async function() {
    var harness = createHarness();
    await harness.workflow.refresh({ background: true });
    assert.equal(harness.state.dashboardOptions[0].background, true);
    assert.equal(harness.state.options[0].forceRefresh, false);
    assert.equal(harness.state.options[0].ordersAlreadyRefreshed, true);
});

test('Inventory failure still renders refreshed orders and retains previous stock', async function() {
    var harness = createHarness();
    await harness.workflow.refresh();
    var previous = harness.mount.innerHTML;
    harness.state.inventoryError = new Error('Inventory unavailable');
    await harness.workflow.refresh();
    assert.equal(harness.state.rendered.length, 2);
    assert.equal(harness.mount.innerHTML, previous);
    assert.match(harness.state.errors[0], /Stock could not be refreshed/);
});

test('Empty inventory retains recovery controls', function() {
    var harness = createHarness();
    assert.match(harness.workflow.empty(), /refresh-stock-btn/);
    assert.match(harness.workflow.empty(), /open-inventory-btn/);
});
