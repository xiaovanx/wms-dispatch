// =====================================================================
// admin-pdf-parser.js
// Parser Koordinat X/Y Presisi untuk Label PDF Tokopedia PLUS & Shopee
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

// Parser khusus halaman Tokopedia PLUS / GoSend / Grab
function parseTokopediaPlusPage(lines, fullText, pageIndex) {
    // 1. Nomor Order -> masuk ke kolom Resi
    const orderNumMatch = fullText.match(/Nomor\s*Order\s*:\s*([A-Z0-9-]{8,25})/i)
        || fullText.match(/Order\s*ID\s*:\s*([A-Z0-9-]{8,25})/i);
    const awb = orderNumMatch ? orderNumMatch[1].trim().toUpperCase() : `TKP-${Date.now()}-${pageIndex}`;

    // 2. Kode Pengambilan -> masuk ke kolom No. Pesanan
    let kodePengambilan = '';
    const pickupLineIdx = lines.findIndex(l => /Kode\s*Pengambilan/i.test(l.text));
    if (pickupLineIdx !== -1) {
        // Cek apakah kodenya ada di baris yang sama setelah "Kode Pengambilan"
        const sameLineMatch = lines[pickupLineIdx].text.match(/Kode\s*Pengambilan\s+([A-Z0-9]{2,10}(?:\s+[A-Z0-9]{2,10})?)/i);
        if (sameLineMatch) {
            kodePengambilan = sameLineMatch[1].trim().toUpperCase();
        } else if (lines[pickupLineIdx + 1]) {
            // Atau tepat 1 baris di bawah "Kode Pengambilan"
            const nextLineTokens = lines[pickupLineIdx + 1].tokens.filter(t => t.x < 250);
            kodePengambilan = nextLineTokens.map(t => t.str).join(' ').trim().toUpperCase();
        }
    }

    // 3. Ekspedisi
    let eksp = 'INSTAN & SAMEDAY';
    if (/GOSEND|GOJEK/i.test(fullText)) eksp = 'GOTO LOG';
    else if (/GRAB/i.test(fullText)) eksp = 'INSTAN & SAMEDAY';

    // 4. Cari baris header tabel: "Product Name | SKU | Seller SKU | Qty"
    const headerIdx = lines.findIndex(l => /Product\s*Name/i.test(l.text) && /Qty/i.test(l.text));
    const results = [];

    if (headerIdx !== -1) {
        const headerTokens = lines[headerIdx].tokens;

        // Cari posisi X masing-masing kolom pada baris header
        let xSkuCol = null;
        let xSellerSkuCol = null;
        let xQtyCol = null;

        for (let i = 0; i < headerTokens.length; i++) {
            const t = headerTokens[i];
            const prev = headerTokens[i - 1];
            if (/^Seller$/i.test(t.str)) {
                xSellerSkuCol = t.x;
            } else if (/^Seller\s*SKU$/i.test(t.str)) {
                xSellerSkuCol = t.x;
            } else if (/^SKU$/i.test(t.str) && (!prev || !/^Seller$/i.test(prev.str))) {
                xSkuCol = t.x;
            } else if (/^Qty$/i.test(t.str)) {
                xQtyCol = t.x;
            }
        }

        // Default batas koordinat X jika header tergabung dalam 1 string panjang
        if (xSkuCol === null) xSkuCol = 230;
        if (xSellerSkuCol === null) xSellerSkuCol = 320;
        if (xQtyCol === null) xQtyCol = 410;

        // Telusuri baris-baris tepat di bawah header tabel hingga menyentuh footer ("tokopedia" / "Qty Total" / "Order ID")
        let currentItem = null;

        for (let r = headerIdx + 1; r < lines.length; r++) {
            const line = lines[r];
            if (/^(tokopedia|Qty\s*Total|Order\s*ID|Shop\s*:)/i.test(line.text)) break;

            // Kelompokkan token pada baris ini ke masing-masing kolom berdasarkan koordinat X
            const skuTokens = [];
            const sellerSkuTokens = [];
            const qtyTokens = [];
            const nameTokens = [];

            line.tokens.forEach(tok => {
                // Abaikan kata header jika ikut terulang
                if (/^(Product|Name|SKU|Seller|Qty)$/i.test(tok.str)) return;

                if (tok.x >= xQtyCol - 20) {
                    qtyTokens.push(tok.str);
                } else if (tok.x >= xSellerSkuCol - 25) {
                    sellerSkuTokens.push(tok.str);
                } else if (tok.x >= xSkuCol - 25) {
                    skuTokens.push(tok.str);
                } else {
                    nameTokens.push(tok.str);
                }
            });

            const skuVal = skuTokens.join('').trim().toUpperCase();
            const sellerSkuVal = sellerSkuTokens.join('').trim().toUpperCase();
            const qtyStr = qtyTokens.join('').trim();
            const qtyNum = parseInt(qtyStr, 10);

            // Jika baris ini memiliki angka Qty atau kode SKU baru -> baris item utama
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
                // Baris lanjutan (wrapping) untuk Seller SKU atau SKU jika teksnya panjang turun ke baris bawah
                if (sellerSkuVal) currentItem.sellerSkuCol += sellerSkuVal;
                if (skuVal) currentItem.skuCol += skuVal;
            }
        }

        if (currentItem) results.push(currentItem);
    }

    if (results.length > 0) {
        return results.map(it => ({
            awb: it.awb,
            // Selalu ambil isi di bawah Seller SKU; jika kosong baru ambil isi di bawah SKU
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

// Parser khusus halaman Shopee Instan / Sameday (SPX Express / Anteraja Same Day)
function parseShopeeInstantPage(lines, fullText, pageIndex) {
    const noResiMatch = fullText.match(/No\.?\s*Resi\s*:\s*([A-Z0-9-]{8,25})/i);
    const noPesananMatch = fullText.match(/(?:No\.?\s*Pesanan|Pesanan)\s*:\s*([A-Z0-9-]{8,25})/i);

    const pesananCode = noPesananMatch ? noPesananMatch[1].trim().toUpperCase() : '';
    const awb = noResiMatch
        ? noResiMatch[1].trim().toUpperCase()
        : (pesananCode || `SHP-${Date.now()}-${pageIndex}`);

    let eksp = 'INSTAN & SAMEDAY';
    if (/SPX\s*EXPRESS/i.test(fullText)) eksp = 'SPX';
    else if (/anteraja/i.test(fullText)) eksp = 'ANTERAJA';
    else if (/GOSEND|GOJEK/i.test(fullText)) eksp = 'GOTO LOG';

    // Cari baris header tabel Shopee: "# | Nama Produk | SKU | Variasi | Qty"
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
        if (xVariasiCol === null) xVariasiCol = 300;
        if (xQtyCol === null) xQtyCol = 390;

        let currentItem = null;

        for (let r = headerIdx + 1; r < lines.length; r++) {
            const line = lines[r];
            if (/^(Pesan\s*:|Total\s*Qty)/i.test(line.text)) break;

            const skuTokens = [];
            const qtyTokens = [];

            line.tokens.forEach(tok => {
                if (/^(#|Nama|Produk|SKU|Variasi|Qty)$/i.test(tok.str)) return;

                if (tok.x >= xQtyCol - 18) {
                    qtyTokens.push(tok.str);
                } else if (tok.x >= xSkuCol - 18 && tok.x < xVariasiCol - 12) {
                    skuTokens.push(tok.str);
                }
            });

            const skuVal = skuTokens.join('').trim().toUpperCase();
            const qtyNum = parseInt(qtyTokens.join('').trim(), 10);

            // Jika baris memiliki angka Qty di kolom Qty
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
                // Lanjutan kode SKU jika terpotong ke baris bawahnya (misal "HL10(3+1)" terpecah 2 baris)
                currentItem.sku += skuVal;
            }
        }

        if (currentItem && currentItem.sku) results.push(currentItem);
    }

    if (results.length > 0) return results;

    // Fallback jika struktur header berbeda
    const codeFallback = fullText.match(/\b([A-Z]{2,6}\d*(?:\(\d+\+\d+\)|-[A-Z0-9]+|\d+))\b/i);
    return [{
        awb,
        sku: codeFallback ? codeFallback[1].toUpperCase() : 'CEK_SKU_PDF',
        qty: '1',
        eksp,
        orderNo: pesananCode
    }];
}

// Entry point utama saat user mengunggah file PDF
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

            const isTokopedia = /tokopedia\s*PLUS|Seller\s*SKU|Kode\s*Pengambilan|Nomor\s*Order/i.test(fullText);
            const parsedRows = isTokopedia
                ? parseTokopediaPlusPage(lines, fullText, p)
                : parseShopeeInstantPage(lines, fullText, p);

            parsedRows.forEach(row => {
                extractedLines.push(`${row.awb}\t${row.sku}\t${row.qty}\t${row.eksp}\t${row.orderNo}`);
            });
        }
    }

    document.getElementById('pdfPreviewBox').value = extractedLines.join('\n');
}