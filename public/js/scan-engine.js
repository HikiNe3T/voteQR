(function (global) {
  'use strict';

  var STAGES = ['native', 'raw', 'gray', 'blur', 'thresh', 'edge'];
  var CV_INTERVAL = 350;      // jeda minimum antar proses OpenCV (ms)
  var MAX_LIVE_SIDE = 960;    // sisi terpanjang area yang dianalisis (tanpa diperkecil berlebihan)
  var MAX_IMPORT_DIM = 1000;  // batas sisi terpanjang gambar import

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
  var cvReady = false, cvFailed = false, cvRuns = 0, lastCv = 0, frameCount = 0;
  var detector = null, nativeOk = false, regionFound = false, boxRatio = 0, failStreak = 0, lastTip = 0, rawCtx = null;
  var resolveCv;
  // Benchmark: ?native=0 mematikan BarcodeDetector agar yang diuji hanya jsQR + OpenCV
  var LOG_KEY = 'jsqr_benchmark_log';
  var nativeAllowed = new URLSearchParams(location.search).get('native') !== '0';
  var t0 = 0, frameMsTotal = 0, rawMsTotal = 0, rawRuns = 0, lastHit = '';
  var cvPromise = new Promise(function (r) { resolveCv = r; });

  var frameCanvas = document.createElement('canvas');
  var frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });

  function $(id) { return document.getElementById(id); }

  // Beri browser kesempatan menggambar ulang UI di sela proses OpenCV yang berat
  function nextPaint() {
    return new Promise(function (r) {
      requestAnimationFrame(function () { setTimeout(r, 0); });
    });
  }

  /* ======================= UI status ======================= */

  function setStatus(state, text) {
    if (el.panel) el.panel.dataset.state = state;
    if (el.statusText) el.statusText.textContent = text;
    if (importing && el.resultDesc) el.resultDesc.textContent = text;
  }

  function updateMeta() {
    if (el.counter) el.counter.textContent = 'Frame ' + frameCount + ' \u00B7 OpenCV ' + cvRuns + '\u00D7';
  }

  function updateBadge() {
    if (!el.badge) return;
    if (cvReady) { el.badge.dataset.state = 'ready'; el.badge.textContent = 'OpenCV siap'; }
    else if (cvFailed) { el.badge.dataset.state = 'failed'; el.badge.textContent = 'OpenCV gagal dimuat'; }
    else { el.badge.dataset.state = 'loading'; el.badge.textContent = 'OpenCV memuat\u2026'; }
  }

  function mark(key, state) {
    var c = el.chips && el.chips[key];
    if (c) c.dataset.state = state;
  }

  function resetStages() {
    STAGES.forEach(function (k) { mark(k, k === 'native' && !nativeOk ? 'off' : 'idle'); });
  }

  async function stage(key, text) {
    mark(key, 'active');
    setStatus('enhancing', text);
    await nextPaint();
  }

  function showPreview(mat) {
    try {
      cv.imshow(el.preview, mat);
      el.previewBox.classList.add('has-image');
    } catch (e) { /* pratinjau opsional */ }
  }

  /* ======================= OpenCV loader ======================= */

  function markCvReady() {
    cvReady = true;
    updateBadge();
    resolveCv(true);
    if (scanning && !importing) setStatus('searching', 'Mencari kode QR\u2026');
  }

  function onOpenCvLoaded() {
    try {
      if (global.cv && global.cv.Mat) {
        markCvReady();
      } else if (global.cv && typeof global.cv.then === 'function') {
        global.cv.then(function (m) { global.cv = m; markCvReady(); });
      } else if (global.cv) {
        global.cv.onRuntimeInitialized = markCvReady;
      } else {
        onOpenCvError();
      }
    } catch (e) { onOpenCvError(); }
  }

  function onOpenCvError() {
    cvFailed = true;
    updateBadge();
    resolveCv(false);
    if (scanning && !importing) setStatus('searching', 'Mencari kode QR (hanya jsQR)\u2026');
  }

  /* ======================= Pipeline OpenCV ======================= */

  function matToImageData(mat) {
    var rgba = new cv.Mat();
    if (mat.channels() === 1) cv.cvtColor(mat, rgba, cv.COLOR_GRAY2RGBA);
    else if (mat.channels() === 3) cv.cvtColor(mat, rgba, cv.COLOR_RGB2RGBA);
    else mat.copyTo(rgba);
    var data = new ImageData(new Uint8ClampedArray(rgba.data), rgba.cols, rgba.rows);
    rgba.delete();
    return data;
  }

  async function tryDecode(mat) {
    showPreview(mat);
    var d = matToImageData(mat);
    var code = jsQR(d.data, d.width, d.height, { inversionAttempts: 'attemptBoth' });
    // BarcodeDetector ikut mencoba citra olahan (dibaca dari canvas pratinjau)
    if (!code && nativeOk) code = await nativeDetect(el.preview);
    return code;
  }

  // Edge detection menghasilkan blob padat di area QR -> ambil kotak yang mendekati persegi
  function findQrRegion(mask, w, h) {
    var contours = new cv.MatVector();
    var hier = new cv.Mat();
    var best = null, bestArea = 0, minArea = w * h * 0.02;
    try {
      cv.findContours(mask, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      for (var i = 0; i < contours.size(); i++) {
        var c = contours.get(i);
        var r = cv.boundingRect(c);
        c.delete();
        var area = r.width * r.height;
        var ratio = r.width / r.height;
        if (area >= minArea && ratio > 0.6 && ratio < 1.6 && area > bestArea) {
          best = r; bestArea = area;
        }
      }
    } finally {
      contours.delete(); hier.delete();
    }
    return best;
  }

  function cropAndScale(src, r) {
    var pad = Math.round(Math.max(r.width, r.height) * 0.12);
    var x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
    var x2 = Math.min(src.cols, r.x + r.width + pad);
    var y2 = Math.min(src.rows, r.y + r.height + pad);
    var roi = src.roi(new cv.Rect(x, y, x2 - x, y2 - y));
    var out = new cv.Mat();
    var s = 480 / Math.max(roi.cols, roi.rows);
    cv.resize(roi, out, new cv.Size(Math.round(roi.cols * s), Math.round(roi.rows * s)),
      0, 0, s > 1 ? cv.INTER_CUBIC : cv.INTER_AREA);
    roi.delete();
    return out;
  }

  async function enhance(canvas) {
    var mats = [];
    function m() { var x = new cv.Mat(); mats.push(x); return x; }
    function hit(key, code) { mark(key, 'hit'); lastHit = key; return code; }

    cvRuns++; updateMeta();
    resetStages();
    if (nativeOk) mark('native', 'miss');
    mark('raw', 'miss');
    regionFound = false; boxRatio = 0;
    setStatus('enhancing', 'Citra kurang jelas \u2014 OpenCV memperbaiki\u2026');

    try {
      var src = cv.imread(canvas); mats.push(src);
      var w = src.cols, h = src.rows, code;

      // 1. Grayscale + normalisasi kontras
      await stage('gray', 'Grayscale & kontras\u2026');
      var gray = m(); cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);
      var norm = m(); cv.equalizeHist(gray, norm);
      code = await tryDecode(norm);
      if (code) return hit('gray', code);
      mark('gray', 'done');

      // 2. Noise reduction
      await stage('blur', 'Mengurangi noise & mempertajam\u2026');
      var blurred = m();
      cv.GaussianBlur(norm, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
      code = await tryDecode(blurred);
      if (code) return hit('blur', code);
      // Unsharp mask: mempertegas tepi modul QR yang buram (defocus / bloom layar)
      var soft = m(); cv.GaussianBlur(norm, soft, new cv.Size(0, 0), 3);
      var sharp = m(); cv.addWeighted(norm, 1.8, soft, -0.8, 0, sharp);
      code = await tryDecode(sharp);
      if (code) return hit('blur', code);
      mark('blur', 'done');

      // 3. Thresholding (adaptive + Otsu)
      await stage('thresh', 'Thresholding\u2026');
      var block = Math.round(Math.min(w, h) / 18);
      if (block % 2 === 0) block++;
      block = Math.max(15, block);
      var adaptive = m();
      cv.adaptiveThreshold(blurred, adaptive, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, block, 7);
      code = await tryDecode(adaptive);
      if (code) return hit('thresh', code);
      var otsu = m();
      cv.threshold(blurred, otsu, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
      code = await tryDecode(otsu);
      if (code) return hit('thresh', code);
      var adaptiveSharp = m();
      cv.adaptiveThreshold(sharp, adaptiveSharp, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, block, 7);
      code = await tryDecode(adaptiveSharp);
      if (code) return hit('thresh', code);
      mark('thresh', 'done');

      // 4. Edge detection -> cari area QR -> crop, perbesar, decode ulang
      await stage('edge', 'Deteksi tepi\u2026');
      var samp = [], dd = blurred.data, stp = Math.max(1, (dd.length / 4000) | 0);
      for (var q = 0; q < dd.length; q += stp) samp.push(dd[q]);
      samp.sort(function (a, b) { return a - b; });
      var med = samp[samp.length >> 1];
      var lo = Math.max(10, Math.round(0.5 * med)), hi = Math.max(lo * 3, Math.round(1.33 * med));
      var edges = m(); cv.Canny(blurred, edges, lo, hi, 3, false);
      var closed = m();
      var kk = Math.max(7, Math.round(Math.min(w, h) / 50)); if (kk % 2 === 0) kk++;
      var kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(kk, kk)); mats.push(kernel);
      cv.morphologyEx(edges, closed, cv.MORPH_CLOSE, kernel);
      showPreview(closed);

      var box = findQrRegion(closed, w, h);
      if (!box) {
        var kb = Math.max(15, Math.round(Math.min(w, h) / 20)); if (kb % 2 === 0) kb++;
        var kernel2 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(kb, kb)); mats.push(kernel2);
        var litClosed = m();
        cv.morphologyEx(otsu, litClosed, cv.MORPH_CLOSE, kernel2);
        box = findQrRegion(litClosed, w, h);
      }
      if (box) {
        regionFound = true; boxRatio = box.width / w;
        setStatus('enhancing', 'Area mirip QR ditemukan, mencoba membaca\u2026');
        await nextPaint();
        var sources = [norm, sharp, adaptive, otsu];
        for (var i = 0; i < sources.length; i++) {
          var crop = cropAndScale(sources[i], box);
          code = await tryDecode(crop);
          if (!code && i < 2) {
            var loc = new cv.Mat();
            cv.adaptiveThreshold(crop, loc, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 51, 10);
            code = await tryDecode(loc);
            loc.delete();
          }
          crop.delete();
          if (code) return hit('edge', code);
        }
        mark('edge', 'done');
        setStatus('searching', 'Area QR terlihat tapi belum terbaca \u2014 dekatkan & tahan kamera');
      } else {
        mark('edge', 'done');
        setStatus('searching', 'Belum ada QR terbaca, terus mencari\u2026');
      }
      return null;
    } catch (err) {
      console.error('OpenCV processing error:', err);
      return null;
    } finally {
      mats.forEach(function (x) { try { x.delete(); } catch (e) { } });
    }
  }

  /* ======================= BarcodeDetector, thumbnail asli, tips ======================= */

  async function nativeDetect(source) {
    try {
      var r = await detector.detect(source);
      if (r && r.length && r[0].rawValue) return { data: r[0].rawValue };
    } catch (e) { /* sumber belum siap / tidak didukung */ }
    return null;
  }

  async function initNative() {
    var chip = el.chips && el.chips.native;
    try {
      if (!nativeAllowed) throw new Error('disabled');
      if (!('BarcodeDetector' in global)) throw new Error('unsupported');
      var f = await global.BarcodeDetector.getSupportedFormats();
      if (f.indexOf('qr_code') === -1) throw new Error('no qr');
      detector = new global.BarcodeDetector({ formats: ['qr_code'] });
      nativeOk = true;
      if (chip) chip.title = 'BarcodeDetector bawaan browser (aktif)';
    } catch (e) {
      mark('native', 'off');
      if (chip) chip.title = nativeAllowed
        ? 'BarcodeDetector tidak didukung browser/perangkat ini'
        : 'BarcodeDetector dinonaktifkan lewat ?native=0 (mode benchmark)';
    }
  }

  // Thumbnail frame asli: memperlihatkan apa yang benar-benar ditangkap kamera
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

  // Saran praktis berdasarkan kondisi frame (terlalu terang / gelap / sulit terbaca)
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
      // sumber cahaya kecil di latar gelap (layar PC): kamera menurunkan eksposur & QR "mekar"
      tip = 'Layar menyilaukan kamera \u2014 turunkan kecerahan layar (\u00B150%) dan jangan pakai lampu kilat.';
    } else if (avg < 45) {
      tip = 'Frame terlalu gelap \u2014 tambah cahaya atau nyalakan lampu kilat.';
    } else if (failStreak >= 6 && boxRatio > 0 && boxRatio < 0.25) {
      tip = 'QR masih terlalu kecil \u2014 dekatkan HP sampai QR memenuhi \u00B1separuh layar.';
    } else if (failStreak >= 8) {
      tip = 'QR terlihat tapi belum terbaca \u2014 tahan HP stabil sampai fokus, atau pakai QR yang lebih tajam.';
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
      try { // fokus otomatis kontinu jika didukung
        var tr = stream.getVideoTracks()[0];
        var caps = tr.getCapabilities && tr.getCapabilities();
        if (caps && caps.focusMode && caps.focusMode.indexOf('continuous') > -1) {
          await tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
        }
      } catch (e) { }
      scanning = true;
      setStatus('searching', cvReady ? 'Mencari kode QR\u2026' : 'Mencari kode QR (OpenCV masih dimuat)\u2026');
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

  // Ambil hanya bagian video yang tampil di layar (object-fit: cover), pada resolusi asli kamera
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

  async function loop() {
    if (!scanning || submitted) return;
    try {
      var v = el.video;
      if (!importing && v.readyState === v.HAVE_ENOUGH_DATA && v.videoWidth) {
        var fs = performance.now();
        if (!t0) t0 = fs; // timer mulai saat frame pertama diproses
        drawFrame();
        drawRawThumb();
        frameCount++; updateMeta();

        var img = frameCtx.getImageData(0, 0, frameCanvas.width, frameCanvas.height);
        checkExposure(img.data);

        var code = null;
        // 1) BarcodeDetector bawaan browser, membaca video resolusi penuh
        if (nativeOk) {
          code = await nativeDetect(v);
          if (code) { resetStages(); mark('native', 'hit'); lastHit = 'native'; }
        }
        // 2) jsQR pada frame yang sudah diperkecil
        if (!code) {
          var rs = performance.now();
          code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          rawMsTotal += performance.now() - rs; rawRuns++;
          if (code) { resetStages(); mark('raw', 'hit'); lastHit = 'raw'; }
        }
        // 3) Pipeline OpenCV
        if (!code && cvReady && performance.now() - lastCv >= CV_INTERVAL) {
          code = await enhance(frameCanvas);
          lastCv = performance.now();
          if (!code) failStreak = regionFound ? failStreak + 1 : Math.max(0, failStreak - 1);
        }

        frameMsTotal += performance.now() - fs;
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

  function logRun(rec) {
    try {
      var arr = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
      arr.push(rec);
      localStorage.setItem(LOG_KEY, JSON.stringify(arr.slice(-200)));
    } catch (e) { }
    console.log('[QR benchmark]', rec);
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
    frameCount = 0; cvRuns = 0; t0 = 0; frameMsTotal = 0; rawMsTotal = 0; rawRuns = 0; lastHit = '';
    updateMeta();
  }

  function handleDetected(value, sourceCanvas, source, elapsedMs) {
    if (submitted) return;
    submitted = true;

    var rec = {
      engine: 'opencv-pipeline',
      source: source,
      nativeEnabled: nativeOk,
      hitStage: lastHit || 'unknown',
      elapsedMs: Math.round(elapsedMs),
      frames: frameCount,
      avgDecodeMs: rawRuns ? +(rawMsTotal / rawRuns).toFixed(2) : 0,   // jsQR mentah per frame
      avgFrameMs: frameCount ? +(frameMsTotal / frameCount).toFixed(2) : 0, // seluruh proses per frame (termasuk OpenCV + jeda render)
      cvRuns: cvRuns,
      frameSize: sourceCanvas.width + 'x' + sourceCanvas.height,
      at: new Date().toISOString()
    };
    logRun(rec);

    var snapshot = null;
    try { snapshot = sourceCanvas.toDataURL('image/jpeg', 0.7); } catch (e) { }

    stopCamera();
    setStatus('found', 'QR terbaca \u2014 frame diambil otomatis');
    el.captureFlash.classList.remove('is-on');
    void el.captureFlash.offsetWidth;
    el.captureFlash.classList.add('is-on');

    importing = false;
    var desc = 'Terbaca dalam ' + (elapsedMs / 1000).toFixed(2) + ' dtk \u00B7 ' + frameCount +
      ' frame \u00B7 tahap: ' + rec.hitStage + ' \u00B7 ' + cfg.successDesc;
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
    failStreak = 0;
    setTip('');
    resetStages();
    resetStats();
    setStatus('searching', 'Mencari kode QR\u2026');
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

  async function decodeImage(img) {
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
    await nextPaint();
    var is = performance.now();
    lastHit = '';
    var code = null;
    if (nativeOk) {
      setStatus('searching', 'Membaca dengan BarcodeDetector\u2026');
      code = await nativeDetect(c);
      if (code) { resetStages(); mark('native', 'hit'); lastHit = 'native'; }
    }
    if (!code) {
      var raw = cc.getImageData(0, 0, w, h);
      var rs = performance.now();
      code = jsQR(raw.data, w, h, { inversionAttempts: 'attemptBoth' });
      rawMsTotal = performance.now() - rs; rawRuns = 1;
      if (code) lastHit = 'raw';
    }

    if (!code && !cvReady && !cvFailed) {
      setStatus('enhancing', 'Menunggu OpenCV siap\u2026');
      await Promise.race([cvPromise, new Promise(function (r) { setTimeout(r, 8000); })]);
    }
    if (!code && cvReady) code = await enhance(c);

    if (code && code.data) {
      var ims = performance.now() - is;
      frameCount = 1; frameMsTotal = ims;
      handleDetected(code.data, c, 'import', ims);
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
    el.badge = $('qs-cv-badge');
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
    el.chips = {};
    STAGES.forEach(function (k) { el.chips[k] = document.querySelector('[data-stage="' + k + '"]'); });

    updateBadge();
    updateMeta();
    setStatus('searching', 'Menyiapkan kamera\u2026');
    initNative();
    startCamera();
    window.addEventListener('pagehide', stopCamera);
  }

  global.QRScanner = {
    init: init,
    onOpenCvLoaded: onOpenCvLoaded,
    onOpenCvError: onOpenCvError,
    toggleFlash: toggleFlash,
    handleQrImport: handleQrImport,
    closeResult: closeResult,
    getLog: getLog,
    clearLog: clearLog,
    exportCsv: exportCsv
  };
})(window);