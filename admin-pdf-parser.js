// =====================================================================
// admin-pdf-parser.js
// Parser Koordinat X/Y & Pemetaan Spesifik per Format Label PDF:
// 1. Tokopedia PLUS (Nomor Order + Kode Pengambilan + Seller SKU)
// 2. Shopee Anteraja Same Day (No. Resi + No. Pesanan + SKU)
// 3. Shopee SPX Instant/Sameday (No. Pesanan sebagai Resi + SKU)
// =====================================================================

function normalizePdfHomoglyphs(str) {
    const map = {
        'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Ι': 'I',
        'Κ': 'K', 'Μ': 'M', 'Ν': 'N', 'Ο': 'O', 'Ρ': 'P', 'Τ': 'T',
        'Υ': 'Y', 'Χ': 'X', 'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K',
        'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'Х': 'X'
    };
    return String(str || '').replace(/[ΑΒΕΖΗΙΚΜΝΟΡΤΥΧАВЕКМНОРСТХ]/g, ch => map[ch] || ch);
}

// Mengelompokkan item pdf.js menjadi baris-baris berdasarkan koordinat Y
function extractStructuredLinesFromPage(contentItems) {
    const tokens = contentItems
        .map(it => ({
            str: normalizePdfHomoglyphs(it.str || '').trim(),
            x: it.transform[4],
            y: it.transform[5],
            w: it.width || 0
        }))
        .filter(t => t.str.length > 0);

    // Urutkan dari atas ke bawah (Y descending), lalu kiri ke kanan (X ascending)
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

// Membersihkan teks variasi yang menempel di sebelah SKU Shopee
// Contoh: "HL50(2+1) 2 GRATIS 1 HEMAT" -> "HL50(2+1)", "JLP-1" -> "JLP-1"
function cleanShopeeExtractedSku(rawSkuStr) {
    let s = String(rawSkuStr || '').trim().toUpperCase();
    if (!s) return '';

    // 1. Jika ada pola kurung promo di akhir kode SKU seperti HL50(2+1) atau HL10(3+1)
    const parenMatch = s.match(/^([A-Z0-9._-]+\(\d+\+\d+\))/);
    if (parenMatch) return parenMatch[1];

    // 2. Jika ada spasi diikuti kata-kata variasi (misal "2 GRATIS 1", "HEMAT", "PAKET", "BOTOL")
    const firstWord = s.split(/\s+/)[0];
    if (firstWord && /^[A-Z0-9._()-]{2,25}$/.test(firstWord)) {
        return firstWord;
    }

    return s;
}

// =====================================================================
// TIPE 1: TOKOPEDIA PLUS / GOSEND / GRAB
// =====================================================================
function parseTokopediaPlusPage(lines, fullText, pageIndex) {
    // 1. Nomor Order -> masuk ke kolom Resi
    const orderNumMatch = fullText.match(/Nomor\s*Order\s*:\s*([A-Z0-9-]{8,25})/i)
        || fullText.match(/Order\s*ID\s*:\s*([A-Z0-9-]{8,25})/i);
    const awb = orderNumMatch ? orderNumMatch[1].trim().toUpperCase() : `TKP-${Date.now()}-${pageIndex}`;

    // 2. Kode Pengambilan -> masuk ke kolom No. Pesanan (hanya ambil kode ORxxxx)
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

    // 3. Cari baris header tabel: "Product Name | SKU | Seller SKU | Qty"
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
            if (/^(tokopedia|Qty\s*Total|Order\s*ID|Shop\s*:)/i.test(line.text)) break;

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

            const skuVal = skuTokens.join('').trim().toUpperCase();
            const sellerSkuVal = sellerSkuTokens.join('').trim().toUpperCase();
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
    // 1. Cek No. Resi (ada di Anteraja Same Day, misal: 11004811666785)
    const noResiMatch = fullText.match(/No\.?\s*Resi\s*:\s*([A-Z0-9-]{8,25})/i);
    // 2. Cek No. Pesanan (ada di semua label Shopee, misal: 261212NA790RDR)
    const noPesananMatch = fullText.match(/(?:No\.?\s*Pesanan|Pesanan)\s*:\s*([A-Z0-9-]{8,25})/i);

    const pesananCode = noPesananMatch ? noPesananMatch[1].trim().toUpperCase() : '';
    // Jika Anteraja Same Day -> Resi = No. Resi, No. Pesanan = No. Pesanan
    // Jika SPX Express Instant/Sameday (tanpa No. Resi) -> Resi = No. Pesanan, No. Pesanan = No. Pesanan
    const awb = noResiMatch
        ? noResiMatch[1].trim().toUpperCase()
        : (pesananCode || `SHP-${Date.now()}-${pageIndex}`);

    const eksp = 'INSTAN & SAMEDAY';

    // 3. Cari baris header tabel Shopee: "# | Nama Produk | SKU | Variasi | Qty"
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
            // Berhenti saat menyentuh footer Shopee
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

            const skuVal = cleanShopeeExtractedSku(skuTokens.join(' '));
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
                // Gabungkan hanya jika baris berikutnya adalah lanjutan kode SKU (bukan teks variasi)
                if (/^[A-Z0-9()._-]+$/.test(skuVal) && !/GRATIS|HEMAT|PCS|PAKET/i.test(skuVal)) {
                    currentItem.sku = cleanShopeeExtractedSku(currentItem.sku + skuVal);
                }
            }
        }

        if (currentItem && currentItem.sku) results.push(currentItem);
    }

    if (results.length > 0) return results;

    // Fallback regex khusus format kode SKU seperti HL10(3+1), HL50(2+1), JLP-1
    const codeFallback = fullText.match(/\b([A-Z]{2,6}\d*(?:\(\d+\+\d+\)|-[A-Z0-9]+))\b/i);
    return [{
        awb,
        sku: codeFallback ? codeFallback[1].toUpperCase() : 'CEK_SKU_SHP',
        qty: '1',
        eksp,
        orderNo: pesananCode
    }];
}

// =====================================================================
// DETEKTOR FORMAT HALAMAN PDF & ENTRY POINT UPLOAD
// =====================================================================
function detectPdfLabelPlatform(fullText) {
    // 1. Shopee (baik Anteraja Same Day maupun SPX Instant/Sameday) selalu punya "Shopee" atau "Nama Produk" + "No. Pesanan" / "Pesanan:"
    if (/Shopee|Nama\s*Produk|No\.?\s*Pesanan\s*:|Pesanan\s*:/i.test(fullText)) {
        return 'SHOPEE';
    }
    // 2. Tokopedia PLUS selalu punya "tokopedia" atau "Product Name" + "Seller SKU" / "Nomor Order:"
    if (/tokopedia|Product\s*Name|Seller\s*SKU|Nomor\s*Order\s*:/i.test(fullText)) {
        return 'TOKOPEDIA';
    }
    return 'SHOPEE';
}

async function handlePdfUpload(event) {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const extractedLines = ['Resi\tSKU\tQty\tEkspedisi\tNo. Pesanan'];

    for (const file of files) {
        const buf = await file.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data: buf }).promise;

        for (let p = 1; p <= pdf.numPages; p++) {
            const page = await pdf.getPage(p);
            const content = await page.getTextContent();
            const lines = extractStructuredLinesFromPage(content.items);
            const fullText = lines.map(l => l.text).join(' ');

            const platform = detectPdfLabelPlatform(fullText);
            const parsedRows = platform === 'TOKOPEDIA'
                ? parseTokopediaPlusPage(lines, fullText, p)
                : parseShopeeLabelPage(lines, fullText, p);

            parsedRows.forEach(row => {
                extractedLines.push(`${row.awb}\t${row.sku}\t${row.qty}\t${row.eksp}\t${row.orderNo}`);
            });
        }
    }

    document.getElementById('pdfPreviewBox').value = extractedLines.join('\n');
}
