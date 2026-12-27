-- Hanya untuk database yang SUDAH memakai picking_list.sql lama (note masih VARCHAR(150)).
-- Kolom note diperlebar, karena alasan menutup daftar ditambahkan di belakang catatan.
-- Aman untuk data yang sudah ada, dan aman dijalankan dua kali. Jalankan sebelum mengunggah kode baru.
ALTER TABLE picking_lists MODIFY note VARCHAR(400) NULL;
