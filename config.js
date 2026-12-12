// ============================================================================
// KONFIGURASI SUPABASE & MESIN LOGIKA WMS DISPATCH
// ============================================================================

const SUPABASE_URL = 'https://eblblemojxwbwnriikxu.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_NdUMeluouGfSnuENbxl8Kw_jcgXcPTk';

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

function getTodayStr() {
    const now = new Date();
    const offset = now.getTimezoneOffset() * 60000;
    return new Date(now.getTime() - offset).toISOString().split('T')[0];
}

function getTomorrowStr() {
    const now = new Date();
    now.setDate(now.getDate() + 1);
    const offset = now.getTimezoneOffset() * 60000;
    return new Date(now.getTime() - offset).toISOString().split('T')[0];
}

// ============================================================================
// HELPER NORMALISASI EKSPEDISI (DUAL-MODE)
// ============================================================================

function isInstantOrSameday(rawEksp) {
    const e = String(rawEksp || '').toUpperCase();
    return /(INSTAN|INSTANT|SAMEDAY|SAME\s*DAY|GOSEND|GOJEK|GRAB)/.test(e);
}

/**
 * Mode 1: Untuk Progress Bar, Monitor, Pivot & Handover
 * Menggabungkan seluruh kurir Instan & Sameday menjadi satu kelompok: 'INSTAN & SAMEDAY'
 */
function normalizeDispatchEkspedisi(rawEksp) {
    const e = String(rawEksp || '').toUpperCase().trim();
    if (!e || e === 'UMUM') return 'UMUM';
    if (isInstantOrSameday(e)) return 'INSTAN & SAMEDAY';
    if (e.includes('ANTER')) return 'ANTERAJA';
    if (e.includes('JNT') || e.includes('J&T')) return 'JNT';
    if (e.includes('SPX') || e.includes('SHOPEE')) return 'SPX';
    if (e.includes('SICEPAT')) return 'SICEPAT';
    if (e.includes('NINJA')) return 'NINJA';
    if (e.includes('JNE')) return 'JNE';
    if (e.includes('ID EXPRESS') || e.includes('IDEXPRESS')) return 'ID EXPRESS';
    return e;
}

/**
 * Mode 2: Untuk Laporan Ekspedisi & Sebaran Alamat
 * Tidak menggabungkan ke 'INSTAN & SAMEDAY', melainkan menggabungkan ke Induk Kurir
 * Contoh: ANTERAJA, ANTERAJA SAMEDAY, ANTER AJA REGULER -> ANTERAJA
 */
function normalizeReportBaseCourier(rawEksp) {
    const e = String(rawEksp || '').toUpperCase().trim();
    if (!e || e === 'UMUM') return 'UMUM';
    if (e.includes('ANTER')) return 'ANTERAJA';
    if (e.includes('SPX') || e.includes('SHOPEE')) return 'SPX / SHOPEE';
    if (e.includes('GOSEND') || e.includes('GOJEK')) return 'GOJEK / GOSEND';
    if (e.includes('GRAB')) return 'GRAB';
    if (e.includes('JNT') || e.includes('J&T')) return 'JNT';
    if (e.includes('SICEPAT')) return 'SICEPAT';
    if (e.includes('NINJA')) return 'NINJA';
    if (e.includes('JNE')) return 'JNE';
    if (e.includes('ID EXPRESS') || e.includes('IDEXPRESS')) return 'ID EXPRESS';
    return e;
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
 * - WAJIB memiliki baris Header (No. Pesanan, Resi, SKU, Qty, Ekspedisi, CV/PT, Alamat/Kota)
 * - Reguler: Patokan utama adalah RESI (beda No. Pesanan tetap digabung jika Resi sama)
 * - Instan/Sameday: Jika Resi kosong/tidak ada, gunakan No. Pesanan sebagai identitas paket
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
        else if (h.includes('kota') || h.includes('alamat') || h.includes('tujuan') || h.includes('kab') || h.includes('kec')) colIdx.city = idx;
    });

    if ((colIdx.awb === -1 && colIdx.orderNo === -1) || colIdx.sku === -1) {
        throw new Error(
            'Header wajib disertakan pada baris pertama!\n' +
            'Pastikan minimal ada kolom header: "Resi" (atau "No. Pesanan") dan "SKU".'
        );
    }

    const isAutoCv = !defaultCvPt || defaultCvPt.toUpperCase() === 'AUTO';
    const fallbackCv = isAutoCv ? 'UMUM' : defaultCvPt.toUpperCase();

    const parsedRecords = [];
    let lastPacketKey = '';
    let lastAwb = '';
    let lastOrderNo = '';
    let lastRawEkspedisi = '';
    let lastCvPt = fallbackCv;
    let lastCity = '';

    for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        const rawAwb = colIdx.awb >= 0 ? (r[colIdx.awb] || '').toUpperCase().replace(/\s+/g, '') : '';
        const rawOrder = colIdx.orderNo >= 0 ? (r[colIdx.orderNo] || '').toUpperCase().replace(/\s+/g, '') : '';
        const rawSku = colIdx.sku >= 0 ? (r[colIdx.sku] || '').toUpperCase() : '';
        const rawQty = colIdx.qty >= 0 ? parseInt(r[colIdx.qty], 10) : 1;
        const rawEksp = colIdx.ekspedisi >= 0 ? (r[colIdx.ekspedisi] || '').toUpperCase() : '';
        const rawCv = colIdx.cvPt >= 0 ? (r[colIdx.cvPt] || '').toUpperCase() : '';
        const rawCity = colIdx.city >= 0 ? (r[colIdx.city] || '').toUpperCase() : '';

        const currentEkspHint = rawEksp || lastRawEkspedisi;
        const instantMode = isInstantOrSameday(currentEkspHint);

        // Tentukan kunci identitas paket baru pada baris ini:
        // - Reguler: utamakan rawAwb (jika rawAwb kosong, cek rawOrder)
        // - Instan/Sameday: utamakan rawAwb jika ada, jika kosong pakai rawOrder
        const explicitKey = rawAwb ? rawAwb : (instantMode && rawOrder ? rawOrder : '');

        if (explicitKey) {
            lastPacketKey = explicitKey;
            lastAwb = rawAwb || rawOrder;
            lastOrderNo = rawOrder || '';
            lastRawEkspedisi = rawEksp || lastRawEkspedisi || 'UMUM';
            lastCvPt = rawCv ? rawCv : fallbackCv;
            lastCity = rawCity || '';
        } else {
            // Baris lanjutan dari paket di atasnya (Fill-Down)
            if (rawOrder) lastOrderNo = rawOrder;
            if (rawEksp) lastRawEkspedisi = rawEksp;
            if (rawCv) lastCvPt = rawCv;
            if (rawCity) lastCity = rawCity;
        }

        if (!lastPacketKey || !rawSku) continue;

        parsedRecords.push({
            packet_key: lastPacketKey,
            awb: lastAwb,
            order_number: lastOrderNo,
            raw_sku: rawSku,
            qty: isNaN(rawQty) || rawQty <= 0 ? 1 : rawQty,
            raw_ekspedisi: lastRawEkspedisi || 'UMUM',
            ekspedisi: normalizeDispatchEkspedisi(lastRawEkspedisi),
            cv_pt: lastCvPt || fallbackCv,
            destination_city: lastCity || '',
            source: defaultSource
        });
    }

    return parsedRecords;
}
