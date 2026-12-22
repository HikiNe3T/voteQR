/*
 * scan-engine-jsqr.js
 * Engine scan khusus UJI: HANYA jsQR.
 *  - Tanpa BarcodeDetector bawaan browser
 *  - Tanpa OpenCV / pipeline pengolahan citra
 * Kamera, ukuran frame (MAX_LIVE_SIDE), opsi jsQR, snapshot, dan alur submit
 * dibuat sama dengan scan-engine.js agar perbandingan adil.
 * Tiap scan sukses dicatat (console + localStorage) untuk bahan perbandingan.
 */
(function (global) {
    'use strict';

    var MAX_LIVE_SIDE = 960;    // sama dengan scan-engine.js
    var MAX_IMPORT_DIM = 1000;  // sama dengan scan-engine.js
    var LOG_KEY = 'jsqr_benchmark_log';

    var cfg = {
        formId: 'scan-form',
        inputId: 'code-value-input',
        successTitle: 'QR Terdeteksi!',
        successDesc: 'Mengalihkan...',
        submitDelay: 900
    };

    var el = {};
    var stream = null, scanning = false, rafId = null;
    var submitted = false, flashOn = false, importing = false;
    var frameCount = 0, decodeMsTotal = 0, frameMsTotal = 0, t0 = 0, lastTip = 0, rawCtx = null;

    var frameCanvas = document.createElement('canvas');
    var frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });

    function $(id) { return document.getElementById(id); }

    /* ======================= UI status ======================= */

    function setStatus(state, text) {
        if (el.panel) el.panel.dataset.state = state;
        if (el.statusText) el.statusText.textContent = text;
        if (importing && el.resultDesc) el.resultDesc.textContent = text;
    }

    function updateMeta() {
        if (!el.counter) return;
        var avg = frameCount ? (decodeMsTotal / frameCount).toFixed(1) : '0.0';
        el.counter.textContent = 'Frame ' + frameCount + ' \u00B7 jsQR rata-rata ' + avg + ' ms';
    }

    function mark(key, state) {
        var c = el.chips && el.chips[key];
        if (c) c.dataset.state = state;
    }

    /* ======================= Pencatatan benchmark ======================= */

    function logRun(rec) {
        try {
            var arr = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
            arr.push(rec);
            localStorage.setItem(LOG_KEY, JSON.stringify(arr.slice(-200)));
        } catch (e) { }
        console.log('[jsQR benchmark]', rec);
    }

    function getLog() {
        try { return JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch (e) { return []; }
    }

    function clearLog() {
        try { localStorage.removeItem(LOG_KEY); } catch (e) { }
    }


    function exportCsv() {
        var rows = getLog();
        var cols = ['at', 'engine', 'source', 'nativeEnabled', 'hitStage', 'elapsedMs', 'frames',
            'avgDecodeMs', 'avgFrameMs', 'cvRuns', 'frameSize'];
        var csv = [cols.join(',')].concat(rows.map(function (r) {
            return cols.map(function (c) { return r[c] === undefined ? '' : r[c]; }).join(',');
        })).join('\n');
        try {
            var a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
            a.download = 'qr-benchmark.csv';
            a.click();
        } catch (e) { }
        console.log(csv);
        return csv;
    }

    function resetStats() {
        frameCount = 0; decodeMsTotal = 0; frameMsTotal = 0; t0 = 0;
        updateMeta();
    }

    /* ======================= Thumbnail & tips ======================= */

    function drawRawThumb() {
        var c = el.rawThumb;
        if (!c) return;
        var w = 96, h = Math.max(1, Math.round(96 * frameCanvas.height / frameCanvas.width));
        if (c.width !== w || c.height !== h) { c.width = w; c.height = h; rawCtx = null; }
        if (!rawCtx) rawCtx = c.getContext('2d');
        rawCtx.drawImage(frameCanvas, 0, 0, w, h);
        el.rawBox.classList.add('has-image');
    }

    function setTip(text) {
        if (!el.tip) return;
        el.tip.textContent = text;
        el.tip.hidden = !text;
    }

    // Saran eksposur (tidak memengaruhi proses deteksi)
    function checkExposure(data) {
        var now = performance.now();
        if (now - lastTip < 500) return;
        lastTip = now;
        var n = 0, bright = 0, sum = 0;
        for (var i = 0; i < data.length; i += 64) {
            var l = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
            sum += l; n++;
            if (l > 245) bright++;
        }
        var avg = sum / n, rb = bright / n, tip = '';
        if (rb > 0.2) {
            tip = 'Frame terlalu terang \u2014 turunkan kecerahan layar atau jauhkan HP.';
        } else if (avg < 60 && rb > 0.01) {
            tip = 'Layar menyilaukan kamera \u2014 turunkan kecerahan layar (\u00B150%) dan jangan pakai lampu kilat.';
        } else if (avg < 45) {
            tip = 'Frame terlalu gelap \u2014 tambah cahaya atau nyalakan lampu kilat.';
        }
        setTip(tip);
    }

    /* ======================= Kamera & loop ======================= */

    async function startCamera() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            setStatus('error', 'Kamera butuh HTTPS atau localhost. Gunakan Import QR.');
            return;
        }
        try {
            stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false
            });
            el.video.srcObject = stream;
            await el.video.play();
            try {
                var tr = stream.getVideoTracks()[0];
                var caps = tr.getCapabilities && tr.getCapabilities();
                if (caps && caps.focusMode && caps.focusMode.indexOf('continuous') > -1) {
                    await tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
                }
            } catch (e) { }
            scanning = true;
            setStatus('searching', 'Mencari kode QR (jsQR)\u2026');
            loop();
        } catch (e) {
            console.warn('Kamera tidak tersedia:', e.name);
            setStatus('error', 'Kamera tidak tersedia. Gunakan Import QR.');
        }
    }

    function stopCamera() {
        scanning = false;
        if (rafId) cancelAnimationFrame(rafId);
        if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
        stream = null;
    }

    // Sama dengan scan-engine.js: ambil bagian video yang tampil (object-fit: cover)
    function drawFrame() {
        var v = el.video, vw = v.videoWidth, vh = v.videoHeight;
        var ew = v.clientWidth || vw, eh = v.clientHeight || vh;
        var scale = Math.max(ew / vw, eh / vh);
        var visW = Math.min(vw, ew / scale), visH = Math.min(vh, eh / scale);
        var sx = (vw - visW) / 2, sy = (vh - visH) / 2;
        var k = Math.min(1, MAX_LIVE_SIDE / Math.max(visW, visH));
        var w = Math.round(visW * k), h = Math.round(visH * k);
        if (frameCanvas.width !== w || frameCanvas.height !== h) {
            frameCanvas.width = w; frameCanvas.height = h;
        }
        frameCtx.drawImage(v, sx, sy, visW, visH, 0, 0, w, h);
    }

    function loop() {
        if (!scanning || submitted) return;
        try {
            var v = el.video;
            if (!importing && v.readyState === v.HAVE_ENOUGH_DATA && v.videoWidth) {
                var fs = performance.now();
                if (!t0) t0 = fs; // timer mulai saat frame pertama diproses
                drawFrame();
                drawRawThumb();

                var img = frameCtx.getImageData(0, 0, frameCanvas.width, frameCanvas.height);
                checkExposure(img.data);

                var s = performance.now();
                var code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
                decodeMsTotal += performance.now() - s;
                frameCount++;
                frameMsTotal += performance.now() - fs;
                updateMeta();

                if (code && code.data) {
                    handleDetected(code.data, frameCanvas, 'camera', performance.now() - t0);
                    return;
                }
            }
        } catch (e) {
            console.error(e);
        }
        if (scanning && !submitted) rafId = requestAnimationFrame(loop);
    }

    /* ======================= Hasil ======================= */

    function handleDetected(value, sourceCanvas, source, elapsedMs) {
        if (submitted) return;
        submitted = true;

        var snapshot = null;
        try { snapshot = sourceCanvas.toDataURL('image/jpeg', 0.7); } catch (e) { }

        var avg = frameCount ? decodeMsTotal / frameCount : 0;
        var rec = {
            engine: 'jsqr-only',
            source: source,
            nativeEnabled: false,
            hitStage: 'raw',
            elapsedMs: Math.round(elapsedMs),
            frames: frameCount,
            avgDecodeMs: +avg.toFixed(2),
            avgFrameMs: frameCount ? +(frameMsTotal / frameCount).toFixed(2) : 0,
            cvRuns: 0,
            frameSize: sourceCanvas.width + 'x' + sourceCanvas.height,
            at: new Date().toISOString()
        };
        logRun(rec);

        stopCamera();
        mark('raw', 'hit');
        setStatus('found', 'QR terbaca \u2014 frame diambil otomatis');
        el.captureFlash.classList.remove('is-on');
        void el.captureFlash.offsetWidth;
        el.captureFlash.classList.add('is-on');

        importing = false;
        var desc = 'Terbaca dalam ' + (elapsedMs / 1000).toFixed(2) + ' dtk \u00B7 ' + frameCount +
            ' frame \u00B7 ' + cfg.successDesc;
        showResult('success', cfg.successTitle, desc, false, snapshot);
        $(cfg.inputId).value = value;
        setTimeout(function () { $(cfg.formId).submit(); }, cfg.submitDelay);
    }

    var ICONS = {
        success: '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
        error: '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
        loading: '<div class="scan-spinner"></div>'
    };

    function showResult(type, title, desc, showBtn, snapshot) {
        el.resultOverlay.classList.add('active');
        el.resultIcon.className = 'scan-result-card__icon scan-result-card__icon--' + type;
        el.resultIcon.innerHTML = ICONS[type] || '';
        el.resultTitle.textContent = title;
        el.resultDesc.textContent = desc;
        el.resultBtn.style.display = showBtn ? 'block' : 'none';
        if (snapshot) {
            el.snapshot.src = snapshot;
            el.snapshot.classList.add('is-visible');
        } else {
            el.snapshot.removeAttribute('src');
            el.snapshot.classList.remove('is-visible');
        }
    }

    function closeResult() {
        el.resultOverlay.classList.remove('active');
        $('qr-file-input').value = '';
        submitted = false;
        importing = false;
        setTip('');
        mark('raw', 'idle');
        resetStats();
        setStatus('searching', 'Mencari kode QR (jsQR)\u2026');
        if (!scanning) startCamera();
    }

    /* ======================= Import gambar ======================= */

    function handleQrImport(event) {
        var file = event.target.files[0];
        if (!file) return;
        importing = true;
        showResult('loading', 'Memproses QR...', 'Membaca gambar\u2026');
        var reader = new FileReader();
        reader.onload = function (e) {
            var img = new Image();
            img.onload = function () { decodeImage(img); };
            img.onerror = function () {
                importing = false;
                showResult('error', 'Gagal Membaca Gambar', 'File tidak bisa dibaca sebagai gambar.', true);
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    }

    function decodeImage(img) {
        var c = document.createElement('canvas');
        var cc = c.getContext('2d', { willReadFrequently: true });
        var w = img.width, h = img.height;
        if (w > MAX_IMPORT_DIM || h > MAX_IMPORT_DIM) {
            var s = MAX_IMPORT_DIM / Math.max(w, h);
            w = Math.round(w * s); h = Math.round(h * s);
        }
        c.width = w; c.height = h;
        cc.drawImage(img, 0, 0, w, h);

        setStatus('searching', 'Membaca dengan jsQR\u2026');
        var start = performance.now();
        var raw = cc.getImageData(0, 0, w, h);
        var code = jsQR(raw.data, w, h, { inversionAttempts: 'attemptBoth' });
        var ms = performance.now() - start;
        frameCount = 1; decodeMsTotal = ms; frameMsTotal = ms; updateMeta();

        if (code && code.data) {
            handleDetected(code.data, c, 'import', ms);
        } else {
            importing = false;
            setStatus('error', 'QR tidak ditemukan pada gambar');
            showResult('error', 'QR Tidak Ditemukan', 'Gambar tidak berisi kode QR yang valid.', true);
        }
    }

    /* ======================= Lampu kilat ======================= */

    function toggleFlash() {
        if (!stream) return;
        var track = stream.getVideoTracks()[0];
        var caps = track.getCapabilities && track.getCapabilities();
        if (!caps || !('torch' in caps)) return;
        flashOn = !flashOn;
        track.applyConstraints({ advanced: [{ torch: flashOn }] }).catch(function () { });
    }

    /* ======================= Init ======================= */

    function init(options) {
        Object.assign(cfg, options || {});

        var saved = localStorage.getItem('theme');
        if (saved) document.documentElement.setAttribute('data-theme', saved);

        el.video = $('camera-video');
        el.panel = $('qs-status');
        el.statusText = $('qs-status-text');
        el.counter = $('qs-counter');
        el.preview = $('qs-preview-canvas');
        el.previewBox = $('qs-preview');
        el.captureFlash = $('qs-capture-flash');
        el.resultOverlay = $('result-overlay');
        el.resultIcon = $('result-icon');
        el.resultTitle = $('result-title');
        el.resultDesc = $('result-desc');
        el.resultBtn = $('result-btn');
        el.snapshot = $('result-snapshot');
        el.rawThumb = $('qs-raw-canvas');
        el.rawBox = $('qs-raw');
        el.tip = $('qs-tip');
        el.chips = { raw: document.querySelector('[data-stage="raw"]') };

        updateMeta();
        setStatus('searching', 'Menyiapkan kamera\u2026');
        startCamera();
        window.addEventListener('pagehide', stopCamera);
    }

    global.QRScanner = {
        init: init,
        toggleFlash: toggleFlash,
        handleQrImport: handleQrImport,
        closeResult: closeResult,
        getLog: getLog,     // console: QRScanner.getLog()
        clearLog: clearLog, // console: QRScanner.clearLog()
        exportCsv: exportCsv // unduh qr-benchmark.csv
    };
})(window);