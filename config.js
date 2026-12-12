// ============================================================================
// KONFIGURASI SUPABASE & MESIN LOGIKA WMS DISPATCH
// ============================================================================

const SUPABASE_URL = 'https://eblblemojxwbwnriikxu.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_NdUMeluouGfSnuENbxl8Kw_jcgXcPTk';

// Inisialisasi Client Supabase (Library dimuat via CDN di HTML)
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Helper: Ambil Tanggal Hari Ini Format YYYY-MM-DD (WIB / Lokal)
function getTodayStr() {
    const now = new Date();
    const offset = now.getTimezoneOffset() * 60000;
    return new Date(now.getTime() - offset).toISOString().split('T')[0];
}

// Helper: Ambil Tanggal Besok Format YYYY-MM-DD
function getTomorrowStr() {
    const now = new Date();
    now.setDate(now.getDate() + 1);
    const offset = now.getTimezoneOffset() * 60000;
    return new Date(now.getTime() - offset).toISOString().split('T')[0];
}

// ============================================================================
// MESIN PARSER & CANONICAL KEY (VALIDASI URUTAN BEBAS)
// ============================================================================

function parsePureSkuString(str) {
    if (!str) return [];
    const clean = str.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const regex = /([A-Z]+)(\d+)/g;
    const map = {};
    let match;

    while ((match = regex.exec(clean)) !== null) {
        const sku = match[1];
        const qty = parseInt(match[2], 10) || 0;
        if (qty > 0) {
            map[sku] = (map[sku] || 0) + qty;
        }
    }

    return Object.keys(map).map(sku => ({ sku, qty: map[sku] }));
}

function buildConvertedSkuLabel(items) {
    return items
        .filter(i => i.qty > 0)
        .map(i => `${i.sku.toUpperCase()}${i.qty}`)
        .join('');
}

function buildCanonicalKey(items) {
    return [...items]
        .filter(i => i.qty > 0)
        .sort((a, b) => a.sku.localeCompare(b.sku))
        .map(i => `${i.sku.toUpperCase()}${i.qty}`)
        .join('|');
}

function resolveSkuWithDictionary(rawSku, qty, mappingDict) {
    const code = String(rawSku || '').trim().toUpperCase();
    const numQty = parseInt(qty, 10) || 1;
    if (!code) return { resolved: false, items: [], unknownCode: 'KOSONG' };

    if (mappingDict[code]) {
        const multiplied = mappingDict[code].mapped_items.map(item => ({
            sku: item.sku.toUpperCase(),
            qty: item.qty * numQty
        }));
        return { resolved: true, items: multiplied, unknownCode: null };
    }

    if (/^[A-Z]+$/.test(code)) {
        return { resolved: true, items: [{ sku: code, qty: numQty }], unknownCode: null };
    }

    return { resolved: false, items: [], unknownCode: code };
}

/**
 * Parser Spreadsheet (Inputan Ana & Excel Kilat)
 * - WAJIB memiliki baris Header (No. Pesanan, Resi, SKU, Qty, Ekspedisi, CV/PT, dll.)
 * - Mendukung mode CV/PT 'AUTO' (membaca langsung dari kolom CV/PT spreadsheet)
 * - Fill-Down otomatis untuk sel kosong di bawah Resi induk
 */
function parseSpreadsheetText(rawText, defaultSource = 'ANA', defaultCvPt = 'AUTO') {
    const lines = rawText.split(/\r?\n/).filter(line => line.trim() !== '');
    if (lines.length < 2) {
        throw new Error('Data minimal harus terdiri dari 1 baris Header dan 1 baris isi data.');
    }

    const delimiter = lines[0].includes('\t') ? '\t' : (lines[0].includes(';') ? ';' : ',');
    const rows = lines.map(l => l.split(delimiter).map(c => c.trim()));

    let colIdx = { awb: -1, orderNo: -1, sku: -1, qty: -1, ekspedisi: -1, cvPt: -1, city: -1 };
    const headerRow = rows[0].map(c => c.toLowerCase().replace(/\./g, ' ').trim());

    headerRow.forEach((h, idx) => {
        if (h.includes('resi') || h.includes('awb') || h.includes('tracking')) colIdx.awb = idx;
        else if (h.includes('pesanan') || h.includes('order')) colIdx.orderNo = idx;
        else if (h.includes('sku') || h.includes('produk') || h.includes('barang')) colIdx.sku = idx;
        else if (h === 'qty' || h.includes('jml') || h.includes('jumlah')) colIdx.qty = idx;
        else if (h.includes('ekspedisi') || h.includes('kurir') || h.includes('jasa')) colIdx.ekspedisi = idx;
        else if (h === 'cv' || h === 'pt' || h.includes('cv') || h.includes('pt') || h.includes('entitas') || h.includes('toko')) colIdx.cvPt = idx;
        else if (h.includes('kota') || h.includes('alamat') || h.includes('tujuan')) colIdx.city = idx;
    });

    // Validasi wajib header
    if (colIdx.awb === -1 || colIdx.sku === -1) {
        throw new Error(
            'Header wajib disertakan pada baris pertama!\n' +
            'Pastikan minimal ada kolom header: "Resi" dan "SKU" (disarankan lengkap: No. Pesanan | Resi | SKU | Qty | Ekspedisi | CV/PT).'
        );
    }

    const isAutoCv = !defaultCvPt || defaultCvPt.toUpperCase() === 'AUTO';
    const fallbackCv = isAutoCv ? 'UMUM' : defaultCvPt.toUpperCase();

    const parsedRecords = [];
    let lastAwb = '';
    let lastOrderNo = '';
    let lastEkspedisi = '';
    let lastCvPt = fallbackCv;
    let lastCity = '';

    for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        const rawAwb = colIdx.awb >= 0 ? (r[colIdx.awb] || '').toUpperCase().replace(/\s+/g, '') : '';
        const rawOrder = colIdx.orderNo >= 0 ? (r[colIdx.orderNo] || '').toUpperCase() : '';
        const rawSku = colIdx.sku >= 0 ? (r[colIdx.sku] || '').toUpperCase() : '';
        const rawQty = colIdx.qty >= 0 ? parseInt(r[colIdx.qty], 10) : 1;
        const rawEksp = colIdx.ekspedisi >= 0 ? (r[colIdx.ekspedisi] || '').toUpperCase() : '';
        const rawCv = colIdx.cvPt >= 0 ? (r[colIdx.cvPt] || '').toUpperCase() : '';
        const rawCity = colIdx.city >= 0 ? (r[colIdx.city] || '').toUpperCase() : '';

        // Logika Fill-Down: Jika Resi baru muncul, reset konteks paket; jika Resi kosong, warisi dari atas
        if (rawAwb) {
            lastAwb = rawAwb;
            lastOrderNo = rawOrder || '';
            lastEkspedisi = rawEksp || 'UMUM';
            lastCvPt = rawCv ? rawCv : fallbackCv;
            lastCity = rawCity || '';
        } else {
            if (rawOrder) lastOrderNo = rawOrder;
            if (rawEksp) lastEkspedisi = rawEksp;
            if (rawCv) lastCvPt = rawCv;
            if (rawCity) lastCity = rawCity;
        }

        if (!lastAwb || !rawSku) continue;

        parsedRecords.push({
            awb: lastAwb,
            order_number: lastOrderNo,
            raw_sku: rawSku,
            qty: isNaN(rawQty) || rawQty <= 0 ? 1 : rawQty,
            ekspedisi: lastEkspedisi || 'UMUM',
            cv_pt: lastCvPt || fallbackCv,
            destination_city: lastCity || '',
            source: defaultSource
        });
    }

    return parsedRecords;
}
