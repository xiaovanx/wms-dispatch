// =====================================================================
// admin-input-sku.js
// Master SKU Utama Dinamis, Alias Otomatis, Parser Spreadsheet/TSV,
// Inputan Ana, Kilat, Simpan PDF, dan Kamus SKU Paket
// =====================================================================

// 1. Daftar Default SKU Utama (bisa ditambah/dihapus kapan saja dari UI)
const DEFAULT_MASTER_SKUS = [
    'XYZT', 'XYZO', 'XYZ', 'XYZF', 'XYZN',
    'HL10', 'HL50', 'HL100', 'HLOG', 'HLLV', 'HLKP', 'HLJM',
    'JLP', 'JLPP', 'JLPS', 'JLPG', 'JLPPJ',
    'NSS', 'NSO', 'NSK', 'NSF',
    'NUAEO', 'GKB', 'GKC', 'GKK', 'GKL', 'GKM', 'GKP',
    'SGO', 'SKL', 'YGK', 'BBLS'
];

// 2. Alias otomatis: XYZB selalu dikonversi menjadi XYZN
const SKU_ALIASES = {
    'XYZB': 'XYZN'
};

function getMasterSkuList() {
    let customList = [];
    try {
        customList = JSON.parse(localStorage.getItem('nashir_custom_master_skus') || '[]');
    } catch (e) {
        customList = [];
    }
    const merged = Array.from(new Set([...DEFAULT_MASTER_SKUS, ...customList]))
        .map(s => String(s).trim().toUpperCase())
        .filter(Boolean);

    // Urutkan dari yang terpanjang ke terpendek agar "HL100" dicek sebelum "HL10", "JLPPJ" sebelum "JLP"
    return merged.sort((a, b) => b.length - a.length);
}

function normalizeMasterSkuCode(rawCode) {
    let clean = normalizePdfHomoglyphs(String(rawCode || '').trim().toUpperCase());
    if (SKU_ALIASES[clean]) return SKU_ALIASES[clean];
    return clean;
}

// Menambah Master SKU Utama baru secara fleksibel (disimpan di localStorage + Supabase jika tersedia)
function addNewMasterSkuPrompt() {
    const input = prompt('Masukkan Kode SKU Utama Baru (contoh: HL250 atau NEW1):');
    if (!input) return;
    const clean = normalizeMasterSkuCode(input).replace(/[^A-Z0-9]/g, '');
    if (!clean) return alert('Kode SKU tidak valid!');

    let customList = [];
    try {
        customList = JSON.parse(localStorage.getItem('nashir_custom_master_skus') || '[]');
    } catch (e) {
        customList = [];
    }

    if (!customList.includes(clean) && !DEFAULT_MASTER_SKUS.includes(clean)) {
        customList.push(clean);
        localStorage.setItem('nashir_custom_master_skus', JSON.stringify(customList));
    }

    renderMasterSkuBadges();
    alert(`SKU Utama "${clean}" berhasil ditambahkan! Sekarang "${clean}" dengan Qty 3 otomatis dihitung menjadi "${clean}3".`);
}

function removeCustomMasterSku(code) {
    if (!confirm(`Hapus SKU Utama kustom "${code}"?`)) return;
    let customList = [];
    try {
        customList = JSON.parse(localStorage.getItem('nashir_custom_master_skus') || '[]');
    } catch (e) {
        customList = [];
    }
    customList = customList.filter(c => c !== code);
    localStorage.setItem('nashir_custom_master_skus', JSON.stringify(customList));
    renderMasterSkuBadges();
}

function renderMasterSkuBadges() {
    const container = document.getElementById('masterSkuListContainer');
    if (!container) return;
    let customList = [];
    try {
        customList = JSON.parse(localStorage.getItem('nashir_custom_master_skus') || '[]');
    } catch (e) {
        customList = [];
    }
    const allMasters = getMasterSkuList().slice().sort((a, b) => a.localeCompare(b));
    container.innerHTML = allMasters.map(sku => {
        const isCustom = customList.includes(sku);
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
    if (/GOTO/i.test(c)) return 'GOTO LOG';
    if (/ID\s*EXPRESS|IDX/i.test(c)) return 'ID EXPRESS';
    return c;
}

function parseSpreadsheetText(rawText, sourceType, defaultCv) {
    const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);
    if (lines.length < 2) {
        throw new Error('Format data tidak valid: Minimal harus ada 1 baris Header dan 1 baris data di bawahnya.');
    }

    const delimiter = lines[0].includes('\t') ? '\t' : (lines[0].includes(';') ? ';' : ',');
    const headers = lines[0].split(delimiter).map(h => h.trim().toLowerCase());

    const findCol = (keywords) => headers.findIndex(h => keywords.some(k => h === k || h.includes(k)));

    const idxAwb = findCol(['resi', 'awb', 'tracking', 'no. resi', 'no resi', 'nomor resi']);
    const idxSku = findCol(['seller sku', 'sku', 'kode produk', 'kode barang', 'produk']);
    const idxQty = findCol(['qty', 'jumlah', 'kuantitas', 'total qty']);
    const idxEksp = findCol(['ekspedisi', 'kurir', 'jasa kirim', 'pengiriman', 'courier']);
    const idxOrderNo = findCol(['no. pesanan', 'no pesanan', 'nomor pesanan', 'order id', 'nomor order', 'kode pengambilan']);
    const idxCv = findCol(['cv/pt', 'cv', 'pt', 'entitas', 'toko', 'perusahaan']);
    const idxCity = findCol(['alamat', 'kota', 'kabupaten', 'tujuan', 'city', 'penerima']);

    if (idxAwb === -1 || idxSku === -1) {
        throw new Error('Header wajib memiliki minimal kolom "Resi" dan "SKU"!');
    }

    const records = [];
    for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(delimiter).map(c => c.trim());
        const awb = (cols[idxAwb] || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
        const rawSku = (cols[idxSku] || '').toUpperCase();
        if (!awb || !rawSku) continue;

        const qty = idxQty !== -1 ? (parseInt(cols[idxQty], 10) || 1) : 1;
        const rawEksp = idxEksp !== -1 ? (cols[idxEksp] || 'UMUM').toUpperCase() : 'UMUM';
        const ekspedisi = sourceType === 'INSTAN_PDF' ? 'INSTAN & SAMEDAY' : standardizeCourierName(rawEksp);
        const orderNo = idxOrderNo !== -1 ? (cols[idxOrderNo] || '').toUpperCase() : '';

        let cvPt = defaultCv;
        if ((!cvPt || cvPt === 'AUTO') && idxCv !== -1 && cols[idxCv]) {
            cvPt = cols[idxCv].toUpperCase();
        }
        if (!cvPt || cvPt === 'AUTO') cvPt = 'UMUM';

        const destCity = idxCity !== -1 ? (cols[idxCity] || '').toUpperCase() : '';

        records.push({
            packet_key: awb,
            awb,
            order_number: orderNo,
            raw_sku: rawSku,
            qty,
            ekspedisi,
            raw_ekspedisi: rawEksp,
            cv_pt: cvPt,
            destination_city: destCity
        });
    }

    return records;
}

function buildConvertedSkuLabel(itemsArr) {
    return itemsArr.map(it => `${normalizeMasterSkuCode(it.sku)}${it.qty}`).join(' + ');
}

function buildCanonicalKey(itemsArr) {
    return [...itemsArr]
        .map(it => ({ sku: normalizeMasterSkuCode(it.sku), qty: it.qty }))
        .sort((a, b) => a.sku.localeCompare(b.sku))
        .map(it => `${it.sku}:${it.qty}`)
        .join('|');
}

// Memecah token tunggal berdasarkan Daftar Master SKU Utama
// Contoh: "HL50" -> { sku: "HL50", qty: 1 }, "HL503" -> { sku: "HL50", qty: 3 }, "XYZB" -> { sku: "XYZN", qty: 1 }
function parseSingleTokenAgainstMaster(tokenStr, multiplierQty) {
    let clean = normalizePdfHomoglyphs(String(tokenStr || '').trim().toUpperCase());
    if (!clean) return null;

    // Ganti alias XYZB -> XYZN terlebih dahulu
    if (SKU_ALIASES[clean]) clean = SKU_ALIASES[clean];
    for (const [aliasKey, targetVal] of Object.entries(SKU_ALIASES)) {
        if (clean.startsWith(aliasKey)) {
            clean = targetVal + clean.slice(aliasKey.length);
        }
    }

    const masters = getMasterSkuList();

    // 1. Cek kecocokan persis dengan Master SKU Utama (misal "HL50", "HL100", "XYZN", "JLP-1" -> tidak cocok persis)
    if (masters.includes(clean)) {
        return { sku: clean, qty: multiplierQty };
    }

    // 2. Cek apakah diawali Master SKU Utama + angka qty di belakangnya (misal "HL503" -> "HL50" + "3", "XYZN2" -> "XYZN" + "2")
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

    // 1. Cek di Kamus Paket Supabase terlebih dahulu (misal "HL50(2+1)" atau "XYZN-XYZN")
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

    // 2. Cek langsung sebagai Master SKU Utama atau Master SKU + Angka Qty (misal "HL50", "HL503", "XYZB")
    const directMaster = parseSingleTokenAgainstMaster(cleanCode, multiplierQty);
    if (directMaster) {
        return { resolved: true, items: [directMaster] };
    }

    // 3. Jika berbentuk gabungan tanda "+" atau "-" yang semua komponennya adalah Master SKU Utama (misal "XYZN-XYZN" atau "XYZB-XYZB" atau "HL50 + JLP")
    if (/^[A-Z0-9]+(?:\s*[+-]\s*[A-Z0-9]+)+$/.test(cleanCode)) {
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

    // 4. Jika belum dikenali (misal "HL50(2+1)" atau "JLP-1" yang belum ada di kamus) -> minta didaftarkan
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

    let rawRecords = [];
    try {
        rawRecords = parseSpreadsheetText(rawText, sourceType, defaultCv);
    } catch (err) {
        return alert(err.message);
    }

    if (rawRecords.length === 0) {
        return alert('Tidak ditemukan baris data di bawah header.');
    }

    const groupedByPacket = {};
    const unknownCodes = new Set();

    rawRecords.forEach(rec => {
        const resolved = resolveSkuWithDictionarySmart(rec.raw_sku, rec.qty, skuMappingsDict);
        if (!resolved.resolved) {
            unknownCodes.add(resolved.unknownCode);
            return;
        }

        const key = rec.packet_key;
        if (!groupedByPacket[key]) {
            groupedByPacket[key] = {
                awb: rec.awb,
                orderNumbers: new Set(),
                ekspedisi: rec.ekspedisi,
                rawEkspedisi: rec.raw_ekspedisi,
                cv_pt: rec.cv_pt,
                destination_city: rec.destination_city,
                source: sourceType,
                itemMap: {}
            };
        }

        if (rec.order_number) groupedByPacket[key].orderNumbers.add(rec.order_number);
        if (!groupedByPacket[key].destination_city && rec.destination_city) {
            groupedByPacket[key].destination_city = rec.destination_city;
        }

        resolved.items.forEach(it => {
            const normSku = normalizeMasterSkuCode(it.sku);
            groupedByPacket[key].itemMap[normSku] = (groupedByPacket[key].itemMap[normSku] || 0) + it.qty;
        });
    });

    if (unknownCodes.size > 0) {
        const listStr = Array.from(unknownCodes).join(', ');
        pendingUnresolvedRows = { sourceType, defaultCv, rawText };
        const listEl = document.getElementById('unknownSkuList');
        const bannerEl = document.getElementById('unknownSkuBanner');
        if (listEl) listEl.textContent = listStr;
        if (bannerEl) bannerEl.classList.remove('hidden');

        // Jika semua baris tertahan karena kode SKU belum dikenal, langsung beri tahu user dan buka tab Kamus SKU
        if (Object.keys(groupedByPacket).length === 0) {
            const goRegister = confirm(`Ditemukan kode SKU baru yang belum terdaftar di Kamus SKU:\n\n[ ${listStr} ]\n\nKlik OK untuk mendaftarkan kode SKU tersebut sekarang (data Anda akan otomatis diproses setelah disimpan).`);
            if (goRegister) {
                openQuickSkuRegister();
            }
            return;
        } else {
            alert(`Perhatian: Sebagian baris memiliki kode SKU baru yang belum terdaftar:\n[ ${listStr} ]\n\nBaris yang sudah dikenal akan disimpan sekarang, sedangkan kode baru tersebut bisa Anda daftarkan di tab Kamus SKU.`);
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
                const isMatch = todayScan.canonical_key === canonicalKey;
                newStatus = isMatch ? 'TERPENUHI' : 'CEK_ULANG';
                await db.from('scans').update({ validation_status: isMatch ? 'BENAR' : 'SALAH', cv_pt: g.cv_pt }).eq('id', todayScan.id);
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
                const isMatch = todayScan.canonical_key === canonicalKey;
                status = isMatch ? 'TERPENUHI' : 'CEK_ULANG';
                actualScanDate = todayScan.scan_date;
                await db.from('scans').update({ validation_status: isMatch ? 'BENAR' : 'SALAH', cv_pt: g.cv_pt }).eq('id', todayScan.id);
            } else if (preScan && preScan.canonical_key === canonicalKey) {
                status = 'TERPENUHI';
                isPreMatched = true;
                actualScanDate = preScan.scan_date;
                await db.from('scans').update({ validation_status: 'BENAR', cv_pt: g.cv_pt }).eq('id', preScan.id);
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
            if (insertErr) return alert('Gagal menyimpan ke database:\n' + insertErr.message);
        }
    }

    if (unknownCodes.size === 0) {
        textEl.value = '';
    }
    await reloadDashboard();
    switchTab('tabMonitor');
    alert(`Selesai memproses ${sourceType}:\n• ${countInserted} Resi Unik ditambahkan\n• ${countSkipped} Identik dilewati\n• ${countRevised} Revisi\n• ${countLockedSkipped} Terkunci (🔒)`);
}

function handleExcelUpload(event, targetTextareaId) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        const wb = XLSX.read(e.target.result, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        document.getElementById(targetTextareaId).value = XLSX.utils.sheet_to_csv(ws, { FS: '\t' });
    };
    reader.readAsArrayBuffer(file);
}

async function loadSkuMappings() {
    const { data } = await db.from('sku_mappings').select('*').order('raw_code', { ascending: true });
    skuMappingsDict = {};
    (data || []).forEach(m => { skuMappingsDict[m.raw_code] = m; });
    renderSkuMappingTable();
    injectMasterSkuManagerUi();
}

// Menyisipkan panel Daftar SKU Utama + Tombol "+ Tambah SKU Utama" otomatis di tab Kamus SKU
function injectMasterSkuManagerUi() {
    const tabSku = document.getElementById('tabSku');
    if (!tabSku || document.getElementById('masterSkuPanel')) return;

    const panel = document.createElement('div');
    panel.id = 'masterSkuPanel';
    panel.className = 'mb-4 p-4 rounded-xl bg-slate-900/80 border border-slate-700';
    panel.innerHTML = `
        <div class="flex items-center justify-between mb-2">
            <div>
                <h4 class="text-xs font-bold text-amber-300 uppercase tracking-wider">Daftar SKU Utama Aktif (Auto XYZB → XYZN)</h4>
                <p class="text-[11px] text-slate-400">Kode di bawah ini diakui sebagai nama SKU utama (misal: HL50 + Qty 3 = HL503, bukan HL150).</p>
            </div>
            <button type="button" onclick="addNewMasterSkuPrompt()" class="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold">
                + Tambah SKU Utama
            </button>
        </div>
        <div id="masterSkuListContainer" class="flex flex-wrap gap-1.5 mt-2"></div>
    `;
    tabSku.insertBefore(panel, tabSku.firstChild);
    renderMasterSkuBadges();
}

function renderSkuMappingTable() {
    const tbody = document.getElementById('skuMappingTableBody');
    if (!tbody) return;
    const keys = Object.keys(skuMappingsDict);
    if (keys.length === 0) {
        tbody.innerHTML = `<tr><td colspan="3" class="p-4 text-center text-slate-500">Belum ada kamus kode SKU khusus.</td></tr>`;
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
    injectMasterSkuManagerUi();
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

        // Cocokkan terhadap Daftar Master SKU Utama (bukan regex huruf buta yang merusak HL50!)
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
