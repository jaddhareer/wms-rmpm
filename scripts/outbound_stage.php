<?php

// =========================================================================================
// SCRIPT SEKALI PAKAI: Outbound semua stok di bin STAGE (keperluan stok opname).
// HAPUS file ini setelah selesai dipakai.
// =========================================================================================
//
// Apa yang dilakukan: setiap pallet yang masih berisi (qty > 0) di bin STAGE dikeluarkan
// SEMUA isinya, sama dengan Outbound satu pallet penuh (controller/Outbound.php):
//   - stock : qty & qty SAP pallet jadi 0. Barisnya tetap ada (pallet habis tidak dihapus).
//   - ledger: satu baris OUTBOUND per pallet, source_bin = STAGE, destination = DESTINATION,
//             remark = LEDGER_REMARK. qty SAP = sisa qty SAP pallet persis (ambil semua sisa,
//             tidak dihitung ulang qty x faktor, jadi tidak ada selisih pembulatan).
//             Semua baris memakai SATU kode transaksi (satu dokumen), seperti satu kali Submit.
// Semua atau tidak sama sekali: satu DB transaction. Satu pallet gagal -> semuanya dibatalkan.
//
// Cara menjalankan (pilih salah satu):
//   CLI     : php scripts/outbound_stage.php                   -> SIMULASI (tidak ada yang tersimpan)
//             php scripts/outbound_stage.php --execute         -> jalankan sungguhan
//             tambah --user=<username> untuk pelaku di ledger (default: admin)
//   Browser : login dulu sebagai admin di aplikasi, lalu buka
//             http://<host>/wms-rmpm/scripts/outbound_stage.php
//             -> SIMULASI + tombol "Jalankan sungguhan" di bawahnya. Pelaku = admin yang login.
//
// Simulasi = semua langkah benar-benar dijalankan di dalam DB transaction lalu di-rollback,
// jadi daftar pallet, kode transaksi, dan error (kalau ada) sama dengan saat dijalankan sungguhan.
// Efek sampingnya hanya nomor id (AUTO_INCREMENT) ledger yang terlewati; tidak ada baris tersimpan.
//
// SQL SELECT ditulis langsung di sini (bukan di model) karena file ini dihapus setelah dipakai.
// Langkah tulisnya memakai model yang sama dengan Outbound: Stock::stockout() & Transactions::save().

require_once dirname(__DIR__) . '/config/bootstrap.php';

const SOURCE_BIN    = 'STAGE';
const DESTINATION   = 'OTHER';       // salah satu tujuan di $allowedDestinations Outbound.php
const LEDGER_REMARK = 'Stok opname'; // wajib ada untuk tujuan OTHER (alasan barang keluar)

const IS_CLI = PHP_SAPI === 'cli';

// Satu baris laporan. Di browser di-escape (laporan tampil di dalam <pre>).
function out(string $line = ''): void {
    echo IS_CLI ? $line . PHP_EOL : e($line) . "\n";
}

// Tutup laporan lalu berhenti. Di browser, $formHtml (tombol Jalankan) tampil di bawah laporan.
function finish(int $exitCode, string $formHtml = ''): void {
    if (!IS_CLI) {
        echo "</pre>\n" . $formHtml . "</body></html>\n";
    }
    exit($exitCode);
}

function fail(string $message): void {
    out();
    out('GAGAL: ' . $message);
    out('Tidak ada yang diubah.');
    finish(1);
}

// Kolom rata kiri / rata kanan untuk tabel teks (mb_: deskripsi material bisa berisi huruf non-ASCII).
function col($value, int $width): string  { return mb_str_pad((string) $value, $width); }
function rcol($value, int $width): string { return mb_str_pad((string) $value, $width, ' ', STR_PAD_LEFT); }

// -----------------------------------------------------------------------------------------
// 1. Mode (simulasi / sungguhan) dan user pelaku
// -----------------------------------------------------------------------------------------

set_time_limit(300);

$db = new Database();
$conn = $db->getConnection();

// Jumlah pallet yang terlihat di simulasi (hanya dari tombol di browser). Kalau saat dijalankan
// jumlahnya sudah lain (ada yang Inbound / Bin to Bin ke STAGE di antaranya), batalkan: yang
// dijalankan harus sama dengan yang sudah dilihat.
$expectedCount = null;

if (IS_CLI) {
    $options  = getopt('', ['execute', 'user:']);
    $execute  = isset($options['execute']);
    $username = trim((string) ($options['user'] ?? 'admin'));

    $user = (new UsersModel($conn))->findByUsername($username);
    if (!$user || !(int) $user['is_active']) {
        fwrite(STDERR, "User '$username' tidak ada atau nonaktif. Pakai --user=<username user aktif>." . PHP_EOL);
        exit(1);
    }
    if (!canAccess($user['role'], 'outbound')) {
        fwrite(STDERR, "User '$username' (role {$user['role']}) tidak punya akses Outbound." . PHP_EOL);
        exit(1);
    }
} else {
    // Browser: hanya admin (role yang punya menu User). Teks biasa, seperti TransactionPrint.php.
    $user = currentUser();
    if ($user === null) {
        http_response_code(401);
        header('Content-Type: text/plain; charset=utf-8');
        exit('Sesi login habis. Login dulu sebagai admin di aplikasi WMS RMPM, lalu buka ulang halaman ini.');
    }
    if (!canAccess($user['role'], 'user')) {
        http_response_code(403);
        header('Content-Type: text/plain; charset=utf-8');
        exit('Hanya admin yang boleh menjalankan script ini.');
    }

    $execute = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && ($_POST['execute'] ?? '') === '1';
    if ($execute) {
        $expectedCount = (int) ($_POST['expected'] ?? -1);
    }

    header('Content-Type: text/html; charset=utf-8');
    echo "<!doctype html><html lang=\"id\"><head><meta charset=\"utf-8\">"
       . "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
       . "<title>Outbound STAGE</title></head><body><pre>\n";
}

$userId = (int) $user['id'];

out('OUTBOUND SEMUA STOK DI ' . SOURCE_BIN . ' (pallet penuh)');
out('Tujuan   : ' . DESTINATION);
out('Remark   : ' . LEDGER_REMARK);
out('Mode     : ' . ($execute ? 'SUNGGUHAN (disimpan)' : 'SIMULASI (tidak ada yang disimpan)'));
out('Pelaku   : ' . $user['username'] . ' (id ' . $userId . ')');
out('Waktu    : ' . date('Y-m-d H:i:s'));

// -----------------------------------------------------------------------------------------
// 2. Outbound, di dalam satu DB transaction
// -----------------------------------------------------------------------------------------

try {
    $conn->beginTransaction();

    // Kunci semua pallet STAGE (FOR UPDATE), supaya isinya tidak berubah di tengah jalan.
    // Operator yang sedang Outbound / Bin to Bin pallet yang sama menunggu sampai selesai.
    $stmt = $conn->prepare(
        'SELECT s.item_code, s.exp_date, s.pallet_number, s.bin, s.qty_actual, s.qty_sap,
                m.description, m.uom_fisik, m.uom_sap
         FROM stock s
         JOIN material_master m ON m.item_code = s.item_code
         WHERE s.bin = :bin AND s.qty_actual > 0
         ORDER BY s.item_code, s.exp_date, s.pallet_number
         FOR UPDATE'
    );
    $stmt->execute([':bin' => SOURCE_BIN]);
    $pallets = $stmt->fetchAll(PDO::FETCH_ASSOC);

    if ($expectedCount !== null && $expectedCount !== count($pallets)) {
        throw new Exception('Data berubah sejak simulasi (' . $expectedCount . ' pallet -> ' . count($pallets)
            . ' pallet). Buka ulang halaman ini untuk simulasi baru.');
    }

    if (!$pallets) {
        $conn->rollBack();
        out();
        out('Tidak ada pallet berisi di ' . SOURCE_BIN . '. Tidak ada yang dikeluarkan.');
        finish(0);
    }

    $transactionCode = generateTxnId($conn, 'OUTBOUND');

    foreach ($pallets as $p) {
        // Ambil semua isi pallet. Angka dikirim apa adanya dari database (string DECIMAL),
        // jadi hasil UPDATE tepat 0, tanpa sisa pembulatan.
        $stock = new Stock($conn);
        $stock->setItemCode($p['item_code']);
        $stock->setExpDate($p['exp_date']);
        $stock->setPalletNumber($p['pallet_number']);
        $stock->setQtyActual($p['qty_actual']);
        $stock->setQtySap($p['qty_sap']);

        if (!$stock->stockout()) {
            throw new Exception("Stok pallet {$p['pallet_number']} ({$p['item_code']}, exp {$p['exp_date']}) tidak cukup");
        }

        $transaction = new Transactions($conn);
        $transaction->setTransactionCode($transactionCode);
        $transaction->setTransactionType('OUTBOUND');
        $transaction->setItemCode($p['item_code']);
        $transaction->setExpDate($p['exp_date']);
        $transaction->setPalletNumber($p['pallet_number']);
        $transaction->setQtyActual($p['qty_actual']);
        $transaction->setQtySap($p['qty_sap']);
        $transaction->setSourceBin($p['bin']);
        $transaction->setDestination(DESTINATION);
        $transaction->setUserId($userId);
        $transaction->setRemark(LEDGER_REMARK);
        $transaction->save();
    }

    if ($execute) {
        $conn->commit();
    } else {
        $conn->rollBack();
    }

} catch (Throwable $e) {
    // Rollback DULU, baru tulis pesan.
    if ($conn->inTransaction()) {
        $conn->rollBack();
    }
    fail($e->getMessage());
}

// -----------------------------------------------------------------------------------------
// 3. Laporan
// -----------------------------------------------------------------------------------------

// Ringkasan per material (qty dijumlah per item, karena UoM tiap item bisa beda).
$summary = [];
foreach ($pallets as $p) {
    $code = $p['item_code'];
    $summary[$code] ??= [
        'description' => $p['description'], 'uom_fisik' => $p['uom_fisik'], 'uom_sap' => $p['uom_sap'],
        'pallets' => 0, 'qty' => 0.0, 'qty_sap' => 0.0,
    ];
    $summary[$code]['pallets']++;
    $summary[$code]['qty'] += (float) $p['qty_actual'];
    $summary[$code]['qty_sap'] += (float) $p['qty_sap'];
}

out();
out('RINGKASAN PER MATERIAL (' . count($summary) . ' material, ' . count($pallets) . ' pallet)');
out(col('Item code', 11) . col('Deskripsi', 42) . rcol('Pallet', 6) . rcol('Qty', 14) . '  ' . col('UoM', 6)
    . rcol('Qty SAP', 18) . '  ' . 'UoM SAP');
foreach ($summary as $code => $row) {
    out(col($code, 11) . col($row['description'], 42) . rcol($row['pallets'], 6)
        . rcol(formatNumber($row['qty']), 14) . '  ' . col($row['uom_fisik'], 6)
        . rcol(formatQtySap($row['qty_sap']), 18) . '  ' . $row['uom_sap']);
}

out();
out('DETAIL');
out(rcol('No', 4) . '  ' . col('Item code', 11) . col('Exp', 12) . rcol('Pallet', 6)
    . rcol('Qty', 14) . '  ' . col('UoM', 6) . rcol('Qty SAP', 18) . '  ' . 'UoM SAP');
foreach ($pallets as $i => $p) {
    out(rcol($i + 1, 4) . '  ' . col($p['item_code'], 11) . col($p['exp_date'], 12) . rcol($p['pallet_number'], 6)
        . rcol(formatNumber($p['qty_actual']), 14) . '  ' . col($p['uom_fisik'], 6)
        . rcol(formatQtySap($p['qty_sap']), 18) . '  ' . $p['uom_sap']);
}

out();
if ($execute) {
    out('SELESAI. ' . count($pallets) . ' pallet di ' . SOURCE_BIN . ' dikeluarkan (' . DESTINATION . '). Kode transaksi: ' . $transactionCode);
    out('Hapus file scripts/outbound_stage.php sekarang.');
    finish(0);
}

out('SIMULASI SELESAI, tidak ada yang disimpan.');
out('Kalau dijalankan sekarang: ' . count($pallets) . ' pallet di ' . SOURCE_BIN . ' dikeluarkan, kode transaksi ' . $transactionCode . '.');

if (IS_CLI) {
    out('Jalankan sungguhan: php scripts/outbound_stage.php --execute' . ($username !== 'admin' ? ' --user=' . $username : ''));
    finish(0);
}

// Browser: tombol POST. Cookie sesi SameSite=Lax tidak ikut di POST dari situs lain, jadi
// tombol ini tidak bisa "dipencet" dari halaman luar (CSRF).
finish(0,
    '<form method="post">'
    . '<input type="hidden" name="execute" value="1">'
    . '<input type="hidden" name="expected" value="' . count($pallets) . '">'
    . '<button type="submit">Jalankan sungguhan: outbound ' . count($pallets) . ' pallet di ' . e(SOURCE_BIN) . '</button>'
    . '</form>'
);
