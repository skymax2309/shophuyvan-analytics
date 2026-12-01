/**
 * OmiHub ERP — Real Mobile & Camera Scanner Module (R39 Remediation)
 * File: analytics/apps/fe/js/scanner/omihub-camera-scanner.js
 *
 * Implements:
 * 1. Live camera preview via navigator.mediaDevices.getUserMedia (rear-facing default)
 * 2. BarcodeDetector check with runtime capability fallback & hardware support warning
 * 3. Exact order resolution (no substring, no SKU hijacking, ambiguity fail-closed)
 * 4. Two-step workflow with explicit confirmation & verified server mutation
 * 5. Fail-closed error handling (no false success on 401/403/404/409/500/offline/timeout)
 * 6. Truthful timeline labeling (internal warehouse progress vs carrier tracking)
 * 7. Photo proof labeled as PHOTO_LOCAL_PREVIEW_NOT_UPLOADED
 * 8. Mutex on scan resolution and server mutations to prevent race conditions
 * 9. Lifecycle teardown on view/tab switch to release camera tracks
 */
(function (window) {
  'use strict';

  var state = {
    mode: 'packing', // 'packing' | 'view' | 'return'
    stream: null,
    detector: null,
    barcodeDetectorSupported: false,
    decoderEngine: 'none', // 'native' | 'zxing-wasm' | 'none'
    scanning: false,
    resolving: false,
    mutating: false,
    facingMode: 'environment', // rear camera by default
    torchOn: false,
    autoPhoto: true,
    soundEnabled: true,
    lastScannedCode: '',
    lastScannedAt: 0,
    scanCooldownMs: 2500,
    scanThrottleMs: 110,
    currentResolvedOrder: null,
    pendingAction: null, // { type: 'pack' | 'return', order: Object, code: string, photoThumb: string }
    shiftScans: [],
    lastError: null,
    scanLoopToken: 0,
    cameraSessionId: 0,
    cameraStarting: false,
    resolveToken: 0,
    activeRequestToken: 0,
    currentAbortController: null
  };

  var activeScanLoopToken = 0;
  var resolveCooldownPending = false;
  var resolveResumeTimerId = null;
  var currentResolveAbortController = null;

  function createRequestAbortSignal(isResolve) {
    var prev = isResolve ? currentResolveAbortController : state.currentAbortController;
    if (prev && typeof prev.abort === 'function') {
      try { prev.abort(); } catch (_) {}
    }
    var AC = (typeof AbortController !== 'undefined'
      ? AbortController
      : (typeof window !== 'undefined' && window.AbortController
        ? window.AbortController
        : (typeof globalThis !== 'undefined' && globalThis.AbortController ? globalThis.AbortController : null)));
    var ctrl = AC ? new AC() : null;
    if (isResolve) {
      currentResolveAbortController = ctrl;
    } else {
      state.currentAbortController = ctrl;
    }
    return ctrl ? ctrl.signal : undefined;
  }

  function clearPendingResolveResumeTimer() {
    resolveCooldownPending = false;
    if (resolveResumeTimerId !== null) {
      try { clearTimeout(resolveResumeTimerId); } catch (_) {}
      resolveResumeTimerId = null;
    }
  }

  function ensureScanLoopResumed(expectedSessionId) {
    var targetSessionId = expectedSessionId !== undefined ? expectedSessionId : state.cameraSessionId;
    if (
      state.scanning &&
      !state.mutating &&
      !state.resolving &&
      state.stream &&
      activeScanLoopToken === 0 &&
      state.cameraSessionId === targetSessionId &&
      isCameraSessionCurrent(targetSessionId)
    ) {
      startScanLoop(targetSessionId);
    }
  }

  // Audio Context for scan beep
  var audioCtx = null;
  function playScanBeep(toneType) {
    if (!state.soundEnabled) return;
    try {
      var AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      if (!audioCtx) audioCtx = new AudioContextClass();
      if (audioCtx.state === 'suspended') audioCtx.resume();

      var osc = audioCtx.createGain ? audioCtx.createOscillator() : null;
      var gain = audioCtx.createGain ? audioCtx.createGain() : null;
      if (!osc || !gain) return;

      osc.connect(gain);
      gain.connect(audioCtx.destination);

      if (toneType === 'error') {
        osc.frequency.setValueAtTime(320, audioCtx.currentTime);
        osc.frequency.setValueAtTime(240, audioCtx.currentTime + 0.1);
        gain.gain.setValueAtTime(0.2, audioCtx.currentTime);
        gain.gain.linearRampToValueAtTime(0.01, audioCtx.currentTime + 0.3);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.3);
      } else if (toneType === 'warn') {
        osc.frequency.setValueAtTime(600, audioCtx.currentTime);
        gain.gain.setValueAtTime(0.15, audioCtx.currentTime);
        gain.gain.linearRampToValueAtTime(0.01, audioCtx.currentTime + 0.15);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.15);
      } else {
        // Success high chirp
        osc.frequency.setValueAtTime(1400, audioCtx.currentTime);
        osc.frequency.setValueAtTime(1800, audioCtx.currentTime + 0.05);
        gain.gain.setValueAtTime(0.15, audioCtx.currentTime);
        gain.gain.linearRampToValueAtTime(0.01, audioCtx.currentTime + 0.15);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.15);
      }
    } catch (_) {}
  }

  function stopMediaStreamTracks(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    try {
      var tracks = stream.getTracks() || [];
      for (var i = 0; i < tracks.length; i++) {
        try {
          if (tracks[i] && typeof tracks[i].stop === 'function') tracks[i].stop();
        } catch (_) {}
      }
    } catch (_) {}
  }

  function isScannerViewInactive() {
    var viewEl = (typeof document !== 'undefined' && document && typeof document.getElementById === 'function')
      ? document.getElementById('view-scan-packing')
      : null;
    if (viewEl) {
      if (viewEl.hidden === true) return true;
      if (viewEl.style && viewEl.style.display === 'none') return true;
      if (viewEl.isConnected === false) return true;
    }
    if (typeof window !== 'undefined' && window && window.state && typeof window.state.activeView === 'string' && window.state.activeView && window.state.activeView !== 'view-scan-packing') {
      return true;
    }
    return false;
  }

  function isCameraSessionCurrent(sessionId) {
    return sessionId === state.cameraSessionId && !isScannerViewInactive();
  }

  function resetCameraUiToStopped() {
    var video = document.getElementById('scanner-camera-video');
    var placeholder = document.getElementById('scanner-camera-placeholder');
    var statusText = document.getElementById('scanner-camera-status');
    var btnStart = document.getElementById('btn-scanner-start-camera');
    var btnTorch = document.getElementById('btn-scanner-toggle-torch');

    if (video) {
      try {
        if (typeof video.pause === 'function') video.pause();
      } catch (_) {}
      video.srcObject = null;
      if (video.style) video.style.display = 'none';
    }
    if (placeholder && placeholder.style) placeholder.style.display = 'flex';
    if (statusText) statusText.innerText = 'Camera đang tắt. Bấm "Bật Camera" hoặc nhập mã thủ công.';
    if (btnStart) {
      btnStart.innerHTML = '▶️ Bật Camera';
      if (btnStart.classList && typeof btnStart.classList.remove === 'function') {
        btnStart.classList.remove('active');
      }
    }
    if (btnTorch) {
      btnTorch.disabled = true;
      state.torchOn = false;
      if (btnTorch.classList && typeof btnTorch.classList.remove === 'function') {
        btnTorch.classList.remove('active');
      }
    }
  }

  function releaseOrphanStream(localStream, mySessionId, video) {
    stopMediaStreamTracks(localStream);
    if (localStream && state.stream === localStream) {
      state.stream = null;
    }
    if (video && localStream && video.srcObject === localStream) {
      try {
        if (typeof video.pause === 'function') video.pause();
      } catch (_) {}
      video.srcObject = null;
      if (video.style) video.style.display = 'none';
    }
    if (state.cameraSessionId === mySessionId) {
      stopCamera();
    }
  }

  // Camera Management
  async function startCamera() {
    var video = document.getElementById('scanner-camera-video');
    var placeholder = document.getElementById('scanner-camera-placeholder');
    var statusText = document.getElementById('scanner-camera-status');
    var btnStart = document.getElementById('btn-scanner-start-camera');
    var btnTorch = document.getElementById('btn-scanner-toggle-torch');

    if (isScannerViewInactive()) {
      return false;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (statusText) statusText.innerText = 'Trình duyệt không hỗ trợ camera HTTPS.';
      if (typeof window.showToast === 'function') window.showToast('⚠️ Thiết bị hoặc trình duyệt không hỗ trợ camera.', 'error');
      return false;
    }

    stopCamera();
    var mySessionId = ++state.cameraSessionId;
    state.cameraStarting = true;
    var localStream = null;

    try {
      if (statusText) statusText.innerText = 'Đang khởi động camera...';
      var constraints = {
        audio: false,
        video: {
          facingMode: { ideal: state.facingMode },
          width: { ideal: 1920, min: 640 },
          height: { ideal: 1080, min: 480 }
        }
      };

      try {
        localStream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch (constraintErr) {
        if (constraintErr && (constraintErr.name === 'OverconstrainedError' || constraintErr.name === 'ConstraintNotSatisfiedError')) {
          localStream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: { ideal: state.facingMode } }
          });
        } else {
          throw constraintErr;
        }
      }
      if (!isCameraSessionCurrent(mySessionId)) {
        releaseOrphanStream(localStream, mySessionId, video);
        return false;
      }

      state.stream = localStream;
      if (video) {
        if (typeof video.setAttribute === 'function') {
          video.setAttribute('playsinline', '');
          video.setAttribute('webkit-playsinline', '');
        }
        video.playsInline = true;
        video.muted = true;
        video.srcObject = localStream;
        await video.play();
        if (!isCameraSessionCurrent(mySessionId)) {
          releaseOrphanStream(localStream, mySessionId, video);
          return false;
        }
        if (placeholder && placeholder.style) placeholder.style.display = 'none';
        if (video.style) video.style.display = 'block';
      }

      var videoTracks = (localStream && typeof localStream.getVideoTracks === 'function') ? localStream.getVideoTracks() : [];
      var track = videoTracks[0];
      if (track && btnTorch) {
        var caps = track.getCapabilities ? track.getCapabilities() : {};
        btnTorch.disabled = !caps.torch;
      }
      await tuneCameraTrack(track, mySessionId);
      if (!isCameraSessionCurrent(mySessionId)) {
        releaseOrphanStream(localStream, mySessionId, video);
        return false;
      }

      await initBarcodeDetector(mySessionId);
      if (!isCameraSessionCurrent(mySessionId)) {
        releaseOrphanStream(localStream, mySessionId, video);
        return false;
      }

      if (btnStart) {
        btnStart.innerHTML = '⏸️ Tắt Camera';
        if (btnStart.classList && typeof btnStart.classList.add === 'function') {
          btnStart.classList.add('active');
        }
      }
      if (statusText) {
        statusText.innerText = !state.barcodeDetectorSupported
          ? 'Camera chỉ xem trực tiếp — nhập mã thủ công hoặc dùng máy quét'
          : state.decoderEngine === 'zxing-wasm'
            ? 'Camera đang hoạt động — Tự động quét QR & Barcode (ZXing)'
            : 'Camera đang hoạt động (Đưa mã vào khung)';
      }

      state.cameraStarting = false;
      startScanLoop(mySessionId);
      if (typeof window.showToast === 'function') window.showToast('📷 Đã bật camera quét mã.');
      return true;
    } catch (err) {
      stopMediaStreamTracks(localStream);
      if (mySessionId !== state.cameraSessionId) {
        return false;
      }
      if (localStream && state.stream === localStream) {
        state.stream = null;
      }
      state.cameraStarting = false;
      stopScanLoop();
      state.detector = null;
      state.decoderEngine = 'none';
      resetCameraUiToStopped();
      if (!isScannerViewInactive()) {
        console.warn('[OmiHubScanner] Camera start error:', err);
        var errMsg = (err && err.message) ? err.message : 'Bị từ chối quyền';
        if (statusText) statusText.innerText = 'Lỗi truy cập camera: ' + errMsg;
        if (typeof window.showToast === 'function') window.showToast('❌ Không thể mở camera: ' + errMsg, 'error');
      }
      return false;
    }
  }

  function stopCamera() {
    state.cameraSessionId = (state.cameraSessionId || 0) + 1;
    state.cameraStarting = false;
    clearPendingResolveResumeTimer();
    stopScanLoop();
    if (state.stream) {
      stopMediaStreamTracks(state.stream);
      state.stream = null;
    }
    state.detector = null;
    state.decoderEngine = 'none';
    resetCameraUiToStopped();
  }

  function toggleCamera() {
    if (state.cameraStarting || state.stream || state.scanning) {
      stopCamera();
    } else {
      startCamera();
    }
  }

  async function flipCamera() {
    var shouldRestart = Boolean(state.cameraStarting || state.stream || state.scanning);
    state.facingMode = (state.facingMode === 'environment') ? 'user' : 'environment';
    var targetFacing = state.facingMode;
    if (shouldRestart) {
      var started = await startCamera();
      if (started && state.facingMode === targetFacing && !isScannerViewInactive() && typeof window.showToast === 'function') {
        window.showToast('Đã chuyển sang camera: ' + (targetFacing === 'environment' ? 'Sau' : 'Trước'));
      }
    }
  }

  async function toggleTorch() {
    if (!state.stream || !isCameraSessionCurrent(state.cameraSessionId)) return;
    var track = typeof state.stream.getVideoTracks === 'function' ? state.stream.getVideoTracks()[0] : null;
    if (!track) return;
    var mySessionId = state.cameraSessionId;
    var nextTorch = !state.torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: nextTorch }]
      });
      if (!isCameraSessionCurrent(mySessionId)) return;
      state.torchOn = nextTorch;
      var btnTorch = document.getElementById('btn-scanner-toggle-torch');
      if (btnTorch) {
        if (state.torchOn) btnTorch.classList.add('active');
        else btnTorch.classList.remove('active');
      }
    } catch (e) {
      if (isCameraSessionCurrent(mySessionId)) {
        console.warn('[OmiHubScanner] Torch error:', e);
      }
    }
  }

  async function tuneCameraTrack(track, expectedSessionId) {
    if (!track || typeof track.applyConstraints !== 'function') return;
    try {
      var caps = typeof track.getCapabilities === 'function' ? (track.getCapabilities() || {}) : {};
      var advanced = [];
      if (Array.isArray(caps.focusMode) && caps.focusMode.indexOf('continuous') !== -1) {
        advanced.push({ focusMode: 'continuous' });
      }
      if (Array.isArray(caps.exposureMode) && caps.exposureMode.indexOf('continuous') !== -1) {
        advanced.push({ exposureMode: 'continuous' });
      }
      if (advanced.length > 0 && isCameraSessionCurrent(expectedSessionId)) {
        await track.applyConstraints({ advanced: advanced });
      }
    } catch (_) {}
  }

  var ponyfillLoadPromise = null;
  var capturedScannerScriptHref = '';
  try {
    if (typeof document !== 'undefined' && document && document.currentScript && document.currentScript.src) {
      capturedScannerScriptHref = String(document.currentScript.src);
    }
  } catch (_) {}

  function resolveScannerVendorUrl(fileName) {
    if (fileName === 'barcode-detector-ponyfill.min.js' && window.__OMIHUB_SCANNER_PONYFILL_URL__) {
      return String(window.__OMIHUB_SCANNER_PONYFILL_URL__);
    }
    if (fileName === 'zxing_reader.wasm' && window.__OMIHUB_SCANNER_WASM_URL__) {
      return String(window.__OMIHUB_SCANNER_WASM_URL__);
    }
    var scriptHref = capturedScannerScriptHref;
    if (!scriptHref && typeof document !== 'undefined' && document && typeof document.querySelectorAll === 'function') {
      try {
        var scripts = document.querySelectorAll('script[src]');
        for (var si = 0; si < scripts.length; si++) {
          var sSrc = scripts[si] && scripts[si].src ? String(scripts[si].src) : '';
          if (sSrc.indexOf('omihub-camera-scanner.js') !== -1) {
            scriptHref = sSrc;
            break;
          }
        }
      } catch (_) {}
    }
    try {
      if (scriptHref) {
        return new window.URL('../vendor/' + fileName, scriptHref).href;
      }
      if (typeof window.location !== 'undefined' && window.location && window.location.href && window.location.href.indexOf('http') === 0) {
        return new window.URL('/js/vendor/' + fileName, window.location.href).href;
      }
    } catch (_) {}
    return '/js/vendor/' + fileName;
  }

  function loadBarcodePonyfillScript() {
    if (window.BarcodeDetectionAPI && typeof window.BarcodeDetectionAPI.BarcodeDetector === 'function') {
      return Promise.resolve(window.BarcodeDetectionAPI);
    }
    if (typeof document === 'undefined' || !document || typeof document.createElement !== 'function') {
      return Promise.resolve(null);
    }
    if (ponyfillLoadPromise) return ponyfillLoadPromise;

    var srcUrl = resolveScannerVendorUrl('barcode-detector-ponyfill.min.js');
    var settled = false;
    var loadPromise = new Promise(function (resolve) {
      var existing = typeof document.getElementById === 'function' ? document.getElementById('omihub-barcode-ponyfill-script') : null;
      if (existing) {
        if (window.BarcodeDetectionAPI && typeof window.BarcodeDetectionAPI.BarcodeDetector === 'function') {
          settled = true;
          ponyfillLoadPromise = null;
          resolve(window.BarcodeDetectionAPI);
          return;
        }
        if (existing.parentNode && typeof existing.parentNode.removeChild === 'function') {
          existing.parentNode.removeChild(existing);
        }
      }
      var targetParent = document.head || document.body;
      if (!targetParent || typeof targetParent.appendChild !== 'function') {
        settled = true;
        ponyfillLoadPromise = null;
        resolve(null);
        return;
      }
      var script = document.createElement('script');
      script.id = 'omihub-barcode-ponyfill-script';
      script.src = srcUrl;
      script.async = true;
      script.onload = function () {
        settled = true;
        ponyfillLoadPromise = null;
        resolve(window.BarcodeDetectionAPI && typeof window.BarcodeDetectionAPI.BarcodeDetector === 'function' ? window.BarcodeDetectionAPI : null);
      };
      script.onerror = function () {
        settled = true;
        ponyfillLoadPromise = null;
        if (script.parentNode && typeof script.parentNode.removeChild === 'function') {
          script.parentNode.removeChild(script);
        }
        resolve(null);
      };
      targetParent.appendChild(script);
    });
    if (!settled) ponyfillLoadPromise = loadPromise;
    return loadPromise;
  }

  var stableWasmOverrides = null;
  var stableWasmUrl = '';
  function getStableWasmOverrides() {
    var nextUrl = resolveScannerVendorUrl('zxing_reader.wasm');
    if (!stableWasmOverrides || stableWasmUrl !== nextUrl) {
      stableWasmUrl = nextUrl;
      stableWasmOverrides = {
        locateFile: function (fileName, prefix) {
          var name = String(fileName || '');
          if (name.indexOf('.wasm') !== -1) {
            return stableWasmUrl;
          }
          return (prefix || '') + name;
        }
      };
    }
    return stableWasmOverrides;
  }

  // Detection Engine (Native Hardware -> Self-Hosted ZXing WASM Fallback)
  var SCANNER_REQUESTED_FORMATS = ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'itf', 'codabar', 'upc_a', 'upc_e'];

  async function resolveFormatsForDetector(DetectorClass, expectedSessionId) {
    var hasExpected = expectedSessionId !== undefined;
    var formatsToUse = SCANNER_REQUESTED_FORMATS;
    if (DetectorClass && typeof DetectorClass.getSupportedFormats === 'function') {
      try {
        var supported = await DetectorClass.getSupportedFormats();
        if (hasExpected && !isCameraSessionCurrent(expectedSessionId)) {
          return { cancelled: true, formats: formatsToUse };
        }
        if (Array.isArray(supported) && supported.length > 0) {
          formatsToUse = SCANNER_REQUESTED_FORMATS.filter(function (f) { return supported.indexOf(f) !== -1; });
          if (formatsToUse.length === 0) formatsToUse = supported;
        }
      } catch (_) {
        if (hasExpected && !isCameraSessionCurrent(expectedSessionId)) {
          return { cancelled: true, formats: formatsToUse };
        }
      }
    }
    if (hasExpected && !isCameraSessionCurrent(expectedSessionId)) {
      return { cancelled: true, formats: formatsToUse };
    }
    return { cancelled: false, formats: formatsToUse };
  }

  async function initBarcodeDetector(expectedSessionId) {
    var hasExpected = expectedSessionId !== undefined;
    if (hasExpected && !isCameraSessionCurrent(expectedSessionId)) {
      return false;
    }

    var nativeFailureReason = '';
    if (typeof window.BarcodeDetector !== 'undefined') {
      try {
        var nativeFmtRes = await resolveFormatsForDetector(window.BarcodeDetector, expectedSessionId);
        if (nativeFmtRes.cancelled) return false;
        state.detector = new window.BarcodeDetector({ formats: nativeFmtRes.formats });
        state.barcodeDetectorSupported = true;
        state.decoderEngine = 'native';
        renderBarcodeDetectorWarning(true);
        return true;
      } catch (nativeErr) {
        if (hasExpected && !isCameraSessionCurrent(expectedSessionId)) return false;
        nativeFailureReason = (nativeErr && nativeErr.message) ? nativeErr.message : 'Lỗi khởi tạo BarcodeDetector.';
      }
    } else {
      nativeFailureReason = 'Thiết bị/trình duyệt chưa hỗ trợ BarcodeDetector phần cứng.';
    }

    // Fallback for iOS Safari / WebKit / unsupported desktop browsers: Self-hosted ZXing WASM
    var api = null;
    try {
      api = await loadBarcodePonyfillScript();
      if (hasExpected && !isCameraSessionCurrent(expectedSessionId)) return false;
      if (api && typeof api.BarcodeDetector === 'function') {
        var wasmOverrides = getStableWasmOverrides();
        if (typeof api.setZXingModuleOverrides === 'function') {
          api.setZXingModuleOverrides(wasmOverrides);
        }
        if (typeof api.prepareZXingModule === 'function') {
          await api.prepareZXingModule({ overrides: wasmOverrides, fireImmediately: true });
          if (hasExpected && !isCameraSessionCurrent(expectedSessionId)) return false;
        }
        var wasmFmtRes = await resolveFormatsForDetector(api.BarcodeDetector, expectedSessionId);
        if (wasmFmtRes.cancelled) return false;
        state.detector = new api.BarcodeDetector({ formats: wasmFmtRes.formats });
        state.barcodeDetectorSupported = true;
        state.decoderEngine = 'zxing-wasm';
        renderBarcodeDetectorWarning(true);
        return true;
      }
    } catch (wasmErr) {
      if (api && typeof api.purgeZXingModule === 'function') {
        try { api.purgeZXingModule(); } catch (_) {}
      }
      if (hasExpected && !isCameraSessionCurrent(expectedSessionId)) return false;
      nativeFailureReason = (wasmErr && wasmErr.message) ? wasmErr.message : nativeFailureReason;
    }

    state.detector = null;
    state.barcodeDetectorSupported = false;
    state.decoderEngine = 'none';
    renderBarcodeDetectorWarning(false, nativeFailureReason || 'Thiết bị/trình duyệt chưa hỗ trợ giải mã camera.');
    return typeof window.BarcodeDetector === 'undefined';
  }

  function renderBarcodeDetectorWarning(isSupported, reason) {
    var warningContainer = document.getElementById('scanner-detector-warning-box');
    if (!warningContainer) return;
    if (isSupported) {
      warningContainer.style.display = 'none';
      warningContainer.innerHTML = '';
    } else {
      warningContainer.style.display = 'block';
      warningContainer.innerHTML = [
        '<div style="background:#fffbeb; color:#92400e; border:1px solid #fcd34d; border-radius:6px; padding:8px 12px; font-size:12px; margin-bottom:10px; display:flex; align-items:center; gap:8px;">',
        '  <span style="font-size:16px;">⚠️</span>',
        '  <span><strong>CAMERA_DECODE_UNSUPPORTED:</strong> Trình duyệt/thiết bị này chưa hỗ trợ <code>BarcodeDetector</code> phần cứng trực tiếp' + (reason ? ' (' + escapeHtml(reason) + ')' : '') + '. Vui lòng sử dụng máy quét mã vạch (Barcode Gun) hoặc nhập mã thủ công vào ô bên dưới.</span>',
        '</div>'
      ].join('');
    }
  }

  var cropCanvas = null;
  var fullScanCanvas = null;
  function applyContrastBoost(ctx, w, h) {
    if (!ctx || typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') return;
    try {
      var img = ctx.getImageData(0, 0, w, h);
      var data = img && img.data;
      if (!data) return;
      for (var i = 0; i < data.length; i += 4) {
        var lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
        var stretched = lum < 128 ? Math.max(0, Math.round((lum - 128) * 1.45 + 128)) : Math.min(255, Math.round((lum - 128) * 1.45 + 128));
        data[i] = stretched;
        data[i + 1] = stretched;
        data[i + 2] = stretched;
      }
      ctx.putImageData(img, 0, 0);
    } catch (_) {}
  }

  function getBoundedFullCanvas(video) {
    if (!video || !video.videoWidth || !video.videoHeight) return null;
    if (!fullScanCanvas) fullScanCanvas = document.createElement('canvas');
    var vw = video.videoWidth;
    var vh = video.videoHeight;
    var maxDim = 960;
    var scale = Math.min(1, maxDim / Math.max(vw, vh));
    var dw = Math.max(1, Math.round(vw * scale));
    var dh = Math.max(1, Math.round(vh * scale));
    fullScanCanvas.width = dw;
    fullScanCanvas.height = dh;
    var ctx = fullScanCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || typeof ctx.drawImage !== 'function') return null;
    ctx.drawImage(video, 0, 0, vw, vh, 0, 0, dw, dh);
    return fullScanCanvas;
  }

  function getReticleCropCanvas(video, boostContrast) {
    if (!video || !video.videoWidth || !video.videoHeight) return null;
    if (!cropCanvas) cropCanvas = document.createElement('canvas');
    var vw = video.videoWidth;
    var vh = video.videoHeight;
    var cw = Math.max(160, Math.floor(vw * 0.86));
    var ch = Math.max(160, Math.floor(vh * 0.64));
    if (cw > vw) cw = vw;
    if (ch > vh) ch = vh;
    var sx = Math.floor((vw - cw) / 2);
    var sy = Math.floor((vh - ch) / 2);

    cropCanvas.width = cw;
    cropCanvas.height = ch;
    var ctx = cropCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || typeof ctx.drawImage !== 'function') return null;
    ctx.drawImage(video, sx, sy, cw, ch, 0, 0, cw, ch);
    if (boostContrast) {
      applyContrastBoost(ctx, cw, ch);
    }
    return cropCanvas;
  }

  function startScanLoop(expectedSessionId) {
    var mySessionId = expectedSessionId !== undefined ? expectedSessionId : state.cameraSessionId;
    if (!state.stream || !isCameraSessionCurrent(mySessionId)) {
      stopScanLoop();
      return;
    }

    state.scanning = true;
    state.scanLoopToken = (state.scanLoopToken || 0) + 1;
    var myLoopToken = state.scanLoopToken;
    var video = document.getElementById('scanner-camera-video');
    var lastScanAttemptMs = 0;
    var frameCounter = 0;

    function isLoopAlive() {
      return state.scanning &&
        state.scanLoopToken === myLoopToken &&
        Boolean(state.stream) &&
        isCameraSessionCurrent(mySessionId);
    }

    async function checkFrame() {
      if (!isLoopAlive()) {
        if (activeScanLoopToken === myLoopToken) activeScanLoopToken = 0;
        if (state.scanning && state.scanLoopToken === myLoopToken && isScannerViewInactive()) {
          stopCamera();
        }
        return;
      }

      if (!video || !video.videoWidth) {
        if (isLoopAlive()) {
          requestAnimationFrame(checkFrame);
        } else if (activeScanLoopToken === myLoopToken) {
          activeScanLoopToken = 0;
        }
        return;
      }

      if (!state.detector) {
        if (activeScanLoopToken === myLoopToken) activeScanLoopToken = 0;
        return;
      }

      // Mutex: Do not scan frame if another resolution or mutation is in flight
      if (state.resolving || state.mutating) {
        if (isLoopAlive()) {
          requestAnimationFrame(checkFrame);
        } else if (activeScanLoopToken === myLoopToken) {
          activeScanLoopToken = 0;
        }
        return;
      }

      var nowMs = Date.now();
      var throttleMs = Number(state.scanThrottleMs || 0);
      if (throttleMs > 0 && lastScanAttemptMs > 0 && nowMs > lastScanAttemptMs && (nowMs - lastScanAttemptMs) < throttleMs) {
        if (isLoopAlive()) {
          requestAnimationFrame(checkFrame);
        } else if (activeScanLoopToken === myLoopToken) {
          activeScanLoopToken = 0;
        }
        return;
      }
      lastScanAttemptMs = nowMs;
      frameCounter += 1;

      if (state.detector) {
        try {
          var primarySource = video;
          if (state.decoderEngine === 'zxing-wasm') {
            var bounded = getBoundedFullCanvas(video);
            if (bounded) primarySource = bounded;
          }
          var codes = await state.detector.detect(primarySource);
          if (!isLoopAlive()) {
            if (activeScanLoopToken === myLoopToken) activeScanLoopToken = 0;
            return;
          }
          if (codes && codes.length > 0 && codes[0].rawValue) {
            if (handleScanCode(codes[0].rawValue, codes[0].format || 'barcode')) {
              if (activeScanLoopToken === myLoopToken) activeScanLoopToken = 0;
              return;
            }
          }
          // Try reticle crop (wide enough for 1D shipping labels + contrast boost every 3rd cycle)
          var cCanvas = getReticleCropCanvas(video, (frameCounter % 3) === 0);
          if (cCanvas) {
            var cropCodes = await state.detector.detect(cCanvas);
            if (!isLoopAlive()) {
              if (activeScanLoopToken === myLoopToken) activeScanLoopToken = 0;
              return;
            }
            if (cropCodes && cropCodes.length > 0 && cropCodes[0].rawValue) {
              if (handleScanCode(cropCodes[0].rawValue, cropCodes[0].format || 'barcode')) {
                if (activeScanLoopToken === myLoopToken) activeScanLoopToken = 0;
                return;
              }
            }
          }
        } catch (_) {}
      }

      if (isLoopAlive()) {
        requestAnimationFrame(checkFrame);
      } else if (activeScanLoopToken === myLoopToken) {
        activeScanLoopToken = 0;
      }
    }

    activeScanLoopToken = myLoopToken;
    requestAnimationFrame(checkFrame);
  }

  function stopScanLoop() {
    activeScanLoopToken = 0;
    state.scanning = false;
    state.scanLoopToken = (state.scanLoopToken || 0) + 1;
  }

  // Snapshot photo from current video frame
  function capturePhotoThumbnail() {
    var video = document.getElementById('scanner-camera-video');
    if (!video || !video.videoWidth || !state.autoPhoto) return null;
    try {
      var canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = Math.round((video.videoHeight / video.videoWidth) * 320);
      var ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.65);
    } catch (_) {
      return null;
    }
  }

  // Clean scan input & extract tracking / order
  function normalizeScanValue(raw) {
    var str = String(raw || '').trim();
    if (!str) return '';
    // If QR contains URL, extract code param or path
    if (str.startsWith('http://') || str.startsWith('https://')) {
      try {
        var u = new URL(str);
        var qCode = u.searchParams.get('order_sn') || u.searchParams.get('order_id') || u.searchParams.get('tracking_number') || u.searchParams.get('code');
        if (qCode) return qCode.trim();
        var parts = u.pathname.split('/').filter(Boolean);
        if (parts.length > 0) return parts[parts.length - 1].trim();
      } catch (_) {}
    }
    return str;
  }

  // Scan Processing — returns true iff resolveAndExecute was dispatched (P1-F16-01 loop survival)
  function handleScanCode(rawValue, symbology) {
    if (state.resolving || state.mutating) return false;
    var code = normalizeScanValue(rawValue);
    if (!code) return false;

    var now = Date.now();
    if (code === state.lastScannedCode && (now - state.lastScannedAt) < state.scanCooldownMs) {
      return false; // Debounce rapid multi-scan of identical barcode without halting scan loop
    }
    state.lastScannedCode = code;
    state.lastScannedAt = now;

    playScanBeep('ok');
    var photoThumb = capturePhotoThumbnail();
    resolveAndExecute(code, symbology, photoThumb);
    return true;
  }

  // Order Resolution from Live Memory or API — EXACT MATCHING ONLY (P1-1 Fix)
  function resolveOrderLocally(code) {
    var orders = (window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.orders) || [];
    var cleanCode = String(code || '').trim().toUpperCase();
    if (!cleanCode) return null;

    var matches = orders.filter(function (o) {
      var sn = String(o.order_sn || '').trim().toUpperCase();
      var id = String(o.id || o.order_id || '').trim().toUpperCase();
      var trk = String(o.tracking_number || '').trim().toUpperCase();
      var revTrk = String(o.reverse_tracking_number || '').trim().toUpperCase();
      var rma = String(o.rma_number || o.reverse_id || o.return_sn || '').trim().toUpperCase();
      return (cleanCode === sn || cleanCode === id || cleanCode === trk || (revTrk && cleanCode === revTrk) || (rma && cleanCode === rma));
    });

    if (matches.length > 1) {
      // Ambiguity detected across multiple shops! Fail closed.
      return {
        _ambiguous: true,
        count: matches.length,
        code: cleanCode
      };
    }

    return matches.length === 1 ? matches[0] : null;
  }

  async function resolveAndExecute(code, symbology, photoThumb) {
    if (state.resolving) return;
    state.resolving = true;
    state.pendingAction = null;
    var sessionAtResolve = state.cameraSessionId;
    var myResolveToken = (state.resolveToken = (state.resolveToken || 0) + 1);
    var resolveSignal = createRequestAbortSignal(true);

    try {
      var order = resolveOrderLocally(code);

      // If not found locally, probe API with exact match verification
      if (!order && window.apiRequest) {
        try {
          var res = await window.apiRequest('GET', '/api/v1/orders', {
            query: { search: code, limit: 10 },
            signal: resolveSignal
          });
          if (state.resolveToken !== myResolveToken || isScannerViewInactive()) {
            return;
          }
          if (res && res.ok && res.json && Array.isArray(res.json.data)) {
            var cleanCode = String(code).trim().toUpperCase();
            var remoteMatches = res.json.data.filter(function (o) {
              var sn = String(o.order_sn || '').trim().toUpperCase();
              var id = String(o.id || o.order_id || '').trim().toUpperCase();
              var trk = String(o.tracking_number || '').trim().toUpperCase();
              var revTrk = String(o.reverse_tracking_number || '').trim().toUpperCase();
              var rma = String(o.rma_number || o.reverse_id || o.return_sn || '').trim().toUpperCase();
              return (cleanCode === sn || cleanCode === id || cleanCode === trk || (revTrk && cleanCode === revTrk) || (rma && cleanCode === rma));
            });
            if (remoteMatches.length > 1) {
              order = { _ambiguous: true, count: remoteMatches.length, code: cleanCode };
            } else if (remoteMatches.length === 1) {
              order = remoteMatches[0];
            }
          }
        } catch (_) {}
      }

      if (state.resolveToken !== myResolveToken || isScannerViewInactive()) {
        return;
      }

      state.currentResolvedOrder = order || null;

      if (state.mode === 'packing') {
        executePackingWorkflow(code, symbology, order, photoThumb);
      } else if (state.mode === 'view') {
        executeViewWorkflow(code, symbology, order);
      } else if (state.mode === 'return') {
        executeReturnWorkflow(code, symbology, order, photoThumb);
      }
    } finally {
      if (currentResolveAbortController && currentResolveAbortController.signal === resolveSignal) {
        currentResolveAbortController = null;
      }
      if (state.resolveToken === myResolveToken) {
        state.resolving = false;
      }
      // Resume scanning loop after short pause only for the owning camera session
      if (state.scanning && state.stream && state.resolveToken === myResolveToken && isCameraSessionCurrent(sessionAtResolve)) {
        clearPendingResolveResumeTimer();
        resolveCooldownPending = true;
        resolveResumeTimerId = setTimeout(function () {
          resolveResumeTimerId = null;
          resolveCooldownPending = false;
          ensureScanLoopResumed(sessionAtResolve);
        }, 1500);
      }
    }
  }

  // Workflows — NO CLIENT AUTO-MUTATION (P0-1 & P0-2 Fix)
  function executePackingWorkflow(code, symbology, order, photoThumb) {
    if (!order) {
      playScanBeep('error');
      renderResolvedCard(code, symbology, null, photoThumb);
      if (typeof window.showToast === 'function') window.showToast('⚠️ Không tìm thấy đơn hàng cho mã: ' + code, 'warn');
      return;
    }

    if (order._ambiguous) {
      playScanBeep('error');
      renderResolvedCard(code, symbology, order, photoThumb);
      if (typeof window.showToast === 'function') {
        window.showToast('⚠️ Phát hiện ' + order.count + ' đơn hàng trùng mã trên nhiều shop! Vui lòng dùng mã đơn hàng (order_sn) duy nhất.', 'error');
      }
      return;
    }

    var whStatus = String(order.warehouse_status || order.status || '').toUpperCase();
    var isAlreadyPacked = (whStatus === 'DA_DONG_GOI' || whStatus === 'PACKED' || whStatus === 'DA_BAN_GIAO');
    var isReturnOrCancel = (whStatus === 'CANCELLED' || whStatus === 'RETURN' || whStatus === 'TO_RETURN' || whStatus === 'REFUND');

    if (isReturnOrCancel) {
      playScanBeep('error');
      renderResolvedCard(code, symbology, order, photoThumb);
      if (typeof window.showToast === 'function') window.showToast('⛔ Đơn hàng đã HỦY/HOÀN. Không thể đóng gói!', 'error');
      return;
    }

    if (isAlreadyPacked) {
      playScanBeep('warn');
      renderResolvedCard(code, symbology, order, photoThumb);
      if (typeof window.showToast === 'function') {
        window.showToast('ℹ️ Đơn hàng #' + (order.order_sn || order.id) + ' ĐÃ ĐÓNG GÓI trước đó. (Idempotent)', 'info');
      }
      return;
    }

    // Stage pending confirmation — DO NOT AUTO MUTATE CLIENT STATE!
    state.pendingAction = {
      type: 'pack',
      order: order,
      code: code,
      photoThumb: photoThumb
    };

    renderResolvedCard(code, symbology, order, photoThumb);
    if (typeof window.showToast === 'function') {
      window.showToast('🔍 Đã nhận diện đơn #' + (order.order_sn || order.id) + '. Bấm "Xác Nhận Đóng Gói" để cập nhật lên máy chủ.');
    }
  }

  function executeViewWorkflow(code, symbology, order) {
    renderResolvedCard(code, symbology, order, null);
    if (!order) {
      playScanBeep('error');
      if (typeof window.showToast === 'function') window.showToast('⚠️ Không tìm thấy đơn hàng cho mã: ' + code, 'warn');
      return;
    }
    if (order._ambiguous) {
      playScanBeep('error');
      if (typeof window.showToast === 'function') window.showToast('⚠️ Trùng mã trên ' + order.count + ' shop khác nhau!', 'error');
      return;
    }
    if (typeof window.showToast === 'function') {
      window.showToast('🔍 Đã tra cứu thông tin đơn #' + (order.order_sn || order.id));
    }
  }

  function executeReturnWorkflow(code, symbology, order, photoThumb) {
    if (!order) {
      playScanBeep('error');
      renderResolvedCard(code, symbology, null, photoThumb);
      if (typeof window.showToast === 'function') window.showToast('⚠️ Không tìm thấy thông tin đơn hoàn cho mã: ' + code, 'warn');
      return;
    }

    if (order._ambiguous) {
      playScanBeep('error');
      renderResolvedCard(code, symbology, order, photoThumb);
      if (typeof window.showToast === 'function') {
        window.showToast('⚠️ Phát hiện ' + order.count + ' đơn hoàn trùng mã! Vui lòng dùng mã đơn hàng duy nhất.', 'error');
      }
      return;
    }

    var statusText = [order.status, order.warehouse_status, order.shipping_status].map(function (v) { return String(v || '').toUpperCase(); }).join(' ');
    var isReturnEligible = statusText.includes('RETURN') || statusText.includes('REFUND') || statusText.includes('HOAN') || statusText.includes('FAILED_DELIVERY');

    if (!isReturnEligible) {
      playScanBeep('error');
      renderResolvedCard(code, symbology, order, photoThumb);
      if (typeof window.showToast === 'function') {
        window.showToast('⚠️ Đây là bưu kiện giao đi (Outbound), không phải bưu kiện hoàn trả! Chuyển sang Xem đơn.', 'warn');
      }
      return;
    }

    var whStatus = String(order.warehouse_status || '').toUpperCase();
    if (whStatus === 'DA_NHAN_HOAN' || whStatus === 'RETURNED') {
      playScanBeep('warn');
      renderResolvedCard(code, symbology, order, photoThumb);
      if (typeof window.showToast === 'function') {
        window.showToast('ℹ️ Đơn hàng #' + (order.order_sn || order.id) + ' ĐÃ GHI NHẬN HOÀN trước đó. (Idempotent)', 'info');
      }
      return;
    }

    // Stage pending return confirmation — DO NOT AUTO MUTATE CLIENT STATE!
    state.pendingAction = {
      type: 'return',
      order: order,
      code: code,
      photoThumb: photoThumb
    };

    renderResolvedCard(code, symbology, order, photoThumb);
    if (typeof window.showToast === 'function') {
      window.showToast('🔍 Đã nhận diện bưu kiện hoàn #' + (order.order_sn || order.id) + '. Bấm "Xác Nhận Nhận Hoàn" để cập nhật lên máy chủ.');
    }
  }

  // Server Response Inspector & Typed Contract Adapter (P0-1, P0-2, P0-3, P1-1 Typed Poststate Fix)
  function inspectServerResponse(res, context) {
    context = context || {};
    if (!res) {
      return {
        isSuccess: false,
        httpStatus: 0,
        json: null,
        serverOrder: null,
        isIdempotentNoOp: false,
        isBlocked: false,
        blockedCode: 'NETWORK_TIMEOUT',
        errorMessage: 'Không có phản hồi từ máy chủ (Network Timeout / Offline).'
      };
    }
    var httpStatus = typeof res.status === 'number' ? res.status : (res.ok ? 200 : 500);
    var httpOk = (httpStatus >= 200 && httpStatus < 300);
    var json = res.json || {};

    var statusField = String(json.status || '').toLowerCase();
    var hasOkStatus = (statusField === 'ok');
    var isErrorStatus = (statusField === 'error' || statusField === 'unauthorized' || statusField === 'forbidden');

    var isBlocked = (httpStatus === 409 || statusField === 'blocked' || Boolean(json.ambiguous));
    var blockedCode = json.blocked_code || (isBlocked ? 'MUTATION_BLOCKED' : '');

    var targetOrderId = context.targetOrderId ? String(context.targetOrderId).trim() : '';
    var targetOrderSn = context.targetOrderSn ? String(context.targetOrderSn).trim() : '';
    var targetShop = context.targetShop ? String(context.targetShop).trim().toLowerCase() : '';
    var targetPlatform = context.targetPlatform ? String(context.targetPlatform).trim().toLowerCase() : '';
    var orderSpecificError = '';

    // 1. Inspect error lists for target order (e.g. bulk-oms-status)
    if (Array.isArray(json.errors) && targetOrderId) {
      var matchedErr = json.errors.find(function(e) {
        var eid = String(e.order_id || e.id || '').trim();
        return eid === targetOrderId || (targetOrderSn && eid === targetOrderSn);
      });
      if (matchedErr) {
        orderSpecificError = matchedErr.error || matchedErr.message || 'Lỗi cập nhật đơn hàng trên máy chủ.';
      }
    }

    // 2. Resolve authoritative serverOrder readback from json.order or json.orders
    var serverOrder = null;
    if (json && json.order && typeof json.order === 'object') {
      serverOrder = json.order;
    } else if (json && Array.isArray(json.orders) && targetOrderId) {
      serverOrder = json.orders.find(function(o) {
        var oid = String(o.order_id || o.id || o.order_sn || '').trim();
        return oid === targetOrderId || (targetOrderSn && oid === targetOrderSn);
      }) || null;
    }

    // 3. Check bulk operation membership
    var targetInUpdated = false;
    var targetInSkipped = false;
    if (Array.isArray(json.updated_ids) && targetOrderId) {
      targetInUpdated = json.updated_ids.some(function(id) {
        var cid = String(id).trim();
        return cid === targetOrderId || (targetOrderSn && cid === targetOrderSn);
      });
    }
    if (Array.isArray(json.skipped_ids) && targetOrderId) {
      targetInSkipped = json.skipped_ids.some(function(id) {
        var cid = String(id).trim();
        return cid === targetOrderId || (targetOrderSn && cid === targetOrderSn);
      });
    }

    // 4. Operation-specific typed poststate validation (FAIL-CLOSED on BOTH pack and return)
    var poststateVerified = false;
    if (httpOk && !isErrorStatus && !isBlocked && !orderSpecificError) {
      if (context.operation === 'pack' || context.operation === 'return') {
        if (!serverOrder) {
          isBlocked = true;
          blockedCode = 'BLOCKED_SERVER_READBACK_MISMATCH';
          orderSpecificError = 'BLOCKED_SERVER_READBACK_MISMATCH: Máy chủ không trả về trạng thái đơn hàng D1 xác thực sau khi ghi.';
        } else {
          var serverOrderId = String(serverOrder.order_id || serverOrder.id || serverOrder.order_sn || '').trim();
          var serverShop = String(serverOrder.shop || serverOrder.shop_id || '').trim().toLowerCase();
          var serverPlatform = String(serverOrder.platform || serverOrder.channel || '').trim().toLowerCase();
          var serverShipping = String(serverOrder.shipping_status || '').trim().toUpperCase();
          var serverOms = String(serverOrder.oms_status || serverOrder.status || '').trim().toUpperCase();
          var serverReceivedAt = String(serverOrder.return_received_at || serverOrder.returned_at || '').trim();

          var idMatches = !targetOrderId || (serverOrderId && (serverOrderId === targetOrderId || (targetOrderSn && serverOrderId === targetOrderSn)));
          if (!idMatches) {
            isBlocked = true;
            blockedCode = 'BLOCKED_SERVER_READBACK_MISMATCH';
            orderSpecificError = 'BLOCKED_SERVER_READBACK_MISMATCH: Máy chủ trả về đơn khác (' + (serverOrderId || 'MISSING') + ') không khớp với đơn yêu cầu (' + targetOrderId + ').';
          } else if (targetShop && serverShop && serverShop !== targetShop) {
            isBlocked = true;
            blockedCode = 'BLOCKED_SERVER_READBACK_MISMATCH';
            orderSpecificError = 'BLOCKED_SERVER_READBACK_MISMATCH: Máy chủ trả về shop khác (' + serverOrder.shop + ') không khớp với shop yêu cầu (' + context.targetShop + ').';
          } else if (targetPlatform && serverPlatform && serverPlatform !== targetPlatform) {
            isBlocked = true;
            blockedCode = 'BLOCKED_SERVER_READBACK_MISMATCH';
            orderSpecificError = 'BLOCKED_SERVER_READBACK_MISMATCH: Máy chủ trả về sàn khác (' + serverPlatform + ') không khớp với sàn yêu cầu (' + context.targetPlatform + ').';
          } else if (context.operation === 'pack') {
            var isTerminalNonPack = /^(RETURN|CANCELLED|CANCELED|REFUND)$/.test(serverOms);
            if (serverShipping !== 'LOGISTICS_PACKAGED' || isTerminalNonPack) {
              isBlocked = true;
              blockedCode = 'BLOCKED_SERVER_READBACK_MISMATCH';
              orderSpecificError = 'BLOCKED_SERVER_READBACK_MISMATCH: Trạng thái đơn trên D1 là (' + (serverOms || '--') + ' / ' + (serverShipping || 'MISSING') + '), không đạt LOGISTICS_PACKAGED.';
            } else {
              poststateVerified = true;
            }
          } else if (context.operation === 'return') {
            if (serverShipping !== 'LOGISTICS_RETURN_PACKAGE_RECEIVED' || !serverReceivedAt) {
              isBlocked = true;
              blockedCode = 'BLOCKED_SERVER_READBACK_MISMATCH';
              orderSpecificError = 'BLOCKED_SERVER_READBACK_MISMATCH: Trạng thái đơn hoàn trên D1 (' + (serverShipping || 'MISSING') + ') chưa đạt LOGISTICS_RETURN_PACKAGE_RECEIVED hoặc thiếu thời gian nhận hoàn (return_received_at).';
            } else {
              poststateVerified = true;
            }
          }
        }
      } else {
        poststateVerified = true;
      }
    }

    // 5. Idempotent no-op check (ONLY valid if poststateVerified is true!)
    var isIdempotentNoOp = Boolean(
      poststateVerified &&
      !isBlocked &&
      !orderSpecificError &&
      (hasOkStatus || statusField === 'partial') &&
      (
        json.changed === false ||
        json.already_received === true ||
        targetInSkipped ||
        (typeof json.skipped_no_change === 'number' && json.skipped_no_change > 0 && json.updated === 0)
      )
    );

    // 6. Semantic success evaluation (FAIL-CLOSED):
    var isSemanticSuccess = false;
    if (!isErrorStatus && !isBlocked && !orderSpecificError && poststateVerified) {
      if (context.operation === 'pack') {
        if (Array.isArray(json.updated_ids) || Array.isArray(json.skipped_ids)) {
          isSemanticSuccess = Boolean(targetInUpdated || targetInSkipped);
        } else if (typeof json.error_count === 'number' && json.error_count > 0 && json.updated === 0 && !isIdempotentNoOp) {
          isSemanticSuccess = false;
        } else if (json.changed === true || (typeof json.updated === 'number' && json.updated > 0) || isIdempotentNoOp || (hasOkStatus && (!json.errors || !json.errors.length))) {
          isSemanticSuccess = true;
        }
      } else if (context.operation === 'return') {
        if (hasOkStatus || json.success === true || json.already_received === true) {
          isSemanticSuccess = true;
        }
      } else {
        isSemanticSuccess = Boolean(
          json.success === true ||
          hasOkStatus ||
          json.changed === true ||
          (typeof json.updated === 'number' && json.updated > 0) ||
          isIdempotentNoOp
        );
      }
    }

    var isSuccess = httpOk && isSemanticSuccess && poststateVerified && !orderSpecificError && !isBlocked;

    var errorMessage = '';
    if (!isSuccess) {
      if (orderSpecificError) errorMessage = orderSpecificError;
      else if (typeof json.error === 'string') errorMessage = json.error;
      else if (json.error && typeof json.error.message === 'string') errorMessage = json.error.message;
      else if (typeof json.message === 'string') errorMessage = json.message;
      else if (isBlocked) errorMessage = 'Thao tác bị máy chủ từ chối / khóa (HTTP 409 - Mutation Blocked).';
      else errorMessage = 'Lỗi máy chủ trả về mã HTTP ' + httpStatus;
    }

    return {
      isSuccess: isSuccess,
      httpStatus: httpStatus,
      json: json,
      serverOrder: serverOrder,
      isIdempotentNoOp: isIdempotentNoOp,
      isBlocked: isBlocked,
      blockedCode: blockedCode,
      errorMessage: errorMessage
    };
  }

  // Scoped GET Reconciliation after Timeout / Abort (Prevents double mutation when server already committed)
  async function reconcileOrderFromServer(order, operation, fetchFn) {
    if (!order || !fetchFn) return null;
    var orderSn = String(order.order_sn || order.id || '').trim();
    var orderId = String(order.order_id || order.id || orderSn).trim();
    var targetShop = String(order.shop || '').trim().toLowerCase();
    try {
      var probeRes = await fetchFn('GET', '/api/v1/orders', {
        query: { search: orderId, limit: 10 }
      });
      if (!probeRes || !probeRes.json) return null;
      var list = Array.isArray(probeRes.json.data) ? probeRes.json.data : (Array.isArray(probeRes.json.orders) ? probeRes.json.orders : (probeRes.json.order ? [probeRes.json.order] : []));
      var matched = list.find(function(o) {
        var oid = String(o.order_id || o.id || o.order_sn || '').trim();
        var oshop = String(o.shop || o.shop_id || '').trim().toLowerCase();
        var idOk = (oid === orderId || (orderSn && oid === orderSn));
        var shopOk = (!targetShop || !oshop || oshop === targetShop);
        return idOk && shopOk;
      });
      if (!matched) return null;
      var ship = String(matched.shipping_status || '').trim().toUpperCase();
      var oms = String(matched.oms_status || matched.status || '').trim().toUpperCase();
      var recvAt = String(matched.return_received_at || matched.returned_at || '').trim();
      if (operation === 'pack' && ship === 'LOGISTICS_PACKAGED' && !/^(RETURN|CANCELLED|CANCELED|REFUND)$/.test(oms)) {
        return matched;
      }
      if (operation === 'return' && ship === 'LOGISTICS_RETURN_PACKAGE_RECEIVED' && recvAt.length > 0) {
        return matched;
      }
    } catch (_) {}
    return null;
  }

  // Canonical API Mutation Engine (P0-1, P0-2, P0-3 Server-Verified Transitions)
  async function confirmPackCurrentOrder() {
    if (state.mutating) return;
    if (!state.pendingAction || state.pendingAction.type !== 'pack' || !state.pendingAction.order) {
      if (typeof window.showToast === 'function') window.showToast('⚠️ Không có đơn hàng hợp lệ nào đang chờ xác nhận đóng gói.', 'warn');
      return;
    }

    var order = state.pendingAction.order;
    var orderSn = String(order.order_sn || order.id || '').trim();
    var orderId = String(order.order_id || order.id || orderSn).trim();
    var photoThumb = state.pendingAction.photoThumb;
    var fetchFn = window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request) || null;

    if (!fetchFn) {
      playScanBeep('error');
      if (typeof window.showToast === 'function') {
        window.showToast('❌ Lỗi kết nối: Không tìm thấy API Client OmiHub hoặc mất kết nối mạng. Không thể ghi nhận!', 'error');
      }
      renderMutationError(order, 'MISSING_API_CLIENT: Không tìm thấy API Client OmiHub trên giao diện.');
      return;
    }

    state.mutating = true;
    updateActionButtonState('loading', '⏳ Đang xác nhận lên máy chủ...');

    state.activeRequestToken = (state.activeRequestToken || 0) + 1;
    var currentToken = state.activeRequestToken;
    var sessionAtConfirm = state.cameraSessionId;
    var requestSignal = createRequestAbortSignal(false);

    try {
      // Canonical Warehouse Packing Mutation:
      // Sets OMS workflow status to PENDING / LOGISTICS_PACKAGED.
      // DOES NOT call arrange-shipment (which is carrier booking).
      var res = await fetchFn('PATCH', '/api/orders/' + encodeURIComponent(orderId) + '/oms-status', {
        body: {
          oms_status: 'PENDING',
          shipping_status: 'LOGISTICS_PACKAGED'
        },
        signal: requestSignal
      });

      // If single PATCH route returns 404/405, fallback to bulk OMS status endpoint
      if (res && (res.status === 404 || res.status === 405)) {
        res = await fetchFn('POST', '/api/orders/bulk-oms-status', {
          body: {
            order_ids: [orderId],
            oms_status: 'PENDING',
            shipping_status: 'LOGISTICS_PACKAGED'
          },
          signal: requestSignal
        });
      }

      // Check if stale response due to teardown / view switch
      if (state.activeRequestToken !== currentToken) {
        return;
      }

      var resInfo = inspectServerResponse(res, {
        operation: 'pack',
        targetOrderId: orderId,
        targetOrderSn: orderSn,
        targetShop: order.shop || '',
        targetPlatform: order.platform || order.channel || ''
      });

      if (resInfo.isSuccess && resInfo.serverOrder) {
        // ONLY mutate local state AFTER verified server D1 poststate confirmation!
        var sOrd = resInfo.serverOrder;
        order.warehouse_status = 'DA_DONG_GOI';
        order.shipping_status = sOrd.shipping_status;
        if (sOrd.oms_status) order.oms_status = sOrd.oms_status;
        if (sOrd.status) order.status = sOrd.status;
        order.packed_at = sOrd.packed_at || new Date().toISOString();
        if (photoThumb) order.pack_proof_thumbnail = photoThumb;

        state.pendingAction = null;
        state.lastError = null;

        var statusLabel = resInfo.isIdempotentNoOp
          ? '✅ Đã đóng gói (Server Match - Trùng lặp)'
          : '✅ Đã đóng gói (Server Confirmed)';

        var alreadyLogged = resInfo.isIdempotentNoOp && hasShiftScanRecord(orderSn, 'DA_DONG_GOI');
        if (!alreadyLogged) {
          addShiftScanRecord({
            orderSn: orderSn,
            tracking: order.tracking_number || '--',
            carrier: order.shipping_carrier || 'SPX / J&T / GHN',
            itemsCount: Array.isArray(order.items) ? order.items.length : 1,
            itemsName: Array.isArray(order.items) && order.items[0] ? order.items[0].item_name : 'Sản phẩm kho',
            time: new Date().toLocaleTimeString('vi-VN'),
            status: 'DA_DONG_GOI',
            statusLabel: statusLabel,
            photoThumb: photoThumb
          });
        }

        renderResolvedCard(orderSn, 'barcode', order, photoThumb);
        playScanBeep('ok');

        if (typeof window.showToast === 'function') {
          if (resInfo.isIdempotentNoOp) {
            window.showToast('ℹ️ Đơn hàng #' + orderSn + ' đã được ghi nhận đóng gói trước đó.');
          } else {
            window.showToast('📦 Đã xác nhận đóng gói thành công đơn #' + orderSn + ' trên máy chủ!');
          }
        }
      } else if (resInfo.isBlocked) {
        playScanBeep('error');
        state.lastError = resInfo.errorMessage;
        if (typeof window.showToast === 'function') {
          window.showToast('⚠️ Máy chủ từ chối: ' + resInfo.errorMessage, 'warn');
        }
        renderMutationError(order, 'KHÓA THAO TÁC (' + (resInfo.blockedCode || 'HTTP 409') + '): ' + resInfo.errorMessage);
      } else {
        playScanBeep('error');
        state.lastError = resInfo.errorMessage;
        if (typeof window.showToast === 'function') {
          window.showToast('❌ Máy chủ từ chối đóng gói [HTTP ' + resInfo.httpStatus + ']: ' + resInfo.errorMessage, 'error');
        }
        renderMutationError(order, resInfo.errorMessage);
      }
    } catch (err) {
      if (state.activeRequestToken !== currentToken) return;
      var reconciledPack = await reconcileOrderFromServer(order, 'pack', fetchFn);
      if (reconciledPack && state.activeRequestToken === currentToken) {
        order.warehouse_status = 'DA_DONG_GOI';
        order.shipping_status = reconciledPack.shipping_status;
        if (reconciledPack.oms_status) order.oms_status = reconciledPack.oms_status;
        order.packed_at = reconciledPack.packed_at || new Date().toISOString();
        state.pendingAction = null;
        state.lastError = null;
        if (!hasShiftScanRecord(orderSn, 'DA_DONG_GOI')) {
          addShiftScanRecord({
            orderSn: orderSn,
            tracking: order.tracking_number || '--',
            carrier: order.shipping_carrier || 'SPX / J&T / GHN',
            itemsCount: Array.isArray(order.items) ? order.items.length : 1,
            itemsName: Array.isArray(order.items) && order.items[0] ? order.items[0].item_name : 'Sản phẩm kho',
            time: new Date().toLocaleTimeString('vi-VN'),
            status: 'DA_DONG_GOI',
            statusLabel: '✅ Đã đóng gói (Reconciled D1)',
            photoThumb: photoThumb
          });
        }
        renderResolvedCard(orderSn, 'barcode', order, photoThumb);
        playScanBeep('ok');
        if (typeof window.showToast === 'function') {
          window.showToast('✅ Đã đối soát lại D1 sau gián đoạn mạng: Đơn #' + orderSn + ' đã được đóng gói trên máy chủ!');
        }
        return;
      }
      playScanBeep('error');
      var catchErr = err.message || 'Lỗi ngoại lệ mạng khi gọi máy chủ.';
      state.lastError = catchErr;
      if (typeof window.showToast === 'function') {
        window.showToast('❌ Lỗi kết nối mạng: ' + catchErr, 'error');
      }
      renderMutationError(order, catchErr);
    } finally {
      if (state.activeRequestToken === currentToken) {
        state.mutating = false;
        if (!resolveCooldownPending && !isScannerViewInactive()) {
          ensureScanLoopResumed(sessionAtConfirm);
        }
      }
    }
  }

  async function confirmReturnCurrentOrder() {
    if (state.mutating) return;
    if (!state.pendingAction || state.pendingAction.type !== 'return' || !state.pendingAction.order) {
      if (typeof window.showToast === 'function') window.showToast('⚠️ Không có đơn hàng hoàn nào đang chờ xác nhận.', 'warn');
      return;
    }

    var order = state.pendingAction.order;
    var orderSn = String(order.order_sn || order.id || '').trim();
    var orderId = String(order.order_id || order.id || orderSn).trim();
    var trackingNumber = String(order.tracking_number || '').trim();
    var photoThumb = state.pendingAction.photoThumb;
    var fetchFn = window.apiRequest || (window.omihubLiveApi && window.omihubLiveApi.request) || null;

    if (!fetchFn) {
      playScanBeep('error');
      if (typeof window.showToast === 'function') {
        window.showToast('❌ Lỗi kết nối: Không tìm thấy API Client OmiHub hoặc mất kết nối mạng. Không thể ghi nhận!', 'error');
      }
      renderMutationError(order, 'MISSING_API_CLIENT: Không tìm thấy API Client OmiHub trên giao diện.');
      return;
    }

    state.mutating = true;
    updateActionButtonState('loading', '⏳ Đang xác nhận lên máy chủ...');

    state.activeRequestToken = (state.activeRequestToken || 0) + 1;
    var currentToken = state.activeRequestToken;
    var sessionAtConfirm = state.cameraSessionId;
    var returnSignal = createRequestAbortSignal(false);

    try {
      var staffName = (window.localStorage && typeof window.localStorage.getItem === 'function' ? (window.localStorage.getItem('omihub_staff_name') || '') : '').trim() || 'Kho Huy Vân';
      var scanCode = state.pendingAction.code || trackingNumber || orderSn;

      // Canonical Return Receipt Endpoint: POST /api/returns/receive-scan
      var res = await fetchFn('POST', '/api/returns/receive-scan', {
        body: {
          code: scanCode,
          order_id: orderId,
          shop: order.shop || '',
          platform: order.platform || '',
          operator: staffName,
          note: 'Quét nhận hoàn kho OmiHub Scanner'
        },
        signal: returnSignal
      });

      // Fallback endpoint if /api/returns/receive-scan is 404
      if (res && (res.status === 404 || res.status === 405)) {
        res = await fetchFn('POST', '/api/returns/receive/scan', {
          body: {
            code: scanCode,
            order_id: orderId,
            shop: order.shop || '',
            platform: order.platform || '',
            operator: staffName,
            note: 'Quét nhận hoàn kho OmiHub Scanner'
          },
          signal: returnSignal
        });
      }

      // Check if stale response
      if (state.activeRequestToken !== currentToken) {
        return;
      }

      var resInfo = inspectServerResponse(res, {
        operation: 'return',
        targetOrderId: orderId,
        targetOrderSn: orderSn,
        targetShop: order.shop || '',
        targetPlatform: order.platform || order.channel || ''
      });

      if (resInfo.isSuccess && resInfo.serverOrder) {
        // ONLY mutate local state AFTER verified server D1 poststate confirmation!
        var sOrd = resInfo.serverOrder;
        order.warehouse_status = 'DA_NHAN_HOAN';
        order.shipping_status = sOrd.shipping_status;
        if (sOrd.oms_status) order.oms_status = sOrd.oms_status;
        if (sOrd.status) order.status = sOrd.status;
        order.returned_at = sOrd.return_received_at || sOrd.returned_at;
        if (photoThumb) order.return_proof_thumbnail = photoThumb;

        state.pendingAction = null;
        state.lastError = null;

        var statusLabel = resInfo.isIdempotentNoOp
          ? '↩️ Đã nhận hoàn (Server Match - Trùng lặp)'
          : '↩️ Đã nhận hoàn (Server Confirmed)';

        var alreadyLogged = resInfo.isIdempotentNoOp && hasShiftScanRecord(orderSn, 'DA_NHAN_HOAN');
        if (!alreadyLogged) {
          addShiftScanRecord({
            orderSn: orderSn,
            tracking: order.tracking_number || '--',
            carrier: order.shipping_carrier || 'ĐVVC Hoàn',
            itemsCount: Array.isArray(order.items) ? order.items.length : 1,
            itemsName: Array.isArray(order.items) && order.items[0] ? order.items[0].item_name : 'Hàng hoàn trả',
            time: new Date().toLocaleTimeString('vi-VN'),
            status: 'DA_NHAN_HOAN',
            statusLabel: statusLabel,
            photoThumb: photoThumb
          });
        }

        renderResolvedCard(orderSn, 'barcode', order, photoThumb);
        playScanBeep('ok');

        if (typeof window.showToast === 'function') {
          if (resInfo.isIdempotentNoOp) {
            window.showToast('ℹ️ Đơn hàng #' + orderSn + ' đã được nhận hoàn trước đó.');
          } else {
            window.showToast('📥 Đã ghi nhận nhận hàng hoàn đơn #' + orderSn + ' trên máy chủ!');
          }
        }
      } else if (resInfo.isBlocked) {
        playScanBeep('error');
        state.lastError = resInfo.errorMessage;
        if (typeof window.showToast === 'function') {
          window.showToast('⚠️ Máy chủ từ chối nhận hoàn: ' + resInfo.errorMessage, 'warn');
        }
        renderMutationError(order, 'KHÓA NHẬN HOÀN (' + (resInfo.blockedCode || 'HTTP 409') + '): ' + resInfo.errorMessage);
      } else {
        playScanBeep('error');
        state.lastError = resInfo.errorMessage;
        if (typeof window.showToast === 'function') {
          window.showToast('❌ Máy chủ từ chối nhận hoàn [HTTP ' + resInfo.httpStatus + ']: ' + resInfo.errorMessage, 'error');
        }
        renderMutationError(order, resInfo.errorMessage);
      }
    } catch (err) {
      if (state.activeRequestToken !== currentToken) return;
      var reconciledRet = await reconcileOrderFromServer(order, 'return', fetchFn);
      if (reconciledRet && state.activeRequestToken === currentToken) {
        order.warehouse_status = 'DA_NHAN_HOAN';
        order.shipping_status = reconciledRet.shipping_status;
        if (reconciledRet.oms_status) order.oms_status = reconciledRet.oms_status;
        order.returned_at = reconciledRet.return_received_at || reconciledRet.returned_at;
        state.pendingAction = null;
        state.lastError = null;
        if (!hasShiftScanRecord(orderSn, 'DA_NHAN_HOAN')) {
          addShiftScanRecord({
            orderSn: orderSn,
            tracking: order.tracking_number || '--',
            carrier: order.shipping_carrier || 'ĐVVC Hoàn',
            itemsCount: Array.isArray(order.items) ? order.items.length : 1,
            itemsName: Array.isArray(order.items) && order.items[0] ? order.items[0].item_name : 'Hàng hoàn trả',
            time: new Date().toLocaleTimeString('vi-VN'),
            status: 'DA_NHAN_HOAN',
            statusLabel: '↩️ Đã nhận hoàn (Reconciled D1)',
            photoThumb: photoThumb
          });
        }
        renderResolvedCard(orderSn, 'barcode', order, photoThumb);
        playScanBeep('ok');
        if (typeof window.showToast === 'function') {
          window.showToast('✅ Đã đối soát lại D1 sau gián đoạn mạng: Đơn hoàn #' + orderSn + ' đã được ghi nhận trên máy chủ!');
        }
        return;
      }
      playScanBeep('error');
      var catchErr = err.message || 'Lỗi ngoại lệ mạng khi gọi máy chủ.';
      state.lastError = catchErr;
      if (typeof window.showToast === 'function') {
        window.showToast('❌ Lỗi kết nối mạng: ' + catchErr, 'error');
      }
      renderMutationError(order, catchErr);
    } finally {
      if (state.activeRequestToken === currentToken) {
        state.mutating = false;
        if (!resolveCooldownPending && !isScannerViewInactive()) {
          ensureScanLoopResumed(sessionAtConfirm);
        }
      }
    }
  }

  function extractErrorMessage(res) {
    var info = inspectServerResponse(res);
    return info.errorMessage || 'Lỗi không xác định từ máy chủ.';
  }

  function updateActionButtonState(mode, label) {
    var btn = document.getElementById('btn-scanner-action-confirm');
    if (!btn) return;
    if (mode === 'loading') {
      btn.disabled = true;
      btn.innerHTML = escapeHtml(label);
      btn.style.opacity = '0.7';
    } else {
      btn.disabled = false;
      btn.innerHTML = escapeHtml(label);
      btn.style.opacity = '1';
    }
  }

  function renderMutationError(order, errMsg) {
    var errBox = document.getElementById('scanner-mutation-error-box');
    if (!errBox) {
      var card = document.getElementById('scanner-resolved-order-card');
      if (card) {
        var div = document.createElement('div');
        div.id = 'scanner-mutation-error-box';
        card.appendChild(div);
        errBox = div;
      }
    }
    if (errBox) {
      errBox.innerHTML = [
        '<div style="background:#fee2e2; color:#991b1b; border:1px solid #f87171; border-radius:6px; padding:10px 12px; margin-top:12px; font-size:12px;">',
        '  <div style="font-weight:700; margin-bottom:2px;">❌ Máy chủ chưa ghi nhận thay đổi!</div>',
        '  <div>' + escapeHtml(errMsg) + '</div>',
        '  <div style="font-size:11px; color:#7f1d1d; margin-top:4px;">Trạng thái kho nội bộ được giữ nguyên để chống sai lệch tồn kho.</div>',
        '</div>'
      ].join('');
    }
    // Re-enable action button for retry
    updateActionButtonState('retry', state.mode === 'packing' ? '🔄 Thử lại Đóng gói' : '🔄 Thử lại Nhận hoàn');
  }

  function hasShiftScanRecord(orderSn, status) {
    if (!Array.isArray(state.shiftScans)) return false;
    var target = String(orderSn || '').trim().toUpperCase();
    if (!target) return false;
    return state.shiftScans.some(function(rec) {
      var sn = String(rec.orderSn || '').trim().toUpperCase();
      var st = String(rec.status || '').trim().toUpperCase();
      if (status) {
        return sn === target && st === String(status).trim().toUpperCase();
      }
      return sn === target;
    });
  }

  function addShiftScanRecord(rec) {
    state.shiftScans.unshift(rec);
    renderShiftScanTable();
  }

  function renderShiftScanTable() {
    var tbody = document.getElementById('scan-log-tbody');
    if (!tbody) return;

    if (state.shiftScans.length === 0) {
      tbody.innerHTML = [
        '<tr id="empty-scan-row">',
        '  <td colspan="6" style="text-align:center; padding:32px 16px; color:#64748b;">',
        '    <div style="font-size:24px; margin-bottom:6px;">📦</div>',
        '    <div style="font-weight:600; font-size:13px; color:#0f172a;">Chưa có đơn hàng nào được xác nhận thành công trong ca</div>',
        '    <div style="font-size:11.5px; margin-top:2px;">Quét mã vận đơn SPX / J&T / GHN để kiểm tra và đóng gói đơn hàng.</div>',
        '  </td>',
        '</tr>'
      ].join('');
      return;
    }

    tbody.innerHTML = state.shiftScans.map(function (rec, idx) {
      var badgeClass = rec.status === 'DA_DONG_GOI' ? 'success' : (rec.status === 'DA_NHAN_HOAN' ? 'info' : 'warning');
      var photoHtml = rec.photoThumb ? '<img src="' + rec.photoThumb + '" style="width:28px; height:28px; object-fit:cover; border-radius:4px; vertical-align:middle; margin-right:6px;" alt="PHOTO_LOCAL_PREVIEW_NOT_UPLOADED" title="Ảnh xem trước cục bộ — chưa tải lên R2"/>' : '';
      return [
        '<tr>',
        '  <td>' + (idx + 1) + '</td>',
        '  <td>' + photoHtml + '<strong style="color:var(--primary, #2563eb);">' + escapeHtml(rec.tracking) + '</strong><div style="font-size:11px; color:#64748b;">#' + escapeHtml(rec.orderSn) + '</div></td>',
        '  <td>' + escapeHtml(rec.carrier) + '</td>',
        '  <td>' + escapeHtml(rec.itemsName) + ' <span style="color:#64748b;">(' + rec.itemsCount + ' SP)</span></td>',
        '  <td>' + escapeHtml(rec.time) + '</td>',
        '  <td style="text-align:center;"><span class="status-badge ' + badgeClass + '">' + escapeHtml(rec.statusLabel) + '</span></td>',
        '</tr>'
      ].join('');
    }).join('');
  }

  // Render Resolved Order Card (P1-1 & P1-2 Fix: Truthful Warehouse Steps vs Real Carrier Timeline)
  function renderResolvedCard(code, symbology, order, photoThumb) {
    var card = document.getElementById('scanner-resolved-order-card');
    if (!card) return;

    if (!order) {
      card.style.display = 'block';
      card.innerHTML = [
        '<div style="display:flex; align-items:center; gap:12px; color:#dc2626;">',
        '  <div style="font-size:28px;">⚠️</div>',
        '  <div>',
        '    <div style="font-weight:700; font-size:14px;">Không tìm thấy đơn hàng trong hệ thống</div>',
        '    <div style="font-size:12px; color:#64748b; margin-top:2px;">Mã quét: <strong>' + escapeHtml(code) + '</strong> (' + escapeHtml(symbology || 'Barcode') + ')</div>',
        '  </div>',
        '</div>'
      ].join('');
      return;
    }

    if (order._ambiguous) {
      card.style.display = 'block';
      card.innerHTML = [
        '<div style="display:flex; align-items:center; gap:12px; color:#d97706;">',
        '  <div style="font-size:28px;">⚠️</div>',
        '  <div>',
        '    <div style="font-weight:700; font-size:14px;">Phát hiện trùng mã trên ' + order.count + ' shop khác nhau!</div>',
        '    <div style="font-size:12px; color:#64748b; margin-top:2px;">Mã quét: <strong>' + escapeHtml(order.code) + '</strong>. Vì lý do an toàn tồn kho, hệ thống từ chối cập nhật tự động. Vui lòng chọn shop cụ thể hoặc nhập mã <code>order_sn</code> duy nhất.</div>',
        '  </div>',
        '</div>'
      ].join('');
      return;
    }

    var platform = (order.channel || order.platform || 'shopee').toUpperCase();
    var platformBadge = platform === 'SHOPEE' ? '#ee4d2d' : (platform === 'TIKTOK' ? '#000000' : '#0f146d');
    var tracking = order.tracking_number || '--';
    var carrier = order.shipping_carrier || 'Chưa gán ĐVVC';
    var items = Array.isArray(order.items) ? order.items : [];
    var whStatus = order.warehouse_status || order.status || 'CHO_XAC_NHAN';
    var whLabel = whStatus === 'DA_DONG_GOI' ? 'Đã đóng gói' : (whStatus === 'DA_NHAN_HOAN' ? 'Đã nhận hoàn' : (whStatus === 'CHO_XAC_NHAN' ? 'Chờ xác nhận / Chuẩn bị' : whStatus));
    var whColor = whStatus === 'DA_DONG_GOI' ? '#059669' : (whStatus === 'DA_NHAN_HOAN' ? '#0284c7' : '#d97706');

    // Truthful Warehouse Timeline Nodes (P1-2 Fix)
    var timelineHtml = [
      '<div style="margin-top:14px; padding-top:12px; border-top:1px solid #f1f5f9;">',
      '  <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">',
      '    <div style="font-size:12px; font-weight:700; color:#334155;">📦 TIẾN TRÌNH XỬ LÝ NỘI BỘ TẠI KHO:</div>',
      '    <span style="font-size:10px; background:#f1f5f9; color:#475569; padding:2px 6px; border-radius:4px; font-weight:600;">LOCAL_WAREHOUSE_STEPS</span>',
      '  </div>',
      '  <div style="font-size:11px; color:#64748b; margin-bottom:8px; font-style:italic;">(Tiến độ nội bộ OmiHub — Chưa có kết nối API hành trình theo thời gian thực từ hãng ĐVVC)</div>',
      '  <div style="display:flex; flex-direction:column; gap:4px;">',
      '    <div class="scanner-timeline-node">',
      '      <div class="scanner-timeline-dot active">1</div>',
      '      <div><strong style="font-size:12px;">Tiếp nhận đơn (' + platform + ')</strong><div style="font-size:11px; color:#64748b;">Đơn đã đồng bộ về hệ thống OMS</div></div>',
      '    </div>',
      '    <div class="scanner-timeline-node">',
      '      <div class="scanner-timeline-dot ' + (whStatus === 'DA_DONG_GOI' || whStatus === 'DA_BAN_GIAO' ? 'active' : '') + '">2</div>',
      '      <div><strong style="font-size:12px;">Đóng gói tại kho</strong><div style="font-size:11px; color:#64748b;">' + (order.packed_at ? 'Đã đóng gói lúc ' + new Date(order.packed_at).toLocaleTimeString('vi-VN') : 'Đang chờ đóng gói tại bàn') + '</div></div>',
      '    </div>',
      '    <div class="scanner-timeline-node">',
      '      <div class="scanner-timeline-dot ' + (whStatus === 'DA_BAN_GIAO' ? 'active' : '') + '">3</div>',
      '      <div><strong style="font-size:12px;">Sẵn sàng bàn giao ĐVVC (' + escapeHtml(carrier) + ')</strong><div style="font-size:11px; color:#64748b;">Mã vận đơn: ' + escapeHtml(tracking) + '</div></div>',
      '    </div>',
      '  </div>',
      '</div>'
    ].join('');

    var itemsListHtml = items.map(function (it) {
      return '<div style="display:flex; justify-content:space-between; font-size:12px; padding:4px 0; border-bottom:1px dashed #f1f5f9;"><span>' + escapeHtml(it.item_name || it.sku || 'Sản phẩm') + '</span><strong>x' + (it.quantity || 1) + '</strong></div>';
    }).join('') || '<div style="font-size:12px; color:#64748b;">(Chi tiết sản phẩm theo đơn hàng)</div>';

    // Action button depending on mode and state
    var actionBtnHtml = '';
    if (state.mode === 'packing') {
      if (whStatus === 'DA_DONG_GOI') {
        actionBtnHtml = '<button class="btn btn-secondary" disabled style="opacity:0.8;">✅ Đã đóng gói (Hoàn tất)</button>';
      } else if (state.pendingAction && state.pendingAction.type === 'pack') {
        actionBtnHtml = '<button id="btn-scanner-action-confirm" class="btn btn-primary" onclick="window.OmiHubScanner.confirmPackCurrentOrder()" style="background:#059669; font-weight:700; padding:10px 20px;">📦 Xác Nhận Đóng Gói Lên Máy Chủ</button>';
      }
    } else if (state.mode === 'return') {
      if (whStatus === 'DA_NHAN_HOAN') {
        actionBtnHtml = '<button class="btn btn-secondary" disabled style="opacity:0.8;">↩️ Đã nhận hàng hoàn (Hoàn tất)</button>';
      } else if (state.pendingAction && state.pendingAction.type === 'return') {
        actionBtnHtml = '<button id="btn-scanner-action-confirm" class="btn btn-primary" onclick="window.OmiHubScanner.confirmReturnCurrentOrder()" style="background:#0284c7; font-weight:700; padding:10px 20px;">📥 Xác Nhận Nhận Hoàn Lên Máy Chủ</button>';
      }
    }

    var photoProofNotice = photoThumb ? '<div style="font-size:11px; color:#64748b; margin-top:8px;">📷 <em>PHOTO_LOCAL_PREVIEW_NOT_UPLOADED (Ảnh xem trước cục bộ — chưa tải lên R2)</em></div>' : '';

    card.style.display = 'block';
    card.innerHTML = [
      '<div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:12px; flex-wrap:wrap; gap:8px;">',
      '  <div>',
      '    <div style="display:flex; align-items:center; gap:8px;">',
      '      <span style="background:' + platformBadge + '; color:#fff; font-size:10px; font-weight:700; padding:2px 8px; border-radius:4px;">' + platform + '</span>',
      '      <strong style="font-size:15px; color:#0f172a;">#' + escapeHtml(order.order_sn || order.id) + '</strong>',
      '    </div>',
      '    <div style="font-size:12px; color:#64748b; margin-top:4px;">Mã vận đơn: <strong style="color:var(--primary, #2563eb);">' + escapeHtml(tracking) + '</strong> · ' + escapeHtml(carrier) + '</div>',
      '  </div>',
      '  <div style="text-align:right;">',
      '    <span style="background:' + whColor + '15; color:' + whColor + '; border:1px solid ' + whColor + '40; font-size:12px; font-weight:700; padding:4px 10px; border-radius:999px;">' + whLabel + '</span>',
      '  </div>',
      '</div>',
      '<div style="background:#f8fafc; border-radius:8px; padding:10px 12px; margin-bottom:12px;">',
      '  <div style="font-size:11px; font-weight:700; color:#475569; margin-bottom:4px;">DANH SÁCH SẢN PHẨM:</div>',
      itemsListHtml,
      '</div>',
      timelineHtml,
      photoProofNotice,
      '<div id="scanner-mutation-error-box"></div>',
      '<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">',
      actionBtnHtml,
      '</div>'
    ].join('');
  }

  function setScannerMode(mode) {
    state.mode = mode;
    state.pendingAction = null;
    state.lastError = null;

    document.querySelectorAll('.scanner-mode-tab').forEach(function (tab) {
      if (tab.getAttribute('data-mode') === mode) tab.classList.add('active');
      else tab.classList.remove('active');
    });

    if (state.currentResolvedOrder) {
      renderResolvedCard(state.lastScannedCode, 'barcode', state.currentResolvedOrder, null);
    }

    var modeLabels = { packing: '📦 Đóng gói hàng', view: '🔍 Xem thông tin đơn', return: '↩️ Nhận hàng hoàn' };
    if (typeof window.showToast === 'function') {
      window.showToast('Chế độ máy quét: ' + (modeLabels[mode] || mode));
    }
  }

  function manualSubmit() {
    var input = document.getElementById('scan-page-input');
    if (!input) return;
    var val = input.value.trim();
    if (!val) {
      if (typeof window.showToast === 'function') window.showToast('Vui lòng nhập mã đơn hoặc mã vận đơn.', 'warn');
      return;
    }
    input.value = '';
    handleScanCode(val, 'manual_keyboard');
  }

  function toggleAutoPhoto() {
    state.autoPhoto = !state.autoPhoto;
    var chk = document.getElementById('scanner-auto-photo-check');
    if (chk) chk.checked = state.autoPhoto;
    if (typeof window.showToast === 'function') {
      window.showToast('Tự động chụp ảnh bằng chứng: ' + (state.autoPhoto ? 'Bật' : 'Tắt'));
    }
  }

  function toggleSound() {
    state.soundEnabled = !state.soundEnabled;
    var btn = document.getElementById('btn-scanner-toggle-sound');
    if (btn) btn.innerText = '🔊 Âm thanh: ' + (state.soundEnabled ? 'Bật' : 'Tắt');
    if (typeof window.showToast === 'function') {
      window.showToast('Âm thanh bíp: ' + (state.soundEnabled ? 'Bật' : 'Tắt'));
    }
  }

  function escapeHtml(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Intercept physical USB / Bluetooth barcode scanner inputs
  function setupPhysicalScannerListener() {
    var input = document.getElementById('scan-page-input');
    if (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          manualSubmit();
        }
      });
    }
  }

  // Lifecycle teardown on navigation away (P1-1 & P1-4 Fix: Safe Request & Stream Invalidation)
  function teardownOnViewSwitch() {
    stopCamera();
    stopScanLoop();
    clearPendingResolveResumeTimer();
    state.cameraStarting = false;
    state.resolveToken = (state.resolveToken || 0) + 1;
    state.activeRequestToken = (state.activeRequestToken || 0) + 1;
    if (state.currentAbortController) {
      try {
        state.currentAbortController.abort();
      } catch (_) {}
      state.currentAbortController = null;
    }
    if (currentResolveAbortController) {
      try {
        currentResolveAbortController.abort();
      } catch (_) {}
      currentResolveAbortController = null;
    }
    state.resolving = false;
    state.mutating = false;
  }

  function setupVisibilityLifecycleListeners() {
    if (typeof document !== 'undefined' && document && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', function () {
        if (document.hidden && (state.cameraStarting || state.stream || state.scanning)) {
          stopCamera();
        }
      });
    }
    if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', function () {
        if (state.cameraStarting || state.stream || state.scanning) {
          stopCamera();
        }
      });
    }
  }

  // Public API
  window.OmiHubScanner = {
    startCamera: startCamera,
    stopCamera: stopCamera,
    toggleCamera: toggleCamera,
    flipCamera: flipCamera,
    toggleTorch: toggleTorch,
    setScannerMode: setScannerMode,
    manualSubmit: manualSubmit,
    toggleAutoPhoto: toggleAutoPhoto,
    toggleSound: toggleSound,
    teardown: teardownOnViewSwitch,
    confirmPackCurrentOrder: confirmPackCurrentOrder,
    confirmReturnCurrentOrder: confirmReturnCurrentOrder,
    inspectServerResponse: inspectServerResponse,
    getState: function () {
      return {
        mode: state.mode,
        stream: state.stream,
        detector: state.detector,
        barcodeDetectorSupported: state.barcodeDetectorSupported,
        decoderEngine: state.decoderEngine,
        scanning: state.scanning,
        cameraStarting: Boolean(state.cameraStarting),
        cameraSessionId: state.cameraSessionId,
        resolving: state.resolving,
        mutating: state.mutating,
        facingMode: state.facingMode,
        torchOn: state.torchOn,
        autoPhoto: state.autoPhoto,
        soundEnabled: state.soundEnabled,
        lastScannedCode: state.lastScannedCode,
        lastScannedAt: state.lastScannedAt,
        scanCooldownMs: state.scanCooldownMs,
        currentResolvedOrder: state.currentResolvedOrder,
        pendingAction: state.pendingAction,
        shiftScans: [...state.shiftScans],
        lastError: state.lastError
      };
    }
  };

  // Auto-init on DOM Ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupPhysicalScannerListener);
  } else {
    setupPhysicalScannerListener();
  }
  setupVisibilityLifecycleListeners();
})(typeof window !== 'undefined' ? window : globalThis);
