/**
 * Fabrika Bakım Yönetimi (CMMS) — P3 Mobil Saha / QR Araçları
 * - Varlık ve iş emri için QR etiket üretimi (yazdırma + PNG indirme)
 * - Kameradan veya fotoğraftan QR okutup varlık / iş emri açma
 * - Derin bağlantı: /?asset=VG-001 veya /?wo=B00042
 *
 * Harici bağımlılıklar (yerel olarak paketlenmiştir):
 * - vendor/qrcode-generator.js (MIT, Kazuhiko Arase)
 * - vendor/jsQR.js (Apache-2.0, cozmo)
 */
(function(window) {
  'use strict';

  const doc = document;
  let scanStream = null;
  let scanFrameId = null;
  let scanDetector = null;
  let scanCanvas = null;
  let lastDecodeAt = 0;
  let scanHandled = false;

  function esc(s) {
    if (typeof window.esc === 'function') return window.esc(s);
    return (s == null ? '' : String(s)).replace(/[&<>"']/g, m => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function toast(kind, message) {
    if (window.toast && window.toast[kind]) window.toast[kind](message);
    else if (kind === 'error') console.warn(message);
  }

  function db() {
    return window.db || { assets: [], workOrders: [] };
  }

  function appBase() {
    return window.location.origin + '/';
  }

  function assetPayload(asset) {
    return appBase() + '?asset=' + encodeURIComponent(asset.assetCode || asset.id);
  }

  function workOrderPayload(wo) {
    return appBase() + '?wo=' + encodeURIComponent(wo.trackingNo || wo.id);
  }

  // ---------- QR üretimi ----------
  function makeQr(text) {
    if (typeof window.qrcode !== 'function') throw new Error('QR kütüphanesi yüklenemedi.');
    const qr = window.qrcode(0, 'M');
    qr.addData(String(text));
    qr.make();
    return qr;
  }

  function qrPngDataUrl(text, sizePx) {
    const qr = makeQr(text);
    const count = qr.getModuleCount();
    const margin = 4;
    const total = count + margin * 2;
    const scale = Math.max(1, Math.floor((sizePx || 320) / total));
    const px = total * scale;
    const canvas = doc.createElement('canvas');
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, px, px);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < count; r += 1) {
      for (let c = 0; c < count; c += 1) {
        if (qr.isDark(r, c)) ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale);
      }
    }
    return canvas.toDataURL('image/png');
  }

  function qrSvgDataUrl(text) {
    const qr = makeQr(text);
    const svg = qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true, alt: String(text) });
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  // ---------- Kod çözümleme ----------
  function normalizeScan(raw) {
    const value = String(raw == null ? '' : raw).trim();
    if (!value) return null;

    // URL biçiminde okutulduysa (?asset= / ?wo=)
    try {
      const url = new URL(value, window.location.origin);
      const assetCode = url.searchParams.get('asset');
      if (assetCode) return { type: 'asset', code: assetCode };
      const woNo = url.searchParams.get('wo') || url.searchParams.get('workorder') || url.searchParams.get('isemri');
      if (woNo) return { type: 'wo', code: woNo };
      if (/^https?:$/i.test(url.protocol) && url.origin === window.location.origin) {
        return { type: 'auto', code: value };
      }
    } catch (e) { /* URL değil */ }

    if (/^CMMS:A:/i.test(value)) return { type: 'asset', code: value.slice(7) };
    if (/^CMMS:WO:/i.test(value)) return { type: 'wo', code: value.slice(8) };
    return { type: 'auto', code: value };
  }

  function findAsset(code) {
    const q = String(code || '').trim().toLowerCase();
    if (!q) return null;
    const list = db().assets || [];
    return list.find(a => String(a.assetCode || '').trim().toLowerCase() === q)
      || list.find(a => String(a.id || '').toLowerCase() === q)
      || list.find(a => String(a.serial || '').trim().toLowerCase() === q)
      || null;
  }

  function findWorkOrder(code) {
    const q = String(code || '').trim().toLowerCase();
    if (!q) return null;
    const list = db().workOrders || [];
    return list.find(w => String(w.trackingNo || '').trim().toLowerCase() === q)
      || list.find(w => String(w.id || '').toLowerCase() === q)
      || null;
  }

  // ---------- Okutma sonucu ----------
  function scanSummaryHtml(a) {
    const group = (typeof window.group === 'function') ? window.group(a.groupId) : null;
    const due = (typeof window.nextDueDate === 'function') ? window.nextDueDate(a) : (a.lastMaintenanceDate || null);
    const statusClass = a.status === 'Aktif' ? 'b-ok' : (a.status === 'Arızalı' ? 'b-danger' : 'b-muted');
    const rows = [
      ['Varlık Kodu', a.assetCode || '—'],
      ['Konum', a.location || '—'],
      ['Grup', group ? group.name : '—'],
      ['Marka / Model', [a.brand, a.model].filter(Boolean).join(' ') || '—'],
      ['Sıradaki Bakım', due ? (typeof window.fmtStr === 'function' ? window.fmtStr(due) : due) : '—'],
    ];
    return `<div class="grid2" style="margin-top:6px;">
      <div><span class="muted tiny">Durum</span><div><span class="badge ${statusClass}"><span class="dot"></span>${esc(a.status || '—')}</span></div></div>
      <div><span class="muted tiny">Kritiklik</span><div>${esc(a.criticality || 'B')}</div></div>
      ${rows.map(([k, v]) => `<div><span class="muted tiny">${esc(k)}</span><div>${esc(v)}</div></div>`).join('')}
    </div>`;
  }

  function openScannedAsset(asset) {
    const canDo = (typeof window.can === 'function') ? window.can('doMaintenance') : true;
    window.openModal(`<h3>${esc(asset.name)}</h3>
      ${scanSummaryHtml(asset)}
      <div class="actions" style="flex-wrap:wrap;">
        <button class="ghost" onclick="closeModal()">Kapat</button>
        ${canDo ? `<button class="ghost" onclick="closeModal(); openMaintForm({assetId:'${asset.id}'})">🛠️ Bakım Gir</button>` : ''}
        <button class="ghost" onclick="closeModal(); openFaultForm(null,'${asset.id}')">⚠️ Arıza Bildir</button>
        ${canDo ? `<button class="ghost" onclick="closeModal(); openWorkOrderForAsset('${asset.id}')">🧾 İş Emri</button>` : ''}
        <button class="ghost" onclick="closeModal(); openAssetHistory('${asset.id}')">🕘 Geçmiş</button>
        <button class="ghost" onclick="closeModal(); showAssetQR('${asset.id}')">🏷️ QR Etiket</button>
      </div>`);
  }

  function openScannedWorkOrder(wo) {
    // Saha bağlantısı yokken API'ye gitmeden yerel kopyadan özet göster.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const due = wo.plannedDate && typeof window.fmtStr === 'function' ? window.fmtStr(wo.plannedDate) : (wo.plannedDate || '—');
      window.openModal(`<h3>${esc(wo.trackingNo || 'İş Emri')} — ${esc(wo.assetName || '')}</h3>
        <div class="grid2" style="margin-top:6px;">
          <div><span class="muted tiny">Durum</span><div>${esc(wo.status || '—')}</div></div>
          <div><span class="muted tiny">Öncelik</span><div>${esc(wo.priority || '—')}</div></div>
          <div><span class="muted tiny">Varlık</span><div>${esc(wo.assetCode || '—')}</div></div>
          <div><span class="muted tiny">Planlanan</span><div>${esc(due)}</div></div>
        </div>
        <p class="muted tiny" style="margin-top:10px;">Çevrimdışısınız; iş emrinin tam detayı ve hareket geçmişi bağlantı gelince görüntülenebilir.</p>
        <div class="actions">
          <button class="ghost" onclick="closeModal(); showWorkOrderQR('${wo.id}')">🏷️ QR Etiket</button>
          <button class="ghost" onclick="closeModal()">Kapat</button>
          <button class="primary" onclick="closeModal(); goTab('workorders')">İş Emirleri</button>
        </div>`);
      return;
    }
    if (typeof window.openWorkOrderDetail === 'function') {
      window.openWorkOrderDetail(wo.id);
    } else {
      toast('error', 'İş emri ekranı açılamadı.');
    }
  }

  function handleScan(raw) {
    const parsed = normalizeScan(raw);
    if (!parsed) {
      toast('error', 'Okunan kod boş.');
      return false;
    }

    if (parsed.type === 'wo') {
      const wo = findWorkOrder(parsed.code);
      if (wo) { openScannedWorkOrder(wo); return true; }
    }

    if (parsed.type === 'asset' || parsed.type === 'auto') {
      const asset = findAsset(parsed.code);
      if (asset) { openScannedAsset(asset); return true; }
      if (parsed.type === 'auto') {
        const wo = findWorkOrder(parsed.code);
        if (wo) { openScannedWorkOrder(wo); return true; }
      }
    }

    showNotFound(parsed.code);
    return false;
  }

  function showNotFound(code) {
    window.openModal(`<h3>Kod Bulunamadı</h3>
      <p class="muted" style="font-size:13px; line-height:1.6;">
        <b class="mono">${esc(code)}</b> sistemde kayıtlı bir varlık kodu, seri numarası veya iş emri numarası ile eşleşmedi.
      </p>
      <div class="actions">
        <button class="ghost" onclick="closeModal()">Kapat</button>
        <button class="primary" onclick="closeModal(); openScanner()">Tekrar Okut</button>
      </div>`);
  }

  window.handleScan = handleScan;

  window.openWorkOrderForAsset = function(assetId) {
    const closed = ['Tamamlandı', 'İptal'];
    const openWo = (db().workOrders || []).find(w => w && w.assetId === assetId && !closed.includes(w.status));
    if (openWo && typeof window.openWorkOrderDetail === 'function') window.openWorkOrderDetail(openWo.id);
    else if (typeof window.openWorkOrderForm === 'function') window.openWorkOrderForm(null, assetId);
    else toast('error', 'İş emri formu açılamadı.');
  };

  // ---------- Varlık / iş emri QR kartı ----------
  window.showAssetQR = function(assetId) {
    const asset = (typeof window.asset === 'function') ? window.asset(assetId) : (db().assets || []).find(a => a.id === assetId);
    if (!asset) { toast('error', 'Varlık bulunamadı.'); return; }

    let image = '';
    try { image = qrPngDataUrl(assetPayload(asset), 320); }
    catch (e) { toast('error', 'QR oluşturulamadı: ' + e.message); return; }

    window.openModal(`<h3>QR Etiket — ${esc(asset.name)}</h3>
      <div class="qr-label-preview" style="margin-top:8px;">
        <img src="${image}" alt="Varlık QR kodu">
        <div style="min-width:0;">
          <div style="font-weight:800; font-size:15px;">${esc(asset.name)}</div>
          <div class="mono" style="font-weight:700;">${esc(asset.assetCode || asset.id)}</div>
          ${asset.location ? `<div class="muted tiny">${esc(asset.location)}</div>` : ''}
          <div class="muted tiny" style="margin-top:8px; line-height:1.5;">
            Etiketi yazdırıp varlığın üzerine yapıştırın. Telefon kamerasıyla okutulduğunda bu varlık açılır.
          </div>
        </div>
      </div>
      <div class="actions">
        <button class="ghost" onclick="downloadAssetQR('${asset.id}')">⬇ PNG İndir</button>
        <button class="ghost" onclick="closeModal()">Kapat</button>
        <button class="primary" onclick="printAssetQR('${asset.id}')">🖨️ Etiket Yazdır</button>
      </div>`);
  };

  window.downloadAssetQR = function(assetId) {
    const asset = (typeof window.asset === 'function') ? window.asset(assetId) : (db().assets || []).find(a => a.id === assetId);
    if (!asset) return;
    try {
      const dataUrl = qrPngDataUrl(assetPayload(asset), 1024);
      const link = doc.createElement('a');
      link.href = dataUrl;
      link.download = 'qr-' + String(asset.assetCode || asset.id).replace(/[^a-z0-9_-]+/gi, '_') + '.png';
      doc.body.appendChild(link);
      link.click();
      doc.body.removeChild(link);
    } catch (e) {
      toast('error', 'QR indirilemedi: ' + e.message);
    }
  };

  function labelHtml(asset) {
    return `<div class="label">
      <img src="${qrSvgDataUrl(assetPayload(asset))}" alt="">
      <div class="label-info">
        <div class="label-name">${esc(asset.name)}</div>
        <div class="label-code">${esc(asset.assetCode || '')}</div>
        ${asset.location ? `<div class="label-loc">${esc(asset.location)}</div>` : ''}
      </div>
    </div>`;
  }

  const LABEL_CSS = `
    @page{size:A4 portrait;margin:6mm;}
    html,body{background:#fff !important;margin:0 !important;padding:0 !important;}
    body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;color:#000;}
    .sheet{display:grid;grid-template-columns:repeat(3,1fr);gap:2.5mm;}
    .label{border:1px dashed #b9b9b9;border-radius:2mm;padding:2mm;height:31mm;display:flex;align-items:center;gap:2mm;overflow:hidden;page-break-inside:avoid;break-inside:avoid;}
    .label img{width:26mm;height:26mm;flex:0 0 26mm;display:block;}
    .label-info{min-width:0;flex:1;}
    .label-name{font-weight:800;font-size:9pt;line-height:1.15;max-height:2.4em;overflow:hidden;}
    .label-code{font-family:ui-monospace,Consolas,monospace;font-size:10pt;font-weight:700;margin-top:1mm;}
    .label-loc{font-size:7pt;color:#333;margin-top:.5mm;max-height:2.2em;overflow:hidden;}
    .wo-ticket{border:2px solid #000;border-radius:2mm;padding:5mm;width:110mm;display:flex;gap:5mm;align-items:center;}
    .wo-ticket img{width:40mm;height:40mm;}
    .wo-ticket .ttl{font-size:10pt;font-weight:800;letter-spacing:.08em;}
    .wo-ticket .no{font-family:ui-monospace,Consolas,monospace;font-size:18pt;font-weight:800;margin:1mm 0;}
    .wo-ticket .sub{font-size:9pt;line-height:1.5;}
    @media print{.label{border-color:#ccc;}}
  `;

  function printAssetLabels(assets) {
    if (!assets.length) { toast('error', 'Yazdırılacak varlık seçilmedi.'); return; }
    let body;
    try {
      body = `<div class="sheet">${assets.map(labelHtml).join('')}</div>`;
    } catch (e) {
      toast('error', 'Etiketler oluşturulamadı: ' + e.message);
      return;
    }
    if (typeof window.openPrintWindow === 'function') {
      window.openPrintWindow(body, LABEL_CSS, true);
    } else {
      toast('error', 'Yazdırma penceresi açılamadı.');
    }
  }

  window.printAssetQR = function(assetId) {
    const asset = (typeof window.asset === 'function') ? window.asset(assetId) : (db().assets || []).find(a => a.id === assetId);
    if (asset) printAssetLabels([asset]);
  };

  // ---------- Toplu etiket seçimi ----------
  function filteredAssets() {
    const q = (typeof window.trNormalize === 'function') ? window.trNormalize(window.assetQuery || '') : String(window.assetQuery || '').toLowerCase();
    return (db().assets || []).filter(a => {
      if (q) {
        const hay = (typeof window.trNormalize === 'function')
          ? window.trNormalize([a.name, a.assetCode, a.serial, a.brand, a.model, a.location].join(' '))
          : [a.name, a.assetCode, a.serial, a.brand, a.model, a.location].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (window.assetFGroup && a.groupId !== window.assetFGroup) return false;
      if (window.assetFStatus && a.status !== window.assetFStatus) return false;
      return true;
    });
  }

  window.openAssetLabelPicker = function() {
    const assets = filteredAssets();
    const rows = assets.map(a => `<label class="qr-pick-row">
        <input type="checkbox" class="qr-pick-cb" value="${a.id}" checked onchange="qrPickCount()">
        <b class="mono">${esc(a.assetCode || '—')}</b>
        <span style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(a.name)}</span>
        <span class="muted tiny" style="max-width:38%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(a.location || '')}</span>
      </label>`).join('');

    window.openModal(`<h3>QR Etiket Yazdır</h3>
      <p class="muted tiny" style="margin:0 0 8px;">
        Listelenen varlıklar için A4 sayfaya 24'lük etiket sayfası oluşturulur. Yazdırma penceresinde "PDF olarak kaydet" seçeneğini de kullanabilirsiniz.
      </p>
      <div class="row" style="margin-bottom:8px;">
        <button class="ghost small" onclick="qrPickAll(true)">Tümünü Seç</button>
        <button class="ghost small" onclick="qrPickAll(false)">Temizle</button>
        <span class="muted tiny" id="qrPickCount"></span>
      </div>
      <div class="qr-pick-list" id="qrPickList">${rows || '<div class="empty">Eşleşen varlık yok.</div>'}</div>
      <div class="actions">
        <button class="ghost" onclick="closeModal()">Vazgeç</button>
        <button class="primary" onclick="printSelectedAssetLabels()">🖨️ Etiketleri Yazdır</button>
      </div>`);
    window.qrPickCount();
  };

  window.qrPickAll = function(checked) {
    const boxes = doc.querySelectorAll('.qr-pick-cb');
    boxes.forEach(cb => { cb.checked = !!checked; });
    window.qrPickCount();
  };

  window.qrPickCount = function() {
    const boxes = Array.from(doc.querySelectorAll('.qr-pick-cb'));
    const count = boxes.filter(cb => cb.checked).length;
    const el = doc.getElementById('qrPickCount');
    if (el) {
      const pages = Math.ceil(count / 24) || 0;
      el.textContent = `${count} varlık seçili${count ? ` · yaklaşık ${pages} sayfa` : ''}`;
      el.style.color = count > 300 ? 'var(--danger)' : '';
    }
    return count;
  };

  window.printSelectedAssetLabels = function() {
    const ids = Array.from(doc.querySelectorAll('.qr-pick-cb'))
      .filter(cb => cb.checked)
      .map(cb => cb.value);
    if (!ids.length) { toast('error', 'En az bir varlık seçin.'); return; }
    if (ids.length > 300) {
      if (!confirm(`${ids.length} etiket yazdırılacak (yaklaşık ${Math.ceil(ids.length / 24)} sayfa). Bu işlem biraz sürebilir. Devam edilsin mi?`)) return;
    }
    const selected = ids.map(id => (db().assets || []).find(a => a.id === id)).filter(Boolean);
    window.closeModal();
    setTimeout(() => printAssetLabels(selected), 60);
  };

  // ---------- İş emri QR ----------
  window.showWorkOrderQR = function(workOrderId) {
    const wo = (db().workOrders || []).find(w => w.id === workOrderId);
    if (!wo) { toast('error', 'İş emri bulunamadı.'); return; }
    let image = '';
    try { image = qrPngDataUrl(workOrderPayload(wo), 320); }
    catch (e) { toast('error', 'QR oluşturulamadı: ' + e.message); return; }

    window.openModal(`<h3>QR Etiket — ${esc(wo.trackingNo || 'İş Emri')}</h3>
      <div class="qr-label-preview" style="margin-top:8px;">
        <img src="${image}" alt="İş emri QR kodu">
        <div>
          <div class="mono" style="font-weight:800; font-size:16px;">${esc(wo.trackingNo || '')}</div>
          <div>${esc(wo.assetName || '')}</div>
          <div class="muted tiny">${esc(wo.status || '')} · ${esc(wo.priority || '')}</div>
          <div class="muted tiny" style="margin-top:8px; line-height:1.5;">Etiket iş emri dosyasına veya ekipmana yapıştırılabilir; okutulduğunda iş emri açılır.</div>
        </div>
      </div>
      <div class="actions">
        <button class="ghost" onclick="closeModal()">Kapat</button>
        <button class="primary" onclick="printWorkOrderQR('${wo.id}')">🖨️ Etiket Yazdır</button>
      </div>`);
  };

  window.printWorkOrderQR = function(workOrderId) {
    const wo = (db().workOrders || []).find(w => w.id === workOrderId);
    if (!wo) return;
    const body = `<div class="wo-ticket">
      <img src="${qrSvgDataUrl(workOrderPayload(wo))}" alt="">
      <div>
        <div class="ttl">İŞ EMRİ</div>
        <div class="no">${esc(wo.trackingNo || '')}</div>
        <div class="sub"><b>${esc(wo.assetName || '')}</b>${wo.assetCode ? ' · ' + esc(wo.assetCode) : ''}</div>
        <div class="sub">Durum: ${esc(wo.status || '')} · Öncelik: ${esc(wo.priority || '')}</div>
        <div class="sub">Planlanan: ${wo.plannedDate && typeof window.fmtStr === 'function' ? window.fmtStr(wo.plannedDate) : '—'}</div>
      </div>
    </div>`;
    if (typeof window.openPrintWindow === 'function') window.openPrintWindow(body, LABEL_CSS, true);
  };

  // ---------- Kamera ile okutma ----------
  function setScanStatus(message, isError) {
    const el = doc.getElementById('qrScanStatus');
    if (!el) return;
    el.textContent = message;
    el.style.color = isError ? 'var(--danger)' : '';
  }

  function stopCameraScan() {
    if (scanFrameId) {
      try { cancelAnimationFrame(scanFrameId); } catch (e) {}
      scanFrameId = null;
    }
    if (scanStream) {
      try { scanStream.getTracks().forEach(t => t.stop()); } catch (e) {}
      scanStream = null;
    }
    const video = doc.getElementById('qrVideo');
    if (video) {
      try { video.pause(); } catch (e) {}
      try { video.srcObject = null; } catch (e) {}
    }
  }

  function cameraErrorMessage(err) {
    const name = err && err.name;
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Kamera izni verilmedi. Tarayıcı adres çubuğundaki kamera simgesinden izin verebilir veya kodu elle girebilirsiniz.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Cihazda kamera bulunamadı. Kodu elle girin veya fotoğraf yükleyin.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Kamera başka bir uygulama tarafından kullanılıyor olabilir. Kamerayı kapatıp tekrar deneyin.';
    }
    if (!window.isSecureContext) {
      return 'Kamera erişimi için HTTPS (veya localhost) gerekir. Kodu elle girin ya da fotoğraf yükleyin.';
    }
    return 'Kamera başlatılamadı: ' + (err && err.message ? err.message : 'bilinmeyen hata');
  }

  async function detectFromVideo(video) {
    if (scanDetector === undefined) scanDetector = null;
    if (scanDetector === null && 'BarcodeDetector' in window) {
      try {
        scanDetector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch (e) {
        scanDetector = null;
      }
    }
    if (scanDetector) {
      try {
        const codes = await scanDetector.detect(video);
        if (codes && codes.length && codes[0].rawValue) return codes[0].rawValue;
        return null;
      } catch (e) {
        scanDetector = null;
      }
    }

    if (!scanCanvas) scanCanvas = doc.createElement('canvas');
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;
    const scale = Math.min(1, 720 / Math.max(vw, vh));
    scanCanvas.width = Math.round(vw * scale);
    scanCanvas.height = Math.round(vh * scale);
    const ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, scanCanvas.width, scanCanvas.height);
    const imageData = ctx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
    if (typeof window.jsQR !== 'function') return null;
    const result = window.jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' });
    return result && result.data ? result.data : null;
  }

  function scanLoop() {
    if (!scanStream) return;
    const video = doc.getElementById('qrVideo');
    if (!video) return;
    const now = performance.now();
    if (now - lastDecodeAt < 160) {
      scanFrameId = requestAnimationFrame(scanLoop);
      return;
    }
    lastDecodeAt = now;

    Promise.resolve()
      .then(() => {
        if (video.readyState < 2) return null;
        return detectFromVideo(video);
      })
      .then(text => {
        if (text) {
          if (!scanStream) return; // Kullanıcı tarayıcıyı kapattıysa geç gelen sonucu yok say.
          onScanSuccess(text);
          return;
        }
        if (scanStream) scanFrameId = requestAnimationFrame(scanLoop);
      })
      .catch(() => {
        if (scanStream) scanFrameId = requestAnimationFrame(scanLoop);
      });
  }

  async function startCameraScan() {
    const video = doc.getElementById('qrVideo');
    if (!video) return;
    if (!window.isSecureContext) {
      setScanStatus('Kamera için HTTPS gerekir. Kodu elle girin veya fotoğraf yükleyin.', true);
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setScanStatus('Bu tarayıcı kamerayı desteklemiyor. Kodu elle girin veya fotoğraf yükleyin.', true);
      return;
    }
    try {
      scanStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      video.srcObject = scanStream;
      try { await video.play(); } catch (e) {}
      setScanStatus('QR kodu kare içine hizalayın...');
      lastDecodeAt = 0;
      scanLoop();
    } catch (err) {
      setScanStatus(cameraErrorMessage(err), true);
    }
  }

  function onScanSuccess(text) {
    if (scanHandled) return;
    scanHandled = true;
    stopCameraScan();
    try { if (navigator.vibrate) navigator.vibrate(80); } catch (e) {}
    window.closeModal();
    window.handleScan(text);
    setTimeout(() => { scanHandled = false; }, 900);
  }

  window.openScanner = function() {
    stopCameraScan();
    scanHandled = false;
    window.openModal(`<h3>QR Kod Okut</h3>
      <div class="qr-scan-frame">
        <video id="qrVideo" class="qr-scan-video" playsinline muted autoplay></video>
      </div>
      <div id="qrScanStatus" class="muted tiny" style="margin-top:8px;">Kamera başlatılıyor...</div>
      <div class="field" style="margin-top:12px;">
        <label class="f-label" for="qrManual">Kodu elle girin</label>
        <div class="row">
          <input id="qrManual" type="text" placeholder="Varlık kodu, seri no veya iş emri no..." style="flex:1;">
          <button class="primary" onclick="submitManualScan()">Aç</button>
        </div>
      </div>
      <div class="field" style="margin-top:10px;">
        <label class="f-label">Kamera açılmıyorsa fotoğraftan okutun</label>
        <input type="file" accept="image/*" capture="environment" onchange="scanFromImage(this)">
      </div>
      <div class="actions"><button class="ghost" onclick="closeScanner()">Kapat</button></div>`);
    setTimeout(startCameraScan, 80);
  };

  window.closeScanner = function() {
    stopCameraScan();
    window.closeModal();
  };

  window.submitManualScan = function() {
    const input = doc.getElementById('qrManual');
    const value = input ? input.value.trim() : '';
    if (!value) { toast('error', 'Lütfen bir kod girin.'); return; }
    stopCameraScan();
    window.closeModal();
    window.handleScan(value);
  };

  window.scanFromImage = function(inputEl) {
    const file = inputEl && inputEl.files && inputEl.files[0];
    if (!file) return;
    const finish = text => {
      inputEl.value = '';
      if (!text) { toast('error', 'Fotoğrafta QR kod bulunamadı. Daha net bir fotoğrafla tekrar deneyin.'); return; }
      stopCameraScan();
      window.closeModal();
      window.handleScan(text);
    };

    const decodeCanvas = (source, w, h) => {
      if (!scanCanvas) scanCanvas = doc.createElement('canvas');
      const scale = Math.min(1, 1000 / Math.max(w, h));
      scanCanvas.width = Math.max(1, Math.round(w * scale));
      scanCanvas.height = Math.max(1, Math.round(h * scale));
      const ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(source, 0, 0, scanCanvas.width, scanCanvas.height);
      const data = ctx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
      if (typeof window.jsQR !== 'function') return null;
      const result = window.jsQR(data.data, data.width, data.height, { inversionAttempts: 'attemptBoth' });
      return result && result.data ? result.data : null;
    };

    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = async () => {
      let text = null;
      try {
        if ('BarcodeDetector' in window) {
          try {
            const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
            const codes = await detector.detect(img);
            if (codes && codes.length && codes[0].rawValue) text = codes[0].rawValue;
          } catch (e) {}
        }
        if (!text) text = decodeCanvas(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
      } finally {
        URL.revokeObjectURL(url);
      }
      finish(text);
    };
    img.onerror = () => { URL.revokeObjectURL(url); finish(null); };
    img.src = url;
  };

  // Modal kapatıldığında (çarpı, Esc veya arka plan) kamerayı serbest bırak.
  if (typeof window.closeModal === 'function') {
    const originalCloseModal = window.closeModal;
    window.closeModal = function() {
      stopCameraScan();
      scanHandled = true;
      return originalCloseModal.apply(window, arguments);
    };
  }

  // ---------- Derin bağlantı (?asset= / ?wo=) ----------
  function pendingScan() {
    try {
      const params = new URLSearchParams(window.location.search);
      const asset = params.get('asset');
      if (asset) return asset;
      const wo = params.get('wo');
      if (wo) return 'CMMS:WO:' + wo;
    } catch (e) {}
    try { return sessionStorage.getItem('cmms_pending_scan') || null; } catch (e) { return null; }
  }

  function consumePendingScan() {
    const raw = pendingScan();
    if (!raw) return;
    try { sessionStorage.removeItem('cmms_pending_scan'); } catch (e) {}
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('asset') || url.searchParams.has('wo')) {
        url.searchParams.delete('asset');
        url.searchParams.delete('wo');
        window.history.replaceState({}, '', url.pathname + (url.search || '') + (url.hash || ''));
      }
    } catch (e) {}
    setTimeout(() => { if (window.handleScan) window.handleScan(raw); }, 350);
  }

  window.consumePendingQrScan = consumePendingScan;
  window.addEventListener('cmms:app-ready', consumePendingScan);

  // Kullanıcı oturumu zaten açıksa (app-ready kaçmışsa) kısa süre sonra tekrar dene.
  doc.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
      if (window.currentUser && pendingScan()) consumePendingScan();
    }, 1200);
  });

  // URL'de asset parametresi varken giriş yapılmamışsa, giriş sonrası kaybolmasın.
  doc.addEventListener('DOMContentLoaded', () => {
    try {
      const params = new URLSearchParams(window.location.search);
      const asset = params.get('asset');
      const wo = params.get('wo');
      if ((asset || wo) && !window.currentUser) {
        sessionStorage.setItem('cmms_pending_scan', asset || ('CMMS:WO:' + wo));
      }
    } catch (e) {}
  });
})(window);
