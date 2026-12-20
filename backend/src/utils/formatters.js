// Veritabanı snake_case alanlarını API camelCase formatına dönüştürücü yardımcılar

function toCamelMaterial(m) {
  if (!m) return null;
  return {
    id: m.id,
    name: m.name,
    unit: m.unit,
    qty: parseFloat(m.qty) || 0,
    minQty: parseFloat(m.min_qty) || 0,
    unitCost: parseFloat(m.unit_cost) || 0,
    defaultSupplierId: m.default_supplier_id,
    defaultSupplierName: m.default_supplier_name || null,
    isLowStock: (parseFloat(m.qty) || 0) < (parseFloat(m.min_qty) || 0),
  };
}

function toCamelStockMovement(sm) {
  if (!sm) return null;
  return {
    id: sm.id,
    materialId: sm.material_id,
    materialName: sm.material_name || null,
    materialUnit: sm.material_unit || null,
    type: sm.type,
    qty: parseFloat(sm.qty) || 0,
    date: sm.date,
    userId: sm.user_id,
    userName: sm.user_name || null,
    reason: sm.reason || '',
    refPurchaseId: sm.ref_purchase_id || null,
    refMaintenanceId: sm.ref_maintenance_id || null,
    refFaultId: sm.ref_fault_id || null,
  };
}

function toCamelNeed(n) {
  if (!n) return null;
  return {
    id: n.id,
    materialId: n.material_id,
    name: n.name,
    qty: parseFloat(n.qty) || 0,
    estimatedPrice: parseFloat(n.estimated_price) || 0,
    supplierId: n.supplier_id,
    supplierName: n.supplier_name || null,
    note: n.note || '',
    status: n.status,
    requestedBy: n.requested_by,
    requestedByName: n.requested_by_name || null,
    requestedDate: n.requested_date,
  };
}

function toCamelSupplier(s) {
  if (!s) return null;
  return {
    id: s.id,
    name: s.name,
    contactPerson: s.contact_person || '',
    phone: s.phone || '',
    email: s.email || '',
    paymentTerms: s.payment_terms || '',
    address: s.address || '',
    notes: s.notes || '',
    createdAt: s.created_at,
  };
}

function toCamelPurchase(p) {
  if (!p) return null;
  return {
    id: p.id,
    materialId: p.material_id,
    materialName: p.material_name || null,
    materialUnit: p.material_unit || null,
    qty: parseFloat(p.qty) || 0,
    unitPrice: parseFloat(p.unit_price) || 0,
    totalPrice: parseFloat(p.total_price) || 0,
    supplierId: p.supplier_id,
    supplierName: p.supplier_name || p.supplier_text || null,
    supplierText: p.supplier_text || '',
    projectId: p.project_id,
    projectName: p.project_name || null,
    date: p.date,
    buyerId: p.buyer_id,
    buyerName: p.buyer_name || null,
    note: p.note || '',
  };
}

function toCamelMaintenance(r) {
  if (!r) return null;
  let rawChecklist = Array.isArray(r.checklist_results) ? r.checklist_results : [];
  if (rawChecklist.length === 0 && Array.isArray(r.group_checklist) && r.group_checklist.length > 0) {
    rawChecklist = r.group_checklist;
  }
  const checklistResults = rawChecklist.map(q => ({
    questionId: q.questionId || q.id,
    text: q.text,
    result: q.result || q.status || 'Uygun',
  }));
  return {
    id: r.id,
    trackingNo: r.tracking_no,
    assetId: r.asset_id,
    assetName: r.asset_name || null,
    assetCode: r.asset_code || null,
    groupId: r.group_id || null,
    groupName: r.group_name || null,
    dueDate: r.due_date,
    type: r.type,
    startDate: r.start_date,
    endDate: r.end_date,
    completedBy: r.completed_by,
    completedByName: r.completed_by_name || null,
    checklistResults,
    notes: r.notes || '',
    extraCost: parseFloat(r.extra_cost) || 0,
    materialsCost: parseFloat(r.materials_cost) || 0,
    totalCost: (parseFloat(r.extra_cost) || 0) + (parseFloat(r.materials_cost) || 0),
    usedMaterials: r.used_materials || [],
    attachments: r.attachments || [],
  };
}

function toCamelWorkOrder(w) {
  if (!w) return null;
  const open = ['Planlandı', 'Atandı', 'Devam Ediyor'].includes(w.status);
  const isOverdue = w.is_overdue === true || w.is_overdue === 'true';
  return {
    id: w.id,
    trackingNo: w.tracking_no,
    assetId: w.asset_id,
    assetName: w.asset_name || null,
    assetCode: w.asset_code || null,
    groupId: w.group_id || null,
    groupName: w.group_name || null,
    location: w.location || null,
    criticality: w.criticality || null,
    type: w.type,
    status: w.status,
    priority: w.priority,
    source: w.source,
    assignedTo: w.assigned_to || null,
    assignedToName: w.assigned_to_name || null,
    createdBy: w.created_by || null,
    createdByName: w.created_by_name || null,
    plannedDate: w.planned_date,
    dueDate: w.due_date || null,
    startedAt: w.started_at || null,
    completedAt: w.completed_at || null,
    cancelledAt: w.cancelled_at || null,
    cancelReason: w.cancel_reason || '',
    postponedCount: parseInt(w.postponed_count, 10) || 0,
    lastPostponedAt: w.last_postponed_at || null,
    checklist: Array.isArray(w.checklist) ? w.checklist : [],
    checklistResults: Array.isArray(w.checklist_results) ? w.checklist_results : [],
    notes: w.notes || '',
    maintenanceRecordId: w.maintenance_record_id || null,
    maintenanceTrackingNo: w.maintenance_tracking_no || null,
    isOpen: open,
    isOverdue: open && isOverdue,
    daysOverdue: parseInt(w.days_overdue, 10) || 0,
    createdAt: w.created_at || null,
    updatedAt: w.updated_at || null,
    events: w.events || undefined,
  };
}

function toCamelFault(f) {
  if (!f) return null;
  return {
    id: f.id,
    trackingNo: f.tracking_no,
    assetId: f.asset_id,
    projectId: f.project_id || null,
    projectName: f.project_name || null,
    projectTrackingNo: f.project_tracking_no || null,
    assetName: f.asset_name || null,
    assetCode: f.asset_code || null,
    location: f.location || null,
    title: f.title,
    description: f.description || '',
    reportedBy: f.reported_by,
    reportedByName: f.reported_by_name || null,
    reportedDate: f.reported_date,
    priority: f.priority,
    status: f.status,
    assignedTo: f.assigned_to,
    assignedToName: f.assigned_to_name || null,
    resolvedDate: f.resolved_date,
    notes: f.notes || '',
    externalServiceCost: parseFloat(f.external_service_cost) || 0,
    materialsCost: parseFloat(f.materials_cost) || 0,
    totalCost: (parseFloat(f.external_service_cost) || 0) + (parseFloat(f.materials_cost) || 0),
    usedMaterials: f.used_materials || [],
    attachments: f.attachments || [],
    approvalStatus: f.approval_status || null,
    approvalNote: f.approval_note || '',
    approvalDecidedAt: f.approval_decided_at || null,
    approvalDecidedByName: f.approval_decided_by_name || null,
  };
}

function toCamelFaultNotification(n) {
  if (!n) return null;
  return {
    id: n.id,
    faultId: n.fault_id,
    status: n.status,
    note: n.note || '',
    decidedBy: n.decided_by || null,
    decidedByName: n.decided_by_name || null,
    decidedAt: n.decided_at || null,
    readAt: n.read_at || null,
    createdAt: n.created_at,
    trackingNo: n.tracking_no || null,
    title: n.title || null,
    assetId: n.asset_id || null,
    assetName: n.asset_name || null,
    priority: n.priority || null,
    faultStatus: n.fault_status || null,
    reportedBy: n.reported_by || null,
    reportedByName: n.reported_by_name || null,
    reportedDate: n.reported_date || null,
  };
}

function toCamelInspection(r) {
  if (!r) return null;
  return {
    id: r.id,
    trackingNo: r.tracking_no,
    groupId: r.group_id,
    groupName: r.group_name || null,
    contractor: r.contractor || '',
    startDate: r.start_date,
    endDate: r.end_date,
    notes: r.notes || '',
    serviceCost: parseFloat(r.service_cost) || 0,
    completedBy: r.completed_by,
    completedByName: r.completed_by_name || null,
    assetIds: r.asset_ids || [],
    assets: r.assets || [],
    certificates: r.certificates || [],
  };
}

function toCamelExtMaint(r) {
  if (!r) return null;
  return {
    id: r.id,
    trackingNo: r.tracking_no,
    groupId: r.group_id,
    groupName: r.group_name || null,
    contractor: r.contractor || '',
    startDate: r.start_date,
    endDate: r.end_date,
    notes: r.notes || '',
    serviceCost: parseFloat(r.service_cost) || 0,
    completedBy: r.completed_by,
    completedByName: r.completed_by_name || null,
    assetIds: r.asset_ids || [],
    assets: r.assets || [],
    certificates: r.certificates || [],
  };
}

function toCamelCalibration(r) {
  if (!r) return null;
  return {
    id: r.id,
    trackingNo: r.tracking_no,
    groupId: r.group_id,
    groupName: r.group_name || null,
    contractor: r.contractor || '',
    startDate: r.start_date,
    endDate: r.end_date,
    notes: r.notes || '',
    serviceCost: parseFloat(r.service_cost) || 0,
    completedBy: r.completed_by,
    completedByName: r.completed_by_name || null,
    assetIds: r.asset_ids || [],
    assets: r.assets || [],
    certificates: r.certificates || [],
  };
}

function toCamelProject(p) {
  if (!p) return null;
  return {
    id: p.id,
    trackingNo: p.tracking_no,
    name: p.name,
    description: p.description || '',
    ownerUserId: p.owner_user_id,
    ownerUserName: p.owner_user_name || null,
    priority: p.priority,
    status: p.status,
    startDate: p.start_date,
    targetEndDate: p.target_end_date,
    actualEndDate: p.actual_end_date,
    budgetAmount: parseFloat(p.budget_amount) || 0,
    budget: parseFloat(p.budget_amount) || 0,
    createdDate: p.created_date,
    spentAmount: parseFloat(p.spent_amount) || 0,
    tasksCount: parseInt(p.tasks_count, 10) || 0,
    tasksCompletedCount: parseInt(p.tasks_completed_count, 10) || 0,
  };
}

function toCamelSettings(s) {
  if (!s) return null;
  return {
    companyName: s.company_name || 'Fabrika Adı',
    logoStorageKey: s.logo_storage_key || null,
    hasLogo: !!s.logo_data,
    logoMime: s.logo_mime || null,
    logoUpdatedAt: s.logo_updated_at ? new Date(s.logo_updated_at).toISOString() : null,
    footerNote: s.footer_note || '',
    pageSize: s.page_size || 'A4',
    orientation: s.orientation || 'portrait',
    maint: s.maint_settings || {},
    fault: s.fault_settings || {},
  };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(val) {
  return typeof val === 'string' && UUID_REGEX.test(val);
}

function safeUuid(val) {
  return isUuid(val) ? val : null;
}

function fmtDate(d) {
  if (!d) return null;
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
  if (d instanceof Date) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  const s = String(d);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return null;
}

module.exports = {
  isUuid,
  safeUuid,
  UUID_REGEX,
  fmtDate,
  toCamelMaterial,
  toCamelStockMovement,
  toCamelNeed,
  toCamelSupplier,
  toCamelPurchase,
  toCamelMaintenance,
  toCamelWorkOrder,
  toCamelFault,
  toCamelFaultNotification,
  toCamelInspection,
  toCamelExtMaint,
  toCamelCalibration,
  toCamelProject,
  toCamelSettings,
};

