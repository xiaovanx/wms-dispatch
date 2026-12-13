// =====================================================================
// admin-input-sku.js
// Parser Spreadsheet/TSV, Inputan Ana, Kilat, Simpan PDF, dan Kamus SKU
// =====================================================================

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
    return itemsArr.map(it => `${it.sku}${it.qty}`).join(' + ');
}

function buildCanonicalKey(itemsArr) {
    return [...itemsArr]
        .sort((a, b) => a.sku.localeCompare(b.sku))
        .map(it => `${it.sku}:${it.qty}`)
        .join('|');
}

function resolveSkuWithDictionarySmart(rawSku, qtyVal, dict) {
    const cleanCode = normalizePdfHomoglyphs(String(rawSku || '').trim().toUpperCase());
    const multiplierQty = parseInt(qtyVal, 10) || 1;

    if (dict && dict[cleanCode] && Array.isArray(dict[cleanCode].mapped_items)) {
        const items = dict[cleanCode].mapped_items.map(it => ({
            sku: String(it.sku || '').trim().toUpperCase(),
            qty: (parseInt(it.qty, 10) || 1) * multiplierQty
        }));
        return { resolved: true, items };
    }

    if (typeof resolveSkuWithDictionary === 'function') {
        return resolveSkuWithDictionary(cleanCode, multiplierQty, dict);
    }

    if (/^[A-Z]+$/.test(cleanCode)) {
        return { resolved: true, items: [{ sku: cleanCode, qty: multiplierQty }] };
    }

    const simpleAlphaNum = cleanCode.match(/^([A-Z]+)(\d+)$/);
    if (simpleAlphaNum) {
        return {
            resolved: true,
            items: [{ sku: simpleAlphaNum[1], qty: (parseInt(simpleAlphaNum[2], 10) || 1) * multiplierQty }]
        };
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
            groupedByPacket[key].itemMap[it.sku] = (groupedByPacket[key].itemMap[it.sku] || 0) + it.qty;
        });
    });

    if (unknownCodes.size > 0) {
        pendingUnresolvedRows = { sourceType, defaultCv, rawText };
        document.getElementById('unknownSkuList').textContent = Array.from(unknownCodes).join(', ');
        document.getElementById('unknownSkuBanner').classList.remove('hidden');
    } else {
        document.getElementById('unknownSkuBanner').classList.add('hidden');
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

    textEl.value = '';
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
}

function renderSkuMappingTable() {
    const tbody = document.getElementById('skuMappingTableBody');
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
    const firstUnknown = document.getElementById('unknownSkuList').textContent.split(',')[0].trim();
    document.getElementById('mapRawCode').value = firstUnknown;
    switchTab('tabSku');
}

function addMappingItemRow() {
    const div = document.createElement('div');
    div.className = 'flex gap-2 map-item-row';
    div.innerHTML = `
        <input type="text" placeholder="SKU Fisik Huruf" class="map-sku flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono uppercase">
        <input type="number" value="1" min="1" class="map-qty w-24 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs">
    `;
    document.getElementById('mapItemsContainer').appendChild(div);
}

async function saveSkuMapping() {
    const rawCode = normalizePdfHomoglyphs(document.getElementById('mapRawCode').value.trim().toUpperCase());
    if (!rawCode) return alert('Kode inputan wajib diisi!');

    const items = [];
    document.querySelectorAll('#mapItemsContainer .map-item-row').forEach(row => {
        const rawSkuVal = row.querySelector('.map-sku').value.trim().toUpperCase();
        const qty = parseInt(row.querySelector('.map-qty').value, 10) || 1;
        const comboMatch = rawSkuVal.match(/^([A-Z]+)(\d+)$/);
        if (comboMatch) {
            items.push({ sku: comboMatch[1], qty: (parseInt(comboMatch[2], 10) || 1) * qty });
        } else if (/^[A-Z]+$/.test(rawSkuVal)) {
            items.push({ sku: rawSkuVal, qty });
        }
    });

    if (items.length === 0) return alert('Isi minimal satu SKU fisik huruf!');

    const previewLabel = buildConvertedSkuLabel(items);
    await db.from('sku_mappings').upsert({
        raw_code: rawCode,
        mapped_items: items,
        preview_label: previewLabel,
        updated_at: new Date().toISOString()
    });

    document.getElementById('mapRawCode').value = '';
    document.getElementById('mapItemsContainer').innerHTML = `
        <div class="flex gap-2 map-item-row">
            <input type="text" placeholder="SKU Fisik Huruf (misal: XYZN / HL10)" class="map-sku flex-1 bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono uppercase">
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
