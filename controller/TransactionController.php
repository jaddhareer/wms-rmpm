<?php

// Controller = urusan HTTP: baca request ($_GET), panggil model, kirim JSON.
// Semua urusan SQL ada di model Transactions.

header('Content-Type: application/json');

require_once dirname(__DIR__) . '/config/bootstrap.php';

requireLogin('transactions'); // belum login -> 401, role tanpa menu 'transactions' -> 403

$perPage = 50;

try {
    $db = new Database();
    $conn = $db->getConnection();

    $transactions = new Transactions($conn);

    // Mode detail: ?detail=RMPMIB26090001 -> semua baris milik kode itu (untuk popup).
    $detailCode = sanitize($_GET['detail'] ?? '');
    if ($detailCode !== '') {
        jsonResponse([
            'success' => true,
            'data'    => $transactions->findByCode($detailCode),
        ]);
    }

    // Mode daftar: ini request GET, jadi filter datang lewat URL ($_GET), bukan body JSON.
    $filters = [
        'code'        => sanitize($_GET['code'] ?? ''),
        'types'       => sanitize($_GET['types'] ?? ''),        // mis. "INBOUND,OUTBOUND"
        'description' => sanitize($_GET['description'] ?? ''),  // mis. "sodium, sticker"
        'source'      => sanitize($_GET['source'] ?? ''),
        'destination' => sanitize($_GET['destination'] ?? ''),
        'date_from'   => sanitize($_GET['date_from'] ?? ''),
        'time_from'   => sanitize($_GET['time_from'] ?? ''),
        'date_to'     => sanitize($_GET['date_to'] ?? ''),
        'time_to'     => sanitize($_GET['time_to'] ?? ''),
    ];

    // Mode export: ?export=1 + filter yang sama -> download Excel semua baris yang cocok.
    if (($_GET['export'] ?? '') === '1') {
        $rows = $transactions->searchAll($filters);

        $xlsx = new XlsxWriter('Transaksi');
        // Kolom asal/tujuan ditulis apa adanya seperti di ledger (bukan digabung jadi From/To
        // seperti di layar), walau kosong: isinya berbeda per jenis transaksi, lihat schema.sql.
        $xlsx->setHeaders([
            'ID Transaksi', 'Jenis', 'Reference Code', 'Item Code', 'Description', 'Exp Date', 'Pallet', 'Batch',
            'Source', 'Source Bin', 'Destination', 'Destination Bin', 'Pallet Tujuan',
            'Qty', 'UoM', 'Qty SAP', 'UoM SAP', 'User', 'Remark', 'Date Time',
        ]);
        $xlsx->setFourDecimalColumns(['Qty SAP']); // di Excel tetap 4 desimal supaya komanya sejajar

        foreach ($rows as $r) {
            $xlsx->addRow([
                $r['transaction_code'],
                $r['transaction_type'],
                $r['reference_code'],     // RETUR: kode OUTBOUND asal
                $r['item_code'],
                $r['description'],
                $r['exp_date'],
                (int) $r['pallet_number'],
                $r['batch'],
                $r['source'],
                $r['source_bin'],
                $r['destination'],
                $r['destination_bin'],
                $r['destination_pallet'] === null ? null : (int) $r['destination_pallet'], // MUTASI gabung pallet
                (float) $r['qty_actual'],
                $r['uom_fisik'],
                (float) $r['qty_sap'],
                $r['uom_sap'],
                $r['user_name'],
                $r['remark'],
                $r['created_at'],
            ]);
        }

        $xlsx->download('transaksi-rmpm-' . date('Ymd-His') . '.xlsx'); // exit di dalamnya
    }

    $total = $transactions->countAll($filters);
    $totalPages = max(1, (int) ceil($total / $perPage));

    // Halaman di luar jangkauan dikembalikan ke batas terdekat.
    $page = min(max(1, (int) ($_GET['page'] ?? 1)), $totalPages);

    $rows = $transactions->search($filters, $perPage, ($page - 1) * $perPage);

    jsonResponse([
        'success'    => true,
        'data'       => $rows,
        'pagination' => [
            'page'        => $page,
            'per_page'    => $perPage,
            'total'       => $total,
            'total_pages' => $totalPages,
        ],
    ]);

} catch (Exception $e) {
    jsonResponse(['success' => false, 'error' => $e->getMessage()], 500);
}

