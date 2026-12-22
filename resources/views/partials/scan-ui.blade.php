{{-- Komponen UI bersama untuk halaman scan (event & kandidat) --}}

<div class="qs-capture-flash" id="qs-capture-flash"></div>

<div class="qs-dock">
  <div class="qs-status" id="qs-status" data-state="searching">
    <div class="qs-status__main">
      <div class="qs-status__head">
        <span class="qs-dot"></span>
        <span class="qs-status__text" id="qs-status-text">Menyiapkan kamera…</span>
      </div>

      <p class="qs-tip" id="qs-tip" hidden></p>

      <ul class="qs-steps">
        <li class="qs-step" data-stage="native" data-state="idle">Native</li>
        <li class="qs-step" data-stage="raw" data-state="idle">jsQR</li>
        <li class="qs-step" data-stage="gray" data-state="idle">Grayscale</li>
        <li class="qs-step" data-stage="blur" data-state="idle">Noise</li>
        <li class="qs-step" data-stage="thresh" data-state="idle">Threshold</li>
        <li class="qs-step" data-stage="edge" data-state="idle">Edge</li>
      </ul>

      <div class="qs-meta">
        <span id="qs-counter">Frame 0</span>
        <span class="qs-badge" id="qs-cv-badge" data-state="loading">OpenCV memuat…</span>
      </div>
    </div>

    <div class="qs-previews">
      <div class="qs-preview" id="qs-raw">
        <div class="qs-preview__box"><canvas id="qs-raw-canvas"></canvas><span class="qs-preview__label">Asli</span></div>
      </div>
      <div class="qs-preview" id="qs-preview">
        <div class="qs-preview__box"><canvas id="qs-preview-canvas"></canvas><span class="qs-preview__label">Olahan</span></div>
      </div>
    </div>
  </div>

  <button class="import-btn" type="button" onclick="document.getElementById('qr-file-input').click()">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
    Import QR dari PC
  </button>
  <div class="import-hint">Belum punya kamera? Pilih file gambar QR dari komputer</div>
</div>

<input type="file" id="qr-file-input" accept="image/*" style="display:none" onchange="QRScanner.handleQrImport(event)">

<div class="scan-result-overlay" id="result-overlay">
  <div class="scan-result-card">
    <img class="scan-result-card__snapshot" id="result-snapshot" alt="Frame yang diambil">
    <div class="scan-result-card__icon scan-result-card__icon--loading" id="result-icon">
      <div class="scan-spinner"></div>
    </div>
    <div class="scan-result-card__title" id="result-title">Memproses QR...</div>
    <div class="scan-result-card__desc" id="result-desc">Mengidentifikasi kode QR</div>
    <button class="scan-result-card__btn" id="result-btn" style="display:none" onclick="QRScanner.closeResult()">Tutup</button>
  </div>
</div>
