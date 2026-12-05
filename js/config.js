export const firebaseConfig = {
    apiKey: "AIzaSyB2azgMx3VRCqKTVj4zhdqv51o6w1cAtxI",
    authDomain: "oa-kyrgyz-organic.firebaseapp.com",
    projectId: "oa-kyrgyz-organic",
    storageBucket: "oa-kyrgyz-organic.firebasestorage.app",
    messagingSenderId: "350088203372",
    appId: "1:350088203372:web:128e39d7f0cebc5be51c49",
    measurementId: "G-HD4B2XSVVT"
};

// Session-only web test opt-in. No storage, auth bypass or desktop activation.
export function isLiveOrderStreamsTestEnabled(browser) {
    try {
        if (!browser || !browser.location || !/^https?:$/.test(browser.location.protocol)) return false;
        var values = new URLSearchParams(browser.location.search || '').getAll('liveOrderStreams');
        return values.length === 1 && values[0] === '1';
    } catch (error) {
        return false;
    }
}
var liveOrderStreamsTestMode = isLiveOrderStreamsTestEnabled(typeof window === 'undefined' ? null : window);

// A direct Invoices launch need not load the Orders dashboard behind the scenes.
export function isStartupOrderHistoryDeferred(browser) {
    if (!browser || browser.desktopApp || !browser.location) return false;
    if (!/^https?:$/.test(browser.location.protocol)) return false;
    if (browser.location.hash !== '#/invoices') return false;
    var parameters = new URLSearchParams(browser.location.search || '');
    // Keep an explicit way to restore eager behavior on one device.
    return !parameters.has('liveOrderStreams') && !parameters.has('deferOrderHistory');
}

export const APP_CONFIG = {
    DEFER_STARTUP_ORDER_HISTORY: isStartupOrderHistoryDeferred(typeof window === 'undefined' ? null : window),
    // Default off; only this page URL can opt into the reviewed web test.
    LIVE_ORDER_STREAMS_ENABLED: liveOrderStreamsTestMode,
    LIVE_ORDER_STREAMS_TEST_MODE: liveOrderStreamsTestMode,
    ITEM_LIMIT: 50,
    CURRENCY: 'KGS',
    LOCALE: 'ru-KG',
    VERSION: '2.83',
    SERVICE_WORKER_VERSION: '2.83',
    DEXIE_SCHEMA_VERSION: 3,
    OFFLINE_INTENT_QUEUE_ENABLED: true,
    WORKBOX_CACHING_ENABLED: true,
    SYNC_DIAGNOSTICS_ENABLED: true
};

