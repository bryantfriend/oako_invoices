import { getPreparedLogo, containsSampleData } from './invoiceBranding.js';
import { db, auth } from "../core/firebase.js";
import {
    doc,
    getDoc,
    setDoc,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { readCachedRowsAsync, writeCachedRows } from "../core/firestoreRead.js";
import { offlineStatusService } from "./offlineStatusService.js";
import { normalizeDefaultOrderPriceMode } from "../core/pricing.js";
import {
    getStorage,
    ref,
    uploadBytes,
    getDownloadURL
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-storage.js";

const storage = getStorage();
const COLLECTION = 'settings';
const DOCUMENT_ID = 'invoice_config';
const SETTINGS_CACHE_KEY = `${COLLECTION}:${DOCUMENT_ID}`;
const PENDING_SETTINGS_WRITE_KEY = 'kyrgyz-organics-pending-write:settings:invoice_config';
const SETTINGS_WRITE_TIMEOUT_MS = 15000;
let invoiceSettingsCache = null;
let memoryOwner = '';

function ownerId() {
    return auth && auth.currentUser ? auth.currentUser.uid : 'anonymous';
}

export function invoiceSettingsCacheKey() {
    return SETTINGS_CACHE_KEY + ':' + ownerId();
}

function selectOwner() {
    var owner = ownerId();
    if (memoryOwner !== owner) {
        invoiceSettingsCache = null;
        memoryOwner = owner;
    }
    return owner;
}

function pendingKey() {
    return PENDING_SETTINGS_WRITE_KEY + ':' + ownerId();
}

export const DEFAULT_INVOICE_SETTINGS = {
    qrText: 'https://kyrgyz-organics.com/pay',
    paymentQrImageUrl: './Payment QR Code.png',
    defaultTaxRate: 0,
    defaultCostPercent: 0,
    defaultInvoiceDateOffsetDays: 0,
    invoiceItemsPerPage: 7,
    footerText: 'Thanks for supporting sustainable agriculture!',
    courierPin: '23456',
    approvalLinkExpirationHours: 24,
    whatsappNumber: '',
    googleSheetId: '',
    googleSheetsWebhookUrl: '',
    syncEnabled: false,
    defaultOrderPriceMode: 'retail',
    dailyOrderCategoryIds: [],
    dailyOrderProductIds: [],
    dailyOrderFilterConfigured: false
};

export function getGoogleSheetId(value = '') {
    const rawValue = String(value || '').trim();
    if (!rawValue) return '';

    const urlMatch = rawValue.match(/\/spreadsheets\/d\/([^/?#]+)/i);
    const sheetId = urlMatch ? urlMatch[1] : rawValue.split(/[?#]/)[0];

    try {
        return decodeURIComponent(sheetId).trim();
    } catch (_) {
        return sheetId.trim();
    }
}

export function buildGoogleSheetUrl(sheetId = '') {
    const normalizedId = getGoogleSheetId(sheetId);
    return normalizedId ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(normalizedId)}/edit` : '';
}

function normalizeInvoiceSettings(data = {}) {
    const invoiceItemsPerPage = Math.min(30, Math.max(1, parseInt(data.invoiceItemsPerPage, 10) || DEFAULT_INVOICE_SETTINGS.invoiceItemsPerPage));
    const approvalLinkExpirationHours = Math.min(720, Math.max(1, parseInt(data.approvalLinkExpirationHours, 10) || DEFAULT_INVOICE_SETTINGS.approvalLinkExpirationHours));
    const defaultInvoiceDateOffsetDays = Math.min(365, Math.max(-365, parseInt(data.defaultInvoiceDateOffsetDays, 10) || 0));
    const defaultCostPercent = Math.min(100, Math.max(0, Number(data.defaultCostPercent) || 0));

    return {
        ...data,
        defaultOrderPriceMode: normalizeDefaultOrderPriceMode(data.defaultOrderPriceMode),
        defaultCostPercent,
        invoiceItemsPerPage,
        defaultInvoiceDateOffsetDays,
        approvalLinkExpirationHours,
        googleSheetId: getGoogleSheetId(data.googleSheetId),
        googleSheetsWebhookUrl: String(data.googleSheetsWebhookUrl || '').trim(),
        dailyOrderCategoryIds: Array.isArray(data.dailyOrderCategoryIds) ? data.dailyOrderCategoryIds.map(String) : [],
        dailyOrderProductIds: Array.isArray(data.dailyOrderProductIds) ? data.dailyOrderProductIds.map(String) : [],
        dailyOrderFilterConfigured: data.dailyOrderFilterConfigured === true
    };
}

function getLocalStorage() {
    if (typeof window === 'undefined' || !window.localStorage) {
        return null;
    }
    return window.localStorage;
}

function readPendingSettingsWrite() {
    const localStorage = getLocalStorage();
    if (!localStorage) {
        return null;
    }

    try {
        // Preserve unsent 2.87 writes for this installation's shared invoice_config.
        const raw = localStorage.getItem(pendingKey()) || localStorage.getItem(PENDING_SETTINGS_WRITE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.warn('[settings] Could not read pending settings write.', error);
        return null;
    }
}

function writePendingSettingsWrite(data) {
    const localStorage = getLocalStorage();
    if (!localStorage) {
        return;
    }

    localStorage.setItem(pendingKey(), JSON.stringify({
        data,
        savedAt: new Date().toISOString()
    }));
}

function clearPendingSettingsWrite() {
    const localStorage = getLocalStorage();
    if (localStorage) {
        localStorage.removeItem(pendingKey());
        localStorage.removeItem(PENDING_SETTINGS_WRITE_KEY);
    }
}

function isTransientSettingsWriteError(error) {
    const code = String(error && error.code ? error.code : '').toLowerCase();
    const message = String(error && error.message ? error.message : '').toLowerCase();

    if (code === 'permission-denied' || code === 'unauthenticated') {
        return false;
    }

    return !code
        || code === 'aborted'
        || code === 'cancelled'
        || code === 'deadline-exceeded'
        || code === 'internal'
        || code === 'resource-exhausted'
        || code === 'unavailable'
        || code === 'unknown'
        || message.indexOf('timeout') !== -1
        || message.indexOf('network') !== -1
        || message.indexOf('offline') !== -1;
}

function withSettingsWriteTimeout(promise) {
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
            const error = new Error('Settings save timeout');
            error.code = 'deadline-exceeded';
            reject(error);
        }, SETTINGS_WRITE_TIMEOUT_MS);
    });

    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutId));
}

function checkSettingsWrite(data) {
    if (!data || data.__fromFallback || containsSampleData(data)) {
        throw new Error('Replace sample invoice information before saving.');
    }
}

function warmLogo(settings) {
    if (settings.logoUrl && !settings.__fromFallback) {
        getPreparedLogo(settings).catch(function unavailable() {
            console.warn('Invoice logo unavailable for offline use.');
        });
    }
}

function cacheInvoiceSettings(normalized, pendingSync = false) {
    invoiceSettingsCache = {
        ...DEFAULT_INVOICE_SETTINGS,
        ...invoiceSettingsCache,
        ...normalized,
        __fromCache: false,
        __fromFallback: false,
        __pendingSync: pendingSync
    };
    writeCachedRows(invoiceSettingsCacheKey(), [invoiceSettingsCache]);
    warmLogo(invoiceSettingsCache);
    return invoiceSettingsCache;
}

function applyPendingSettings(settings) {
    const pendingWrite = readPendingSettingsWrite();
    if (!pendingWrite || !pendingWrite.data || pendingWrite.data.__fromFallback || containsSampleData(pendingWrite.data)) {
        return settings;
    }

    invoiceSettingsCache = {
        ...settings,
        ...pendingWrite.data,
        __fromFallback: false,
        __pendingSync: true,
        __pendingSavedAt: pendingWrite.savedAt || ''
    };
    writeCachedRows(invoiceSettingsCacheKey(), [invoiceSettingsCache]);
    return invoiceSettingsCache;
}

async function writeInvoiceSettingsToServer(normalized) {
    var owner = selectOwner();
    var pending = readPendingSettingsWrite();
    checkSettingsWrite(normalized);
    const docRef = doc(db, COLLECTION, DOCUMENT_ID);
    await withSettingsWriteTimeout(setDoc(docRef, {
        ...normalized,
        updatedAt: serverTimestamp()
    }, { merge: true }));
    if (owner !== ownerId()) return;
    var latest = readPendingSettingsWrite();
    if (latest && (!pending || latest.savedAt !== pending.savedAt)) return;
    clearPendingSettingsWrite();
    return cacheInvoiceSettings(normalized, false);
}

function restoreSettings(cached) {
    var settings = applyPendingSettings({
        ...DEFAULT_INVOICE_SETTINGS, ...cached, __fromFallback: !cached, __fromCache: Boolean(cached)
    });
    if (cached) invoiceSettingsCache = settings;
    warmLogo(settings);
    return settings;
}

export const settingsService = {
    async getInvoiceSettings(options) {
        var owner = selectOwner();
        var refresh = options && options.refresh;
        if (!refresh && invoiceSettingsCache && !invoiceSettingsCache.__fromCache) {
            return applyPendingSettings(invoiceSettingsCache);
        }
        var cached = invoiceSettingsCache;
        if (cached && containsSampleData(cached)) cached = null;
        if (!cached) {
            try {
                cached = (await readCachedRowsAsync(invoiceSettingsCacheKey()))[0];
                if (!cached && !offlineStatusService.isOnline()) {
                    // Before 2.88 the public company document had a single shared cache.
                    cached = (await readCachedRowsAsync(SETTINGS_CACHE_KEY))[0];
                }
            } catch (error) {
                console.warn('Could not read cached settings.', error);
            }
        }
        if (owner !== ownerId()) throw new Error('Account changed while loading invoice settings.');
        if (cached && (cached.__fromFallback || containsSampleData(cached))) cached = null;
        if ((cached && options && (options.preferCachedDependencies || options.forPrint)) || !offlineStatusService.isOnline()) {
            return restoreSettings(cached);
        }

        let timeoutId;
        try {
            const docRef = doc(db, COLLECTION, DOCUMENT_ID);

            // Give Firestore more time before assuming settings are unavailable.
            const timeoutPromise = new Promise((_, reject) => {
                timeoutId = setTimeout(() => reject(new Error('Settings fetch timeout')), options && options.forPrint ? 4000 : 30000);
            });
            const snap = await Promise.race([getDoc(docRef), timeoutPromise]);

            if (owner !== ownerId()) throw new Error('Account changed while loading invoice settings.');
            if (snap.metadata && snap.metadata.fromCache && (cached || !snap.exists())) {
                return restoreSettings(cached);
            }
            if (!snap.exists()) {
                return restoreSettings(cached || {});
            }
            var data = snap.data();
            if (cached && cached.companyName && data.companyName === undefined && Object.keys(data).length === 0) {
                return restoreSettings(cached);
            }
            invoiceSettingsCache = applyPendingSettings({
                ...DEFAULT_INVOICE_SETTINGS, ...data, __fromFallback: false,
                __fromCache: Boolean(snap.metadata && snap.metadata.fromCache)
            });
            if (!containsSampleData(invoiceSettingsCache)) {
                writeCachedRows(invoiceSettingsCacheKey(), [invoiceSettingsCache]);
                warmLogo(invoiceSettingsCache);
            }
            this.flushPendingInvoiceSettings().catch(error => {
                console.warn('[settings] Pending settings sync failed.', error);
            });
            return invoiceSettingsCache;
        } catch (error) {
            if (owner !== ownerId()) throw error;
            console.warn('Invoice settings request failed.', error);
            return restoreSettings(cached);
        } finally {
            clearTimeout(timeoutId);
        }
    },

    async updateInvoiceSettings(data) {
        var owner = selectOwner();
        checkSettingsWrite(data);
        var previous = readPendingSettingsWrite();
        var existing = previous && previous.data;
        if (existing && existing.__fromFallback) existing = null;
        var changes = Object.assign({}, existing, data);
        checkSettingsWrite(changes);
        const normalized = normalizeInvoiceSettings(changes);
        // Uploads are patches. A stale form must never resave unrelated fields.
        Object.keys(normalized).forEach(function retainSuppliedFields(key) {
            if (!Object.hasOwn(changes, key)) delete normalized[key];
        });
        Object.keys(normalized).forEach(function removeLocalFlags(key) {
            if (key.startsWith('__')) delete normalized[key];
        });

        if (!offlineStatusService.isOnline()) {
            writePendingSettingsWrite(normalized);
            cacheInvoiceSettings(normalized, true);
            return { ok: true, pending: true };
        }

        try {
            await writeInvoiceSettingsToServer(normalized);
            return { ok: true, pending: false };
        } catch (error) {
            if (owner !== ownerId() || !isTransientSettingsWriteError(error)) {
                throw error;
            }
            writePendingSettingsWrite(normalized);
            cacheInvoiceSettings(normalized, true);
            return { ok: true, pending: true };
        }
    },

    async flushPendingInvoiceSettings() {
        const pendingWrite = readPendingSettingsWrite();
        if (!pendingWrite || !pendingWrite.data || pendingWrite.data.__fromFallback || containsSampleData(pendingWrite.data) || !offlineStatusService.isOnline()) {
            return false;
        }

        await writeInvoiceSettingsToServer(pendingWrite.data);
        return true;
    },

    async uploadLogo(file) {
        selectOwner();
        var url = await this.uploadImageAsset(file, 'brand', 'logo');
        await getPreparedLogo(Object.assign({}, invoiceSettingsCache, { logoUrl: url }), file);
        return url;
    },

    async uploadPaymentQrImage(file) {
        return this.uploadImageAsset(file, 'brand', 'payment_qr');
    },

    async uploadImageAsset(file, folder, prefix) {
        const fileExt = file.name.split('.').pop();
        const fileName = `${prefix}_${Date.now()}.${fileExt}`;
        const storageRef = ref(storage, `${folder}/${fileName}`);

        await uploadBytes(storageRef, file);
        const url = await getDownloadURL(storageRef);
        return url;
    }
};

if (typeof window !== 'undefined') {
    window.addEventListener('kyrgyz-organics-online', function() {
        settingsService.flushPendingInvoiceSettings().catch(function(error) {
            console.warn('[settings] Pending settings sync failed.', error);
        });
    });
}
