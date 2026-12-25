/**
 * 國小參考書進銷存系統 - Google Apps Script 後端 API (支援買家線上訂單)
 */

const SHEET_CATALOG = '統一商品主檔';
const SHEET_ORDERS  = '單據主表';
const SHEET_DETAILS = '單據明細表';
const SHEET_LOGS    = '庫存異動日誌';

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) ? e.parameter.action : 'getCatalog';
    let result = {};
    if (action === 'getCatalog') result = { success: true, data: getCatalogData() };
    else if (action === 'getOrders') result = { success: true, data: getOrdersData() };
    else if (action === 'getOrderDetail') result = { success: true, data: getOrderDetailData(e.parameter.orderId || '') };
    else if (action === 'getLogs') result = { success: true, data: getLogsData(200) };
    else result = { success: false, error: '未知的 action: ' + action };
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

    if (action === 'submitOrder') result = handleSubmitOrder(payload);
    else if (action === 'submitOnlineOrder') result = handleSubmitOnlineOrder(payload);
    else if (action === 'confirmOrder') result = handleConfirmOrder(payload);
    else if (action === 'voidOrder') result = handleVoidOrder(payload);
    else if (action === 'stocktake') result = handleStocktake(payload);
    else result = { success: false, error: '未知的 POST action: ' + action };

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

// ================= 讀取函式 =================

function getCatalogData() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CATALOG);
  const values = sheet.getDataRange().getDisplayValues();
  if (values.length <= 1) return [];
  const list = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (!r[0]) continue;
    list.push({
      sku: r[0], semester: r[1], publisher: r[2], version: r[3],
      grade: r[4], subject: r[5], category: r[6], target: r[7],
      name: r[8], pubCode: r[9], barcode: r[10], subBarcode: r[11],
      taxType: r[12], price: Number(r[13]) || 0, stock: Number(r[14]) || 0,
      safeStock: Number(r[15]) || 0, note: r[16] || ''
    });
  }
  return list;
}

function getOrdersData() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_ORDERS);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  const values = sheet.getDataRange().getDisplayValues();
  const list = [];
  for (let i = values.length - 1; i >= 1; i--) {
    const r = values[i];
    if (!r[0]) continue;
    list.push({
      orderId: r[0], dateTime: r[1], type: r[2], targetName: r[3],
      totalQty: Number(r[4]) || 0, note: r[5], status: r[6]
    });
  }
  return list;
}

function getOrderDetailData(orderId) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_DETAILS);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  const values = sheet.getDataRange().getDisplayValues();
  const items = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (r[0] === orderId) {
      items.push({
        orderId: r[0], sku: r[1], publisher: r[2], grade: r[3],
        subject: r[4], name: r[5], qty: Number(r[6]) || 0, price: Number(r[7]) || 0
      });
    }
  }
  return items;
}

function getLogsData(limit) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_LOGS);
  if (!sheet || sheet.getLastRow() <= 1) return [];
  const values = sheet.getDataRange().getDisplayValues();
  const list = [];
  const start = Math.max(1, values.length - limit);
  for (let i = values.length - 1; i >= start; i--) {
    const r = values[i];
    list.push({
      time: r[0], orderId: r[1], type: r[2], sku: r[3], name: r[4],
      beforeStock: Number(r[5]) || 0, delta: Number(r[6]) || 0,
      afterStock: Number(r[7]) || 0, note: r[8]
    });
  }
  return list;
}

// ================= 寫入與庫存運算 =================

function generateOrderId(type) {
  const prefixMap = {
    '銷貨': 'SO', '進貨': 'PO', '客退': 'CR',
    '客退(報廢)': 'CS', '廠退': 'PR', '盤點': 'ST', '線上訂單': 'WEB'
  };
  const prefix = prefixMap[type] || 'TX';
  const now = new Date();
  return `${prefix}-${Utilities.formatDate(now, 'Asia/Taipei', 'yyyyMMdd-HHmmss')}`;
}

/** 買家前台送出線上訂單（狀態：待處理，先不扣庫存） */
function handleSubmitOnlineOrder(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const detailSheet = ss.getSheetByName(SHEET_DETAILS);

  const targetName = payload.targetName || '';
  const note = payload.note || '';
  const items = payload.items || [];
  if (!items.length) throw new Error('訂單明細不可為空');

  const nowStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
  const orderId = generateOrderId('線上訂單');

  const catData = catSheet.getDataRange().getValues();
  const skuMap = {};
  for (let i = 1; i < catData.length; i++) skuMap[String(catData[i][0])] = i;

  let totalQty = 0;
  const detailRows = [];
  items.forEach(item => {
    const qty = Number(item.qty) || 0;
    if (qty <= 0) return;
    const rowIdx = skuMap[item.sku];
    if (rowIdx === undefined) throw new Error('找不到商品編號: ' + item.sku);
    const row = catData[rowIdx];
    totalQty += qty;
    detailRows.push([orderId, item.sku, row[2], row[4], row[5], row[8], qty, Number(row[13]) || 0]);
  });

  orderSheet.appendRow([orderId, nowStr, '線上訂單', targetName, totalQty, note, '待處理']);
  if (detailRows.length > 0) {
    detailSheet.getRange(detailSheet.getLastRow() + 1, 1, detailRows.length, detailRows[0].length).setValues(detailRows);
  }
  return { success: true, orderId: orderId, dateTime: nowStr, totalQty: totalQty };
}

/** 管理員後台確認出貨（正式扣減庫存並改為「已出貨」） */
function handleConfirmOrder(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const logSheet = ss.getSheetByName(SHEET_LOGS);

  const orderId = payload.orderId;
  const orderData = orderSheet.getDataRange().getValues();
  let orderRowIdx = -1;
  let targetName = '';
  for (let i = 1; i < orderData.length; i++) {
    if (String(orderData[i][0]) === orderId) {
      if (String(orderData[i][6]) !== '待處理') throw new Error('此訂單狀態不是「待處理」，無法重複出貨');
      orderRowIdx = i;
      targetName = String(orderData[i][3]);
      break;
    }
  }
  if (orderRowIdx === -1) throw new Error('找不到單號: ' + orderId);

  const items = getOrderDetailData(orderId);
  const catData = catSheet.getDataRange().getValues();
  const skuMap = {};
  for (let i = 1; i < catData.length; i++) skuMap[String(catData[i][0])] = i;

  const nowStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
  const logRows = [];

  items.forEach(item => {
    const rowIdx = skuMap[item.sku];
    if (rowIdx === undefined) return;
    const beforeStock = Number(catData[rowIdx][14]) || 0;
    const delta = -item.qty;
    const afterStock = beforeStock + delta;
    catData[rowIdx][14] = afterStock;
    logRows.push([nowStr, orderId, '線上出貨', item.sku, item.name, beforeStock, delta, afterStock, `確認出貨：${targetName}`]);
  });

  const stockCol = catData.slice(1).map(r => [r[14]]);
  catSheet.getRange(2, 15, stockCol.length, 1).setValues(stockCol);
  orderSheet.getRange(orderRowIdx + 1, 7).setValue('已出貨');
  if (logRows.length > 0) {
    logSheet.getRange(logSheet.getLastRow() + 1, 1, logRows.length, logRows[0].length).setValues(logRows);
  }
  return { success: true, orderId: orderId };
}

function handleSubmitOrder(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const detailSheet = ss.getSheetByName(SHEET_DETAILS);
  const logSheet = ss.getSheetByName(SHEET_LOGS);

  const type = payload.type;
  const targetName = payload.targetName || '';
  const note = payload.note || '';
  const items = payload.items || [];
  if (!items.length) throw new Error('明細不可為空');

  let multiplier = 0;
  if (type === '進貨' || type === '客退') multiplier = 1;
  else if (type === '銷貨' || type === '廠退') multiplier = -1;

  const nowStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
  const orderId = generateOrderId(type);

  const catData = catSheet.getDataRange().getValues();
  const skuMap = {};
  for (let i = 1; i < catData.length; i++) skuMap[String(catData[i][0])] = i;

  let totalQty = 0;
  const detailRows = [];
  const logRows = [];
  const updatedStocks = {};

  items.forEach(item => {
    const qty = Number(item.qty) || 0;
    if (qty <= 0) return;
    const rowIdx = skuMap[item.sku];
    if (rowIdx === undefined) throw new Error('找不到商品編號: ' + item.sku);
    const row = catData[rowIdx];
    const beforeStock = Number(row[14]) || 0;
    const delta = qty * multiplier;
    const afterStock = beforeStock + delta;

    catData[rowIdx][14] = afterStock;
    updatedStocks[item.sku] = afterStock;
    totalQty += qty;

    detailRows.push([orderId, item.sku, row[2], row[4], row[5], row[8], qty, Number(row[13]) || 0]);
    logRows.push([nowStr, orderId, type, item.sku, row[8], beforeStock, delta, afterStock, `${targetName}${note ? ' / ' + note : ''}`]);
  });

  const stockCol = catData.slice(1).map(r => [r[14]]);
  catSheet.getRange(2, 15, stockCol.length, 1).setValues(stockCol);
  orderSheet.appendRow([orderId, nowStr, type, targetName, totalQty, note, '正常']);
  if (detailRows.length > 0) detailSheet.getRange(detailSheet.getLastRow() + 1, 1, detailRows.length, detailRows[0].length).setValues(detailRows);
  if (logRows.length > 0) logSheet.getRange(logSheet.getLastRow() + 1, 1, logRows.length, logRows[0].length).setValues(logRows);

  return { success: true, orderId: orderId, dateTime: nowStr, totalQty: totalQty, updatedStocks: updatedStocks };
}

function handleVoidOrder(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const logSheet = ss.getSheetByName(SHEET_LOGS);

  const orderId = payload.orderId;
  const reason = payload.reason || '手動作廢';

  const orderData = orderSheet.getDataRange().getValues();
  let orderRowIdx = -1, orderType = '', orderStatus = '';
  for (let i = 1; i < orderData.length; i++) {
    if (String(orderData[i][0]) === orderId) {
      orderRowIdx = i;
      orderType = String(orderData[i][2]);
      orderStatus = String(orderData[i][6]);
      if (orderStatus === '作廢' || orderStatus === '已取消') throw new Error('此單據已作廢或取消');
      break;
    }
  }
  if (orderRowIdx === -1) throw new Error('找不到單號: ' + orderId);

  const oldNote = orderData[orderRowIdx][5] || '';

  // 若為尚未扣庫存的「待處理」線上訂單，直接取消不異動庫存
  if (orderStatus === '待處理') {
    orderSheet.getRange(orderRowIdx + 1, 7).setValue('已取消');
    orderSheet.getRange(orderRowIdx + 1, 6).setValue(`${oldNote} [已取消:${reason}]`.trim());
    return { success: true, orderId: orderId };
  }

  let reverseMultiplier = 0;
  if (orderType === '進貨' || orderType === '客退') reverseMultiplier = -1;
  else if (orderType === '銷貨' || orderType === '廠退' || (orderType === '線上訂單' && orderStatus === '已出貨')) reverseMultiplier = 1;

  const items = getOrderDetailData(orderId);
  const catData = catSheet.getDataRange().getValues();
  const skuMap = {};
  for (let i = 1; i < catData.length; i++) skuMap[String(catData[i][0])] = i;

  const nowStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
  const logRows = [];

  items.forEach(item => {
    const rowIdx = skuMap[item.sku];
    if (rowIdx === undefined) return;
    const beforeStock = Number(catData[rowIdx][14]) || 0;
    const delta = item.qty * reverseMultiplier;
    const afterStock = beforeStock + delta;
    catData[rowIdx][14] = afterStock;
    logRows.push([nowStr, orderId, '單據作廢', item.sku, item.name, beforeStock, delta, afterStock, `作廢原${orderType}單：${reason}`]);
  });

  const stockCol = catData.slice(1).map(r => [r[14]]);
  catSheet.getRange(2, 15, stockCol.length, 1).setValues(stockCol);
  orderSheet.getRange(orderRowIdx + 1, 7).setValue('作廢');
  orderSheet.getRange(orderRowIdx + 1, 6).setValue(`${oldNote} [已作廢:${reason}]`.trim());
  if (logRows.length > 0) logSheet.getRange(logSheet.getLastRow() + 1, 1, logRows.length, logRows[0].length).setValues(logRows);

  return { success: true, orderId: orderId };
}

function handleStocktake(payload) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const catSheet = ss.getSheetByName(SHEET_CATALOG);
  const orderSheet = ss.getSheetByName(SHEET_ORDERS);
  const logSheet = ss.getSheetByName(SHEET_LOGS);

  const items = payload.items || [];
  const note = payload.note || '定期盤點校正';
  const catData = catSheet.getDataRange().getValues();
  const skuMap = {};
  for (let i = 1; i < catData.length; i++) skuMap[String(catData[i][0])] = i;

  const nowStr = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss');
  const orderId = generateOrderId('盤點');
  const logRows = [];
  let diffTotal = 0;

  items.forEach(item => {
    const rowIdx = skuMap[item.sku];
    if (rowIdx === undefined) return;
    const beforeStock = Number(catData[rowIdx][14]) || 0;
    const afterStock = Number(item.actualQty);
    const delta = afterStock - beforeStock;
    if (delta === 0) return;
    catData[rowIdx][14] = afterStock;
    diffTotal += delta;
    logRows.push([nowStr, orderId, '盤點校正', item.sku, catData[rowIdx][8], beforeStock, delta, afterStock, note]);
  });

  if (logRows.length === 0) return { success: true, message: '無庫存差異' };

  const stockCol = catData.slice(1).map(r => [r[14]]);
  catSheet.getRange(2, 15, stockCol.length, 1).setValues(stockCol);
  orderSheet.appendRow([orderId, nowStr, '盤點', '內部盤點', diffTotal, note, '正常']);
  logSheet.getRange(logSheet.getLastRow() + 1, 1, logRows.length, logRows[0].length).setValues(logRows);

  return { success: true, orderId: orderId, adjustedCount: logRows.length };
}
