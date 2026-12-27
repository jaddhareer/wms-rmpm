<?php

// Membersihkan input untuk DISIMPAN: cukup trim.
// Keamanan SQL sudah dijamin prepared statement PDO. Escape HTML dilakukan saat
// DITAMPILKAN (escapeHtml di tools.js), bukan saat disimpan -- kalau di-escape di sini,
// "PT A&B" akan tersimpan permanen sebagai "PT A&amp;B".
function sanitize($val): string {
    return trim((string) $val);
}

// Kirim respons JSON lalu hentikan script.
function jsonResponse(array $data, int $status = 200): void {
    http_response_code($status);
    echo json_encode($data);
    exit;
}

// Versi tampilan (frontend) = sidik jari index.html + semua file di public/ (nama, waktu ubah,
// ukuran). Berubah sendiri setiap ada file tampilan yang diubah, ditambah, atau dihapus, jadi
// tidak ada nomor versi yang perlu dinaikkan manual. Perubahan file PHP saja tidak mengubahnya
// (HP tidak perlu memuat ulang untuk itu).
// Dikirim di setiap respons sebagai header X-App-Version (bootstrap.php). Tab yang masih
// menjalankan versi lama mendeteksinya lewat onNewVersion() di public/utilities/auth.js.
function appVersion(): string {
    $root = dirname(__DIR__);
    $files = [$root . '/index.html'];

    $iterator = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($root . '/public', FilesystemIterator::SKIP_DOTS)
    );
    foreach ($iterator as $file) {
        $files[] = $file->getPathname();
    }
    sort($files);

    $fingerprint = '';
    foreach ($files as $path) {
        $fingerprint .= substr($path, strlen($root)) . ':' . filemtime($path) . ':' . filesize($path) . "\n";
    }

    return substr(md5($fingerprint), 0, 12);
}

// Baca body request berformat JSON (dikirim fetch dengan JSON.stringify).
// Selalu mengembalikan array, supaya pemanggil tidak perlu cek null.
function readJsonBody(): array {
    $data = json_decode(file_get_contents('php://input'), true);
    return is_array($data) ? $data : [];
}

// Jumlah desimal qty SAP, sama dengan kolom qty_sap DECIMAL(15,4) di schema.sql.
const QTY_SAP_DECIMALS = 4;

// qty SAP = qty fisik x faktor konversi pallet. Satu-satunya rumus qty SAP di backend
// (Inbound, Outbound, Retur), jadi pembulatannya pasti sama di semua transaksi.
function calculateQtySap(float $qtyActual, float $conversionFactor): float {
    return round($qtyActual * $conversionFactor, QTY_SAP_DECIMALS);
}

// Nomor pallet berikutnya untuk item_code + exp_date.
// Cukup melihat tabel stock, karena pallet yang habis tidak dihapus (qty 0),
// jadi nomor lama tidak akan pernah terpakai ulang.
// $conn wajib koneksi yang sama dengan transaksi yang sedang berjalan.
function generatePalletNumber(PDO $conn, string $itemCode, string $expDate): int {
    $query = 'SELECT MAX(pallet_number) FROM stock WHERE item_code = :item_code AND exp_date = :exp_date';

    $stmt = $conn->prepare($query);
    $stmt->execute([
        ':item_code' => $itemCode,
        ':exp_date'  => $expDate,
    ]);

    // MAX() = NULL kalau belum ada sama sekali -> (int) NULL = 0 -> jadi 1.
    return (int) $stmt->fetchColumn() + 1;
}

// Kode dokumen: RMPM + tipe + YYMM + 4 digit urut, mis. RMPMIB26090001.
// COUNT(DISTINCT ...) karena satu dokumen bisa punya banyak baris di ledger.
function generateTxnId(PDO $conn, string $transactionType): string {
    $typeMap = [
        'INBOUND'  => 'IB',
        'OUTBOUND' => 'OB',
        'MUTASI'   => 'MT',
        'RETUR'    => 'RT',
    ];

    if (!isset($typeMap[$transactionType])) {
        throw new Exception("Tipe transaksi tidak dikenal: $transactionType");
    }

    $prefix = 'RMPM' . $typeMap[$transactionType] . date('ym');

    $stmt = $conn->prepare('SELECT COUNT(DISTINCT transaction_code) FROM transactions WHERE transaction_code LIKE :prefix');
    $stmt->execute([':prefix' => $prefix . '%']);
    $count = (int) $stmt->fetchColumn();

    return $prefix . str_pad((string) ($count + 1), 4, '0', STR_PAD_LEFT);
}

// Identitas pallet sebagai satu teks, untuk kunci array: item_code|exp_date|pallet_number.
function palletKey($itemCode, $expDate, $palletNumber): string {
    return trim((string) $itemCode) . '|' . trim((string) $expDate) . '|' . (int) $palletNumber;
}

// "a, b,,c " -> ['a', 'b', 'c']  (untuk filter yang bisa diisi banyak nilai dipisah koma)
function splitList(string $value): array {
    return array_values(array_filter(
        array_map('trim', explode(',', $value)),
        fn($v) => $v !== ''
    ));
}

// true kalau format 'YYYY-MM-DD' dan tanggalnya benar-benar ada (2026-02-30 = false).
function isValidDate(string $date): bool {
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $date, $m)) {
        return false;
    }
    return checkdate((int) $m[2], (int) $m[3], (int) $m[1]);
}

// Escape teks sebelum ditulis ke HTML (pasangan escapeHtml() di tools.js).
// Dipakai di file view PHP, mis. e($row['remark']) di dalam tag <?= ... (tag pendek echo).
function e($value): string {
    return htmlspecialchars((string) ($value ?? ''), ENT_QUOTES, 'UTF-8');
}

// Angka dari database ("1500.250") -> "1.500,25" (format Indonesia, maks 4 desimal).
// Pasangan formatNumber() di tools.js, supaya angka di layar dan di cetakan sama.
function formatNumber($value): string {
    $text = number_format((float) $value, 4, ',', '.'); // "1.500,2500"
    return rtrim(rtrim($text, '0'), ',');               // buang nol & koma di belakang
}

// Qty SAP tampil tanpa nol di belakang koma: "5325.0000" -> "5.325", "35.5000" -> "35,5". Angkanya
// tidak dibulatkan (tetap sampai 4 desimal kalau ada). Pasangan formatQtySap() di tools.js.
function formatQtySap($value): string {
    return formatNumber($value);
}

// =========================================================
// Sesi login (PHP session)
//
// Server mencatat "siapa yang login" di file sesi. Browser hanya memegang cookie berisi
// ID sesi acak, yang otomatis ikut di setiap fetch ke server yang sama.
// =========================================================

// Sesi berakhir kalau tidak ada request sama sekali selama ini (detik). 8 jam = 1 shift.
const SESSION_IDLE_SECONDS = 8 * 60 * 60;

// Hak akses per role = menu (halaman SPA) yang boleh dibuka. Nama menu sama dengan
// data-page di navbar (main.js). Dipakai di dua tempat:
//   - controller: requireLogin('inbound') menolak role yang tidak punya 'inbound' (403)
//   - browser: daftar ini dikirim saat login, navbar hanya menampilkan menu yang boleh
// Menambah role (mis. viewer yang hanya boleh melihat) cukup menambah satu baris di sini.
const ROLE_PAGES = [
    'admin'    => ['dashboard', 'inbound', 'outbound', 'bintobin', 'retur', 'pickinglist', 'transactions', 'stock', 'material', 'user'],
    'operator' => ['dashboard', 'inbound', 'outbound', 'bintobin', 'retur', 'pickinglist', 'transactions', 'stock'],
];

// Batas panjang password. Maksimal 72 karena bcrypt (password_hash) diam-diam
// mengabaikan karakter setelah byte ke-72.
const PASSWORD_MIN_LENGTH = 6;
const PASSWORD_MAX_LENGTH = 72;

// Pesan error kalau password tidak memenuhi syarat, atau null kalau sudah benar.
function passwordError(string $password): ?string {
    if (strlen($password) < PASSWORD_MIN_LENGTH) {
        return 'Password minimal ' . PASSWORD_MIN_LENGTH . ' karakter';
    }
    if (strlen($password) > PASSWORD_MAX_LENGTH) {
        return 'Password maksimal ' . PASSWORD_MAX_LENGTH . ' karakter';
    }
    return null;
}

function canAccess(string $role, string $page): bool {
    return in_array($page, ROLE_PAGES[$role] ?? [], true);
}

// Aksi khusus yang bukan menu sendiri: tombol/isian di dalam menu yang sudah boleh dibuka.
// Polanya sama dengan ROLE_PAGES (role tanpa baris di sini = tidak punya aksi khusus), dan
// daftarnya juga dikirim ke browser saat login (canDo() di auth.js, hanya untuk tampilan).
//   edit-exp = ganti exp date pallet di popup detail Stock Overview (StockRemark.php)
//   manage-picking = buat & tutup picking list, dan melihat tab Selesai (PickingListController.php)
//   notify-transaction = menerima notifikasi transaksi di HP/laptop (library/notification.php)
//   notify-picking = menerima notifikasi picking list baru
const ROLE_ACTIONS = [
    'admin'    => ['edit-exp', 'edit-batch', 'manage-picking', 'notify-transaction'],
    'operator' => ['notify-transaction', 'notify-picking'],
];

function canDo(string $role, string $action): bool {
    return in_array($action, ROLE_ACTIONS[$role] ?? [], true);
}

// Folder file sesi milik aplikasi ini (subfolder "wms-rmpm"), atau null = pakai folder
// sesi bawaan PHP.
//
// Kenapa folder sendiri: folder sesi bawaan dipakai bersama aplikasi lain (phpMyAdmin di
// XAMPP, akun lain / cron pembersih di hosting). Yang membersihkan folder itu memakai
// gc_maxlifetime MEREKA (default 24 menit), jadi sesi 8 jam kita bisa ikut terhapus.
// Di folder sendiri, hanya aplikasi ini yang membersihkan.
//
// Dicoba berurutan, dipakai yang pertama bisa ditulisi:
//   1. <session.save_path>/wms-rmpm  -> XAMPP: C:\xampp\tmp\wms-rmpm
//   2. <folder temp sistem>/wms-rmpm -> hosting cPanel: folder sesinya milik root
//      (/var/cpanel/php/sessions/...), kita tidak boleh membuat subfolder di sana
// Semua gagal -> null: sesi tetap jalan di folder bawaan, hanya saja bisa habis lebih
// cepat dari 8 jam. Lebih baik daripada session_start() gagal dan tidak bisa login sama sekali.
function sessionDir(): ?string {
    $paths = explode(';', (string) ini_get('session.save_path')); // formatnya bisa "N;path"
    $bases = [end($paths), sys_get_temp_dir()];

    foreach ($bases as $base) {
        if ($base === false || $base === '') {
            continue;
        }
        $dir = rtrim($base, '/\\') . DIRECTORY_SEPARATOR . 'wms-rmpm';
        if (!is_dir($dir)) {
            // @: tidak punya izin -> lanjut ke kandidat berikutnya. Juga dua request
            // bersamaan bisa sama-sama mencoba membuatnya.
            @mkdir($dir, 0700, true);
        }
        if (is_dir($dir) && is_writable($dir)) {
            return $dir;
        }
    }
    return null;
}

// Mulai (atau lanjutkan) sesi PHP dengan pengaturan aplikasi ini.
// Aman dipanggil berkali-kali dalam satu request, termasuk setelah session_write_close()
// (mis. requireLogin() menutup sesi, lalu ganti password membukanya lagi).
function startSession(): void {
    // static: nilainya bertahan antar-panggilan dalam SATU request.
    static $configured = false;

    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }

    // Pengaturan cukup sekali per request. Kalau diulang, ini_get('session.save_path') di
    // sessionDir() sudah berisi folder wms-rmpm, lalu ditambah "\wms-rmpm" lagi -> sesi tersimpan
    // di folder yang salah dan user mendadak ter-logout.
    if ($configured) {
        session_start();
        return;
    }
    $configured = true;

    $dir = sessionDir();
    if ($dir !== null) {
        session_save_path($dir);
    }

    ini_set('session.gc_maxlifetime', (string) SESSION_IDLE_SECONDS);
    ini_set('session.use_strict_mode', '1'); // tolak ID sesi karangan yang tidak pernah dibuat server

    // Nama cookie sendiri, supaya tidak bentrok dengan aplikasi lain di localhost (PHPSESSID).
    session_name('WMSRMPMSESSID');
    session_set_cookie_params([
        'lifetime' => 0,      // cookie hilang saat browser ditutup
        'path'     => '/',
        'httponly' => true,   // JavaScript tidak bisa membaca cookie -> tidak bisa dicuri lewat XSS
        'samesite' => 'Lax',  // cookie tidak ikut di POST dari situs lain -> cegah CSRF
    ]);

    session_start();
}

// Id user yang tercatat di sesi, atau null kalau belum login / sesi sudah menganggur lebih
// dari SESSION_IDLE_SECONDS. Setiap panggilan yang berhasil memperpanjang sesi.
// Hanya membaca sesi, TIDAK mengecek database. Controller memakai currentUser() atau
// requireLogin(), yang juga memastikan user-nya masih aktif.
function sessionUserId(): ?int {
    startSession();

    $userId       = (int) ($_SESSION['user_id'] ?? 0);
    $lastActivity = (int) ($_SESSION['last_activity'] ?? 0);

    if ($userId === 0 || time() - $lastActivity > SESSION_IDLE_SECONDS) {
        endSession();
        return null;
    }

    $_SESSION['last_activity'] = time();

    // Lepas kunci file sesi. Selama sesi terbuka PHP mengunci file-nya, sehingga request
    // lain dari browser yang sama (mis. autocomplete saat export Excel berjalan) harus
    // antre. Controller cukup tahu user_id, jadi sesi langsung ditutup di sini.
    session_write_close();

    return $userId;
}

// User yang sedang login (id, username, full_name, role, is_active), atau null.
//
// Dibaca ulang dari database di SETIAP request, bukan disimpan di sesi saat login.
// Kenapa: kalau admin mengubah role seseorang atau menonaktifkannya, perubahan itu harus
// langsung berlaku, bukan menunggu orangnya logout (bisa sampai 8 jam).
// Biayanya satu query per primary key, ringan sekali.
function currentUser(): ?array {
    $userId = sessionUserId();
    if ($userId === null) {
        return null;
    }

    $db = new Database();
    $user = (new UsersModel($db->getConnection()))->findById($userId);

    // User sudah dinonaktifkan (atau tidak ada lagi) -> putuskan sesinya sekarang juga.
    if (!$user || !(int) $user['is_active']) {
        endSession();
        return null;
    }

    return $user;
}

// Dipanggil di baris atas setiap controller JSON.
//   Belum login / sesi habis / user dinonaktifkan  -> 401 lalu berhenti.
//   $page diisi dan role user tidak boleh membuka menu itu -> 403 lalu berhenti.
//   $page null = cukup login (controller pencarian yang dipakai beberapa menu).
// Mengembalikan id user (dicatat di ledger sebagai pelaku transaksi).
function requireLogin(?string $page = null): int {
    $user = currentUser();

    if ($user === null) {
        jsonResponse(['success' => false, 'error' => 'Sesi login habis, silakan login ulang'], 401);
    }

    if ($page !== null && !canAccess($user['role'], $page)) {
        jsonResponse(['success' => false, 'error' => 'Anda tidak punya akses ke menu ini'], 403);
    }

    return (int) $user['id'];
}

// Catat user yang baru berhasil login ke sesi.
function beginUserSession(int $userId): void {
    startSession();

    // ID sesi baru setiap kali login (session fixation): kalau penyerang sempat "menanam"
    // ID sesi di browser korban sebelum login, ID itu tidak ikut menjadi sesi yang login.
    session_regenerate_id(true);

    $_SESSION['user_id']       = $userId;
    $_SESSION['last_activity'] = time();
    session_write_close();
}

// Hapus sesi di server dan cookie-nya di browser (logout / sesi kedaluwarsa).
function endSession(): void {
    startSession();
    $_SESSION = [];
    session_destroy();

    $params = session_get_cookie_params();
    setcookie(session_name(), '', [
        'expires'  => 1, // tanggal di masa lalu = browser menghapus cookie
        'path'     => $params['path'],
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
}


