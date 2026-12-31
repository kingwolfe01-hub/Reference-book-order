    // ==========================================
    // 書目與價格快編 / 新增商品模組
    // ==========================================
    let dirtyCatalogMap = {}; // sku -> { price, discount, purchaseDiscount, purchasePrice }

    function normAdminSem(raw) {
        const v = String(raw || '').trim();
        if (!v || ['2026下', '2026(下)', '2026-2', '115下', '115(下)', '115-2'].includes(v)) return '115(二)';
        return v;
    }

    function populateCatalogPubFilter() {
        const semSel = document.getElementById('cat-sem-filter');
        if (semSel) {
            const curSem = semSel.value;
            const sems = [...new Set(catalog.map(b => normAdminSem(b.semester)).filter(Boolean))]
                .sort((a, b) => b.localeCompare(a, 'zh-Hant'));
            semSel.innerHTML = '<option value="">全部學期</option>' + sems.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
            if (sems.includes(curSem)) semSel.value = curSem;
        }

        const sel = document.getElementById('cat-pub-filter');
        const cur = sel.value;
        const pubs = [...new Set(catalog.map(b => b.publisher).filter(Boolean))];
        sel.innerHTML = '<option value="">全部出版社</option>' + pubs.map(p => `<option value="${p}">${p}</option>`).join('');
        if (pubs.includes(cur)) sel.value = cur;
    }

    function updateDirtyCounter() {
        document.getElementById('dirty-cat-cnt').innerText = Object.keys(dirtyCatalogMap).length;
    }

    function onCatFieldEdit(sku, field, rawVal) {
        const orig = skuMap[sku];
        if (!orig) return;
        if (!dirtyCatalogMap[sku]) {
            dirtyCatalogMap[sku] = {
                sku: sku,
                price: Number(orig.price) || 0,
                discount: Number(orig.defaultDiscount) || 100,
                purchaseDiscount: Number(orig.defaultPurchaseDiscount) || 100,
                purchasePrice: Number(orig.purchasePrice) || 0
            };
        }
        let num = Number(rawVal);
        if (isNaN(num)) num = 0;
        if (num < 0) {
            showToast('⚠️ 數值不可為負數，已自動歸零', true);
            num = 0;
        }
        if (field === 'price' || field === 'purchasePrice') {
            num = Math.min(9999, Math.max(0, Math.round(num)));
        } else if (field === 'discount' || field === 'purchaseDiscount') {
            num = Math.min(100, Math.max(1, Math.round(num)));
        }
        dirtyCatalogMap[sku][field] = num;

        // 自動連動試算進貨單價（若定價 > 0 且修改的是定價或進貨折數）
        if (field === 'price' || field === 'purchaseDiscount') {
            const p = dirtyCatalogMap[sku].price;
            const pd = dirtyCatalogMap[sku].purchaseDiscount;
            if (p > 0 && pd > 0) {
                dirtyCatalogMap[sku].purchasePrice = Math.round(p * pd / 100);
            }
        }
        updateDirtyCounter();
        renderCatalogEditor();
    }

    function renderCatalogEditor() {
        const kw = (document.getElementById('cat-search').value || '').trim().toLowerCase();
        const semF = document.getElementById('cat-sem-filter')?.value || '';
        const pubF = document.getElementById('cat-pub-filter').value;
        const gradeF = document.getElementById('cat-grade-filter').value;
        const priceF = document.getElementById('cat-price-filter').value;

        const filtered = catalog.filter(b => {
            if (semF && normAdminSem(b.semester) !== semF) return false;
            if (pubF && b.publisher !== pubF) return false;
            if (gradeF && b.grade !== gradeF) return false;
            if (priceF === 'noprice' && (Number(b.price) || 0) > 0) return false;
            if (priceF === 'dirty' && !dirtyCatalogMap[b.sku]) return false;
            if (kw && !`${b.sku} ${b.name} ${b.barcode} ${b.pubCode} ${b.category}`.toLowerCase().includes(kw)) return false;
            return true;
        });

        const tbody = document.getElementById('cat-editor-tbody');
        if (!filtered.length) {
            tbody.innerHTML = '<tr><td colspan="9" class="center" style="padding:24px; color:#64748b;">查無符合條件的商品資料</td></tr>';
            return;
        }

        const displayList = filtered.slice(0, 150);
        let html = displayList.map(b => {
            const d = dirtyCatalogMap[b.sku];
            const isDirty = !!d;
            const price = d ? d.price : (Number(b.price) || 0);
            const saleDisc = d ? d.discount : (Number(b.defaultDiscount) || 100);
            const purDisc = d ? d.purchaseDiscount : (Number(b.defaultPurchaseDiscount) || 100);
            const purPrice = d ? d.purchasePrice : (Number(b.purchasePrice) || 0);
            const estSale = price > 0 ? Math.round(price * saleDisc / 100) : 0;

            return `<tr class="${isDirty ? 'cat-row-dirty' : ''}">
                <td><strong>${b.publisher}</strong><br><small style="color:#64748b;">${b.version || ''}</small></td>
                <td>${b.grade}<br><small style="color:#475569;">${b.subject}</small></td>
                <td><strong>${b.name}</strong><br><span class="badge badge-cat">${b.category}</span> <small style="color:#64748b;">${b.target || ''}</small></td>
                <td style="font-family:Consolas,monospace; font-size:12px;">${b.barcode || b.pubCode || '-'}</td>
                <td class="num"><input type="number" min="0" class="cat-edit-input" value="${price}" onchange="onCatFieldEdit('${b.sku}', 'price', this.value)"></td>
                <td class="num"><input type="number" min="1" max="100" class="cat-edit-input" style="width:54px;" value="${saleDisc}" onchange="onCatFieldEdit('${b.sku}', 'discount', this.value)"></td>
                <td class="num" style="color:#dc2626;">${estSale > 0 ? '$' + estSale : '-'}</td>
                <td class="num"><input type="number" min="1" max="100" class="cat-edit-input" style="width:54px;" value="${purDisc}" onchange="onCatFieldEdit('${b.sku}', 'purchaseDiscount', this.value)"></td>
                <td class="num"><input type="number" min="0" class="cat-edit-input" value="${purPrice}" onchange="onCatFieldEdit('${b.sku}', 'purchasePrice', this.value)"></td>
            </tr>`;
        }).join('');

        if (filtered.length > 150) {
            html += `<tr><td colspan="9" class="center" style="padding:10px; background:#f8fafc; color:#64748b;">目前符合共 ${filtered.length} 筆（僅顯示前 150 筆，請輸入關鍵字或篩選條件縮小範圍）</td></tr>`;
        }
        tbody.innerHTML = html;
    }

    async function saveDirtyCatalogRows() {
        const updates = Object.values(dirtyCatalogMap);
        if (!updates.length) {
            alert('目前沒有任何修改中的商品資料喔！');
            return;
        }
        if (!confirm(`確認將這 ${updates.length} 筆商品的定價與折數寫入 Google 試算表「統一商品主檔」？`)) return;

        showLoading(`正在儲存 ${updates.length} 筆商品價格設定...`);
        try {
            await apiPost({ action: 'updateCatalogBatch', updates });
            dirtyCatalogMap = {};
            updateDirtyCounter();
            await refreshAll(false);
            renderCatalogEditor();
            showToast(`✅ 已成功更新 ${updates.length} 筆商品價格與折數！`);
        } catch (err) {
            alert('儲存失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    function openAddBookModal() {
        document.getElementById('nb-name').value = '';
        document.getElementById('nb-barcode').value = '';
        document.getElementById('add-book-modal').classList.add('show');
        updateAddBookBtnState();
    }

    async function submitNewBook() {
        const publisher = document.getElementById('nb-publisher').value.trim();
        const version = document.getElementById('nb-version').value.trim();
        const grade = document.getElementById('nb-grade').value;
        const subject = document.getElementById('nb-subject').value.trim();
        const category = document.getElementById('nb-category').value.trim();
        const target = document.getElementById('nb-target').value;
        const name = document.getElementById('nb-name').value.trim();
        const barcode = document.getElementById('nb-barcode').value.trim();
        const taxType = document.getElementById('nb-tax').value;
        const price = Number(document.getElementById('nb-price').value) || 0;
        const discount = Number(document.getElementById('nb-sale-disc').value) || 100;
        const purchaseDiscount = Number(document.getElementById('nb-pur-disc').value) || 100;

        if (!publisher || !version || !subject || !category || !name) {
            alert('請完整填寫「出版社」、「適用版本」、「科目」、「商品類別」與「完整書名」！');
            return;
        }
        const cleanBc = barcode.replace(/-/g, '');
        if (cleanBc && (cleanBc.length < 7 || cleanBc.length > 14 || !/^[A-Za-z0-9]+$/.test(cleanBc))) {
            alert(`條碼格式或長度不正確（${cleanBc}），須為 7～14 碼英數字！`);
            document.getElementById('nb-barcode').focus();
            return;
        }

        const sku = `115下-${grade}-${publisher}-${subject}-${version}${category}-${name}`;
        showLoading('正在新增商品至 Google 試算表...');
        try {
            await apiPost({
                action: 'addCatalogItem',
                item: {
                    sku, semester: '115(二)', publisher, version, grade, subject,
                    category, target, name, barcode, taxType, price, discount, purchaseDiscount
                }
            });
            closeModal('add-book-modal');
            await refreshAll(false);
            populateCatalogPubFilter();
            renderCatalogEditor();
            if (pendingAddToCartAfterCreate && ['sale', 'purchase', 'return'].includes(currentView)) {
                pendingAddToCartAfterCreate = false;
                const mult = Math.min(999, Math.max(1, parseInt(document.getElementById('scan-qty-mult')?.value, 10) || 1));
                cart[sku] = (cart[sku] || 0) + mult;
                scanHistory.push({ sku, delta: mult });
                bumpScanOrder(sku);
                document.getElementById('unknown-barcode-bar')?.classList.add('hidden');
                renderTabs();
                renderBookList();
                showToast(`✅ 已新增「${name}」並直接帶入本單（+${mult} 本）！`);
            } else {
                pendingAddToCartAfterCreate = false;
                showToast(`✅ 已成功新增商品「${name}」！`);
            }
        } catch (err) {
            alert('新增商品失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }


    // ==========================================
    // 開立發票批次 Excel 匯出（含應稅／免稅拆算，依「發票匯入.xls」格式）
    // ==========================================
    const INVOICE_HEADERS_26 = [
        '單號', '發票日期', '買家', '買家電話', '買家地址', '買家統編', '買家Email',
        '買家傳真', '買家負責人', '課稅別', '通關註記', '零稅率原因', '憑證號碼',
        '載具號碼', '捐贈愛心碼', '信用卡末四碼', '幣別', '匯率', '發票金額', '備註',
        '品名', '單價', '單位', '數量', '明細課稅別', '明細備註'
    ];

    let invoiceCandidateRows = []; // enriched candidates with details loaded
    let invoiceTaxIdOverrides = {}; // orderId -> taxId string

    function getItemTaxType(d, book) {
        const raw = (book && book.taxType) ? String(book.taxType).trim() : '';
        if (raw === '應稅' || raw === '免稅' || raw === '零稅率') return raw;
        const name = String(d.name || (book && book.name) || '');
        const sku = String(d.sku || '');
        if (name.includes('測驗卷') || sku.includes('測驗卷')) return '應稅';
        return '免稅';
    }

    async function openInvoiceExportModal() {
        const eligible = ordersCache.filter(o => {
            return o.type === '銷貨' && o.status === '已出貨';
        });

        if (!eligible.length) {
            alert('目前沒有狀態為「已出貨」且尚未開票的銷貨單。（須先完成確認出貨才可開立發票）');
            return;
        }

        const today = new Date();
        const yyyy = today.getFullYear();
        const mm = String(today.getMonth() + 1).padStart(2, '0');
        const dd = String(today.getDate()).padStart(2, '0');
        document.getElementById('inv-date').value = `${yyyy}/${mm}/${dd}`;
        document.getElementById('invoice-modal').classList.add('show');

        showLoading('正在彙整單據明細與應稅／免稅拆算...');
        try {
            const loaded = [];
            for (const o of eligible) {
                const details = await apiGet({ action: 'getOrderDetail', orderId: o.orderId });
                let taxFreeAmt = 0;
                let taxableAmt = 0;
                const parsedItems = (details || []).map(d => {
                    const b = skuMap[d.sku] || {};
                    const taxType = getItemTaxType(d, b);
                    const qty = Number(d.qty) || 0;
                    const price = Number(d.price) || Number(b.price) || 0;
                    const disc = (d.discount !== undefined && Number(d.discount) > 0) ? Number(d.discount) : (b.defaultDiscount || 100);
                    const unitPrice = (d.unitPrice !== undefined && d.unitPrice !== '') ? Number(d.unitPrice) : Math.round(price * disc / 100);
                    const subTotal = (d.subTotal !== undefined && d.subTotal !== '') ? Number(d.subTotal) : (unitPrice * qty);

                    if (taxType === '應稅') taxableAmt += subTotal;
                    else taxFreeAmt += subTotal;

                    return {
                        sku: d.sku,
                        name: d.name || b.name || '',
                        publisher: d.publisher || b.publisher || '',
                        grade: d.grade || b.grade || '',
                        subject: d.subject || b.subject || '',
                        qty,
                        price,
                        unitPrice,
                        subTotal,
                        taxType
                    };
                });

                let taxRuleLabel = '免稅';
                if (taxableAmt > 0 && taxFreeAmt > 0) taxRuleLabel = '混合應稅與免稅';
                else if (taxableAmt > 0) taxRuleLabel = '應稅';

                loaded.push({
                    order: o,
                    items: parsedItems,
                    taxFreeAmt,
                    taxableAmt,
                    taxRuleLabel,
                    checked: (o.type === '銷貨')
                });
            }
            invoiceCandidateRows = loaded;
            renderInvoiceOrderCandidates();
        } catch (err) {
            alert('載入發票明細失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    function toggleAllInvoiceCandidates(checked) {
        invoiceCandidateRows.forEach(c => { c.checked = checked; });
        renderInvoiceOrderCandidates();
    }

    function onInvoiceCandidateToggle(idx, checked) {
        if (invoiceCandidateRows[idx]) {
            invoiceCandidateRows[idx].checked = checked;
            renderInvoiceOrderCandidates();
        }
    }

    function buildInvoiceExportRows() {
        const invDate = (document.getElementById('inv-date').value || '').trim();
        const mixMode = document.getElementById('inv-mix-mode').value;
        const unitStr = (document.getElementById('inv-unit').value || '本').trim();
        const defTaxId = (document.getElementById('inv-default-taxid').value || '').trim();
        const defAddr = (document.getElementById('inv-default-addr').value || '').trim();
        const defOwner = (document.getElementById('inv-default-owner').value || '').trim();

        const exportRows = [];
        let totalTaxFree = 0;
        let totalTaxable = 0;
        let invoiceCount = 0;

        invoiceCandidateRows.forEach(c => {
            if (!c.checked || !c.items.length) return;
            const o = c.order;
            const buyerName = o.customerName || o.targetName || '';
            const buyerPhone = o.phone || '';
            const buyerEmail = o.email || '';
            const taxId = (invoiceTaxIdOverrides[o.orderId] !== undefined)
                ? invoiceTaxIdOverrides[o.orderId]
                : defTaxId;

            const freeItems = c.items.filter(it => it.taxType !== '應稅' && it.qty > 0);
            const taxItems = c.items.filter(it => it.taxType === '應稅' && it.qty > 0);

            if (mixMode === 'split' && freeItems.length > 0 && taxItems.length > 0) {
                // 拆分成免稅 (-M) 與應稅 (-T) 兩張單號
                const freeSum = freeItems.reduce((acc, x) => acc + x.subTotal, 0);
                const taxSum = taxItems.reduce((acc, x) => acc + x.subTotal, 0);
                totalTaxFree += freeSum;
                totalTaxable += taxSum;

                invoiceCount += 2;
                freeItems.forEach((it, idx) => {
                    const row = new Array(26).fill('');
                    row[0] = `${o.orderId}-M`;
                    if (idx === 0) {
                        row[1] = invDate;
                        row[2] = buyerName;
                        row[3] = buyerPhone;
                        row[4] = defAddr;
                        row[5] = taxId;
                        row[6] = buyerEmail;
                        row[8] = defOwner;
                        row[9] = '免稅';
                        row[18] = freeSum;
                        row[19] = o.note || o.orderId;
                    }
                    row[20] = it.name;
                    row[21] = it.unitPrice;
                    row[22] = unitStr;
                    row[23] = it.qty;
                    row[24] = '免稅';
                    exportRows.push(row);
                });

                taxItems.forEach((it, idx) => {
                    const row = new Array(26).fill('');
                    row[0] = `${o.orderId}-T`;
                    if (idx === 0) {
                        row[1] = invDate;
                        row[2] = buyerName;
                        row[3] = buyerPhone;
                        row[4] = defAddr;
                        row[5] = taxId;
                        row[6] = buyerEmail;
                        row[8] = defOwner;
                        row[9] = '應稅';
                        row[18] = taxSum;
                        row[19] = o.note || o.orderId;
                    }
                    row[20] = it.name;
                    row[21] = it.unitPrice;
                    row[22] = unitStr;
                    row[23] = it.qty;
                    row[24] = '應稅';
                    exportRows.push(row);
                });
            } else {
                // 單一單號：若同時含應稅與免稅且選 mixed，主檔課稅別填「混合應稅與免稅或零稅」
                const docTotal = c.taxFreeAmt + c.taxableAmt;
                totalTaxFree += c.taxFreeAmt;
                totalTaxable += c.taxableAmt;
                invoiceCount += 1;

                let headerTaxType = '免稅';
                if (mixMode === 'mixed' && c.taxFreeAmt > 0 && c.taxableAmt > 0) {
                    headerTaxType = '混合應稅與免稅或零稅';
                } else if (c.taxableAmt > 0 && c.taxFreeAmt === 0) {
                    headerTaxType = '應稅';
                }

                c.items.forEach((it, idx) => {
                    const row = new Array(26).fill('');
                    row[0] = o.orderId;
                    if (idx === 0) {
                        row[1] = invDate;
                        row[2] = buyerName;
                        row[3] = buyerPhone;
                        row[4] = defAddr;
                        row[5] = taxId;
                        row[6] = buyerEmail;
                        row[8] = defOwner;
                        row[9] = headerTaxType;
                        row[18] = docTotal;
                        row[19] = o.note || '';
                    }
                    row[20] = it.name;
                    row[21] = it.unitPrice;
                    row[22] = unitStr;
                    row[23] = it.qty;
                    row[24] = it.taxType;
                    exportRows.push(row);
                });
            }
        });

        return { exportRows, totalTaxFree, totalTaxable, invoiceCount };
    }

    function renderInvoiceOrderCandidates() {
        const tbody = document.getElementById('inv-candidates-tbody');
        const defTaxId = (document.getElementById('inv-default-taxid').value || '').trim();

        tbody.innerHTML = invoiceCandidateRows.map((c, idx) => {
            const o = c.order;
            const curTaxId = (invoiceTaxIdOverrides[o.orderId] !== undefined)
                ? invoiceTaxIdOverrides[o.orderId]
                : defTaxId;
            return `<tr>
                <td class="center"><input type="checkbox" ${c.checked ? 'checked' : ''} onchange="onInvoiceCandidateToggle(${idx}, this.checked)"></td>
                <td style="font-family:Consolas,monospace; font-size:12px;">${escapeHtml(o.orderId)}</td>
                <td style="font-size:12px;">${escapeHtml(String(o.dateTime || '').split(' ')[0])}</td>
                <td><strong>${escapeHtml(o.customerName || o.targetName)}</strong> <span class="badge badge-cat">${escapeHtml(o.type)}</span></td>
                <td class="num" style="color:#15803d;">$${c.taxFreeAmt.toLocaleString()}</td>
                <td class="num" style="color:#b45309;">$${c.taxableAmt.toLocaleString()}</td>
                <td class="num" style="font-weight:700;">$${(c.taxFreeAmt + c.taxableAmt).toLocaleString()}</td>
                <td><span class="badge badge-cat">${escapeHtml(c.taxRuleLabel)}</span></td>
                <td><input type="text" maxlength="8" value="${escapeHtml(curTaxId)}" placeholder="統編" style="width:92px; padding:3px 5px; font-family:Consolas,monospace;" onchange="invoiceTaxIdOverrides['${escapeHtml(o.orderId)}'] = this.value.trim(); renderInvoiceOrderCandidates();"></td>
            </tr>`;
        }).join('');

        const built = buildInvoiceExportRows();
        document.getElementById('inv-preview-summary').innerText =
            `已勾選產生 ${built.invoiceCount} 張發票單號（共 ${built.exportRows.length} 筆明細列）｜ 免稅金額合計：$${built.totalTaxFree.toLocaleString()} ｜ 應稅金額合計：$${built.totalTaxable.toLocaleString()}`;

        const prevBody = document.getElementById('inv-preview-tbody');
        const invBtn = document.getElementById('btn-inv-export');
        if (invBtn) invBtn.disabled = (built.exportRows.length === 0);
        if (!built.exportRows.length) {
            prevBody.innerHTML = '<tr><td colspan="11" class="center" style="padding:18px; color:#64748b;">請先勾選上方單據以預覽發票匯出明細</td></tr>';
            return;
        }

        prevBody.innerHTML = built.exportRows.map(r => `<tr>
            <td style="font-family:Consolas,monospace; font-size:11.5px;">${escapeHtml(r[0])}</td>
            <td style="font-size:11.5px;">${escapeHtml(r[1])}</td>
            <td>${escapeHtml(r[2])}</td>
            <td style="font-family:Consolas,monospace;">${escapeHtml(r[5])}</td>
            <td>${escapeHtml(r[9])}</td>
            <td class="num">${r[18] !== '' ? '$' + Number(r[18]).toLocaleString() : ''}</td>
            <td><strong>${escapeHtml(r[20])}</strong></td>
            <td class="num">$${Number(r[21] || 0).toLocaleString()}</td>
            <td class="center">${escapeHtml(r[22])}</td>
            <td class="num">${r[23]}</td>
            <td>${escapeHtml(r[24])}</td>
        </tr>`).join('');
    }

    function xmlEscape(val) {
        if (val === null || val === undefined) return '';
        return String(val)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    let isExportingInvoice = false;

    function isValidInvDate(str) {
        const m = String(str || '').trim().match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
        if (!m) return false;
        const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
        const dt = new Date(y, mo - 1, d);
        return dt.getFullYear() === y && (dt.getMonth() + 1) === mo && dt.getDate() === d;
    }

    async function exportInvoiceBatchExcel() {
        if (isExportingInvoice) return;
        const invDate = (document.getElementById('inv-date').value || '').trim();
        if (!isValidInvDate(invDate)) {
            alert('⚠️ 發票日期格式不正確，請輸入有效的 YYYY/MM/DD（例如 2026/12/26）！');
            document.getElementById('inv-date').focus();
            return;
        }
        const built = buildInvoiceExportRows();
        if (!built.exportRows.length) {
            alert('請先勾選至少一筆有明細的單據再匯出！');
            return;
        }
        const invoicedIds = invoiceCandidateRows.filter(c => c.checked && c.items.length > 0).map(c => c.order.orderId);
        if (!confirm(`確認開立發票並匯出這 ${invoicedIds.length} 筆銷貨單嗎？\n發票日期：${invDate}\n（系統將先驗證並標記為「已開票」，再下載發票 Excel，避免重複開票）`)) {
            return;
        }

        isExportingInvoice = true;
        const btn = document.getElementById('btn-inv-export');
        if (btn) btn.disabled = true;
        showLoading('正在驗證並標記已開票...');
        try {
            await apiPost({ action: 'markInvoiced', orderIds: invoicedIds, invoiceDate: invDate });
        } catch (err) {
            hideLoading();
            isExportingInvoice = false;
            if (btn) btn.disabled = false;
            alert('❌ 批次開票驗證失敗（已中止，未下載 Excel）：' + err.message);
            return;
        }
        hideLoading();

        const headerXml = '<Row>' + INVOICE_HEADERS_26.map(h =>
            `<Cell><Data ss:Type="String">${xmlEscape(h)}</Data></Cell>`
        ).join('') + '</Row>';

        const bodyXml = built.exportRows.map(r => {
            const cells = r.map((val, colIdx) => {
                if (val === '' || val === null || val === undefined) {
                    return '<Cell><Data ss:Type="String"></Data></Cell>';
                }
                // 數字欄位：單價(21)、數量(23)，以及發票金額(18)
                if ((colIdx === 18 || colIdx === 21 || colIdx === 23) && !isNaN(Number(val))) {
                    return `<Cell><Data ss:Type="Number">${Number(val)}</Data></Cell>`;
                }
                return `<Cell><Data ss:Type="String">${xmlEscape(String(val))}</Data></Cell>`;
            }).join('');
            return `<Row>${cells}</Row>`;
        }).join('\n');

        const xlsXml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="要匯入的發票資訊">
  <Table>
   ${headerXml}
   ${bodyXml}
  </Table>
 </Worksheet>
</Workbook>`;

        const blob = new Blob([xlsXml], { type: 'application/vnd.ms-excel;charset=utf-8' });
        const dateClean = (document.getElementById('inv-date').value || '').replace(/\//g, '');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `發票匯入_${dateClean || '批次'}.xls`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        closeModal('invoice-modal');
        isExportingInvoice = false;
        await refreshAll(false);
        showToast(`🧾 已標記 ${invoicedIds.length} 筆已開票並下載發票 Excel（共 ${built.exportRows.length} 筆明細列）`);
    }


    // ==========================================
    // 應收帳款客戶彙整、批次收款與客戶對帳單模組
    // ==========================================
    let arSubMode = 'summary'; // 'summary' | 'list'
    let arSelectedOrderIds = new Set();
    let currentStatementCustomer = '';

    function getArEligibleOrders() {
        return ordersCache.filter(o => {
            const isVoid = (o.status === '作廢' || o.status === '已取消');
            if (isVoid) return false;
            if (o.type === '銷貨' && ['已出貨', '已開票', '已收款', '正常'].includes(o.status)) return true;
            if (o.type === '客退') return true;
            return false;
        });
    }

    function getArSignedAmount(o) {
        const amt = Number(o.finalTotal) || 0;
        return o.type === '客退' ? -amt : amt;
    }

    function getArSignedOrigAmount(o) {
        const orig = Number(o.origTotal) || 0;
        return o.type === '客退' ? -orig : orig;
    }

    function getArSignedQty(o) {
        const q = Number(o.totalQty) || 0;
        return o.type === '客退' ? -q : q;
    }

    function getCustomerKey(o) {
        return String(o.customerName || o.targetName || '未命名客戶').trim();
    }

    function switchArSubMode(mode) {
        arSubMode = mode;
        const isSum = (mode === 'summary');
        const btnSum = document.getElementById('ar-tab-summary');
        const btnList = document.getElementById('ar-tab-list');
        btnSum.style.background = isSum ? 'var(--navy)' : 'white';
        btnSum.style.color = isSum ? 'white' : 'var(--text)';
        btnList.style.background = !isSum ? 'var(--navy)' : 'white';
        btnList.style.color = !isSum ? 'white' : 'var(--text)';

        document.getElementById('ar-summary-wrap').classList.toggle('hidden', !isSum);
        document.getElementById('ar-list-wrap').classList.toggle('hidden', isSum);
        document.getElementById('ar-batch-actions').classList.toggle('hidden', isSum);
        renderArView();
    }

    function renderArView() {
        const eligible = getArEligibleOrders();
        let totalUnpaid = 0, unpaidCnt = 0, totalPaid = 0, paidCnt = 0, totalAmt = 0;
        const custMap = {};

        eligible.forEach(o => {
            const amt = getArSignedAmount(o);
            const pay = o.paymentStatus || '未收款';
            const isPaid = (pay === '已收款');
            const cKey = getCustomerKey(o);
            const dateStr = String(o.dateTime || '').split(' ')[0];

            totalAmt += amt;
            if (isPaid) {
                totalPaid += amt;
                if (o.type !== '客退') paidCnt++;
            } else {
                totalUnpaid += amt;
                if (o.type !== '客退') unpaidCnt++;
            }

            if (!custMap[cKey]) {
                custMap[cKey] = {
                    name: cKey,
                    contact: o.contactPerson || '',
                    phone: o.phone || '',
                    email: o.email || '',
                    orders: [],
                    totalAmt: 0,
                    paidAmt: 0,
                    unpaidAmt: 0,
                    unpaidCount: 0,
                    oldestUnpaidDate: ''
                };
            }
            const c = custMap[cKey];
            if (!c.contact && o.contactPerson) c.contact = o.contactPerson;
            if (!c.phone && o.phone) c.phone = o.phone;
            if (!c.email && o.email) c.email = o.email;
            c.orders.push(o);
            c.totalAmt += amt;
            if (isPaid) {
                c.paidAmt += amt;
            } else {
                c.unpaidAmt += amt;
                c.unpaidCount++;
                if (!c.oldestUnpaidDate || (dateStr && dateStr < c.oldestUnpaidDate)) {
                    c.oldestUnpaidDate = dateStr;
                }
            }
        });

        const custListAll = Object.values(custMap);
        const unpaidCustCnt = custListAll.filter(c => c.unpaidAmt > 0).length;

        document.getElementById('ar-kpi-unpaid').innerText = fmtMoney(totalUnpaid);
        document.getElementById('ar-kpi-unpaid-cnt').innerText = `${unpaidCnt} 筆待收`;
        document.getElementById('ar-kpi-paid').innerText = fmtMoney(totalPaid);
        document.getElementById('ar-kpi-paid-cnt').innerText = `${paidCnt} 筆已收`;
        document.getElementById('ar-kpi-cust-cnt').innerText = `${unpaidCustCnt} 家`;
        document.getElementById('ar-kpi-total-cust').innerText = `共 ${custListAll.length} 位往來客戶`;
        document.getElementById('ar-kpi-total').innerText = fmtMoney(totalAmt);
        document.getElementById('ar-kpi-total-orders').innerText = `${eligible.length} 筆有效單據`;

        const kw = (document.getElementById('ar-search').value || '').trim().toLowerCase();
        const mode = document.getElementById('ar-filter-mode').value;

        if (arSubMode === 'summary') {
            const filteredCusts = custListAll.filter(c => {
                if (mode === 'unpaid_only' && c.unpaidAmt <= 0) return false;
                if (mode === 'paid_only' && c.unpaidAmt > 0) return false;
                if (kw && !`${c.name} ${c.contact} ${c.phone} ${c.email}`.toLowerCase().includes(kw)) return false;
                return true;
            }).sort((a, b) => b.unpaidAmt - a.unpaidAmt);

            const tbody = document.getElementById('ar-summary-tbody');
            if (!filteredCusts.length) {
                tbody.innerHTML = '<tr><td colspan="8" class="center" style="padding:24px; color:#64748b;">查無符合條件的客戶應收紀錄</td></tr>';
                return;
            }
            tbody.innerHTML = filteredCusts.map(c => {
                const safeName = escapeHtml(c.name);
                const contactStr = [c.contact, c.phone].filter(Boolean).join(' / ') || '-';
                const unpaidOrderIds = c.orders.filter(o => (o.paymentStatus || '未收款') !== '已收款').map(o => o.orderId);
                return `<tr>
                    <td><strong>${safeName}</strong></td>
                    <td style="font-size:12px; color:#475569;">${escapeHtml(contactStr)}</td>
                    <td class="center">${c.orders.length} 筆 ${c.unpaidCount > 0 ? `<span class="badge" style="background:#fee2e2; color:#b91c1c;">未收 ${c.unpaidCount}</span>` : ''}</td>
                    <td class="num">${fmtMoney(c.totalAmt)}</td>
                    <td class="num" style="color:#15803d;">${fmtMoney(c.paidAmt)}</td>
                    <td class="num" style="color:${c.unpaidAmt > 0 ? '#dc2626' : '#64748b'}; font-weight:800;">${fmtMoney(c.unpaidAmt)}</td>
                    <td class="center" style="font-size:12px; color:#64748b;">${escapeHtml(c.oldestUnpaidDate || '-')}</td>
                    <td class="center" style="white-space:nowrap;">
                        <button class="btn-sm" onclick="openStatementModal('${safeName}')">📄 產生對帳單</button>
                        ${unpaidOrderIds.length > 0 ? `<button class="btn-sm btn-po" onclick="batchSettleCustomer('${safeName}')">✅ 批次收款</button>` : ''}
                    </td>
                </tr>`;
            }).join('');
        } else {
            const filteredOrders = eligible.filter(o => {
                const isPaid = ((o.paymentStatus || '未收款') === '已收款');
                if (mode === 'unpaid_only' && isPaid) return false;
                if (mode === 'paid_only' && !isPaid) return false;
                if (kw && !`${o.orderId} ${getCustomerKey(o)} ${o.contactPerson} ${o.phone} ${o.note}`.toLowerCase().includes(kw)) return false;
                return true;
            });

            const tbody = document.getElementById('ar-list-tbody');
            if (!filteredOrders.length) {
                tbody.innerHTML = '<tr><td colspan="9" class="center" style="padding:24px; color:#64748b;">查無符合條件的應收單據</td></tr>';
                updateArSelectedSummary();
                return;
            }

            tbody.innerHTML = filteredOrders.map(o => {
                const curPay = o.paymentStatus || '未收款';
                const isPaid = (curPay === '已收款');
                const checked = arSelectedOrderIds.has(o.orderId);
                const isReturn = (o.type === '客退');
                const signedAmt = getArSignedAmount(o);
                const signedQty = getArSignedQty(o);
                const typeStyle = isReturn ? 'background:#fff7ed; color:#c2410c; border:1px solid #fdba74;' : '';
                return `<tr style="${isReturn ? 'background:#fff7ed;' : ''}">
                    <td class="center"><input type="checkbox" ${checked ? 'checked' : ''} onchange="onArRowCheck('${escapeHtml(o.orderId)}', this.checked)"></td>
                    <td style="font-family:Consolas,monospace; font-size:12px;">${escapeHtml(o.orderId)}</td>
                    <td style="font-size:12px;">${escapeHtml(String(o.dateTime || '').split(' ')[0])}</td>
                    <td class="center"><span class="badge badge-cat" style="${typeStyle}">${escapeHtml(o.type)}</span></td>
                    <td><strong>${escapeHtml(getCustomerKey(o))}</strong></td>
                    <td class="num">${signedQty}</td>
                    <td class="num" style="color:${isReturn ? '#15803d' : '#dc2626'}; font-weight:700;">${fmtMoney(signedAmt)}</td>
                    <td style="font-size:12px; color:#475569;">${escapeHtml(o.note || '')}</td>
                    <td class="center"><button type="button" class="pay-pill ${isPaid ? 'pay-paid' : 'pay-unpaid'}" onclick="togglePaymentStatus('${escapeHtml(o.orderId)}', '${curPay}')">${curPay}</button></td>
                </tr>`;
            }).join('');
            updateArSelectedSummary();
        }
    }

    function onArRowCheck(orderId, checked) {
        if (checked) arSelectedOrderIds.add(orderId);
        else arSelectedOrderIds.delete(orderId);
        updateArSelectedSummary();
    }

    function toggleAllArCheckboxes(checked) {
        const eligible = getArEligibleOrders();
        arSelectedOrderIds.clear();
        if (checked) {
            const kw = (document.getElementById('ar-search').value || '').trim().toLowerCase();
            const mode = document.getElementById('ar-filter-mode').value;
            eligible.forEach(o => {
                const isPaid = ((o.paymentStatus || '未收款') === '已收款');
                if (mode === 'unpaid_only' && isPaid) return;
                if (mode === 'paid_only' && !isPaid) return;
                if (kw && !`${o.orderId} ${getCustomerKey(o)} ${o.contactPerson} ${o.phone} ${o.note}`.toLowerCase().includes(kw)) return;
                arSelectedOrderIds.add(o.orderId);
            });
        }
        renderArView();
    }

    function updateArSelectedSummary() {
        let amt = 0;
        ordersCache.forEach(o => {
            if (arSelectedOrderIds.has(o.orderId)) amt += getArSignedAmount(o);
        });
        document.getElementById('ar-sel-cnt').innerText = arSelectedOrderIds.size;
        document.getElementById('ar-sel-amt').innerText = fmtMoney(amt);
        const noSel = (arSelectedOrderIds.size === 0);
        const bPaid = document.getElementById('btn-ar-batch-paid');
        const bUnpaid = document.getElementById('btn-ar-batch-unpaid');
        if (bPaid) bPaid.disabled = noSel;
        if (bUnpaid) bUnpaid.disabled = noSel;
    }

    async function batchSettleCustomer(customerName) {
        const targetOrders = getArEligibleOrders().filter(o =>
            getCustomerKey(o) === customerName && (o.paymentStatus || '未收款') !== '已收款'
        );
        if (!targetOrders.length) {
            alert('此客戶目前沒有未收款單據。');
            return;
        }
        const sumAmt = targetOrders.reduce((s, o) => s + getArSignedAmount(o), 0);
        const ids = targetOrders.map(o => o.orderId);
        if (!confirm(`確認為【${customerName}】執行批次收款？

將標記以下 ${ids.length} 筆單據為「已收款」，並在備註加上 [已收款 MM/DD]：
合計金額：${fmtMoney(sumAmt)}
單號：${ids.join('、')}`)) {
            return;
        }
        await executeBatchPaymentUpdate(ids, '已收款');
    }

    async function batchSettleSelectedOrders(targetStatus) {
        const ids = [...arSelectedOrderIds];
        if (!ids.length) {
            alert('請先勾選至少一筆單據！');
            return;
        }
        const noteTip = targetStatus === '已收款' ? '（並於備註加上 [已收款 MM/DD]）' : '';
        if (!confirm(`確認將已勾選的 ${ids.length} 筆單據批次更新為「${targetStatus}」${noteTip}？`)) return;
        await executeBatchPaymentUpdate(ids, targetStatus);
        arSelectedOrderIds.clear();
        const selAll = document.getElementById('ar-select-all');
        if (selAll) selAll.checked = false;
    }

    async function executeBatchPaymentUpdate(orderIds, paymentStatus) {
        showLoading(`正在批次更新 ${orderIds.length} 筆單據為「${paymentStatus}」...`);
        try {
            await apiPost({
                action: 'batchUpdatePaymentStatus',
                orderIds: orderIds,
                paymentStatus: paymentStatus,
                appendDateNote: (paymentStatus === '已收款')
            });
            ordersCache = await apiGet({ action: 'getOrders' });
            renderOrders();
            renderArView();
            showToast(`✅ 已成功批次更新 ${orderIds.length} 筆單據為「${paymentStatus}」`);
        } catch (err) {
            alert('批次收款更新失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    // ==========================================
    // 客戶對帳單預覽、A4 原生列印與 Excel 匯出
    // ==========================================
    function openStatementModal(customerName) {
        currentStatementCustomer = customerName;
        document.getElementById('stmt-modal-title').innerText = `📄 客戶對帳單：${customerName}`;
        document.getElementById('stmt-scope').value = 'all'; // 預設帶出全部有效銷貨／線上訂單
        document.getElementById('stmt-start-date').value = '';
        document.getElementById('stmt-end-date').value = '';
        renderStatementModalBody();
        document.getElementById('statement-modal').classList.add('show');
    }

    function getFilteredStatementData() {
        const scope = document.getElementById('stmt-scope').value;
        const startDate = document.getElementById('stmt-start-date').value;
        const endDate = document.getElementById('stmt-end-date').value;

        const orders = getArEligibleOrders().filter(o => {
            if (getCustomerKey(o) !== currentStatementCustomer) return false;
            const isPaid = ((o.paymentStatus || '未收款') === '已收款');
            if (scope === 'unpaid' && isPaid) return false;
            const dStr = String(o.dateTime || '').split(' ')[0];
            if (startDate && dStr < startDate) return false;
            if (endDate && dStr > endDate) return false;
            return true;
        }).sort((a, b) => String(a.dateTime).localeCompare(String(b.dateTime)));

        let totalQty = 0, totalAmt = 0, paidAmt = 0, unpaidAmt = 0;
        let contact = '', phone = '', email = '';
        orders.forEach(o => {
            const amt = getArSignedAmount(o);
            totalQty += getArSignedQty(o);
            totalAmt += amt;
            if ((o.paymentStatus || '未收款') === '已收款') paidAmt += amt;
            else unpaidAmt += amt;
            if (!contact && o.contactPerson) contact = o.contactPerson;
            if (!phone && o.phone) phone = o.phone;
            if (!email && o.email) email = o.email;
        });

        return { orders, totalQty, totalAmt, paidAmt, unpaidAmt, contact, phone, email, scope, startDate, endDate };
    }

    function renderStatementModalBody() {
        const d = getFilteredStatementData();
        document.getElementById('stmt-summary-bar').innerHTML = `
            <strong>客戶名稱：</strong>${escapeHtml(currentStatementCustomer)}
            ${d.contact ? ` ｜ <strong>聯絡人：</strong>${escapeHtml(d.contact)}` : ''}
            ${d.phone ? ` ｜ <strong>電話：</strong>${escapeHtml(d.phone)}` : ''}<br>
            <strong>單據筆數：</strong>${d.orders.length} 筆（共 ${d.totalQty} 本） ｜
            <strong>累計應收：</strong>${fmtMoney(d.totalAmt)} ｜
            <strong>已收金額：</strong><span style="color:#15803d; font-weight:700;">${fmtMoney(d.paidAmt)}</span> ｜
            <strong>未收餘額：</strong><span style="color:#dc2626; font-weight:800; font-size:15px;">${fmtMoney(d.unpaidAmt)}</span>
        `;

        const tbody = document.getElementById('stmt-preview-tbody');
        const stmtEmpty = (d.orders.length === 0);
        const btnSE = document.getElementById('btn-stmt-export');
        const btnSP = document.getElementById('btn-stmt-print');
        if (btnSE) btnSE.disabled = stmtEmpty;
        if (btnSP) btnSP.disabled = stmtEmpty;
        if (stmtEmpty) {
            tbody.innerHTML = '<tr><td colspan="8" class="center" style="padding:20px; color:#64748b;">查無符合條件的單據資料</td></tr>';
            return;
        }
        tbody.innerHTML = d.orders.map(o => {
            const pay = o.paymentStatus || '未收款';
            const isPaid = (pay === '已收款');
            const isReturn = (o.type === '客退');
            const typeStyle = isReturn ? 'background:#fff7ed; color:#c2410c; border:1px solid #fdba74;' : '';
            return `<tr style="${isReturn ? 'background:#fff7ed;' : ''}">
                <td style="font-family:Consolas,monospace; font-size:12px;">${escapeHtml(o.orderId)}</td>
                <td style="font-size:12px;">${escapeHtml(String(o.dateTime || '').split(' ')[0])}</td>
                <td class="center"><span class="badge badge-cat" style="${typeStyle}">${escapeHtml(o.type)}</span></td>
                <td class="num">${getArSignedQty(o)}</td>
                <td class="num" style="color:#64748b;">${fmtMoney(getArSignedOrigAmount(o))}</td>
                <td class="num" style="font-weight:700; color:${isReturn ? '#15803d' : '#1f2937'};">${fmtMoney(getArSignedAmount(o))}</td>
                <td class="center"><span class="badge" style="${isPaid ? 'background:#dcfce7; color:#15803d;' : 'background:#fee2e2; color:#b91c1c;'}">${pay}</span></td>
                <td style="font-size:12px; color:#475569;">${escapeHtml(o.note || '')}</td>
            </tr>`;
        }).join('');
    }

    function printCustomerStatement() {
        const d = getFilteredStatementData();
        if (!d.orders.length) {
            alert('目前沒有可列印的對帳單明細。');
            return;
        }
        const todayStr = formatDateYMD(new Date());
        const rangeText = (d.startDate || d.endDate)
            ? `${d.startDate || '起初'} ～ ${d.endDate || '至今'}`
            : (d.scope === 'unpaid' ? '全部未收款單據' : '全部有效單據');

        const rowsHtml = d.orders.map((o, idx) => {
            const pay = o.paymentStatus || '未收款';
            const isReturn = (o.type === '客退');
            return `<tr style="${isReturn ? 'background-color:#fff7ed;' : ''}">
                <td style="text-align:center;">${idx + 1}</td>
                <td style="font-family:Consolas,monospace; text-align:center;">${escapeHtml(o.orderId)}</td>
                <td style="text-align:center;">${escapeHtml(String(o.dateTime || '').split(' ')[0])}</td>
                <td style="text-align:center; font-weight:${isReturn ? '700' : '400'}; color:${isReturn ? '#c2410c' : 'inherit'};">${escapeHtml(o.type)}</td>
                <td class="num">${getArSignedQty(o)}</td>
                <td class="num">${fmtMoney(getArSignedOrigAmount(o))}</td>
                <td class="num" style="font-weight:700; color:${isReturn ? '#15803d' : 'inherit'};">${fmtMoney(getArSignedAmount(o))}</td>
                <td style="text-align:center; font-weight:700; color:${pay === '已收款' ? '#15803d' : '#dc2626'};">${pay}</td>
                <td>${escapeHtml(o.note || '')}</td>
            </tr>`;
        }).join('');

        document.getElementById('print-area').innerHTML = `
            <div class="print-page" style="justify-content:flex-start; padding-top:4mm; min-height:auto;">
                <div class="print-content">
                    <div style="border-bottom:2px solid #1e3a5f; padding-bottom:8px; margin-bottom:10px; display:flex; justify-content:space-between; align-items:flex-end;">
                        <div>
                            <h1 style="margin:0; font-size:21px; color:#1e3a5f; letter-spacing:2px;">
                                鍠嘉文化教育用品社（有誠意書坊）— 客戶應收對帳單
                            </h1>
                            <div style="font-size:12.5px; color:#334155; margin-top:4px;">
                                <strong>客戶名稱：</strong>${escapeHtml(currentStatementCustomer)}
                                ${d.contact ? ` &nbsp;|&nbsp; <strong>聯絡人：</strong>${escapeHtml(d.contact)}` : ''}
                                ${d.phone ? ` &nbsp;|&nbsp; <strong>電話：</strong>${escapeHtml(d.phone)}` : ''}
                                &nbsp;|&nbsp; <strong>對帳範圍：</strong>${escapeHtml(rangeText)}
                            </div>
                        </div>
                        <div style="text-align:right; font-size:12.5px;">
                            <div>列印日期：${escapeHtml(todayStr)}</div>
                            <div style="margin-top:2px;">未收款餘額：<strong style="font-size:19px; color:#dc2626;">${fmtMoney(d.unpaidAmt)}</strong></div>
                        </div>
                    </div>

                    <table class="itemized-table">
                        <thead>
                            <tr>
                                <th style="width:36px;">項次</th>
                                <th style="width:140px;">單號</th>
                                <th style="width:82px;">日期</th>
                                <th style="width:66px;">單據類型</th>
                                <th style="width:56px;">總本數</th>
                                <th style="width:78px;">原價總計</th>
                                <th style="width:84px;">應付金額</th>
                                <th style="width:68px;">收款狀態</th>
                                <th>備註</th>
                            </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>

                    <div style="display:flex; justify-content:flex-end; margin-top:8px;">
                        <div style="border:2px solid #1e3a5f; border-radius:6px; padding:8px 14px; min-width:260px; font-size:13px; line-height:1.8;">
                            <div style="display:flex; justify-content:space-between;"><span>本期累計應收：</span><strong>${fmtMoney(d.totalAmt)}</strong></div>
                            <div style="display:flex; justify-content:space-between; color:#15803d;"><span>已收款金額：</span><strong>${fmtMoney(d.paidAmt)}</strong></div>
                            <div style="display:flex; justify-content:space-between; border-top:1px solid #cbd5e1; margin-top:4px; padding-top:4px; font-size:16px; color:#dc2626;">
                                <strong>未收款餘額：</strong><strong>${fmtMoney(d.unpaidAmt)}</strong>
                            </div>
                        </div>
                    </div>

                    <div style="margin-top:18px; padding-top:8px; border-top:1px dashed #94a3b8; display:flex; justify-content:space-between; font-size:12px; color:#475569;">
                        <div>鍠嘉文化教育用品社（有誠意書坊）｜彰化縣員林市員大路一段250巷15號 ｜ 電話：04-8392577</div>
                        <div>對帳確認簽章：____________________</div>
                    </div>
                </div>
            </div>
        `;

        const origTitle = document.title;
        document.title = `客戶對帳單_${currentStatementCustomer}_${todayStr.replace(/\//g, '')}`;
        window.print();
        document.title = origTitle;
        document.getElementById('print-area').innerHTML = '';
    }

    function exportStatementExcel() {
        const d = getFilteredStatementData();
        if (!d.orders.length) {
            alert('目前沒有可匯出的對帳單明細。');
            return;
        }
        const headers = ['單號', '日期', '單據類型', '客戶名稱', '總本數', '原價總計', '應付金額', '收款狀態', '備註'];
        const headerXml = '<Row>' + headers.map(h => `<Cell><Data ss:Type="String">${xmlEscape(h)}</Data></Cell>`).join('') + '</Row>';
        const bodyXml = d.orders.map(o => {
            const cells = [
                `<Cell><Data ss:Type="String">${xmlEscape(o.orderId)}</Data></Cell>`,
                `<Cell><Data ss:Type="String">${xmlEscape(String(o.dateTime || '').split(' ')[0])}</Data></Cell>`,
                `<Cell><Data ss:Type="String">${xmlEscape(o.type)}</Data></Cell>`,
                `<Cell><Data ss:Type="String">${xmlEscape(currentStatementCustomer)}</Data></Cell>`,
                `<Cell><Data ss:Type="Number">${getArSignedQty(o)}</Data></Cell>`,
                `<Cell><Data ss:Type="Number">${getArSignedOrigAmount(o)}</Data></Cell>`,
                `<Cell><Data ss:Type="Number">${getArSignedAmount(o)}</Data></Cell>`,
                `<Cell><Data ss:Type="String">${xmlEscape(o.paymentStatus || '未收款')}</Data></Cell>`,
                `<Cell><Data ss:Type="String">${xmlEscape(o.note || '')}</Data></Cell>`
            ];
            return `<Row>${cells.join('')}</Row>`;
        }).join('\n');

        const xlsXml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="客戶對帳單">
  <Table>
   ${headerXml}
   ${bodyXml}
  </Table>
 </Worksheet>
</Workbook>`;

        const blob = new Blob([xlsXml], { type: 'application/vnd.ms-excel;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `客戶對帳單_${currentStatementCustomer}.xls`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        showToast(`✅ 已匯出「${currentStatementCustomer}」對帳單 Excel`);
    }

    window.onload = () => {
        if (checkAdminAuth()) {
            refreshAll(false);
        } else {
            document.getElementById('admin-pass-input').focus();
        }
    };
