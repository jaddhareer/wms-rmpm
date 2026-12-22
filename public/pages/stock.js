import { setContent, q, escapeHtml, debounce, formatNumber, formatQtySap, binDatalistHtml, downloadFile } from "../utilities/tools.js";
import { apiFetch, canOpen, canDo } from "../utilities/auth.js";
import { toast } from "../utilities/toast.js";
import { openPopup, closePopup, confirmDialog } from "../utilities/popups.js";
import { paginationHtml } from "../utilities/pagination.js";
import { navigateTo } from "../utilities/router.js";
import { binButtonsHtml } from "../utilities/binPicker.js";

// Struktur halaman ini sama dengan transactions.js:
// state { filters, page } -> query string -> controller -> render tabel + paginasi.

const API = 'controller/StockOverviewController.php';

function emptyFilters(){
    return { description: '', exp_from: '', exp_to: '', bin: '', supplier: '' };
}

// Disimpan di scope modul: filter & halaman tetap ada saat operator kembali ke menu ini.
const state = {
    filters: emptyFilters(),
    page: 1,
};

let requestId = 0;

// Panel filter di HP bisa dibuka-tutup (sama seperti transactions.js).
let filtersOpen = false;

export function stock(){
    const f = state.filters;

    setContent(`
        <div class="page-header">
            <h2>Stock Overview</h2>
            <button type="button" id="btn-export" class="btn-success" data-icon="download">Export Excel</button>
        </div>

        <section class="card filter-bar${filtersOpen ? ' open' : ''}" id="stock-filters">
            <button type="button" class="filter-toggle" data-icon="filter" aria-expanded="${filtersOpen}" aria-controls="stock-filter-fields">
                Filter <span class="badge" id="filter-count"></span>
            </button>
            <div class="filter-fields" id="stock-filter-fields">
                <div class="field grow">
                    <label for="f-description">Description / Item Code</label>
                    <input type="text" id="f-description" data-filter="description" placeholder="pisah dengan koma" value="${escapeHtml(f.description)}">
                </div>
                <div class="field">
                    <label for="f-exp-from">Exp dari</label>
                    <input type="date" id="f-exp-from" data-filter="exp_from" value="${escapeHtml(f.exp_from)}">
                </div>
                <div class="field">
                    <label for="f-exp-to">Exp sampai</label>
                    <input type="date" id="f-exp-to" data-filter="exp_to" value="${escapeHtml(f.exp_to)}">
                </div>
                <div class="field">
                    <label for="f-bin">Bin</label>
                    <div class="input-group">
                        <input type="text" id="f-bin" data-filter="bin" list="bin-options" value="${escapeHtml(f.bin)}">
                        ${binButtonsHtml('f-bin')}
                    </div>
                    ${binDatalistHtml()}
                </div>
                <div class="field">
                    <label for="f-supplier">Supplier</label>
                    <input type="text" id="f-supplier" data-filter="supplier" value="${escapeHtml(f.supplier)}">
                </div>
                <button type="button" id="btn-reset" data-icon="reset" title="Kosongkan semua filter">Reset</button>
            </div>
        </section>

        <section class="card">
            <p class="table-info" id="stock-info">Memuat...</p>
            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>Item Code</th><th>Description</th><th class="num">Pallet</th>
                            <th class="num">Qty</th><th>UoM</th><th class="num">Qty SAP</th><th>UoM SAP</th><th>Batch</th>
                        </tr>
                    </thead>
                    <tbody id="stock-body"></tbody>
                </table>
            </div>
            <div class="pagination" id="stock-pagination"></div>
        </section>
    `);

    const debouncedLoad = debounce(loadData, 300);

    // Satu listener untuk semua input filter (event delegation).
    q('#stock-filters').addEventListener('input', (e) => {
        if (!e.target.dataset.filter) return;

        readFiltersFromForm();
        renderFilterCount();
        state.page = 1;
        debouncedLoad();
    });

    q('.filter-toggle').addEventListener('click', toggleFilters);

    q('#btn-reset').addEventListener('click', () => {
        state.filters = emptyFilters();
        state.page = 1;
        stock();
    });

    q('#btn-export').addEventListener('click', handleExport);

    q('#stock-pagination').addEventListener('click', (e) => {
        const button = e.target.closest('.page-btn');
        if (!button || button.disabled) return;

        state.page = Number(button.dataset.page);
        loadData();
    });

    q('#stock-body').addEventListener('click', (e) => {
        const button = e.target.closest('.lot-link');
        if (!button) return;

        showMaterialDetail(button.dataset.item);
    });

    renderFilterCount();
    loadData();
}

function toggleFilters(){
    filtersOpen = !filtersOpen;
    q('#stock-filters').classList.toggle('open', filtersOpen);
    q('.filter-toggle').setAttribute('aria-expanded', String(filtersOpen));
}

// Jumlah filter yang terisi, tampil di tombol "Filter" (HP).
function renderFilterCount(){
    const count = Object.values(state.filters).filter(value => value.length > 0).length;
    q('#filter-count').textContent = count || '';
}

function readFiltersFromForm(){
    q('#stock-filters').querySelectorAll('[data-filter]').forEach(input => {
        state.filters[input.dataset.filter] = input.value.trim();
    });
}

// Filter yang terisi -> query string. includePage = false untuk export (semua halaman).
function buildQuery(includePage = true){
    const params = new URLSearchParams();

    for (const [key, value] of Object.entries(state.filters)) {
        if (value) params.set(key, value);
    }
    if (includePage) params.set('page', state.page);

    return params.toString();
}

async function loadData(){
    const myRequest = ++requestId;

    try {
        const res = await apiFetch(`${API}?${buildQuery()}`);
        const result = await res.json();

        if (myRequest !== requestId || !q('#stock-body')) return; // jawaban basi

        if (!result.success) {
            q('#stock-info').textContent = 'Gagal memuat data: ' + result.error;
            return;
        }

        const p = result.pagination;
        state.page = p.page;

        renderRows(result.data);
        renderInfo(p);
        q('#stock-pagination').innerHTML = paginationHtml(p.page, p.total_pages);

    } catch (err) {
        if (myRequest !== requestId || !q('#stock-info')) return;
        q('#stock-info').textContent = 'Tidak bisa menghubungi server: ' + err.message;
    }
}

// Satu baris = satu lot (item + exp). Bin tidak ditampilkan di sini: satu lot bisa
// tersebar di banyak bin, jadi bin dilihat per pallet di popup detail.
function renderRows(rows){
    q('#stock-body').innerHTML = rows.map(row => `
        <tr>
            <td>
                <button type="button" class="lot-link link-btn"
                        data-item="${escapeHtml(row.item_code)}">
                    ${escapeHtml(row.item_code)}
                </button>
            </td>
            <td class="wrap">${escapeHtml(row.description)}</td>
            <td class="num">${escapeHtml(row.pallet_count)}</td>
            <td class="num">${formatNumber(row.qty_actual)}</td>
            <td>${escapeHtml(row.uom_fisik)}</td>
            <td class="num">${formatQtySap(row.qty_sap)}</td>
            <td>${escapeHtml(row.uom_sap)}</td>
            <td class="wrap">${escapeHtml(row.batches ?? '')}</td>
        </tr>
    `).join('');
}

function renderInfo(p){
    if (p.total === 0) {
        q('#stock-info').textContent = 'Tidak ada stok yang cocok dengan filter.';
        return;
    }

    const first = (p.page - 1) * p.per_page + 1;
    const last = Math.min(p.page * p.per_page, p.total);

    q('#stock-info').textContent = `Menampilkan ${first}–${last} dari ${p.total} material`;
}

// closeIfEmpty: lot sudah tidak ada (mis. exp satu-satunya pallet baru saja diedit, atau
// lot baru di luar filter) -> popup ditutup diam-diam, bukan pesan error.
async function showMaterialDetail(itemCode, { closeIfEmpty = false } = {}){
    try {
        // Filter aktif ikut dikirim, supaya isi popup cocok dengan baris yang diklik.
        const params = new URLSearchParams(buildQuery(false));
        params.set('detail_item', itemCode);

        const res = await apiFetch(`${API}?${params}`);
        const result = await res.json();

        if (result.success && result.data.length === 0 && closeIfEmpty) {
            closePopup();
            return;
        }
        if (!result.success || result.data.length === 0) {
            toast('Detail stok tidak ditemukan', 'error');
            return;
        }

        const rows = result.data;
        const head = rows[0];
        const totalQty = rows.reduce((sum, r) => sum + parseFloat(r.qty_actual), 0);
        const totalSap = rows.reduce((sum, r) => sum + parseFloat(r.qty_sap), 0);

        // Tombol pindah ke menu lain hanya untuk menu yang boleh dibuka role ini.
        // [nama menu, teks, ikon] — nama menu sama dengan MENU_GROUPS di main.js.
        const actions = [['bintobin', 'Move', 'swap'], ['outbound', 'Outbound', 'outbound']]
            .filter(([page]) => canOpen(page));

        // Remark selalu ada: siapa pun yang membuka menu ini boleh memberi remark (StockRemark.php).
        // Role dengan aksi 'edit-exp' (admin) melihat tombol "Edit": remark + exp date.
        const editLabel = (canDo('edit-exp') || canDo('edit-batch')) ? 'Edit' : 'Remark';
        const actionsHtml = (index) => `
            <td><div class="row-actions">
                ${actions.map(([page, label, icon]) => `
                    <button type="button" class="btn-sm btn-soft" data-goto="${page}" data-index="${index}" data-icon="${icon}">${label}</button>
                `).join('')}
                <button type="button" class="btn-sm" data-remark="${index}" data-icon="edit">${editLabel}</button>
            </div></td>`;

        const box = openPopup(`
            <h3>${escapeHtml(head.item_code)} — ${escapeHtml(head.description)}</h3>
            <dl class="meta-list">
                <dt>Jumlah</dt>   <dd>${rows.length} pallet</dd>
                <dt>Total</dt>    <dd>${formatNumber(totalQty)} ${escapeHtml(head.uom_fisik)}
                                      (${formatQtySap(totalSap)} ${escapeHtml(head.uom_sap)})</dd>
            </dl>
            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>Exp Date</th><th class="num">Pallet</th><th>Supplier</th><th>Batch</th><th>Bin</th><th class="num">Qty</th><th>UoM</th><th class="num">Faktor</th>
                            <th class="num">Qty SAP</th><th>UoM SAP</th><th>Remark</th><th>Last Update</th><th></th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.map((r, index) => `
                            <tr>
                                <td>${escapeHtml(r.exp_date)}</td>
                                <td class="num">${escapeHtml(r.pallet_number)}</td>
                                <td class="wrap">${escapeHtml(r.supplier)}</td>
                                <td>${escapeHtml(r.batch ?? '')}</td>
                                <td>${escapeHtml(r.bin)}</td>
                                <td class="num">${formatNumber(r.qty_actual)}</td>
                                <td>${escapeHtml(r.uom_fisik)}</td>
                                <td class="num">${formatNumber(r.conversion_factor)}</td>
                                <td class="num">${formatQtySap(r.qty_sap)}</td>
                                <td>${escapeHtml(r.uom_sap)}</td>
                                <td class="wrap">${escapeHtml(r.remark)}</td>
                                <td>${escapeHtml(r.updated_at)}</td>
                                ${actionsHtml(index)}
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
            <div class="form-actions">
                <button type="button" id="btn-close-popup" data-icon="x">Tutup</button>
            </div>
        `);

        box.querySelector('#btn-close-popup').addEventListener('click', closePopup);

        // Move / Outbound: buka menu itu dengan pallet ini langsung terpilih.
        // Identitas pallet (item + exp + nomor) dikirim lewat URL, mis.
        // #outbound?item=400010303&exp=2027-01-31&pallet=2. Halaman tujuan membaca
        // ulang stoknya dari server, jadi qty yang dipakai selalu yang terbaru.
        box.addEventListener('click', (e) => {
            const remarkButton = e.target.closest('[data-remark]');
            if (remarkButton) {
                showEditForm(rows[Number(remarkButton.dataset.remark)]);
                return;
            }

            const button = e.target.closest('[data-goto]');
            if (!button) return;

            const pallet = rows[Number(button.dataset.index)];
            closePopup();
            navigateTo(button.dataset.goto, {
                item:   pallet.item_code,
                exp:    pallet.exp_date,
                pallet: pallet.pallet_number,
            });
        });

    } catch (err) {
        toast('Tidak bisa menghubungi server: ' + err.message, 'error');
    }
}

// Edit satu pallet: remark manual (mis. di-reject QC), dan untuk admin juga exp date (mis. staff
// salah input exp saat Inbound). Perubahannya tercatat di ledger sebagai MUTASI (StockRemark.php).
// Popup ini menggantikan popup detail lot; setelah Simpan / Batal, popup detail lot dibuka lagi
// dengan data terbaru (lot exp baru kalau exp diedit).
function showEditForm(pallet){
    const editExp = canDo('edit-exp');
    const editBatch = canDo('edit-batch');
    const backToMaterial = () => showMaterialDetail(pallet.item_code, { closeIfEmpty: true });

    const box = openPopup(`
        <h3>${(editExp || editBatch) ? 'Edit' : 'Remark'} Pallet ${escapeHtml(pallet.pallet_number)}</h3>
        <p class="hint">${escapeHtml(pallet.item_code)} — ${escapeHtml(pallet.description)},
            exp ${escapeHtml(pallet.exp_date)}, bin ${escapeHtml(pallet.bin)}</p>
        <form class="form-stack">
            ${editExp ? `
                <label class="field"><span class="field-label">Exp Date</span>
                    <input type="date" name="exp_date" value="${escapeHtml(pallet.exp_date)}" required>
                    <small class="hint">Kalau diganti, isi pallet pindah ke nomor pallet baru untuk exp itu
                        (label pallet perlu diganti). Tercatat sebagai MUTASI "Edit exp date".</small>
                </label>` : ''}
            ${editBatch ? `
                <label class="field"><span class="field-label">Batch / Lot</span>
                    <input name="batch" maxlength="100" autocomplete="off" value="${escapeHtml(pallet.batch ?? '')}"
                           placeholder="mis. LOT-2612-A">
                    <small class="hint">Tercatat di Histori Transaksi sebagai MUTASI.</small>
                </label>` : ''}
            <label class="field"><span class="field-label">Remark</span>
                <input name="remark" maxlength="240" autocomplete="off" value="${escapeHtml(pallet.remark)}"
                       placeholder="mis. REJECT QC - kemasan bocor">
                <small class="hint">Mengganti remark pallet ini (kosongkan untuk menghapus). Tercatat di Histori Transaksi sebagai MUTASI.</small>
            </label>
            <p class="form-error"></p>
            <div class="form-actions">
                <button type="submit" class="btn-primary" data-icon="save">Simpan</button>
                <button type="button" class="btn-cancel" data-icon="x">Batal</button>
            </div>
        </form>
    `);

    const form = box.querySelector('form');
    const errorBox = form.querySelector('.form-error');
    const button = form.querySelector('button[type="submit"]');

    box.querySelector('.btn-cancel').addEventListener('click', () => backToMaterial());
    form.elements.remark.focus();

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        errorBox.textContent = '';

        const remark = form.elements.remark.value.trim();
        const newExp = editExp ? form.elements.exp_date.value : pallet.exp_date;
        const expChanged = newExp !== pallet.exp_date;
        const oldBatch = String(pallet.batch ?? '').trim();
        const newBatch = editBatch ? form.elements.batch.value.trim() : oldBatch;
        const batchChanged = editBatch && newBatch !== oldBatch;

        if (!newExp) {
            errorBox.textContent = 'Exp date wajib diisi';
            return;
        }
        if (!expChanged && !batchChanged && remark === String(pallet.remark ?? '').trim()) {
            errorBox.textContent = (editExp || editBatch) ? 'Tidak ada yang berubah' : 'Remark tidak berubah';
            return;
        }

        // Exp diganti = nomor pallet ikut berubah: minta konfirmasi dulu (dialog terpisah,
        // popup edit ini tetap terbuka kalau dibatalkan).
        if (expChanged) {
            const ok = await confirmDialog({
                title: 'Ubah exp date?',
                message: `Pallet ${pallet.pallet_number} (${pallet.item_code}): exp ${pallet.exp_date} → ${newExp}. `
                    + 'Isi pallet pindah ke nomor pallet baru untuk exp itu, label pallet perlu diganti.',
                confirmText: 'Ubah exp',
                icon: 'edit',
            });
            if (!ok) return;
        }

        button.disabled = true; // cegah submit dobel

        try {
            const payload = {
                item_code:     pallet.item_code,
                exp_date:      pallet.exp_date,
                pallet_number: pallet.pallet_number,
                remark:        remark,
                new_exp_date:  expChanged ? newExp : '',
            };
            if (batchChanged) payload.batch = newBatch;

            const res = await apiFetch('controller/StockRemark.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const result = await res.json().catch(() => ({}));
            if (!result.success) throw new Error(result.error || `HTTP ${res.status}`);

            toast(result.message, 'success');
            loadData();  // kolom Remark / qty di tabel ringkasan ikut berubah
            backToMaterial();
        } catch (err) {
            errorBox.textContent = err.message; // textContent: aman tanpa escapeHtml
            button.disabled = false;
        }
    });
}

async function handleExport(){
    const button = q('#btn-export');
    button.disabled = true;
    button.textContent = 'Menyiapkan file...';

    try {
        // Filter yang sama dengan tabel, tapi semua halaman, per pallet.
        await downloadFile(`${API}?${buildQuery(false)}&export=1`, 'stock-rmpm.xlsx');
    } catch (err) {
        toast('Export gagal: ' + err.message, 'error');
    } finally {
        button.disabled = false;
        button.textContent = 'Export Excel';
    }
}

