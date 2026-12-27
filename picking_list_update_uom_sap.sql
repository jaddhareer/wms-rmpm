-- =========================================================
-- WMS-RMPM: Picking List, permintaan dalam UoM SAP
-- HANYA untuk database yang SUDAH menjalankan picking_list.sql versi lama. Jalankan SEKALI,
-- sebelum meng-upload file aplikasi yang baru.
-- Kalau picking_list.sql belum pernah dijalankan, file ini TIDAK perlu: kolomnya sudah ada di sana.
-- (Error "Duplicate column name" = kolomnya sudah ada, abaikan saja.)
--
-- Hanya menambah satu kolom. Daftar yang sudah ada tetap terbaca dalam UoM fisik.
-- =========================================================
ALTER TABLE picking_list_items
    ADD COLUMN request_unit ENUM('fisik','sap') NOT NULL DEFAULT 'fisik' AFTER item_code;
