// =====================================================================
// admin-pdf-parser.js
// Parser Adaptif 3-Lapis untuk Label PDF (Tokopedia PLUS, Shopee, TikTok, dll.)
// =====================================================================

if (typeof pdfjsLib !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

function extractStructuredLinesFromPage(contentItems) {
    const tokens = contentItems
        .map(it => ({
            str: window.normalizePdfHomoglyphs(it.str || '').trim(),
            x: it.transform[4],
            y: it.transform[5],
            w: it.width || 0
        }))
        .filter(t => t.str.length > 0);

    tokens.sort((a, b) => {
        if (Math.abs(b.y - a.y) > 4) return b.y - a.y;
        return a.x - b.x;
    });

    const lines = [];
    for (const tok of tokens) {
        const existingLine = lines.find(l => Math.abs(l.y - tok.y) <= 4);
        if (existingLine) {
            existingLine.tokens.push(tok);
        } else {
            lines.push({ y: tok.y, tokens: [tok] });
        }
    }

    lines.forEach(l => {
        l.tokens.sort((a, b) => a.x - b.x);
        l.text = l.tokens.map(t => t.str).join(' ');
    });

    return lines;
}

function cleanExtractedSkuToken(rawSkuStr) {
    let s = String(rawSkuStr || '').trim().toUpperCase();
    if (!s) return '';

    // 1. Potong tepat setelah pola kurung promo seperti HL50(2+1) atau HL10(3+1)
    const parenMatch = s.match(/^([A-Z0-9._-]+\(\d+\+\d+\))/);
    if (parenMatch) return parenMatch[1];

    // 2. Jika ada spasi diikuti teks variasi (2 GRATIS 1, HEMAT, PCS, PAKET), ambil blok kode pertama
    const firstWord = s.split(/\s+/)[0];
    if (firstWord && /^[A-Z0-9._()-]{2,25}$/.test(firstWord)) {
        return firstWord;
    }

    return s;
}

// =====================================================================
// TIPE 1: TOKOPEDIA PLUS / TIKTOK SHOP (Format Seller SKU + Nomor Order)
// =====================================================================
function parseTokopediaOrTiktokPage(lines, fullText, pageIndex) {
    const orderNumMatch = fullText.match(/Nomor\s*Order\s*:\s*([A-Z0-9-]{8,25})/i)
        || fullText.match(/Order\s*ID\s*:\s*([A-Z0-9-]{8,25})/i);
    const awb = orderNumMatch ? orderNumMatch[1].trim().toUpperCase() : `TKP-${Date.now()}-${pageIndex}`;

    let kodePengambilan = '';
    const orMatch = fullText.match(/Kode\s*Pengambilan[\s:A-Z0-9]{0,12}?\b(OR\d{3,10})\b/i);
    if (orMatch) {
        kodePengambilan = orMatch[1].trim().toUpperCase();
    } else {
        const pickupLineIdx = lines.findIndex(l => /Kode\s*Pengambilan/i.test(l.text));
        if (pickupLineIdx !== -1 && lines[pickupLineIdx + 1]) {
            const candidate = lines[pickupLineIdx + 1].tokens
                .filter(t => t.x < 220 && !/Penerima|Pengirim/i.test(t.str))
                .map(t => t.str).join(' ').trim().toUpperCase();
            if (candidate.length <= 15 && !/PENERIMA|PENGIRIM/i.test(candidate)) {
                kodePengambilan = candidate;
            }
        }
    }

    const eksp = 'INSTAN & SAMEDAY';
    const headerIdx = lines.findIndex(l => /Product\s*Name/i.test(l.text) && /Qty/i.test(l.text));
    const results = [];

    if (headerIdx !== -1) {
        const headerTokens = lines[headerIdx].tokens;
        let xSkuCol = null;
        let xSellerSkuCol = null;
        let xQtyCol = null;

        for (let i = 0; i < headerTokens.length; i++) {
            const t = headerTokens[i];
            const prev = headerTokens[i - 1];
            if (/^Seller/i.test(t.str)) {
                xSellerSkuCol = t.x;
            } else if (/^SKU$/i.test(t.str) && (!prev || !/^Seller$/i.test(prev.str))) {
                xSkuCol = t.x;
            } else if (/^Qty$/i.test(t.str)) {
                xQtyCol = t.x;
            }
        }

        if (xSkuCol === null) xSkuCol = 230;
        if (xSellerSkuCol === null) xSellerSkuCol = 320;
        if (xQtyCol === null) xQtyCol = 410;

        let currentItem = null;

        for (let r = headerIdx + 1; r < lines.length; r++) {
            const line = lines[r];
            if (/^(tokopedia|tiktok|Qty\s*Total|Order\s*ID|Shop\s*:)/i.test(line.text)) break;

            const skuTokens = [];
            const sellerSkuTokens = [];
            const qtyTokens = [];

            line.tokens.forEach(tok => {
                if (/^(Product|Name|SKU|Seller|Qty)$/i.test(tok.str)) return;

                if (tok.x >= xQtyCol - 18) {
                    qtyTokens.push(tok.str);
                } else if (tok.x >= xSellerSkuCol - 22) {
                    sellerSkuTokens.push(tok.str);
                } else if (tok.x >= xSkuCol - 22) {
                    skuTokens.push(tok.str);
                }
            });

            const skuVal = cleanExtractedSkuToken(skuTokens.join(''));
            const sellerSkuVal = cleanExtractedSkuToken(sellerSkuTokens.join(''));
            const qtyNum = parseInt(qtyTokens.join('').trim(), 10);

            if (!isNaN(qtyNum) && qtyNum > 0) {
                if (currentItem) results.push(currentItem);
                currentItem = {
                    awb,
                    skuCol: skuVal,
                    sellerSkuCol: sellerSkuVal,
                    qty: String(qtyNum),
                    eksp,
                    orderNo: kodePengambilan
                };
            } else if (currentItem) {
                if (sellerSkuVal) currentItem.sellerSkuCol += sellerSkuVal;
                if (skuVal) currentItem.skuCol += skuVal;
            }
        }

        if (currentItem) results.push(currentItem);
    }

    if (results.length > 0) {
        return results.map(it => ({
            awb: it.awb,
            sku: it.sellerSkuCol || it.skuCol || 'CEK_SKU_TKP',
            qty: it.qty || '1',
            eksp: it.eksp,
            orderNo: it.orderNo
        }));
    }

    return [{
        awb,
        sku: 'CEK_SKU_TKP',
        qty: '1',
        eksp,
        orderNo: kodePengambilan
    }];
}

// =====================================================================
// TIPE 2: SHOPEE (ANTERAJA SAME DAY & SPX EXPRESS INSTANT/SAMEDAY)
// =====================================================================
function parseShopeeLabelPage(lines, fullText, pageIndex) {
    const noResiMatch = fullText.match(/No\.?\s*Resi\s*:\s*([A-Z0-9-]{8,25})/i);
    const noPesananMatch = fullText.match(/(?:No\.?\s*Pesanan|Pesanan)\s*:\s*([A-Z0-9-]{8,25})/i);

    const pesananCode = noPesananMatch ? noPesananMatch[1].trim().toUpperCase() : '';
    const awb = noResiMatch
        ? noResiMatch[1].trim().toUpperCase()
        : (pesananCode || `SHP-${Date.now()}-${pageIndex}`);

    const eksp = 'INSTAN & SAMEDAY';
    const headerIdx = lines.findIndex(l => /Nama\s*Produk/i.test(l.text) && /Qty/i.test(l.text));
    const results = [];

    if (headerIdx !== -1) {
        const headerTokens = lines[headerIdx].tokens;
        let xSkuCol = null;
        let xVariasiCol = null;
        let xQtyCol = null;

        headerTokens.forEach(t => {
            if (/^SKU$/i.test(t.str)) xSkuCol = t.x;
            else if (/^Variasi$/i.test(t.str)) xVariasiCol = t.x;
            else if (/^Qty$/i.test(t.str)) xQtyCol = t.x;
        });

        if (xSkuCol === null) xSkuCol = 210;
        if (xVariasiCol === null) xVariasiCol = 285;
        if (xQtyCol === null) xQtyCol = 390;

        let currentItem = null;

        for (let r = headerIdx + 1; r < lines.length; r++) {
            const line = lines[r];
            if (/^(Pesan\s*:|Total\s*Qty|COD\s*:)/i.test(line.text)) break;

            const skuTokens = [];
            const qtyTokens = [];

            line.tokens.forEach(tok => {
                if (/^(#|Nama|Produk|SKU|Variasi|Qty)$/i.test(tok.str)) return;

                if (tok.x >= xQtyCol - 15) {
                    qtyTokens.push(tok.str);
                } else if (tok.x >= xSkuCol - 15 && tok.x < xVariasiCol - 12) {
                    skuTokens.push(tok.str);
                }
            });

            const skuVal = cleanExtractedSkuToken(skuTokens.join(' '));
            const qtyNum = parseInt(qtyTokens.join('').trim(), 10);

            if (!isNaN(qtyNum) && qtyNum > 0) {
                if (currentItem && currentItem.sku) results.push(currentItem);
                currentItem = {
                    awb,
                    sku: skuVal,
                    qty: String(qtyNum),
                    eksp,
                    orderNo: pesananCode
                };
            } else if (currentItem && skuVal) {
                if (/^[A-Z0-9()._-]+$/.test(skuVal) && !/GRATIS|HEMAT|PCS|PAKET/i.test(skuVal)) {
                    currentItem.sku = cleanExtractedSkuToken(currentItem.sku + skuVal);
                }
            }
        }

        if (currentItem && currentItem.sku) results.push(currentItem);
    }

    if (results.length > 0) return results;

    // Fallback Lapis 2: Jika header tabel Shopee berubah total di masa depan, cari pola SKU langsung
    const codeFallback = fullText.match(/\b([A-Z]{2,6}\d*(?:\(\d+\+\d+\)|-[A-Z0-9]+))\b/i);
    return [{
        awb,
        sku: codeFallback ? codeFallback[1].toUpperCase() : 'CEK_SKU_SHP',
        qty: '1',
        eksp,
        orderNo: pesananCode
    }];
}

function detectPdfLabelPlatform(fullText) {
    if (/Shopee|Nama\s*Produk|No\.?\s*Pesanan\s*:|Pesanan\s*:/i.test(fullText)) {
        return 'SHOPEE';
    }
    if (/tokopedia|tiktok|Product\s*Name|Seller\s*SKU|Nomor\s*Order\s*:/i.test(fullText)) {
        return 'TOKOPEDIA';
    }
    return 'SHOPEE';
}

async function handlePdfUpload(event) {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const sumEl = document.getElementById('pdfExtractionSummary');
    if (sumEl) sumEl.textContent = '⏳ Membaca & mengekstrak label PDF...';

    try {
        const extractedLines = ['Resi\tSKU\tQty\tEkspedisi\tNo. Pesanan'];
        let totalPages = 0;

        for (const file of files) {
            const buf = await file.arrayBuffer();
            const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
            totalPages += pdf.numPages;

            for (let p = 1; p <= pdf.numPages; p++) {
                const page = await pdf.getPage(p);
                const content = await page.getTextContent();
                const lines = extractStructuredLinesFromPage(content.items);
                const fullText = lines.map(l => l.text).join(' ');

                const platform = detectPdfLabelPlatform(fullText);
                const parsedRows = platform === 'TOKOPEDIA'
                    ? parseTokopediaOrTiktokPage(lines, fullText, p)
                    : parseShopeeLabelPage(lines, fullText, p);

                parsedRows.forEach(row => {
                    extractedLines.push(`${row.awb}\t${row.sku}\t${row.qty}\t${row.eksp}\t${row.orderNo}`);
                });
            }
        }

        document.getElementById('pdfPreviewBox').value = extractedLines.join('\n');
        const totalItems = extractedLines.length - 1;
        if (sumEl) {
            sumEl.textContent = `✅ Terbaca ${totalItems} item dari ${totalPages} halaman (${files.length} file PDF)`;
        }
        if (typeof showAdminToast === 'function') {
            showAdminToast(`📄 PDF selesai diekstrak (${totalItems} baris). Klik "Simpan Hasil PDF" untuk memproses.`);
        }
    } catch (err) {
        if (sumEl) sumEl.textContent = '❌ Gagal membaca PDF: ' + err.message;
        alert('Gagal membaca file PDF: ' + err.message);
    }
}
