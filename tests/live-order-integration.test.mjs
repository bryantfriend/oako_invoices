import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createTripleStreams } from '../js/core/tripleStreams.mjs';
import { createFirebaseOrderStreamAdapter, selectReturnInvoices } from '../js/core/firebaseOrderStreamAdapter.js';
import { normalizeArchivedRecord } from '../js/core/archiveRecordHelpers.js';

const flush=()=>new Promise(r=>setImmediate(r));
function sessionHarness(openFixtureDisk) {
 const callbacks={},counts={sub:0,legacy:0,customers:0},local={order:{},invoice:{}};let queueChanged,publisher;
 const rawOrder={id:'a',status:'fulfilled',createdAt:'2026-11-01',totalAmount:100,items:[{productId:'p',quantity:5}]};
 const coordinator=createTripleStreams({subscribe:(name,meta,next)=>{counts.sub++;callbacks[name]=next;return ()=>{};},reconcileMissing:async()=>null,publish:(rows,meta)=>publisher?publisher(rows,meta):false});
 coordinator.setContext({owner:'u',active:true,visible:true});
 const gateway={canUse:()=>true,requestSnapshot:()=>coordinator.requestSnapshot(),getSnapshot:()=>coordinator.getSnapshot(),requestPublish:()=>coordinator.requestPublish(),setPublisher:fn=>{publisher=fn;},subscribeStatus:()=>()=>{},getStatus:()=>({state:'live'})};
 const source=fs.readFileSync(new URL('../js/services/sessionDataStore.js',import.meta.url),'utf8').replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm,'').replace(/export \{ sessionDataStore \};/,'').replace('export default publicStoreApi;','');
 const globals={auth:{currentUser:{uid:'u'}},store:{getState:()=>({adminProfile:{role:'admin'}})},orderLiveQueryService:gateway,
 offlineQueueService:{getLocalEntitySnapshots:async name=>{ if (local.hook) await local.hook(name); return local[name]; },subscribe:fn=>{queueChanged=fn;}},selectReturnInvoices,normalizeArchivedRecord,
 orderService:{getAllOrders:async()=>{counts.legacy++;throw Error('unexpected legacy scan');}},invoiceService:{getReturnedInvoicesForAnalytics:async()=>{counts.legacy++;throw Error('unexpected invoice query');}},
 customerService:{getAllCustomers:async()=>{counts.customers++;return [];}},settingsService:{getInvoiceSettings:async()=>({currency:'KGS'})},
 readCachedRowsAsync:async key=>key==='products:all'?[{id:'p',unitCost:2}]:[],openOfflineDexieDatabase:openFixtureDisk || (async()=>({sessionRecords:{get:async()=>null,put:async()=>{}}})),
 console:{info(){},warn(){},error(){}},performance,Date,Map,Set,setTimeout,clearTimeout};
 const module=new Function(...Object.keys(globals),source+';return {api:publicStoreApi,states:sessionDataStore,load:loadCollection,refresh:refreshCollection};')(...Object.values(globals));
 function emit(name,docs,meta={}){callbacks[name]({docs,fromCache:false,hasPendingWrites:false,...meta});}
 return {module,globals,coordinator,counts,local,rawOrder,emit,queue:()=>queueChanged(),close:()=>coordinator.dispose()};
}
async function seed(h) {
 const loading=h.module.load('orders',{});await flush();h.emit('orders',[h.rawOrder]);h.emit('archive',[]);h.emit('invoices',[]);await loading;await flush();return h;
}
test('cold initial and simultaneous loads share one triple seed without legacy scans',async()=>{
 const h=sessionHarness();const a=h.module.load('orders',{});const b=h.module.load('orders',{});await flush();
 assert.equal(h.counts.sub,3);h.emit('orders',[h.rawOrder]);h.emit('archive',[]);h.emit('invoices',[]);await Promise.all([a,b]);assert.equal(h.counts.legacy,0);assert.equal(h.module.api.getOrdersSnapshot().records.length,1);h.close();
});
test('arbitrary order-only external return updates repaint derived data without history reread',async()=>{
 const h=await seed(sessionHarness());const before=h.module.api.getOrdersSnapshot().loadedAt;
 h.emit('orders',[{...h.rawOrder,items:[{productId:'p',quantity:5,returnedQuantity:2}],courierReturns:[{quantity:2}]}]);await flush();await flush();
 assert.equal(h.module.api.getOrdersSnapshot().records[0].items[0].returnedQuantity,2);assert.equal(h.counts.sub,3);assert.equal(h.counts.legacy,0);assert.equal(h.module.api.getOrdersSnapshot().loadedAt,before);h.close();
});
test('invoice corrections/deletions rebuild from raw, preserving existing invoice-over-order precedence',async()=>{
 const h=await seed(sessionHarness());h.emit('invoices',[{id:'i',orderId:'a',returns:[{}],items:[{productId:'p',returnedQuantity:3}]}]);await flush();await flush();assert.equal(h.module.api.getOrdersSnapshot().records[0].items[0].returnedQuantity,3);
 h.emit('invoices',[]);await flush();await flush();assert.equal(h.module.api.getOrdersSnapshot().records[0].items[0].returnedQuantity,0);h.close();
});
test('queued offline overlays survive stream updates, and queue completion can replay without network reseed',async()=>{
 const h=await seed(sessionHarness());h.local.order.a={...h.rawOrder,status:'paid',syncStatus:'pending'};h.queue();await flush();await flush();assert.equal(h.module.api.getOrdersSnapshot().records[0].status,'paid');
 h.local.order={};h.queue();await flush();await flush();assert.equal(h.module.api.getOrdersSnapshot().records[0].status,'fulfilled');assert.equal(h.counts.sub,3);h.close();
});
test('server deletion then reappearance is not suppressed by old local tombstones',async()=>{
 const h=await seed(sessionHarness());h.module.api.removeOrderRecord('a','test');h.emit('orders',[]);await flush();await flush();assert.equal(h.module.api.getOrdersSnapshot().records.length,0);
 h.emit('orders',[h.rawOrder]);await flush();await flush();assert.equal(h.module.api.getOrdersSnapshot().records.length,1);h.close();
});
test('payment-style full context refresh reuses subscriptions and still refreshes side context',async()=>{
 const h=await seed(sessionHarness());const before=h.counts.customers;await h.module.refresh('orders',{});await flush();assert.equal(h.counts.sub,3);assert(h.counts.customers>before);assert.equal(h.counts.legacy,0);h.close();
});
test('adapter preserves unfiltered history, metadata changes, and exact invoice query order',()=>{
 const queries=[];let next;const sdk={collection:(_,name)=>({name}),orderBy:(...a)=>({orderBy:a}),limit:n=>({limit:n}),query:(r,...c)=>({...r,c}),onSnapshot:(q,options,cb)=>{queries.push({q,options});next=cb;return ()=>{};}};
 const adapter=createFirebaseOrderStreamAdapter(sdk,{});let result;adapter.subscribe('orders',{},()=>{},()=>{});adapter.subscribe('archive',{},()=>{},()=>{});adapter.subscribe('invoices',{},x=>result=x,()=>{});
 assert.deepEqual(queries[0].q,{name:'orders'});assert.deepEqual(queries[1].q,{name:'orders_archive'});assert.deepEqual(queries[2].q.c,[{orderBy:['updatedAt','desc']},{limit:250}]);assert(queries.every(q=>q.options.includeMetadataChanges));
 next({metadata:{fromCache:false,hasPendingWrites:false},docs:[{id:'b',data:()=>({})},{id:'a',data:()=>({})}]});assert.deepEqual(result.docs.map(r=>r.id),['b','a']);
});

test('cold invoice/desktop order read joins the same due session seed',async()=>{
 const h=sessionHarness();const source=fs.readFileSync(new URL('../js/services/orderService.js',import.meta.url),'utf8');
 const method=source.slice(source.indexOf('    async getAllOrders(options)'),source.indexOf('    async getOrderById'));
 const gateway={canUse:()=>true,requestSnapshot:()=>h.coordinator.requestSnapshot()};
 const service=new Function('orderLiveQueryService','offlineQueueService','auth','mergeLocalOrders','getMillis','logCollectionError','COLLECTION','return ({'+method+'});')(
 gateway,{subscribe:()=>()=>{},getLocalEntitySnapshots:async()=>({})},{currentUser:{uid:'u'}},rows=>rows,()=>0,()=>{},'orders');
 const a=h.module.load('orders',{});const b=service.getAllOrders();await flush();assert.equal(h.counts.sub,3);h.emit('orders',[h.rawOrder]);h.emit('archive',[]);h.emit('invoices',[]);await Promise.all([a,b]);assert.equal(h.counts.legacy,0);h.close();
});
test('owner-filtered local overlay never imports another account pending record',async()=>{
 const source=fs.readFileSync(new URL('../js/services/offlineQueueService.js',import.meta.url),'utf8');
 const method=source.slice(source.indexOf('    async getLocalEntitySnapshots('),source.indexOf('    async findActiveItemForEntity('));
 const service=new Function('getAllIntentRecords','isActiveLocalStatus','getLocalEntitySnapshotFromIntent','cloneData','return ({'+method+'});')(
 async()=>[{entityId:'mine',userId:'u',status:'pending'},{entityId:'foreign',userId:'v',status:'pending'}],()=>true,item=>({id:item.entityId}),x=>x);
 assert.deepEqual(Object.keys(await service.getLocalEntitySnapshots('order','u')),['mine']);
});

test('explicit live refresh restores authoritative reappearance despite old local tombstone',async()=>{
 const h=await seed(sessionHarness());h.module.api.removeOrderRecord('a','old-deletion');
 const result=await h.module.refresh('orders',{});assert.equal(result.records.length,1);assert.equal(result.records[0].id,'a');h.close();
});
test('initial asynchronous staging replays queue mutation rather than overwriting optimistic payment',async()=>{
 const h=sessionHarness();let count=0;
 h.local.hook=async name=>{if(name==='invoice' && ++count===1){h.local.order.a={...h.rawOrder,status:'paid',syncStatus:'pending'};h.queue();}};
 await seed(h);assert.equal(h.module.api.getOrdersSnapshot().records[0].status,'paid');assert.equal(h.counts.sub,3);h.close();
});
test('account switch during live staging cannot publish old owner rows',async()=>{
 const h=sessionHarness();h.local.hook=async()=>{h.globals.auth.currentUser={uid:'other'};};
 const loading=h.module.load('orders',{});await flush();h.emit('orders',[h.rawOrder]);h.emit('archive',[]);h.emit('invoices',[]);
 await assert.rejects(loading,/Account changed/);assert.equal(h.module.api.getOrdersSnapshot(),null);h.close();
});
test('failed live refresh preserves loaded data and returns visible error metadata',async()=>{
 const h=await seed(sessionHarness());h.local.hook=async()=>{throw Error('offline fixture');};
 const result=await h.module.refresh('orders',{});assert.equal(result.records[0].id,'a');assert.equal(result.meta.source,'memory-after-error');assert.match(result.meta.error,/offline fixture/);h.close();
});

test('REVIEW invoice removal restores raw mirror rather than inventing cleanup',async()=>{
 const h=await seed(sessionHarness());
 h.emit('orders',[{...h.rawOrder,items:[{productId:'p',quantity:5,returnedQuantity:1}],returnSummary:{totalReturnedQuantity:1}}]);
 h.emit('invoices',[{id:'i',orderId:'a',returns:[{}],returnSummary:{totalReturnedQuantity:3},items:[{productId:'p',returnedQuantity:3}]}]);await flush();await flush();
 assert.equal(h.module.api.getOrdersSnapshot().records[0].items[0].returnedQuantity,3);
 h.emit('invoices',[]);await flush();await flush();
 assert.equal(h.module.api.getOrdersSnapshot().records[0].items[0].returnedQuantity,1);
 assert.equal(h.module.api.getOrdersSnapshot().records[0].returnSummary.totalReturnedQuantity,1);h.close();
});
test('REVIEW moved return invoice refreshes old and new raw orders',async()=>{
 const h=await seed(sessionHarness());h.emit('orders',[h.rawOrder,{...h.rawOrder,id:'b'}]);
 h.emit('invoices',[{id:'i',orderId:'a',returns:[{}],items:[{productId:'p',returnedQuantity:3}]}]);await flush();await flush();
 h.emit('invoices',[{id:'i',orderId:'b',returns:[{}],items:[{productId:'p',returnedQuantity:2}]}]);await flush();await flush();
 const rows=h.module.api.getOrdersSnapshot().records;assert.equal(rows.find(r=>r.id==='a').items[0].returnedQuantity,0);assert.equal(rows.find(r=>r.id==='b').items[0].returnedQuantity,2);h.close();
});
test('REVIEW removing last return fields from same invoice clears old enrichment',async()=>{
 const h=await seed(sessionHarness());h.emit('invoices',[{id:'i',orderId:'a',returns:[{}],items:[{productId:'p',returnedQuantity:3}]}]);await flush();await flush();
 h.emit('invoices',[{id:'i',orderId:'a',items:[{productId:'p',quantity:5}]}]);await flush();await flush();
 assert.equal(h.module.api.getOrdersSnapshot().records[0].items[0].returnedQuantity,0);assert.equal(h.module.api.getOrdersSnapshot().extras.returnInvoices.length,0);h.close();
});

test('direct shared order read retries a changed queue snapshot without reseeding',async()=>{
 const h=await seed(sessionHarness());const source=fs.readFileSync(new URL('../js/services/orderService.js',import.meta.url),'utf8');
 const method=source.slice(source.indexOf('    async getAllOrders(options)'),source.indexOf('    async getOrderById'));
 let changed,reads=0,stopped=false;
 const service=new Function('orderLiveQueryService','offlineQueueService','auth','mergeLocalOrders','getMillis','logCollectionError','COLLECTION','return ({'+method+'});')(
 {canUse:()=>true,requestSnapshot:()=>h.coordinator.requestSnapshot()},
 {subscribe:fn=>{changed=fn;return ()=>{stopped=true;};},getLocalEntitySnapshots:async()=>{reads++;if(reads===1){changed();return {};}return {a:{...h.rawOrder,status:'paid'}};}},
 {currentUser:{uid:'u'}},(rows,pending)=>rows.map(row=>pending[row.id]||row),()=>0,()=>{},'orders');
 const rows=await service.getAllOrders();assert.equal(rows[0].status,'paid');assert.equal(reads,2);assert.equal(stopped,true);assert.equal(h.counts.sub,3);h.close();
});

test('Invoices landing joins only referenced orders without starting a history subscription', async function() {
    var h = sessionHarness();
    var visible = [{ id: 'printed', orderId: 'old-archive' }, { id: 'unprinted', orderId: 'missing' }];
    h.globals.invoiceService.getWorkingInvoices = async function() { return visible; };
    h.globals.orderService.getOrdersForInvoicePrintStatus = async function(invoices) {
        assert.deepEqual(invoices, visible);
        return [{ id: 'old-archive', archived: true, isPrinted: true }];
    };
    var result = await h.module.load('invoices', {});
    assert.deepEqual(result.records.map(function(invoice) { return invoice.isPrinted; }), [true, false]);
    assert.equal(h.counts.legacy, 0);
    assert.equal(h.counts.sub, 0);
    h.close();
});

test('Invoices reuses a loaded Orders session without a duplicate lookup', async function() {
    var h = sessionHarness();
    h.rawOrder.isPrinted = true;
    await seed(h);
    h.globals.invoiceService.getWorkingInvoices = async function() { return [{ id: 'invoice', orderId: 'a' }]; };
    h.globals.orderService.getOrdersForInvoicePrintStatus = async function() { assert.fail('joined rows should come from the Orders session'); };
    var result = await h.module.load('invoices', {});
    assert.equal(result.records[0].isPrinted, true);
    assert.equal(h.counts.sub, 3);
    h.close();
});

async function checkAdminInvoiceStartup(deferStartupHistory) {
    var disk = new Map();
    async function openFixtureDisk() {
        return { sessionRecords: {
            get: async function(key) { return disk.get(key); },
            put: async function(record) { disk.set(record.cacheKey, record); }
        } };
    }
    var h = sessionHarness(openFixtureDisk);
    h.globals.orderLiveQueryService.canUse = function() { return false; };

    var current = Array.from({ length: 6236 }, function(_, index) {
        return { id: 'c-' + index, status: 'fulfilled', items: [], isPrinted: true };
    });
    var archive = Array.from({ length: 200 }, function(_, index) {
        return { id: 'a-' + index, status: 'fulfilled', items: [], isPrinted: true };
    });
    var visible = [{ id: 'i-1', orderId: 'c-1' }, { id: 'i-2', orderId: 'a-1' }];
    var orderReads = [];
    var invoiceReads = 0;
    var queuedDraft = { id: 'draft-fixture', status: 'draft', items: [], syncStatus: 'pending' };
    h.local.order[queuedDraft.id] = queuedDraft;
    var orderSource = fs.readFileSync(new URL('../js/services/orderService.js', import.meta.url), 'utf8');
    var methods = orderSource.slice(orderSource.indexOf('    async getAllOrders(options)'), orderSource.indexOf('    async getOrderById'));
    var linked = await import('../js/core/invoiceLinkedOrders.js');
    var orderGlobals = {
        orderLiveQueryService: h.globals.orderLiveQueryService,
        db: {},
        COLLECTION: 'orders',
        LEGACY_ARCHIVE_COLLECTION: 'orders_archive',
        collection: function(_, name) { return { name: name }; },
        query: function(ref, criteria) { return { name: ref.name, ids: criteria }; },
        where: function(_, op, ids) { assert.equal(op, 'in'); return ids; },
        documentId: function() { return '__name__'; },
        getDocsWithCache: async function(query, options) {
            var records = query.name === 'orders' ? current : archive;
            var rows = query.ids ? records.filter(function(row) { return query.ids.includes(row.id); }) : records;
            orderReads.push({ collection: query.name, scoped: Boolean(query.ids), documents: rows.length });
            if (options.onReadSource) options.onReadSource('server');
            return rows;
        },
        getCurrentUserId: function() { return 'u'; },
        readOrderProjection: async function(owner, scope) {
            assert.equal(owner, 'u');
            assert.equal(scope, 'history');
            orderReads.push({ collection: 'orders', scoped: false, documents: current.length },
                { collection: 'orders_archive', scoped: false, documents: archive.length });
            return { rows: current, legacy: archive, source: 'server' };
        },
        getInvoiceOrderIds: linked.getInvoiceOrderIds,
        readInvoiceOrderGroups: linked.readInvoiceOrderGroups,
        mergeLegacyArchivedOrders: function(active, legacy) { return active.concat(legacy); },
        mergeLocalOrders: function(rows, local) { return rows.concat(Object.values(local)); },
        getMillis: function() { return 0; },
        offlineQueueService: h.globals.offlineQueueService,
        logCollectionError: function(_, error) { assert.fail(error); }
    };
    Object.assign(h.globals.orderService, new Function(...Object.keys(orderGlobals), 'return ({' + methods + '});')(...Object.values(orderGlobals)));
    h.globals.invoiceService.getWorkingInvoices = async function() { invoiceReads += visible.length; return visible; };
    h.globals.invoiceService.getReturnedInvoicesForAnalytics = async function() { return []; };
    var startup = fs.readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
    var begin = startup.indexOf('        setTimeout(async () => {', startup.indexOf('// Preload Core Data for Offline Caching'));
    var end = startup.indexOf(';', startup.indexOf('}, 1500)', begin)) + 1;
    assert.ok(begin > 0 && end > begin);
    var preload = startup.slice(begin, end).replace(/await import\([^)]*\)/g, 'mockModules');
    var timer;
    var tasks = [];
    function track(task) { tasks.push(task); return task; }
    var mockModules = {
        productService: { getAllProducts: async function() {}, getAllCategories: async function() {} },
        customerService: h.globals.customerService,
        dashboardController: { loadDashboard: function(options) { return track(h.module.load('orders', options)); } },
        invoiceController: { loadInvoiceList: function(options) { return track(h.module.load('invoices', options)); } }
    };
    var landing = await h.module.load('invoices', { source: 'fixture-direct-entry' });
    assert.deepEqual(landing.records.map(function(row) { return row.isPrinted; }), [true, true]);
    var direct = [{ collection: 'orders', scoped: true, documents: 1 }, { collection: 'orders_archive', scoped: true, documents: 1 }];
    assert.deepEqual(orderReads, direct);
    assert.equal(invoiceReads, 2);
    var reopened = sessionHarness(openFixtureDisk);
    reopened.globals.orderLiveQueryService.canUse = function() { return false; };
    reopened.globals.invoiceService.getWorkingInvoices = async function() { assert.fail('offline replay fetched invoices'); };
    var cachedInvoices = await reopened.module.load('invoices', {});
    assert.equal(cachedInvoices.meta.source, 'dexie');
    assert.deepEqual(cachedInvoices.records.map(function(row) { return row.isPrinted; }), [true, true]);
    assert.equal(reopened.module.api.getOrdersSnapshot(), null);
    reopened.close();
    new Function('setTimeout', 'mockModules', 'authService', 'APP_CONFIG', preload)(
        function(callback, delay) { assert.equal(delay, 1500); timer = callback; }, mockModules,
        { getAuthDebugState: function() { return { signedIn: true, isAdmin: true }; } },
        { DEFER_STARTUP_ORDER_HISTORY: deferStartupHistory }
    );
    await timer();
    assert.equal(tasks.length, deferStartupHistory ? 0 : 2);
    await Promise.all(tasks);
    var afterPreload = direct.concat([
        { collection: 'orders', scoped: false, documents: 6236 },
        { collection: 'orders_archive', scoped: false, documents: 200 }
    ]);
    assert.deepEqual(orderReads, deferStartupHistory ? direct : afterPreload);
    assert.equal(invoiceReads, 2);
    assert.equal(Boolean(h.module.api.getOrdersSnapshot()), !deferStartupHistory);
    var orders = await h.module.load('orders', { source: 'fixture-explicit-navigation' });
    assert.equal(orders.records.length, 6437);
    assert.ok(orders.records.find(function(row) { return row.id === queuedDraft.id; }));
    assert.deepEqual(orderReads, afterPreload);
    h.close();
}

test('normal admin Invoices startup still preloads the complete offline Orders cache', async function() {
    await checkAdminInvoiceStartup(false);
});

test('pilot admin Invoices startup skips full order history until explicit navigation', async function() {
    await checkAdminInvoiceStartup(true);
});

test('web startup defers history except for explicit eager or live sessions', async function() {
    var config = await import('../js/config.js');
    var expected = [
        ['https:', '', '#/invoices', false, true],
        ['https:', '?deferOrderHistory=0', '#/invoices', false, false],
        ['https:', '?liveOrderStreams=1', '#/invoices', false, false],
        ['https:', '', '#/invoices', true, false],
        ['https:', '', '#/login', false, true],
        ['https:', '', '', false, true],
        ['https:', '', '#/orders/create', false, true],
        ['file:', '', '#/invoices', false, false]
    ];
    expected.forEach(function(row) {
        assert.equal(config.isStartupOrderHistoryDeferred({
            location: { protocol: row[0], search: row[1], hash: row[2] },
            desktopApp: row[3]
        }), row[4]);
    });
});

test('printing a linked order does not manufacture a complete cold Orders cache', async function() {
    var writes = [];
    var h = sessionHarness(async function() {
        return { sessionRecords: { get: async function() { return null; }, put: async function(record) { writes.push(record); } } };
    });
    h.module.api.updateLoadedOrderRecord('only-printed-row', { isPrinted: true }, 'mark-invoice-printed');
    await flush();
    assert.equal(h.module.api.getOrdersSnapshot(), null);
    assert.deepEqual(writes, []);
    await seed(h);
    h.module.api.updateLoadedOrderRecord('a', { isPrinted: true }, 'mark-invoice-printed');
    assert.equal(h.module.api.getOrdersSnapshot().records[0].isPrinted, true);
    h.close();
});
