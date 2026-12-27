import { apiFetch } from "./auth.js";

// Fungsi-fungsi kecil yang dipakai banyak halaman.

export function setContent(html){
    const content = document.getElementById('content-area');
    content.innerHTML = html;
}

export function q(selector){
    return document.querySelector(selector);
}

export function qAll(selector){
    return document.querySelectorAll(selector);
}

// Wajib dipakai setiap kali menaruh data (dari user atau database) ke dalam innerHTML.
// Tanpa ini, remark berisi "<b>" akan dirender sebagai HTML, bukan teks.
export function escapeHtml(value){
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
}
// Baris pengganti untuk tabel yang belum ada isinya (mis. daftar pallet sebelum Add),
// supaya operator tahu harus berbuat apa. colspan = jumlah kolom tabel.
export function emptyRowHtml(colspan, text){
    return `<tr class="empty-row"><td colspan="${colspan}">${escapeHtml(text)}</td></tr>`;
}

// Debounce: tunda pemanggilan fn sampai tidak ada panggilan baru selama `delay` ms.
// Dipakai untuk filter yang jalan saat diketik: mengetik "SODIUM" cukup 1 request, bukan 6.
export function debounce(fn, delay = 300){
    let timer = null;

    return (...args) => {
        clearTimeout(timer);                            // batalkan jadwal sebelumnya
        timer = setTimeout(() => fn(...args), delay);   // jadwalkan ulang dari awal
    };
}

// Angka dari database ("1000.000") -> "1.000" (format Indonesia, maks 4 desimal).
export function formatNumber(value){
    const n = parseFloat(value);
    return Number.isFinite(n) ? n.toLocaleString('id-ID', { maximumFractionDigits: 4 }) : '';
}

// Jumlah desimal qty SAP, sama dengan QTY_SAP_DECIMALS di config/helper.php.
export const QTY_SAP_DECIMALS = 4;

// Qty SAP tampil tanpa nol di belakang koma: "5325.0000" -> "5.325", "35.5000" -> "35,5". Angkanya
// tidak dibulatkan (tetap sampai 4 desimal kalau ada). Pasangan formatQtySap() di helper.php.
export function formatQtySap(value){
    return formatNumber(value);
}

// Qty SAP kalau `qty` unit diambil dari satu pallet, hanya untuk tampilan. Sama dengan aturan
// saveOutboundRow() di library/outbound.php: seluruh isi = sisa qty SAP persis, sebagian = qty x faktor.
export function sapOfPallet(qty, stockQty, stockSap, factor){
    return Math.abs(qty - Number(stockQty)) < 0.0005 ? Number(stockSap) : qty * Number(factor);
}

// Total qty per UoM, mis. "150 ROLL, 20 BAG". Satu daftar bisa berisi beberapa item dengan
// UoM berbeda, dan ROLL + BAG tidak bisa dijumlah, jadi dikelompokkan per UoM (urut sesuai
// pertama kali muncul). Isi qty yang bukan angka (mis. sedang dikosongkan) dihitung 0.
export function sumByUnit(rows, qtyKey, unitKey, format){
    const totals = new Map(); // UoM -> total

    for (const row of rows) {
        const qty = parseFloat(row[qtyKey]);
        totals.set(row[unitKey], (totals.get(row[unitKey]) ?? 0) + (Number.isFinite(qty) ? qty : 0));
    }

    return [...totals].map(([unit, total]) => `${format(total)} ${unit}`).join(', ');
}

// Satu pallet yang masih ada stoknya (item + exp + nomor pallet), atau null kalau sudah
// habis / tidak ada. Dipakai halaman yang dibuka dari popup Stock Overview,
// mis. #outbound?item=400010303&exp=2027-01-31&pallet=2.
export async function fetchPallet(itemCode, expDate, palletNumber){
    const res = await apiFetch(`controller/StockController.php?item_code=${encodeURIComponent(itemCode)}`);
    const data = await res.json();

    if (!res.ok) throw new Error(data.error || data.message || `HTTP ${res.status}`);

    return data.find(p => p.exp_date === expDate && Number(p.pallet_number) === Number(palletNumber)) ?? null;
}
// Isi input dari kode (hasil scan kamera, popup Pilih Bin) lalu kirim event 'input', supaya
// listener halaman jalan seperti saat operator mengetik (mis. Bin to Bin langsung mencari
// pallet di bin itu). bubbles: true = listener di elemen induk (filter Stock Overview) ikut menangkap.
export function setInputValue(input, value){
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

// Tujuan outbound [nilai di database, teks], dipakai Outbound dan Picking List.
// SAMA dengan OUTBOUND_DESTINATIONS di library/outbound.php (ubah keduanya).
export const OUTBOUND_DESTINATIONS = [
    ['FERMENTASI', 'Fermentasi'],
    ['DRYING', 'Drying'],
    ['PACKAGING', 'Packaging'],
    ['PROPAGATION', 'Propagation'],
    ['QUALITY', 'Quality'],
    ['OTHER', 'Other'],
];

export function destinationOptionsHtml(){
    return '<option value="">-- pilih --</option>'
        + OUTBOUND_DESTINATIONS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
}

// 'FERMENTASI' -> 'Fermentasi'. Nilai yang tidak dikenal ditampilkan apa adanya.
export function destinationLabel(value){
    return OUTBOUND_DESTINATIONS.find(([v]) => v === value)?.[1] ?? value;
}

// Saran bin yang muncul di semua input bin (lewat <datalist>).
// Ubah di SATU tempat ini kalau penulisan bin floor di lapangan berbeda.
export const BIN_SUGGESTIONS = ['FLOOR 40 TIMUR BC', 'FLOOR 40 TIMUR D', 'FLOOR 40 BARAT', 'FLOOR 40 SELATAN', 'FLOOR 40 STAGING', 'FLOOR 40 LOADING', 'FLOOR 50 FK', 'FLOOR 50 LOADING', 'STICKER', 'STAGE'];

// <datalist> berisi BIN_SUGGESTIONS. Pasangkan dengan <input list="bin-options">.
// Datalist hanya memberi saran: operator tetap bisa mengetik bin rak seperti A-01-B-02.
export function binDatalistHtml(){
    return `<datalist id="bin-options">${BIN_SUGGESTIONS.map(b => `<option value="${escapeHtml(b)}">`).join('')}</datalist>`;
}

// Download file (mis. Excel) dari controller TANPA meninggalkan halaman SPA.
// fetch -> Blob (data biner di memori browser) -> link sementara -> klik otomatis.
// Kalau server membalas JSON, berarti terjadi error: pesannya dilempar sebagai Error.
export async function downloadFile(url, fallbackName = 'export.xlsx'){
    const res = await apiFetch(url);
    const type = res.headers.get('Content-Type') || '';

    if (!res.ok || type.includes('application/json')) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
    }

    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/);

    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = match ? match[1] : fallbackName;
    document.body.appendChild(link);
    link.click();
    link.remove();

    // Lepaskan memori Blob sedikit setelah download dimulai.
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}