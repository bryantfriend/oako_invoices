import { getSyncMetadata, updateSyncMetadata } from './offlineDexieDb.js';
import { firebaseConfig } from '../config.js';

// One invoice_config per Firebase project. Keep pixels out of invoice snapshots.
const pending = new Map();

export function containsSampleData(settings) {
    return /KG12346712345789901|KGZBBBBB/.test(settings.bankInfo)
        || String(settings.phone || '').replace(/\s/g, '') === '+996700123456';
}

export function resolvePrintSettings(invoice, current) {
    var snapshot = invoice.settings || {};
    var saved = snapshot.__fromFallback ? {} : snapshot;
    var live = current && !current.__fromFallback ? current : {};
    if (live.__fromCache && containsSampleData(live) && !live.__pendingSync && saved.companyName) live = {};
    var savedCompany = saved.storeId || saved.companyId;
    var liveCompany = live.storeId || live.companyId;
    if (savedCompany && liveCompany && savedCompany !== liveCompany) {
        live = {};
    }
    // Discard individual placeholders without losing other configured fields.
    // Explicit empty values still override older invoice fields.
    var settings = {};
    for (var source of [saved, live]) {
        var fields = Object.assign({}, source);
        if (containsSampleData({ phone: fields.phone })) delete fields.phone;
        if (containsSampleData({ bankInfo: fields.bankInfo })) delete fields.bankInfo;
        Object.assign(settings, fields);
    }
    return settings;
}

export async function decodeLogo(image) {
    if (image.decode) {
        await image.decode();
    } else if (!image.complete) {
        await new Promise(function waitForLoad(resolve, reject) {
            image.addEventListener('load', resolve, { once: true });
            image.addEventListener('error', reject, { once: true });
        });
    }
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Empty company logo.');
}

// An unavailable payment image must not prevent printing the invoice QR.
// Never replace a configured payment destination with a different one.
export async function waitForPaymentImage(image) {
    var timer;
    try {
        await Promise.race([decodeLogo(image), new Promise(function limit(resolve, reject) {
            timer = setTimeout(function timeout() {
                reject(new Error('Payment QR timed out.'));
            }, 6000);
        })]);
    } catch (error) {
        image.parentElement.textContent = 'Payment QR unavailable';
    } finally {
        clearTimeout(timer);
    }
}

async function loadImage(url) {
    var image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = url;
    var timer;
    try {
        await Promise.race([decodeLogo(image), new Promise(function limit(resolve, reject) {
            timer = setTimeout(function timeout() {
                reject(new Error('Company logo timed out.'));
            }, 6000);
        })]);
        return image;
    } finally {
        clearTimeout(timer);
    }
}

async function localLogo(key, url, file) {
    var cached;
    try {
        cached = await getSyncMetadata(key);
        if (cached && cached.url === url && cached.png) {
            await loadImage(cached.png);
            return cached.png;
        }
    } catch (error) {
        console.warn('Could not restore cached invoice logo.', error);
    }
    if (!/^(https?:\/\/|\.?\/|blob:|data:image\/)/i.test(url)) throw new Error('Invalid logo URL.');
    // An upload already has readable bytes even if Storage disallows canvas CORS.
    var source = file ? URL.createObjectURL(file) : url;
    var image;
    try {
        image = await loadImage(source);
    } finally {
        if (file) URL.revokeObjectURL(source);
    }
    var canvas = document.createElement('canvas');
    var scale = Math.min(1, 960 / image.naturalWidth, 480 / image.naturalHeight);
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    var png = canvas.toDataURL('image/png');
    await loadImage(png);
    try {
        if (pending.get(key).url === url) await updateSyncMetadata(key, { url: url, png: png });
    } catch (error) {
        console.warn('Could not save invoice logo for offline printing.', error);
    }
    return png;
}

export function getPreparedLogo(settings, file) {
    var key = 'invoice-logo:' + firebaseConfig.projectId + ':' + (settings.storeId || settings.companyId || 'invoice_config');
    var url = settings.logoUrl;
    var entry = pending.get(key);
    if (entry && entry.url === url) return entry.promise;
    var promise = localLogo(key, url, file);
    pending.set(key, { url: url, promise: promise });
    promise.catch(function allowRetry() {
        if (pending.get(key).promise === promise) pending.delete(key);
    });
    return promise;
}

export async function preparePrintSettings(invoice, current, job = new Map()) {
    var settings = resolvePrintSettings(invoice, current);
    var missing = [];
    if (!String(settings.companyName || '').trim()) missing.push('company name');
    if (!String(settings.address || '').trim()) missing.push('address');
    if (!String(settings.phone || '').trim()) missing.push('phone');
    if (!String(settings.bankInfo || '').trim()) missing.push('bank details');

    // Optional branding cannot strand a print job. Clear the failed URL explicitly
    // so the template's snapshot merge cannot bring it back.
    if (settings.logoUrl) {
        try {
            var key = JSON.stringify([settings.storeId || settings.companyId, settings.logoUrl]);
            if (!job.has(key)) job.set(key, getPreparedLogo(settings));
            settings.logoUrl = await job.get(key);
        } catch (error) {
            settings.logoUrl = '';
            missing.push('logo');
        }
    }
    if (missing.length) settings.printWarning = 'Unavailable: ' + missing.join(', ') + '.';
    return settings;
}
