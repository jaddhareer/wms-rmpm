<?php

// Halaman cetak satu picking list (?code=RMPMPL26120001), dibuka di tab baru. Membalas HTML,
// polanya sama dengan TransactionPrint.php: controller menyiapkan data, view hanya menampilkan.

require_once dirname(__DIR__) . '/config/bootstrap.php';

$user = currentUser();
if ($user === null) {
    http_response_code(401);
    exit('Sesi login habis. Login dulu di aplikasi WMS RMPM, lalu buka ulang halaman cetak ini.');
}
if (!canAccess($user['role'], 'pickinglist')) {
    http_response_code(403);
    exit('Anda tidak punya akses ke menu Picking List.');
}

$code = strtoupper(sanitize($_GET['code'] ?? ''));

$db = new Database();
$picking = new PickingList($db->getConnection());
$list = $code !== '' ? $picking->findByCode($code) : false;

if (!$list) {
    http_response_code(404);
    exit('Picking list ' . e($code) . ' tidak ditemukan.');
}
// Daftar yang sudah selesai hanya untuk admin, sama dengan tab Selesai.
if ($list['status'] !== 'OPEN' && !canDo($user['role'], 'manage-picking')) {
    http_response_code(403);
    exit('Picking list ' . e($code) . ' sudah selesai. Hanya admin yang bisa membukanya.');
}

// Dikumpulkan per material, sama dengan popup di layar: material yang bin-nya paling dulu tampil lebih
// dulu, dan di dalam satu material tetap urut bin (findPallets sudah urut bin).
$groups = [];
foreach ($picking->findPallets((int) $list['id']) as $pallet) {
    $groups[$pallet['item_code']][] = $pallet;
}
$pallets = array_merge(...array_values($groups));

$items  = $picking->findItems((int) $list['id']);
$shorts = array_filter($items, fn($i) => (float) $i['qty_short'] > 0);

// Ringkasan per material: qty_taken = yang sudah diambil, dalam satuan permintaan (mis. Sak atau KG).
// Urutannya sama dengan Daftar Pallet; material tanpa pallet (stok kosong) di paling bawah.
foreach ($items as &$item) {
    $column = $item['request_unit'] === 'sap' ? 'qty_sap' : 'qty_taken';
    $picked = array_filter($groups[$item['item_code']] ?? [], fn($p) => $p['status'] === 'PICKED');
    $item['qty_taken'] = array_sum(array_column($picked, $column));
}
unset($item);
$position = array_flip(array_keys($groups));
usort($items, fn($a, $b) => ($position[$a['item_code']] ?? PHP_INT_MAX) <=> ($position[$b['item_code']] ?? PHP_INT_MAX));

// Baris sisa yang belum dipilihkan pallet masih menunjuk ke pallet lama: jangan dicetak seolah harus diambil di sana.
foreach ($pallets as &$p) {
    if ($p['needs_pallet']) {
        $p = ['bin' => 'Belum dipilih', 'supplier' => '', 'pallet_number' => '', 'batch' => '', 'exp_date' => '', 'is_expired' => 0] + $p;
    }
}
unset($p);

$statusLabels = ['OPEN' => 'Belum diambil', 'PICKED' => 'Sudah diambil', 'CANCELLED' => 'Dibatalkan'];

// Tanda tangan hanya untuk daftar yang sudah selesai dan memang ada barang yang diserahkan
// (daftar yang ditutup sebelum ada yang diambil tidak punya serah terima).
$hasPicked = in_array('PICKED', array_column($pallets, 'status'), true);
$signs = $list['status'] !== 'OPEN' && $hasPicked ? [
    ['label' => 'Diserahkan oleh', 'role' => 'Pengirim'],
    ['label' => 'Diterima oleh',   'role' => 'Penerima'],
    ['label' => 'Diketahui oleh',  'role' => 'Supervisor'],
] : [];

require dirname(__DIR__) . '/view/picking_list_print.php';
