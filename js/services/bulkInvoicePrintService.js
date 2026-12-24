import { preparePrintSettings, waitForPaymentImage, decodeLogo } from './invoiceBranding.js';
import { settingsService } from './settingsService.js';
import sessionDataStore from "./sessionDataStore.js";
import { invoiceService } from "./invoiceService.js";
import { qrService } from "./qrService.js";
import { buildInvoicePrintPages } from "./invoicePrintTemplate.js";
import { syncSupportService } from './syncSupportService.js';
import { showNativeInvoicePrint } from './nativeInvoicePrintService.js';

var generationActive = false;
var activeOperationId = 0;

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function emitProgress(options, completed, total, message, invoiceNumber, percent) {
    if (options && typeof options.onProgress === 'function') {
        options.onProgress({
            completed: completed,
            total: total,
            percent: typeof percent === 'number' ? percent : completed / total * 100,
            message: message,
            invoiceNumber: invoiceNumber || ''
        });
    }
}

function getPaperFormat(settings) {
    var value = String(settings && (settings.printPaperSize || settings.paperSize) ? (settings.printPaperSize || settings.paperSize) : 'a4').toLowerCase();
    if (value === 'letter' || value === 'legal' || value === 'a3' || value === 'a5') {
        return value;
    }
    return 'a4';
}

function createPdf(settings, filename) {
    if (!window.jspdf || typeof window.jspdf.jsPDF !== 'function') {
        throw new Error('The local PDF renderer is not available.');
    }
    var pdf = new window.jspdf.jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: getPaperFormat(settings),
        compress: true,
        putOnlyUsedFonts: true
    });
    pdf.setProperties({
        title: filename,
        subject: 'Kyrgyz Organics combined invoice print job',
        creator: 'Kyrgyz Organics Invoice Program'
    });
    return pdf;
}

function getPageSize(pdf) {
    return {
        width: pdf.internal.pageSize.getWidth(),
        height: pdf.internal.pageSize.getHeight()
    };
}

function waitForImage(image) {
    if (image.alt === 'Payment QR') return waitForPaymentImage(image);
    if (image.complete && image.naturalWidth > 0) {
        if (typeof image.decode === 'function') {
            return image.decode().catch(function() {
                return undefined;
            });
        }
        return Promise.resolve();
    }
    return new Promise(function(resolve, reject) {
        var timeoutId = setTimeout(function() {
            reject(new Error('An invoice image did not finish loading.'));
        }, 20000);
        image.addEventListener('load', function() {
            clearTimeout(timeoutId);
            resolve();
        }, { once: true });
        image.addEventListener('error', function() {
            clearTimeout(timeoutId);
            reject(new Error('An invoice image failed to load.'));
        }, { once: true });
    });
}

async function waitForAssets(container) {
    var images = Array.prototype.slice.call(container.querySelectorAll('img'));
    // Flush layout before checking font readiness, including in a background tab.
    container.getBoundingClientRect();
    await Promise.all([document.fonts?.ready, ...images.map(waitForImage)]);
}

function createRenderHost(pageHtml) {
    var host = document.createElement('div');
    host.className = 'bulk-invoice-render-host';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;left:-12000px;top:0;width:210mm;height:296mm;overflow:hidden;background:#fff;z-index:-1;pointer-events:none;';
    host.innerHTML = pageHtml;
    var page = host.querySelector('.invoice-page');
    if (!page) {
        throw new Error('Invoice print template returned no page.');
    }
    page.style.display = 'block';
    page.style.position = 'relative';
    page.style.top = '0';
    page.style.transform = 'none';
    document.body.appendChild(host);
    return {
        host: host,
        page: page
    };
}

async function capturePage(pageHtml) {
    if (typeof window.html2canvas !== 'function') {
        throw new Error('The local invoice capture renderer is not available.');
    }
    var mounted = createRenderHost(pageHtml);
    try {
        await waitForAssets(mounted.host);
        var qrImage = mounted.host.querySelector('.invoice-qr-image');
        if (!qrImage || !qrImage.complete || qrImage.naturalWidth < 40) {
            throw new Error('The invoice QR image is missing or blank.');
        }
        var logo = mounted.page.querySelector('.invoice-company-logo');
        if (logo) {
            await decodeLogo(logo);
            // Keep layout in the clone and paint transparent pixels exactly once.
            logo.style.visibility = 'hidden';
        }
        var canvas = await window.html2canvas(mounted.page, {
            backgroundColor: '#ffffff',
            scale: 2,
            useCORS: true,
            allowTaint: false,
            // The print host is a sibling of the app. Skip the dashboard during capture.
            ignoreElements: function(element) { return element.id === 'app'; },
            logging: false,
            imageTimeout: 20000,
            width: mounted.page.scrollWidth,
            height: mounted.page.scrollHeight,
            windowWidth: mounted.page.scrollWidth,
            windowHeight: mounted.page.scrollHeight
        });
        if (logo) drawHeaderImage(canvas, mounted.page, logo, true);
        drawInvoiceQrOnCapture(canvas, mounted.page, qrImage);
        return canvas;
    } finally {
        mounted.host.remove();
    }
}

function drawInvoiceQrOnCapture(canvas, page, qrImage) {
    drawHeaderImage(canvas, page, qrImage, false);
}

function drawHeaderImage(canvas, page, image, smooth) {
    // html2canvas can omit decoded images inside the offscreen header.
    var pageBounds = page.getBoundingClientRect();
    var bounds = image.getBoundingClientRect();
    var scaleX = canvas.width / page.scrollWidth;
    var scaleY = canvas.height / page.scrollHeight;
    var context = canvas.getContext('2d');
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.imageSmoothingEnabled = smooth === true;
    context.drawImage(image, (bounds.left - pageBounds.left) * scaleX, (bounds.top - pageBounds.top) * scaleY, bounds.width * scaleX, bounds.height * scaleY);
    context.restore();
}

function addFullPage(pdf, canvas, hasPage) {
    if (hasPage) {
        pdf.addPage();
    }
    var size = getPageSize(pdf);
    var scale = Math.min(size.width / canvas.width, size.height / canvas.height);
    var width = canvas.width * scale || size.width;
    var height = canvas.height * scale || size.height;
    var image = canvas.toDataURL ? canvas.toDataURL('image/jpeg', 1) : canvas;
    pdf.addImage(image, 'JPEG', (size.width - width) / 2, (size.height - height) / 2, width, height, undefined, 'MEDIUM');
    return image;
}

function createRotatedHalfCanvas(sourceCanvas) {
    var halfCanvas = document.createElement('canvas');
    halfCanvas.width = sourceCanvas.height;
    halfCanvas.height = sourceCanvas.width;
    var context = halfCanvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, halfCanvas.width, halfCanvas.height);
    context.translate(halfCanvas.width, 0);
    context.rotate(Math.PI / 2);
    context.drawImage(sourceCanvas, 0, 0);
    return halfCanvas;
}

function addTwoUpSheet(pdf, firstCanvas, secondCanvas, hasPage) {
    if (hasPage) {
        pdf.addPage();
    }
    var size = getPageSize(pdf);
    var halfHeight = size.height / 2;
    var firstHalf = createRotatedHalfCanvas(firstCanvas);
    var scale = Math.min(size.width / firstHalf.width, halfHeight / firstHalf.height);
    var width = firstHalf.width * scale || size.width;
    var height = firstHalf.height * scale || halfHeight;
    var left = (size.width - width) / 2;
    var top = (halfHeight - height) / 2;
    // jsPDF serializes a canvas on every addImage, even for identical copies.
    if (secondCanvas === firstCanvas && firstHalf.toDataURL) {
        firstHalf = firstHalf.toDataURL('image/jpeg', 1);
    }
    pdf.addImage(firstHalf, 'JPEG', left, top, width, height, undefined, 'MEDIUM');
    if (secondCanvas) {
        var secondHalf = secondCanvas === firstCanvas ? firstHalf : createRotatedHalfCanvas(secondCanvas);
        pdf.addImage(secondHalf, 'JPEG', left, halfHeight + top, width, height, undefined, 'MEDIUM');
    }
    pdf.setDrawColor(220, 226, 218);
    pdf.setLineDashPattern([2, 2], 0);
    pdf.line(0, halfHeight, size.width, halfHeight);
    return firstHalf;
}

function yieldToBrowser() {
    return new Promise(function(resolve) {
        setTimeout(resolve, 0);
    });
}

function getInvoiceLabel(invoice) {
    return String(invoice && (invoice.invoiceNumber || invoice.id) ? (invoice.invoiceNumber || invoice.id) : 'Unknown invoice');
}

function validateInvoice(invoice, orderId) {
    if (!invoice) {
        throw new Error('Order ' + orderId + ' has no printable invoice.');
    }
    if (!invoice.id || !invoice.invoiceNumber || !Array.isArray(invoice.items)) {
        throw new Error('Invoice ' + getInvoiceLabel(invoice) + ' is missing required printable data.');
    }
}

async function loadPrintableInvoices(orderIds, loadErrors, invoiceSnapshots) {
    var snapshot = sessionDataStore.getInvoicesSnapshot();
    var cachedInvoices = snapshot && Array.isArray(snapshot.records)
        ? snapshot.records
        : sessionDataStore.getKnownInvoiceRecords();
    var byOrderId = {};
    var index = 0;
    while (index < cachedInvoices.length) {
        if (cachedInvoices[index] && cachedInvoices[index].orderId) {
            byOrderId[cachedInvoices[index].orderId] = cachedInvoices[index];
        }
        index = index + 1;
    }

    // A detail print uses the invoice already displayed, including recent edits.
    // Do not replace it with an older cached record or require another cloud read.
    var suppliedInvoices = Array.isArray(invoiceSnapshots) ? invoiceSnapshots : [];
    for (var suppliedInvoice of suppliedInvoices) {
        if (suppliedInvoice && orderIds.indexOf(suppliedInvoice.orderId) !== -1) {
            byOrderId[suppliedInvoice.orderId] = suppliedInvoice;
        }
    }

    var missingOrderIds = orderIds.filter(function(orderId) {
        return !byOrderId[orderId];
    });
    if (missingOrderIds.length > 0) {
        var loadedInvoices = [];
        try {
            loadedInvoices = await invoiceService.getInvoicesByOrderIds(missingOrderIds);
        } catch (loadError) {
            // Recover individually so a failed lookup cannot block cached invoices.
            if (!loadErrors) {
                throw loadError;
            }
            for (var missingOrderId of missingOrderIds) {
                try {
                    var loadedInvoice = await invoiceService.getInvoiceByOrderId(missingOrderId);
                    if (loadedInvoice) {
                        loadedInvoices.push(loadedInvoice);
                    }
                } catch (individualError) {
                    loadErrors[missingOrderId] = individualError.message;
                }
            }
        }
        index = 0;
        while (index < loadedInvoices.length) {
            if (loadedInvoices[index] && loadedInvoices[index].orderId) {
                byOrderId[loadedInvoices[index].orderId] = loadedInvoices[index];
                sessionDataStore.updateInvoiceRecord(loadedInvoices[index].id, loadedInvoices[index], 'bulk-print-load');
            }
            index = index + 1;
        }
    }

    return orderIds.map(function(orderId) {
        return byOrderId[orderId] || null;
    });
}

async function prepareInvoiceQr(invoice) {
    var preparedInvoice = invoice;
    if (!preparedInvoice.secureToken) {
        preparedInvoice = await qrService.ensureInvoiceToken(preparedInvoice);
    }
    preparedInvoice.invoiceQrDataUrl = await qrService.generateQrDataUrl(preparedInvoice, 300);
    if (!preparedInvoice.invoiceQrDataUrl) {
        throw new Error('Invoice ' + getInvoiceLabel(preparedInvoice) + ' QR generation failed.');
    }
    return preparedInvoice;
}

function buildFilename(count, layout) {
    var date = new Date().toISOString().slice(0, 10);
    var suffix = layout === 'two-up-portrait' ? '2-Up-Portrait' : 'Full';
    return 'Kyrgyz-Organics-Invoices-' + date + '-' + count + '-' + suffix + '.pdf';
}

function openPdfBlob(pdf, filename, previewWindow, images, layout, settings, warning) {
    if (!previewWindow || previewWindow.closed) {
        throw new Error('The print-preview tab was closed before the PDF was ready.');
    }
    var blob = pdf.output('blob');
    var doc = previewWindow.document;
    var size = getPageSize(pdf);
    var twoUp = layout === 'two-up-portrait';
    // Print the same JPEGs used in the PDF, without requiring a PDF viewer or
    // a download. Each pair is positioned inside one unbreakable sheet.
    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>${escapeHtml(filename)}</title><style>
        body{margin:0;background:#e9ede8;color:#20371c;font:15px system-ui}
        header{display:flex;align-items:center;justify-content:center;gap:16px;flex-wrap:wrap;
            background:white;position:sticky;top:0;z-index:1;padding:12px;border-bottom:1px solid #ccd6c8}
        button,a{font:inherit;font-weight:600;color:#24582c;cursor:pointer}
        button{background:#24582c;color:white;border:0;border-radius:6px;padding:9px 24px}
        button:disabled{opacity:.5;cursor:wait}
        section{position:relative;aspect-ratio:${size.width}/${size.height};max-width:${size.width}mm;
            margin:16px auto;background:white;break-inside:avoid;overflow:hidden}
        img{object-fit:contain;position:absolute;left:0;top:0;width:100%;height:${twoUp ? 50 : 100}%}
        img+img{top:50%;border-top:1px dashed #ccd6c8;box-sizing:border-box}
        @page{size:${getPaperFormat(settings)} portrait;margin:0}
        @media print{header{display:none}body{background:white}
            section{margin:0;width:100%;max-width:none;height:99.9vh;aspect-ratio:auto}
            section+section{break-before:page}}
        </style></head><body><header><button disabled onclick="print()">Print</button>
        <a>Download PDF</a><span>${images.length} ${images.length === 1 ? 'sheet' : 'sheets'} ${escapeHtml(warning)}</span>
        </header><main></main></body></html>`);
    doc.close();
    // The preview owns the URL until it closes, even if the app reloads.
    var blobUrl = previewWindow.URL.createObjectURL(blob);
    var link = doc.querySelector('a');
    link.download = filename;
    link.href = blobUrl;
    var main = doc.querySelector('main');
    images.forEach(function(image) {
        var sheet = doc.createElement('section');
        var first = doc.createElement('img');
        first.src = image;
        sheet.appendChild(first);
        if (twoUp) sheet.appendChild(first.cloneNode());
        main.appendChild(sheet);
    });
    Promise.all(Array.from(doc.images, waitForImage)).then(function() {
        doc.querySelector('button').disabled = false;
    }).catch(function() {
        doc.querySelector('span').textContent = 'Preview unavailable. Download the PDF to print.';
    });
    return {
        blob: blob,
        filename: filename,
        url: blobUrl
    };
}

async function generateCombinedPdf(orderIds, layout, context, options) {
    if (generationActive) {
        throw new Error('Another combined invoice PDF is already being prepared.');
    }
    generationActive = true;
    activeOperationId = activeOperationId + 1;
    var operationId = activeOperationId;
    var failedInvoices = [];
    var startedAt = Date.now();

    try {
        var loadErrors = {};
        emitProgress(options, 0, orderIds.length, 'Loading saved invoices', '', 0);
        var invoices = await loadPrintableInvoices(orderIds, loadErrors, options && options.invoiceSnapshots);
        // One lookup step, three steps per order (prepare, QR, render), one output step.
        var totalSteps = 2 + invoices.length * 3;

        var settings = await settingsService.getInvoiceSettings({ forPrint: true });
        var filename = buildFilename(invoices.length, layout);
        var desktopPrinting = typeof window !== 'undefined' && window.desktopApp && options && options.previewWindow;
        var pdf = desktopPrinting ? null : createPdf(settings, filename);
        var hasPdfPage = false;
        var completedInvoices = 0;
        var includedInvoices = [];
        var preparedPages = [];
        var brandingJob = new Map();
        var warnings = new Set();
        var sheetImages = [];
        var printLanguage = context && context.language ? context.language : 'en';
        var invoiceIndex = 0;

        while (invoiceIndex < invoices.length) {
            if (operationId !== activeOperationId) {
                throw new Error('This combined print operation is stale.');
            }
            var invoice = invoices[invoiceIndex];
            var previousPageCount = hasPdfPage && pdf ? pdf.getNumberOfPages() : 0;
            emitProgress(options, invoiceIndex, invoices.length, 'Preparing invoice', getInvoiceLabel(invoice), (1 + invoiceIndex * 3) / totalSteps * 100);
            try {
                if (loadErrors[orderIds[invoiceIndex]]) {
                    throw new Error(loadErrors[orderIds[invoiceIndex]]);
                }
                if (!invoice) {
                    // Save Order does not create an invoice. Use the same authorized
                    // preparation flow as normal Print, including offline snapshots.
                    var orderId = orderIds[invoiceIndex];
                    var orderRecords = options && options.orderSnapshots ? options.orderSnapshots : [];
                    var orderSnapshot = orderRecords.find(function findSelectedOrder(record) {
                        return record.id === orderId;
                    }) || null;
                    var prepared = await invoiceService.preparePrintableInvoice(orderId, orderSnapshot, {
                        source: 'orders-quick-print', preferCachedDependencies: true, invoiceSettings: settings
                    });
                    invoice = prepared && prepared.data ? prepared.data.invoice : null;
                    if (invoice && invoice.id) {
                        sessionDataStore.updateInvoiceRecord(invoice.id, invoice, 'quick-print-prepare');
                        sessionDataStore.updateOrderRecord(orderId, { invoiceGenerated: true, invoiceId: invoice.id }, 'quick-print-prepare');
                    }
                }
                validateInvoice(invoice, orderIds[invoiceIndex]);
                emitProgress(options, invoiceIndex, invoices.length, 'Generating QR code', getInvoiceLabel(invoice), (2 + invoiceIndex * 3) / totalSteps * 100);
                invoice = await prepareInvoiceQr(invoice);
                emitProgress(options, invoiceIndex, invoices.length, 'Rendering printable pages', getInvoiceLabel(invoice), (3 + invoiceIndex * 3) / totalSteps * 100);
                var printable = await preparePrintSettings(invoice, settings, brandingJob);
                if (printable.printWarning) warnings.add(printable.printWarning);
                var pages = buildInvoicePrintPages({
                    invoice: invoice,
                    settings: printable,
                    language: printLanguage,
                    currentPage: 1,
                    scale: 1,
                    showAllPages: true
                });
                if (pages.length === 0) {
                    throw new Error('No printable invoice pages were generated.');
                }
                var pageIndex = 0;
                while (!desktopPrinting && pageIndex < pages.length) {
                    var canvas = await capturePage(pages[pageIndex]);
                    if (layout === 'two-up-portrait') {
                        // Each invoice page needs an office and customer copy on the same sheet.
                        sheetImages.push(addTwoUpSheet(pdf, canvas, canvas, hasPdfPage));
                        hasPdfPage = true;
                    } else {
                        sheetImages.push(addFullPage(pdf, canvas, hasPdfPage));
                        hasPdfPage = true;
                    }
                    pageIndex = pageIndex + 1;
                    await yieldToBrowser();
                }
                completedInvoices = completedInvoices + 1;
                includedInvoices.push(invoice);
                if (desktopPrinting) {
                    preparedPages.push(pages);
                    hasPdfPage = true;
                }
            } catch (invoiceError) {
                failedInvoices.push((invoice ? getInvoiceLabel(invoice) : 'Order ' + orderIds[invoiceIndex]) + ': ' + invoiceError.message);
                try {
                    await syncSupportService.recordIssue({
                    source: 'print', id: invoice ? invoice.id : orderIds[invoiceIndex],
                    entityId: invoice ? invoice.id : orderIds[invoiceIndex],
                    entityType: invoice ? 'invoice' : 'order', action: 'quick-print',
                    status: 'needs_review', errorCode: invoiceError.code || 'print_preparation_failed',
                    message: invoiceError.message
                    }, context && context.currentUser ? context.currentUser.uid : '');
                } catch (supportError) {
                    console.warn('Could not save Quick Print diagnostics.', supportError);
                }
                // Remove every page of a failed invoice, including partially rendered ones.
                sheetImages.length = previousPageCount;
                while (pdf && pdf.getNumberOfPages() > previousPageCount) {
                    pdf.deletePage(pdf.getNumberOfPages());
                }
                hasPdfPage = desktopPrinting ? includedInvoices.length > 0 : previousPageCount > 0;
                if (pdf && !hasPdfPage) {
                    pdf.addPage();
                }
            }
            invoiceIndex = invoiceIndex + 1;
            emitProgress(options, invoiceIndex, invoices.length, String(completedInvoices) + ' ready, ' + failedInvoices.length + ' skipped', getInvoiceLabel(invoice), (1 + invoiceIndex * 3) / totalSteps * 100);
        }

        if (!hasPdfPage) {
            throw new Error('No printable invoice pages were generated. ' + failedInvoices.join('; '));
        }

        // A delivery run must include every selected order before sending any paper.
        if (options.deliveryRun === true && failedInvoices.length > 0) {
            throw new Error('Delivery run stopped before printing. Correct these invoices and retry: ' + failedInvoices.join('; '));
        }

        filename = buildFilename(completedInvoices, layout);
        if (desktopPrinting) {
            var nativeResult = await showNativeInvoicePrint(options.previewWindow, includedInvoices, settings, {
                layout: layout, autoPrint: false, deliveryRun: options.deliveryRun === true, onConfirmed: options.onDesktopConfirmed,
                preparedPages: preparedPages, preparedLanguage: printLanguage,
                skippedInvoices: failedInvoices
            });
            return Object.assign({}, nativeResult, {
                nativePrint: true, invoiceCount: completedInvoices,
                failedInvoices: failedInvoices, includedInvoices: includedInvoices,
                layout: layout, durationMs: Date.now() - startedAt
            });
        }
        pdf.setProperties({ title: filename });
        var opened = openPdfBlob(pdf, filename, options ? options.previewWindow : null, sheetImages, layout, settings, Array.from(warnings).join(' '));
        console.info('[BULK_PRINT] completed', {
            invoiceCount: completedInvoices,
            layout: layout,
            durationMs: Date.now() - startedAt,
            failureStage: ''
        });
        return Object.assign({}, opened, {
            invoiceCount: completedInvoices,
            failedInvoices: failedInvoices,
            includedInvoices: includedInvoices,
            layout: layout,
            durationMs: Date.now() - startedAt
        });
    } catch (error) {
        console.error('[BULK_PRINT] failed', {
            invoiceCount: orderIds.length,
            layout: layout,
            durationMs: Date.now() - startedAt,
            failureStage: error && error.message ? error.message : 'unknown',
            failedInvoices: failedInvoices
        });
        if (options && options.previewWindow && !options.previewWindow.closed) {
            options.previewWindow.document.body.innerHTML = '<main style="font-family:Arial,sans-serif;max-width:720px;margin:60px auto;padding:24px;"><h1 style="color:#991b1b;">Combined PDF preparation failed</h1><p>' + escapeHtml(error.message) + '</p><p>No invoice was silently omitted. Return to the Orders tab, correct the listed invoice, and try again.</p></main>';
        }
        error.failedInvoices = failedInvoices;
        throw error;
    } finally {
        generationActive = false;
    }
}

function isGenerationActive() {
    return generationActive;
}

export const bulkInvoicePrintService = {
    generateCombinedPdf: generateCombinedPdf,
    loadPrintableInvoices: loadPrintableInvoices,
    isGenerationActive: isGenerationActive,
    buildFilename: buildFilename
};

export default bulkInvoicePrintService;
