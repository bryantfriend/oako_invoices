import { db } from "../core/firebase.js";
import {
    collection, query, where, documentId
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { logCollectionError } from "../core/firestoreDiagnostics.js";
import { getDocsWithCache, readCachedRowsAsync } from "../core/firestoreRead.js";
import { offlineStatusService } from "./offlineStatusService.js";
import { tryGetProductPriceByMode } from "../core/pricing.js";
import { getCurrentProductName } from "../core/productReconciliation.js";

const COLLECTION = 'products';
const CATEGORIES_COLLECTION = 'categories';
function normalizeProducts(rows) {
    return (Array.isArray(rows) ? rows : []).map(row => {
        const data = row || {};
        const name = getCurrentProductName(data);
        const retailPrice = tryGetProductPriceByMode(data, 'retail');
        const businessPrice = tryGetProductPriceByMode(data, 'business');
        return {
            id: data.id,
            ...data,
            displayName: name,
            retailPrice: retailPrice.ok ? retailPrice.price : 0,
            businessPrice: businessPrice.ok ? businessPrice.price : null,
            price: retailPrice.ok ? retailPrice.price : 0
        };
    }).filter(product => product.archived !== true && product.active !== false);
}

function normalizeCategories(rows) {
    return (Array.isArray(rows) ? rows : []).map(row => {
        const data = row || {};
        return {
            id: data.id,
            ...data,
            name: data.name || data.name_en || 'Unknown Category'
        };
    }).filter(category => category.archived !== true && category.active !== false);
}

export const productService = {
    async getAllProducts(options) {
        if (!offlineStatusService.canAttemptCloudRead()) {
            return normalizeProducts(await readCachedRowsAsync('products:all'));
        }

        try {
            // Legacy items may have no explicit active flag.
            const q = collection(db, COLLECTION);

            const rows = await getDocsWithCache(q, {
                collectionName: COLLECTION,
                cacheKey: 'products:all',
                preferServer: Boolean(options && options.forceRefresh),
                timeoutMs: 45000,
                attempts: 2
            });

            return normalizeProducts(rows);
        } catch (error) {
            logCollectionError(COLLECTION, error);
            if (options && options.forceRefresh) throw error;
            // Fallback for UI if permission denied or other error
            return [];
        }
    },

    async getAllCategories(options) {
        if (!offlineStatusService.canAttemptCloudRead()) {
            return normalizeCategories(await readCachedRowsAsync('categories:all'));
        }

        try {
            const q = collection(db, CATEGORIES_COLLECTION);
            const rows = await getDocsWithCache(q, {
                collectionName: CATEGORIES_COLLECTION,
                cacheKey: 'categories:all',
                preferServer: Boolean(options && options.forceRefresh),
                timeoutMs: 45000,
                attempts: 2
            });
            return normalizeCategories(rows);
        } catch (error) {
            logCollectionError(CATEGORIES_COLLECTION, error);
            if (options && options.forceRefresh) throw error;
            return [];
        }
    },

    // Use the historical invoice itself for display. Only legacy lines missing
    // their snapshot need a public lookup, separate from the staff directory.
    async getMissingInvoiceProducts(items) {
        var ids = new Set();
        (items || []).forEach(function inspectItem(item) {
            if (!item || typeof item.productId !== 'string' || !item.productId || item.productId.includes('/')) return;
            var hasName = item.name || item.productName || item.displayName;
            var hasPrice = hasInvoicePrice(item.price) || hasInvoicePrice(item.unitPrice);
            var hasImageField = item.imageUrl !== undefined || item.photoUrl !== undefined;
            var hasCategoryField = item.categoryName !== undefined || item.category !== undefined || item.categoryId !== undefined;
            if (!hasName || !hasPrice || !hasImageField || !hasCategoryField) ids.add(item.productId);
        });
        var missing = Array.from(ids);
        var batches = [];
        for (var index = 0; index < missing.length; index += 30) {
            var idsQuery = query(collection(db, COLLECTION), where(documentId(), 'in', missing.slice(index, index + 30)));
            batches.push(getDocsWithCache(idsQuery, {
                collectionName: COLLECTION, transient: true, timeoutMs: 6000
            }).catch(function unavailable() { return []; }));
        }
        var products = normalizeProducts((await Promise.all(batches)).flat());
        return products.map(function publicFields(product) {
            return {
                id: product.id, displayName: product.displayName, price: product.price,
                imageUrl: product.imageUrl || product.photoUrl || '',
                categoryName: product.categoryName || product.category || product.categoryId || ''
            };
        });
    }
};

export function hasInvoicePrice(value) {
    return value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));
}
