<?php

// SQL untuk notifikasi transaksi: perangkat yang terdaftar dan kunci identitas server.

class PushSubscription {
    public function __construct(private PDO $conn) {}

    // Perangkat yang sama mendaftar lagi (mis. dipakai admin lain) -> pindah ke user yang sekarang.
    // Mengembalikan id langganan.
    public function save(int $userId, string $endpoint, string $p256dh, string $auth): int {
        $stmt = $this->conn->prepare('INSERT INTO push_subscriptions (user_id, endpoint, endpoint_hash, p256dh, auth)
            VALUES (:user_id, :endpoint, :endpoint_hash, :p256dh, :auth)
            ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), user_id = VALUES(user_id), p256dh = VALUES(p256dh), auth = VALUES(auth)');
        $stmt->execute([
            ':user_id'       => $userId,
            ':endpoint'      => $endpoint,
            ':endpoint_hash' => hash('sha256', $endpoint),
            ':p256dh'        => $p256dh,
            ':auth'          => $auth,
        ]);
        return (int) $this->conn->lastInsertId();
    }

    public function deleteByEndpoint(string $endpoint): void {
        $this->conn->prepare('DELETE FROM push_subscriptions WHERE endpoint_hash = ?')
            ->execute([hash('sha256', $endpoint)]);
    }

    public function deleteById(int $id): void {
        $this->conn->prepare('DELETE FROM push_subscriptions WHERE id = ?')->execute([$id]);
    }

    // Perangkat milik user aktif dengan salah satu role ini, kecuali milik $exceptUserId.
    // Role & status dibaca saat mengirim, jadi admin yang dinonaktifkan langsung berhenti menerima.
    public function findRecipients(array $roles, int $exceptUserId): array {
        if (!$roles) {
            return [];
        }
        $marks = implode(', ', array_fill(0, count($roles), '?'));
        $stmt = $this->conn->prepare("SELECT p.id, p.endpoint, p.p256dh, p.auth
            FROM push_subscriptions p
            JOIN users u ON u.id = p.user_id
            WHERE u.is_active = 1 AND u.role IN ($marks) AND u.id <> ?");
        $stmt->execute([...$roles, $exceptUserId]);
        return $stmt->fetchAll(PDO::FETCH_ASSOC);
    }

    // ['public_key', 'private_key'] atau false kalau belum pernah dibuat.
    public function findKeys(): array|false {
        return $this->conn->query('SELECT public_key, private_key FROM push_keys WHERE id = 1')->fetch(PDO::FETCH_ASSOC);
    }

    // IGNORE: dua request bersamaan -> yang pertama menang, pemanggil lalu membaca ulang findKeys().
    public function saveKeys(string $publicKey, string $privateKey): void {
        $this->conn->prepare('INSERT IGNORE INTO push_keys (id, public_key, private_key) VALUES (1, ?, ?)')
            ->execute([$publicKey, $privateKey]);
    }
}
