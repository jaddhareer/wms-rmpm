-- =========================================================
-- WMS-RMPM: tabel Picking List, untuk database yang SUDAH berisi data
-- (database baru cukup schema.sql, tabel yang sama sudah ada di sana)
-- Jalankan SEKALI di database (phpMyAdmin > Import) SEBELUM meng-upload file aplikasi yang baru,
-- karena menu Outbound ikut membaca tabel ini (peringatan pallet yang sudah masuk picking list).
--
-- Hanya MENAMBAH tiga tabel baru. Tabel stock, transactions, users, dan material_master
-- tidak diubah. Aman dijalankan ulang (IF NOT EXISTS): isi yang sudah ada tidak hilang.
-- =========================================================

-- Kepala daftar. Tidak pernah dihapus.
--   OPEN   = masih ada pallet yang belum diambil
--   DONE   = semua pallet sudah diambil
--   CLOSED = ditutup admin, sisanya dibatalkan
CREATE TABLE IF NOT EXISTS picking_lists (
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
CREATE TABLE IF NOT EXISTS picking_list_items (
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
CREATE TABLE IF NOT EXISTS picking_list_pallets (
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
