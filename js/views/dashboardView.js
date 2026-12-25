var stopLiveDashboard = null;
import { withOvenLoading, startOvenLoading, ovenMarkup, paintOven } from "../components/ovenLoading.js";
import { mountInvoiceProductivityPanel } from '../components/invoiceProductivityPanel.js';
import { createOrderArchiveAction } from '../components/orderArchiveAction.js';
import { dashboardController } from "../controllers/dashboardController.js";
import { inventoryController } from "../controllers/inventoryController.js";
import { getLocalDateKey } from "../core/dailyOrders.js";
import { mountProductReconciliation } from "../components/productReconciliationModal.js";
import { layoutView } from "./layoutView.js";
import { DataTable } from "../components/dataTable.js";
import { createStatusBadge } from "../components/statusBadge.js";
import { renderInvoiceSyncPill } from "../components/syncStatusBadge.js";
import { createCard } from "../components/card.js";
import { Modal } from "../components/modal.js";
import { showQuickPrintConfirmation } from '../components/quickPrintConfirmation.js';
import { renderLoadingQuotePanel, startLoadingQuoteRotation, stopLoadingQuoteRotation } from "../components/loadingQuotes.js";
import { router } from "../router.js";
import { ROUTES } from "../core/constants.js";
import { formatDate, formatCurrency } from "../core/formatters.js";
import { t } from "../core/i18n.js";
import { notificationService } from "../core/notificationService.js";
import { getCurrentNavigationId, isNavigationStillCurrent, ignoreStaleRouteResult } from "../core/routeGuard.js";
import { offlineStatusService } from "../services/offlineStatusService.js";
import { isReturnFilterMatch } from "../core/returnStatus.js";
import {
    countArchivedRecords,
    filterRecordsByArchivedMode,
    getAnalyticsStatus,
    getRecordActivityTimestamp,
    isArchivedRecord,
    normalizeArchivedFilter,
    shouldIncludeRecordInAnalytics
} from "../core/orderRecordHelpers.js";
import { auth } from "../core/firebase.js";
import { store } from "../core/store.js";
import icfPipeline from "../ICF/engine/pipeline.js";
import quickPrintSelectedInvoicesIntentModule from "../ICF/Intents/QuickPrintSelectedInvoicesIntent.js";
import selectDashboardAnalyticsRangeIntentModule from "../ICF/Intents/SelectDashboardAnalyticsRangeIntent.js";
import sessionDataStore from "../services/sessionDataStore.js";
import { invoiceService } from "../services/invoiceService.js";
import { renderFinancialIntelligencePanel, attachFinancialIntelligencePanel } from "../components/financialIntelligencePanel.js";
import { startInvoicePreparationProgress, stopInvoicePreparationProgress } from "../components/invoicePreparationProgress.js";
import { isWorkingOrdersPilot } from "../core/workingOrders.js";
import { renderWorkingOrders } from "./workingOrdersView.js";

// Global chart registry to prevent "broken" graphs
const ORDERS_TABLE_PAGE_SIZE = 120;

let chartInstances = {};

const cleanupCharts = () => {
    Object.values(chartInstances).forEach(chart => {
        if (chart && typeof chart.destroy === 'function') {
            chart.destroy();
        }
    });
    chartInstances = {};
};

function escapeHtml(value = '') {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

const ICONS = {
    orders: '<path d="M6 2h9l3 3v15a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z"/><path d="M14 2v4h4"/><path d="M8 11h8"/><path d="M8 15h6"/>',
    revenue: '<path d="M3 17l6-6 4 4 7-8"/><path d="M14 7h6v6"/>',
    balance: '<path d="M12 3v18"/><path d="M5 7h14"/><path d="M6 7l-3 6h6L6 7Z"/><path d="M18 7l-3 6h6l-3-6Z"/>',
    average: '<path d="M4 19V5"/><path d="M4 19h16"/><path d="M8 16v-4"/><path d="M12 16V8"/><path d="M16 16v-6"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><path d="M3 10h18"/><rect x="3" y="4" width="18" height="18" rx="2"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    inventory: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    trend: '<path d="M3 3v18h18"/><path d="m7 14 4-4 3 3 5-7"/>',
    print: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v8H6z"/>',
    view: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    package: '<path d="m7.5 4.3 9 5.2"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v5"/><path d="M14 11v5"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    report: '<path d="M4 3h16v18H4z"/><path d="M8 8h8"/><path d="M8 12h8"/><path d="M8 16h5"/>'
};

function icon(name, className = '') {
    return `
        <svg class="${className}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            ${ICONS[name] || ICONS.orders}
        </svg>
    `;
}

function getRevenueReasonLabel(reason) {
    var labels = {
        included: 'Included',
        draft: 'Draft excluded',
        pending: 'Pending excluded',
        cancelled: 'Cancelled excluded',
        missing_sales_date: 'Missing sales date',
        unknown_status: 'Status needs review'
    };
    return labels[reason] || String(reason || 'Needs review').replace(/_/g, ' ');
}

function renderRevenueReconciliation(reconciliation) {
    var data = reconciliation || {};
    var rows = Array.isArray(data.rows) ? data.rows : [];
    var visibleRows = rows.slice(0, 200);
    var exclusionCounts = data.exclusionCounts || {};
    var exclusionSummary = Object.keys(exclusionCounts).map(function(reason) {
        return String(exclusionCounts[reason]) + ' ' + getRevenueReasonLabel(reason).toLowerCase();
    }).join(' · ');

    return `
        <div class="revenue-reconciliation-summary">
            <span><strong>${data.includedOrderCount || 0}</strong> revenue orders included</span>
            <span><strong>${data.archivedIncludedCount || 0}</strong> archived included</span>
            <span><strong>${formatCurrency(data.returnedAmount || 0)}</strong> returns deducted</span>
            <span><strong>${data.warningRecordCount || 0}</strong> records need review</span>
        </div>
        ${exclusionSummary ? `<div class="revenue-reconciliation-exclusions">${escapeHtml(exclusionSummary)}</div>` : ''}
        <details class="revenue-reconciliation-details">
            <summary>Explain this number</summary>
            <div class="revenue-reconciliation-table-wrap">
                <table class="revenue-reconciliation-table">
                    <thead>
                        <tr>
                            <th>Order</th>
                            <th>Customer</th>
                            <th>Status used</th>
                            <th>Sales date</th>
                            <th>Gross</th>
                            <th>Returns</th>
                            <th>Net included</th>
                            <th>Decision</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${visibleRows.map(function(row) {
                            var warningText = row.warnings && row.warnings.length ? ' · ' + row.warnings.join(', ') : '';
                            return `
                                <tr>
                                    <td>#${escapeHtml(String(row.recordId || '').slice(-8))}${row.isArchived ? ' · archived' : ''}</td>
                                    <td>${escapeHtml(row.customerName || 'Unknown customer')}</td>
                                    <td>${escapeHtml(row.lifecycleStatus || 'unknown')}</td>
                                    <td>${row.analyticsDate ? formatDate(row.analyticsDate) : 'Missing'}</td>
                                    <td>${formatCurrency(row.grossAmount || 0)}</td>
                                    <td>${formatCurrency(row.returnedAmount || 0)}</td>
                                    <td>${formatCurrency(row.netAmount || 0)}</td>
                                    <td>${escapeHtml(getRevenueReasonLabel(row.reason) + warningText)}</td>
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>
                ${rows.length > visibleRows.length ? `<p class="revenue-reconciliation-limit">Showing the first ${visibleRows.length} of ${rows.length} records.</p>` : ''}
            </div>
        </details>
    `;
}

export const renderDashboard = async (params, routeContext) => {
    var navigationId = routeContext && routeContext.navigationId ? routeContext.navigationId : getCurrentNavigationId();
    var expectedRoute = 'orders';
    layoutView.render('route-change');
    layoutView.updateTitle(t("sidebar_orders"));

    const container = document.getElementById('page-container');
    const confirmedPrintOrderId = window.confirmedPrintOrderId;
    delete window.confirmedPrintOrderId;
    if (isWorkingOrdersPilot(window)) {
        return renderWorkingOrders(container, function workingRouteIsCurrent() {
            return isNavigationStillCurrent(navigationId, expectedRoute);
        });
    }
    const cachedDashboard = dashboardController.getCachedDashboard();
    const hasCachedDashboard = cachedDashboard && cachedDashboard.meta && cachedDashboard.meta.cacheHit === true;
    if (!hasCachedDashboard) {
        container.innerHTML = renderLoadingQuotePanel('orders');
        startLoadingQuoteRotation(container, 'orders');
    }

    // Internal State
    let allOrders = [];
    let activeOrders = [];
    let returnOrders = [];
    let returnInvoices = [];
    let intelligenceSettings = {};
    let filteredOrders = [];
    let inventoryCategories = [];
    var inventoryDate = '';
    var inventoryRequestId = 0;
    var dashboardRefreshRequestId = 0;
    var stockRefreshActive = false;
    let selectedOrderIds = new Set();
    let printableInvoiceByOrderId = {};
    let confirmedMissingInvoiceOrderIds = new Set();
    let pendingInvoiceOrderIds = new Set();
    let pendingPrintOrderIds = new Set();
    let bulkPrintActive = false;
    let bulkArchiveActive = false;

    const getBulkArchiveMode = () => archivedFilter === 'archived' ? 'restore' : 'archive';
    const isBulkSelectableOrder = order => Boolean(order && order.id && (getBulkArchiveMode() === 'restore' ? isArchivedRecord(order) : !isArchivedRecord(order)));
    const getBulkTransitionOrderIds = () => filteredOrders.filter(isBulkSelectableOrder).map(order => order.id).filter(id => selectedOrderIds.has(id));

    function animateOrderRows(orderIds, animationClass) {
        (orderIds || []).forEach(function(orderId) {
            document.querySelectorAll('.data-row[data-id="' + CSS.escape(String(orderId)) + '"]').forEach(function(row) {
                row.classList.add(animationClass);
            });
        });
    }
    const waitForArchiveAnimation = () => new Promise(resolve => window.setTimeout(resolve, 280));
    let currentPeriod = 'all';
    let revenueGranularity = 'day';
    let productChartMode = 'products';
    let selectedProductCategory = null;
    let showArchivedAnalytics = true;
    let archivedFilter = 'active';
    let filters = { status: 'all', drill: null };
    let sort = { key: 'recent', order: 'desc' };
    let tableVisibleLimit = ORDERS_TABLE_PAGE_SIZE;
    let invoiceRefreshTimer = null;
    const pendingCheckmarkUpdates = new Set();
    const updatedCheckmarkUpdates = new Set();
    const getActiveOrders = (orders = []) => orders.filter(order => !isArchivedRecord(order));
    const getAnalyticsOrders = () => allOrders.filter(order => shouldIncludeRecordInAnalytics(order, { includeArchived: showArchivedAnalytics }));
    const getAnalyticsReturnOrders = () => returnOrders.filter(order => shouldIncludeRecordInAnalytics(order, { includeArchived: showArchivedAnalytics }));
    const getAnalyticsReturnInvoices = () => returnInvoices.filter(invoice => shouldIncludeRecordInAnalytics(invoice, { includeArchived: showArchivedAnalytics }));
    const getOrdersForArchivedFilter = () => filterRecordsByArchivedMode(allOrders, archivedFilter);

    function isOrderPrintable(order) {
        return Boolean(order && order.id && printableInvoiceByOrderId[order.id]);
    }

    function isOrderInvoiceMissing(order) {
        return Boolean(order && order.id && confirmedMissingInvoiceOrderIds.has(order.id));
    }

    function isOrderInvoiceLookupPending(order) {
        return Boolean(order && order.id && pendingInvoiceOrderIds.has(order.id));
    }

    function getOrderInvoiceSelectionTitle(order) {
        if (isOrderInvoiceLookupPending(order)) return 'Checking saved invoice; Quick Print can prepare it if needed.';
        if (isOrderInvoiceMissing(order)) return 'Select for Quick Print. An invoice will be prepared automatically.';
        if (isOrderPrintable(order)) return 'Select order for archive or Quick Print.';
        return 'Select for archive or Quick Print. Missing invoices are prepared automatically.';
    }

    function getOrderedSelectedOrderIds(printableOnly) {
        const orderedIds = [];
        filteredOrders.forEach(function(order) {
            if (order && selectedOrderIds.has(order.id) && (printableOnly !== true || printableInvoiceByOrderId[order.id])) {
                orderedIds.push(order.id);
            }
        });
        selectedOrderIds.forEach(function(orderId) {
            if (orderedIds.indexOf(orderId) === -1 && (printableOnly !== true || printableInvoiceByOrderId[orderId])) {
                orderedIds.push(orderId);
            }
        });
        return orderedIds;
    }

    async function refreshPrintableInvoiceMap() {
        const cachedInvoices = sessionDataStore.getKnownPrintableInvoiceReferences();
        const nextMap = {};
        cachedInvoices.forEach(function(invoice) {
            if (invoice && invoice.orderId && invoice.invoiceId && invoice.invoiceNumber) {
                nextMap[invoice.orderId] = {
                    invoiceId: invoice.invoiceId,
                    invoiceNumber: invoice.invoiceNumber
                };
            }
        });
        if (!isNavigationStillCurrent(navigationId, expectedRoute)) {
            return;
        }
        printableInvoiceByOrderId = nextMap;
        confirmedMissingInvoiceOrderIds.forEach(function(orderId) {
            if (nextMap[orderId]) {
                confirmedMissingInvoiceOrderIds.delete(orderId);
            }
        });
        refreshTable();
    }

    async function resolvePrintableInvoiceForOrder(orderId) {
        if (!orderId || printableInvoiceByOrderId[orderId]) {
            return Boolean(orderId && printableInvoiceByOrderId[orderId]);
        }
        if (confirmedMissingInvoiceOrderIds.has(orderId) || pendingInvoiceOrderIds.has(orderId)) {
            return false;
        }

        pendingInvoiceOrderIds.add(orderId);
        refreshTable();
        try {
            const invoice = await invoiceService.getInvoiceByOrderId(orderId);
            if (!isNavigationStillCurrent(navigationId, expectedRoute)) {
                return false;
            }
            if (!invoice || !invoice.id || !invoice.orderId || !invoice.invoiceNumber) {
                confirmedMissingInvoiceOrderIds.add(orderId);
                return false;
            }
            printableInvoiceByOrderId[orderId] = {
                invoiceId: invoice.id,
                invoiceNumber: invoice.invoiceNumber
            };
            confirmedMissingInvoiceOrderIds.delete(orderId);
            sessionDataStore.updateInvoiceRecord(invoice.id, invoice, 'orders-printable-check');
            return true;
        } catch (error) {
            console.warn('Printable invoice lookup failed.', error);
            return false;
        } finally {
            pendingInvoiceOrderIds.delete(orderId);
            if (isNavigationStillCurrent(navigationId, expectedRoute)) {
                refreshTable();
            }
        }
    }

    // Initial Fetch
    let initialDashboardResult = cachedDashboard;

    if (hasCachedDashboard) {
        console.info('[PERF] Orders first visible render: memory cache path selected');
    } else {
        const loadedDashboard = await dashboardController.loadDashboard({ source: 'orders-view', deferReconciliation: true });
        if (!isNavigationStillCurrent(navigationId, expectedRoute)) {
            ignoreStaleRouteResult('dashboard-initial-load', expectedRoute, navigationId);
            return;
        }
        initialDashboardResult = loadedDashboard;
    }

    var initialMeta = initialDashboardResult && initialDashboardResult.meta || {};
    // Confirmation already patched the loaded order. Keep normal refreshes on other visits.
    const returningFromPrint = confirmedPrintOrderId && hasCachedDashboard &&
        cachedDashboard.orders.some(order => order.id === confirmedPrintOrderId && order.isPrinted);
    var shouldRunBackgroundRefresh = !returningFromPrint && initialMeta.shouldRefresh === true;
    var displayedDashboardRevision = initialMeta.revision;
    const orders = initialDashboardResult && initialDashboardResult.orders ? initialDashboardResult.orders : [];
    const loadedReturnOrders = initialDashboardResult && initialDashboardResult.returnOrders ? initialDashboardResult.returnOrders : [];
    const loadedReturnInvoices = initialDashboardResult && initialDashboardResult.returnInvoices ? initialDashboardResult.returnInvoices : [];
    intelligenceSettings = initialDashboardResult && initialDashboardResult.intelligenceSettings ? initialDashboardResult.intelligenceSettings : {};
    var reconciliationUnavailable = initialMeta.reconciliationUnavailable === true;
    allOrders = orders;
    activeOrders = getActiveOrders(allOrders);
    returnOrders = loadedReturnOrders;
    returnInvoices = loadedReturnInvoices;
    filteredOrders = [...activeOrders];

    const getScrollPosition = () => container.scrollTop || 0;

    const restoreScrollPosition = (scrollTop) => {
        requestAnimationFrame(() => {
            if (isNavigationStillCurrent(navigationId, expectedRoute)) container.scrollTop = scrollTop;
        });
    };

    const scrollOrdersToTop = () => {
        const card = document.querySelector('.recent-orders-card');
        if (card && typeof card.scrollIntoView === 'function') {
            card.scrollIntoView({ block: 'start', behavior: 'smooth' });
        } else {
            container.scrollTop = 0;
        }
        console.info('[PIPELINE_FILTER] scrolledToTop: true');
    };

    function applyDashboardResult(result) {
        var scrollTop = getScrollPosition();
        var meta = result.meta || {};
        allOrders = result.orders;
        activeOrders = getActiveOrders(allOrders);
        returnOrders = result.returnOrders || [];
        returnInvoices = result.returnInvoices || [];
        intelligenceSettings = result.intelligenceSettings || {};
        reconciliationUnavailable = meta.reconciliationUnavailable === true;
        displayedDashboardRevision = meta.revision;
        updatedCheckmarkUpdates.forEach(function settled(id) { if (!pendingCheckmarkUpdates.has(id)) updatedCheckmarkUpdates.delete(id); });
        renderUI();
        restoreScrollPosition(scrollTop);
        return refreshPrintableInvoiceMap();
    }

    function renderCachedOrderChanges() {
        if (!isNavigationStillCurrent(navigationId, expectedRoute)) return;
        var result = dashboardController.getCachedDashboard();
        if (result) return applyDashboardResult(result);
    }

    const refreshDashboardDataPreservingState = async function refreshDashboardDataPreservingState(options) {
        if (!isNavigationStillCurrent(navigationId, expectedRoute)) return;
        var background = Boolean(options && options.background);
        var requestId = ++dashboardRefreshRequestId;
        inventoryRequestId += 1;
        console.info('[DASHBOARD_REFRESH] started navigationId=' + navigationId);
        var result = await dashboardController.refreshDashboard({
            source: background ? 'orders-background-refresh' : 'orders-refresh-stock',
            background: background
        });
        if (requestId !== dashboardRefreshRequestId || !isNavigationStillCurrent(navigationId, expectedRoute)) {
            ignoreStaleRouteResult('dashboard-background-refresh', expectedRoute, navigationId);
            return;
        }
        var meta = result.meta || {};
        if (meta.error) throw new Error(String(meta.error));
        if (dashboardController.liveEnabled && dashboardController.liveEnabled() && meta.revision !== dashboardController.currentRevision()) return;
        if (!background || meta.catalogChanged || meta.revision !== displayedDashboardRevision || reconciliationUnavailable !== (meta.reconciliationUnavailable === true)) {
            applyDashboardResult(result).catch(function(error) {
                console.warn('Printable invoice map refresh failed after Orders refresh.', error);
            });
        }
        if (!background && meta.cacheHit === true) {
            notificationService.error('Could not verify Orders with the server. Saved Orders are still visible.');
        }
        // Paint Orders first, then calculate stock from the updated reservations.
        try {
            await refreshInventoryStrip({ forceRefresh: !background });
        } catch (error) {
            if (requestId === dashboardRefreshRequestId && isNavigationStillCurrent(navigationId, expectedRoute)) {
                notificationService.error('Stock could not be refreshed. Use Refresh Orders & Stock to retry.');
            }
        }
    };


    const refreshInventoryStrip = async function refreshInventoryStrip(options) {
        if (!isNavigationStillCurrent(navigationId, expectedRoute)) return;
        var requestId = ++inventoryRequestId;
        var refreshedInventoryDate = getLocalDateKey(new Date());
        var forceRefresh = Boolean(options && options.forceRefresh);
        const refreshedInventoryData = await inventoryController.loadInventoryData(refreshedInventoryDate, {
            routeName: expectedRoute,
            navigationId: navigationId,
            forceRefresh: forceRefresh,
            ordersAlreadyRefreshed: true,
            preferCachedCatalog: true
        });
        if (requestId !== inventoryRequestId || !isNavigationStillCurrent(navigationId, expectedRoute)) {
            ignoreStaleRouteResult('dashboard-inventory-strip', expectedRoute, navigationId);
            return;
        }
        inventoryCategories = refreshedInventoryData;
        inventoryDate = refreshedInventoryDate;
        const inventoryMount = document.getElementById('inventory-strip-wrapper');
        if (inventoryMount) {
            inventoryMount.innerHTML = renderInventoryStrip(inventoryCategories);
            var attentionStockMount = document.getElementById('orders-attention-stock');
            if (attentionStockMount) attentionStockMount.innerHTML = renderAttentionStock(getLowStockProducts(inventoryCategories));
            attachInventoryStripListeners();
            if (!reconciliationUnavailable) { mountProductReconciliation(container, refreshDashboardDataPreservingState, expectedRoute); }
        } else {
            renderUI();
        }
    };

    function attachInventoryStripListeners() {
        function openInventory() {
            router.navigate(ROUTES.INVENTORY);
        }
        var openInventoryButton = document.getElementById('open-inventory-btn');
        if (openInventoryButton) openInventoryButton.addEventListener('click', openInventory);
        var attentionInventoryButton = document.getElementById('attention-inventory-btn');
        if (attentionInventoryButton) attentionInventoryButton.addEventListener('click', openInventory);
        var refreshStockButton = document.getElementById('refresh-stock-btn');
        if (refreshStockButton) {
            if (stockRefreshActive) {
                refreshStockButton.disabled = true;
                refreshStockButton.textContent = 'Refreshing…';
            }
            refreshStockButton.addEventListener('click', withOvenLoading(async function refreshStock() {
                if (stockRefreshActive) return;
                stockRefreshActive = true;
                refreshStockButton.disabled = true;
                refreshStockButton.textContent = 'Refreshing…';
                try {
                    await refreshDashboardDataPreservingState();
                } catch (error) {
                    notificationService.error(error.message || 'Could not refresh stock.');
                } finally {
                    stockRefreshActive = false;
                    var currentButton = document.getElementById('refresh-stock-btn');
                    if (currentButton && isNavigationStillCurrent(navigationId, expectedRoute)) {
                        currentButton.disabled = false;
                        currentButton.textContent = 'Refresh Orders & Stock';
                    }
                }
            }, "Updating orders"));
        }
    }

    function schedulePaidOrderRender(delayMs) {
        if (invoiceRefreshTimer) {
            clearTimeout(invoiceRefreshTimer);
        }

        invoiceRefreshTimer = setTimeout(async function renderPaidOrders() {
            invoiceRefreshTimer = null;
            if (!isNavigationStillCurrent(navigationId, expectedRoute)) return;

            if (pendingCheckmarkUpdates.size > 0) {
                if (isNavigationStillCurrent(navigationId, expectedRoute)) schedulePaidOrderRender(1000);
                return;
            }

            try {
                await renderCachedOrderChanges();
            } catch (error) {
                notificationService.error(error.message || t('msg_load_fail'));
            }
        }, delayMs);
    }

    const updateLocalOrder = (id, updates) => {
        const applyUpdate = order => {
            if (order && order.id === id) {
                Object.assign(order, updates);
            }
        };

        allOrders.forEach(applyUpdate);
        activeOrders.forEach(applyUpdate);
        filteredOrders.forEach(applyUpdate);
    };

    function markOrderArchivedLocally(orderId, archiveResult) {
        var result = archiveResult || {};
        if (result.removed) {
            allOrders = allOrders.filter(function(order) { return order.id !== orderId; });
            returnOrders = returnOrders.filter(function(order) { return order.id !== orderId; });
            dashboardController.removeCachedOrder(orderId, 'server-confirmed-missing');
            return;
        }
        var patch = {
            archived: true,
            archivedAt: result.order && result.order.archivedAt ? result.order.archivedAt : new Date(),
            updatedAt: result.order && result.order.updatedAt ? result.order.updatedAt : new Date()
        };
        if (result.order && result.order.status) { patch.status = result.order.status; }
        if (result.queued || result.local) {
            patch.syncState = result.local ? 'offline_created' : 'pending_sync';
            patch.syncStatus = 'pending';
        }
        updateLocalOrder(orderId, patch);
        dashboardController.updateCachedOrder(orderId, patch, 'archive-selected-orders');
    }

    function markOrderRestoredLocally(orderId, restoreResult) {
        var patch = {
            archived: false,
            archivedAt: null,
            archivedBy: null,
            unarchivedAt: new Date(),
            updatedAt: new Date()
        };
        if (restoreResult && restoreResult.queued) {
            patch.syncState = 'pending_sync';
            patch.syncStatus = 'pending';
        }
        updateLocalOrder(orderId, patch);
        dashboardController.updateCachedOrder(orderId, patch, 'restore-selected-orders');
    }

    const getDateKey = (value) => {
        if (!value) return '';
        const date = value.toDate ? value.toDate() : new Date(value);
        if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
        return date.toISOString().split('T')[0];
    };

    const getOrderCreatedKey = (order) => {
        if (order.localCreatedAt) {
            return getDateKey(order.localCreatedAt);
        }
        return getDateKey(order.createdAt || order.updatedAt || order.orderDate);
    };

    const buildEndOfDaySummary = () => {
        const todayKey = new Date().toISOString().split('T')[0];
        const todayOrders = allOrders.filter(order => order.archived !== true && getOrderCreatedKey(order) === todayKey);
        const deliveryToday = activeOrders.filter(order => getDateKey(order.orderDate) === todayKey);
        const fulfilledToday = allOrders.filter(order => ['fulfilled', 'fullfilled'].includes(order.status) && getDateKey(order.fulfilledAt || order.updatedAt || order.orderDate) === todayKey);
        const paidToday = allOrders.filter(order => order.status === 'paid' && getDateKey(order.paidAt || order.updatedAt || order.orderDate) === todayKey);
        const unpaidOrders = activeOrders.filter(order => ['confirmed', 'fulfilled', 'fullfilled'].includes(order.status));
        const todayReturnInvoices = (returnInvoices || []).filter(invoice => getDateKey(invoice.returnedAt || invoice.updatedAt || invoice.createdAt) === todayKey);
        const todayReturnOrders = (returnOrders || []).filter(order => getDateKey(order.returnedAt || order.updatedAt || order.orderDate) === todayKey);
        const productTotals = {};

        todayOrders.forEach(order => {
            (order.items || []).forEach(item => {
                const key = item.productId || item.name || item.productName || 'unknown';
                if (!productTotals[key]) {
                    productTotals[key] = {
                        name: item.name || item.productName || item.name_en || 'Product',
                        quantity: 0,
                        amount: 0
                    };
                }
                productTotals[key].quantity += Number(item.quantity || 0);
                productTotals[key].amount += Number(item.total || (Number(item.quantity || 0) * Number(item.price || 0)));
            });
        });

        return {
            todayKey,
            ordersCreated: todayOrders.length,
            deliveryCount: deliveryToday.length,
            salesCreated: todayOrders.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0),
            fulfilledCount: fulfilledToday.length,
            cashCollected: paidToday.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0),
            unpaidCount: unpaidOrders.length,
            unpaidTotal: unpaidOrders.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0),
            returnCount: todayReturnInvoices.length + todayReturnOrders.length,
            pendingSync: offlineStatusService.getSnapshot().pendingCount || 0,
            failedSync: offlineStatusService.getSnapshot().failedCount || 0,
            topProducts: Object.values(productTotals).sort((a, b) => b.quantity - a.quantity).slice(0, 6)
        };
    };

    const renderEndOfDaySummaryModal = () => {
        const summary = buildEndOfDaySummary();
        const metric = (label, value) => [
            '<div style="padding: 12px; background: var(--color-gray-50); border-radius: 8px;">',
            '  <div style="font-size: 11px; font-weight: 900; color: var(--color-gray-500); text-transform: uppercase;">' + escapeHtml(label) + '</div>',
            '  <div style="font-size: 20px; font-weight: 900; color: var(--color-gray-900); margin-top: 4px;">' + value + '</div>',
            '</div>'
        ].join('');
        const modal = new Modal({
            title: 'End-of-Day Summary',
            size: 'large',
            footer: false,
            content: [
                '<div id="end-of-day-report" style="display: grid; gap: 16px;">',
                '  <div style="display: flex; justify-content: space-between; gap: 12px; align-items: center; flex-wrap: wrap;">',
                '    <div style="font-size: 13px; color: var(--color-gray-500);">Report date: ' + escapeHtml(summary.todayKey) + '</div>',
                '    <button type="button" id="print-end-of-day-report" class="btn btn-secondary btn-sm">Print</button>',
                '  </div>',
                '  <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px;">',
                metric('Orders Created', summary.ordersCreated),
                metric('Delivery Today', summary.deliveryCount),
                metric('Sales Created', formatCurrency(summary.salesCreated)),
                metric('Fulfilled', summary.fulfilledCount),
                metric('Cash Collected', formatCurrency(summary.cashCollected)),
                metric('Unpaid Balance', formatCurrency(summary.unpaidTotal)),
                metric('Unpaid Orders', summary.unpaidCount),
                metric('Returns', summary.returnCount),
                metric('Pending Sync', summary.pendingSync),
                metric('Failed Sync', summary.failedSync),
                '  </div>',
                '  <section style="border-top: 1px solid var(--color-gray-100); padding-top: 12px;">',
                '    <h4 style="font-size: 13px; font-weight: 900; margin: 0 0 8px;">Top Products Today</h4>',
                summary.topProducts.length ? summary.topProducts.map(product => '<div style="display: grid; grid-template-columns: 1fr auto auto; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--color-gray-100); font-size: 12px;"><strong>' + escapeHtml(product.name) + '</strong><span>' + product.quantity + ' units</span><span>' + formatCurrency(product.amount) + '</span></div>').join('') : '<div style="font-size: 12px; color: var(--color-gray-500);">No products sold in orders created today.</div>',
                '  </section>',
                '</div>'
            ].join('')
        });
        modal.open();
        document.getElementById('print-end-of-day-report')?.addEventListener('click', function() {
            window.print();
        });
    };

    const renderPayCheckmarkButton = (row) => {
        const isPending = pendingCheckmarkUpdates.has(row.id);
        const isUpdated = updatedCheckmarkUpdates.has(row.id);
        const stateClass = isPending ? 'is-pending' : (isUpdated ? 'is-updated' : '');
        const title = isPending ? 'Updating...' : (isUpdated ? 'Updated' : 'Mark Paid');
        const disabled = isPending || isUpdated ? 'disabled' : '';

        return `
            <button
                class="btn-icon invoice-checkmark-button ${stateClass}"
                onclick="event.stopPropagation(); window.playClickAnimation(event, 'pay'); window.markAsPaid('${row.id}', event.currentTarget)"
                title="${title}"
                data-order-id="${row.id}"
                ${disabled}
            >
                ${icon('check', 'button-icon')}
            </button>
        `;
    };

    const handleSort = (key) => {
        if (sort.key === key) {
            sort.order = sort.order === 'asc' ? 'desc' : 'asc';
        } else {
            sort.key = key;
            sort.order = 'asc';
        }
        applyFilters();
    };

    window.dashboardHandleTableSort = handleSort;

    var pendingLiveResult = null;
    const renderUI = () => {
        if (!isNavigationStillCurrent(navigationId, expectedRoute)) {
            ignoreStaleRouteResult('dashboard-render-ui', expectedRoute, navigationId);
            return;
        }
        // Any deliberate view render (including applying a date filter) consumes the
        // latest deferred observation, so removing the banner cannot strand old rows.
        if (pendingLiveResult && (!pendingLiveResult.result.meta || pendingLiveResult.result.meta.revision !== dashboardController.currentRevision())) pendingLiveResult = null;
        if (pendingLiveResult) {
            allOrders = pendingLiveResult.result.orders;
            activeOrders = getActiveOrders(allOrders);
            returnOrders = pendingLiveResult.result.returnOrders;
            returnInvoices = pendingLiveResult.result.returnInvoices;
            intelligenceSettings = pendingLiveResult.result.intelligenceSettings;
            if (pendingLiveResult.status.state === 'live') updatedCheckmarkUpdates.forEach(function settled(id) { if (!pendingCheckmarkUpdates.has(id)) updatedCheckmarkUpdates.delete(id); });
            pendingLiveResult = null;
        }
        cleanupCharts();
        const analyticsOrders = getAnalyticsOrders();
        const analyticsReturnOrders = getAnalyticsReturnOrders();
        const analyticsReturnInvoices = getAnalyticsReturnInvoices();
        const stats = dashboardController.loadStats(analyticsOrders, currentPeriod, revenueGranularity, analyticsReturnInvoices, analyticsReturnOrders, intelligenceSettings);
        var dailySales = dashboardController.getDailySales(allOrders);
        const alerts = dashboardController.getRiskAlerts(analyticsOrders);
        const productChart = getProductChartData(stats.charts);
        const workQueueLanes = getWorkQueueLanes();
        const lowStockProducts = getLowStockProducts(inventoryCategories);
        const archivedCount = countArchivedRecords(allOrders);
        console.info('[ANALYTICS] includeArchived: ' + showArchivedAnalytics);
        console.info('[ANALYTICS] source orders total: ' + allOrders.length);
        console.info('[ANALYTICS] source archived total: ' + archivedCount);
        console.info('[ANALYTICS] orders used: ' + analyticsOrders.length);

        container.innerHTML = `
            <div class="dashboard-v2 animate-fade-in"><div id="invoice-productivity-panel"></div>
                <div class="dashboard-toolbar">
                    <div class="dashboard-title-block">
                        <span class="dashboard-eyebrow">Kyrgyz Organics</span>
                        <h1>Orders Overview</h1>
                        <p>Invoices, fulfillment, stock, and payment follow-up in one workspace.</p>
                    </div>
                    <div class="dashboard-toolbar-actions">
                        <label class="dashboard-archive-toggle" for="show-archived-analytics">
                            <input type="checkbox" id="show-archived-analytics" ${showArchivedAnalytics ? 'checked' : ''}>
                            <span>${showArchivedAnalytics ? 'Analytics: active + archived' : 'Analytics: active only'}</span>
                        </label>
                        <div class="segmented-control dashboard-period-control">
                            ${[
                                { value: 'today', label: 'Day' },
                                { value: '7d', label: 'Week' },
                                { value: '30d', label: 'Month' },
                                { value: '90d', label: '3 Months' },
                                { value: '180d', label: '6 Months' },
                                { value: '365d', label: 'Year' },
                                { value: 'all', label: 'All' }
                            ].map(function(option) {
                                return '<button class="time-btn ' + (currentPeriod === option.value ? 'active' : '') + '" data-period="' + option.value + '">' + option.label + '</button>';
                            }).join('')}
                            <div class="date-popover-wrap">
                                <button id="btn-custom-date" class="time-btn ${typeof currentPeriod === 'object' ? 'active' : ''}">${icon('calendar', 'inline-icon')} Custom</button>
                                <div id="custom-date-popover" class="date-popover" style="display: none;">
                                    <div class="date-popover-inputs">
                                        <input type="date" id="custom-start">
                                        <input type="date" id="custom-end">
                                    </div>
                                    <button id="apply-custom-date" class="btn btn-primary btn-sm">Apply</button>
                                </div>
                            </div>
                        </div>
                        <button id="end-of-day-report-btn" class="btn btn-secondary dashboard-new-order">${icon('report', 'button-icon')} End of Day</button>
                        <button id="create-order-btn" class="btn btn-primary dashboard-new-order">${icon('plus', 'button-icon')} ${t('dash_new_order')}</button>
                    </div>
                </div>

                ${alerts ? `
                    <button id="risk-alert" class="dashboard-alert-strip" type="button">
                        ${icon('alert', 'button-icon')} ${escapeHtml(alerts.label)}
                    </button>
                ` : ''}

                <section class="dashboard-card" aria-label="Today's sales" style="padding:16px;margin-bottom:16px">
                    <h2 style="margin:0 0 8px">Today's Sales</h2>
                    <strong style="font-size:28px">${formatCurrency(dailySales.amount)}</strong>
                    <p>${escapeHtml(dailySales.date)} · ${dailySales.count} confirmed orders · Net of returns, including archived sales.</p>
                </section>
                ${reconciliationUnavailable ? '<p role="status">Historical product matches are unavailable. Sales totals remain available; product totals may use historical names. Refresh to retry.</p>' : ''}

                <div class="dashboard-kpi-grid grid-cols-mobile-2">
                    ${renderKPICard("Orders", stats.metrics.orders, false, false, 'orders')}
                    ${renderKPICard("Confirmed Revenue", stats.metrics.revenue, true, false, 'revenue')}
                    ${renderKPICard("Outstanding", stats.metrics.outstanding, true, true, 'balance')}
                    ${renderKPICard("AOV", stats.metrics.aov, true, false, 'average')}
                </div>

                ${renderFinancialIntelligencePanel(stats.intelligence)}

                <div class="dashboard-main-grid">
                    <section class="dashboard-card revenue-card">
                        <div class="dashboard-card-header">
                            <div>
                                <h2>Confirmed Revenue Trend</h2>
                                <p>Net confirmed sales grouped by original order date. Returns are deducted.</p>
                            </div>
                            <div class="segmented-control compact-control">
                                ${['day', 'week', 'month'].map(view => `
                                    <button class="revenue-view-btn ${revenueGranularity === view ? 'active' : ''}" data-revenue-view="${view}">${view}</button>
                                `).join('')}
                            </div>
                        </div>
                        <div class="chart-frame">
                            ${(stats.charts.revenueOverTime.confirmedRevenue || []).some(value => value > 0)
                ? '<canvas id="chart-revenue"></canvas>'
                : '<div class="empty-state">No confirmed revenue in this range yet.</div>'}
                        </div>
                        ${renderRevenueReconciliation(stats.revenueReconciliation)}
                    </section>

                    ${renderAttentionPanel(workQueueLanes, lowStockProducts)}
                </div>

                <div id="inventory-strip-wrapper">${renderInventoryStrip(inventoryCategories)}</div>

                <div class="dashboard-lower-grid">
                    <section class="dashboard-card recent-orders-card">
                        <div class="dashboard-card-header recent-orders-header">
                            <div>
                                <h2>${t('dash_recent_orders')}</h2>
                                <p>Sorted by date with the same view, print, pay, fulfill, and archive workflows.</p>
                            </div>
                            <div class="orders-table-tools">
                                <span class="metric-pill visible-orders-count">${Math.min(filteredOrders.length, tableVisibleLimit)} of ${filteredOrders.length} visible</span>
                                <span class="metric-pill archived-orders-count">${archivedCount} archived</span>
                                <span id="selected-orders-count" class="metric-pill selected-count" style="display: none;">0 selected</span>
                                <div class="segmented-control compact-control archived-filter-control" aria-label="Recent orders archive filter">
                                    <button type="button" class="archived-filter-btn ${archivedFilter === 'active' ? 'active' : ''}" data-archived-filter="active">Active</button>
                                    <button type="button" class="archived-filter-btn ${archivedFilter === 'archived' ? 'active' : ''}" data-archived-filter="archived">Archived</button>
                                    <button type="button" class="archived-filter-btn ${archivedFilter === 'all' ? 'active' : ''}" data-archived-filter="all">All</button>
                                </div>
                                <button id="view-archived-orders" class="btn btn-secondary btn-sm" type="button">View Archived</button>
                                <button id="archive-selected-orders" class="btn btn-secondary btn-sm" disabled>Archive Selected</button>
                                <select id="filter-status" class="dashboard-select">
                                    <option value="all" ${filters.status === 'all' ? 'selected' : ''}>Status: All</option>
                                    <option value="needs_invoice" ${filters.status === 'needs_invoice' ? 'selected' : ''}>Needs Invoice</option>
                                    <option value="needs_printing" ${filters.status === 'needs_printing' ? 'selected' : ''}>Needs Printing</option>
                                    <option value="due-today" ${filters.status === 'due-today' ? 'selected' : ''}>Due Today</option>
                                    <option value="overdue" ${filters.status === 'overdue' ? 'selected' : ''}>Overdue</option>
                                    <option value="confirmed" ${filters.status === 'confirmed' ? 'selected' : ''}>Confirmed</option>
                                    <option value="any_return" ${filters.status === 'any_return' ? 'selected' : ''}>Any Return</option>
                                    <option value="partially_returned" ${filters.status === 'partially_returned' ? 'selected' : ''}>Partially Returned</option>
                                    <option value="returned" ${filters.status === 'returned' ? 'selected' : ''}>Returned</option>
                                    <option value="fulfilled" ${filters.status === 'fulfilled' ? 'selected' : ''}>Fulfilled</option>
                                    <option value="paid" ${filters.status === 'paid' ? 'selected' : ''}>Paid</option>
                                    <option value="archived" ${filters.status === 'archived' ? 'selected' : ''}>Archived</option>
                                </select>
                            </div>
                        </div>
                        <div id="orders-table-wrapper" class="orders-table-wrapper"></div>
                    </section>

                    ${renderTopProductsList(productChart)}
                </div>

                <div class="dashboard-side-grid">
                    <section class="dashboard-card">
                        <div class="dashboard-card-header">
                            <div>
                                <h2>Order Pipeline</h2>
                                <p>Current orders by stage using existing statuses and return state.</p>
                        </div>
                    </div>
                        ${renderPipeline(stats.charts.statusPipeline)}
                    </section>

                    <section class="dashboard-card hide-mobile">
                        <div class="dashboard-card-header">
                            <div>
                                <h2>Adjusted Units</h2>
                                <p>Final adjusted quantities across the selected date range.</p>
                            </div>
                        </div>
                        <div class="mini-chart-frame">
                            ${(stats.charts.unitDemandOverTime.data || []).some(value => value > 0)
                ? '<canvas id="chart-units"></canvas>'
                : '<div class="empty-state compact">No unit demand in this range.</div>'}
                        </div>
                    </section>
                </div>

                ${renderReturnAnalytics(stats.charts.returnedItems)}
            </div>
            <div id="bulk-invoice-action-bar" class="bulk-invoice-action-bar" style="display:none;">
                <strong id="bulk-invoice-selected-label">0 invoices selected</strong>
                <div class="bulk-invoice-action-buttons">
                    <button id="clear-invoice-selection" class="btn btn-secondary btn-sm" type="button">Clear selection</button>
                    <button id="prepare-selected-invoices" class="btn btn-secondary btn-sm" type="button">Prepare selected invoices</button><button id="quick-print-full" class="btn btn-primary btn-sm" type="button" disabled>Quick Print — Full</button>
                    <button id="quick-print-two-up" class="btn btn-secondary btn-sm" type="button" disabled>Quick Print — 2-Up Portrait</button>
                    ${window.desktopApp ? '<button id="desktop-delivery-run" class="btn btn-primary btn-sm" type="button" disabled>Print delivery run</button>' : ''}
                </div>
            </div>
        `;

        initCharts(stats.charts, productChart);
        attachFinancialIntelligencePanel();
        mountInvoiceProductivityPanel(container.querySelector('#invoice-productivity-panel'), allOrders);
        attachListeners();
        applyFilters();
        if (!reconciliationUnavailable) { mountProductReconciliation(container, refreshDashboardDataPreservingState, expectedRoute); }
    };

    const getProductChartData = (charts) => {
        if (selectedProductCategory) {
            const products = charts.topProductsByCategory?.[selectedProductCategory.id] || { labels: [], data: [], ids: [], fullLabels: [] };
            return {
                ...products,
                mode: 'category-products',
                title: selectedProductCategory.name.toUpperCase(),
                subtitle: 'Top products within this category. Click the button to go back.',
                buttonLabel: 'Back to Categories',
                backgroundColor: '#b45309'
            };
        }

        if (productChartMode === 'categories') {
            return {
                ...charts.topCategories,
                mode: 'categories',
                title: 'TOP CATEGORIES',
                subtitle: 'Click a category to see its best-selling products',
                buttonLabel: 'Top Products',
                backgroundColor: '#0f766e'
            };
        }

        return {
            ...charts.topProducts,
            mode: 'products',
            title: 'TOP PRODUCTS',
            subtitle: 'Best-selling items by adjusted units in this period',
            buttonLabel: 'Top Categories',
            backgroundColor: '#b45309'
        };
    };

    const getLowStockProducts = (categories = []) => categories
        .flatMap(category => (category.products || []).map(product => ({ ...product, categoryName: category.name || category.title || '' })))
        .filter(product => Number(product.left ?? 0) <= 5)
        .sort((a, b) => Number(a.left ?? 0) - Number(b.left ?? 0));

    const renderKPICard = (label, data = {}, isCurrency, inverted = false, iconName = 'orders') => {
        const delta = Number(data.delta || 0);
        const isUp = delta > 0;
        const isFlat = delta === 0;
        const trendClass = isFlat ? 'neutral' : (inverted ? (isUp ? 'attention' : 'positive') : (isUp ? 'positive' : 'attention'));
        const trendLabel = inverted
            ? (isFlat ? 'steady balance' : (isUp ? 'balance up' : 'balance down'))
            : (isFlat ? 'steady' : `${isUp ? 'up' : 'down'} ${Math.abs(delta)}%`);
        const displayValue = isCurrency ? formatCurrency(data.value || 0) : (data.value || 0);

        return `
            <section class="dashboard-kpi-card ${inverted ? 'attention-metric' : ''}">
                <div class="kpi-card-top">
                    <span class="kpi-icon">${icon(iconName, 'kpi-svg')}</span>
                    <span class="kpi-trend ${trendClass}">${isFlat ? '-' : (isUp ? '↑' : '↓')} ${trendLabel}</span>
                </div>
                <div>
                    <div class="kpi-label">${escapeHtml(label)}</div>
                    <div class="kpi-value">${displayValue}</div>
                </div>
                <div class="kpi-spark" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
                <div class="kpi-caption">vs prior period</div>
            </section>
        `;
    };

    const renderAttentionPanel = (lanes, lowStockProducts) => {
        const attentionItems = lanes
            .filter(lane => lane.count > 0 && lane.id !== 'ready_archive')
            .slice(0, 5);

        return `
            <aside class="dashboard-card attention-panel">
                <div class="dashboard-card-header">
                    <div>
                        <h2>Today&apos;s Actions</h2>
                        <p>Calculated from current orders, invoices, returns, and inventory.</p>
                    </div>
                    <button type="button" class="btn btn-secondary btn-sm work-queue-lane-reset">Show All</button>
                </div>
                <div class="attention-list">
                    ${attentionItems.length ? attentionItems.map(item => `
                        <button type="button" class="attention-item work-queue-lane ${filters.status === item.id ? 'active' : ''}" data-work-filter="${item.id}">
                            <span class="attention-count">${item.count}</span>
                            <span>
                                <strong>${escapeHtml(item.title)}</strong>
                                <small>${escapeHtml(item.action)}</small>
                            </span>
                        </button>
                    `).join('') : '<div class="empty-state compact">No urgent order actions for the selected data.</div>'}
                </div>
                <div id="orders-attention-stock">${renderAttentionStock(lowStockProducts)}</div>
            </aside>
        `;
    };

    function renderAttentionStock(products) {
        if (!products.length) return '';
        return `
            <div class="attention-stock">
                <div class="attention-stock-header">
                    <strong>Low Stock</strong>
                    <button type="button" id="attention-inventory-btn" class="text-link-btn">Open Inventory</button>
                </div>
                ${products.slice(0, 4).map(function renderLowStockProduct(product) {
                    return '<div class="attention-stock-row"><span>' + escapeHtml(product.displayName || product.name || 'Product')
                        + '</span><strong>' + Number(product.left || 0) + ' left</strong></div>';
                }).join('')}
            </div>
        `;
    }

    const renderTopProductsList = (productChart) => {
        const rows = (productChart.fullLabels || productChart.labels || []).map((label, index) => ({
            label,
            units: productChart.data?.[index] || 0,
            revenue: productChart.revenue?.[index] || 0,
            id: productChart.ids?.[index] || label
        })).filter(row => row.units > 0);

        return `
            <section class="dashboard-card top-products-card">
                <div class="dashboard-card-header">
                    <div>
                        <h2>${escapeHtml(productChart.title.replace(/_/g, ' '))}</h2>
                        <p>${escapeHtml(productChart.subtitle)}</p>
                    </div>
                    <button id="toggle-product-chart-mode" class="btn btn-secondary btn-sm">${escapeHtml(productChart.buttonLabel)}</button>
                </div>
                <div class="ranked-product-list">
                    ${rows.length ? rows.map((row, index) => `
                        <button type="button" class="ranked-product-row ${productChart.mode === 'categories' ? 'is-clickable product-category-row' : ''}" data-category-index="${index}">
                            <span class="rank-number">${index + 1}</span>
                            <span class="rank-product-main">
                                <strong>${escapeHtml(row.label)}</strong>
                                <small>${row.units} adjusted units</small>
                            </span>
                            <span class="rank-revenue">${formatCurrency(row.revenue)}</span>
                        </button>
                    `).join('') : '<div class="empty-state compact">No product movement in this range.</div>'}
                </div>
            </section>
        `;
    };

    const renderPipeline = (pipeline) => {
        const max = Math.max(...(pipeline.data || [0]), 1);

        return `
            <div class="pipeline-rail">
                ${(pipeline.labels || []).map((label, index) => {
            const count = pipeline.data?.[index] || 0;
            const percent = Math.max(4, Math.round((count / max) * 100));
            const key = label.toLowerCase().replace(/\s+/g, '-');

            return `
                        <button type="button" class="pipeline-stage pipeline-${key} ${filters.status === key || (filters.status === 'partially_returned' && key === 'partially-returned') || (archivedFilter === 'archived' && key === 'archived') ? 'active' : ''}" data-pipeline-status="${key}" aria-label="View ${escapeHtml(label)} orders">
                            <span class="pipeline-stage-top">
                                <strong>${escapeHtml(label)}</strong>
                                <span>${count}</span>
                            </span>
                            <span class="pipeline-meter"><span style="width: ${percent}%;"></span></span>
                        </button>
                    `;
        }).join('')}
            </div>
        `;
    };

    const getWorkQueueLanes = () => {
        const payableStatuses = ['confirmed', 'fulfilled', 'fullfilled'];
        const lanes = [
            {
                id: 'needs_invoice',
                title: 'Needs Invoice',
                action: 'Confirm or generate',
                tone: '#eff6ff',
                count: activeOrders.filter(order => ['draft', 'pending'].includes(order.status)).length
            },
            {
                id: 'needs_printing',
                title: 'Needs Printing',
                action: 'Print customer copy',
                tone: '#fff7ed',
                count: activeOrders.filter(order => payableStatuses.includes(order.status) && !order.isPrinted).length
            },
            {
                id: 'due-today',
                title: 'Due Today',
                action: 'Collect or fulfill',
                tone: '#fefce8',
                count: activeOrders.filter(order => order.agingDays === 0 && payableStatuses.includes(order.status)).length
            },
            {
                id: 'overdue',
                title: 'Overdue',
                action: 'Follow up',
                tone: '#fef2f2',
                count: activeOrders.filter(order => order.agingDays >= 1 && payableStatuses.includes(order.status)).length
            },
            {
                id: 'any_return',
                title: 'Returns Pending',
                action: 'Review returned items',
                tone: '#fff7ed',
                count: activeOrders.filter(order => isReturnFilterMatch(order, 'any_return') || order.returnRequested).length
            },
            {
                id: 'ready_archive',
                title: 'Ready to Archive',
                action: 'Clean active list',
                tone: '#f0fdf4',
                count: activeOrders.filter(order => ['paid', 'returned', 'fully_returned'].includes(order.status) || isReturnFilterMatch(order, 'returned')).length
            }
        ];

        return lanes;
    };

    const renderWorkQueue = (lanes) => `
        <section class="card" style="padding: 12px; margin: 0;">
            <div style="display: flex; justify-content: space-between; gap: 12px; align-items: center; margin-bottom: 10px; flex-wrap: wrap;">
                <div>
                    <h3 style="font-size: 13px; font-weight: 900; margin: 0;">Today&apos;s Work Queue</h3>
                    <div style="font-size: 11px; color: var(--color-gray-500); margin-top: 2px;">Tap a lane to focus the orders table on the next action.</div>
                </div>
                <button type="button" class="btn btn-secondary btn-sm work-queue-lane-reset" style="font-size: 11px; padding: 4px 10px;">Show All</button>
            </div>
            <div class="work-queue-grid">
                ${lanes.map(lane => `
                    <button type="button" class="work-queue-lane ${filters.status === lane.id ? 'active' : ''}" data-work-filter="${lane.id}" style="background: ${lane.tone}; text-align: left;">
                        <span class="work-queue-count">${lane.count}</span>
                        <span class="work-queue-title">${lane.title}</span>
                        <span class="work-queue-action">${lane.action}</span>
                    </button>
                `).join('')}
            </div>
        </section>
    `;

    const renderInventoryStrip = (categories) => {
        var streamStatus = dashboardController.liveStatus ? dashboardController.liveStatus() : { state: 'disabled' };
        var streamLabel = streamStatus.state === 'disabled' ? '' : 'Order / latest250 invoice observations: ' + streamStatus.state + '. Reference and stock data refresh with the existing Refresh action.';
        if (streamStatus.testMode) streamLabel = 'LIVE ORDERS TEST MODE. ' + (streamLabel || 'Waiting for authenticated Orders session.');
        if (streamStatus.state === 'error') streamLabel = (streamStatus.testMode ? 'LIVE ORDERS TEST MODE. ' : '') + 'Live updates interrupted. Cached data is shown; use Refresh Stock to retry. Payment saves are separate.';
        const products = categories
            .flatMap(cat => cat.products || [])
            .sort((a, b) => (a.left ?? 0) - (b.left ?? 0));

        if (products.length === 0) {
            return '<div class="dashboard-card inventory-strip"><h3>Inventory Left Today</h3><p>Stock has not loaded, or no inventory products are configured.</p><button id="refresh-stock-btn" class="btn btn-secondary btn-sm">Refresh Orders &amp; Stock</button> <button id="open-inventory-btn" class="btn btn-secondary btn-sm">Open Inventory</button></div>';
        }

        return `
            <div class="dashboard-card inventory-strip">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 12px;">
                    <div>
                        <h3 style="font-size: 12px; font-weight: 700; color: var(--color-gray-800); margin: 0;">Inventory Left Today</h3>
                        <div style="font-size: 10px; color: var(--color-gray-400); margin-top: 2px;">${escapeHtml(streamLabel)}<br>${escapeHtml(inventoryDate)} · Stock remaining after saved orders, as shown in Inventory</div>
                    </div>
                    <div style="display: flex; flex-wrap: wrap; gap: 8px;">
                        <button id="refresh-stock-btn" class="btn btn-secondary btn-sm" style="font-size: 11px;">Refresh Orders &amp; Stock</button>
                        <button id="open-inventory-btn" class="btn btn-secondary btn-sm" style="font-size: 11px;">Open Inventory</button>
                    </div>
                </div>

                <div style="display: flex; gap: 10px; overflow-x: auto; padding-bottom: 4px; -webkit-overflow-scrolling: touch;">
                    ${products.map(product => {
            const left = product.left ?? 0;
            const tone = left <= 0
                ? { bg: '#fef2f2', border: '#fecaca', count: '#dc2626', label: '#991b1b' }
                : left <= 5
                    ? { bg: '#fffbeb', border: '#fde68a', count: '#d97706', label: '#92400e' }
                    : { bg: '#f0fdf4', border: '#bbf7d0', count: '#16a34a', label: '#166534' };

            return `
                            <div style="
                                min-width: 180px;
                                max-width: 180px;
                                border: 1px solid ${tone.border};
                                background: ${tone.bg};
                                border-radius: 12px;
                                padding: 10px;
                                display: flex;
                                align-items: center;
                                gap: 10px;
                                flex-shrink: 0;
                            ">
                                <div style="width: 52px; height: 52px; border-radius: 10px; overflow: hidden; background: white; border: 1px solid rgba(0,0,0,0.05); flex-shrink: 0;">
                                    ${product.imageUrl
                    ? `<img src="${product.imageUrl}" alt="${escapeHtml(product.displayName || product.name || 'Product')}" style="width: 100%; height: 100%; object-fit: cover;">`
                    : '<div style="display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; font-size: 12px; font-weight: 900; color: var(--color-primary-700);">KO</div>'}
                                </div>
                                <div style="min-width: 0; display: flex; flex-direction: column; gap: 3px;">
                                    <div style="font-size: 12px; font-weight: 700; color: var(--color-gray-900); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                                        ${escapeHtml(product.displayName || product.name || 'Product')}
                                    </div>
                                    <div style="font-size: 10px; color: ${tone.label}; font-weight: 700; text-transform: uppercase; letter-spacing: 0;">
                                        ${left <= 0 ? 'Out / Oversold' : left <= 5 ? 'Low stock' : 'In stock'}
                                    </div>
                                    <div style="font-size: 18px; font-weight: 800; color: ${tone.count}; line-height: 1;">
                                        ${left}
                                    </div>
                                    <div style="font-size: 10px; color: var(--color-gray-500);">
                                        left
                                    </div>
                                </div>
                            </div>
                        `;
        }).join('')}
                </div>
            </div>
        `;
    };

    const renderBreakdownRow = (label, amount, icon, isRed = false) => `
        <div style="display: flex; justify-content: space-between; align-items: center;">
            <div style="display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--color-gray-600);">
                <span>${label}</span>
            </div>
            <div style="display: flex; gap: 8px; align-items: center;">
                <span style="font-weight: 700; font-size: 13px; color: ${isRed ? '#b91c1c' : 'var(--color-gray-900)'};">${formatCurrency(amount)}</span>
                <span style="font-size: 14px; opacity: 0.5;">${icon}</span>
            </div>
        </div>
    `;

    const renderReturnAnalytics = (returns) => {
        const productRows = (returns.byProduct || []).slice(0, 6);
        const dateRows = (returns.byDate || []).slice(-6).reverse();
        const courierRows = (returns.byCourier || []).slice(0, 4);
        const customerRows = (returns.byCustomer || []).slice(0, 4);
        const sourceRows = (returns.bySource || []).slice(0, 2);
        const returnPercent = Number(returns.returnPercent || 0).toFixed(1);

        return `
            <div class="card" style="padding: 12px; margin: 0; display: grid; grid-template-columns: minmax(220px, 0.8fr) minmax(260px, 1.2fr) minmax(260px, 1fr); gap: 12px; align-items: stretch;">
                <div style="display: flex; flex-direction: column; gap: 10px;">
                    <div>
                        <h3 style="font-size: 12px; font-weight: 800; color: var(--color-gray-800); margin: 0;">Total returned</h3>
                        <div style="font-size: 10px; color: var(--color-gray-400); margin-top: 2px;">Invoice returns and courier returns. Deleted/cancelled orders excluded.</div>
                    </div>
                    <div style="display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 8px;">
                        <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 10px;">
                            <div style="font-size: 10px; color: #92400e; font-weight: 800; text-transform: uppercase;">Quantity</div>
                            <div style="font-size: 22px; color: #b45309; font-weight: 900; margin-top: 4px;">${returns.totalReturnedQuantity || 0}</div>
                        </div>
                        <div style="background: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 10px;">
                            <div style="font-size: 10px; color: #9a3412; font-weight: 800; text-transform: uppercase;">Value</div>
                            <div style="font-size: 18px; color: #c2410c; font-weight: 900; margin-top: 6px;">${formatCurrency(returns.totalReturnedAmount || 0)}</div>
                        </div>
                        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px;">
                            <div style="font-size: 10px; color: #475569; font-weight: 800; text-transform: uppercase;">Orders</div>
                            <div style="font-size: 22px; color: #334155; font-weight: 900; margin-top: 4px;">${returns.returnedOrdersCount || 0}</div>
                        </div>
                        <div style="background: #fef3c7; border: 1px solid #fde68a; border-radius: 8px; padding: 10px;">
                            <div style="font-size: 10px; color: #92400e; font-weight: 800; text-transform: uppercase;">Partial</div>
                            <div style="font-size: 22px; color: #92400e; font-weight: 900; margin-top: 4px;">${returns.partiallyReturnedCount || 0}</div>
                        </div>
                        <div style="background: #fffbeb; border: 1px solid #fcd34d; border-radius: 8px; padding: 10px;">
                            <div style="font-size: 10px; color: #78350f; font-weight: 800; text-transform: uppercase;">Full</div>
                            <div style="font-size: 22px; color: #78350f; font-weight: 900; margin-top: 4px;">${returns.fullyReturnedCount || 0}</div>
                        </div>
                        <div style="background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 8px; padding: 10px;">
                            <div style="font-size: 10px; color: #0f766e; font-weight: 800; text-transform: uppercase;">Return %</div>
                            <div style="font-size: 20px; color: #0f766e; font-weight: 900; margin-top: 6px;">${returnPercent}%</div>
                        </div>
                    </div>
                    <div style="display: grid; gap: 6px;">
                        ${sourceRows.length ? sourceRows.map(row => `
                            <div style="display: grid; grid-template-columns: 1fr auto auto; gap: 8px; align-items: center; font-size: 11px; padding: 7px 8px; background: var(--color-gray-50); border-radius: 6px;">
                                <span style="font-weight: 800;">${row.label}</span>
                                <span style="font-weight: 900; color: ${row.source === 'courier' ? '#0f766e' : '#b45309'};">${row.quantity}</span>
                                <span style="font-weight: 800; color: var(--color-gray-600);">${formatCurrency(row.amount)}</span>
                            </div>
                        `).join('') : '<div style="padding: 10px; color: var(--color-gray-500); font-size: 12px; background: var(--color-gray-50); border-radius: 8px;">No invoice returns or courier returns in this period.</div>'}
                    </div>
                    <div style="flex: 1; min-height: 110px;">
                        ${(returns.byDate || []).length ? '<canvas id="chart-returns"></canvas>' : '<div style="height: 100%; display: grid; place-items: center; color: var(--color-gray-400); font-size: 12px; background: var(--color-gray-50); border-radius: 8px;">No returns found for this period.</div>'}
                    </div>
                </div>
                <div style="display: flex; flex-direction: column; min-width: 0;">
                    <h4 style="font-size: 11px; font-weight: 800; color: var(--color-gray-500); margin: 0 0 8px;">BY PRODUCT</h4>
                    <div style="display: grid; gap: 6px;">
                        ${productRows.length ? productRows.map(row => `
                            <div style="display: grid; grid-template-columns: 1fr auto auto auto; gap: 10px; align-items: center; font-size: 12px; padding: 8px; background: var(--color-gray-50); border-radius: 6px;">
                                <span style="font-weight: 800; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${row.productName}</span>
                                <span style="font-weight: 900; color: #b45309;">${row.quantity}</span>
                                <span style="font-weight: 900; color: #0f766e;">${Number(row.returnPercent || 0).toFixed(1)}%</span>
                                <span style="font-weight: 800; color: var(--color-gray-600);">${formatCurrency(row.amount)}</span>
                            </div>
                        `).join('') : '<div style="padding: 18px; color: var(--color-gray-500); font-size: 13px; background: var(--color-gray-50); border-radius: 8px;">No returned items yet.</div>'}
                    </div>
                </div>
                <div style="display: flex; flex-direction: column; min-width: 0;">
                    <h4 style="font-size: 11px; font-weight: 800; color: var(--color-gray-500); margin: 0 0 8px;">BY DATE</h4>
                    <div style="display: grid; gap: 6px; margin-bottom: 10px;">
                        ${dateRows.length ? dateRows.map(row => `
                            <div style="display: grid; grid-template-columns: 1fr auto auto; gap: 10px; align-items: center; font-size: 12px; padding: 8px; background: var(--color-gray-50); border-radius: 6px;">
                                <span style="font-weight: 800;">${row.date}</span>
                                <span style="font-weight: 900; color: #b45309;">${row.quantity}</span>
                                <span style="font-weight: 800; color: var(--color-gray-600);">${formatCurrency(row.amount)}</span>
                            </div>
                        `).join('') : '<div style="padding: 18px; color: var(--color-gray-500); font-size: 13px; background: var(--color-gray-50); border-radius: 8px;">No returns found for this period.</div>'}
                    </div>
                    <h4 style="font-size: 11px; font-weight: 800; color: var(--color-gray-500); margin: 0 0 8px;">RETURNS BY COURIER</h4>
                    <div style="display: grid; gap: 6px;">
                        ${courierRows.length ? courierRows.map(row => `
                            <div style="display: grid; grid-template-columns: 1fr auto auto; gap: 10px; align-items: center; font-size: 12px; padding: 8px; background: #f0fdfa; border-radius: 6px;">
                                <span style="font-weight: 800; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${row.courierName}</span>
                                <span style="font-weight: 900; color: #0f766e;">${row.quantity}</span>
                                <span style="font-weight: 800; color: var(--color-gray-600);">${formatCurrency(row.amount)}</span>
                            </div>
                        `).join('') : '<div style="padding: 12px; color: var(--color-gray-500); font-size: 12px; background: var(--color-gray-50); border-radius: 8px;">No courier returns in this period.</div>'}
                    </div>
                    <h4 style="font-size: 11px; font-weight: 800; color: var(--color-gray-500); margin: 12px 0 8px;">RETURNS BY CUSTOMER</h4>
                    <div style="display: grid; gap: 6px;">
                        ${customerRows.length ? customerRows.map(row => `
                            <div style="display: grid; grid-template-columns: 1fr auto auto; gap: 10px; align-items: center; font-size: 12px; padding: 8px; background: #eff6ff; border-radius: 6px;">
                                <span style="font-weight: 800; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${row.customerName}</span>
                                <span style="font-weight: 900; color: #2563eb;">${row.quantity}</span>
                                <span style="font-weight: 800; color: var(--color-gray-600);">${formatCurrency(row.amount)}</span>
                            </div>
                        `).join('') : '<div style="padding: 12px; color: var(--color-gray-500); font-size: 12px; background: var(--color-gray-50); border-radius: 8px;">No customer returns in this period.</div>'}
                    </div>
                </div>
            </div>
        `;
    };

    const initCharts = (chartData, productChart) => {
        const ctxRev = document.getElementById('chart-revenue')?.getContext('2d');
        const ctxUnits = document.getElementById('chart-units')?.getContext('2d');
        const ctxReturns = document.getElementById('chart-returns');

        // Revenue Chart (Line) - Compact
        if (ctxRev) {
            chartInstances.rev = new Chart(ctxRev, {
            type: 'line',
            data: {
                labels: chartData.revenueOverTime.labels,
                datasets: [
                    {
                        label: 'Confirmed Revenue',
                        data: chartData.revenueOverTime.confirmedRevenue || chartData.revenueOverTime.gross,
                        borderColor: '#10b981',
                        backgroundColor: (ctx) => {
                            const gradient = ctx.chart.ctx.createLinearGradient(0, 0, 0, 300);
                            gradient.addColorStop(0, 'rgba(16, 185, 129, 0.1)');
                            gradient.addColorStop(1, 'rgba(16, 185, 129, 0)');
                            return gradient;
                        },
                        fill: true,
                        tension: 0.4,
                        borderWidth: 3,
                        pointRadius: 0,
                        pointHoverRadius: 5
                    }
                ]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: '#1e293b',
                        padding: 6,
                        titleFont: { size: 10 },
                        bodyFont: { size: 10 },
                        cornerRadius: 4,
                        intersect: false
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        border: { display: false },
                        grid: { color: '#f1f5f9' },
                        ticks: { color: '#94a3b8', font: { size: 9 }, maxTicksLimit: 4, padding: 0 }
                    },
                    x: {
                        border: { display: false },
                        grid: { display: false },
                        ticks: { color: '#94a3b8', font: { size: 9 }, maxTicksLimit: 6, padding: 0 }
                    }
                },
                layout: { padding: 0 }
            }
        });
        }

        const commonBarOptions = {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            layout: { padding: 0 },
            scales: {
                y: { display: false, border: { display: false } },
                x: { display: false, border: { display: false } }
            }
        };

        // Adjusted Units Chart
        if (ctxUnits) {
            chartInstances.units = new Chart(ctxUnits, {
            type: 'bar',
            data: {
                labels: chartData.unitDemandOverTime.labels,
                datasets: [{
                    label: 'Adjusted Units',
                    data: chartData.unitDemandOverTime.data,
                    backgroundColor: '#0f766e',
                    borderRadius: 2,
                    barThickness: 'flex',
                    maxBarThickness: 16
                }]
            },
            options: {
                ...commonBarOptions,
                scales: {
                    y: {
                        beginAtZero: true,
                        border: { display: false },
                        grid: { color: '#f1f5f9' },
                        ticks: { color: '#94a3b8', font: { size: 9 }, maxTicksLimit: 4 }
                    },
                    x: {
                        border: { display: false },
                        grid: { display: false },
                        ticks: { color: '#94a3b8', font: { size: 9 }, maxTicksLimit: 6 }
                    }
                }
            }
        });
        }

        if (ctxReturns) {
            chartInstances.returns = new Chart(ctxReturns, {
                type: 'bar',
                data: {
                    labels: chartData.returnedItems.labels,
                    datasets: [{
                        label: 'Returned Quantity',
                        data: chartData.returnedItems.quantities,
                        backgroundColor: '#b45309',
                        borderRadius: 3,
                        barThickness: 'flex',
                        maxBarThickness: 16
                    }]
                },
                options: {
                    ...commonBarOptions,
                    scales: {
                        y: {
                            beginAtZero: true,
                            border: { display: false },
                            grid: { color: '#f1f5f9' },
                            ticks: { color: '#94a3b8', font: { size: 9 }, maxTicksLimit: 4 }
                        },
                        x: {
                            border: { display: false },
                            grid: { display: false },
                            ticks: { color: '#94a3b8', font: { size: 9 }, maxTicksLimit: 5 }
                        }
                    }
                }
            });
        }
    };

    const applyFilters = () => {
        tableVisibleLimit = ORDERS_TABLE_PAGE_SIZE;
        const sourceOrders = getOrdersForArchivedFilter();
        filteredOrders = sourceOrders.filter(o => {
            const status = getAnalyticsStatus(o);
            const payable = ['confirmed', 'fulfilled', 'fullfilled'].includes(status);
            const matchesStatus = filters.status === 'all' ? true :
                filters.status === 'archived' ? isArchivedRecord(o) :
                filters.status === 'needs_invoice' ? ['draft', 'pending'].includes(status) :
                filters.status === 'needs_printing' ? (!o.isPrinted && payable) :
                filters.status === 'ready_archive' ? (['paid', 'returned', 'fully_returned'].includes(status) || isReturnFilterMatch(o, 'returned')) :
                filters.status === 'overdue' ? (o.agingDays >= 1 && payable) :
                    filters.status === 'due-today' ? (o.agingDays === 0 && payable) :
                    ['returned', 'partially_returned', 'partial_return', 'fully_returned', 'any_return'].includes(filters.status) ? isReturnFilterMatch(o, filters.status) :
                        status === filters.status;

            const matchesDrill = !filters.drill ? true :
                filters.drill.type === 'aging' ? (
                    filters.drill.value === 2 ? o.agingDays >= 30 :
                        filters.drill.value === 1 ? (o.agingDays >= 1 && o.agingDays < 30) :
                            (o.agingDays === 0 && payable)
                ) : true;

            return matchesStatus && matchesDrill;
        });

        filteredOrders.sort((a, b) => {
            if (a.isPrinted !== b.isPrinted && archivedFilter === 'active') {
                return a.isPrinted ? 1 : -1;
            }

            let valA = sort.key === 'recent' ? getRecordActivityTimestamp(a) : a[sort.key];
            let valB = sort.key === 'recent' ? getRecordActivityTimestamp(b) : b[sort.key];

            if (sort.key === 'orderDate') {
                valA = valA?.toDate ? valA.toDate() : new Date(valA);
                valB = valB?.toDate ? valB.toDate() : new Date(valB);
            }

            if (valA < valB) return sort.order === 'asc' ? -1 : 1;
            if (valA > valB) return sort.order === 'asc' ? 1 : -1;
            return 0;
        });

        refreshTable();
    };

    const refreshTable = () => {
        const visibleOrders = filteredOrders.slice(0, tableVisibleLimit);
        const hiddenOrderCount = Math.max(0, filteredOrders.length - visibleOrders.length);
        const table = new DataTable({
            columns: [
                {
                    key: 'select',
                    label: `<input type="checkbox" id="select-all-orders" title="Select all filtered orders" aria-label="Select all filtered orders" style="cursor: pointer;">`,
                    sortable: false,
                    align: 'center',
                    render: (val, row) => `
                        <input
                            type="checkbox"
                            class="order-select-checkbox"
                            data-id="${row.id}"
                            ${selectedOrderIds.has(row.id) ? 'checked' : ''}
                            ${isBulkSelectableOrder(row) ? '' : 'disabled'}
                            title="${getOrderInvoiceSelectionTitle(row)}"
                            onclick="event.stopPropagation();"
                            style="cursor: ${isBulkSelectableOrder(row) ? 'pointer' : 'not-allowed'};"
                        >
                    `
                },
                {
                    key: 'status', label: 'Cat', align: 'center', render: (val, row) => {
                        const cat = (row.customerCategory || 'C');
                        const catColor = row.isPrinted ? '#10b981' : '#475569';
                        const catBg = row.isPrinted ? '#d1fae5' : '#f1f5f9';
                        return `<div title="${row.isPrinted ? 'Printed' : 'Not printed yet; Quick Print is available'}" style="width: 24px; height: 24px; border-radius: 4px; background: ${catBg}; color: ${catColor}; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 11px;">${cat}</div>`;
                    }
                },
                { key: 'id', label: t('table_order_id'), render: (val, row) => `<span style="color: ${row.isPrinted ? '#10b981' : '#475569'}; font-size: 11px;">#${val.slice(-6)}</span>` },
                {
                    key: 'customerName', label: t('table_customer'), render: (val, row) => `
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                        <span style="font-weight: 700; color: ${row.isPrinted ? '#10b981' : '#475569'};">${val}</span>
                        <div style="display: flex; gap: 4px; align-items: center;">
                            <button class="btn-icon" onclick="event.stopPropagation(); window.playClickAnimation(event, 'print'); window.printOrder('${row.id}')" title="Print Invoice" style="color: ${row.isPrinted ? '#0f7a46' : '#b45309'}; background: transparent; padding: 2px;">
                                ${icon('print', 'button-icon')}
                            </button>
                        </div>
                    </div>
                ` },
                { key: 'orderDate', label: t('table_date'), render: (val, row) => `<span style="color: ${row.isPrinted ? '#10b981' : '#475569'};">${formatDate(val)}</span>` },
                { key: 'totalAmount', label: t('table_total'), align: 'right', render: (val, row) => `<span style="font-weight: 700; color: ${row.isPrinted ? '#10b981' : '#475569'};">${formatCurrency(val)}</span>` },
                {
                    key: 'agingDays',
                    label: 'Due',
                    align: 'right',
                    render: (val, row) => {
                        const textColor = row.isPrinted ? '#10b981' : '#475569';
                        if (row.status === 'paid' || row.status === 'draft') return `<span style="color: ${textColor};">-</span>`;
                        if (val === 0) return `<span style="color: ${textColor}; font-weight: 700; font-size: 11px;">TODAY</span>`;
                        return `<span style="font-weight: 800; color: ${textColor};">${val}d Overdue</span>`;
                    }
                },
                { key: 'status', label: t('table_status'), align: 'center', render: (val, row) => (isArchivedRecord(row) ? '<span class="status-badge" style="background:#f1f5f9;color:#475569;margin-right:4px;">Archived</span>' : '') + createStatusBadge(row) },
                { key: 'syncState', label: 'Sync', align: 'center', render: (val, row) => renderInvoiceSyncPill(row) }
            ],
            data: visibleOrders,
            sortKey: sort.key,
            sortOrder: sort.order,
            sortHandlerName: 'dashboardHandleTableSort',
            onRowClick: (row) => router.navigate(ROUTES.ORDER_DETAIL.replace(':id', row.id)),
            mobileCard: (row) => `
                <div style="display: grid; gap: 10px;">
                    <div style="display: flex; justify-content: space-between; gap: 10px; align-items: flex-start;">
                        <label style="display: flex; gap: 8px; align-items: center; min-width: 0;">
                            <input
                                type="checkbox"
                                class="order-select-checkbox"
                                data-id="${row.id}"
                                ${selectedOrderIds.has(row.id) ? 'checked' : ''}
                                ${isBulkSelectableOrder(row) ? '' : 'disabled'}
                                title="${getOrderInvoiceSelectionTitle(row)}"
                                onclick="event.stopPropagation();"
                            >
                            <span style="min-width: 0;">
                                <strong style="display: block; color: var(--color-gray-900); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(row.customerName || 'Customer')}</strong>
                                <small style="color: var(--color-gray-500);">#${escapeHtml(String(row.id || '').slice(-6))} · ${formatDate(row.orderDate)}</small>
                            </span>
                        </label>
                        <span style="display: inline-flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end;">
                            ${isArchivedRecord(row) ? '<span class="status-badge" style="background:#f1f5f9;color:#475569;">Archived</span>' : ''}
                            ${createStatusBadge(row)}
                            ${renderInvoiceSyncPill(row)}
                        </span>
                    </div>
                    <div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; font-size: 12px;">
                        <div><span style="display: block; color: var(--color-gray-500);">Total</span><strong>${formatCurrency(row.totalAmount)}</strong></div>
                        <div><span style="display: block; color: var(--color-gray-500);">Due</span><strong>${row.status === 'paid' || row.status === 'draft' ? '-' : (row.agingDays === 0 ? 'Today' : `${row.agingDays || 0}d`)}</strong></div>
                        <div><span style="display: block; color: var(--color-gray-500);">Print</span><strong>${row.isPrinted ? 'Printed' : 'Needed'}</strong></div>
                    </div>
                    <div style="display: flex; gap: 6px; justify-content: flex-end; align-items: center;">
                        ${!isArchivedRecord(row) && row.status === 'confirmed' ? `<button class="btn-icon" onclick="event.stopPropagation(); window.playClickAnimation(event, 'fulfill'); window.markAsFulfilled('${row.id}')" title="Mark Fulfilled" style="color: #0f766e; background: #ecfdf5;">${icon('package', 'button-icon')}</button>` : ''}
                        ${!isArchivedRecord(row) && (['confirmed', 'fulfilled', 'fullfilled'].includes(row.status) || pendingCheckmarkUpdates.has(row.id) || updatedCheckmarkUpdates.has(row.id)) ? renderPayCheckmarkButton(row) : ''}
                        ${isArchivedRecord(row) ? `<button class="btn-icon" onclick="event.stopPropagation(); window.unarchiveOrder('${row.id}')" title="Unarchive">${icon('check', 'button-icon')}</button>` : `<button class="btn-icon" onclick="event.stopPropagation(); window.printOrder('${row.id}')" title="Print Invoice">${icon('print', 'button-icon')}</button>`}
                        <button class="btn-icon" onclick="event.stopPropagation(); window.viewOrder('${row.id}')" title="View">${icon('view', 'button-icon')}</button>
                    </div>
                </div>
            `,
            actions: (row) => `
                <div style="display: flex; gap: 6px; justify-content: flex-end; align-items: center;">
                    ${!isArchivedRecord(row) && row.status === 'confirmed' ? `
                        <button class="btn-icon" onclick="event.stopPropagation(); window.playClickAnimation(event, 'fulfill'); window.markAsFulfilled('${row.id}')" title="Mark Fulfilled" style="color: #0f766e; background: #ecfdf5;">
                            ${icon('package', 'button-icon')}
                        </button>
                    ` : ''}
                    ${!isArchivedRecord(row) && (['confirmed', 'fulfilled', 'fullfilled'].includes(row.status) || pendingCheckmarkUpdates.has(row.id) || updatedCheckmarkUpdates.has(row.id)) ? renderPayCheckmarkButton(row) : ''}
                    <button class="btn-icon" onclick="event.stopPropagation(); window.viewOrder('${row.id}')" title="View">
                         ${icon('view', 'button-icon')}
                    </button>
                    ${isArchivedRecord(row) ? `<button class="btn-icon" onclick="event.stopPropagation(); window.unarchiveOrder('${row.id}')" title="Unarchive">${icon('check', 'button-icon')}</button>` : ''}
                    ${!isArchivedRecord(row) && row.status === 'draft' ? `<button class="btn-icon" onclick="event.stopPropagation(); window.playClickAnimation(event, 'delete'); window.deleteOrder('${row.id}')" title="Archive Draft">${icon('trash', 'button-icon')}</button>` : ''}
                </div>
            `
        });

        const wrapper = document.getElementById('orders-table-wrapper');
        if (!wrapper) return;
        wrapper.innerHTML = table.render() + (hiddenOrderCount > 0 ? `
            <div style="display: flex; justify-content: center; padding: 14px; border: 1px solid var(--color-gray-200); border-top: 0; border-radius: 0 0 var(--radius-lg) var(--radius-lg); background: white;">
                <button id="show-more-orders" class="btn btn-secondary btn-sm" type="button">Show ${Math.min(ORDERS_TABLE_PAGE_SIZE, hiddenOrderCount)} more of ${hiddenOrderCount}</button>
            </div>
        ` : '');

        const visibleCount = document.querySelector('.visible-orders-count');
        if (visibleCount) {
            visibleCount.textContent = `${visibleOrders.length} of ${filteredOrders.length} visible`;
        }

        const showMoreOrders = wrapper.querySelector('#show-more-orders');
        if (showMoreOrders) {
            showMoreOrders.addEventListener('click', () => {
                tableVisibleLimit += ORDERS_TABLE_PAGE_SIZE;
                refreshTable();
            });
        }

        wrapper.querySelectorAll('.order-select-checkbox').forEach(checkbox => {
            checkbox.addEventListener('click', e => {
                e.stopPropagation();
            });
            checkbox.addEventListener('change', e => {
                const id = e.target.dataset.id;
                if (!e.target.checked) {
                    selectedOrderIds.delete(id);
                    updateBulkArchiveControls();
                    return;
                }
                selectedOrderIds.add(id);
                updateBulkArchiveControls();
                if (!printableInvoiceByOrderId[id] && !confirmedMissingInvoiceOrderIds.has(id) && !pendingInvoiceOrderIds.has(id)) {
                    resolvePrintableInvoiceForOrder(id);
                }
            });
        });

        const selectAll = wrapper.querySelector('#select-all-orders');
        if (selectAll) {
            const selectableOrders = filteredOrders.filter(isBulkSelectableOrder);
            selectAll.disabled = selectableOrders.length === 0;
            selectAll.checked = selectableOrders.length > 0 && selectableOrders.every(function(order) { return selectedOrderIds.has(order.id); });
            selectAll.indeterminate = selectableOrders.some(function(order) { return selectedOrderIds.has(order.id); }) && !selectAll.checked;
            selectAll.addEventListener('click', e => {
                e.stopPropagation();
            });
            selectAll.addEventListener('change', e => {
                selectableOrders.forEach(function updateSelectedOrder(order) {
                    if (e.target.checked) {
                        selectedOrderIds.add(order.id);
                    } else {
                        selectedOrderIds.delete(order.id);
                    }
                });
                refreshTable();
            });
        }

        wrapper.querySelectorAll('.data-row').forEach(row => {
            row.addEventListener('click', () => {
                router.navigate(ROUTES.ORDER_DETAIL.replace(':id', row.dataset.id));
            });
        });

        updateBulkArchiveControls();
    };

    const updateBulkArchiveControls = () => {
        const mode = getBulkArchiveMode();
        const count = getBulkTransitionOrderIds().length;
        const printableCount = getOrderedSelectedOrderIds(false).length;
        const countEl = document.getElementById('selected-orders-count');
        const archiveBtn = document.getElementById('archive-selected-orders');
        const actionBar = document.getElementById('bulk-invoice-action-bar');
        const actionLabel = document.getElementById('bulk-invoice-selected-label');
        const fullButton = document.getElementById('quick-print-full');
        const twoUpButton = document.getElementById('quick-print-two-up');
        var deliveryRunButton = document.getElementById('desktop-delivery-run');
        if (deliveryRunButton) deliveryRunButton.disabled = getOrderedSelectedOrderIds(false).length === 0 || bulkPrintActive || bulkArchiveActive;
        var prepareButton = document.getElementById('prepare-selected-invoices');
        if (prepareButton) prepareButton.disabled = !count || bulkPrintActive || bulkArchiveActive;

        if (countEl) {
            countEl.style.display = count > 0 ? 'inline-flex' : 'none';
            countEl.textContent = `${count} selected`;
        }
        if (archiveBtn) {
            archiveBtn.disabled = count === 0 || bulkPrintActive || bulkArchiveActive;
            archiveBtn.textContent = count > 0
                ? `${mode === 'restore' ? 'Restore' : 'Archive'} ${count} Selected`
                : `${mode === 'restore' ? 'Restore' : 'Archive'} Selected`;
        }
        if (actionBar) {
            actionBar.style.display = count > 0 ? 'flex' : 'none';
        }
        if (actionLabel) {
            actionLabel.textContent = `${count} order${count === 1 ? '' : 's'} selected`;
        }
        if (fullButton) {
            fullButton.disabled = printableCount === 0 || bulkPrintActive || bulkArchiveActive;
            fullButton.textContent = printableCount > 0 ? `Quick Print — Full (${printableCount})` : 'Quick Print — Full';
            fullButton.title = 'Missing invoices will be prepared automatically.';
        }
        if (twoUpButton) {
            twoUpButton.disabled = printableCount === 0 || bulkPrintActive || bulkArchiveActive;
            twoUpButton.textContent = printableCount > 0 ? `Quick Print — 2-Up (${printableCount})` : 'Quick Print — 2-Up Portrait';
            twoUpButton.title = 'Missing invoices will be prepared automatically.';
        }
    };

    function getQuickPrintActor() {
        const state = store.getState();
        const profile = state && state.adminProfile ? state.adminProfile : {};
        const user = auth.currentUser;
        return {
            id: user ? (user.email || user.uid || 'admin') : 'anonymous',
            role: profile.role || (user ? 'admin' : 'anonymous')
        };
    }

    async function selectDashboardAnalyticsRange(period, granularity) {
        var foregroundLoading = startOvenLoading('Updating orders');
        try {
            var intent = selectDashboardAnalyticsRangeIntentModule.createSelectDashboardAnalyticsRangeIntent(
                getQuickPrintActor(),
                {
                    period: period,
                    granularity: granularity
                },
                {
                    source: 'orders-dashboard'
                }
            );
            var result = await icfPipeline.run(intent);
            if (!result || !result.ok) {
                var errors = result && result.errors ? result.errors : [];
                notificationService.error(errors.length > 0 ? errors[0] : 'Could not update the analytics time frame.');
                return false;
            }
            currentPeriod = result.data.period;
            revenueGranularity = result.data.granularity;
            renderUI();
            return true;

        } catch (foregroundError) {
            foregroundLoading.fail();
            throw foregroundError;
        } finally {
            foregroundLoading.finish();
        }
    }

    function openPreparingPreview() {
        if (window.desktopApp) return reserveInvoicePrintWindow();
        const previewWindow = window.open('', '_blank');
        if (!previewWindow) {
            throw new Error('The print-preview tab was blocked. Allow pop-ups for this site and try again.');
        }
        previewWindow.document.open();
        var stylesheet = new URL('css/oven-loading.css', document.baseURI).href;
        previewWindow.document.write('<!doctype html><html><head><title>Preparing invoices</title><link rel="stylesheet" href="' + escapeHtml(stylesheet) + '"></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f3e7;font-family:system-ui;color:#214534;">' + ovenMarkup('Preparing selected invoices') + '</body></html>');
        previewWindow.document.close();
        return previewWindow;
    }

    async function quickPrintSelectedInvoices(layout, deliveryRun) {
        var foregroundLoading = startOvenLoading('Updating orders');
        try {
            const orderedOrderIds = getOrderedSelectedOrderIds(false);
            if (bulkPrintActive || orderedOrderIds.length === 0) {
                notificationService.info(bulkPrintActive ? 'Quick Print is already preparing your invoices.' : 'Select at least one order to print.');
                return;
            }
            let previewWindow = null;
            var ovenProgress = startOvenLoading('Preparing selected invoices', { measured: true });
            try {
                previewWindow = openPreparingPreview();
                bulkPrintActive = true;
                updateBulkArchiveControls();
                const intent = quickPrintSelectedInvoicesIntentModule.createQuickPrintSelectedInvoicesIntent(
                    getQuickPrintActor(),
                    {
                        orderIds: orderedOrderIds,
                        layout: layout
                    },
                    {
                        source: 'orders-tab',
                        printOptions: {
                            deliveryRun: deliveryRun === true,
                            onDesktopConfirmed: renderCachedOrderChanges,
                            previewWindow: previewWindow,
                            orderSnapshots: allOrders.filter(function selectedSnapshot(order) { return orderedOrderIds.includes(order.id); }),
                            onProgress: function(progress) {
                                var percent = Math.min(99, Math.floor(progress.percent));
                                var detail = progress.message + (progress.invoiceNumber ? ' — ' + progress.invoiceNumber : '');
                                ovenProgress.update(percent, detail);
                                if (previewWindow && !previewWindow.closed) {
                                    paintOven(previewWindow.document.body, percent, 'Preparing selected invoices', false, detail);
                                }
                            }
                        }
                    }
                );
                const result = await icfPipeline.run(intent);
                if (!result || result.ok !== true) {
                    const message = result && result.errors && result.errors.length > 0 ? result.errors.join('; ') : 'Combined invoice PDF preparation failed.';
                    throw new Error(message);
                }
                ovenProgress.finish();
                await refreshPrintableInvoiceMap();
                var printResult = result.data;
                var printedCount = printResult.invoiceCount;
                if (deliveryRun) notificationService.info('Delivery documents prepared. Check the print window for submission results and paper confirmation.');
                else notificationService.success(String(printedCount) + ' selected printable invoice' + (printedCount === 1 ? ' is' : 's are') + ' ready in one preview tab.');
                if (!printResult.nativePrint) showQuickPrintConfirmation(printResult, function refreshPrintedOrder(invoice, result) {
                    var order = allOrders.find(function matchesPrintedOrder(record) {
                        return record.id === invoice.orderId;
                    });
                    if (order) {
                        Object.assign(order, result.orderPatch || {}, { isPrinted: true });
                    }
                    if (isNavigationStillCurrent(navigationId, expectedRoute)) {
                        renderUI();
                    }
                });
            } catch (error) {
                ovenProgress.fail();
                if (previewWindow && !previewWindow.closed && previewWindow.location.href === 'about:blank') {
                    previewWindow.close();
                }
                const failureModal = new Modal({
                    title: 'Quick Print failed',
                    content: '<p style="color:#991b1b;font-weight:700;">' + escapeHtml(error.message || 'Combined invoice PDF preparation failed.') + '</p><p>Your full order selection has been kept. Resolve the listed issue and try again.</p>',
                    confirmText: 'Close',
                    cancelText: 'Close'
                });
                failureModal.open();
                notificationService.error(error.message || 'Combined invoice PDF preparation failed.');
            } finally {
                ovenProgress.finish();
                bulkPrintActive = false;
                if (isNavigationStillCurrent(navigationId, expectedRoute)) {
                    updateBulkArchiveControls();
                }
            }

        } catch (foregroundError) {
            foregroundLoading.fail();
            throw foregroundError;
        } finally {
            foregroundLoading.finish();
        }
    };

    const attachListeners = () => {
        const clearSelectionButton = document.getElementById('clear-invoice-selection');
        if (clearSelectionButton) {
            clearSelectionButton.addEventListener('click', function() {
                selectedOrderIds.clear();
                refreshTable();
            });
        }
        var prepareSelectedButton = document.getElementById('prepare-selected-invoices');
        if (prepareSelectedButton) prepareSelectedButton.onclick = withOvenLoading(async function() {
            if (bulkPrintActive || bulkArchiveActive) return;
            bulkPrintActive = true; updateBulkArchiveControls();
            var foregroundLoading = startOvenLoading('Preparing selected invoices', { measured: true });
            try {
                var module = await import('../services/invoiceWorkflowService.js');
                var rows = getOrderedSelectedOrderIds(false).map(function(id) {
                    var order = allOrders.find(function(record) { return record.id === id; });
                    return order && !isArchivedRecord(order) ? { existingOrderId: id, customerName: order.customerName, selected: true } : null;
                }).filter(Boolean);
                var result = await module.prepareDailyInvoiceBatch(rows, function batchProgress(current, completed) {
                    foregroundLoading.update((completed || 0) / rows.length * 100, 'Preparing selected invoices');
                });
                notificationService.info(result.completed.length + ' invoices ready; ' + result.failed.length + ' need attention.');
                await refreshPrintableInvoiceMap();
            } catch (error) { notificationService.error(error.message); }
            finally { foregroundLoading.finish(); bulkPrintActive = false; updateBulkArchiveControls(); }
        }, "Updating orders");
        const quickPrintFullButton = document.getElementById('quick-print-full');
        var deliveryRunButton = document.getElementById('desktop-delivery-run');
        if (deliveryRunButton) deliveryRunButton.addEventListener('click', function printSelectedDeliveryRun() { quickPrintSelectedInvoices('full', true); });
        if (quickPrintFullButton) {
            quickPrintFullButton.addEventListener('click', function() {
                quickPrintSelectedInvoices('full');
            });
        }
        const quickPrintTwoUpButton = document.getElementById('quick-print-two-up');
        if (quickPrintTwoUpButton) {
            quickPrintTwoUpButton.addEventListener('click', function() {
                quickPrintSelectedInvoices('two-up-portrait');
            });
        }
        document.querySelectorAll('.time-btn').forEach(function(button) {
            button.addEventListener('click', function() {
                if (button.dataset.period) {
                    selectDashboardAnalyticsRange(button.dataset.period, revenueGranularity);
                }
            });
        });

        document.querySelectorAll('.revenue-view-btn').forEach(function(button) {
            button.addEventListener('click', function() {
                selectDashboardAnalyticsRange(currentPeriod, button.dataset.revenueView || 'day');
            });
        });

        document.getElementById('toggle-product-chart-mode')?.addEventListener('click', () => {
            if (selectedProductCategory) {
                selectedProductCategory = null;
                productChartMode = 'categories';
            } else {
                productChartMode = productChartMode === 'categories' ? 'products' : 'categories';
            }
            renderUI();
        });

        document.querySelectorAll('.product-category-row').forEach(row => {
            row.addEventListener('click', () => {
                if (productChartMode !== 'categories') return;
                const index = Number(row.dataset.categoryIndex);
                const stats = dashboardController.loadStats(getAnalyticsOrders(), currentPeriod, revenueGranularity, getAnalyticsReturnInvoices(), getAnalyticsReturnOrders(), intelligenceSettings);
                const categoryChart = stats.charts.topCategories;
                selectedProductCategory = {
                    id: categoryChart.ids[index],
                    name: categoryChart.fullLabels[index] || categoryChart.labels[index]
                };
                renderUI();
            });
        });

        document.getElementById('show-archived-analytics')?.addEventListener('change', (event) => {
            showArchivedAnalytics = event.target.checked;
            selectedProductCategory = null;
            console.info('[ANALYTICS] includeArchived toggled: ' + showArchivedAnalytics);
            renderUI();
        });

        // CUSTOM DATE LOGIC
        const btnCustom = document.getElementById('btn-custom-date');
        const popover = document.getElementById('custom-date-popover');

        if (btnCustom && popover) {
            btnCustom.addEventListener('click', (e) => {
                e.stopPropagation();
                popover.style.display = popover.style.display === 'none' ? 'block' : 'none';
            });

            popover.addEventListener('click', (e) => e.stopPropagation());

            document.getElementById('apply-custom-date').addEventListener('click', function() {
                var start = document.getElementById('custom-start').value;
                var end = document.getElementById('custom-end').value;
                if (start && end) {
                    selectDashboardAnalyticsRange({ start: start, end: end }, revenueGranularity);
                }
            });

            // Close when clicking outside
            document.addEventListener('click', () => {
                popover.style.display = 'none';
            });
        }

        document.getElementById('filter-status').addEventListener('change', (e) => {
            filters.status = e.target.value;
            if (filters.status === 'archived') {
                archivedFilter = 'archived';
            }
            applyFilters();
            if (filters.status === 'archived') {
                scrollOrdersToTop();
            }
        });

        document.querySelectorAll('.archived-filter-btn').forEach(button => {
            button.addEventListener('click', () => {
                archivedFilter = normalizeArchivedFilter(button.dataset.archivedFilter, showArchivedAnalytics);
                filters.status = 'all';
                const select = document.getElementById('filter-status');
                if (select) select.value = 'all';
                applyFilters();
                document.querySelectorAll('.archived-filter-btn').forEach(entry => entry.classList.toggle('active', entry === button));
                scrollOrdersToTop();
            });
        });

        document.getElementById('view-archived-orders')?.addEventListener('click', () => {
            archivedFilter = 'archived';
            filters.status = 'all';
            const select = document.getElementById('filter-status');
            if (select) select.value = 'all';
            applyFilters();
            document.querySelectorAll('.archived-filter-btn').forEach(entry => entry.classList.toggle('active', entry.dataset.archivedFilter === 'archived'));
            scrollOrdersToTop();
        });

        document.querySelectorAll('.work-queue-lane').forEach(button => {
            button.addEventListener('click', () => {
                filters.status = button.dataset.workFilter || 'all';
                const select = document.getElementById('filter-status');
                if (select) select.value = filters.status;
                applyFilters();
                document.querySelectorAll('.work-queue-lane').forEach(lane => lane.classList.toggle('active', lane === button));
            });
        });

        document.querySelector('.work-queue-lane-reset')?.addEventListener('click', () => {
            filters.status = 'all';
            const select = document.getElementById('filter-status');
            if (select) select.value = 'all';
            applyFilters();
            document.querySelectorAll('.work-queue-lane').forEach(lane => lane.classList.remove('active'));
        });

        document.querySelectorAll('.pipeline-stage').forEach(stage => {
            stage.addEventListener('click', () => {
                const normalized = stage.dataset.pipelineStatus || 'all';
                const nextStatus = normalized === 'partially-returned' ? 'partially_returned' : normalized;
                console.info('[PIPELINE_FILTER] clicked status: ' + nextStatus);
                if (nextStatus === 'archived') {
                    archivedFilter = 'archived';
                    filters.status = 'all';
                } else {
                    filters.status = nextStatus;
                    archivedFilter = 'active';
                }
                const select = document.getElementById('filter-status');
                if (select) select.value = filters.status;
                applyFilters();
                console.info('[PIPELINE_FILTER] includeArchived: ' + (archivedFilter !== 'active'));
                console.info('[PIPELINE_FILTER] records matched: ' + filteredOrders.length);
                scrollOrdersToTop();
            });
        });

        attachInventoryStripListeners();
        document.getElementById('end-of-day-report-btn')?.addEventListener('click', renderEndOfDaySummaryModal);
        document.getElementById('archive-selected-orders')?.addEventListener('click', withOvenLoading(async function() {
            var mode = getBulkArchiveMode();
            var ids = getBulkTransitionOrderIds();
            if (ids.length === 0 || bulkArchiveActive) {
                return;
            }
            var actionLabel = mode === 'restore' ? 'Restore' : 'Archive';
            if (!confirm(actionLabel + ' ' + ids.length + ' selected order' + (ids.length === 1 ? '' : 's') + '?')) {
                return;
            }

            var foregroundLoading = startOvenLoading(actionLabel + ' selected orders', { measured: true });
            var archiveProgressModal = null;
            bulkArchiveActive = true;
            updateBulkArchiveControls();
            try {
                var orderServiceModule = await import("../services/orderService.js");
                var gamificationModule = await import("../services/gamificationService.js");
                archiveProgressModal = new Modal({
                    title: actionLabel + ' selected orders',
                    footer: false,
                    closeOnBackdrop: false,
                    closeOnEsc: false,
                    content: '<div id="bulk-archive-progress" style="display:grid;gap:12px;">' +
                        '<div class="archive-motion-icon ' + (mode === 'restore' ? 'is-restoring' : '') + '">📦</div>' +
                        '<strong id="bulk-archive-progress-label">Preparing 0 of ' + ids.length + ' orders...</strong>' +
                        '<div style="height:14px;background:var(--color-gray-100);border-radius:999px;overflow:hidden;border:1px solid var(--color-gray-200);">' +
                            '<div id="bulk-archive-progress-bar" style="height:100%;width:0%;background:linear-gradient(90deg,var(--color-primary-500),var(--color-primary-700));transition:width 600ms ease;border-radius:999px;"></div>' +
                        '</div>' +
                        '<span id="bulk-archive-progress-percent" style="font-size:12px;font-weight:900;color:var(--color-primary-700);">0%</span>' +
                        '<span id="bulk-archive-progress-message" style="font-size:12px;color:var(--color-gray-600);">Starting ' + actionLabel.toLowerCase() + '...</span>' +
                    '</div>'
                });
                archiveProgressModal.open();

                var transitionMethod = mode === 'restore' ? 'unarchiveOrders' : 'archiveOrders';
                var result = await orderServiceModule.orderService[transitionMethod](ids, {
                    source: 'orders-dashboard',
                    onProgress: function(progress) {
                        foregroundLoading.update(progress.percent || 0, progress.message || actionLabel + ' in progress');
                        var bar = document.getElementById('bulk-archive-progress-bar');
                        var label = document.getElementById('bulk-archive-progress-label');
                        var percent = document.getElementById('bulk-archive-progress-percent');
                        var message = document.getElementById('bulk-archive-progress-message');
                        if (progress.ok && progress.orderId) {
                            animateOrderRows([progress.orderId], mode === 'restore' ? 'archive-row-restore-out' : 'archive-row-exit');
                            if (mode === 'restore') markOrderRestoredLocally(progress.orderId, progress.result);
                            else markOrderArchivedLocally(progress.orderId, progress.result);
                            selectedOrderIds.delete(progress.orderId);
                        }
                        if (bar) {
                            bar.style.width = String(progress.percent || 0) + '%';
                        }
                        if (label) {
                            label.textContent = actionLabel + 'd ' + (progress.archived !== undefined ? progress.archived : progress.succeeded || 0) + ' of ' + progress.total + ' orders';
                        }
                        if (percent) {
                            percent.textContent = String(progress.percent || 0) + '%';
                        }
                        if (message) {
                            message.textContent = progress.message || actionLabel + ' in progress...';
                        }
                    }
                });

                if (result.complete) {
                    var finalBar = document.getElementById('bulk-archive-progress-bar');
                    var finalPercent = document.getElementById('bulk-archive-progress-percent');
                    if (finalBar) finalBar.style.width = '100%';
                    if (finalPercent) finalPercent.textContent = '100%';
                    await new Promise(function(resolve) {
                        setTimeout(resolve, 450);
                    });
                }
                if (archiveProgressModal) {
                    archiveProgressModal.close();
                    archiveProgressModal = null;
                }

                activeOrders = getActiveOrders(allOrders);
                var transitionedCount = mode === 'restore' ? result.transitioned : result.archived;
                if (mode === 'archive' && transitionedCount > 0) {
                    archivedFilter = 'active';
                    gamificationModule.gamificationService.awardAction('ordersArchived', transitionedCount).catch(function(error) {
                        console.warn('Archived orders, but could not record the reward.', error);
                    });
                }
                renderUI();

                if (result.failed > 0) {
                    var failureNames = result.failures.map(function(failure) {
                        return '<li><strong>' + escapeHtml(failure.orderId) + '</strong>: ' + escapeHtml(failure.message) + '</li>';
                    }).join('');
                    var failureModal = new Modal({
                        title: 'Some orders still need ' + (mode === 'restore' ? 'restoring' : 'archiving'),
                        content: '<p>' + transitionedCount + ' of ' + result.requested + ' orders were processed. The remaining orders stay selected so you can retry.</p><ul style="margin-top:12px;padding-left:20px;display:grid;gap:6px;">' + failureNames + '</ul>',
                        confirmText: 'Close',
                        cancelText: 'Close'
                    });
                    failureModal.open();
                    notificationService.error(String(result.failed) + ' order' + (result.failed === 1 ? '' : 's') + ' could not be ' + (mode === 'restore' ? 'restored.' : 'archived.'));
                } else {
                    notificationService.success(String(transitionedCount) + ' order' + (transitionedCount === 1 ? '' : 's') + (mode === 'restore' ? ' restored.' : ' archived.'));
                }
            } catch (error) {
                if (archiveProgressModal) {
                    archiveProgressModal.close();
                }
                notificationService.error(error.message || 'Could not ' + (mode === 'restore' ? 'restore' : 'archive') + ' the selected orders.');
            } finally {
                foregroundLoading.finish();
                bulkArchiveActive = false;
                if (isNavigationStillCurrent(navigationId, expectedRoute)) {
                    updateBulkArchiveControls();
                }
            }
        }, "Updating orders"));

        const alertStrip = document.getElementById('risk-alert');
        if (alertStrip) {
            alertStrip.addEventListener('click', () => {
                filters.status = 'overdue';
                document.getElementById('filter-status').value = 'overdue';
                applyFilters();
            });
        }

        document.getElementById('create-order-btn').addEventListener('click', function(event) {
            console.info('[OFFLINE_ORDER] create clicked');
            console.info('[CREATE_ORDER] clicked');
            window.playClickAnimation(event, 'create');
            router.navigate(ROUTES.CREATE_ORDER);
        });

        // Global functions for actions
        window.markAsPaid = withOvenLoading(async (id, button = null) => {
            if (pendingCheckmarkUpdates.has(id) || updatedCheckmarkUpdates.has(id)) {
                return;
            }

            pendingCheckmarkUpdates.add(id);
            if (button) {
                button.disabled = true;
                button.classList.add('is-pending');
                button.title = 'Updating...';
            }
            schedulePaidOrderRender(6000);

            const { orderService } = await import("../services/orderService.js");
            const { gamificationService } = await import("../services/gamificationService.js");
            try {
                await orderService.updateOrderStatus(id, 'paid');
                await gamificationService.awardAction('ordersPaid');
                pendingCheckmarkUpdates.delete(id);
                updatedCheckmarkUpdates.add(id);
                updateLocalOrder(id, {
                    status: 'paid',
                    paidAt: new Date(),
                    updatedAt: new Date()
                });
                dashboardController.updateCachedOrder(id, { status: 'paid', paidAt: new Date(), updatedAt: new Date() }, 'mark-paid');
                refreshTable();
            } catch (error) {
                pendingCheckmarkUpdates.delete(id);
                if (button) {
                    button.disabled = false;
                    button.classList.remove('is-pending', 'is-updated');
                    button.title = 'Mark Paid';
                }
                notificationService.error(error.message || t('msg_update_fail'));
            }
        }, "Updating orders");

        window.markAsFulfilled = withOvenLoading(async (id) => {
            const { orderService } = await import("../services/orderService.js");
            const { gamificationService } = await import("../services/gamificationService.js");
            await orderService.updateOrderStatus(id, 'fulfilled');
            dashboardController.updateCachedOrder(id, { status: 'fulfilled', fulfilledAt: new Date(), updatedAt: new Date() }, 'mark-fulfilled');
            await gamificationService.awardAction('ordersFulfilled');
            await renderCachedOrderChanges();
        }, "Updating orders");

        window.viewOrder = (id) => router.navigate(ROUTES.ORDER_DETAIL.replace(':id', id));

        window.printOrder = withOvenLoading(async (id) => {
            if (pendingPrintOrderIds.has(id)) {
                return;
            }

            pendingPrintOrderIds.add(id);
            var invoiceNavigationStarted = false;
            startInvoicePreparationProgress();
            try {
                const knownInvoice = printableInvoiceByOrderId[id];
                if (knownInvoice && knownInvoice.invoiceId) {
                    invoiceNavigationStarted = true;
                    router.navigate(ROUTES.INVOICE_DETAIL.replace(':id', knownInvoice.invoiceId));
                    return;
                }

                const { invoiceController } = await import("../controllers/invoiceController.js");
                const orderSnapshot = allOrders.find(function(order) {
                    return order && order.id === id;
                }) || null;
                const localCreatedAt = orderSnapshot ? Number(orderSnapshot.localCreatedAt || 0) : 0;
                const isRecentNewOrder = Boolean(
                    orderSnapshot &&
                    orderSnapshot.invoiceGenerated === false &&
                    localCreatedAt > 0 &&
                    Date.now() - localCreatedAt < 15 * 60 * 1000
                );
                const invoiceId = await invoiceController.generateForOrder(id, orderSnapshot, {
                    source: 'orders-print-button',
                    skipExistingLookup: isRecentNewOrder,
                    preferCachedDependencies: isRecentNewOrder
                });
                if (invoiceId) {
                    const cachedInvoice = invoiceController.getCachedInvoice(invoiceId);
                    printableInvoiceByOrderId[id] = {
                        invoiceId: invoiceId,
                        invoiceNumber: cachedInvoice && cachedInvoice.invoiceNumber ? cachedInvoice.invoiceNumber : ''
                    };
                    confirmedMissingInvoiceOrderIds.delete(id);
                    invoiceNavigationStarted = true;
                    router.navigate(ROUTES.INVOICE_DETAIL.replace(':id', invoiceId));
                }
            } catch (error) {
                console.error("Error navigating to invoice:", error);
                notificationService.error(error && error.message ? error.message : 'Could not prepare the invoice.');
            } finally {
                pendingPrintOrderIds.delete(id);
                if (!invoiceNavigationStarted) {
                    stopInvoicePreparationProgress();
                }
            }
        }, "Updating orders");

        window.togglePrinted = withOvenLoading(async function(id, isPrintedState) {
            try {
                const { orderService } = await import("../services/orderService.js");
                await orderService.updateOrder(id, { isPrinted: isPrintedState });
                dashboardController.updateCachedOrder(id, { isPrinted: isPrintedState, updatedAt: new Date() }, 'toggle-printed');
                await renderCachedOrderChanges();
            } catch (error) {
                notificationService.error(error.message || 'Could not update print status. Please try again.');
            }
        }, "Updating orders");

    window.unarchiveOrder = withOvenLoading(async (id) => {
            try {
                const { orderService } = await import("../services/orderService.js");
                const result = await orderService.unarchiveOrder(id);
                animateOrderRows([id], 'archive-row-restore-out');
                await waitForArchiveAnimation();
                updateLocalOrder(id, {
                    archived: false,
                    archivedAt: null,
                    archivedBy: null,
                    unarchivedAt: new Date(),
                    updatedAt: new Date(),
                    syncState: result && result.queued ? 'pending_sync' : undefined,
                    syncStatus: result && result.queued ? 'pending' : undefined
                });
                dashboardController.updateCachedOrder(id, { archived: false, archivedAt: null, archivedBy: null, unarchivedAt: new Date(), updatedAt: new Date() }, 'unarchive-order');
                activeOrders = getActiveOrders(allOrders);
                notificationService.success(result && result.queued ? 'Order unarchive queued.' : 'Order unarchived.');
                renderUI();
            } catch (error) {
                notificationService.error(error.message || 'Could not unarchive order.');
            }
    }, "Updating orders");

        window.deleteOrder = withOvenLoading(createOrderArchiveAction({
            confirm: function() {
                return confirm('Archive this draft order? It will be hidden from the active Orders list, but the record will be kept.');
            },
            archiveOrders: async function(ids, options) {
                const { orderService } = await import("../services/orderService.js");
                return orderService.archiveOrders(ids, options);
            },
            applyArchive: async function(id, result) {
                animateOrderRows([id], 'archive-row-exit');
                await waitForArchiveAnimation();
                markOrderArchivedLocally(id, result);
                notificationService.success(result && result.removed ? 'Order was already removed. The cached row has been cleared.' : (result && (result.queued || result.local) ? 'Order archive saved locally. It will sync when online.' : 'Order archived.'));
                selectedOrderIds.delete(id);
                activeOrders = getActiveOrders(allOrders);
                archivedFilter = 'active';
                renderUI();
            },
            showError: function(message) {
                notificationService.error(message);
            }
        }), 'Archiving order');
    };

    stopLoadingQuoteRotation('orders');
    const visibleRenderStartedAt = performance.now();
    renderUI();
    console.info('[PERF] Orders first visible render: ' + (performance.now() - visibleRenderStartedAt).toFixed(1) + ' ms');
    if (stopLiveDashboard) stopLiveDashboard();
    if (dashboardController.liveEnabled && dashboardController.liveEnabled()) {
        stopLiveDashboard = dashboardController.subscribeLive(function observed(result, status) {
            if (!isNavigationStillCurrent(navigationId, expectedRoute)) return;
            var focused = document.activeElement;
            var popover = document.getElementById('custom-date-popover');
            var editing = (focused && /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName))
                || (popover && popover.style.display !== 'none')
                || document.querySelector('.modal-backdrop') || pendingCheckmarkUpdates.size > 0;
            var notice = document.getElementById('orders-live-pending');
            if (editing || notice) {
                pendingLiveResult = { result: result, status: status };
                if (!notice) {
                    notice = document.createElement('button');
                    notice.id = 'orders-live-pending';
                    notice.type = 'button';
                    notice.setAttribute('role', 'status');
                    container.prepend(notice);
                }
                notice.textContent = status.state === 'error'
                    ? 'Live updates interrupted. Finish editing, then use Refresh Stock to retry.'
                    : 'New order or return details are available. Finish editing, then apply latest details.';
                notice.onclick = function applyLatestDetails() {
                    if (!isNavigationStillCurrent(navigationId, expectedRoute) || pendingCheckmarkUpdates.size > 0 || document.querySelector('.modal-backdrop')) return;
                    // The current session remains live while the visible edit is deliberately retained.
                    // Applying is an explicit choice; do not automatically destroy draft date fields.
                    notice.remove();
                    renderUI();
                };
                return;
            }
            allOrders = result.orders;
            activeOrders = getActiveOrders(allOrders);
            returnOrders = result.returnOrders;
            returnInvoices = result.returnInvoices;
            intelligenceSettings = result.intelligenceSettings;
            if (status.state === 'live') updatedCheckmarkUpdates.forEach(function settled(id) { if (!pendingCheckmarkUpdates.has(id)) updatedCheckmarkUpdates.delete(id); });
            var scrollTop = getScrollPosition();
            renderUI();
            restoreScrollPosition(scrollTop);
        }, function current() { return isNavigationStillCurrent(navigationId, expectedRoute); });
    }


    window.setTimeout(function() {
        refreshPrintableInvoiceMap().catch(function(error) {
            console.warn('Printable invoice map refresh failed.', error);
        });
    }, 0);

    // Initial stock refresh shares the background order refresh when one is needed.
    if (shouldRunBackgroundRefresh) {
        refreshDashboardDataPreservingState().catch(function(error) {
            console.warn('Orders background refresh failed.', error);
            notificationService.error('Orders refresh failed. Cached data is still visible.');
        });
    } else {
        window.setTimeout(function refreshInitialInventory() {
            refreshInventoryStrip().catch(function(error) {
                console.warn('Inventory strip refresh failed.', error);
                if (isNavigationStillCurrent(navigationId, expectedRoute)) {
                    notificationService.error('Stock could not be loaded. Use Refresh Orders & Stock to retry.');
                }
            });
        }, 0);
        if (reconciliationUnavailable) {
            dashboardController.reconcileCachedDashboard().then(function renderReconciledDashboard(result) {
                if (result && dashboardRefreshRequestId === 0 && isNavigationStillCurrent(navigationId, expectedRoute)) {
                    return applyDashboardResult(result);
                }
            }).catch(function(error) {
                console.warn('Orders product matching could not be loaded.', error);
            });
        }
    }
};
import { reserveInvoicePrintWindow } from '../services/nativeInvoicePrintService.js';
