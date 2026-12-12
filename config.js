// ============================================================================
// KONFIGURASI SUPABASE & MESIN LOGIKA WMS DISPATCH
// ============================================================================

const RAW_SUPABASE_URL = 'https://eblblemojxwbwnriikxu.supabase.co/rest/v1/';
const RAW_SUPABASE_KEY = 'sb_publishable_NdUMeluouGfSnuENbxl8Kw_jcgXcPTk';

// Pembersih otomatis jika URL mengandung path tambahan atau spasi
function normalizeSupabaseUrl(raw) {
    let clean = String(raw || '').trim();
    // Jika user tidak sengaja copy URL dashboard (supabase.com/dashboard/project/ID)
    const dashMatch = clean.match(/supabase\.com\/dashboard\/project\/([a-z0-9]+)/i);
    if (dashMatch) {
        return `https://${dashMatch[1]}.supabase.co`;
    }
    // Ambil origin murni (https://xxxx.supabase.co) tanpa /rest/v1 atau trailing slash
    try {
        const u = new URL(clean);
        return u.origin;
    } catch (e) {
        return clean.replace(/\/+$/, '');
    }
}

const SUPABASE_URL = normalizeSupabaseUrl(RAW_SUPABASE_URL);
const SUPABASE_ANON_KEY = String(RAW_SUPABASE_KEY || '').trim();

// Inisialisasi Client Supabase
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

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

/**
 * Memecah string gabungan SKU huruf murni + angka (contoh: "XYZN1XYZO1XYZF5")
 * menjadi array terstruktur: [{sku: "XYZN", qty: 1}, {sku: "XYZO", qty: 1}, {sku: "XYZF", qty: 5}]
 */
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

/**
 * Membuat tampilan standar dari array items (contoh: "XYZT1XYZB2")
 */
function buildConvertedSkuLabel(items) {
    return items
        .filter(i => i.qty > 0)
        .map(i => `${i.sku.toUpperCase()}${i.qty}`)
        .join('');
}

/**
 * Membuat Kunci Kanonik berurutan abjad agar urutan terbalik tetap terbaca BENAR
 * Contoh: "XYZN1XYZO1XYZF5" -> "XYZF5|XYZN1|XYZO1"
 */
function buildCanonicalKey(items) {
    return [...items]
        .filter(i => i.qty > 0)
        .sort((a, b) => a.sku.localeCompare(b.sku))
        .map(i => `${i.sku.toUpperCase()}${i.qty}`)
        .join('|');
}

/**
 * Menerjemahkan kode SKU mentah (bisa huruf murni atau kode marketplace seperti XYZ662 / XYZ-005)
 * menggunakan kamus sku_mappings.
 * Mengembalikan { resolved: boolean, items: Array, unknownCode: string|null }
 */
function resolveSkuWithDictionary(rawSku, qty, mappingDict) {
    const code = String(rawSku || '').trim().toUpperCase();
    const numQty = parseInt(qty, 10) || 1;
    if (!code) return { resolved: false, items: [], unknownCode: 'KOSONG' };

    // 1. Cek di kamus sku_mappings terlebih dahulu
    if (mappingDict[code]) {
        const multiplied = mappingDict[code].mapped_items.map(item => ({
            sku: item.sku.toUpperCase(),
            qty: item.qty * numQty
        }));
        return { resolved: true, items: multiplied, unknownCode: null };
    }

    // 2. Jika murni huruf saja (misal dari Inputan Ana: XYZT, XYZB), langsung valid
    if (/^[A-Z]+$/.test(code)) {
        return { resolved: true, items: [{ sku: code, qty: numQty }], unknownCode: null };
    }

    // 3. Jika mengandung angka/simbol tapi belum ada di kamus -> tahan & beri notif
    return { resolved: false, items: [], unknownCode: code };
}

/**
 * Parser Spreadsheet (Inputan Ana & Excel Kilat) dengan logika Fill-Down sel kosong
 */
function parseSpreadsheetText(rawText, defaultSource = 'ANA', defaultCvPt = 'UMUM') {
    const lines = rawText.split(/\r?\n/).filter(line => line.trim() !== '');
    if (lines.length === 0) return [];

    // Deteksi pemisah (Tab dari copy-paste Excel/Sheets atau koma/titik koma)
    const delimiter = lines[0].includes('\t') ? '\t' : (lines[0].includes(';') ? ';' : ',');
    const rows = lines.map(l => l.split(delimiter).map(c => c.trim()));

    // Deteksi indeks kolom dari baris header (jika ada)
    let colIdx = { awb: -1, orderNo: -1, sku: -1, qty: -1, ekspedisi: -1, cvPt: -1, city: -1 };
    let startRow = 0;

    const firstRowLower = rows[0].map(c => c.toLowerCase());
    const hasHeader = firstRowLower.some(h => ['resi', 'awb', 'sku', 'qty', 'jml', 'jumlah'].includes(h));

    if (hasHeader) {
        startRow = 1;
        firstRowLower.forEach((h, idx) => {
            if (h.includes('resi') || h.includes('awb')) colIdx.awb = idx;
            else if (h.includes('pesanan') || h.includes('order')) colIdx.orderNo = idx;
            else if (h.includes('sku') || h.includes('produk')) colIdx.sku = idx;
            else if (h === 'qty' || h.includes('jml') || h.includes('jumlah')) colIdx.qty = idx;
            else if (h.includes('ekspedisi') || h.includes('kurir')) colIdx.ekspedisi = idx;
            else if (h.includes('cv') || h.includes('pt') || h.includes('toko')) colIdx.cvPt = idx;
            else if (h.includes('kota') || h.includes('alamat')) colIdx.city = idx;
        });
    } else {
        // Fallback urutan standar: Resi | SKU | Qty | Ekspedisi | (Opsional: No Pesanan | CV/PT)
        colIdx = { awb: 0, sku: 1, qty: 2, ekspedisi: 3, orderNo: 4, cvPt: 5, city: 6 };
    }

    const parsedRecords = [];
    let lastAwb = '';
    let lastOrderNo = '';
    let lastEkspedisi = '';
    let lastCvPt = defaultCvPt;
    let lastCity = '';

    for (let i = startRow; i < rows.length; i++) {
        const r = rows[i];
        const rawAwb = colIdx.awb >= 0 ? (r[colIdx.awb] || '').toUpperCase().replace(/\s+/g, '') : '';
        const rawOrder = colIdx.orderNo >= 0 ? (r[colIdx.orderNo] || '').toUpperCase() : '';
        const rawSku = colIdx.sku >= 0 ? (r[colIdx.sku] || '').toUpperCase() : '';
        const rawQty = colIdx.qty >= 0 ? parseInt(r[colIdx.qty], 10) : 1;
        const rawEksp = colIdx.ekspedisi >= 0 ? (r[colIdx.ekspedisi] || '').toUpperCase() : '';
        const rawCv = colIdx.cvPt >= 0 ? (r[colIdx.cvPt] || '').toUpperCase() : '';
        const rawCity = colIdx.city >= 0 ? (r[colIdx.city] || '').toUpperCase() : '';

        // Logika Fill-Down: Jika Resi kosong, warisi dari baris di atasnya
        if (rawAwb) {
            lastAwb = rawAwb;
            lastOrderNo = rawOrder || '';
            if (rawEksp) lastEkspedisi = rawEksp;
            if (rawCv) lastCvPt = rawCv;
            if (rawCity) lastCity = rawCity;
        } else {
            if (rawOrder) lastOrderNo = rawOrder;
            if (rawEksp) lastEkspedisi = rawEksp;
            if (rawCv) lastCvPt = rawCv;
        }

        if (!lastAwb || !rawSku) continue;

        parsedRecords.push({
            awb: lastAwb,
            order_number: lastOrderNo,
            raw_sku: rawSku,
            qty: isNaN(rawQty) || rawQty <= 0 ? 1 : rawQty,
            ekspedisi: lastEkspedisi || 'UMUM',
            cv_pt: lastCvPt || defaultCvPt,
            destination_city: lastCity || '',
            source: defaultSource
        });
    }

    return parsedRecords;
}
