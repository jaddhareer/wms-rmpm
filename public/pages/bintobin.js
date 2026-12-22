import { setContent, q, escapeHtml, binDatalistHtml, fetchPallet, emptyRowHtml, formatNumber, sumByUnit } from "../utilities/tools.js";
import { apiFetch } from "../utilities/auth.js";
import { toast } from "../utilities/toast.js";
import { openPalletChecklist } from "../utilities/palletChecklist.js";
import { materialAutocomplete, ITEM_CODE_PATTERN } from "../utilities/materialAutocomplete.js";
import { replaceParams } from "../utilities/router.js";
import { scanButtonHtml } from "../utilities/scanner.js";
import { binButtonsHtml } from "../utilities/binPicker.js";

// Alur: scan Source Bin (isi satu bin) atau Item Code (pallet item itu di semua bin) -> popup
// checklist -> pallet yang dicentang masuk tabel "Pallet Dipindah" -> isi Target Bin (global
// untuk semua baris, atau isi Target Bin per baris di tabel) -> Move.
// Satu Move = satu dokumen MUTASI untuk semua baris (BinToBin.php). Per baris:
//   qty = isi pallet  -> Pindah utuh (pallet ikut pindah bin), atau Gabung
//   qty lebih kecil   -> bagian itu Gabung ke pallet item & exp sama di Target Bin, atau Pallet baru

// Pallet yang akan dipindah (baris StockController) + isian per baris:
//   available = isi pallet saat dipilih, qty = yang dipindah, target_bin = '' | kode bin baris,
//   target = '' | nomor pallet | NEW_PALLET,
//   targetChosen = true kalau Pallet Tujuan dipilih sendiri oleh operator (lihat targetOptions)
let list = [];

// true setelah Move ditolak karena ada baris yang target bin efektifnya kosong (seperti di Inbound.js).
let showBinErrors = false;

// Cache pallet berisi per target bin: Map<bin, array of pallets>.
// Memungkinkan tiap baris memiliki Target Bin berbeda tanpa saling menimpa.
const targetBinCache = new Map();
const targetBinRequests = new Map();
const targetTimers = new Map();
let sourceRequestId = 0;

// Nilai pilihan Pallet Tujuan "Pallet baru" (sama dengan yang dibaca BinToBin.php):
// sebagian isi pallet asal jadi pallet baru di target bin.
const NEW_PALLET = 'new';

// Masih ada pallet di daftar yang belum di-Move? (lihat hasUnsubmitted di Inbound.js)
export function hasUnsubmitted(){
    return list.length > 0;
}

// params dari router. Dibuka dari popup Stock Overview -> { item, exp, pallet }:
// pallet itu langsung masuk daftar, operator tinggal mengisi Target Bin.
export function bintobin(params = {}){
    showBinErrors = false;
    targetBinCache.clear();
    targetBinRequests.clear();
    targetTimers.forEach(timer => clearTimeout(timer));
    targetTimers.clear();

    setContent(`
        <div class="page-header"><h2>Bin to Bin</h2></div>

        <section class="card">
            <div class="form-grid">
                <div class="field">
                    <label for="source-bin">Source Bin</label>
                    <div class="input-group">
                        <input type="text" id="source-bin" placeholder="A-01-A-01">
                        ${binButtonsHtml('source-bin')}
                    </div>
                </div>
                <div class="field">
                    <label for="item-code">Item Code</label>
                    <div class="input-group">
                        <input type="text" id="item-code">
                        ${scanButtonHtml('item-code', 'item')}
                    </div>
                </div>
                <div class="field">
                    <label for="target-bin">Target Bin (Semua Baris)</label>
                    <div class="input-group">
                        <input type="text" id="target-bin" list="bin-options" placeholder="opsional jika diisi per baris">
                        ${binButtonsHtml('target-bin')}
                    </div>${binDatalistHtml()}
                </div>
            </div>
            <p class="hint mt">Scan Source Bin (isi satu bin rak) atau Item Code (pallet item itu di semua bin, termasuk floor), lalu centang pallet yang dipindah. Isi Target Bin di atas untuk semua baris, atau isi langsung per baris di tabel.</p>
        </section>

        <section class="card">
            <h3 class="card-title">
                Pallet Dipindah <span class="badge" id="list-count">0</span>
                <span class="card-summary" id="list-total"></span>
            </h3>
            <p class="table-info">Qty dikurangi = pindah sebagian: bagian itu jadi Pallet baru di Target Bin, atau Gabung ke pallet item & exp yang sama di sana. Sisanya tetap di pallet asal.</p>
            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>Item Code</th><th>Description</th><th>Exp Date</th><th class="num">Pallet</th><th>Batch</th><th>Source Bin</th>
                            <th class="num">Isi Pallet</th><th class="num">Qty</th><th>UoM</th><th>Target Bin</th><th>Pallet Tujuan</th><th>Remark</th><th></th>
                        </tr>
                    </thead>
                    <tbody id="list-body"></tbody>
                </table>
            </div>
            <div class="form-actions">
                <button type="button" id="btn-move" class="btn-primary" data-icon="swap">Move</button>
            </div>
        </section>
    `);

    // Source bin: dicari otomatis begitu panjangnya 9 karakter (hasil scan QR rak).
    // Pallet di floor tidak punya QR bin -> operator cukup scan item code.
    q('#source-bin').addEventListener('input', () => {
        const bin = q('#source-bin').value.trim();
        if (bin.length === 9) loadPallets('bin', bin);
    });
    q('#item-code').addEventListener('input', () => {
        // Hanya item code 9 digit angka. Deskripsi 9 huruf (mis. "quadriple") tidak
        // boleh ikut mencari stok; deskripsi dipilih lewat saran autocomplete.
        const itemCode = q('#item-code').value.trim();
        if (ITEM_CODE_PATTERN.test(itemCode)) loadPallets('item', itemCode);
    });
    // Ketik deskripsi -> pilih saran -> sama seperti scan item code.
    // Hanya material yang masih ada stoknya yang disarankan.
    materialAutocomplete(q('#item-code'), {
        inStockOnly: true,
        onSelect: (material) => loadPallets('item', material.item_code),
    });

    // Target Bin global berubah: baris yang kolom bin-nya kosong mengikuti target global ini.
    q('#target-bin').addEventListener('input', () => {
        const bin = targetBin();
        syncRowBinInputs();
        renderAllTargets();
        scheduleLoadTargetBin(bin);
    });
    q('#target-bin').addEventListener('change', () => {
        q('#target-bin').value = targetBin();
    });

    // Event delegation di tbody: baris digambar ulang setiap renderList().
    q('#list-body').addEventListener('input', handleRowInput);
    q('#list-body').addEventListener('change', handleRowChange);
    q('#list-body').addEventListener('click', handleDeleteRow);
    q('#btn-move').addEventListener('click', handleMove);

    renderList();

    if (params.item && params.exp && params.pallet) {
        preselectPallet(params);
    }
}

// Dibuka dari popup Stock Overview: pallet itu masuk daftar dengan stok terbarunya.
async function preselectPallet({ item, exp, pallet }){
    // Parameter ini perintah sekali pakai, bukan isi halaman. URL dibersihkan supaya
    // refresh / back-forward tidak menambah pallet yang sama lagi.
    replaceParams('bintobin');

    let found;
    try {
        found = await fetchPallet(item, exp, pallet);
    } catch (err) {
        toast('Gagal memuat pallet: ' + err.message, 'error');
        return;
    }

    if (!q('#list-body')) return; // sudah pindah halaman

    if (!found) {
        toast(`Pallet ${pallet} (${item}, exp ${exp}) sudah tidak ada stoknya`, 'warning');
        return;
    }
    if (list.some(row => samePallet(row, found))) {
        toast(`Pallet ${pallet} sudah ada di daftar`, 'warning');
        return;
    }

    addPallets([found]);
}

// Identitas pallet = item_code + exp_date + pallet_number.
// Number() karena dari PHP angka bisa datang sebagai string ("3" vs 3).
function samePallet(a, b){
    return a.item_code === b.item_code
        && a.exp_date === b.exp_date
        && Number(a.pallet_number) === Number(b.pallet_number);
}

// kind = 'bin' (isi satu source bin) atau 'item' (pallet item itu di semua bin).
async function loadPallets(kind, value){
    const myRequest = ++sourceRequestId;
    const param = kind === 'bin' ? 'source_bin' : 'item_code';
    const label = kind === 'bin' ? `bin ${value.toUpperCase()}` : `item ${value}`;

    let data;
    try {
        const res = await apiFetch(`controller/StockController.php?${param}=${encodeURIComponent(value)}`);
        data = await res.json();
        if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);
    } catch (err) {
        if (myRequest === sourceRequestId) toast('Gagal memuat pallet: ' + err.message, 'error');
        return;
    }

    // Abaikan jawaban basi (scan berikutnya sudah jalan / sudah pindah halaman).
    if (myRequest !== sourceRequestId || !q('#list-body')) return;

    if (!Array.isArray(data) || data.length === 0) {
        toast(`Tidak ada stok tersisa untuk ${label}`, 'warning');
        return;
    }

    // Pallet yang sudah ada di daftar tidak ditawarkan lagi.
    const pallets = data.filter(pallet => !list.some(row => samePallet(row, pallet)));
    if (pallets.length === 0) {
        toast(`Semua pallet ${label} sudah ada di daftar`, 'warning');
        return;
    }

    openPalletChecklist({
        title: kind === 'bin' ? `Isi ${label}` : `Pilih pallet: ${pallets[0].description}`,
        hint: 'Urut dari expired paling dekat (FEFO). Centang pallet yang dipindah; qty yang dipindah sebagian diubah di tabel setelah Add.',
        pallets,
        showItem: kind === 'bin', // isi satu bin bisa beda-beda item
        onAdd: addPallets,
    });
}

// Masukkan pallet-pallet yang dicentang ke daftar, qty awal = semua isi pallet (pindah utuh).
function addPallets(pallets){
    const added = pallets.filter(pallet => !list.some(row => samePallet(row, pallet)));

    for (const pallet of added) {
        const available = parseFloat(pallet.qty_actual);
        list.push({ ...pallet, available, qty: available, target_bin: '', target: '', targetChosen: false });
    }

    toast(`${added.length} pallet ditambahkan ke daftar`, 'success');

    // Remark stok (mis. REJECT dari Stock Overview) hanya diinformasikan, tidak memblokir.
    const remarks = added.filter(p => p.remark).map(p => `pallet ${p.pallet_number} exp ${p.exp_date}: ${p.remark}`);
    if (remarks.length > 0) toast(`Remark ${remarks.join(' · ')}`, 'info');

    // Siap untuk scan berikutnya; Target Bin dulu kalau belum diisi.
    q('#source-bin').value = '';
    q('#item-code').value = '';
    (q('#target-bin').value.trim() ? q('#source-bin') : q('#target-bin')).focus();

    renderList();
    return true;
}

// Isi target bin dimuat per nama bin (di-debounce per bin) untuk calon pallet Gabung.
function scheduleLoadTargetBin(bin){
    if (!bin) return;
    clearTimeout(targetTimers.get(bin));
    targetTimers.set(bin, setTimeout(() => {
        targetTimers.delete(bin);
        loadTargetPallets(bin);
    }, 300));
}

async function loadTargetPallets(bin){
    if (!bin) return;
    const myRequest = (targetBinRequests.get(bin) ?? 0) + 1;
    targetBinRequests.set(bin, myRequest);

    try {
        const response = await apiFetch(`controller/StockController.php?source_bin=${encodeURIComponent(bin)}`);
        const data = await response.json();
        if (targetBinRequests.get(bin) !== myRequest) return;
        targetBinCache.set(bin, Array.isArray(data) ? data : []);
    } catch (err) {
        if (targetBinRequests.get(bin) !== myRequest) return;
        targetBinCache.set(bin, []);
        toast(`Gagal memuat isi target bin ${bin}: ` + err.message, 'error');
    }
    renderAllTargets();
}

function targetBin(){
    return q('#target-bin')?.value.trim().toUpperCase() ?? '';
}

// Target bin efektif satu baris: pakai input baris jika diisi, kalau kosong ikut Target Bin global.
function effectiveTargetBin(row){
    return (row.target_bin || targetBin()).trim().toUpperCase();
}

// Qty lebih kecil dari isi pallet = pindah sebagian: bagian itu digabung ke pallet tujuan,
// atau jadi pallet baru di target bin.
function isPartial(row){
    return Number.isFinite(row.qty) && row.qty < row.available - 0.0005;
}

// Source dan Target Bin sama (mis. dua pallet di FLOOR 40): pindah / pecah tidak mengubah
// apa pun, yang berlaku hanya gabung ke pallet lain di bin itu.
function isSameBin(row){
    const target = effectiveTargetBin(row);
    return target !== '' && String(row.bin).trim().toUpperCase() === target;
}

// Calon pallet tujuan: pallet item + exp yang sama di target bin baris ini, selain pallet asal.
// Pallet yang ada di daftar ini tidak ikut (ia sendiri sedang dipindah, urutannya jadi membingungkan).
function targetCandidates(row){
    const bin = effectiveTargetBin(row);
    if (!bin) return [];

    const binPallets = targetBinCache.get(bin) ?? [];
    return binPallets.filter(p =>
        p.item_code === row.item_code && p.exp_date === row.exp_date
        && Number(p.pallet_number) !== Number(row.pallet_number)
        && !list.some(other => samePallet(other, p)));
}

// Alasan pallet tidak boleh digabung (cek yang sama ada di BinToBin.php). '' = boleh.
function mismatchReason(row, pallet){
    const supplierOf = p => (p.supplier ?? '').trim().toLowerCase();
    if (supplierOf(pallet) !== supplierOf(row)) return 'beda supplier';
    if (Math.abs(Number(pallet.conversion_factor) - Number(row.conversion_factor)) > 0.00005) return 'beda faktor konversi';
    return '';
}

// Pilihan Pallet Tujuan satu baris. Sekaligus menyesuaikan row.target: pilihan operator
// dipertahankan selama masih boleh. Selain itu default dihitung ulang setiap kali (qty, Target
// Bin, atau isi target bin berubah): qty sebagian (atau bin yang sama) -> gabung ke pallet
// pertama yang boleh (kalau tidak ada: pallet baru), qty utuh -> pindah utuh (perilaku Bin to Bin
// lama, walau di target bin ada pallet yang sama; operator memilih Gabung sendiri).
// Default tidak "dikunci" karena isi target bin dimuat belakangan: tanpa ini, baris qty sebagian
// sempat jadi Pallet baru (calon Gabung belum ada) dan tetap begitu setelah isinya termuat.
function targetOptions(row){
    const partial = isPartial(row);
    const sameBin = isSameBin(row);
    const options = [
        { value: '', label: 'Pindah utuh', disabled: partial || sameBin },
        ...targetCandidates(row).map(p => {
            const reason = mismatchReason(row, p);
            return {
                value: String(p.pallet_number),
                label: `Gabung ke pallet ${p.pallet_number} (isi ${formatNumber(p.qty_actual)} ${p.uom_fisik})` + (reason ? ` - ${reason}` : ''),
                disabled: Boolean(reason),
            };
        }),
        { value: NEW_PALLET, label: 'Pallet baru (pecah)', disabled: sameBin || !partial },
    ];

    const allowed = options.filter(o => !o.disabled).map(o => o.value);
    if (!(row.targetChosen && allowed.includes(row.target))) {
        row.targetChosen = false;
        row.target = (partial || sameBin) ? (allowed[0] ?? '') : '';
    }
    return options;
}

function targetOptionsHtml(row){
    return targetOptions(row).map(o => `
        <option value="${escapeHtml(o.value)}"${o.disabled ? ' disabled' : ''}${o.value === row.target ? ' selected' : ''}>${escapeHtml(o.label)}</option>
    `).join('');
}

// Pesan kalau baris ini belum bisa dipindah, atau null.
function rowProblem(row){
    if (!effectiveTargetBin(row)) return 'target bin wajib diisi (di atas atau di baris ini)';
    if (!(row.qty > 0)) return 'quantity harus lebih dari 0';
    if (row.qty > row.available + 0.0005) return `quantity melebihi isi pallet (${formatNumber(row.available)} ${row.uom_fisik})`;
    if (isSameBin(row) && !row.target) return 'source dan target bin sama, dan tidak ada pallet yang bisa digabung';
    if (isPartial(row) && !row.target) return 'pindah sebagian: pilih Pallet Tujuan';
    return null;
}

function renderTotal(){
    q('#list-count').textContent = list.length;
    // textContent: UoM dari database aman tanpa escapeHtml.
    q('#list-total').textContent = list.length === 0 ? '' : `Total: ${sumByUnit(list, 'qty', 'uom_fisik', formatNumber)}`;
}

function renderList(){
    renderTotal();

    if (list.length === 0) {
        q('#list-body').innerHTML = emptyRowHtml(13, 'Belum ada pallet. Scan Source Bin / Item Code, centang pallet, lalu klik Add.');
        return;
    }

    const globalBin = targetBin();
    const binPlaceholder = globalBin ? `ikut ${globalBin}` : 'wajib diisi';

    q('#list-body').innerHTML = list.map((row, index) => `
        <tr>
            <td>${escapeHtml(row.item_code)}</td>
            <td class="wrap">${escapeHtml(row.description)}</td>
            <td>${escapeHtml(row.exp_date)}</td>
            <td class="num">${escapeHtml(row.pallet_number)}</td>
            <td>${escapeHtml(row.batch ?? '')}</td>
            <td>${escapeHtml(row.bin)}</td>
            <td class="num">${formatNumber(row.available)}</td>
            <td class="num">
                <input type="number" class="cell-qty${!(row.qty > 0) || row.qty > row.available + 0.0005 ? ' is-invalid' : ''}"
                       data-index="${index}" min="0" max="${row.available}" step="any"
                       value="${Number.isFinite(row.qty) ? row.qty : ''}"
                       aria-label="Qty pallet ${escapeHtml(row.pallet_number)} exp ${escapeHtml(row.exp_date)}">
            </td>
            <td>${escapeHtml(row.uom_fisik)}</td>
            <td>
                <div class="input-group cell-bin">
                    <input type="text" id="row-bin-${index}"
                           class="cell-row-bin${showBinErrors && !effectiveTargetBin(row) ? ' is-invalid' : ''}"
                           data-index="${index}" list="bin-options" value="${escapeHtml(row.target_bin)}"
                           placeholder="${escapeHtml(binPlaceholder)}"
                           aria-label="Target bin pallet ${escapeHtml(row.pallet_number)} exp ${escapeHtml(row.exp_date)}">
                    ${binButtonsHtml(`row-bin-${index}`)}
                </div>
            </td>
            <td>
                <select class="cell-target" data-index="${index}" aria-label="Pallet tujuan pallet ${escapeHtml(row.pallet_number)}">
                    ${targetOptionsHtml(row)}
                </select>
            </td>
            <td class="wrap">${escapeHtml(row.remark)}</td>
            <td><button type="button" class="btn-delete btn-sm btn-danger" data-index="${index}" data-icon="trash">Hapus</button></td>
        </tr>
    `).join('');
}

// Perbarui placeholder & tanda invalid input bin tiap baris saat Target Bin global berubah,
// tanpa menggambar ulang tabel.
function syncRowBinInputs(){
    if (!q('#list-body')) return;
    const globalBin = targetBin();
    const placeholder = globalBin ? `ikut ${globalBin}` : 'wajib diisi';

    list.forEach((row, index) => {
        const input = q(`#row-bin-${index}`);
        if (!input) return;
        input.placeholder = placeholder;
        input.classList.toggle('is-invalid', showBinErrors && !effectiveTargetBin(row));
    });
}

// Gambar ulang pilihan Pallet Tujuan satu baris / semua baris (qty, Target Bin global,
// atau Target Bin baris berubah). Hanya <select>-nya, supaya isian yang sedang diketik tidak kehilangan fokus.
function renderTarget(index){
    const select = q(`#list-body .cell-target[data-index="${index}"]`);
    if (select) select.innerHTML = targetOptionsHtml(list[index]);
}

function renderAllTargets(){
    if (!q('#list-body')) return; // sudah pindah halaman (jawaban fetch datang terlambat)
    list.forEach((_, index) => renderTarget(index));
}

// Input di dalam tabel: qty atau Target Bin per baris.
function handleRowInput(e){
    const qtyInput = e.target.closest('.cell-qty');
    if (qtyInput) {
        const index = Number(qtyInput.dataset.index);
        const row = list[index];
        if (!row) return;

        row.qty = parseFloat(qtyInput.value); // NaN kalau dikosongkan
        qtyInput.classList.toggle('is-invalid', !(row.qty > 0) || row.qty > row.available + 0.0005);
        renderTarget(index);
        renderTotal();
        return;
    }

    const binInput = e.target.closest('.cell-row-bin');
    if (binInput) {
        const index = Number(binInput.dataset.index);
        const row = list[index];
        if (!row) return;

        row.target_bin = binInput.value.trim().toUpperCase();
        binInput.classList.toggle('is-invalid', showBinErrors && !effectiveTargetBin(row));
        renderTarget(index);
        scheduleLoadTargetBin(effectiveTargetBin(row));
    }
}

// Perubahan selesai di tabel: Pallet Tujuan dipilih atau input bin per baris kehilangan fokus.
function handleRowChange(e){
    const select = e.target.closest('.cell-target');
    if (select) {
        const row = list[Number(select.dataset.index)];
        if (row) {
            row.target = select.value;
            row.targetChosen = true;
        }
        return;
    }

    const binInput = e.target.closest('.cell-row-bin');
    if (binInput) {
        const row = list[Number(binInput.dataset.index)];
        if (row) binInput.value = row.target_bin;
    }
}

function handleDeleteRow(e){
    const button = e.target.closest('.btn-delete');
    if (!button) return;

    list.splice(Number(button.dataset.index), 1);
    renderList(); // calon Gabung baris lain bisa berubah (pallet yang dihapus boleh jadi tujuan lagi)
}

async function handleMove(){
    const globalBin = targetBin();

    if (list.length === 0) {
        toast('Belum ada pallet yang dipilih', 'warning');
        return;
    }

    // Pastikan setiap baris punya target bin (dari input baris sendiri atau dari Target Bin global).
    const emptyBins = list.filter(row => !effectiveTargetBin(row)).length;
    if (emptyBins > 0) {
        showBinErrors = true;
        syncRowBinInputs();
        toast(`${emptyBins} pallet belum diisi target bin-nya (isi Target Bin di atas atau per baris)`, 'warning');
        q('#list-body .cell-row-bin.is-invalid')?.focus();
        return;
    }

    // Pilihan Pallet Tujuan disesuaikan dulu dengan target bin & qty terakhir, lalu dicek.
    renderAllTargets();
    const invalid = list.findIndex(row => rowProblem(row) !== null);
    if (invalid >= 0) {
        const row = list[invalid];
        toast(`Baris ${invalid + 1} (pallet ${row.pallet_number}): ${rowProblem(row)}`, 'warning');
        q(`#list-body .cell-qty[data-index="${invalid}"]`)?.focus();
        return;
    }

    // Target bin per baris dikirim (fallback ke global jika kosong). Qty SAP dihitung server.
    const body = {
        target_bin: globalBin,
        items: list.map(row => ({
            source_bin:    row.bin,
            target_bin:    effectiveTargetBin(row),
            item_code:     row.item_code,
            exp_date:      row.exp_date,
            pallet_number: Number(row.pallet_number),
            qty_actual:    row.qty,
            target_pallet: row.target === NEW_PALLET ? NEW_PALLET : (row.target ? Number(row.target) : null),
        })),
    };

    const button = q('#btn-move');
    button.disabled = true;

    try {
        const res = await apiFetch('controller/BinToBin.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const result = await res.json();

        if (result.success) {
            toast(result.message, 'success');
            list = [];
            showBinErrors = false;
            q('#target-bin').value = '';
            targetBinCache.clear();
            targetBinRequests.clear();
            targetTimers.forEach(timer => clearTimeout(timer));
            targetTimers.clear();
            renderList();
            q('#source-bin').focus();
        } else {
            // Daftar tidak dikosongkan, supaya operator cukup membetulkan yang salah.
            toast('Gagal: ' + result.error, 'error');
        }
    } catch (err) {
        toast('Tidak bisa menghubungi server: ' + err.message, 'error');
    } finally {
        button.disabled = false;
    }
}
