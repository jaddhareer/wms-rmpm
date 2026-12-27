// Memastikan CSS yang dipakai bukan versi lama dari cache.
//
// Saat browser memulihkan tab (dibuka lagi setelah browser ditutup, atau tombol Back), index.html
// dan CSS diambil dari cache TANPA bertanya ke server, walaupun .htaccess mengirim "no-cache".
// File JS dimuat lewat import() dan tetap bertanya, jadi JS baru bisa berjalan dengan CSS lama
// dan tampilannya berantakan. Cek X-App-Version di auth.js tidak menangkapnya, karena versi
// pertama yang dilihat halaman itu sudah versi baru.
//
// Tandanya: transferSize = 0 (tidak ada data dari server; jawaban 304 pun nilainya > 0).
// Kalau begitu, file CSS yang sama dimuat ulang dengan alamat unik supaya cache dilewati.
export function refreshStaleCss(){
    document.querySelectorAll('link[rel="stylesheet"]').forEach(link => {
        const entry = performance.getEntriesByName(link.href, 'resource')[0];
        if (!entry || entry.transferSize !== 0) return;

        const url = new URL(link.href);
        url.searchParams.set('t', Date.now());
        const fresh = link.cloneNode();
        fresh.href = url.href;
        // Yang lama dilepas setelah yang baru siap, supaya halaman tidak sempat tampil tanpa CSS.
        fresh.addEventListener('load', () => link.remove());
        fresh.addEventListener('error', () => fresh.remove()); // server mati: tetap pakai yang lama
        link.after(fresh); // urutan CSS tetap: icons.css dulu, baru style.css
    });
}
