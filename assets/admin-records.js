    function getOrderSemesterLabel(dateTimeStr) {
        const m = String(dateTimeStr || '').match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
        if (!m) return '';
        const y = parseInt(m[1], 10);
        const mo = parseInt(m[2], 10);
        if (mo >= 8) return `${y - 1911}(一)`;
        if (mo === 1) return `${y - 1912}(一)`;
        return `${y - 1912}(二)`;
    }

    function matchesOrderPeriodFilter(o, periodVal) {
        if (!periodVal) return true;
        if (periodVal === 'RECENT_180') {
            const m = String(o.dateTime || '').match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
            if (!m) return true;
            const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
            const cutoff = Date.now() - (180 * 24 * 60 * 60 * 1000);
            return dt.getTime() >= cutoff;
        }
        return getOrderSemesterLabel(o.dateTime) === periodVal;
    }

    function populateOrderSemesterFilter() {
        const sel = document.getElementById('ord-semester-filter');
        if (!sel) return;
        const cur = sel.value;
        const sems = [...new Set(ordersCache.map(o => getOrderSemesterLabel(o.dateTime)).filter(Boolean))]
            .sort((a, b) => b.localeCompare(a, 'zh-Hant'));
        const opts = [
            '<option value="">全部期間（含歷史封存）</option>',
            '<option value="RECENT_180">近 6 個月（現行作業）</option>',
            ...sems.map(s => `<option value="${escapeHtml(s)}">📅 ${escapeHtml(s)} 學期</option>`)
        ];
        sel.innerHTML = opts.join('');
        if ([...sel.options].some(opt => opt.value === cur)) sel.value = cur;
    }

    function renderOrders() {
        populateOrderSemesterFilter();
        const periodFilter = document.getElementById('ord-semester-filter')?.value || '';
        const scopedOrders = ordersCache.filter(o => matchesOrderPeriodFilter(o, periodFilter));

        let pendingCnt = 0, orderedCnt = 0, arrivedCnt = 0, activeWebAmt = 0;
        let poCnt = 0, poAmt = 0;
        let soCnt = 0, soAmt = 0, soProfit = 0;
        let unpaidCnt = 0, unpaidAmt = 0;

        scopedOrders.forEach(o => {
            const amt = Number(o.finalTotal) || 0;
            const isVoid = (o.status === '作廢' || o.status === '已取消');
            if (o.type === '線上訂單' && !isVoid) {
                if (o.status === '待處理') { pendingCnt++; activeWebAmt += amt; }
                else if (o.status === '已轉進貨' || o.status === '已叫貨') { orderedCnt++; activeWebAmt += amt; }
                else if (o.status === '已到貨') { arrivedCnt++; activeWebAmt += amt; }
            }
            if (o.type === '進貨' && !isVoid) { poCnt++; poAmt += amt; }
            if (o.type === '銷貨' && !isVoid) {
                soCnt++;
                soAmt += amt;
                soProfit += (Number(o.estProfit) || 0);
            }
        });

        // 與應收帳款頁完全統一口徑：僅「已出貨 / 已開票」銷貨單（及客退）計入未收款應收（同步套用期間篩選）
        getArEligibleOrders().filter(o => matchesOrderPeriodFilter(o, periodFilter)).forEach(o => {
            if ((o.paymentStatus || '未收款') !== '已收款') {
                unpaidAmt += getArSignedAmount(o);
                if (o.type !== '客退') unpaidCnt++;
            }
        });

        document.getElementById('kpi-pending').innerText = `${pendingCnt} / ${orderedCnt} / ${arrivedCnt}`;
        document.getElementById('kpi-pending-amt').innerText = `進行中訂單：${fmtMoney(activeWebAmt)}`;
        document.getElementById('kpi-so').innerText = fmtMoney(soAmt);
        document.getElementById('kpi-so-amt').innerText = `${soCnt} 筆銷貨單`;
        document.getElementById('kpi-po').innerText = fmtMoney(poAmt);
        document.getElementById('kpi-po-amt').innerText = `${poCnt} 筆進貨單`;
        document.getElementById('kpi-profit').innerText = fmtMoney(soProfit);
        const marginPct = soAmt > 0 ? Math.round((soProfit / soAmt) * 1000) / 10 : 0;
        document.getElementById('kpi-profit-rate').innerText = `平均毛利率 ${marginPct}%`;
        document.getElementById('kpi-unpaid').innerText = fmtMoney(unpaidAmt);
        document.getElementById('kpi-unpaid-cnt').innerText = `${unpaidCnt} 筆待收款`;

        const kw = (document.getElementById('ord-search').value || '').trim().toLowerCase();
        const typeFilter = document.getElementById('ord-type-filter').value;
        const statusFilter = document.getElementById('ord-status-filter').value;
        const payFilter = document.getElementById('ord-pay-filter').value;

        const list = scopedOrders.filter(o => {
            if (typeFilter && o.type !== typeFilter) return false;
            if (statusFilter) {
                if (statusFilter === '作廢') {
                    if (o.status !== '作廢' && o.status !== '已取消') return false;
                } else if (o.status !== statusFilter) return false;
            }
            if (payFilter && (o.paymentStatus || '') !== payFilter) return false;
            if (kw && !`${o.orderId} ${o.targetName} ${o.note}`.toLowerCase().includes(kw)) return false;
            return true;
        });

        const tbody = document.getElementById('orders-tbody');
        if (!list.length) {
            tbody.innerHTML = '<tr><td colspan="11" class="center" style="padding:24px;color:#64748b;">查無符合條件的單據資料</td></tr>';
            return;
        }

        tbody.innerHTML = list.map(o => {
            const isVoid = (o.status === '作廢' || o.status === '已取消');
            const isWeb = (o.type === '線上訂單');
            const isPO = (o.type === '進貨');
            const isSO = (o.type === '銷貨');
            const isPending = (o.status === '待處理');
            const isOrdered = (o.status === '已轉進貨' || o.status === '已叫貨');
            const isArrived = (o.status === '已到貨');

            let statusHtml = `<span class="${isVoid ? '' : 'status-ok'}">${escapeHtml(o.status)}</span>`;
            if (isPending || o.status === '未到貨') statusHtml = `<span class="badge" style="background:#fef3c7; color:#b45309; border:1px solid #fcd34d;">${escapeHtml(o.status)}</span>`;
            else if (isOrdered || o.status === '部分到貨' || o.status === '待出貨' || o.status === '已轉銷貨') statusHtml = `<span class="badge" style="background:#dbeafe; color:#1d4ed8; border:1px solid #93c5fd;">${escapeHtml(o.status)}</span>`;
            else if (isArrived) statusHtml = `<span class="badge" style="background:#ccfbf1; color:#0f766e; border:1px solid #5eead4;">📦 已到貨</span>`;
            else if (o.status === '已出貨') statusHtml = `<span class="badge" style="background:#dcfce7; color:#15803d; border:1px solid #86efac;">🚚 已出貨</span>`;
            else if (o.status === '已開票') statusHtml = `<span class="badge" style="background:#e0e7ff; color:#3730a3; border:1px solid #a5b4fc;">🧾 已開票</span>`;
            else if (o.status === '已收款') statusHtml = `<span class="badge" style="background:#bbf7d0; color:#166534; border:1px solid #4ade80;">💰 已收款</span>`;

            let typeStyle = '';
            if (isWeb) typeStyle = 'background:#eff6ff; color:#1d4ed8;';
            else if (isPO) typeStyle = 'background:#f0fdf4; color:#15803d;';
            else if (isSO) typeStyle = 'background:#eef2f7; color:#1e3a5f;';

            const rowBg = isPending ? 'background:#fffbeb;' : (isArrived ? 'background:#f0fdfa;' : (isOrdered ? 'background:#f8fafc;' : ''));

            // 收付款狀態標籤（僅已出貨/已開票/已收款銷貨單、進貨單、客退單、廠退單可操作收付款）
            let payHtml = '<span style="color:#94a3b8;">-</span>';
            const canTogglePay = !isVoid && (
                (isSO && ['已出貨', '已開票', '已收款', '正常'].includes(o.status)) ||
                isPO || o.type === '客退' || o.type === '廠退'
            );
            if (canTogglePay) {
                const defaultPay = isPO ? '未付款' : (o.type === '廠退' ? '未退款' : '未收款');
                const curPay = o.paymentStatus || defaultPay;
                const isDone = (curPay === '已收款' || curPay === '已付款' || curPay === '已退款');
                payHtml = `<button type="button" class="pay-pill ${isDone ? 'pay-paid' : 'pay-unpaid'}" onclick="togglePaymentStatus('${o.orderId}', '${curPay}')" title="點擊切換收付款狀態">${curPay}</button>`;
            }

            // 嚴格單向流程按鈕（每步僅顯示下一個合法動作，不可跳步、不可重複轉單）
            let actionsHtml = '';
            if (!isVoid) {
                if (isWeb) {
                    if (isPending) {
                        actionsHtml += `<button class="btn-sm btn-po" onclick="startConvertOrder('${o.orderId}', '進貨')">📥 轉進貨</button> `;
                    } else if (isArrived) {
                        actionsHtml += `<button class="btn-sm btn-so" onclick="startConvertOrder('${o.orderId}', '銷貨')">📤 轉銷貨</button> `;
                    }
                    if (isArrived || o.status === '已出貨') {
                        actionsHtml += `<button class="btn-sm" style="background:#f0fdf4; border-color:#22c55e; color:#15803d;" onclick="openNotifyModal('${o.orderId}')">📢 通知</button> `;
                    }
                } else if (isPO) {
                    if (o.status === '未到貨' || o.status === '部分到貨' || o.status === '正常') {
                        actionsHtml += `<button class="btn-sm btn-arrived" onclick="openReceivePOModal('${o.orderId}')">📦 到貨入庫</button> `;
                    }
                } else if (isSO) {
                    if (o.status === '待出貨') {
                        actionsHtml += `<button class="btn-sm btn-so" onclick="confirmShipment('${o.orderId}')">🚚 確認出貨</button> `;
                    } else if (o.status === '已開票') {
                        actionsHtml += `<button class="btn-sm" style="color:#b91c1c; border-color:#fca5a5;" onclick="voidInvoiceOrder('${o.orderId}')">🚫 作廢發票</button> `;
                    }
                    if (['已出貨', '已開票', '已收款'].includes(o.status)) {
                        actionsHtml += `<button class="btn-sm" style="background:#f0fdf4; border-color:#22c55e; color:#15803d;" onclick="openNotifyModal('${o.orderId}')">📢 通知</button> `;
                    }
                }
            }
            actionsHtml += `<button class="btn-sm" onclick="viewOrderDetail('${o.orderId}')">明細/補印</button> `;
            if (!isVoid && o.status !== '已收款' && !(isPO && o.paymentStatus === '已付款')) actionsHtml += `<button class="btn-danger" onclick="voidOrder('${o.orderId}')">${isPending ? '取消' : '作廢'}</button>`;

            const origAmt = Number(o.origTotal) || 0;
            const finalAmt = Number(o.finalTotal) || 0;

            return `<tr class="${isVoid ? 'status-void' : ''}" style="${rowBg}">
                <td style="font-family:Consolas,monospace; font-weight:600; white-space:nowrap;">${escapeHtml(o.orderId)}</td>
                <td style="font-size:12px; white-space:nowrap;">${escapeHtml(o.dateTime)}</td>
                <td class="center"><span class="badge badge-cat" style="${typeStyle}">${escapeHtml(o.type)}</span></td>
                <td><strong>${escapeHtml(o.targetName)}</strong></td>
                <td class="num">${o.totalQty}</td>
                <td class="num" style="color:#64748b;">${origAmt > 0 ? fmtMoney(origAmt) : '-'}</td>
                <td class="num" style="color:#dc2626;">${finalAmt > 0 ? fmtMoney(finalAmt) : '-'}</td>
                <td style="font-size:12px; color:#475569;">${escapeHtml(o.note || '')}</td>
                <td class="center">${payHtml}</td>
                <td class="center">${statusHtml}</td>
                <td class="center" style="white-space:nowrap;">${actionsHtml}</td>
            </tr>`;
        }).join('');
    }


    let activeReceivePO = null;

    async function openReceivePOModal(orderId) {
        showLoading(`正在讀取進貨單 ${orderId} 明細...`);
        try {
            const rawDetails = await apiGet({ action: 'getOrderDetail', orderId });
            if (!rawDetails.length) { alert('此進貨單無明細'); return; }
            // 同 SKU 明細合併加總，避免多列重複入庫
            const mergedMap = {};
            const details = [];
            rawDetails.forEach(d => {
                const sku = String(d.sku || '').trim();
                if (!mergedMap[sku]) {
                    mergedMap[sku] = { ...d, sku, qty: Number(d.qty) || 0, receivedQty: Number(d.receivedQty) || 0 };
                    details.push(mergedMap[sku]);
                } else {
                    mergedMap[sku].qty += Number(d.qty) || 0;
                    mergedMap[sku].receivedQty += Number(d.receivedQty) || 0;
                }
            });
            activeReceivePO = { orderId, details };
            document.getElementById('recv-po-title').innerText = `📦 進貨單到貨入庫：${orderId}`;
            document.getElementById('recv-po-note').value = '';

            let html = `<table class="data-table"><thead><tr>
                <th>出版社 / 年級</th><th>書名</th><th class="num">訂購數</th><th class="num">已入庫</th><th class="num">未到數</th><th class="center">本次實到入庫</th>
            </tr></thead><tbody>`;
            details.forEach((d, idx) => {
                const ordQty = Number(d.qty) || 0;
                const prevRecv = Number(d.receivedQty) || 0;
                const rem = Math.max(0, ordQty - prevRecv);
                html += `<tr>
                    <td>${escapeHtml(d.publisher)}<br><small style="color:#64748b;">${escapeHtml(d.grade)} ${escapeHtml(d.subject)}</small></td>
                    <td><strong>${escapeHtml(d.name)}</strong></td>
                    <td class="num">${ordQty}</td>
                    <td class="num" style="color:#15803d;">${prevRecv}</td>
                    <td class="num" style="color:${rem > 0 ? '#dc2626' : '#64748b'}; font-weight:700;">${rem}</td>
                    <td class="center">
                        <input type="number" min="0" max="${rem}" value="${rem}" data-recv-idx="${idx}" ${rem === 0 ? 'disabled' : ''}
                            style="width:64px; text-align:center; padding:4px; border:1px solid #0d9488; border-radius:6px; font-weight:800;"
                            oninput="validateReceivePOInputs()">
                    </td>
                </tr>`;
            });
            html += `</tbody></table>`;
            document.getElementById('recv-po-body').innerHTML = html;
            validateReceivePOInputs();
            document.getElementById('receive-po-modal').classList.add('show');
        } catch (err) {
            alert('讀取進貨單明細失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    function validateReceivePOInputs() {
        let sum = 0;
        document.querySelectorAll('#recv-po-body input[data-recv-idx]').forEach(inp => {
            const max = Number(inp.max) || 0;
            let v = parseInt(inp.value, 10);
            if (isNaN(v) || v < 0) v = 0;
            if (v > max) { v = max; inp.value = max; }
            sum += v;
        });
        const btn = document.getElementById('btn-confirm-recv-po');
        if (btn) btn.disabled = (sum <= 0);
    }

    async function submitReceivePO() {
        if (!activeReceivePO) return;
        const receivedItems = [];
        let totalAdd = 0;
        document.querySelectorAll('#recv-po-body input[data-recv-idx]').forEach(inp => {
            const idx = Number(inp.dataset.recvIdx);
            const q = parseInt(inp.value, 10) || 0;
            if (q > 0) {
                receivedItems.push({ sku: activeReceivePO.details[idx].sku, receiveQty: q });
                totalAdd += q;
            }
        });
        if (totalAdd <= 0) return;
        if (!confirm(`確認為進貨單【${activeReceivePO.orderId}】入庫 ${totalAdd} 本並同步累加庫存嗎？`)) return;

        showLoading('正在執行到貨入庫並更新庫存...');
        try {
            const note = document.getElementById('recv-po-note').value.trim();
            const res = await apiPost({
                action: 'receivePurchaseOrder',
                orderId: activeReceivePO.orderId,
                receivedItems,
                note
            });
            closeModal('receive-po-modal');
            await refreshAll(false);
            showToast(`✅ 進貨單 ${activeReceivePO.orderId} 已入庫 +${res.receivedQty} 本（狀態：${res.status}）`);
        } catch (err) {
            alert('到貨入庫失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    async function confirmShipment(orderId) {
        if (!confirm(`確認將銷貨單【${orderId}】正式出貨並扣減庫存嗎？
（出貨後將可開立發票並計入應收帳款）`)) return;
        showLoading('正在確認出貨並扣減庫存...');
        try {
            await apiPost({ action: 'confirmShipment', orderId });
            await refreshAll(false);
            showToast(`🚚 銷貨單 ${orderId} 已確認出貨並扣減庫存！`);
        } catch (err) {
            alert('確認出貨失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    async function voidInvoiceOrder(orderId) {
        const rawReason = prompt(`確定要作廢單據【${orderId}】的發票嗎？
（作廢後將保留紀錄並退回「已出貨」狀態以便重開）

請輸入作廢原因（必填）：`, '');
        if (rawReason === null) return;
        const reason = rawReason.trim();
        if (!reason) {
            alert('⚠️ 作廢發票原因為必填欄位，不可空白！');
            return;
        }
        showLoading('正在作廢發票並保留紀錄...');
        try {
            await apiPost({ action: 'voidInvoice', orderId, reason });
            await refreshAll(false);
            showToast(`🚫 單據 ${orderId} 發票已作廢並留存紀錄`);
        } catch (err) {
            alert('作廢發票失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    async function markOrderArrived(orderId) {
        if (!confirm(`確認標記訂單【${orderId}】書籍已到店？\n（買家透過 Email 查詢時也會同步看到「書籍已到店，可聯繫取書」）`)) return;
        showLoading('正在更新為已到貨狀態...');
        try {
            await apiPost({ action: 'markArrived', orderId });
            showToast(`📦 訂單 ${orderId} 已標記為「已到貨」`);
            ordersCache = await apiGet({ action: 'getOrders' });
            renderOrders();
        } catch (err) {
            alert('更新失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    async function togglePaymentStatus(orderId, currentStatus) {
        let nextStatus = '已收款';
        if (currentStatus === '未收款') nextStatus = '已收款';
        else if (currentStatus === '已收款') nextStatus = '未收款';
        else if (currentStatus === '未付款') nextStatus = '已付款';
        else if (currentStatus === '已付款') nextStatus = '未付款';
        else if (currentStatus === '未退款') nextStatus = '已退款';
        else if (currentStatus === '已退款') nextStatus = '未退款';

        if (!confirm(`確認將單據【${orderId}】的收付款狀態由「${currentStatus}」改為「${nextStatus}」嗎？`)) return;

        showLoading(`正在更新收付款狀態為「${nextStatus}」...`);
        try {
            await apiPost({ action: 'updatePaymentStatus', orderId, paymentStatus: nextStatus });
            showToast(`✅ 單據 ${orderId} 已更新為「${nextStatus}」`);
            ordersCache = await apiGet({ action: 'getOrders' });
            renderOrders();
        } catch (err) {
            alert('更新失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    let activeNotifyOrder = null;

    function openNotifyModal(orderId) {
        const o = ordersCache.find(x => x.orderId === orderId);
        if (!o) return;
        const linkedWeb = (o.type === '線上訂單')
            ? o
            : ordersCache.find(x => x.type === '線上訂單' && x.orderId === o.sourceOrderId);
        const info = linkedWeb || o;
        activeNotifyOrder = { order: o, info };

        const defaultType = (o.status === '已到貨') ? 'arrived' : 'shipped';
        document.getElementById('notify-type-select').value = defaultType;
        document.getElementById('notify-custom-note').value = '';
        document.getElementById('notify-modal-title').innerText = `📢 通知客戶：${o.orderId}`;

        const emailTxt = info.email ? escapeHtml(info.email) : '<span style="color:#b45309;">（無 Email，僅可用 LINE 複製）</span>';
        document.getElementById('notify-order-summary').innerHTML =
            `<strong>客戶：</strong>${escapeHtml(info.customerName || o.targetName)}` +
            (info.contactPerson ? `（${escapeHtml(info.contactPerson)} / ${escapeHtml(info.phone || '-')}）` : '') + `<br>` +
            `<strong>單號：</strong>${escapeHtml(info.orderId)} ｜ <strong>本數：</strong>${o.totalQty} 本 ｜ <strong>金額：</strong><span style="color:#dc2626; font-weight:800;">${fmtMoney(o.finalTotal)}</span><br>` +
            `<strong>Email：</strong>${emailTxt}`;

        const emailBtn = document.getElementById('btn-send-notify-email');
        if (emailBtn) emailBtn.disabled = !(info.email && info.email.includes('@'));

        refreshNotifyPreview();
        document.getElementById('notify-modal').classList.add('show');
    }

    function refreshNotifyPreview() {
        if (!activeNotifyOrder) return;
        const { order, info } = activeNotifyOrder;
        const notifyType = document.getElementById('notify-type-select').value;
        const customNote = (document.getElementById('notify-custom-note').value || '').trim();
        const isShipped = (notifyType === 'shipped');
        const header = isShipped
            ? '【鍠嘉文化｜有誠意書坊 🚚 出貨通知】'
            : '【鍠嘉文化｜有誠意書坊 📦 到貨取書通知】';
        const bodyLead = isShipped
            ? '您好，您訂購的參考書已安排出貨／交付，請留意收件或取書。'
            : '您好，您訂購的參考書已全數到店並清點完成，歡迎前來取書或與我們聯繫配送！';

        const lines = [
            header,
            `${info.customerName || order.targetName}${info.contactPerson ? `（${info.contactPerson}）` : ''} ${bodyLead}`,
            `單據編號：${info.orderId}`,
            `訂購本數：${order.totalQty} 本`,
            `應付金額：${fmtMoney(order.finalTotal)}`
        ];
        if (customNote) lines.push(`備註說明：${customNote}`);
        lines.push('取書地點：彰化縣員林市員大路一段250巷15號（電話：04-8392577）');

        document.getElementById('notify-line-preview').value = lines.join('\n');
    }

    function copyNotifyLineText() {
        const text = document.getElementById('notify-line-preview').value;
        if (!text) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text)
                .then(() => showToast('💬 已複製 LINE 通知文案，可直接貼上發送！'))
                .catch(() => {
                    const ta = document.getElementById('notify-line-preview');
                    ta.select();
                    document.execCommand('copy');
                    showToast('💬 已複製 LINE 通知文案！');
                });
        } else {
            const ta = document.getElementById('notify-line-preview');
            ta.select();
            document.execCommand('copy');
            showToast('💬 已複製 LINE 通知文案！');
        }
    }

    async function sendNotifyEmail() {
        if (!activeNotifyOrder) return;
        const { order, info } = activeNotifyOrder;
        const notifyType = document.getElementById('notify-type-select').value;
        const customNote = (document.getElementById('notify-custom-note').value || '').trim();
        const label = notifyType === 'shipped' ? '出貨通知' : '到貨取書通知';
        if (!confirm(`確認寄送「${label}」Email 至 ${info.email} 嗎？`)) return;

        showLoading('正在寄送通知 Email...');
        try {
            const res = await apiPost({
                action: 'sendOrderNotification',
                orderId: order.orderId,
                notifyType,
                customNote
            });
            closeModal('notify-modal');
            showToast(`📧 已成功寄送${label}至 ${res.email}！`);
        } catch (err) {
            alert('寄送通知信失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    async function viewOrderDetail(orderId) {
        const order = ordersCache.find(o => o.orderId === orderId);
        if (!order) return;

        showLoading('讀取單據明細...');
        try {
            const details = await apiGet({ action: 'getOrderDetail', orderId });
            document.getElementById('detail-modal-title').innerText = `單據明細：${orderId}（${order.type}）`;

            let calcOrig = 0, calcFinal = 0, calcCost = 0;
            const enriched = details.map(d => {
                const b = skuMap[d.sku] || {
                    sku: d.sku, publisher: d.publisher, grade: d.grade, subject: d.subject,
                    name: d.name, category: d.name, version: '', target: '', price: d.price || 0, defaultDiscount: 100, purchasePrice: 0
                };
                const price = Number(d.price) || Number(b.price) || 0;
                const disc = (d.discount !== undefined && Number(d.discount) > 0) ? Number(d.discount) : (b.defaultDiscount || 100);
                const unitPrice = (d.unitPrice !== undefined && d.unitPrice !== '') ? Number(d.unitPrice) : Math.round(price * disc / 100);
                const subTotal = (d.subTotal !== undefined && d.subTotal !== '') ? Number(d.subTotal) : (unitPrice * d.qty);
                const unitCost = (Number(d.unitCost) > 0) ? Number(d.unitCost) : (Number(b.purchasePrice) || 0);
                calcOrig += price * d.qty;
                calcFinal += subTotal;
                calcCost += unitCost * d.qty;
                return { ...b, ...d, price, discount: disc, unitPrice, finalSub: subTotal, unitCost };
            });

            const estProfit = calcFinal - calcCost;
            const showProfitHtml = (order.type === '銷貨' || order.type === '線上訂單') && calcCost > 0
                ? `<br><strong>預估進貨成本：</strong>${fmtMoney(calcCost)} &nbsp;|&nbsp; <strong>預估毛利：</strong><span style="color:#15803d; font-weight:800;">${fmtMoney(estProfit)}</span>`
                : '';

            let html = `<div style="margin-bottom:12px; font-size:14px; line-height:1.7; background:#f8fafc; padding:10px 12px; border-radius:8px;">
                <strong>對象：</strong>${escapeHtml(order.targetName)} &nbsp;|&nbsp; <strong>時間：</strong>${escapeHtml(order.dateTime)}<br>
                <strong>總本數：</strong>${order.totalQty} 本 &nbsp;|&nbsp; <strong>原價總計：</strong>${fmtMoney(calcOrig)} &nbsp;|&nbsp;
                <strong>折後總額：</strong><span style="color:#dc2626; font-weight:800;">${fmtMoney(calcFinal)}</span>
                ${showProfitHtml}
                ${order.note ? `<br><strong>備註：</strong>${escapeHtml(order.note)}` : ''}
            </div>`;

            if (!enriched.length) {
                html += '<p style="color:#64748b;">此單據無書籍明細。</p>';
            } else {
                const isWebOrder = (order.type === '線上訂單');
                html += `<table class="data-table"><thead><tr>
                    <th>出版社</th><th>年級/科目</th><th>書名</th>
                    <th class="num">定價</th><th class="num">折數</th><th class="num">折後價</th><th class="num">數量</th>
                    ${isWebOrder ? '<th class="center">已轉進 / 已轉銷</th>' : ''}
                    <th class="num">小計</th>
                </tr></thead><tbody>`;
                enriched.forEach(d => {
                    const poDone = Number(d.convertedPoQty) || 0;
                    const soDone = Number(d.convertedSoQty) || 0;
                    html += `<tr>
                        <td>${escapeHtml(d.publisher)}</td>
                        <td>${escapeHtml(d.grade)} ${escapeHtml(d.subject)}</td>
                        <td>${escapeHtml(d.name)}</td>
                        <td class="num">${d.price > 0 ? '$' + d.price : (d.unitPrice > 0 ? '固定進價' : '-')}</td>
                        <td class="num">${d.price > 0 ? d.discount + '%' : '-'}</td>
                        <td class="num">${d.unitPrice > 0 ? '$' + d.unitPrice : '-'}</td>
                        <td class="num">${d.qty}</td>
                        ${isWebOrder ? `<td class="center" style="font-size:12px;">進 ${poDone}/${d.qty} ｜ 銷 ${soDone}/${d.qty}</td>` : ''}
                        <td class="num" style="font-weight:700;">${d.finalSub > 0 ? '$' + d.finalSub.toLocaleString() : '-'}</td>
                    </tr>`;
                });
                html += '</tbody></table>';
            }

            document.getElementById('detail-modal-body').innerHTML = html;
            const reprintBtn = document.getElementById('detail-reprint-btn');
            reprintBtn.classList.toggle('hidden', !enriched.length);
            reprintBtn.onclick = () => {
                const hidePrice = document.getElementById('modal-hide-price-check').checked;
                const printFormat = document.getElementById('modal-print-format').value;
                closeModal('detail-modal');
                generateNativePDF({
                    orderId: order.orderId,
                    type: order.type,
                    targetName: order.targetName,
                    dateStr: order.dateTime.split(' ')[0],
                    note: order.note,
                    items: enriched,
                    hidePrice,
                    printFormat
                });
            };

            document.getElementById('detail-modal').classList.add('show');
        } catch (err) {
            alert('讀取明細失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    async function voidOrder(orderId) {
        const rawReason = prompt(`確定要取消 / 作廢單據【${orderId}】嗎？\n\n請輸入原因（必填）：`, '');
        if (rawReason === null) return;
        const reason = rawReason.trim();
        if (!reason) {
            alert('⚠️ 取消／作廢原因為必填欄位，不可空白！');
            return;
        }

        showLoading('正在更新單據狀態...');
        try {
            await apiPost({ action: 'voidOrder', orderId, reason });
            showToast(`✅ 單據 ${orderId} 已作廢/取消`);
            ordersCache = await apiGet({ action: 'getOrders' });
            renderOrders();
        } catch (err) {
            alert('操作失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    // ==========================================
    // 原生 A4 橫式 PDF 列印引擎（支援金額彙總與隱藏金額切換）
    // ==========================================
    function generateNativePDF(orderData) {
        const { orderId, type, targetName, dateStr, note, items, hidePrice, printFormat } = orderData;
        if (!items || !items.length) return;

        // 決定列印格式：進貨單預設採用「條列式廠商叫貨明細表」，銷貨/退貨預設採用「年級科目網格表」，也可手動切換
        const effectiveFormat = (!printFormat || printFormat === 'auto')
            ? (type === '進貨' ? 'itemized' : 'grid')
            : printFormat;

        if (effectiveFormat === 'itemized') {
            generateItemizedPDF(orderData);
            return;
        }

        const pubGroups = {};
        let globalTotal = 0, globalOrigAmt = 0, globalFinalAmt = 0;

        items.forEach(it => {
            if (!pubGroups[it.publisher]) pubGroups[it.publisher] = { total: 0, origAmt: 0, finalAmt: 0, items: [] };
            const origSub = (Number(it.price) || 0) * it.qty;
            const finalSub = (it.finalSub !== undefined) ? Number(it.finalSub) : (Math.round((Number(it.price) || 0) * (Number(it.discount) || 100) / 100) * it.qty);
            pubGroups[it.publisher].total += it.qty;
            pubGroups[it.publisher].origAmt += origSub;
            pubGroups[it.publisher].finalAmt += finalSub;
            pubGroups[it.publisher].items.push(it);

            globalTotal += it.qty;
            globalOrigAmt += origSub;
            globalFinalAmt += finalSub;
        });

        let printHtml = `
            <div class="print-page">
                <div class="print-content">
                    <h1 style="color: #1e3a5f; font-size: 32px; margin-bottom: 10px; letter-spacing: 3px; text-align: center;">
                        講義評量${type}總表
                    </h1>
                    <div style="font-size: 15px; margin-bottom: 22px; color: #334155; text-align: center; line-height: 1.8;">
                        <span style="margin-right: 24px;"><strong>單號：</strong>${orderId}</span>
                        <span style="margin-right: 24px;"><strong>對象：</strong>${targetName}</span>
                        <span><strong>日期：</strong>${dateStr}</span>
                        ${note ? `<br><span><strong>備註：</strong>${note}</span>` : ''}
                    </div>
                    <table class="summary-table">
                        <thead>
                            <tr>
                                <th>出版社</th>
                                <th>${type}數量 (本)</th>
                                ${hidePrice ? '' : '<th>原價小計</th><th>折後金額</th>'}
                            </tr>
                        </thead>
                        <tbody>
                            ${Object.keys(pubGroups).map(pub => `
                                <tr>
                                    <td style="font-weight:bold;">${pub}</td>
                                    <td style="color:#dc2626; font-weight:bold;">${pubGroups[pub].total}</td>
                                    ${hidePrice ? '' : `<td>$${pubGroups[pub].origAmt.toLocaleString()}</td><td style="color:#dc2626; font-weight:bold;">$${pubGroups[pub].finalAmt.toLocaleString()}</td>`}
                                </tr>
                            `).join('')}
                            <tr style="background-color:#f8fafc;">
                                <td style="font-weight:bold; font-size:20px;">總計</td>
                                <td style="color:#dc2626; font-weight:bold; font-size:22px;">${globalTotal} 本</td>
                                ${hidePrice ? '' : `<td style="font-weight:bold;">$${globalOrigAmt.toLocaleString()}</td><td style="color:#dc2626; font-weight:bold; font-size:22px;">$${globalFinalAmt.toLocaleString()}</td>`}
                            </tr>
                        </tbody>
                    </table>
                    <div style="text-align:center; font-size:13px; color:#475569; margin-top:20px;">
                        <strong>鍠嘉文化教育用品社（有誠意書坊）</strong> ｜ 彰化縣員林市員大路一段250巷15號 ｜ 電話：04-8392577
                    </div>
                </div>
            </div>
        `;

        Object.keys(pubGroups).forEach(pub => {
            const pubItems = pubGroups[pub].items;
            const pubTotal = pubGroups[pub].total;
            const pubFinalAmt = pubGroups[pub].finalAmt;

            const getRowLabel = (it) => {
                const parts = (it.sku || '').split('-');
                return parts.length >= 5 ? parts.slice(4).join('-') : (it.category || it.name);
            };
            const rowLabels = [...new Set(pubItems.map(getRowLabel))];

            const pubCatalog = catalog.filter(b => b.publisher === pub);
            const gradeCols = GRADE_ORDER.map(g => {
                const subjs = new Set();
                pubCatalog.filter(b => b.grade === g).forEach(b => subjs.add(b.subject));
                pubItems.filter(b => b.grade === g).forEach(b => subjs.add(b.subject));
                const sorted = [...subjs].sort((a, b) => {
                    const ia = SUBJECT_ORDER.indexOf(a), ib = SUBJECT_ORDER.indexOf(b);
                    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
                });
                return { grade: g, short: GRADE_SHORT[g], subjects: sorted };
            }).filter(gc => gc.subjects.length > 0);

            const qtyLookup = {};
            pubItems.forEach(it => {
                const key = `${getRowLabel(it)}|${it.grade}|${it.subject}`;
                qtyLookup[key] = (qtyLookup[key] || 0) + it.qty;
            });

            const validLookup = new Set();
            pubCatalog.forEach(b => {
                validLookup.add(`${getRowLabel(b)}|${b.grade}|${b.subject}`);
            });

            printHtml += `
                <div class="print-page">
                    <div class="print-content">
                        <h2 style="text-align:center; margin:0 0 12px 0; font-size:22px; letter-spacing:2px;">
                            國小講義評量${type}明細 - ${pub}
                        </h2>
                        <div style="display:flex; justify-content:space-between; margin-bottom:12px; font-size:14px; font-weight:bold;">
                            <div>單號：${orderId} ｜ 對象：${targetName}</div>
                            <div>日期：${dateStr}</div>
                        </div>
                        <table class="pdf-table">
                            <thead>
                                <tr>
                                    <th rowspan="2" style="width:125px;">品項 / 年級</th>
                                    ${gradeCols.map(gc => `<th colspan="${gc.subjects.length}" style="font-size:13px;">${gc.short}</th>`).join('')}
                                </tr>
                                <tr>
                                    ${gradeCols.map(gc => gc.subjects.map(s => `<th style="font-weight:normal; font-size:11px;">${s.substring(0,1)}</th>`).join('')).join('')}
                                </tr>
                            </thead>
                            <tbody>
                                ${rowLabels.map(rLabel => `
                                    <tr>
                                        <td class="pdf-cell-header">${rLabel}</td>
                                        ${gradeCols.map(gc => gc.subjects.map(s => {
                                            const key = `${rLabel}|${gc.grade}|${s}`;
                                            const q = qtyLookup[key] || 0;
                                            if (q > 0) return `<td class="pdf-cell-valid">${q}</td>`;
                                            if (!validLookup.has(key)) return `<td class="pdf-cell-invalid">&nbsp;</td>`;
                                            return `<td>&nbsp;</td>`;
                                        }).join('')).join('')}
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>

                        <div style="margin-top:18px; display:flex; justify-content:space-between; align-items:flex-end;">
                            <div style="font-size:13px; color:#333; line-height:1.5;">
                                <p style="margin:0; font-weight:bold; font-size:14px;">鍠嘉文化教育用品社 (有誠意書坊)</p>
                                <p style="margin:0;">住址: 彰化縣員林市員大路一段250巷15號</p>
                                <p style="margin:0;">電話: 04-8392577 | Email: kingwolfe01@gmail.com</p>
                            </div>
                            <div style="font-size:16px; text-align:right;">
                                <span style="font-weight:bold;">${pub} 明細數量：</span>
                                <span style="font-size:22px; font-weight:bold; color:#dc2626;">${pubTotal} 本</span>
                                ${hidePrice ? '' : `<br><span style="font-weight:bold;">${pub} 折後金額：</span><span style="font-size:20px; font-weight:bold; color:#1e3a5f;">$${pubFinalAmt.toLocaleString()}</span>`}
                            </div>
                        </div>
                    </div>
                </div>
            `;
        });

        document.getElementById('print-area').innerHTML = printHtml;
        const originalTitle = document.title;
        document.title = `講義評量${type}總表_${targetName}_${orderId}`;
        window.print();
        document.title = originalTitle;
        document.getElementById('print-area').innerHTML = '';
    }



    // ==========================================
    // 條列式廠商叫貨／出貨明細表 (A4 橫式原生列印)
    // ==========================================
    function generateItemizedPDF(orderData) {
        const { orderId, type, targetName, dateStr, note, items, hidePrice } = orderData;
        const pubGroups = {};
        let globalTotal = 0, globalOrigAmt = 0, globalFinalAmt = 0;

        items.forEach(it => {
            const pub = it.publisher || '未分類';
            if (!pubGroups[pub]) pubGroups[pub] = { total: 0, origAmt: 0, finalAmt: 0, items: [] };
            const price = Number(it.price) || 0;
            const disc = Number(it.discount) || 100;
            const unitPrice = (it.unitPrice !== undefined && Number(it.unitPrice) > 0) ? Number(it.unitPrice) : Math.round(price * disc / 100);
            const origSub = price * it.qty;
            const finalSub = (it.finalSub !== undefined) ? Number(it.finalSub) : (unitPrice * it.qty);

            pubGroups[pub].total += it.qty;
            pubGroups[pub].origAmt += origSub;
            pubGroups[pub].finalAmt += finalSub;
            pubGroups[pub].items.push({ ...it, price, disc, unitPrice, finalSub });

            globalTotal += it.qty;
            globalOrigAmt += origSub;
            globalFinalAmt += finalSub;
        });

        let sectionsHtml = '';
        Object.keys(pubGroups).forEach(pub => {
            const grp = pubGroups[pub];
            const rows = grp.items.map((it, idx) => {
                const barcodeStr = it.barcode || it.pubCode || it.subBarcode || '-';
                const priceCell = it.price > 0 ? '$' + it.price : '固定進價';
                const discCell = it.price > 0 ? it.disc + '%' : '-';
                return `
                <tr>
                    <td style="text-align:center; white-space:nowrap;">${idx + 1}</td>
                    <td style="text-align:center; white-space:nowrap;">${escapeHtml(it.version || '-')}</td>
                    <td style="text-align:center; white-space:nowrap;">${escapeHtml(it.grade)} ${escapeHtml(it.subject)}</td>
                    <td><strong>${escapeHtml(it.name)}</strong> <span style="font-size:10.5px; color:#475569;">(${escapeHtml(it.target || '學用')})</span></td>
                    <td style="text-align:center; font-family:Consolas,monospace; font-size:11px; white-space:nowrap;">${escapeHtml(barcodeStr)}</td>
                    ${hidePrice ? '' : `
                        <td class="num" style="white-space:nowrap;">${priceCell}</td>
                        <td style="text-align:center; white-space:nowrap;">${discCell}</td>
                        <td class="num" style="white-space:nowrap;">$${it.unitPrice}</td>
                    `}
                    <td style="text-align:center; font-weight:800; color:#dc2626; font-size:13.5px; white-space:nowrap;">${it.qty}</td>
                    ${hidePrice ? '' : `<td class="num" style="font-weight:700; white-space:nowrap;">$${it.finalSub.toLocaleString()}</td>`}
                </tr>`;
            }).join('');

            sectionsHtml += `
                <div class="itemized-pub-banner">
                    <span>📚 出版社：【${pub}】叫貨／明細清單</span>
                    <span>本出版社小計：${grp.total} 本 ${hidePrice ? '' : `｜ 折後小計：$${grp.finalAmt.toLocaleString()}`}</span>
                </div>
                <table class="itemized-table">
                    <thead>
                        <tr>
                            <th style="width:36px;">項次</th>
                            <th style="width:66px;">適用版本</th>
                            <th style="width:96px;">年級 / 科目</th>
                            <th>完整書名</th>
                            <th style="width:112px;">主條碼 / 料號</th>
                            ${hidePrice ? '' : `
                                <th style="width:58px;">定價</th>
                                <th style="width:48px;">折數</th>
                                <th style="width:62px;">${type === '進貨' ? '進貨單價' : '折後單價'}</th>
                            `}
                            <th style="width:46px;">數量</th>
                            ${hidePrice ? '' : '<th style="width:70px;">小計金額</th>'}
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            `;
        });

        const printHtml = `
            <div class="print-page" style="justify-content:flex-start; padding-top:2mm; min-height:auto;">
                <div class="print-content">
                    <div style="border-bottom:2px solid #1e3a5f; padding-bottom:6px; margin-bottom:6px; display:flex; justify-content:space-between; align-items:flex-end;">
                        <div>
                            <h1 style="margin:0; font-size:19px; color:#1e3a5f; letter-spacing:1.5px;">
                                鍠嘉文化教育用品社（有誠意書坊）— 國小參考書${escapeHtml(type)}明細單
                            </h1>
                            <div style="font-size:12px; color:#334155; margin-top:3px;">
                                <strong>單號：</strong>${escapeHtml(orderId)} &nbsp;|&nbsp; <strong>對象：</strong>${escapeHtml(targetName)} &nbsp;|&nbsp; <strong>日期：</strong>${escapeHtml(dateStr)}
                                ${note ? ` &nbsp;|&nbsp; <strong>備註：</strong>${escapeHtml(note)}` : ''}
                            </div>
                        </div>
                        <div style="text-align:right; font-size:13px; white-space:nowrap;">
                            <div>總本數：<strong style="font-size:18px; color:#dc2626;">${globalTotal} 本</strong></div>
                            ${hidePrice ? '' : `<div>${type === '進貨' ? '進貨總成本' : '折後總金額'}：<strong style="font-size:18px; color:#1e3a5f;">$${globalFinalAmt.toLocaleString()}</strong></div>`}
                        </div>
                    </div>

                    ${sectionsHtml}

                    <div style="margin-top:14px; padding-top:8px; border-top:1px dashed #94a3b8; display:flex; justify-content:space-between; font-size:12px; color:#475569;">
                        <div>鍠嘉文化教育用品社（有誠意書坊）｜彰化縣員林市員大路一段250巷15號 ｜ 電話：04-8392577</div>
                        <div>點收／經手人簽章：____________________</div>
                    </div>
                </div>
            </div>
        `;

        document.getElementById('print-area').innerHTML = printHtml;
        const originalTitle = document.title;
        document.title = `條列明細_${type}_${targetName}_${orderId}`;
        window.print();
        document.title = originalTitle;
        document.getElementById('print-area').innerHTML = '';
    }

