import { renderDailyInvoiceBatch } from './views/dailyInvoiceBatchView.js';
import { initializeWorkflowEffects } from './services/workflowEffectsService.js';
import { authService } from "./core/authService.js";
import { router } from "./router.js";
import { ROUTES } from "./core/constants.js";
import { notificationService } from "./core/notificationService.js";
import { t } from "./core/i18n.js";
import { APP_CONFIG } from "./config.js";
import * as firebaseCore from "./core/firebase.js";
import { offlineStatusService } from "./services/offlineStatusService.js";
import { syncService } from "./services/syncService.js";
import { appUpdateService } from "./services/appUpdateService.js";

const offlinePersistenceState = firebaseCore.offlinePersistenceState || { warning: '' };

window.clearAppCacheAndReload = async function clearAppCacheAndReload() {
    if ("serviceWorker" in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        for (let index = 0; index < registrations.length; index += 1) {
            const registration = registrations[index];
            if (registration && registration.active && registration.active.scriptURL.indexOf('/sw.js') !== -1) {
                await registration.unregister();
            }
        }
    }

    if ("caches" in window) {
        const cacheNames = await caches.keys();
        const knownOakoStaticCaches = cacheNames.filter(function(cacheName) {
            return cacheName.indexOf('oako-') === 0 || cacheName.indexOf('oako-invoices-') === 0 || cacheName.indexOf('workbox-precache') === 0;
        });
        await Promise.all(knownOakoStaticCaches.map(function(cacheName) {
            return caches.delete(cacheName);
        }));
    }

    window.location.reload(true);
};

// View Imports (Dynamic or Static)
import { renderLogin } from "./views/loginView.js";
import { renderDashboard } from "./views/dashboardView.js";
import { renderCreateOrder } from "./views/createOrderView.js";
import { renderDailyOrders } from "./views/dailyOrdersView.js";
import { renderOrderDetail } from "./views/orderDetailView.js";
import { renderInvoices, renderInvoiceDetail } from "./views/invoiceView.js";
import { renderCustomers } from "./views/customerView.js";
import { renderCustomerDetail } from "./views/customerDetailView.js";
import { renderInventory } from "./views/inventoryView.js";
import { renderCollections } from "./views/collectionsView.js";
import { renderProductionPlanner } from "./views/productionPlannerView.js";
import { renderDeliveryWorkspace } from "./views/deliveryWorkspaceView.js";
import { renderSettings } from "./views/settingsView.js";
import { renderLegacyProducts } from "./views/legacyProductsView.js";
import { renderProfile } from "./views/profileView.js";
import { renderConflictReview } from "./views/conflictReviewView.js";
import { renderOfflineCache } from "./views/offlineCacheView.js";
import { renderMobileInvoice } from "./views/mobileInvoiceView.js";

import { initializeAutomaticSync } from "./services/automaticSyncService.js";
import { initializeSyncSupport } from './services/syncSupportCollector.js';

async function initApp() {
    try {
        // Initialize Auth
        await authService.init();
        offlineStatusService.init();
        initializeWorkflowEffects();
        initializeAutomaticSync();
        initializeSyncSupport();

        if (offlinePersistenceState.warning) {
            notificationService.info(offlinePersistenceState.warning);
        }

        window.addEventListener('kyrgyz-organics-online', function() {
            notificationService.success(t('msg_online'));
            syncService.processQueue().catch(function(error) {
                console.warn('Automatic sync failed.', error);
            });
        });

        if (offlineStatusService.isOnline()) {
            syncService.processQueue().catch(function(error) {
                console.warn('Initial sync failed.', error);
            });
        }

        // Register Routes
        router.addRoute(ROUTES.LOGIN, renderLogin);
        router.addRoute(ROUTES.DASHBOARD, renderDashboard);
        router.addRoute(ROUTES.CREATE_ORDER, renderCreateOrder);
        router.addRoute(ROUTES.DAILY_ORDERS, renderDailyOrders);
        router.addRoute(ROUTES.DAILY_INVOICES, renderDailyInvoiceBatch);
        router.addRoute(ROUTES.ORDER_DETAIL, renderOrderDetail);
        router.addRoute(ROUTES.INVOICES, renderInvoices);
        router.addRoute(ROUTES.INVOICE_DETAIL, renderInvoiceDetail);
        router.addRoute(ROUTES.MOBILE_INVOICE, renderMobileInvoice);
        router.addRoute(ROUTES.MOBILE_INVOICE_MODE, renderMobileInvoice);
        router.addRoute(ROUTES.INVENTORY, renderInventory);
        router.addRoute(ROUTES.COLLECTIONS, renderCollections);
        router.addRoute(ROUTES.PRODUCTION_PLANNER, renderProductionPlanner);
        router.addRoute(ROUTES.DELIVERY, renderDeliveryWorkspace);
        router.addRoute(ROUTES.CUSTOMERS, renderCustomers);
        router.addRoute(ROUTES.CUSTOMER_DETAIL, renderCustomerDetail);
        router.addRoute(ROUTES.SETTINGS, renderSettings);
        router.addRoute(ROUTES.LEGACY_PRODUCTS, renderLegacyProducts);
        router.addRoute(ROUTES.PROFILE, renderProfile);
        router.addRoute(ROUTES.OFFLINE_DATA, renderOfflineCache);
        router.addRoute(ROUTES.SYNC_CONFLICTS, renderConflictReview);

        // Init Router (load current URL)
        await router.handleLocationChange();

        // Preload Core Data for Offline Caching (async, non-blocking)
        setTimeout(async () => {
            try {
                const logPreloadError = (collectionName) => (error) => {
                    const message = error?.message || '';
                    const isTimeout = message.toLowerCase().includes('timeout');
                    console.warn(`[preload] ${collectionName} ${isTimeout ? 'timed out' : 'failed'}.`, {
                        collection: collectionName,
                        code: error?.code || '',
                        message,
                        authState: authService.getAuthDebugState()
                    });
                };

                const authState = authService.getAuthDebugState();
                if (!authState.signedIn || !authState.isAdmin) {
                    console.info('[preload] Skipping admin collections until auth has a verified admin profile.', {
                        authState
                    });
                    return;
                }

                const { productService } = await import("./services/productService.js");
                const { invoiceController } = await import("./controllers/invoiceController.js");
                const { customerService } = await import("./services/customerService.js");

                productService.getAllProducts().catch(logPreloadError('products'));
                productService.getAllCategories().catch(logPreloadError('categories'));
                customerService.getAllCustomers().catch(logPreloadError('customers'));
                // In the browser pilot, Orders is loaded by its route or an explicit
                // Offline Data refresh. Existing device caches are left untouched.
                if (!APP_CONFIG.DEFER_STARTUP_ORDER_HISTORY) {
                    const { dashboardController } = await import("./controllers/dashboardController.js");
                    dashboardController.loadDashboard({ source: 'startup-preload' }).catch(logPreloadError('orders'));
                }
                invoiceController.loadInvoiceList({ source: 'startup-preload' }).catch(logPreloadError('invoices'));
            } catch (e) {
                console.warn("Failed to preload offline data:", e);
            }
        }, 1500); // Small delay to prioritize initial render

        // Remove scaffolding loading screen if it exists
        const loader = document.querySelector('.loading-screen');
        if (loader && loader.parentElement === document.body) {
            loader.remove();
        }

    } catch (error) {
        var failedLoader = document.querySelector('.loading-screen');
        if (failedLoader) failedLoader.remove();
        console.error("App Init Error", error);
        notificationService.error(t('msg_load_fail'));
    }
}

// Global Click Animation Utility
window.playClickAnimation = (e, type) => {
    const el = document.createElement('div');
    el.className = 'click-anim-svg-container';
    let svgContent = '';
    let color = '';

    switch (type) {
        case 'pay':
            color = '#10b981'; // Green
            svgContent = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>`;
            break;
        case 'fulfill':
            color = '#6366f1'; // Indigo
            svgContent = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>`;
            break;
        case 'print':
            color = '#10b981'; // Green
            svgContent = `<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
            break;
        case 'delete':
            color = '#ef4444'; // Red
            svgContent = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>`;
            break;
        default:
            color = '#f59e0b'; // Amber
            svgContent = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>`;
    }

    el.innerHTML = svgContent;
    el.style.left = `${e.clientX}px`;
    el.style.top = `${e.clientY}px`;
    el.style.color = color;

    document.body.appendChild(el);

    // Remove after animation completes
    setTimeout(() => {
        if (el.parentNode) {
            el.remove();
        }
    }, 1000);
};

// Start
document.addEventListener('DOMContentLoaded', () => {
    console.info(`Kyrgyz Organics invoice app v${APP_CONFIG.VERSION}`);
    initApp();

    appUpdateService.register();

    // Offline / Online indicators
    window.addEventListener('online', () => {
        notificationService.success(t('msg_online'));
    });

    window.addEventListener('offline', () => {
        notificationService.error(t('msg_offline'));
    });
});
