<?php

// Mendaftarkan perangkat untuk notifikasi transaksi.
//   GET  ?action=key          -> kunci publik server
//   POST ?action=subscribe    { endpoint, keys: { p256dh, auth }, test: true/false }
//                             test = kirim notifikasi percobaan ke perangkat ini
//   POST ?action=unsubscribe  { endpoint }  (cukup login: HP yang kini dipakai role tanpa notifikasi)

header('Content-Type: application/json');

require_once dirname(__DIR__) . '/config/bootstrap.php';

$userId = requireLogin();
$route  = $_SERVER['REQUEST_METHOD'] . ' ' . sanitize($_GET['action'] ?? '');

$db = new Database();
$conn = $db->getConnection();
$model = new PushSubscription($conn);

try {
    if ($route === 'POST unsubscribe') {
        $model->deleteByEndpoint((string) (readJsonBody()['endpoint'] ?? ''));
        jsonResponse(['success' => true]);
    }

    $role = currentUser()['role'];
    if (!canDo($role, 'notify-transaction')) {
        jsonResponse(['success' => false, 'error' => 'Role Anda tidak menerima notifikasi'], 403);
    }

    if ($route === 'GET key') {
        jsonResponse(['success' => true, 'key' => pushKeys($model)['public_key']]);
    }

    if ($route === 'POST subscribe') {
        $data     = readJsonBody();
        $endpoint = (string) ($data['endpoint'] ?? '');
        $p256dh   = (string) ($data['keys']['p256dh'] ?? '');
        $auth     = (string) ($data['keys']['auth'] ?? '');

        if (!WebPush::isValidEndpoint($endpoint) || !WebPush::isValidKeys($p256dh, $auth)) {
            throw new Exception('Browser ini memakai layanan notifikasi yang tidak dikenal');
        }

        $id = $model->save($userId, $endpoint, $p256dh, $auth);

        $sent = null;
        if (($data['test'] ?? false) === true) {
            $sent = sendPush($conn, [['id' => $id, 'endpoint' => $endpoint, 'p256dh' => $p256dh, 'auth' => $auth]], [
                'title' => 'Notifikasi aktif',
                'body'  => 'Transaksi Inbound, Outbound, Retur' . (canDo($role, 'notify-picking') ? ', dan picking list baru' : '')
                    . ' akan muncul di perangkat ini.',
            ]) === 1;
        }
        jsonResponse(['success' => true, 'test_sent' => $sent]);
    }

    jsonResponse(['success' => false, 'error' => 'Aksi tidak dikenal'], 404);

} catch (Exception $e) {
    jsonResponse(['success' => false, 'error' => $e->getMessage()], 400);
}
