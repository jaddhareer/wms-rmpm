<?php
// VIEW halaman cetak transaksi. Hanya menampilkan data yang sudah disiapkan
// controller/TransactionPrint.php: $code, $head, $rows, $summary, $doc,
// $commonRemark, $fromOf, $toOf. Tidak ada query di sini.
// Semua teks dari database ditulis lewat e() supaya aman (escape HTML).
?>
<!DOCTYPE html>
<html lang="id">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <!-- Judul tab = nama file default saat "Save as PDF" -->
    <title><?= e($code) ?></title>
    <link rel="icon" type="image/jpeg" href="../public/icon.jpg">
    <!-- Ikon SVG yang sama dengan aplikasi (data-icon="...") -->
    <link rel="stylesheet" href="../public/icons.css">
    <link rel="stylesheet" href="../public/print-signature.css">
    <style>
        * { box-sizing: border-box; }
        html, body { margin: 0; padding: 0; }
        body {
            font-family: Arial, sans-serif;
            font-size: 12px;
            color: #111;
            padding: 24px;
            overflow-x: hidden;
        }

        /* Toolbar (tidak ikut tercetak) */
        .toolbar { display: flex; align-items: center; gap: 12px; margin-bottom: 20px; flex-wrap: wrap; }
        .toolbar button {
            display: inline-flex; align-items: center; gap: 7px;
            min-height: 36px; padding: 6px 16px; font-size: 14px; cursor: pointer;
            border: 1px solid #e08600; border-radius: 6px; background: #e08600; color: #1c1a17; font-weight: bold;
        }
        .toolbar button:disabled { opacity: .45; cursor: not-allowed; }
        .toolbar .hint { color: #8a5a00; font-size: 12px; }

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

        h3 { font-size: 13px; margin: 20px 0 6px; }

        .table-wrap { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
        table { width: 100%; min-width: 720px; border-collapse: collapse; }
        th, td { border: 1px solid #bbb; padding: 5px 7px; text-align: left; vertical-align: top; }
        th { background: #f0f0f0; font-size: 11px; }
        td.num, th.num { text-align: right; white-space: nowrap; }
        td.nowrap { white-space: nowrap; }
        tr { break-inside: avoid; }

        @media (max-width: 600px) {
            body { padding: 12px; }
            .info { grid-template-columns: max-content 1fr; }
        }

        @page { size: A4; margin: 12mm; }
        @media print {
            body { padding: 0; overflow: visible; }
            .no-print { display: none !important; }
            .table-wrap { overflow: visible; }
            table { min-width: 0; }
            th { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
    </style>
</head>
<body>
    <div class="toolbar no-print">
        <button type="button" id="btn-print" data-icon="printer" disabled>Print / Save as PDF</button>
        <span class="hint" id="print-hint">Isi tanda tangan dan nama Staff Gudang untuk mencetak. Yang lain boleh tanda tangan di kertas.</span>
    </div>

    <div class="doc-head">
        <div>
            <div class="doc-org">Warehouse RMPM</div>
            <h2 class="doc-title"><?= e($doc['title']) ?></h2>
        </div>
        <div class="doc-code"><?= e($code) ?></div>
    </div>

    <p>Nomor Ref  :</p>
    <p>SAP Doc. :</p>
    <hr>
    
    <dl class="info">
        <dt>Tanggal :</dt>     <dd><?= e(date('d/m/Y H:i', strtotime($head['created_at']))) ?></dd>
        <dt>Dibuat oleh :</dt> <dd><?= e($head['user_name'] ?? '-') ?></dd>
        <dt>Jumlah</dt>      <dd><?= count($rows) ?> pallet</dd>
        <?php if ($head['reference_code']): ?>
            <dt>Referensi</dt> <dd><?= e($head['reference_code']) ?></dd>
        <?php endif; ?>
        <?php if ($commonRemark !== null && $commonRemark !== ''): ?>
            <dt>Remark</dt> <dd style="grid-column: span 3"><?= e($commonRemark) ?></dd>
        <?php endif; ?>
    </dl>

    <h3>Detail Pallet</h3>
    <div class="table-wrap">
        <table>
            <thead>
                <tr>
                    <th class="num">No</th><th>Item Code</th><th>Description</th><th>Exp Date</th><th class="num">Pallet</th><th>Batch</th>
                    <th class="num">Qty</th><th class="num">Qty SAP</th><th>Dari</th><th>Ke</th>
                    <?php if ($commonRemark === null): ?><th>Remark</th><?php endif; ?>
                </tr>
            </thead>
            <tbody>
                <?php foreach ($rows as $i => $r): ?>
                <tr>
                    <td class="num"><?= $i + 1 ?></td>
                    <td class="nowrap"><?= e($r['item_code']) ?></td>
                    <td><?= e($r['description']) ?></td>
                    <td class="nowrap"><?= e($r['exp_date']) ?></td>
                    <td class="num"><?= e($r['pallet_number']) ?></td>
                    <td class="nowrap"><?= e($r['batch'] ?? '') ?></td>
                    <td class="num"><?= formatNumber($r['qty_actual']) ?> <?= e($r['uom_fisik']) ?></td>
                    <td class="num"><?= formatQtySap($r['qty_sap']) ?> <?= e($r['uom_sap']) ?></td>
                    <td class="nowrap"><?= e($fromOf($r)) ?></td>
                    <td class="nowrap"><?= e($toOf($r)) ?></td>
                    <?php if ($commonRemark === null): ?><td><?= e($r['remark']) ?></td><?php endif; ?>
                </tr>
                <?php endforeach; ?>
            </tbody>
        </table>
    </div>

    <h3>Ringkasan per Lot</h3>
    <div class="table-wrap">
        <table>
            <thead>
                <tr>
                    <th>Item Code</th><th>Description</th><th>Exp Date</th>
                    <th class="num">Jumlah Pallet</th><th class="num">Total Qty</th><th class="num">Total Qty SAP</th>
                </tr>
            </thead>
            <tbody>
                <?php foreach ($summary as $s): ?>
                <tr>
                    <td class="nowrap"><?= e($s['item_code']) ?></td>
                    <td><?= e($s['description']) ?></td>
                    <td class="nowrap"><?= e($s['exp_date']) ?></td>
                    <td class="num"><?= $s['pallets'] ?></td>
                    <td class="num"><?= formatNumber($s['qty_actual']) ?> <?= e($s['uom_fisik']) ?></td>
                    <td class="num"><?= formatQtySap($s['qty_sap']) ?> <?= e($s['uom_sap']) ?></td>
                </tr>
                <?php endforeach; ?>
            </tbody>
        </table>
        <p>Note : ...</p>
        <p>.</p>
        <p>.</p>
    </div>

    <?php
        $signs = $doc['signs'];
        require __DIR__ . '/print_signature.php';
    ?>
    <script>
        document.getElementById('btn-print').addEventListener('click', () => window.print());
    </script>
</body>
</html>


