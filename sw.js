// Service worker: skrip kecil yang tetap bisa dijalankan browser walau web-nya ditutup.
// Tugasnya HANYA notifikasi. Tidak menyimpan cache dan tidak menyentuh request apa pun,
// jadi cara pembaruan aplikasi (lihat .htaccess dan auth.js) tidak berubah.
//
// Harus di folder utama, bukan di public/: service worker hanya berlaku untuk foldernya sendiri ke bawah.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Pesan dari server (library/notification.php): { title, body, tag, page, params }.
// page + params = halaman yang dibuka saat diklik, mis. 'transactions' + { code }.
self.addEventListener('push', (e) => {
    const data = e.data?.json() ?? {};
    e.waitUntil(self.registration.showNotification(data.title ?? 'WMS RMPM', {
        body: data.body ?? '',
        icon: 'public/icon.jpg',
        tag: data.tag,           // satu dokumen = satu notifikasi
        data: { page: data.page ?? null, params: data.params ?? {} },
    }));
});

// Klik notifikasi: pakai tab aplikasi yang sudah terbuka (daftar yang belum di-Submit tidak hilang),
// kalau tidak ada buka tab baru.
self.addEventListener('notificationclick', (e) => {
    e.notification.close();
    e.waitUntil(openApp(e.notification.data ?? {}));
});

async function openApp({ page, params }){
    const root = new URL('./', self.registration.scope);
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

    // Halaman cetak juga satu alamat dengan aplikasi, tapi bukan aplikasinya.
    const app = tabs.find(tab => [root.pathname, root.pathname + 'index.html'].includes(new URL(tab.url).pathname));

    if (app) {
        if (page) app.postMessage({ type: 'open-page', page, params });
        return app.focus();
    }
    const hash = page ? `#${page}?` + new URLSearchParams(params) : '';
    return self.clients.openWindow(root.href + hash);
}
