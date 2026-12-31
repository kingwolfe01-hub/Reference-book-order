/**
 * 國小參考書 訂購與進銷管理系統 - Google Apps Script 後端 API (完整正式版 - 含自動寄送 PDF 電子收據)
 */

const SHEET_CATALOG    = '統一商品主檔';
const SHEET_ORDERS     = '單據主表';
const SHEET_DETAILS    = '單據明細表';
const SHEET_INV_LOG    = '庫存異動日誌';
const STORE_BCC_EMAIL  = 'kingwolfe01@gmail.com'; // 同步密件副本通知書坊（不需通知可改為 ''）
const WEB_ORDER_ID_REGEX = /\bWEB-\d{8}-\d{6}(?:-[A-Z0-9]{3})?\b/;

// ================= 管理員密碼與 Token 驗證 =================

function getConfiguredAdminPassword() {
  const props = PropertiesService.getScriptProperties();
  return String(props.getProperty('ADMIN_PASSWORD') || '').trim();
}

/**
 * 在 GAS 編輯器手動執行此函式以設定或更換管理員密碼（請勿將正式密碼提交至公開版本庫）
 */
function setAdminPassword(newPassword) {
  const pw = String(newPassword || '').trim();
  if (pw.length < 6) {
    throw new Error('管理員密碼長度至少須 6 個字元');
  }
  PropertiesService.getScriptProperties().setProperty('ADMIN_PASSWORD', pw);
  Logger.log('已成功更新 ADMIN_PASSWORD 指令碼屬性');
}

function handleAdminLogin(payload) {
  const inputPw = String((payload && payload.password) || '').trim();
  const realPw = getConfiguredAdminPassword();
  if (!realPw) {
    return {
      success: false,
      error: '尚未於 GAS 指令碼屬性設定 ADMIN_PASSWORD，請先在專案設定新增管理員密碼'
    };
  }
  if (!inputPw || inputPw !== realPw) {
    return { success: false, error: '管理員密碼錯誤' };
  }
  const token = 'TOK-' + Utilities.getUuid();
  CacheService.getScriptCache().put('ADMIN_TOKEN_' + token, 'VALID', 21600); // 6小時有效
  return { success: true, token: token };
}

function isValidAdminToken(token) {
  const t = String(token || '').trim();
  if (!t) return false;
  return CacheService.getScriptCache().get('ADMIN_TOKEN_' + t) === 'VALID';
}

function requireAdminAuth(token) {
  if (!isValidAdminToken(token)) {
    return { success: false, unauthorized: true, error: '管理員登入已過期或未授權，請重新登入' };
  }
  return null;
}

// ================= HTTP 入口路由 =================

function doGet(e) {
  try {
    const p = (e && e.parameter) ? e.parameter : {};
    const action = p.action || 'getCatalog';
    let result = {};

    if (action === 'getCatalog') {
      // 公開接口：僅回傳前台銷售書目，絕不回傳進貨折數與進貨單價
      result = { success: true, data: getPublicCatalogData() };
    } else if (action === 'getAdminCatalog') {
      const authErr = requireAdminAuth(p.adminToken);
      if (authErr) return jsonResponse(authErr);
      result = { success: true, data: getAdminCatalogData() };
    } else if (action === 'getOrders') {
      const authErr = requireAdminAuth(p.adminToken);
      if (authErr) return jsonResponse(authErr);
      result = { success: true, data: getOrdersData() };
    } else if (action === 'getOrdersByEmail') {
      // 雙重驗證：必須同時核對 Email 與連絡電話（完整或末 4 碼）
      result = { success: true, data: getOrdersByEmailAndPhoneData(p.email || '', p.phone || '') };
    } else if (action === 'getOrderDetail') {
      result = getOrderDetailAuthorized(p.orderId || '', p.adminToken || '', p.email || '', p.phone || '');
    } else {
      result = { success: false, error: '未知的 action: ' + action };
    }

    return jsonResponse(result);
  } catch (err) {
    return jsonResponse({ success: false, error: err.message });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    const payload = JSON.parse(e.postData.contents);
    const action = payload.action;
    let result = {};

    if (action === 'loginAdmin') {
      result = handleAdminLogin(payload);
    } else if (action === 'submitOnlineOrder') {
      result = handleSubmitOnlineOrder(payload);
    } else {
      // 以下所有操作皆強制驗證管理員 Token
      const authErr = requireAdminAuth(payload.adminToken);
      if (authErr) return jsonResponse(authErr);

      if (action === 'submitOrder') result = handleSubmitOrder(payload);
      else if (action === 'voidOrder') result = handleVoidOrder(payload);
      else if (action === 'receivePurchaseOrder') result = handleReceivePurchaseOrder(payload);
      else if (action === 'confirmShipment') result = handleConfirmShipment(payload);
      else if (action === 'markInvoiced') result = handleMarkInvoiced(payload);
      else if (action === 'voidInvoice') result = handleVoidInvoice(payload);
      else if (action === 'markArrived') result = handleMarkArrived(payload);
      else if (action === 'updatePaymentStatus') result = handleUpdatePaymentStatus(payload);
      else if (action === 'batchUpdatePaymentStatus') result = handleBatchUpdatePaymentStatus(payload);
      else if (action === 'updateCatalogBatch') result = handleUpdateCatalogBatch(payload);
      else if (action === 'addCatalogItem') result = handleAddCatalogItem(payload);
      else if (action === 'sendOrderNotification') result = handleSendOrderNotification(payload);
      else result = { success: false, error: '未知的 POST action: ' + action };
    }

    return jsonResponse(result);
  } catch (err) {
    return jsonResponse({ success: false, error: err.message });
  } finally {
    lock.releaseLock();
  }
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ================= 公開書單分段快取（支援超過 100KB 的書目） =================

const PUBLIC_CATALOG_CACHE_KEY = 'PUBLIC_CATALOG_V1';
const PUBLIC_CATALOG_CACHE_TTL = 600; // 10 分鐘

function putJsonCache_(baseKey, data, ttlSec) {
  try {
    const cache = CacheService.getScriptCache();
    const raw = JSON.stringify(data);
    const chunkSize = 90000;
    const chunks = [];
    for (let i = 0; i < raw.length; i += chunkSize) {
      chunks.push(raw.slice(i, i + chunkSize));
    }
    const entries = {};
    entries[baseKey + '_META'] = String(chunks.length);
    for (let i = 0; i < chunks.length; i++) {
      entries[baseKey + '_' + i] = chunks[i];
    }
    cache.putAll(entries, ttlSec);
  } catch (err) {
    Logger.log('寫入書單快取失敗（不影響正常回傳）：' + err.message);
  }
}

function getJsonCache_(baseKey) {
  try {
    const cache = CacheService.getScriptCache();
    const countStr = cache.get(baseKey + '_META');
    if (!countStr) return null;
    const count = parseInt(countStr, 10) || 0;
    if (count <= 0) return null;
    const keys = [];
    for (let i = 0; i < count; i++) keys.push(baseKey + '_' + i);
    const map = cache.getAll(keys);
    let raw = '';
    for (let i = 0; i < count; i++) {
      const part = map[baseKey + '_' + i];
      if (part === undefined || part === null) return null;
      raw += part;
    }
    return JSON.parse(raw);
  } catch (err) {
    return null;
  }
}

function clearPublicCatalogCache_() {
  try {
    const cache = CacheService.getScriptCache();
    const countStr = cache.get(PUBLIC_CATALOG_CACHE_KEY + '_META');
    const keys = [PUBLIC_CATALOG_CACHE_KEY + '_META'];
    const count = parseInt(countStr, 10) || 0;
    for (let i = 0; i < Math.max(count, 5); i++) {
      keys.push(PUBLIC_CATALOG_CACHE_KEY + '_' + i);
    }
    cache.removeAll(keys);
  } catch (err) {
    Logger.log('清除書單快取失敗：' + err.message);
  }
}

// ================= 電話驗證輔助函式（防吃零寬容比對） =================

function normalizePhoneDigits(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  // 若為 9 碼且以 9 開頭（台灣手機 09xxxxxxxx 被試算表吃掉開頭 0），自動補回 0
  if (digits.length === 9 && digits.startsWith('9')) {
    digits = '0' + digits;
  }
  return digits;
}

function verifyPhoneMatch(storedPhone, inputPhone) {
  const sDigits = normalizePhoneDigits(storedPhone);
  const iDigits = normalizePhoneDigits(inputPhone);
  if (!sDigits || iDigits.length < 4) return false;
  if (sDigits === iDigits) return true;
  if (iDigits.length === 4 && sDigits.endsWith(iDigits)) return true;
  return false;
}

// ================= 來源單號精確比對輔助函式 =================

function getSourceOrderId_(orderRow) {
  // 優先讀取專用「來源單號」欄位（第 14 欄，index 13）
  const dedicated = String((orderRow && orderRow[13]) || '').trim();
  if (dedicated) return dedicated;
  // 相容舊資料：精確擷取完整單號格式，絕不做子字串 includes 比對
  const note = String((orderRow && orderRow[5]) || '');
  const target = String((orderRow && orderRow[3]) || '');
  const m = (`${note} ${target}`).match(WEB_ORDER_ID_REGEX);
  return m ? m[0] : '';
}

// ================= 自動進度對帳校正 =================

function reconcileOrderStatuses(orderSheet) {
  if (!orderSheet || orderSheet.getLastRow() <= 1) return;
  const values = orderSheet.getDataRange().getValues();

  const poMap = {}; // webId -> { id, status }
  const soMap = {}; // webId -> { id, status, paymentStatus }

  for (let i = 1; i < values.length; i++) {
    const id = String(values[i][0] || '').trim();
    const type = String(values[i][2] || '').trim();
    const target = String(values[i][3] || '');
    const note = String(values[i][5] || '');
    const status = String(values[i][6] || '').trim();
    const payStatus = String(values[i][12] || '').trim();

    if (status === '作廢' || status === '已取消') continue;

    const webId = getSourceOrderId_(values[i]);
    if (!webId) continue;

    if (type === '進貨') {
      poMap[webId] = { id: id, status: status };
    }
    if (type === '銷貨') {
      soMap[webId] = { id: id, status: status, paymentStatus: payStatus };
    }
  }

  let anyNoteChanged = false;
  let anyStatusChanged = false;
  const noteCol = [];
  const statusCol = [];

  for (let i = 1; i < values.length; i++) {
    const id = String(values[i][0] || '').trim();
    const type = String(values[i][2] || '').trim();
    const oldNote = String(values[i][5] || '').trim();
    const curStatus = String(values[i][6] || '').trim();
    const curPay = String(values[i][12] || '').trim();

    if (type !== '線上訂單' || curStatus === '作廢' || curStatus === '已取消') {
      noteCol.push([values[i][5]]);
      statusCol.push([values[i][6]]);
      continue;
    }

    let targetStatus = '待處理';
    const so = soMap[id];
    const po = poMap[id];

    if (so) {
      if (so.status === '已收款' || so.paymentStatus === '已收款' || curPay === '已收款') {
        targetStatus = '已收款';
      } else if (so.status === '已開票') {
        targetStatus = '已開票';
      } else if (so.status === '已出貨' || so.status === '正常') {
        targetStatus = '已出貨';
      } else {
        targetStatus = '已轉銷貨';
      }
    } else if (po) {
      if (po.status === '已到貨' || curStatus === '已到貨') {
        targetStatus = '已到貨';
      } else {
        targetStatus = '已轉進貨';
      }
    }

    let newNote = oldNote;
    if (po && !newNote.includes(po.id)) {
      newNote = `${newNote} [已轉進貨 ${po.id}]`.trim();
    }
    if (so && !newNote.includes(so.id)) {
      newNote = `${newNote} [已轉銷貨 ${so.id}]`.trim();
    }

    if (curStatus !== targetStatus) {
      anyStatusChanged = true;
      statusCol.push([targetStatus]);
    } else {
      statusCol.push([values[i][6]]);
    }
    if (newNote !== oldNote) {
      anyNoteChanged = true;
      noteCol.push([newNote]);
    } else {
      noteCol.push([values[i][5]]);
    }
  }

  if (anyNoteChanged && noteCol.length > 0) {
    orderSheet.getRange(2, 6, noteCol.length, 1).setValues(noteCol);
  }
  if (anyStatusChanged && statusCol.length > 0) {
    orderSheet.getRange(2, 7, statusCol.length, 1).setValues(statusCol);
  }
}

// ================= 讀取函式（公開與管理權限分離） =================

function normalizeSemesterLabel_(raw) {
  const s = String(raw || '').trim();
  if (!s) return '115(二)';
  if (['2026下', '2026(下)', '2026-2', '115下', '115(下)', '115-2'].includes(s)) {
    return '115(二)';
  }
  return s;
}

function getPublicCatalogData() {
  const cached = getJsonCache_(PUBLIC_CATALOG_CACHE_KEY);
  if (cached) return cached;

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CATALOG);
  const values = sheet.getDataRange().getDisplayValues();
  if (values.length <= 1) return [];
  const list = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (!r[0]) continue;
    list.push({
      sku: r[0], semester: normalizeSemesterLabel_(r[1]), publisher: r[2], version: r[3],
      grade: r[4], subject: r[5], category: r[6], target: r[7],
      name: r[8],
      price: Number(String(r[13] || '0').replace(/,/g, '')) || 0,
      discount: Number(r[17]) || 100,
      nonReturnable: String(r[16] || '').includes('不可退貨')
    });
  }
  putJsonCache_(PUBLIC_CATALOG_CACHE_KEY, list, PUBLIC_CATALOG_CACHE_TTL);
  return list;
}

function getAdminCatalogData() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CATALOG);
  const values = sheet.getDataRange().getDisplayValues();
  if (values.length <= 1) return [];
  const list = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (!r[0]) continue;
    list.push({
      sku: r[0], semester: normalizeSemesterLabel_(r[1]), publisher: r[2], version: r[3],
      grade: r[4], subject: r[5], category: r[6], target: r[7],
      name: r[8], pubCode: r[9], barcode: r[10], subBarcode: r[11],
      taxType: r[12],
      price: Number(String(r[13] || '0').replace(/,/g, '')) || 0,
      currentStock: Number(String(r[14] || '0').replace(/,/g, '')) || 0,
      safeStock: Number(String(r[15] || '0').replace(/,/g, '')) || 0,
      note: r[16] || '',
      discount: Number(r[17]) || 100,
      purchaseDiscount: r[18] !== '' ? (Number(r[18]) || 100) : '',
      purchasePrice: Number(String(r[19] || '0').replace(/,/g, '')) || 0
    });
  }
  return list;
}

function buildProfitByOrderMap(ss) {
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  const detSheet = ss.getSheetByName(SHEET_DETAILS);
  const costMap = {};
  if (catSheet && catSheet.getLastRow() > 1) {
    const catVals = catSheet.getDataRange().getDisplayValues();
    for (let i = 1; i < catVals.length; i++) {
      costMap[String(catVals[i][0])] = Number(String(catVals[i][19] || '0').replace(/,/g, '')) || 0;
    }
  }
  const orderCostMap = {};
  if (detSheet && detSheet.getLastRow() > 1) {
    const detVals = detSheet.getDataRange().getDisplayValues();
    for (let i = 1; i < detVals.length; i++) {
      const oid = String(detVals[i][0] || '').trim();
      const sku = String(detVals[i][1] || '').trim();
      const qty = Number(detVals[i][6]) || 0;
      if (!oid) continue;
      // 優先讀取明細第 13 欄鎖定的當下進貨成本，舊資料則回退使用商品主檔現行成本
      const lockedCost = Number(String(detVals[i][12] || '0').replace(/,/g, '')) || 0;
      const unitCost = lockedCost > 0 ? lockedCost : (costMap[sku] || 0);
      orderCostMap[oid] = (orderCostMap[oid] || 0) + (unitCost * qty);
    }
  }
  return orderCostMap;
}

function parseOrderRow(r, orderCostMap) {
  const orderId = r[0];
  const targetName = r[3] || '';
  const customerName = targetName.includes(' (') ? targetName.split(' (')[0] : targetName;
  const finalTotal = Number(String(r[8] || '0').replace(/,/g, '')) || 0;
  const estCost = (orderCostMap && orderCostMap[orderId]) ? orderCostMap[orderId] : 0;
  const estProfit = (finalTotal > 0 && estCost > 0) ? (finalTotal - estCost) : 0;

  return {
    orderId: orderId,
    dateTime: r[1],
    type: r[2],
    targetName: targetName,
    customerName: customerName,
    totalQty: Number(r[4]) || 0,
    note: r[5],
    status: r[6],
    origTotal: Number(String(r[7] || '0').replace(/,/g, '')) || 0,
    finalTotal: finalTotal,
    contactPerson: r[9] || '',
    phone: r[10] || '',
    email: r[11] || '',
    paymentStatus: r[12] || '',
    sourceOrderId: String(r[13] || '').trim(),
    estCost: estCost,
    estProfit: estProfit
  };
}

/**
 * 供管理者手動於試算表直接修改資料後，在 GAS 編輯器執行一次完整狀態對帳（含併發鎖保護）
 */
function manualReconcileOrderStatuses() {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ORDERS);
    reconcileOrderStatuses(sheet);
  } finally {
    lock.releaseLock();
  }
}

function getOrdersData() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_ORDERS);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  const orderCostMap = buildProfitByOrderMap(ss);
  const values = sheet.getDataRange().getDisplayValues();
  const list = [];
  for (let i = values.length - 1; i >= 1; i--) {
    const r = values[i];
    if (!r[0]) continue;
    list.push(parseOrderRow(r, orderCostMap));
  }
  return list;
}

function getOrdersByEmailAndPhoneData(email, phone) {
  const targetEmail = String(email || '').trim().toLowerCase();
  const targetPhone = String(phone || '').trim();
  if (!targetEmail || !targetEmail.includes('@') || targetPhone.replace(/\D/g, '').length < 4) {
    return [];
  }

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ORDERS);
  if (!sheet || sheet.getLastRow() <= 1) return [];

  const values = sheet.getDataRange().getDisplayValues();
  const list = [];
  for (let i = values.length - 1; i >= 1; i--) {
    const r = values[i];
    if (!r[0]) continue;
    const rowType = String(r[2] || '').trim();
    const rowEmail = String(r[11] || '').trim().toLowerCase();
    const rowPhone = String(r[10] || '').trim();
    if (rowType === '線上訂單' && rowEmail === targetEmail && verifyPhoneMatch(rowPhone, targetPhone)) {
      list.push(parseOrderRow(r, null));
    }
  }
  return list;
}

function getOrderDetailAuthorized(orderId, adminToken, email, phone) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const detailSheet = ss.getSheetByName(SHEET_DETAILS);
  if (!orderSheet || !detailSheet || orderSheet.getLastRow() <= 1) {
    return { success: true, data: [] };
  }

  const isAdmin = isValidAdminToken(adminToken);
  const orderVals = orderSheet.getDataRange().getDisplayValues();
  let targetOrderRow = null;

  const linkedPoIds = [];
  const linkedSoIds = [];

  for (let i = 1; i < orderVals.length; i++) {
    const r = orderVals[i];
    const oid = String(r[0] || '').trim();
    const type = String(r[2] || '').trim();
    const target = String(r[3] || '');
    const note = String(r[5] || '');
    const status = String(r[6] || '').trim();

    if (oid === orderId) targetOrderRow = r;

    if (orderId.startsWith('WEB-') && status !== '作廢' && status !== '已取消') {
      if (getSourceOrderId_(r) === orderId) {
        if (type === '進貨') linkedPoIds.push(oid);
        if (type === '銷貨') linkedSoIds.push(oid);
      }
    }
  }

  if (!targetOrderRow) {
    return { success: false, error: '找不到指定的單據編號' };
  }

  if (!isAdmin) {
    const rowType = String(targetOrderRow[2] || '').trim();
    const rowEmail = String(targetOrderRow[11] || '').trim().toLowerCase();
    const rowPhone = String(targetOrderRow[10] || '').trim();
    if (rowType !== '線上訂單' ||
        rowEmail !== String(email || '').trim().toLowerCase() ||
        !verifyPhoneMatch(rowPhone, phone)) {
      return { success: false, unauthorized: true, error: '訂單驗證失敗，請確認 Email 與連絡電話是否正確' };
    }
  }

  const detVals = detailSheet.getDataRange().getDisplayValues();
  const poQtyBySku = {};
  const soQtyBySku = {};

  if (orderId.startsWith('WEB-')) {
    for (let i = 1; i < detVals.length; i++) {
      const oid = String(detVals[i][0] || '').trim();
      const sku = String(detVals[i][1] || '').trim();
      const qty = Number(detVals[i][6]) || 0;
      if (linkedPoIds.includes(oid)) poQtyBySku[sku] = (poQtyBySku[sku] || 0) + qty;
      if (linkedSoIds.includes(oid)) soQtyBySku[sku] = (soQtyBySku[sku] || 0) + qty;
    }
  }

  const items = [];
  for (let i = 1; i < detVals.length; i++) {
    const r = detVals[i];
    if (r[0] === orderId) {
      const sku = r[1];
      const qty = Number(r[6]) || 0;
      const price = Number(String(r[7] || '0').replace(/,/g, '')) || 0;
      const discount = Number(r[8]) || 100;
      const unitPrice = r[9] !== '' ? (Number(String(r[9]).replace(/,/g, '')) || 0) : Math.round(price * discount / 100);
      const subTotal = r[10] !== '' ? (Number(String(r[10]).replace(/,/g, '')) || 0) : (unitPrice * qty);
      const receivedQty = Number(r[11]) || 0;
      const unitCost = Number(String(r[12] || '0').replace(/,/g, '')) || 0;
      items.push({
        orderId: r[0], sku: sku, publisher: r[2], grade: r[3],
        subject: r[4], name: r[5], qty: qty, price: price,
        discount: discount, unitPrice: unitPrice, subTotal: subTotal,
        receivedQty: receivedQty,
        unitCost: unitCost,
        convertedPoQty: poQtyBySku[sku] || 0,
        convertedSoQty: soQtyBySku[sku] || 0
      });
    }
  }
  return { success: true, data: items };
}

// ================= 庫存異動與日誌引擎 =================

function applyStockMovement(ss, orderId, moveType, itemsWithQty, memo) {
  const signMap = { '進貨': 1, '客退': 1, '銷貨': -1, '廠退': -1 };
  const sign = signMap[moveType];
  if (!sign) return;

  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  const logSheet = ss.getSheetByName(SHEET_INV_LOG);
  if (!catSheet) return;

  const catVals = catSheet.getDataRange().getValues();
  const rowMap = {};
  for (let i = 1; i < catVals.length; i++) {
    rowMap[String(catVals[i][0]).trim()] = i;
  }

  const nowStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
  const logRows = [];
  let stockChanged = false;

  itemsWithQty.forEach(it => {
    const idx = rowMap[String(it.sku || '').trim()];
    if (idx === undefined) return;
    const beforeQty = Number(catVals[idx][14]) || 0;
    const delta = sign * (Number(it.qty) || 0);
    const afterQty = beforeQty + delta;

    catVals[idx][14] = afterQty;
    stockChanged = true;

    logRows.push([
      nowStr, orderId, moveType, it.sku, catVals[idx][8],
      beforeQty, delta, afterQty, memo || ''
    ]);
  });

  if (stockChanged && catVals.length > 1) {
    const stockCol = [];
    for (let i = 1; i < catVals.length; i++) {
      stockCol.push([catVals[i][14]]);
    }
    catSheet.getRange(2, 15, stockCol.length, 1).setValues(stockCol);
  }

  if (logSheet && logRows.length > 0) {
    logSheet.getRange(logSheet.getLastRow() + 1, 1, logRows.length, logRows[0].length)
      .setValues(logRows);
  }
}

// ================= 寫入與商品主檔維護 =================

function generateOrderId(type) {
  const prefixMap = {
    '銷貨': 'SO', '進貨': 'PO', '客退': 'CR', '廠退': 'PR', '線上訂單': 'WEB'
  };
  const prefix = prefixMap[type] || 'TX';
  const now = new Date();
  const suffix = Utilities.getUuid().replace(/-/g, '').substring(0, 3).toUpperCase();
  return `${prefix}-${Utilities.formatDate(now, 'Asia/Taipei', 'yyyyMMdd-HHmmss')}-${suffix}`;
}

function buildOrderRowsAndTotals(orderId, items, catData, skuMap, isPurchase, allowCustomUnitPrice) {
  let totalQty = 0;
  let origTotal = 0;
  let finalTotal = 0;
  const detailRows = [];
  const stockItems = [];

  const skuTotalQtyMap = {};
  items.forEach(item => {
    let qty = parseInt(item.qty, 10) || 0;
    if (qty <= 0) return;
    const skuKey = String(item.sku || '').trim();
    skuTotalQtyMap[skuKey] = (skuTotalQtyMap[skuKey] || 0) + qty;
    if (skuTotalQtyMap[skuKey] > 999) throw new Error('同商品單次累計數量不可超過 999 本：' + skuKey);

    const rowIdx = skuMap[item.sku];
    if (rowIdx === undefined) throw new Error('找不到商品編號: ' + item.sku);
    const row = catData[rowIdx];

    const price = Math.max(0, Number(row[13]) || 0);
    const defaultDisc = isPurchase
      ? (row[18] !== '' ? (Number(row[18]) || 100) : 100)
      : (Number(row[17]) || 100);

    let disc = defaultDisc;
    if (allowCustomUnitPrice && item.discount !== undefined) {
      const d = Number(item.discount);
      if (d >= 1 && d <= 100) disc = d;
    }

    let unitPrice = 0;
    if (allowCustomUnitPrice && item.unitPrice !== undefined && Number(item.unitPrice) > 0) {
      unitPrice = Math.min(9999, Math.round(Number(item.unitPrice)));
    } else if (isPurchase && price <= 0 && Number(row[19]) > 0) {
      unitPrice = Number(row[19]);
    } else {
      unitPrice = Math.round(price * disc / 100);
    }

    // 鎖定建立單據當下的進貨單位成本（供未來歷史毛利精準計算，不受日後調價影響）
    let lockedUnitCost = Number(row[19]) || 0;
    if (lockedUnitCost <= 0 && price > 0 && row[18] !== '') {
      lockedUnitCost = Math.round(price * (Number(row[18]) || 100) / 100);
    }

    const subTotal = unitPrice * qty;

    totalQty += qty;
    origTotal += price * qty;
    finalTotal += subTotal;

    // 13 欄：1..11 基本明細 + 第 12 欄已到貨數(預設 0) + 第 13 欄當下鎖定進貨單位成本
    detailRows.push([
      orderId, item.sku, row[2], row[4], row[5], row[8],
      qty, price, disc, unitPrice, subTotal, 0, lockedUnitCost
    ]);
    stockItems.push({ sku: item.sku, qty: qty });
  });

  return { totalQty, origTotal, finalTotal, detailRows, stockItems };
}

function handleSubmitOnlineOrder(payload) {
  const reqId = String(payload.requestId || '').trim();
  const cache = CacheService.getScriptCache();
  if (reqId) {
    const cached = cache.get('IDEMP_' + reqId);
    if (cached) return JSON.parse(cached);
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const detailSheet = ss.getSheetByName(SHEET_DETAILS);

  const customerName = String(payload.customerName || '').trim();
  const contactPerson = String(payload.contactPerson || '').trim();
  const phone = String(payload.phone || '').trim();
  const email = String(payload.email || '').trim();
  if (!customerName || !contactPerson || !phone || !email.includes('@')) {
    throw new Error('客戶名稱、聯絡人、連絡電話與正確 Email 為必填欄位');
  }

  const targetName = `${customerName} (${contactPerson} / ${phone})`;
  const note = String(payload.note || '').trim();
  const items = payload.items || [];
  if (!items.length) throw new Error('訂單明細不可為空');

  const nowStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
  const orderId = generateOrderId('線上訂單');

  const catData = catSheet.getDataRange().getValues();
  const skuMap = {};
  for (let i = 1; i < catData.length; i++) skuMap[String(catData[i][0])] = i;

  const built = buildOrderRowsAndTotals(orderId, items, catData, skuMap, false, false);
  if (built.totalQty <= 0) throw new Error('訂購總本數必須大於 0');

  // 先將 K 欄設為純文字格式（@）後直接寫入電話，確保開頭 0 不消失且不殘留多餘單引號
  const newRowIndex = orderSheet.getLastRow() + 1;
  orderSheet.getRange(newRowIndex, 11).setNumberFormat('@');
  orderSheet.getRange(newRowIndex, 1, 1, 14).setValues([[
    orderId, nowStr, '線上訂單', targetName,
    built.totalQty, note, '待處理', built.origTotal, built.finalTotal,
    contactPerson, phone, email, '未收款', ''
  ]]);

  if (built.detailRows.length > 0) {
    detailSheet.getRange(detailSheet.getLastRow() + 1, 1, built.detailRows.length, built.detailRows[0].length)
      .setValues(built.detailRows);
  }

  // 自動寄送電子收據與 PDF 附件（包在 try/catch 內，寄信異常不影響訂單成立）
  let emailSent = false;
  try {
    sendOnlineOrderReceiptEmail(orderId, nowStr, payload, catData);
    emailSent = true;
  } catch (mailErr) {
    Logger.log('寄送收據 Email 失敗：' + mailErr.message);
  }

  const resObj = {
    success: true, orderId: orderId, dateTime: nowStr,
    totalQty: built.totalQty, origTotal: built.origTotal, finalTotal: built.finalTotal,
    emailSent: emailSent
  };
  if (reqId) cache.put('IDEMP_' + reqId, JSON.stringify(resObj), 600);
  return resObj;
}

function handleSubmitOrder(payload) {
  const reqId = String(payload.requestId || '').trim();
  const cache = CacheService.getScriptCache();
  if (reqId) {
    const cached = cache.get('IDEMP_' + reqId);
    if (cached) return JSON.parse(cached);
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const detailSheet = ss.getSheetByName(SHEET_DETAILS);

  const type = payload.type;
  const isPurchase = (type === '進貨' || type === '廠退');
  const targetName = String(payload.targetName || '').trim();
  const note = String(payload.note || '').trim();
  const items = payload.items || [];
  const noteMatch = (`${note} ${targetName}`).match(WEB_ORDER_ID_REGEX);
  const effectiveSourceId = payload.sourceOrderId || (noteMatch ? noteMatch[0] : '');

  if (!items.length) throw new Error('明細不可為空');

  const nowStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
  const orderId = generateOrderId(type);

  const catData = catSheet.getDataRange().getValues();
  const skuMap = {};
  for (let i = 1; i < catData.length; i++) skuMap[String(catData[i][0])] = i;

  // 若關聯線上訂單，強制驗證單向狀態流、單次轉單、數量上限與庫存/定價規則
  let sourceRowIdx = -1;
  let sourceShortageNote = '';
  if (effectiveSourceId && (type === '進貨' || type === '銷貨')) {
    const ordVals = orderSheet.getDataRange().getValues();
    let srcStatus = '';
    for (let i = 1; i < ordVals.length; i++) {
      const oid = String(ordVals[i][0] || '').trim();
      const otype = String(ordVals[i][2] || '').trim();
      const ostatus = String(ordVals[i][6] || '').trim();
      const onote = String(ordVals[i][5] || '');
      const otarget = String(ordVals[i][3] || '');
      if (oid === effectiveSourceId) {
        sourceRowIdx = i;
        srcStatus = ostatus;
      }
      if (oid !== effectiveSourceId && otype === type && ostatus !== '作廢' && ostatus !== '已取消') {
        if (getSourceOrderId_(ordVals[i]) === effectiveSourceId) {
          throw new Error(`訂單 ${effectiveSourceId} 已轉過${type}單（${oid}），同一訂單僅限轉單一次`);
        }
      }
    }
    if (sourceRowIdx === -1) throw new Error('找不到來源線上訂單：' + effectiveSourceId);

    if (type === '進貨' && srcStatus !== '待處理') {
      throw new Error(`來源訂單狀態為「${srcStatus}」，僅「待處理」訂單可轉進貨單`);
    }
    if (type === '銷貨' && srcStatus !== '已到貨') {
      throw new Error(`來源訂單狀態為「${srcStatus}」，須先完成到貨入庫（「已到貨」）才可轉銷貨單`);
    }

    // 核對來源訂單各品項數量上限
    const detVals = detailSheet.getDataRange().getValues();
    const srcQtyMap = {};
    let srcTotalQty = 0;
    for (let i = 1; i < detVals.length; i++) {
      if (String(detVals[i][0] || '').trim() === effectiveSourceId) {
        const s = String(detVals[i][1] || '').trim();
        const q = Number(detVals[i][6]) || 0;
        srcQtyMap[s] = (srcQtyMap[s] || 0) + q;
        srcTotalQty += q;
      }
    }

    // 先依 SKU 加總所有列數量，防止同 SKU 拆多列繞過上限
    const reqSkuTotal = {};
    let reqTotalQty = 0;
    items.forEach(it => {
      const q = parseInt(it.qty, 10) || 0;
      if (q <= 0) return;
      const s = String(it.sku || '').trim();
      reqSkuTotal[s] = (reqSkuTotal[s] || 0) + q;
      reqTotalQty += q;
    });
    Object.keys(reqSkuTotal).forEach(s => {
      const maxQ = srcQtyMap[s] || 0;
      if (reqSkuTotal[s] > maxQ) {
        throw new Error(`品項 ${s} 累計數量（${reqSkuTotal[s]}）不可超過原訂單數量（${maxQ}）`);
      }
    });

    if (type === '進貨' && reqTotalQty < srcTotalQty) {
      sourceShortageNote = `[進貨差額：缺 ${srcTotalQty - reqTotalQty} 本]`;
    }
  }

  // 退貨單（客退 / 廠退）強制攔截「不可退貨」商品
  if (type === '客退' || type === '廠退') {
    items.forEach(it => {
      const q = parseInt(it.qty, 10) || 0;
      if (q <= 0) return;
      const s = String(it.sku || '').trim();
      const rIdx = skuMap[s];
      if (rIdx === undefined) throw new Error('找不到商品：' + s);
      const row = catData[rIdx];
      if (String(row[16] || '').includes('不可退貨')) {
        throw new Error(`商品「${row[8]}」為不可退貨商品，禁止建立${type}單`);
      }
    });
  }

  // 銷貨單與廠退單嚴格驗證：先依 SKU 加總數量，再驗定價與庫存上限
  if (type === '銷貨' || type === '廠退') {
    const outSkuTotal = {};
    items.forEach(it => {
      const q = parseInt(it.qty, 10) || 0;
      if (q <= 0) return;
      const s = String(it.sku || '').trim();
      outSkuTotal[s] = (outSkuTotal[s] || 0) + q;
    });
    Object.keys(outSkuTotal).forEach(s => {
      const q = outSkuTotal[s];
      const rIdx = skuMap[s];
      if (rIdx === undefined) throw new Error('找不到商品：' + s);
      const row = catData[rIdx];
      const price = Number(row[13]) || 0;
      const stock = Number(row[14]) || 0;
      if (type === '銷貨' && price <= 0) {
        throw new Error(`商品「${row[8]}」尚未設定定價，禁止轉銷貨`);
      }
      if (q > stock) {
        throw new Error(`商品「${row[8]}」目前庫存僅 ${stock} 本，不足以${type} ${q} 本`);
      }
    });
  }

  const built = buildOrderRowsAndTotals(orderId, items, catData, skuMap, isPurchase, true);
  if (built.totalQty <= 0) throw new Error('單據總本數必須大於 0');

  let finalNote = (effectiveSourceId && !note.includes(effectiveSourceId))
    ? `${note} [關聯 ${effectiveSourceId}]`.trim()
    : note;
  if (sourceShortageNote) finalNote = `${finalNote} ${sourceShortageNote}`.trim();

  let defaultPay = '';
  let initialStatus = '正常';
  if (type === '進貨') {
    defaultPay = '未付款';
    initialStatus = '未到貨'; // 進貨單建立時不加庫存，須確認到貨才入庫
  } else if (type === '銷貨') {
    defaultPay = '未收款';
    initialStatus = '待出貨'; // 銷貨單建立後須點確認出貨才扣庫存
  } else if (type === '廠退') {
    defaultPay = '未退款';
  }

  orderSheet.appendRow([
    orderId, nowStr, type, targetName,
    built.totalQty, finalNote, initialStatus, built.origTotal, built.finalTotal,
    '', '', '', defaultPay, effectiveSourceId || ''
  ]);
  if (built.detailRows.length > 0) {
    detailSheet.getRange(detailSheet.getLastRow() + 1, 1, built.detailRows.length, built.detailRows[0].length)
      .setValues(built.detailRows);
  }

  // 若進貨有差額，同步寫入來源 WEB 訂單備註
  if (sourceRowIdx !== -1 && sourceShortageNote) {
    const oldSrcNote = String(orderSheet.getRange(sourceRowIdx + 1, 6).getValue() || '').trim();
    if (!oldSrcNote.includes(sourceShortageNote)) {
      orderSheet.getRange(sourceRowIdx + 1, 6).setValue(`${oldSrcNote} ${sourceShortageNote}`.trim());
    }
  }

  // 退貨單（客退 / 廠退）立即異動庫存；進貨單改由「到貨入庫」、銷貨單改由「確認出貨」異動庫存
  if (type === '客退' || type === '廠退') {
    applyStockMovement(ss, orderId, type, built.stockItems, `${targetName}${finalNote ? ' / ' + finalNote : ''}`);
  }

  reconcileOrderStatuses(orderSheet);
  const resObj = {
    success: true, orderId: orderId, dateTime: nowStr, status: initialStatus,
    totalQty: built.totalQty, origTotal: built.origTotal, finalTotal: built.finalTotal
  };
  if (reqId) cache.put('IDEMP_' + reqId, JSON.stringify(resObj), 600);
  return resObj;
}

// ================= 到貨入庫（支援分批）、確認出貨、開票與發票作廢 =================

function handleReceivePurchaseOrder(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const detailSheet = ss.getSheetByName(SHEET_DETAILS);
  const orderId = String(payload.orderId || '').trim();
  const receivedItems = payload.receivedItems || [];
  const memoNote = String(payload.note || '').trim();

  if (!orderId || !receivedItems.length) throw new Error('請輸入到貨品項與數量');

  const ordVals = orderSheet.getDataRange().getValues();
  let ordRowIdx = -1;
  for (let i = 1; i < ordVals.length; i++) {
    if (String(ordVals[i][0] || '').trim() === orderId) {
      ordRowIdx = i;
      break;
    }
  }
  if (ordRowIdx === -1) throw new Error('找不到進貨單：' + orderId);
  if (String(ordVals[ordRowIdx][2] || '').trim() !== '進貨') throw new Error('此單據非進貨單');
  const curStatus = String(ordVals[ordRowIdx][6] || '').trim();
  if (!['未到貨', '部分到貨', '正常'].includes(curStatus)) {
    throw new Error(`進貨單狀態為「${curStatus}」，無法執行到貨入庫`);
  }

  // 同 SKU 加總，不覆寫
  const recvMap = {};
  receivedItems.forEach(it => {
    const q = parseInt(it.receiveQty, 10) || 0;
    if (q <= 0) return;
    const s = String(it.sku || '').trim();
    if (!s) return;
    recvMap[s] = (recvMap[s] || 0) + q;
  });

  const detVals = detailSheet.getDataRange().getValues();
  const poRows = [];
  const totalRemBySku = {};
  const nameBySku = {};

  for (let i = 1; i < detVals.length; i++) {
    if (String(detVals[i][0] || '').trim() !== orderId) continue;
    const sku = String(detVals[i][1] || '').trim();
    const ordQty = Number(detVals[i][6]) || 0;
    const prevRecv = Number(detVals[i][11]) || 0;
    const rem = Math.max(0, ordQty - prevRecv);
    poRows.push({ rowIdx: i, sku: sku, name: detVals[i][5], ordQty: ordQty, prevRecv: prevRecv, rem: rem });
    totalRemBySku[sku] = (totalRemBySku[sku] || 0) + rem;
    nameBySku[sku] = detVals[i][5];
  }

  // 先驗證所有請求入庫的 SKU 皆存在於進貨單且未超過總未到貨數
  Object.keys(recvMap).forEach(sku => {
    if (totalRemBySku[sku] === undefined) {
      throw new Error(`進貨單 ${orderId} 中找不到品項：${sku}`);
    }
    if (recvMap[sku] > totalRemBySku[sku]) {
      throw new Error(`品項 ${nameBySku[sku] || sku} 本次累計入庫數（${recvMap[sku]}）超過未到貨數（${totalRemBySku[sku]}）`);
    }
  });

  // 逐列分攤扣減 remainingToAllocate，確保同 SKU 多列不重複套用
  const remainingToAllocate = Object.assign({}, recvMap);
  const stockToAddMap = {};
  let allComplete = true;
  let totalNewlyReceived = 0;

  poRows.forEach(r => {
    const want = remainingToAllocate[r.sku] || 0;
    const alloc = Math.min(r.rem, want);
    const nextRecv = r.prevRecv + alloc;
    if (alloc > 0) {
      detailSheet.getRange(r.rowIdx + 1, 12).setValue(nextRecv);
      remainingToAllocate[r.sku] = want - alloc;
      stockToAddMap[r.sku] = (stockToAddMap[r.sku] || 0) + alloc;
      totalNewlyReceived += alloc;
    }
    if (nextRecv < r.ordQty) allComplete = false;
  });

  if (totalNewlyReceived <= 0) throw new Error('本次入庫總本數必須大於 0');
  const stockToAdd = Object.keys(stockToAddMap).map(sku => ({ sku: sku, qty: stockToAddMap[sku] }));

  applyStockMovement(ss, orderId, '進貨', stockToAdd, `[到貨入庫] ${memoNote || ordVals[ordRowIdx][3]}`);

  const nextStatus = allComplete ? '已到貨' : '部分到貨';
  const nowShort = Utilities.formatDate(new Date(), 'Asia/Taipei', 'MM/dd HH:mm');
  const oldNote = String(ordVals[ordRowIdx][5] || '').trim();
  const tag = `[${nextStatus} +${totalNewlyReceived}本 ${nowShort}]`;
  orderSheet.getRange(ordRowIdx + 1, 7).setValue(nextStatus);
  orderSheet.getRange(ordRowIdx + 1, 6).setValue(`${oldNote} ${tag}`.trim());

  reconcileOrderStatuses(orderSheet);
  return { success: true, orderId: orderId, status: nextStatus, receivedQty: totalNewlyReceived };
}

function handleConfirmShipment(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const detailSheet = ss.getSheetByName(SHEET_DETAILS);
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  const inputId = String(payload.orderId || '').trim();

  const ordVals = orderSheet.getDataRange().getValues();
  let soRowIdx = -1;
  let soId = inputId;

  // 若傳入 WEB 單號，自動尋找對應的待出貨銷貨單
  if (inputId.startsWith('WEB-')) {
    for (let i = 1; i < ordVals.length; i++) {
      const oid = String(ordVals[i][0] || '').trim();
      const otype = String(ordVals[i][2] || '').trim();
      const ostatus = String(ordVals[i][6] || '').trim();
      const onote = String(ordVals[i][5] || '');
      if (otype === '銷貨' && ostatus === '待出貨' && getSourceOrderId_(ordVals[i]) === inputId) {
        soRowIdx = i;
        soId = oid;
        break;
      }
    }
  } else {
    for (let i = 1; i < ordVals.length; i++) {
      if (String(ordVals[i][0] || '').trim() === inputId) {
        soRowIdx = i;
        break;
      }
    }
  }

  if (soRowIdx === -1) throw new Error('找不到對應的待出貨銷貨單：' + inputId);
  if (String(ordVals[soRowIdx][2] || '').trim() !== '銷貨') throw new Error('此單據非銷貨單');
  const curStatus = String(ordVals[soRowIdx][6] || '').trim();
  if (curStatus !== '待出貨') throw new Error(`銷貨單狀態為「${curStatus}」，無法重複出貨`);

  const catVals = catSheet.getDataRange().getValues();
  const stockMap = {};
  for (let i = 1; i < catVals.length; i++) stockMap[String(catVals[i][0]).trim()] = Number(catVals[i][14]) || 0;

  const detVals = detailSheet.getDataRange().getValues();
  const shipSkuMap = {};
  const shipNameMap = {};
  for (let i = 1; i < detVals.length; i++) {
    if (String(detVals[i][0] || '').trim() !== soId) continue;
    const sku = String(detVals[i][1] || '').trim();
    const qty = Number(detVals[i][6]) || 0;
    if (qty <= 0) continue;
    shipSkuMap[sku] = (shipSkuMap[sku] || 0) + qty;
    shipNameMap[sku] = detVals[i][5];
  }
  const shipItems = [];
  Object.keys(shipSkuMap).forEach(sku => {
    const qty = shipSkuMap[sku];
    const avail = stockMap[sku] || 0;
    if (qty > avail) {
      throw new Error(`商品「${shipNameMap[sku] || sku}」庫存不足（現有 ${avail} 本，累計需出貨 ${qty} 本）`);
    }
    shipItems.push({ sku: sku, qty: qty });
  });
  if (!shipItems.length) throw new Error('銷貨單無明細，無法出貨');

  applyStockMovement(ss, soId, '銷貨', shipItems, `[確認出貨] ${ordVals[soRowIdx][3]}`);

  const nowShort = Utilities.formatDate(new Date(), 'Asia/Taipei', 'MM/dd HH:mm');
  const oldNote = String(ordVals[soRowIdx][5] || '').trim();
  orderSheet.getRange(soRowIdx + 1, 7).setValue('已出貨');
  orderSheet.getRange(soRowIdx + 1, 6).setValue(`${oldNote} [已出貨 ${nowShort}]`.trim());

  reconcileOrderStatuses(orderSheet);
  return { success: true, orderId: soId, status: '已出貨' };
}

function isValidInvoiceDateStr_(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && (dt.getMonth() + 1) === mo && dt.getDate() === d;
}

function handleMarkInvoiced(payload) {
  const orderSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ORDERS);
  const orderIds = [...new Set((payload.orderIds || []).map(id => String(id || '').trim()).filter(Boolean))];
  const invDate = String(payload.invoiceDate || '').trim();
  if (!orderIds.length) return { success: true, count: 0 };
  if (!isValidInvoiceDateStr_(invDate)) {
    throw new Error(`發票日期格式不正確（${invDate}），請使用 YYYY/MM/DD 有效日期`);
  }

  const ordVals = orderSheet.getDataRange().getValues();
  const rowById = {};
  for (let i = 1; i < ordVals.length; i++) {
    const oid = String(ordVals[i][0] || '').trim();
    if (oid) rowById[oid] = i;
  }

  // 第一階段：全數驗證（任一筆不合法立即中斷，絕不寫入半套資料）
  const targets = [];
  orderIds.forEach(oid => {
    const rIdx = rowById[oid];
    if (rIdx === undefined) throw new Error(`找不到單號：${oid}`);
    const otype = String(ordVals[rIdx][2] || '').trim();
    const ostatus = String(ordVals[rIdx][6] || '').trim();
    if (otype !== '銷貨' || ostatus !== '已出貨') {
      throw new Error(`單據 ${oid}（${otype}／${ostatus}）不符開票條件，僅「已出貨」銷貨單可開立發票`);
    }
    targets.push({ rIdx: rIdx, oldStatus: ostatus, oldNote: String(ordVals[rIdx][5] || '').trim() });
  });

  // 僅快照本次目標銷貨單所關聯的線上訂單列，避免並發覆蓋其他無關訂單
  const linkedWebIdSet = {};
  targets.forEach(t => {
    const srcWebId = getSourceOrderId_(ordVals[t.rIdx]);
    if (srcWebId) linkedWebIdSet[srcWebId] = true;
  });
  const webSnapshots = [];
  for (let i = 1; i < ordVals.length; i++) {
    const oid = String(ordVals[i][0] || '').trim();
    if (String(ordVals[i][2] || '').trim() === '線上訂單' && linkedWebIdSet[oid]) {
      webSnapshots.push({
        rIdx: i,
        oid: oid,
        oldStatus: String(ordVals[i][6] || '').trim(),
        oldNote: String(ordVals[i][5] || '').trim()
      });
    }
  }

  // 第二階段：寫入（若途中發生例外則回滾目標銷貨單與關聯線上訂單；回滾失敗不吞掉，必須 throw 回報）
  const written = [];
  try {
    targets.forEach(t => {
      written.push(t);
      orderSheet.getRange(t.rIdx + 1, 7).setValue('已開票');
      orderSheet.getRange(t.rIdx + 1, 6).setValue(`${t.oldNote} [已開票 ${invDate}]`.trim());
    });
    reconcileOrderStatuses(orderSheet);
  } catch (err) {
    const rollbackErrors = [];
    written.forEach(t => {
      try {
        orderSheet.getRange(t.rIdx + 1, 7).setValue(t.oldStatus);
        orderSheet.getRange(t.rIdx + 1, 6).setValue(t.oldNote);
      } catch (rbErr) {
        rollbackErrors.push(`銷貨單列 ${t.rIdx + 1} 回滾失敗：${rbErr.message}`);
      }
    });
    webSnapshots.forEach(w => {
      try {
        orderSheet.getRange(w.rIdx + 1, 7).setValue(w.oldStatus);
        orderSheet.getRange(w.rIdx + 1, 6).setValue(w.oldNote);
      } catch (rbErr) {
        rollbackErrors.push(`線上訂單 ${w.oid} 回滾失敗：${rbErr.message}`);
      }
    });
    if (rollbackErrors.length > 0) {
      throw new Error(`批次開票失敗（${err.message}），且回滾發生異常：${rollbackErrors.join('；')}`);
    }
    throw new Error('批次開票寫入失敗，已自動回滾目標銷貨單與關聯線上訂單狀態：' + err.message);
  }
  return { success: true, count: targets.length };
}

function handleVoidInvoice(payload) {
  const orderSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ORDERS);
  const orderId = String(payload.orderId || '').trim();
  const reason = String(payload.reason || '').trim();
  if (!reason) throw new Error('作廢發票原因為必填欄位，不可空白');
  const ordVals = orderSheet.getDataRange().getValues();

  for (let i = 1; i < ordVals.length; i++) {
    if (String(ordVals[i][0] || '').trim() === orderId) {
      const ostatus = String(ordVals[i][6] || '').trim();
      if (ostatus !== '已開票') throw new Error(`單據 ${orderId} 狀態為「${ostatus}」，非已開票狀態無法作廢發票`);
      const nowShort = Utilities.formatDate(new Date(), 'Asia/Taipei', 'MM/dd');
      const oldNote = String(ordVals[i][5] || '').trim();
      orderSheet.getRange(i + 1, 7).setValue('已出貨');
      orderSheet.getRange(i + 1, 6).setValue(`${oldNote} [發票作廢 ${nowShort}:${reason}]`.trim());
      reconcileOrderStatuses(orderSheet);
      return { success: true, orderId: orderId, status: '已出貨' };
    }
  }
  throw new Error('找不到單號：' + orderId);
}

function handleMarkArrived(payload) {
  const orderSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ORDERS);
  const orderId = String(payload.orderId || '').trim();
  const orderData = orderSheet.getDataRange().getValues();
  for (let i = 1; i < orderData.length; i++) {
    if (String(orderData[i][0]).trim() === orderId) {
      const otype = String(orderData[i][2] || '').trim();
      const curStatus = String(orderData[i][6] || '').trim();
      if (otype !== '線上訂單') {
        throw new Error(`單據 ${orderId} 類型為「${otype}」，僅線上訂單可標記到貨`);
      }
      if (!['已轉進貨', '已叫貨'].includes(curStatus)) {
        throw new Error(`訂單 ${orderId} 目前狀態為「${curStatus}」，僅「已轉進貨」狀態可推進為已到貨`);
      }
      const oldNote = String(orderData[i][5] || '').trim();
      const nowShort = Utilities.formatDate(new Date(), 'Asia/Taipei', 'MM/dd HH:mm');
      orderSheet.getRange(i + 1, 7).setValue('已到貨');
      if (!oldNote.includes('已到貨')) {
        orderSheet.getRange(i + 1, 6).setValue(`${oldNote} [已到貨 ${nowShort}]`.trim());
      }
      return { success: true, orderId: orderId };
    }
  }
  throw new Error('找不到單號: ' + orderId);
}

const PAYMENT_STATUS_WHITELIST = ['已收款', '未收款', '已付款', '未付款', '已退款', '未退款'];

function validatePaymentRule_(orderRow, paymentStatus) {
  const oid = String(orderRow[0] || '').trim();
  const otype = String(orderRow[2] || '').trim();
  const curStatus = String(orderRow[6] || '').trim();

  if (!PAYMENT_STATUS_WHITELIST.includes(paymentStatus)) {
    throw new Error(`收付款狀態「${paymentStatus}」不合法，僅允許：${PAYMENT_STATUS_WHITELIST.join('、')}`);
  }
  if (curStatus === '作廢' || curStatus === '已取消') {
    throw new Error(`單據 ${oid} 已作廢/取消，無法變更收付款狀態`);
  }
  if (otype === '進貨') {
    if (!['已付款', '未付款'].includes(paymentStatus)) {
      throw new Error(`進貨單 ${oid} 僅允許「已付款」或「未付款」`);
    }
  } else if (otype === '銷貨') {
    if (!['已收款', '未收款'].includes(paymentStatus)) {
      throw new Error(`銷貨單 ${oid} 僅允許「已收款」或「未收款」`);
    }
    if (paymentStatus === '已收款' && !['已出貨', '已開票', '已收款', '正常'].includes(curStatus)) {
      throw new Error(`銷貨單 ${oid} 狀態為「${curStatus}」，須先確認出貨或開票才可標記已收款`);
    }
  } else if (otype === '客退') {
    if (!['已收款', '未收款'].includes(paymentStatus)) {
      throw new Error(`客退單 ${oid} 僅允許「已收款」或「未收款」`);
    }
  } else if (otype === '廠退') {
    if (!['已退款', '未退款'].includes(paymentStatus)) {
      throw new Error(`廠退單 ${oid} 僅允許「已退款」或「未退款」`);
    }
  } else {
    throw new Error(`單據 ${oid} 類型為「${otype}」，禁止直接寫入收付款狀態`);
  }
}

function applyPaymentStatusRow_(orderSheet, rowIdx, orderRow, paymentStatus, appendDateNote, dateTag) {
  const otype = String(orderRow[2] || '').trim();
  const curStatus = String(orderRow[6] || '').trim();
  const oldNote = String(orderRow[5] || '').trim();

  orderSheet.getRange(rowIdx + 1, 13).setValue(paymentStatus);
  if (otype === '銷貨') {
    if (paymentStatus === '已收款') {
      if (curStatus !== '已收款') {
        orderSheet.getRange(rowIdx + 1, 7).setValue('已收款');
      }
      if (appendDateNote && dateTag && !oldNote.includes(dateTag)) {
        orderSheet.getRange(rowIdx + 1, 6).setValue(`${oldNote} ${dateTag}`.trim());
      }
    } else if (paymentStatus === '未收款' && curStatus === '已收款') {
      orderSheet.getRange(rowIdx + 1, 7).setValue(oldNote.includes('[已開票') ? '已開票' : '已出貨');
    }
  } else if (otype === '客退' && paymentStatus === '已收款' && appendDateNote && dateTag && !oldNote.includes(dateTag)) {
    orderSheet.getRange(rowIdx + 1, 6).setValue(`${oldNote} ${dateTag}`.trim());
  }
}

function handleUpdatePaymentStatus(payload) {
  const orderSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ORDERS);
  const orderId = String(payload.orderId || '').trim();
  const paymentStatus = String(payload.paymentStatus || '').trim();
  const orderData = orderSheet.getDataRange().getValues();
  for (let i = 1; i < orderData.length; i++) {
    if (String(orderData[i][0] || '').trim() === orderId) {
      validatePaymentRule_(orderData[i], paymentStatus);
      applyPaymentStatusRow_(orderSheet, i, orderData[i], paymentStatus, false, '');
      reconcileOrderStatuses(orderSheet);
      return { success: true, orderId: orderId, paymentStatus: paymentStatus };
    }
  }
  throw new Error('找不到單號: ' + orderId);
}

function handleBatchUpdatePaymentStatus(payload) {
  const orderSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ORDERS);
  const orderIds = [...new Set((payload.orderIds || []).map(id => String(id || '').trim()).filter(Boolean))];
  const paymentStatus = String(payload.paymentStatus || '').trim();
  const appendDateNote = Boolean(payload.appendDateNote);
  if (!orderIds.length) return { success: true, count: 0 };
  if (!PAYMENT_STATUS_WHITELIST.includes(paymentStatus)) {
    throw new Error(`收付款狀態「${paymentStatus}」不合法，僅允許：${PAYMENT_STATUS_WHITELIST.join('、')}`);
  }

  const orderData = orderSheet.getDataRange().getValues();
  const rowById = {};
  for (let i = 1; i < orderData.length; i++) {
    const oid = String(orderData[i][0] || '').trim();
    if (oid) rowById[oid] = i;
  }

  // 第一階段：驗證所有單號皆存在且符合單據類型規則
  const validIndices = [];
  orderIds.forEach(oid => {
    const i = rowById[oid];
    if (i === undefined) {
      throw new Error(`找不到單號：${oid}`);
    }
    validatePaymentRule_(orderData[i], paymentStatus);
    validIndices.push(i);
  });

  // 第二階段：批次寫入（與單筆完全一致且冪等）
  const dateTag = '[已收款 ' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'MM/dd') + ']';
  validIndices.forEach(i => {
    applyPaymentStatusRow_(orderSheet, i, orderData[i], paymentStatus, appendDateNote, dateTag);
  });

  reconcileOrderStatuses(orderSheet);
  return { success: true, count: validIndices.length };
}

function handleUpdateCatalogBatch(payload) {
  const catSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CATALOG);
  const updates = payload.updates || [];
  if (!updates.length) return { success: true, count: 0 };

  const data = catSheet.getDataRange().getValues();
  const rowMap = {};
  for (let i = 1; i < data.length; i++) {
    rowMap[String(data[i][0]).trim()] = i;
  }

  let updatedCount = 0;
  updates.forEach(u => {
    const idx = rowMap[String(u.sku || '').trim()];
    if (idx === undefined) return;
    const price = Math.min(9999, Math.max(0, Math.round(Number(u.price) || 0)));
    const disc = Math.min(100, Math.max(1, Math.round(Number(u.discount) || 100)));
    const purDisc = Math.min(100, Math.max(1, Math.round(Number(u.purchaseDiscount) || 100)));
    const purPrice = Math.min(9999, Math.max(0, Math.round(Number(u.purchasePrice) || 0)));

    data[idx][13] = price;
    data[idx][17] = disc;
    data[idx][18] = purDisc;
    data[idx][19] = purPrice;
    updatedCount++;
  });

  if (updatedCount > 0 && data.length > 1) {
    const priceCol = [];
    const discCols = [];
    for (let i = 1; i < data.length; i++) {
      priceCol.push([data[i][13]]);
      discCols.push([data[i][17], data[i][18], data[i][19]]);
    }
    catSheet.getRange(2, 14, priceCol.length, 1).setValues(priceCol);
    catSheet.getRange(2, 18, discCols.length, 3).setValues(discCols);
    clearPublicCatalogCache_();
  }
  return { success: true, count: updatedCount };
}

function handleAddCatalogItem(payload) {
  const catSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CATALOG);
  const it = payload.item || {};
  const sku = String(it.sku || '').trim();
  if (!sku) throw new Error('商品編號(SKU)不可為空');

  const rawBarcode = String(it.barcode || '').trim().replace(/-/g, '');
  if (rawBarcode && (rawBarcode.length < 7 || rawBarcode.length > 14 || !/^[A-Za-z0-9]+$/.test(rawBarcode))) {
    throw new Error(`條碼格式或長度不正確（${rawBarcode}），須為 7～14 碼英數字`);
  }

  const existingSkus = catSheet.getRange(2, 1, Math.max(1, catSheet.getLastRow() - 1), 1).getValues().flat();
  if (existingSkus.includes(sku)) throw new Error('商品編號(SKU)已存在：' + sku);

  const price = Math.min(9999, Math.max(0, Math.round(Number(it.price) || 0)));
  const discount = Math.min(100, Math.max(1, Math.round(Number(it.discount) || 100)));
  const purDisc = Math.min(100, Math.max(1, Math.round(Number(it.purchaseDiscount) || 100)));
  const purPrice = price > 0 ? Math.round(price * purDisc / 100) : 0;

  const newRow = catSheet.getLastRow() + 1;
  catSheet.appendRow([
    sku, it.semester || '115(二)', it.publisher || '', it.version || '',
    it.grade || '', it.subject || '', it.category || '', it.target || '學用',
    it.name || '', '', String(it.barcode || ''), '', it.taxType || '免稅',
    price, 0, 5, '', discount, purDisc, purPrice
  ]);
  catSheet.getRange(newRow, 10, 1, 3).setNumberFormat('@');
  clearPublicCatalogCache_();
  return { success: true, sku: sku };
}

function handleVoidOrder(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const detailSheet = ss.getSheetByName(SHEET_DETAILS);

  const orderId = String(payload.orderId || '').trim();
  const reason = String(payload.reason || '').trim();
  if (!reason) throw new Error('作廢／取消原因為必填欄位，不可空白');

  const orderData = orderSheet.getDataRange().getValues();
  let orderRowIdx = -1, orderType = '', orderStatus = '';
  for (let i = 1; i < orderData.length; i++) {
    if (String(orderData[i][0]).trim() === orderId) {
      orderRowIdx = i;
      orderType = String(orderData[i][2]).trim();
      orderStatus = String(orderData[i][6]).trim();
      const payStatus = String(orderData[i][12] || '').trim();
      if (orderStatus === '作廢' || orderStatus === '已取消') throw new Error('此單據已作廢或取消');
      if (orderStatus === '已收款' || payStatus === '已收款') throw new Error('已收款單據禁止作廢，請改以客退作業或先沖回未收款處理');
      if (orderType === '進貨' && payStatus === '已付款') throw new Error('已付款進貨單禁止作廢，請先將付款狀態改回「未付款」或改以廠退作業處理');
      if (orderType === '銷貨' && orderStatus === '已開票') {
        throw new Error('此銷貨單已開立發票，請先執行「作廢發票」留存紀錄後，再作廢銷貨單');
      }
      break;
    }
  }
  if (orderRowIdx === -1) throw new Error('找不到單號: ' + orderId);

  // 線上訂單作廢連動：先驗證所有關聯 PO/SO（不可有已收款或已開票），再依序連動作廢並沖銷庫存
  if (orderType === '線上訂單' && orderStatus !== '待處理') {
    const linkedSOs = [];
    const linkedPOs = [];
    for (let i = 1; i < orderData.length; i++) {
      const oid = String(orderData[i][0] || '').trim();
      const otype = String(orderData[i][2] || '').trim();
      const ostatus = String(orderData[i][6] || '').trim();
      const opay = String(orderData[i][12] || '').trim();
      const otarget = String(orderData[i][3] || '');
      const onote = String(orderData[i][5] || '');
      if (oid === orderId || ostatus === '作廢' || ostatus === '已取消') continue;
      if (getSourceOrderId_(orderData[i]) === orderId) {
        if (otype === '銷貨') {
          if (ostatus === '已收款' || opay === '已收款') {
            throw new Error(`無法作廢線上訂單：關聯銷貨單 ${oid} 已收款`);
          }
          if (ostatus === '已開票') {
            throw new Error(`無法作廢線上訂單：關聯銷貨單 ${oid} 已開票，請先作廢發票`);
          }
          linkedSOs.push({ rowIdx: i, oid: oid, status: ostatus, oldNote: onote });
        } else if (otype === '進貨') {
          if (opay === '已付款') {
            throw new Error(`無法作廢線上訂單：關聯進貨單 ${oid} 已付款，請先將付款狀態改回「未付款」`);
          }
          linkedPOs.push({ rowIdx: i, oid: oid, status: ostatus, oldNote: onote });
        }
      }
    }

    // 預先驗證所有連動沖銷後的淨庫存不會小於 0
    const detVals = (detailSheet && detailSheet.getLastRow() > 1) ? detailSheet.getDataRange().getValues() : [];
    const netDeltaBySku = {};
    const soRevMap = {};
    const poRevMap = {};

    linkedSOs.forEach(so => {
      if (['已出貨', '正常'].includes(so.status)) {
        const items = [];
        for (let d = 1; d < detVals.length; d++) {
          if (String(detVals[d][0] || '').trim() === so.oid) {
            const sku = String(detVals[d][1] || '').trim();
            const q = Number(detVals[d][6]) || 0;
            if (q > 0) {
              items.push({ sku: sku, qty: q });
              netDeltaBySku[sku] = (netDeltaBySku[sku] || 0) + q; // 銷貨作廢(客退) 加回庫存
            }
          }
        }
        soRevMap[so.oid] = items;
      }
    });

    linkedPOs.forEach(po => {
      if (['部分到貨', '已到貨', '正常'].includes(po.status)) {
        const items = [];
        for (let d = 1; d < detVals.length; d++) {
          if (String(detVals[d][0] || '').trim() === po.oid) {
            const sku = String(detVals[d][1] || '').trim();
            const q = (po.status === '部分到貨' || po.status === '已到貨')
              ? (Number(detVals[d][11]) || 0)
              : (Number(detVals[d][6]) || 0);
            if (q > 0) {
              items.push({ sku: sku, qty: q });
              netDeltaBySku[sku] = (netDeltaBySku[sku] || 0) - q; // 進貨作廢(廠退) 扣回庫存
            }
          }
        }
        poRevMap[po.oid] = items;
      }
    });

    const catSheet = ss.getSheetByName(SHEET_CATALOG);
    const catVals = catSheet.getDataRange().getValues();
    const stockMap = {};
    const nameMap = {};
    for (let k = 1; k < catVals.length; k++) {
      const s = String(catVals[k][0]).trim();
      stockMap[s] = Number(catVals[k][14]) || 0;
      nameMap[s] = catVals[k][8];
    }
    Object.keys(netDeltaBySku).forEach(s => {
      const afterStock = (stockMap[s] || 0) + netDeltaBySku[s];
      if (afterStock < 0) {
        throw new Error(`無法連動作廢：商品「${nameMap[s] || s}」沖銷後庫存將不足（現有 ${stockMap[s] || 0}，淨變動 ${netDeltaBySku[s]}）`);
      }
    });

    // 先作廢銷貨單（加回庫存），再作廢進貨單（扣回庫存）
    linkedSOs.forEach(so => {
      if (soRevMap[so.oid] && soRevMap[so.oid].length > 0) {
        applyStockMovement(ss, so.oid, '客退', soRevMap[so.oid], `[連動作廢 ${orderId}] ${reason}`);
      }
      orderSheet.getRange(so.rowIdx + 1, 7).setValue('作廢');
      orderSheet.getRange(so.rowIdx + 1, 6).setValue(`${so.oldNote} [連動作廢:${orderId}/${reason}]`.trim());
    });
    linkedPOs.forEach(po => {
      if (poRevMap[po.oid] && poRevMap[po.oid].length > 0) {
        applyStockMovement(ss, po.oid, '廠退', poRevMap[po.oid], `[連動作廢 ${orderId}] ${reason}`);
      }
      orderSheet.getRange(po.rowIdx + 1, 7).setValue('作廢');
      orderSheet.getRange(po.rowIdx + 1, 6).setValue(`${po.oldNote} [連動作廢:${orderId}/${reason}]`.trim());
    });
  }

  const oldNote = String(orderData[orderRowIdx][5] || '');

  if (orderType === '線上訂單' && orderStatus === '待處理') {
    orderSheet.getRange(orderRowIdx + 1, 7).setValue('已取消');
    orderSheet.getRange(orderRowIdx + 1, 6).setValue(`${oldNote} [已取消:${reason}]`.trim());
    return { success: true, orderId: orderId };
  }

  const reverseTypeMap = { '進貨': '廠退', '銷貨': '客退', '客退': '銷貨', '廠退': '進貨' };
  const shouldReverseStock = (
    (orderType === '進貨' && (orderStatus === '部分到貨' || orderStatus === '已到貨' || orderStatus === '正常')) ||
    (orderType === '銷貨' && (orderStatus === '已出貨' || orderStatus === '已開票' || orderStatus === '已收款' || orderStatus === '正常')) ||
    orderType === '客退' || orderType === '廠退'
  );
  if (shouldReverseStock && reverseTypeMap[orderType] && detailSheet && detailSheet.getLastRow() > 1) {
    const detVals = detailSheet.getDataRange().getValues();
    const revItems = [];
    for (let i = 1; i < detVals.length; i++) {
      if (String(detVals[i][0]).trim() === orderId) {
        const q = (orderType === '進貨' && (orderStatus === '部分到貨' || orderStatus === '已到貨'))
          ? (Number(detVals[i][11]) || 0)
          : (Number(detVals[i][6]) || 0);
        if (q > 0) revItems.push({ sku: detVals[i][1], qty: q });
      }
    }
    if (revItems.length > 0) {
      const revType = reverseTypeMap[orderType];
      // 若沖銷方向為扣減庫存（廠退、銷貨），先依 SKU 加總驗證現有庫存足夠
      if (revType === '廠退' || revType === '銷貨') {
        const catSheet = ss.getSheetByName(SHEET_CATALOG);
        const catVals = catSheet.getDataRange().getValues();
        const stockMap = {};
        const nameMap = {};
        for (let k = 1; k < catVals.length; k++) {
          const s = String(catVals[k][0]).trim();
          stockMap[s] = Number(catVals[k][14]) || 0;
          nameMap[s] = catVals[k][8];
        }
        const aggRev = {};
        revItems.forEach(it => {
          const s = String(it.sku || '').trim();
          aggRev[s] = (aggRev[s] || 0) + (Number(it.qty) || 0);
        });
        Object.keys(aggRev).forEach(s => {
          const avail = stockMap[s] || 0;
          if (aggRev[s] > avail) {
            throw new Error(`無法作廢沖銷：商品「${nameMap[s] || s}」目前庫存僅 ${avail} 本，不足以沖銷扣回 ${aggRev[s]} 本`);
          }
        });
      }
      applyStockMovement(ss, orderId, revType, revItems, `[作廢沖銷] ${reason}`);
    }
  }

  orderSheet.getRange(orderRowIdx + 1, 7).setValue('作廢');
  orderSheet.getRange(orderRowIdx + 1, 6).setValue(`${oldNote} [已作廢:${reason}]`.trim());
  reconcileOrderStatuses(orderSheet);

  return { success: true, orderId: orderId };
}

// ==========================================
// 線上訂單自動寄送電子收據（HTML 信件 + PDF 附件）
// ==========================================

function sendOnlineOrderReceiptEmail(orderId, dateTime, payload, preloadedCatData) {
  const email = String(payload.email || '').trim();
  if (!email || email.indexOf('@') === -1) return;

  const company = String(payload.customerName || payload.targetName || '').trim();
  const contact = String(payload.contactPerson || '-').trim();
  const phone   = String(payload.phone || '-').trim();
  const note    = String(payload.note || '').trim();
  const reqItems = payload.items || [];
  if (!reqItems.length) return;

  // 若已傳入 catData 直接沿用，否則從「統一商品主檔」讀取
  let catValues = preloadedCatData;
  if (!catValues) {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    catValues = ss.getSheetByName(SHEET_CATALOG).getDataRange().getValues();
  }

  const skuInfo = {};
  for (let i = 1; i < catValues.length; i++) {
    const r = catValues[i];
    if (!r[0]) continue;
    skuInfo[String(r[0])] = {
      publisher: String(r[2] || ''),
      version:   String(r[3] || ''),
      grade:     String(r[4] || ''),
      subject:   String(r[5] || ''),
      category:  String(r[6] || ''),
      target:    String(r[7] || '學用'),
      name:      String(r[8] || ''),
      price:     Number(r[13]) || 0,
      discount:  Number(r[17]) || 100
    };
  }

  let totalQty = 0, origTotal = 0, finalTotal = 0;
  const rowsHtml = [];
  let rowNo = 0;

  reqItems.forEach(function(it) {
    const qty = Number(it.qty) || 0;
    if (qty <= 0) return;
    rowNo++;
    const b = skuInfo[String(it.sku)] || {
      publisher: '', version: '', grade: '', subject: '', target: '學用',
      name: String(it.sku), price: 0, discount: 100
    };
    const disc = (b.discount >= 1 && b.discount <= 100) ? b.discount : 100;
    const salePrice = Math.round(b.price * disc / 100);
    const origSub = b.price * qty;
    const finalSub = salePrice * qty;

    totalQty += qty;
    origTotal += origSub;
    finalTotal += finalSub;

    const hasDisc = disc < 100;
    const discLabel = hasDisc ? (Number((disc / 10).toFixed(2)) + '折') : '-';

    rowsHtml.push(
      '<tr>' +
        '<td style="text-align:center;">' + rowNo + '</td>' +
        '<td style="text-align:center;">' + escHtml_(b.publisher) + '</td>' +
        '<td style="text-align:center; white-space:nowrap;">' + escHtml_(b.grade + ' ' + b.subject) + '</td>' +
        '<td><strong>' + escHtml_(b.name) + '</strong> <span style="font-size:11px; color:#475569;">(' + escHtml_(b.version) + ' / ' + escHtml_(b.target) + ')</span></td>' +
        '<td style="text-align:right;">' + (b.price > 0 && hasDisc ? '$' + b.price : '-') + '</td>' +
        '<td style="text-align:center;">' + discLabel + '</td>' +
        '<td style="text-align:right;">' + (b.price > 0 ? '$' + salePrice : '另計') + '</td>' +
        '<td style="text-align:center; font-weight:bold;">' + qty + '</td>' +
        '<td style="text-align:right; font-weight:bold;">' + (b.price > 0 ? '$' + finalSub.toLocaleString('zh-TW') : '-') + '</td>' +
      '</tr>'
    );
  });

  if (!rowsHtml.length) return;
  const savedTotal = origTotal - finalTotal;

  // 組合 A4 PDF 留底單 HTML
  const pdfHtml =
    '<!DOCTYPE html><html lang="zh-TW"><head><meta charset="UTF-8"><style>' +
    'body { font-family: "Noto Sans CJK TC", "Microsoft JhengHei", sans-serif; color:#111; font-size:12px; margin:16px; }' +
    '.header { border-bottom:2px solid #1e3a5f; padding-bottom:8px; margin-bottom:12px; }' +
    '.title { font-size:20px; font-weight:800; color:#1e3a5f; margin:0; }' +
    '.sub { font-size:12px; color:#475569; margin:3px 0 0 0; }' +
    '.meta { background:#f8fafc; border:1px solid #cbd5e1; padding:8px 10px; border-radius:6px; margin-bottom:12px; line-height:1.7; }' +
    'table { width:100%; border-collapse:collapse; font-size:11.5px; margin-bottom:12px; }' +
    'th, td { border:1px solid #94a3b8; padding:5px 4px; }' +
    'th { background:#1e3a5f; color:#fff; text-align:center; }' +
    '.totals { border:2px solid #1e3a5f; border-radius:6px; padding:8px 12px; width:240px; margin-left:auto; line-height:1.8; }' +
    '.footer { margin-top:18px; padding-top:8px; border-top:1px dashed #94a3b8; font-size:11px; color:#475569; }' +
    '</style></head><body>' +
    '<div class="header">' +
      '<div class="title">鍠嘉文化教育用品社（有誠意書坊）</div>' +
      '<div class="sub">國小參考書・評量・測驗卷 線上訂購電子收據（留底聯）</div>' +
    '</div>' +
    '<div class="meta">' +
      '<strong>訂單編號：</strong>' + escHtml_(orderId) + ' &nbsp;｜&nbsp; <strong>訂購時間：</strong>' + escHtml_(dateTime) + '<br>' +
      '<strong>客戶名稱：</strong>' + escHtml_(company) + ' &nbsp;｜&nbsp; <strong>聯絡人：</strong>' + escHtml_(contact) + '<br>' +
      '<strong>連絡電話：</strong>' + escHtml_(phone) + ' &nbsp;｜&nbsp; <strong>Email：</strong>' + escHtml_(email) +
      (note ? '<br><strong>訂單備註：</strong>' + escHtml_(note) : '') +
    '</div>' +
    '<table><thead><tr>' +
      '<th style="width:28px;">項次</th><th style="width:45px;">出版社</th><th style="width:82px;">年級/科目</th>' +
      '<th>書名與版本</th><th style="width:46px;">定價</th><th style="width:42px;">折數</th>' +
      '<th style="width:48px;">單價</th><th style="width:36px;">數量</th><th style="width:56px;">小計</th>' +
    '</tr></thead><tbody>' + rowsHtml.join('') + '</tbody></table>' +
    '<div class="totals">' +
      '訂購總本數：<strong>' + totalQty + ' 本</strong><br>' +
      (savedTotal > 0 ? '原價總計：$' + origTotal.toLocaleString('zh-TW') + '<br><span style="color:#15803d;">專案折扣省下：-$' + savedTotal.toLocaleString('zh-TW') + '</span><br>' : '') +
      '<div style="border-top:1px solid #cbd5e1; margin-top:4px; padding-top:4px; font-size:15px; color:#dc2626;"><strong>應付總金額：$' + finalTotal.toLocaleString('zh-TW') + '</strong></div>' +
    '</div>' +
    '<div class="footer">' +
      '※ 本單為系統自動寄發之訂購留底收據，實際出貨品項與金額以本公司專人核對確認後為準。<br>' +
      '鍠嘉文化教育用品社（有誠意書坊）｜彰化縣員林市員大路一段250巷15號｜電話：04-8392577' +
    '</div></body></html>';

  // 轉換為 PDF 附件
  const safeCompany = company.replace(/[\\/:*?"<>|]/g, '_');
  const pdfBlob = Utilities.newBlob(pdfHtml, 'text/html', 'receipt.html')
    .getAs('application/pdf')
    .setName('訂購留底單_' + safeCompany + '_' + orderId + '.pdf');

  // 信件本文
  const emailBodyHtml =
    '<div style="font-family:Microsoft JhengHei,sans-serif; color:#1f2937; line-height:1.7; max-width:600px;">' +
      '<h2 style="color:#1e3a5f; margin-bottom:6px;">感謝您的訂購！</h2>' +
      '<p>您好，我們已收到您的線上參考書訂單，完整訂購明細與留底收據請見<strong>附件 PDF 檔</strong>。</p>' +
      '<div style="background:#f8fafc; border:1px solid #cbd5e1; border-left:4px solid #d97706; padding:10px 14px; border-radius:6px; margin:12px 0;">' +
        '<strong>訂單編號：</strong>' + escHtml_(orderId) + '<br>' +
        '<strong>客戶名稱：</strong>' + escHtml_(company) + '（' + escHtml_(contact) + ' / ' + escHtml_(phone) + '）<br>' +
        '<strong>訂購本數：</strong>' + totalQty + ' 本<br>' +
        '<strong>應付總金額：</strong><strong style="color:#dc2626; font-size:16px;">$' + finalTotal.toLocaleString('zh-TW') + '</strong>' +
      '</div>' +
      '<p style="font-size:13px; color:#475569;">您隨時可回到線上訂購系統，輸入本次 Email 與連絡電話查詢處理進度或補印帳單。<br>' +
      '如有任何問題，歡迎來電 <strong>04-8392577</strong> 洽詢。</p>' +
      '<hr style="border:none; border-top:1px dashed #cbd5e1;">' +
      '<p style="font-size:12px; color:#64748b;">鍠嘉文化教育用品社（有誠意書坊）｜彰化縣員林市員大路一段250巷15號</p>' +
    '</div>';

  const mailOptions = {
    to: email,
    subject: '【鍠嘉文化｜有誠意書坊】線上訂購確認與 PDF 收據（' + orderId + '）',
    htmlBody: emailBodyHtml,
    name: '鍠嘉文化教育用品社（有誠意書坊）',
    attachments: [pdfBlob]
  };
  if (STORE_BCC_EMAIL && STORE_BCC_EMAIL.toLowerCase() !== email.toLowerCase()) {
    mailOptions.bcc = STORE_BCC_EMAIL;
  }

  MailApp.sendEmail(mailOptions);
}

/**
 * 寄送「已到貨（可取書）」或「已出貨」狀態通知信給買家（自動從關聯 WEB 訂單取得買家 Email）
 */
function handleSendOrderNotification(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const orderId = String(payload.orderId || '').trim();
  const notifyType = String(payload.notifyType || 'arrived').trim(); // 'arrived' | 'shipped'
  const customNote = String(payload.customNote || '').trim();
  if (!orderId) throw new Error('缺少單據編號');

  const vals = orderSheet.getDataRange().getDisplayValues();
  let targetRow = null;
  let webRow = null;

  for (let i = 1; i < vals.length; i++) {
    if (String(vals[i][0] || '').trim() === orderId) {
      targetRow = vals[i];
      break;
    }
  }
  if (!targetRow) throw new Error('找不到單據：' + orderId);

  const srcWebId = String(targetRow[2] || '').trim() === '線上訂單'
    ? orderId
    : getSourceOrderId_(targetRow);

  if (srcWebId) {
    for (let i = 1; i < vals.length; i++) {
      if (String(vals[i][0] || '').trim() === srcWebId) {
        webRow = vals[i];
        break;
      }
    }
  }

  const infoRow = webRow || targetRow;
  const email = String(infoRow[11] || '').trim();
  if (!email || !email.includes('@')) {
    throw new Error('此單據（及關聯線上訂單）未填寫客戶 Email，無法寄送通知信，請改用「複製 LINE 通知」');
  }

  const targetName = String(infoRow[3] || '');
  const customerName = targetName.includes(' (') ? targetName.split(' (')[0] : targetName;
  const contact = String(infoRow[9] || '').trim();
  const totalQty = Number(targetRow[4]) || Number(infoRow[4]) || 0;
  const finalTotal = Number(String(targetRow[8] || infoRow[8] || '0').replace(/,/g, '')) || 0;

  const isShipped = (notifyType === 'shipped');
  const titleText = isShipped ? '🚚 您的參考書訂單已出貨通知' : '📦 您的參考書已到店，歡迎聯繫取書';
  const leadText = isShipped
    ? '您好，您訂購的參考書已安排出貨／交付，請留意收件或取書。'
    : '您好，您訂購的參考書已全數到店並清點完成，歡迎於營業時間前來取書或聯繫配送！';
  const subjectPrefix = isShipped ? '出貨通知' : '到貨取書通知';

  const htmlBody =
    '<div style="font-family:Microsoft JhengHei,sans-serif; color:#1f2937; line-height:1.75; max-width:600px;">' +
      '<h2 style="color:#1e3a5f; margin-bottom:6px;">' + escHtml_(titleText) + '</h2>' +
      '<p>' + escHtml_(customerName) + (contact ? '（' + escHtml_(contact) + '）' : '') + ' ' + escHtml_(leadText) + '</p>' +
      '<div style="background:#f8fafc; border:1px solid #cbd5e1; border-left:4px solid #0d9488; padding:12px 14px; border-radius:6px; margin:12px 0;">' +
        '<strong>單據編號：</strong>' + escHtml_(srcWebId || orderId) + '<br>' +
        '<strong>總本數：</strong>' + totalQty + ' 本<br>' +
        '<strong>應付金額：</strong><strong style="color:#dc2626;">$' + finalTotal.toLocaleString('zh-TW') + '</strong>' +
        (customNote ? '<br><strong>書坊備註：</strong>' + escHtml_(customNote) : '') +
      '</div>' +
      '<p style="font-size:13px; color:#475569;">如有任何問題，歡迎來電 <strong>04-8392577</strong> 洽詢。<br>' +
      '取書地點：彰化縣員林市員大路一段250巷15號</p>' +
      '<hr style="border:none; border-top:1px dashed #cbd5e1;">' +
      '<p style="font-size:12px; color:#64748b;">鍠嘉文化教育用品社（有誠意書坊）</p>' +
    '</div>';

  const mailOptions = {
    to: email,
    subject: '【鍠嘉文化｜有誠意書坊】' + subjectPrefix + '（' + (srcWebId || orderId) + '）',
    htmlBody: htmlBody,
    name: '鍠嘉文化教育用品社（有誠意書坊）'
  };
  if (STORE_BCC_EMAIL && STORE_BCC_EMAIL.toLowerCase() !== email.toLowerCase()) {
    mailOptions.bcc = STORE_BCC_EMAIL;
  }

  MailApp.sendEmail(mailOptions);
  return { success: true, orderId: orderId, email: email, notifyType: notifyType };
}

function escHtml_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 首次設定權限與測試寄信專用（請在 GAS 編輯器手動執行一次） */
function testSendReceiptEmail() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const firstSku = ss.getSheetByName(SHEET_CATALOG).getRange('A2').getValue();
  sendOnlineOrderReceiptEmail('WEB-TEST-0001', '2026-12-26 10:00:00', {
    customerName: '測試學校',
    contactPerson: '黃老師',
    phone: '04-8392577',
    email: STORE_BCC_EMAIL,
    note: '測試 PDF 收據附件',
    items: [{ sku: firstSku, qty: 2 }]
  });
}

/**
 * 批次新增翰林版「國小作業簿（教用）」與「國小課堂練習（教用）」
 * 規則：完全保留現有學用資料；新增教用 SKU 結尾加「-教用」、書名加「(教用)」、
 * 料號與條碼留空、價格/折數沿用學用、庫存為 0、備註寫入「不可退貨」（含防重複檢查）
 */
function batchAddHanlinTeacherBooks() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  if (!catSheet) throw new Error('找不到工作表：' + SHEET_CATALOG);

  const vals = catSheet.getDataRange().getValues();
  if (vals.length <= 1) return { success: true, added: 0 };

  const existingSkus = {};
  for (let i = 1; i < vals.length; i++) {
    const s = String(vals[i][0] || '').trim();
    if (s) existingSkus[s] = true;
  }

  const rowsToAdd = [];
  for (let i = 1; i < vals.length; i++) {
    const r = vals[i];
    const sku = String(r[0] || '').trim();
    const pub = String(r[2] || '').trim();
    const target = String(r[7] || '').trim();
    const name = String(r[8] || '').trim();
    if (!sku || pub !== '翰林' || target !== '學用') continue;
    if (!name.includes('國小作業簿') && !name.includes('國小課堂練習')) continue;

    const newSku = sku + '-教用';
    if (existingSkus[newSku]) continue;

    const newName = name.includes('(教用)') ? name : (name + '(教用)');
    const newRow = r.slice(0, 20);
    while (newRow.length < 20) newRow.push('');
    newRow[0] = newSku;       // A: 商品編號(SKU)
    newRow[7] = '教用';        // H: 版本對象
    newRow[8] = newName;      // I: 完整書名
    newRow[9] = '';           // J: 出版社料號留空
    newRow[10] = '';          // K: 主條碼留空
    newRow[11] = '';          // L: 副條碼留空
    newRow[14] = 0;           // O: 目前庫存 = 0
    newRow[16] = '不可退貨';   // Q: 備註

    rowsToAdd.push(newRow);
    existingSkus[newSku] = true;
  }

  if (rowsToAdd.length > 0) {
    const startRow = catSheet.getLastRow() + 1;
    catSheet.getRange(startRow, 1, rowsToAdd.length, 20).setValues(rowsToAdd);
    catSheet.getRange(startRow, 10, rowsToAdd.length, 3).setNumberFormat('@');
    clearPublicCatalogCache_();
  }
  Logger.log('已新增翰林教用書目筆數：' + rowsToAdd.length);
  return { success: true, added: rowsToAdd.length };
}

/**
 * 一鍵將「統一商品主檔」所有商品的學期（B 欄）統一改為「115(二)」並清除前台快取
 * （請在 GAS 編輯器手動執行一次即可將 2026下 等異體字全部修正）
 */
function unifyCatalogSemesterTo115_2() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  if (!catSheet) throw new Error('找不到工作表：' + SHEET_CATALOG);
  const lastRow = catSheet.getLastRow();
  if (lastRow <= 1) return { success: true, updated: 0 };

  const vals = catSheet.getRange(2, 1, lastRow - 1, 2).getValues();
  let updated = 0;
  const semCol = vals.map(r => {
    const sku = String(r[0] || '').trim();
    const cur = String(r[1] || '').trim();
    if (!sku) return [r[1]];
    if (cur !== '115(二)') updated++;
    return ['115(二)'];
  });
  catSheet.getRange(2, 2, semCol.length, 1).setValues(semCol);
  clearPublicCatalogCache_();
  Logger.log('已將統一商品主檔 B 欄學期統一為 115(二)，共修正筆數：' + updated);
  return { success: true, updated: updated };
}
