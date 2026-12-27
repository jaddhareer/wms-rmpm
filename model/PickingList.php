<?php

// Model Picking List: picking_lists (kepala), picking_list_items (permintaan), dan
// picking_list_pallets (pallet yang harus diambil). Lihat picking_list.sql.
//
// Baris pallet berstatus OPEN = pallet itu "dipesan": tidak disarankan untuk daftar lain.

class PickingList {
    private $conn;

    // Baris "sisa": qty yang di-Submit kurang dan operator memilih mengambil sisanya dari pallet lain
    // (addRemainder). Selama belum di-Ganti, baris itu masih menunjuk ke pallet asalnya, yang sudah
    // diambil di daftar yang sama. Baris biasa tidak pernah begitu, jadi tidak perlu kolom penanda.
    // Baris ini tidak memesan pallet apa pun dan tidak bisa di-Submit sebelum palletnya dipilih.
    private const NEEDS_PALLET = "(p.status = 'OPEN' AND p.replace_reason IS NULL AND EXISTS (
        SELECT 1 FROM picking_list_pallets d
        WHERE d.picking_list_id = p.picking_list_id AND d.status = 'PICKED'
          AND d.item_code = p.item_code AND d.exp_date = p.exp_date AND d.pallet_number = p.pallet_number))";

    public function __construct($conn) {$this->conn = $conn;}

    private function run(string $sql, array $params = []): PDOStatement {
        $stmt = $this->conn->prepare($sql);
        $stmt->execute($params);
        return $stmt;
    }

    // =========================================================
    // Pallet yang sedang dipesan & saran pallet
    // =========================================================

    // palletKey() => kode daftar, untuk semua pallet yang sedang dipesan daftar terbuka.
    public function reservedMap(): array {
        $rows = $this->run(
            "SELECT p.item_code, p.exp_date, p.pallet_number, l.list_code
             FROM picking_list_pallets p
             JOIN picking_lists l ON l.id = p.picking_list_id
             WHERE p.status = 'OPEN' AND NOT " . self::NEEDS_PALLET
        )->fetchAll(PDO::FETCH_ASSOC);

        $map = [];
        foreach ($rows as $row) {
            $map[palletKey($row['item_code'], $row['exp_date'], $row['pallet_number'])] = $row['list_code'];
        }
        return $map;
    }

    // Kunci semua baris stok item-item ini sampai commit. Dipanggil PALING AWAL di transaksi yang
    // memesan pallet (buat daftar, Ganti): dua orang yang memesan item yang sama bersamaan jadi
    // bergantian, sehingga satu pallet tidak bisa masuk dua daftar.
    public function lockStock(array $itemCodes): void {
        if (!$itemCodes) return;
        $marks = implode(',', array_fill(0, count($itemCodes), '?'));
        $this->run(
            "SELECT id FROM stock WHERE item_code IN ($marks) ORDER BY item_code, exp_date, pallet_number FOR UPDATE",
            array_values($itemCodes)
        )->fetchAll();
    }

    // =========================================================
    // Tulis
    // =========================================================

    // Kode daftar: RMPMPL + YYMM + 4 digit urut. Daftar tidak pernah dihapus, jadi MAX+1 aman.
    // Kalau dua daftar dibuat persis bersamaan, UNIQUE uq_picking_code menolak yang kedua.
    public function nextCode(): string {
        $prefix = 'RMPMPL' . date('ym');
        $last = $this->run('SELECT MAX(list_code) FROM picking_lists WHERE list_code LIKE ?', [$prefix . '%'])->fetchColumn();
        $number = $last ? (int) substr($last, strlen($prefix)) + 1 : 1;
        return $prefix . str_pad((string) $number, 4, '0', STR_PAD_LEFT);
    }

    public function create(string $code, string $destination, string $deliveryDate, ?string $note, int $userId): int {
        $this->run(
            'INSERT INTO picking_lists (list_code, destination, delivery_date, note, created_by) VALUES (?, ?, ?, ?, ?)',
            [$code, $destination, $deliveryDate, $note, $userId]
        );
        return (int) $this->conn->lastInsertId();
    }

    // $unit = 'fisik' atau 'sap': satuan $qtyRequested dan $qtyShort.
    public function addItem(int $listId, string $itemCode, string $unit, float $qtyRequested, float $qtyShort): void {
        $this->run(
            'INSERT INTO picking_list_items (picking_list_id, item_code, request_unit, qty_requested, qty_short) VALUES (?, ?, ?, ?, ?)',
            [$listId, $itemCode, $unit, $qtyRequested, $qtyShort]
        );
    }

    // $pallet = baris stok (Stock::getStockByItemCode) yang disarankan. $reason hanya untuk pallet
    // tambahan (PICKING_EXTRA_MARK): bukan saran sistem, dipilih operator karena pengganti kurang isinya.
    public function addPallet(int $listId, array $pallet, float $qtyPlan, ?string $reason = null): void {
        $this->run(
            'INSERT INTO picking_list_pallets
                (picking_list_id, item_code, suggested_exp, suggested_pallet, suggested_batch, suggested_bin,
                 exp_date, pallet_number, qty_plan, replace_reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [
                $listId, $pallet['item_code'], $pallet['exp_date'], $pallet['pallet_number'], $pallet['batch'], $pallet['bin'],
                $pallet['exp_date'], $pallet['pallet_number'], $qtyPlan, $reason,
            ]
        );
    }

    // Sisa qty dari baris $row yang baru saja di-Submit, akan diambil dari pallet lain. suggested_* =
    // pallet asalnya ($pallet, data dari saveOutboundRow), supaya riwayatnya terlihat di tab Selesai.
    public function addRemainder(array $row, array $pallet, float $qtyRest): void {
        $this->addPallet((int) $row['picking_list_id'], [
            'item_code'     => $row['item_code'],
            'exp_date'      => $row['exp_date'],
            'pallet_number' => $row['pallet_number'],
            'batch'         => $pallet['batch'],
            'bin'           => $pallet['bin'],
        ], $qtyRest);
    }

    // Kunci kepala daftar sampai commit: Submit, Ganti, dan Tutup daftar yang sama jadi bergantian.
    public function lockList(int $listId): array|false {
        return $this->run('SELECT * FROM picking_lists WHERE id = ? FOR UPDATE', [$listId])->fetch(PDO::FETCH_ASSOC);
    }

    public function lockPallet(int $listId, int $rowId): array|false {
        return $this->run(
            'SELECT p.*, ' . self::NEEDS_PALLET . ' AS needs_pallet
             FROM picking_list_pallets p WHERE p.id = ? AND p.picking_list_id = ? FOR UPDATE',
            [$rowId, $listId]
        )->fetch(PDO::FETCH_ASSOC);
    }

    // Satuan permintaan item ini di daftar: 'fisik' atau 'sap'.
    public function requestUnit(int $listId, string $itemCode): string {
        return (string) $this->run(
            'SELECT request_unit FROM picking_list_items WHERE picking_list_id = ? AND item_code = ?',
            [$listId, $itemCode]
        )->fetchColumn();
    }

    // Simpan centang + isian qty operator (belum mengurangi stok).
    public function saveCheck(int $rowId, bool $checked, ?float $qtyPick, ?string $qtyReason): void {
        $this->run(
            "UPDATE picking_list_pallets SET is_checked = ?, qty_pick = ?, qty_reason = ? WHERE id = ? AND status = 'OPEN'",
            [(int) $checked, $qtyPick, $qtyReason, $rowId]
        );
    }

    // Ganti pallet. $qtyPlan = qty yang harus diambil dari pallet baru. Centang dilepas: operator mencentang lagi setelah mengambil pallet yang baru.
    public function replacePallet(int $rowId, string $expDate, int $palletNumber, float $qtyPlan, string $reasons, ?float $qtyPick, ?string $qtyReason): void {
        $this->run(
            "UPDATE picking_list_pallets
             SET exp_date = ?, pallet_number = ?, qty_plan = ?, replace_reason = ?, is_checked = 0, qty_pick = ?, qty_reason = ?
             WHERE id = ? AND status = 'OPEN'",
            [$expDate, $palletNumber, $qtyPlan, $reasons, $qtyPick, $qtyReason, $rowId]
        );
    }

    // Pallet sudah keluar lewat dokumen OUTBOUND $transactionCode: baris terkunci.
    public function markPicked(int $rowId, array $taken): void {
        $this->run(
            "UPDATE picking_list_pallets
             SET status = 'PICKED', is_checked = 1, qty_taken = ?, qty_reason = ?, taken_bin = ?, taken_batch = ?,
                 transaction_code = ?, taken_by = ?, picked_by = ?, picked_at = CURRENT_TIMESTAMP
             WHERE id = ? AND status = 'OPEN'",
            [
                $taken['qty'], $taken['qty_reason'], $taken['bin'], $taken['batch'],
                $taken['transaction_code'], $taken['taken_by'], $taken['user_id'], $rowId,
            ]
        );
    }

    public function countOpenPallets(int $listId): int {
        // FOR UPDATE: baca isi terbaru, bukan snapshot awal transaksi.
        return count($this->run(
            "SELECT id FROM picking_list_pallets WHERE picking_list_id = ? AND status = 'OPEN' FOR UPDATE",
            [$listId]
        )->fetchAll());
    }

    public function cancelOpenPallets(int $listId): void {
        $this->run(
            "UPDATE picking_list_pallets SET status = 'CANCELLED', is_checked = 0 WHERE picking_list_id = ? AND status = 'OPEN'",
            [$listId]
        );
    }

    // $status = DONE (semua diambil) atau CLOSED (ditutup admin).
    public function saveNote(int $listId, string $note): void {
        $this->run('UPDATE picking_lists SET note = ? WHERE id = ?', [$note, $listId]);
    }

    public function finish(int $listId, string $status, int $userId): void {
        $this->run(
            "UPDATE picking_lists SET status = ?, finished_by = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'OPEN'",
            [$status, $userId, $listId]
        );
    }

    // =========================================================
    // Baca
    // =========================================================

    private const SUMMARY = "
        SELECT l.id, l.list_code, l.destination, l.delivery_date, l.note, l.status, l.created_at, l.finished_at,
               COALESCE(c.full_name, c.username) AS created_by_name,
               COALESCE(f.full_name, f.username) AS finished_by_name,
               (SELECT COUNT(*) FROM picking_list_pallets p WHERE p.picking_list_id = l.id) AS pallet_count,
               (SELECT COUNT(*) FROM picking_list_pallets p WHERE p.picking_list_id = l.id AND p.status = 'PICKED') AS picked_count,
               (SELECT COUNT(*) FROM picking_list_items i WHERE i.picking_list_id = l.id AND i.qty_short > 0) AS short_count
        FROM picking_lists l
        JOIN users c ON c.id = l.created_by
        LEFT JOIN users f ON f.id = l.finished_by";

    public function countOpen(): int {
        return (int) $this->run("SELECT COUNT(*) FROM picking_lists WHERE status = 'OPEN'")->fetchColumn();
    }

    // Daftar yang belum selesai, tanggal pengiriman terdekat dulu.
    public function findOpen(): array {
        return $this->run(self::SUMMARY . " WHERE l.status = 'OPEN' ORDER BY l.delivery_date ASC, l.id ASC")->fetchAll(PDO::FETCH_ASSOC);
    }

    public function countFinished(): int {
        return (int) $this->run("SELECT COUNT(*) FROM picking_lists WHERE status <> 'OPEN'")->fetchColumn();
    }

    // Daftar selesai / ditutup, yang terakhir selesai dulu.
    public function findFinished(int $limit, int $offset): array {
        $limit  = max(1, $limit);
        $offset = max(0, $offset);
        return $this->run(self::SUMMARY . " WHERE l.status <> 'OPEN' ORDER BY l.finished_at DESC, l.id DESC LIMIT $limit OFFSET $offset")
            ->fetchAll(PDO::FETCH_ASSOC);
    }

    public function findById(int $listId): array|false {
        return $this->run(self::SUMMARY . ' WHERE l.id = ?', [$listId])->fetch(PDO::FETCH_ASSOC);
    }

    public function findByCode(string $code): array|false {
        return $this->run(self::SUMMARY . ' WHERE l.list_code = ?', [$code])->fetch(PDO::FETCH_ASSOC);
    }

    public function findItems(int $listId): array {
        return $this->run(
            "SELECT i.item_code, m.description, i.request_unit, i.qty_requested, i.qty_short,
                    CASE WHEN i.request_unit = 'sap' THEN m.uom_sap ELSE m.uom_fisik END AS uom
             FROM picking_list_items i
             JOIN material_master m ON m.item_code = i.item_code
             WHERE i.picking_list_id = ?
             ORDER BY i.id",
            [$listId]
        )->fetchAll(PDO::FETCH_ASSOC);
    }

    // Material yang dikirim tidak sama dengan permintaan: [picking_list_id => [{ description, uom, qty_diff }]].
    // qty_diff = dikirim - diminta, dalam satuan permintaan. Negatif = kurang, apa pun sebabnya: stok
    // kurang saat daftar dibuat, qty diambil kurang, atau daftar ditutup. Positif = lebih. Diminta
    // dalam UoM SAP: baru ditandai kalau lebihnya minimal satu unit utuh, di bawah itu hanya pembulatan
    // ke unit utuh (aturan yang sama ada di requestTotal() pickinglist.js).
    public function findDifferences(array $listIds): array {
        if (!$listIds) return [];
        $marks = implode(',', array_fill(0, count($listIds), '?'));
        $rows = $this->run(
            "SELECT i.picking_list_id, i.item_code, m.description,
                    CASE WHEN i.request_unit = 'sap' THEN m.uom_sap ELSE m.uom_fisik END AS uom,
                    ROUND(COALESCE(SUM(CASE WHEN i.request_unit = 'sap' THEN t.qty_sap ELSE p.qty_taken END), 0) - i.qty_requested, 3) AS qty_diff
             FROM picking_list_items i
             JOIN material_master m ON m.item_code = i.item_code
             LEFT JOIN picking_list_pallets p ON p.picking_list_id = i.picking_list_id AND p.item_code = i.item_code AND p.status = 'PICKED'
             LEFT JOIN transactions t ON t.transaction_code = p.transaction_code AND t.item_code = p.item_code
                  AND t.exp_date = p.exp_date AND t.pallet_number = p.pallet_number
             LEFT JOIN stock s ON s.item_code = p.item_code AND s.exp_date = p.exp_date AND s.pallet_number = p.pallet_number
             WHERE i.picking_list_id IN ($marks)
             GROUP BY i.id, i.picking_list_id, i.item_code, m.description, i.request_unit, m.uom_sap, m.uom_fisik, i.qty_requested
             HAVING qty_diff < 0 OR qty_diff >= CASE WHEN i.request_unit = 'sap' THEN MIN(s.conversion_factor) - 0.0005 ELSE 0.001 END
             ORDER BY i.id",
            array_values($listIds)
        )->fetchAll(PDO::FETCH_ASSOC);

        $map = [];
        foreach ($rows as $row) {
            $map[$row['picking_list_id']][] = $row;
        }
        return $map;
    }

    // Pallet satu daftar, urut bin. Yang belum diambil memakai bin, batch, dan isi pallet SEKARANG
    // (pallet bisa sudah dipindah lewat Bin to Bin); yang sudah diambil memakai catatan saat Submit.
    // qty_target = yang akan diambil: isian operator (qty_pick), atau qty_plan kalau belum diubah.
    // qty_sap = qty SAP dari qty_target (belum diambil) atau dari ledger (sudah diambil). Aturannya sama
    // dengan saveOutboundRow(): seluruh isi pallet = sisa qty SAP persis, sebagian = qty x faktor pallet.
    // supplier dibaca dari stock, karena supplier pallet tidak pernah berubah.
    // is_expired: belum diambil = lewat exp hari ini, sudah diambil = lewat exp pada hari diambil.
    // needs_pallet: baris sisa yang belum dipilihkan pallet (lihat NEEDS_PALLET).
    public function findPallets(int $listId): array {
        return $this->run(
            "SELECT p.id, p.item_code, m.description, m.uom_fisik, m.uom_sap,
                    p.suggested_exp, p.suggested_pallet, p.suggested_batch, p.suggested_bin,
                    p.exp_date, p.pallet_number, p.qty_plan, p.replace_reason,
                    p.is_checked, p.qty_pick, p.qty_reason,
                    COALESCE(p.qty_pick, p.qty_plan) AS qty_target,
                    p.status, p.qty_taken, p.transaction_code, p.taken_by, p.picked_at,
                    COALESCE(u.full_name, u.username) AS picked_by_name,
                    CASE WHEN p.status = 'PICKED' THEN p.taken_bin   ELSE COALESCE(s.bin, p.suggested_bin) END AS bin,
                    CASE WHEN p.status = 'PICKED' THEN p.taken_batch ELSE s.batch END AS batch,
                    COALESCE(s.qty_actual, 0) AS stock_qty,
                    COALESCE(s.qty_sap, 0) AS stock_sap,
                    s.conversion_factor,
                    CASE WHEN p.status = 'PICKED' THEN t.qty_sap
                         WHEN ABS(COALESCE(p.qty_pick, p.qty_plan) - s.qty_actual) < 0.0005 THEN s.qty_sap
                         ELSE ROUND(COALESCE(p.qty_pick, p.qty_plan) * s.conversion_factor, 4) END AS qty_sap,
                    s.supplier, o.supplier AS suggested_supplier,
                    p.exp_date < DATE(COALESCE(p.picked_at, ?)) AS is_expired,
                    s.remark AS stock_remark,
                    " . self::NEEDS_PALLET . " AS needs_pallet
             FROM picking_list_pallets p
             JOIN material_master m ON m.item_code = p.item_code
             LEFT JOIN stock s ON s.item_code = p.item_code AND s.exp_date = p.exp_date AND s.pallet_number = p.pallet_number
             LEFT JOIN stock o ON o.item_code = p.item_code AND o.exp_date = p.suggested_exp AND o.pallet_number = p.suggested_pallet
             LEFT JOIN transactions t ON t.transaction_code = p.transaction_code AND t.item_code = p.item_code
                  AND t.exp_date = p.exp_date AND t.pallet_number = p.pallet_number
             LEFT JOIN users u ON u.id = p.picked_by
             WHERE p.picking_list_id = ?
             ORDER BY bin ASC, p.item_code ASC, p.exp_date ASC, p.pallet_number ASC",
            [date('Y-m-d'), $listId]
        )->fetchAll(PDO::FETCH_ASSOC);
    }
}
