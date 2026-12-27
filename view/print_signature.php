<?php
// Bagian tanda tangan untuk halaman cetak, di-require dari view lain. Butuh:
//   $signs = [['label' => ..., 'role' => ..., 'required' => true (opsional)], ...], satu kotak per baris.
//   Selama ada kotak 'required' yang belum ada tanda tangan dan namanya, tombol #btn-print terkunci.
// Tampilan di public/print-signature.css (dimuat di <head> halamannya), perilaku di public/print-signature.js.
?>
<div class="sig-section">
    <h3>Tanda Tangan Serah Terima</h3>
    <div class="sig-grid">
        <?php foreach ($signs as $i => $sign): ?>
        <div class="sig-box" data-index="<?= $i ?>" data-role="<?= e($sign['role']) ?>"<?= !empty($sign['required']) ? ' data-required' : '' ?>>
            <div class="sig-label"><?= e($sign['label']) ?></div>
            <div class="sig-pad-wrap">
                <div class="sig-placeholder">Klik untuk tanda tangan</div>
                <img class="sig-img" alt="Tanda tangan <?= e($sign['role']) ?>">
            </div>
            <div class="sig-line"></div>
            <input type="text" class="sig-name-input" placeholder="Ketik nama lengkap">
            <div class="sig-name-print">&nbsp;</div>
            <div class="sig-role"><?= e($sign['role']) ?></div>
        </div>
        <?php endforeach; ?>
    </div>
</div>

<div class="mini-toast no-print" id="mini-toast" data-icon="alert-triangle" role="status" hidden></div>

<div class="sig-overlay no-print" id="sig-overlay">
    <div class="sig-modal" role="dialog" aria-modal="true" aria-labelledby="sig-title">
        <div class="sig-modal-title" id="sig-title">Tanda Tangan</div>
        <canvas id="sig-canvas"></canvas>
        <div class="sig-actions">
            <button type="button" id="sig-clear" data-icon="reset">Hapus</button>
            <button type="button" id="sig-cancel" data-icon="x">Batal</button>
            <button type="button" id="sig-save" class="primary" data-icon="check">Simpan</button>
        </div>
    </div>
</div>

<!-- signature_pad disimpan lokal (seperti Chart.js), tidak butuh internet -->
<script src="../public/vendor/signature_pad.umd.min.js"></script>
<script src="../public/print-signature.js"></script>
