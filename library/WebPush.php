<?php

// Mengirim notifikasi ke browser/HP (standar Web Push), tanpa Composer.
//
// Server kita tidak bisa menghubungi HP langsung. Pesan dititipkan ke layanan push milik pembuat
// browser (Chrome = Google, iPhone = Apple, Firefox = Mozilla), yang meneruskannya ke HP walau
// web sedang ditutup. Dua hal yang disyaratkan standarnya:
//   1. VAPID (RFC 8292): pesan ditandatangani, supaya hanya server ini yang bisa mengirim ke perangkat itu.
//   2. Enkripsi (RFC 8291): isi pesan dikunci dengan kunci perangkat, jadi layanan push tidak bisa membacanya.

class WebPush {
    private const CONNECT_TIMEOUT = 3; // detik
    private const TIMEOUT = 8;
    private const TTL = 86400;         // HP sedang mati: pesan disimpan paling lama sehari

    // Awalan DER untuk kunci publik P-256. Ditambah 65 byte titik kunci = kunci yang dikenali OpenSSL.
    private const P256_PREFIX = '3059301306072a8648ce3d020106082a8648ce3d030107034200';

    // $subject = kontak pengirim yang diminta standar VAPID, di sini alamat web-nya.
    public function __construct(
        private string $publicKey,
        private string $privateKey,
        private string $subject
    ) {}

    // Pasangan kunci baru: ['public' => base64url, 'private' => PEM].
    public static function createKeys(): array {
        $key = self::newKey();
        if (!openssl_pkey_export($key, $pem, null, self::keyOptions())) {
            throw new Exception('Kunci notifikasi gagal dibuat: ' . openssl_error_string());
        }
        return ['public' => self::encode(self::publicPoint($key)), 'private' => $pem];
    }

    // Hanya layanan push yang dikenal. Tanpa ini, server bisa disuruh mengirim request ke alamat mana pun.
    public static function isValidEndpoint(string $endpoint): bool {
        $url = parse_url($endpoint);
        return strlen($endpoint) <= 1000
            && ($url['scheme'] ?? '') === 'https'
            && !isset($url['port']) && !isset($url['user'])
            && preg_match('/^(fcm\.googleapis\.com|([a-z0-9-]+\.)+(push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com))$/i', $url['host'] ?? '') === 1;
    }

    // Kunci publik perangkat = 65 byte diawali 0x04, auth = 16 byte.
    public static function isValidKeys(string $p256dh, string $auth): bool {
        $point = self::decode($p256dh);
        return strlen($point) === 65 && $point[0] === "\x04" && strlen(self::decode($auth)) === 16
            && openssl_pkey_get_public(self::pointToPem($point)) !== false;
    }

    // Kirim pesan yang sama ke banyak perangkat sekaligus (paralel).
    // Mengembalikan [id langganan => status HTTP]. 201 = diterima, 404/410 = perangkat sudah tidak ada,
    // 0 = layanan push tidak bisa dihubungi.
    public function send(array $subscriptions, array $message): array {
        $payload = json_encode($message, JSON_UNESCAPED_UNICODE);
        $multi = curl_multi_init();
        $handles = [];
        $result = [];

        foreach ($subscriptions as $sub) {
            try {
                $body = $this->encrypt($payload, self::decode($sub['p256dh']), self::decode($sub['auth']));
                $authorization = $this->authorization($sub['endpoint']);
            } catch (Throwable $e) {
                error_log('Notifikasi: ' . $e->getMessage());
                $result[$sub['id']] = 0;
                continue; // satu perangkat bermasalah tidak menggagalkan yang lain
            }

            $curl = curl_init($sub['endpoint']);
            curl_setopt_array($curl, [
                CURLOPT_POST           => true,
                CURLOPT_POSTFIELDS     => $body,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_CONNECTTIMEOUT => self::CONNECT_TIMEOUT,
                CURLOPT_TIMEOUT        => self::TIMEOUT,
                CURLOPT_HTTPHEADER     => [
                    'Authorization: ' . $authorization,
                    'Content-Type: application/octet-stream',
                    'Content-Encoding: aes128gcm',
                    'TTL: ' . self::TTL,
                    'Urgency: high',
                ],
            ]);
            curl_multi_add_handle($multi, $curl);
            $handles[$sub['id']] = $curl;
        }

        do {
            $status = curl_multi_exec($multi, $running);
            if ($running) {
                curl_multi_select($multi, 1);
            }
        } while ($running && $status === CURLM_OK);

        // Hasil per request (termasuk errno) baru terbaca setelah antrean pesannya diambil.
        while (curl_multi_info_read($multi)) {}

        foreach ($handles as $id => $curl) {
            $code = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
            if ($code < 200 || $code >= 300) {
                error_log("Notifikasi: perangkat $id dibalas HTTP $code " . curl_error($curl) . ' '
                    . substr((string) curl_multi_getcontent($curl), 0, 200));
            }
            $result[$id] = $code;
            curl_multi_remove_handle($multi, $curl);
        }
        return $result;
    }

    // Isi pesan terenkripsi (aes128gcm). Kunci sementara baru untuk setiap pesan.
    private function encrypt(string $payload, string $devicePoint, string $auth): string {
        $localKey = self::newKey();
        $localPoint = self::publicPoint($localKey);

        $shared = openssl_pkey_derive(self::pointToPem($devicePoint), $localKey);
        if ($shared === false) {
            throw new Exception('kunci perangkat tidak valid');
        }

        $salt  = random_bytes(16);
        $ikm   = hash_hkdf('sha256', $shared, 32, "WebPush: info\0" . $devicePoint . $localPoint, $auth);
        $key   = hash_hkdf('sha256', $ikm, 16, "Content-Encoding: aes128gcm\0", $salt);
        $nonce = hash_hkdf('sha256', $ikm, 12, "Content-Encoding: nonce\0", $salt);

        // "\x02" = penanda potongan terakhir (pesan kita selalu satu potongan).
        $cipher = openssl_encrypt($payload . "\x02", 'aes-128-gcm', $key, OPENSSL_RAW_DATA, $nonce, $tag);

        return $salt . pack('N', 4096) . chr(65) . $localPoint . $cipher . $tag;
    }

    // Header Authorization: token bertanda tangan (JWT ES256), berlaku 12 jam untuk satu layanan push.
    private function authorization(string $endpoint): string {
        $token = self::encode(json_encode(['typ' => 'JWT', 'alg' => 'ES256'])) . '.'
            . self::encode(json_encode([
                'aud' => 'https://' . parse_url($endpoint, PHP_URL_HOST),
                'exp' => time() + 12 * 3600,
                'sub' => $this->subject,
            ], JSON_UNESCAPED_SLASHES));

        if (!openssl_sign($token, $der, $this->privateKey, OPENSSL_ALGO_SHA256)) {
            throw new Exception('tanda tangan gagal dibuat');
        }
        return 'vapid t=' . $token . '.' . self::encode(self::rawSignature($der)) . ', k=' . $this->publicKey;
    }

    // OpenSSL menulis tanda tangan sebagai DER (panjang berubah-ubah), JWT meminta r + s, masing-masing 32 byte.
    private static function rawSignature(string $der): string {
        $offset = 2;
        $raw = '';
        for ($i = 0; $i < 2; $i++) {
            $length = ord($der[$offset + 1]);
            $number = ltrim(substr($der, $offset + 2, $length), "\0");
            $raw .= str_pad($number, 32, "\0", STR_PAD_LEFT);
            $offset += 2 + $length;
        }
        return $raw;
    }

    private static function keyOptions(): array {
        return [
            'config'           => __DIR__ . '/openssl.cnf',
            'curve_name'       => 'prime256v1',
            'private_key_type' => OPENSSL_KEYTYPE_EC,
        ];
    }

    private static function newKey(): OpenSSLAsymmetricKey {
        $key = openssl_pkey_new(self::keyOptions());
        if ($key === false) {
            throw new Exception('Kunci notifikasi gagal dibuat: ' . openssl_error_string());
        }
        return $key;
    }

    // Kunci publik sebagai 65 byte: 0x04 + x + y.
    private static function publicPoint(OpenSSLAsymmetricKey $key): string {
        $ec = openssl_pkey_get_details($key)['ec'];
        return "\x04" . str_pad($ec['x'], 32, "\0", STR_PAD_LEFT) . str_pad($ec['y'], 32, "\0", STR_PAD_LEFT);
    }

    private static function pointToPem(string $point): string {
        return "-----BEGIN PUBLIC KEY-----\n"
            . chunk_split(base64_encode(hex2bin(self::P256_PREFIX) . $point), 64, "\n")
            . "-----END PUBLIC KEY-----\n";
    }

    private static function encode(string $bytes): string {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    private static function decode(string $text): string {
        return (string) base64_decode(strtr($text, '-_', '+/'));
    }
}
