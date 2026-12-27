import { setContent, q, escapeHtml, formatNumber, formatQtySap, sapOfPallet, destinationOptionsHtml, destinationLabel } from "../utilities/tools.js";
import { apiFetch, canDo } from "../utilities/auth.js";
import { toast } from "../utilities/toast.js";
import { openPopup, closePopup, confirmDialog } from "../utilities/popups.js";
import { materialAutocomplete, ITEM_CODE_PATTERN } from "../utilities/materialAutocomplete.js";
import { scanButtonHtml } from "../utilities/scanner.js";
import { paginationHtml } from "../utilities/pagination.js";
import { navigateTo, replaceParams } from "../utilities/router.js";
import { refreshPickingCount } from "../utilities/pickingCount.js";

// Menu Picking List, tiga tampilan (parameter ?view= di URL):
//   #pickinglist            daftar yang belum selesai (operator & admin)
//   #pickinglist?view=done  tab Selesai (admin)
//   #pickinglist?view=new   buat daftar (admin)
// Klik satu daftar -> popup: centang pallet -> Submit = satu transaksi Outbound.
// Hak akses admin = canDo('manage-picking'), server memeriksa aturan yang sama.

const API = 'controller/PickingListController.php';

// Pilihan cepat alasan Ganti.
const QUICK_REASONS = ['Rak tertutup', 'Urgent', 'Permintaan spesifik'];

// Penanda fetch: jawaban yang sudah basi (pindah tab / buka daftar lain) diabaikan.
let listRequest = 0;
let detailRequest = 0;
let suggestRequest = 0;

let donePage = 1;

function emptyDraft(){
    return { destination: '', delivery_date: '', note: '', items: [], skip: [] };
}

// Daftar yang sedang dibuat admin. items: [{ item_code, unit: 'fisik'|'sap', qty, allow_expired }], skip: pallet yang dilewati.
let draft = emptyDraft();
// Satuan terakhir yang dipilih ('fisik' / 'sap'), diingat per perangkat: yang terbiasa menghitung
// kilo tidak perlu memilih KG lagi di setiap item.
const UNIT_KEY = 'wms-rmpm.picking-unit';
let preferredUnit = 'fisik';
try { if (localStorage.getItem(UNIT_KEY) === 'sap') preferredUnit = 'sap'; } catch { /* localStorage diblokir */ }

let suggestions = []; // hasil ?action=suggest untuk draft.items

// Masih ada daftar yang sedang dibuat? (lihat hasUnsubmittedList di main.js)
export function hasUnsubmitted(){
    return draft.items.length > 0;
}

// params.id (dari klik notifikasi) = langsung buka detail daftar itu, sekali pakai.
export function pickinglist(params = {}){
    const canManage = canDo('manage-picking');

    if (params.view === 'new' && canManage) {
        renderCreate();
    } else {
        renderLists(params.view === 'done' && canManage, canManage);
    }

    if (params.id) {
        replaceParams('pickinglist');
        openDetail(params.id);
    }
}

// Request ke controller. Balasan gagal dilempar sebagai Error berisi pesan dari server.
async function api(action, { params = {}, body } = {}){
    const query = new URLSearchParams({ action, ...params });
    const res = await apiFetch(`${API}?${query}`, body === undefined ? {} : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

// '2026-12-25' -> '25/12/2026'
function formatDate(date){
    return String(date ?? '').slice(0, 10).split('-').reverse().join('/');
}

// '2026-12-25 14:03:11' -> '25/12/2026 14:03'
function formatDateTime(value){
    return value ? `${formatDate(value)} ${String(value).slice(11, 16)}` : '';
}

function openPrint(code){
    window.open(`controller/PickingListPrint.php?code=${encodeURIComponent(code)}`, '_blank');
}

// =========================================================
// Daftar (tab Belum Selesai & Selesai)
// =========================================================

function renderLists(done, canManage){
    setContent(`
        <div class="page-header">
            <h2>Picking List</h2>
            ${canManage ? '<button type="button" id="btn-new" class="btn-primary" data-icon="plus">Buat Picking List</button>' : ''}
        </div>
        ${canManage ? `
        <div class="tabs" role="tablist">
            <button type="button" role="tab" class="tab" data-view="" aria-selected="${!done}">Belum Selesai</button>
            <button type="button" role="tab" class="tab" data-view="done" aria-selected="${done}">Selesai</button>
        </div>` : ''}
        <div class="picking-list" id="picking-list"><p class="muted">Memuat...</p></div>
        <div class="pagination" id="picking-pagination"></div>
    `);

    q('#btn-new')?.addEventListener('click', () => navigateTo('pickinglist', { view: 'new' }));
    q('.tabs')?.addEventListener('click', (e) => {
        const tab = e.target.closest('.tab');
        if (tab) navigateTo('pickinglist', tab.dataset.view ? { view: tab.dataset.view } : {});
    });
    q('#picking-list').addEventListener('click', (e) => {
        const card = e.target.closest('.picking-card');
        if (card) openDetail(Number(card.dataset.id));
    });
    q('#picking-pagination').addEventListener('click', (e) => {
        const button = e.target.closest('.page-btn');
        if (!button || button.disabled) return;
        donePage = Number(button.dataset.page);
        loadLists();
    });

    q('#picking-list').dataset.view = done ? 'done' : 'open';
    loadLists();
}

// Dipanggil juga setelah Submit / Tutup daftar. Tidak berbuat apa-apa kalau halaman sudah berganti.
async function loadLists(){
    const box = q('#picking-list');
    if (!box) return;

    const done = box.dataset.view === 'done';
    const myRequest = ++listRequest;

    try {
        const data = done ? await api('finished', { params: { page: donePage } }) : await api('list');
        if (myRequest !== listRequest || !box.isConnected) return;

        box.innerHTML = data.data.length > 0
            ? data.data.map(list => done ? doneCardHtml(list) : openCardHtml(list, data.today)).join('')
            : `<div class="card picking-empty muted">${done ? 'Belum ada picking list yang selesai.' : 'Tidak ada picking list yang harus dikerjakan.'}</div>`;
        q('#picking-pagination').innerHTML = done ? paginationHtml(data.page, data.total_pages) : '';
    } catch (err) {
        if (myRequest !== listRequest || !box.isConnected) return;
        box.innerHTML = `<div class="card picking-empty muted">Gagal memuat: ${escapeHtml(err.message)}</div>`;
    }
}

// Tanda tanggal pengiriman. Tanggal 'YYYY-MM-DD' bisa dibandingkan langsung sebagai teks.
function dueBadge(date, today){
    if (date < today) return '<span class="badge badge-late">Terlambat</span>';
    if (date === today) return '<span class="badge badge-today">Hari ini</span>';
    return '';
}

function openCardHtml(list, today){
    const picked = Number(list.picked_count);
    const total = Number(list.pallet_count);

    return `
        <button type="button" class="picking-card" data-id="${Number(list.id)}">
            <span class="picking-card-head">
                <b>${escapeHtml(destinationLabel(list.destination))}</b>
                ${dueBadge(list.delivery_date, today)}
                ${Number(list.short_count) > 0 ? '<span class="badge badge-short">Stok kurang</span>' : ''}
            </span>
            <span class="picking-card-meta">Kirim ${formatDate(list.delivery_date)} · ${escapeHtml(list.list_code)}</span>
            ${list.note ? `<span class="picking-card-note">${escapeHtml(list.note)}</span>` : ''}
            <span class="picking-progress">
                <progress max="${total}" value="${picked}" aria-hidden="true"></progress>
                <span>${picked} dari ${total} pallet</span>
            </span>
        </button>`;
}

// Material yang dikirim kurang / lebih dari permintaan (dihitung server, hanya untuk daftar selesai / ditutup).
function differencesHtml(differences){
    return differences.map(item => {
        const diff = Number(item.qty_diff);
        return `<span class="picking-card-note"><span class="badge ${diff < 0 ? 'badge-short' : 'badge-over'}">${diff < 0 ? 'Kurang' : 'Lebih'} ${formatNumber(Math.abs(diff))} ${escapeHtml(item.uom)}</span> ${escapeHtml(item.description)}</span>`;
    }).join('');
}

function doneCardHtml(list){
    const closed = list.status === 'CLOSED';

    return `
        <button type="button" class="picking-card" data-id="${Number(list.id)}">
            <span class="picking-card-head">
                <b>${escapeHtml(destinationLabel(list.destination))}</b>
                <span class="badge ${closed ? '' : 'badge-active'}">${closed ? 'Ditutup' : 'Selesai'}</span>
            </span>
            <span class="picking-card-meta">Kirim ${formatDate(list.delivery_date)} · ${escapeHtml(list.list_code)}</span>
            ${list.note ? `<span class="picking-card-note">${escapeHtml(list.note)}</span>` : ''}
            <span class="picking-card-meta">
                ${Number(list.picked_count)} dari ${Number(list.pallet_count)} pallet diambil ·
                ${closed ? 'ditutup' : 'selesai'} ${formatDateTime(list.finished_at)} oleh ${escapeHtml(list.finished_by_name)}
            </span>
            ${differencesHtml(list.differences)}
        </button>`;
}

// =========================================================
// Popup satu daftar
// =========================================================

async function openDetail(id, takenBy = ''){
    const myRequest = ++detailRequest;
    let data;
    try {
        data = await api('detail', { params: { id } });
    } catch (err) {
        if (myRequest !== detailRequest) return;
        toast('Gagal membuka picking list: ' + err.message, 'error');
        closePopup();
        loadLists();
        refreshPickingCount();
        return;
    }
    if (myRequest !== detailRequest || !q('#picking-list')) return; // buka daftar lain / pindah menu

    if (data.list.status === 'OPEN') showOpenDetail(data, takenBy);
    else showDoneDetail(data);
}

function detailHeadHtml({ list, items, today }){
    const shorts = items.filter(item => Number(item.qty_short) > 0);
    const canClose = list.status === 'OPEN' && canDo('manage-picking');

    return `
        <div class="picking-head">
            <h3>${escapeHtml(destinationLabel(list.destination))}
                ${list.status === 'OPEN' ? dueBadge(list.delivery_date, today) : ''}</h3>
            <p class="picking-card-meta">Kirim ${formatDate(list.delivery_date)} · ${escapeHtml(list.list_code)} · dibuat ${escapeHtml(list.created_by_name)}</p>
            ${list.note ? `<p class="picking-card-note">${escapeHtml(list.note)}</p>` : ''}
            <div class="picking-head-actions">
                <button type="button" class="btn-print btn-sm" data-icon="printer">Print</button>
                ${canClose ? '<button type="button" class="btn-close-list btn-sm btn-danger" data-icon="x">Tutup daftar</button>' : ''}
            </div>
            ${shorts.length > 0 ? `
                <div class="callout"><b>Stok kurang saat daftar dibuat</b>
                    ${shorts.map(item => `<div>${escapeHtml(item.item_code)} ${escapeHtml(item.description)}:
                        kurang ${formatNumber(item.qty_short)} dari ${formatNumber(item.qty_requested)} ${escapeHtml(item.uom)}</div>`).join('')}
                </div>` : ''}
        </div>`;
}

// Pallet yang sudah diambil: siapa, kapan, dokumen, dan alasannya.
function pickedInfoHtml(row){
    return `
        <div>${row.taken_by ? `Diambil oleh ${escapeHtml(row.taken_by)}, ` : ''}di-Submit ${escapeHtml(row.picked_by_name)}, ${formatDateTime(row.picked_at)} · ${escapeHtml(row.transaction_code)}</div>
        ${row.qty_reason ? `<div>Qty kurang dari ${formatNumber(row.qty_plan)}: ${escapeHtml(row.qty_reason)}</div>` : ''}`;
}

// replace_reason pallet tambahan, sama dengan PICKING_EXTRA_MARK di PickingListController.php.
const EXTRA_MARK = 'Pallet tambahan';

// Pallet yang ditambahkan operator (bukan saran sistem) dan belum diganti lagi.
function isExtra(row){
    return row.replace_reason === EXTRA_MARK && !isReplaced(row);
}

function isReplaced(row){
    return row.exp_date !== row.suggested_exp || Number(row.pallet_number) !== Number(row.suggested_pallet);
}

function replacedInfoHtml(row){
    if (!row.replace_reason) return '';
    if (isExtra(row)) return `<div>${EXTRA_MARK}</div>`;
    return `<div>${isReplaced(row)
        ? `Pengganti pallet ${escapeHtml(row.suggested_pallet)} exp ${escapeHtml(row.suggested_exp)} (${escapeHtml(row.suggested_bin)})`
        : 'Kembali ke pallet yang disarankan'}: ${escapeHtml(row.replace_reason)}</div>`;
}

// Tanda pallet lewat exp, supaya fisiknya dicek dulu. is_expired dihitung server.
function expiredBadge(row){
    return Number(row.is_expired) ? '<span class="badge badge-late">Lewat exp</span>' : '';
}

function palletMetaHtml(row){
    return `<div class="picking-item-meta">
        <span>Pallet <b>${escapeHtml(row.pallet_number)}</b></span>
        <span>Batch <b>${escapeHtml(row.batch || '-')}</b></span>
        <span>Exp <b>${escapeHtml(row.exp_date)}</b> ${expiredBadge(row)}</span>
        <span>Supplier <b>${escapeHtml(row.supplier || '-')}</b></span>
    </div>`;
}

// Qty terbanyak satu baris: sesuai permintaan, kecuali pallet pengganti = sampai isi palletnya
// (sama dengan maxQty() di PickingListController.php).
function maxQty(row){
    const plan = Number(row.qty_plan);
    return row.replace_reason ? Math.max(plan, Number(row.stock_qty)) : plan;
}

// Satu baris pallet yang belum diambil. Angka batas: maxQty() dan isi pallet.
function openRowHtml(row){
    const stock = Number(row.stock_qty);
    const plan = Number(row.qty_plan);
    const warnings = [];
    if (stock <= 0) warnings.push('Pallet ini sudah kosong di sistem. Tekan Ganti.');
    else if (stock < plan) warnings.push(`Isi pallet tinggal ${formatNumber(stock)} ${row.uom_fisik}.`);
    if (row.stock_remark) warnings.push(`Remark: ${row.stock_remark}`);

    const id = Number(row.id);
    const notes = (warnings.length > 0 ? `<div class="picking-warning">${warnings.map(escapeHtml).join(' ')}</div>` : '')
        + (row.replace_reason ? `<div class="picking-item-info">${replacedInfoHtml(row)}</div>` : '');

    return `
        <tbody class="picking-row" data-id="${id}">
            <tr>
                <td class="check-cell"><input type="checkbox" class="picking-check" id="pick-${id}"></td>
                <td><label for="pick-${id}">${binHtml(row)}</label></td>
                ${palletCellsHtml(row)}
                <td class="num">
                    <input type="number" class="picking-qty-input" min="0" max="${maxQty(row)}" step="any" inputmode="decimal" aria-label="Qty ${escapeHtml(row.uom_fisik)}">
                    ${maxQty(row) > plan ? '' : `<small>dari ${formatNumber(plan)} ${escapeHtml(row.uom_fisik)}</small>`}
                    <small class="picking-sap"></small>
                </td>
                <td><button type="button" class="btn-replace btn-sm" data-icon="swap">Ganti</button></td>
            </tr>
            <tr class="picking-notes" data-has-notes="${notes ? 1 : ''}">
                <td></td>
                <td colspan="6"><div class="picking-notes-box">
                    <input type="text" class="picking-reason" maxlength="150" placeholder="Wajib: alasan qty kurang" aria-label="Alasan qty kurang">
                    ${notes}
                </div></td>
            </tr>
        </tbody>`;
}

// Sisa qty yang belum dipilihkan pallet: belum bisa dicentang, hanya ada tombol untuk memilih.
function waitingRowHtml(row){
    return `
        <tbody class="picking-row is-waiting" data-wait-id="${Number(row.id)}">
            <tr>
                <td colspan="7"><div class="picking-waiting">
                    <b>Sisa ${formatNumber(row.qty_plan)} ${escapeHtml(row.uom_fisik)} = ${formatQtySap(row.qty_sap)} ${escapeHtml(row.uom_sap)}, belum ada pallet</b>
                    <small>Dari pallet ${escapeHtml(row.pallet_number)}, ${escapeHtml(row.suggested_bin)}</small>
                    <button type="button" class="btn-replace btn-sm btn-primary" data-icon="swap">Ganti</button>
                </div></td>
            </tr>
        </tbody>`;
}

function pickedRowHtml(row){
    return `
        <tbody class="picking-row">
            <tr>
                <td class="check-cell"><span class="picking-done-mark" data-icon="check" aria-hidden="true"></span></td>
                <td>${binHtml(row)}</td>
                ${palletCellsHtml(row)}
                <td class="num">
                    <b>${formatNumber(row.qty_taken)} ${escapeHtml(row.uom_fisik)}</b>
                    <small>= ${formatQtySap(row.qty_sap)} ${escapeHtml(row.uom_sap)}</small>
                </td>
                <td></td>
            </tr>
            <tr class="picking-notes">
                <td></td>
                <td colspan="6"><div class="picking-notes-box picking-item-info">${pickedInfoHtml(row)}${replacedInfoHtml(row)}</div></td>
            </tr>
        </tbody>`;
}

// Nomor pallet ikut di bawah bin: di floor, beberapa pallet item yang sama ada di bin yang sama.
function binHtml(row){
    return `<b class="picking-bin">${escapeHtml(row.bin)}</b><small>Pallet ${escapeHtml(row.pallet_number)}</small>`;
}

function palletCellsHtml(row){
    return `
        <td class="picking-supplier">${escapeHtml(row.supplier || '-')}</td>
        <td>${escapeHtml(row.batch || '-')}</td>
        <td>${escapeHtml(row.exp_date)}${Number(row.is_expired) ? `<br>${expiredBadge(row)}` : ''}</td>`;
}

// Satu material = judul + tabel palletnya. Urutan bin dari server dipertahankan: material yang
// bin-nya paling dulu tampil lebih dulu, dan di dalam tabel palletnya tetap urut bin.
// Satu pallet = satu <tbody>: baris isi + baris catatan (hanya tampil kalau ada isinya).
// totalHtml(itemCode) = isi di sebelah nama material (lihat requestTotalHtml).
function materialTablesHtml(rows, rowHtml, totalHtml){
    const groups = new Map(); // item_code -> pallet-palletnya
    for (const row of rows) {
        if (!groups.has(row.item_code)) groups.set(row.item_code, []);
        groups.get(row.item_code).push(row);
    }

    return [...groups.values()].map(group => `
        <section class="picking-group">
            <div class="picking-group-head">
                <h4 class="picking-material">${escapeHtml(group[0].description)} <small>${escapeHtml(group[0].item_code)}</small></h4>
                ${totalHtml(group[0].item_code)}
            </div>
            <div class="table-wrap">
                <table class="picking-table">
                    <thead><tr><th class="check-cell"></th><th>Bin</th><th>Supplier</th><th>Batch</th><th>Exp Date</th><th class="num">Qty</th><th></th></tr></thead>
                    ${group.map(rowHtml).join('')}
                </table>
            </div>
        </section>`).join('');
}

// Hitungan satu material dalam satuan yang diminta (Sak / KG).
// picked = pallet yang sudah di-Submit, open = [{ row, qty }] yang akan diambil.
// diff = dikirim + akan diambil - diminta: negatif = kurang, positif = lebih. Diminta dalam UoM SAP,
// lebih di bawah satu unit utuh hanya pembulatan, jadi dianggap 0 (sama dengan findDifferences).
function requestTotal(item, picked, open){
    const isSap = item.request_unit === 'sap';
    const taken = picked.filter(row => row.item_code === item.item_code);
    const next = open.filter(({ row }) => row.item_code === item.item_code);

    const sent = taken.reduce((sum, row) => sum + Number(isSap ? row.qty_sap : row.qty_taken), 0);
    const planned = next.reduce((sum, { row, qty }) => sum + (!(qty > 0) ? 0
        : isSap ? sapOfPallet(qty, row.stock_qty, row.stock_sap, row.conversion_factor) : qty), 0);

    const requested = Number(item.qty_requested);
    let diff = Number((sent + planned - requested).toFixed(3));
    const factors = [...taken, ...next.map(({ row }) => row)].map(row => Number(row.conversion_factor)).filter(f => f > 0);
    if (isSap && diff > 0 && diff < Math.min(...factors) - 0.0005) diff = 0;

    return { sent, rest: Math.max(0, Number((requested - sent).toFixed(3))), diff };
}

// Di sebelah nama material. Dikirim & Sisa baru tampil setelah ada yang di-Submit. Kurang / Lebih
// langsung tampil sejak pallet diganti, supaya operator tahu sebelum Submit.
function requestTotalHtml(item, picked, open){
    if (!item) return '';
    const { sent, rest, diff } = requestTotal(item, picked, open);
    const qtyHtml = (qty) => `<b>${formatNumber(qty)} ${escapeHtml(item.uom)}</b>`;

    return `<div class="picking-total"><span>Diminta ${qtyHtml(item.qty_requested)}</span>
        ${sent > 0 ? `<span class="is-sent">Dikirim ${qtyHtml(sent)}</span><span class="is-rest">Sisa ${qtyHtml(rest)}</span>` : ''}
        ${diff > 0 ? `<span class="is-over">Lebih ${qtyHtml(diff)}</span>` : ''}
        ${diff < 0 ? `<span class="is-over">Kurang ${qtyHtml(-diff)}</span>
            <button type="button" class="btn-add-pallet btn-sm btn-soft" data-icon="plus" data-item="${escapeHtml(item.item_code)}">Tambah pallet</button>` : ''}
    </div>`;
}

function showOpenDetail(data, takenBy){
    const { list } = data;
    const openRows = data.pallets.filter(p => p.status === 'OPEN'); // sudah urut bin dari server
    const rows = openRows.filter(p => !Number(p.needs_pallet));
    const picked = data.pallets.filter(p => p.status === 'PICKED');

    // Isian operator per baris. Disimpan ke server setiap berubah (saveRow).
    const state = new Map(rows.map(row => [Number(row.id), {
        row,
        checked: Number(row.is_checked) === 1,
        qty: row.qty_pick !== null ? parseFloat(row.qty_pick) : parseFloat(row.qty_plan),
        reason: row.qty_reason ?? '',
    }]));

    // Total tampil sekali per material: di tabel yang belum diambil, atau di "Sudah diambil" kalau
    // semua palletnya sudah diambil.
    // Baris sisa yang belum punya pallet (tidak ada di state) dihitung sebesar sisanya.
    const itemOf = (itemCode) => data.items.find(i => i.item_code === itemCode);
    const planned = () => openRows.map(row => ({ row, qty: state.has(Number(row.id)) ? state.get(Number(row.id)).qty : Number(row.qty_plan) }));
    const totalHtml = (itemCode) => requestTotalHtml(itemOf(itemCode), picked, planned());
    const pickedTotalHtml = (itemCode) => openRows.some(row => row.item_code === itemCode) ? '' : totalHtml(itemCode);

    const box = openPopup(`
        ${detailHeadHtml(data)}
        ${materialTablesHtml(openRows, row => Number(row.needs_pallet) ? waitingRowHtml(row) : openRowHtml(row), totalHtml)}
        ${picked.length > 0 ? `
            <h3 class="picking-subtitle">Sudah diambil (${picked.length})</h3>
            ${materialTablesHtml(picked, pickedRowHtml, pickedTotalHtml)}` : ''}
        <div class="popup-footer">
            <div class="field">
                <label for="taken-by">Diambil oleh (opsional)</label>
                <input type="text" id="taken-by" maxlength="60" placeholder="Isi kalau peminta mengambil sendiri">
            </div>
            <div class="form-actions">
                <button type="button" class="btn-submit-list btn-primary" data-icon="save"></button>
                <button type="button" class="btn-close-popup" data-icon="x">Tutup</button>
            </div>
        </div>
    `);
    box.classList.add('picking-popup');

    const takenInput = box.querySelector('#taken-by');
    const submitButton = box.querySelector('.btn-submit-list');
    takenInput.value = takenBy;

    const shownTotals = new Map(); // item_code -> HTML total yang sedang tampil

    // Isian elemen -> tampilan (centang, qty, alasan yang hanya tampil kalau qty kurang).
    const paintRow = (el) => {
        const item = state.get(Number(el.dataset.id));
        const isShort = item.qty < Number(item.row.qty_plan);
        el.classList.toggle('is-checked', item.checked);
        el.querySelector('.picking-check').checked = item.checked;
        el.querySelector('.picking-reason').hidden = !isShort;
        const notes = el.querySelector('.picking-notes');
        notes.hidden = !isShort && !notes.dataset.hasNotes;
        // textContent: UoM dari database aman tanpa escapeHtml.
        const { row } = item;
        el.querySelector('.picking-sap').textContent = item.qty > 0
            ? `= ${formatQtySap(sapOfPallet(item.qty, row.stock_qty, row.stock_sap, row.conversion_factor))} ${row.uom_sap}` : '';
        el.querySelector('.picking-qty-input').classList.toggle('is-invalid', qtyProblem(item) !== null);
        // Qty diubah -> "Kurang / Lebih X" di judul material ikut berubah. Hanya digambar ulang kalau
        // isinya beda: 'change' terjadi saat tombol Tambah pallet ditekan, dan tombol yang diganti
        // di tengah klik tidak menerima kliknya.
        const total = el.closest('.picking-group').querySelector('.picking-total');
        const html = totalHtml(row.item_code);
        if (total && shownTotals.get(row.item_code) !== html) {
            total.outerHTML = html;
            shownTotals.set(row.item_code, html);
        }
    };
    const paintFooter = () => {
        const count = [...state.values()].filter(item => item.checked).length;
        submitButton.disabled = count === 0;
        submitButton.textContent = count > 0 ? `Submit ${count} pallet` : 'Submit';
    };

    box.querySelectorAll('.picking-row[data-id]').forEach(el => {
        const item = state.get(Number(el.dataset.id));
        el.querySelector('.picking-qty-input').value = item.qty;
        el.querySelector('.picking-reason').value = item.reason;
        paintRow(el);
    });
    paintFooter();

    // Simpan satu baris ke server. Berurutan (satu selesai baru berikutnya), supaya centang lalu
    // lepas dengan cepat tidak tersimpan terbalik. Nilai dibaca saat gilirannya, jadi selalu terbaru.
    let queue = Promise.resolve();
    const saveRow = (id) => {
        queue = queue.then(async () => {
            const item = state.get(id);
            try {
                await api('check', { body: {
                    list_id: list.id,
                    row_id: id,
                    checked: item.checked,
                    qty: Number.isFinite(item.qty) ? item.qty : null,
                    qty_reason: item.reason,
                } });
            } catch (err) {
                toast('Centang belum tersimpan di server: ' + err.message, 'error');
            }
        });
        return queue;
    };

    box.addEventListener('change', (e) => {
        const el = e.target.closest('.picking-row[data-id]');
        if (!el) return;
        const id = Number(el.dataset.id);
        const item = state.get(id);

        if (e.target.matches('.picking-check')) item.checked = e.target.checked;
        paintRow(el);
        paintFooter();
        saveRow(id); // qty & alasan disimpan saat isiannya ditinggalkan ('change'), bukan per huruf
    });

    box.addEventListener('input', (e) => {
        const el = e.target.closest('.picking-row[data-id]');
        if (!el) return;
        const item = state.get(Number(el.dataset.id));

        if (e.target.matches('.picking-qty-input')) item.qty = parseFloat(e.target.value);
        else if (e.target.matches('.picking-reason')) item.reason = e.target.value.trim();
        else return;
        paintRow(el);
    });

    box.addEventListener('click', async (e) => {
        const button = e.target.closest('button');
        if (!button) return;

        if (button.matches('.btn-close-popup')) closePopup();
        else if (button.matches('.btn-print')) openPrint(list.list_code);
        else if (button.matches('.btn-close-list')) closeList(data);
        else if (button.matches('.btn-replace')) {
            const { id, waitId } = button.closest('.picking-row').dataset;
            const row = openRows.find(r => Number(r.id) === Number(id ?? waitId));
            button.disabled = true;
            await queue; // isian baris lain tersimpan dulu, popup ini akan digambar ulang
            openReplace(list, row, takenInput.value);
        }
        else if (button.matches('.btn-add-pallet')) {
            const item = itemOf(button.dataset.item);
            const { diff } = requestTotal(item, picked, planned());
            button.disabled = true;
            await queue; // server menghitung kekurangan dari isian yang tersimpan
            openAddPallet(list, item, -diff, takenInput.value);
        }
        else if (button.matches('.btn-submit-list')) submit();
    });

    async function submit(){
        const checked = [...state.values()].filter(item => item.checked);

        for (const item of checked) {
            const problem = qtyProblem(item) ?? (item.qty < Number(item.row.qty_plan) && !item.reason ? 'isi alasan qty kurang' : null);
            if (problem) {
                toast(`${item.row.bin}, pallet ${item.row.pallet_number}: ${problem}`, 'warning');
                const el = box.querySelector(`.picking-row[data-id="${Number(item.row.id)}"]`);
                el.querySelector(qtyProblem(item) ? '.picking-qty-input' : '.picking-reason').focus();
                return;
            }
        }

        // Qty kurang dan total materialnya memang masih kurang (belum ditutup pallet tambahan): ditanya
        // per pallet, karena jawabannya bisa berbeda. Batal = tidak ada yang di-Submit.
        const shortage = new Map(data.items.map(item => [item.item_code, -requestTotal(item, picked, planned()).diff]));
        const restOpen = new Set(); // id baris yang sisanya akan diambil dari pallet lain
        submitButton.disabled = true;
        for (const { row, qty } of checked) {
            const short = shortage.get(row.item_code);
            const isSap = itemOf(row.item_code).request_unit === 'sap';
            const factor = Number(row.conversion_factor);
            const shortUnits = isSap ? Math.ceil(Number((short / factor).toFixed(3))) : short;
            const rest = Number(Math.min(Number(row.qty_plan) - qty, shortUnits).toFixed(3));
            if (rest <= 0) continue;
            const answer = await confirmDialog({
                title: `Sisa ${formatNumber(rest)} ${row.uom_fisik} diambil dari pallet lain?`,
                message: `${row.description}, ${row.bin} pallet ${row.pallet_number}: diambil ${formatNumber(qty)} dari ${formatNumber(row.qty_plan)} ${row.uom_fisik}. Kalau ya, sisanya tetap di daftar ini dan palletnya dipilih lewat Ganti.`,
                confirmText: 'Ya, pallet lain',
                cancelText: 'Tidak, cukup',
                dismissText: 'Batal Submit',
                icon: 'swap',
            });
            if (answer === null || !box.isConnected) {
                submitButton.disabled = false;
                return;
            }
            if (answer) {
                restOpen.add(row.id);
                shortage.set(row.item_code, Number((short - rest * (isSap ? factor : 1)).toFixed(3)));
            }
        }

        try {
            await queue;
            const result = await api('submit', { body: {
                list_id: list.id,
                taken_by: takenInput.value.trim(),
                rows: checked.map(({ row, qty, reason }) => ({
                    row_id: row.id, exp_date: row.exp_date, pallet_number: row.pallet_number, qty, qty_reason: reason,
                    rest_open: restOpen.has(row.id),
                })),
            } });

            toast(`Berhasil disimpan: ${result.transaction_code}${result.finished ? `. ${list.list_code} selesai` : restOpen.size > 0 ? '. Pilih pallet untuk sisanya lewat Ganti' : ''}`, 'success');
            // Popup bisa sudah ditutup operator selama menunggu; jangan dibuka lagi.
            if (box.isConnected) {
                if (result.finished) closePopup();
                else openDetail(list.id);
            }
            loadLists();
            refreshPickingCount();
        } catch (err) {
            toast('Gagal: ' + err.message, 'error');
            submitButton.disabled = false;
        }
    }
}

// Pesan kalau qty satu baris belum benar, atau null. (Alasan qty kurang dicek terpisah saat Submit.)
function qtyProblem({ qty, row }){
    if (!(qty > 0)) return 'qty harus lebih dari 0';
    if (!row.replace_reason && qty > Number(row.qty_plan)) return `qty melebihi yang diminta (${formatNumber(row.qty_plan)})`;
    if (qty > Number(row.stock_qty)) return `qty melebihi isi pallet (${formatNumber(row.stock_qty)})`;
    return null;
}

async function closeList({ list, pallets }){
    const rest = pallets.filter(p => p.status === 'OPEN').length;
    const reason = await confirmDialog({
        title: `Tutup ${list.list_code}?`,
        message: `${rest} pallet yang belum diambil dibatalkan dan bisa dipakai daftar lain. Daftar yang ditutup tidak bisa dibuka lagi.`,
        inputLabel: 'Alasan (wajib)',
        inputMax: 150,
        confirmText: 'Tutup daftar',
        icon: 'x',
        danger: true,
    });
    if (!reason) return;

    try {
        await api('close', { body: { list_id: list.id, reason } });
        toast(`${list.list_code} ditutup`, 'success');
        closePopup();
    } catch (err) {
        toast('Gagal: ' + err.message, 'error');
        openDetail(list.id);
    }
    loadLists();
    refreshPickingCount();
}

// ---- Ganti pallet ----

function openReplace(list, row, takenBy){
    const waiting = Number(row.needs_pallet) === 1; // sisa qty, belum punya pallet
    const sap = sapOfPallet(Number(row.qty_plan), row.stock_qty, row.stock_sap, row.conversion_factor);

    return openPalletPicker(list, takenBy, {
        params: { row: row.id },
        title: waiting ? 'Pilih pallet untuk sisa' : `Ganti pallet ${row.pallet_number}`,
        hint: `${row.description} (${row.item_code}) · ${row.bin} · exp ${row.exp_date} · perlu ${formatNumber(row.qty_plan)} ${row.uom_fisik} (${formatQtySap(sap)} ${row.uom_sap})`,
        subtitle: 'Pallet pengganti',
        withReason: true,
        reason: waiting ? `Sisa dari pallet ${row.pallet_number}` : '',
        buttonText: 'Ganti',
        icon: 'swap',
        action: 'replace',
        body: { row_id: row.id },
        done: (pallet) => `Diganti ke pallet ${pallet.pallet_number}, ${pallet.bin}`,
    });
}

// Pallet tambahan untuk material yang totalnya kurang. Qty-nya dihitung server = kekurangannya.
function openAddPallet(list, item, shortage, takenBy){
    return openPalletPicker(list, takenBy, {
        params: { item: item.item_code },
        title: 'Tambah pallet',
        hint: `${item.description} (${item.item_code}) · kurang ${formatNumber(shortage)} ${item.uom}`,
        subtitle: 'Pilih pallet',
        withReason: false,
        reason: '',
        buttonText: 'Tambah',
        icon: 'plus',
        action: 'add',
        body: { item_code: item.item_code },
        done: (pallet) => `Pallet ${pallet.pallet_number}, ${pallet.bin} ditambahkan`,
    });
}

// Popup pilih satu pallet, dipakai Ganti (dengan alasan) dan Tambah pallet (tanpa alasan).
async function openPalletPicker(list, takenBy, options){
    const back = () => openDetail(list.id, takenBy);
    const myRequest = ++detailRequest;

    let data;
    try {
        data = await api('candidates', { params: { id: list.id, ...options.params } });
    } catch (err) {
        toast('Gagal memuat pallet: ' + err.message, 'error');
        back();
        return;
    }
    if (myRequest !== detailRequest || !q('#picking-list')) return;

    const pallets = data.data;
    const box = openPopup(`
        <h3>${escapeHtml(options.title)}</h3>
        <p class="hint">${escapeHtml(options.hint)}</p>
        ${options.withReason ? `
        <div class="field">
            <label for="replace-reason">Alasan (wajib)</label>
            <div class="picking-quick">
                ${QUICK_REASONS.map(text => `<button type="button" class="btn-reason btn-sm btn-soft" data-reason="${escapeHtml(text)}">${escapeHtml(text)}</button>`).join('')}
            </div>
            <input type="text" id="replace-reason" maxlength="150" placeholder="Pilih di atas atau ketik alasan">
        </div>` : ''}
        <h3 class="picking-subtitle">${escapeHtml(options.subtitle)}</h3>
        <div class="picking-items">
            ${pallets.length === 0 ? '<p class="muted">Tidak ada pallet lain untuk item ini.</p>' : pallets.map((p, index) => `
                <label class="picking-item picking-option${p.picking_list ? ' is-disabled' : ''}">
                    <span class="picking-item-main">
                        <input type="radio" name="replacement" value="${index}" ${p.picking_list ? 'disabled' : ''}>
                        <span class="picking-bin">${escapeHtml(p.bin)}</span>
                    </span>
                    <span class="picking-option-qty">${formatNumber(p.qty_actual)} ${escapeHtml(p.uom_fisik)}<br><small>${formatQtySap(p.qty_sap)} ${escapeHtml(p.uom_sap)}</small></span>
                    <div class="picking-item-body">
                        ${palletMetaHtml(p)}
                        ${p.picking_list ? `<div class="picking-item-info">Sudah masuk ${escapeHtml(p.picking_list)}</div>` : ''}
                        ${p.remark ? `<div class="picking-warning">Remark: ${escapeHtml(p.remark)}</div>` : ''}
                    </div>
                </label>`).join('')}
        </div>
        <div class="popup-footer">
            <div class="form-actions">
                <button type="button" class="btn-save-replace btn-primary" data-icon="${options.icon}">${escapeHtml(options.buttonText)}</button>
                <button type="button" class="btn-back" data-icon="x">Batal</button>
            </div>
        </div>
    `);
    box.classList.add('picking-popup');

    const reasonInput = box.querySelector('#replace-reason');
    if (reasonInput) reasonInput.value = options.reason;

    box.addEventListener('click', async (e) => {
        const button = e.target.closest('button');
        if (!button) return;

        if (button.matches('.btn-reason')) reasonInput.value = button.dataset.reason;
        else if (button.matches('.btn-back')) back();
        else if (button.matches('.btn-save-replace')) {
            const reason = reasonInput?.value.trim();
            const selected = box.querySelector('input[name="replacement"]:checked');
            if (options.withReason && !reason) {
                toast('Isi alasan penggantian dulu', 'warning');
                reasonInput.focus();
                return;
            }
            if (!selected) {
                toast('Pilih pallet dulu', 'warning');
                return;
            }

            const pallet = pallets[Number(selected.value)];
            button.disabled = true;
            try {
                await api(options.action, { body: {
                    list_id: list.id, ...options.body, exp_date: pallet.exp_date, pallet_number: pallet.pallet_number, reason,
                } });
                toast(options.done(pallet), 'success');
                if (box.isConnected) back();
            } catch (err) {
                toast('Gagal: ' + err.message, 'error');
                button.disabled = false;
            }
        }
    });
}

// ---- Daftar yang sudah selesai / ditutup (admin) ----

function showDoneDetail(data){
    const { list, pallets } = data;
    const placeHtml = (bin, pallet, exp, batch, supplier) =>
        `<b>${escapeHtml(bin)}</b><br>Pallet ${escapeHtml(pallet)} · exp ${escapeHtml(exp)}<br><small class="muted">Batch ${escapeHtml(batch || '-')}<br>${escapeHtml(supplier || '-')}</small>`;

    const box = openPopup(`
        ${detailHeadHtml(data)}
        <p class="table-info">${list.status === 'CLOSED' ? 'Ditutup' : 'Selesai'} ${formatDateTime(list.finished_at)} oleh ${escapeHtml(list.finished_by_name)}</p>
        ${data.differences.length > 0 ? `<div class="callout mb"><b>Dikirim tidak sama dengan permintaan</b>${data.differences.map(item => `<div>${differencesHtml([item])}</div>`).join('')}</div>` : ''}
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>Item</th><th>Disarankan</th><th>Diambil</th><th class="num">Qty</th>
                        <th>Oleh</th><th>Waktu</th><th>Alasan</th><th>ID Transaksi</th>
                    </tr>
                </thead>
                <tbody>
                    ${pallets.map(p => {
                        const taken = p.status === 'PICKED';
                        const reasons = [
                            isExtra(p) ? '' : p.replace_reason ? `Ganti: ${p.replace_reason}` : '',
                            taken && p.qty_reason ? `Qty: ${p.qty_reason}` : '',
                        ].filter(Boolean);
                        return `
                        <tr>
                            <td class="wrap"><b>${escapeHtml(p.description)}</b><br><small class="muted">${escapeHtml(p.item_code)}</small></td>
                            <td>${isExtra(p) ? EXTRA_MARK : placeHtml(p.suggested_bin, p.suggested_pallet, p.suggested_exp, p.suggested_batch, p.suggested_supplier)}</td>
                            <td>${!taken ? '<span class="badge">Dibatalkan</span>'
                                : isReplaced(p) || isExtra(p) ? placeHtml(p.bin, p.pallet_number, p.exp_date, p.batch, p.supplier)
                                : p.bin !== p.suggested_bin ? `Sesuai saran, di <b>${escapeHtml(p.bin)}</b>` : 'Sesuai saran'}${taken && Number(p.is_expired) ? `<br>${expiredBadge(p)}` : ''}</td>
                            <td class="num">${taken ? formatNumber(p.qty_taken) : 0} / ${formatNumber(p.qty_plan)} ${escapeHtml(p.uom_fisik)}${taken ? `<br><small class="muted">${formatQtySap(p.qty_sap)} ${escapeHtml(p.uom_sap)}</small>` : ''}</td>
                            <td>${taken ? escapeHtml(p.picked_by_name) : ''}${p.taken_by ? `<br><small class="muted">Diambil ${escapeHtml(p.taken_by)}</small>` : ''}</td>
                            <td>${formatDateTime(p.picked_at)}</td>
                            <td class="wrap">${reasons.map(escapeHtml).join('<br>')}</td>
                            <td>${escapeHtml(p.transaction_code)}</td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>
        <div class="form-actions">
            <button type="button" class="btn-close-popup" data-icon="x">Tutup</button>
        </div>
    `);

    box.querySelector('.btn-close-popup').addEventListener('click', closePopup);
    box.querySelector('.btn-print').addEventListener('click', () => openPrint(list.list_code));
}

// =========================================================
// Buat daftar (admin)
// =========================================================

function renderCreate(){
    setContent(`
        <div class="page-header">
            <h2>Buat Picking List</h2>
            <button type="button" id="btn-back" data-icon="chevron-left">Kembali</button>
        </div>

        <section class="card">
            <div class="form-grid">
                <div class="field">
                    <label for="destination">Tujuan</label>
                    <select id="destination">${destinationOptionsHtml()}</select>
                </div>
                <div class="field">
                    <label for="delivery-date">Tanggal Pengiriman</label>
                    <input type="date" id="delivery-date">
                </div>
                <div class="field wide">
                    <label for="note">Catatan</label>
                    <input type="text" id="note" maxlength="150">
                </div>
                <hr>
                <div class="field wide">
                    <label for="item-code">Item Code</label>
                    <div class="input-group">
                        <input type="text" id="item-code">
                        ${scanButtonHtml('item-code', 'item')}
                    </div>
                    <small class="hint" id="item-name"></small>
                </div>
                <div class="field">
                    <label for="item-qty">Qty</label>
                    <div class="input-group">
                        <input type="number" id="item-qty" min="0" step="any" inputmode="decimal">
                        <select id="item-unit" class="unit-select" aria-label="Satuan qty" disabled></select>
                    </div>
                </div>
            </div>
            <div class="form-actions">
                <button type="button" id="btn-add-item" class="btn-soft" data-icon="plus">Add</button>
            </div>
        </section>

        <section class="card">
            <h3 class="card-title">Item & Pallet yang Disarankan <span class="badge" id="draft-count"></span></h3>
            <div class="picking-draft" id="draft-items"></div>
            <div class="form-actions">
                <button type="button" id="btn-reset-skip" data-icon="reset" hidden>Kembalikan pallet yang dilewati</button>
                <button type="button" id="btn-save-list" class="btn-primary" data-icon="save">Simpan Picking List</button>
            </div>
        </section>
    `);

    // Isi form disimpan ke draft, supaya tidak hilang kalau admin membuka menu lain sebentar.
    q('#destination').value = draft.destination;
    q('#delivery-date').value = draft.delivery_date;
    q('#note').value = draft.note;
    q('#destination').addEventListener('change', (e) => { draft.destination = e.target.value; updateNoteRule(); });
    q('#delivery-date').addEventListener('change', (e) => { draft.delivery_date = e.target.value; });
    q('#note').addEventListener('input', (e) => { draft.note = e.target.value; });

    q('#btn-back').addEventListener('click', () => navigateTo('pickinglist'));

    // Saran hanya material yang ada stoknya. Item code yang di-scan / diketik penuh tetap diterima
    // walau stoknya kosong: kekurangannya memang harus tampil.
    materialAutocomplete(q('#item-code'), { inStockOnly: true, onSelect: (m) => showMaterial(m) });
    q('#item-code').addEventListener('input', handleItemCode);
    q('#item-unit').addEventListener('change', (e) => {
        preferredUnit = e.target.value;
        try { localStorage.setItem(UNIT_KEY, preferredUnit); } catch { /* localStorage diblokir */ }
    });
    q('#btn-add-item').addEventListener('click', addItem);
    q('#item-qty').addEventListener('keydown', (e) => { if (e.key === 'Enter') addItem(); });

    q('#draft-items').addEventListener('click', handleDraftClick);
    q('#draft-items').addEventListener('change', handleDraftChange);
    q('#btn-reset-skip').addEventListener('click', () => { draft.skip = []; loadSuggestions(); });
    q('#btn-save-list').addEventListener('click', saveList);

    showMaterial(null);
    updateNoteRule();
    loadSuggestions();
}

// Tujuan Other: catatan wajib, karena ikut menjadi remark transaksi Outbound (aturan yang sama).
function updateNoteRule(){
    q('#note').placeholder = draft.destination === 'OTHER' ? 'Wajib: alasan barang keluar' : 'Opsional';
}

function showMaterial(material){
    q('#item-name').textContent = material?.item_name ?? '';

    // Pilihan satuan: UoM fisik atau UoM SAP. Kalau sama (mis. PC dan PC) cukup satu pilihan.
    const select = q('#item-unit');
    const sameUom = material?.uom_fisik === material?.uom_sap;
    select.disabled = !material || sameUom;
    select.innerHTML = !material ? '<option value="">UoM</option>'
        : `<option value="fisik">${escapeHtml(material.uom_fisik)}</option>`
          + (sameUom ? '' : `<option value="sap">${escapeHtml(material.uom_sap)}</option>`);
    if (material && !sameUom) select.value = preferredUnit;

    if (material) q('#item-qty').focus();
}

async function handleItemCode(){
    const itemCode = q('#item-code').value.trim();
    showMaterial(null);
    if (!ITEM_CODE_PATTERN.test(itemCode)) return;

    try {
        const res = await apiFetch(`controller/MaterialController.php?item_code=${encodeURIComponent(itemCode)}`);
        const data = await res.json();
        if (q('#item-code')?.value.trim() !== itemCode) return; // jawaban basi
        if (!res.ok) throw new Error(data.error);
        showMaterial(data);
    } catch (err) {
        toast(err.message, 'error');
    }
}

function addItem(){
    const itemCode = q('#item-code').value.trim();
    const qty = parseFloat(q('#item-qty').value);
    const unit = q('#item-unit').value;

    if (!ITEM_CODE_PATTERN.test(itemCode)) {
        toast('Scan item code atau pilih dari saran', 'warning');
        q('#item-code').focus();
        return;
    }
    if (!unit) {
        toast('Tunggu sampai nama item muncul, lalu pilih satuannya', 'warning'); // material belum dimuat / tidak dikenal
        return;
    }
    if (!(qty > 0)) {
        toast('Qty harus lebih dari 0', 'warning');
        q('#item-qty').focus();
        return;
    }
    if (draft.items.some(item => item.item_code === itemCode)) {
        toast('Item ini sudah ada di daftar, ubah qty-nya di bawah', 'warning');
        return;
    }

    draft.items.push({ item_code: itemCode, unit, qty, allow_expired: false });
    q('#item-code').value = '';
    q('#item-qty').value = '';
    showMaterial(null);
    q('#item-code').focus();
    loadSuggestions();
}

// Minta server menghitung saran pallet untuk semua item di draft, lalu gambar ulang.
async function loadSuggestions(){
    const myRequest = ++suggestRequest;

    if (draft.items.length === 0) {
        suggestions = [];
        renderDraft();
        return;
    }

    try {
        const data = await api('suggest', { body: { items: draft.items, skip: draft.skip } });
        if (myRequest !== suggestRequest) return;
        suggestions = data.data;
        renderDraft();
    } catch (err) {
        if (myRequest !== suggestRequest) return;
        toast('Gagal mencari pallet: ' + err.message, 'error');
        // Item yang ditolak server (mis. tidak ada di material master) tidak boleh menyangkut di draft.
        draft.items = draft.items.filter(item => suggestions.some(s => s.item_code === item.item_code));
    }
}

// Total yang disarankan untuk satu item dalam kedua satuan. Diminta dalam UoM SAP: unit terakhir
// dibulatkan ke atas, jadi totalnya bisa melebihi permintaan, dan itu disebutkan.
function draftTotalHtml(s){
    const units = s.pallets.reduce((sum, p) => sum + Number(p.qty_plan), 0);
    const sap = s.pallets.reduce((sum, p) => sum + Number(p.qty_plan_sap), 0);
    const over = s.unit === 'sap' ? sap - Number(s.qty_requested) : 0;

    return `Diambil <b>${formatNumber(units)} ${escapeHtml(s.uom_fisik)} = ${formatQtySap(sap)} ${escapeHtml(s.uom_sap)}</b>`
        + (over >= 0.001 ? `, lebih ${formatNumber(over)} ${escapeHtml(s.uom_sap)} karena dibulatkan ke ${escapeHtml(s.uom_fisik)} utuh` : '');
}

function renderDraft(){
    const box = q('#draft-items');
    if (!box) return; // sudah pindah halaman

    q('#draft-count').textContent = suggestions.length > 0 ? `${suggestions.reduce((sum, s) => sum + s.pallets.length, 0)} pallet` : '';
    q('#btn-reset-skip').hidden = draft.skip.length === 0;

    box.innerHTML = suggestions.length === 0 ? '<p class="muted">Belum ada item. Isi item code dan qty, lalu klik Add.</p>' : suggestions.map((s, itemIndex) => `
        <div class="retur-row">
            <div class="retur-row-head">
                <div class="retur-row-title">
                    <b>${escapeHtml(s.description)}</b>
                    <span class="retur-row-meta">${escapeHtml(s.item_code)}</span>
                </div>
                <div class="picking-qty">
                    <input type="number" class="draft-qty" data-item="${itemIndex}" min="0" step="any" inputmode="decimal" value="${Number(s.qty_requested)}" aria-label="Qty ${escapeHtml(s.item_code)}">
                    <span>${escapeHtml(s.uom)}</span>
                    <button type="button" class="btn-remove-item btn-sm btn-danger" data-item="${itemIndex}" data-icon="trash">Hapus</button>
                </div>
            </div>
            ${Number(s.qty_short) > 0 ? `
                <div class="picking-short"><b>Stok kurang ${formatNumber(s.qty_short)} ${escapeHtml(s.uom)}</b>
                    (tersedia ${formatNumber(s.qty_requested - s.qty_short)} dari ${formatNumber(s.qty_requested)}).
                    ${Number(s.qty_in_other_lists) > 0 ? `${formatNumber(s.qty_in_other_lists)} ${escapeHtml(s.uom)} lagi ada di pallet yang sudah masuk picking list lain.` : ''}
                </div>` : ''}
            ${Number(s.qty_expired) > 0 ? `
                <label class="draft-expired">
                    <input type="checkbox" class="draft-expired-check" data-item="${itemIndex}" ${s.allow_expired ? 'checked' : ''}>
                    <span>Ikutkan yang lewat exp (${formatNumber(s.qty_expired)} ${escapeHtml(s.uom)})</span>
                </label>` : ''}
            ${s.pallets.length === 0 ? '' : `
            <p class="table-info">${draftTotalHtml(s)}</p>
            <div class="table-wrap">
                <table>
                    <thead><tr><th>Bin</th><th class="num">Pallet</th><th>Supplier</th><th>Batch</th><th>Exp Date</th><th class="num">Ambil</th><th class="num">Qty SAP</th><th class="num">Isi Pallet</th><th>Remark</th><th></th></tr></thead>
                    <tbody>
                        ${s.pallets.map((p, palletIndex) => `
                            <tr>
                                <td><b>${escapeHtml(p.bin)}</b></td>
                                <td class="num">${escapeHtml(p.pallet_number)}</td>
                                <td class="wrap">${escapeHtml(p.supplier)}</td>
                                <td>${escapeHtml(p.batch ?? '')}</td>
                                <td>${escapeHtml(p.exp_date)} ${expiredBadge(p)}</td>
                                <td class="num">${formatNumber(p.qty_plan)} ${escapeHtml(s.uom_fisik)}</td>
                                <td class="num">${formatQtySap(p.qty_plan_sap)} ${escapeHtml(s.uom_sap)}</td>
                                <td class="num">${formatNumber(p.qty_actual)} ${escapeHtml(s.uom_fisik)}</td>
                                <td class="wrap">${escapeHtml(p.remark)}</td>
                                <td><button type="button" class="btn-skip btn-sm" data-item="${itemIndex}" data-pallet="${palletIndex}" data-icon="x">Lewati</button></td>
                            </tr>`).join('')}
                    </tbody>
                </table>
            </div>`}
        </div>`).join('');
}

function handleDraftClick(e){
    const button = e.target.closest('button');
    if (!button) return;
    const suggestion = suggestions[Number(button.dataset.item)];
    if (!suggestion) return;

    if (button.matches('.btn-remove-item')) {
        draft.items = draft.items.filter(item => item.item_code !== suggestion.item_code);
        draft.skip = draft.skip.filter(p => p.item_code !== suggestion.item_code);
    } else if (button.matches('.btn-skip')) {
        // Pallet ini tidak dipakai (mis. reject QC): server menyarankan pallet berikutnya.
        const { item_code, exp_date, pallet_number } = suggestion.pallets[Number(button.dataset.pallet)];
        draft.skip.push({ item_code, exp_date, pallet_number });
    }
    loadSuggestions();
}

function handleDraftChange(e){
    if (!e.target.matches('.draft-qty, .draft-expired-check')) return;
    const suggestion = suggestions[Number(e.target.dataset.item)];
    const item = draft.items.find(i => i.item_code === suggestion?.item_code);
    if (!item) return;

    if (e.target.matches('.draft-expired-check')) {
        item.allow_expired = e.target.checked;
        loadSuggestions();
        return;
    }

    const qty = parseFloat(e.target.value);

    if (!(qty > 0)) {
        toast('Qty harus lebih dari 0', 'warning');
        e.target.value = item.qty;
        return;
    }
    item.qty = qty;
    loadSuggestions();
}

async function saveList(){
    const problem =
        !draft.destination ? ['Pilih tujuan dulu', '#destination'] :
        !draft.delivery_date ? ['Tanggal pengiriman wajib diisi', '#delivery-date'] :
        draft.destination === 'OTHER' && !draft.note.trim() ? ['Tujuan Other wajib diisi catatan (alasan barang keluar)', '#note'] :
        draft.items.length === 0 ? ['Belum ada item yang di-Add', '#item-code'] : null;
    if (problem) {
        toast(problem[0], 'warning');
        q(problem[1]).focus();
        return;
    }

    const shorts = suggestions.filter(s => Number(s.qty_short) > 0);
    if (shorts.length > 0) {
        const ok = await confirmDialog({
            title: 'Stok kurang, tetap simpan?',
            message: shorts.map(s => `${s.description}: kurang ${formatNumber(s.qty_short)} ${s.uom}`).join('. '),
            confirmText: 'Simpan',
        });
        if (!ok) return;
    }

    const button = q('#btn-save-list');
    button.disabled = true;
    try {
        const data = await api('create', { body: draft });
        toast(`${data.list_code} dibuat`, 'success');
        draft = emptyDraft();
        suggestions = [];
        navigateTo('pickinglist'); // angka di menu ikut dimuat ulang saat pindah halaman
        openDetail(data.id);
    } catch (err) {
        toast('Gagal: ' + err.message, 'error');
        button.disabled = false;
    }
}
