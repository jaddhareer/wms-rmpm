<?php

header('Content-Type: application/json');

require_once dirname(__DIR__) . '/config/bootstrap.php';

// Belum login -> 401, role tanpa menu 'outbound' -> 403. $userId dicatat di ledger sebagai pelaku transaksi.
$userId = requireLogin('outbound');

$items = readJsonBody();

if (count($items) === 0) {
    jsonResponse(['success' => false, 'error' => 'Tidak ada data pallet yang dikirim'], 400);
}

$db = new Database();
$conn = $db->getConnection();

// Pallet yang sudah masuk picking list terbuka tetap BOLEH dikeluarkan dari sini, tapi operator
// diperingatkan dulu: browser menampilkan konfirmasi, lalu mengirim ulang dengan ?picking_ok=1.
// Dicek saat Submit (bukan hanya saat pallet dipilih), karena daftar bisa dibuat di antaranya.
if (($_GET['picking_ok'] ?? '') !== '1') {
    $reserved = (new PickingList($conn))->reservedMap();
    $conflicts = [];

    foreach ($items as $item) {
        $key = palletKey($item['item_code'] ?? '', $item['exp_date'] ?? '', $item['pallet_number'] ?? 0);
        if (isset($reserved[$key])) {
            $conflicts[] = "pallet " . (int) $item['pallet_number'] . " item {$item['item_code']} exp {$item['exp_date']} ({$reserved[$key]})";
        }
    }

    if ($conflicts) {
        jsonResponse([
            'success'       => false,
            'needs_confirm' => true,
            'error'         => 'Sudah masuk picking list: ' . implode(', ', $conflicts),
        ], 409);
    }
}

try {
    $conn->beginTransaction();

    $transactionCode = generateTxnId($conn, 'OUTBOUND');

    // Aturan per pallet (cek stok, qty SAP, ledger) ada di library/outbound.php,
    // dipakai bersama dengan Submit Picking List.
    foreach ($items as $index => $item) {
        saveOutboundRow($conn, $transactionCode, $userId, $item, 'Baris ' . ($index + 1));
    }

    $conn->commit();
    notifyTransaction($conn, $transactionCode, $userId);

    jsonResponse(['success' => true, 'transaction_code' => $transactionCode]);

} catch (Exception $e) {
    if ($conn->inTransaction()) {
        $conn->rollBack();
    }
    jsonResponse(['success' => false, 'error' => $e->getMessage()], 400);
}
