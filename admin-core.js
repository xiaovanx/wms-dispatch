// =====================================================================
// admin-core.js
// Autentikasi Admin Anti-Macet, Reload Dashboard, Monitoring, Edit Modal,
// Validasi Order-Insensitive (XYZT1XYZN1 == XYZN1XYZT1),
// Tutup Buku Harian, Seleksi Titipan Besok, dan Auto-Cleanup Tengah Malam
// =====================================================================

// Pengaman global agar fungsi lintas file tidak pernah melempar ReferenceError
window.renderPivotTable = window.renderPivotTable || function () {};
window.renderProductAndEkspedisiReports = window.renderProductAndEkspedisiReports || function () {};
window.normalizePdfHomoglyphs = window.normalizePdfHomoglyphs || function (str) {
    return String(str || '').replace(/[\u200B-\u200D\uFEFF]/g, '');
};

let allOrders = [];
let allScans = [];
let skuMappingsDict = {};
let activeCvFilter = 'ALL';
let selectedDate = '';
let pendingUnresolvedRows = null;
let editingOrderObj = null;
let editingMatchedScanObj = null;
let selectedMonitorAwbs = new Set();
let pendingDeleteTargets = { awbs: [], orderIds: [], scanIds: [] };
let closeBookSourceDate = '';
let adminRealtimeChannel = null;

function showAdminToast(message, type = 'success') {
    let toast = document.getElementById('adminFloatingToast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'adminFloatingToast';
        document.body.appendChild(toast);
    }
    const styles = type === 'error'
        ? 'bg-rose-950/95 border-rose-500 text-rose-100'
        : type === 'warning'
            ? 'bg-amber-950/95 border-amber-500 text-amber-100'
            : 'bg-emerald-950/95 border-emerald-500 text-emerald-100';

    toast.className = `fixed bottom-5 right-5 z-[9999] max-w-md px-4 py-3 rounded-xl shadow-2xl border text-xs font-semibold transition-all duration-300 whitespace-pre-line ${styles}`;
    toast.textContent = message;
    toast.style.opacity = '1';
    toast.style.transform = 'translateY(0)';

    clearTimeout(window._adminToastTimer);
    window._adminToastTimer = setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(12px)';
    }, 6500);
}

function getLocalTodayIso() {
    const now = new Date();
    const offsetMs = now.getTimezoneOffset() * 60000;
    return new Date(now.getTime() - offsetMs).toISOString().split('T')[0];
}

function getNextIsoDate(isoDateStr) {
    const d = new Date(`${isoDateStr}T00:00:00`);
    d.setDate(d.getDate() + 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

// Helper pembatas waktu request agar tidak menggantung selamanya saat sinyal lambat
function withTimeout(promise, ms = 12000, label = 'Koneksi database') {
    return Promise.race([
        promise,
        new Promise((_, reject) =>
            setTimeout(() => reject(new Error(`${label} terlalu lama (timeout ${ms / 1000} detik). Periksa koneksi internet Anda.`)), ms)
        )
    ]);
}

window.addEventListener('DOMContentLoaded', async () => {
    const todayIso = getLocalTodayIso();
    const picker = document.getElementById('sessionDatePicker');
    if (picker) picker.value = todayIso;
    selectedDate = todayIso;

    try {
        if (typeof db === 'undefined') {
            throw new Error('Konfigurasi Supabase (supabase-config.js) gagal dimuat.');
        }
        const { data: { session } } = await withTimeout(db.auth.getSession(), 10000, 'Cek sesi login');
        if (session && session.user) {
            await verifyAndEnterAdmin(session.user);
        }
    } catch (err) {
        console.warn('Auto-session check:', err.message);
        const errEl = document.getElementById('admLoginError');
        if (errEl) {
            errEl.textContent = err.message;
            errEl.classList.remove('hidden');
        }
    }
});

document.getElementById('adminLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('admLoginError');
    const btn = document.getElementById('btnAdmLoginSubmit');
    errEl.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Memeriksa akun...';

    try {
        if (typeof db === 'undefined') {
            throw new Error('Konfigurasi Supabase (supabase-config.js) tidak ditemukan.');
        }

        const { data, error } = await withTimeout(
            db.auth.signInWithPassword({
                email: document.getElementById('admEmail').value.trim(),
                password: document.getElementById('admPass').value
            }),
            15000,
            'Autentikasi login'
        );

        if (error) {
            throw new Error('Gagal masuk: ' + error.message);
        }

        btn.textContent = 'Memverifikasi hak Admin...';
        await verifyAndEnterAdmin(data.user);
    } catch (err) {
        errEl.textContent = err.message || 'Terjadi kesalahan saat masuk.';
        errEl.classList.remove('hidden');
    } finally {
        btn.disabled = false;
        btn.textContent = 'Masuk Dashboard Admin';
    }
});

async function verifyAndEnterAdmin(user) {
    const { data: profile, error: profErr } = await withTimeout(
        db.from('profiles').select('*').eq('id', user.id).single(),
        12000,
        'Memuat profil admin'
    );

    if (profErr || !profile || profile.role !== 'admin') {
        await db.auth.signOut();
        throw new Error('Akses ditolak! Akun ini tidak terdaftar sebagai Admin.');
    }

    // Langsung buka layar dashboard begitu role Admin terverifikasi
    const nameLabel = document.getElementById('admNameLabel');
    if (nameLabel) nameLabel.textContent = profile.full_name || user.email;
    const loginBox = document.getElementById('adminLoginBox');
    if (loginBox) loginBox.classList.add('hidden');

    // Muat kamus SKU & data dashboard dengan pengaman agar tidak memblokir UI
    try {
        if (typeof loadSkuMappings === 'function') {
            await loadSkuMappings();
        }
    } catch (e) {
        console.warn('loadSkuMappings warning:', e);
    }

    try {
        await reloadDashboard();
    } catch (e) {
        console.warn('reloadDashboard warning:', e);
        showAdminToast('⚠️ Sebagian data gagal dimuat: ' + e.message, 'warning');
    }

    if (!adminRealtimeChannel) {
        adminRealtimeChannel = db.channel('admin-realtime')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'scans' }, () => reloadDashboard())
            .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => reloadDashboard())
            .subscribe();
    }
}

async function logoutAdmin() {
    await db.auth.signOut();
    location.reload();
}

function switchTab(tabId) {
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
    document.querySelectorAll('.tab-btn').forEach(b => {
        b.classList.remove('border-emerald-400', 'text-emerald-400');
        b.classList.add('border-transparent', 'text-slate-400');
    });
    const targetPanel = document.getElementById(tabId);
    if (targetPanel) targetPanel.classList.remove('hidden');
    const activeBtn = document.getElementById('btn-' + tabId);
    if (activeBtn) {
        activeBtn.classList.remove('border-transparent', 'text-slate-400');
        activeBtn.classList.add('border-emerald-400', 'text-emerald-400');
    }
}

async function checkStalePreviousDaysData() {
    try {
        const todayIso = getLocalTodayIso();
        const [{ count: oldOrderCount }, { count: oldScanCount }] = await Promise.all([
            db.from('orders').select('id', { count: 'exact', head: true }).lt('session_date', todayIso),
            db.from('scans').select('id', { count: 'exact', head: true }).lt('scan_date', todayIso)
        ]);

        const totalStale = (oldOrderCount || 0) + (oldScanCount || 0);
        const banner = document.getElementById('staleDataBanner');
        const countLabel = document.getElementById('staleDataCountText');
        if (banner && countLabel) {
            if (totalStale > 0) {
                countLabel.textContent = `${oldOrderCount || 0} Inputan & ${oldScanCount || 0} Scan`;
                banner.classList.remove('hidden');
            } else {
                banner.classList.add('hidden');
            }
        }
    } catch (e) {
        console.warn('checkStalePreviousDaysData skip:', e);
    }
}

async function reloadDashboard() {
    selectedDate = document.getElementById('sessionDatePicker').value;

    const [{ data: orders }, { data: scans }] = await Promise.all([
        db.from('orders').select('*').eq('session_date', selectedDate).order('created_at', { ascending: false }),
        db.from('scans').select('*').eq('scan_date', selectedDate).order('scanned_at', { ascending: false })
    ]);

    allOrders = orders || [];
    allScans = scans || [];

    try {
        await autoReconcileOrderInsensitiveMatches();
    } catch (e) {
        console.warn('autoReconcile warning:', e);
    }

    const validAwbs = new Set([...allOrders.map(o => o.awb), ...allScans.map(s => s.awb)]);
    selectedMonitorAwbs.forEach(awb => {
        if (!validAwbs.has(awb)) selectedMonitorAwbs.delete(awb);
    });

    buildCvFilterPills();
    renderProgressBars();
    renderMonitorShortcutCards();
    renderMonitorTable();

    try {
        if (typeof window.renderPivotTable === 'function') window.renderPivotTable();
        if (typeof window.renderProductAndEkspedisiReports === 'function') window.renderProductAndEkspedisiReports();
    } catch (reportErr) {
        console.warn('Laporan render skip:', reportErr);
    }

    await checkStalePreviousDaysData();
}

async function autoReconcileOrderInsensitiveMatches() {
    const scanByAwb = {};
    allScans.forEach(s => { scanByAwb[s.awb] = s; });

    for (const o of allOrders) {
        const sc = scanByAwb[o.awb];
        if (!sc) continue;

        const orderCanon = o.canonical_key || (typeof buildCanonicalKey === 'function' ? buildCanonicalKey(o.raw_items || []) : '');
        const scanCanon = typeof getScanCanonicalKey === 'function' ? getScanCanonicalKey(sc) : (sc.canonical_key || '');
        if (!orderCanon || !scanCanon) continue;

        const isMatch = orderCanon === scanCanon;
        const expectedOrderStatus = isMatch ? 'TERPENUHI' : 'CEK_ULANG';
        const expectedScanStatus = isMatch ? 'BENAR' : 'SALAH';

        if (o.fulfillment_status !== expectedOrderStatus) {
            o.fulfillment_status = expectedOrderStatus;
            await db.from('orders').update({
                fulfillment_status: expectedOrderStatus,
                actual_scan_date: sc.scan_date
            }).eq('id', o.id);
        }

        if (sc.validation_status !== expectedScanStatus || sc.canonical_key !== scanCanon) {
            sc.validation_status = expectedScanStatus;
            sc.canonical_key = scanCanon;
            await db.from('scans').update({
                validation_status: expectedScanStatus,
                canonical_key: scanCanon,
                cv_pt: o.cv_pt
            }).eq('id', sc.id);
        }
    }
}

function buildCvFilterPills() {
    const cvSet = new Set(['ALL']);
    allOrders.forEach(o => { if (o.cv_pt) cvSet.add(o.cv_pt); });
    allScans.forEach(s => { if (s.cv_pt && s.cv_pt !== 'PENDING_INPUT') cvSet.add(s.cv_pt); });

    const bar = document.getElementById('cvFilterBar');
    if (!bar) return;
    bar.innerHTML = Array.from(cvSet).map(cv => {
        const isActive = activeCvFilter === cv;
        const label = cv === 'ALL' ? 'Semua CV/PT' : cv;
        return `<button onclick="setCvFilter('${cv}')" class="cv-pill px-3 py-1 rounded-full text-xs font-bold transition ${isActive ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}">${label}</button>`;
    }).join('');
}

function setCvFilter(cv) {
    activeCvFilter = cv;
    document.getElementById('activeCvLabel').textContent = cv === 'ALL' ? 'Semua CV/PT' : cv;
    buildCvFilterPills();
    renderProgressBars();
    renderMonitorShortcutCards();
    renderMonitorTable();
    try {
        if (typeof window.renderPivotTable === 'function') window.renderPivotTable();
        if (typeof window.renderProductAndEkspedisiReports === 'function') window.renderProductAndEkspedisiReports();
    } catch (e) {}
}

function getFilteredOrders() {
    if (activeCvFilter === 'ALL') return allOrders;
    return allOrders.filter(o => o.cv_pt === activeCvFilter);
}

function getFilteredScans() {
    if (activeCvFilter === 'ALL') return allScans;
    return allScans.filter(s => s.cv_pt === activeCvFilter || s.cv_pt === 'PENDING_INPUT');
}

function renderProgressBars() {
    const orders = getFilteredOrders();
    const total = orders.length;
    const fulfilled = orders.filter(o => o.fulfillment_status === 'TERPENUHI').length;
    const pct = total === 0 ? 0 : Math.round((fulfilled / total) * 100);

    document.getElementById('mainProgressText').textContent = `${pct}% (${fulfilled} / ${total} Paket Terpenuhi)`;
    document.getElementById('mainProgressBar').style.width = `${pct}%`;

    const byEksp = {};
    orders.forEach(o => {
        const k = o.ekspedisi || 'LAINNYA';
        if (!byEksp[k]) byEksp[k] = { total: 0, done: 0 };
        byEksp[k].total++;
        if (o.fulfillment_status === 'TERPENUHI') byEksp[k].done++;
    });

    const grid = document.getElementById('ekspedisiProgressGrid');
    grid.innerHTML = Object.keys(byEksp).sort().map(k => {
        const item = byEksp[k];
        const p = item.total === 0 ? 0 : Math.round((item.done / item.total) * 100);
        return `
            <div class="bg-slate-900 border border-slate-800 rounded-lg p-2">
                <div class="flex justify-between text-[11px] font-bold">
                    <span class="text-slate-300 truncate">${k}</span>
                    <span class="text-emerald-400">${item.done}/${item.total}</span>
                </div>
                <div class="w-full bg-slate-800 h-1.5 rounded-full mt-1 overflow-hidden">
                    <div class="bg-sky-500 h-full" style="width:${p}%"></div>
                </div>
            </div>
        `;
    }).join('');
}

function quickFilterMonitor(statusVal) {
    document.getElementById('filterStatusSelect').value = statusVal;
    renderMonitorTable();
}

function renderMonitorShortcutCards() {
    const orders = getFilteredOrders();
    const scans = getFilteredScans();

    const orderAwbSet = new Set(orders.map(o => o.awb));
    const blmInputScans = scans.filter(s => !orderAwbSet.has(s.awb));

    const scanByAwb = {};
    scans.forEach(s => { scanByAwb[s.awb] = s; });

    const salahSkuOrders = orders.filter(o => {
        const sc = scanByAwb[o.awb];
        return o.fulfillment_status === 'CEK_ULANG' || (sc && sc.validation_status === 'SALAH');
    });

    const blmCountEl = document.getElementById('shortcutBlmInputCount');
    const blmListEl = document.getElementById('shortcutBlmInputList');
    if (blmCountEl && blmListEl) {
        blmCountEl.textContent = blmInputScans.length;
        if (blmInputScans.length === 0) {
            blmListEl.innerHTML = `<div class="text-slate-500 italic text-[11px]">Tidak ada resi yang menunggu inputan.</div>`;
        } else {
            blmListEl.innerHTML = blmInputScans.map(s => `
                <div class="flex items-center justify-between gap-2 bg-slate-950/80 border border-amber-500/20 rounded-lg px-2.5 py-1.5">
                    <div class="min-w-0">
                        <span class="font-mono font-bold text-amber-200">${s.awb}</span>
                        <span class="text-slate-400 text-[11px] ml-1.5">• ${s.ekspedisi}</span>
                        <div class="font-mono text-[11px] text-emerald-300 truncate">Scan PIC: <b>${s.converted_sku}</b> <span class="text-slate-500">(${s.scanner_name || 'PIC'})</span></div>
                    </div>
                    <button type="button" onclick="openSingleDeleteModal('${s.awb}')" class="shrink-0 text-[10px] bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 px-2 py-1 rounded">Hapus</button>
                </div>
            `).join('');
        }
    }

    const salahCountEl = document.getElementById('shortcutSalahCount');
    const salahListEl = document.getElementById('shortcutSalahList');
    if (salahCountEl && salahListEl) {
        salahCountEl.textContent = salahSkuOrders.length;
        if (salahSkuOrders.length === 0) {
            salahListEl.innerHTML = `<div class="text-slate-500 italic text-[11px]">Semua hasil scan sesuai dengan SKU target.</div>`;
        } else {
            salahListEl.innerHTML = salahSkuOrders.map(o => {
                const sc = scanByAwb[o.awb];
                return `
                    <div class="flex items-center justify-between gap-2 bg-slate-950/80 border border-rose-500/25 rounded-lg px-2.5 py-1.5">
                        <div class="min-w-0">
                            <div class="font-mono font-bold text-rose-200">${o.awb} <span class="text-[10px] text-slate-400 font-sans">(${o.cv_pt} • ${o.ekspedisi})</span></div>
                            <div class="text-[11px] font-mono truncate">
                                <span class="text-sky-300">Target: <b>${o.converted_sku}</b></span>
                                <span class="text-slate-500 mx-1">vs</span>
                                <span class="text-rose-400">Scan: <b>${sc ? sc.converted_sku : '-'}</b></span>
                            </div>
                        </div>
                        <button type="button" onclick="openEditOrderModal('${o.id}')" class="shrink-0 text-[10px] bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 px-2 py-1 rounded">✏️ Edit</button>
                    </div>
                `;
            }).join('');
        }
    }
}

function buildMonitorMergedRows() {
    const orders = getFilteredOrders();
    const scans = getFilteredScans();

    const scanByAwb = {};
    scans.forEach(s => { scanByAwb[s.awb] = s; });

    const mergedRows = [];
    const seenAwbs = new Set();

    orders.forEach(o => {
        seenAwbs.add(o.awb);
        const sc = scanByAwb[o.awb] || null;
        const isWrongEksp = Boolean(sc && o.ekspedisi && sc.ekspedisi && o.ekspedisi !== sc.ekspedisi);
        mergedRows.push({
            awb: o.awb,
            order: o,
            scan: sc,
            isWrongEksp
        });
    });

    scans.forEach(s => {
        if (!seenAwbs.has(s.awb)) {
            mergedRows.push({
                awb: s.awb,
                order: null,
                scan: s,
                isWrongEksp: false
            });
        }
    });

    return mergedRows;
}

function renderMonitorTable() {
    const searchScope = document.getElementById('searchScopeSelect')?.value || 'BOTH';
    const q = document.getElementById('searchResiInput').value.trim().toUpperCase();
    const fStatus = document.getElementById('filterStatusSelect').value;
    const fSource = document.getElementById('filterSourceSelect').value;

    const mergedRows = buildMonitorMergedRows();

    const filtered = mergedRows.filter(row => {
        const { awb, order: o, scan: sc, isWrongEksp } = row;

        if (fSource !== 'ALL') {
            if (!o || o.source !== fSource) return false;
        }

        if (fStatus === 'BELUM' && (!o || o.fulfillment_status !== 'BELUM')) return false;
        if (fStatus === 'TERPENUHI' && (!o || o.fulfillment_status !== 'TERPENUHI')) return false;
        if (fStatus === 'CEK_ULANG' && (!o || o.fulfillment_status !== 'CEK_ULANG')) return false;
        if (fStatus === 'SALAH_EKSP' && !isWrongEksp) return false;
        if (fStatus === 'REVISED' && (!o || !o.is_revised)) return false;
        if (fStatus === 'KIRIM_DULUAN' && o !== null) return false;

        if (q) {
            const matchInput = o && (
                awb.includes(q) ||
                (o.order_number || '').toUpperCase().includes(q) ||
                (o.converted_sku || '').toUpperCase().includes(q) ||
                (o.ekspedisi || '').toUpperCase().includes(q) ||
                (o.cv_pt || '').toUpperCase().includes(q)
            );
            const matchScan = sc && (
                awb.includes(q) ||
                (sc.converted_sku || '').toUpperCase().includes(q) ||
                (sc.ekspedisi || '').toUpperCase().includes(q) ||
                (sc.scanner_name || '').toUpperCase().includes(q)
            );

            if (searchScope === 'INPUT' && !matchInput) return false;
            if (searchScope === 'SCAN' && !matchScan) return false;
            if (searchScope === 'BOTH' && !matchInput && !matchScan) return false;
        }

        return true;
    });

    const tbody = document.getElementById('monitorTableBody');
    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" class="p-6 text-center text-slate-500">Tidak ada data transaksi pada filter ini.</td></tr>`;
        updateSelectionUi(filtered);
        return;
    }

    tbody.innerHTML = filtered.map((row, idx) => {
        const { awb, order: o, scan: sc, isWrongEksp } = row;
        const isChecked = selectedMonitorAwbs.has(awb) ? 'checked' : '';

        if (!o && sc) {
            return `
                <tr class="bg-amber-950/20 hover:bg-slate-800/40">
                    <td class="p-3 text-center"><input type="checkbox" class="monitor-row-check rounded" data-awb="${awb}" ${isChecked} onchange="toggleSingleMonitorCheckbox('${awb}', this.checked)"></td>
                    <td class="p-3 text-slate-500">${idx + 1}</td>
                    <td class="p-3"><span class="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold text-[10px]">KIRIM DULUAN</span></td>
                    <td class="p-3 text-slate-400 italic font-mono">${awb} (Belum diinput Admin)</td>
                    <td class="p-3 text-center"><span class="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[11px]">Menunggu Inputan</span></td>
                    <td class="p-3 bg-slate-900/60 font-mono">
                        <div class="font-bold text-slate-200">${sc.awb}</div>
                        <div class="text-emerald-400">${sc.converted_sku} <span class="text-slate-400 font-sans">(${sc.ekspedisi} - ${sc.scanner_name || 'PIC'})</span></div>
                    </td>
                    <td class="p-3 bg-slate-900/60 text-center"><span class="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold text-[11px]">KIRIM DULUAN</span></td>
                    <td class="p-3 text-center">
                        <button type="button" onclick="openSingleDeleteModal('${awb}')" class="text-xs bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 px-2 py-1 rounded">🗑️ Hapus</button>
                    </td>
                </tr>
            `;
        }

        const badgeStatus = o.fulfillment_status === 'TERPENUHI'
            ? `<span class="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold text-[11px]">TERPENUHI</span>`
            : o.fulfillment_status === 'CEK_ULANG'
                ? `<span class="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold text-[11px]">CEK ULANG</span>`
                : `<span class="px-2 py-0.5 rounded bg-slate-800 text-slate-400 text-[11px]">BELUM</span>`;

        const scanCol = sc
            ? `<div class="font-mono font-bold text-slate-200">${sc.awb}</div>
               <div class="font-mono ${sc.validation_status === 'BENAR' ? 'text-emerald-400' : 'text-rose-400'}">${sc.converted_sku}</div>
               <div class="text-[10px] ${isWrongEksp ? 'text-amber-300 font-bold' : 'text-slate-400'}">
                   Eksp Scan: <b>${sc.ekspedisi}</b> ${isWrongEksp ? '⚠️ BEDA EKSPEDISI!' : ''} • PIC: ${sc.scanner_name || '-'}
               </div>`
            : `<span class="text-slate-600 italic">Belum di-scan gudang</span>`;

        const scanStatusBadge = !sc ? '-'
            : sc.validation_status === 'BENAR'
                ? `<span class="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold text-[11px]">BENAR</span>`
                : `<span class="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 font-bold text-[11px]">SALAH</span>`;

        return `
            <tr class="${isWrongEksp ? 'bg-amber-950/15' : ''} hover:bg-slate-800/40">
                <td class="p-3 text-center"><input type="checkbox" class="monitor-row-check rounded" data-awb="${awb}" ${isChecked} onchange="toggleSingleMonitorCheckbox('${awb}', this.checked)"></td>
                <td class="p-3 text-slate-500">${idx + 1}</td>
                <td class="p-3">
                    <div class="font-bold text-slate-200">${o.cv_pt}</div>
                    <div class="text-[10px] text-sky-400 font-semibold">${o.source} • ${o.ekspedisi}</div>
                    ${o.is_locked ? `<span class="inline-block mt-0.5 text-[10px] bg-amber-500/20 text-amber-300 px-1.5 rounded">🔒 Terkunci</span>` : ''}
                </td>
                <td class="p-3 font-mono">
                    <div class="font-bold text-white">${o.awb}</div>
                    ${o.order_number ? `<div class="text-[10px] text-slate-400">Pesanan/Kode: ${o.order_number}</div>` : ''}
                    <div class="text-sky-300 font-bold">${o.converted_sku}</div>
                    ${o.is_revised ? `<div class="text-[10px] text-amber-300 font-sans mt-0.5">⚠️ ${o.revision_note}</div>` : ''}
                </td>
                <td class="p-3 text-center">${badgeStatus}</td>
                <td class="p-3 bg-slate-900/50">${scanCol}</td>
                <td class="p-3 bg-slate-900/50 text-center">${scanStatusBadge}</td>
                <td class="p-3 text-center">
                    <div class="flex flex-col gap-1 items-center">
                        <button type="button" onclick="openEditOrderModal('${o.id}')" class="w-full text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 px-2 py-1 rounded text-amber-300">✏️ Edit</button>
                        <button type="button" onclick="openSingleDeleteModal('${o.awb}')" class="w-full text-xs bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 px-2 py-1 rounded text-rose-300">🗑️ Hapus</button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');

    updateSelectionUi(filtered);
}

// =====================================================================
// COPY WA RESI BELUM TERPENUHI
// =====================================================================
function copyUnfulfilledToWa() {
    const unfulfilled = getFilteredOrders().filter(o => o.fulfillment_status === 'BELUM');
    if (unfulfilled.length === 0) {
        return alert('Semua inputan hari ini sudah terpenuhi / ter-scan!');
    }

    const lines = [
        `*DAFTAR RESI BELUM TER-SCAN (${selectedDate})*`,
        `Filter: ${activeCvFilter === 'ALL' ? 'Semua CV/PT' : activeCvFilter} | Total: ${unfulfilled.length} Paket`,
        `--------------------------------`
    ];
    unfulfilled.forEach((o, i) => {
        lines.push(`${i + 1}. *${o.awb}* | ${o.converted_sku} | ${o.ekspedisi} (${o.cv_pt})`);
    });

    navigator.clipboard.writeText(lines.join('\n')).then(() => {
        showAdminToast(`Berhasil menyalin ${unfulfilled.length} resi yang belum ter-scan ke clipboard!`);
        alert(`Berhasil menyalin ${unfulfilled.length} resi yang belum ter-scan ke clipboard (siap paste ke WhatsApp)!`);
    });
}

// =====================================================================
// CHECKBOX & BATCH AKSI (UBAH CV/PT, UBAH EKSPEDISI & HAPUS)
// =====================================================================
function toggleSingleMonitorCheckbox(awb, checked) {
    if (checked) selectedMonitorAwbs.add(awb);
    else selectedMonitorAwbs.delete(awb);
    updateSelectionUi();
}

function toggleAllMonitorCheckboxes(checked) {
    document.querySelectorAll('.monitor-row-check').forEach(cb => {
        const awb = cb.getAttribute('data-awb');
        cb.checked = checked;
        if (checked) selectedMonitorAwbs.add(awb);
        else selectedMonitorAwbs.delete(awb);
    });
    updateSelectionUi();
}

function clearRowSelection() {
    selectedMonitorAwbs.clear();
    const headCb = document.getElementById('checkAllMonitorRows');
    if (headCb) headCb.checked = false;
    document.querySelectorAll('.monitor-row-check').forEach(cb => { cb.checked = false; });
    updateSelectionUi();
}

function selectAllWrongEkspedisi() {
    const mergedRows = buildMonitorMergedRows();
    let count = 0;
    mergedRows.forEach(r => {
        if (r.isWrongEksp) {
            selectedMonitorAwbs.add(r.awb);
            count++;
        }
    });
    renderMonitorTable();
    if (count === 0) {
        alert('Tidak ada resi dengan salah penetapan ekspedisi pada filter aktif saat ini.');
    }
}

function updateSelectionUi(visibleRows) {
    const countEl = document.getElementById('selectedRowCount');
    if (countEl) countEl.textContent = selectedMonitorAwbs.size;

    const headCb = document.getElementById('checkAllMonitorRows');
    if (headCb && Array.isArray(visibleRows) && visibleRows.length > 0) {
        headCb.checked = visibleRows.every(r => selectedMonitorAwbs.has(r.awb));
    }
}

async function applyBatchChangeCvPt() {
    if (selectedMonitorAwbs.size === 0) {
        return alert('Centang minimal satu resi terlebih dahulu!');
    }
    const newCv = document.getElementById('batchTargetCvInput').value.trim().toUpperCase();
    if (!newCv) {
        return alert('Ketik nama CV/PT tujuan terlebih dahulu (misal: CV SNM)!');
    }

    const awbList = Array.from(selectedMonitorAwbs);
    const ordersToUpdate = allOrders.filter(o => awbList.includes(o.awb));
    const scansToUpdate = allScans.filter(s => awbList.includes(s.awb));

    if (!confirm(`Ubah CV/PT menjadi "${newCv}" untuk ${awbList.length} resi terpilih?`)) return;

    if (ordersToUpdate.length > 0) {
        await db.from('orders').update({ cv_pt: newCv }).in('id', ordersToUpdate.map(o => o.id));
    }
    if (scansToUpdate.length > 0) {
        await db.from('scans').update({ cv_pt: newCv }).in('id', scansToUpdate.map(s => s.id));
    }

    document.getElementById('batchTargetCvInput').value = '';
    clearRowSelection();
    await reloadDashboard();
    showAdminToast(`Berhasil mengubah CV/PT menjadi "${newCv}" untuk ${awbList.length} resi.`);
}

async function applyBatchChangeScanEkspedisi() {
    if (selectedMonitorAwbs.size === 0) {
        return alert('Centang minimal satu resi terlebih dahulu!');
    }
    const targetEksp = document.getElementById('batchTargetEkspSelect').value;
    if (!targetEksp) {
        return alert('Pilih ekspedisi tujuan pada dropdown terlebih dahulu!');
    }

    const awbList = Array.from(selectedMonitorAwbs);
    const scansToUpdate = allScans.filter(s => awbList.includes(s.awb));
    if (scansToUpdate.length === 0) {
        return alert('Resi yang dipilih belum memiliki data hasil scan user.');
    }

    if (!confirm(`Ubah ekspedisi hasil scan menjadi "${targetEksp}" untuk ${scansToUpdate.length} resi terpilih?`)) return;

    const scanIds = scansToUpdate.map(s => s.id);
    const { error } = await db.from('scans')
        .update({ ekspedisi: targetEksp })
        .in('id', scanIds);

    if (error) return alert('Gagal mengubah ekspedisi scan: ' + error.message);

    clearRowSelection();
    await reloadDashboard();
    showAdminToast(`Berhasil mengubah ekspedisi hasil scan menjadi "${targetEksp}" untuk ${scansToUpdate.length} resi.`);
}

// =====================================================================
// HAPUS SATUAN & BATCH (DENGAN OPSI HAPUS HASIL SCAN / INPUTAN)
// =====================================================================
function openSingleDeleteModal(awb) {
    openDeleteModalForAwbs([awb]);
}

function openBatchDeleteModal() {
    if (selectedMonitorAwbs.size === 0) {
        return alert('Centang minimal satu resi terlebih dahulu untuk dihapus!');
    }
    openDeleteModalForAwbs(Array.from(selectedMonitorAwbs));
}

function openDeleteModalForAwbs(awbList) {
    const matchedOrders = allOrders.filter(o => awbList.includes(o.awb));
    const matchedScans = allScans.filter(s => awbList.includes(s.awb));

    pendingDeleteTargets = {
        awbs: awbList,
        orderIds: matchedOrders.map(o => o.id),
        scanIds: matchedScans.map(s => s.id)
    };

    document.getElementById('deleteModalSummaryText').textContent = `Resi terpilih: ${awbList.length} resi`;
    document.getElementById('deleteModalAwbPreview').textContent = awbList.join(', ');
    document.getElementById('delScanCountBadge').textContent = matchedScans.length;
    document.getElementById('delOrderCountBadge').textContent = matchedOrders.length;

    const chkScan = document.getElementById('delCheckScan');
    const chkOrder = document.getElementById('delCheckOrder');
    const wrapScan = document.getElementById('deleteOptScanWrap');
    const wrapOrder = document.getElementById('deleteOptOrderWrap');

    if (matchedScans.length > 0) {
        chkScan.disabled = false;
        chkScan.checked = true;
        wrapScan.classList.remove('opacity-50');
    } else {
        chkScan.disabled = true;
        chkScan.checked = false;
        wrapScan.classList.add('opacity-50');
    }

    if (matchedOrders.length > 0) {
        chkOrder.disabled = false;
        chkOrder.checked = matchedScans.length === 0;
        wrapOrder.classList.remove('opacity-50');
    } else {
        chkOrder.disabled = true;
        chkOrder.checked = false;
        wrapOrder.classList.add('opacity-50');
    }

    document.getElementById('deleteConfirmModal').classList.remove('hidden');
}

function closeDeleteModal() {
    document.getElementById('deleteConfirmModal').classList.add('hidden');
}

async function executeDeleteSelectedData() {
    const delScan = document.getElementById('delCheckScan').checked;
    const delOrder = document.getElementById('delCheckOrder').checked;

    if (!delScan && !delOrder) {
        return alert('Pilih minimal satu jenis data yang ingin dihapus (Hasil Scan atau Inputan Target)!');
    }

    const btn = document.getElementById('btnConfirmDeleteExec');
    btn.disabled = true;
    btn.textContent = 'Menghapus...';

    try {
        if (delScan && pendingDeleteTargets.scanIds.length > 0) {
            for (let i = 0; i < pendingDeleteTargets.scanIds.length; i += 200) {
                const { error: scanErr } = await db.from('scans')
                    .delete()
                    .in('id', pendingDeleteTargets.scanIds.slice(i, i + 200));
                if (scanErr) throw scanErr;
            }

            if (!delOrder && pendingDeleteTargets.orderIds.length > 0) {
                for (let i = 0; i < pendingDeleteTargets.orderIds.length; i += 200) {
                    const { error: resetErr } = await db.from('orders')
                        .update({
                            fulfillment_status: 'BELUM',
                            actual_scan_date: null,
                            is_pre_dispatch_matched: false
                        })
                        .in('id', pendingDeleteTargets.orderIds.slice(i, i + 200));
                    if (resetErr) throw resetErr;
                }
            }
        }

        if (delOrder && pendingDeleteTargets.orderIds.length > 0) {
            for (let i = 0; i < pendingDeleteTargets.orderIds.length; i += 200) {
                const { error: ordErr } = await db.from('orders')
                    .delete()
                    .in('id', pendingDeleteTargets.orderIds.slice(i, i + 200));
                if (ordErr) throw ordErr;
            }
        }

        closeDeleteModal();
        clearRowSelection();
        showAdminToast('✅ Data berhasil dihapus!');
        await reloadDashboard();
        alert('Data berhasil dihapus sesuai pilihan Anda.');
    } catch (err) {
        alert('Gagal menghapus data: ' + err.message);
    } finally {
        btn.disabled = false;
        btn.textContent = '🗑️ Hapus Sekarang';
    }
}

// =====================================================================
// EDIT & KUNCI TARGET ORDER
// =====================================================================
function openEditOrderModal(orderId) {
    const order = allOrders.find(o => o.id === orderId);
    if (!order) return;

    editingOrderObj = order;
    editingMatchedScanObj = allScans.find(s => s.awb === order.awb) || null;

    document.getElementById('editModalAwb').textContent = order.awb;
    document.getElementById('editModalCurrentSku').textContent = order.converted_sku;
    document.getElementById('editModalCv').value = order.cv_pt;
    document.getElementById('editModalEksp').value = order.ekspedisi;
    document.getElementById('editModalLockCheck').checked = true;

    const hintEl = document.getElementById('editModalScanHint');
    const quickWrap = document.getElementById('editQuickUseScanWrap');
    if (editingMatchedScanObj) {
        hintEl.textContent = `Versi Scan User: ${editingMatchedScanObj.converted_sku}`;
        hintEl.classList.remove('hidden');
        quickWrap.classList.remove('hidden');
    } else {
        hintEl.classList.add('hidden');
        quickWrap.classList.add('hidden');
    }

    const container = document.getElementById('editSkuRowsContainer');
    container.innerHTML = '';
    (order.raw_items || []).forEach(it => addEditSkuRow(it.sku, it.qty));
    document.getElementById('editOrderModal').classList.remove('hidden');
}

function addEditSkuRow(skuVal, qtyVal) {
    const div = document.createElement('div');
    div.className = 'flex gap-2 edit-sku-row';
    div.innerHTML = `
        <input type="text" value="${skuVal}" placeholder="SKU Fisik" class="edit-sku flex-1 bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono uppercase">
        <input type="number" value="${qtyVal}" min="1" class="edit-qty w-20 bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs">
        <button type="button" onclick="this.parentElement.remove()" class="text-rose-400 px-2">✕</button>
    `;
    document.getElementById('editSkuRowsContainer').appendChild(div);
}

function applyScannedVersionToEdit() {
    if (!editingMatchedScanObj) return;
    const container = document.getElementById('editSkuRowsContainer');
    container.innerHTML = '';
    const items = Array.isArray(editingMatchedScanObj.scanned_items) && editingMatchedScanObj.scanned_items.length > 0
        ? editingMatchedScanObj.scanned_items
        : (parseConcatenatedMasterSkus(editingMatchedScanObj.converted_sku, 1) || []);
    items.forEach(it => addEditSkuRow(it.sku, it.qty));
}

function closeEditModal() {
    document.getElementById('editOrderModal').classList.add('hidden');
}

async function saveEditedOrder() {
    if (!editingOrderObj) return;
    const newCv = document.getElementById('editModalCv').value.trim().toUpperCase() || 'UMUM';
    const newEksp = document.getElementById('editModalEksp').value.trim().toUpperCase() || 'UMUM';
    const isLocked = document.getElementById('editModalLockCheck').checked;

    const itemMap = {};
    document.querySelectorAll('#editSkuRowsContainer .edit-sku-row').forEach(row => {
        const rawSku = row.querySelector('.edit-sku').value.trim().toUpperCase();
        const qty = parseInt(row.querySelector('.edit-qty').value, 10) || 1;
        if (!rawSku) return;

        const parsedSingle = parseSingleTokenAgainstMaster(rawSku, qty);
        if (parsedSingle) {
            itemMap[parsedSingle.sku] = (itemMap[parsedSingle.sku] || 0) + parsedSingle.qty;
        } else {
            const parsedConcat = parseConcatenatedMasterSkus(rawSku, qty);
            if (parsedConcat) {
                parsedConcat.forEach(it => {
                    itemMap[it.sku] = (itemMap[it.sku] || 0) + it.qty;
                });
            }
        }
    });

    const itemsArr = Object.keys(itemMap).map(sku => ({ sku, qty: itemMap[sku] }));
    if (itemsArr.length === 0) return alert('Isi minimal satu SKU Utama yang valid!');

    const convertedSku = buildConvertedSkuLabel(itemsArr);
    const canonicalKey = buildCanonicalKey(itemsArr);

    let newStatus = editingOrderObj.fulfillment_status;
    if (editingMatchedScanObj) {
        const scanCanon = getScanCanonicalKey(editingMatchedScanObj);
        const isMatch = scanCanon === canonicalKey;
        newStatus = isMatch ? 'TERPENUHI' : 'CEK_ULANG';
        await db.from('scans').update({
            canonical_key: scanCanon,
            validation_status: isMatch ? 'BENAR' : 'SALAH',
            cv_pt: newCv
        }).eq('id', editingMatchedScanObj.id);
    }

    await db.from('orders').update({
        cv_pt: newCv,
        ekspedisi: newEksp,
        raw_items: itemsArr,
        converted_sku: convertedSku,
        canonical_key: canonicalKey,
        is_locked: isLocked,
        is_revised: true,
        revision_note: `Koreksi Admin: ${editingOrderObj.converted_sku} -> ${convertedSku}`,
        fulfillment_status: newStatus
    }).eq('id', editingOrderObj.id);

    closeEditModal();
    showAdminToast('✅ Perubahan target resi berhasil disimpan!');
    await reloadDashboard();
}

// =====================================================================
// TUTUP BUKU HARIAN, BACKUP EXCEL, PILIH TITIPAN & CLEANUP
// =====================================================================
async function openCloseBookModal(fromStaleBanner = false) {
    const todayIso = getLocalTodayIso();
    closeBookSourceDate = selectedDate;

    if (fromStaleBanner) {
        const { data: oldestOrder } = await db.from('orders')
            .select('session_date')
            .lt('session_date', todayIso)
            .order('session_date', { ascending: true })
            .limit(1);
        const { data: oldestScan } = await db.from('scans')
            .select('scan_date')
            .lt('scan_date', todayIso)
            .order('scan_date', { ascending: true })
            .limit(1);

        const candidateDates = [];
        if (oldestOrder && oldestOrder[0]) candidateDates.push(oldestOrder[0].session_date);
        if (oldestScan && oldestScan[0]) candidateDates.push(oldestScan[0].scan_date);
        candidateDates.sort();
        if (candidateDates.length > 0) {
            closeBookSourceDate = candidateDates[0];
            document.getElementById('sessionDatePicker').value = closeBookSourceDate;
            await reloadDashboard();
        }
    }

    const targetNextDate = getNextIsoDate(closeBookSourceDate);
    document.getElementById('carryOverTargetDateLabel').textContent = targetNextDate;

    const orderAwbSet = new Set(allOrders.map(o => o.awb));
    const unfulfilledOrders = allOrders.filter(o => o.fulfillment_status !== 'TERPENUHI');
    const pendingInputScans = allScans.filter(s => !orderAwbSet.has(s.awb));

    const container = document.getElementById('carryOverCandidatesContainer');
    const itemsHtml = [];

    unfulfilledOrders.forEach(o => {
        itemsHtml.push(`
            <label class="flex items-center justify-between gap-2 p-2.5 hover:bg-slate-800/60 cursor-pointer">
                <div class="flex items-center gap-2.5 min-w-0">
                    <input type="checkbox" class="carry-over-check rounded text-amber-500" data-type="ORDER" data-id="${o.id}" checked onchange="updateCarryOverSelectedCount()">
                    <div class="min-w-0">
                        <div class="font-mono font-bold text-white">${o.awb} <span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-sans">INPUTAN ${o.fulfillment_status}</span></div>
                        <div class="text-[11px] text-slate-400 truncate">${o.converted_sku} • ${o.ekspedisi} (${o.cv_pt})</div>
                    </div>
                </div>
            </label>
        `);
    });

    pendingInputScans.forEach(s => {
        itemsHtml.push(`
            <label class="flex items-center justify-between gap-2 p-2.5 hover:bg-slate-800/60 cursor-pointer bg-amber-950/15">
                <div class="flex items-center gap-2.5 min-w-0">
                    <input type="checkbox" class="carry-over-check rounded text-amber-500" data-type="SCAN" data-id="${s.id}" checked onchange="updateCarryOverSelectedCount()">
                    <div class="min-w-0">
                        <div class="font-mono font-bold text-amber-200">${s.awb} <span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-sans">KIRIM DULUAN (BELUM DIINPUT)</span></div>
                        <div class="text-[11px] text-slate-400 truncate">Scan PIC: ${s.converted_sku} • ${s.ekspedisi} (${s.scanner_name || 'PIC'})</div>
                    </div>
                </div>
            </label>
        `);
    });

    if (itemsHtml.length === 0) {
        container.innerHTML = `<div class="p-4 text-center text-emerald-400 font-semibold">Semua resi hari ini sudah klop 100%! Tidak ada resi titipan yang perlu dibawa ke besok.</div>`;
    } else {
        container.innerHTML = itemsHtml.join('');
    }

    updateCarryOverSelectedCount();
    document.getElementById('closeBookModal').classList.remove('hidden');
}

function closeCloseBookModal() {
    document.getElementById('closeBookModal').classList.add('hidden');
}

function toggleAllCarryOverCandidates(checked) {
    document.querySelectorAll('.carry-over-check').forEach(cb => { cb.checked = checked; });
    updateCarryOverSelectedCount();
}

function updateCarryOverSelectedCount() {
    const checkedCount = document.querySelectorAll('.carry-over-check:checked').length;
    const countEl = document.getElementById('carryOverSelectedCount');
    if (countEl) countEl.textContent = checkedCount;
}

function downloadDailyBackupExcel() {
    const wb = XLSX.utils.book_new();

    const sheetOrders = allOrders.map((o, i) => ({
        No: i + 1,
        Tanggal: o.session_date,
        Sumber: o.source,
        CV_PT: o.cv_pt,
        Resi: o.awb,
        No_Pesanan: o.order_number || '',
        SKU_Target: o.converted_sku,
        Ekspedisi: o.ekspedisi,
        Status: o.fulfillment_status,
        Catatan: o.revision_note || ''
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetOrders.length ? sheetOrders : [{ Info: 'Kosong' }]), '1_Inputan_Target');

    const sheetScans = allScans.map((s, i) => ({
        No: i + 1,
        Tanggal_Scan: s.scan_date,
        CV_PT: s.cv_pt,
        Resi: s.awb,
        SKU_Aktual: s.converted_sku,
        Ekspedisi: s.ekspedisi,
        Status_Validasi: s.validation_status,
        PIC_Scanner: s.scanner_name || ''
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetScans.length ? sheetScans : [{ Info: 'Kosong' }]), '2_Hasil_Scan_Aktual');

    const prodMap = {};
    allOrders.forEach(o => {
        (o.raw_items || []).forEach(it => {
            if (!prodMap[it.sku]) prodMap[it.sku] = { SKU: it.sku, Target: 0, Aktual: 0 };
            prodMap[it.sku].Target += it.qty;
        });
    });
    allScans.forEach(s => {
        if (s.validation_status === 'SALAH') return;
        (s.scanned_items || []).forEach(it => {
            if (!prodMap[it.sku]) prodMap[it.sku] = { SKU: it.sku, Target: 0, Aktual: 0 };
            prodMap[it.sku].Aktual += it.qty;
        });
    });
    const sheetProd = Object.values(prodMap).sort((a, b) => a.SKU.localeCompare(b.SKU)).map((p, i) => ({
        No: i + 1,
        SKU_Murni: p.SKU,
        Target_Inputan: p.Target,
        Aktual_Keluar: p.Aktual,
        Selisih: p.Aktual - p.Target
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetProd.length ? sheetProd : [{ Info: 'Kosong' }]), '3_Laporan_Produk');

    XLSX.writeFile(wb, `Backup_WMS_Nashir_${closeBookSourceDate || selectedDate}.xlsx`);
}

async function executeDailyCloseAndCleanup() {
    const srcDate = closeBookSourceDate || selectedDate;
    const nextDate = getNextIsoDate(srcDate);

    const keepOrderIds = [];
    const keepScanIds = [];
    document.querySelectorAll('.carry-over-check:checked').forEach(cb => {
        const type = cb.getAttribute('data-type');
        const id = cb.getAttribute('data-id');
        if (type === 'ORDER') keepOrderIds.push(id);
        if (type === 'SCAN') keepScanIds.push(id);
    });

    if (!confirm(`Konfirmasi Tutup Buku (${srcDate}):\n\n1. File Backup Excel akan otomatis diunduh.\n2. ${keepOrderIds.length} Inputan & ${keepScanIds.length} Scan Titipan dipindahkan ke tanggal ${nextDate}.\n3. Seluruh transaksi selesai lainnya pada tanggal ${srcDate} akan DIHAPUS BERSIH dari database (Master SKU & Kamus tetap utuh).\n\nLanjutkan?`)) {
        return;
    }

    const btn = document.getElementById('btnExecCloseBook');
    btn.disabled = true;
    btn.textContent = 'Memproses Tutup Buku...';

    try {
        downloadDailyBackupExcel();

        if (keepOrderIds.length > 0) {
            const { error: mvOrdErr } = await db.from('orders')
                .update({
                    session_date: nextDate,
                    revision_note: `Titipan dari ${srcDate}`
                })
                .in('id', keepOrderIds);
            if (mvOrdErr) throw mvOrdErr;
        }

        if (keepScanIds.length > 0) {
            const { error: mvScanErr } = await db.from('scans')
                .update({ scan_date: nextDate })
                .in('id', keepScanIds);
            if (mvScanErr) throw mvScanErr;
        }

        const { error: delOrdErr } = await db.from('orders')
            .delete()
            .lte('session_date', srcDate);
        if (delOrdErr) throw delOrdErr;

        const { error: delScanErr } = await db.from('scans')
            .delete()
            .lte('scan_date', srcDate);
        if (delScanErr) throw delScanErr;

        closeCloseBookModal();

        const todayIso = getLocalTodayIso();
        document.getElementById('sessionDatePicker').value = todayIso;
        await reloadDashboard();

        alert(`Tutup Buku Selesai!\n• Database transaksi lama sudah dibersihkan.\n• ${keepOrderIds.length + keepScanIds.length} resi titipan dipindahkan ke ${nextDate}.\n• Master SKU & Kamus tetap tersimpan aman.`);
    } catch (err) {
        alert('Terjadi kesalahan saat Tutup Buku: ' + err.message);
    } finally {
        btn.disabled = false;
        btn.textContent = '🧹 Backup, Pertahankan Pilihan & Bersihkan Hari Ini';
    }
}
