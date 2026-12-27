-- =========================================================
-- WMS-RMPM — Skema
-- PERHATIAN: tabel stock, transactions, dan picking list di-DROP lalu dibuat ulang (datanya hilang).
-- Tabel users dan material_master TIDAK disentuh kalau sudah ada, jadi isinya aman.
--
-- Prinsip:
--   1. Ledger (transactions) = snapshot berdiri sendiri, append-only (tidak pernah UPDATE/DELETE).
--   2. Update stok pakai kondisi qty di WHERE, bukan cek-lalu-update terpisah.
--   3. Identitas pallet = item_code + exp_date + pallet_number. Bin hanya lokasi, BUKAN identitas.
--   4. Pallet yang qty-nya habis TIDAK dihapus, dibiarkan dengan qty 0.
--   5. conversion_factor disimpan per pallet: default dari material_master, tapi boleh berbeda.
-- Database yang sudah berisi data dan hanya perlu fitur Picking List: jangan jalankan file ini,
-- jalankan picking_list.sql (isi tabelnya sama; kalau diubah, ubah di kedua file).
-- =========================================================

-- Picking list ikut dikosongkan: isinya menunjuk ke pallet di stock. Kalau dibiarkan, daftar lama
-- yang masih OPEN akan memesan pallet baru yang kebetulan bernomor sama.
DROP TABLE IF EXISTS picking_list_pallets;
DROP TABLE IF EXISTS picking_list_items;
DROP TABLE IF EXISTS picking_lists;
DROP TABLE IF EXISTS transactions;
DROP TABLE IF EXISTS stock;

-- User tidak pernah dihapus (transactions.user_id menunjuk ke sini), cukup dinonaktifkan.
-- Database lama yang tabel users-nya dibuat sebelum kolom is_active ada:
--   ALTER TABLE users ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1 AFTER role;
CREATE TABLE IF NOT EXISTS users (
    id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    username      VARCHAR(50)  NOT NULL UNIQUE,
    full_name     VARCHAR(100) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(30)  NOT NULL,          -- admin | operator (hak akses: ROLE_PAGES di config/helper.php)
    is_active     TINYINT(1)   NOT NULL DEFAULT 1, -- 0 = nonaktif: tidak bisa login, sesinya langsung putus
    created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;


CREATE TABLE IF NOT EXISTS material_master (
    item_code          VARCHAR(20)   NOT NULL PRIMARY KEY,
    description        VARCHAR(150)  NOT NULL,
    uom_fisik          VARCHAR(10)   NOT NULL,
    uom_sap            VARCHAR(10)   NOT NULL,
    conversion_factor  DECIMAL(12,4) NOT NULL, -- qty_sap per 1 unit qty_fisik, mis. 1 ROLL = 35.5000 KG
    created_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- Posisi stok saat ini. Satu baris = satu pallet fisik (termasuk yang sudah habis, qty 0).
-- qty_sap 4 desimal (= qty_actual 3 desimal x faktor 4 desimal, dibulatkan 4). Database lama
-- yang kolomnya masih DECIMAL(14,3) cukup dilebarkan, datanya tidak berubah:
--   ALTER TABLE stock        MODIFY qty_sap DECIMAL(15,4) NOT NULL;
--   ALTER TABLE transactions MODIFY qty_sap DECIMAL(15,4) NOT NULL;
-- Database lama yang belum punya kolom supplier: tambahkan, lalu isi dari ledger INBOUND
-- (satu baris INBOUND = satu pallet, jadi supplier tiap pallet bisa diambil dari sana):
--   ALTER TABLE stock ADD COLUMN supplier VARCHAR(100) NULL AFTER pallet_number;
--   UPDATE stock s JOIN transactions t ON t.transaction_type = 'INBOUND'
--      AND t.item_code = s.item_code AND t.exp_date = s.exp_date AND t.pallet_number = s.pallet_number
--      SET s.supplier = t.source WHERE s.supplier IS NULL;
CREATE TABLE stock (
    id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    item_code     VARCHAR(20)   NOT NULL,
    exp_date      DATE          NOT NULL,
    pallet_number INT UNSIGNED  NOT NULL,
    supplier      VARCHAR(100)  NULL,         -- diisi saat Inbound, tidak berubah (Retur kembali ke pallet asal; pallet sisa Retur menyalin supplier pallet asal)
    batch         VARCHAR(100)  NULL,
    bin          VARCHAR(20)   NOT NULL,
    qty_actual    DECIMAL(14,3) NOT NULL,
    conversion_factor DECIMAL(12,4) NOT NULL, -- faktor pallet ini (bisa beda dari default material master)
    qty_sap       DECIMAL(15,4) NOT NULL,
    remark        VARCHAR(255)  NULL,
    updated_at    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    -- Bin sengaja TIDAK ikut: satu pallet hanya boleh ada di satu tempat.
    UNIQUE KEY uq_stock_pallet (item_code, exp_date, pallet_number),
    INDEX idx_stock_bin (bin),

    -- Jaring pengaman terakhir: database menolak stok minus walau ada bug di kode.
    CONSTRAINT chk_stock_qty CHECK (qty_actual >= 0),
    CONSTRAINT fk_stock_item FOREIGN KEY (item_code) REFERENCES material_master(item_code)
) ENGINE=InnoDB;

-- Ledger. Append-only.
-- Satu transaction_code = satu dokumen (satu kali submit), boleh berisi banyak baris/pallet.
-- Karena itu transaction_code bukan PRIMARY KEY; identitas tiap baris adalah id.
--
-- Pemetaan kolom source/destination per transaction_type:
--   INBOUND  -> source = supplier,                 destination_bin = bin taruh
--   OUTBOUND -> source_bin = bin asal,             destination = 'FERMENTASI'/'DRYING'/'PACKAGING'/'PROPAGATION'/'QUALITY'/'OTHER' (lama: 'PRODUKSI')
--               (OTHER = keluar karena alasan lain, mis. rusak; alasannya wajib di remark)
--   MUTASI   -> source_bin = bin asal,             destination_bin = bin tujuan
--               destination_pallet NULL = pallet utuh pindah bin;
--               diisi = qty_actual dari pallet_number digabung ke pallet itu (sudah ada di bin tujuan),
--               atau pecah jadi pallet baru itu (remark 'Pallet baru')
--               Edit exp date (StockRemark.php, admin) = 2 baris satu dokumen: keluar dari pallet exp lama
--               (destination_bin NULL) + masuk ke pallet exp baru (source_bin NULL), remark 'Edit exp date: ...'
--   RETUR    -> source = destination dokumen OUTBOUND asal (FERMENTASI/.../QUALITY/OTHER, lama: PRODUKSI),
--               destination_bin = bin taruh balik, reference_code = kode OUTBOUND asal
--               destination_pallet NULL = kembali ke pallet asal; diisi = unit tidak utuh (qty 1, qty_sap = berat),
--               masuk pallet sisa itu, pallet_number tetap pallet asal di dokumen OUTBOUND
--
-- Database lama yang belum punya kolom destination_pallet (MUTASI lama = pallet utuh, cukup NULL):
--   ALTER TABLE transactions ADD COLUMN destination_pallet INT UNSIGNED NULL AFTER destination_bin;
CREATE TABLE transactions (
    id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    transaction_code  VARCHAR(20)   NOT NULL, -- mis. RMPMIB26090001
    transaction_type  ENUM('INBOUND','OUTBOUND','MUTASI','RETUR') NOT NULL,
    reference_code    VARCHAR(20)   NULL, -- RETUR: kode OUTBOUND asal

    item_code     VARCHAR(20)   NOT NULL,
    exp_date      DATE          NOT NULL,
    pallet_number INT UNSIGNED  NOT NULL,
    batch         VARCHAR(100)  NULL,

    qty_actual    DECIMAL(14,3) NOT NULL,
    qty_sap       DECIMAL(15,4) NOT NULL,

    source           VARCHAR(100) NULL,
    source_bin        VARCHAR(20)  NULL,
    destination       VARCHAR(100) NULL,
    destination_bin   VARCHAR(20)  NULL,
    destination_pallet INT UNSIGNED NULL, -- MUTASI gabung / pecah pallet, RETUR unit tidak utuh: nomor pallet tujuan (item & exp sama)

    user_id     INT UNSIGNED NOT NULL,
    remark      VARCHAR(255) NULL,
    created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_trx_item FOREIGN KEY (item_code) REFERENCES material_master(item_code),
    CONSTRAINT fk_trx_user FOREIGN KEY (user_id) REFERENCES users(id),
    INDEX idx_trx_code (transaction_code),
    INDEX idx_trx_reference (reference_code),
    INDEX idx_trx_item_exp (item_code, exp_date),
    INDEX idx_trx_created (created_at)
) ENGINE=InnoDB;

-- Picking List (tiga tabel) ------------------------------------------------

-- Kepala daftar. Tidak pernah dihapus.
--   OPEN   = masih ada pallet yang belum diambil
--   DONE   = semua pallet sudah diambil
--   CLOSED = ditutup admin, sisanya dibatalkan
CREATE TABLE picking_lists (
    id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    list_code     VARCHAR(20)  NOT NULL,          -- mis. RMPMPL26120001
    destination   VARCHAR(100) NOT NULL,          -- sama dengan tujuan OUTBOUND (library/outbound.php)
    delivery_date DATE         NOT NULL,          -- tanggal pengiriman, tanpa jam
    note          VARCHAR(400) NULL,  -- catatan (maks 150) + "; Ditutup karena: alasan"
    status        ENUM('OPEN','DONE','CLOSED') NOT NULL DEFAULT 'OPEN',
    created_by    INT UNSIGNED NOT NULL,
    created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_by   INT UNSIGNED NULL,              -- yang men-Submit pallet terakhir, atau admin yang menutup
    finished_at   TIMESTAMP    NULL DEFAULT NULL,

    UNIQUE KEY uq_picking_code (list_code),
    INDEX idx_picking_status (status, delivery_date),
    CONSTRAINT fk_picking_created  FOREIGN KEY (created_by)  REFERENCES users(id),
    CONSTRAINT fk_picking_finished FOREIGN KEY (finished_by) REFERENCES users(id)
) ENGINE=InnoDB;

-- Permintaan: item + qty yang diminta. qty_requested & qty_short dalam satuan request_unit:
--   fisik = UoM fisik (mis. Sak), sap = UoM SAP (mis. KG)
CREATE TABLE picking_list_items (
    id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    picking_list_id INT UNSIGNED  NOT NULL,
    item_code       VARCHAR(20)   NOT NULL,
    request_unit    ENUM('fisik','sap') NOT NULL DEFAULT 'fisik',
    qty_requested   DECIMAL(14,3) NOT NULL,
    qty_short       DECIMAL(14,3) NOT NULL DEFAULT 0, -- kekurangan stok saat daftar dibuat

    UNIQUE KEY uq_picking_item (picking_list_id, item_code),
    CONSTRAINT fk_picking_item_list FOREIGN KEY (picking_list_id) REFERENCES picking_lists(id),
    CONSTRAINT fk_picking_item_code FOREIGN KEY (item_code) REFERENCES material_master(item_code)
) ENGINE=InnoDB;

-- Pallet yang harus diambil. Satu baris = satu pallet.
-- Baris berstatus OPEN = pallet itu sedang dipesan, tidak disarankan untuk daftar lain.
-- suggested_* tidak pernah berubah. exp_date + pallet_number = pallet yang dipakai sekarang,
-- berbeda dari suggested_* kalau operator menekan Ganti.
CREATE TABLE picking_list_pallets (
    id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    picking_list_id  INT UNSIGNED  NOT NULL,
    item_code        VARCHAR(20)   NOT NULL,

    suggested_exp    DATE          NOT NULL,
    suggested_pallet INT UNSIGNED  NOT NULL,
    suggested_batch  VARCHAR(100)  NULL,
    suggested_bin    VARCHAR(20)   NOT NULL,

    exp_date         DATE          NOT NULL,
    pallet_number    INT UNSIGNED  NOT NULL,
    qty_plan         DECIMAL(14,3) NOT NULL,          -- qty yang harus diambil dari pallet ini, selalu UoM fisik
    replace_reason   TEXT          NULL,              -- semua alasan Ganti, dipisah "; "

    -- Isian operator yang belum di-Submit (disimpan supaya tidak hilang saat refresh)
    is_checked       TINYINT(1)    NOT NULL DEFAULT 0,
    qty_pick         DECIMAL(14,3) NULL,              -- NULL = sama dengan qty_plan
    qty_reason       VARCHAR(150)  NULL,              -- wajib kalau qty yang diambil < qty_plan

    -- Terisi saat Submit, setelah itu baris terkunci
    status           ENUM('OPEN','PICKED','CANCELLED') NOT NULL DEFAULT 'OPEN',
    qty_taken        DECIMAL(14,3) NULL,
    taken_bin        VARCHAR(20)   NULL,
    taken_batch      VARCHAR(100)  NULL,
    transaction_code VARCHAR(20)   NULL,              -- dokumen OUTBOUND di tabel transactions
    taken_by         VARCHAR(60)   NULL,              -- "Diambil oleh" (opsional)
    picked_by        INT UNSIGNED  NULL,              -- user yang men-Submit
    picked_at        TIMESTAMP     NULL DEFAULT NULL,

    INDEX idx_picking_reserved (status, item_code, exp_date, pallet_number),
    CONSTRAINT fk_picking_pallet_list FOREIGN KEY (picking_list_id) REFERENCES picking_lists(id),
    CONSTRAINT fk_picking_pallet_item FOREIGN KEY (item_code) REFERENCES material_master(item_code),
    CONSTRAINT fk_picking_pallet_user FOREIGN KEY (picked_by) REFERENCES users(id)
) ENGINE=InnoDB;


-- Notifikasi transaksi (Web Push). Sama dengan push_notification.sql, ubah keduanya.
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
