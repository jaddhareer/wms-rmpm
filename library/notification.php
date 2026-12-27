<?php

// Notifikasi ke HP/laptop. Penerimanya semua role yang punya aksinya di ROLE_ACTIONS:
//   notifyTransaction() -> 'notify-transaction' (admin & operator). Dipanggil Inbound.php, Outbound.php,
//                          ReturController.php, dan Submit Picking List.
//   notifyPickingList() -> 'notify-picking' (operator). Dipanggil saat picking list dibuat.
// Keduanya dipanggil SETELAH commit(). Pembuatnya sendiri tidak dinotifikasi.
// Bin to Bin (MUTASI) sengaja tidak memberi notifikasi (keputusan Hariri).

// Kunci identitas server, dibuat sekali saat pertama kali dibutuhkan.
function pushKeys(PushSubscription $model): array {
    $keys = $model->findKeys();
    if (!$keys) {
        $new = WebPush::createKeys();
        $model->saveKeys($new['public'], $new['private']);
        $keys = $model->findKeys();
    }
    return $keys;
}

// Kirim satu pesan ke daftar perangkat. Perangkat yang sudah tidak ada dihapus dari daftar.
// Mengembalikan jumlah perangkat yang berhasil.
function sendPush(PDO $conn, array $subscriptions, array $message): int {
    $model = new PushSubscription($conn);
    $keys = pushKeys($model);
    $push = new WebPush($keys['public_key'], $keys['private_key'], 'https://' . ($_SERVER['HTTP_HOST'] ?? 'localhost'));

    $sent = 0;
    foreach ($push->send($subscriptions, $message) as $id => $status) {
        if ($status === 404 || $status === 410) {
            $model->deleteById($id);
        }
        $sent += $status >= 200 && $status < 300 ? 1 : 0;
    }
    return $sent;
}

// Satu dokumen transaksi = satu notifikasi.
function notifyTransaction(PDO $conn, string $transactionCode, int $actorId): void {
    queuePush($conn, 'notify-transaction', $actorId, $transactionCode,
        fn() => transactionMessage($transactionCode, (new Transactions($conn))->findByCode($transactionCode)));
}

function notifyPickingList(PDO $conn, int $listId, int $actorId): void {
    queuePush($conn, 'notify-picking', $actorId, "picking list $listId", function () use ($conn, $listId) {
        $picking = new PickingList($conn);
        return pickingListMessage($picking->findById($listId), $picking->findItems($listId));
    });
}

// Jadwalkan pengiriman. $buildMessage hanya dijalankan kalau ada penerimanya.
// Dikirim setelah respons terkirim, jadi operator tidak menunggu layanan push. Gagal mengirim (internet mati, tabel belum dibuat) hanya dicatat di log PHP:
// datanya sudah tersimpan dan tidak boleh ikut gagal.
function queuePush(PDO $conn, string $action, int $actorId, string $label, callable $buildMessage): void {
    register_shutdown_function(function () use ($conn, $action, $actorId, $label, $buildMessage) {
        finishResponse();
        try {
            $roles = array_values(array_filter(array_keys(ROLE_PAGES), fn($role) => canDo($role, $action)));
            $recipients = (new PushSubscription($conn))->findRecipients($roles, $actorId);
            if ($recipients) {
                sendPush($conn, $recipients, $buildMessage());
            }
        } catch (Throwable $e) {
            error_log("Notifikasi $label gagal: " . $e->getMessage());
        }
    });
}

// Tutup respons ke browser, script tetap berjalan. Caranya tergantung server:
// PHP-FPM dan LiteSpeed punya fungsi sendiri, Apache (XAMPP) cukup diberi tahu panjang isinya.
function finishResponse(): void {
    ignore_user_abort(true);
    if (function_exists('fastcgi_finish_request')) {
        fastcgi_finish_request();
        return;
    }
    if (function_exists('litespeed_finish_request')) {
        litespeed_finish_request();
        return;
    }
    if (!headers_sent() && ob_get_level() === 1 && !ini_get('zlib.output_compression')) {
        header('Content-Length: ' . ob_get_length());
    }
    while (ob_get_level() > 0) {
        ob_end_flush();
    }
    flush();
}

// "SODIUM CITRATE +2 material lain"
function materialSummary(array $rows): string {
    $materials = array_values(array_unique(array_column($rows, 'description')));
    $others = count($materials) - 1;
    return mb_strimwidth((string) $materials[0], 0, 100, '...') . ($others > 0 ? " +$others material lain" : '');
}

// Isi notifikasi. page + params = halaman aplikasi yang dibuka saat notifikasi diklik (router.js),
// tag = notifikasi dengan tag sama saling menggantikan. Contoh:
//   OUTBOUND ke FERMENTASI
//   SODIUM CITRATE +2 material lain, 5 pallet
//   oleh Budi (RMPMOB26120024)
function transactionMessage(string $code, array $rows): array {
    $head = $rows[0]; // jenis, user, dan asal/tujuan dokumen sama di semua baris
    $title = match ($head['transaction_type']) {
        'INBOUND'  => 'INBOUND dari ' . $head['source'],
        'OUTBOUND' => 'OUTBOUND ke ' . $head['destination'],
        'RETUR'    => 'RETUR dari ' . $head['source'],
        default    => $head['transaction_type'],
    };

    // Unit tidak utuh pada RETUR = beberapa baris untuk pallet yang sama, jadi dihitung per pallet.
    $pallets = count(array_unique(array_map(fn($r) => palletKey($r['item_code'], $r['exp_date'], $r['pallet_number']), $rows)));

    return [
        'title'  => mb_strimwidth($title, 0, 100, '...'),
        'body'   => materialSummary($rows) . ", $pallets pallet\noleh {$head['user_name']} ($code)",
        'tag'    => $code,
        'page'   => 'transactions',
        'params' => ['code' => $code],
    ];
}

// Mis.
//   PICKING LIST BARU ke FERMENTASI
//   SODIUM CITRATE +2 material lain
//   Pengiriman 28/12/2026 (RMPMPL26120012)
function pickingListMessage(array $list, array $items): array {
    return [
        'title'  => 'PICKING LIST BARU ke ' . $list['destination'],
        'body'   => materialSummary($items) . "\nPengiriman " . date('d/m/Y', strtotime($list['delivery_date'])) . " ({$list['list_code']})",
        'tag'    => $list['list_code'],
        'page'   => 'pickinglist',
        'params' => ['id' => (string) $list['id']],
    ];
}
