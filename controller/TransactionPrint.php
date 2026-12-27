<?php

// Halaman cetak satu dokumen transaksi (dibuka di tab baru dari popup detail transaksi).
//
// Berbeda dengan controller lain yang membalas JSON, controller ini membalas HTML.
// Pembagian tugasnya tetap MVC:
//   model      -> Transactions::findByCode()  (SQL)
//   controller -> file ini: baca ?code=, ambil data, susun ringkasan, pilih label dokumen
//   view       -> view/transaction_print.php  (HTML saja, tidak ada SQL)

require_once dirname(__DIR__) . '/config/bootstrap.php';

// Halaman ini dibuka di tab baru (bukan lewat fetch), jadi kalau belum login / tidak
// berhak, balasannya teks yang bisa dibaca orang, bukan JSON seperti requireLogin().
$user = currentUser();
if ($user === null) {
    http_response_code(401);
    exit('Sesi login habis. Login dulu di aplikasi WMS RMPM, lalu buka ulang halaman cetak ini.');
}
if (!canAccess($user['role'], 'transactions')) {
    http_response_code(403);
    exit('Anda tidak punya akses ke menu Histori Transaksi.');
}

// Judul dokumen & label tanda tangan per jenis transaksi.
// Ubah di sini kalau istilah di lapangan berbeda.
// 'required' = wajib tanda tangan dan nama di layar sebelum bisa print. Hanya Staff Gudang: pihak
// luar dan supervisor menandatangani di kertas (kotaknya tetap bisa diisi di layar kalau mau).
const STAFF_ROLE      = ['role' => 'Staff Gudang', 'required' => true];
const SUPERVISOR_SIGN = ['label' => 'Diketahui oleh', 'role' => 'Supervisor'];
const PRINT_DOCS = [
    'INBOUND' => [
        'title' => 'Bukti Penerimaan Barang (Inbound)',
        'signs' => [
            ['label' => 'Diserahkan oleh', 'role' => 'Supplier / Pengirim'],
            ['label' => 'Diterima oleh'] + STAFF_ROLE,
            SUPERVISOR_SIGN,
        ],
    ],
    'OUTBOUND' => [
        'title' => 'Bukti Pengeluaran Barang (Outbound)',
        'signs' => [
            ['label' => 'Diserahkan oleh'] + STAFF_ROLE,
            ['label' => 'Diterima oleh', 'role' => 'Produksi / Quality'],
            SUPERVISOR_SIGN,
        ],
    ],
    'RETUR' => [
        'title' => 'Bukti Retur Barang',
        'signs' => [
            ['label' => 'Diserahkan oleh', 'role' => 'Produksi / Quality'],
            ['label' => 'Diterima oleh'] + STAFF_ROLE,
            SUPERVISOR_SIGN,
        ],
    ],
    'MUTASI' => [
        'title' => 'Bukti Mutasi Bin (Bin to Bin)',
        'signs' => [
            ['label' => 'Dipindahkan oleh'] + STAFF_ROLE,
            ['label' => 'Diperiksa oleh', 'role' => 'Supervisor'],
        ],
    ],
];

$code = strtoupper(sanitize($_GET['code'] ?? ''));

$db = new Database();
$conn = $db->getConnection();

$transactions = new Transactions($conn);
$rows = $code !== '' ? $transactions->findByCode($code) : [];

if (!$rows) {
    http_response_code(404);
    exit('Transaksi ' . e($code) . ' tidak ditemukan.');
}

// Semua baris satu dokumen punya jenis, user, dan waktu yang sama.
$head = $rows[0];
$doc  = PRINT_DOCS[$head['transaction_type']];

// Ringkasan per lot (item_code + exp_date): jumlah pallet, total qty, total qty SAP.
$summary = [];
foreach ($rows as $row) {
    $key = $row['item_code'] . '|' . $row['exp_date'];

    if (!isset($summary[$key])) {
        $summary[$key] = [
            'item_code'   => $row['item_code'],
            'description' => $row['description'],
            'exp_date'    => $row['exp_date'],
            'uom_fisik'   => $row['uom_fisik'],
            'uom_sap'     => $row['uom_sap'],
            'pallets'     => 0,
            'qty_actual'  => 0,
            'qty_sap'     => 0,
        ];
    }

    $summary[$key]['pallets']++;
    $summary[$key]['qty_actual'] += (float) $row['qty_actual'];
    $summary[$key]['qty_sap']    += (float) $row['qty_sap'];
}

// Remark: kalau semua baris remark-nya sama (mis. retur), cukup tampil sekali di kepala
// dokumen. Kalau berbeda-beda per pallet, tampil sebagai kolom di tabel detail.
$remarks = array_unique(array_map(fn($r) => (string) $r['remark'], $rows));
$commonRemark = count($remarks) === 1 ? reset($remarks) : null;

// Kolom Dari/Ke sama seperti di layar Histori Transaksi: bin kalau ada, kalau tidak teksnya.
// MUTASI gabung pallet: Ke = bin + pallet tujuan, mis. "A-01-B-01 (pallet 1)".
$fromOf = fn($r) => $r['source_bin'] ?: ($r['source'] ?: '-');
$toOf   = fn($r) => ($r['destination_bin'] ?: ($r['destination'] ?: '-'))
    . ($r['destination_pallet'] ? " (pallet {$r['destination_pallet']})" : '');

require dirname(__DIR__) . '/view/transaction_print.php';
