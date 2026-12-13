// =====================================================================
// admin-core.js
// Autentikasi, State Global, Progress Bar, Tabel Monitoring, Edit & Hapus
// =====================================================================

if (typeof pdfjsLib !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

function safeTodayStr() {
    if (typeof getTodayStr === 'function') return getTodayStr();
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split('T')[0];
}

function safeTomorrowStr() {
    if (typeof getTomorrowStr === 'function') return getTomorrowStr();
    const d = new Date(Date.now() + 86400000);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split('T')[0];
}

let adminUser = null;
let adminName = 'Admin';
let selectedDate = safeTodayStr();
let selectedCvFilter = 'ALL';

let allOrders = [];
let allScans = [];
let skuMappingsDict = {};
let pendingUnresolvedRows = [];
let editingOrderObj = null;

let selectedAwbs = new Set();
let pendingDeleteAwbs = [];
let realtimeChannel = null;

function showAdmLoginError(msg) {
    const el = document.getElementById('admLoginError');
    el.textContent = msg;
    el.classList.remove('hidden');
}

async function initAdmin() {
    document.getElementById('sessionDatePicker').value = selectedDate;
    if (typeof db === 'undefined') return showAdmLoginError('Gagal memuat config.js.');
    try {
        const { data: { session } } = await db.auth.getSession();
        if (session && session.user) await onAdminLoggedIn(session.user);
    } catch (err) { console.error(err); }
}

document.getElementById('adminLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    document.getElementById('admLoginError').classList.add('hidden');
    const btn = document.getElementById('btnAdmLoginSubmit');
    btn.disabled = true; btn.textContent = 'Memproses masuk...';
    try {
        const { data, error } = await db.auth.signInWithPassword({
            email: document.getElementById('admEmail').value.trim(),
            password: document.getElementById('admPass').value
        });
        if (error) showAdmLoginError('Login gagal: ' + error.message);
        else if (data && data.user) await onAdminLoggedIn(data.user);
    } catch (err) {
        showAdmLoginError('Kesalahan sistem: ' + err.message);
    } finally {
        btn.disabled = false; btn.textContent = 'Masuk Dashboard Admin';
    }
});

async function onAdminLoggedIn(user) {
    adminUser = user;
    document.getElementById('adminLoginBox').classList.add('hidden');
    try {
        const { data: profile } = await db.from('profiles').select('username').eq('id', user.id).maybeSingle();
        adminName = (profile && profile.username) ? profile.username : (user.email ? user.email.split('@')[0] : 'Admin');
    } catch (e) { adminName = 'Admin'; }
    document.getElementById('admNameLabel').textContent = adminName;

    await loadSkuMappings();
    await reloadDashboard();
    setupAdminRealtime();
}

async function logoutAdmin() {
    try { await db.auth.signOut(); } catch (e) {}
    location.reload();
}

function switchTab(tabId) {
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
    document.getElementById(tabId).classList.remove('hidden');
    document.querySelectorAll('.tab-btn').forEach(b => {
        b.classList.remove('border-emerald-400', 'text-emerald-400');
        b.classList.add('border-transparent', 'text-slate-400');
    });
    const activeBtn = document.getElementById('btn-' + tabId);
    activeBtn.classList.remove('border-transparent', 'text-slate-400');
    activeBtn.classList.add('border-emerald-400', 'text-emerald-400');
}

async function reloadDashboard() {
    selectedDate = document.getElementById('sessionDatePicker').value || safeTodayStr();
    const [ordersRes, scansRes] = await Promise.all([
        db.from('orders').select('*').eq('session_date', selectedDate).order('id', { ascending: true }),
        db.from('scans').select('*').eq('scan_date', selectedDate).order('created_at', { ascending: false })
    ]);
    allOrders = ordersRes.data || [];
    allScans = scansRes.data || [];
    await autoSyncPreDispatchScans();

    const validAwbs = new Set([...allOrders.map(o => o.awb), ...allScans.map(s => s.awb)]);
    selectedAwbs.forEach(awb => { if (!validAwbs.has(awb)) selectedAwbs.delete(awb); });
    document.getElementById('selectedRowCount').textContent = selectedAwbs.size;

    buildCvFilterPills();
    renderAllViews();
}

async function autoSyncPreDispatchScans() {
    const ordersByAwb = {};
    allOrders.forEach(o => { ordersByAwb[o.awb] = o; });
    for (const s of allScans) {
        const o = ordersByAwb[s.awb];
        if (!o) continue;
        const expectedValid = (o.canonical_key === s.canonical_key) ? 'BENAR' : 'SALAH';
        const expectedFulfill = (expectedValid === 'BENAR') ? 'TERPENUHI' : 'CEK_ULANG';
        if (s.validation_status !== expectedValid || s.cv_pt !== o.cv_pt) {
            await db.from('scans').update({ validation_status: expectedValid, cv_pt: o.cv_pt }).eq('id', s.id);
            s.validation_status = expectedValid; s.cv_pt = o.cv_pt;
        }
        if (o.fulfillment_status !== expectedFulfill && o.fulfillment_status !== 'CARRY_OVER') {
            await db.from('orders').update({ fulfillment_status: expectedFulfill, actual_scan_date: s.scan_date }).eq('id', o.id);
            o.fulfillment_status = expectedFulfill;
        }
    }
}

function buildCvFilterPills() {
    const cvSet = new Set(['ALL']);
    allOrders.forEach(o => { if (o.cv_pt) cvSet.add(o.cv_pt); });
    document.getElementById('cvFilterBar').innerHTML = Array.from(cvSet).map(cv => {
        const isActive = selectedCvFilter === cv;
        return `<button onclick="setCvFilter('${cv}')" class="px-3 py-1 rounded-full text-xs font-bold transition ${isActive ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}">${cv === 'ALL' ? 'Semua CV/PT' : cv}</button>`;
    }).join('');
}

function setCvFilter(cv) {
    selectedCvFilter = cv;
    document.getElementById('activeCvLabel').textContent = cv === 'ALL' ? 'Semua CV/PT' : cv;
    buildCvFilterPills();
    renderAllViews();
}

function getFilteredOrders() {
    return selectedCvFilter === 'ALL' ? allOrders : allOrders.filter(o => o.cv_pt === selectedCvFilter);
}

function renderAllViews() {
    updateProgressBars();
    renderRealtimeShortcuts();
    renderMonitorTable();
    renderPivotCrosscheck();
    renderProductAndEkspedisiReports();
}

function updateProgressBars() {
    const orders = getFilteredOrders().filter(o => o.fulfillment_status !== 'CARRY_OVER');
    const total = orders.length;
    const done = orders.filter(o => o.fulfillment_status === 'TERPENUHI').length;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;

    document.getElementById('mainProgressText').textContent = `${pct}% (${done} / ${total} Paket)`;
    document.getElementById('mainProgressBar').style.width = `${pct}%`;

    const byEksp = {};
    orders.forEach(o => {
        if (!byEksp[o.ekspedisi]) byEksp[o.ekspedisi] = { total: 0, done: 0 };
        byEksp[o.ekspedisi].total++;
        if (o.fulfillment_status === 'TERPENUHI') byEksp[o.ekspedisi].done++;
    });

    document.getElementById('ekspedisiProgressGrid').innerHTML = Object.keys(byEksp).map(eksp => {
        const d = byEksp[eksp];
        const epct = d.total > 0 ? Math.round((d.done / d.total) * 100) : 0;
        const isComplete = d.done === d.total && d.total > 0;
        return `
            <div class="bg-slate-900 border border-slate-800 rounded-lg p-2">
                <div class="flex justify-between text-[11px] mb-1">
                    <span class="font-bold text-slate-200">${eksp}</span>
                    <span class="${isComplete ? 'text-emerald-400 font-bold' : 'text-slate-400'}">${d.done}/${d.total} ${isComplete ? '✅' : ''}</span>
                </div>
                <div class="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden"><div class="${isComplete ? 'bg-emerald-500' : 'bg-sky-500'} h-full" style="width: ${epct}%"></div></div>
            </div>
        `;
    }).join('');
}

function renderRealtimeShortcuts() {
    const ordersByAwbAll = {}; allOrders.forEach(o => { ordersByAwbAll[o.awb] = o; });
    const scansByAwb = {}; allScans.forEach(s => { scansByAwb[s.awb] = s; });

    const uninputtedScans = allScans.filter(s => !ordersByAwbAll[s.awb]);
    document.getElementById('shortcutBlmInputCount').textContent = uninputtedScans.length;
    document.getElementById('shortcutBlmInputList').innerHTML = uninputtedScans.length === 0
        ? `<div class="text-slate-500 italic text-[11px]">Tidak ada resi yang menunggu inputan.</div>`
        : uninputtedScans.map(s => `
            <div class="flex items-center justify-between gap-2 bg-slate-950/90 border border-amber-500/20 rounded-lg px-2.5 py-1.5">
                <div class="font-mono text-[11px] truncate"><span class="font-bold text-amber-300">${s.awb}</span> • <span class="font-bold text-white">SKU: ${s.scanned_sku}</span> <span class="text-slate-500">(${s.ekspedisi})</span></div>
                <button type="button" onclick="focusSearchAwb('${s.awb}')" class="shrink-0 bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded text-[10px] font-bold">Lihat</button>
            </div>
        `).join('');

    const wrongSkuPairs = [];
    getFilteredOrders().forEach(o => {
        const s = scansByAwb[o.awb];
        if (s && (o.canonical_key !== s.canonical_key || s.validation_status === 'SALAH')) wrongSkuPairs.push({ order: o, scan: s });
    });
    document.getElementById('shortcutSalahCount').textContent = wrongSkuPairs.length;
    document.getElementById('shortcutSalahList').innerHTML = wrongSkuPairs.length === 0
        ? `<div class="text-slate-500 italic text-[11px]">Semua hasil scan sesuai dengan SKU target.</div>`
        : wrongSkuPairs.map(({ order, scan }) => `
            <div class="flex items-center justify-between gap-2 bg-slate-950/90 border border-rose-500/30 rounded-lg px-2.5 py-1.5">
                <div class="font-mono text-[11px]">
                    <div><span class="font-bold text-white">${order.awb}</span> <span class="text-[10px] text-slate-400">(${order.ekspedisi})</span></div>
                    <div><span class="text-rose-400 font-bold">Scan: ${scan.scanned_sku}</span> → <span class="text-emerald-400 font-bold">Seharusnya: ${order.converted_sku}</span></div>
                </div>
                <button type="button" onclick="focusSearchAwb('${order.awb}')" class="shrink-0 bg-rose-500/20 text-rose-300 px-2 py-0.5 rounded text-[10px] font-bold">Cek</button>
            </div>
        `).join('');
}

function quickFilterMonitor(statusVal) {
    document.getElementById('filterStatusSelect').value = statusVal;
    document.getElementById('searchResiInput').value = '';
    renderMonitorTable();
}

function focusSearchAwb(awb) {
    document.getElementById('filterStatusSelect').value = 'ALL';
    document.getElementById('searchScopeSelect').value = 'BOTH';
    document.getElementById('searchResiInput').value = awb;
    renderMonitorTable();
}

function toggleRowCheckbox(awb, checked) {
    if (checked) selectedAwbs.add(awb); else selectedAwbs.delete(awb);
    document.getElementById('selectedRowCount').textContent = selectedAwbs.size;
}

function toggleAllMonitorCheckboxes(checked) {
    document.querySelectorAll('.monitor-row-checkbox').forEach(cb => {
        cb.checked = checked;
        if (checked) selectedAwbs.add(cb.value); else selectedAwbs.delete(cb.value);
    });
    document.getElementById('selectedRowCount').textContent = selectedAwbs.size;
}

function clearRowSelection() {
    selectedAwbs.clear();
    const m = document.getElementById('checkAllMonitorRows');
    if (m) m.checked = false;
    document.getElementById('selectedRowCount').textContent = '0';
    renderMonitorTable();
}

function selectAllWrongEkspedisi() {
    const ordersByAwb = {}; allOrders.forEach(o => { ordersByAwb[o.awb] = o; });
    selectedAwbs.clear();
    allScans.forEach(s => { const o = ordersByAwb[s.awb]; if (o && o.ekspedisi !== s.ekspedisi) selectedAwbs.add(s.awb); });
    document.getElementById('filterStatusSelect').value = 'SALAH_EKSP';
    renderMonitorTable();
    document.getElementById('selectedRowCount').textContent = selectedAwbs.size;
    if (selectedAwbs.size === 0) {
        document.getElementById('filterStatusSelect').value = 'ALL';
        renderMonitorTable();
        alert('Tidak ditemukan hasil scan yang salah ekspedisi hari ini.');
    }
}

async function changeSingleScanEkspedisi(scanId, newEksp) {
    if (!newEksp) return;
    const { error } = await db.from('scans').update({ ekspedisi: newEksp }).eq('id', scanId);
    if (error) return alert('Gagal: ' + error.message);
    await reloadDashboard();
}

async function applyBatchChangeScanEkspedisi() {
    const targetEksp = document.getElementById('batchTargetEkspSelect').value;
    if (!targetEksp || selectedAwbs.size === 0) return alert('Pilih ekspedisi dan centang minimal 1 resi!');
    const targetScanIds = allScans.filter(s => selectedAwbs.has(s.awb)).map(s => s.id);
    if (targetScanIds.length === 0) return alert('Resi terpilih belum memiliki hasil scan.');
    const { error } = await db.from('scans').update({ ekspedisi: targetEksp }).in('id', targetScanIds);
    if (error) return alert('Gagal: ' + error.message);
    selectedAwbs.clear();
    document.getElementById('filterStatusSelect').value = 'ALL';
    await reloadDashboard();
}

function openSingleDeleteModal(awb) { openDeleteModalForAwbs([awb]); }
function openBatchDeleteModal() {
    if (selectedAwbs.size === 0) return alert('Centang minimal 1 resi!');
    openDeleteModalForAwbs(Array.from(selectedAwbs));
}

function openDeleteModalForAwbs(awbList) {
    pendingDeleteAwbs = awbList;
    const mScans = allScans.filter(s => awbList.includes(s.awb));
    const mOrders = allOrders.filter(o => awbList.includes(o.awb));
    document.getElementById('deleteModalSummaryText').textContent = awbList.length === 1 ? `Resi dipilih: ${awbList[0]}` : `Total ${awbList.length} resi dipilih`;
    document.getElementById('deleteModalAwbPreview').textContent = awbList.join(', ');
    document.getElementById('delScanCountBadge').textContent = mScans.length;
    document.getElementById('delOrderCountBadge').textContent = mOrders.length;
    document.getElementById('delCheckScan').checked = mScans.length > 0;
    document.getElementById('delCheckOrder').checked = mOrders.length > 0;
    document.getElementById('deleteConfirmModal').classList.remove('hidden');
}

function closeDeleteModal() { document.getElementById('deleteConfirmModal').classList.add('hidden'); pendingDeleteAwbs = []; }

async function executeDeleteSelectedData() {
    const delScan = document.getElementById('delCheckScan').checked;
    const delOrder = document.getElementById('delCheckOrder').checked;
    if (!delScan && !delOrder) return alert('Pilih minimal salah satu data yang ingin dihapus!');
    const awbs = [...pendingDeleteAwbs];
    const scanIds = allScans.filter(s => awbs.includes(s.awb)).map(s => s.id);
    const orderIds = allOrders.filter(o => awbs.includes(o.awb)).map(o => o.id);

    if (delScan && scanIds.length > 0) await db.from('scans').delete().in('id', scanIds);
    if (delOrder && orderIds.length > 0) await db.from('orders').delete().in('id', orderIds);
    else if (delScan && !delOrder && orderIds.length > 0) {
        await db.from('orders').update({ fulfillment_status: 'BELUM', actual_scan_date: null }).in('id', orderIds);
    }
    awbs.forEach(a => selectedAwbs.delete(a));
    closeDeleteModal();
    await reloadDashboard();
}

function renderMonitorTable() {
    const search = document.getElementById('searchResiInput').value.trim().toUpperCase();
    const searchScope = document.getElementById('searchScopeSelect').value;
    const statusFilter = document.getElementById('filterStatusSelect').value;
    const sourceFilter = document.getElementById('filterSourceSelect').value;

    const scansByAwb = {}; allScans.forEach(s => { scansByAwb[s.awb] = s; });
    const orders = getFilteredOrders();
    const orderAwbs = new Set(orders.map(o => o.awb));

    let rows = orders.map(o => ({ type: 'ORDER', order: o, scan: scansByAwb[o.awb] || null }));
    if (selectedCvFilter === 'ALL' && (statusFilter === 'ALL' || statusFilter === 'KIRIM_DULUAN')) {
        allScans.forEach(s => { if (!orderAwbs.has(s.awb)) rows.push({ type: 'PRE_DISPATCH_ONLY', order: null, scan: s }); });
    }

    rows = rows.filter(r => {
        if (search) {
            const mIn = r.order && ((r.order.awb || '').includes(search) || (r.order.converted_sku || '').includes(search) || (r.order.order_number || '').includes(search) || (r.order.ekspedisi || '').includes(search));
            const mSc = r.scan && ((r.scan.awb || '').includes(search) || (r.scan.scanned_sku || '').includes(search) || (r.scan.ekspedisi || '').includes(search));
            if (searchScope === 'INPUT' && !mIn) return false;
            if (searchScope === 'SCAN' && !mSc) return false;
            if (searchScope === 'BOTH' && !mIn && !mSc) return false;
        }
        if (sourceFilter !== 'ALL' && (!r.order || r.order.source !== sourceFilter)) return false;
        if (statusFilter === 'BELUM') return r.order && r.order.fulfillment_status === 'BELUM';
        if (statusFilter === 'TERPENUHI') return r.order && r.order.fulfillment_status === 'TERPENUHI';
        if (statusFilter === 'CEK_ULANG') return (r.order && r.order.fulfillment_status === 'CEK_ULANG') || (r.scan && r.scan.validation_status === 'SALAH');
        if (statusFilter === 'SALAH_EKSP') return r.order && r.scan && r.order.ekspedisi !== r.scan.ekspedisi;
        if (statusFilter === 'REVISED') return r.order && r.order.is_revised;
        if (statusFilter === 'KIRIM_DULUAN') return r.type === 'PRE_DISPATCH_ONLY' || (r.order && r.order.is_pre_dispatch_matched);
        return true;
    });

    const tbody = document.getElementById('monitorTableBody');
    if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" class="p-6 text-center text-slate-500">Tidak ada data yang sesuai filter.</td></tr>`;
        return;
    }

    const baseEkspOptions = ['JNT', 'SPX', 'NINJA', 'JNE', 'SICEPAT', 'ANTERAJA', 'GOTO LOG', 'INSTAN & SAMEDAY', 'UMUM'];
    tbody.innerHTML = rows.map((r, idx) => {
        const rowAwb = r.order ? r.order.awb : r.scan.awb;
        const s = r.scan;
        const cbHtml = `<input type="checkbox" value="${rowAwb}" ${selectedAwbs.has(rowAwb) ? 'checked' : ''} onchange="toggleRowCheckbox('${rowAwb}', this.checked)" class="monitor-row-checkbox rounded cursor-pointer">`;

        const renderEkspDropdown = (scanObj) => {
            const optsList = baseEkspOptions.includes(scanObj.ekspedisi) ? baseEkspOptions : [scanObj.ekspedisi, ...baseEkspOptions];
            return `<select onchange="changeSingleScanEkspedisi(${scanObj.id}, this.value)" class="bg-slate-800 border border-slate-600 rounded px-1.5 py-0.5 text-[11px] text-slate-200">${optsList.map(e => `<option value="${e}" ${scanObj.ekspedisi === e ? 'selected' : ''}>${e}</option>`).join('')}</select>`;
        };

        if (r.type === 'PRE_DISPATCH_ONLY') {
            return `
                <tr class="bg-amber-500/10 hover:bg-slate-800/60">
                    <td class="p-3 text-center">${cbHtml}</td>
                    <td class="p-3 text-slate-500">${idx + 1}</td>
                    <td class="p-3"><span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300">BLM INPUT</span></td>
                    <td class="p-3 text-slate-400 italic">Menunggu inputan admin...</td>
                    <td class="p-3 text-center"><span class="text-[11px] text-amber-300 font-semibold">Pre-Dispatch</span></td>
                    <td class="p-3 bg-slate-900/60 font-mono space-y-1">
                        <div class="font-bold text-slate-200 flex flex-wrap items-center gap-1.5"><span>${s.awb}</span>${renderEkspDropdown(s)}</div>
                        <div class="text-sky-300 font-bold">${s.scanned_sku}</div>
                        <div class="text-[10px] text-slate-500">PIC: ${s.pic_username}</div>
                    </td>
                    <td class="p-3 bg-slate-900/60 text-center"><span class="px-2 py-0.5 rounded text-[11px] font-bold bg-amber-500/20 text-amber-300">TERKIRIM DULUAN</span></td>
                    <td class="p-3 text-center"><button onclick="openSingleDeleteModal('${s.awb}')" class="bg-rose-500/20 border border-rose-500/40 px-2.5 py-1 rounded text-[11px] text-rose-300">🗑️ Hapus</button></td>
                </tr>
            `;
        }

        const o = r.order;
        const isWrongEksp = s && o.ekspedisi !== s.ekspedisi;
        const rowHighlight = isWrongEksp ? 'bg-amber-500/15' : o.is_revised ? 'bg-amber-500/10' : (o.fulfillment_status === 'CEK_ULANG' ? 'bg-rose-500/10' : 'hover:bg-slate-800/40');
        const srcBadge = o.source === 'ANA' ? 'bg-slate-700 text-slate-200' : o.source === 'KILAT' ? 'bg-amber-500/20 text-amber-300' : 'bg-purple-500/20 text-purple-300';
        const inputStatusBadge = o.fulfillment_status === 'TERPENUHI' ? `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-500/20 text-emerald-300">Terpenuhi</span>`
            : o.fulfillment_status === 'CEK_ULANG' ? `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-rose-500/20 text-rose-300">Cek Ulang</span>`
            : `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-slate-800 text-slate-400">Belum</span>`;

        let scanCellHtml = `<span class="text-slate-600 italic">Menunggu scan...</span>`, scanStatusHtml = `-`;
        if (s) {
            const isMatch = o.canonical_key === s.canonical_key;
            scanCellHtml = `
                <div class="font-bold text-slate-200 flex flex-wrap items-center gap-1.5"><span>${s.awb}</span>${renderEkspDropdown(s)}</div>
                <div class="${isMatch ? 'text-emerald-400' : 'text-rose-400 font-bold'}">${s.scanned_sku}</div>
                <div class="text-[10px] text-slate-500">PIC: ${s.pic_username}</div>
                ${isWrongEksp ? `<div class="text-[10px] text-amber-300 font-bold mt-0.5">⚠️ Salah Ekspedisi (Seharusnya: ${o.ekspedisi})</div>` : ''}
            `;
            scanStatusHtml = isMatch ? `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-500/20 text-emerald-300">BENAR</span>` : `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-rose-500/20 text-rose-300">SALAH</span>`;
        }

        return `
            <tr class="${rowHighlight}">
                <td class="p-3 text-center">${cbHtml}</td>
                <td class="p-3 text-slate-500">${idx + 1}</td>
                <td class="p-3 space-y-1">
                    <div><span class="px-2 py-0.5 rounded text-[10px] font-bold ${srcBadge}">${o.source}</span> ${o.is_locked ? '🔒' : ''}</div>
                    <div class="text-[11px] font-semibold text-slate-300">${o.cv_pt}</div>
                </td>
                <td class="p-3 font-mono">
                    <div class="font-bold text-white">${o.awb} <span class="text-slate-400 font-normal">| ${o.ekspedisi}</span></div>
                    ${o.order_number ? `<div class="text-[10px] text-slate-400">No. Pesanan: ${o.order_number}</div>` : ''}
                    <div class="text-sky-300 font-bold">${o.converted_sku}</div>
                </td>
                <td class="p-3 text-center">${inputStatusBadge}</td>
                <td class="p-3 bg-slate-900/50 font-mono space-y-0.5">${scanCellHtml}</td>
                <td class="p-3 bg-slate-900/50 text-center">${scanStatusHtml}</td>
                <td class="p-3 text-center">
                    <div class="flex items-center justify-center gap-1">
                        <button onclick="openEditOrderModal(${o.id})" class="bg-slate-800 border border-slate-700 px-2 py-1 rounded text-[11px] text-amber-300">✏️</button>
                        <button onclick="openSingleDeleteModal('${o.awb}')" class="bg-rose-500/20 border border-rose-500/40 px-2 py-1 rounded text-[11px] text-rose-300">🗑️</button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

function openEditOrderModal(orderId) {
    const order = allOrders.find(o => o.id === orderId);
    if (!order) return;
    editingOrderObj = order;
    document.getElementById('editModalAwb').textContent = order.awb;
    document.getElementById('editModalCurrentSku').textContent = order.converted_sku;
    document.getElementById('editModalCv').value = order.cv_pt;
    document.getElementById('editModalEksp').value = order.ekspedisi;
    document.getElementById('editModalLockCheck').checked = true;

    const scan = allScans.find(s => s.awb === order.awb);
    if (scan) {
        document.getElementById('editModalScanHint').textContent = `Hasil Scan User: ${scan.scanned_sku}`;
        document.getElementById('editModalScanHint').classList.remove('hidden');
        document.getElementById('editQuickUseScanWrap').classList.remove('hidden');
    } else {
        document.getElementById('editModalScanHint').classList.add('hidden');
        document.getElementById('editQuickUseScanWrap').classList.add('hidden');
    }

    const container = document.getElementById('editSkuRowsContainer');
    container.innerHTML = '';
    (order.raw_items || []).forEach(it => addEditSkuRow(it.sku, it.qty));
    document.getElementById('editOrderModal').classList.remove('hidden');
}

function addEditSkuRow(skuVal = '', qtyVal = 1) {
    const div = document.createElement('div');
    div.className = 'flex gap-2 edit-sku-row';
    div.innerHTML = `<input type="text" value="${skuVal}" class="ed-sku flex-1 bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono uppercase"><input type="number" value="${qtyVal}" min="1" class="ed-qty w-20 bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs">`;
    document.getElementById('editSkuRowsContainer').appendChild(div);
}

function applyScannedVersionToEdit() {
    if (!editingOrderObj) return;
    const scan = allScans.find(s => s.awb === editingOrderObj.awb);
    if (!scan) return;
    const container = document.getElementById('editSkuRowsContainer');
    container.innerHTML = '';
    (scan.parsed_items || []).forEach(it => addEditSkuRow(it.sku, it.qty));
}

function closeEditModal() { document.getElementById('editOrderModal').classList.add('hidden'); editingOrderObj = null; }

async function saveEditedOrder() {
    if (!editingOrderObj) return;
    const newItems = [];
    document.querySelectorAll('#editSkuRowsContainer .edit-sku-row').forEach(r => {
        const sku = r.querySelector('.ed-sku').value.trim().toUpperCase();
        const qty = parseInt(r.querySelector('.ed-qty').value, 10) || 0;
        if (sku && qty > 0) newItems.push({ sku, qty });
    });
    if (newItems.length === 0) return alert('Minimal harus ada 1 SKU dengan Qty > 0');

    const newConverted = buildConvertedSkuLabel(newItems);
    const newCanonical = buildCanonicalKey(newItems);
    const scan = allScans.find(s => s.awb === editingOrderObj.awb);
    let newStatus = editingOrderObj.fulfillment_status;
    if (scan) {
        newStatus = scan.canonical_key === newCanonical ? 'TERPENUHI' : 'CEK_ULANG';
        await db.from('scans').update({ validation_status: scan.canonical_key === newCanonical ? 'BENAR' : 'SALAH' }).eq('id', scan.id);
    }

    await db.from('orders').update({
        raw_items: newItems,
        converted_sku: newConverted,
        canonical_key: newCanonical,
        cv_pt: document.getElementById('editModalCv').value.trim().toUpperCase() || 'UMUM',
        ekspedisi: document.getElementById('editModalEksp').value.trim().toUpperCase() || 'UMUM',
        is_locked: document.getElementById('editModalLockCheck').checked,
        fulfillment_status: newStatus,
        updated_at: new Date().toISOString()
    }).eq('id', editingOrderObj.id);

    closeEditModal();
    await reloadDashboard();
}

function setupAdminRealtime() {
    if (realtimeChannel) return;
    try {
        realtimeChannel = db.channel('wms-admin-realtime')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => reloadDashboard())
            .on('postgres_changes', { event: '*', schema: 'public', table: 'scans' }, () => reloadDashboard())
            .subscribe();
    } catch (e) {}
}

initAdmin();