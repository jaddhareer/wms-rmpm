<?php

// Aturan barang keluar (OUTBOUND), dipakai BERSAMA oleh controller/Outbound.php dan Submit di
// controller/PickingListController.php. Satu tempat, supaya hitungan qty SAP, pengecekan stok,
// dan isi ledger kedua menu itu pasti sama.

// Tujuan outbound, SAMA dengan OUTBOUND_DESTINATIONS di public/utilities/tools.js (ubah keduanya).
// OTHER = barang keluar karena alasan lain (mis. rusak). Alasannya wajib ditulis di remark.
// PRODUKSI sudah tidak dipakai untuk outbound baru, tapi tetap ada di ledger lama (dan Retur
// dokumen lama tetap jalan, karena Retur membaca tujuannya dari ledger, bukan dari daftar ini).
const OUTBOUND_DESTINATIONS = ['FERMENTASI', 'DRYING', 'PACKAGING', 'PROPAGATION', 'QUALITY', 'OTHER'];

// Keluarkan satu pallet: cek -> kurangi stok -> tulis satu baris ledger.
// WAJIB dipanggil di dalam DB transaction. Pelanggaran aturan dilempar sebagai Exception.
//   $item  = item_code, exp_date, pallet_number, qty_actual, destination, remark
//   $label = awal pesan error, mis. "Baris 2"
// Mengembalikan data pallet SEBELUM dikurangi (bin, batch, sisa qty) dari database.
function saveOutboundRow(PDO $conn, string $transactionCode, int $userId, array $item, string $label): array {
    // Dari operator cukup: identitas pallet, qty, tujuan, remark.
    // Sisanya (bin asal, sisa stok) dibaca dari database.
    $itemCode     = sanitize($item['item_code'] ?? '');
    $expDate      = sanitize($item['exp_date'] ?? '');
    $palletNumber = (int) ($item['pallet_number'] ?? 0);
    $qtyActual    = (float) ($item['qty_actual'] ?? 0);
    $destination  = strtoupper(sanitize($item['destination'] ?? ''));
    $remark       = sanitize($item['remark'] ?? '');

    if ($itemCode === '' || $expDate === '' || $palletNumber <= 0) {
        throw new Exception("$label: identitas pallet tidak lengkap");
    }
    if ($qtyActual <= 0) {
        throw new Exception("$label: quantity harus lebih dari 0");
    }
    if (!in_array($destination, OUTBOUND_DESTINATIONS, true)) {
        throw new Exception("$label: tujuan harus salah satu dari " . implode(', ', OUTBOUND_DESTINATIONS));
    }
    if ($destination === 'OTHER' && $remark === '') {
        throw new Exception("$label: tujuan OTHER wajib diisi remark (alasan barang keluar)");
    }

    $stock = new Stock($conn);
    $stock->setItemCode($itemCode);
    $stock->setExpDate($expDate);
    $stock->setPalletNumber($palletNumber);

    $pallet = $stock->findPallet();
    if (!$pallet) {
        throw new Exception("$label: pallet $palletNumber ($itemCode, exp $expDate) tidak ditemukan");
    }

    // Pakai faktor milik pallet ini (yang dicatat saat inbound), bukan default master.
    // Kalau pallet diambil habis, qty SAP = sisa qty SAP pallet persis. Isi pallet bisa
    // berasal dari retur yang diisi dalam UoM SAP (mis. 10 KG = 0,273 ROLL), sehingga
    // qty x faktor tidak selalu sama dengan qty SAP yang tersimpan; tanpa ini stok
    // bisa tersisa qty fisik 0 tapi qty SAP plus/minus sedikit.
    $takesAll = abs($qtyActual - (float) $pallet['qty_actual']) < 0.0005;
    $qtySap = $takesAll
        ? (float) $pallet['qty_sap']
        : calculateQtySap($qtyActual, (float) $pallet['conversion_factor']);

    $stock->setQtyActual($qtyActual);
    $stock->setQtySap($qtySap);

    // Pengaman utama tetap syarat qty_actual >= ? di dalam UPDATE.
    // Pallet yang sudah habis tetap ada (qty 0), jadi akan gagal di sini dengan "sisa 0".
    if (!$stock->stockout()) {
        throw new Exception("$label: stok pallet $palletNumber tidak cukup (sisa {$pallet['qty_actual']})");
    }

    $transaction = new Transactions($conn);
    $transaction->setTransactionCode($transactionCode);
    $transaction->setTransactionType('OUTBOUND');
    $transaction->setItemCode($itemCode);
    $transaction->setExpDate($pallet['exp_date']);
    $transaction->setPalletNumber($palletNumber);
    $transaction->setBatch($pallet['batch'] ?? null);
    $transaction->setQtyActual($qtyActual);
    $transaction->setQtySap($qtySap);
    $transaction->setSourceBin($pallet['bin']);   // bin asal, dari database
    $transaction->setDestination($destination);
    $transaction->setUserId($userId);
    $transaction->setRemark($remark);
    $transaction->save();

    return $pallet;
}
