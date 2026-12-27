<?php

header('Content-Type: application/json');

require_once dirname(__DIR__) . '/config/bootstrap.php';

requireLogin(); // cukup login: dipakai Outbound dan Bin to Bin

$itemCode = sanitize($_GET['item_code'] ?? '');
$sourceBin = sanitize($_GET['source_bin'] ?? '');

if ($sourceBin === '' && $itemCode === '') {
    jsonResponse(['status' => 'error', 'message' => 'isi source bin atau item code terlebih dahulu'], 400);
    exit;
}

$db = new Database();
$conn = $db->getConnection();
$stock = new Stock($conn);

if ($sourceBin) {
    jsonResponse($stock->getStockByBin($sourceBin));
} else if ($itemCode) {
    $pallets = $stock->getStockByItemCode($itemCode);

    // &picking=1 (menu Outbound): tandai pallet yang sudah masuk picking list yang masih terbuka.
    if (($_GET['picking'] ?? '') === '1') {
        $reserved = (new PickingList($conn))->reservedMap();
        foreach ($pallets as &$pallet) {
            $pallet['picking_list'] = $reserved[palletKey($pallet['item_code'], $pallet['exp_date'], $pallet['pallet_number'])] ?? null;
        }
        unset($pallet);
    }

    jsonResponse($pallets);
} else {
    jsonResponse(['status' => 'error', 'message' => 'isi source bin atau item code terlebih dahulu'], 400);
}