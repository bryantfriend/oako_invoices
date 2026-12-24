// Optional browser regression. Install playwright, pdfjs-dist@4.10.38 and jsqr locally.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const output = 'output/pdf';
fs.mkdirSync(output, { recursive: true });

async function run() {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
        const page = await browser.newPage();
        let downloads = 0;
        const mocks = {
            sessionDataStore: 'sessionDataStore={getInvoicesSnapshot(){return {records:[]}}}; export default sessionDataStore',
            invoiceService: 'invoiceService={}', syncSupportService: 'syncSupportService={}',
            settingsService: 'settingsService={getInvoiceSettings(){return window.company}}',
            invoiceNumberService: 'invoiceNumberMatches=null', firebase: 'db=null',
            ovenLoading: 'startPrintWindowLoading=()=>({update(){},finish(){},fail(){}}),buildOvenWaitingDocument=null',
            invoiceController: 'invoiceController={}', workflowLocalStore: 'workflowLocalStore={event(){}}',
            deliveryPrintDocuments: 'buildDeliveryDocuments=null'
        };
        await page.route('**/*', async function intercept(route) {
            const url = new URL(route.request().url());
            const file = url.pathname.slice(1);
            const name = file.split('/').pop().replace('.js', '');
            if (!file) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
            if (file === 'logo.png') {
                downloads++;
                await new Promise(function slow(resolve) { setTimeout(resolve, 250); });
                return route.fulfill({ contentType: 'image/png', body: Buffer.from(await page.evaluate(function read() { return window.png; }), 'base64') });
            }
            const mock = name === 'firebase-firestore' ? 'doc=null,getDoc=null,setDoc=null,updateDoc=null,serverTimestamp=null' : mocks[name];
            if (mock) return route.fulfill({ contentType: 'text/javascript', body: 'export const ' + mock });
            if (!/^(js|vendor|node_modules\/pdfjs-dist\/build)\//.test(file)) return route.abort();
            return route.fulfill({ path: file, contentType: 'text/javascript' });
        });
        page.on('console', function log(msg) { if (msg.type() === 'error') console.log(msg.text()); });
        for (const size of ['a4','a5','a3','letter','legal']) {
            await page.goto('https://invoice.test/');
            await page.addScriptTag({ path: process.env.JSQR_PATH || require.resolve('jsqr') });
            for (const lib of ['qrcode.min','jspdf.umd.min','html2canvas.min']) {
                await page.addScriptTag({ path: 'vendor/' + lib + '.js' });
            }
            for (const layout of ['full','two-up-portrait']) {
                const language = size === 'a4' ? 'en' : size === 'a5' ? 'ru' : 'kg';
                const result = await page.evaluate(async function generate({ size, layout, language }) {
                    const { bulkInvoicePrintService } = await import('/js/services/bulkInvoicePrintService.js');
                    const canvas = document.createElement('canvas');
                    canvas.width = 320;
                    canvas.height = 120;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#b31949';
                    ctx.beginPath();
                    ctx.arc(60,60,55,0,Math.PI*2);
                    ctx.fill();
                    ctx.font = 'bold 60px Arial';
                    ctx.fillText('TEST',135,82);
                    window.png = canvas.toDataURL().split(',')[1];
                    window.company = {
                        companyName: 'Alpine Orchard Cooperative International',
                        logoUrl: 'https://invoice.test/logo.png', address: '42 Test Lane, Bishkek',
                        phone: '+996 555 010 019', bankInfo: 'Demo Credit Union\nTEST ACCOUNT 123',
                        paperSize: size, paymentQrImageUrl: await QRCode.toDataURL('test-payment')
                    };
                    const invoice = {
                        id:'demo', customerName:'Test Customer', customerAddress:'7 Sample Road', orderId:'order', secureToken:'synthetic',
                        invoiceNumber:'INV-2026-000111', createdAt:'2026-12-12', status:'paid',
                        items:Array.from({length:8},function item(_,i){return {name:'Test bread '+i,price:80,quantity:2};})
                    };
                    const popup = window.open('about:blank');
                    const job = await bulkInvoicePrintService.generateCombinedPdf(['order'],layout,{language},{previewWindow:popup,invoiceSnapshots:[invoice]});
                    popup.close();
                    const bytes = await job.blob.arrayBuffer();
                    const pdf = await import('/node_modules/pdfjs-dist/build/pdf.mjs');
                    pdf.GlobalWorkerOptions.workerSrc = '/node_modules/pdfjs-dist/build/pdf.worker.mjs';
                    const doc = await pdf.getDocument({data:bytes}).promise;
                    if (doc.numPages !== 2) throw Error('Unexpected page count');
                    const images = [];
                    for(let i=1;i<=doc.numPages;i++){
                        const p=await doc.getPage(i);
                        const view=p.getViewport({scale:1588/p.getViewport({scale:1}).width});
                        const c=document.createElement('canvas');
                        c.width=view.width;
                        c.height=view.height;
                        const context=c.getContext('2d');
                        await p.render({canvasContext:context,viewport:view}).promise;
                        const copies=layout==='full'?1:2;
                        for(let j=0;j<copies;j++){
                            const h=c.height/copies;
                            const pixels=context.getImageData(0,h*j,c.width,h);
                            let red=0;
                            for(let k=0;k<pixels.data.length;k+=4){
                                if(pixels.data[k]>130 && pixels.data[k+1]<70) red++;
                            }
                            if(red<1500) throw Error('Logo missing '+red);
                            for(let qr of ['invoice','payment']){
                                const top=qr==='invoice';
                                const box=copies===1 ? (top?[.33,0,.34,.25]:[.72,.34,.28,.66]) : (top?[.72,.32,.28,.36]:[0,.70,.68,.30]);
                                const crop=context.getImageData(box[0]*c.width,(j+box[1])*h,box[2]*c.width,box[3]*h);
                                const code=jsQR(crop.data,crop.width,crop.height);
                                if(!code || !(top?code.data.includes('#/qr/'):code.data==='test-payment')) throw Error('Unreadable '+qr+' '+size+layout+i+j);
                            }
                        }
                        images.push(c.toDataURL().split(',')[1]);
                    }
                    const data=await new Promise(function read(resolve){
                        const reader=new FileReader();
                        reader.onload=function done(){resolve(reader.result.split(',')[1]);};
                        reader.readAsDataURL(job.blob);
                    });
                    return {data,images};
                },{size,layout,language});
                const base=output+'/'+size+'-'+layout;
                fs.writeFileSync(base+'.pdf',Buffer.from(result.data,'base64'));
                result.images.forEach(function save(image,i){fs.writeFileSync(base+'-'+i+'.png',Buffer.from(image,'base64'));});
                console.log(base,'OK');
            }
        }
        await page.context().setOffline(true);
        const nativeReady = page.waitForEvent('popup');
        const count = await page.evaluate(async function offlineBatch() {
            const { showNativeInvoicePrint } = await import('/js/services/nativeInvoicePrintService.js');
            const { bulkInvoicePrintService } = await import('/js/services/bulkInvoicePrintService.js');
            const invoices = Array.from({length:50},function invoice(_,i){
                return {id:'test'+i,orderId:'order'+i,invoiceNumber:'INV-2026-'+String(i+1).padStart(6,'0'),
                    secureToken:'synthetic',customerName:'Batch test',customerAddress:'7 Sample Road',items:[{name:'Bread',price:30,quantity:1}]};
            });
            const restarted = await import('/js/services/invoiceBranding.js?offline');
            const restored = await restarted.preparePrintSettings({},window.company);
            if (!restored.logoUrl.startsWith('data:image/png')) throw Error('Offline logo missing');
            window.company.paperSize='a4';
            const native = window.open('about:blank');
            await showNativeInvoicePrint(native,[invoices[0]],window.company,{layout:'two-up-portrait',autoPrint:false});
            const popup = window.open('about:blank');
            const ids = invoices.map(function id(record){return record.orderId;});
            const job = await bulkInvoicePrintService.generateCombinedPdf(ids,'full',{},{
                previewWindow:popup,invoiceSnapshots:invoices
            });
            popup.close();
            const pdf = await import('/node_modules/pdfjs-dist/build/pdf.mjs');
            const doc = await pdf.getDocument({data:await job.blob.arrayBuffer()}).promise;
            for(let i=1;i<=doc.numPages;i++){
                const p=await doc.getPage(i);
                const view=p.getViewport({scale:0.5});
                const canvas=document.createElement('canvas');
                canvas.width=view.width;
                canvas.height=view.height;
                const ctx=canvas.getContext('2d');
                await p.render({canvasContext:ctx,viewport:view}).promise;
                const pixels=ctx.getImageData(0,0,90,48).data;
                let red=0;
                for(let j=0;j<pixels.length;j+=4) if(pixels[j]>130 && pixels[j+1]<70) red++;
                if(red<100) throw Error('Missing batch logo '+i);
                p.cleanup();
            }
            return doc.numPages;
        });
        assert.equal(count,50);
        const native = await nativeReady;
        assert.equal(await native.locator('.invoice-company-logo').count(),2);
        await native.pdf({path:output+'/native.pdf',preferCSSPageSize:true,printBackground:false});
        assert.equal(downloads,1);
        console.log('Native print and offline 50-page batch OK');
        await page.evaluate(async function degradedPrint() {
            const { showNativeInvoicePrint } = await import('/js/services/nativeInvoicePrintService.js');
            const { bulkInvoicePrintService } = await import('/js/services/bulkInvoicePrintService.js');
            const invoice = {id:'older',orderId:'older',invoiceNumber:'INV-2026-000001',secureToken:'test',items:[]};
            window.company = {companyName:'Old bakery',phone:'+996 700 123 456',bankInfo:'SWIFT KGZBBBBB',
                logoUrl:'https://invoice.test/gone.png', paymentQrImageUrl:'https://invoice.test/gone-qr.png'};
            const preview=window.open('about:blank');
            await showNativeInvoicePrint(preview,[invoice],window.company,{layout:'full',autoPrint:false});
            const text=preview.document.body.innerText;
            if (!text.includes('Old bakery') || !text.includes('Payment QR unavailable') ||
                !text.includes('Unavailable:') || /KGZBBBBB|700 123 456/.test(text)) throw Error(text);
            let attempts=0;
            preview.print=function interceptPrint(){attempts++;};
            preview.document.querySelector('#job-print').click();
            if(attempts!==1) throw Error('Native print button failed');
            preview.close();
            for (const layout of ['full','two-up-portrait']) {
                const popup=window.open('about:blank');
                const job=await bulkInvoicePrintService.generateCombinedPdf(['older'],layout,{},{
                    previewWindow:popup,invoiceSnapshots:[invoice]
                });
                if (!job.blob.size || !popup.document.querySelector('header').innerText.includes('Unavailable:')) throw Error('Missing PDF or warning');
                const button=popup.document.querySelector('button');
                await Promise.all(Array.from(popup.document.images,function decode(img){return img.decode();}));
                if(button.disabled) throw Error('Disabled PDF print button');
                popup.print=function interceptPrint(){attempts++;};
                button.click();
                popup.close();
            }
            if(attempts!==3) throw Error('PDF print button failed');
        });
        console.log('Offline print buttons with missing images and legacy sample settings OK');
    } finally {
        await browser.close();
    }
}
run().catch(function fail(error){console.error(error);process.exitCode=1;});
