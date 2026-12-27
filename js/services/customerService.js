import { db } from "../core/firebase.js";
import {
    collection,
    addDoc,
    getDoc,
    doc,
    updateDoc,
    query,
    where,
    limit,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { createCollectionTimeoutError, logCollectionError } from "../core/firestoreDiagnostics.js";
import { getDocsWithCache, readCachedRowsAsync, getReferenceOwner, patchCachedCustomer } from "../core/firestoreRead.js";
import { offlineStatusService } from "./offlineStatusService.js";

const COLLECTION = 'customers';

function generateCustomerPin() {
    const suffix = Math.floor(10000 + Math.random() * 90000);
    return `1${suffix}`;
}

function normalizeCustomerPin(pinCode) {
    const digits = String(pinCode || '').replace(/\D/g, '');
    if (/^1\d{5}$/.test(digits)) return digits;
    if (/^\d{6}$/.test(digits)) return `1${digits.slice(1)}`;
    return generateCustomerPin();
}

function filterActiveCustomers(rows) {
    return (Array.isArray(rows) ? rows : [])
        .filter(d => d.archived !== true)
        .sort((a, b) => (a.companyName || a.name || "").localeCompare(b.companyName || b.name || ""));
}

export const customerService = {
    generateCustomerPin,

    async getAllCustomers(options) {
        if (!offlineStatusService.canAttemptCloudRead()) {
            return filterActiveCustomers(await readCachedRowsAsync('customers:all'));
        }

        try {
            // Simplified query to avoid index requirements for now
            // We can add filtering/ordering back once index is created in Firebase
            let docs = await getDocsWithCache(collection(db, COLLECTION), {
                collectionName: COLLECTION,
                cacheKey: 'customers:all',
                preferServer: Boolean(options && options.forceRefresh),
                timeoutMs: 45000,
                attempts: 2
            });
            // Loading a list must not wait for unrelated PIN writes. An SDK write
            // can remain pending while reconnecting, hiding already-loaded rows.
            // PINs are persisted by explicit create/update actions instead.

            // Client-side filter and sort as a fallback
            return filterActiveCustomers(docs);
        } catch (error) {
            logCollectionError(COLLECTION, error);
            if ((options && options.forceRefresh) || error.code === 'permission-denied' || error.code === 'unauthenticated') throw error;
            const cachedCustomers = filterActiveCustomers(await readCachedRowsAsync('customers:all'));
            if (cachedCustomers.length) {
                console.warn('Using cached customers after live customer load failed.', error);
                return cachedCustomers;
            }
            // A failed cloud read is not an authoritative empty customer list.
            throw error;
        }
    },

    async getCustomerById(id) {
        let timeoutId;
        try {
            const docRef = doc(db, COLLECTION, id);
            const timeoutPromise = new Promise((_, reject) => {
                timeoutId = setTimeout(() => reject(createCollectionTimeoutError(COLLECTION, 30000)), 30000);
            });
            const docSnap = await Promise.race([getDoc(docRef), timeoutPromise]);
            if (!docSnap.exists()) return null;

            const customer = { ...docSnap.data(), id: docSnap.id };
            return customer;
        } catch (error) {
            console.error("Error fetching customer:", error);
            throw error;
        } finally {
            clearTimeout(timeoutId);
        }
    },

    async getCustomerByName(name) {
        const normalizedName = String(name || '').trim().toLowerCase();
        if (!normalizedName) return null;

        const customers = await this.getAllCustomers();
        return customers.find(customer => {
            const companyName = String(customer.companyName || '').trim().toLowerCase();
            const customerName = String(customer.name || '').trim().toLowerCase();
            return companyName === normalizedName || customerName === normalizedName;
        }) || null;
    },

    async getCustomerByNameCached(name) {
        const normalizedName = String(name || '').trim().toLowerCase();
        if (!normalizedName) return null;

        const customers = filterActiveCustomers(await readCachedRowsAsync('customers:all'));
        return customers.find(function(customer) {
            const companyName = String(customer.companyName || '').trim().toLowerCase();
            const customerName = String(customer.name || '').trim().toLowerCase();
            return companyName === normalizedName || customerName === normalizedName;
        }) || null;
    },

    async createCustomer(data) {
        try {
            const owner = getReferenceOwner();
            const payload = {
                ...data, // name, companyName, phone, email, address, notes
                pinCode: normalizeCustomerPin(data.pinCode),
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            };
            const docRef = await addDoc(collection(db, COLLECTION), payload);
            await patchCachedCustomer(owner, Object.assign({}, data, { id: docRef.id, pinCode: payload.pinCode }));
            return docRef.id;
        } catch (error) {
            console.error("Error creating customer:", error);
            throw error;
        }
    },

    async updateCustomer(id, data) {
        try {
            const owner = getReferenceOwner();
            const docRef = doc(db, COLLECTION, id);
            const patch = Object.assign({}, data);
            if (patch.pinCode !== undefined) patch.pinCode = normalizeCustomerPin(patch.pinCode);
            await updateDoc(docRef, Object.assign({}, patch, { updatedAt: serverTimestamp() }));
            if (patch.archivedAt && patch.archived === true) patch.archivedAt = new Date();
            await patchCachedCustomer(owner, Object.assign({}, patch, { id: id }));
            return true;
        } catch (error) {
            console.error("Error updating customer:", error);
            throw error;
        }
    },

    async searchCustomers(searchTerm) {
        // Basic search by name (prefix) - Firestore is limited in search
        // Ideally use a specialized search service, but for small datasets client-side filtering 
        // or simple prefix match works.
        try {
            const q = query(
                collection(db, COLLECTION),
                where('name', '>=', searchTerm),
                where('name', '<=', searchTerm + '\uf8ff'),
                limit(10)
            );
            return await getDocsWithCache(q, {
                collectionName: COLLECTION,
                cacheKey: `customers:search:${searchTerm}`,
                timeoutMs: 30000,
                attempts: 1
            });
        } catch (error) {
            // Fallback: If index missing or composite query fails, assume empty
            console.warn("Search failed", error);
            return [];
        }
    },

    async deleteCustomer(id) {
        return this.updateCustomer(id, {
            archived: true,
            archivedAt: serverTimestamp()
        });
    }
};

