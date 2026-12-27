import { apiFetch, canDo } from "./auth.js";
import { toast } from "./toast.js";

// Notifikasi transaksi & picking list baru (Web Push) untuk perangkat ini. Dinyalakan per perangkat lewat tombol di
// menu samping, hanya untuk role dengan aksi 'notify-transaction'.
// Yang menampilkan notifikasi dan menangani kliknya = sw.js.

const API = 'controller/PushController.php';

let enabled = false; // perangkat ini terdaftar
let busy = false;

const isSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function postAction(action, body){
    const res = await apiFetch(`${API}?action=${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

async function currentSubscription(){
    const registration = await navigator.serviceWorker.getRegistration();
    return await registration?.pushManager.getSubscription() ?? null;
}

// Kunci server: teks base64url -> byte, bentuk yang diminta browser.
function keyBytes(text){
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
    return Uint8Array.from(binary, char => char.charCodeAt(0));
}

const sameKey = (subscription, key) => {
    const old = new Uint8Array(subscription.options.applicationServerKey ?? []);
    return old.length === key.length && old.every((byte, i) => byte === key[i]);
};

// Daftarkan perangkat ini ke server. test = minta server mengirim notifikasi percobaan.
async function register(test){
    const res = await apiFetch(`${API}?action=key`);
    const data = await res.json();
    if (!data.success) throw new Error(data.error);
    const key = keyBytes(data.key);

    await navigator.serviceWorker.register('sw.js');
    const registration = await navigator.serviceWorker.ready;

    let subscription = await registration.pushManager.getSubscription();
    if (subscription && !sameKey(subscription, key)) { // kunci server sudah berganti
        await subscription.unsubscribe();
        subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });

    return postAction('subscribe', { ...subscription.toJSON(), test });
}

// Matikan di perangkat ini. Dipakai tombol, logout, dan saat perangkat dipakai role lain.
// tellServer: false (logout) = cukup di browser. Kalau sesi sudah habis, request ke server akan
// memunculkan popup login di tengah logout. Barisnya terhapus sendiri di pengiriman berikutnya.
export async function disablePush({ tellServer = true } = {}){
    if (!isSupported()) return;
    const subscription = await currentSubscription();
    if (subscription) {
        if (tellServer) await postAction('unsubscribe', { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
    }
    enabled = false;
    renderPushButton();
}

// Dipanggil saat aplikasi dibuka dan saat user berganti: samakan pendaftaran dengan user sekarang.
export async function syncPush(){
    renderPushButton();
    if (!isSupported()) return;
    try {
        const subscription = await currentSubscription();
        if (subscription && !canDo('notify-transaction')) {
            await disablePush();
        } else if (subscription && Notification.permission === 'granted') {
            await register(false);
            enabled = true;
        } else {
            enabled = false;
        }
    } catch { /* offline: dicoba lagi saat aplikasi dibuka berikutnya */ }
    renderPushButton();
}

export function renderPushButton(){
    const button = document.getElementById('btn-push');
    if (!button) return;
    button.hidden = !canDo('notify-transaction');
    button.disabled = busy;
    button.textContent = enabled ? 'Notifikasi: Aktif' : 'Aktifkan Notifikasi';
    button.setAttribute('aria-pressed', String(enabled));
}

// Alasan notifikasi tidak bisa dinyalakan di sini, atau null kalau bisa.
function unavailableReason(){
    if (!window.isSecureContext) return 'Notifikasi hanya bisa di alamat https://';
    const isApple = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!isSupported()) {
        return isApple
            ? 'Di iPhone/iPad: tekan Bagikan > Tambahkan ke Layar Utama, lalu buka aplikasi dari ikon itu'
            : 'Browser ini tidak mendukung notifikasi';
    }
    if (Notification.permission === 'denied') return 'Notifikasi diblokir. Izinkan lewat pengaturan situs di browser ini';
    return null;
}

export async function togglePush(){
    if (busy) return;

    const reason = enabled ? null : unavailableReason();
    if (reason) {
        toast(reason, 'warning');
        return;
    }

    busy = true;
    renderPushButton();
    try {
        if (enabled) {
            await disablePush();
            toast('Notifikasi dimatikan di perangkat ini', 'info');
        } else if (await Notification.requestPermission() !== 'granted') {
            toast('Izin notifikasi belum diberikan', 'warning');
        } else {
            const result = await register(true);
            enabled = true;
            if (result.test_sent) toast('Notifikasi aktif. Notifikasi percobaan sudah dikirim ke perangkat ini', 'success');
            else toast('Perangkat terdaftar, tapi server gagal mengirim notifikasi percobaan. Periksa koneksi internet server', 'error');
        }
    } catch (err) {
        toast('Gagal mengatur notifikasi: ' + err.message, 'error');
    } finally {
        busy = false;
        renderPushButton();
    }
}
