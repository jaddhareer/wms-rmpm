-- =========================================================
-- WMS-RMPM: tabel notifikasi transaksi (Web Push), untuk database yang SUDAH berisi data
-- (database baru cukup schema.sql, tabel yang sama sudah ada di sana)
-- Jalankan SEKALI (phpMyAdmin > Import). Hanya MENAMBAH dua tabel, tabel lain tidak diubah.
-- Aman dijalankan ulang (IF NOT EXISTS).
-- =========================================================

-- Kunci identitas server (VAPID). Satu baris (id = 1), dibuat otomatis saat pertama dipakai.
-- RAHASIA: private_key jangan pernah dikirim ke browser. Kalau baris ini hilang, kunci baru dibuat
-- dan setiap perangkat mendaftar ulang sendiri saat aplikasinya dibuka.
CREATE TABLE IF NOT EXISTS push_keys (
    id          TINYINT UNSIGNED PRIMARY KEY,
    public_key  VARCHAR(100) NOT NULL,
    private_key TEXT         NOT NULL
) ENGINE=InnoDB;

-- Satu baris = satu browser/HP yang mengaktifkan notifikasi. Bukan ledger: baris dihapus saat
-- notifikasi dimatikan, logout, atau layanan push memberi tahu perangkatnya sudah tidak ada.
CREATE TABLE IF NOT EXISTS push_subscriptions (
    id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id       INT UNSIGNED  NOT NULL,
    endpoint      VARCHAR(1000) NOT NULL,          -- alamat perangkat di layanan push (Google/Apple/Mozilla/Microsoft)
    endpoint_hash CHAR(64)      NOT NULL,          -- sha256(endpoint), karena endpoint terlalu panjang untuk UNIQUE
    p256dh        VARCHAR(100)  NOT NULL,          -- kunci publik perangkat, untuk mengenkripsi isi notifikasi
    auth          VARCHAR(50)   NOT NULL,
    created_at    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,

    UNIQUE KEY uq_push_endpoint (endpoint_hash),
    CONSTRAINT fk_push_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;
