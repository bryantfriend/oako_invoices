import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/load-isolated-module.mjs';
import * as branding from '../js/services/invoiceBranding.js';

const bakery = {
    companyName: 'Orchard & Sons', bankInfo: 'Demo Credit', phone: '555-0101',
    address: 'Test street', logoUrl: '', companyId: 'orchard'
};
const sample = { bankInfo: 'Account KG12346712345789901', phone: '+996 700 123 456' };

test('current settings, intentional removal, account isolation and historical reprints', async function() {
    const old = { settings: { ...bakery, logoUrl: 'https://example.test/old', companyName: 'Old' } };
    const before = JSON.stringify(old);
    assert.deepEqual(await branding.preparePrintSettings(old, bakery), bakery);
    for (const current of [{ __fromFallback: true }, { __fromCache: true, ...sample }, { ...bakery, companyId: 'other' }]) {
        assert.deepEqual(branding.resolvePrintSettings(old, current), old.settings);
    }
    assert.equal(JSON.stringify(old), before);
    const empty = await branding.preparePrintSettings({settings:sample}, {__fromFallback:true});
    assert.match(empty.printWarning,/company name.*bank details/);
    const safe = await branding.preparePrintSettings({}, {...bakery,...sample});
    assert.equal(safe.bankInfo,undefined);
    assert.equal(safe.phone,undefined);
    assert.match(safe.printWarning,/phone.*bank details/);
    const recovered = await branding.preparePrintSettings({settings:bakery}, sample);
    assert.equal(recovered.bankInfo,bakery.bankInfo);
    assert.equal(recovered.phone,bakery.phone);
    const failed = await branding.preparePrintSettings(old, {...bakery,logoUrl:'invalid'});
    assert.equal(failed.logoUrl,'');
    assert.match(failed.printWarning,/logo/);
});

test('template keeps the company visible without an image on every translated page', async function() {
    globalThis.localStorage = { getItem() { return 'en'; } };
    const { buildInvoicePrintPages } = await import('../js/services/invoicePrintTemplate.js');
    for (const language of ['en','ru','kg']) {
        const pages = buildInvoicePrintPages({ language, settings: bakery,
            invoice: { invoiceQrDataUrl:'data:image/png;base64,test', items:Array(15).fill({name:'Bread'}) } });
        assert.equal(pages.length,3);
        for (const page of pages) {
            assert.match(page,/Orchard &amp; Sons/);
            assert.doesNotMatch(page,/invoice-company-logo|Bank of Kyrgyzstan/);
        }
    }
});

async function fixture(state) {
    const service = await loadModule('js/services/settingsService.js', {
        firebase: {auth:state.auth},
        invoiceBranding: branding,
        pricing: { normalizeDefaultOrderPriceMode() { return 'retail'; } },
        offlineStatusService: { offlineStatusService: { isOnline() { return state.online; } } },
        firestoreRead: {
            readCachedRowsAsync(key) { return state.cacheKey && state.cacheKey !== key ? [] : state.rows; },
            writeCachedRows(key,rows) { state.cacheKey=key; state.rows = rows; }
        },
        'https://www.gstatic.com/firebasejs/10.7.1/firebase-storage.js': { getStorage() {} },
        'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js': {
            doc(db,collection,id) { return collection+'/'+id; },
            serverTimestamp() { return 1; },
            async getDoc(path) {
                state.path = path;
                if (state.fail) throw Error('offline');
                return { exists(){ return true; }, data(){return state.server;} };
            },
            async setDoc(path,data) { state.patch = data; Object.assign(state.server,data); }
        }
    }, { window: { addEventListener(){}, localStorage: {
        getItem(key){return state[key];}, setItem(key,value){state[key]=value;}, removeItem(key){delete state[key];}
    } } });
    return service.settingsService;
}

test('failed reads, offline restart, pending changes and partial uploads preserve business fields', async function(){
    const state = { online:true, rows:[], server:{...bakery} };
    let service = await fixture(state);
    assert.equal((await service.getInvoiceSettings()).companyName,bakery.companyName);
    assert.equal(state.path,'settings/invoice_config');
    state.fail = true;
    service = await fixture(state);
    const cached = await service.getInvoiceSettings();
    assert.equal(cached.__fromCache,true);
    assert.equal(cached.bankInfo,bakery.bankInfo);
    state.online = false;
    await service.updateInvoiceSettings({companyName:'Changed',bankInfo:'New bank'});
    service = await fixture(state);
    const pending = await service.getInvoiceSettings();
    assert.equal(pending.companyName,'Changed');
    assert.equal(pending.__pendingSync,true);
    assert.equal(pending.address,bakery.address);
    state.online = true;
    state.fail = false;
    await service.flushPendingInvoiceSettings();
    assert.equal(state.server.bankInfo,'New bank');
    await service.updateInvoiceSettings({logoUrl:''});
    assert.deepEqual(Object.keys(state.patch).sort(),['logoUrl','updatedAt']);
    assert.equal((await service.getInvoiceSettings()).companyName,'Changed');
    await assert.rejects(service.updateInvoiceSettings(sample),/sample/);
});

test('cold failure is non-authoritative and never saves sample data', async function(){
    const state = {online:true,fail:true,rows:[]};
    const service = await fixture(state);
    const failed = await service.getInvoiceSettings();
    assert.equal(failed.__fromFallback,true);
    assert.equal(failed.bankInfo,undefined);
    assert.equal(failed.phone,undefined);
    await assert.rejects(service.updateInvoiceSettings(failed),/sample/);
    assert.equal(state.patch,undefined);
    assert.equal(state.rows.length,0);
});

test('slow logo waits for decoding, refreshes on URL change and survives offline restart', async function(){
    const cache = new Map();
    let requests = 0;
    let offline = false;
    const mocks = { config:{firebaseConfig:{projectId:'test'}},offlineDexieDb:{
        getSyncMetadata(key){return cache.get(key);},
        updateSyncMetadata(key,value){cache.set(key,value);}
    }};
    const globals = {Image:class {
        async decode(){
            if (this.src.startsWith('https:')) {
                requests++;
                if (offline) throw Error('offline');
                await new Promise(function delay(done){setTimeout(done,20);});
            }
            this.naturalWidth=200;
            this.naturalHeight=100;
        }
    },document:{createElement(){return {getContext(){return {drawImage(){}};},toDataURL(){return 'data:image/png;base64,'+requests;}};}}};
    let module = await loadModule('js/services/invoiceBranding.js',mocks,globals);
    const first = {...bakery,logoUrl:'https://test/first'};
    const updated = {...bakery,logoUrl:'https://test/second'};
    const batch = await Promise.all(Array.from({length:50},function print(){return module.preparePrintSettings({},first);}));
    assert.equal(requests,1);
    const next = await module.preparePrintSettings({},updated);
    assert.notEqual(next.logoUrl,batch[0].logoUrl);
    assert.equal(requests,2);
    offline = true;
    module = await loadModule('js/services/invoiceBranding.js',mocks,globals);
    assert.equal((await module.preparePrintSettings({},updated)).logoUrl,next.logoUrl);
    assert.equal(requests,2);
    assert.equal((await module.preparePrintSettings({},first)).logoUrl,'');
    assert.equal((await module.preparePrintSettings({}, {...updated,companyId:'other'})).logoUrl,'');
});

test('switching users cannot replay the previous account cache or pending edits', async function(){
    const state = {auth:{currentUser:{uid:'first'}}, online:true, rows:[], server:{...bakery}};
    const service = await fixture(state);
    await service.getInvoiceSettings();
    state.online=false;
    await service.updateInvoiceSettings({companyName:'Pending name'});
    state.auth.currentUser.uid='second';
    const empty=await service.getInvoiceSettings();
    assert.equal(empty.__fromFallback,true);
    assert.equal(empty.companyName,undefined);
    state.auth.currentUser.uid='first';
    assert.equal((await service.getInvoiceSettings()).companyName,'Pending name');
});
