// =====================================================================
// KONFIGURASI SUPABASE & MESIN PARSER SKU UNIVERSAL (WMS DISPATCH)
// =====================================================================
const SUPABASE_URL = 'https://eblblemojxwbwnriikxu.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_NdUMeluouGfSnuENbxl8Kw_jcgXcPTk';
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

function getTodayStr() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

// =====================================================================
// 1. MASTER DAFTAR SKU UTAMA (TERPANJANG KE TERPENDEK) & ALIAS
// =====================================================================
const MASTER_SKU_PREFIXES = [
    // Grup HL (HL100 wajib sebelum HL10 agar tidak terpotong!)
    'HL100', 'HL50', 'HL10', 'HLOG', 'HLLV', 'HLKP', 'HLJM',
    // Grup JLP (JLPPJ wajib sebelum JLPP & JLP!)
    'JLPPJ', 'JLPP', 'JLPS', 'JLPG', 'JLP',
    // Grup NUAEO
    'NUAEO',
    // Grup XYZ (XYZB otomatis dinormalisasi ke XYZN)
    'XYZT', 'XYZO', 'XYZF', 'XYZN', 'XYZB', 'XYZ',
    // Grup NS
    'NSS', 'NSO', 'NSK', 'NSF',
    // Grup GK
    'GKB', 'GKC', 'GKK', 'GKL', 'GKM', 'GKP',
    // Grup Lainnya
    'BBLS', 'SGO', 'SKL', 'YGK'
];

// Pemetaan kode digit khusus XYZ-625
const XYZ_DIGIT_CODE_MAP = {
    '6': 'XYZT',
    '2': 'XYZO',
    '3': 'XYZ',
    '4': 'XYZF',
    '5': 'XYZN'
};

function normalizeSkuCode(code) {
    const clean = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean === 'XYZB') return 'XYZN';
    return clean;
}

// Hitung ekspresi matematika sederhana dalam kurung, misal "(3+1)" -> 4, "(2)" -> 2
function evalBracketMultiplier(expr) {
    if (!expr) return 1;
    const inner = String(expr).replace(/[()]/g, '').trim();
    if (!inner) return 1;
    if (/^\d+(\+\d+)*$/.test(inner)) {
        return inner.split('+').reduce((sum, n) => sum + (parseInt(n, 10) || 0), 0) || 1;
    }
    return parseInt(inner, 10) || 1;
}

/**
 * PARSER SKU UTAMA (MENDUKUNG SEMUA POLA GUDANG & MARKETPLACE)
 * - HL10(3+1) + orderQty 1  -> [{ sku: 'HL10', qty: 4 }]
 * - HL10(2) + orderQty 2    -> [{ sku: 'HL10', qty: 4 }]
 * - HL50+HL10 + orderQty 1  -> [{ sku: 'HL50', qty: 1 }, { sku: 'HL10', qty: 1 }]
 * - HL50JLP2 + orderQty 2   -> [{ sku: 'HL50', qty: 2 }, { sku: 'JLP', qty: 4 }]
 * - XYZN-XYZN + orderQty 1  -> [{ sku: 'XYZN', qty: 2 }]
 * - XYZ-625 + orderQty 2    -> [{ sku: 'XYZT', qty: 2 }, { sku: 'XYZO', qty: 2 }, { sku: 'XYZN', qty: 2 }]
 * - XYZB2 + orderQty 1      -> [{ sku: 'XYZN', qty: 2 }]
 * - XYZ4 / JLP8             -> [{ sku: 'XYZ', qty: 4 }] / [{ sku: 'JLP', qty: 8 }]
 */
window.parseScannedSkuString = function(rawStr, orderQty = 1) {
    const cleanInput = String(rawStr || '').trim().toUpperCase();
    if (!cleanInput) return [];

    const multiplier = Math.max(1, parseInt(orderQty, 10) || 1);
    const itemMap = {};

    const addSku = (rawCode, baseQty) => {
        const normCode = normalizeSkuCode(rawCode);
        const totalQty = (parseInt(baseQty, 10) || 1) * multiplier;
        if (normCode && totalQty > 0) {
            itemMap[normCode] = (itemMap[normCode] || 0) + totalQty;
        }
    };

    // Pecah berdasarkan pemisah antar SKU: +, -, /, koma, titik koma, atau spasi
    // (Tanda '+' di dalam kurung seperti (3+1) dilindungi dulu agar tidak terpecah)
    const protectedStr = cleanInput.replace(/\(([^)]+)\)/g, (_, inner) => {
        return '(' + inner.replace(/\+/g, '_PLUS_') + ')';
    });

    const segments = protectedStr
        .split(/[\s,;/+-]+/)
        .map(s => s.replace(/_PLUS_/g, '+').trim())
        .filter(Boolean);

    for (let segIdx = 0; segIdx < segments.length; segIdx++) {
        let seg = segments[segIdx];

        // Kasus Khusus: XYZ-625 (segmen saat ini "XYZ" dan segmen berikutnya deretan digit kode [23456]+)
        if ((seg === 'XYZ' || seg === 'XYZB') && segIdx + 1 < segments.length && /^[23456]+$/.test(segments[segIdx + 1])) {
            const codeDigits = segments[segIdx + 1];
            for (const ch of codeDigits) {
                if (XYZ_DIGIT_CODE_MAP[ch]) {
                    addSku(XYZ_DIGIT_CODE_MAP[ch], 1);
                }
            }
            segIdx++;
            continue;
        }

        // Kasus Khusus dalam 1 segmen tanpa pemisah: XYZ625
        const directXyzCode = seg.match(/^XYZ([23456]{2,})$/);
        if (directXyzCode) {
            for (const ch of directXyzCode[1]) {
                if (XYZ_DIGIT_CODE_MAP[ch]) {
                    addSku(XYZ_DIGIT_CODE_MAP[ch], 1);
                }
            }
            continue;
        }

        // Scan berurutan di dalam segmen (mendukung crossing seperti HL50JLP2 atau HL10(3+1))
        let cursor = 0;
        while (cursor < seg.length) {
            const remaining = seg.slice(cursor);

            // 1. Cocokkan terhadap MASTER_SKU_PREFIXES (terpanjang dulu)
            let matchedPrefix = null;
            for (const prefix of MASTER_SKU_PREFIXES) {
                if (remaining.startsWith(prefix)) {
                    matchedPrefix = prefix;
                    break;
                }
            }

            if (matchedPrefix) {
                cursor += matchedPrefix.length;
                const afterPrefix = seg.slice(cursor);

                // Cek apakah diikuti tanda kurung seperti (3+1) atau (2)
                const bracketMatch = afterPrefix.match(/^(\([0-9+]+\))/);
                if (bracketMatch) {
                    const bQty = evalBracketMultiplier(bracketMatch[1]);
                    addSku(matchedPrefix, bQty);
                    cursor += bracketMatch[1].length;
                    continue;
                }

                // Cek apakah diikuti angka kuantitas langsung, misal HL502 -> prefix HL50, sisa "2"
                const numMatch = afterPrefix.match(/^(\d+)/);
                if (numMatch) {
                    addSku(matchedPrefix, parseInt(numMatch[1], 10));
                    cursor += numMatch[1].length;
                    continue;
                }

                // Tidak ada angka di belakangnya -> default qty 1 (misal HL10 -> HL101)
                addSku(matchedPrefix, 1);
                continue;
            }

            // 2. Fallback untuk kode SKU lain di luar master list (misal ABC2 atau ABC(3+1))
            const genericMatch = remaining.match(/^([A-Z]+)(\([0-9+]+\)|\d*)/);
            if (genericMatch && genericMatch[1]) {
                const gCode = genericMatch[1];
                const gSuffix = genericMatch[2];
                const gQty = gSuffix
                    ? (gSuffix.startsWith('(') ? evalBracketMultiplier(gSuffix) : parseInt(gSuffix, 10))
                    : 1;
                addSku(gCode, gQty);
                cursor += genericMatch[0].length;
                continue;
            }

            // Lompati karakter tak dikenal (misal tanda kurung/simbol sisa)
            cursor++;
        }
    }

    return Object.keys(itemMap).map(sku => ({ sku, qty: itemMap[sku] }));
};

/**
 * FORMAT LABEL TAMPILAN SKU (TANPA TANDA KURUNG)
 * - { sku: 'HL10', qty: 4 } -> "HL104"
 * - { sku: 'XYZ', qty: 4 }  -> "XYZ4"
 * - { sku: 'XYZN', qty: 1 } -> "XYZN1"
 * - Gabungan                -> "HL502 + JLP4"
 */
window.buildConvertedSkuLabel = function(itemsArr) {
    if (!itemsArr || itemsArr.length === 0) return '-';
    return itemsArr
        .map(it => {
            const norm = normalizeSkuCode(it.sku);
            const q = parseInt(it.qty, 10) || 1;
            return `${norm}${q}`;
        })
        .join(' + ');
};

/**
 * KUNCI KANONIK UNTUK VALIDASI DATABASE (SELALU IDENTIK ANTARA ADMIN & SCANNER)
 * - [{"qty":8,"sku":"JLP"}]  -> "JLP:8"
 * - [{"qty":4,"sku":"XYZ"}]  -> "XYZ:4"
 * - [{"qty":4,"sku":"HL10"}] -> "HL10:4"
 */
window.buildCanonicalKey = function(itemsArr) {
    if (!itemsArr || itemsArr.length === 0) return '';
    const merged = {};
    itemsArr.forEach(it => {
        const s = normalizeSkuCode(it.sku || it.kode || it.code || '');
        const q = parseInt(it.qty || it.jumlah || 1, 10) || 1;
        if (s) merged[s] = (merged[s] || 0) + q;
    });
    return Object.keys(merged)
        .sort()
        .map(k => `${k}:${merged[k]}`)
        .join('|');
};

/**
 * PARSER BARIS RESI / TABEL PRODUK MARKETPLACE (TOKOPEDIA & SHOPEE)
 * - Tokopedia: Prioritaskan sellerSku, jika kosong baru sku
 * - Shopee: Selalu gunakan sku
 */
window.parseMarketplaceOrderRow = function({ marketplace, sellerSku, sku, qty }) {
    const mp = String(marketplace || '').trim().toUpperCase();
    const cleanSellerSku = String(sellerSku || '').trim();
    const cleanSku = String(sku || '').trim();
    const orderQty = Math.max(1, parseInt(qty, 10) || 1);

    let chosenRawSku = '';
    if (mp.includes('TOKOPEDIA') || mp.includes('TIKTOK')) {
        chosenRawSku = cleanSellerSku || cleanSku;
    } else if (mp.includes('SHOPEE')) {
        chosenRawSku = cleanSku || cleanSellerSku;
    } else {
        // Deteksi otomatis: jika sellerSku ada isinya pakai sellerSku, jika tidak pakai sku
        chosenRawSku = cleanSellerSku || cleanSku;
    }

    const parsedItems = window.parseScannedSkuString(chosenRawSku, orderQty);
    return {
        raw_sku_used: chosenRawSku,
        order_qty: orderQty,
        parsed_items: parsedItems,
        converted_sku: window.buildConvertedSkuLabel(parsedItems),
        canonical_key: window.buildCanonicalKey(parsedItems)
    };
};
