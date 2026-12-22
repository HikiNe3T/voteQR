<!DOCTYPE html>
<html lang="id" data-theme="light">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <meta name="csrf-token" content="{{ csrf_token() }}">
  <title>Scan QR Kandidat - VoteQR</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="{{ asset('css/style.css') }}">
  <link rel="stylesheet" href="{{ asset('css/stylescan.css') }}">
</head>
<body class="qs-page">

  @if(session('error'))
  <div class="scan-flash">{{ session('error') }}</div>
  <script>setTimeout(() => document.querySelector('.scan-flash')?.remove(), 4000);</script>
  @endif

  <!-- Live camera -->
  <video id="camera-video" playsinline muted></video>

  <div class="scan-overlay qs-passive">
    <div class="scan-frame">
      <div class="scan-box">
        <div class="scan-line"></div>
        <div class="scan-pulse"></div>
      </div>
    </div>

    <div class="scan-header">
      <a href="{{ route('event.show') }}?event_id={{ $event->id }}" class="scan-header__btn">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>
      </a>
      <div class="scan-header__btn qs-title">
        <span>{{ $event->name }}</span>
      </div>
      <button class="scan-header__btn" onclick="QRScanner.toggleFlash()" id="flash-btn" title="Flashlight">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>
      </button>
    </div>

    <div class="scan-text">Scan QR Kandidat</div>
  </div>

  @include('partials.scan-ui')

  <form id="scan-form" method="POST" action="{{ route('scan.candidate.process') }}" style="display:none">
    @csrf
    <input type="hidden" name="event_id" value="{{ $event->id }}">
    <input type="hidden" name="code_value" id="code-value-input">
  </form>

  <script src="https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js"></script>
  <script src="{{ asset('js/scan-engine.js') }}"></script>
  <script>
    QRScanner.init({
      successTitle: 'QR Kandidat Terdeteksi!',
      successDesc: 'Membuka halaman penilaian...'
    });
  </script>
  <!-- OpenCV.js dimuat async; kamera & jsQR tetap jalan selagi menunggu -->
  <script async src="https://docs.opencv.org/4.7.0/opencv.js"
          onload="QRScanner.onOpenCvLoaded()" onerror="QRScanner.onOpenCvError()"></script>
</body>
</html>
