import { apiFetch, canOpen } from "./auth.js";

// Angka di menu "Picking List" = jumlah daftar yang belum selesai.
// Dimuat ulang setiap pindah menu (main.js) dan setelah daftar dibuat / di-Submit / ditutup
// (pickinglist.js). Sengaja tidak memakai timer: request berkala akan membuat sesi login
// tidak pernah habis walau HP ditinggal.

let count = 0;

// Tulis angka terakhir ke menu. Dipanggil juga setiap menu digambar ulang (renderMenu).
export function renderPickingCount(){
    const badge = document.getElementById('nav-picking-count');
    if (!badge) return;
    badge.textContent = count;
    badge.hidden = count === 0;
}

export async function refreshPickingCount(){
    if (!canOpen('pickinglist')) return;
    try {
        const res = await apiFetch('controller/PickingListController.php?action=count');
        const data = await res.json();
        if (data.success) count = data.count;
    } catch { /* offline: angka lama tetap tampil */ }
    renderPickingCount();
}
