/**
 * Fabrika Bakım Yönetimi (CMMS) — API Senkronizasyon ve Entegrasyon Katmanı
 * Bu modül, fabrika-bakim.html arayüzünü Express + PostgreSQL REST API'sine bağlar.
 */

(function(window) {
  const API = window.CMMS_API;
  if (!API) {
    console.error('CMMS_API bulunamadı. api-client.js dosyasının yüklendiğinden emin olun.');
    return;
  }

  const esc = window.esc || function(s) {
    return (s == null ? '' : String(s)).replace(/[&<>"']/g, m => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  };
  const todayStr = window.todayStr || function() { return new Date().toISOString().slice(0, 10); };
  const uid = window.uid || function(p) { return (p || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); };
  const isUuid = function(id) {
    return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  };
  window.safeUrl = function(u) {
    if (!u) return '';
    const s = String(u).trim();
    return /^(https?:\/\/|\/|blob:)/i.test(s) ? s : '#';
  };

  // ---- P3: mobil saha desteği (çevrimdışı önbellek + fotoğraf sıkıştırma) ----
  const DB_SNAPSHOT_KEY = 'cmms_db_snapshot_v1';

  function saveDbSnapshot() {
    if (!window.db) return;
    try {
      const keys = ['users', 'roles', 'assetGroups', 'assets', 'materials', 'maintenanceRecords', 'workOrders',
        'faults', 'inspectionRecords', 'extMaintRecords', 'calibrationRecords', 'purchases', 'needsList',
        'stockMovements', 'suppliers', 'projects', 'faultNotifications', 'activityNotifications', 'printTemplate', 'counters'];
      const snap = { savedAt: Date.now(), db: {} };
      keys.forEach(k => { snap.db[k] = window.db[k]; });
      localStorage.setItem(DB_SNAPSHOT_KEY, JSON.stringify(snap));
    } catch (e) {
      // Depolama dolu olabilir; uygulama çalışmaya devam eder.
      console.warn('Yerel veri önbelleği yazılamadı:', e.message);
    }
  }

  function readDbSnapshot() {
    try {
      const raw = localStorage.getItem(DB_SNAPSHOT_KEY);
      if (!raw) return null;
      const snap = JSON.parse(raw);
      return (snap && snap.db) ? snap : null;
    } catch (e) { return null; }
  }
  window.saveDbSnapshot = saveDbSnapshot;
  window.readDbSnapshot = readDbSnapshot;

  function loadImageElement(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Görsel açılamadı')); };
      img.src = url;
    });
  }

  // Telefonla çekilen büyük fotoğrafları yüklemeden önce makul boyuta küçültür.
  async function compressImageFile(file, maxDim = 1600, quality = 0.82) {
    try {
      if (!file || !file.type || !file.type.startsWith('image/')) return file;
      if (/svg|gif/i.test(file.type)) return file;
      if (file.size < 300 * 1024) return file;
      const img = await loadImageElement(file);
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) return file;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      if (scale >= 1 && file.size < 1200 * 1024) return file;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => {
        if (canvas.toBlob) return canvas.toBlob(resolve, 'image/jpeg', quality);
        try {
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          const bin = atob(dataUrl.split(',')[1]);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          resolve(new Blob([bytes], { type: 'image/jpeg' }));
        } catch (e) { resolve(null); }
      });
      if (!blob || blob.size >= file.size) return file;
      const baseName = (file.name || 'foto').replace(/\.[^.]+$/, '');
      return new File([blob], baseName + '.jpg', { type: 'image/jpeg', lastModified: Date.now() });
    } catch (e) {
      return file;
    }
  }
  window.compressImageFile = compressImageFile;

  // Modern Toast Bildirim Sistemi
  window.toast = {
    show(message, type = 'info', duration = 3500) {
      let container = document.getElementById('toastContainer');
      if (!container) {
        container = document.createElement('div');
        container.id = 'toastContainer';
        document.body.appendChild(container);
      }
      const icons = { success: '✅', error: '⚠️', info: 'ℹ️' };
      const t = document.createElement('div');
      t.className = `toast t-${type}`;
      t.innerHTML = `
        <span class="t-icon">${icons[type] || 'ℹ️'}</span>
        <span class="t-msg">${esc(message)}</span>
        <button class="t-close" onclick="this.parentElement.remove()">✕</button>
      `;
      container.appendChild(t);
      requestAnimationFrame(() => t.classList.add('show'));
      setTimeout(() => {
        t.classList.remove('show');
        setTimeout(() => t.remove(), 250);
      }, duration);
    },
    success(msg) { this.show(msg, 'success'); },
    error(msg) { this.show(msg, 'error', 4500); },
    info(msg) { this.show(msg, 'info'); }
  };

  // ================= BİLDİRİM SESİ (Web Audio — harici dosya gerekmez) =================
  let notifAudioCtx = null;
  function ensureNotificationAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      if (!notifAudioCtx) notifAudioCtx = new Ctx();
      if (notifAudioCtx.state === 'suspended') notifAudioCtx.resume().catch(() => {});
      return notifAudioCtx;
    } catch (e) {
      return null;
    }
  }
  // Tarayıcılar sesi kullanıcı etkileşimine kadar engeller; ilk tıklama/tuşta bağlamı aç.
  function unlockNotificationAudio() {
    const ctx = ensureNotificationAudio();
    if (ctx && ctx.state === 'running') {
      document.removeEventListener('pointerdown', unlockNotificationAudio);
      document.removeEventListener('keydown', unlockNotificationAudio);
    }
  }
  document.addEventListener('pointerdown', unlockNotificationAudio, { passive: true });
  document.addEventListener('keydown', unlockNotificationAudio);

  window.playNotificationTone = function() {
    const ctx = ensureNotificationAudio();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      [[880, 0], [1174.66, 0.16]].forEach(([freq, offset]) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.16, now + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.16);
      });
    } catch (e) {}
  };

  // ================= AÇILIR BİLDİRİM PENCERESİ =================
  window.showNotificationPopup = function(data) {
    let host = document.getElementById('notificationPopupHost');
    if (!host) {
      host = document.createElement('div');
      host.id = 'notificationPopupHost';
      document.body.appendChild(host);
    }
    const close = "this.closest('.notif-popup')?.remove()";
    const isActivity = data.action === 'activity';
    const activity = isActivity ? (data.notification || data) : null;
    const bulk = !isActivity && data.action === 'bulk_created';
    let heading;
    let lines;
    if (isActivity) {
      heading = activity.title || 'Yeni kullanıcı hareketi';
      const actorLine = `${esc(activity.actorName || 'Kullanıcı')}${activity.actorRole ? ` · ${esc(activity.actorRole)}` : ''}`;
      lines = `<div class="np-line"><b>Kullanıcı:</b> ${actorLine}</div>
         <div class="np-line"><b>Modül:</b> ${esc(activity.moduleLabel || activity.module || '—')}</div>
         <div class="np-detail">${esc(activity.message || activity.title || '')}</div>`;
    } else {
      heading = bulk ? `${data.count || 0} yeni arıza bildirildi` : (data.title || 'Yeni arıza bildirimi');
      lines = bulk
        ? `<div class="np-line">${data.count || 0} arıza yönetici onay listesine eklendi.</div>`
          + (Array.isArray(data.titles) && data.titles.length
            ? `<div class="np-detail">${data.titles.slice(0, 3).map(t => esc(t)).join('<br>')}</div>` : '')
        : `<div class="np-line"><b>Takip No:</b> ${esc(data.trackingNo || '—')}</div>
           <div class="np-line"><b>Varlık:</b> ${esc(data.assetName || '—')}</div>
           <div class="np-line"><b>Öncelik:</b> ${esc(data.priority || 'Orta')} · <b>Durum:</b> ${esc(data.status || 'Açık')}</div>
           <div class="np-line"><b>Bildiren:</b> ${esc(data.reportedByName || '—')}</div>`;
    }
    const openAction = isActivity
      ? `${close}; notifFilter='activity'; if(window.goTab) goTab('notifications')`
      : `${close}; if(window.goTab) goTab('notifications')`;

    const card = document.createElement('div');
    card.className = 'notif-popup';
    card.setAttribute('role', 'alert');
    card.innerHTML = `
      <div class="np-head"><span class="np-icon">🔔</span><div>
        <div class="np-title">${isActivity ? 'Kullanıcı Hareketi Bildirimi' : 'Yeni Onay Bildirimi'}</div>
        <div class="np-sub">${esc(heading)}</div>
      </div><button class="np-close" onclick="${close}" aria-label="Kapat">✕</button></div>
      <div class="np-body">${lines}</div>
      <div class="np-actions">
        <button class="ghost small" onclick="${close}">Kapat</button>
        <button class="primary small" onclick="${openAction}">Bildirimleri Aç</button>
      </div>`;
    host.appendChild(card);
    requestAnimationFrame(() => card.classList.add('show'));
    setTimeout(() => {
      card.classList.remove('show');
      setTimeout(() => card.remove(), 300);
    }, 12000);
  };

  // Oturum süresi dolduğunda
  window.onAuthExpired = function() {
    stopLiveSync();
    currentUser = null;
    API.logout();
    if (window.toast) window.toast.error('Oturum süreniz doldu. Lütfen tekrar giriş yapın.');
    if (typeof renderLogin === 'function') renderLogin();
  };

  // ================= CANLI SENKRONİZASYON (MULTI-DEVICE REAL-TIME SYNC) =================
  let liveSyncEventSource = null;
  let currentSyncVersion = null;
  let isSyncing = false;
  let syncPollingTimer = null;
  let syncDebounceTimer = null;

  function stopLiveSync() {
    if (liveSyncEventSource) {
      try { liveSyncEventSource.close(); } catch (e) {}
      liveSyncEventSource = null;
    }
    if (syncPollingTimer) {
      clearInterval(syncPollingTimer);
      syncPollingTimer = null;
    }
    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer);
      syncDebounceTimer = null;
    }
  }

  function startLiveSync() {
    if (!API.getToken()) return;
    stopLiveSync();

    // Çevrimdışıyken biriken kayıtları bağlantı varsa hemen gönder.
    if (API.queueCount() > 0 && typeof navigator !== 'undefined' && navigator.onLine !== false) {
      API.flushQueue();
    }
    if (typeof window.updateSyncBadge === 'function') window.updateSyncBadge();

    // 1. Katman: Server-Sent Events (SSE) ile anlık veri değişikliği sinyali dinleme
    try {
      const sseUrl = API.getSyncEventsUrl();
      liveSyncEventSource = new EventSource(sseUrl);

      liveSyncEventSource.addEventListener('init', (e) => {
        try {
          const data = JSON.parse(e.data);
          currentSyncVersion = data.version;
        } catch (err) {}
      });

      liveSyncEventSource.addEventListener('change', (e) => {
        try {
          const data = JSON.parse(e.data);
          if (data.version && data.version !== currentSyncVersion) {
            currentSyncVersion = data.version;
            scheduleLiveSync('sse', data.details);
          }
        } catch (err) {}
      });

      liveSyncEventSource.addEventListener('notification', (e) => {
        try {
          const data = JSON.parse(e.data);
          const allowed = typeof can === 'function'
            ? can('fault_approvals.manage')
            : ((API.getCurrentUser()?.role || window.currentUser?.role) === 'Yönetici');
          if (!allowed) return;
          if (data.action === 'activity') {
            const activity = data.notification;
            if (!activity || !activity.id) return;
            if (window.db) {
              const list = window.db.activityNotifications = window.db.activityNotifications || [];
              if (!list.some(x => x && x.id === activity.id)) list.unshift(activity);
            }
            const me = API.getCurrentUser() || window.currentUser;
            if (me && activity.actorId && activity.actorId === me.id) {
              // Kullanıcı kendi hareketi için kendine popup/ses göstermesin; liste ve rozet güncellenir.
              if (typeof renderNotificationsTable === 'function'
                && (typeof currentTab !== 'undefined' ? currentTab : window.currentTab) === 'notifications') {
                renderNotificationsTable();
              } else if (typeof window.updateNavBadge === 'function') {
                window.updateNavBadge();
              }
              return;
            }
            window.toast.info(activity.message || activity.title || 'Yeni kullanıcı hareketi.');
            window.playNotificationTone();
            window.showNotificationPopup({ action: 'activity', notification: activity });
            if (typeof renderNotificationsTable === 'function'
              && (typeof currentTab !== 'undefined' ? currentTab : window.currentTab) === 'notifications') {
              renderNotificationsTable();
            } else if (typeof window.updateNavBadge === 'function') {
              window.updateNavBadge();
            }
          } else if (data.action === 'created' || data.action === 'bulk_created') {
            window.toast.info(data.action === 'created'
              ? 'Yeni arıza yönetici onayına gönderildi.'
              : `${data.count || 0} arıza onay listesine eklendi.`);
            window.playNotificationTone();
            window.showNotificationPopup(data);
          } else if (data.action === 'decided') {
            window.toast.info('Arıza onay kararı güncellendi.');
          }
        } catch (err) {}
      });

      liveSyncEventSource.onerror = () => {
        if (liveSyncEventSource && liveSyncEventSource.readyState === EventSource.CLOSED) {
          stopLiveSync();
          setTimeout(startLiveSync, 5000);
        }
      };
    } catch (e) {
      console.warn('Canlı SSE bağlantısı kurulamadı, periyodik sorgulama devrede:', e);
    }

    // 2. Katman: Yedek hafif periyodik sorgulama (10 saniyede bir versiyon kontrolü)
    syncPollingTimer = setInterval(checkSyncVersion, 10000);
  }

  async function checkSyncVersion() {
    if (!API.getToken() || isSyncing) return;
    try {
      const res = await API.getSyncVersion();
      if (res && res.version) {
        if (currentSyncVersion === null) {
          currentSyncVersion = res.version;
        } else if (res.version > currentSyncVersion) {
          currentSyncVersion = res.version;
          scheduleLiveSync('poll');
        }
      }
    } catch (err) {}
  }

  function scheduleLiveSync(source, details) {
    if (syncDebounceTimer) clearTimeout(syncDebounceTimer);
    syncDebounceTimer = setTimeout(() => {
      triggerLiveSync(source, details);
    }, 300);
  }

  async function triggerLiveSync(source, details) {
    if (isSyncing || !API.getToken()) return;
    isSyncing = true;
    try {
      await window.loadDB();

      // Form doldururken veya modal açıkken kullanıcının odağını veya yazdıklarını bölme
      const isModalOpen = document.getElementById('overlay')?.classList.contains('open');
      const activeEl = document.activeElement;
      const isTyping = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT');

      if (!isModalOpen && !isTyping) {
        if (typeof renderTab === 'function') {
          renderTab();
        } else if (typeof render === 'function') {
          render();
        }
      }
    } catch (err) {
      console.error('Canlı senkronizasyon veri güncelleme hatası:', err);
    } finally {
      isSyncing = false;
    }
  }

  // 3. Katman: Sekme / Pencere odaklandığında (Visibility & Focus) anında kontrol
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && API.getToken()) {
      checkSyncVersion();
    }
  });

  window.addEventListener('focus', () => {
    if (API.getToken()) {
      checkSyncVersion();
    }
  });

  window.startLiveSync = startLiveSync;
  window.stopLiveSync = stopLiveSync;

  // 1. Veritabanını Backend API üzerinden yükleme
  window.loadDB = async function() {
    if (!API.getToken()) return;

    try {
      const [
        users,
        roles,
        assetGroups,
        assets,
        suppliers,
        materials,
        stockMovs,
        needsRes,
        purchases,
        maints,
        workOrders,
        faults,
        inspections,
        extMaints,
        projects,
        settings,
        calibrations
      ] = await Promise.all([
        API.getUsers(),
        (typeof API.getRoles === 'function' ? API.getRoles().catch(() => []) : Promise.resolve([])),
        API.getAssetGroups(),
        API.getAssets(),
        API.getSuppliers(),
        API.getMaterials(),
        API.getStockMovements(),
        API.getNeedsList(true),
        API.getPurchases(),
        API.getMaintenanceRecords(),
        API.getWorkOrders({ all: 'true' }).catch(() => []),
        API.getFaults({ all: 'true' }),
        API.getInspections(),
        API.getExtMaintenance(),
        API.getProjects(),
        API.getSettings(),
        API.getCalibrations().catch(() => [])
      ]);

      if (!window.db) {
        window.db = {
          users: [], roles: [], assetGroups: [], assets: [], materials: [],
          maintenanceRecords: [], workOrders: [], faults: [], inspectionRecords: [],
          extMaintRecords: [], calibrationRecords: [], purchases: [], needsList: [],
          stockMovements: [], suppliers: [], projects: [], faultNotifications: [], activityNotifications: [],
          counters: { fault: 0, maint: 0, inspection: 0, extmaint: 0, calibration: 0, project: 0 },
          printTemplate: {}
        };
      }
      const targetDb = window.db;
      targetDb.roles = roles || [];
      targetDb.users = (users || []).map(u => ({
        ...u,
        hasPassword: !!(u.hasPassword || u.has_password || u.passwordHash),
        passwordHash: (u.hasPassword || u.has_password || u.passwordHash) ? true : undefined
      }));
      targetDb.assetGroups = (assetGroups || []).filter(g => g && isUuid(g.id)).map(g => ({
        ...g,
        weekendWork: !!g.weekendWork,
        checklist: Array.isArray(g.checklist) ? g.checklist : [],
        inspectionBaselineDate: g.inspectionBaselineDate ? String(g.inspectionBaselineDate).slice(0, 10) : null,
        extMaintBaselineDate: g.extMaintBaselineDate ? String(g.extMaintBaselineDate).slice(0, 10) : null,
        calibrationBaselineDate: g.calibrationBaselineDate ? String(g.calibrationBaselineDate).slice(0, 10) : null,
      }));
      targetDb.assets = (assets || []).filter(a => a && isUuid(a.id));
      targetDb.suppliers = (suppliers || []).filter(s => s && isUuid(s.id));
      targetDb.materials = (materials || []).filter(m => m && isUuid(m.id));
      targetDb.stockMovements = stockMovs || [];
      targetDb.needsList = (needsRes && needsRes.needs) || [];
      targetDb.purchases = purchases || [];
      targetDb.maintenanceRecords = maints || [];
      targetDb.workOrders = workOrders || [];
      targetDb.faults = faults || [];
      const canManageApprovals = typeof can === 'function'
        ? can('fault_approvals.manage')
        : (API.getCurrentUser()?.role === 'Yönetici' || window.currentUser?.role === 'Yönetici');
      targetDb.faultNotifications = canManageApprovals
        ? await API.getFaultNotifications({ all: 'true' }).catch(() => [])
        : [];
      targetDb.activityNotifications = canManageApprovals
        ? await API.getActivityNotifications({ all: 'true' }).catch(() => [])
        : [];
      if (typeof window.updateNavBadge === 'function') window.updateNavBadge();
      targetDb.inspectionRecords = inspections || [];
      targetDb.extMaintRecords = extMaints || [];
      targetDb.calibrationRecords = calibrations || [];
      targetDb.projects = projects || [];
      targetDb.printTemplate = typeof migratePrintTemplate === 'function' ? migratePrintTemplate(settings) : (settings || {});
      targetDb.counters = targetDb.counters || { fault: 0, maint: 0, inspection: 0, extmaint: 0, calibration: 0, project: 0 };
      if (typeof db !== 'undefined') db = window.db;

      // Sayaçları senkronize et
      syncCounters();
      saveDbSnapshot();

    } catch (err) {
      console.error('Veri yükleme hatası:', err);
      const isAuthError = !API.getToken() || (err.message && (err.message.includes('401') || err.message.includes('Oturum') || err.message.includes('token') || err.message.includes('yetki')));
      if (isAuthError) {
        onAuthExpired();
      } else {
        window.toast.error('Veriler sunucudan alınamadı: ' + err.message);
      }
      throw err;
    }
  };

  function syncCounters() {
    const targetDb = window.db;
    if (!targetDb) return;
    targetDb.counters = targetDb.counters || { fault: 0, maint: 0, inspection: 0, extmaint: 0, calibration: 0, project: 0 };
    if (targetDb.faults && targetDb.faults.length) {
      const fNums = targetDb.faults.map(f => parseInt((f.trackingNo || '').replace(/\D/g, ''), 10)).filter(n => !isNaN(n));
      if (fNums.length) targetDb.counters.fault = Math.max(targetDb.counters.fault || 0, ...fNums);
    }
    if (targetDb.maintenanceRecords && targetDb.maintenanceRecords.length) {
      const mNums = targetDb.maintenanceRecords.map(m => parseInt((m.trackingNo || '').replace(/\D/g, ''), 10)).filter(n => !isNaN(n));
      if (mNums.length) targetDb.counters.maint = Math.max(targetDb.counters.maint || 0, ...mNums);
    }
    if (targetDb.inspectionRecords && targetDb.inspectionRecords.length) {
      const iNums = targetDb.inspectionRecords.map(i => parseInt((i.trackingNo || '').replace(/\D/g, ''), 10)).filter(n => !isNaN(n));
      if (iNums.length) targetDb.counters.inspection = Math.max(targetDb.counters.inspection || 0, ...iNums);
    }
    if (targetDb.extMaintRecords && targetDb.extMaintRecords.length) {
      const eNums = targetDb.extMaintRecords.map(e => parseInt((e.trackingNo || '').replace(/\D/g, ''), 10)).filter(n => !isNaN(n));
      if (eNums.length) targetDb.counters.extmaint = Math.max(targetDb.counters.extmaint || 0, ...eNums);
    }
    if (targetDb.calibrationRecords && targetDb.calibrationRecords.length) {
      const cNums = targetDb.calibrationRecords.map(c => parseInt((c.trackingNo || '').replace(/\D/g, ''), 10)).filter(n => !isNaN(n));
      if (cNums.length) targetDb.counters.calibration = Math.max(targetDb.counters.calibration || 0, ...cNums);
    }
    if (targetDb.projects && targetDb.projects.length) {
      const pNums = targetDb.projects.map(p => parseInt((p.trackingNo || '').replace(/\D/g, ''), 10)).filter(n => !isNaN(n));
      if (pNums.length) targetDb.counters.project = Math.max(targetDb.counters.project || 0, ...pNums);
    }
  }

  window.reloadUsers = async function() {
    try {
      const users = await API.getUsers();
      if (window.db) {
        window.db.users = (users || []).map(u => ({
          ...u,
          hasPassword: !!(u.hasPassword || u.has_password || u.passwordHash),
          passwordHash: (u.hasPassword || u.has_password || u.passwordHash) ? true : undefined
        }));
      }
    } catch (e) { console.error('reloadUsers error:', e); }
  };

  window.reloadRoles = async function() {
    try {
      const roles = await API.getRoles();
      if (window.db) window.db.roles = roles || [];
    } catch (e) { console.error('reloadRoles error:', e); }
  };

  window.reloadFaultNotifications = async function() {
    try {
      const allowed = typeof can === 'function'
        ? can('fault_approvals.manage')
        : ((API.getCurrentUser()?.role || window.currentUser?.role) === 'Yönetici');
      if (!allowed) return;
      const notes = await API.getFaultNotifications({ all: 'true' });
      if (window.db) window.db.faultNotifications = notes || [];
      if (typeof window.updateNavBadge === 'function') window.updateNavBadge();
    } catch (e) { console.error('reloadFaultNotifications error:', e); }
  };

  window.reloadActivityNotifications = async function() {
    try {
      const allowed = typeof can === 'function'
        ? can('fault_approvals.manage')
        : ((API.getCurrentUser()?.role || window.currentUser?.role) === 'Yönetici');
      if (!allowed) return;
      const notes = await API.getActivityNotifications({ all: 'true' });
      if (window.db) window.db.activityNotifications = notes || [];
      if (typeof window.updateNavBadge === 'function') window.updateNavBadge();
    } catch (e) { console.error('reloadActivityNotifications error:', e); }
  };

  window.markActivityNotificationRead = async function(id) {
    try {
      const updated = await API.markActivityNotificationRead(id);
      if (window.db) {
        const item = (window.db.activityNotifications || []).find(n => n && n.id === id);
        if (item) item.readAt = (updated && updated.readAt) || new Date().toISOString();
      }
      if (typeof window.updateNavBadge === 'function') window.updateNavBadge();
      if (typeof renderNotificationsTable === 'function'
        && (typeof currentTab !== 'undefined' ? currentTab : window.currentTab) === 'notifications') {
        renderNotificationsTable();
      }
    } catch (err) {
      window.toast.error('Bildirim okundu işaretlenemedi: ' + err.message);
    }
  };

  window.markAllActivityNotificationsRead = async function() {
    try {
      const res = await API.markAllActivityNotificationsRead();
      const now = new Date().toISOString();
      if (window.db) {
        (window.db.activityNotifications || []).forEach(n => {
          if (n && !n.readAt) n.readAt = now;
        });
      }
      if (typeof window.updateNavBadge === 'function') window.updateNavBadge();
      if (typeof renderNotificationsTable === 'function'
        && (typeof currentTab !== 'undefined' ? currentTab : window.currentTab) === 'notifications') {
        renderNotificationsTable();
      }
      window.toast.success(res && res.updated
        ? `${res.updated} hareket okundu olarak işaretlendi.`
        : 'Tüm hareketler okundu olarak işaretlendi.');
    } catch (err) {
      window.toast.error('Hareketler okundu işaretlenemedi: ' + err.message);
    }
  };

  window.decideFaultNotification = async function(id, decision) {
    try {
      const updated = await API.decideFaultNotification(id, { decision });
      await window.reloadFaultNotifications();
      await window.reloadFaults();
      if (window.db && updated) {
        const fault = (window.db.faults || []).find(x => x.id === updated.faultId);
        if (fault) {
          fault.approvalStatus = updated.status;
          fault.approvalNote = updated.note;
          fault.approvalDecidedByName = updated.decidedByName;
        }
      }
      if (typeof renderTab === 'function') renderTab();
      window.toast.success('Onay kararı kaydedildi: ' + decision);
    } catch (err) {
      window.toast.error('Karar kaydedilemedi: ' + err.message);
    }
  };

  window.reloadAssetGroups = async function() {
    try {
      const groups = await API.getAssetGroups();
      if (window.db) {
        window.db.assetGroups = (groups || []).filter(g => g && isUuid(g.id)).map(g => ({
          ...g,
          weekendWork: !!g.weekendWork,
          checklist: Array.isArray(g.checklist) ? g.checklist : [],
          inspectionBaselineDate: g.inspectionBaselineDate ? String(g.inspectionBaselineDate).slice(0, 10) : null,
          extMaintBaselineDate: g.extMaintBaselineDate ? String(g.extMaintBaselineDate).slice(0, 10) : null,
          calibrationBaselineDate: g.calibrationBaselineDate ? String(g.calibrationBaselineDate).slice(0, 10) : null,
        }));
        if (typeof db !== 'undefined') db = window.db;
      }
    } catch (e) { console.error('reloadAssetGroups error:', e); }
  };

  window.reloadAssets = async function() {
    try {
      const [assets, groups] = await Promise.all([API.getAssets(), API.getAssetGroups()]);
      if (window.db) {
        window.db.assets = (assets || []).filter(a => a && isUuid(a.id));
        window.db.assetGroups = (groups || []).filter(g => g && isUuid(g.id)).map(g => ({
          ...g,
          weekendWork: !!g.weekendWork,
          checklist: Array.isArray(g.checklist) ? g.checklist : [],
          inspectionBaselineDate: g.inspectionBaselineDate ? String(g.inspectionBaselineDate).slice(0, 10) : null,
          extMaintBaselineDate: g.extMaintBaselineDate ? String(g.extMaintBaselineDate).slice(0, 10) : null,
          calibrationBaselineDate: g.calibrationBaselineDate ? String(g.calibrationBaselineDate).slice(0, 10) : null,
        }));
        if (typeof db !== 'undefined') db = window.db;
      }
    } catch (e) { console.error('reloadAssets error:', e); }
  };

  window.reloadSuppliers = async function() {
    try {
      const suppliers = await API.getSuppliers();
      if (window.db) window.db.suppliers = (suppliers || []).filter(s => s && isUuid(s.id));
    } catch (e) { console.error('reloadSuppliers error:', e); }
  };

  window.reloadMaterials = async function() {
    try {
      const [materials, movs] = await Promise.all([API.getMaterials(), API.getStockMovements()]);
      if (window.db) {
        window.db.materials = (materials || []).filter(m => m && isUuid(m.id));
        window.db.stockMovements = movs || [];
      }
    } catch (e) { console.error('reloadMaterials error:', e); }
  };

  window.reloadNeeds = async function() {
    try {
      const res = await API.getNeedsList(true);
      if (window.db) window.db.needsList = (res && res.needs) || [];
    } catch (e) { console.error('reloadNeeds error:', e); }
  };

  window.reloadPurchases = async function() {
    try {
      const [purchases, materials, movs, needsRes] = await Promise.all([
        API.getPurchases(),
        API.getMaterials(),
        API.getStockMovements(),
        API.getNeedsList(true)
      ]);
      if (window.db) {
        window.db.purchases = purchases || [];
        window.db.materials = (materials || []).filter(m => m && isUuid(m.id));
        window.db.stockMovements = movs || [];
        window.db.needsList = (needsRes && needsRes.needs) || [];
      }
    } catch (e) { console.error('reloadPurchases error:', e); }
  };

  window.reloadMaintenance = async function() {
    try {
      const [maints, materials, movs] = await Promise.all([
        API.getMaintenanceRecords(),
        API.getMaterials(),
        API.getStockMovements()
      ]);
      if (window.db) {
        window.db.maintenanceRecords = maints || [];
        window.db.materials = (materials || []).filter(m => m && isUuid(m.id));
        window.db.stockMovements = movs || [];
        if (typeof db !== 'undefined') db = window.db;
        syncCounters();
      }
    } catch (e) { console.error('reloadMaintenance error:', e); }
  };

  window.reloadWorkOrders = async function() {
    try {
      const [orders, stats] = await Promise.all([
        API.getWorkOrders({ all: 'true' }),
        API.getWorkOrderStats().catch(() => null),
      ]);
      if (window.db) {
        window.db.workOrders = orders || [];
        window.db.workOrderStats = stats || null;
        if (typeof db !== 'undefined') db = window.db;
      }
      return orders || [];
    } catch (e) {
      console.error('reloadWorkOrders error:', e);
      return [];
    }
  };

  window.reloadFaults = async function() {
    try {
      const [faults, materials, movs] = await Promise.all([
        API.getFaults({ all: 'true' }),
        API.getMaterials(),
        API.getStockMovements()
      ]);
      if (window.db) {
        window.db.faults = faults || [];
        window.db.materials = (materials || []).filter(m => m && isUuid(m.id));
        window.db.stockMovements = movs || [];
        syncCounters();
      }
    } catch (e) { console.error('reloadFaults error:', e); }
  };

  window.reloadInspections = async function() {
    try {
      const inspections = await API.getInspections();
      if (window.db) {
        window.db.inspectionRecords = inspections || [];
        syncCounters();
      }
    } catch (e) { console.error('reloadInspections error:', e); }
  };

  window.reloadExtMaintenance = async function() {
    try {
      const extMaints = await API.getExtMaintenance();
      if (window.db) {
        window.db.extMaintRecords = extMaints || [];
        syncCounters();
      }
    } catch (e) { console.error('reloadExtMaintenance error:', e); }
  };

  window.reloadCalibrations = async function() {
    try {
      const calibrations = await API.getCalibrations();
      if (window.db) {
        window.db.calibrationRecords = calibrations || [];
        syncCounters();
      }
    } catch (e) { console.error('reloadCalibrations error:', e); }
  };

  window.reloadProjects = async function(specificProjectId) {
    try {
      const projects = await API.getProjects();
      if (window.db) {
        window.db.projects = projects || [];
        syncCounters();
      }
      const targetId = specificProjectId || window.currentProjectId;
      if (targetId && window.db && window.db.projects) {
        try {
          const detail = await API.getProject(targetId);
          if (detail) {
            const idx = window.db.projects.findIndex(x => x.id === targetId);
            if (idx !== -1) window.db.projects[idx] = detail;
            else window.db.projects.push(detail);
          }
        } catch (detailErr) {
          console.warn('reloadProjects detail fetch error for', targetId, detailErr);
        }
      }
    } catch (e) { console.error('reloadProjects error:', e); }
  };

  window.saveDB = async function() {
    // API her işlemi anında kaydettiği için saveDB no-op
  };

  // 2. Uygulama Başlatma (Boot)
  window.boot = async function() {
    const savedUser = API.getCurrentUser();
    const token = API.getToken();

    if (savedUser && token) {
      currentUser = savedUser;
      try {
        await loadDB();
        render();
        startLiveSync();
        return;
      } catch (e) {
        // Bağlantı yoksa oturumu kapatmak yerine son yerel kopyayla çalışmaya devam et.
        if (e && e.isNetworkError) {
          const snap = readDbSnapshot();
          if (snap && snap.db) {
            stopLiveSync();
            window.db = Object.assign(window.db || {}, snap.db);
            if (typeof db !== 'undefined') db = window.db;
            render();
            if (typeof window.updateSyncBadge === 'function') window.updateSyncBadge();
            window.toast.info('Çevrimdışısınız. Son kaydedilen veriler gösteriliyor; yeni kayıtlar bağlantı gelince gönderilecek.');
            return;
          }
        }
        console.warn('Kayıtlı oturum geçersiz, giriş ekranına yönlendiriliyor:', e);
        stopLiveSync();
        API.logout();
        currentUser = null;
        renderLogin();
        return;
      }
    } else {
      currentUser = null;
      stopLiveSync();
      renderLogin();
    }
  };

  // 3. Giriş & Kimlik Doğrulama
  function renderFirstUserScreen() {
    const root = document.getElementById('root');
    root.innerHTML = `
      <div class="login-wrap">
        <div class="login-card">
          <div class="stripe"></div>
          <h2>Fabrika Bakım Yönetimi</h2>
          <p>Sisteme başlamak için ilk <b>Yönetici</b> hesabınızı oluşturun.</p>
          <div class="field"><label class="f-label" for="fu-name">Yönetici Adı Soyadı</label><input id="fu-name" type="text" style="width:100%;"></div>
          <div class="field" style="margin-top:10px;"><label class="f-label" for="fu-pw">Şifre</label><input id="fu-pw" type="password" style="width:100%;"></div>
          <button class="primary" style="margin-top:16px; width:100%;" onclick="createFirstUser()">Yönetici Olarak Başla</button>
        </div>
      </div>
    `;
    const inp = document.getElementById('fu-name');
    if (inp) inp.focus();
  }

  window.renderLogin = async function() {
    let authUsers = [];
    try {
      authUsers = await API.getAuthUsers();
    } catch (e) {
      console.warn('Kullanıcılar alınamadı:', e);
    }

    if (!authUsers || authUsers.length === 0) {
      renderFirstUserScreen();
      return;
    }

    const root = document.getElementById('root');
    root.innerHTML = `
      <div class="login-wrap">
        <div class="login-card">
          <div class="stripe"></div>
          <h2>Fabrika Bakım Yönetimi</h2>
          <p>Devam etmek için hesabınızı seçin</p>
          <div class="userpick">
            ${authUsers.map(u => `
              <button onclick="showPasswordPrompt('${u.id}', '${esc(u.name)}', '${esc(u.role)}')">
                <span>${esc(u.name)}</span>
                <span class="r">${esc(u.role)}</span>
              </button>
            `).join('')}
          </div>
        </div>
      </div>
    `;
  };

  window.showPasswordPrompt = function(id, name, role) {
    const root = document.getElementById('root');
    root.querySelector('.login-card').innerHTML = `
      <div class="stripe"></div>
      <h2>${esc(name)}</h2>
      <p class="muted" style="margin-bottom:14px;">${esc(role)} — Giriş şifrenizi girin</p>
      <div class="field">
        <label class="f-label" for="login-pw">Şifre</label>
        <input id="login-pw" type="password" style="width:100%;" placeholder="Şifreniz...">
      </div>
      <div id="login-err" style="color:var(--danger); font-size:12px; margin-top:8px; min-height:16px;"></div>
      <div style="margin-top:14px; display:flex; gap:8px;">
        <button class="primary" onclick="attemptLogin('${id}')">Giriş Yap</button>
        <button class="ghost" onclick="renderLogin()">Geri</button>
      </div>
    `;
    const pwEl = document.getElementById('login-pw');
    if (pwEl) {
      pwEl.focus();
      pwEl.addEventListener('keydown', e => { if (e.key === 'Enter') attemptLogin(id); });
    }
  };

  window.attemptLogin = async function(id) {
    const pw = document.getElementById('login-pw').value;
    const errEl = document.getElementById('login-err');
    if (errEl) errEl.textContent = '';

    try {
      const res = await API.login(id, pw);
      API.setToken(res.token);
      API.setCurrentUser(res.user);
      currentUser = res.user;
      currentTab = 'panel';

      const root = document.getElementById('root');
      root.innerHTML = '<div class="login-wrap"><div class="login-card"><div class="stripe"></div><p>Veriler yükleniyor...</p></div></div>';

      await loadDB();
      render();
      startLiveSync();
    } catch (err) {
      if (errEl) errEl.textContent = err.message || 'Giriş başarısız.';
    }
  };

  window.createFirstUser = async function() {
    const name = document.getElementById('fu-name').value.trim();
    const pw = document.getElementById('fu-pw').value;
    if (!name || !pw) {
      window.toast.error('Ad soyad ve şifre gereklidir.');
      return;
    }

    try {
      const res = await API.createFirstAdmin(name, pw);
      API.setToken(res.token);
      API.setCurrentUser(res.user);
      currentUser = res.user;
      currentTab = 'panel';

      await loadDB();
      render();
      startLiveSync();
    } catch (err) {
      window.toast.error('Kayıt başarısız: ' + err.message);
    }
  };

  window.logout = function() {
    stopLiveSync();
    API.logout();
    currentUser = null;
    renderLogin();
  };

  // 4. Varlıklar (Assets) Entegrasyonu
  window.saveAsset = async function(id) {
    const nameEl = document.getElementById('m-name');
    if (!nameEl) return;
    const name = nameEl.value.trim();
    if (!name) { window.toast.error('Varlık adı zorunludur.'); return; }

    const assetCode = (document.getElementById('m-code')?.value || '').trim() || null;
    const serial = (document.getElementById('m-serial')?.value || '').trim() || null;
    const brand = (document.getElementById('m-brand')?.value || '').trim() || null;
    const model = (document.getElementById('m-model')?.value || '').trim() || null;
    const capacity = (document.getElementById('m-capacity')?.value || '').trim() || null;
    const description = (document.getElementById('m-desc')?.value || '').trim() || null;
    const groupVal = document.getElementById('m-group')?.value;
    const parentVal = document.getElementById('m-parent')?.value;
    const groupId = isUuid(groupVal) ? groupVal : null;
    const parentId = isUuid(parentVal) ? parentVal : null;
    const location = (document.getElementById('m-loc')?.value || '').trim() || null;
    const status = document.getElementById('m-status')?.value || 'Aktif';
    const lastMaintenanceDate = document.getElementById('m-last')?.value || null;

    const payload = {
      name,
      assetCode,
      serial,
      brand,
      model,
      capacity,
      description,
      groupId,
      parentId,
      location,
      status,
      lastMaintenanceDate
    };

    try {
      const isExisting = id && isUuid(id);
      if (isExisting) {
        await API.updateAsset(id, payload);
      } else {
        await API.createAsset(payload);
      }

      await reloadAssets();
      closeModal();
      renderTab();
      window.toast.success(isExisting ? 'Varlık güncellendi.' : 'Yeni varlık başarıyla kaydedildi.');
    } catch (err) {
      window.toast.error('Varlık kaydedilemedi: ' + err.message);
    }
  };

  window.deleteAsset = function(id) {
    confirmDelete('Bu varlığı silmek istediğinize emin misiniz? Bağlı bakım, muayene ve arıza kayıtları da silinecektir.', async () => {
      try {
        if (id && isUuid(id)) {
          await API.deleteAsset(id);
        } else if (window.db && window.db.assets) {
          window.db.assets = window.db.assets.filter(a => a.id !== id);
        }
        await reloadAssets();
        await reloadMaintenance();
        await reloadFaults();
        await reloadInspections();
        renderTab();
        window.toast.success('Varlık silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  window.saveSpareParts = async function(assetId) {
    if (!assetId || !isUuid(assetId)) {
      window.toast.error('Geçersiz varlık kimliği. Önce varlığı kaydedin.');
      return;
    }
    try {
      const validMaterialIds = (tempSpareParts || []).filter(isUuid);
      await API.saveAssetSpareParts(assetId, validMaterialIds);
      await reloadAssets();
      closeModal();
      renderTab();
      window.toast.success('Yedek parçalar güncellendi.');
    } catch (err) {
      window.toast.error('Yedek parçalar kaydedilemedi: ' + err.message);
    }
  };

  // Varlık Ekleri (Attachments) Entegrasyonu
  window.openAttachments = async function(assetId) {
    if (!assetId || !isUuid(assetId)) {
      window.toast.error('Geçersiz varlık kimliği.');
      return;
    }
    try {
      const freshAsset = await API.getAsset(assetId);
      const a = typeof asset === 'function' ? asset(assetId) : null;
      if (a && freshAsset) {
        a.attachments = freshAsset.attachments || [];
      }
    } catch (e) {
      console.warn('Varlık ekleri güncellenemedi, yerel önbellek kullanılıyor:', e);
    }
    openModal(renderAttachmentsHtml(assetId));
  };

  window.uploadAttachment = async function(assetId, inputEl, kind) {
    const files = inputEl && inputEl.files ? Array.from(inputEl.files) : [];
    if (!files.length) return;
    const total = files.length;
    let uploadedCount = 0;
    try {
      for (let i = 0; i < files.length; i += 1) {
        let file = files[i];
        if (!file) continue;
        if (file.size > 100 * 1024 * 1024) {
          window.toast.error(`"${file.name}" 100 MB üzeri olduğu için atlandı.`);
          continue;
        }
        if (file.type && file.type.startsWith('image/')) {
          file = await compressImageFile(file);
        }
        window.toast.info(total > 1 ? `Dosya yükleniyor (${i + 1}/${total})...` : 'Dosya yükleniyor...');
        const uploaded = await API.uploadAssetAttachment(assetId, file, file.name, kind);
        const a = typeof asset === 'function' ? asset(assetId) : null;
        if (a) {
          a.attachments = a.attachments || [];
          a.attachments.unshift(uploaded);
        }
        uploadedCount += 1;
      }
      const modalBody = document.getElementById('modalBody');
      if (modalBody && typeof renderAttachmentsHtml === 'function') {
        modalBody.innerHTML = renderAttachmentsHtml(assetId);
      }
      renderTab();
      if (uploadedCount) {
        window.toast.success(uploadedCount > 1 ? `${uploadedCount} dosya yüklendi.` : 'Belge başarıyla yüklendi.');
      }
    } catch (err) {
      window.toast.error('Dosya yüklenemedi: ' + err.message);
    } finally {
      if (inputEl) inputEl.value = '';
    }
  };

  window.addLinkAttachment = async function(assetId) {
    const nameEl = document.getElementById('att-link-name');
    const urlEl = document.getElementById('att-link-url');
    const name = (nameEl?.value || '').trim();
    const url = (urlEl?.value || '').trim();
    if (!name || !url) {
      window.toast.error('Bağlantı adı ve adresi zorunludur.');
      return;
    }
    try {
      const uploaded = await API.addAssetAttachment(assetId, { name, kind: 'link', url });
      const a = typeof asset === 'function' ? asset(assetId) : null;
      if (a) {
        a.attachments = a.attachments || [];
        a.attachments.unshift(uploaded);
      }
      const modalBody = document.getElementById('modalBody');
      if (modalBody && typeof renderAttachmentsHtml === 'function') {
        modalBody.innerHTML = renderAttachmentsHtml(assetId);
      }
      renderTab();
      window.toast.success('Bağlantı eklendi.');
    } catch (err) {
      window.toast.error('Bağlantı eklenemedi: ' + err.message);
    }
  };

  window.viewAttachment = function(assetId, attId) {
    const a = typeof asset === 'function' ? asset(assetId) : null;
    const att = (a?.attachments || []).find(x => x.id === attId || x.storageKey === attId);
    if (!att) {
      window.toast.error('Ek bulunamadı.');
      return;
    }
    if (att.kind === 'link' || att.url) {
      const url = typeof window.safeUrl === 'function' ? window.safeUrl(att.url) : att.url;
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (att.storageKey) {
      window.viewCertificate(att.storageKey);
    } else {
      window.toast.error('Dosya anahtarı bulunamadı.');
    }
  };

  window.deleteAttachment = function(assetId, attId) {
    confirmDelete('Bu eki silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteAssetAttachment(assetId, attId);
        const a = typeof asset === 'function' ? asset(assetId) : null;
        if (a) {
          a.attachments = (a.attachments || []).filter(x => x.id !== attId && x.storageKey !== attId);
        }
        const modalBody = document.getElementById('modalBody');
        if (modalBody && typeof renderAttachmentsHtml === 'function') {
          modalBody.innerHTML = renderAttachmentsHtml(assetId);
        }
        renderTab();
        window.toast.success('Ek silindi.');
      } catch (err) {
        window.toast.error('Ek silinemedi: ' + err.message);
      }
    });
  };

  // 5. Varlık Grupları (Asset Groups) Entegrasyonu
  window.saveGroup = async function(id) {
    const nameEl = document.getElementById('m-gname');
    if (!nameEl) return;
    const name = nameEl.value.trim();
    if (!name) { window.toast.error('Grup adı zorunludur.'); return; }

    const rawPeriod = document.getElementById('m-period')?.value;
    const parsedPeriod = rawPeriod === '' || rawPeriod === null || rawPeriod === undefined ? NaN : parseInt(rawPeriod, 10);
    const periodDays = Number.isFinite(parsedPeriod) && parsedPeriod >= 0 ? parsedPeriod : 30;
    const weekendWork = document.getElementById('m-weekend-work')?.value === 'true';
    const inspEnabled = document.getElementById('m-inspect-enabled')?.checked || false;
    const inspDays = inspEnabled ? (parseInt(document.getElementById('m-inspect-period')?.value, 10) || 365) : null;
    const inspRaw = document.getElementById('m-inspect-baseline')?.value;
    const inspBase = (inspEnabled && inspRaw) ? String(inspRaw).trim().slice(0, 10) : null;
    const extEnabled = document.getElementById('m-extmaint-enabled')?.checked || false;
    const extDays = extEnabled ? (parseInt(document.getElementById('m-extmaint-period')?.value, 10) || 365) : null;
    const extRaw = document.getElementById('m-extmaint-baseline')?.value;
    const extBase = (extEnabled && extRaw) ? String(extRaw).trim().slice(0, 10) : null;
    const calibEnabled = document.getElementById('m-calib-enabled')?.checked || false;
    const calibDays = calibEnabled ? (parseInt(document.getElementById('m-calib-period')?.value, 10) || 365) : null;
    const calibRaw = document.getElementById('m-calib-baseline')?.value;
    const calibBase = (calibEnabled && calibRaw) ? String(calibRaw).trim().slice(0, 10) : null;

    // DOM'daki aktif input değerlerini doğrudan oku ve senkronize et
    const activeChecklist = (typeof tempChecklist !== 'undefined' && Array.isArray(tempChecklist))
      ? tempChecklist
      : (window.tempChecklist || []);
    const domInputs = document.querySelectorAll('#checklistWrap .qtext');
    let finalChecklist;
    if (domInputs && domInputs.length) {
      finalChecklist = Array.from(domInputs).map((inp, idx) => ({
        id: (activeChecklist[idx] && activeChecklist[idx].id) || inp.getAttribute('data-qid') || uid('q'),
        text: (inp.value || '').trim(),
      })).filter(q => q.text.length > 0);
    } else {
      finalChecklist = activeChecklist
        .filter(q => q && q.text && String(q.text).trim())
        .map(q => ({ id: q.id || uid('q'), text: String(q.text).trim() }));
    }
    if (typeof tempChecklist !== 'undefined') tempChecklist = finalChecklist;
    window.tempChecklist = finalChecklist;

    const payload = {
      name,
      periodDays,
      weekendWork,
      inspectionEnabled: inspEnabled,
      inspectionPeriodDays: inspDays,
      inspectionBaselineDate: inspBase,
      extMaintEnabled: extEnabled,
      extMaintPeriodDays: extDays,
      extMaintBaselineDate: extBase,
      calibrationEnabled: calibEnabled,
      calibrationPeriodDays: calibDays,
      calibrationBaselineDate: calibBase,
      checklist: finalChecklist,
    };

    try {
      let saved;
      if (id) {
        saved = await API.updateAssetGroup(id, payload);
      } else {
        saved = await API.createAssetGroup(payload);
      }
      if (saved && window.db && Array.isArray(window.db.assetGroups)) {
        const idx = window.db.assetGroups.findIndex(g => g && g.id === saved.id);
        const normalizedSaved = {
          ...saved,
          weekendWork: !!saved.weekendWork,
          checklist: Array.isArray(saved.checklist) ? saved.checklist : finalChecklist,
          inspectionBaselineDate: saved.inspectionBaselineDate ? String(saved.inspectionBaselineDate).slice(0, 10) : null,
          extMaintBaselineDate: saved.extMaintBaselineDate ? String(saved.extMaintBaselineDate).slice(0, 10) : null,
          calibrationBaselineDate: saved.calibrationBaselineDate ? String(saved.calibrationBaselineDate).slice(0, 10) : null,
        };
        if (idx >= 0) window.db.assetGroups[idx] = normalizedSaved;
        else window.db.assetGroups.push(normalizedSaved);
      }
      await reloadAssetGroups();
      if (typeof db !== 'undefined') db = window.db;
      closeModal();
      renderTab();
      window.toast.success(id ? 'Varlık grubu güncellendi.' : 'Yeni grup kaydedildi.');
    } catch (err) {
      window.toast.error('Grup kaydedilemedi: ' + err.message);
    }
  };
  window.saveAssetGroup = window.saveGroup;

  window.deleteGroup = function(id) {
    const asCount = ((window.db && window.db.assets) || []).filter(a => a.groupId === id).length;
    if (asCount > 0) {
      window.toast.error(`Bu gruba bağlı ${asCount} varlık var. Önce varlıkları başka bir gruba taşıyın veya silin.`);
      return;
    }
    confirmDelete('Bu varlık grubunu silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteAssetGroup(id);
        await reloadAssetGroups();
        renderTab();
        window.toast.success('Grup silindi.');
      } catch (err) {
        window.toast.error('Grup silinemedi: ' + err.message);
      }
    });
  };
  window.deleteAssetGroup = window.deleteGroup;

  // 6. Malzemeler & Stok (Materials & Stock) Entegrasyonu
  window.saveMaterial = async function(id) {
    const nameEl = document.getElementById('m-mname');
    if (!nameEl) return;
    const name = nameEl.value.trim();
    if (!name) { window.toast.error('Malzeme adı zorunludur.'); return; }

    const payload = {
      name,
      unit: (document.getElementById('m-munit')?.value || 'adet').trim(),
      qty: parseFloat(document.getElementById('m-mqty')?.value) || 0,
      minQty: parseFloat(document.getElementById('m-mmin')?.value) || 0,
      unitCost: parseFloat(document.getElementById('m-mcost')?.value) || 0,
      defaultSupplierId: document.getElementById('m-mdefsupplier')?.value || null,
    };

    try {
      if (id) {
        await API.updateMaterial(id, payload);
      } else {
        await API.createMaterial(payload);
      }
      await reloadMaterials();
      closeModal();
      renderTab();
      window.toast.success(id ? 'Malzeme güncellendi.' : 'Yeni malzeme kaydedildi.');
    } catch (err) {
      window.toast.error('Malzeme kaydedilemedi: ' + err.message);
    }
  };

  window.deleteMaterial = function(id) {
    confirmDelete('Bu malzemeyi silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteMaterial(id);
        await reloadMaterials();
        try { closeModal(); } catch (e) {}
        renderTab();
        window.toast.success('Malzeme silindi.');
      } catch (err) {
        if (err.message && err.message.includes('kullanıldığı için silinemez')) {
          confirmDelete('Bu malzemenin geçmiş satın alma, stok hareketi veya sarf kayıtları bulunmaktadır.\n\nYönetici yetkinizle bu malzemeyi ve bağlı tüm geçmiş kayıtlarını kalıcı olarak silmek istiyor musunuz?', async () => {
            try {
              await API.deleteMaterial(id, { cascade: true });
              await reloadMaterials();
              try { closeModal(); } catch (e) {}
              renderTab();
              window.toast.success('Malzeme ve ilişkili tüm kayıtlar silindi.');
            } catch (cascadeErr) {
              window.toast.error('Malzeme silinemedi: ' + cascadeErr.message);
            }
          });
          return;
        }
        window.toast.error('Malzeme silinemedi: ' + err.message);
      }
    });
  };

  window.saveStockAdjust = async function(materialId, type) {
    const qty = parseFloat(document.getElementById('m-adjqty')?.value);
    const reason = (document.getElementById('m-adjreason')?.value || '').trim();
    if (!qty || qty <= 0) { window.toast.error('Lütfen 0\'dan büyük bir miktar girin.'); return; }

    const movementType = (type === 'in' || type === 'Giriş') ? 'Giriş' : 'Çıkış';
    try {
      await API.adjustMaterialStock(materialId, movementType, qty, reason);
      await reloadMaterials();
      closeModal();
      renderTab();
      window.toast.success('Stok düzeltmesi uygulandı.');
    } catch (err) {
      window.toast.error('Stok düzeltmesi başarısız: ' + err.message);
    }
  };

  window.deleteStockMovement = function(id) {
    confirmDelete('Bu stok hareketini silmek istediğinize emin misiniz? (Stok miktarı otomatik geri alınacaktır)', async () => {
      try {
        await API.deleteStockMovement(id);
        await reloadMaterials();
        renderTab();
        window.toast.success('Stok hareketi silindi ve stok güncellendi.');
      } catch (err) {
        window.toast.error('Stok hareketi silinemedi: ' + err.message);
      }
    });
  };

  // 7. İhtiyaç Listesi (Needs List) Entegrasyonu
  window.saveNeed = async function() {
    const matId = document.getElementById('m-needmat')?.value || null;
    const nameInput = (document.getElementById('m-needname')?.value || '').trim();
    const finalName = matId ? (material(matId) ? material(matId).name : nameInput) : nameInput;
    const qty = parseFloat(document.getElementById('m-needqty')?.value) || 1;
    const estimatedPrice = parseFloat(document.getElementById('m-needprice')?.value) || 0;
    const supplierId = document.getElementById('m-needsupplier')?.value || null;
    const note = (document.getElementById('m-neednote')?.value || '').trim();

    if (!finalName) { window.toast.error('Malzeme seçmeli veya bir ad girmelisiniz.'); return; }

    const payload = {
      materialId: matId,
      name: finalName,
      qty,
      estimatedPrice,
      supplierId,
      note,
    };

    try {
      await API.createNeed(payload);
      await reloadNeeds();
      closeModal();
      renderTab();
      window.toast.success('İhtiyaç listesine eklendi.');
    } catch (err) {
      window.toast.error('İhtiyaç eklenemedi: ' + err.message);
    }
  };

  window.markNeedStatus = async function(id, newStatus) {
    try {
      await API.updateNeedStatus(id, newStatus);
      await reloadNeeds();
      renderTab();
      window.toast.success('İhtiyaç durumu güncellendi.');
    } catch (err) {
      window.toast.error('Durum güncellenemedi: ' + err.message);
    }
  };

  window.deleteNeed = function(id) {
    confirmDelete('Bu ihtiyaç kaydını silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteNeed(id);
        await reloadNeeds();
        renderTab();
        window.toast.success('İhtiyaç kaydı silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  // 8. Tedarikçiler (Suppliers) Entegrasyonu
  window.saveSupplier = async function(id) {
    const nameEl = document.getElementById('m-supname');
    if (!nameEl) return;
    const name = nameEl.value.trim();
    if (!name) { window.toast.error('Tedarikçi adı zorunludur.'); return; }

    const payload = {
      name,
      contactPerson: (document.getElementById('m-supcontact')?.value || '').trim() || null,
      phone: (document.getElementById('m-supphone')?.value || '').trim() || null,
      email: (document.getElementById('m-supemail')?.value || '').trim() || null,
      paymentTerms: (document.getElementById('m-supterms')?.value || '').trim() || null,
      address: (document.getElementById('m-supaddress')?.value || '').trim() || null,
      notes: (document.getElementById('m-supnotes')?.value || '').trim() || null,
    };

    try {
      if (id) {
        await API.updateSupplier(id, payload);
      } else {
        await API.createSupplier(payload);
      }
      await reloadSuppliers();
      closeModal();
      renderTab();
      window.toast.success(id ? 'Tedarikçi güncellendi.' : 'Yeni tedarikçi eklendi.');
    } catch (err) {
      window.toast.error('Tedarikçi kaydedilemedi: ' + err.message);
    }
  };

  window.deleteSupplier = function(id) {
    confirmDelete('Bu tedarikçiyi silmek istediğinize emin misiniz? Geçmiş satın alma kayıtları etkilenmez.', async () => {
      try {
        await API.deleteSupplier(id);
        await reloadSuppliers();
        try { closeModal(); } catch (e) {}
        renderTab();
        window.toast.success('Tedarikçi silindi.');
      } catch (err) {
        window.toast.error('Tedarikçi silinemedi: ' + err.message);
      }
    });
  };

  // 9. Satın Alma (Purchases) Entegrasyonu
  window.savePurchase = async function(needId, editId) {
    // Yeni kayıtta: aynı tedarikçi altında birden fazla malzeme satırı
    if (!editId && window.tempPurchaseLines) {
      const lines = window.tempPurchaseLines.filter(l => l.materialId && l.qty > 0);
      if (!lines.length) { window.toast.error('En az bir malzeme için geçerli miktar girin.'); return; }
      const sId = document.getElementById('m-psupplierid')?.value || null;
      const sText = (document.getElementById('m-psupplier')?.value || '').trim();
      const pId = document.getElementById('m-pproject')?.value || null;
      const nt = (document.getElementById('m-pnote')?.value || '').trim();
      let done = 0;
      try {
        for (const l of lines) {
          await API.createPurchase({
            materialId: l.materialId,
            qty: l.qty,
            unitPrice: l.unitPrice || 0,
            supplierId: sId,
            supplierText: sText,
            projectId: pId,
            note: nt,
            needId: done === 0 ? (needId || null) : null,
          });
          done++;
        }
        window.tempPurchaseLines = null;
        await reloadPurchases();
        await reloadNeeds();
        closeModal();
        renderTab();
        window.toast.success(done + ' kalem satın alma işlendi ve stok artırıldı.');
      } catch (err) {
        await reloadPurchases();
        await reloadNeeds();
        renderTab();
        window.toast.error('Satın alma kaydedilemedi (' + done + '/' + lines.length + ' kalem işlendi): ' + err.message);
      }
      return;
    }

    const materialId = document.getElementById('m-pmat')?.value;
    const qty = parseFloat(document.getElementById('m-pqty')?.value) || 0;
    const unitPrice = parseFloat(document.getElementById('m-pprice')?.value) || 0;
    if (qty <= 0) { window.toast.error('Lütfen geçerli bir miktar girin.'); return; }

    const supplierId = document.getElementById('m-psupplierid')?.value || null;
    const supplierText = (document.getElementById('m-psupplier')?.value || '').trim();
    const projectId = document.getElementById('m-pproject')?.value || null;
    const note = (document.getElementById('m-pnote')?.value || '').trim();

    const payload = {
      materialId,
      qty,
      unitPrice,
      supplierId,
      supplierText,
      projectId,
      note,
      needId: needId || null,
    };

    try {
      if (editId) {
        await API.updatePurchase(editId, payload);
      } else {
        await API.createPurchase(payload);
      }
      await reloadPurchases();
      await reloadNeeds();
      closeModal();
      renderTab();
      window.toast.success(editId ? 'Satın alma güncellendi.' : 'Satın alma işlendi ve stok artırıldı.');
    } catch (err) {
      window.toast.error('Satın alma kaydedilemedi: ' + err.message);
    }
  };

  window.deletePurchase = function(id) {
    confirmDelete('Bu satın alma kaydını silmek istediğinize emin misiniz? (Eklenen stok geri düşülecektir)', async () => {
      try {
        await API.deletePurchase(id);
        await reloadPurchases();
        await reloadNeeds();
        renderTab();
        window.toast.success('Satın alma kaydı silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  // 10. Bakım Kayıtları (Maintenance) Entegrasyonu
  function dataUrlToFile(dataUrl, filename) {
    if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
    try {
      const parts = dataUrl.split(',');
      const mimeMatch = parts[0].match(/:(.*?);/);
      const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
      const bstr = atob(parts[1] || '');
      let n = bstr.length;
      const u8arr = new Uint8Array(n);
      while (n--) u8arr[n] = bstr.charCodeAt(n);
      return new File([u8arr], filename || 'belge', { type: mime });
    } catch (e) {
      return null;
    }
  }

  window.saveMaintForm = async function(recordId) {
    const assetId = document.getElementById('m-maintasset')?.value;
    if (!assetId) { window.toast.error('Varlık seçilmelidir.'); return; }

    const type = document.getElementById('m-mainttype')?.value || 'Periyodik';
    const startDate = document.getElementById('m-startdate')?.value || todayStr();
    const endDate = document.getElementById('m-enddate')?.value || todayStr();
    const notes = (document.getElementById('m-maintnote')?.value || document.getElementById('m-maintnotes')?.value || '').trim();
    const extraCost = parseFloat(document.getElementById('m-maintextracost')?.value) || 0;

    const currentChecklist = (typeof tempChecklistResults !== 'undefined' && Array.isArray(tempChecklistResults))
      ? tempChecklistResults
      : (window.tempChecklistResults || []);

    const domSelects = document.querySelectorAll('#checklistResultsWrap .checklist-row select');
    if (domSelects.length && currentChecklist.length) {
      domSelects.forEach((sel, idx) => {
        if (currentChecklist[idx]) {
          currentChecklist[idx].result = sel.value;
        }
      });
    }

    const checklistResults = currentChecklist.map(q => ({
      questionId: q.questionId || q.id,
      text: q.text,
      result: q.result || 'Uygun',
    }));

    const currentUsedMats = (typeof tempUsedMaterials !== 'undefined' && Array.isArray(tempUsedMaterials))
      ? tempUsedMaterials
      : (window.tempUsedMaterials || []);

    const targetAsset = typeof asset === 'function' ? asset(assetId) : null;
    const dueDate = (!recordId && targetAsset && typeof nextDueDate === 'function') ? nextDueDate(targetAsset) : undefined;

    const payload = {
      assetId,
      dueDate,
      type,
      startDate,
      endDate,
      notes,
      extraCost,
      checklistResults,
      checklist: checklistResults,
      usedMaterials: currentUsedMats.filter(m => parseFloat(m.qty) > 0 && m.materialId),
      workOrderId: recordId ? undefined : (window.pendingWorkOrderId || undefined),
    };

    const toDeleteAtts = (typeof maintAttachmentsToDelete !== 'undefined' && Array.isArray(maintAttachmentsToDelete))
      ? [...maintAttachmentsToDelete]
      : [...(window.maintAttachmentsToDelete || [])];

    const currentAtts = (typeof tempMaintAttachments !== 'undefined' && Array.isArray(tempMaintAttachments))
      ? [...tempMaintAttachments]
      : [...(window.tempMaintAttachments || [])];

    // Bağlantı alanına yazılıp "+ Bağlantı Ekle" butonuna basılmamış bir link varsa otomatik ekle
    const pendingLinkUrl = (document.getElementById('maint-attach-link-url')?.value || '').trim();
    const pendingLinkName = (document.getElementById('maint-attach-link-name')?.value || '').trim();
    if (pendingLinkUrl) {
      currentAtts.push({
        id: uid('att'),
        name: pendingLinkName || pendingLinkUrl,
        kind: 'link',
        url: pendingLinkUrl,
        addedDate: todayStr(),
        isNew: true,
      });
    }

    try {
      let recId = recordId;
      let queuedResponse = null;
      if (recordId) {
        if (typeof API.updateMaintenanceRecord === 'function') {
          const updated = await API.updateMaintenanceRecord(recordId, payload);
          if (updated && updated.__queued) queuedResponse = updated;
        } else {
          const updated = await API.request(`/maintenance/${recordId}`, { method: 'PUT', body: payload });
          if (updated && updated.__queued) queuedResponse = updated;
        }
      } else {
        const created = await API.createMaintenanceRecord(payload);
        recId = created.id;
        if (created && created.__queued) queuedResponse = created;
      }

      // Bağlantı yoksa kayıt kuyruğa alındı: arayüzde iyimser (optimistic) olarak göster.
      if (queuedResponse) {
        const recs = window.db.maintenanceRecords || (window.db.maintenanceRecords = []);
        const localRec = {
          id: queuedResponse.id,
          trackingNo: null,
          assetId,
          type,
          startDate,
          endDate,
          notes,
          extraCost,
          checklistResults,
          checklist: checklistResults,
          usedMaterials: payload.usedMaterials || [],
          attachments: [],
          pendingSync: true,
        };
        if (recordId) {
          const idx = recs.findIndex(r => r && r.id === recordId);
          if (idx >= 0) recs[idx] = Object.assign({}, recs[idx], localRec, { id: recordId, pendingSync: true });
          else recs.unshift(localRec);
        } else {
          recs.unshift(localRec);
          const completedAsset = typeof asset === 'function' ? asset(assetId) : null;
          if (completedAsset && (!completedAsset.lastMaintenanceDate || String(endDate) > String(completedAsset.lastMaintenanceDate))) {
            completedAsset.lastMaintenanceDate = endDate;
          }
          const wo = (window.db.workOrders || []).find(w => w.id === window.pendingWorkOrderId);
          if (wo) {
            wo.status = 'Tamamlandı';
            wo.isOpen = false;
            wo.completedAt = new Date().toISOString();
            wo.completionPendingSync = true;
          }
          window.pendingWorkOrderId = null;
        }
        if (typeof db !== 'undefined') db = window.db;
        saveDbSnapshot();
        closeModal();
        if (typeof renderTab === 'function') renderTab();
        window.toast.info('Çevrimdışı: ' + (recordId ? 'bakım güncellemesi' : 'bakım kaydı') + ' kuyruğa alındı. Bağlantı gelince otomatik gönderilecek.');
        if (currentAtts.some(a => a && (a.isNew || (!a.storageKey && (a.file || a.dataUrl || (a.kind === 'link' && !isUuid(a.id))))))) {
          window.toast.error('Çevrimdışı olduğu için yeni ekler gönderilemedi. Bağlantı gelince bakım kaydını düzenleyip ekleri tekrar yükleyin.');
        }
        return;
      }

      // Silinecek ekler
      if (toDeleteAtts.length > 0) {
        for (const attId of toDeleteAtts) {
          try { await API.deleteMaintenanceAttachment(recId, attId); } catch (e) {}
        }
      }

      // Yeni ekler
      if (currentAtts.length > 0) {
        for (const a of currentAtts) {
          const needsUpload = a && (a.isNew || (!a.storageKey && (a.file || a.dataUrl || (a.kind === 'link' && !isUuid(a.id)))));
          if (needsUpload) {
            if (a.kind === 'link') {
              await API.uploadMaintenanceAttachment(recId, null, { name: a.name || a.url, kind: 'link', url: a.url });
            } else {
              let fileObj = a.file || dataUrlToFile(a.dataUrl, a.name);
              if (fileObj && fileObj.type && fileObj.type.startsWith('image/')) {
                fileObj = await compressImageFile(fileObj);
              }
              if (fileObj) {
                await API.uploadMaintenanceAttachment(recId, fileObj, { name: a.name, kind: a.kind });
              }
            }
          }
        }
      }

      const freshRec = await API.getMaintenanceRecord(recId).catch(() => null);
      await reloadMaintenance();
      if (!recordId && window.pendingWorkOrderId) {
        await reloadWorkOrders();
        window.pendingWorkOrderId = null;
      }
      if (freshRec && window.db && Array.isArray(window.db.maintenanceRecords)) {
        const idx = window.db.maintenanceRecords.findIndex(r => r && r.id === freshRec.id);
        if (idx >= 0) window.db.maintenanceRecords[idx] = freshRec;
        else window.db.maintenanceRecords.unshift(freshRec);
      }
      await reloadAssets();
      if (typeof db !== 'undefined') db = window.db;
      if (typeof recalcAssetLastMaintenance === 'function') {
        recalcAssetLastMaintenance(assetId);
      }
      closeModal();
      renderTab();
      window.toast.success(recordId ? 'Bakım kaydı güncellendi.' : 'Bakım başarıyla tamamlandı.');
    } catch (err) {
      window.toast.error('Bakım kaydedilemedi: ' + err.message);
    }
  };
  window.saveMaintenance = window.saveMaintForm;

  window.deleteMaintenance = function(id) {
    confirmDelete('Bu bakım kaydını silmek istediğinize emin misiniz? (Kullanılan malzemeler stoka iade edilir)', async () => {
      try {
        const targetRec = (window.db?.maintenanceRecords || []).find(r => r.id === id);
        const targetAssetId = targetRec ? targetRec.assetId : null;
        await API.deleteMaintenanceRecord(id);
        await reloadMaintenance();
        await reloadMaterials();
        await reloadAssets();
        if (targetAssetId && typeof recalcAssetLastMaintenance === 'function') {
          recalcAssetLastMaintenance(targetAssetId);
        }
        try { closeModal(); } catch (e) {}
        renderTab();
        window.toast.success('Bakım kaydı silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  // 10b. İş Emirleri (Work Orders) Entegrasyonu
  window.saveWorkOrder = async function(id) {
    const assetId = document.getElementById('m-woasset')?.value;
    if (!assetId) { window.toast.error('Varlık seçilmelidir.'); return; }
    const plannedDate = document.getElementById('m-woplanned')?.value || todayStr();
    const dueDate = document.getElementById('m-wodue')?.value || null;
    const type = document.getElementById('m-wotype')?.value || 'Periyodik';
    const priority = document.getElementById('m-wopriority')?.value || 'Orta';
    const assignedTo = document.getElementById('m-woassignee')?.value || null;
    const notes = (document.getElementById('m-wonotes')?.value || '').trim();

    try {
      if (id) {
        await API.updateWorkOrder(id, { assetId, plannedDate, dueDate, type, priority, assignedTo, notes });
      } else {
        await API.createWorkOrder({ assetId, plannedDate, dueDate, type, priority, assignedTo, notes });
      }
      await reloadWorkOrders();
      closeModal();
      renderTab();
      window.toast.success(id ? 'İş emri güncellendi.' : 'İş emri oluşturuldu.');
    } catch (err) {
      window.toast.error('İş emri kaydedilemedi: ' + err.message);
    }
  };

  window.startWorkOrder = async function(id) {
    try {
      await API.setWorkOrderStatus(id, 'Devam Ediyor');
      await reloadWorkOrders();
      renderTab();
      window.toast.success('İş emri başlatıldı.');
    } catch (err) {
      window.toast.error('İş emri başlatılamadı: ' + err.message);
    }
  };

  window.completeWorkOrder = function(id) {
    const wo = ((window.db && window.db.workOrders) || []).find(x => x.id === id);
    if (!wo) { window.toast.error('İş emri bulunamadı.'); return; }
    window.pendingWorkOrderId = id;
    if (typeof window.openMaintForm === 'function') {
      window.openMaintForm({ assetId: wo.assetId, workOrderId: id });
    }
  };

  window.openAssignWorkOrder = function(id) {
    const wo = ((window.db && window.db.workOrders) || []).find(x => x.id === id);
    if (!wo) return;
    const me = API.getCurrentUser() || window.currentUser || {};
    const canManageAll = typeof can === 'function' ? can('work_orders.manage_all') : me.role === 'Yönetici';
    const assignable = ((window.db && window.db.users) || []).filter(u => {
      if (typeof window.roleHasPermission === 'function') {
        return window.roleHasPermission(u.role, 'work_orders.manage') || window.roleHasPermission(u.role, 'work_orders.manage_all');
      }
      return u.role === 'Teknisyen' || u.role === 'Yönetici';
    });
    const options = (canManageAll ? assignable : assignable.filter(u => u.id === me.id))
      .map(u => `<option value="${u.id}" ${wo.assignedTo === u.id ? 'selected' : ''}>${esc(u.name)} (${esc(u.role)})</option>`)
      .join('');

    openModal(`<h3>İş Emri Ata — ${esc(wo.trackingNo || '')}</h3>
      <p class="muted" style="font-size:13px;">${esc(wo.assetName || '')}</p>
      <div class="field"><label class="f-label" for="m-woassignpick">Teknisyen</label>
        <select id="m-woassignpick">
          ${canManageAll ? '<option value="">— Atama yok —</option>' : ''}
          ${options}
        </select>
      </div>
      <div class="actions">
        <button class="ghost" onclick="closeModal()">Vazgeç</button>
        <button class="primary" onclick="confirmAssignWorkOrder('${id}')">Kaydet</button>
      </div>`);
  };

  window.confirmAssignWorkOrder = async function(id) {
    const assignedTo = document.getElementById('m-woassignpick')?.value || null;
    try {
      await API.assignWorkOrder(id, assignedTo);
      await reloadWorkOrders();
      closeModal();
      renderTab();
      window.toast.success(assignedTo ? 'İş emri atandı.' : 'Atama kaldırıldı.');
    } catch (err) {
      window.toast.error('Atama yapılamadı: ' + err.message);
    }
  };

  window.openPostponeWorkOrder = function(id) {
    const wo = ((window.db && window.db.workOrders) || []).find(x => x.id === id);
    if (!wo) return;
    const d = new Date();
    d.setDate(d.getDate() + 1);
    const tomorrow = d.toISOString().slice(0, 10);
    openModal(`<h3>İş Emrini Ertele — ${esc(wo.trackingNo || '')}</h3>
      <p class="muted" style="font-size:13px;">${esc(wo.assetName || '')} · Mevcut plan: ${fmtStr(wo.plannedDate)}</p>
      <div class="field"><label class="f-label" for="m-wonewdate">Yeni Planlanan Tarih</label>
        <input id="m-wonewdate" type="date" value="${wo.plannedDate ? String(wo.plannedDate).slice(0, 10) : tomorrow}">
      </div>
      <div class="field"><label class="f-label" for="m-woreason">Erteleme Nedeni</label>
        <textarea id="m-woreason" placeholder="Örn. yedek parça bekleniyor, üretim yoğunluğu..."></textarea>
      </div>
      <div class="actions">
        <button class="ghost" onclick="closeModal()">Vazgeç</button>
        <button class="primary" onclick="confirmPostponeWorkOrder('${id}')">Ertele</button>
      </div>`);
  };

  window.confirmPostponeWorkOrder = async function(id) {
    const newDate = document.getElementById('m-wonewdate')?.value;
    const reason = (document.getElementById('m-woreason')?.value || '').trim();
    if (!newDate) { window.toast.error('Yeni tarih seçilmelidir.'); return; }
    try {
      await API.postponeWorkOrder(id, newDate, reason);
      await reloadWorkOrders();
      closeModal();
      renderTab();
      window.toast.success('İş emri ertelendi.');
    } catch (err) {
      window.toast.error('İş emri ertelenemedi: ' + err.message);
    }
  };

  window.openCancelWorkOrder = function(id) {
    const wo = ((window.db && window.db.workOrders) || []).find(x => x.id === id);
    if (!wo) return;
    openModal(`<h3>İş Emrini İptal Et — ${esc(wo.trackingNo || '')}</h3>
      <p class="muted" style="font-size:13px;">${esc(wo.assetName || '')}</p>
      <div class="field"><label class="f-label" for="m-wocancelreason">İptal Nedeni</label>
        <textarea id="m-wocancelreason" placeholder="Örn. varlık devre dışı, mükerrer kayıt..."></textarea>
      </div>
      <div class="actions">
        <button class="ghost" onclick="closeModal()">Vazgeç</button>
        <button class="danger" onclick="confirmCancelWorkOrder('${id}')">İptal Et</button>
      </div>`);
  };

  window.confirmCancelWorkOrder = async function(id) {
    const note = (document.getElementById('m-wocancelreason')?.value || '').trim();
    try {
      await API.setWorkOrderStatus(id, 'İptal', { note });
      await reloadWorkOrders();
      closeModal();
      renderTab();
      window.toast.success('İş emri iptal edildi.');
    } catch (err) {
      window.toast.error('İş emri iptal edilemedi: ' + err.message);
    }
  };

  window.deleteWorkOrder = function(id) {
    confirmDelete('Bu iş emrini silmek istediğinize emin misiniz? Durum geçmişi de silinecek.', async () => {
      try {
        await API.deleteWorkOrder(id);
        await reloadWorkOrders();
        try { closeModal(); } catch (e) {}
        renderTab();
        window.toast.success('İş emri silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  window.openGenerateWorkOrders = function() {
    openModal(`<h3>Vadeden İş Emri Üret</h3>
      <p class="muted" style="font-size:13px; line-height:1.6;">
        Vadesi seçilen gün sayısı içinde dolan veya geçmiş varlıklar için otomatik iş emri oluşturulur.
        Zaten açık iş emri olan varlıklar atlanır.
      </p>
      <div class="field"><label class="f-label" for="m-wohorizon">Kaç günlük ufuk?</label>
        <select id="m-wohorizon">
          <option value="7">7 gün</option>
          <option value="14">14 gün</option>
          <option value="30">30 gün</option>
          <option value="0">Yalnızca vadesi geçmiş/bugün</option>
        </select>
      </div>
      <div class="actions">
        <button class="ghost" onclick="closeModal()">Vazgeç</button>
        <button class="primary" onclick="confirmGenerateWorkOrders()">Üret</button>
      </div>`);
  };

  window.confirmGenerateWorkOrders = async function() {
    const horizonDays = parseInt(document.getElementById('m-wohorizon')?.value || '7', 10);
    try {
      const result = await API.generateWorkOrders(horizonDays);
      await reloadWorkOrders();
      closeModal();
      renderTab();
      window.toast.success(
        `${result.created} iş emri oluşturuldu` + (result.skipped ? `, ${result.skipped} atlandı.` : '.')
      );
    } catch (err) {
      window.toast.error('İş emri üretilemedi: ' + err.message);
    }
  };

  // 11. Arızalar (Faults) Entegrasyonu
  window.saveFault = async function() {
    const title = (document.getElementById('m-ftitle')?.value || '').trim();
    const assetId = document.getElementById('m-fasset')?.value;
    if (!title || !assetId) { window.toast.error('Başlık ve varlık seçimi zorunludur.'); return; }

    const description = (document.getElementById('m-fdesc')?.value || '').trim();
    const priority = document.getElementById('m-fprio')?.value || 'Orta';
    const assignedUserId = document.getElementById('m-fassignee')?.value || document.getElementById('m-fassign')?.value || null;
    const reportedDate = document.getElementById('m-frepdate')?.value || todayStr();
    const projectId = document.getElementById('m-fproject')?.value || null;

    try {
      const created = await API.createFault({
        assetId,
        projectId,
        title,
        description,
        priority,
        assignedTo: assignedUserId,
        assignedUserId,
        reportedDate,
      });

      // Bağlantı yoksa kayıt kuyruğa alındı: arıza listesinde iyimser olarak göster.
      if (created && created.__queued) {
        const localFault = {
          id: created.id,
          trackingNo: null,
          assetId,
          projectId,
          title,
          description,
          reportedBy: (window.currentUser && window.currentUser.id) || currentUser.id,
          reportedByName: (window.currentUser && window.currentUser.name) || currentUser.name,
          reportedDate,
          priority,
          status: 'Açık',
          assignedTo: assignedUserId || null,
          resolvedDate: null,
          usedMaterials: [],
          notes: '',
          attachments: [],
          pendingSync: true,
        };
        const faults = window.db.faults || (window.db.faults = []);
        faults.unshift(localFault);
        const a = typeof asset === 'function' ? asset(assetId) : null;
        if (a && a.status === 'Aktif') a.status = 'Arızalı';
        saveDbSnapshot();
        closeModal();
        if (typeof renderTab === 'function') renderTab();
        window.toast.info('Çevrimdışı: arıza bildirimi kuyruğa alındı. Bağlantı gelince otomatik gönderilecek.');
        const qCerts = (typeof tempCertificates !== 'undefined' && Array.isArray(tempCertificates)) ? tempCertificates : (window.tempCertificates || []);
        if (qCerts.length > 0) {
          window.toast.error('Çevrimdışı olduğu için görseller gönderilemedi. Bağlantı gelince arıza kaydına ekleyebilirsiniz.');
        }
        return;
      }

      const currentCerts = (typeof tempCertificates !== 'undefined' && Array.isArray(tempCertificates))
        ? tempCertificates
        : (window.tempCertificates || []);

      // Varsa ekleri yükle
      if (currentCerts.length > 0) {
        for (const c of currentCerts) {
          if (c.kind === 'link') {
            await API.addFaultAttachment(created.id, { name: c.name, kind: 'link', url: c.url });
          } else {
            let fileObj = c.file || dataUrlToFile(c.dataUrl, c.name);
            if (fileObj && fileObj.type && fileObj.type.startsWith('image/')) {
              fileObj = await compressImageFile(fileObj);
            }
            if (fileObj) {
              await API.uploadFaultAttachment(created.id, fileObj, c.name);
            }
          }
        }
      }

      await reloadFaults();
      await reloadAssets();
      closeModal();
      renderTab();
      if (window.reloadFaultNotifications) await window.reloadFaultNotifications();
      window.toast.success('Arıza bildirimi oluşturuldu ve yönetici onayına gönderildi.');
    } catch (err) {
      window.toast.error('Arıza kaydedilemedi: ' + err.message);
    }
  };

  window.saveFaultDetail = async function(id) {
    const existingFault = (window.db?.faults || []).find(x => x.id === id);
    const rawTitle = (document.getElementById('m-ftitle')?.value || '').trim();
    const title = rawTitle || (existingFault ? existingFault.title : '');
    const newStatus = document.getElementById('m-fstatus')?.value || 'Açık';
    const description = (document.getElementById('m-fdesc')?.value || '').trim();
    const techSolution = (document.getElementById('m-ftechsolution')?.value || document.getElementById('m-fnote')?.value || '').trim();
    const priority = document.getElementById('m-fprio')?.value || 'Orta';
    const assignedUserId = document.getElementById('m-fassignee')?.value || document.getElementById('m-fassign')?.value || null;
    const reportedDate = document.getElementById('m-frepdate')?.value || (existingFault ? existingFault.reportedDate : todayStr());
    const resolvedDate = newStatus === 'Tamamlandı' ? (document.getElementById('m-fresolveddate')?.value || document.getElementById('m-fresolved')?.value || todayStr()) : null;
    const externalServiceCost = parseFloat(document.getElementById('m-fextcost')?.value) || 0;
    const projectEl = document.getElementById('m-fproject');
    const projectPayload = projectEl ? { projectId: projectEl.value || null } : {};

    const currentUsedMats = (typeof tempUsedMaterials !== 'undefined' && Array.isArray(tempUsedMaterials))
      ? tempUsedMaterials
      : (window.tempUsedMaterials || []);

    const usedMaterials = currentUsedMats.filter(m => parseFloat(m.qty) > 0 && m.materialId).map(u => ({
      materialId: u.materialId,
      qty: parseFloat(u.qty) || 0,
    }));

    try {
      const updatedFault = await API.updateFault(id, {
        title,
        reportedDate,
        status: newStatus,
        description,
        techSolution,
        notes: techSolution,
        priority,
        assignedUserId,
        assignedTo: assignedUserId,
        resolvedDate,
        externalServiceCost,
        usedMaterials,
        ...projectPayload,
      });

      if (updatedFault && updatedFault.__queued) {
        const fault = (window.db.faults || []).find(x => x && x.id === id);
        if (fault) {
          Object.assign(fault, {
            title,
            reportedDate,
            status: newStatus,
            description,
            techSolution,
            notes: techSolution,
            priority,
            assignedTo: assignedUserId || null,
            resolvedDate,
            externalServiceCost,
            ...projectPayload,
            pendingSync: true,
          });
          const targetAssetId = fault.assetId;
          const targetAsset = targetAssetId && typeof asset === 'function' ? asset(targetAssetId) : null;
          if (targetAsset) {
            if (newStatus === 'Tamamlandı') {
              const otherOpen = (window.db.faults || []).some(f => f.id !== id && f.assetId === targetAssetId && f.status !== 'Tamamlandı');
              if (!otherOpen) targetAsset.status = 'Aktif';
            } else {
              targetAsset.status = 'Arızalı';
            }
          }
        }
        saveDbSnapshot();
        closeModal();
        if (typeof renderTab === 'function') renderTab();
        window.toast.info('Çevrimdışı: arıza güncellemesi kuyruğa alındı. Bağlantı gelince otomatik gönderilecek.');
        const qCerts = (typeof tempCertificates !== 'undefined' && Array.isArray(tempCertificates)) ? tempCertificates : (window.tempCertificates || []);
        if (qCerts.some(c => c && c.isNew)) {
          window.toast.error('Çevrimdışı olduğu için yeni ekler gönderilemedi. Bağlantı gelince arıza kaydına tekrar ekleyin.');
        }
        return;
      }

      const toDeleteCerts = (typeof certsToDelete !== 'undefined' && Array.isArray(certsToDelete))
        ? certsToDelete
        : (window.certsToDelete || []);

      // Sertifika/Ek silme
      if (toDeleteCerts.length > 0) {
        for (const certId of toDeleteCerts) {
          try { await API.deleteFaultAttachment(id, certId); } catch (e) {}
        }
      }

      const currentCerts = (typeof tempCertificates !== 'undefined' && Array.isArray(tempCertificates))
        ? tempCertificates
        : (window.tempCertificates || []);

      // Yeni ekleri yükle
      if (currentCerts.length > 0) {
        for (const c of currentCerts) {
          if (c.isNew) {
            if (c.kind === 'link') {
              await API.addFaultAttachment(id, { name: c.name, kind: 'link', url: c.url });
            } else {
              let fileObj = c.file || dataUrlToFile(c.dataUrl, c.name);
              if (fileObj && fileObj.type && fileObj.type.startsWith('image/')) {
                fileObj = await compressImageFile(fileObj);
              }
              if (fileObj) {
                await API.uploadFaultAttachment(id, fileObj, c.name);
              }
            }
          }
        }
      }

      await reloadFaults();
      await reloadAssets();
      closeModal();
      renderTab();
      window.toast.success('Arıza detayları güncellendi.');
    } catch (err) {
      window.toast.error('Arıza güncellenemedi: ' + err.message);
    }
  };

  window.deleteFault = function(id) {
    confirmDelete('Bu arıza kaydını silmek istediğinize emin misiniz? (Kullanılan malzemeler stoka iade edilir)', async () => {
      try {
        await API.deleteFault(id);
        await reloadFaults();
        await reloadMaterials();
        await reloadAssets();
        try { closeModal(); } catch (e) {}
        renderTab();
        window.toast.success('Arıza kaydı silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  // 12. Muayene (Inspections) Entegrasyonu
  window.saveInspectionForm = async function(recordId) {
    const groupId = document.getElementById('m-inspgroup')?.value;
    const assetIds = [...(window.tempInspectionAssetIds || [])];
    if (!assetIds.length) { window.toast.error('En az bir varlık seçmelisiniz.'); return; }

    const contractor = (document.getElementById('m-inspcontractor')?.value || '').trim();
    const startDate = document.getElementById('m-inspstart')?.value || todayStr();
    const endDate = document.getElementById('m-inspend')?.value || todayStr();
    const notes = (document.getElementById('m-inspnote')?.value || '').trim();
    const serviceCost = parseFloat(document.getElementById('m-inspcost')?.value) || 0;

    const payload = {
      groupId,
      contractor,
      startDate,
      endDate,
      notes,
      serviceCost,
      assetIds,
    };

    try {
      let recId = recordId;
      if (recordId) {
        await API.updateInspection(recordId, payload);
      } else {
        const created = await API.createInspection(payload);
        recId = created.id;
      }

      // Silinecek belgeler
      if (window.certsToDelete && window.certsToDelete.length > 0) {
        for (const certId of window.certsToDelete) {
          try { await API.deleteInspectionCertificate(recId, certId); } catch (e) {}
        }
      }

      // Yeni belgeler
      if (window.tempCertificates && window.tempCertificates.length > 0) {
        for (const c of window.tempCertificates) {
          if (c.isNew) {
            if (c.kind === 'link') {
              await API.addInspectionCertificate(recId, { name: c.name, kind: 'link', url: c.url });
            } else if (c.file) {
              await API.uploadInspectionCertificate(recId, c.file, c.name);
            }
          }
        }
      }

      await reloadInspections();
      await reloadAssets();
      closeModal();
      renderTab();
      window.toast.success(recordId ? 'Muayene güncellendi.' : 'Muayene kaydı oluşturuldu.');
    } catch (err) {
      window.toast.error('Muayene kaydedilemedi: ' + err.message);
    }
  };

  window.deleteInspection = function(id) {
    confirmDelete('Bu muayene kaydını silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteInspection(id);
        await reloadInspections();
        await reloadAssets();
        try { closeModal(); } catch (e) {}
        renderTab();
        window.toast.success('Muayene kaydı silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  // 13. Dış Bakım (External Maintenance) Entegrasyonu
  window.saveExtMaintForm = async function(recordId) {
    const groupId = document.getElementById('m-extgroup')?.value;
    const assetIds = [...(window.tempExtMaintAssetIds || [])];
    if (!assetIds.length) { window.toast.error('En az bir varlık seçmelisiniz.'); return; }

    const contractor = (document.getElementById('m-extcontractor')?.value || '').trim();
    const startDate = document.getElementById('m-extstart')?.value || todayStr();
    const endDate = document.getElementById('m-extend')?.value || todayStr();
    const notes = (document.getElementById('m-extnote')?.value || '').trim();
    const serviceCost = parseFloat(document.getElementById('m-extcost')?.value) || 0;

    const payload = {
      groupId,
      contractor,
      startDate,
      endDate,
      notes,
      serviceCost,
      assetIds,
    };

    try {
      let recId = recordId;
      if (recordId) {
        await API.updateExtMaintenance(recordId, payload);
      } else {
        const created = await API.createExtMaintenance(payload);
        recId = created.id;
      }

      // Silinecek belgeler
      if (window.certsToDelete && window.certsToDelete.length > 0) {
        for (const certId of window.certsToDelete) {
          try { await API.deleteExtMaintCertificate(recId, certId); } catch (e) {}
        }
      }

      // Yeni belgeler
      if (window.tempCertificates && window.tempCertificates.length > 0) {
        for (const c of window.tempCertificates) {
          if (c.isNew) {
            if (c.kind === 'link') {
              await API.addExtMaintCertificate(recId, { name: c.name, kind: 'link', url: c.url });
            } else if (c.file) {
              await API.uploadExtMaintCertificate(recId, c.file, c.name);
            }
          }
        }
      }

      await reloadExtMaintenance();
      await reloadAssets();
      closeModal();
      renderTab();
      window.toast.success(recordId ? 'Dış bakım güncellendi.' : 'Dış bakım kaydı oluşturuldu.');
    } catch (err) {
      window.toast.error('Dış bakım kaydedilemedi: ' + err.message);
    }
  };

  window.deleteExtMaint = function(id) {
    confirmDelete('Bu dış bakım kaydını silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteExtMaintenance(id);
        await reloadExtMaintenance();
        await reloadAssets();
        try { closeModal(); } catch (e) {}
        renderTab();
        window.toast.success('Dış bakım kaydı silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  // 14. Kalibrasyon (Calibrations) Entegrasyonu
  window.saveCalibrationForm = async function(recordId) {
    const groupId = document.getElementById('m-calibgroup')?.value;
    const assetIds = [...(window.tempCalibrationAssetIds || [])];
    if (!assetIds.length) { window.toast.error('En az bir varlık seçmelisiniz.'); return; }

    const contractor = (document.getElementById('m-calibcontractor')?.value || '').trim();
    const startDate = document.getElementById('m-calibstart')?.value || todayStr();
    const endDate = document.getElementById('m-calibend')?.value || todayStr();
    const notes = (document.getElementById('m-calibnote')?.value || '').trim();
    const serviceCost = parseFloat(document.getElementById('m-calibcost')?.value) || 0;

    const payload = {
      groupId,
      contractor,
      startDate,
      endDate,
      notes,
      serviceCost,
      assetIds,
    };

    try {
      let recId = recordId;
      if (recordId) {
        await API.updateCalibration(recordId, payload);
      } else {
        const created = await API.createCalibration(payload);
        recId = created.id;
      }

      // Silinecek belgeler
      if (window.calibCertsToDelete && window.calibCertsToDelete.length > 0) {
        for (const certId of window.calibCertsToDelete) {
          try { await API.deleteCalibrationCertificate(recId, certId); } catch (e) {}
        }
      }

      // Yeni belgeler
      if (window.tempCalibrationCertificates && window.tempCalibrationCertificates.length > 0) {
        for (const c of window.tempCalibrationCertificates) {
          if (c.isNew) {
            if (c.kind === 'link') {
              await API.uploadCalibrationCertificate(recId, null, c.name, 'link', c.url);
            } else if (c.file) {
              await API.uploadCalibrationCertificate(recId, c.file, c.name, c.kind);
            }
          }
        }
      }

      await reloadCalibrations();
      await reloadAssets();
      closeModal();
      renderTab();
      window.toast.success(recordId ? 'Kalibrasyon güncellendi.' : 'Kalibrasyon kaydı oluşturuldu.');
    } catch (err) {
      window.toast.error('Kalibrasyon kaydedilemedi: ' + err.message);
    }
  };

  window.deleteCalibration = function(id) {
    confirmDelete('Bu kalibrasyon kaydını silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteCalibration(id);
        await reloadCalibrations();
        await reloadAssets();
        try { closeModal(); } catch (e) {}
        renderTab();
        window.toast.success('Kalibrasyon kaydı silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  // 15. Projeler (Projects) Entegrasyonu
  window.saveProjectForm = async function(id) {
    const nameEl = document.getElementById('m-projname');
    if (!nameEl) return;
    const name = nameEl.value.trim();
    if (!name) { window.toast.error('Proje adı zorunludur.'); return; }

    const description = (document.getElementById('m-projdesc')?.value || '').trim();
    const ownerUserId = document.getElementById('m-projowner')?.value || null;
    const priority = document.getElementById('m-projprio')?.value || 'Orta';
    const status = document.getElementById('m-projstatus')?.value || 'Planlama';
    const startDate = document.getElementById('m-projstart')?.value || null;
    const targetEndDate = document.getElementById('m-projend')?.value || null;
    const actualEndDate = status === 'Tamamlandı' ? (document.getElementById('m-projactual')?.value || todayStr()) : null;
    const budget = parseFloat(document.getElementById('m-projbudget')?.value) || 0;

    const payload = {
      name,
      description,
      ownerUserId,
      priority,
      status,
      startDate,
      targetEndDate,
      actualEndDate,
      budget,
    };

    try {
      if (id) {
        await API.updateProject(id, payload);
      } else {
        await API.createProject(payload);
      }
      await reloadProjects();
      closeModal();
      renderTab();
      window.toast.success(id ? 'Proje güncellendi.' : 'Yeni proje oluşturuldu.');
    } catch (err) {
      window.toast.error('Proje kaydedilemedi: ' + err.message);
    }
  };
  window.saveProject = window.saveProjectForm;

  window.deleteProject = function(id) {
    confirmDelete('Bu projeyi silmek istediğinize emin misiniz? (Satın alma kayıtları silinmez, bağlantısı kaldırılır)', async () => {
      try {
        await API.deleteProject(id);
        await reloadProjects();
        if (typeof currentProjectId !== 'undefined') currentProjectId = null;
        window.currentProjectId = null;
        renderTab();
        window.toast.success('Proje silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  window.openProjectDetail = async function(id) {
    if (typeof currentProjectId !== 'undefined') currentProjectId = id;
    window.currentProjectId = id;
    if (typeof projectDetailTab !== 'undefined') projectDetailTab = 'genel';
    window.projectDetailTab = 'genel';
    if (typeof renderTab === 'function') renderTab();
    try {
      const detail = await API.getProject(id);
      if (detail && window.db && window.db.projects) {
        const idx = window.db.projects.findIndex(x => x.id === id);
        if (idx !== -1) window.db.projects[idx] = detail;
        else window.db.projects.push(detail);
        const active = (typeof currentProjectId !== 'undefined' ? currentProjectId : null) || window.currentProjectId;
        if (active === id && typeof renderTab === 'function') {
          renderTab();
        }
      }
    } catch (e) {
      console.error('openProjectDetail load error:', e);
      if (window.toast) window.toast.error('Proje detayları yüklenemedi: ' + e.message);
    }
  };

  window.saveTaskForm = async function(projectId, taskId) {
    const title = (document.getElementById('m-taskname')?.value || '').trim();
    if (!title) { window.toast.error('Görev başlığı zorunludur.'); return; }

    const assignType = document.getElementById('m-tasktype')?.value || 'İç';
    const assignee = (document.getElementById('m-taskassignee')?.value || '').trim();
    const status = document.getElementById('m-taskstatus')?.value || 'Beklemede';
    const cost = parseFloat(document.getElementById('m-taskcost')?.value) || 0;
    const startDate = document.getElementById('m-taskstart')?.value || null;
    const dueDate = document.getElementById('m-taskdue')?.value || null;

    const payload = {
      title,
      assignType,
      assignee,
      status,
      cost,
      startDate,
      dueDate,
    };

    try {
      if (taskId) {
        await API.updateProjectTask(projectId, taskId, payload);
      } else {
        await API.createProjectTask(projectId, payload);
      }
      await reloadProjects(projectId);
      closeModal();
      renderTab();
      window.toast.success(taskId ? 'Görev güncellendi.' : 'Görev eklendi.');
    } catch (err) {
      window.toast.error('Görev kaydedilemedi: ' + err.message);
    }
  };

  window.updateTaskStatus = async function(projectId, taskId, status) {
    try {
      await API.updateProjectTask(projectId, taskId, { status });
      await reloadProjects(projectId);
      renderTab();
      window.toast.success('Görev durumu güncellendi.');
    } catch (err) {
      window.toast.error('Durum güncellenemedi: ' + err.message);
    }
  };

  window.deleteTask = function(projectId, taskId) {
    confirmDelete('Bu görevi silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteProjectTask(projectId, taskId);
        await reloadProjects(projectId);
        renderTab();
        window.toast.success('Görev silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  window.saveQuoteForm = async function(projectId, quoteId) {
    const amount = parseFloat(document.getElementById('m-quoteamount')?.value) || 0;
    const supplierId = document.getElementById('m-quotesupplierid')?.value || null;
    const supplierName = (document.getElementById('m-quotesupname')?.value || '').trim();
    const date = document.getElementById('m-quotedate')?.value || todayStr();
    const validUntil = document.getElementById('m-quotevalid')?.value || null;
    const status = document.getElementById('m-quotestatus')?.value || 'Beklemede';
    const note = (document.getElementById('m-quotenote')?.value || '').trim();
    const fileInput = document.getElementById('m-quotefile');
    const file = fileInput && fileInput.files ? fileInput.files[0] : null;

    try {
      if (quoteId) {
        await API.updateProjectQuote(projectId, quoteId, { amount, supplierId, supplierName, date, validUntil, status, note }, file);
      } else {
        await API.createProjectQuote(projectId, { amount, supplierId, supplierName, date, validUntil, status, note }, file);
      }
      await reloadProjects(projectId);
      closeModal();
      renderTab();
      window.toast.success(quoteId ? 'Teklif güncellendi.' : 'Teklif eklendi.');
    } catch (err) {
      window.toast.error('Teklif kaydedilemedi: ' + err.message);
    }
  };

  window.deleteQuote = function(projectId, quoteId) {
    confirmDelete('Bu teklifi silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteProjectQuote(projectId, quoteId);
        await reloadProjects(projectId);
        renderTab();
        window.toast.success('Teklif silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  window.updateProjectBudget = async function(projectId) {
    const amount = parseFloat(document.getElementById('m-budgetamount')?.value) || 0;
    const date = document.getElementById('m-budgetdate')?.value || todayStr();
    const note = (document.getElementById('m-budgetnote')?.value || '').trim();

    try {
      await API.addProjectBudget(projectId, { amount, date, note });
      await reloadProjects(projectId);
      renderTab();
      window.toast.success('Bütçe güncellendi.');
    } catch (err) {
      window.toast.error('Bütçe güncellenemedi: ' + err.message);
    }
  };

  window.addProgressLog = async function(projectId) {
    const note = (document.getElementById('m-proglognote')?.value || document.getElementById('m-lognote')?.value || '').trim();
    if (!note) { window.toast.error('İlerleme notu zorunludur.'); return; }

    const date = document.getElementById('m-proglogdate')?.value || document.getElementById('m-logdate')?.value || todayStr();

    try {
      await API.addProjectProgressLog(projectId, { date, note });
      await reloadProjects(projectId);
      renderTab();
      window.toast.success('İlerleme notu eklendi.');
    } catch (err) {
      window.toast.error('Not eklenemedi: ' + err.message);
    }
  };
  window.saveProgressLog = window.addProgressLog;

  window.editProgressLog = function(projectId, logId) {
    window.progLogEditId = logId;
    renderTab();
  };
  window.cancelEditProgressLog = function() {
    window.progLogEditId = null;
    renderTab();
  };
  window.saveEditedProgressLog = async function(projectId, logId) {
    const note = (document.getElementById('m-proglogedit-note')?.value || '').trim();
    if (!note) { window.toast.error('İlerleme notu zorunludur.'); return; }
    const date = document.getElementById('m-proglogedit-date')?.value || null;
    try {
      await API.updateProjectProgressLog(projectId, logId, { date, note });
      window.progLogEditId = null;
      await reloadProjects(projectId);
      renderTab();
      window.toast.success('İlerleme notu güncellendi.');
    } catch (err) {
      window.toast.error('Not güncellenemedi: ' + err.message);
    }
  };

  window.deleteProgressLog = function(projectId, logId) {
    confirmDelete('Bu ilerleme notunu silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteProjectProgressLog(projectId, logId);
        await reloadProjects(projectId);
        renderTab();
        window.toast.success('İlerleme notu silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  // 15. Kullanıcılar (Users) Entegrasyonu
  window.saveUser = async function(id) {
    const nameEl = document.getElementById('m-uname');
    if (!nameEl) return;
    const name = nameEl.value.trim();
    if (!name) { window.toast.error('Kullanıcı adı zorunludur.'); return; }

    const role_ = document.getElementById('m-urole')?.value || 'Teknisyen';
    const pw = document.getElementById('m-upw')?.value || '';
    const emailEl = document.getElementById('m-uemail');
    const phoneEl = document.getElementById('m-uphone');
    const email = emailEl ? emailEl.value.trim() : undefined;
    const phone = phoneEl ? phoneEl.value.trim() : undefined;

    if (!id && !pw) {
      window.toast.error('Yeni kullanıcı için şifre zorunludur.');
      return;
    }

    try {
      if (id) {
        await API.updateUser(id, {
          name,
          role: role_,
          password: pw || undefined,
          ...(email !== undefined ? { email } : {}),
          ...(phone !== undefined ? { phone } : {}),
        });
      } else {
        await API.createUser({ name, role: role_, password: pw, email: email || '', phone: phone || '' });
      }
      await reloadUsers();
      closeModal();
      renderApp();
      window.toast.success(id ? 'Kullanıcı güncellendi.' : 'Yeni kullanıcı oluşturuldu.');
    } catch (err) {
      window.toast.error('Kullanıcı kaydedilemedi: ' + err.message);
    }
  };

  window.deleteUser = function(id) {
    confirmDelete('Bu kullanıcıyı silmek istediğinize emin misiniz?', async () => {
      try {
        await API.deleteUser(id);
        await reloadUsers();
        renderTab();
        window.toast.success('Kullanıcı silindi.');
      } catch (err) {
        window.toast.error('Silme başarısız: ' + err.message);
      }
    });
  };

  // 16. Ayarlar & Yazdırma Şablonu Entegrasyonu
  window.saveSettings = async function() {
    if (typeof can === 'function' && !can('manageTemplates')) {
      window.toast.error('Bu işlem için Yönetici yetkisine sahip olmalısınız.');
      return;
    }

    const t = typeof migratePrintTemplate === 'function'
      ? migratePrintTemplate(window.db && window.db.printTemplate)
      : (window.db && window.db.printTemplate ? window.db.printTemplate : {});

    const compEl = document.getElementById('s-company');
    if (compEl) t.companyName = compEl.value.trim();
    const footEl = document.getElementById('s-footer');
    if (footEl) t.footerNote = footEl.value.trim();
    const pageEl = document.getElementById('s-pagesize');
    if (pageEl) t.pageSize = pageEl.value;
    const orientEl = document.getElementById('s-orient');
    if (orientEl) t.orientation = orientEl.value;

    if (window.designerFormTab && t[window.designerFormTab]) {
      const titleEl = document.getElementById('s-formtitle');
      if (titleEl) t[window.designerFormTab].formTitle = titleEl.value.trim();
      const noEl = document.getElementById('s-formno');
      if (noEl) t[window.designerFormTab].formNo = noEl.value.trim();
      const revNoEl = document.getElementById('s-revno');
      if (revNoEl) t[window.designerFormTab].revisionNo = revNoEl.value.trim();
      const revDateEl = document.getElementById('s-revdate');
      if (revDateEl) t[window.designerFormTab].revisionDate = revDateEl.value.trim();
    }

    const payload = {
      companyName: t.companyName,
      footerNote: t.footerNote,
      pageSize: t.pageSize,
      orientation: t.orientation,
      maint: t.maint,
      fault: t.fault,
    };

    try {
      const updated = await API.updateSettings(payload);
      if (window.db) {
        window.db.printTemplate = typeof migratePrintTemplate === 'function' ? migratePrintTemplate(updated) : (updated || payload);
      }
      window.toast.success('Form şablonu ve ayarlar başarıyla kaydedildi.');
    } catch (err) {
      window.toast.error('Ayarlar kaydedilemedi: ' + err.message);
    }
  };

  // 16b. Logo Yükleme & Kaldırma Entegrasyonu (Yalnızca Yönetici)
  window.uploadLogo = async function(inputEl) {
    if (typeof can === 'function' && !can('manageTemplates')) {
      window.toast.error('Bu işlem için Yönetici yetkisine sahip olmalısınız.');
      return;
    }
    const file = inputEl && inputEl.files && inputEl.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      window.toast.error("Logo 2 MB'ı geçmemelidir.");
      inputEl.value = '';
      return;
    }
    try {
      const res = await API.uploadLogo(file);
      if (window.db && window.db.printTemplate) {
        window.db.printTemplate.logoStorageKey = res.logoStorageKey || null;
        window.db.printTemplate.logoKey = null;
        window.db.printTemplate.hasLogo = !!res.hasLogo;
        window.db.printTemplate.logoMime = res.logoMime || null;
        window.db.printTemplate.logoUpdatedAt = res.logoUpdatedAt || null;
      }
      if (typeof fetchLogoDataUrl === 'function') {
        window.currentDesignerLogoUrl = await fetchLogoDataUrl();
      }
      window.toast.success('Logo başarıyla yüklendi.');
      if (typeof loadLogoPreview === 'function') loadLogoPreview();
      if (typeof renderLivePreview === 'function' && typeof designerFormTab !== 'undefined') renderLivePreview(designerFormTab);
    } catch (err) {
      window.toast.error('Logo yüklenemedi: ' + err.message);
    }
  };

  window.removeLogo = async function() {
    if (typeof can === 'function' && !can('manageTemplates')) {
      window.toast.error('Bu işlem için Yönetici yetkisine sahip olmalısınız.');
      return;
    }
    try {
      const res = await API.deleteLogo();
      if (window.db && window.db.printTemplate) {
        window.db.printTemplate.logoStorageKey = res.logoStorageKey || null;
        window.db.printTemplate.logoKey = null;
        window.db.printTemplate.hasLogo = !!res.hasLogo;
        window.db.printTemplate.logoMime = res.logoMime || null;
        window.db.printTemplate.logoUpdatedAt = res.logoUpdatedAt || null;
      }
      window.currentDesignerLogoUrl = '';
      window.toast.success('Logo kaldırıldı.');
      if (typeof loadLogoPreview === 'function') loadLogoPreview();
      if (typeof renderLivePreview === 'function' && typeof designerFormTab !== 'undefined') renderLivePreview(designerFormTab);
    } catch (err) {
      window.toast.error('Logo kaldırılamadı: ' + err.message);
    }
  };

  // 17. Dosya ve Sertifika Görüntüleme Köprüsü (Güvenli Token ve noopener Korumalı)
  function uploadsUrl(storageKey) {
    const token = API.getToken();
    const query = token ? `?token=${encodeURIComponent(token)}` : '';
    return `${API.UPLOADS_BASE}/${encodeURIComponent(storageKey)}${query}`;
  }

  window.viewCertificate = async function(storageKey) {
    if (!storageKey) {
      window.toast.error('Görüntülenecek dosya anahtarı bulunamadı.');
      return;
    }

    const openFile = (url) => {
      // noopener kullanıldığında window.open dönüş değeri her zaman null'dır;
      // bu yüzden açma başarısını dönüş değerinden belirlemeye çalışmayız.
      try {
        window.open(url, '_blank', 'noopener,noreferrer');
      } catch (err) {
        window.toast.error('Dosya açılamadı: ' + err.message);
      }
    };

    let fileUrl = uploadsUrl(storageKey);
    try {
      let res = await fetch(fileUrl, { method: 'HEAD', credentials: 'include', cache: 'no-store' });
      if (res.status === 401) {
        const refreshed = await API.refreshTokens();
        if (refreshed) {
          fileUrl = uploadsUrl(storageKey);
          res = await fetch(fileUrl, { method: 'HEAD', credentials: 'include', cache: 'no-store' });
        }
      }
      if (res.ok) {
        openFile(fileUrl);
        return;
      }
      if (res.status !== 404) {
        window.toast.error(`Dosya açılamadı (HTTP ${res.status}).`);
        return;
      }
    } catch (err) {
      // Ağ hatasında doğrudan açmayı dene; tarayıcı kendi hatasını gösterir.
      openFile(fileUrl);
      return;
    }

    // 404: Ham JSON sayfası yerine anlamlı mesaj ve yönetici için yeniden yükleme seçeneği.
    const currentUser = API.getCurrentUser() || {};
    const isAdmin = typeof can === 'function'
      ? can('backups.manage')
      : String(currentUser.role || currentUser.roleName || '') === 'Yönetici';
    if (!isAdmin || typeof API.restoreAttachmentFile !== 'function') {
      window.toast.error('Dosya sunucuda bulunamadı. Lütfen ilgili kaydı düzenleyip belgeyi yeniden yükleyin.');
      return;
    }
    showMissingFilePrompt(storageKey, openFile);
  };

  function pathExt(filename) {
    const match = /\.([A-Za-z0-9]+)$/.exec(String(filename || ''));
    return match ? match[1].toLowerCase() : '';
  }

  // Dosya seçici yalnızca kullanıcı düğmeye tıkladığında açılır; tarayıcı kullanıcı etkileşimi ister.
  function showMissingFilePrompt(storageKey, openFile) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;right:24px;bottom:24px;z-index:10000;max-width:380px;padding:18px 20px;' +
      'background:#fff;border:1px solid #e5e7eb;border-left:4px solid #dc2626;border-radius:12px;' +
      'box-shadow:0 12px 32px rgba(0,0,0,.16);font-family:inherit;color:#1f2937;';
    host.innerHTML = `<div style="font-weight:700;margin-bottom:8px;">Belge sunucuda bulunamadı</div>
      <div style="font-size:13px;line-height:1.5;color:#4b5563;margin-bottom:14px;">
        Bu ek dosya diskte mevcut değil. Aynı belgeyi elinizde varsa yeniden yükleyebilirsiniz.
      </div>
      <div style="display:flex;gap:8px;">
        <button class="primary small" data-action="restore">Yeniden Yükle</button>
        <button class="ghost small" data-action="close">Kapat</button>
      </div>`;
    document.body.appendChild(host);

    host.querySelector('[data-action="close"]').onclick = () => host.remove();
    host.querySelector('[data-action="restore"]').onclick = () => {
      host.remove();
      const input = document.createElement('input');
      input.type = 'file';
      const ext = pathExt(storageKey);
      if (ext) input.accept = `.${ext}`;
      input.style.display = 'none';
      document.body.appendChild(input);
      input.addEventListener('change', async () => {
        const file = input.files && input.files[0];
        input.remove();
        if (!file) return;
        try {
          const result = await API.restoreAttachmentFile(storageKey, file);
          window.toast.success('Belge yeniden yüklendi.');
          openFile(uploadsUrl(result.storageKey || storageKey));
          if (typeof window.loadDB === 'function') window.loadDB().catch(() => {});
        } catch (err) {
          window.toast.error('Belge yeniden yüklenemedi: ' + err.message);
        }
      }, { once: true });
      input.click();
    };
  }

  // 18. CSV Toplu Yükleme Entegrasyonu (PostgreSQL Uyumlu)
  window.importAssetsFile = async function(inputEl) {
    const file = inputEl && inputEl.files && inputEl.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async function() {
      const rows = typeof parseCSV === 'function' ? parseCSV(String(reader.result)) : [];
      if (rows.length < 2) {
        window.toast.error('Dosyada veri satırı bulunamadı.');
        inputEl.value = '';
        return;
      }
      const dataRows = rows.slice(1);
      let added = 0, updated = 0;
      const errors = [];
      window.toast.info('Varlıklar sunucuya aktarılıyor, lütfen bekleyin...');

      for (let idx = 0; idx < dataRows.length; idx++) {
        const cols = dataRows[idx].map(c => (c || '').trim());
        const [name, assetCode, serial, brand, model, capacity, groupName, parentCode, location, status, lastMaint, description] = cols;
        if (!name) { errors.push(`Satır ${idx + 2}: varlık adı boş, atlandı.`); continue; }
        const g = groupName && window.db.assetGroups ? window.db.assetGroups.find(x => x.name.toLowerCase() === groupName.toLowerCase()) : null;
        const statusVal = ['Aktif', 'Arızalı', 'Pasif'].includes(status) ? status : 'Aktif';
        const lastMaintVal = /^\d{4}-\d{2}-\d{2}$/.test(lastMaint || '') ? lastMaint : null;
        const existing = assetCode && window.db.assets ? window.db.assets.find(x => (x.assetCode || '').toLowerCase() === assetCode.toLowerCase()) : null;

        const payload = {
          name,
          assetCode: assetCode || null,
          serial: serial || null,
          brand: brand || null,
          model: model || null,
          capacity: capacity || null,
          description: description || null,
          groupId: g ? g.id : (window.db.assetGroups && window.db.assetGroups[0] ? window.db.assetGroups[0].id : null),
          parentId: null,
          location: location || null,
          status: statusVal,
          lastMaintenanceDate: lastMaintVal,
        };

        try {
          if (existing && isUuid(existing.id)) {
            await API.updateAsset(existing.id, payload);
            updated++;
          } else {
            await API.createAsset(payload);
            added++;
          }
        } catch (e) {
          errors.push(`Satır ${idx + 2} ("${name}"): ${e.message}`);
        }
      }

      await reloadAssets();
      inputEl.value = '';
      if (typeof renderTab === 'function') renderTab();
      const el = document.getElementById('assetImportResult');
      if (el) {
        el.innerHTML = `<div class="panel" style="margin-top:10px; background:#fafbfa;">
          <div style="font-weight:700; margin-bottom:6px;">${added} yeni varlık eklendi, ${updated} varlık güncellendi.</div>
          ${errors.length ? `<div class="muted tiny">${errors.map(e => esc(e)).join('<br>')}</div>` : ''}
        </div>`;
      }
      window.toast.success(`İçe aktarma tamamlandı: ${added} yeni eklendi, ${updated} güncellendi.`);
    };
    reader.readAsText(file, 'UTF-8');
  };

  window.importMaterialsFile = async function(inputEl) {
    const file = inputEl && inputEl.files && inputEl.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async function() {
      const rows = typeof parseCSV === 'function' ? parseCSV(String(reader.result)) : [];
      if (rows.length < 2) {
        window.toast.error('Dosyada veri satırı bulunamadı.');
        inputEl.value = '';
        return;
      }
      const dataRows = rows.slice(1);
      let added = 0, updated = 0;
      const errors = [];
      window.toast.info('Malzemeler sunucuya aktarılıyor, lütfen bekleyin...');

      for (let idx = 0; idx < dataRows.length; idx++) {
        const cols = dataRows[idx].map(c => (c || '').trim());
        const [name, unit, qty, minQty] = cols;
        if (!name) { errors.push(`Satır ${idx + 2}: malzeme adı boş, atlandı.`); continue; }
        const qtyVal = parseFloat(qty) || 0;
        const minVal = parseFloat(minQty) || 0;
        const existing = window.db.materials && window.db.materials.find(x => x.name.toLowerCase() === name.toLowerCase());

        try {
          if (existing && isUuid(existing.id)) {
            await API.updateMaterial(existing.id, {
              name,
              unit: unit || existing.unit || 'adet',
              qty: qtyVal,
              minQty: minVal,
            });
            updated++;
          } else {
            await API.createMaterial({
              name,
              unit: unit || 'adet',
              qty: qtyVal,
              minQty: minVal,
            });
            added++;
          }
        } catch (e) {
          errors.push(`Satır ${idx + 2} ("${name}"): ${e.message}`);
        }
      }

      await reloadMaterials();
      inputEl.value = '';
      if (typeof renderTab === 'function') renderTab();
      const el = document.getElementById('materialImportResult');
      if (el) {
        el.innerHTML = `<div class="panel" style="margin-top:10px; background:#fafbfa;">
          <div style="font-weight:700; margin-bottom:6px;">${added} yeni malzeme eklendi, ${updated} malzeme güncellendi.</div>
          ${errors.length ? `<div class="muted tiny">${errors.map(e => esc(e)).join('<br>')}</div>` : ''}
        </div>`;
      }
      window.toast.success(`Malzeme aktarımı tamamlandı: ${added} yeni eklendi, ${updated} güncellendi.`);
    };
    reader.readAsText(file, 'UTF-8');
  };

  window.downloadFaultTemplate = function() {
    const headers = [
      'Varlık Kodu veya Adı',
      'Arıza Başlığı',
      'Açıklama',
      'Öncelik (Düşük/Orta/Yüksek/Kritik)',
      'Durum (Açık/Devam Ediyor/Tamamlandı)',
      'Bildirim Tarihi (GG.AA.YYYY veya YYYY-AA-GG)',
      'Çözüm Tarihi (GG.AA.YYYY veya YYYY-AA-GG)',
      'Çözüm Notu',
      'Dış Servis Maliyeti'
    ];
    const examples = [
      ['VG-001', 'Motor Aşırı Titreşim', 'Pompa motorunda anormal titreşim ve mekanik ses tespit edildi.', 'Yüksek', 'Açık', '10.02.2025', '', '', '0'],
      ['VG-001', 'Rulman Aşırı Isınma', 'Motor rulmanında yüksek çalışma sıcaklığı tespit edildi.', 'Orta', 'Tamamlandı', '10.02.2025', '11.02.2025', 'Rulman değiştirildi ve gresleme yapıldı.', '1500']
    ];
    if (typeof exportCSV === 'function') {
      exportCSV('ariza-sablonu.csv', headers, examples);
    }
  };

  window.importFaultsFile = async function(inputEl) {
    const file = inputEl && inputEl.files && inputEl.files[0];
    if (!file) return;

    function parseDate(val) {
      if (!val) return null;
      val = String(val).trim();
      if (!val) return null;

      // YYYY-MM-DD veya YYYY/MM/DD veya YYYY.MM.DD
      let m = val.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
      if (m) {
        const y = m[1];
        const mo = m[2].padStart(2, '0');
        const d = m[3].padStart(2, '0');
        if (parseInt(mo, 10) >= 1 && parseInt(mo, 10) <= 12 && parseInt(d, 10) >= 1 && parseInt(d, 10) <= 31) {
          return `${y}-${mo}-${d}`;
        }
      }

      // Standart Türkçe/Avrupa: DD.MM.YYYY veya DD/MM/YYYY veya DD-MM-YYYY
      m = val.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
      if (m) {
        const d = m[1].padStart(2, '0');
        const mo = m[2].padStart(2, '0');
        const y = m[3];
        if (parseInt(mo, 10) >= 1 && parseInt(mo, 10) <= 12 && parseInt(d, 10) >= 1 && parseInt(d, 10) <= 31) {
          return `${y}-${mo}-${d}`;
        }
      }

      // 2 basamaklı yıl: DD.MM.YY
      m = val.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/);
      if (m) {
        const d = m[1].padStart(2, '0');
        const mo = m[2].padStart(2, '0');
        const yy = parseInt(m[3], 10);
        const y = yy > 50 ? String(1900 + yy) : String(2000 + yy);
        if (parseInt(mo, 10) >= 1 && parseInt(mo, 10) <= 12 && parseInt(d, 10) >= 1 && parseInt(d, 10) <= 31) {
          return `${y}-${mo}-${d}`;
        }
      }

      // Excel seri tarihi (30000 - 65000)
      const num = parseFloat(val);
      if (!isNaN(num) && num > 30000 && num < 65000 && /^\d+(\.\d+)?$/.test(val)) {
        const date = new Date(Math.round((num - 25569) * 86400 * 1000));
        if (!isNaN(date.getTime())) {
          const y = date.getUTCFullYear();
          const mo = String(date.getUTCMonth() + 1).padStart(2, '0');
          const d = String(date.getUTCDate()).padStart(2, '0');
          return `${y}-${mo}-${d}`;
        }
      }

      const dt = new Date(val);
      if (!isNaN(dt.getTime())) {
        const y = dt.getFullYear();
        if (y >= 1990 && y <= 2100) {
          const mo = String(dt.getMonth() + 1).padStart(2, '0');
          const d = String(dt.getDate()).padStart(2, '0');
          return `${y}-${mo}-${d}`;
        }
      }

      return null;
    }

    const reader = new FileReader();
    reader.onload = async function() {
      const rawText = String(reader.result || '');
      const rows = typeof parseCSV === 'function' ? parseCSV(rawText) : [];
      if (rows.length < 2) {
        window.toast.error('Dosyada veri satırı bulunamadı.');
        inputEl.value = '';
        return;
      }

      // Başlık satırını analiz et (kolon sırasına veya ismine göre dinamik eşleme)
      const cleanH = s => (s || '').toString().toLowerCase().replace(/[^a-z0-9ğüşıöç]/gi, '');
      const headerRow = rows[0].map(cleanH);
      const findIdx = (aliases, defaultIdx) => {
        const idx = headerRow.findIndex(h => aliases.some(a => h.includes(a)));
        return idx !== -1 ? idx : defaultIdx;
      };

      const colAsset = findIdx(['varlikkodu', 'varlikadi', 'varlik', 'asset'], 0);
      const colTitle = findIdx(['arizabasligi', 'baslik', 'title', 'ariza'], 1);
      const colDesc = findIdx(['aciklama', 'detay', 'description'], 2);
      const colPrio = findIdx(['oncelik', 'priority'], 3);
      const colStatus = findIdx(['durum', 'status', 'arizadurumu'], 4);
      const colRepDate = findIdx(['eklemetarihi', 'bildirimtarihi', 'arizatarihi', 'kayittarihi', 'tarih', 'reporteddate'], 5);
      const colResDate = findIdx(['cozumtarihi', 'kapanistarihi', 'tamamlanmatarihi', 'tamamlandigitarih', 'resolveddate'], 6);
      const colNotes = findIdx(['cozumnotu', 'yapilanislem', 'not', 'notes'], 7);
      const colCost = findIdx(['disservismaliyeti', 'maliyet', 'servisucreti', 'cost'], 8);

      const dataRows = rows.slice(1);
      const items = [];
      const errors = [];
      const assetsList = (window.db && window.db.assets) || [];
      window.toast.info('Arıza kayıtları sunucuya aktarılıyor, lütfen bekleyin...');

      for (let idx = 0; idx < dataRows.length; idx++) {
        const row = dataRows[idx].map(c => (c || '').trim());
        const assetRef = (row[colAsset] || '').trim();
        const title = (row[colTitle] || '').trim();
        const description = (row[colDesc] || '').trim();
        const priorityRaw = (row[colPrio] || '').trim();
        const statusRaw = (row[colStatus] || '').trim();
        const repDateRaw = (row[colRepDate] || '').trim();
        const resDateRaw = (row[colResDate] || '').trim();
        const resNotes = (row[colNotes] || '').trim();
        const costRaw = (row[colCost] || '').trim();

        if (!title) {
          errors.push(`Satır ${idx + 2}: Arıza başlığı boş, atlandı.`);
          continue;
        }

        // Varlık eşleme: ID, kod veya ada göre (tam ve esnek eşleşme)
        let a = null;
        if (assetRef) {
          const refLower = assetRef.toLowerCase();
          a = assetsList.find(x =>
            (x.id && x.id.toLowerCase() === refLower) ||
            (x.assetCode && x.assetCode.toLowerCase() === refLower) ||
            (x.name && x.name.toLowerCase() === refLower)
          );
          if (!a) {
            a = assetsList.find(x =>
              (x.assetCode && refLower.startsWith(x.assetCode.toLowerCase())) ||
              (x.name && (refLower.includes(x.name.toLowerCase()) || x.name.toLowerCase().includes(refLower)))
            );
          }
        }

        // Öncelik normalizasyonu
        let priorityVal = 'Orta';
        const pLower = priorityRaw.toLowerCase();
        if (pLower.includes('düşük') || pLower.includes('dusuk') || pLower.includes('low')) priorityVal = 'Düşük';
        else if (pLower.includes('kritik') || pLower.includes('yüksek') || pLower.includes('yuksek') || pLower.includes('acil')) priorityVal = 'Yüksek';

        // Tarih ve Durum normalizasyonu
        const parsedRepDate = parseDate(repDateRaw);
        const parsedResDate = parseDate(resDateRaw);

        let statusVal = 'Açık';
        const sLower = statusRaw.toLowerCase().replace(/['"Iıİi]/g, c => (c === 'I' || c === 'ı' || c === 'İ' || c === 'i') ? 'i' : '');
        if (['tamamlandi', 'cozuldu', 'kapandi', 'bitti', 'tamam', 'ok', 'done', 'resolved', 'closed', 'tamamlanmis'].some(k => sLower.includes(k))) {
          statusVal = 'Tamamlandı';
        } else if (['devam', 'inceleniyor', 'islemde', 'suruyor', 'progress'].some(k => sLower.includes(k))) {
          statusVal = 'Devam Ediyor';
        } else if (parsedResDate && !['acik', 'open', 'devam'].some(k => sLower.includes(k))) {
          statusVal = 'Tamamlandı';
        }

        const repDateVal = parsedRepDate || todayStr();
        const resDateVal = statusVal === 'Tamamlandı' ? (parsedResDate || repDateVal || todayStr()) : null;
        const costVal = parseFloat(costRaw) || 0;

        items.push({
          title,
          description,
          assetId: a ? a.id : null,
          assetRef: assetRef,
          priority: priorityVal,
          status: statusVal,
          reportedDate: repDateVal,
          resolvedDate: resDateVal,
          notes: resNotes,
          resolutionNotes: resNotes,
          externalServiceCost: costVal,
          cost: costVal
        });
      }

      if (!items.length) {
        window.toast.error('Aktarılacak geçerli arıza kaydı bulunamadı.');
        inputEl.value = '';
        return;
      }

      let added = 0;
      try {
        const res = await API.bulkCreateFaults(items);
        added = (res && (res.count !== undefined ? res.count : res.created)) || items.length;
        await reloadFaults();
        await reloadAssets();
        window.toast.success(`${added} arıza kaydı başarıyla aktarıldı.`);
      } catch (err) {
        errors.push('Toplu yükleme hatası: ' + err.message);
        window.toast.error('Arıza kayıtları aktarılamadı: ' + err.message);
      }

      inputEl.value = '';
      if (typeof renderTab === 'function') renderTab();
      const el = document.getElementById('faultImportResult');
      if (el) {
        el.innerHTML = `<div class="panel" style="margin-top:10px; background:#fafbfa;">
          <div style="font-weight:700; margin-bottom:6px;">${added} arıza kaydı aktarıldı.</div>
          ${errors.length ? `<div class="muted tiny">${errors.map(e => esc(e)).join('<br>')}</div>` : ''}
        </div>`;
      }
    };
    reader.readAsText(file, 'UTF-8');
  };

  // ---- P3: çevrimdışı kayıt kuyruğu arayüzü ----
  window.updateSyncBadge = function() {
    const bar = document.getElementById('syncBar');
    if (!bar) return;
    const list = API.getQueue();
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (!offline && !list.length) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    const failed = list.filter(e => e.lastError).length;
    const pending = list.length - failed;
    const parts = [];
    parts.push(offline ? 'Çevrimdışı' : 'Bağlantı var');
    if (list.length) parts.push(`${pending} bekleyen${failed ? `, ${failed} hatalı` : ''} kayıt`);
    bar.hidden = false;
    bar.className = 'sync-bar' + ((offline || failed) ? ' danger' : '');
    bar.innerHTML = `<span class="sync-dot"></span><span>${esc(parts.join(' · '))}</span>
      <div class="sync-actions">
        ${list.length ? `<button class="ghost small" onclick="openSyncQueue()">Detay</button>
        <button class="primary small" onclick="flushSyncQueue()">Şimdi Gönder</button>` : ''}
      </div>`;
  };

  window.openSyncQueue = function() {
    const list = API.getQueue();
    const rows = list.length ? list.map(e => {
      const date = e.createdAt ? new Date(e.createdAt).toLocaleString('tr-TR') : '';
      return `<div class="att-item" style="align-items:flex-start;">
        <span style="font-size:16px;">${e.lastError ? '⚠️' : '🕓'}</span>
        <div style="flex:1; min-width:0;">
          <div style="font-weight:700; font-size:13px;">${esc(e.label || 'Kayıt')}</div>
          <div class="muted tiny">${esc(date)}${e.attempts ? ` · ${e.attempts} deneme` : ''}</div>
          ${e.lastError ? `<div class="tiny" style="color:var(--danger); margin-top:3px;">${esc(e.lastError)}</div>` : ''}
        </div>
        <button class="ghost small" onclick="retryQueueEntry('${e.id}')">Dene</button>
        <button class="icon" title="Kuyruktan sil" onclick="deleteQueueEntry('${e.id}')">×</button>
      </div>`;
    }).join('') : '<div class="empty">Bekleyen kayıt yok.</div>';
    openModal(`<h3>Gönderilmeyi Bekleyen Kayıtlar</h3>
      <p class="muted tiny" style="margin:0 0 10px;">Bağlantı kesildiğinde yapılan bakım ve arıza kayıtları burada saklanır. Bağlantı gelince otomatik gönderilir.</p>
      ${rows}
      <div class="actions">
        <button class="ghost" onclick="closeModal()">Kapat</button>
        ${list.length ? `<button class="danger" onclick="clearSyncQueue()">Kuyruğu Temizle</button>
        <button class="primary" onclick="flushSyncQueue()">Tümünü Gönder</button>` : ''}
      </div>`);
  };

  window.deleteQueueEntry = function(id) {
    API.removeQueueEntry(id);
    window.updateSyncBadge();
    if (document.getElementById('overlay')?.classList.contains('open')) window.openSyncQueue();
  };

  window.retryQueueEntry = async function(id) {
    const entry = API.getQueue().find(e => e.id === id);
    if (!entry) return;
    try {
      await API.request(entry.path, { method: entry.method, body: entry.body, _skipQueue: true });
      API.removeQueueEntry(id);
      window.toast.success('Kayıt gönderildi.');
      try { await loadDB(); } catch (e) {}
      if (typeof renderTab === 'function') renderTab();
    } catch (err) {
      window.toast.error('Kayıt gönderilemedi: ' + err.message);
      const all = API.getQueue();
      const target = all.find(e => e.id === id);
      if (target) target.lastError = err.message;
      try { localStorage.setItem('cmms_offline_queue_v1', JSON.stringify(all)); } catch (e) {}
    }
    window.updateSyncBadge();
    if (document.getElementById('overlay')?.classList.contains('open')) window.openSyncQueue();
  };

  window.clearSyncQueue = function() {
    if (!confirm('Bekleyen tüm kayıtlar silinsin mi? Bu kayıtlar sunucuya gönderilmez.')) return;
    API.clearQueue();
    window.updateSyncBadge();
    window.closeModal();
    window.toast.info('Bekleyen kayıtlar temizlendi.');
  };

  window.flushSyncQueue = async function() {
    if (API.queueCount() === 0) {
      window.toast.info('Bekleyen kayıt yok.');
      window.updateSyncBadge();
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      window.toast.error('Bağlantı yok. Kayıtlar bağlantı gelince otomatik gönderilecek.');
      window.updateSyncBadge();
      return;
    }
    window.toast.info('Bekleyen kayıtlar gönderiliyor...');
    await API.flushQueue();
    window.updateSyncBadge();
    if (document.getElementById('overlay')?.classList.contains('open')) window.openSyncQueue();
  };

  window.addEventListener('online', async () => {
    window.updateSyncBadge();
    if (!API.getToken()) return;
    const hadQueue = API.queueCount() > 0;
    // SSE/polling çevrimdışı açılışta durdurulmuştu; bağlantı gelince canlı senkronizasyonu geri aç.
    try { startLiveSync(); } catch (e) {}
    if (!hadQueue) {
      // Kuyruk boşsa bekleyen gönderim olayı tetiklenmeyeceği için veriyi doğrudan tazele.
      try {
        await loadDB();
        if (typeof renderTab === 'function') renderTab();
      } catch (e) {}
    }
  });
  window.addEventListener('offline', () => window.updateSyncBadge());
  window.addEventListener('cmms:queue-changed', () => window.updateSyncBadge());
  window.addEventListener('cmms:queue-flushed', async (ev) => {
    const detail = (ev && ev.detail) || {};
    window.updateSyncBadge();
    if (detail.sent > 0) {
      try { await loadDB(); } catch (e) {}
      if (typeof renderTab === 'function') renderTab();
      window.toast.success(`${detail.sent} bekleyen kayıt sunucuya gönderildi.`);
    }
    if (detail.failed > 0) {
      window.toast.error(`${detail.failed} kayıt gönderilemedi. Detay için çevrimdışı şeridine dokunun.`);
    }
  });

  // Otomatik başlatma
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }


  console.log('✅ CMMS Backend Senkronizasyonu (cmms-sync.js) başarıyla başlatıldı.');
})(window);
