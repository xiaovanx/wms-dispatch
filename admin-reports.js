// =====================================================================
// admin-reports.js
// Pivot Crosscheck, Laporan Produk & Ekspedisi, PDF A5, Carry Over & Tutup Buku
// =====================================================================

let cachedProductRows = [];

function renderPivotCrosscheck() {
    const orders = getFilteredOrders().filter(o => o.fulfillment_status !== 'CARRY_OVER');
    const scansByAwb = {};
    allScans.forEach(s => { scansByAwb[s.awb] = s; });

    const pivotGroups = {};
    orders.forEach(o => {
        const key = `${o.cv_pt}|||${o.ekspedisi}`;
        if (!pivotGroups[key]) {
            pivotGroups[key] = { cv_pt: o.cv_pt, ekspedisi: o.ekspedisi, inResi: 0, inSkus: {}, scResi: 0, scSkus: {} };
        }
        const g = pivotGroups[key];
        g.inResi++;
        (o.raw_items || []).forEach(it => { g.inSkus[it.sku] = (g.inSkus[it.sku] || 0) + it.qty; });

        const s = scansByAwb[o.awb];
        if (s && s.validation_status === 'BENAR') {
            g.scResi++;
            (s.parsed_items || []).forEach(it => { g.scSkus[it.sku] = (g.scSkus[it.sku] || 0) + it.qty; });
        } else if (o.is_pre_dispatch_matched) {
            g.scResi++;
            (o.raw_items || []).forEach(it => { g.scSkus[it.sku] = (g.scSkus[it.sku] || 0) + it.qty; });
        }
    });

    const tbody = document.getElementById('pivotTableBody');
    const groupKeys = Object.keys(pivotGroups).sort();
    if (groupKeys.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="p-6 text-center text-slate-500">Belum ada data untuk ditampilkan di Pivot.</td></tr>`;
        return;
    }

    let grandInResi = 0, grandScResi = 0;
    tbody.innerHTML = groupKeys.map(k => {
        const g = pivotGroups[k];
        grandInResi += g.inResi;
        grandScResi += g.scResi;

        const allSkuNames = Array.from(new Set([...Object.keys(g.inSkus), ...Object.keys(g.scSkus)])).sort();
        let isAllSkuMatch = g.inResi === g.scResi;

        const inSkuHtml = allSkuNames.map(sku => `<span class="inline-block bg-slate-800 px-1.5 py-0.5 rounded mr-1 mb-1 font-mono">${sku}: <b>${g.inSkus[sku] || 0}</b></span>`).join('');
        const scSkuHtml = allSkuNames.map(sku => {
            const target = g.inSkus[sku] || 0;
            const actual = g.scSkus[sku] || 0;
            const diff = actual - target;
            if (diff !== 0) isAllSkuMatch = false;
            const diffTag = diff === 0 ? '' : `<span class="text-rose-400 font-bold">(${diff > 0 ? '+' + diff : diff})</span>`;
            return `<span class="inline-block bg-slate-800 px-1.5 py-0.5 rounded mr-1 mb-1 font-mono">${sku}: <b>${actual}</b> ${diffTag}</span>`;
        }).join('');

        const klopBadge = isAllSkuMatch && g.inResi > 0
            ? `<span class="px-2.5 py-1 rounded-full text-xs font-extrabold bg-emerald-500/20 text-emerald-300">✅ KLOP</span>`
            : `<span class="px-2.5 py-1 rounded-full text-xs font-bold bg-amber-500/20 text-amber-300">⏳ Selisih (${g.scResi - g.inResi})</span>`;

        return `
            <tr class="hover:bg-slate-800/40">
                <td class="p-3 font-bold text-slate-200">${g.cv_pt}</td>
                <td class="p-3 font-bold text-sky-400">${g.ekspedisi}</td>
                <td class="p-3"><div class="font-bold text-white mb-1">${g.inResi} Resi</div><div>${inSkuHtml}</div></td>
                <td class="p-3 bg-slate-900/50"><div class="font-bold text-white mb-1">${g.scResi} Resi</div><div>${scSkuHtml}</div></td>
                <td class="p-3 text-center">${klopBadge}</td>
            </tr>
        `;
    }).join('') + `
        <tr class="bg-slate-800 font-bold text-emerald-400">
            <td colspan="2" class="p-3">TOTAL KESELURUHAN</td>
            <td class="p-3">${grandInResi} Resi</td>
            <td class="p-3">${grandScResi} Resi</td>
            <td class="p-3 text-center">${grandInResi === grandScResi && grandInResi > 0 ? '✅ SEMUA KLOP' : '⏳ PROSES'}</td>
        </tr>
    `;
}

function renderProductAndEkspedisiReports() {
    const orders = getFilteredOrders().filter(o => o.fulfillment_status !== 'CARRY_OVER');
    const orderAwbSet = new Set(orders.map(o => o.awb));
    const targetSkuTotals = {}, actualSkuTotals = {};

    orders.forEach(o => {
        (o.raw_items || []).forEach(it => { targetSkuTotals[it.sku] = (targetSkuTotals[it.sku] || 0) + it.qty; });
    });

    allScans.forEach(s => {
        if (selectedCvFilter !== 'ALL' && !orderAwbSet.has(s.awb)) return;
        (s.parsed_items || []).forEach(it => { actualSkuTotals[it.sku] = (actualSkuTotals[it.sku] || 0) + it.qty; });
    });

    const allSkus = Array.from(new Set([...Object.keys(targetSkuTotals), ...Object.keys(actualSkuTotals)])).sort();
    let sumTarget = 0, sumActual = 0;

    cachedProductRows = allSkus.map(sku => {
        const t = targetSkuTotals[sku] || 0;
        const a = actualSkuTotals[sku] || 0;
        sumTarget += t; sumActual += a;
        return { sku, target: t, actual: a, diff: a - t };
    });

    document.getElementById('productReportBody').innerHTML = cachedProductRows.map((r, i) => `
        <tr>
            <td class="p-2.5 text-slate-500">${i + 1}</td>
            <td class="p-2.5 font-mono font-bold text-white">${r.sku}</td>
            <td class="p-2.5 text-right font-mono">${r.target}</td>
            <td class="p-2.5 text-right font-mono font-bold text-emerald-400">${r.actual}</td>
            <td class="p-2.5 text-right font-mono ${r.diff === 0 ? 'text-slate-500' : 'text-amber-400'}">${r.diff}</td>
        </tr>
    `).join('');

    document.getElementById('productReportFoot').innerHTML = `
        <tr>
            <td colspan="2" class="p-2.5">TOTAL KESELURUHAN</td>
            <td class="p-2.5 text-right font-mono">${sumTarget} pcs</td>
            <td class="p-2.5 text-right font-mono">${sumActual} pcs</td>
            <td class="p-2.5 text-right font-mono">${sumActual - sumTarget}</td>
        </tr>
    `;

    const ekspStats = {}, handoverEkspSet = new Set();
    orders.forEach(o => {
        handoverEkspSet.add(o.ekspedisi);
        const rawCourier = (o.raw_items && o.raw_items[0] && o.raw_items[0].raw_courier) ? o.raw_items[0].raw_courier : o.ekspedisi;
        const baseCourier = typeof normalizeReportBaseCourier === 'function' ? normalizeReportBaseCourier(rawCourier) : o.ekspedisi;

        if (!ekspStats[baseCourier]) ekspStats[baseCourier] = { target: 0, valid: 0, cities: {} };
        ekspStats[baseCourier].target++;
        if (o.fulfillment_status === 'TERPENUHI') ekspStats[baseCourier].valid++;
        if (o.destination_city) ekspStats[baseCourier].cities[o.destination_city] = (ekspStats[baseCourier].cities[o.destination_city] || 0) + 1;
    });

    document.getElementById('pdfHandoverEkspSelect').innerHTML = `<option value="ALL">Semua Ekspedisi</option>` +
        Array.from(handoverEkspSet).sort().map(k => `<option value="${k}">${k}</option>`).join('');

    document.getElementById('ekspedisiReportBody').innerHTML = Object.keys(ekspStats).sort().map(k => {
        const st = ekspStats[k];
        const citySummary = Object.entries(st.cities).map(([c, n]) => `${c} (${n})`).join(', ') || '-';
        return `
            <tr>
                <td class="p-2.5 font-bold text-sky-400">${k}</td>
                <td class="p-2.5 text-right">${st.target}</td>
                <td class="p-2.5 text-right font-bold text-emerald-400">${st.valid}</td>
                <td class="p-2.5 text-[11px] text-slate-400">${citySummary}</td>
            </tr>
        `;
    }).join('');
}

function copyProductReport(format) {
    if (cachedProductRows.length === 0) return alert('Belum ada data produk.');
    let text = '', totalOut = 0;
    if (format === 'EXCEL') {
        text = 'SKU\tTarget Inputan\tAktual Keluar\tSelisih\n';
        cachedProductRows.forEach(r => { totalOut += r.actual; text += `${r.sku}\t${r.target}\t${r.actual}\t${r.diff}\n`; });
        text += `TOTAL KESELURUHAN\t\t${totalOut}\t`;
    } else {
        text = `*LAPORAN PRODUK KELUAR (${selectedDate} - ${selectedCvFilter})*\n`;
        cachedProductRows.forEach(r => { totalOut += r.actual; text += `• ${r.sku} : ${r.actual} pcs\n`; });
        text += `*TOTAL KESELURUHAN : ${totalOut} pcs*`;
    }
    navigator.clipboard.writeText(text);
    alert(`Laporan Produk (${format}) berhasil disalin!`);
}

async function generateHandoverPdf() {
    const ekspFilter = document.getElementById('pdfHandoverEkspSelect').value;
    const orders = getFilteredOrders().filter(o => o.fulfillment_status === 'TERPENUHI' && (ekspFilter === 'ALL' || o.ekspedisi === ekspFilter));
    if (orders.length === 0) return alert('Tidak ada paket Terpenuhi untuk dicetak.');

    const hoNumber = `HO-${selectedDate.replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;
    try {
        await db.from('handovers').insert({ ho_number: hoNumber, session_date: selectedDate, cv_pt: selectedCvFilter, ekspedisi: ekspFilter, total_paket: orders.length, pic_username: adminName });
    } catch (e) {}

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });
    doc.setFontSize(11);
    doc.text(`SURAT JALAN SERAH TERIMA (HANDOVER 3PL)`, 10, 12);
    doc.setFontSize(8);
    doc.text(`No. HO: ${hoNumber} | Tanggal: ${selectedDate} | Entitas: ${selectedCvFilter} | Kurir: ${ekspFilter} | Total: ${orders.length} Paket`, 10, 18);

    doc.autoTable({
        startY: 22,
        head: [['No', 'Nomor Resi (AWB)', 'Kurir', 'SKU']],
        body: orders.map((o, i) => [i + 1, o.awb, o.ekspedisi, o.converted_sku]),
        styles: { fontSize: 7, cellPadding: 1.5 },
        margin: { left: 10, right: 10 }
    });

    const finalY = doc.lastAutoTable.finalY + 12;
    doc.text(`Diserahkan Oleh (${adminName}),`, 15, finalY);
    doc.text(`Diterima Kurir (${ekspFilter}),`, 95, finalY);
    doc.text(`( __________________ )`, 15, finalY + 16);
    doc.text(`( __________________ )`, 95, finalY + 16);
    doc.save(`${hoNumber}_${ekspFilter}.pdf`);
}

async function carryOverUnfulfilled() {
    const unfulfilled = getFilteredOrders().filter(o => o.fulfillment_status === 'BELUM' || o.fulfillment_status === 'CEK_ULANG');
    if (unfulfilled.length === 0) return alert('Semua paket sudah terpenuhi.');
    const nextDate = safeTomorrowStr();
    if (!confirm(`Pindahkan ${unfulfilled.length} paket belum ter-scan ke tanggal ${nextDate}?`)) return;

    const { error } = await db.rpc('carry_over_orders', { p_order_ids: unfulfilled.map(o => o.id), p_next_date: nextDate, p_admin_name: adminName });
    if (error) return alert('Gagal Carry Over: ' + error.message);
    await reloadDashboard();
    alert(`${unfulfilled.length} paket berhasil dipindahkan ke ${nextDate}.`);
}

async function closeDailyBook() {
    if (!confirm(`Tutup Buku Tanggal ${selectedDate} & Unduh Backup Excel?`)) return;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cachedProductRows.map(r => ({
        'SKU Murni': r.sku, 'Target Inputan': r.target, 'Aktual Fisik Keluar': r.actual, 'Selisih': r.diff
    }))), 'Laporan_Produk');

    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(allOrders.map(o => ({
        'Tanggal': o.session_date, 'CV_PT': o.cv_pt, 'Sumber': o.source, 'No_Resi': o.awb, 'No_Pesanan': o.order_number || '',
        'Ekspedisi': o.ekspedisi, 'SKU_Target': o.converted_sku, 'Status': o.fulfillment_status, 'Terkunci': o.is_locked ? 'YA' : 'TIDAK'
    }))), 'Detail_Inputan');

    const orderAwbs = new Set(allOrders.map(o => o.awb));
    const lintasHariNotes = [];
    allOrders.filter(o => o.fulfillment_status === 'BELUM' || o.fulfillment_status === 'CARRY_OVER').forEach(o => {
        lintasHariNotes.push({ 'Kategori': 'CARRY OVER', 'No_Resi': o.awb, 'CV_PT': o.cv_pt, 'Ekspedisi': o.ekspedisi, 'Rincian': o.converted_sku });
    });
    allScans.filter(s => !orderAwbs.has(s.awb)).forEach(s => {
        lintasHariNotes.push({ 'Kategori': 'KIRIM DULUAN', 'No_Resi': s.awb, 'CV_PT': s.cv_pt || 'MENUNGGU_ANA', 'Ekspedisi': s.ekspedisi, 'Rincian': s.scanned_sku });
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(lintasHariNotes), 'Catatan_Lintas_Hari');

    XLSX.writeFile(wb, `Backup_Dispatch_${selectedDate}.xlsx`);
    try { await db.rpc('cleanup_old_operational_data', { p_days_to_keep: 14 }); } catch (e) {}
    alert('Backup Excel berhasil diunduh!');
}