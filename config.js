// =====================================================================
// config.js
// KONFIGURASI SUPABASE & MESIN PARSER SKU UNIVERSAL (WMS DISPATCH)
// Single Source of Truth untuk Admin Dashboard & Scanner Gudang
// =====================================================================
const SUPABASE_URL = 'https://eblblemojxwbwnriikxu.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_NdUMeluouGfSnuENbxl8Kw_jcgXcPTk';
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

window.currentAdminName = 'Admin';

function getTodayStr() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function getNextIsoDate(isoDateStr) {
    const base = isoDateStr || getTodayStr();
    const d = new Date(`${base}T00:00:00`);
    d.setDate(d.getDate() + 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

window.safeTomorrowStr = function () {
    return getNextIsoDate(getTodayStr());
};

// =====================================================================
// 1. MASTER DAFTAR SKU UTAMA (TERPANJANG KE TERPENDEK) & ALIAS
// =====================================================================
const DEFAULT_MASTER_SKUS = [
    // Grup HL (HL100 wajib sebelum HL10 agar tidak terpotong!)
    'HL100', 'HL50', 'HL10', 'HLOG', 'HLLV', 'HLKP', 'HLJM',
    // Grup JLP (JLPPJ wajib sebelum JLPP & JLP!)
    'JLPPJ', 'JLPP', 'JLPS', 'JLPG', 'JLP',
    // Grup NUAEO
    'NUAEO',
    // Grup XYZ (XYZB otomatis dinormalisasi ke XYZN)
    'XYZT', 'XYZO', 'XYZF', 'XYZN', 'XYZ',
    // Grup NS
    'NSS', 'NSO', 'NSK', 'NSF',
    // Grup GK
    'GKB', 'GKC', 'GKK', 'GKL', 'GKM', 'GKP',
    // Grup Lainnya
    'BBLS', 'SGO', 'SKL', 'YGK'
];

const SKU_ALIASES = {
    'XYZB': 'XYZN'
};

// Pemetaan kode digit khusus XYZ-625
const XYZ_DIGIT_CODE_MAP = {
    '6': 'XYZT',
    '2': 'XYZO',
    '3': 'XYZ',
    '4': 'XYZF',
    '5': 'XYZN'
};

window.normalizePdfHomoglyphs = function (str) {
    const map = {
        'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Ι': 'I',
        'Κ': 'K', 'Μ': 'M', 'Ν': 'N', 'Ο': 'O', 'Ρ': 'P', 'Τ': 'T',
        'Υ': 'Y', 'Χ': 'X', 'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K',
        'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'Х': 'X'
    };
    return String(str || '').replace(/[ΑΒΕΖΗΙΚΜΝΟΡΤΥΧАВЕКМНОРСТХ]/g, ch => map[ch] || ch);
};

window.getMasterSkuList = function () {
    let localCustom = [];
    try {
        localCustom = JSON.parse(localStorage.getItem('nashir_custom_master_skus') || '[]');
    } catch (e) {
        localCustom = [];
    }
    const synced = Array.isArray(window.syncedCustomMasterSkus) ? window.syncedCustomMasterSkus : [];
    const merged = Array.from(new Set([...DEFAULT_MASTER_SKUS, ...localCustom, ...synced]))
        .map(s => normalizeSkuCode(s))
        .filter(Boolean);

    // Urutkan dari yang terpanjang ke terpendek agar prefix tidak terpotong (misal HL100 sebelum HL10)
    return merged.sort((a, b) => b.length - a.length);
};

function normalizeSkuCode(code) {
    const clean = window.normalizePdfHomoglyphs(String(code || '').trim().toUpperCase()).replace(/[^A-Z0-9]/g, '');
    if (SKU_ALIASES[clean]) return SKU_ALIASES[clean];
    return clean;
}

window.normalizeMasterSkuCode = normalizeSkuCode;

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
 * - XYZT1XYZN1              -> [{ sku: 'XYZT', qty: 1 }, { sku: 'XYZN', qty: 1 }]
 * - XYZN-XYZN + orderQty 1  -> [{ sku: 'XYZN', qty: 2 }]
 * - XYZ-625 + orderQty 2    -> [{ sku: 'XYZT', qty: 2 }, { sku: 'XYZO', qty: 2 }, { sku: 'XYZN', qty: 2 }]
 * - XYZB2 + orderQty 1      -> [{ sku: 'XYZN', qty: 2 }]
 */
window.parseScannedSkuString = function (rawStr, orderQty = 1) {
    let cleanInput = window.normalizePdfHomoglyphs(String(rawStr || '').trim().toUpperCase());
    if (!cleanInput) return [];

    // Normalisasi alias awal (misal XYZB -> XYZN)
    for (const [aliasKey, targetVal] of Object.entries(SKU_ALIASES)) {
        cleanInput = cleanInput.split(aliasKey).join(targetVal);
    }

    const multiplier = Math.max(1, parseInt(orderQty, 10) || 1);
    const itemMap = {};
    const masterList = window.getMasterSkuList();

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
        if (seg === 'XYZ' && segIdx + 1 < segments.length && /^[23456]+$/.test(segments[segIdx + 1])) {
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

        // Scan berurutan di dalam segmen (mendukung gabungan rapat seperti XYZT1XYZN1 atau HL50JLP2)
        let cursor = 0;
        while (cursor < seg.length) {
            const remaining = seg.slice(cursor);

            let matchedPrefix = null;
            for (const prefix of masterList) {
                if (remaining.startsWith(prefix)) {
                    matchedPrefix = prefix;
                    break;
                }
            }

            if (matchedPrefix) {
                cursor += matchedPrefix.length;
                const afterPrefix = seg.slice(cursor);

                // Cek tanda kurung seperti (3+1) atau (2)
                const bracketMatch = afterPrefix.match(/^(\([0-9+]+\))/);
                if (bracketMatch) {
                    const bQty = evalBracketMultiplier(bracketMatch[1]);
                    addSku(matchedPrefix, bQty);
                    cursor += bracketMatch[1].length;
                    continue;
                }

                // Cek angka kuantitas langsung, misal HL502 -> prefix HL50, sisa "2"
                const numMatch = afterPrefix.match(/^(\d+)/);
                if (numMatch) {
                    addSku(matchedPrefix, parseInt(numMatch[1], 10));
                    cursor += numMatch[1].length;
                    continue;
                }

                // Tidak ada angka di belakangnya -> default qty 1
                addSku(matchedPrefix, 1);
                continue;
            }

            // Fallback untuk kode SKU lain di luar master list (misal ABC2 atau ABC(3+1))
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

            cursor++;
        }
    }

    return Object.keys(itemMap).map(sku => ({ sku, qty: itemMap[sku] }));
};

/**
 * FORMAT LABEL TAMPILAN SKU (SERAGAM DI ADMIN & SCANNER)
 * - [{ sku: 'XYZT', qty: 1 }, { sku: 'XYZN', qty: 1 }] -> "XYZT1XYZN1"
 * - [{ sku: 'HL10', qty: 4 }] -> "HL104"
 */
window.buildConvertedSkuLabel = function (itemsArr) {
    if (!itemsArr || itemsArr.length === 0) return '-';
    return itemsArr
        .map(it => {
            const norm = normalizeSkuCode(it.sku || it.kode || it.code || '');
            const q = parseInt(it.qty || it.jumlah || 1, 10) || 1;
            return `${norm}${q}`;
        })
        .join('');
};

/**
 * KUNCI KANONIK ORDER-INSENSITIVE (XYZT1XYZN1 == XYZN1XYZT1)
 * Menghasilkan format terurut abjad: "XYZN:1|XYZT:1"
 */
window.buildCanonicalKey = function (itemsArr) {
    if (!itemsArr || itemsArr.length === 0) return '';
    const merged = {};
    itemsArr.forEach(it => {
        const s = normalizeSkuCode(it.sku || it.kode || it.code || '');
        const q = parseInt(it.qty || it.jumlah || 1, 10) || 1;
        if (s && q > 0) {
            merged[s] = (merged[s] || 0) + q;
        }
    });
    return Object.keys(merged)
        .sort((a, b) => a.localeCompare(b))
        .map(k => `${k}:${merged[k]}`)
        .join('|');
};

/**
 * HELPER LINTAS SKEMA DATABASE UNTUK RECORD SCAN
 * Menjamin kompatibilitas baik kolom `scanned_sku`/`parsed_items`/`pic_username`
 * maupun `converted_sku`/`scanned_items`/`scanner_name`.
 */
window.getScanDisplaySku = function (scanRow) {
    if (!scanRow) return '-';
    return scanRow.scanned_sku || scanRow.converted_sku || '-';
};

window.getScanPicName = function (scanRow) {
    if (!scanRow) return 'PIC';
    return scanRow.pic_username || scanRow.scanner_name || 'PIC';
};

window.getScanParsedItems = function (scanRow) {
    if (!scanRow) return [];
    if (Array.isArray(scanRow.parsed_items) && scanRow.parsed_items.length > 0) {
        return scanRow.parsed_items;
    }
    if (Array.isArray(scanRow.scanned_items) && scanRow.scanned_items.length > 0) {
        return scanRow.scanned_items;
    }
    const rawLabel = window.getScanDisplaySku(scanRow);
    if (rawLabel && rawLabel !== '-') {
        return window.parseScannedSkuString(rawLabel, 1);
    }
    return [];
};

window.getScanCanonicalKey = function (scanRow) {
    if (!scanRow) return '';
    const items = window.getScanParsedItems(scanRow);
    if (items.length > 0) {
        return window.buildCanonicalKey(items);
    }
    return String(scanRow.canonical_key || '').trim();
};

/**
 * STANDARISASI NAMA KURIR & INDUK EKSPEDISI
 */
window.standardizeCourierName = function (rawCourier) {
    const c = String(rawCourier || '').trim().toUpperCase();
    if (!c) return 'UMUM';
    if (/(INSTAN|INSTANT|SAMEDAY|SAME\s*DAY|GOSEND|GOJEK|GRAB|LALAMOVE|BORZO)/i.test(c)) {
        return 'INSTAN & SAMEDAY';
    }
    if (/J&T|JNT/i.test(c)) return 'JNT';
    if (/SPX|SHOPEE/i.test(c)) return 'SPX';
    if (/NINJA/i.test(c)) return 'NINJA';
    if (/JNE/i.test(c)) return 'JNE';
    if (/SICEPAT/i.test(c)) return 'SICEPAT';
    if (/ANTERAJA/i.test(c)) return 'ANTERAJA';
    if (/GOTO|GTL/i.test(c)) return 'GOTO LOG';
    if (/ID\s*EXPRESS|IDX/i.test(c)) return 'ID EXPRESS';
    return c;
};

window.normalizeReportBaseCourier = function (rawCourier) {
    return window.standardizeCourierName(rawCourier);
};
