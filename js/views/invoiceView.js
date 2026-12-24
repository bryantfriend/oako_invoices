import { tryGetProductPriceByMode } from '../core/pricing.js';
import { preparePrintSettings, waitForPaymentImage, getPreparedLogo, resolvePrintSettings, decodeLogo } from '../services/invoiceBranding.js';
import { withOvenLoading, startOvenLoading } from '../components/ovenLoading.js';
import { layoutView } from "./layoutView.js";
import { invoiceController } from "../controllers/invoiceController.js";
import { LoadingSkeleton } from "../components/loadingSkeleton.js";
import { renderLoadingQuotePanel, startLoadingQuoteRotation, stopLoadingQuoteRotation } from "../components/loadingQuotes.js";
import { formatDate, formatCurrency } from "../core/formatters.js";
import { createCard } from "../components/card.js";
import { createStatusBadge } from "../components/statusBadge.js";
import { DataTable } from "../components/dataTable.js";
import { renderInvoiceSyncPill } from "../components/syncStatusBadge.js";
import { t, i18n } from "../core/i18n.js";
import { notificationService } from "../core/notificationService.js";

import { router } from "../router.js";
import { ROUTES } from "../core/constants.js";
import { productService } from "../services/productService.js";
import { qrActivityService } from "../services/qrActivityService.js";
import { qrService } from "../services/qrService.js";
import { buildInvoicePrintPages } from "../services/invoicePrintTemplate.js";
import { finishInvoicePreparationProgress, stopInvoicePreparationProgress } from "../components/invoicePreparationProgress.js";
import { buildGoogleSheetUrl, settingsService } from "../services/settingsService.js";
import { customerService } from "../services/customerService.js";
import { offlineStatusService } from "../services/offlineStatusService.js";
import { getCurrentNavigationId, isNavigationStillCurrent, ignoreStaleRouteResult } from "../core/routeGuard.js";
import { getDisplayStatus, getReturnState, isReturnFilterMatch } from "../core/returnStatus.js";
import {
    canEditInvoiceDate,
    canEditInvoiceItems,
    canFulfillInvoice,
    canRecordInvoiceReturn,
    getCanonicalInvoiceStatus,
    getInvoiceWorkflowLockMessage,
    isInvoiceReadOnly
} from "../core/invoiceWorkflow.js";

const INVOICE_TABLE_PAGE_SIZE = 120;

function escapeAttribute(value = '') {
    return escapeHtml(value).replace(/"/g, '&quot;');
}

function escapeHtml(value = '') {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function safeImageUrl(value = '') {
    const url = String(value || '').trim();
    if (!url) return '';
    if (/^(https?:|data:image\/|blob:)/i.test(url)) return escapeAttribute(url);
    return '';
}

function renderBankInfo(value = '') {
    return String(value || '')
        .split(/\n|<br\s*\/?>/i)
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => `<div style="margin-bottom: 2px;">&bull; ${escapeHtml(line)}</div>`)
        .join('');
}

function toDateInputValue(value) {
    const date = value?.toDate ? value.toDate() : new Date(value);
    const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
    return safeDate.toISOString().split('T')[0];
}

function toDisplayDate(value) {
    if (!value) return 'Pending timestamp';
    const date = value?.toDate ? value.toDate() : (value?.seconds ? new Date(value.seconds * 1000) : new Date(value));
    return Number.isNaN(date.getTime()) ? 'Pending timestamp' : date.toLocaleString();
}

function formatQrAction(action = '') {
    return String(action || 'qr_event')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, char => char.toUpperCase());
}

function renderQrActivityTimeline(activities = []) {
    const rows = activities.slice(0, 12).map(activity => {
        const successColor = activity.success === false ? '#b91c1c' : '#166534';
        const role = activity.role && activity.role !== 'unknown' ? activity.role : (activity.mode || 'QR');
        return `
            <div style="display: grid; grid-template-columns: 128px 1fr auto; gap: 12px; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--color-gray-100);">
                <div style="font-size: 11px; color: var(--color-gray-500); font-weight: 700;">${escapeHtml(toDisplayDate(activity.createdAt))}</div>
                <div>
                    <div style="font-size: 13px; font-weight: 900; color: var(--color-gray-900);">${escapeHtml(formatQrAction(activity.action))}</div>
                    <div style="font-size: 11px; color: var(--color-gray-500); margin-top: 2px;">${escapeHtml(role)}${activity.mode ? ` · ${escapeHtml(activity.mode)}` : ''}</div>
                </div>
                <span style="font-size: 11px; font-weight: 900; color: ${successColor};">${activity.success === false ? 'Failed' : 'OK'}</span>
            </div>
        `;
    }).join('');

    return `
        <div class="card qr-activity-timeline no-print" style="padding: 18px; margin: 0 auto 28px; width: min(920px, calc(100% - 32px));">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 10px;">
                <div>
                    <h3 style="font-size: 15px; font-weight: 900; margin: 0;">QR Activity Timeline</h3>
                    <div style="font-size: 12px; color: var(--color-gray-500); margin-top: 3px;">Latest QR opens, PIN attempts, returns, and WhatsApp handoffs.</div>
                </div>
                <span style="font-size: 12px; color: var(--color-gray-500); font-weight: 800;">${activities.length} event${activities.length === 1 ? '' : 's'}</span>
            </div>
            ${activities.length ? rows : `<div style="padding: 18px; color: var(--color-gray-500); font-size: 13px; background: var(--color-gray-50); border-radius: 10px;">No QR activity has been logged for this invoice yet.</div>`}
        </div>
    `;
}

function summarizeConflictVersion(version = {}) {
    return JSON.stringify({
        invoiceNumber: version.invoiceNumber || '',
        status: version.status || '',
        customerName: version.customerName || '',
        totalAmount: version.totalAmount || 0,
        returnRequested: version.returnRequested || false,
        returnItems: version.returnItems || [],
        updatedAt: toDisplayDate(version.updatedAt || version.localUpdatedAt)
    }, null, 2);
}

function renderConflictReview(conflict) {
    if (!conflict) {
        return '';
    }

    return `
        <section id="invoice-conflict-review" class="card no-print" style="margin: 16px auto; width: min(1100px, calc(100% - 32px)); border-color: #fecaca; background: #fff7f7;">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 12px;">
                <div>
                    <h2 style="font-size: 16px; font-weight: 900; color: #991b1b; margin: 0;">Sync Conflict</h2>
                    <p style="font-size: 13px; color: #7f1d1d; margin: 4px 0 0;">This invoice changed on another device before the offline edit synced. Choose which version should win.</p>
                </div>
                <div style="display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end;">
                    <button class="btn btn-secondary btn-sm conflict-action" data-resolution="server">Choose Server</button>
                    <button class="btn btn-primary btn-sm conflict-action" data-resolution="local">Choose Local</button>
                    <button class="btn btn-secondary btn-sm conflict-action" data-resolution="manual">Manual Merge</button>
                </div>
            </div>
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px;">
                <label style="display: grid; gap: 6px;">
                    <span style="font-size: 12px; font-weight: 900; color: #991b1b;">Server Version</span>
                    <pre style="white-space: pre-wrap; background: white; border: 1px solid #fecaca; border-radius: 8px; padding: 12px; font-size: 11px; max-height: 220px; overflow: auto;">${escapeHtml(summarizeConflictVersion(conflict.serverVersion))}</pre>
                </label>
                <label style="display: grid; gap: 6px;">
                    <span style="font-size: 12px; font-weight: 900; color: #991b1b;">Local Offline Version</span>
                    <pre style="white-space: pre-wrap; background: white; border: 1px solid #fecaca; border-radius: 8px; padding: 12px; font-size: 11px; max-height: 220px; overflow: auto;">${escapeHtml(summarizeConflictVersion(conflict.localVersion))}</pre>
                </label>
            </div>
        </section>
    `;
}

function renderApprovalResponseBanner(approvalLink) {
    if (!approvalLink || (approvalLink.status !== 'accepted' && approvalLink.status !== 'modified')) {
        return '';
    }

    const isAccepted = approvalLink.status === 'accepted';
    const changes = approvalLink.customerChanges || {};
    const modifiedItems = changes.modifiedItems || [];
    const borderColor = isAccepted ? '#bbf7d0' : '#fde68a';
    const backgroundColor = isAccepted ? '#f0fdf4' : '#fffbeb';
    const textColor = isAccepted ? '#166534' : '#92400e';
    const title = isAccepted ? 'Customer Accepted Order' : 'Customer Requested Changes';

    return `
        <section class="card no-print" style="margin: 16px auto; width: min(1100px, calc(100% - 32px)); border-color: ${borderColor}; background: ${backgroundColor};">
            <h2 style="font-size: 16px; font-weight: 900; color: ${textColor}; margin: 0 0 6px;">${title}</h2>
            <div style="font-size: 12px; color: ${textColor}; font-weight: 700;">Response date: ${escapeHtml(toDisplayDate(approvalLink.responseSubmittedAt))}</div>
            ${changes.notes ? `<p style="font-size: 13px; color: ${textColor}; margin: 10px 0 0;"><strong>Notes:</strong> ${escapeHtml(changes.notes)}</p>` : ''}
            ${modifiedItems.length ? `
                <div style="margin-top: 10px; display: grid; gap: 6px;">
                    ${modifiedItems.map(function(item) {
                        return `
                            <div style="display: flex; justify-content: space-between; gap: 12px; font-size: 13px; color: ${textColor}; background: rgba(255,255,255,0.65); border-radius: 8px; padding: 8px 10px;">
                                <span style="font-weight: 800;">${escapeHtml(item.name || item.productId || 'Product')}</span>
                                <span>${Number(item.originalQuantity) || 0} → ${Number(item.requestedQuantity) || 0}</span>
                            </div>
                        `;
                    }).join('')}
                </div>
            ` : ''}
        </section>
    `;
}

function renderCustomerApprovalSection(approvalLink) {
    const hasLink = !!approvalLink;
    const approvalUrl = hasLink ? invoiceController.buildApprovalUrl(approvalLink.token) : '';
    const displayStatus = invoiceController.getApprovalDisplayStatus(approvalLink);
    const responseStatus = approvalLink && approvalLink.responseType ? approvalLink.responseType : 'No response';

    return `
        <section id="customer-approval-panel" class="card customer-approval-panel customer-approval-card approval-link-panel no-print" style="padding: 18px; margin: 0 auto 28px; width: min(920px, calc(100% - 32px));">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 12px; flex-wrap: wrap;">
                <div>
                    <h3 style="font-size: 15px; font-weight: 900; margin: 0;">Customer Approval</h3>
                    <div style="font-size: 12px; color: var(--color-gray-500); margin-top: 3px;">Generate a time-limited customer review link for this invoice.</div>
                </div>
                <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                    <button id="btn-generate-approval-link" class="btn btn-primary btn-sm">Generate Approval Link</button>
                    <button id="btn-copy-approval-link" class="btn btn-secondary btn-sm" ${hasLink ? '' : 'disabled'}>Copy Link</button>
                </div>
            </div>
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-bottom: 12px;">
                <div style="background: var(--color-gray-50); border-radius: 8px; padding: 10px;">
                    <div style="font-size: 11px; font-weight: 900; color: var(--color-gray-500); text-transform: uppercase;">Link Status</div>
                    <div style="font-size: 13px; font-weight: 900; color: var(--color-gray-900); margin-top: 4px;">${escapeHtml(displayStatus)}</div>
                </div>
                <div style="background: var(--color-gray-50); border-radius: 8px; padding: 10px;">
                    <div style="font-size: 11px; font-weight: 900; color: var(--color-gray-500); text-transform: uppercase;">Expires</div>
                    <div style="font-size: 13px; font-weight: 900; color: var(--color-gray-900); margin-top: 4px;">${hasLink ? escapeHtml(toDisplayDate(approvalLink.expiresAt)) : '-'}</div>
                </div>
                <div style="background: var(--color-gray-50); border-radius: 8px; padding: 10px;">
                    <div style="font-size: 11px; font-weight: 900; color: var(--color-gray-500); text-transform: uppercase;">Customer Response Status</div>
                    <div style="font-size: 13px; font-weight: 900; color: var(--color-gray-900); margin-top: 4px;">${escapeHtml(responseStatus)}</div>
                </div>
            </div>
            ${hasLink ? `
                <label style="display: grid; gap: 6px;">
                    <span style="font-size: 12px; font-weight: 900; color: var(--color-gray-600);">Approval URL</span>
                    <input id="approval-link-url" class="input" readonly value="${escapeAttribute(approvalUrl)}" style="font-size: 12px;">
                </label>
            ` : ''}
        </section>
    `;
}

function renderInvoicesOfflineEmptyState(container) {
    container.innerHTML = `
        <section class="card animate-fade-in" style="padding: 22px; border-color: #bfdbfe; background: #eff6ff; color: #1e3a8a; display: grid; gap: 12px;">
            <div style="width: 42px; height: 42px; border-radius: 999px; display: flex; align-items: center; justify-content: center; background: white; color: #1d4ed8; font-weight: 900; font-size: 20px;">!</div>
            <div>
                <h2 style="font-size: 18px; margin: 0 0 6px; color: #1e3a8a;">Invoices are not available offline yet.</h2>
                <p style="font-size: 13px; margin: 0; color: #1e40af;">Open this tab once while online to cache invoices on this device. You are still on the Invoices route; no Orders fallback was used.</p>
            </div>
            <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                <button id="retry-invoices-offline" class="btn btn-primary btn-sm" type="button">Retry</button>
            </div>
        </section>
    `;

    const retryButton = document.getElementById('retry-invoices-offline');
    if (retryButton) {
        retryButton.addEventListener('click', function() {
            renderInvoices();
        });
    }
}

export const renderInvoices = async (params, routeContext) => {
    var navigationId = routeContext && routeContext.navigationId ? routeContext.navigationId : getCurrentNavigationId();
    var expectedRoute = 'invoices';
    layoutView.render('route-change');
    layoutView.updateTitle(t('invoice_title'));
    const container = document.getElementById('page-container');
    const cachedInvoiceList = invoiceController.getCachedInvoiceList();
    const hasCachedInvoiceList = cachedInvoiceList && cachedInvoiceList.meta && cachedInvoiceList.meta.cacheHit === true;
    if (!hasCachedInvoiceList) {
        container.innerHTML = renderLoadingQuotePanel('invoices');
        startLoadingQuoteRotation(container, 'invoices');
    }

    // Load Data
    let invoiceListData = cachedInvoiceList;
    if (hasCachedInvoiceList) {
        console.info('[PERF] Invoices first visible render: memory cache path selected');
    } else {
        invoiceListData = await invoiceController.loadInvoiceList({ source: 'invoices-view' });
        if (!isNavigationStillCurrent(navigationId, expectedRoute)) {
            ignoreStaleRouteResult('invoices-initial-load', expectedRoute, navigationId);
            return;
        }
    }

    if (!hasCachedInvoiceList && invoiceListData && invoiceListData.meta && invoiceListData.meta.error === true) {
        console.info('[ROUTE] requested: invoices');
        console.info('[ROUTE] mounted: invoices');
        console.info('[ROUTE] redirected: false');
        console.info('[ROUTE] fallbackUsed: false');
        stopLoadingQuoteRotation('invoices');
        renderInvoicesOfflineEmptyState(container);
        return;
    }

    stopLoadingQuoteRotation('invoices');

    let allInvoices = invoiceListData && invoiceListData.invoices ? invoiceListData.invoices : [];
    let allOrders = invoiceListData && invoiceListData.orders ? invoiceListData.orders : [];
    let invoiceSettings = invoiceListData && invoiceListData.invoiceSettings ? invoiceListData.invoiceSettings : {};
    let googleSheetUrl = buildGoogleSheetUrl(invoiceSettings.googleSheetId);
    let shouldRunBackgroundRefresh = invoiceListData && invoiceListData.meta && invoiceListData.meta.shouldRefresh === true;

    let customers = [...new Set(allInvoices.map(i => i.customerName).filter(Boolean))].sort();

    let filtered = [...allInvoices];
    let invoiceVisibleLimit = INVOICE_TABLE_PAGE_SIZE;
    let sort = { key: 'createdAt', order: 'desc' };
    let filters = { customer: 'all', period: 'all', status: 'all' };
    let historyLimit = 50;
    let activeInvoiceTab = 'active';
    let archivedInvoices = [];
    let archivedLoaded = false;
    let archivedInvoiceLimit = 50;
    let archivedSearch = '';
    let selectedArchivedInvoiceIds = new Set();

    function renderInvoiceTabs() {
        return `
            <div style="display: flex; gap: 4px; background: var(--color-gray-50); padding: 4px; border-radius: 8px;">
                <button id="active-invoices-tab" class="invoice-tab-btn btn btn-sm ${activeInvoiceTab === 'active' ? 'btn-primary' : 'btn-ghost'}" data-tab="active" style="font-size: 11px; padding: 4px 10px;">Active Invoices</button>
                <button id="archived-invoices-tab" class="invoice-tab-btn btn btn-sm ${activeInvoiceTab === 'archived' ? 'btn-primary' : 'btn-ghost'}" data-tab="archived" style="font-size: 11px; padding: 4px 10px;">Archived Invoices</button>
            </div>
        `;
    }

    const applyInvoicesFilters = () => {
        invoiceVisibleLimit = INVOICE_TABLE_PAGE_SIZE;
        if (activeInvoiceTab === 'archived') {
            renderArchivedTable();
            return;
        }

        filtered = allInvoices.filter(inv => {
            const matchesCustomer = filters.customer === 'all' || inv.customerName === filters.customer;
            const matchesStatus = filters.status === 'all' ? true :
                filters.status === 'returned' ? isReturnFilterMatch(inv, 'any_return') :
                ['returned', 'partially_returned', 'partial_return', 'fully_returned', 'any_return'].includes(filters.status)
                    ? isReturnFilterMatch(inv, filters.status)
                    : getCanonicalInvoiceStatus(inv.status) === getCanonicalInvoiceStatus(filters.status);

            const date = (inv.createdAt && inv.createdAt.toDate) ? inv.createdAt.toDate() : new Date(inv.createdAt);
            const now = new Date();
            let matchesPeriod = filters.period === 'all';
            if (filters.period === 'today') {
                matchesPeriod = date.getDate() === now.getDate() && date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
            } else if (filters.period === 'week') {
                const startOfWeek = new Date(now);
                // Adjust to Monday as first day of week (common in Kyrgyzstan/Russia)
                startOfWeek.setDate(now.getDate() - (now.getDay() === 0 ? 6 : now.getDay() - 1));
                startOfWeek.setHours(0, 0, 0, 0);
                matchesPeriod = date >= startOfWeek;
            } else if (filters.period === 'month') {
                matchesPeriod = date.getMonth() === now.getMonth() && date.getFullYear() === now.getFullYear();
            }

            return matchesCustomer && matchesStatus && matchesPeriod;
        });

        // Apply Sort
        filtered.sort((a, b) => {
            if (a.isPrinted !== b.isPrinted) {
                return a.isPrinted ? 1 : -1;
            }

            let valA = a[sort.key];
            let valB = b[sort.key];

            if (sort.key === 'createdAt') {
                valA = valA ? (valA.toDate ? valA.toDate() : new Date(valA)) : new Date(0);
                valB = valB ? (valB.toDate ? valB.toDate() : new Date(valB)) : new Date(0);
            }

            if (valA < valB) return sort.order === 'asc' ? -1 : 1;
            if (valA > valB) return sort.order === 'asc' ? 1 : -1;
            return 0;
        });

        renderTable();
    };

    window.handleTableSort = (key) => {
        if (sort.key === key) {
            sort.order = sort.order === 'asc' ? 'desc' : 'asc';
        } else {
            sort.key = key;
            sort.order = 'asc';
        }
        applyInvoicesFilters();
    };

    function applyInvoiceListData(nextData) {
        if (!nextData || nextData.meta && nextData.meta.error) {
            return false;
        }

        allInvoices = nextData.invoices || [];
        allOrders = nextData.orders || [];
        invoiceSettings = nextData.invoiceSettings || {};
        googleSheetUrl = buildGoogleSheetUrl(invoiceSettings.googleSheetId);
        customers = [...new Set(allInvoices.map(function(invoiceRow) {
            return invoiceRow.customerName;
        }).filter(Boolean))].sort();
        return true;
    }

    async function refreshInvoiceListPreservingState() {
        const scrollTop = container.scrollTop || 0;
        const refreshedData = await invoiceController.refreshInvoiceList({ source: 'invoices-background-refresh' });
        if (!isNavigationStillCurrent(navigationId, expectedRoute)) {
            ignoreStaleRouteResult('invoices-background-refresh', expectedRoute, navigationId);
            return;
        }
        const didApply = applyInvoiceListData(refreshedData);
        if (didApply && activeInvoiceTab === 'active') {
            applyInvoicesFilters();
            requestAnimationFrame(function() {
                container.scrollTop = scrollTop;
            });
        }
    }
    async function loadArchivedInvoices(forceRefresh) {
        if (!forceRefresh && archivedLoaded) {
            return archivedInvoices;
        }
        archivedInvoices = await invoiceController.loadArchivedInvoices({ limit: archivedInvoiceLimit });
        archivedLoaded = true;
        return archivedInvoices;
    }

    function attachInvoiceTabListeners() {
        document.querySelectorAll('.invoice-tab-btn').forEach(function(button) {
            button.addEventListener('click', withOvenLoading(async function() {
                activeInvoiceTab = button.dataset.tab || 'active';
                if (activeInvoiceTab === 'archived') {
                    container.innerHTML = LoadingSkeleton();
                    await loadArchivedInvoices(false);
                    renderArchivedTable();
                    return;
                }
                applyInvoicesFilters();
            }, "Updating invoice"));
        });
    }

    function attachArchivedRowListeners() {
        container.querySelectorAll('.data-row').forEach(function(row) {
            row.addEventListener('click', function() {
                const id = row.dataset.id;
                router.navigate(ROUTES.INVOICE_DETAIL.replace(':id', id));
            });
        });
    }

    function renderArchivedTable() {
        const normalizedSearch = archivedSearch.trim().toLowerCase();
        const visibleArchivedInvoices = archivedInvoices.filter(function(invoice) {
            if (!normalizedSearch) return true;
            return [invoice.invoiceNumber, invoice.customerName, invoice.status]
                .some(value => String(value || '').toLowerCase().includes(normalizedSearch));
        });
        const visibleSelectedArchivedCount = visibleArchivedInvoices.filter(invoice => selectedArchivedInvoiceIds.has(invoice.id)).length;
        const archivedTable = new DataTable({
            columns: [
                {
                    key: 'select',
                    label: '<input type="checkbox" id="select-all-archived-invoices" aria-label="Select all filtered archived invoices">',
                    sortable: false,
                    align: 'center',
                    render: function(val, row) {
                        return '<input type="checkbox" class="archived-invoice-checkbox" data-id="' + escapeHtml(row.id) + '" ' + (selectedArchivedInvoiceIds.has(row.id) ? 'checked' : '') + ' onclick="event.stopPropagation();">';
                    }
                },
                { key: 'invoiceNumber', label: t('table_invoice_num'), sortable: false, render: function(val) { return `<span style="font-family: monospace; font-weight: 700; color: #1e3318;">${escapeHtml(val || '-')}</span>`; } },
                { key: 'customerName', label: 'Customer', sortable: false, render: function(val) { return `<span style="font-weight: 700;">${escapeHtml(val || '-')}</span>`; } },
                { key: 'totalAmount', label: 'Amount', sortable: false, render: function(val) { return `<span style="font-weight: 700; color: #1e3318;">${formatCurrency(val || 0)}</span>`; } },
                { key: 'archivedAt', label: 'Archived At', sortable: false, render: function(val) { return `<span style="color: #5a7052;">${escapeHtml(toDisplayDate(val))}</span>`; } },
                { key: 'archivedBy', label: 'Archived By', sortable: false, render: function(val) { return `<span>${escapeHtml(val || '-')}</span>`; } }
            ],
            data: visibleArchivedInvoices,
            sortKey: 'archivedAt',
            sortOrder: 'desc',
            onRowClick: true,
            sortHandlerName: 'handleArchivedInvoiceSort',
            actions: function(row) {
                return `
                    <div style="display: flex; gap: 4px; justify-content: flex-end;">
                        <button class="btn btn-secondary btn-sm" onclick="event.stopPropagation(); window.viewInvoice('${row.id}')">
                            ${t('btn_view') || 'View'}
                        </button>
                        <button class="btn btn-primary btn-sm" onclick="event.stopPropagation(); window.restoreArchivedInvoice('${row.id}')">
                            Restore
                        </button>
                    </div>
                `;
            }
        });

        container.innerHTML = `
            <div class="animate-fade-in" style="display: flex; flex-direction: column; gap: var(--space-4);">
                <div style="display: flex; justify-content: space-between; align-items: center; background: white; padding: 12px 16px; border-radius: var(--radius-lg); border: 1px solid var(--color-gray-200); gap: 12px; flex-wrap: wrap;">
                    <div style="display: flex; gap: var(--space-4); align-items: center; flex-wrap: wrap;">
                        ${renderInvoiceTabs()}
                        <input id="archived-invoice-search" type="search" value="${escapeAttribute(archivedSearch)}" placeholder="Search archived invoices" style="min-width:220px;padding:7px 10px;border:1px solid var(--color-gray-200);border-radius:8px;">
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button id="restore-selected-invoices" class="btn btn-primary btn-sm" ${visibleSelectedArchivedCount ? '' : 'disabled'}>Restore ${visibleSelectedArchivedCount || ''} Selected</button>
                        <button id="archive-migration-check" class="btn btn-secondary btn-sm">Check legacy data</button>
                        <button id="refresh-archived-invoices" class="btn btn-secondary btn-sm">Refresh</button>
                    </div>
                </div>

                ${createCard({
                    title: 'Archived Invoices',
                    content: archivedTable.render() + (archivedInvoices.length >= archivedInvoiceLimit ? '<div style="display:flex;justify-content:center;padding:14px;"><button id="load-more-archived-invoices" class="btn btn-secondary btn-sm">Load 50 more</button></div>' : '')
                })}
            </div>
        `;

        attachInvoiceTabListeners();
        attachArchivedRowListeners();

        const searchInput = document.getElementById('archived-invoice-search');
        if (searchInput) {
            searchInput.addEventListener('input', function(event) {
                archivedSearch = event.target.value || '';
                renderArchivedTable();
                const nextInput = document.getElementById('archived-invoice-search');
                if (nextInput) { nextInput.focus(); nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length); }
            });
        }

        container.querySelectorAll('.archived-invoice-checkbox').forEach(function(checkbox) {
            checkbox.addEventListener('change', function(event) {
                if (event.target.checked) selectedArchivedInvoiceIds.add(event.target.dataset.id);
                else selectedArchivedInvoiceIds.delete(event.target.dataset.id);
                renderArchivedTable();
            });
        });
        const selectAllArchived = document.getElementById('select-all-archived-invoices');
        if (selectAllArchived) {
            selectAllArchived.checked = visibleArchivedInvoices.length > 0 && visibleArchivedInvoices.every(invoice => selectedArchivedInvoiceIds.has(invoice.id));
            selectAllArchived.indeterminate = visibleArchivedInvoices.some(invoice => selectedArchivedInvoiceIds.has(invoice.id)) && !selectAllArchived.checked;
            selectAllArchived.addEventListener('change', function(event) {
                visibleArchivedInvoices.forEach(function(invoice) {
                    if (event.target.checked) selectedArchivedInvoiceIds.add(invoice.id);
                    else selectedArchivedInvoiceIds.delete(invoice.id);
                });
                renderArchivedTable();
            });
        }

        const refreshArchivedButton = document.getElementById('refresh-archived-invoices');
        if (refreshArchivedButton) {
            refreshArchivedButton.addEventListener('click', withOvenLoading(async function() {
                refreshArchivedButton.disabled = true;
                refreshArchivedButton.textContent = 'Loading...';
                await loadArchivedInvoices(true);
                renderArchivedTable();
            }, "Updating invoice"));
        }

        const loadMoreArchivedButton = document.getElementById('load-more-archived-invoices');
        if (loadMoreArchivedButton) {
            loadMoreArchivedButton.addEventListener('click', withOvenLoading(async function() {
                archivedInvoiceLimit += 50;
                loadMoreArchivedButton.disabled = true;
                await loadArchivedInvoices(true);
                renderArchivedTable();
            }, "Updating invoice"));
        }

        const restoreSelectedButton = document.getElementById('restore-selected-invoices');
        if (restoreSelectedButton) {
            restoreSelectedButton.addEventListener('click', withOvenLoading(async function() {
                const ids = visibleArchivedInvoices.map(invoice => invoice.id).filter(id => selectedArchivedInvoiceIds.has(id));
                if (!ids.length || !confirm('Restore ' + ids.length + ' selected invoice' + (ids.length === 1 ? '' : 's') + '?')) return;
                restoreSelectedButton.disabled = true;
                restoreSelectedButton.innerHTML = '<span class="archive-motion-icon is-restoring" style="width:24px;height:24px;display:inline-grid;margin:0 6px 0 0;">📦</span>Restoring…';
                const result = await invoiceController.restoreArchivedInvoices(ids);
                if (result) {
                    const processedIds = result.processed || result.succeeded || [];
                    processedIds.forEach(function(id) {
                        const row = container.querySelector('.data-row[data-id="' + CSS.escape(id) + '"]');
                        if (row) row.classList.add('archive-row-restore-out');
                    });
                    if (processedIds.length) await new Promise(resolve => window.setTimeout(resolve, 280));
                    processedIds.forEach(id => selectedArchivedInvoiceIds.delete(id));
                    await loadArchivedInvoices(true);
                }
                renderArchivedTable();
            }, "Updating invoice"));
        }

        const migrationCheckButton = document.getElementById('archive-migration-check');
        if (migrationCheckButton) {
            migrationCheckButton.addEventListener('click', withOvenLoading(async function() {
                migrationCheckButton.disabled = true;
                migrationCheckButton.textContent = 'Scanning…';
                try {
                    const module = await import('../services/archiveMigrationService.js');
                    const report = await module.archiveMigrationService.migrate({ dryRun: true });
                    if (!report.totalChanges) {
                        notificationService.success('Archive data is already fully migrated.');
                    } else if (confirm(report.totalChanges + ' legacy archive record' + (report.totalChanges === 1 ? '' : 's') + ' need migration. Apply the migration now?')) {
                        migrationCheckButton.textContent = 'Migrating…';
                        const completed = await module.archiveMigrationService.migrate({ dryRun: false });
                        notificationService.success(completed.committed + ' archive records migrated.');
                        archivedLoaded = false;
                        await loadArchivedInvoices(true);
                    }
                } catch (error) {
                    notificationService.error(error.message || 'Archive migration failed.');
                }
                renderArchivedTable();
            }, "Updating invoice"));
        }
    }

    const renderTable = () => {
        const visibleInvoices = filtered.slice(0, invoiceVisibleLimit);
        const hiddenInvoiceCount = Math.max(0, filtered.length - visibleInvoices.length);
        if (!isNavigationStillCurrent(navigationId, expectedRoute)) {
            ignoreStaleRouteResult('invoices-render-table', expectedRoute, navigationId);
            return;
        }
        const table = new DataTable({
            columns: [
                { key: 'invoiceNumber', label: t('table_invoice_num'), render: (val) => `<span style="font-family: monospace; font-weight: 700; color: #1e3318;">${val}</span>` },
                {
                    key: 'customerName', label: 'Customer', render: (val, row) => `
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                        <span style="font-weight: 700; color: ${row.isPrinted ? '#10b981' : '#ef4444'};">${val}</span>
                        <div style="display: flex; gap: 4px; align-items: center;">
                            <button class="btn-icon" onclick="event.stopPropagation(); window.playClickAnimation(event, 'print'); window.viewInvoice('${row.id}')" title="Print Invoice" style="color: ${row.isPrinted ? '#10b981' : '#ef4444'}; background: transparent; padding: 2px;">
                                🖨️
                            </button>
                        </div>
                    </div>
                ` },
                { key: 'createdAt', label: 'Date', render: (val) => `<span style="color: #5a7052;">${formatDate((val && val.toDate) ? val.toDate() : val)}</span>` },
                { key: 'totalAmount', label: 'Amount', render: (val) => `<span style="font-weight: 700; color: #1e3318;">${formatCurrency(val || 0)}</span>` },
                { key: 'status', label: 'Status', align: 'center', render: (val, row) => createStatusBadge(row) },
                { key: 'syncState', label: 'Sync', align: 'center', render: (val, row) => renderInvoiceSyncPill(row) },
            ],
            data: visibleInvoices,
            sortKey: sort.key,
            sortOrder: sort.order,
            onRowClick: true,
            mobileCard: (row) => `
                <div style="display: grid; gap: 10px;">
                    <div style="display: flex; justify-content: space-between; gap: 10px; align-items: flex-start;">
                        <span style="min-width: 0;">
                            <strong style="display: block; color: var(--color-gray-900); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(row.customerName || 'Customer')}</strong>
                            <small style="color: var(--color-gray-500); font-family: monospace;">${escapeHtml(row.invoiceNumber || row.id || '-')}</small>
                        </span>
                        ${createStatusBadge(row)}
                    </div>
                    <div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; font-size: 12px;">
                        <div><span style="display: block; color: var(--color-gray-500);">Amount</span><strong>${formatCurrency(row.totalAmount || 0)}</strong></div>
                        <div><span style="display: block; color: var(--color-gray-500);">Date</span><strong>${formatDate((row.createdAt && row.createdAt.toDate) ? row.createdAt.toDate() : row.createdAt)}</strong></div>
                        <div><span style="display: block; color: var(--color-gray-500);">Print</span><strong>${row.isPrinted ? 'Printed' : 'Needed'}</strong></div>
                    </div>
                    <div style="display: flex; gap: 6px; justify-content: flex-end; align-items: center;">
                        ${renderInvoiceSyncPill(row)}
                        <button class="btn btn-secondary btn-sm" onclick="event.stopPropagation(); window.playClickAnimation(event, 'print'); window.viewInvoice('${row.id}')">${t('btn_view') || 'View'}</button>
                        <button class="btn btn-secondary btn-sm" onclick="event.stopPropagation(); window.archiveInvoice('${row.id}')">Archive</button>
                    </div>
                </div>
            `,
            actions: (row) => `
                <div style="display: flex; gap: 4px;">
                    <button class="btn btn-secondary btn-sm" onclick="event.stopPropagation(); window.playClickAnimation(event, 'print'); window.viewInvoice('${row.id}')">
                        ${t('btn_view') || 'View'}
                    </button>
                    <button class="btn btn-secondary btn-sm" style="padding: 4px 8px; font-size: 10px;" onclick="event.stopPropagation(); window.archiveInvoice('${row.id}')">
                        Archive
                    </button>
                </div>
            `
        });

        container.innerHTML = `
            <div class="animate-fade-in" style="display: flex; flex-direction: column; gap: var(--space-4);">
                <div style="display: flex; justify-content: space-between; align-items: center; background: white; padding: 12px 16px; border-radius: var(--radius-lg); border: 1px solid var(--color-gray-200); gap: 12px; flex-wrap: wrap;">
                    <div style="display: flex; gap: var(--space-4); align-items: center; flex-wrap: wrap;">
                        ${renderInvoiceTabs()}
                        <div style="height: 20px; width: 1px; background: var(--color-gray-200);"></div>
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <label style="font-size: 12px; font-weight: 600; color: var(--color-gray-500);">Customer:</label>
                            <select id="filter-customer" style="padding: 4px 8px; border-radius: 6px; border: 1px solid var(--color-gray-200); font-size: 13px;">
                                <option value="all">${t('invoice_all_customers')}</option>
                                ${customers.map(c => `<option value="${escapeAttribute(c)}" ${filters.customer === c ? 'selected' : ''}>${escapeAttribute(c)}</option>`).join('')}
                            </select>
                        </div>
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <label style="font-size: 12px; font-weight: 600; color: var(--color-gray-500);">Status:</label>
                            <select id="filter-invoice-status" style="padding: 4px 8px; border-radius: 6px; border: 1px solid var(--color-gray-200); font-size: 13px;">
                                <option value="all" ${filters.status === 'all' ? 'selected' : ''}>All Statuses</option>
                                <option value="returned" ${filters.status === 'returned' ? 'selected' : ''}>Returned</option>
                                <option value="draft" ${filters.status === 'draft' ? 'selected' : ''}>Draft</option>
                                <option value="submitted" ${filters.status === 'submitted' ? 'selected' : ''}>Submitted</option>
                                <option value="pending" ${filters.status === 'pending' ? 'selected' : ''}>Pending</option>
                                <option value="approved" ${filters.status === 'approved' ? 'selected' : ''}>Approved</option>
                                <option value="confirmed" ${filters.status === 'confirmed' ? 'selected' : ''}>Confirmed</option>
                                <option value="fulfilled" ${filters.status === 'fulfilled' ? 'selected' : ''}>Fulfilled</option>
                                <option value="completed" ${filters.status === 'completed' ? 'selected' : ''}>Completed</option>
                            </select>
                        </div>
                        <div style="height: 20px; width: 1px; background: var(--color-gray-200);"></div>
                        <div style="display: flex; gap: 4px; background: var(--color-gray-50); padding: 4px; border-radius: 8px;">
                            <button class="period-btn btn btn-sm ${filters.period === 'today' ? 'btn-primary' : 'btn-ghost'}" data-period="today" style="font-size: 11px; padding: 4px 10px;">${t('invoice_today')}</button>
                            <button class="period-btn btn btn-sm ${filters.period === 'week' ? 'btn-primary' : 'btn-ghost'}" data-period="week" style="font-size: 11px; padding: 4px 10px;">${t('invoice_this_week')}</button>
                            <button class="period-btn btn btn-sm ${filters.period === 'month' ? 'btn-primary' : 'btn-ghost'}" data-period="month" style="font-size: 11px; padding: 4px 10px;">${t('invoice_this_month')}</button>
                            <button class="period-btn btn btn-sm ${filters.period === 'all' ? 'btn-primary' : 'btn-ghost'}" data-period="all" style="font-size: 11px; padding: 4px 10px;">${t('invoice_all_time')}</button>
                        </div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end;">
                        <button id="load-more-invoice-history" class="btn btn-secondary btn-sm" style="white-space: nowrap;">
                            Load More History
                        </button>
                        ${googleSheetUrl ? `
                            <a href="${googleSheetUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="white-space: nowrap; text-decoration: none;">
                                Open Google Sheet
                            </a>
                        ` : ''}
                    </div>
                </div>

                ${createCard({
            title: t('invoice_title') + ' · working set',
            content: table.render() + (hiddenInvoiceCount > 0 ? `
                <div style="display: flex; justify-content: center; padding: 14px; border: 1px solid var(--color-gray-200); border-top: 0; border-radius: 0 0 var(--radius-lg) var(--radius-lg); background: white;">
                    <button id="show-more-invoices" class="btn btn-secondary btn-sm" type="button">Show ${Math.min(INVOICE_TABLE_PAGE_SIZE, hiddenInvoiceCount)} more of ${hiddenInvoiceCount}</button>
                </div>
            ` : '')
        })}
            </div>
        `;

        attachInvoiceTabListeners();

        const showMoreInvoices = document.getElementById('show-more-invoices');
        if (showMoreInvoices) {
            showMoreInvoices.addEventListener('click', () => {
                invoiceVisibleLimit += INVOICE_TABLE_PAGE_SIZE;
                renderTable();
            });
        }

        // Row Click Listeners
        container.querySelectorAll('.data-row').forEach(row => {
            row.addEventListener('click', () => {
                const id = row.dataset.id;
                router.navigate(ROUTES.INVOICE_DETAIL.replace(':id', id));
            });
        });



        // Process Post-Print Highlight Animation if redirected
        if (window.highlightOrderId) {
            setTimeout(() => {
                const highlightedInvoice = filtered.find(inv => inv.orderId === window.highlightOrderId);
                if (highlightedInvoice) {
                    const row = document.querySelector(`tr[data-id="${highlightedInvoice.id}"]`);
                    if (row) {
                        row.classList.add('row-success-anim');
                        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        // Remove class after animation finishes so it can re-trigger if needed
                        setTimeout(() => row.classList.remove('row-success-anim'), 3000); // 3s matches the CSS
                    }
                }
                // Clear the flag so it doesn't fire again on normal navigation
                delete window.highlightOrderId;
            }, 100); // small delay to ensure DOM paint attached
        }

        // Event Listeners for filters
        document.getElementById('filter-customer')?.addEventListener('change', (e) => {
            filters.customer = e.target.value;
            applyInvoicesFilters();
        });

        document.getElementById('filter-invoice-status')?.addEventListener('change', (e) => {
            filters.status = e.target.value;
            applyInvoicesFilters();
        });

        document.querySelectorAll('.period-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                filters.period = btn.dataset.period;
                applyInvoicesFilters();
            });
        });

        const loadMoreHistoryButton = document.getElementById('load-more-invoice-history');
        if (loadMoreHistoryButton) {
            loadMoreHistoryButton.addEventListener('click', withOvenLoading(async function() {
                loadMoreHistoryButton.disabled = true;
                loadMoreHistoryButton.textContent = 'Loading...';
                historyLimit += 50;
                allInvoices = await invoiceController.loadInvoiceHistoryPage(historyLimit);
                customers = [...new Set(allInvoices.map(function(invoiceRow) {
                    return invoiceRow.customerName;
                }).filter(Boolean))].sort();
                applyInvoicesFilters();
            }, "Updating invoice"));
        }
    };

    // Initial Render
    const visibleRenderStartedAt = performance.now();
    applyInvoicesFilters();
    console.info('[PERF] Invoices first visible render: ' + (performance.now() - visibleRenderStartedAt).toFixed(1) + ' ms');

    if (shouldRunBackgroundRefresh) {
        refreshInvoiceListPreservingState().catch(function(error) {
            console.warn('Invoices background refresh failed.', error);
        });
    }

    // Global Action Helper
    window.viewInvoice = (id) => router.navigate(ROUTES.INVOICE_DETAIL.replace(':id', id));

    window.restoreArchivedInvoice = function(id) {
        import("../components/modal.js").then(function(module) {
            module.Modal.confirm(
                'Restore Invoice?',
                'Restore this invoice? This will move it back to its previous status.',
                async function() {
                    const restored = await invoiceController.restoreArchivedInvoice(id);
                    if (restored) {
                        const row = container.querySelector('.data-row[data-id="' + CSS.escape(id) + '"]');
                        if (row) row.classList.add('archive-row-restore-out');
                        await new Promise(resolve => window.setTimeout(resolve, 280));
                        allInvoices = await invoiceController.loadAllInvoices();
                        customers = [...new Set(allInvoices.map(function(invoiceRow) {
                            return invoiceRow.customerName;
                        }).filter(Boolean))].sort();
                        await loadArchivedInvoices(true);
                        renderArchivedTable();
                    }
                }
            );
        });
    };

    window.toggleInvoicePrinted = withOvenLoading(async (orderId, isPrintedState) => {
        const { orderService } = await import("../services/orderService.js");
        if (orderId) {
            await orderService.updateOrder(orderId, { isPrinted: isPrintedState });
            renderInvoices();
        }
    }, "Updating invoice");

    window.archiveInvoice = function(id) {
        import("../components/modal.js").then(function(module) {
            module.Modal.confirm(
                'Archive Invoice?',
                'Archive this invoice? It will move to Archived Invoices and can be restored later.',
                async function() {
                    const archived = await invoiceController.archiveInvoice(id);
                    if (archived) {
                        const row = container.querySelector('.data-row[data-id="' + CSS.escape(id) + '"]');
                        if (row) row.classList.add('archive-row-exit');
                        await new Promise(resolve => window.setTimeout(resolve, 280));
                        renderInvoices();
                    }
                }
            );
        });
    };
};



export const renderInvoiceDetail = async ({ id }) => {
    layoutView.render();

    const container = document.getElementById('page-container');
    container.innerHTML = LoadingSkeleton();

    const cachedDetail = invoiceController.getCachedInvoiceDetail(id);
    let invoice = cachedDetail.invoice;
    const usedCachedInvoice = Boolean(invoice);
    let allProducts = [];
    let liveSettings = cachedDetail.settings;
    let openConflict = null;
    let qrActivities = null;
    let loadingActivity = false;
    let approvalLink = null;
    let detailHydrationStarted = false;
    let productLoadPromise = null;

    try {
        if (!invoice) {
            invoice = await invoiceController.loadInvoice(id);
        }
    } catch (e) {
        console.error("error fetching invoice", e);
        stopInvoicePreparationProgress();
        container.innerHTML = `<div class="p-8 text-center" style="color: #ef4444; font-weight: 500;">An error occurred while loading this invoice.</div>`;
        return;
    }

    if (!invoice) {
        stopInvoicePreparationProgress();
        container.innerHTML = `<div class="p-8 text-center">Invoice not found</div>`;
        return;
    }

    if (!liveSettings && invoice.settings) {
        liveSettings = invoice.settings;
    }

    try {
        if (!invoice.secureToken) {
            invoice = await qrService.ensureInvoiceToken(invoice);
        }
        invoice.invoiceQrDataUrl = await qrService.generateQrDataUrl(invoice, 300);
    } catch (qrError) {
        console.error('Invoice QR preparation failed.', qrError);
        stopInvoicePreparationProgress();
        container.innerHTML = `<div class="p-8 text-center" style="color:#991b1b;font-weight:700;">Invoice ${escapeHtml(invoice.invoiceNumber || invoice.id)} cannot be rendered because its QR code failed: ${escapeHtml(qrError.message)}</div>`;
        return;
    }

    const invoiceRoutePath = ROUTES.INVOICE_DETAIL.replace(':id', id);
    const isCurrentInvoiceRoute = () => window.location.hash.slice(1) === invoiceRoutePath;

    var printNavigationId = getCurrentNavigationId();
    var printRecordedHere = false;

    function isCurrentPrintView() {
        return isCurrentInvoiceRoute() && isNavigationStillCurrent(printNavigationId, 'invoice-detail');
    }

    function renderBrowserPrintActions() {
        if (window.desktopApp || !printRecordedHere) return '';
        var orderId = String(invoice.orderId || '');
        // Router route parameters are read literally; do not create a second path
        // or an escaped ID that the existing order detail loader cannot resolve.
        var linkedOrder = /^[A-Za-z0-9_.~-]+$/.test(orderId) && orderId !== '.' && orderId !== '..';
        return `<div class="no-print invoice-print-next-actions" role="group" aria-label="${escapeAttribute(t('invoice_print_next_actions'))}" style="display:flex;flex-wrap:wrap;gap:8px;padding:10px 16px;align-items:center">
            <span>${escapeHtml(t('msg_invoice_printed'))}</span>
            <button type="button" id="invoice-printed-new-order" class="btn btn-primary btn-sm">${escapeHtml(t('invoice_print_new_order'))}</button>
            ${linkedOrder ? `<button type="button" id="invoice-printed-view-order" class="btn btn-secondary btn-sm">${escapeHtml(t('invoice_print_view_order'))}</button>` : ''}
        </div>`;
    }

    function bindBrowserPrintActions() {
        var newOrderButton = container.querySelector('#invoice-printed-new-order');
        var viewOrderButton = container.querySelector('#invoice-printed-view-order');
        if (newOrderButton) {
            newOrderButton.addEventListener('click', function openNewOrder() {
                if (isCurrentPrintView()) router.navigate(ROUTES.CREATE_ORDER);
            });
        }
        if (viewOrderButton) {
            var linkedOrderId = invoice.orderId;
            viewOrderButton.addEventListener('click', function openLinkedOrder() {
                if (isCurrentPrintView()) router.navigate(ROUTES.ORDER_DETAIL.replace(':id', function() { return linkedOrderId; }));
            });
        }
    }

    async function confirmBrowserPaperPrint() {
        if (!isCurrentPrintView()) return;
        try {
            var printResult = await invoiceController.markPrinted(invoice.id, invoice.orderId, { invoice: invoice });
            if (!printResult || !isCurrentPrintView()) return;
            if (printResult.invoiceStatus) invoice.status = printResult.invoiceStatus;
            invoice.isPrinted = true;
            invoice.printedAt = printResult.invoicePatch && printResult.invoicePatch.printedAt
                ? printResult.invoicePatch.printedAt
                : new Date();
            printRecordedHere = true;
            refreshBody();
            notificationService.success(t('msg_invoice_printed'));
        } catch (error) {
            if (!isCurrentPrintView()) return;
            console.error('Failed post-print routine', error);
            notificationService.error(error.message || 'Failed to mark invoice as printed.');
        }
    }

    let currentLang = 'ru';
    let currentPage = 1;
    let invoiceScale = 1.0;
    let is2UpMode = false;
    var printInProgress = false;

    const DEFAULT_ITEMS_PER_PAGE = 7;
    const getEditableItems = () => invoiceController
        .normalizeInvoiceItemsForEditing(invoice)
        .map(item => normalizeInvoiceItemReturnFields(item, invoice));
    const isDraftEditable = () => canEditInvoiceItems(invoice);
    const isInvoiceItemsEditable = () => {
        return canEditInvoiceItems(invoice);
    };
    const invoiceStatusOptions = [
        { value: 'draft', label: 'Draft' },
        { value: 'submitted', label: 'Submitted' },
        { value: 'approved', label: 'Approved' },
        { value: 'fulfilled', label: 'Fulfilled' },
        { value: 'partially_returned', label: 'Partially Returned' },
        { value: 'returned', label: 'Returned' }
    ];

    const getItemDisplayName = item => item.displayName || item.name || item.name_en || item.name_ru || item.name_kg || item.productName || 'Product';
    const safeNumber = (value, fallback = 0) => {
        const number = Number(value);
        return Number.isFinite(number) ? number : fallback;
    };

    async function ensureProductsLoaded() {
        if (allProducts.length) {
            return allProducts;
        }
        if (!productLoadPromise) {
            productLoadPromise = productService.getAllProducts().catch(error => {
                console.warn("Could not load live products for invoice editing.", error);
                return [];
            });
        }
        allProducts = (await productLoadPromise).map(product => {
            const business = tryGetProductPriceByMode(product, 'business');
            return { ...product, price: business.ok ? business.price : null };
        });
        return allProducts;
    }

    async function hydrateInvoiceDetail() {
        if (detailHydrationStarted) {
            return;
        }
        detailHydrationStarted = true;

        const hydrationTasks = [
            settingsService.getInvoiceSettings({ refresh: true })
                .then(async function hydrateBranding(settings) {
                    if (printInProgress) return;
                    var preview = resolvePrintSettings(invoice, settings);
                    liveSettings = preview;
                    if (preview.logoUrl) {
                        var local = await getPreparedLogo(preview);
                        if (!printInProgress && liveSettings === preview) preview.logoUrl = local;
                    }
                })
                .catch(error => {
                    console.warn("Could not load live invoice settings for print.", error);
                }),
            import("../services/conflictService.js")
                .then(module => module.conflictService.getOpenConflictByEntityId(invoice.id))
                .then(conflict => {
                    openConflict = conflict || null;
                })
                .catch(error => {
                    console.warn("Could not load invoice conflict state.", error);
                }),
            invoiceController.loadApprovalLink(invoice.id)
                .then(link => {
                    approvalLink = link || null;
                })
                .catch(error => {
                    console.warn("Could not load invoice approval link.", error);
                })
        ];

        if (usedCachedInvoice) {
            hydrationTasks.push(
                invoiceController.loadInvoice(id)
                    .then(freshInvoice => {
                        if (freshInvoice) {
                            invoice = Object.assign({}, invoice, freshInvoice);
                        }
                    })
                    .catch(error => {
                        console.warn("Could not refresh invoice detail after cached render.", error);
                    })
            );
        }

        if (!/^1\d{5}$/.test(String(invoice.customerPinCode || ''))) {
            hydrationTasks.push(
                customerService.getCustomerByName(invoice.customerName)
                    .then(customer => {
                        if (customer && customer.pinCode) {
                            invoice.customerPinCode = customer.pinCode;
                        }
                    })
                    .catch(error => {
                        console.warn("Could not load customer PIN for invoice QR.", error);
                    })
            );
        }

        await Promise.allSettled(hydrationTasks);

        if (invoice.returnRequested && invoice.orderId) {
            await import("../services/returnsService.js")
                .then(module => module.returnsService.syncInvoiceReturnToOrder(invoice))
                .catch(error => console.warn('Return mirror sync skipped while loading invoice.', error));
        }

        if (offlineStatusService.isOnline()) {
            invoice = await qrService.ensureInvoiceToken(invoice).catch(error => {
                console.warn("Could not publish invoice QR snapshot while rendering print view.", error);
                return invoice;
            });
        }

        if (isCurrentInvoiceRoute()) {
            refreshBody();
        }
    }

    function getReturnQuantityFromRecordItem(item = {}) {
        if (item.returnedQuantity !== undefined) {
            return safeNumber(item.returnedQuantity, 0);
        }
        if (item.returnQuantity !== undefined) {
            return safeNumber(item.returnQuantity, 0);
        }
        return safeNumber(item.quantity, 0);
    }

    function isMatchingReturnItem(returnItem = {}, invoiceItem = {}) {
        const returnLineItemId = returnItem.lineItemId || '';
        const itemLineItemId = invoiceItem.lineItemId || '';
        const returnProductId = returnItem.productId || returnItem.id || '';
        const itemProductId = invoiceItem.productId || invoiceItem.id || '';

        return (returnLineItemId && itemLineItemId && returnLineItemId === itemLineItemId)
            || (returnProductId && itemProductId && returnProductId === itemProductId);
    }

    function sumMatchingReturnItems(returnItems = [], invoiceItem = {}) {
        return (Array.isArray(returnItems) ? returnItems : []).reduce((sum, returnItem) => {
            if (!isMatchingReturnItem(returnItem, invoiceItem)) {
                return sum;
            }
            return sum + getReturnQuantityFromRecordItem(returnItem);
        }, 0);
    }

    function getInvoiceRecordedReturnQuantity(sourceInvoice = {}, invoiceItem = {}) {
        const returnItemsTotal = sumMatchingReturnItems(sourceInvoice.returnItems || [], invoiceItem);
        const returnRecordTotal = (Array.isArray(sourceInvoice.returns) ? sourceInvoice.returns : []).reduce((sum, returnRecord) => {
            return sum + sumMatchingReturnItems(returnRecord.items || returnRecord.returnItems || [], invoiceItem);
        }, 0);
        const courierReturnTotal = (Array.isArray(sourceInvoice.courierReturns) ? sourceInvoice.courierReturns : []).reduce((sum, returnRecord) => {
            return sum + sumMatchingReturnItems(returnRecord.items || returnRecord.returnItems || [], invoiceItem);
        }, 0);

        return Math.max(returnItemsTotal, returnRecordTotal, courierReturnTotal);
    }

    function getItemReturnedQuantity(item = {}, sourceInvoice = null) {
        const directReturnedQuantity = Math.max(
            safeNumber(item.returnedQuantity, 0),
            safeNumber(item.returnQuantity, 0)
        );
        const recordedReturnedQuantity = sourceInvoice ? getInvoiceRecordedReturnQuantity(sourceInvoice, item) : 0;
        return Math.max(0, directReturnedQuantity, recordedReturnedQuantity);
    }

    function getItemOriginalQuantity(item = {}) {
        return safeNumber(item.quantity !== undefined ? item.quantity : item.adjustedQuantity, 0);
    }

    function getItemRemainingQuantity(item = {}, sourceInvoice = null) {
        return Math.max(0, getItemOriginalQuantity(item) - getItemReturnedQuantity(item, sourceInvoice));
    }

    function getItemOriginalTotal(item = {}) {
        if (item.total !== undefined) {
            return safeNumber(item.total, 0);
        }
        return safeNumber(item.price, 0) * getItemOriginalQuantity(item);
    }

    function getItemAdjustedTotal(item = {}, sourceInvoice = null) {
        if (!sourceInvoice && item.adjustedTotal !== undefined) {
            return safeNumber(item.adjustedTotal, 0);
        }
        return safeNumber(item.price, 0) * getItemRemainingQuantity(item, sourceInvoice);
    }

    function normalizeInvoiceItemReturnFields(item = {}, sourceInvoice = null) {
        const returnedQuantity = getItemReturnedQuantity(item, sourceInvoice);
        const remainingQuantity = getItemRemainingQuantity(item, sourceInvoice);
        return Object.assign({}, item, {
            returnedQuantity,
            remainingQuantity,
            adjustedTotal: getItemAdjustedTotal(item, sourceInvoice)
        });
    }

    function hasInvoiceReturns(sourceInvoice = {}) {
        const summaryQuantity = safeNumber(sourceInvoice.returnSummary?.totalReturnedQuantity, 0);
        const hasReturnRecords = Array.isArray(sourceInvoice.returns) && sourceInvoice.returns.length > 0;
        const hasReturnedItems = (sourceInvoice.items || []).some(item => getItemReturnedQuantity(item, sourceInvoice) > 0);
        return summaryQuantity > 0 || hasReturnRecords || hasReturnedItems;
    }

    function calculateInvoiceReturnSummary(sourceInvoice = {}) {
        const items = (sourceInvoice.items || []).map(item => normalizeInvoiceItemReturnFields(item, sourceInvoice));
        const itemReturnedAmount = items.reduce((sum, item) => sum + (safeNumber(item.price, 0) * getItemReturnedQuantity(item)), 0);
        const summary = sourceInvoice.returnSummary || {};
        const totalReturnedQuantity = safeNumber(summary.totalReturnedQuantity, items.reduce((sum, item) => sum + getItemReturnedQuantity(item), 0));
        const totalReturnedAmount = safeNumber(summary.totalReturnedAmount, itemReturnedAmount);
        const originalTotalAmount = safeNumber(summary.originalTotalAmount, safeNumber(sourceInvoice.totalAmount, items.reduce((sum, item) => sum + getItemOriginalTotal(item), 0)));
        const adjustedTotalAmount = Math.max(0, originalTotalAmount - totalReturnedAmount);

        return {
            totalReturnedQuantity,
            totalReturnedAmount,
            originalTotalAmount,
            adjustedTotalAmount
        };
    }

    function renderInvoiceReturnBadge(item, lang) {
        const returnedQuantity = getItemReturnedQuantity(item);
        if (returnedQuantity <= 0) {
            return '';
        }

        const label = lang === 'en' ? 'RETURNED' : 'ВОЗВРАТ';
        const unit = lang === 'en' ? 'pcs' : 'шт';
        return `<div class="invoice-return-badge" style="display: inline-block; margin-top: 3px; padding: 2px 6px; border-radius: 4px; background: #fee2e2; color: #991b1b; font-size: 8px; font-weight: 900; letter-spacing: 0.04em;">${label}: ${returnedQuantity} ${unit}</div>`;
    }

    function renderInvoiceTotalsWithReturns(sourceInvoice, lang) {
        const summary = calculateInvoiceReturnSummary(sourceInvoice);
        const labels = lang === 'en'
            ? { adjusted: 'Total after return', original: 'Original total', returned: 'Total returned' }
            : { adjusted: 'Итого после возврата', original: 'Общая сумма до возврата', returned: 'Всего возвращено' };

        return `
            <div class="invoice-return-summary" style="width: 320px;">
                <div style="display: flex; justify-content: space-between; padding: 6px 12px; border-bottom: 1px solid #e2e8e0;">
                    <span class="invoice-total-original" style="color: #7f1d1d; font-size: 11px; font-weight: 700;">${labels.original}</span>
                    <span style="color: #7f1d1d; font-size: 11px; text-decoration: line-through;">${formatCurrency(summary.originalTotalAmount)}</span>
                </div>
                <div style="display: flex; justify-content: space-between; padding: 6px 12px; border-bottom: 1px solid #fee2e2;">
                    <span class="invoice-total-returned" style="color: #991b1b; font-size: 11px; font-weight: 800;">${labels.returned}</span>
                    <span style="color: #991b1b; font-size: 11px; font-weight: 900;">-${formatCurrency(summary.totalReturnedAmount)}</span>
                </div>
                <div class="invoice-total-adjusted" style="margin-top: 10px; background: #2e4a23; color: #fff; padding: 12px; border-radius: 4px; display: flex; justify-content: space-between; align-items: baseline;">
                    <span style="font-size: 10px; font-weight: 800; text-transform: uppercase;">${labels.adjusted}</span>
                    <span style="font-size: 20px; font-weight: 900;">${formatCurrency(summary.adjustedTotalAmount)}</span>
                </div>
            </div>
        `;
    }

    function renderInvoiceReturnDetails(sourceInvoice, lang) {
        const returns = Array.isArray(sourceInvoice.returns) ? sourceInvoice.returns : [];
        if (!returns.length) {
            return '';
        }

        const title = lang === 'en' ? 'Return details' : 'Детали возврата';
        const returnedByLabel = lang === 'en' ? 'Processed by' : 'Обработал';
        const amountLabel = lang === 'en' ? 'Returned amount' : 'Сумма возврата';
        const reasonLabel = lang === 'en' ? 'Reason' : 'Причина';
        const noteLabel = lang === 'en' ? 'Note' : 'Примечание';

        return `
            <div class="invoice-return-details" style="border: 1px solid #fecaca; background: #fff7f7; border-radius: 8px; padding: 10px 12px; margin-bottom: 18px; page-break-inside: avoid;">
                <div style="font-size: 10px; font-weight: 900; color: #991b1b; text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 8px;">${title}</div>
                <div style="display: grid; gap: 6px;">
                    ${returns.map(returnRecord => `
                        <div style="display: grid; grid-template-columns: 95px 1fr auto; gap: 8px; align-items: start; font-size: 10px; color: #7f1d1d; border-top: 1px solid #fee2e2; padding-top: 6px;">
                            <span style="font-weight: 800;">${escapeHtml(toDisplayDate(returnRecord.createdAt))}</span>
                            <span>
                                ${returnRecord.createdBy ? `<strong>${returnedByLabel}:</strong> ${escapeHtml(returnRecord.createdBy)}<br>` : ''}
                                ${returnRecord.reason ? `<strong>${reasonLabel}:</strong> ${escapeHtml(returnRecord.reason)}<br>` : ''}
                                ${returnRecord.note ? `<strong>${noteLabel}:</strong> ${escapeHtml(returnRecord.note)}` : ''}
                            </span>
                            <span style="font-weight: 900;">${amountLabel}: ${formatCurrency(returnRecord.totalReturnedAmount || 0)}</span>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
    }

    function renderInvoiceStatusControl() {
        const currentStatus = getCanonicalInvoiceStatus(invoice.status || 'draft');
        const returnState = getReturnState(invoice);
        const options = invoiceStatusOptions;
        const selectedStatus = returnState === 'partial'
            ? 'partially_returned'
            : (returnState === 'full' ? 'returned' : currentStatus);
        const disabledAttribute = isInvoiceReadOnly(invoice) ? 'disabled' : '';

        return `
            <div style="display: flex; align-items: center; gap: 8px; border-left: 1px solid var(--color-gray-200); padding-left: 15px;">
                <span style="font-size: 12px; font-weight: 600;">Status:</span>
                <select id="invoice-status-selector" class="input" ${disabledAttribute} style="height: 32px; padding: 2px 8px; font-size: 12px; width: 170px;">
                    ${options.map(option => `
                        <option value="${option.value}" ${selectedStatus === option.value ? 'selected' : ''}>${option.label}</option>
                    `).join('')}
                </select>
            </div>
        `;
    }

    function renderInvoiceLifecycle() {
        const currentStatus = getCanonicalInvoiceStatus(invoice.status || 'draft');
        const returnState = getReturnState(invoice);
        const hasApprovalResponse = approvalLink && ['accepted', 'modified'].includes(approvalLink.status);
        const isPrinted = Boolean(invoice.isPrinted || invoice.printedAt || invoice.printed === true);
        const isReturned = returnState === 'partial' || returnState === 'full' || ['returned', 'partially_returned', 'fully_returned'].includes(currentStatus);
        const isFulfilled = ['fulfilled', 'fullfilled'].includes(currentStatus) || isReturned;
        const isApproved = ['approved', 'fulfilled', 'fullfilled', 'returned', 'partially_returned', 'fully_returned'].includes(currentStatus) || hasApprovalResponse;
        const isSubmitted = currentStatus !== 'draft' || Boolean(approvalLink);

        const steps = [
            { key: 'draft', label: 'Draft', hint: 'Invoice created', done: true },
            { key: 'submitted', label: 'Submitted', hint: approvalLink ? 'Review link ready' : 'Ready to send', done: isSubmitted },
            { key: 'approved', label: 'Approved', hint: hasApprovalResponse ? 'Customer responded' : 'Awaiting approval', done: isApproved },
            { key: 'printed', label: 'Printed', hint: isPrinted ? 'Copy printed' : 'Print when ready', done: isPrinted },
            { key: 'fulfilled', label: 'Fulfilled', hint: isFulfilled ? 'Delivery complete' : 'Waiting delivery', done: isFulfilled },
            { key: 'closed', label: 'Closed', hint: isReturned ? 'Return recorded' : 'Paid or archived', done: isReturned || currentStatus === 'paid' }
        ];

        const firstOpenIndex = steps.findIndex(step => !step.done);
        const currentIndex = firstOpenIndex === -1 ? steps.length - 1 : firstOpenIndex;
        const nextAction = firstOpenIndex === -1
            ? 'Invoice is ready for cleanup or archive.'
            : steps[firstOpenIndex].hint;

        return `
            <section class="invoice-lifecycle no-print">
                <div style="display: flex; justify-content: space-between; gap: 12px; align-items: center; flex-wrap: wrap;">
                    <div>
                        <div style="font-size: 12px; font-weight: 900; color: var(--color-gray-900);">Invoice Lifecycle</div>
                        <div style="font-size: 11px; color: var(--color-gray-500); margin-top: 2px;">Next: ${escapeHtml(nextAction)}</div>
                    </div>
                    <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
                        ${approvalLink ? `<span style="font-size: 11px; font-weight: 900; color: var(--color-primary-700); background: var(--color-primary-50); border: 1px solid var(--color-primary-100); border-radius: 999px; padding: 5px 9px;">Approval: ${escapeHtml(invoiceController.getApprovalDisplayStatus(approvalLink))}</span>` : ''}
                        ${isReturned ? `<span style="font-size: 11px; font-weight: 900; color: #991b1b; background: #fee2e2; border-radius: 999px; padding: 5px 9px;">Return active</span>` : ''}
                    </div>
                </div>
                <div class="invoice-lifecycle-track">
                    ${steps.map((step, index) => `
                        <div class="invoice-lifecycle-step ${step.done ? 'done' : ''} ${index === currentIndex ? 'current' : ''}">
                            <span class="invoice-lifecycle-label">${step.done ? '✓ ' : ''}${escapeHtml(step.label)}</span>
                            <span class="invoice-lifecycle-hint">${escapeHtml(step.hint)}</span>
                        </div>
                    `).join('')}
                </div>
            </section>
        `;
    }

    function renderDraftItemEditor() {
        return '';
    }

    function renderProductSelectorContent(products) {
        return `
            <div style="display: grid; gap: 12px;">
                <input id="draft-product-search" class="input" type="search" placeholder="Search products..." style="height: 38px;">
                <div id="draft-product-list" style="display: grid; gap: 8px; max-height: 56vh; overflow: auto;">
                    ${renderProductOptions(products)}
                </div>
                ${products.length ? '' : '<div style="padding: 18px; color: var(--color-gray-500); font-size: 13px; background: var(--color-gray-50); border-radius: 8px;">No products available.</div>'}
            </div>
        `;
    }

    function renderProductOptions(products) {
        if (!products.length) {
            return '<div style="padding: 18px; color: var(--color-gray-500); font-size: 13px; background: var(--color-gray-50); border-radius: 8px;">No products found.</div>';
        }

        return products.map(product => `
            <button type="button" class="draft-product-option" data-product-id="${escapeAttribute(product.id)}" style="border: 1px solid var(--color-gray-200); background: white; border-radius: 8px; padding: 10px; text-align: left; cursor: pointer; display: grid; grid-template-columns: 1fr auto; gap: 12px; align-items: center;">
                <span>
                    <strong style="display: block; font-size: 13px; color: var(--color-gray-900);">${escapeHtml(product.displayName || product.name || 'Product')}</strong>
                    <small style="color: var(--color-gray-500);">${escapeHtml(product.name_ru || product.name_en || '')}</small>
                </span>
                <span style="font-weight: 900; color: var(--color-primary-700);">${product.price == null ? 'Business price required' : formatCurrency(product.price)}</span>
            </button>
        `).join('');
    }

    function recalculateInvoiceDraftTotals(invoiceDraft) {
        return invoiceController.recalculateInvoiceTotals(Object.assign({}, invoice, invoiceDraft));
    }

    function addProductToInvoiceDraft(invoiceDraft, product, quantity = 1) {
        if (product.price == null) {
            notificationService.error('Set a Business Price before adding this product.');
            return invoiceDraft;
        }
        const addQuantity = safeNumber(quantity, 1);
        if (addQuantity <= 0) {
            return invoiceDraft;
        }

        const productId = product.id || product.productId || '';
        const items = (invoiceDraft.items || []).map(item => Object.assign({}, item));
        const existingIndex = items.findIndex(item => item.productId && item.productId === productId);

        if (existingIndex >= 0) {
            const currentQuantity = safeNumber(items[existingIndex].quantity, 0);
            const nextQuantity = currentQuantity + addQuantity;
            items[existingIndex] = Object.assign({}, items[existingIndex], {
                quantity: nextQuantity,
                adjustedQuantity: nextQuantity,
                total: safeNumber(items[existingIndex].price, 0) * nextQuantity
            });
        } else {
            items.push(invoiceController.buildInvoiceItemFromProduct(product, addQuantity));
        }

        return recalculateInvoiceDraftTotals(Object.assign({}, invoiceDraft, { items }));
    }

    function removeProductFromInvoiceDraft(invoiceDraft, lineItemId) {
        const items = (invoiceDraft.items || []).filter(item => item.lineItemId !== lineItemId);
        return recalculateInvoiceDraftTotals(Object.assign({}, invoiceDraft, { items }));
    }

    function updateInvoiceDraftItemQuantity(invoiceDraft, lineItemId, quantity) {
        const nextQuantity = safeNumber(quantity, 0);
        const items = (invoiceDraft.items || []).map(item => {
            if (item.lineItemId !== lineItemId) {
                return item;
            }
            return Object.assign({}, item, {
                quantity: nextQuantity,
                adjustedQuantity: nextQuantity,
                total: safeNumber(item.price, 0) * nextQuantity
            });
        });
        return recalculateInvoiceDraftTotals(Object.assign({}, invoiceDraft, { items }));
    }

    function validateInvoiceItemDraft(invoiceDraft) {
        const items = invoiceDraft.items || [];
        if (!items.length) {
            return 'Invoice must have at least one item.';
        }
        for (const item of items) {
            const quantity = safeNumber(item.quantity, 0);
            const returnedQuantity = getItemReturnedQuantity(item);
            if (quantity <= 0) {
                return 'Quantity must be a positive number.';
            }
            if (quantity < returnedQuantity) {
                return 'Quantity cannot be less than the returned quantity.';
            }
        }
        return '';
    }

    function renderEditInvoiceItemsModal(invoiceDraft, productSearchTerm = '') {
        const items = invoiceDraft.items || [];
        const term = productSearchTerm.trim().toLowerCase();
        const filteredProducts = allProducts.filter(product => {
            if (!term) return true;
            return [product.displayName, product.name, product.name_en, product.name_ru, product.name_kg]
                .some(value => String(value || '').toLowerCase().includes(term));
        });
        const productOptions = filteredProducts.map(product => `
            <option value="${escapeAttribute(product.id)}">${escapeHtml(product.displayName || product.name || 'Product')} - ${escapeHtml(product.price == null ? 'Business price required' : formatCurrency(product.price))}</option>
        `).join('');

        return `
            <div class="edit-invoice-items-modal no-print" style="display: grid; gap: 16px;">
                <div style="display: grid; grid-template-columns: minmax(220px, 1fr) minmax(220px, 1.4fr) 90px auto; gap: 10px; align-items: end; padding: 12px; background: var(--color-gray-50); border: 1px solid var(--color-gray-200); border-radius: 8px;">
                    <label style="display: grid; gap: 6px;">
                        <span style="font-size: 12px; font-weight: 900; color: var(--color-gray-600);">Search products</span>
                        <input id="edit-product-search" class="input" type="search" value="${escapeAttribute(productSearchTerm)}" placeholder="Search products..." style="height: 36px;">
                    </label>
                    <label style="display: grid; gap: 6px;">
                        <span style="font-size: 12px; font-weight: 900; color: var(--color-gray-600);">Product</span>
                        <select id="edit-product-select" class="input" style="height: 36px;" ${filteredProducts.length ? '' : 'disabled'}>
                            ${productOptions || '<option value="">No products found</option>'}
                        </select>
                    </label>
                    <label style="display: grid; gap: 6px;">
                        <span style="font-size: 12px; font-weight: 900; color: var(--color-gray-600);">Qty</span>
                        <input id="edit-product-quantity" class="input" type="number" min="1" step="1" value="1" style="height: 36px; text-align: center;">
                    </label>
                    <button type="button" id="btn-edit-add-product" class="btn btn-primary btn-sm" style="height: 36px;">Add Product</button>
                </div>

                <div style="overflow-x: auto; border: 1px solid var(--color-gray-200); border-radius: 8px;">
                    <table style="width: 100%; border-collapse: collapse; font-size: 13px;">
                        <thead style="background: var(--color-gray-50); border-bottom: 1px solid var(--color-gray-200);">
                            <tr>
                                <th style="text-align: left; padding: 10px;">Product</th>
                                <th style="text-align: right; padding: 10px; width: 120px;">Unit price</th>
                                <th style="text-align: center; padding: 10px; width: 130px;">Quantity</th>
                                <th style="text-align: right; padding: 10px; width: 130px;">Line total</th>
                                <th style="text-align: right; padding: 10px; width: 90px;"></th>
                            </tr>
                        </thead>
                        <tbody>
                            ${items.length ? items.map(item => {
                                const returnedQuantity = getItemReturnedQuantity(item);
                                const minQuantity = Math.max(1, returnedQuantity);
                                return `
                                    <tr style="border-bottom: 1px solid var(--color-gray-100);">
                                        <td style="padding: 10px;">
                                            <div style="font-weight: 800; color: var(--color-gray-900);">${escapeHtml(getItemDisplayName(item))}</div>
                                            ${item.weight ? `<div style="font-size: 11px; color: var(--color-gray-500); margin-top: 2px;">${escapeHtml(item.weight)}</div>` : ''}
                                            ${returnedQuantity > 0 ? `<div style="font-size: 11px; color: #991b1b; margin-top: 2px; font-weight: 800;">Returned: ${returnedQuantity}</div>` : ''}
                                        </td>
                                        <td style="padding: 10px; text-align: right;">${formatCurrency(item.price || 0)}</td>
                                        <td style="padding: 10px; text-align: center;">
                                            <input class="edit-item-qty input" type="number" min="${minQuantity}" step="1" value="${safeNumber(item.quantity, 1)}" data-line-item-id="${escapeAttribute(item.lineItemId)}" style="width: 88px; height: 32px; text-align: center;">
                                        </td>
                                        <td style="padding: 10px; text-align: right; font-weight: 900;">${formatCurrency(item.total || 0)}</td>
                                        <td style="padding: 10px; text-align: right;">
                                            <button type="button" class="btn btn-secondary btn-sm edit-remove-item" data-line-item-id="${escapeAttribute(item.lineItemId)}">Remove</button>
                                        </td>
                                    </tr>
                                `;
                            }).join('') : `
                                <tr>
                                    <td colspan="5" style="padding: 18px; text-align: center; color: var(--color-gray-500);">No products on this invoice.</td>
                                </tr>
                            `}
                        </tbody>
                    </table>
                </div>

                <div id="edit-invoice-validation" style="min-height: 18px; font-size: 12px; font-weight: 800; color: #991b1b;">${escapeHtml(validateInvoiceItemDraft(invoiceDraft))}</div>

                <div style="display: grid; justify-content: end; gap: 8px;">
                    <div style="display: grid; grid-template-columns: 150px 140px; gap: 10px; font-size: 13px;">
                        <span style="text-align: right; color: var(--color-gray-500); font-weight: 800;">Subtotal</span>
                        <strong style="text-align: right;">${formatCurrency(invoiceDraft.subtotal || 0)}</strong>
                        ${(invoiceDraft.taxRate || invoiceDraft.taxAmount) ? `
                            <span style="text-align: right; color: var(--color-gray-500); font-weight: 800;">Tax</span>
                            <strong style="text-align: right;">${formatCurrency(invoiceDraft.taxAmount || 0)}</strong>
                        ` : ''}
                        ${(invoiceDraft.discountAmount || 0) ? `
                            <span style="text-align: right; color: var(--color-gray-500); font-weight: 800;">Discount</span>
                            <strong style="text-align: right;">-${formatCurrency(invoiceDraft.discountAmount || 0)}</strong>
                        ` : ''}
                        ${(invoiceDraft.returnSummary?.totalReturnedAmount || 0) ? `
                            <span style="text-align: right; color: #991b1b; font-weight: 800;">Returned</span>
                            <strong style="text-align: right; color: #991b1b;">-${formatCurrency(invoiceDraft.returnSummary.totalReturnedAmount || 0)}</strong>
                            <span style="text-align: right; color: #991b1b; font-weight: 800;">After returns</span>
                            <strong style="text-align: right; color: #991b1b;">${formatCurrency(invoiceDraft.returnSummary.adjustedTotalAmount || 0)}</strong>
                        ` : ''}
                        <span style="text-align: right; color: var(--color-gray-900); font-weight: 900;">Total</span>
                        <strong style="text-align: right; color: var(--color-primary-700);">${formatCurrency(invoiceDraft.totalAmount || 0)}</strong>
                    </div>
                </div>
            </div>
        `;
    }

    async function openEditInvoiceItemsModal() {
        var foregroundLoading = startOvenLoading('Updating invoice');
        try {
            if (!isInvoiceItemsEditable()) {
                const { notificationService } = await import("../core/notificationService.js");
                notificationService.error(getInvoiceWorkflowLockMessage(invoice));
                return;
            }

            await ensureProductsLoaded();

            const { Modal } = await import("../components/modal.js");
            let productSearchTerm = '';
            let invoiceDraft = recalculateInvoiceDraftTotals({
                items: getEditableItems().map(item => Object.assign({}, item))
            });

            const modal = new Modal({
                title: 'Edit Invoice Items',
                size: 'xlarge',
                confirmText: 'Save',
                content: renderEditInvoiceItemsModal(invoiceDraft, productSearchTerm),
                onConfirm: withOvenLoading(async () => {
                    const { notificationService } = await import("../core/notificationService.js");
                    const validationMessage = validateInvoiceItemDraft(invoiceDraft);
                    if (validationMessage) {
                        notificationService.error(validationMessage);
                        return false;
                    }

                    const saveButton = modal.modalEl?.querySelector('.confirm-btn');
                    const originalText = saveButton?.textContent || 'Save';
                    if (saveButton) {
                        saveButton.disabled = true;
                        saveButton.textContent = 'Saving...';
                    }

                    const success = await invoiceController.saveInvoiceItems(invoice.id, invoiceDraft.items);
                    if (!success) {
                        if (saveButton) {
                            saveButton.disabled = false;
                            saveButton.textContent = originalText;
                        }
                        return false;
                    }

                    invoice = recalculateInvoiceDraftTotals({
                        items: invoiceDraft.items
                    });
                    refreshBody();
                    return true;
                }, "Updating invoice")
            });

            const refreshModal = () => {
                const body = modal.modalEl?.querySelector('.modal-body');
                if (!body) return;
                invoiceDraft = recalculateInvoiceDraftTotals({
                    items: invoiceDraft.items || []
                });
                body.innerHTML = renderEditInvoiceItemsModal(invoiceDraft, productSearchTerm);
                attachModalListeners();
            };

            const refreshProductOptions = () => {
                const search = document.getElementById('edit-product-search');
                const select = document.getElementById('edit-product-select');
                if (!search || !select) return;
                productSearchTerm = search.value || '';
                const term = productSearchTerm.trim().toLowerCase();
                const filteredProducts = allProducts.filter(product => {
                    if (!term) return true;
                    return [product.displayName, product.name, product.name_en, product.name_ru, product.name_kg]
                        .some(value => String(value || '').toLowerCase().includes(term));
                });
                select.disabled = filteredProducts.length === 0;
                select.innerHTML = filteredProducts.length
                    ? filteredProducts.map(product => `<option value="${escapeAttribute(product.id)}">${escapeHtml(product.displayName || product.name || 'Product')} - ${escapeHtml(product.price == null ? 'Business price required' : formatCurrency(product.price))}</option>`).join('')
                    : '<option value="">No products found</option>';
            };

            const attachModalListeners = () => {
                document.getElementById('edit-product-search')?.addEventListener('input', refreshProductOptions);

                document.getElementById('btn-edit-add-product')?.addEventListener('click', withOvenLoading(async () => {
                    const { notificationService } = await import("../core/notificationService.js");
                    const select = document.getElementById('edit-product-select');
                    const quantityInput = document.getElementById('edit-product-quantity');
                    const product = allProducts.find(entry => entry.id === select?.value);
                    const quantity = safeNumber(quantityInput?.value, 1);
                    if (!product) {
                        notificationService.error('Select a product to add.');
                        return;
                    }
                    if (quantity <= 0) {
                        notificationService.error('Quantity must be a positive number.');
                        return;
                    }
                    invoiceDraft = addProductToInvoiceDraft(invoiceDraft, product, quantity);
                    refreshModal();
                }, "Updating invoice"));

                document.querySelectorAll('.edit-item-qty').forEach(input => {
                    input.addEventListener('change', withOvenLoading(async () => {
                        const { notificationService } = await import("../core/notificationService.js");
                        const item = (invoiceDraft.items || []).find(entry => entry.lineItemId === input.dataset.lineItemId);
                        const quantity = safeNumber(input.value, 0);
                        const minQuantity = Math.max(1, getItemReturnedQuantity(item));
                        if (quantity <= 0) {
                            notificationService.error('Quantity must be a positive number.');
                            input.value = String(minQuantity);
                            return;
                        }
                        if (quantity < minQuantity) {
                            notificationService.error('Quantity cannot be less than the returned quantity.');
                            input.value = String(minQuantity);
                            return;
                        }
                        invoiceDraft = updateInvoiceDraftItemQuantity(invoiceDraft, input.dataset.lineItemId, quantity);
                        refreshModal();
                    }, "Updating invoice"));
                });

                document.querySelectorAll('.edit-remove-item').forEach(button => {
                    button.addEventListener('click', withOvenLoading(async () => {
                        const { notificationService } = await import("../core/notificationService.js");
                        const item = (invoiceDraft.items || []).find(entry => entry.lineItemId === button.dataset.lineItemId);
                        if (getItemReturnedQuantity(item) > 0) {
                            notificationService.error('Returned items cannot be removed from the invoice.');
                            return;
                        }
                        if (!confirm('Remove this product from this invoice? Inventory will not be changed.')) {
                            return;
                        }
                        invoiceDraft = removeProductFromInvoiceDraft(invoiceDraft, button.dataset.lineItemId);
                        refreshModal();
                    }, "Updating invoice"));
                });
            };

            modal.open();
            attachModalListeners();

        } catch (foregroundError) {
            foregroundLoading.fail();
            throw foregroundError;
        } finally {
            foregroundLoading.finish();
        }
    }

    async function openAddProductModal() {
        var foregroundLoading = startOvenLoading('Updating invoice');
        try {
            await ensureProductsLoaded();

            const { Modal } = await import("../components/modal.js");
            const modal = new Modal({
                title: 'Add Product',
                size: 'large',
                footer: false,
                content: renderProductSelectorContent(allProducts)
            });
            modal.open();

            const search = document.getElementById('draft-product-search');
            const list = document.getElementById('draft-product-list');
            const attachProductListeners = () => {
                document.querySelectorAll('.draft-product-option').forEach(button => {
                    button.addEventListener('click', withOvenLoading(async () => {
                        const product = allProducts.find(entry => entry.id === button.dataset.productId);
                        if (!product) return;
                        const success = await invoiceController.addInvoiceItem(invoice.id, product, 1);
                        if (success) {
                            modal.close();
                            renderInvoiceDetail({ id });
                        }
                    }, "Updating invoice"));
                });
            };

            search?.addEventListener('input', () => {
                const term = search.value.trim().toLowerCase();
                const filteredProducts = allProducts.filter(product => {
                    return [product.displayName, product.name, product.name_en, product.name_ru, product.name_kg]
                        .some(value => String(value || '').toLowerCase().includes(term));
                });
                list.innerHTML = renderProductOptions(filteredProducts);
                attachProductListeners();
            });
            attachProductListeners();

        } catch (foregroundError) {
            foregroundLoading.fail();
            throw foregroundError;
        } finally {
            foregroundLoading.finish();
        }
    }

    async function openRecordReturnModal() {
        var foregroundLoading = startOvenLoading('Updating invoice');
        try {
            if (!canRecordInvoiceReturn(invoice)) {
                const { notificationService } = await import("../core/notificationService.js");
                notificationService.error(getInvoiceWorkflowLockMessage(invoice));
                return;
            }

            const { Modal } = await import("../components/modal.js");
            const items = getEditableItems();
            const modal = new Modal({
                title: 'Record Returned Items',
                size: 'large',
                confirmText: 'Save Return',
                content: `
                    <div style="display: grid; gap: 12px;">
                        ${items.length ? items.map(item => {
                            const soldQuantity = Number(item.quantity) || 0;
                            const alreadyReturned = Number(item.returnedQuantity) || 0;
                            const remaining = Math.max(0, soldQuantity - alreadyReturned);
                            return `
                                <label style="display: grid; grid-template-columns: minmax(180px, 1fr) repeat(4, minmax(90px, auto)); gap: 10px; align-items: center; border: 1px solid var(--color-gray-200); border-radius: 8px; padding: 10px;">
                                    <span style="font-weight: 800;">${escapeHtml(getItemDisplayName(item))}</span>
                                    <span style="font-size: 12px; color: var(--color-gray-500);">Sold: <strong>${soldQuantity}</strong></span>
                                    <span style="font-size: 12px; color: var(--color-gray-500);">Returned: <strong>${alreadyReturned}</strong></span>
                                    <span style="font-size: 12px; color: var(--color-gray-500);">Remaining: <strong>${remaining}</strong></span>
                                    <input class="record-return-qty input" type="number" min="0" max="${remaining}" step="1" value="0" data-line-item-id="${escapeAttribute(item.lineItemId)}" data-product-id="${escapeAttribute(item.productId || '')}" style="width: 90px; height: 32px; text-align: center;">
                                </label>
                            `;
                        }).join('') : '<div style="padding: 18px; color: var(--color-gray-500); font-size: 13px; background: var(--color-gray-50); border-radius: 8px;">No returned items yet.</div>'}
                        <label style="display: grid; gap: 6px;">
                            <span style="font-size: 12px; font-weight: 900; color: var(--color-gray-600);">Note</span>
                            <textarea id="return-note-input" class="input" rows="3" style="resize: vertical;" placeholder="Optional note"></textarea>
                        </label>
                    </div>
                `,
                onConfirm: withOvenLoading(async () => {
                    const selectedItems = [...document.querySelectorAll('.record-return-qty')].map(input => ({
                        lineItemId: input.dataset.lineItemId,
                        productId: input.dataset.productId,
                        returnedQuantity: Number(input.value) || 0,
                        max: Number(input.max) || 0
                    }));
                    const invalid = selectedItems.find(item => item.returnedQuantity < 0 || item.returnedQuantity > item.max);
                    if (invalid) {
                        const { notificationService } = await import("../core/notificationService.js");
                        notificationService.error('Return quantity cannot exceed remaining returnable quantity.');
                        return false;
                    }
                    if (!selectedItems.some(item => item.returnedQuantity > 0)) {
                        const { notificationService } = await import("../core/notificationService.js");
                        notificationService.error('At least one item must have a return quantity greater than 0.');
                        return false;
                    }
                    const success = await invoiceController.recordInvoiceReturn(invoice.id, {
                        note: document.getElementById('return-note-input')?.value || '',
                        items: selectedItems
                    });
                    if (success) {
                        renderInvoiceDetail({ id });
                    }
                    return success;
                }, "Updating invoice")
            });
            modal.open();

        } catch (foregroundError) {
            foregroundLoading.fail();
            throw foregroundError;
        } finally {
            foregroundLoading.finish();
        }
    }

    const renderDocument = (lang, isCopy = false) => {
        const sharedSettings = resolvePrintSettings(invoice, liveSettings);
        return buildInvoicePrintPages({
            invoice: invoice,
            settings: sharedSettings,
            language: lang,
            currentPage: currentPage,
            scale: invoiceScale,
            showAllPages: is2UpMode,
            isCopy: isCopy
        });
    };
    const refreshBody = () => {

        let finalHtml = '';
        let realTotalPages = 1;

        if (is2UpMode) {
            // Duplicate each already-paginated page so both halves are identical.
            const originalPages = renderDocument(currentLang, false);
            realTotalPages = originalPages.length;
            if (currentPage > realTotalPages) {
                currentPage = realTotalPages;
                return refreshBody();
            }

            originalPages.forEach(function appendDuplicateSheet(page) {
                finalHtml += `
                    <div class="print-sheet">
                        <div class="sheet-half">${page}</div>
                        <div class="sheet-half">${page}</div>
                    </div>
                `;
            });
        } else {
            const renderedPages = renderDocument(currentLang);
            realTotalPages = renderedPages.length;
            if (currentPage > realTotalPages) {
                currentPage = realTotalPages;
                return refreshBody();
            }
            finalHtml = renderedPages.join('');
        }

        container.innerHTML = `
            <div class="invoice-toolbar invoice-preview-controls no-print" style="display: flex; gap: 15px; justify-content: center; padding: 15px; border-bottom: 1px solid var(--color-gray-200); background: #f7fafc; position: sticky; top: 0; z-index: 100;">
                <button id="lang-en" class="btn ${currentLang === 'en' ? 'btn-primary' : 'btn-secondary'} btn-sm">🇬🇧 EN</button>
                <button id="lang-ru" class="btn ${currentLang === 'ru' ? 'btn-primary' : 'btn-secondary'} btn-sm">🇷🇺 RU</button>

                <div style="display: flex; align-items: center; gap: 8px; border-left: 1px solid var(--color-gray-200); padding-left: 15px;">
                    <span style="font-size: 12px; font-weight: 600;">Date:</span>
                    <input type="date" id="invoice-date-picker" class="input" style="padding: 2px 8px; height: 32px; font-size: 13px; width: 140px;"
                           value="${toDateInputValue(invoice.createdAt)}" ${canEditInvoiceDate(invoice) ? '' : 'disabled'}>
                </div>

                <div style="flex: 1; display: flex; justify-content: center; align-items: center; gap: 15px;">
                    <button id="prev-page" class="btn btn-secondary btn-sm" ${currentPage === 1 ? 'disabled' : ''}>← Prev</button>
                    <span style="font-weight: 600; font-size: 14px; min-width: 80px; text-align: center;">Page ${currentPage} / ${realTotalPages}</span>
                    <button id="next-page" class="btn btn-secondary btn-sm" ${currentPage === realTotalPages ? 'disabled' : ''}>Next →</button>
                </div>

                <div style="display: flex; align-items: center; gap: 8px; border-left: 1px solid var(--color-gray-200); padding-left: 15px;">
                    <span style="font-size: 12px; font-weight: 600;">Zoom:</span>
                    <input type="range" id="zoom-slider" min="0.4" max="1.5" step="0.05" value="${invoiceScale}" style="width: 100px;">
                    <span style="font-size: 11px; width: 35px;">${Math.round(invoiceScale * 100)}%</span>
                </div>

                ${renderInvoiceStatusControl()}

                <div style="display: flex; gap: 8px; border-left: 1px solid var(--color-gray-200); padding-left: 15px;">
                    ${isInvoiceItemsEditable() ? '<button id="btn-edit-invoice-items" class="btn btn-secondary btn-sm">Edit Items</button>' : ''}
                    <button id="btn-copy-qr" class="btn btn-secondary btn-sm" ${invoice.secureToken ? '' : 'disabled'}>${invoice.secureToken ? 'QR Link' : 'QR unavailable'}</button>
                    ${canRecordInvoiceReturn(invoice) ? '<button id="btn-record-return-items" class="btn btn-secondary btn-sm">Record Return</button>' : ''}
                    ${canFulfillInvoice(invoice) ? '<button id="btn-complete-invoice" class="btn btn-primary btn-sm">Complete</button>' : ''}
                    <button id="btn-print-portrait" class="btn btn-primary btn-sm">🖨️ Portrait</button>
                    <button id="btn-print-landscape" class="btn btn-secondary btn-sm" title="2 Invoices stacked on Portrait A4">📄 2-up Portrait</button>
                </div>
            </div>
            ${renderBrowserPrintActions()}
            ${renderInvoiceLifecycle()}
            ${getInvoiceWorkflowLockMessage(invoice) ? `<div class="no-print" style="padding: 8px 16px; background: #fffbeb; color: #92400e; border-bottom: 1px solid #fde68a; font-size: 12px; font-weight: 800; text-align: center;">${escapeHtml(getInvoiceWorkflowLockMessage(invoice))}</div>` : ''}
            ${renderConflictReview(openConflict)}
            ${renderApprovalResponseBanner(approvalLink)}
            ${renderDraftItemEditor()}

            <div id="invoice-doc-container" class="invoice-print-container animate-fade-in ${is2UpMode ? 'printing-2up-portrait' : ''}" style="background: var(--color-gray-100); padding: 40px 0; overflow: auto; height: calc(100vh - 150px); display: flex; flex-direction: column; align-items: center; width: 100%;">
                <div class="print-wrapper invoice-document" style="display: flex; flex-direction: column; align-items: center; width: 100%;">
                    ${finalHtml}
                </div>
            </div>
            ${renderCustomerApprovalSection(approvalLink)}
            <div id="invoice-activity" class="no-print">${qrActivities ? renderQrActivityTimeline(qrActivities) :
                '<button type="button" class="btn btn-secondary" id="load-invoice-activity" style="display:block;margin:0 auto 28px">' +
                (loadingActivity ? 'Loading QR activity...' : 'View QR activity') + '</button>'}</div>

            <style>
                #invoice-doc-container::-webkit-scrollbar { display: none; }

                @media screen {
                    .invoice-page {
                        display: none;
                    }
                    .invoice-page.active-page {
                        display: block;
                    }

                    /* Small screen preview adjustment */
                    #invoice-doc-container.printing-2up-portrait .invoice-page {
                        font-size: 14px !important;
                        display: block !important;
                        position: absolute !important;
                        top: 0 !important;
                        left: 0 !important;
                        box-sizing: border-box !important;
                        width: 210mm !important;
                        height: 297mm !important;
                        min-height: 297mm !important;
                        max-height: 297mm !important;
                        margin: 0 !important;
                        transform-origin: 0 0 !important;
                        transform: translateX(205mm) rotate(90deg) scale(0.68) !important;
                        opacity: 1;
                        padding: 30px 40px !important;
                        overflow: hidden !important;
                    }

                    #invoice-doc-container.printing-2up-portrait .print-sheet {
                        display: block !important;
                        width: 210mm;
                        height: 297mm;
                        background: white;
                        margin: 0 auto 40px auto;
                        box-shadow: 0 10px 30px rgba(0,0,0,0.1);
                        position: relative;
                        font-size: 0;
                        box-sizing: border-box;
                    }

                    #invoice-doc-container.printing-2up-portrait .sheet-half {
                        width: 210mm;
                        height: 148.5mm;
                        position: relative;
                        border-bottom: 1px dashed #e2e8e0;
                        box-sizing: border-box;
                        overflow: hidden;
                    }
                }

                @media print {
                    @page { 
                        margin: 0; 
                        size: A4 portrait; 
                    }

                    /* Force background colors and images */
                    * { 
                        -webkit-print-color-adjust: exact !important; 
                        print-color-adjust: exact !important; 
                        color-adjust: exact !important;
                    }

                    /* Reset global layout constraints */
                    html, body { 
                        margin: 0 !important; 
                        padding: 0 !important; 
                        height: auto !important; 
                        overflow: visible !important; 
                        background: white !important;
                    }

                    #app, 
                    .main-content, 
                    .page-container,
                    #invoice-doc-container {
                        display: block !important;
                        height: auto !important;
                        width: 100% !important;
                        min-width: 0 !important;
                        overflow: visible !important;
                        position: static !important;
                        padding: 0 !important;
                        margin: 0 !important;
                        transform: none !important;
                        border: none !important;
                        box-shadow: none !important;
                    }

                    /* Hide all UI elements */
                    header, nav, #sidebar, #top-bar, .app-sidebar, .btn, .loading-screen, #toast-container, #modal-container,
                    div[style*="position: sticky"], div[style*="z-index: 100"], .period-btn, #zoom-slider, input[type="range"],
                    .invoice-toolbar, .invoice-preview-controls, .customer-approval-panel, .customer-approval-card,
                    .approval-link-panel, .qr-activity-timeline, .no-print {
                        display: none !important;
                    }

                    .invoice-preview-page,
                    .invoice-document,
                    .invoice-print-container {
                        margin: 0 !important;
                        box-shadow: none !important;
                    }

                    /* Print complete physical sheets in block flow. */
                    #invoice-doc-container > .print-wrapper {
                        display: block !important;
                    }

                    ::-webkit-scrollbar { display: none !important; }

                    /* Portrait standard page */
                    .invoice-page {
                        display: block !important;
                        visibility: visible !important;
                        opacity: 1 !important;
                        position: relative !important;
                        top: 0 !important;
                        left: 0 !important;
                        margin: 0 auto !important;
                        padding: 30px 40px !important;
                        width: 210mm !important;
                        height: 296mm !important; 
                        min-height: 296mm !important;
                        box-sizing: border-box !important;
                        page-break-after: always !important;
                        page-break-inside: avoid !important;
                        transform: none !important;
                        box-shadow: none !important;
                        background: white !important;
                    }

                    #invoice-doc-container > .print-wrapper > .invoice-page:last-of-type,
                    .invoice-page:last-child {
                        page-break-after: avoid !important;
                    }

                    /* Portrait 2-up (Sideways Stack) */
                    .print-sheet {
                        display: block !important;
                        position: relative !important;
                        width: 210mm !important;
                        height: 297mm !important;
                        break-inside: avoid !important;
                        page-break-inside: avoid !important;
                        page-break-after: always !important;
                        margin: 0 !important;
                        padding: 0 !important;
                        background: white !important;
                        font-size: 0 !important;
                        overflow: hidden !important;
                        box-sizing: border-box !important;
                    }

                    #invoice-doc-container > .print-wrapper > .print-sheet:last-of-type {
                        page-break-after: avoid !important;
                    }

                    .sheet-half {
                        /* Isolate the unrotated A4 layout from page fragmentation.
                           Otherwise later content in the lower copy can disappear. */
                        contain: strict !important;
                        width: 210mm !important;
                        height: 148.5mm !important;
                        position: relative !important;
                        margin: 0 !important;
                        padding: 0 !important;
                        display: block !important;
                        overflow: hidden !important;
                        box-sizing: border-box !important;
                        border-bottom: 1px dashed #f0f0f0 !important;
                    }

                    .print-sheet .sheet-half .invoice-page {
                        font-size: 14px !important;
                        display: block !important;
                        position: absolute !important;
                        top: 0 !important;
                        left: 0 !important;
                        box-sizing: border-box !important;
                        width: 210mm !important;
                        height: 297mm !important;
                        min-height: 297mm !important;
                        max-height: 297mm !important;
                        margin: 0 !important;
                        transform-origin: 0 0 !important;
                        transform: translateX(205mm) rotate(90deg) scale(0.68) !important;
                        padding: 30px 40px !important;
                        page-break-after: auto !important;
                        background: white !important;
                        visibility: visible !important;
                        box-shadow: none !important;
                        border: none !important;
                        overflow: hidden !important;
                    }

                    .invoice-page * {
                        overflow: visible !important;
                    }
                }
            </style>
        `;

        try {
            document.querySelectorAll('.conflict-action').forEach(function(button) {
                button.addEventListener('click', withOvenLoading(async function() {
                    const resolution = button.dataset.resolution;
                    let manualVersion = null;

                    if (resolution === 'manual') {
                        const edited = prompt('Edit the local invoice JSON before syncing:', JSON.stringify(openConflict.localVersion || {}, null, 2));
                        if (!edited) {
                            return;
                        }
                        try {
                            manualVersion = JSON.parse(edited);
                        } catch (error) {
                            alert('Manual merge JSON is invalid.');
                            return;
                        }
                    }

                    const module = await import("../services/syncService.js");
                    await module.syncService.resolveConflict(openConflict.id, resolution, manualVersion);
                    renderInvoiceDetail({ id });
                }, "Updating invoice"));
            });

            // Event Listeners
            bindBrowserPrintActions();
            document.getElementById('load-invoice-activity')?.addEventListener('click', async event => {
                if (loadingActivity) return;
                loadingActivity = true;
                event.currentTarget.disabled = true;
                event.currentTarget.textContent = 'Loading QR activity...';
                try {
                    qrActivities = await qrActivityService.getByInvoiceId(invoice.id, { throwOnError: true });
                } catch (error) {
                    console.warn('Could not load QR activity.', error);
                } finally {
                    loadingActivity = false;
                }
                if (!isCurrentPrintView()) return;
                const panel = document.getElementById('invoice-activity');
                if (panel && qrActivities) panel.innerHTML = renderQrActivityTimeline(qrActivities);
                else if (panel) {
                    const retry = panel.querySelector('button');
                    retry.disabled = false;
                    retry.textContent = 'Retry loading QR activity';
                }
            });
            document.getElementById('lang-en')?.addEventListener('click', () => { currentLang = 'en'; refreshBody(); });
            document.getElementById('lang-ru')?.addEventListener('click', () => { currentLang = 'ru'; refreshBody(); });

            document.getElementById('invoice-date-picker')?.addEventListener('change', withOvenLoading(async (e) => {
                if (!canEditInvoiceDate(invoice)) {
                    const { notificationService } = await import("../core/notificationService.js");
                    notificationService.error(getInvoiceWorkflowLockMessage(invoice));
                    e.target.value = toDateInputValue(invoice.createdAt);
                    return;
                }
                const newDate = e.target.value;
                const success = await invoiceController.updateDate(id, newDate);
                if (success) {
                    // Update local model
                    const d = new Date(newDate + 'T12:00:00');
                    invoice.createdAt = d;
                    invoice.dueDate = d;
                    refreshBody();
                }
            }, "Updating invoice"));

            document.getElementById('btn-generate-approval-link')?.addEventListener('click', withOvenLoading(async () => {
                const button = document.getElementById('btn-generate-approval-link');
                button.disabled = true;
                button.textContent = 'Generating...';
                const generatedLink = await invoiceController.generateApprovalLink(invoice.id);
                if (generatedLink) {
                    approvalLink = generatedLink;
                    refreshBody();
                } else {
                    button.disabled = false;
                    button.textContent = 'Generate Approval Link';
                }
            }, "Updating invoice"));

            document.getElementById('btn-copy-approval-link')?.addEventListener('click', withOvenLoading(async () => {
                if (!approvalLink) {
                    return;
                }
                const approvalUrl = invoiceController.buildApprovalUrl(approvalLink.token);
                if (navigator.clipboard) {
                    await navigator.clipboard.writeText(approvalUrl);
                } else {
                    prompt('Copy approval link:', approvalUrl);
                }
                const { notificationService } = await import("../core/notificationService.js");
                notificationService.success('Approval link copied.');
            }, "Updating invoice"));

            document.getElementById('prev-page')?.addEventListener('click', () => { if (currentPage > 1) { currentPage--; refreshBody(); } });
            document.getElementById('next-page')?.addEventListener('click', () => { if (currentPage < realTotalPages) { currentPage++; refreshBody(); } });

            document.getElementById('zoom-slider')?.addEventListener('input', (e) => {
                invoiceScale = parseFloat(e.target.value);
                const activePage = container.querySelector('.invoice-page.active-page');
                if (activePage) activePage.style.transform = `scale(${invoiceScale})`;
                if (e.target.nextElementSibling) {
                    e.target.nextElementSibling.textContent = `${Math.round(invoiceScale * 100)}%`;
                }
            });

            document.getElementById('btn-copy-qr')?.addEventListener('click', withOvenLoading(async () => {
                const { Modal } = await import("../components/modal.js");
                const links = [
                    { id: 'customer', label: 'Customer link', url: qrService.buildMobileUrl(invoice, 'customer') },
                    { id: 'courier', label: 'Courier link', url: qrService.buildMobileUrl(invoice, 'courier') },
                    { id: 'general', label: 'General link', url: qrService.buildMobileUrl(invoice) }
                ];
                const modal = new Modal({
                    title: 'QR Links',
                    footer: false,
                    content: `
                        <div style="display: grid; gap: 12px;">
                            ${links.map(link => `
                                <label style="display: grid; gap: 6px;">
                                    <span style="font-size: 12px; font-weight: 900; color: var(--color-gray-600);">${link.label}</span>
                                    <div style="display: grid; grid-template-columns: 1fr auto; gap: 8px;">
                                        <input class="input" readonly value="${escapeAttribute(link.url)}" style="font-size: 12px;">
                                        <button type="button" class="btn btn-secondary btn-sm qr-copy-link" data-link-id="${link.id}">Copy</button>
                                    </div>
                                </label>
                            `).join('')}
                        </div>
                    `
                });
                modal.open();
                document.querySelectorAll('.qr-copy-link').forEach(button => {
                    button.addEventListener('click', withOvenLoading(async () => {
                        const link = links.find(entry => entry.id === button.dataset.linkId);
                        if (navigator.clipboard) {
                            await navigator.clipboard.writeText(link.url);
                        } else {
                            prompt('Copy QR invoice link:', link.url);
                        }
                        const { notificationService } = await import("../core/notificationService.js");
                        notificationService.success(`${link.label} copied.`);
                    }, "Updating invoice"));
                });
            }, "Updating invoice"));

            document.getElementById('btn-edit-invoice-items')?.addEventListener('click', openEditInvoiceItemsModal);

            document.getElementById('btn-record-return-items')?.addEventListener('click', openRecordReturnModal);

            document.getElementById('btn-add-draft-product')?.addEventListener('click', openAddProductModal);

            document.querySelectorAll('.draft-item-qty').forEach(input => {
                input.addEventListener('change', withOvenLoading(async () => {
                    const item = getEditableItems().find(entry => entry.lineItemId === input.dataset.lineItemId);
                    const minQuantity = Math.max(1, getItemReturnedQuantity(item));
                    const quantity = Number(input.value);
                    if (!Number.isFinite(quantity) || quantity <= 0) {
                        const { notificationService } = await import("../core/notificationService.js");
                        notificationService.error('Quantity must be a positive number.');
                        input.value = String(minQuantity);
                        return;
                    }
                    if (quantity < minQuantity) {
                        const { notificationService } = await import("../core/notificationService.js");
                        notificationService.error('Quantity cannot be less than the returned quantity.');
                        input.value = String(minQuantity);
                        return;
                    }

                    const success = await invoiceController.updateInvoiceItemQuantity(invoice.id, input.dataset.lineItemId, quantity);
                    if (success) {
                        renderInvoiceDetail({ id });
                    }
                }, "Updating invoice"));
            });

            document.querySelectorAll('.draft-remove-item').forEach(button => {
                button.addEventListener('click', withOvenLoading(async () => {
                    const item = getEditableItems().find(entry => entry.lineItemId === button.dataset.lineItemId);
                    if (getItemReturnedQuantity(item) > 0) {
                        const { notificationService } = await import("../core/notificationService.js");
                        notificationService.error('Returned items cannot be removed from the invoice.');
                        return;
                    }
                    if (!confirm('Remove this product from the draft invoice? The product catalog will not be changed.')) {
                        return;
                    }
                    const success = await invoiceController.removeInvoiceItem(invoice.id, button.dataset.lineItemId);
                    if (success) {
                        renderInvoiceDetail({ id });
                    }
                }, "Updating invoice"));
            });

            document.getElementById('invoice-status-selector')?.addEventListener('change', withOvenLoading(async event => {
                const nextStatus = event.target.value;
                const previousStatus = getCanonicalInvoiceStatus(invoice.status || 'draft');
                const previousDisplayStatus = getReturnState(invoice) === 'partial'
                    ? 'partially_returned'
                    : (getReturnState(invoice) === 'full' ? 'returned' : previousStatus);
                if (nextStatus === previousDisplayStatus) {
                    return;
                }

                if (nextStatus === 'returned' || nextStatus === 'partially_returned') {
                    const returnState = getReturnState(invoice);
                    if ((nextStatus === 'returned' && returnState !== 'full')
                        || (nextStatus === 'partially_returned' && returnState !== 'partial')) {
                        event.target.value = previousDisplayStatus;
                        await openRecordReturnModal();
                        return;
                    }
                }

                if (nextStatus === 'returned' && getReturnState(invoice) !== 'full') {
                    event.target.value = previousDisplayStatus;
                    await openRecordReturnModal();
                    return;
                }

                if (confirm(`Change invoice status to ${getDisplayStatus(nextStatus)}?`)) {
                    const success = await invoiceController.updateStatus(invoice.id, nextStatus);
                    if (success) {
                        renderInvoiceDetail({ id });
                    }
                    return;
                }

                event.target.value = previousDisplayStatus;
            }, "Updating invoice"));

            document.getElementById('btn-complete-invoice')?.addEventListener('click', withOvenLoading(async () => {
                if (!canFulfillInvoice(invoice)) {
                    const { notificationService } = await import("../core/notificationService.js");
                    notificationService.error('Only approved invoices can be fulfilled.');
                    return;
                }
                if (!getEditableItems().length) {
                    const { notificationService } = await import("../core/notificationService.js");
                    notificationService.error('Invoice must have at least one item.');
                    return;
                }
                const { returnsService } = await import("../services/returnsService.js");
                const { notificationService } = await import("../core/notificationService.js");
                await returnsService.markCompleted(invoice.id);
                notificationService.success('Invoice fulfilled.');
                renderInvoiceDetail({ id });
            }, "Updating invoice"));

            const handlePrintSuccess = async () => {
                // Slight delay so the UI can settle back to normal before the modal pops
                setTimeout(async function askForPaperConfirmation() {
                    if (!isCurrentPrintView()) return;
                    const { Modal } = await import("../components/modal.js");
                    if (!isCurrentPrintView()) return;
                    const modal = new Modal({
                        title: t('modal_print_title'),
                        content: `<p style="font-size: 14px; margin-bottom: 20px; color: var(--color-gray-700);">${t('modal_print_body')}</p>`,
                        confirmText: t('btn_mark_printed'),
                        cancelText: t('btn_skip'),
                        type: 'primary',
                        onConfirm: withOvenLoading(confirmBrowserPaperPrint, 'Updating invoice')
                    });
                    modal.open();
                }, 500);
            };

            const printWithAfterprint = async (afterPrint) => {
                if (printInProgress) return;
                var paper = liveSettings && (liveSettings.printPaperSize || liveSettings.paperSize);
                var otherPaper = ['letter', 'legal', 'a3', 'a5'].includes(String(paper).toLowerCase());
                if (!window.desktopApp && (is2UpMode || otherPaper)) {
                    printInProgress = true;
                    var pdfPopup;
                    try {
                        // Build both rotated copies into one PDF page. Chrome's
                        // printer preview can split the two HTML halves onto
                        // separate sheets even when headless PDF checks pass.
                        pdfPopup = reserveInvoicePrintWindow();
                        var printSettings = liveSettings && liveSettings.__fromFallback !== true
                            ? Object.assign({}, invoice.settings || {}, liveSettings)
                            : Object.assign({}, invoice.settings || {});
                        await bulkInvoicePrintService.generateCombinedPdf(
                            [invoice.orderId],
                            is2UpMode ? 'two-up-portrait' : 'full',
                            { settings: printSettings, language: currentLang },
                            { previewWindow: pdfPopup, invoiceSnapshots: [invoice] }
                        );
                        // The existing confirmation still requires the user to
                        // confirm paper printing; opening a PDF changes no status.
                        afterPrint();
                    } catch (error) {
                        if (pdfPopup && !pdfPopup.closed) {
                            pdfPopup.document.body.textContent = error.message || 'Could not prepare the invoice PDF.';
                        }
                        notificationService.error(error.message || 'Could not prepare the invoice PDF.');
                    } finally {
                        printInProgress = false;
                        is2UpMode = false;
                        document.body.classList.remove('printing-2up-portrait');
                        refreshBody();
                    }
                    return;
                }
                if (window.desktopApp) {
                    printInProgress = true;
                    try {
                        var desktopPopup = reserveInvoicePrintWindow();
                        await showNativeInvoicePrint(desktopPopup, [invoice], liveSettings || {}, {
                            layout: is2UpMode ? 'two-up-portrait' : 'full',
                            onConfirmed: function desktopPaperConfirmed() {
                                window.highlightOrderId = invoice.orderId;
                                router.navigate(ROUTES.DASHBOARD);
                                notificationService.success(t('msg_invoice_printed'));
                            }
                        });
                    } catch (error) {
                        notificationService.error(error.message || 'Could not prepare Windows printing.');
                    } finally {
                        printInProgress = false;
                        is2UpMode = false;
                        document.body.classList.remove('printing-2up-portrait');
                        refreshBody();
                    }
                    return;
                }
                printInProgress = true;
                let handled = false;
                const finish = () => {
                    if (handled) return;
                    handled = true;
                    printInProgress = false;
                    window.removeEventListener('afterprint', finish);
                    afterPrint();
                };
                window.addEventListener('afterprint', finish, { once: true });
                try {
                    liveSettings = await preparePrintSettings(invoice, await settingsService.getInvoiceSettings({ forPrint: true }));
                    if (liveSettings.printWarning) notificationService.show(liveSettings.printWarning, 'info', 8000);
                    refreshBody();
                    const printableImages = Array.from(document.querySelectorAll('#invoice-doc-container img'));
                    await Promise.all(printableImages.map(function(image) {
                        if (image.alt === 'Payment QR') return waitForPaymentImage(image);
                        if (image.classList && image.classList.contains('invoice-company-logo')) return decodeLogo(image);
                        if (image.complete && image.naturalWidth > 0) {
                            return typeof image.decode === 'function' ? image.decode().catch(function() { return undefined; }) : Promise.resolve();
                        }
                        if (image.complete) {
                            return image.classList.contains('invoice-qr-image')
                                ? Promise.reject(new Error('The invoice QR code is missing or blank.'))
                                : Promise.resolve();
                        }
                        return new Promise(function(resolve, reject) {
                            image.addEventListener('load', resolve, { once: true });
                            image.addEventListener('error', function() {
                                if (image.classList.contains('invoice-qr-image')) {
                                    reject(new Error('The invoice QR code failed to load.'));
                                    return;
                                }
                                console.warn('An optional invoice image failed to load; printing without it.', image.src);
                                resolve();
                            }, { once: true });
                        });
                    }));
                    if (document.fonts && document.fonts.ready) {
                        await document.fonts.ready;
                    }
                    await new Promise(function(resolve) {
                        requestAnimationFrame(function() { requestAnimationFrame(resolve); });
                    });
                    const invoiceQr = document.querySelector('#invoice-doc-container .invoice-qr-image');
                    if (!invoiceQr || !invoiceQr.complete || invoiceQr.naturalWidth < 40) {
                        throw new Error('The invoice QR code is missing or blank.');
                    }
                    window.print();
                    // Keep both copies mounted until the browser actually finishes
                    // printing. Some browsers return while their preview is still open.
                } catch (error) {
                    printInProgress = false;
                    is2UpMode = false;
                    document.body.classList.remove('printing-2up-portrait');
                    window.removeEventListener('afterprint', finish);
                    refreshBody();
                    console.error('Could not open print dialog.', error);
                    notificationService.error(error.message || 'Could not open the print dialog. Try allowing pop-ups/printing for this site.');
                }
            };

            document.getElementById('btn-print-portrait')?.addEventListener('click', () => {
                if (printInProgress) return;
                is2UpMode = false;
                refreshBody();
                document.body.classList.remove('printing-2up-portrait');
                printWithAfterprint(handlePrintSuccess);
            });

            document.getElementById('btn-print-landscape')?.addEventListener('click', () => {
                if (printInProgress) return;
                is2UpMode = true;
                refreshBody(); // Render duplicate pages in DOM

                document.body.classList.add('printing-2up-portrait');
                printWithAfterprint(() => {
                    document.body.classList.remove('printing-2up-portrait');
                    is2UpMode = false;
                    refreshBody();
                    handlePrintSuccess();
                });
            });
        } catch (e) {
            console.error("error attaching listener in refreshBody", e);
        }
    };

    try {
        refreshBody();
        finishInvoicePreparationProgress();
        hydrateInvoiceDetail().catch(error => {
            console.warn("Invoice detail background hydration failed.", error);
        });
    } catch (err) {
        console.error("render invoice detail fail", err);
        stopInvoicePreparationProgress();
        container.innerHTML = `<div class="p-8 text-center" style="color: #ef4444; font-weight: 500;">Failed to render invoice. Some data may be missing or corrupt (possibly offline).</div>`;
    }
};

import { reserveInvoicePrintWindow, showNativeInvoicePrint } from '../services/nativeInvoicePrintService.js';
import bulkInvoicePrintService from '../services/bulkInvoicePrintService.js';
