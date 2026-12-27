// Tanda tangan HANYA ada di halaman ini (untuk dicetak / disimpan sebagai PDF),
// tidak disimpan ke database.
const boxes     = [...document.querySelectorAll('.sig-box')];
const signed    = boxes.map(() => '');   // gambar tanda tangan (data URL) per kotak
const overlay   = document.getElementById('sig-overlay');
const canvas    = document.getElementById('sig-canvas');
const btnPrint  = document.getElementById('btn-print');
let pad = null;       // objek SignaturePad, dibuat saat popup pertama kali dibuka
let active = null;    // index kotak yang sedang diisi
let resizeTimer = null;

function pixelRatio(){
    return Math.max(window.devicePixelRatio || 1, 1);
}

// Ukuran gambar kanvas disamakan dengan ukuran tampilnya (x pixel ratio),
// kalau tidak, garis tanda tangan jadi buram atau meleset dari jari/mouse.
function fitCanvas(){
    const rect = canvas.getBoundingClientRect();
    const ratio = pixelRatio();
    canvas.width  = Math.max(1, Math.round(rect.width * ratio));
    canvas.height = Math.max(1, Math.round(rect.height * ratio));
    canvas.getContext('2d').scale(ratio, ratio);
}

function drawSaved(dataUrl){
    pad.clear();
    if (dataUrl) {
        pad.fromDataURL(dataUrl, { ratio: pixelRatio(), width: canvas.clientWidth, height: canvas.clientHeight });
    }
}

function openPad(index){
    active = index;
    document.getElementById('sig-title').textContent = 'Tanda Tangan - ' + boxes[index].dataset.role;
    overlay.classList.add('active');
    document.body.classList.add('modal-open');

    if (!pad) {
        pad = new SignaturePad(canvas, {
            backgroundColor: 'rgb(255,255,255)',
            minWidth: 0.8,
            maxWidth: 2.5,
            throttle: 8,
        });
    }

    // Tunggu popup tampil dulu supaya ukuran kanvas sudah benar.
    requestAnimationFrame(() => {
        fitCanvas();
        drawSaved(signed[index]); // buka lagi -> tanda tangan sebelumnya bisa diperbaiki
    });
}

// Pesan singkat di atas layar, hilang sendiri (pengganti alert, tidak menghentikan halaman).
let toastTimer = null;
function showToast(message){
    const el = document.getElementById('mini-toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3000);
}

function closePad(){
    overlay.classList.remove('active');
    document.body.classList.remove('modal-open');
    active = null;
}

function savePad(){
    if (!pad || pad.isEmpty()) {
        showToast('Tanda tangan masih kosong.');
        return;
    }

    const dataUrl = pad.toDataURL('image/png');
    const box = boxes[active];
    signed[active] = dataUrl;

    const img = box.querySelector('.sig-img');
    img.src = dataUrl;
    img.style.display = 'block';
    box.querySelector('.sig-placeholder').style.display = 'none';

    closePad();
    updatePrintState();
}

// Print hanya bisa kalau semua kotak WAJIB (data-required) sudah ada tanda tangan dan nama.
function updatePrintState(){
    const ready = boxes.every((box, i) => !('required' in box.dataset)
        || (signed[i] !== '' && box.querySelector('.sig-name-input').value.trim() !== '')
    );
    btnPrint.disabled = !ready;
    const hint = document.getElementById('print-hint'); // hanya ada di halaman yang punya kotak wajib
    if (hint) hint.style.display = ready ? 'none' : '';
}

boxes.forEach((box, index) => {
    box.querySelector('.sig-pad-wrap').addEventListener('click', () => openPad(index));

    // Nama diketik di input (tidak tercetak), lalu disalin ke teks yang tercetak.
    box.querySelector('.sig-name-input').addEventListener('input', (e) => {
        box.querySelector('.sig-name-print').textContent = e.target.value.trim() || ' ';
        updatePrintState();
    });
});

document.getElementById('sig-clear').addEventListener('click', () => pad?.clear());
document.getElementById('sig-cancel').addEventListener('click', closePad);
document.getElementById('sig-save').addEventListener('click', savePad);

// Klik area gelap di luar kotak / tombol Esc = batal.
overlay.addEventListener('click', (e) => { if (e.target === overlay) closePad(); });
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.classList.contains('active')) closePad();
});

// HP diputar / jendela diubah ukurannya saat popup terbuka: ukur ulang kanvas
// tanpa menghilangkan coretan yang sudah ada.
window.addEventListener('resize', () => {
    if (!pad || active === null) return;

    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
        const current = pad.isEmpty() ? '' : pad.toDataURL('image/png');
        fitCanvas();
        drawSaved(current);
    }, 150);
});
