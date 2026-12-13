// =====================================================================
// admin-input-sku.js
// Universal Flexible Spreadsheet/Excel/Paste Parser (Semua Marketplace),
// Master SKU Utama (Sync Supabase), Smart Formula Parser,
// Canonical Key Order-Insensitive (XYZT1XYZN1 == XYZN1XYZT1), & Kamus SKU
// =====================================================================

const DEFAULT_MASTER_SKUS = [
    'XYZT', 'XYZO', 'XYZ', 'XYZF', 'XYZN',
    'HL10', 'HL50', 'HL100', 'HLOG', 'HLLV', 'HLKP', 'HLJM',
    'JLP', 'JLPP', 'JLPS', 'JLPG', 'JLPPJ',
    'NSS', 'NSO', 'NSK', 'NSF',
    'NUAEO', 'GKB', 'GKC', 'GKK', 'GKL', 'GKM', 'GKP',
    'SGO', 'SKL', 'YGK', 'BBLS'
];

const SKU_ALIASES = {
    'XYZB': 'XYZN'
};

const MASTER_SKU_PREFIX = '__MASTER_SKU__:';
let syncedCustomMasterSkus = [];

function getMasterSkuList() {
    let localCustom = [];
    try {
        localCustom = JSON.parse(localStorage.getItem('nashir_custom_master_skus') || '[]');
    } catch (e) {
        localCustom = [];
    }
    const merged = Array.from(new Set([...DEFAULT_MASTER_SKUS, ...localCustom, ...syncedCustomMasterSkus]))
        .map(s => String(s).trim().toUpperCase())
        .filter(Boolean);

    return merged.sort((a, b) => b.length - a.length);
}

function normalizeMasterSkuCode(rawCode) {
    let clean = normalizePdfHomoglyphs(String(rawCode || '').trim().toUpperCase());
    if (SKU_ALIASES[clean]) return SKU_ALIASES[clean];
    return clean;
}

async function addNewMasterSkuPrompt() {
    const input = prompt('Masukkan Kode SKU Utama Baru (contoh: HL250 atau NEW1):');
    if (!input) return;
    const clean = normalizeMasterSkuCode(input).replace(/[^A-Z0-9]/g, '');
    if (!clean) return alert('Kode SKU tidak valid!');

    if (!syncedCustomMasterSkus.includes(clean) && !DEFAULT_MASTER_SKUS.includes(clean)) {
        syncedCustomMasterSkus.push(clean);
    }
    localStorage.setItem('nashir_custom_master_skus', JSON.stringify(syncedCustomMasterSkus));

    await db.from('sku_mappings').upsert({
        raw_code: `${MASTER_SKU_PREFIX}${clean}`,
        mapped_items: [{ sku: clean, qty: 1 }],
        preview_label: `${clean} (MASTER)`,
        updated_at: new Date().toISOString()
    });

    renderMasterSkuBadges();
    alert(`SKU Utama "${clean}" berhasil disimpan & disinkronkan ke cloud!`);
}

async function removeCustomMasterSku(code) {
    if (!confirm(`Hapus SKU Utama kustom "${code}"?`)) return;
    syncedCustomMasterSkus = syncedCustomMasterSkus.filter(c => c !== code);
    localStorage.setItem('nashir_custom_master_skus', JSON.stringify(syncedCustomMasterSkus));
    await db.from('sku_mappings').delete().eq('raw_code', `${MASTER_SKU_PREFIX}${code}`);
    renderMasterSkuBadges();
}

function renderMasterSkuBadges() {
    const container = document.getElementById('masterSkuListContainer');
    if (!container) return;
    const allMasters = getMasterSkuList().slice().sort((a, b) => a.localeCompare(b));
    container.innerHTML = allMasters.map(sku => {
        const isCustom = !DEFAULT_MASTER_SKUS.includes(sku);
        return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono ${isCustom ? 'bg-amber-900/50 text-amber-300 border border-amber-700' : 'bg-slate-800 text-slate-300 border border-slate-700'}">
            ${sku}
            ${isCustom ? `<button type="button" onclick="removeCustomMasterSku('${sku}')" class="text-rose-400 hover:text-rose-300 ml-1">×</button>` : ''}
        </span>`;
    }).join('');
}

function standardizeCourierName(rawCourier) {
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
}

function splitDelimitedLine(line, delimiter) {
    const result = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
                current += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (ch === delimiter && !inQuotes) {
            result.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    result.push(current.trim());
    return result;
}

function parseSpreadsheetText(rawText, sourceType, defaultCv) {
    const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);
    if (lines.length === 0) {
        throw new Error('Data masih kosong.');
    }

    const sampleBlock = lines.slice(0, 5).join('\n');
    const delimiter = sampleBlock.includes('\t') ? '\t' : (sampleBlock.includes(';') ? ';' : ',');

    const AWB_HEADER_KEYS = ['tracking id', 'tracking number', 'no. resi', 'no resi', 'nomor resi', 'resi', 'awb', 'waybill', 'no. tracking', 'kode tracking'];
    const SKU_HEADER_KEYS = ['seller sku', 'sku reference', 'nomor referensi sku', 'referensi sku', 'sku', 'kode produk', 'kode barang', 'kode variasi'];
    const QTY_HEADER_KEYS = ['quantity', 'qty', 'jumlah', 'kuantitas', 'total qty', 'jumlah produk', 'jumlah beli'];
    const EKSP_HEADER_KEYS = ['shipping provider name', 'shipping provider', 'ekspedisi', 'kurir', 'jasa kirim', 'opsi pengiriman', 'pengiriman', 'courier', 'delivery option'];
    const ORDER_HEADER_KEYS = ['order id', 'no. pesanan', 'no pesanan', 'nomor pesanan', 'order number', 'id pesanan', 'kode pengambilan'];
    const CV_HEADER_KEYS = ['cv/pt', 'cv', 'pt', 'entitas', 'toko', 'nama toko', 'shop name', 'perusahaan'];
    const CITY_HEADER_KEYS = ['alamat', 'kota', 'kabupaten', 'recipient city', 'city', 'town', 'district', 'tujuan', 'penerima'];

    const matchColIndex = (headersArr, keywords) => {
        for (const k of keywords) {
            const exactIdx = headersArr.findIndex(h => h === k);
            if (exactIdx !== -1) return exactIdx;
        }
        for (const k of keywords) {
            const partialIdx = headersArr.findIndex(h => {
                if (k === 'sku' && (h.includes('price') || h.includes('subtotal') || h.includes('discount') || h.includes('name'))) {
                    return false;
                }
                return h.includes(k);
            });
            if (partialIdx !== -1) return partialIdx;
        }
        return -1;
    };

    let headerRowIdx = -1;
    let idxAwb = -1, idxSku = -1, idxQty = -1, idxEksp = -1, idxOrderNo = -1, idxCv = -1, idxCity = -1;

    const maxScanRows = Math.min(lines.length, 10);
    for (let r = 0; r < maxScanRows; r++) {
        const cols = splitDelimitedLine(lines[r], delimiter).map(h => h.toLowerCase().replace(/^["']|["']$/g, '').trim());
        const foundAwb = matchColIndex(cols, AWB_HEADER_KEYS);
        const foundSku = matchColIndex(cols, SKU_HEADER_KEYS);
        if (foundAwb !== -1 && foundSku !== -1) {
            headerRowIdx = r;
            idxAwb = foundAwb;
            idxSku = foundSku;
            idxQty = matchColIndex(cols, QTY_HEADER_KEYS);
            idxEksp = matchColIndex(cols, EKSP_HEADER_KEYS);
            idxOrderNo = matchColIndex(cols, ORDER_HEADER_KEYS);
            idxCv = matchColIndex(cols, CV_HEADER_KEYS);
            idxCity = matchColIndex(cols, CITY_HEADER_KEYS);
            break;
        }
    }

    const records = [];
    let startDataRow = headerRowIdx !== -1 ? headerRowIdx + 1 : 0;

    if (headerRowIdx === -1) {
        const firstCols = splitDelimitedLine(lines[0], delimiter);
        if (firstCols.length < 2) {
            throw new Error('Format tidak dikenali. Pastikan minimal terdapat kolom Resi (Tracking ID) dan SKU.');
        }

        firstCols.forEach((val, idx) => {
            const up = val.toUpperCase().trim();
            if (idxOrderNo === -1 && /^\d{14,22}$/.test(up)) {
                idxOrderNo = idx;
            } else if (idxAwb === -1 && /^(JY|GTL|SPX|JP|NV|TKP|ID|JN|SC|AN)[A-Z0-9]{6,}$/.test(up)) {
                idxAwb = idx;
            } else if (idxQty === -1 && /^\d{1,3}$/.test(up) && parseInt(up, 10) > 0 && parseInt(up, 10) < 500) {
                idxQty = idx;
            } else if (idxEksp === -1 && /(J&T|JNT|GOTO|GTL|SPX|SHOPEE|NINJA|JNE|SICEPAT|ANTERAJA|INSTAN|GRAB|GOJEK)/i.test(up)) {
                idxEksp = idx;
            } else if (idxSku === -1 && /^[A-Z0-9()+-]{2,30}$/.test(up) && !/^\d+$/.test(up)) {
                idxSku = idx;
            }
        });

        if (idxAwb === -1 || idxSku === -1) {
            throw new Error('Header kolom tidak ditemukan dan pola otomatis gagal. Pastikan menyertakan baris Header (misal: Tracking ID / Resi & Seller SKU / SKU).');
        }
    }

    for (let i = startDataRow; i < lines.length; i++) {
        const cols = splitDelimitedLine(lines[i], delimiter);
        const rawAwbVal = (cols[idxAwb] || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
        const rawSkuVal = (cols[idxSku] || '').toUpperCase().trim();

        if (!rawAwbVal || !rawSkuVal) continue;
        if (rawAwbVal === 'TRACKINGID' || rawAwbVal === 'RESI' || rawSkuVal === 'SELLERSKU') continue;

        let qty = 1;
        if (idxQty !== -1 && cols[idxQty] !== undefined) {
            const parsedQ = parseInt(String(cols[idxQty]).replace(/[^\d]/g, ''), 10);
            if (!isNaN(parsedQ) && parsedQ > 0) qty = parsedQ;
        }

        const rawEksp = idxEksp !== -1 && cols[idxEksp] ? cols[idxEksp].toUpperCase().trim() : 'UMUM';
        const ekspedisi = sourceType === 'INSTAN_PDF' ? 'INSTAN & SAMEDAY' : standardizeCourierName(rawEksp);

        let orderNo = '';
        if (idxOrderNo !== -1 && cols[idxOrderNo]) {
            orderNo = String(cols[idxOrderNo]).toUpperCase().replace(/[^A-Z0-9-]/g, '');
        }

        let cvPt = defaultCv;
        if ((!cvPt || cvPt === 'AUTO') && idxCv !== -1 && cols[idxCv]) {
            cvPt = cols[idxCv].toUpperCase().trim();
        }
        if (!cvPt || cvPt === 'AUTO') cvPt = 'UMUM';

        const destCity = idxCity !== -1 && cols[idxCity] ? cols[idxCity].toUpperCase().trim() : '';

        records.push({
            packet_key: rawAwbVal,
            awb: rawAwbVal,
            order_number: orderNo,
            raw_sku: rawSkuVal,
            qty,
            ekspedisi,
            raw_ekspedisi: rawEksp,
            cv_pt: cvPt,
            destination_city: destCity
        });
    }

    return records;
}

// Gabungkan langsung tanpa tanda '+' maupun spasi: contoh [{sku:'XYZT', qty:1}, {sku:'XYZN', qty:1}] -> "XYZT1XYZN1"
function buildConvertedSkuLabel(itemsArr) {
    return itemsArr.map(it => `${normalizeMasterSkuCode(it.sku)}${it.qty}`).join('');
}

// Kunci kanonik TIDAK TERGANTUNG URUTAN (Order-Insensitive):
// "XYZT1XYZN1" dan "XYZN1XYZT1" menghasilkan kunci identik: "XYZN:1|XYZT:1"
function buildCanonicalKey(itemsArr) {
    const summed = {};
    (itemsArr || []).forEach(it => {
        const s = normalizeMasterSkuCode(it.sku);
        const q = parseInt(it.qty, 10) || 0;
        if (s && q > 0) {
            summed[s] = (summed[s] || 0) + q;
        }
    });
    return Object.keys(summed)
        .sort((a, b) => a.localeCompare(b))
        .map(sku => `${sku}:${summed[sku]}`)
        .join('|');
}

// Memecah string gabungan rapat tanpa pemisah seperti "XYZT1XYZN1" atau "XYZN1XYZT1"
function parseConcatenatedMasterSkus(concatStr, multiplierQty = 1) {
    let remaining = normalizePdfHomoglyphs(String(concatStr || '').replace(/\s+/g, '').toUpperCase());
    if (!remaining) return null;

    for (const [aliasKey, targetVal] of Object.entries(SKU_ALIASES)) {
        remaining = remaining.split(aliasKey).join(targetVal);
    }

    const masters = getMasterSkuList();
    const merged = {};
    let safety = 0;

    while (remaining.length > 0 && safety < 40) {
        safety++;
        let matched = false;

        for (const master of masters) {
            if (remaining.startsWith(master)) {
                const afterMaster = remaining.slice(master.length);
                const qtyMatch = afterMaster.match(/^(\d+)/);
                if (qtyMatch) {
                    const q = (parseInt(qtyMatch[1], 10) || 1) * multiplierQty;
                    merged[master] = (merged[master] || 0) + q;
                    remaining = afterMaster.slice(qtyMatch[1].length);
                    matched = true;
                    break;
                } else if (afterMaster.length === 0) {
                    merged[master] = (merged[master] || 0) + multiplierQty;
                    remaining = '';
                    matched = true;
                    break;
                }
            }
        }

        if (!matched) return null;
    }

    if (remaining.length > 0 || Object.keys(merged).length === 0) return null;
    return Object.keys(merged).map(sku => ({ sku, qty: merged[sku] }));
}

function getScanCanonicalKey(scanRow) {
    if (!scanRow) return '';
    if (Array.isArray(scanRow.scanned_items) && scanRow.scanned_items.length > 0) {
        return buildCanonicalKey(scanRow.scanned_items);
    }
    if (scanRow.converted_sku) {
        const parsed = parseConcatenatedMasterSkus(scanRow.converted_sku, 1);
        if (parsed) return buildCanonicalKey(parsed);
    }
    return String(scanRow.canonical_key || '').trim();
}

function parseSingleTokenAgainstMaster(tokenStr, multiplierQty) {
    let clean = normalizePdfHomoglyphs(String(tokenStr || '').trim().toUpperCase());
    if (!clean) return null;

    if (SKU_ALIASES[clean]) clean = SKU_ALIASES[clean];
    for (const [aliasKey, targetVal] of Object.entries(SKU_ALIASES)) {
        if (clean.startsWith(aliasKey)) {
            clean = targetVal + clean.slice(aliasKey.length);
        }
    }

    const masters = getMasterSkuList();

    if (masters.includes(clean)) {
        return { sku: clean, qty: multiplierQty };
    }

    const promoParenMatch = clean.match(/^([A-Z0-9]+)\((\d+(?:\+\d+)+)\)$/);
    if (promoParenMatch && masters.includes(promoParenMatch[1])) {
        const sumQty = promoParenMatch[2].split('+').reduce((acc, n) => acc + (parseInt(n, 10) || 0), 0);
        if (sumQty > 0) {
            return { sku: promoParenMatch[1], qty: sumQty * multiplierQty };
        }
    }

    const dashQtyMatch = clean.match(/^([A-Z0-9]+)-(\d+)$/);
    if (dashQtyMatch && masters.includes(dashQtyMatch[1])) {
        const q = parseInt(dashQtyMatch[2], 10) || 1;
        return { sku: dashQtyMatch[1], qty: q * multiplierQty };
    }

    for (const master of masters) {
        if (clean.startsWith(master)) {
            const remainder = clean.slice(master.length);
            if (/^\d+$/.test(remainder)) {
                const embeddedQty = parseInt(remainder, 10) || 1;
                return { sku: master, qty: embeddedQty * multiplierQty };
            }
        }
    }

    return null;
}

function resolveSkuWithDictionarySmart(rawSku, qtyVal, dict) {
    const cleanCode = normalizePdfHomoglyphs(String(rawSku || '').trim().toUpperCase());
    const multiplierQty = parseInt(qtyVal, 10) || 1;

    if (dict && dict[cleanCode] && Array.isArray(dict[cleanCode].mapped_items)) {
        const merged = {};
        dict[cleanCode].mapped_items.forEach(it => {
            const normSku = normalizeMasterSkuCode(it.sku);
            const q = (parseInt(it.qty, 10) || 1) * multiplierQty;
            merged[normSku] = (merged[normSku] || 0) + q;
        });
        const items = Object.keys(merged).map(sku => ({ sku, qty: merged[sku] }));
        return { resolved: true, items };
    }

    const directMaster = parseSingleTokenAgainstMaster(cleanCode, multiplierQty);
    if (directMaster) {
        return { resolved: true, items: [directMaster] };
    }

    if (/^[A-Z0-9()]+(?:\s*[+-]\s*[A-Z0-9()]+)+$/.test(cleanCode)) {
        const parts = cleanCode.split(/\s*[+-]\s*/).filter(Boolean);
        const merged = {};
        let allValid = true;
        for (const p of parts) {
            const parsedPart = parseSingleTokenAgainstMaster(p, multiplierQty);
            if (!parsedPart) {
                allValid = false;
                break;
            }
            merged[parsedPart.sku] = (merged[parsedPart.sku] || 0) + parsedPart.qty;
        }
        if (allValid && Object.keys(merged).length > 0) {
            return {
                resolved: true,
                items: Object.keys(merged).map(sku => ({ sku, qty: merged[sku] }))
            };
        }
    }

    const concatItems = parseConcatenatedMasterSkus(cleanCode, multiplierQty);
    if (concatItems) {
        return { resolved: true, items: concatItems };
    }

    return { resolved: false, unknownCode: cleanCode };
}

async function processPasteInput(sourceType) {
    const textEl = sourceType === 'ANA' ? document.getElementById('anaPasteBox')
        : sourceType === 'KILAT' ? document.getElementById('kilatPasteBox')
        : document.getElementById('pdfPreviewBox');

    const defaultCv = (sourceType === 'ANA' ? document.getElementById('anaDefaultCv').value
        : sourceType === 'KILAT' ? document.getElementById('kilatDefaultCv').value
        : document.getElementById('pdfDefaultCv').value).trim().toUpperCase() || 'AUTO';

    const rawText = textEl.value.trim();
    if (!rawText) return alert('Data masih kosong!');

    const activeBtn = document.activeElement && document.activeElement.tagName === 'BUTTON' ? document.activeElement : null;
    const origBtnText = activeBtn ? activeBtn.textContent : '';
    if (activeBtn) {
        activeBtn.disabled = true;
        activeBtn.textContent = '⏳ Menyimpan ke database...';
    }

    try {
        let rawRecords = [];
        try {
            rawRecords = parseSpreadsheetText(rawText, sourceType, defaultCv);
        } catch (err) {
            alert(err.message);
            return;
        }

        if (rawRecords.length === 0) {
            alert('Tidak ditemukan baris data valid di bawah header.');
            return;
        }

        const rawGrouped = {};
        const unknownCodes = new Set();

        rawRecords.forEach(rec => {
            const key = rec.packet_key;
            if (!rawGrouped[key]) {
                rawGrouped[key] = {
                    awb: rec.awb,
                    orderNumbers: new Set(),
                    ekspedisi: rec.ekspedisi,
                    rawEkspedisi: rec.raw_ekspedisi,
                    cv_pt: rec.cv_pt,
                    destination_city: rec.destination_city,
                    source: sourceType,
                    itemMap: {},
                    hasUnknown: false
                };
            }

            if (rec.order_number) rawGrouped[key].orderNumbers.add(rec.order_number);
            if (!rawGrouped[key].destination_city && rec.destination_city) {
                rawGrouped[key].destination_city = rec.destination_city;
            }

            const resolved = resolveSkuWithDictionarySmart(rec.raw_sku, rec.qty, skuMappingsDict);
            if (!resolved.resolved) {
                unknownCodes.add(resolved.unknownCode);
                rawGrouped[key].hasUnknown = true;
                return;
            }

            resolved.items.forEach(it => {
                const normSku = normalizeMasterSkuCode(it.sku);
                rawGrouped[key].itemMap[normSku] = (rawGrouped[key].itemMap[normSku] || 0) + it.qty;
            });
        });

        const groupedByPacket = {};
        Object.keys(rawGrouped).forEach(k => {
            if (!rawGrouped[k].hasUnknown) {
                groupedByPacket[k] = rawGrouped[k];
            }
        });

        if (unknownCodes.size > 0) {
            const listStr = Array.from(unknownCodes).join(', ');
            pendingUnresolvedRows = { sourceType, defaultCv, rawText };
            const listEl = document.getElementById('unknownSkuList');
            const bannerEl = document.getElementById('unknownSkuBanner');
            if (listEl) listEl.textContent = listStr;
            if (bannerEl) bannerEl.classList.remove('hidden');

            if (Object.keys(groupedByPacket).length === 0) {
                const goRegister = confirm(`Ditemukan kode SKU baru yang belum terdaftar:\n\n[ ${listStr} ]\n\nKlik OK untuk mendaftarkan kode SKU tersebut sekarang.`);
                if (goRegister) openQuickSkuRegister();
                return;
            } else {
                alert(`Sebagian resi ditahan utuh karena memiliki kode SKU baru yang belum terdaftar:\n[ ${listStr} ]\n\nResi yang semua SKU-nya sudah dikenal akan disimpan sekarang.`);
            }
        } else {
            const bannerEl = document.getElementById('unknownSkuBanner');
            if (bannerEl) bannerEl.classList.add('hidden');
        }

        const packetKeys = Object.keys(groupedByPacket);
        if (packetKeys.length === 0) return;

        const existingMap = {};
        allOrders.forEach(o => { existingMap[o.awb] = o; });

        const scansTodayMap = {};
        allScans.forEach(s => { scansTodayMap[s.awb] = s; });

        const { data: yesterdayPreScans } = await db.from('scans')
            .select('*')
            .lt('scan_date', selectedDate)
            .eq('validation_status', 'KIRIM_DULUAN');
        const preDispatchMap = {};
        (yesterdayPreScans || []).forEach(ps => { preDispatchMap[ps.awb] = ps; });

        let countInserted = 0, countSkipped = 0, countRevised = 0, countLockedSkipped = 0;
        const toInsert = [];

        for (const key of packetKeys) {
            const g = groupedByPacket[key];
            const itemsArr = Object.keys(g.itemMap).map(sku => ({
                sku,
                qty: g.itemMap[sku],
                raw_courier: g.rawEkspedisi
            }));
            const convertedSku = buildConvertedSkuLabel(itemsArr);
            const canonicalKey = buildCanonicalKey(itemsArr);
            const combinedOrderNo = Array.from(g.orderNumbers).join(', ');
            const existing = existingMap[g.awb];

            if (existing) {
                if (existing.is_locked) { countLockedSkipped++; continue; }

                if (existing.canonical_key === canonicalKey && existing.cv_pt === g.cv_pt && existing.ekspedisi === g.ekspedisi) {
                    if (existing.source !== 'ANA' && sourceType === 'ANA') {
                        await db.from('orders').update({
                            source: 'ANA',
                            order_number: combinedOrderNo || existing.order_number,
                            revision_note: 'Sinkron dari Ana (Eks-Instan/Kilat)'
                        }).eq('id', existing.id);
                    }
                    countSkipped++;
                    continue;
                }

                const revNote = `Awal: ${existing.converted_sku} -> Revisi (${sourceType}): ${convertedSku}`;
                const todayScan = scansTodayMap[g.awb];
                let newStatus = existing.fulfillment_status;
                if (todayScan) {
                    const scanCanon = getScanCanonicalKey(todayScan);
                    const isMatch = scanCanon === canonicalKey;
                    newStatus = isMatch ? 'TERPENUHI' : 'CEK_ULANG';
                    await db.from('scans').update({
                        canonical_key: scanCanon,
                        validation_status: isMatch ? 'BENAR' : 'SALAH',
                        cv_pt: g.cv_pt
                    }).eq('id', todayScan.id);
                }

                await db.from('orders').update({
                    raw_items: itemsArr,
                    converted_sku: convertedSku,
                    canonical_key: canonicalKey,
                    cv_pt: g.cv_pt,
                    ekspedisi: g.ekspedisi,
                    order_number: combinedOrderNo || existing.order_number,
                    destination_city: g.destination_city || existing.destination_city,
                    source: sourceType,
                    is_revised: true,
                    revision_note: revNote,
                    fulfillment_status: newStatus,
                    updated_at: new Date().toISOString()
                }).eq('id', existing.id);
                countRevised++;
            } else {
                const todayScan = scansTodayMap[g.awb];
                const preScan = preDispatchMap[g.awb];
                let status = 'BELUM', isPreMatched = false, actualScanDate = null;

                if (todayScan) {
                    const scanCanon = getScanCanonicalKey(todayScan);
                    const isMatch = scanCanon === canonicalKey;
                    status = isMatch ? 'TERPENUHI' : 'CEK_ULANG';
                    actualScanDate = todayScan.scan_date;
                    await db.from('scans').update({
                        canonical_key: scanCanon,
                        validation_status: isMatch ? 'BENAR' : 'SALAH',
                        cv_pt: g.cv_pt
                    }).eq('id', todayScan.id);
                } else if (preScan && getScanCanonicalKey(preScan) === canonicalKey) {
                    status = 'TERPENUHI';
                    isPreMatched = true;
                    actualScanDate = preScan.scan_date;
                    await db.from('scans').update({
                        canonical_key: canonicalKey,
                        validation_status: 'BENAR',
                        cv_pt: g.cv_pt
                    }).eq('id', preScan.id);
                }

                toInsert.push({
                    session_date: selectedDate,
                    awb: g.awb,
                    order_number: combinedOrderNo,
                    cv_pt: g.cv_pt,
                    ekspedisi: g.ekspedisi,
                    source: sourceType,
                    raw_items: itemsArr,
                    converted_sku: convertedSku,
                    canonical_key: canonicalKey,
                    fulfillment_status: status,
                    is_pre_dispatch_matched: isPreMatched,
                    actual_scan_date: actualScanDate,
                    destination_city: g.destination_city
                });
                countInserted++;
            }
        }

        if (toInsert.length > 0) {
            for (let i = 0; i < toInsert.length; i += 500) {
                const { error: insertErr } = await db.from('orders').insert(toInsert.slice(i, i + 500));
                if (insertErr) {
                    alert('Gagal menyimpan ke database:\n' + insertErr.message);
                    return;
                }
            }
        }

        if (unknownCodes.size === 0) {
            textEl.value = '';
            const sumEl = document.getElementById('pdfExtractionSummary');
            if (sumEl && sourceType === 'INSTAN_PDF') sumEl.textContent = 'Pilih satu atau beberapa file PDF label';
        }

        const summaryMsg = `✅ Berhasil Memproses Inputan ${sourceType}!\n• ${countInserted} Resi Baru ditambahkan\n• ${countRevised} Resi Direvisi\n• ${countSkipped} Identik dilewati\n• ${countLockedSkipped} Terkunci (🔒)`;

        if (typeof showAdminToast === 'function') {
            showAdminToast(summaryMsg, 'success');
        }

        switchTab('tabMonitor');
        await reloadDashboard();
        alert(summaryMsg);
    } catch (unexpectedErr) {
        alert('Terjadi kesalahan saat memproses inputan: ' + unexpectedErr.message);
    } finally {
        if (activeBtn) {
            activeBtn.disabled = false;
            activeBtn.textContent = origBtnText;
        }
    }
}

function handleExcelUpload(event, targetTextareaId) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        const wb = XLSX.read(e.target.result, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        document.getElementById(targetTextareaId).value = XLSX.utils.sheet_to_csv(ws, { FS: '\t', raw: false });
        if (typeof showAdminToast === 'function') {
            showAdminToast(`📄 File "${file.name}" berhasil dibaca. Klik tombol Proses untuk menyimpan.`);
        }
    };
    reader.readAsArrayBuffer(file);
}

async function loadSkuMappings() {
    const { data } = await db.from('sku_mappings').select('*').order('raw_code', { ascending: true });
    skuMappingsDict = {};
    const cloudCustomMasters = [];

    (data || []).forEach(m => {
        if (m.raw_code && m.raw_code.startsWith(MASTER_SKU_PREFIX)) {
            const masterName = m.raw_code.slice(MASTER_SKU_PREFIX.length).trim().toUpperCase();
            if (masterName && !DEFAULT_MASTER_SKUS.includes(masterName)) {
                cloudCustomMasters.push(masterName);
            }
        } else {
            skuMappingsDict[m.raw_code] = m;
        }
    });

    syncedCustomMasterSkus = Array.from(new Set(cloudCustomMasters));
    localStorage.setItem('nashir_custom_master_skus', JSON.stringify(syncedCustomMasterSkus));

    renderSkuMappingTable();
    renderMasterSkuBadges();
}

function renderSkuMappingTable() {
    const tbody = document.getElementById('skuMappingTableBody');
    if (!tbody) return;
    const keys = Object.keys(skuMappingsDict);
    if (keys.length === 0) {
        tbody.innerHTML = `<tr><td colspan="3" class="p-4 text-center text-slate-500">Belum ada kamus kode paket khusus.</td></tr>`;
        return;
    }
    tbody.innerHTML = keys.map(k => {
        const m = skuMappingsDict[k];
        return `
            <tr>
                <td class="p-2 font-mono font-bold text-amber-300">${m.raw_code}</td>
                <td class="p-2 font-mono text-emerald-400">${m.preview_label}</td>
                <td class="p-2 text-right"><button onclick="deleteSkuMapping('${m.raw_code}')" class="text-rose-400 hover:underline">Hapus</button></td>
            </tr>
        `;
    }).join('');
}

function openQuickSkuRegister() {
    const listEl = document.getElementById('unknownSkuList');
    const firstUnknown = listEl ? listEl.textContent.split(',')[0].trim() : '';
    const mapInput = document.getElementById('mapRawCode');
    if (mapInput) mapInput.value = firstUnknown;
    switchTab('tabSku');
    renderMasterSkuBadges();
}

function addMappingItemRow() {
    const div = document.createElement('div');
    div.className = 'flex gap-2 map-item-row';
    div.innerHTML = `
        <input type="text" placeholder="SKU Utama (misal: HL50 / XYZN / JLP)" class="map-sku flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono uppercase">
        <input type="number" value="1" min="1" class="map-qty w-24 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs">
    `;
    document.getElementById('mapItemsContainer').appendChild(div);
}

async function saveSkuMapping() {
    const rawCode = normalizePdfHomoglyphs(document.getElementById('mapRawCode').value.trim().toUpperCase());
    if (!rawCode) return alert('Kode inputan wajib diisi!');

    const mergedItems = {};
    let invalidTokens = [];

    document.querySelectorAll('#mapItemsContainer .map-item-row').forEach(row => {
        const rawSkuVal = row.querySelector('.map-sku').value.trim().toUpperCase();
        const qty = parseInt(row.querySelector('.map-qty').value, 10) || 1;
        if (!rawSkuVal) return;

        const parsedMaster = parseSingleTokenAgainstMaster(rawSkuVal, qty);
        if (parsedMaster) {
            mergedItems[parsedMaster.sku] = (mergedItems[parsedMaster.sku] || 0) + parsedMaster.qty;
        } else {
            invalidTokens.push(rawSkuVal);
        }
    });

    if (invalidTokens.length > 0) {
        return alert(`SKU "${invalidTokens.join(', ')}" belum terdaftar sebagai SKU Utama!\n\nKlik tombol "+ Tambah SKU Utama" di bagian atas tab Kamus SKU terlebih dahulu jika ini adalah produk utama baru.`);
    }

    const items = Object.keys(mergedItems).map(sku => ({ sku, qty: mergedItems[sku] }));
    if (items.length === 0) return alert('Isi minimal satu SKU Utama!');

    const previewLabel = buildConvertedSkuLabel(items);
    const { error } = await db.from('sku_mappings').upsert({
        raw_code: rawCode,
        mapped_items: items,
        preview_label: previewLabel,
        updated_at: new Date().toISOString()
    });

    if (error) return alert('Gagal menyimpan ke kamus SKU:\n' + error.message);

    document.getElementById('mapRawCode').value = '';
    document.getElementById('mapItemsContainer').innerHTML = `
        <div class="flex gap-2 map-item-row">
            <input type="text" placeholder="SKU Utama (misal: HL50 / XYZN / JLP)" class="map-sku flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono uppercase">
            <input type="number" value="1" min="1" class="map-qty w-24 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs">
        </div>
    `;

    await loadSkuMappings();
    alert(`Kamus ${rawCode} -> ${previewLabel} berhasil disimpan!`);

    if (pendingUnresolvedRows && pendingUnresolvedRows.rawText) {
        const box = pendingUnresolvedRows.sourceType === 'ANA' ? document.getElementById('anaPasteBox')
            : pendingUnresolvedRows.sourceType === 'KILAT' ? document.getElementById('kilatPasteBox')
            : document.getElementById('pdfPreviewBox');
        box.value = pendingUnresolvedRows.rawText;
        await processPasteInput(pendingUnresolvedRows.sourceType);
    }
}

async function deleteSkuMapping(rawCode) {
    if (!confirm(`Hapus kamus ${rawCode}?`)) return;
    await db.from('sku_mappings').delete().eq('raw_code', rawCode);
    await loadSkuMappings();
}

document.addEventListener('DOMContentLoaded', () => {
    renderMasterSkuBadges();
});
