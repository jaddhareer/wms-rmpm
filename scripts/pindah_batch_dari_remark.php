<?php

// =========================================================================================
// SCRIPT SEKALI PAKAI: Pindahkan kode batch dari kolom remark ke kolom batch di tabel stock.
// Simpan di folder scripts/ (mis. scripts/pindah_batch_dari_remark.php).
// HAPUS file ini setelah selesai dipakai.
// =========================================================================================
//
// Perilaku identik dengan Edit di popup detail Stock Overview (controller/StockRemark.php):
//   - Hanya memproses pallet berisi (qty_actual > 0) yang kolom batch-nya masih kosong
//     dan kolom remark-nya memuat kode batch berpola AB12CD1234 (2 huruf, 2 angka, 2 huruf, 4 angka).
//   - Remark yang tidak memiliki pola tersebut diabaikan (batch & remark dibiarkan apa adanya).
//   - Kode batch dipindah ke stock.batch (huruf besar) dan dihapus dari stock.remark.
//     Jika remark hanya berisi kode batch, remark dikosongkan (''). Jika ada catatan lain
//     di remark, catatan itu tetap dipertahankan.
//   - Ledger (transactions): SATU dokumen MUTASI (generateTxnId) untuk seluruh proses.
//     Per pallet yang berubah ditulis 2 baris snapshot (sama persis dengan StockRemark.php):
//       1. Baris remark: source_bin = destination_bin = bin pallet, batch = lama (null),
//          remark = "Remark stok dihapus" atau "Remark stok: <sisa catatan>".
//       2. Baris batch : source_bin = destination_bin = bin pallet, batch = <batch baru>,
//          remark = "Batch stok: <batch baru>".
//     Karena bin & qty tidak berubah, replay okupansi di Dashboard::occupancyTrend() tetap cocok.
//   - Semua atau tidak sama sekali: satu DB transaction. Satu baris gagal -> rollback semua.
//
// Cara menjalankan (pilih salah satu):
//   CLI     : php scripts/pindah_batch_dari_remark.php                   -> SIMULASI (tidak disimpan)
//             php scripts/pindah_batch_dari_remark.php --execute         -> jalankan sungguhan
//             tambah --user=<username> untuk pelaku di ledger (default: admin)
//   Browser : login dulu sebagai admin di aplikasi, lalu buka
//             http://<host>/wms-rmpm/scripts/pindah_batch_dari_remark.php
//             -> SIMULASI + tombol "Jalankan sungguhan" di bawahnya. Pelaku = admin yang login.

require_once dirname(__DIR__) . '/config/bootstrap.php';

// Pola kode batch: 2 huruf, 2 angka, 2 huruf, 4 angka (mis. DE26AN0062, AB12CD1234).
const BATCH_PATTERN = '/\b([A-Z]{2}\d{2}[A-Z]{2}\d{4})\b/i';

const IS_CLI = PHP_SAPI === 'cli';

function out(string $line = ''): void {
    echo IS_CLI ? $line . PHP_EOL : e($line) . "\n";
}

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

function col($value, int $width): string {
    $text = (string) $value;
    $len  = mb_strlen($text);
    return $len >= $width ? $text : $text . str_repeat(' ', $width - $len);
}

function rcol($value, int $width): string {
    $text = (string) $value;
    $len  = mb_strlen($text);
    return $len >= $width ? $text : str_repeat(' ', $width - $len) . $text;
}

// Ambil kode batch dari remark. Mengembalikan [batchBaru, remarkBaru] atau null jika tidak cocok.
function extractBatchFromRemark(string $remark): ?array {
    if (!preg_match(BATCH_PATTERN, $remark, $matches)) {
        return null;
    }

    $batch = strtoupper($matches[1]);

    // Hapus kode batch dari remark, rapikan spasi / pemisah sisa di awal/akhir.
    $rest = preg_replace(BATCH_PATTERN, '', $remark, 1);
    $rest = preg_replace('/\s+/', ' ', (string) $rest);
    $newRemark = trim((string) $rest, " \t\n\r\0\x0B-,;/|:");

    return [$batch, $newRemark];
}

// Satu baris ledger MUTASI, sama persis dengan saveMutasi() di controller/StockRemark.php.
function saveMutasi(
    PDO $conn,
    string $code,
    int $userId,
    array $pallet,
    string $remark,
    ?string $batch = null
): void {
    $ledger = new Transactions($conn);
    $ledger->setTransactionCode($code);
    $ledger->setTransactionType('MUTASI');
    $ledger->setItemCode($pallet['item_code']);
    $ledger->setExpDate($pallet['exp_date']);
    $ledger->setPalletNumber($pallet['pallet_number']);
    $ledger->setBatch($batch ?? ($pallet['batch'] ?? null));
    $ledger->setQtyActual($pallet['qty_actual']);
    $ledger->setQtySap($pallet['qty_sap']);
    $ledger->setSource('Warehouse RMPM');
    $ledger->setSourceBin($pallet['bin']);
    $ledger->setDestination('Warehouse RMPM');
    $ledger->setDestinationBin($pallet['bin']);
    $ledger->setUserId($userId);
    $ledger->setRemark($remark);
    $ledger->save();
}

// -----------------------------------------------------------------------------------------
// 1. Mode (simulasi / sungguhan) dan user pelaku
// -----------------------------------------------------------------------------------------

set_time_limit(300);

$db = new Database();
$conn = $db->getConnection();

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
    if (!canAccess($user['role'], 'stock') || !canDo($user['role'], 'edit-batch')) {
        fwrite(STDERR, "User '$username' (role {$user['role']}) tidak punya akses edit-batch." . PHP_EOL);
        exit(1);
    }
} else {
    $user = currentUser();
    if ($user === null) {
        http_response_code(401);
        header('Content-Type: text/plain; charset=utf-8');
        exit('Sesi login habis. Login dulu sebagai admin di aplikasi WMS RMPM, lalu buka ulang halaman ini.');
    }
    if (!canAccess($user['role'], 'user') || !canDo($user['role'], 'edit-batch')) {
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
       . "<title>Pindah Batch dari Remark</title></head><body><pre>\n";
}

$userId = (int) $user['id'];

out('PINDAH BATCH DARI REMARK KE FIELD BATCH (MUTASI)');
out('Pola     : AB12CD1234 (2 huruf, 2 angka, 2 huruf, 4 angka)');
out('Mode     : ' . ($execute ? 'SUNGGUHAN (disimpan)' : 'SIMULASI (tidak ada yang disimpan)'));
out('Pelaku   : ' . $user['username'] . ' (id ' . $userId . ')');
out('Waktu    : ' . date('Y-m-d H:i:s'));

// -----------------------------------------------------------------------------------------
// 2. Proses di dalam satu DB transaction
// -----------------------------------------------------------------------------------------

$updated       = [];
$skippedNoCode = [];
$skippedFilled = 0;
$transactionCode = '';

try {
    $conn->beginTransaction();

    // Kunci semua pallet berisi yang memiliki remark (FOR UPDATE).
    $stmt = $conn->query(
        "SELECT s.item_code, s.exp_date, s.pallet_number, s.batch, s.bin,
                s.qty_actual, s.qty_sap, s.remark, m.description
         FROM stock s
         JOIN material_master m ON m.item_code = s.item_code
         WHERE s.qty_actual > 0
           AND s.remark IS NOT NULL
           AND TRIM(s.remark) <> ''
         ORDER BY s.item_code ASC, s.exp_date ASC, s.pallet_number ASC
         FOR UPDATE"
    );
    $pallets = $stmt->fetchAll(PDO::FETCH_ASSOC);

    $candidates = [];
    foreach ($pallets as $p) {
        $oldBatch  = trim((string) ($p['batch'] ?? ''));
        $oldRemark = trim((string) ($p['remark'] ?? ''));

        if ($oldBatch !== '') {
            $skippedFilled++;
            continue;
        }

        $extracted = extractBatchFromRemark($oldRemark);
        if ($extracted === null) {
            $skippedNoCode[] = $p;
            continue;
        }

        [$newBatch, $newRemark] = $extracted;
        if (mb_strlen($newBatch) > 100) {
            $skippedNoCode[] = $p;
            continue;
        }

        $candidates[] = [
            'pallet'     => $p,
            'new_batch'  => $newBatch,
            'old_remark' => $oldRemark,
            'new_remark' => $newRemark,
        ];
    }

    if ($expectedCount !== null && $expectedCount !== count($candidates)) {
        throw new Exception('Data berubah sejak simulasi (' . $expectedCount . ' pallet -> ' . count($candidates)
            . ' pallet). Buka ulang halaman ini untuk simulasi baru.');
    }

    if (!$candidates) {
        $conn->rollBack();
        out();
        out('Tidak ada pallet yang perlu dipindahkan batch-nya.');
        out('Dilewati (batch sudah terisi)        : ' . $skippedFilled);
        out('Dilewati (remark tanpa pola batch)   : ' . count($skippedNoCode));
        finish(0);
    }

    $transactionCode = generateTxnId($conn, 'MUTASI');

    foreach ($candidates as $item) {
        $p         = $item['pallet'];
        $newBatch  = $item['new_batch'];
        $newRemark = $item['new_remark'];

        $stock = new Stock($conn);
        $stock->setItemCode($p['item_code']);
        $stock->setExpDate($p['exp_date']);
        $stock->setPalletNumber($p['pallet_number']);

        // 1. Update remark & catat baris ledger remark (identik dengan StockRemark.php).
        $stock->setRemark($newRemark);
        $stock->updateRemark();

        $stockRemarkText = $newRemark !== '' ? "Remark stok: $newRemark" : 'Remark stok dihapus';
        saveMutasi($conn, $transactionCode, $userId, $p, $stockRemarkText);

        // 2. Update batch & catat baris ledger batch (identik dengan StockRemark.php).
        $stock->setBatch($newBatch);
        $stock->updateBatch();

        $batchRemarkText = "Batch stok: $newBatch";
        saveMutasi($conn, $transactionCode, $userId, $p, $batchRemarkText, $newBatch);

        $updated[] = $item;
    }

    if ($execute) {
        $conn->commit();
    } else {
        $conn->rollBack();
    }

} catch (Throwable $e) {
    if ($conn->inTransaction()) {
        $conn->rollBack();
    }
    fail($e->getMessage());
}

// -----------------------------------------------------------------------------------------
// 3. Laporan
// -----------------------------------------------------------------------------------------

out();
out('RINGKASAN');
out('Akan/sudah diperbarui              : ' . count($updated) . ' pallet (' . (count($updated) * 2) . ' baris MUTASI di ledger)');
out('Dilewati (batch sudah terisi)      : ' . $skippedFilled . ' pallet');
out('Dilewati (remark tanpa pola batch) : ' . count($skippedNoCode) . ' pallet');

out();
out('DETAIL PALLET YANG DIPERBARUI');
out(rcol('No', 4) . '  ' . col('Item code', 11) . col('Exp', 12) . rcol('Pallet', 6) . '  '
    . col('Bin', 12) . col('Batch baru', 13) . col('Remark lama', 24) . 'Remark baru');
foreach ($updated as $i => $item) {
    $p = $item['pallet'];
    out(rcol($i + 1, 4) . '  ' . col($p['item_code'], 11) . col($p['exp_date'], 12)
        . rcol($p['pallet_number'], 6) . '  ' . col($p['bin'], 12)
        . col($item['new_batch'], 13) . col($item['old_remark'], 24)
        . ($item['new_remark'] !== '' ? $item['new_remark'] : '(kosong)'));
}

if ($skippedNoCode) {
    out();
    out('CONTOH REMARK YANG DIABAIKAN (tidak cocok pola AB12CD1234, maks 50 baris ditampilkan)');
    foreach (array_slice($skippedNoCode, 0, 50) as $p) {
        out('  ' . col($p['item_code'], 11) . col($p['exp_date'], 12)
            . rcol($p['pallet_number'], 6) . '  ' . $p['remark']);
    }
}

out();
if ($execute) {
    out('SELESAI. ' . count($updated) . ' pallet diperbarui. Kode transaksi MUTASI: ' . $transactionCode);
    out('Hapus file scripts/pindah_batch_dari_remark.php sekarang.');
    finish(0);
}

out('SIMULASI SELESAI, tidak ada yang disimpan.');
out('Kalau dijalankan sekarang: ' . count($updated) . ' pallet diperbarui, kode transaksi ' . $transactionCode . '.');

if (IS_CLI) {
    out('Jalankan sungguhan: php scripts/pindah_batch_dari_remark.php --execute' . ($username !== 'admin' ? ' --user=' . $username : ''));
    finish(0);
}

finish(0,
    '<form method="post">'
    . '<input type="hidden" name="execute" value="1">'
    . '<input type="hidden" name="expected" value="' . count($updated) . '">'
    . '<button type="submit">Jalankan sungguhan: perbarui ' . count($updated) . ' pallet</button>'
    . '</form>'
);