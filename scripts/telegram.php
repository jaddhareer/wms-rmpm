<?php
if (!function_exists('curl_init')) exit('cURL belum aktif');
$ch = curl_init('https://api.telegram.org/');
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_CONNECTTIMEOUT => 5,
    CURLOPT_TIMEOUT => 10,
]);
curl_exec($ch);
$kode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
echo $kode > 0 ? "BISA, kode $kode" : 'GAGAL: ' . curl_error($ch);