import { orderLiveQueryService } from '../services/orderLiveQueryService.js';
import sessionDataStore from "../services/sessionDataStore.js";
import { notificationService } from "../core/notificationService.js";
import { statsService } from "../services/statsService.js";
import { t } from "../core/i18n.js";
import { getAnalyticsStatus } from "../core/orderRecordHelpers.js";
import { productReconciliationService } from "../services/productReconciliationService.js";
import { isWorkingOrdersPilot } from "../core/workingOrders.js";

function buildDashboardResult(loadResult, reconciliationUnavailable) {
    var result = loadResult || {};
    var extras = result.extras || {};
    // Match availability must not suppress order history or monetary statistics.
    var orders = reconciliationUnavailable ? result.records || [] : productReconciliationService.projectRecords(result.records || [], 'orders');

    return {
        orders: orders,
        returnOrders: orders,
        returnInvoices: reconciliationUnavailable ? extras.returnInvoices || [] : productReconciliationService.projectRecords(extras.returnInvoices || [], 'order-returns'),
        intelligenceSettings: extras.intelligenceSettings || {},
        metrics: dashboardController.calculateMetrics(orders),
        meta: Object.assign({}, result.meta || {}, { reconciliationUnavailable: reconciliationUnavailable })
    };
}

function hasDashboardCatalog() {
    return productReconciliationService.getContext().products.length > 0;
}

async function loadDashboardReconciliation(forceRefresh) {
    try {
        var context = await productReconciliationService.loadContext(null, null, forceRefresh);
        if (!context.products.length) {
            throw new Error('Product catalog is unavailable.');
        }
        return false;
    } catch (error) {
        console.warn('Historical product matches are unavailable; preserving Orders statistics.', error);
        return !hasDashboardCatalog();
    }
}

export const dashboardController = {
    liveEnabled: function() { return Boolean(orderLiveQueryService && orderLiveQueryService.canUse()); },
    liveStatus: function() { return sessionDataStore.getLiveStatus ? sessionDataStore.getLiveStatus() : { state: 'disabled' }; },
    liveStockRecords: function() {
        if (!orderLiveQueryService || !orderLiveQueryService.getSnapshot()) return null;
        var snapshot = sessionDataStore.getOrdersSnapshot();
        var live = orderLiveQueryService.getSnapshot();
        return snapshot && live && snapshot.liveSequence === live.sequence ? snapshot.records : null;
    },
    currentRevision: function() { var snapshot = sessionDataStore.getOrdersSnapshot(); return snapshot ? snapshot.revision : null; },
    subscribeLive: function(callback, current) {
        return sessionDataStore.subscribeLiveOrders(function updated() {
            var snapshot = sessionDataStore.getOrdersSnapshot();
            if (!snapshot) return;
            var missingCatalog = productReconciliationService.getContext().products.length ? null : new Error('Product matches unavailable');
            callback(buildDashboardResult({ records: snapshot.records, extras: snapshot.extras, meta: snapshot }, missingCatalog), dashboardController.liveStatus());
        }, current);
    },
    getCachedDashboard: function() {
        var snapshot = sessionDataStore.getOrdersSnapshot();
        if (!snapshot) {
            return null;
        }

        return buildDashboardResult({
            records: snapshot.records || [],
            extras: snapshot.extras || {},
            meta: {
                source: snapshot.source || 'memory',
                cacheHit: true,
                shouldRefresh: snapshot.shouldRefresh === true,
                revision: snapshot.revision || 0,
                loadedAt: snapshot.loadedAt || null,
                readCount: 0
            }
        }, !hasDashboardCatalog());
    },

    async loadDashboard(options) {
        // A worklist is not the accounting history, and its startup must not
        // download that history through the admin background preloader.
        if (options && options.source === 'startup-preload' && typeof window !== 'undefined'
            && isWorkingOrdersPilot(window)) return null;
        var safeOptions = options || {};
        try {
            var result = await sessionDataStore.loadOrders(safeOptions);
            var reconciliationUnavailable = !hasDashboardCatalog();
            if (reconciliationUnavailable && safeOptions.deferReconciliation !== true && !(result.meta && result.meta.cacheHit === true)) {
                reconciliationUnavailable = await loadDashboardReconciliation(false);
            }
            return buildDashboardResult(result, reconciliationUnavailable);
        } catch (error) {
            console.error("Dashboard Load Error:", error);
            notificationService.error(t('msg_load_fail'));
            return { orders: [], returnOrders: [], returnInvoices: [], metrics: {}, meta: { error: true } };
        }
    },

    async reconcileCachedDashboard() {
        if (await loadDashboardReconciliation(false)) return null;
        return dashboardController.getCachedDashboard();
    },

    async refreshDashboard(options) {
        var safeOptions = options || {};
        var previousCatalog = productReconciliationService.getContext();
        try {
            var results = await Promise.all([
                sessionDataStore.refreshOrders(safeOptions),
                loadDashboardReconciliation(safeOptions.background !== true)
            ]);
            var result = buildDashboardResult(results[0], results[1]);
            result.meta.catalogChanged = !results[1] && previousCatalog !== productReconciliationService.getContext();
            return result;
        } catch (error) {
            console.error("Dashboard Refresh Error:", error);
            // A failed read is not an empty collection. Let the view retain its last result.
            throw error;
        }
    },

    updateCachedOrder: function(id, updates, reason) {
        sessionDataStore.updateOrderRecord(id, updates || {}, reason || 'order-mutation');
    },

    removeCachedOrder: function(id, reason) {
        sessionDataStore.removeOrderRecord(id, reason || 'order-remove');
    },

    invalidateOrdersCache: function(reason) {
        return sessionDataStore.invalidateOrdersCache(reason || 'orders-invalidated');
    },

    getRiskAlerts(orders) {
        const criticalOverdue = orders.filter(function(order) {
            return ['confirmed', 'fulfilled', 'fullfilled'].includes(getAnalyticsStatus(order)) && (order.agingDays || 0) >= 14;
        });

        if (criticalOverdue.length === 0) return null;

        const totalRisk = criticalOverdue.reduce(function(sum, order) {
            return sum + (order.totalAmount || 0);
        }, 0);
        return {
            count: criticalOverdue.length,
            amount: totalRisk,
            label: `${criticalOverdue.length} invoices overdue >14 days · ${totalRisk} сом at risk`
        };
    },

    getPredictiveSignals(orders) {
        return statsService.getPredictiveSignals(orders);
    },

    getDailySales: function(orders) {
        return statsService.getDailySales(orders);
    },

    calculateMetrics(orders) {
        const confirmedStati = ['confirmed', 'fulfilled', 'fullfilled', 'paid'];
        const outstandingStati = ['confirmed', 'fulfilled', 'fullfilled'];

        return {
            totalOrders: orders.length,
            pending: orders.filter(function(order) { return getAnalyticsStatus(order) === 'pending'; }).length,
            draft: orders.filter(function(order) { return getAnalyticsStatus(order) === 'draft'; }).length,
            totalConfirmedAmount: orders
                .filter(function(order) { return confirmedStati.includes(getAnalyticsStatus(order)); })
                .reduce(function(sum, order) { return sum + (order.totalAmount || 0); }, 0),
            outstandingAmount: orders
                .filter(function(order) { return outstandingStati.includes(getAnalyticsStatus(order)); })
                .reduce(function(sum, order) { return sum + (order.totalAmount || 0); }, 0)
        };
    },

    loadStats(orders, period, revenueGranularity = 'day', returnInvoices = [], returnOrders = orders, intelligenceSettings = {}) {
        return statsService.getDashboardStats(orders, period, revenueGranularity, {
            invoices: returnInvoices,
            orders: returnOrders,
            intelligenceSettings: intelligenceSettings
        });
    },

    getTopProductsForCategory(orders, categoryId) {
        return statsService.getTopProductsForCategory(orders, categoryId);
    }
};
