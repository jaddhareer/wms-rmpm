<?php
// VIEW halaman cetak picking list. Hanya menampilkan data yang sudah disiapkan
// controller/PickingListPrint.php: $list, $items, $pallets, $shorts, $statusLabels, $signs. Tidak ada query di sini.
// Formatnya mengikuti view/transaction_print.php. Selama OPEN = lembar kerja tanpa tanda tangan
// ($signs kosong). Setelah selesai = bukti serah terima dengan tanda tangan, tapi tidak wajib diisi
// di layar, supaya bisa juga dicetak dulu lalu ditandatangani dengan pulpen.
?>
<!DOCTYPE html>
<html lang="id">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <!-- Judul tab = nama file default saat "Save as PDF" -->
    <title><?= e($list['list_code']) ?></title>
    <link rel="icon" type="image/jpeg" href="../public/icon.jpg">
    <link rel="stylesheet" href="../public/icons.css">
    <link rel="stylesheet" href="../public/print-signature.css">
    <style>
        * { box-sizing: border-box; }
        html, body { margin: 0; padding: 0; }
        body { font-family: Arial, sans-serif; font-size: 12px; color: #111; padding: 24px; overflow-x: hidden; }

        /* Toolbar (tidak ikut tercetak) */
        .toolbar { display: flex; align-items: center; gap: 12px; margin-bottom: 20px; flex-wrap: wrap; }
        .toolbar .hint { color: #8a5a00; }
        .toolbar button {
            display: inline-flex; align-items: center; gap: 7px;
            min-height: 44px; padding: 6px 16px; font-size: 14px; cursor: pointer;
            border: 1px solid #e08600; border-radius: 6px; background: #e08600; color: #1c1a17; font-weight: bold;
        }

        /* Kepala dokumen */
        .doc-head { display: flex; justify-content: space-between; align-items: flex-end;
                    gap: 16px; border-bottom: 2px solid #111; padding-bottom: 8px; }
        .doc-org { font-size: 11px; letter-spacing: .08em; color: #555; text-transform: uppercase; }
        .doc-title { margin: 2px 0 0; font-size: 18px; }
        .doc-code { font-size: 16px; font-weight: bold; white-space: nowrap; }

        .info { display: grid; grid-template-columns: max-content 1fr max-content 1fr;
                gap: 4px 12px; margin-top: 12px; }
        .info dt { color: #555; }
        .info dd { margin: 0; font-weight: bold; }
        .info .full { grid-column: 2 / -1; }

        h3 { font-size: 13px; margin: 20px 0 6px; }

        .table-wrap { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
        table { width: 100%; min-width: 720px; border-collapse: collapse; }
        th, td { border: 1px solid #bbb; padding: 5px 7px; text-align: left; vertical-align: top; }
        th { background: #f0f0f0; font-size: 11px; }
        td.num, th.num { text-align: right; white-space: nowrap; }
        table.summary { min-width: 0; }
        td.nowrap { white-space: nowrap; }
        .expired { display: inline-block; margin-top: 3px; padding: 1px 4px; border: 1px solid #111; font-size: 10px; font-weight: bold; }
        td.bin { font-weight: bold; white-space: nowrap; }
        td.bin s { font-weight: normal; text-decoration-thickness: 1px; } /* sudah diambil: dicoret, tetap terbaca */
        tr { break-inside: avoid; }

        @media (max-width: 600px) {
            body { padding: 12px; }
            .info { grid-template-columns: max-content 1fr; }
        }

        @page { size: A4; margin: 12mm; }
        @media print {
            body { padding: 0; overflow: visible; }
            .no-print { display: none !important; }
            .info { grid-template-columns: max-content 1fr max-content 1fr; }
            .table-wrap { overflow: visible; }
            table { min-width: 0; }
            th { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
    </style>
</head>
<body>
    <div class="toolbar no-print">
        <button type="button" id="btn-print" data-icon="printer">Print / Save as PDF</button>
        <?php if ($signs): ?><span class="hint">Tanda tangani di layar, atau kosongkan untuk ditandatangani di kertas.</span><?php endif; ?>
    </div>

    <div class="doc-head">
        <div>
            <div class="doc-org">Warehouse RMPM</div>
            <h2 class="doc-title">Picking List</h2>
        </div>
        <div class="doc-code"><?= e($list['list_code']) ?></div>
    </div>

    <dl class="info">
        <dt>Tujuan</dt>             <dd><?= e($list['destination']) ?></dd>
        <dt>Tanggal Pengiriman</dt> <dd><?= e(date('d/m/Y', strtotime($list['delivery_date']))) ?></dd>
        <dt>Dibuat oleh</dt>        <dd><?= e($list['created_by_name']) ?></dd>
        <dt>Jumlah</dt>             <dd><?= count($pallets) ?> pallet</dd>
        <?php if ($list['note']): ?>
            <dt>Catatan</dt> <dd class="full"><?= e($list['note']) ?></dd>
        <?php endif; ?>
    </dl>

    <h3>Ringkasan Material</h3>
    <div class="table-wrap">
        <table class="summary">
            <thead>
                <tr><th>Item Code</th><th>Nama Material</th><th class="num">Qty Diminta</th><th class="num">Qty Diambil</th></tr>
            </thead>
            <tbody>
                <?php foreach ($items as $i): ?>
                <tr>
                    <td class="nowrap"><?= e($i['item_code']) ?></td>
                    <td><b><?= e($i['description']) ?></b></td>
                    <td class="num"><?= formatNumber($i['qty_requested']) ?> <?= e($i['uom']) ?></td>
                    <td class="num"><?= formatNumber($i['qty_taken']) ?> <?= e($i['uom']) ?></td>
                </tr>
                <?php endforeach; ?>
            </tbody>
        </table>
    </div>

    <h3>Daftar Pallet</h3>
    <div class="table-wrap">
        <table>
            <thead>
                <tr>
                    <th class="num">No</th><th>Bin</th><th>Item Code</th><th>Description</th><th>Supplier</th><th class="num">Pallet</th>
                    <th>Batch</th><th>Exp Date</th><th class="num">Qty</th><th class="num">Qty SAP</th><th>Status</th>
                </tr>
            </thead>
            <tbody>
                <?php foreach ($pallets as $i => $p): ?>
                <tr>
                    <td class="num"><?= $i + 1 ?></td>
                    <td class="bin"><?php if ($p['status'] === 'PICKED'): ?><s><?= e($p['bin']) ?></s><?php else: ?><?= e($p['bin']) ?><?php endif; ?></td>
                    <td class="nowrap"><?= e($p['item_code']) ?></td>
                    <td><?= e($p['description']) ?></td>
                    <td><?= e($p['supplier']) ?></td>
                    <td class="num"><?= e($p['pallet_number']) ?></td>
                    <td class="nowrap"><?= e($p['batch']) ?></td>
                    <td class="nowrap"><?= e($p['exp_date']) ?><?php if ($p['is_expired']): ?><br><span class="expired">LEWAT EXP</span><?php endif; ?></td>
                    <td class="num"><?= formatNumber($p['status'] === 'PICKED' ? $p['qty_taken'] : $p['qty_target']) ?> <?= e($p['uom_fisik']) ?></td>
                    <td class="num"><?= formatQtySap($p['qty_sap']) ?> <?= e($p['uom_sap']) ?></td>
                    <td class="nowrap"><?= e($statusLabels[$p['status']]) ?></td>
                </tr>
                <?php endforeach; ?>
            </tbody>
        </table>
    </div>

    <?php if ($shorts): ?>
    <h3>Stok Kurang</h3>
    <div class="table-wrap">
        <table>
            <thead>
                <tr><th>Item Code</th><th>Description</th><th class="num">Diminta</th><th class="num">Kurang</th></tr>
            </thead>
            <tbody>
                <?php foreach ($shorts as $s): ?>
                <tr>
                    <td class="nowrap"><?= e($s['item_code']) ?></td>
                    <td><?= e($s['description']) ?></td>
                    <td class="num"><?= formatNumber($s['qty_requested']) ?> <?= e($s['uom']) ?></td>
                    <td class="num"><?= formatNumber($s['qty_short']) ?> <?= e($s['uom']) ?></td>
                </tr>
                <?php endforeach; ?>
            </tbody>
        </table>
    </div>
    <?php endif; ?>

    <?php
        if ($signs) {
            require __DIR__ . '/print_signature.php';
        }
    ?>

    <script>
        document.getElementById('btn-print').addEventListener('click', () => window.print());
    </script>
</body>
</html>
