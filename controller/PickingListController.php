<?php

// Picking List: daftar pallet yang harus diambil untuk satu pengiriman.
//
//   Semua role yang punya menu 'pickinglist':
//     GET  ?action=count                 -> jumlah daftar yang belum selesai (angka di menu)
//     GET  ?action=list                  -> daftar yang belum selesai, tanggal pengiriman terdekat dulu
//     GET  ?action=detail&id=1           -> satu daftar + permintaan + pallet-palletnya (urut bin)
//     GET  ?action=candidates&id=1&row=2 -> pallet pengganti untuk satu baris (item sama, urut exp)
//     POST ?action=check    { list_id, row_id, checked, qty, qty_reason }        simpan centang (stok belum berubah)
//     POST ?action=replace  { list_id, row_id, exp_date, pallet_number, reason } ganti pallet
//     POST ?action=submit   { list_id, taken_by, rows: [{ row_id, exp_date, pallet_number, qty, qty_reason, rest_open }] }
//          rest_open = true (hanya kalau qty kurang): sisanya tetap OPEN sebagai baris baru, palletnya dipilih lewat Ganti
//
//   Khusus aksi 'manage-picking' (admin, lihat ROLE_ACTIONS di helper.php):
//     POST ?action=suggest  { items: [{ item_code, unit, qty, allow_expired }], skip: [{ item_code, exp_date, pallet_number }] }
//          unit = 'fisik' (mis. Sak) atau 'sap' (mis. KG): satuan qty yang diminta
//          allow_expired = true: pallet lewat exp item ini ikut disarankan
//     POST ?action=create   { destination, delivery_date, note, items, skip }
//     POST ?action=close    { list_id }
//     GET  ?action=finished&page=1       -> daftar yang selesai / ditutup
//
// Submit = satu dokumen OUTBOUND biasa di ledger (library/outbound.php), jadi Histori dan Retur
// tetap jalan. Satu daftar bisa punya beberapa dokumen.

header('Content-Type: application/json');

require_once dirname(__DIR__) . '/config/bootstrap.php';

// Panjang teks. Catatan + "Diambil oleh" + kode daftar digabung jadi remark ledger (VARCHAR 255).
const PICKING_NOTE_MAX     = 150;
const PICKING_TAKEN_BY_MAX = 60;
const PICKING_REASON_MAX   = 150;
const PICKING_PER_PAGE     = 20;

class PickingListController {
    private $conn;
    private $picking;
    private $stock;
    private $userId;
    private $canManage;

    public function __construct(PDO $conn, int $userId, bool $canManage) {
        $this->conn      = $conn;
        $this->picking   = new PickingList($conn);
        $this->stock     = new Stock($conn);
        $this->userId    = $userId;
        $this->canManage = $canManage;
    }

    // =========================================================
    // Baca
    // =========================================================

    public function count(): void {
        jsonResponse(['success' => true, 'count' => $this->picking->countOpen()]);
    }

    public function listOpen(): void {
        // today dari server, supaya tanda "Hari ini" / "Terlambat" tidak tergantung jam HP.
        jsonResponse(['success' => true, 'today' => date('Y-m-d'), 'data' => $this->picking->findOpen()]);
    }

    public function listFinished(): void {
        $this->requireManage();

        $total      = $this->picking->countFinished();
        $totalPages = max(1, (int) ceil($total / PICKING_PER_PAGE));
        $page       = min(max(1, (int) ($_GET['page'] ?? 1)), $totalPages);

        $lists   = $this->picking->findFinished(PICKING_PER_PAGE, ($page - 1) * PICKING_PER_PAGE);
        $missing = $this->picking->findMissing(array_column($lists, 'id'));
        foreach ($lists as &$list) {
            $list['missing'] = $missing[$list['id']] ?? [];
        }
        unset($list);

        jsonResponse([
            'success'     => true,
            'data'        => $lists,
            'page'        => $page,
            'total'       => $total,
            'total_pages' => $totalPages,
        ]);
    }

    public function detail(): void {
        $list = $this->picking->findById((int) ($_GET['id'] ?? 0));
        if (!$list) {
            jsonResponse(['success' => false, 'error' => 'Picking list tidak ditemukan'], 404);
        }
        // Daftar yang sudah selesai hanya untuk admin (tab Selesai).
        if ($list['status'] !== 'OPEN' && !$this->canManage) {
            jsonResponse(['success' => false, 'error' => "Picking list {$list['list_code']} sudah selesai"], 403);
        }

        jsonResponse([
            'success' => true,
            'today'   => date('Y-m-d'),
            'list'    => $list,
            'items'   => $this->picking->findItems((int) $list['id']),
            'pallets' => $this->picking->findPallets((int) $list['id']),
            // Selama OPEN belum bisa disebut kurang: masih ada yang akan diambil.
            'missing' => $list['status'] !== 'OPEN' ? ($this->picking->findMissing([$list['id']])[$list['id']] ?? []) : [],
        ]);
    }

    // Pallet pengganti: item sama, masih ada stoknya, urut exp terdekat. Pallet yang sudah masuk
    // picking list (daftar ini atau daftar lain) ikut dikirim dengan kode daftarnya, tapi tidak bisa dipilih.
    public function candidates(): void {
        $listId = (int) ($_GET['id'] ?? 0);
        $rowId  = (int) ($_GET['row'] ?? 0);

        $row = null;
        foreach ($this->picking->findPallets($listId) as $pallet) {
            if ((int) $pallet['id'] === $rowId) $row = $pallet;
        }
        if (!$row || $row['status'] !== 'OPEN') {
            throw new Exception('Baris ini sudah tidak bisa diganti');
        }

        $current  = palletKey($row['item_code'], $row['exp_date'], $row['pallet_number']);
        $reserved = $this->picking->reservedMap();
        $result   = [];

        foreach ($this->stock->getStockByItemCode($row['item_code']) as $pallet) {
            $key = palletKey($pallet['item_code'], $pallet['exp_date'], $pallet['pallet_number']);
            if ($key === $current) continue;
            $pallet['picking_list'] = $reserved[$key] ?? null;
            $pallet['is_expired']   = (int) ($pallet['exp_date'] < date('Y-m-d'));
            $result[] = $pallet;
        }

        jsonResponse(['success' => true, 'data' => $result]);
    }

    // =========================================================
    // Admin: buat & tutup
    // =========================================================

    // Pratinjau: pallet yang disarankan + kekurangannya. Tidak menyimpan apa-apa.
    public function suggest(): void {
        $this->requireManage();
        $data = readJsonBody();

        jsonResponse([
            'success' => true,
            'data'    => $this->buildSuggestions($this->readItems($data), $this->readSkip($data)),
        ]);
    }

    public function create(): void {
        $this->requireManage();
        $data = readJsonBody();

        $destination  = strtoupper(sanitize($data['destination'] ?? ''));
        $deliveryDate = sanitize($data['delivery_date'] ?? '');
        $note         = sanitize($data['note'] ?? '');
        $items        = $this->readItems($data);

        if (!in_array($destination, OUTBOUND_DESTINATIONS, true)) {
            throw new Exception('Tujuan harus salah satu dari ' . implode(', ', OUTBOUND_DESTINATIONS));
        }
        if (!isValidDate($deliveryDate)) {
            throw new Exception('Tanggal pengiriman wajib diisi');
        }
        if ($destination === 'OTHER' && $note === '') {
            throw new Exception('Tujuan OTHER wajib diisi catatan (alasan barang keluar)');
        }
        $this->checkLength($note, PICKING_NOTE_MAX, 'Catatan');
        if (!$items) {
            throw new Exception('Belum ada item di daftar');
        }

        $this->conn->beginTransaction();

        // Kunci stok dulu, baru menghitung saran (lihat PickingList::lockStock).
        $this->picking->lockStock(array_column($items, 'item_code'));
        $suggestions = $this->buildSuggestions($items, $this->readSkip($data));

        if (array_sum(array_map(fn($s) => count($s['pallets']), $suggestions)) === 0) {
            throw new Exception('Tidak ada satu pun pallet yang tersedia untuk item di daftar ini (pallet lewat exp hanya dihitung kalau dicentang)');
        }

        $code   = $this->picking->nextCode();
        $listId = $this->picking->create($code, $destination, $deliveryDate, $note !== '' ? $note : null, $this->userId);

        foreach ($suggestions as $s) {
            $this->picking->addItem($listId, $s['item_code'], $s['unit'], $s['qty_requested'], $s['qty_short']);
            foreach ($s['pallets'] as $pallet) {
                $this->picking->addPallet($listId, $pallet, $pallet['qty_plan']);
            }
        }

        $this->conn->commit();

        jsonResponse(['success' => true, 'id' => $listId, 'list_code' => $code]);
    }

    // Tutup daftar: sisa yang belum diambil dibatalkan, palletnya bebas dipakai daftar lain.
    public function close(): void {
        $this->requireManage();
        $data = readJsonBody();

        $this->conn->beginTransaction();
        $list = $this->lockOpenList($data);
        $this->picking->cancelOpenPallets((int) $list['id']);
        $this->picking->finish((int) $list['id'], 'CLOSED', $this->userId);
        $this->conn->commit();

        jsonResponse(['success' => true, 'list_code' => $list['list_code']]);
    }

    // =========================================================
    // Operator: centang, ganti, submit
    // =========================================================

    public function check(): void {
        $data = readJsonBody();

        $this->conn->beginTransaction();
        $list = $this->lockOpenList($data);
        $row  = $this->lockOpenRow($list, (int) ($data['row_id'] ?? 0));

        // Isian boleh belum lengkap di sini (mis. alasan belum diketik). Aturannya dicek saat Submit.
        $qty = is_numeric($data['qty'] ?? null) ? round((float) $data['qty'], 3) : null;
        if ($qty !== null && ($qty < 0 || $qty > (float) $row['qty_plan'])) {
            $qty = null;
        }
        $reason = mb_substr(sanitize($data['qty_reason'] ?? ''), 0, PICKING_REASON_MAX);

        $this->picking->saveCheck((int) $row['id'], !empty($data['checked']), $qty, $reason !== '' ? $reason : null);
        $this->conn->commit();

        jsonResponse(['success' => true]);
    }

    public function replace(): void {
        $data = readJsonBody();

        $expDate      = sanitize($data['exp_date'] ?? '');
        $palletNumber = (int) ($data['pallet_number'] ?? 0);
        $reason       = sanitize($data['reason'] ?? '');

        if ($reason === '') {
            throw new Exception('Alasan penggantian wajib diisi');
        }
        $this->checkLength($reason, PICKING_REASON_MAX, 'Alasan');
        if (!isValidDate($expDate) || $palletNumber <= 0) {
            throw new Exception('Pilih pallet pengganti dulu');
        }

        $this->conn->beginTransaction();
        $list = $this->lockOpenList($data);
        $row  = $this->lockOpenRow($list, (int) ($data['row_id'] ?? 0));
        $this->picking->lockStock([$row['item_code']]);

        if ($expDate === $row['exp_date'] && $palletNumber === (int) $row['pallet_number']) {
            throw new Exception('Pilih pallet lain, bukan pallet yang sama');
        }

        // item_code selalu dari baris daftar, bukan dari browser: pengganti pasti item yang sama.
        $this->stock->setItemCode($row['item_code']);
        $this->stock->setExpDate($expDate);
        $this->stock->setPalletNumber($palletNumber);
        $pallet = $this->stock->findPallet();

        if (!$pallet || (float) $pallet['qty_actual'] <= 0) {
            throw new Exception("Pallet $palletNumber exp $expDate sudah tidak ada stoknya");
        }

        $usedBy = $this->picking->reservedMap()[palletKey($row['item_code'], $expDate, $palletNumber)] ?? null;
        if ($usedBy !== null) {
            throw new Exception("Pallet $palletNumber exp $expDate sudah masuk picking list $usedBy");
        }

        // Diganti lebih dari sekali: semua alasan disimpan, supaya alasan pallet pertama tidak hilang.
        $reasons = $row['replace_reason'] ? $row['replace_reason'] . '; ' . $reason : $reason;

        // Diminta dalam UoM SAP: yang harus tetap sama adalah beratnya, bukan jumlah unitnya, karena
        // faktor tiap pallet bisa berbeda (mis. 4 Sak @ 50 KG diganti pallet @ 25 KG = 8 Sak).
        $qtyPlan = (float) $row['qty_plan'];
        if ($this->picking->requestUnit((int) $list['id'], $row['item_code']) === 'sap') {
            $this->stock->setExpDate($row['exp_date']);
            $this->stock->setPalletNumber($row['pallet_number']);
            $old = $this->stock->findPallet();
            $qtyPlan = $this->unitsForSap($this->sapOf($qtyPlan, $old), (float) $pallet['conversion_factor']);
        }

        // Isi pengganti kurang dari yang harus diambil: qty mengikuti isinya, alasannya otomatis.
        $available = (float) $pallet['qty_actual'];
        $isShort   = $available < $qtyPlan;

        $this->picking->replacePallet(
            (int) $row['id'], $expDate, $palletNumber, $qtyPlan, $reasons,
            $isShort ? $available : null,
            $isShort ? 'Isi pallet pengganti hanya ' . formatNumber($available) : null
        );
        $this->conn->commit();

        jsonResponse(['success' => true]);
    }

    public function submit(): void {
        $data    = readJsonBody();
        $rows    = is_array($data['rows'] ?? null) ? $data['rows'] : [];
        $takenBy = sanitize($data['taken_by'] ?? '');

        if (!$rows) {
            throw new Exception('Belum ada pallet yang dicentang');
        }
        $this->checkLength($takenBy, PICKING_TAKEN_BY_MAX, 'Diambil oleh');

        $this->conn->beginTransaction();
        $list   = $this->lockOpenList($data);
        $listId = (int) $list['id'];

        $transactionCode = generateTxnId($this->conn, 'OUTBOUND');

        // Remark ledger sama untuk semua pallet, jadi di halaman cetak transaksi cukup tampil sekali.
        $remark = 'Picking List ' . $list['list_code']
            . ($takenBy !== '' ? ". Diambil oleh: $takenBy" : '')
            . ($list['note'] ? ". {$list['note']}" : '');

        foreach ($rows as $input) {
            $row   = $this->lockOpenRow($list, (int) ($input['row_id'] ?? 0));
            $label = "Pallet {$row['pallet_number']} item {$row['item_code']} exp {$row['exp_date']}";

            // Pallet di layar operator harus sama dengan di server (bisa sudah di-Ganti dari HP lain).
            if (($input['exp_date'] ?? '') !== $row['exp_date'] || (int) ($input['pallet_number'] ?? 0) !== (int) $row['pallet_number']) {
                throw new Exception("$label: pallet sudah diganti dari perangkat lain, buka ulang daftar ini");
            }

            if ($row['needs_pallet']) {
                throw new Exception("Sisa item {$row['item_code']} belum punya pallet, pilih dulu lewat Ganti");
            }

            $qty    = round((float) ($input['qty'] ?? 0), 3);
            $plan   = (float) $row['qty_plan'];
            $reason = sanitize($input['qty_reason'] ?? '');

            if ($qty > $plan) {
                throw new Exception("$label: qty melebihi yang diminta (" . formatNumber($plan) . ')');
            }
            if ($qty < $plan && $reason === '') {
                throw new Exception("$label: qty kurang dari yang diminta, isi alasannya");
            }
            $this->checkLength($reason, PICKING_REASON_MAX, "$label: alasan");

            // Stok dicek ulang dan dikurangi di sini, dengan aturan yang sama seperti menu Outbound.
            $pallet = saveOutboundRow($this->conn, $transactionCode, $this->userId, [
                'item_code'     => $row['item_code'],
                'exp_date'      => $row['exp_date'],
                'pallet_number' => $row['pallet_number'],
                'qty_actual'    => $qty,
                'destination'   => $list['destination'],
                'remark'        => $remark,
            ], $label);

            $this->picking->markPicked((int) $row['id'], [
                'qty'              => $qty,
                'qty_reason'       => $qty < $plan ? $reason : null,
                'bin'              => $pallet['bin'],
                'batch'            => $pallet['batch'],
                'transaction_code' => $transactionCode,
                'taken_by'         => $takenBy !== '' ? $takenBy : null,
                'user_id'          => $this->userId,
            ]);

            // Pilihan operator saat qty kurang. Tidak dipilih = cukup segini, tab Selesai menampilkan "Kurang X".
            $rest = round($plan - $qty, 3);
            if ($rest > 0 && ($input['rest_open'] ?? false) === true) {
                $this->picking->addRemainder($row, $pallet, $rest);
            }
        }

        $finished = $this->picking->countOpenPallets($listId) === 0;
        if ($finished) {
            $this->picking->finish($listId, 'DONE', $this->userId);
        }

        $this->conn->commit();

        jsonResponse(['success' => true, 'transaction_code' => $transactionCode, 'finished' => $finished]);
    }

    // =========================================================
    // Alat bantu
    // =========================================================

    private function requireManage(): void {
        if (!$this->canManage) {
            jsonResponse(['success' => false, 'error' => 'Hanya admin yang boleh melakukan ini'], 403);
        }
    }

    private function checkLength(string $text, int $max, string $label): void {
        if (mb_strlen($text) > $max) {
            throw new Exception("$label maksimal $max karakter");
        }
    }

    private function lockOpenList(array $data): array {
        $list = $this->picking->lockList((int) ($data['list_id'] ?? 0));
        if (!$list) {
            throw new Exception('Picking list tidak ditemukan');
        }
        if ($list['status'] !== 'OPEN') {
            throw new Exception("Picking list {$list['list_code']} sudah " . ($list['status'] === 'DONE' ? 'selesai' : 'ditutup'));
        }
        return $list;
    }

    private function lockOpenRow(array $list, int $rowId): array {
        $row = $this->picking->lockPallet((int) $list['id'], $rowId);
        if (!$row) {
            throw new Exception("Pallet tidak ditemukan di {$list['list_code']}");
        }
        if ($row['status'] !== 'OPEN') {
            throw new Exception("Pallet {$row['pallet_number']} item {$row['item_code']} sudah di-Submit, buka ulang daftar ini");
        }
        return $row;
    }

    // Qty SAP kalau $qty unit diambil dari $pallet (aturan yang sama dengan saveOutboundRow).
    private function sapOf(float $qty, array $pallet): float {
        return abs($qty - (float) $pallet['qty_actual']) < 0.0005
            ? (float) $pallet['qty_sap']
            : calculateQtySap($qty, (float) $pallet['conversion_factor']);
    }

    // Jumlah unit fisik untuk memenuhi $sap, dibulatkan KE ATAS: operator tidak bisa mengambil
    // 4,2 Sak. round() dulu, supaya 4,0000001 (sisa hitungan pecahan) tidak menjadi 5.
    private function unitsForSap(float $sap, float $factor): float {
        return max(1.0, ceil(round($sap / $factor, 3)));
    }

    // [{ item_code, unit, qty, allow_expired }] dari browser -> diperiksa. Satu item hanya boleh sekali.
    private function readItems(array $data): array {
        $items = [];
        foreach (is_array($data['items'] ?? null) ? $data['items'] : [] as $item) {
            $itemCode = sanitize($item['item_code'] ?? '');
            $qty      = round((float) ($item['qty'] ?? 0), 3);

            $unit     = $item['unit'] ?? 'fisik';

            if ($itemCode === '') {
                throw new Exception('Item code wajib diisi');
            }
            if (!in_array($unit, ['fisik', 'sap'], true)) {
                throw new Exception("Item $itemCode: satuan tidak dikenal");
            }
            if ($qty <= 0) {
                throw new Exception("Item $itemCode: qty harus lebih dari 0");
            }
            if (isset($items[$itemCode])) {
                throw new Exception("Item $itemCode ada dua kali di daftar");
            }
            $items[$itemCode] = [
                'item_code'     => $itemCode,
                'unit'          => $unit,
                'qty'           => $qty,
                'allow_expired' => ($item['allow_expired'] ?? false) === true,
            ];
        }
        return array_values($items);
    }

    // Pallet yang dilewati admin saat membuat daftar (mis. reject QC): palletKey => true.
    private function readSkip(array $data): array {
        $skip = [];
        foreach (is_array($data['skip'] ?? null) ? $data['skip'] : [] as $p) {
            $skip[palletKey($p['item_code'] ?? '', $p['exp_date'] ?? '', $p['pallet_number'] ?? 0)] = true;
        }
        return $skip;
    }

    // Saran pallet per item: exp terdekat dulu, sampai qty yang diminta terpenuhi. Pallet terakhir
    // boleh sebagian. Pallet yang ada di daftar terbuka lain dilewati seluruhnya.
    // Pallet yang sudah lewat exp (exp hari ini masih boleh) hanya disarankan kalau admin mencentang
    // allow_expired untuk item itu, mis. packaging yang masih layak. Urutannya tetap exp terdekat,
    // jadi yang paling lama keluar dulu. Lewat Ganti (candidates) operator selalu bisa memilihnya.
    // Diminta dalam UoM SAP: berat dihitung per pallet, karena faktor pallet item yang sama bisa berbeda.
    // Pallet terakhir dibulatkan ke atas ke unit utuh, jadi totalnya bisa sedikit melebihi permintaan.
    private function buildSuggestions(array $items, array $skip): array {
        $reserved = $this->picking->reservedMap();
        $today    = date('Y-m-d');
        $result   = [];

        foreach ($items as $item) {
            $material = new Material($this->conn);
            $material->setItemCode($item['item_code']);
            if (!$material->selectMaterial()) {
                throw new Exception("Item code {$item['item_code']} tidak ada di material master");
            }

            $isSap     = $item['unit'] === 'sap';
            $qtyColumn = $isSap ? 'qty_sap' : 'qty_actual'; // isi pallet dalam satuan permintaan
            $remaining = $item['qty'];
            $pallets   = [];
            $qtyInOtherLists = 0;
            $qtyExpired      = 0;

            foreach ($this->stock->getStockByItemCode($item['item_code']) as $pallet) {
                $key = palletKey($pallet['item_code'], $pallet['exp_date'], $pallet['pallet_number']);
                if (isset($reserved[$key])) {
                    $qtyInOtherLists += (float) $pallet[$qtyColumn];
                    continue;
                }
                $pallet['is_expired'] = (int) ($pallet['exp_date'] < $today);
                if ($pallet['is_expired']) {
                    $qtyExpired += (float) $pallet[$qtyColumn];
                    if (!$item['allow_expired']) {
                        continue;
                    }
                }
                if (isset($skip[$key]) || $remaining <= 0) {
                    continue;
                }
                $content = (float) $pallet['qty_actual'];
                if ($remaining >= (float) $pallet[$qtyColumn]) {
                    $pallet['qty_plan'] = $content; // seluruh isi pallet
                } else {
                    $needed = $isSap ? $this->unitsForSap($remaining, (float) $pallet['conversion_factor']) : $remaining;
                    $pallet['qty_plan'] = min($needed, $content);
                }
                $pallet['qty_plan_sap'] = $this->sapOf($pallet['qty_plan'], $pallet);
                $remaining = max(0.0, round($remaining - ($isSap ? $pallet['qty_plan_sap'] : $pallet['qty_plan']), 3));
                $pallets[] = $pallet;
            }

            $result[] = [
                'item_code'          => $item['item_code'],
                'description'        => $material->getItemName(),
                'unit'               => $item['unit'],
                'uom'                => $isSap ? $material->getUomSap() : $material->getUomFisik(),
                'uom_fisik'          => $material->getUomFisik(),
                'uom_sap'            => $material->getUomSap(),
                'qty_requested'      => $item['qty'],
                'qty_short'          => $remaining,
                'qty_in_other_lists' => $qtyInOtherLists,
                'qty_expired'        => $qtyExpired, // semua yang lewat exp, disarankan atau tidak
                'allow_expired'      => $item['allow_expired'],
                'pallets'            => $pallets,
            ];
        }
        return $result;
    }
}

// ---------------------------------------------------------
// Pilih method sesuai jenis request + ?action=
// ---------------------------------------------------------
$userId = requireLogin('pickinglist'); // belum login -> 401, role tanpa menu ini -> 403

$db   = new Database();
$conn = $db->getConnection();
$user = (new UsersModel($conn))->findById($userId);

$controller = new PickingListController($conn, $userId, canDo($user['role'], 'manage-picking'));

$routes = [
    'GET' => [
        'count'      => 'count',
        'list'       => 'listOpen',
        'finished'   => 'listFinished',
        'detail'     => 'detail',
        'candidates' => 'candidates',
    ],
    'POST' => [
        'suggest' => 'suggest',
        'create'  => 'create',
        'close'   => 'close',
        'check'   => 'check',
        'replace' => 'replace',
        'submit'  => 'submit',
    ],
];

$handler = $routes[$_SERVER['REQUEST_METHOD']][sanitize($_GET['action'] ?? '')] ?? null;

if ($handler === null) {
    jsonResponse(['success' => false, 'error' => 'Aksi tidak dikenal'], 404);
}

// Sama seperti UsersController: pelanggaran aturan dilempar sebagai Exception,
// rollBack dulu, baru jsonResponse (karena jsonResponse exit).
try {
    $controller->$handler();
} catch (Exception $e) {
    if ($conn->inTransaction()) {
        $conn->rollBack();
    }
    jsonResponse(['success' => false, 'error' => $e->getMessage()], 400);
}
