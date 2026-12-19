// Yönetici kullanıcı hareketi bildirimleri.
//
// Yönetici dışındaki kullanıcıların modüllerde yaptığı başarılı ekleme,
// güncelleme ve silme işlemleri activity_notifications tablosuna yazılır;
// yönetici arayüzüne SSE üzerinden anlık olarak bildirilir.
'use strict';

const pool = require('../../db/pool');
const syncService = require('../sync/sync.service');

const MODULE_LABELS = {
  assets: 'Varlıklar',
  groups: 'Varlık Grupları',
  maint: 'Bakımlar',
  workorders: 'İş Emirleri',
  extmaint: 'Dış Bakım',
  inspection: 'Muayene',
  calibration: 'Kalibrasyon',
  faults: 'Arızalar',
  stock: 'Stok',
  projects: 'Projeler',
  settings: 'Ayarlar',
};

const ROOT_DEFS = {
  assets: { module: 'assets', entityType: 'asset', label: 'Varlık', plural: 'Varlıklar' },
  'asset-groups': { module: 'groups', entityType: 'asset_group', label: 'Varlık Grubu', plural: 'Varlık Grupları' },
  maintenance: { module: 'maint', entityType: 'maintenance', label: 'Bakım', plural: 'Bakımlar' },
  'work-orders': { module: 'workorders', entityType: 'work_order', label: 'İş Emri', plural: 'İş Emirleri' },
  faults: { module: 'faults', entityType: 'fault', label: 'Arıza', plural: 'Arızalar' },
  inspections: { module: 'inspection', entityType: 'inspection', label: 'Muayene', plural: 'Muayeneler' },
  'ext-maintenance': { module: 'extmaint', entityType: 'ext_maintenance', label: 'Dış Bakım', plural: 'Dış Bakımlar' },
  calibrations: { module: 'calibration', entityType: 'calibration', label: 'Kalibrasyon', plural: 'Kalibrasyonlar' },
  materials: { module: 'stock', entityType: 'material', label: 'Malzeme', plural: 'Malzemeler' },
  stock: { module: 'stock', entityType: 'stock_movement', label: 'Stok', plural: 'Stok' },
  'needs-list': { module: 'stock', entityType: 'need', label: 'İhtiyaç', plural: 'İhtiyaç Listesi' },
  suppliers: { module: 'stock', entityType: 'supplier', label: 'Tedarikçi', plural: 'Tedarikçiler' },
  purchases: { module: 'stock', entityType: 'purchase', label: 'Satın Alma', plural: 'Satın Almalar' },
  projects: { module: 'projects', entityType: 'project', label: 'Proje', plural: 'Projeler' },
  settings: { module: 'settings', entityType: 'settings', label: 'Ayar', plural: 'Ayarlar' },
  users: { module: 'settings', entityType: 'user', label: 'Kullanıcı', plural: 'Kullanıcılar' },
  roles: { module: 'settings', entityType: 'role', label: 'Rol', plural: 'Roller' },
  backups: { module: 'settings', entityType: 'backup', label: 'Yedekleme', plural: 'Yedekleme' },
};

const SKIP_SEGMENTS = new Set(['attachments', 'certificates', 'logo']);
const RESPONSE_KEYS = [
  'trackingNo', 'title', 'name', 'assetName', 'assetCode', 'materialName',
  'supplierName', 'projectName', 'status', 'priority', 'type', 'contractor',
  'qty', 'created', 'skipped',
];
const BODY_KEYS = [
  'status', 'type', 'priority', 'qty', 'title', 'name', 'reason',
  'assetId', 'materialId', 'workOrderId', 'trackingNo',
];

function cleanText(value, max = 180) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function quoted(value, max = 110) {
  const s = cleanText(value, max);
  return s ? `"${s}"` : '';
}

function firstObject(body) {
  if (!body) return null;
  if (Array.isArray(body)) {
    return body.find((x) => x && typeof x === 'object' && !Array.isArray(x)) || null;
  }
  if (typeof body === 'object') return body;
  return null;
}

function pickDetails(resObj, reqBody) {
  const out = {};
  if (resObj && typeof resObj === 'object') {
    for (const key of RESPONSE_KEYS) {
      const val = resObj[key];
      if (val === null || val === undefined || typeof val === 'object') continue;
      out[key] = typeof val === 'string' ? cleanText(val, 160) : val;
    }
  }
  if (reqBody && typeof reqBody === 'object' && !Array.isArray(reqBody)) {
    for (const key of BODY_KEYS) {
      if (out[key] !== undefined) continue;
      const val = reqBody[key];
      if (val === null || val === undefined || typeof val === 'object') continue;
      out[key] = typeof val === 'string' ? cleanText(val, 160) : val;
    }
  }
  return out;
}

function methodToAction(method) {
  const m = String(method || '').toUpperCase();
  if (m === 'POST') return 'CREATE';
  if (m === 'DELETE') return 'DELETE';
  return 'UPDATE';
}

function withActor(actorName, sentence) {
  return `${actorName}, ${sentence}`;
}

function describeChange(def, method, rest, reqBody, resObj, actorName) {
  const root = rest.root;
  const sub = rest.sub;
  const sub2 = rest.sub2;
  const body = reqBody && typeof reqBody === 'object' ? reqBody : {};
  const r = resObj && typeof resObj === 'object' ? resObj : {};
  const trackingNo = cleanText(r.trackingNo || r.tracking_no || '', 40);
  const name = cleanText(r.name || r.assetName || r.asset_name || r.materialName || r.supplierName || r.projectName || '', 110);
  const title = cleanText(r.title || body.title || '', 120);
  const status = cleanText(r.status || body.status || '', 60);
  const type = cleanText(r.type || body.type || '', 60);
  const qty = r.qty !== undefined ? r.qty : body.qty;
  const contractor = cleanText(r.contractor || '', 110);

  let kind = `${def.entityType}_${String(method || '').toLowerCase()}`;
  let heading = `${def.plural} kaydı ${method === 'POST' ? 'oluşturuldu' : method === 'DELETE' ? 'silindi' : 'güncellendi'}`;
  let message = withActor(actorName, `${method === 'POST' ? 'yeni bir' : method === 'DELETE' ? 'bir' : 'bir'} ${def.label.toLocaleLowerCase('tr-TR')} kaydı ${method === 'POST' ? 'oluşturdu' : method === 'DELETE' ? 'sildi' : 'güncelledi'}.`);

  if (root === 'maintenance') {
    if (method === 'POST') {
      kind = 'maintenance_completed';
      heading = 'Bakım tamamlandı';
      message = withActor(actorName, `${trackingNo ? `${trackingNo} takip numaralı ` : ''}bakım kaydını tamamladı.`);
    } else if (method === 'PUT') {
      kind = 'maintenance_updated';
      heading = 'Bakım güncellendi';
      message = withActor(actorName, `${trackingNo ? `${trackingNo} takip numaralı ` : ''}bakım kaydını güncelledi.`);
    } else if (method === 'DELETE') {
      kind = 'maintenance_deleted';
      heading = 'Bakım silindi';
      message = withActor(actorName, 'bir bakım kaydını sildi.');
    }
    return { kind, heading, message };
  }

  if (root === 'faults') {
    const ref = [trackingNo ? `${trackingNo} numaralı` : '', title ? quoted(title) : ''].filter(Boolean).join(' ');
    if (method === 'DELETE') {
      kind = 'fault_deleted';
      heading = 'Arıza silindi';
      message = withActor(actorName, ref ? `${ref} arıza kaydını sildi.` : 'bir arıza kaydını sildi.');
    } else if (status === 'Tamamlandı') {
      kind = 'fault_closed';
      heading = 'Arıza kapatıldı';
      message = withActor(actorName, `${ref ? `${ref} ` : 'bir '}arıza kaydını kapattı.`);
    } else {
      kind = 'fault_updated';
      heading = 'Arıza güncellendi';
      message = withActor(actorName, `${ref ? `${ref} ` : 'bir '}arıza kaydını güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'work-orders') {
    const assetText = name ? `${quoted(name)} ` : '';
    const ref = [trackingNo ? `${trackingNo} numaralı` : '', assetText].filter(Boolean).join(' ');
    if (sub === 'generate' && method === 'POST') {
      kind = 'work_order_generated';
      heading = 'İş emri üretimi yapıldı';
      const created = Number(r.created);
      message = withActor(actorName, `otomatik iş emri üretimini çalıştırdı${Number.isFinite(created) ? ` (${created} oluşturuldu)` : ''}.`);
    } else if (sub === 'status' && method === 'PATCH') {
      if (status === 'Tamamlandı') {
        kind = 'work_order_completed';
        heading = 'İş emri tamamlandı';
      } else if (status === 'İptal') {
        kind = 'work_order_cancelled';
        heading = 'İş emri iptal edildi';
      } else if (status === 'Devam Ediyor') {
        kind = 'work_order_started';
        heading = 'İş emri başlatıldı';
      } else if (status === 'Atandı') {
        kind = 'work_order_assigned';
        heading = 'İş emri atandı';
      } else {
        kind = 'work_order_status_changed';
        heading = 'İş emri durumu güncellendi';
      }
      const verb = status === 'Tamamlandı' ? 'tamamladı'
        : status === 'İptal' ? 'iptal etti'
          : status === 'Devam Ediyor' ? 'başlattı'
            : status === 'Atandı' ? 'atadı'
              : `"${status || 'yeni'}" durumuna getirdi`;
      message = withActor(actorName, `${ref ? `${ref} ` : 'bir '}iş emrini ${verb}.`);
    } else if (sub === 'assign' && method === 'PATCH') {
      kind = 'work_order_assigned';
      heading = 'İş emri atandı';
      message = withActor(actorName, `${ref ? `${ref} ` : 'bir '}iş emrini bir kullanıcıya atadı.`);
    } else if (sub === 'postpone' && method === 'POST') {
      kind = 'work_order_postponed';
      heading = 'İş emri ertelendi';
      message = withActor(actorName, `${ref ? `${ref} ` : 'bir '}iş emrini erteledi.`);
    } else if (method === 'POST') {
      kind = 'work_order_created';
      heading = 'İş emri oluşturuldu';
      message = withActor(actorName, `${ref ? `${ref} ` : 'yeni bir '}iş emri oluşturdu.`);
    } else if (method === 'DELETE') {
      kind = 'work_order_deleted';
      heading = 'İş emri silindi';
      message = withActor(actorName, 'bir iş emrini sildi.');
    } else {
      kind = 'work_order_updated';
      heading = 'İş emri güncellendi';
      message = withActor(actorName, `${ref ? `${ref} ` : 'bir '}iş emrini güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'assets') {
    if (sub === 'spare-parts') {
      kind = 'asset_spare_parts_updated';
      heading = 'Varlık yedek parçaları güncellendi';
      message = withActor(actorName, 'bir varlığın yedek parça listesini güncelledi.');
      return { kind, heading, message };
    }
    if (method === 'POST') {
      kind = 'asset_created';
      heading = 'Varlık eklendi';
      message = withActor(actorName, name ? `${quoted(name)} varlığını ekledi.` : 'yeni bir varlık ekledi.');
    } else if (method === 'DELETE') {
      kind = 'asset_deleted';
      heading = 'Varlık silindi';
      message = withActor(actorName, 'bir varlık kaydını sildi.');
    } else {
      kind = 'asset_updated';
      heading = 'Varlık güncellendi';
      message = withActor(actorName, `${name ? `${quoted(name)} ` : 'bir '}varlık kaydını güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'asset-groups') {
    if (method === 'POST') {
      kind = 'asset_group_created';
      heading = 'Varlık grubu eklendi';
      message = withActor(actorName, `${name ? `${quoted(name)} ` : 'yeni bir '}varlık grubu oluşturdu.`);
    } else if (method === 'DELETE') {
      kind = 'asset_group_deleted';
      heading = 'Varlık grubu silindi';
      message = withActor(actorName, 'bir varlık grubunu sildi.');
    } else {
      kind = 'asset_group_updated';
      heading = 'Varlık grubu güncellendi';
      message = withActor(actorName, `${name ? `${quoted(name)} ` : 'bir '}varlık grubunu güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'materials') {
    if (sub === 'adjust') {
      kind = 'material_stock_adjusted';
      heading = 'Stok düzeltmesi yapıldı';
      message = withActor(actorName, `${name ? `${quoted(name)} ` : ''}malzemesinde stok düzeltmesi yaptı.`);
    } else if (method === 'POST') {
      kind = 'material_created';
      heading = 'Malzeme eklendi';
      message = withActor(actorName, name ? `${quoted(name)} malzemesini ekledi.` : 'yeni bir malzeme ekledi.');
    } else if (method === 'DELETE') {
      kind = 'material_deleted';
      heading = 'Malzeme silindi';
      message = withActor(actorName, 'bir malzemeyi sildi.');
    } else {
      kind = 'material_updated';
      heading = 'Malzeme güncellendi';
      message = withActor(actorName, `${name ? `${quoted(name)} ` : 'bir '}malzemesini güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'stock') {
    if (method === 'POST' && (sub === 'movements' || sub === '')) {
      const qtyText = qty !== undefined && qty !== null && qty !== '' ? `${qty} birim ` : '';
      const materialText = name ? `${quoted(name)} için ` : '';
      kind = 'stock_movement_created';
      heading = type === 'Giriş' ? 'Stok girişi yapıldı' : type === 'Çıkış' ? 'Stok çıkışı yapıldı' : 'Stok hareketi oluşturuldu';
      message = withActor(actorName, `${materialText}${qtyText}${type || 'stok'} hareketi oluşturdu.`);
    } else if (method === 'DELETE') {
      kind = 'stock_movement_deleted';
      heading = 'Stok hareketi silindi';
      message = withActor(actorName, 'bir stok hareketini sildi.');
    }
    return { kind, heading, message };
  }

  if (root === 'needs-list') {
    if (method === 'POST') {
      kind = 'need_created';
      heading = 'İhtiyaç kaydı oluşturuldu';
      message = withActor(actorName, `${name ? `${quoted(name)} için ` : ''}ihtiyaç kaydı oluşturdu.`);
    } else if (method === 'DELETE') {
      kind = 'need_deleted';
      heading = 'İhtiyaç kaydı silindi';
      message = withActor(actorName, 'bir ihtiyaç kaydını sildi.');
    } else if (method === 'PATCH') {
      kind = 'need_status_updated';
      heading = 'İhtiyaç durumu güncellendi';
      message = withActor(actorName, `bir ihtiyaç kaydının durumunu${status ? ` "${status}" olarak` : ''} güncelledi.`);
    } else {
      kind = 'need_updated';
      heading = 'İhtiyaç kaydı güncellendi';
      message = withActor(actorName, 'bir ihtiyaç kaydını güncelledi.');
    }
    return { kind, heading, message };
  }

  if (root === 'suppliers') {
    if (method === 'POST') {
      kind = 'supplier_created';
      heading = 'Tedarikçi eklendi';
      message = withActor(actorName, name ? `${quoted(name)} tedarikçisini ekledi.` : 'yeni bir tedarikçi ekledi.');
    } else if (method === 'DELETE') {
      kind = 'supplier_deleted';
      heading = 'Tedarikçi silindi';
      message = withActor(actorName, 'bir tedarikçiyi sildi.');
    } else {
      kind = 'supplier_updated';
      heading = 'Tedarikçi güncellendi';
      message = withActor(actorName, `${name ? `${quoted(name)} ` : 'bir '}tedarikçisini güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'purchases') {
    const material = cleanText(r.materialName || '', 110);
    if (method === 'POST') {
      kind = 'purchase_created';
      heading = 'Satın alma kaydı oluşturuldu';
      message = withActor(actorName, `${material ? `${quoted(material)} için ` : ''}satın alma kaydı oluşturdu.`);
    } else if (method === 'DELETE') {
      kind = 'purchase_deleted';
      heading = 'Satın alma kaydı silindi';
      message = withActor(actorName, 'bir satın alma kaydını sildi.');
    } else {
      kind = 'purchase_updated';
      heading = 'Satın alma kaydı güncellendi';
      message = withActor(actorName, `${material ? `${quoted(material)} ` : ''}satın alma kaydını güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'inspections' || root === 'ext-maintenance' || root === 'calibrations') {
    const names = { inspections: 'Muayene', 'ext-maintenance': 'Dış bakım', calibrations: 'Kalibrasyon' };
    const lower = names[root];
    const subject = [trackingNo ? `${trackingNo} numaralı` : '', contractor ? quoted(contractor) : ''].filter(Boolean).join(' ');
    if (method === 'POST') {
      kind = `${def.entityType}_created`;
      heading = `${def.label} kaydı oluşturuldu`;
      message = withActor(actorName, subject ? `${subject} ${lower} kaydını oluşturdu.` : `yeni bir ${lower} kaydı oluşturdu.`);
    } else if (method === 'DELETE') {
      kind = `${def.entityType}_deleted`;
      heading = `${def.label} kaydı silindi`;
      message = withActor(actorName, `bir ${lower} kaydını sildi.`);
    } else {
      kind = `${def.entityType}_updated`;
      heading = `${def.label} kaydı güncellendi`;
      message = withActor(actorName, subject ? `${subject} ${lower} kaydını güncelledi.` : `bir ${lower} kaydını güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'projects') {
    const projectName = quoted(name);
    const ref = projectName || 'bir proje';
    if (sub === 'tasks') {
      kind = `project_task_${method === 'DELETE' ? 'deleted' : method === 'POST' ? 'created' : 'updated'}`;
      heading = `Proje görevi ${method === 'DELETE' ? 'silindi' : method === 'POST' ? 'oluşturuldu' : 'güncellendi'}`;
      message = withActor(actorName, `${ref} projesindeki bir görevi ${method === 'DELETE' ? 'sildi' : method === 'POST' ? 'oluşturdu' : 'güncelledi'}.`);
    } else if (sub === 'quotes') {
      kind = `project_quote_${method === 'DELETE' ? 'deleted' : method === 'POST' ? 'created' : 'updated'}`;
      heading = `Proje teklifi ${method === 'DELETE' ? 'silindi' : method === 'POST' ? 'oluşturuldu' : 'güncellendi'}`;
      message = withActor(actorName, `${ref} projesindeki bir teklifi ${method === 'DELETE' ? 'sildi' : method === 'POST' ? 'oluşturdu' : 'güncelledi'}.`);
    } else if (sub === 'progress-logs') {
      kind = `project_progress_${method === 'DELETE' ? 'deleted' : method === 'POST' ? 'created' : 'updated'}`;
      heading = `Proje ilerleme kaydı ${method === 'DELETE' ? 'silindi' : method === 'POST' ? 'oluşturuldu' : 'güncellendi'}`;
      message = method === 'DELETE'
        ? withActor(actorName, `${ref} projesindeki bir ilerleme kaydını sildi.`)
        : method === 'POST'
          ? withActor(actorName, `${ref} projesine bir ilerleme kaydı ekledi.`)
          : withActor(actorName, `${ref} projesindeki bir ilerleme kaydını güncelledi.`);
    } else if (sub === 'budget') {
      kind = 'project_budget_updated';
      heading = 'Proje bütçesi güncellendi';
      message = withActor(actorName, `${ref} projesinin bütçesini güncelledi.`);
    } else if (method === 'POST') {
      kind = 'project_created';
      heading = 'Proje oluşturuldu';
      message = withActor(actorName, `${projectName ? `${projectName} projesini` : 'yeni bir proje'} oluşturdu.`);
    } else if (method === 'DELETE') {
      kind = 'project_deleted';
      heading = 'Proje silindi';
      message = withActor(actorName, 'bir projeyi sildi.');
    } else {
      kind = 'project_updated';
      heading = 'Proje güncellendi';
      message = withActor(actorName, `${projectName ? `${projectName} projesini` : 'bir projeyi'} güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'settings') {
    kind = 'settings_updated';
    heading = 'Sistem ayarları güncellendi';
    message = withActor(actorName, 'sistem ayarlarını güncelledi.');
    return { kind, heading, message };
  }

  if (root === 'users') {
    if (method === 'POST') {
      kind = 'user_created';
      heading = 'Kullanıcı eklendi';
      message = withActor(actorName, `${name ? `${quoted(name)} adlı kullanıcıyı` : 'yeni bir kullanıcıyı'} ekledi.`);
    } else if (method === 'DELETE') {
      kind = 'user_deleted';
      heading = 'Kullanıcı silindi';
      message = withActor(actorName, 'bir kullanıcıyı sildi.');
    } else {
      kind = 'user_updated';
      heading = 'Kullanıcı güncellendi';
      message = withActor(actorName, `${name ? `${quoted(name)} adlı kullanıcıyı` : 'bir kullanıcıyı'} güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'roles') {
    if (method === 'POST') {
      kind = 'role_created';
      heading = 'Rol eklendi';
      message = withActor(actorName, `${name ? `${quoted(name)} rolünü` : 'yeni bir rol'} oluşturdu.`);
    } else if (method === 'DELETE') {
      kind = 'role_deleted';
      heading = 'Rol silindi';
      message = withActor(actorName, 'bir rolü sildi.');
    } else {
      kind = 'role_updated';
      heading = 'Rol güncellendi';
      message = withActor(actorName, `${name ? `${quoted(name)} rolünü` : 'bir rolü'} güncelledi.`);
    }
    return { kind, heading, message };
  }

  if (root === 'backups') {
    kind = `backup_${String(method || '').toLowerCase()}`;
    heading = method === 'POST' ? 'Yedekleme işlemi başlatıldı' : 'Yedekleme kaydı güncellendi';
    message = withActor(actorName, 'yedekleme modülünde bir işlem yaptı.');
    return { kind, heading, message };
  }

  return { kind, heading, message };
}

function buildActivity(req, resBody) {
  if (!req || !req.user || !req.user.id) return null;
  if (req.user.role === 'Yönetici') return null;

  const rawPath = String(req.originalUrl || req.url || '').split('?')[0];
  const segments = rawPath.split('/').filter(Boolean);
  if (segments[0] !== 'api' || !segments[1]) return null;

  const root = segments[1];
  const def = ROOT_DEFS[root];
  if (!def) return null;

  const rest = segments.slice(2);
  if (rest.some((seg) => SKIP_SEGMENTS.has(seg))) return null;

  const method = String(req.method || '').toUpperCase();
  if (root === 'faults' && method === 'POST' && (rest.length === 0 || rest[0] === 'bulk')) {
    // Yeni arıza bildirimleri mevcut yönetici onay bildirimi akışıyla iletilir.
    return null;
  }

  const resObj = firstObject(resBody);
  const reqBody = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const actorName = cleanText(req.user.name, 120) || 'Kullanıcı';
  const actorRole = cleanText(req.user.role, 80);
  const sub = rest[0] && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rest[0])
    ? rest[0]
    : (rest[1] || '');
  const sub2 = rest[1] && rest[1] !== sub ? rest[1] : '';

  const described = describeChange(def, method, { root, sub, sub2 }, reqBody, resObj, actorName);

  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const entityId = (resObj && resObj.id) || rest.find((seg) => uuidRe.test(seg)) || null;

  return {
    actorId: req.user.id || null,
    actorName,
    actorRole,
    module: def.module,
    moduleLabel: MODULE_LABELS[def.module] || def.plural || '',
    entityType: def.entityType,
    entityId: entityId ? String(entityId) : null,
    action: methodToAction(method),
    kind: described.kind,
    title: cleanText(described.heading, 160),
    message: cleanText(described.message, 500),
    details: {
      ...pickDetails(resObj, reqBody),
      path: rawPath,
      method,
    },
  };
}

function toCamelActivityNotification(row) {
  if (!row) return null;
  return {
    id: row.id,
    actorId: row.actor_id || null,
    actorName: row.actor_name || '',
    actorRole: row.actor_role || '',
    module: row.module || 'system',
    moduleLabel: row.module_label || MODULE_LABELS[row.module] || '',
    entityType: row.entity_type || '',
    entityId: row.entity_id || null,
    action: row.action || 'UPDATE',
    kind: row.kind || '',
    title: row.title || '',
    message: row.message || '',
    details: row.details && typeof row.details === 'object' && !Array.isArray(row.details) ? row.details : {},
    readAt: row.read_at || null,
    createdAt: row.created_at,
  };
}

async function recordActivityFromRequest(req, resBody) {
  const activity = buildActivity(req, resBody);
  if (!activity) return null;

  const { rows } = await pool.query(
    `INSERT INTO activity_notifications
       (actor_id, actor_name, actor_role, module, module_label, entity_type, entity_id,
        action, kind, title, message, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
     RETURNING *`,
    [
      activity.actorId,
      activity.actorName,
      activity.actorRole,
      activity.module,
      activity.moduleLabel,
      activity.entityType,
      activity.entityId,
      activity.action,
      activity.kind,
      activity.title,
      activity.message,
      JSON.stringify(activity.details || {}),
    ]
  );

  const notification = toCamelActivityNotification(rows[0]);
  try {
    syncService.notifyNotification({ action: 'activity', notification });
  } catch (err) {
    console.error('Aktivite bildirimi SSE ile iletilemedi:', err.message);
  }
  return notification;
}

module.exports = {
  MODULE_LABELS,
  buildActivity,
  toCamelActivityNotification,
  recordActivityFromRequest,
};
