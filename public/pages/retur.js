import { setContent, q, escapeHtml, formatNumber, formatQtySap, binDatalistHtml, emptyRowHtml, QTY_SAP_DECIMALS } from "../utilities/tools.js";
import { apiFetch } from "../utilities/auth.js";
import { toast } from "../utilities/toast.js";
import { replaceParams } from "../utilities/router.js";
import { binButtonsHtml } from "../utilities/binPicker.js";

// Retur: barang dari tujuan outbound (FERMENTASI, QUALITY, OTHER, ...) kembali ke gudang, ke nomor pallet asalnya.
// Alur: muat dokumen OUTBOUND -> centang pallet yang diretur di tabel atas -> Add ->
//       atur Qty Retur Utuh, unit Tidak Utuh, dan Bin per baris di Daftar Retur (responsif) -> Submit.
// Per pallet ada dua isian:
// - Qty Retur Utuh: unit utuh dalam UoM fisik (mis. 5 ROLL), kembali ke pallet asal.
//   Qty SAP dihitung otomatis.
// - Tidak Utuh: unit yang sudah terpakai sebagian (mis. ROLL yang tinggal 1,2 KG), ditimbang dan
//   ditambahkan SATU PER SATU dalam UoM SAP. Setiap unit = 1 unit fisik dengan beratnya sendiri,
//   dikirim sebagai baris terpisah ke server (remark diawali [TIDAK UTUH]) dan masuk SATU pallet
//   sisa baru (lihat ReturController.php).

const API = 'controller/ReturController.php';

// State halaman (scope modul).
let refCode = '';                 // kode dokumen outbound yang sedang dimuat
let lines = [];                   // pallet-pallet dokumen itu (dari server)
let checkedKeys = new Set();      // kunci pallet yang dicentang di tabel atas
let cart = [];                    // baris pallet yang sudah di-Add ke Daftar Retur
let showBinErrors = false;        // tandai bin kosong merah setelah Submit ditolak
let requestId = 0;

// Masih ada pallet di Daftar Retur yang belum di-Submit? (lihat hasUnsubmitted di Inbound.js)
export function hasUnsubmitted(){
    return cart.length > 0;
}

// params datang dari router, mis. { code: 'RMPMOB26090007' } saat dibuka dari popup transaksi.
export function retur(params = {}){
    showBinErrors = false;

    setContent(`
        <div class="page-header"><h2>Retur</h2></div>

        <section class="card">
            <div class="form-grid">
                <div class="field wide">
                    <label for="ref-code">ID Transaksi Outbound</label>
                    <div class="input-group">
                        <input type="text" id="ref-code" placeholder="RMPMOB...">
                        <button type="button" id="btn-load" class="btn-primary" data-icon="search">Muat</button>
                    </div>
                    <p class="hint" id="ref-info"></p>
                </div>
            </div>

            <div class="table-wrap mt">
                <table>
                    <thead>
                        <tr>
                            <th class="check-cell"><input type="checkbox" id="check-all" aria-label="Centang semua pallet"></th>
                            <th>Item Code</th><th>Description</th><th>Exp Date</th><th class="num">Pallet</th><th>Batch</th><th>Asal</th>
                            <th class="num">Keluar</th><th class="num">Sudah Diretur</th><th class="num">Sisa</th>
                            <th>Posisi Pallet Sekarang</th><th>Status</th>
                        </tr>
                    </thead>
                    <tbody id="lines-body"></tbody>
                </table>
            </div>
            <div class="form-actions">
                <span class="card-summary" id="check-summary"></span>
                <button type="button" id="btn-add-checked" class="btn-soft" data-icon="plus" disabled>Add</button>
            </div>
        </section>

        <section class="card">
            <h3 class="card-title">Daftar Retur <span class="badge" id="cart-count">0</span></h3>
            <div class="form-grid mb">
                <div class="field full">
                    <label for="remark">Remark</label>
                    <input type="text" id="remark" maxlength="200" placeholder="opsional, ditambahkan setelah 'Retur dari transaksi ...'">
                </div>
            </div>
            ${binDatalistHtml()}
            <div class="retur-list" id="cart-list"></div>
            <div class="form-actions">
                <button type="button" id="btn-submit" class="btn-primary" data-icon="save">Submit</button>
            </div>
        </section>
    `);

    q('#btn-load').addEventListener('click', () => loadReference(q('#ref-code').value));
    q('#ref-code').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') loadReference(q('#ref-code').value);
    });

    q('#check-all').addEventListener('change', handleCheckAll);
    q('#lines-body').addEventListener('change', handleLineCheck);
    q('#lines-body').addEventListener('click', handleLineRowClick);
    q('#btn-add-checked').addEventListener('click', handleAddChecked);

    // Event delegation di #cart-list untuk semua input, tambah/hapus tidak utuh, dan hapus baris.
    q('#cart-list').addEventListener('input', handleCartInput);
    q('#cart-list').addEventListener('change', handleCartChange);
    q('#cart-list').addEventListener('keydown', handleCartKeydown);
    q('#cart-list').addEventListener('click', handleCartClick);
    q('#btn-submit').addEventListener('click', handleSubmit);

    renderCart();
    renderLines();

    // Dibuka dengan ID (dari popup transaksi) -> langsung muat dokumen itu.
    // Dibuka dari menu tanpa ID -> tampilkan lagi dokumen terakhir (kalau ada).
    const code = (params.code || refCode || '').trim();
    if (code) {
        q('#ref-code').value = code;
        loadReference(code);
    }
}

// Kunci identitas pallet.
function keyOf(row){
    return `${row.item_code}|${row.exp_date}|${Number(row.pallet_number)}`;
}

function round(value, decimals){
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
}

// Sisa awal dari server (sebelum dikurangi input di Daftar Retur).
function serverRemaining(line){
    return Math.max(0, round(parseFloat(line.qty_out) - parseFloat(line.qty_returned), 3));
}

function serverRemainingSap(line){
    return Math.max(0, round(parseFloat(line.sap_out) - parseFloat(line.sap_returned), QTY_SAP_DECIMALS));
}

// Satu sel angka: qty fisik, dengan qty SAP di baris kedua.
function qtyCellHtml(qty, uomFisik, qtySap, uomSap){
    return `${formatNumber(qty)} ${escapeHtml(uomFisik)}`
        + `<br><span class="hint">${formatQtySap(qtySap)} ${escapeHtml(uomSap)}</span>`;
}

async function loadReference(rawCode){
    const code = rawCode.trim().toUpperCase();
    if (!code) {
        toast('Isi ID transaksi outbound dulu', 'warning');
        return;
    }

    // Ganti dokumen -> daftar retur dokumen sebelumnya dikosongkan.
    if (code !== refCode) {
        cart = [];
        checkedKeys.clear();
        showBinErrors = false;
        renderCart();
    }

    const myRequest = ++requestId;
    q('#ref-info').textContent = 'Memuat...';

    try {
        const res = await apiFetch(`${API}?code=${encodeURIComponent(code)}`);
        const result = await res.json();

        if (myRequest !== requestId || !q('#lines-body')) return; // jawaban basi

        if (!result.success) {
            refCode = '';
            lines = [];
            checkedKeys.clear();
            renderLines();
            q('#ref-info').textContent = result.error;
            return;
        }

        refCode = result.reference_code;
        lines = result.data;
        checkedKeys.clear();

        // Jika hanya ada 1 pallet yang bisa diretur, langsung dicentang (sama seperti palletChecklist).
        const available = selectableLines();
        if (available.length === 1) {
            checkedKeys.add(keyOf(available[0]));
        }

        q('#ref-code').value = refCode;
        replaceParams('retur', { code: refCode }); // URL ikut dokumen yang tampil
        q('#ref-info').textContent = `Dokumen ${refCode}, keluar ${lines[0].created_at}, ${lines.length} pallet.`;
        renderLines();

    } catch (err) {
        if (myRequest !== requestId || !q('#ref-info')) return;
        q('#ref-info').textContent = 'Tidak bisa menghubungi server: ' + err.message;
    }
}

// Pallet dari dokumen outbound yang masih punya sisa dan belum masuk ke Daftar Retur.
function selectableLines(){
    return lines.filter(line => serverRemaining(line) > 0 && !cart.some(c => keyOf(c) === keyOf(line)));
}

function renderLines(){
    if (lines.length === 0) {
        q('#lines-body').innerHTML = emptyRowHtml(12, 'Isi ID transaksi outbound lalu klik Muat.');
        syncCheckSummary();
        return;
    }

    q('#lines-body').innerHTML = lines.map(line => {
        const key = keyOf(line);
        const remaining = serverRemaining(line);
        const remainingSap = serverRemainingSap(line);
        const inCart = cart.some(c => keyOf(c) === key);
        const canSelect = remaining > 0 && !inCart;
        const isChecked = canSelect && checkedKeys.has(key);

        const stockQty = parseFloat(line.stock_qty);
        const position = stockQty > 0
            ? `${line.stock_bin} (isi ${formatNumber(stockQty)})`
            : 'kosong';

        const statusHtml = remaining <= 0
            ? '<span class="badge badge-active" data-icon="check">Selesai</span>'
            : inCart
                ? '<span class="badge badge-retur">Di daftar</span>'
                : '<span class="badge">Tersedia</span>';

        return `
            <tr class="${canSelect ? 'check-row' : ''}${isChecked ? ' is-checked' : ''}" data-key="${escapeHtml(key)}">
                <td class="check-cell">
                    ${canSelect
                        ? `<input type="checkbox" class="line-check" data-key="${escapeHtml(key)}" ${isChecked ? 'checked' : ''}
                                  aria-label="Pilih pallet ${escapeHtml(line.pallet_number)} ${escapeHtml(line.item_code)}">`
                        : ''}
                </td>
                <td>${escapeHtml(line.item_code)}</td>
                <td class="wrap">${escapeHtml(line.description)}</td>
                <td>${escapeHtml(line.exp_date)}</td>
                <td class="num">${escapeHtml(line.pallet_number)}</td>
                <td>${escapeHtml(line.batch ?? '')}</td>
                <td>${escapeHtml(line.destination)}</td>
                <td class="num">${qtyCellHtml(line.qty_out, line.uom_fisik, line.sap_out, line.uom_sap)}</td>
                <td class="num">${qtyCellHtml(line.qty_returned, line.uom_fisik, line.sap_returned, line.uom_sap)}</td>
                <td class="num">${qtyCellHtml(remaining, line.uom_fisik, remainingSap, line.uom_sap)}</td>
                <td>${escapeHtml(position)}</td>
                <td>${statusHtml}</td>
            </tr>
        `;
    }).join('');

    syncCheckSummary();
}

function syncCheckSummary(){
    const available = selectableLines();
    const checkAll = q('#check-all');
    const summary = q('#check-summary');
    const addButton = q('#btn-add-checked');
    if (!checkAll || !summary || !addButton) return;

    const validChecked = available.filter(l => checkedKeys.has(keyOf(l)));
    checkAll.disabled = available.length === 0;
    checkAll.checked = available.length > 0 && validChecked.length === available.length;
    checkAll.indeterminate = validChecked.length > 0 && validChecked.length < available.length;

    summary.textContent = validChecked.length > 0 ? `${validChecked.length} pallet dicentang` : '';
    addButton.disabled = validChecked.length === 0;
    addButton.textContent = validChecked.length > 0 ? `Add ${validChecked.length} pallet` : 'Add';
}

function handleCheckAll(e){
    const on = e.target.checked;
    checkedKeys.clear();
    if (on) {
        selectableLines().forEach(l => checkedKeys.add(keyOf(l)));
    }
    renderLines();
}

function handleLineCheck(e){
    const cb = e.target.closest('.line-check');
    if (!cb) return;

    if (cb.checked) checkedKeys.add(cb.dataset.key);
    else checkedKeys.delete(cb.dataset.key);

    const tr = cb.closest('tr');
    tr?.classList.toggle('is-checked', cb.checked);
    syncCheckSummary();
}

function handleLineRowClick(e){
    const tr = e.target.closest('.check-row');
    if (!tr || e.target.matches('input')) return;

    const key = tr.dataset.key;
    const cb = tr.querySelector('.line-check');
    if (!cb) return;

    const on = !checkedKeys.has(key);
    if (on) checkedKeys.add(key);
    else checkedKeys.delete(key);

    cb.checked = on;
    tr.classList.toggle('is-checked', on);
    syncCheckSummary();
}

function handleAddChecked(){
    const toAdd = selectableLines().filter(l => checkedKeys.has(keyOf(l)));
    if (toAdd.length === 0) return;

    for (const line of toAdd) {
        const remaining = serverRemaining(line);
        const palletEmpty = parseFloat(line.stock_qty) <= 0;

        cart.push({
            item_code:         line.item_code,
            description:       line.description,
            exp_date:          line.exp_date,
            pallet_number:     Number(line.pallet_number),
            batch:             line.batch ?? '',
            uom_fisik:         line.uom_fisik,
            uom_sap:           line.uom_sap,
            conversion_factor: parseFloat(line.conversion_factor),
            remaining:         remaining,
            remaining_sap:     serverRemainingSap(line),
            palletEmpty:       palletEmpty,
            stock_bin:         line.stock_bin || '',
            qty_text:          String(remaining), // default: semua sisa kembali utuh
            partials:          [],                // array berat unit tidak utuh (UoM SAP)
            bin:               palletEmpty ? '' : (line.stock_bin || ''),
        });
        checkedKeys.delete(keyOf(line));
    }

    toast(`${toAdd.length} pallet ditambahkan ke Daftar Retur`, 'success');
    renderLines();
    renderCart();
}

// Qty SAP unit utuh, aturan sama dengan server (lihat ReturController.php): qty x faktor.
// Retur semua sisa dan bedanya hanya selisih pembulatan -> qty SAP = sisa persis. Kalau sebagian
// sudah kembali tidak utuh, sisa SAP lebih besar dari sisa unit x faktor: tetap qty x faktor.
function wholeSapOf(row, qty){
    const calculated = round(qty * row.conversion_factor, QTY_SAP_DECIMALS);

    const isAllRemaining = Math.abs(qty - row.remaining) < 0.0005
        && Math.abs(row.remaining_sap - calculated) <= 0.0005 * row.conversion_factor + 0.00005;

    return isAllRemaining ? row.remaining_sap : Math.min(calculated, row.remaining_sap);
}

// Pesan error satu baris di Daftar Retur, atau null jika valid.
function rowProblem(row){
    const qty = row.qty_text.trim() === '' ? 0 : parseFloat(row.qty_text);
    if (!Number.isFinite(qty) || qty < 0) return 'Qty retur utuh tidak valid';
    if (qty === 0 && row.partials.length === 0) return `isi Qty Retur Utuh atau tambahkan ${row.uom_fisik} tidak utuh`;

    if (qty + row.partials.length > row.remaining + 0.0005) {
        return row.partials.length > 0
            ? `utuh + tidak utuh maksimal ${formatNumber(row.remaining)} ${row.uom_fisik} (sekarang ${formatNumber(qty)} + ${row.partials.length})`
            : `qty retur utuh maksimal ${formatNumber(row.remaining)} ${row.uom_fisik}`;
    }

    const wholeSap = qty > 0 ? wholeSapOf(row, qty) : 0;
    const totalSap = round(wholeSap + row.partials.reduce((sum, w) => sum + w, 0), QTY_SAP_DECIMALS);
    if (totalSap > row.remaining_sap + 0.00005) {
        return `total retur ${formatQtySap(totalSap)} ${row.uom_sap} melebihi sisa ${formatQtySap(row.remaining_sap)} ${row.uom_sap}`;
    }

    if (row.palletEmpty && !row.bin.trim()) {
        return 'pallet sudah kosong, bin wajib diisi';
    }
    return null;
}

function qtyHasError(row){
    const qty = row.qty_text.trim() === '' ? 0 : parseFloat(row.qty_text);
    if (!Number.isFinite(qty) || qty < 0) return true;
    if (qty === 0 && row.partials.length === 0) return true;
    if (qty + row.partials.length > row.remaining + 0.0005) return true;

    const wholeSap = qty > 0 ? wholeSapOf(row, qty) : 0;
    const totalSap = round(wholeSap + row.partials.reduce((sum, w) => sum + w, 0), QTY_SAP_DECIMALS);
    return totalSap > row.remaining_sap + 0.00005;
}

function qtyHintText(row){
    const qty = row.qty_text.trim() === '' ? 0 : parseFloat(row.qty_text);
    const wholeSap = qty > 0 ? wholeSapOf(row, qty) : 0;
    return `Maks ${formatNumber(row.remaining)} ${row.uom_fisik}`
        + (qty > 0 ? ` · SAP: ${formatQtySap(wholeSap)} ${row.uom_sap}` : '');
}

function partialHintText(row){
    if (row.partials.length === 0) {
        return `1 ${row.uom_fisik} utuh = ${formatNumber(row.conversion_factor)} ${row.uom_sap}. Tambah satu per satu jika ada sisa terpakai.`;
    }
    const total = round(row.partials.reduce((sum, w) => sum + w, 0), QTY_SAP_DECIMALS);
    return `${row.partials.length} ${row.uom_fisik} tidak utuh (${formatQtySap(total)} ${row.uom_sap}) -> masuk pallet baru.`;
}

function partialListHtml(row, index){
    return row.partials.map((weight, pIndex) => `
        <li>${escapeHtml(row.uom_fisik)} ${pIndex + 1}: ${formatQtySap(weight)} ${escapeHtml(row.uom_sap)}<button type="button" class="btn-sm btn-del-partial"
            data-index="${index}" data-partial="${pIndex}" data-icon="x" aria-label="Hapus ${escapeHtml(row.uom_fisik)} tidak utuh ${pIndex + 1}"></button></li>
    `).join('');
}

function renderCart(){
    q('#cart-count').textContent = cart.length;

    if (cart.length === 0) {
        q('#cart-list').innerHTML = `<div class="callout muted">Belum ada pallet retur. Centang pallet di atas lalu klik Add.</div>`;
        return;
    }

    q('#cart-list').innerHTML = cart.map((row, index) => `
        <div class="retur-row" data-index="${index}">
            <div class="retur-row-head">
                <div class="retur-row-title">
                    <strong>${escapeHtml(row.item_code)} — ${escapeHtml(row.description)}</strong>
                    <span class="retur-row-meta">
                        Exp: ${escapeHtml(row.exp_date)} · Pallet ${escapeHtml(row.pallet_number)}${row.batch ? ` · Batch ${escapeHtml(row.batch)}` : ''} ·
                        Sisa: ${formatNumber(row.remaining)} ${escapeHtml(row.uom_fisik)} (${formatQtySap(row.remaining_sap)} ${escapeHtml(row.uom_sap)})
                    </span>
                </div>
                <button type="button" class="btn-delete btn-sm btn-danger" data-index="${index}" data-icon="trash">Hapus</button>
            </div>
            <div class="retur-row-fields">
                <div class="field">
                    <label for="retur-qty-${index}">Qty Retur Utuh</label>
                    <div class="input-group">
                        <input type="number" id="retur-qty-${index}" class="retur-qty${showBinErrors && qtyHasError(row) ? ' is-invalid' : ''}"
                               data-index="${index}" min="0" max="${row.remaining}" step="any"
                               value="${escapeHtml(row.qty_text)}">
                        <span class="unit">${escapeHtml(row.uom_fisik)}</span>
                    </div>
                    <small class="hint" id="retur-sap-${index}">${escapeHtml(qtyHintText(row))}</small>
                </div>
                <div class="field wide">
                    <label for="retur-partial-${index}">${escapeHtml(row.uom_fisik)} Tidak Utuh</label>
                    <div class="input-group">
                        <input type="number" id="retur-partial-${index}" class="retur-partial-input"
                               data-index="${index}" min="0" step="any" placeholder="berat (${escapeHtml(row.uom_sap)})">
                        <span class="unit">${escapeHtml(row.uom_sap)}</span>
                        <button type="button" class="btn-add-partial btn-soft" data-index="${index}" data-icon="plus">Tambah</button>
                    </div>
                    <small class="hint" id="retur-partial-hint-${index}">${escapeHtml(partialHintText(row))}</small>
                    <ol class="partial-list" id="retur-partial-list-${index}">${partialListHtml(row, index)}</ol>
                </div>
                <div class="field">
                    <label for="retur-bin-${index}">Bin</label>
                    <div class="input-group">
                        <input type="text" id="retur-bin-${index}"
                               class="retur-bin${showBinErrors && row.palletEmpty && !row.bin ? ' is-invalid' : ''}"
                               data-index="${index}" list="bin-options" value="${escapeHtml(row.bin)}"
                               ${row.palletEmpty ? '' : 'disabled'}
                               placeholder="${row.palletEmpty ? 'wajib diisi' : ''}">
                        ${binButtonsHtml(`retur-bin-${index}`)}
                    </div>
                    <small class="hint">${row.palletEmpty ? 'Pallet sudah kosong: isi bin tujuan.' : 'Pallet masih berisi: bin tetap.'}</small>
                </div>
            </div>
        </div>
    `).join('');
}

// Perbarui bagian unit tidak utuh & status error qty satu baris tanpa menggambar ulang seluruh list.
function syncRowPartialAndQty(index){
    const row = cart[index];
    if (!row) return;

    const hintEl = q(`#retur-partial-hint-${index}`);
    const listEl = q(`#retur-partial-list-${index}`);
    const sapEl = q(`#retur-sap-${index}`);
    const qtyEl = q(`#retur-qty-${index}`);

    if (hintEl) hintEl.textContent = partialHintText(row);
    if (listEl) listEl.innerHTML = partialListHtml(row, index);
    if (sapEl) sapEl.textContent = qtyHintText(row);
    if (qtyEl) qtyEl.classList.toggle('is-invalid', qtyHasError(row));
}

function addPartialForRow(index){
    const row = cart[index];
    const input = q(`#retur-partial-${index}`);
    if (!row || !input) return;

    const weight = round(parseFloat(input.value), QTY_SAP_DECIMALS);
    if (!(weight > 0)) {
        toast(`Isi berat ${row.uom_fisik} tidak utuh (${row.uom_sap})`, 'warning');
        input.focus();
        return;
    }
    if (weight >= row.conversion_factor) {
        toast(`${row.uom_fisik} tidak utuh harus kurang dari 1 ${row.uom_fisik} (${formatQtySap(row.conversion_factor)} ${row.uom_sap}).`, 'warning');
        input.focus();
        return;
    }

    row.partials.push(weight);
    input.value = '';
    input.focus();
    syncRowPartialAndQty(index);
}

function handleCartInput(e){
    const qtyInput = e.target.closest('.retur-qty');
    if (qtyInput) {
        const index = Number(qtyInput.dataset.index);
        const row = cart[index];
        if (!row) return;

        row.qty_text = qtyInput.value.trim();
        q(`#retur-sap-${index}`).textContent = qtyHintText(row);
        qtyInput.classList.toggle('is-invalid', qtyHasError(row));
        return;
    }

    const binInput = e.target.closest('.retur-bin');
    if (binInput) {
        const row = cart[Number(binInput.dataset.index)];
        if (!row) return;

        row.bin = binInput.value.trim().toUpperCase();
        binInput.classList.toggle('is-invalid', showBinErrors && row.palletEmpty && !row.bin);
    }
}

function handleCartChange(e){
    const binInput = e.target.closest('.retur-bin');
    if (!binInput) return;

    const row = cart[Number(binInput.dataset.index)];
    if (row) binInput.value = row.bin;
}

function handleCartKeydown(e){
    if (e.key === 'Enter' && e.target.classList.contains('retur-partial-input')) {
        e.preventDefault();
        addPartialForRow(Number(e.target.dataset.index));
    }
}

function handleCartClick(e){
    const addPartialBtn = e.target.closest('.btn-add-partial');
    if (addPartialBtn) {
        addPartialForRow(Number(addPartialBtn.dataset.index));
        return;
    }

    const delPartialBtn = e.target.closest('.btn-del-partial');
    if (delPartialBtn) {
        const index = Number(delPartialBtn.dataset.index);
        const pIndex = Number(delPartialBtn.dataset.partial);
        cart[index]?.partials.splice(pIndex, 1);
        syncRowPartialAndQty(index);
        return;
    }

    const deleteBtn = e.target.closest('.btn-delete');
    if (deleteBtn) {
        cart.splice(Number(deleteBtn.dataset.index), 1);
        renderCart();
        renderLines(); // pallet kembali bisa dicentang di tabel atas
    }
}

async function handleSubmit(){
    if (!refCode || cart.length === 0) {
        toast('Belum ada pallet yang di-Add ke Daftar Retur', 'warning');
        return;
    }

    showBinErrors = true;
    const invalidIndex = cart.findIndex(row => rowProblem(row) !== null);
    if (invalidIndex >= 0) {
        const row = cart[invalidIndex];
        renderCart();
        toast(`Baris ${invalidIndex + 1} (pallet ${row.pallet_number}): ${rowProblem(row)}`, 'warning');
        const focusEl = q(`#retur-list`) || q(`#cart-list .is-invalid`);
        (q(`#cart-list .retur-row[data-index="${invalidIndex}"] .is-invalid`) || q(`#retur-qty-${invalidIndex}`))?.focus();
        return;
    }

    const items = [];
    for (const row of cart) {
        const qty = row.qty_text.trim() === '' ? 0 : parseFloat(row.qty_text);
        const base = {
            item_code:     row.item_code,
            exp_date:      row.exp_date,
            pallet_number: row.pallet_number,
            bin:           row.bin,
        };
        if (qty > 0) {
            items.push({ ...base, qty_actual: qty, input_unit: 'fisik' });
        }
        for (const weight of row.partials) {
            items.push({ ...base, qty_actual: 1, qty_sap: weight, input_unit: 'sap' });
        }
    }

    const button = q('#btn-submit');
    button.disabled = true;

    const payload = {
        reference_code: refCode,
        remark: q('#remark').value.trim(),
        items,
    };

    try {
        const res = await apiFetch(API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const result = await res.json();

        if (result.success) {
            // Pesan server menyebut nomor pallet sisa (unit tidak utuh), untuk label pallet fisiknya.
            toast(result.message || 'Retur berhasil disimpan: ' + result.transaction_code, 'success');
            cart = [];
            showBinErrors = false;
            q('#remark').value = '';
            renderCart();
            loadReference(refCode); // muat ulang supaya "Sudah Diretur" & posisi pallet terbaru
        } else {
            toast('Gagal: ' + result.error, 'error');
        }
    } catch (err) {
        toast('Tidak bisa menghubungi server: ' + err.message, 'error');
    } finally {
        button.disabled = false;
    }
}
