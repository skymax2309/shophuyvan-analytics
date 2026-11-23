/**
 * OmiHub ERP — Real Mobile & Camera Scanner Module (R39)
 * File: analytics/apps/fe/js/scanner/omihub-camera-scanner.js
 *
 * Implements:
 * 1. Live camera preview via navigator.mediaDevices.getUserMedia (rear-facing default)
 * 2. Real QR (2D) & Shipping Barcode (1D: Code128, Code39, EAN) detection with BarcodeDetector + reticle crop
 * 3. Camera lifecycle management: stops tracks on tab/view switch to prevent black screen & device lock
 * 4. 3-Tab Workflow: Đóng gói (Packing), Xem đơn (View Order), Hoàn hàng (Return Receipt)
 * 5. Order & tracking resolution from live D1 state / API
 * 6. Auto-photo snapshot toggle & physical barcode scanner keyboard input support
 * 7. Audio beep feedback via Web Audio API
 */
(function (window) {
  'use strict';

  var state = {
    mode: 'packing', // 'packing' | 'view' | 'return'
    stream: null,
    detector: null,
    scanning: false,
    facingMode: 'environment', // rear camera by default
    torchOn: false,
    autoPhoto: true,
    soundEnabled: true,
    lastScannedCode: '',
    lastScannedAt: 0,
    scanCooldownMs: 2500,
    currentResolvedOrder: null,
    shiftScans: []
  };

  // Audio Context for scan beep
  var audioCtx = null;
  function playScanBeep(toneType) {
    if (!state.soundEnabled) return;
    try {
      var AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      if (!audioCtx) audioCtx = new AudioContextClass();
      if (audioCtx.state === 'suspended') audioCtx.resume();

      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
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

  // Camera Management
  async function startCamera() {
    var video = document.getElementById('scanner-camera-video');
    var placeholder = document.getElementById('scanner-camera-placeholder');
    var statusText = document.getElementById('scanner-camera-status');
    var btnStart = document.getElementById('btn-scanner-start-camera');
    var btnTorch = document.getElementById('btn-scanner-toggle-torch');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (statusText) statusText.innerText = 'Trình duyệt không hỗ trợ camera HTTPS.';
      if (typeof window.showToast === 'function') window.showToast('⚠️ Thiết bị hoặc trình duyệt không hỗ trợ camera.', 'error');
      return;
    }

    stopCamera();

    try {
      if (statusText) statusText.innerText = 'Đang khởi động camera...';
      var constraints = {
        audio: false,
        video: {
          facingMode: { ideal: state.facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      };

      state.stream = await navigator.mediaDevices.getUserMedia(constraints);
      if (video) {
        video.srcObject = state.stream;
        await video.play();
        if (placeholder) placeholder.style.display = 'none';
        video.style.display = 'block';
      }

      var track = state.stream.getVideoTracks()[0];
      if (track && btnTorch) {
        var caps = track.getCapabilities ? track.getCapabilities() : {};
        btnTorch.disabled = !caps.torch;
      }

      if (btnStart) {
        btnStart.innerHTML = '⏸️ Tắt Camera';
        btnStart.classList.add('active');
      }
      if (statusText) statusText.innerText = 'Camera đang hoạt động (Đưa mã vào khung)';

      initBarcodeDetector();
      startScanLoop();
      if (typeof window.showToast === 'function') window.showToast('📷 Đã bật camera quét mã.');
    } catch (err) {
      console.warn('[OmiHubScanner] Camera start error:', err);
      if (statusText) statusText.innerText = 'Lỗi truy cập camera: ' + (err.message || 'Bị từ chối quyền');
      if (typeof window.showToast === 'function') window.showToast('❌ Không thể mở camera: ' + (err.message || 'Bị từ chối quyền'), 'error');
    }
  }

  function stopCamera() {
    stopScanLoop();
    if (state.stream) {
      state.stream.getTracks().forEach(function (t) { t.stop(); });
      state.stream = null;
    }
    var video = document.getElementById('scanner-camera-video');
    var placeholder = document.getElementById('scanner-camera-placeholder');
    var statusText = document.getElementById('scanner-camera-status');
    var btnStart = document.getElementById('btn-scanner-start-camera');
    var btnTorch = document.getElementById('btn-scanner-toggle-torch');

    if (video) {
      video.srcObject = null;
      video.style.display = 'none';
    }
    if (placeholder) placeholder.style.display = 'flex';
    if (statusText) statusText.innerText = 'Camera đang tắt. Bấm "Bật Camera" hoặc nhập mã thủ công.';
    if (btnStart) {
      btnStart.innerHTML = '▶️ Bật Camera';
      btnStart.classList.remove('active');
    }
    if (btnTorch) {
      btnTorch.disabled = true;
      state.torchOn = false;
      btnTorch.classList.remove('active');
    }
  }

  function toggleCamera() {
    if (state.stream && state.scanning) {
      stopCamera();
    } else {
      startCamera();
    }
  }

  async function flipCamera() {
    state.facingMode = (state.facingMode === 'environment') ? 'user' : 'environment';
    if (state.stream) {
      await startCamera();
      if (typeof window.showToast === 'function') {
        window.showToast('Đã chuyển sang camera: ' + (state.facingMode === 'environment' ? 'Sau' : 'Trước'));
      }
    }
  }

  async function toggleTorch() {
    if (!state.stream) return;
    var track = state.stream.getVideoTracks()[0];
    if (!track) return;
    try {
      state.torchOn = !state.torchOn;
      await track.applyConstraints({
        advanced: [{ torch: state.torchOn }]
      });
      var btnTorch = document.getElementById('btn-scanner-toggle-torch');
      if (btnTorch) {
        if (state.torchOn) btnTorch.classList.add('active');
        else btnTorch.classList.remove('active');
      }
    } catch (e) {
      console.warn('[OmiHubScanner] Torch error:', e);
    }
  }

  // Detection Engine
  function initBarcodeDetector() {
    if (typeof window.BarcodeDetector !== 'undefined') {
      try {
        state.detector = new window.BarcodeDetector({
          formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'itf', 'codabar', 'upc_a', 'upc_e']
        });
      } catch (e) {
        state.detector = null;
      }
    }
  }

  var cropCanvas = null;
  function getReticleCropCanvas(video) {
    if (!video || !video.videoWidth || !video.videoHeight) return null;
    if (!cropCanvas) cropCanvas = document.createElement('canvas');
    var vw = video.videoWidth;
    var vh = video.videoHeight;
    var cw = Math.floor(vw * 0.7);
    var ch = Math.floor(vh * 0.7);
    var sx = Math.floor((vw - cw) / 2);
    var sy = Math.floor((vh - ch) / 2);

    cropCanvas.width = cw;
    cropCanvas.height = ch;
    var ctx = cropCanvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, sx, sy, cw, ch, 0, 0, cw, ch);
    return cropCanvas;
  }

  function startScanLoop() {
    state.scanning = true;
    var video = document.getElementById('scanner-camera-video');

    async function checkFrame() {
      if (!state.scanning || !video || !video.videoWidth) {
        if (state.scanning) requestAnimationFrame(checkFrame);
        return;
      }

      if (state.detector) {
        try {
          var codes = await state.detector.detect(video);
          if (codes && codes.length > 0 && codes[0].rawValue) {
            handleScanCode(codes[0].rawValue, codes[0].format || 'barcode');
            return;
          }
          // Try cropped reticle
          var cCanvas = getReticleCropCanvas(video);
          if (cCanvas) {
            var cropCodes = await state.detector.detect(cCanvas);
            if (cropCodes && cropCodes.length > 0 && cropCodes[0].rawValue) {
              handleScanCode(cropCodes[0].rawValue, cropCodes[0].format || 'barcode');
              return;
            }
          }
        } catch (_) {}
      }

      if (state.scanning) {
        requestAnimationFrame(checkFrame);
      }
    }

    requestAnimationFrame(checkFrame);
  }

  function stopScanLoop() {
    state.scanning = false;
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

  // Scan Processing
  function handleScanCode(rawValue, symbology) {
    var code = normalizeScanValue(rawValue);
    if (!code) return;

    var now = Date.now();
    if (code === state.lastScannedCode && (now - state.lastScannedAt) < state.scanCooldownMs) {
      return; // Debounce rapid multi-scan of identical barcode
    }
    state.lastScannedCode = code;
    state.lastScannedAt = now;

    playScanBeep('ok');
    var photoThumb = capturePhotoThumbnail();
    resolveAndExecute(code, symbology, photoThumb);
  }

  // Order Resolution from Live Memory or API
  function resolveOrderLocally(code) {
    var orders = (window.__OMIHUB_LIVE_STATE__ && window.__OMIHUB_LIVE_STATE__.orders) || [];
    var cleanCode = code.toUpperCase();

    return orders.find(function (o) {
      var sn = String(o.order_sn || '').toUpperCase();
      var id = String(o.id || '').toUpperCase();
      var trk = String(o.tracking_number || '').toUpperCase();
      if (sn === cleanCode || id === cleanCode || trk === cleanCode) return true;
      if (cleanCode.length >= 8 && (trk.includes(cleanCode) || sn.includes(cleanCode))) return true;
      if (Array.isArray(o.items)) {
        return o.items.some(function (it) {
          return String(it.sku || '').toUpperCase() === cleanCode;
        });
      }
      return false;
    });
  }

  async function resolveAndExecute(code, symbology, photoThumb) {
    var order = resolveOrderLocally(code);

    // If not found locally, probe API
    if (!order && window.apiRequest) {
      try {
        var res = await window.apiRequest('GET', '/api/v1/orders', { query: { search: code, limit: 5 } });
        if (res.ok && res.json && Array.isArray(res.json.data) && res.json.data.length > 0) {
          order = res.json.data[0];
        }
      } catch (_) {}
    }

    state.currentResolvedOrder = order || null;
    renderResolvedCard(code, symbology, order, photoThumb);

    if (state.mode === 'packing') {
      executePackingWorkflow(code, symbology, order, photoThumb);
    } else if (state.mode === 'view') {
      executeViewWorkflow(code, symbology, order);
    } else if (state.mode === 'return') {
      executeReturnWorkflow(code, symbology, order, photoThumb);
    }

    // Resume scanning loop after short pause
    setTimeout(function () {
      if (state.scanning) startScanLoop();
    }, 1500);
  }

  // Workflows
  function executePackingWorkflow(code, symbology, order, photoThumb) {
    if (!order) {
      playScanBeep('error');
      if (typeof window.showToast === 'function') window.showToast('⚠️ Không tìm thấy đơn hàng cho mã: ' + code, 'warn');
      return;
    }

    var whStatus = String(order.warehouse_status || order.status || '').toUpperCase();
    var isAlreadyPacked = (whStatus === 'DA_DONG_GOI' || whStatus === 'PACKED' || whStatus === 'DA_BAN_GIAO');
    var isReturnOrCancel = (whStatus === 'CANCELLED' || whStatus === 'RETURN' || whStatus === 'TO_RETURN');

    if (isReturnOrCancel) {
      playScanBeep('error');
      if (typeof window.showToast === 'function') window.showToast('⛔ Đơn hàng đã HỦY/HOÀN. Không thể đóng gói!', 'error');
      return;
    }

    if (isAlreadyPacked) {
      playScanBeep('warn');
      if (typeof window.showToast === 'function') {
        window.showToast('ℹ️ Đơn hàng #' + (order.order_sn || order.id) + ' ĐÃ ĐÓNG GÓI trước đó. (Idempotent)', 'info');
      }
      return;
    }

    // Auto mark packed or prompt
    confirmPackOrder(order, photoThumb);
  }

  function executeViewWorkflow(code, symbology, order) {
    if (!order) {
      playScanBeep('error');
      if (typeof window.showToast === 'function') window.showToast('⚠️ Không tìm thấy đơn hàng cho mã: ' + code, 'warn');
      return;
    }
    if (typeof window.showToast === 'function') {
      window.showToast('🔍 Đã tra cứu thông tin đơn #' + (order.order_sn || order.id));
    }
  }

  function executeReturnWorkflow(code, symbology, order, photoThumb) {
    if (!order) {
      playScanBeep('error');
      if (typeof window.showToast === 'function') window.showToast('⚠️ Không tìm thấy thông tin đơn hoàn cho mã: ' + code, 'warn');
      return;
    }

    var statusText = [order.status, order.warehouse_status, order.shipping_status].map(function (v) { return String(v || '').toUpperCase(); }).join(' ');
    var isReturnEligible = statusText.includes('RETURN') || statusText.includes('REFUND') || statusText.includes('HOAN') || statusText.includes('FAILED_DELIVERY');

    if (!isReturnEligible) {
      playScanBeep('error');
      if (typeof window.showToast === 'function') {
        window.showToast('⚠️ Đây là bưu kiện giao đi (Outbound), không phải bưu kiện hoàn trả! Chuyển sang Xem đơn.', 'warn');
      }
      return;
    }

    confirmReturnOrder(order, photoThumb);
  }

  // State mutations
  async function confirmPackOrder(order, photoThumb) {
    var orderSn = order.order_sn || order.id;
    order.warehouse_status = 'DA_DONG_GOI';
    order.packed_at = new Date().toISOString();
    if (photoThumb) order.pack_proof_thumbnail = photoThumb;

    // Call backend status update if available
    if (window.apiRequest) {
      try {
        await window.apiRequest('POST', '/api/v1/orders/' + encodeURIComponent(orderSn) + '/status', {
          body: { warehouse_status: 'DA_DONG_GOI', status: 'PACKED' }
        });
      } catch (_) {}
    }

    addShiftScanRecord({
      orderSn: orderSn,
      tracking: order.tracking_number || '--',
      carrier: order.shipping_carrier || 'SPX / J&T',
      itemsCount: Array.isArray(order.items) ? order.items.length : 1,
      itemsName: Array.isArray(order.items) && order.items[0] ? order.items[0].item_name : 'Sản phẩm kho',
      time: new Date().toLocaleTimeString('vi-VN'),
      status: 'DA_DONG_GOI',
      statusLabel: '✅ Đã đóng gói',
      photoThumb: photoThumb
    });

    renderResolvedCard(orderSn, 'barcode', order, photoThumb);
    if (typeof window.showToast === 'function') {
      window.showToast('📦 Đã xác nhận đóng gói thành công đơn #' + orderSn);
    }
  }

  async function confirmReturnOrder(order, photoThumb) {
    var orderSn = order.order_sn || order.id;
    order.warehouse_status = 'DA_NHAN_HOAN';
    order.returned_at = new Date().toISOString();

    if (window.apiRequest) {
      try {
        await window.apiRequest('POST', '/api/v1/orders/' + encodeURIComponent(orderSn) + '/status', {
          body: { warehouse_status: 'DA_NHAN_HOAN', status: 'RETURNED' }
        });
      } catch (_) {}
    }

    addShiftScanRecord({
      orderSn: orderSn,
      tracking: order.tracking_number || '--',
      carrier: order.shipping_carrier || 'ĐVVC Hoàn',
      itemsCount: Array.isArray(order.items) ? order.items.length : 1,
      itemsName: Array.isArray(order.items) && order.items[0] ? order.items[0].item_name : 'Hàng hoàn trả',
      time: new Date().toLocaleTimeString('vi-VN'),
      status: 'DA_NHAN_HOAN',
      statusLabel: '↩️ Đã nhận hoàn',
      photoThumb: photoThumb
    });

    renderResolvedCard(orderSn, 'barcode', order, photoThumb);
    if (typeof window.showToast === 'function') {
      window.showToast('📥 Đã ghi nhận nhận hàng hoàn đơn #' + orderSn);
    }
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
        '    <div style="font-weight:600; font-size:13px; color:#0f172a;">Chưa có đơn hàng nào được quét trong ca</div>',
        '    <div style="font-size:11.5px; margin-top:2px;">Quét mã vận đơn SPX / J&T / GHN để kiểm tra và đóng gói đơn hàng.</div>',
        '  </td>',
        '</tr>'
      ].join('');
      return;
    }

    tbody.innerHTML = state.shiftScans.map(function (rec, idx) {
      var badgeClass = rec.status === 'DA_DONG_GOI' ? 'success' : (rec.status === 'DA_NHAN_HOAN' ? 'info' : 'warning');
      var photoHtml = rec.photoThumb ? `<img src="${rec.photoThumb}" style="width:28px; height:28px; object-fit:cover; border-radius:4px; vertical-align:middle; margin-right:6px;" alt="Proof"/>` : '';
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

  // Render Resolved Order Card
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

    var platform = (order.channel || order.platform || 'shopee').toUpperCase();
    var platformBadge = platform === 'SHOPEE' ? '#ee4d2d' : (platform === 'TIKTOK' ? '#000000' : '#0f146d');
    var tracking = order.tracking_number || '--';
    var carrier = order.shipping_carrier || 'Chưa gán ĐVVC';
    var items = Array.isArray(order.items) ? order.items : [];
    var whStatus = order.warehouse_status || order.status || 'CHO_XAC_NHAN';
    var whLabel = whStatus === 'DA_DONG_GOI' ? 'Đã đóng gói' : (whStatus === 'DA_NHAN_HOAN' ? 'Đã nhận hoàn' : (whStatus === 'CHO_XAC_NHAN' ? 'Chờ xác nhận / Chuẩn bị' : whStatus));
    var whColor = whStatus === 'DA_DONG_GOI' ? '#059669' : (whStatus === 'DA_NHAN_HOAN' ? '#0284c7' : '#d97706');

    // Tracking Timeline Nodes
    var timelineHtml = [
      '<div style="margin-top:14px; padding-top:12px; border-top:1px solid #f1f5f9;">',
      '  <div style="font-size:12px; font-weight:700; color:#334155; margin-bottom:8px;">Hành trình giao vận:</div>',
      '  <div style="display:flex; flex-direction:column; gap:4px;">',
      '    <div class="scanner-timeline-node">',
      '      <div class="scanner-timeline-dot active">1</div>',
      '      <div><strong style="font-size:12px;">Tạo đơn & Chuẩn bị</strong><div style="font-size:11px; color:#64748b;">Đơn đã được xác nhận trên ' + platform + '</div></div>',
      '    </div>',
      '    <div class="scanner-timeline-node">',
      '      <div class="scanner-timeline-dot ' + (whStatus === 'DA_DONG_GOI' || whStatus === 'DA_BAN_GIAO' ? 'active' : '') + '">2</div>',
      '      <div><strong style="font-size:12px;">Đóng gói kho</strong><div style="font-size:11px; color:#64748b;">' + (order.packed_at ? 'Đã đóng lúc ' + new Date(order.packed_at).toLocaleTimeString('vi-VN') : 'Đang chờ đóng gói tại bàn') + '</div></div>',
      '    </div>',
      '    <div class="scanner-timeline-node">',
      '      <div class="scanner-timeline-dot ' + (whStatus === 'DA_BAN_GIAO' ? 'active' : '') + '">3</div>',
      '      <div><strong style="font-size:12px;">Bàn giao ĐVVC (' + escapeHtml(carrier) + ')</strong><div style="font-size:11px; color:#64748b;">Mã vận đơn: ' + escapeHtml(tracking) + '</div></div>',
      '    </div>',
      '  </div>',
      '</div>'
    ].join('');

    var itemsListHtml = items.map(function (it) {
      return '<div style="display:flex; justify-content:space-between; font-size:12px; padding:4px 0; border-bottom:1px dashed #f1f5f9;"><span>' + escapeHtml(it.item_name || it.sku || 'Sản phẩm') + '</span><strong>x' + (it.quantity || 1) + '</strong></div>';
    }).join('') || '<div style="font-size:12px; color:#64748b;">(Chi tiết sản phẩm theo đơn hàng)</div>';

    // Action button depending on mode
    var actionBtnHtml = '';
    if (state.mode === 'packing') {
      if (whStatus === 'DA_DONG_GOI') {
        actionBtnHtml = '<button class="btn btn-secondary" disabled style="opacity:0.8;">✅ Đã đóng gói (Hoàn tất)</button>';
      } else {
        actionBtnHtml = '<button class="btn btn-primary" onclick="OmiHubScanner.confirmPackCurrentOrder()" style="background:#059669; font-weight:700; padding:10px 20px;">📦 Xác Nhận Đóng Gói Ngay</button>';
      }
    } else if (state.mode === 'return') {
      actionBtnHtml = '<button class="btn btn-primary" onclick="OmiHubScanner.confirmReturnCurrentOrder()" style="background:#0284c7; font-weight:700; padding:10px 20px;">📥 Xác Nhận Nhận Hàng Hoàn</button>';
    }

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
      '<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">',
      actionBtnHtml,
      '</div>'
    ].join('');
  }

  function setScannerMode(mode) {
    state.mode = mode;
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

  // Lifecycle teardown on navigation away
  function teardownOnViewSwitch() {
    stopCamera();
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
    confirmPackCurrentOrder: function () {
      if (state.currentResolvedOrder) confirmPackOrder(state.currentResolvedOrder, capturePhotoThumbnail());
    },
    confirmReturnCurrentOrder: function () {
      if (state.currentResolvedOrder) confirmReturnOrder(state.currentResolvedOrder, capturePhotoThumbnail());
    },
    getState: function () { return { ...state }; }
  };

  // Auto-init on DOM Ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupPhysicalScannerListener);
  } else {
    setupPhysicalScannerListener();
  }
})(typeof window !== 'undefined' ? window : globalThis);
