    function updateTradeModeUI() {
        const banner = document.getElementById('mode-banner');
        const title = document.getElementById('mode-title');
        const label = document.getElementById('target-label');
        const input = document.getElementById('target-name');
        const submitBtn = document.getElementById('submit-order-btn');
        const rtWrap = document.getElementById('return-type-wrapper');
        const srcBanner = document.getElementById('source-order-banner');

        banner.className = 'mode-banner';
        submitBtn.className = 'btn-primary';
        rtWrap.classList.add('hidden');

        if (sourceOrder && ((currentView === 'purchase' && sourceOrder.convertTo === '進貨') ||
                            (currentView === 'sale' && sourceOrder.convertTo === '銷貨'))) {
            srcBanner.classList.remove('hidden');
            document.getElementById('source-order-text').innerText =
                `🔗 正在將線上訂單【${sourceOrder.orderId}】轉為${sourceOrder.convertTo}單（原訂購人：${sourceOrder.targetName}）`;
        } else {
            srcBanner.classList.add('hidden');
        }

        if (currentView === 'sale') {
            banner.classList.add('mode-sale');
            title.innerText = '📤 銷貨出貨模式（自動帶入銷售折數，可微調並列印 A4 總表）';
            label.innerText = '訂購人姓名 / 學校單位 *';
            input.placeholder = '請輸入學校、老師或客戶名稱';
            submitBtn.innerText = '送出銷貨單';
            document.getElementById('auto-print-check').checked = true;
        } else if (currentView === 'purchase') {
            banner.classList.add('mode-purchase');
            title.innerText = '📥 進貨叫貨模式（已自動套用各出版社進貨折數與固定進價成本）';
            label.innerText = '叫貨對象 / 出版社備註 *';
            input.placeholder = '例：康軒／良品叫貨、依客戶訂單叫貨';
            submitBtn.innerText = '送出進貨單';
            submitBtn.classList.add('btn-success');
            document.getElementById('auto-print-check').checked = true;
        } else if (currentView === 'return') {
            banner.classList.add('mode-return');
            rtWrap.classList.remove('hidden');
            submitBtn.classList.add('btn-warning');
            document.getElementById('auto-print-check').checked = true;
            setReturnType(returnType);
        }
    }

    function setReturnType(rtype) {
        returnType = rtype;
        document.querySelectorAll('.rt-pill').forEach(p => p.classList.toggle('active', p.dataset.rtype === rtype));
        const title = document.getElementById('mode-title');
        const label = document.getElementById('target-label');
        const input = document.getElementById('target-name');
        const submitBtn = document.getElementById('submit-order-btn');

        if (rtype === '客退') {
            title.innerText = '↩️ 客戶退貨模式（套用銷售折數，建立客退單紀錄與退款明細）';
            label.innerText = '退貨學校 / 客戶名稱 *';
            input.placeholder = '請輸入退貨客戶或學校名稱';
            submitBtn.innerText = '送出客退單';
        } else {
            title.innerText = '↩️ 廠商退貨模式（套用進貨折數成本，建立退回出版社明細單）';
            label.innerText = '退回出版社 / 廠商 *';
            input.placeholder = '例：康軒、南一、翰林、良品';
            submitBtn.innerText = '送出廠退單';
        }
        updatePubSuggestUI();
        renderBookList();
    }

    function cancelSourceConversion() {
        if (!confirm('確定要取消本次轉單並清空已帶入的書目嗎？')) return;
        sourceOrder = null;
        sourceRemainingMap = {};
        cart = {};
        customDiscounts = {};
        document.getElementById('target-name').value = '';
        document.getElementById('order-note').value = '';
        updateTradeModeUI();
        renderBookList();
        showToast('已取消轉單，恢復為一般開單模式');
    }

    async function startConvertOrder(orderId, targetMode) {
        const order = ordersCache.find(o => o.orderId === orderId);
        if (!order) return;
        if (!confirm(`確認要將線上訂單【${orderId}】（${order.targetName}）轉為「${targetMode}單」嗎？`)) return;

        showLoading(`正在讀取訂單 ${orderId} 明細與已轉單進度...`);
        try {
            const details = await apiGet({ action: 'getOrderDetail', orderId });
            if (!details.length) {
                alert('此訂單沒有書籍明細，無法轉單。');
                return;
            }

            cart = {};
            customDiscounts = {};
            sourceRemainingMap = {};
            let totalRemaining = 0;

            details.forEach(d => {
                const orderedQty = Number(d.qty) || 0;
                const convertedQty = targetMode === '進貨'
                    ? (Number(d.convertedPoQty) || 0)
                    : (Number(d.convertedSoQty) || 0);
                const remainingQty = Math.max(0, orderedQty - convertedQty);

                sourceRemainingMap[d.sku] = { orderedQty, convertedQty, remainingQty };
                totalRemaining += remainingQty;

                if (remainingQty > 0) {
                    cart[d.sku] = remainingQty;
                    if (targetMode === '銷貨' && d.discount && Number(d.discount) > 0) {
                        customDiscounts[d.sku] = Number(d.discount);
                    }
                }
            });

            if (totalRemaining === 0) {
                if (!confirm(`⚠️ 線上訂單【${orderId}】的所有品項皆已全數轉過「${targetMode}單」（無剩餘未轉數量）。\n\n是否仍要開啟空白轉單視窗手動補單？`)) {
                    sourceRemainingMap = {};
                    return;
                }
            }

            sourceOrder = {
                orderId: order.orderId,
                targetName: order.targetName,
                convertTo: targetMode
            };

            if (targetMode === '進貨') {
                document.getElementById('target-name').value = `依訂單叫貨 (${order.targetName})`;
                document.getElementById('order-note').value = `對應線上訂單 ${order.orderId}${order.note ? ' / ' + order.note : ''}`;
                switchView('purchase');
            } else {
                document.getElementById('target-name').value = order.targetName;
                document.getElementById('order-note').value = `轉自線上訂單 ${order.orderId}${order.note ? ' / ' + order.note : ''}`;
                switchView('sale');
            }

            const firstBook = skuMap[details[0].sku];
            if (firstBook) {
                currentPubGroup = getPubGroup(firstBook.publisher);
                currentGrade = firstBook.grade;
                currentPublisher = firstBook.publisher;
                currentVersion = '全部';
                currentCategory = '全部';
                renderTabs();
                renderBookList();
            }

            showToast(`已帶入 ${details.length} 項書籍，確認數量與折數後即可送出`);
        } catch (err) {
            alert('讀取訂單明細失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    function getCartCounts() {
        const byGroup = { major: 0, other: 0 };
        const byPub = {};
        const byGrade = {};
        for (const sku in cart) {
            const qty = cart[sku];
            if (qty <= 0) continue;
            const b = skuMap[sku];
            if (!b) continue;
            const grp = getPubGroup(b.publisher);
            byGroup[grp] += qty;
            byPub[b.publisher] = (byPub[b.publisher] || 0) + qty;
            if (b.publisher === currentPublisher) {
                byGrade[b.grade] = (byGrade[b.grade] || 0) + qty;
            }
        }
        return { byGroup, byPub, byGrade };
    }

    function renderTabs() {
        const counts = getCartCounts();
        const allPubs = [...new Set(catalog.map(b => b.publisher).filter(Boolean))];
        const majorPubs = MAJOR_PUBS.filter(p => allPubs.includes(p));
        const otherPubs = allPubs.filter(p => !MAJOR_PUBS.includes(p));

        document.getElementById('pub-group-bar').innerHTML = `
            <button class="pub-group-btn ${currentPubGroup === 'major' ? 'active' : ''}" onclick="setPubGroup('major')">
                🏫 原廠教材 ${counts.byGroup.major > 0 ? `<span class="tab-count-badge">${counts.byGroup.major}</span>` : ''}
            </button>
            <button class="pub-group-btn ${currentPubGroup === 'other' ? 'active' : ''}" onclick="setPubGroup('other')">
                📚 綜合副牌 ${counts.byGroup.other > 0 ? `<span class="tab-count-badge">${counts.byGroup.other}</span>` : ''}
            </button>
        `;

        const activePubList = currentPubGroup === 'major' ? majorPubs : otherPubs;
        if (activePubList.length && !activePubList.includes(currentPublisher)) {
            currentPublisher = activePubList[0];
        }
        document.getElementById('publisher-tabs').innerHTML = activePubList.map(p => {
            const c = counts.byPub[p] || 0;
            return `<button class="tab-btn ${p === currentPublisher ? 'active' : ''}" onclick="setPublisher('${escapeHtml(p)}')">
                ${escapeHtml(p)} ${c > 0 ? `<span class="tab-count-badge">${c}</span>` : ''}
            </button>`;
        }).join('');

        document.getElementById('grade-tabs').innerHTML = GRADE_ORDER.map(g => {
            const c = counts.byGrade[g] || 0;
            return `<button class="tab-btn ${g === currentGrade ? 'active' : ''}" onclick="setGrade('${escapeHtml(g)}')">
                ${escapeHtml(g)} ${c > 0 ? `<span class="tab-count-badge">${c}</span>` : ''}
            </button>`;
        }).join('');

        const versions = [...new Set(
            catalog.filter(b => b.publisher === currentPublisher && b.grade === currentGrade)
                   .map(b => b.version).filter(Boolean)
        )];
        const vTabs = document.getElementById('version-tabs');
        if (versions.length > 1) {
            vTabs.classList.remove('hidden');
            if (currentVersion !== '全部' && !versions.includes(currentVersion)) currentVersion = '全部';
            vTabs.innerHTML = ['全部', ...versions].map(v =>
                `<button class="tab-btn ${v === currentVersion ? 'active' : ''}" onclick="setVersion('${escapeHtml(v)}')">${escapeHtml(v)}</button>`
            ).join('');
        } else {
            vTabs.classList.add('hidden');
            currentVersion = '全部';
        }

        document.getElementById('category-tabs').innerHTML = CAT_FILTERS.map(c =>
            `<button class="tab-btn ${c === currentCategory ? 'active' : ''}" onclick="setCategory('${escapeHtml(c)}')">${escapeHtml(c)}</button>`
        ).join('');
    }

    function setPubGroup(grp) { currentPubGroup = grp; currentVersion = '全部'; currentCategory = '全部'; renderTabs(); renderBookList(); }
    function setGrade(g) { currentGrade = g; renderTabs(); renderBookList(); }
    function setPublisher(p) { currentPublisher = p; currentVersion = '全部'; renderTabs(); renderBookList(); }
    function setVersion(v) { currentVersion = v; renderTabs(); renderBookList(); }
    function setCategory(c) { currentCategory = c; renderTabs(); renderBookList(); }
    function setTargetFilter(t) {
        currentTarget = t;
        document.querySelectorAll('#target-seg button').forEach(btn => {
            btn.classList.toggle('active', btn.innerText === t);
        });
        renderBookList();
    }
    function onSearchInput() {
        const val = document.getElementById('book-search-input').value.trim();
        searchKeyword = val.toLowerCase();
        document.getElementById('search-clear-btn').classList.toggle('show', val.length > 0);
        renderBookList();
    }
    function clearSearch() {
        document.getElementById('book-search-input').value = '';
        searchKeyword = '';
        document.getElementById('search-clear-btn').classList.remove('show');
        renderBookList();
    }

    function renderBookList() {
        const container = document.getElementById('book-list');
        let list = catalog.filter(b => b.grade === currentGrade && b.publisher === currentPublisher);
        if (currentVersion !== '全部') list = list.filter(b => b.version === currentVersion);
        if (currentCategory !== '全部') list = list.filter(b => matchesCategoryFilter(b, currentCategory));
        if (currentTarget !== '全部') list = list.filter(b => (b.target || '學用') === currentTarget);
        if (searchKeyword) {
            list = list.filter(b => `${b.name} ${b.subject} ${b.category} ${b.version} ${b.barcode || ''} ${b.pubCode || ''}`.toLowerCase().includes(searchKeyword));
        }

        if (!list.length) {
            container.innerHTML = '<div style="text-align:center; padding:30px; color:#64748b;">查無符合條件的商品資料</div>';
            return;
        }

        const subjects = [...new Set(list.map(b => b.subject))].sort((a, b) => {
            const ia = SUBJECT_ORDER.indexOf(a), ib = SUBJECT_ORDER.indexOf(b);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        });

        let html = '';
        subjects.forEach(subj => {
            html += `<div class="subject-group"><div class="subject-title">${subj}</div><div class="book-grid">`;
            list.filter(b => b.subject === subj).forEach(b => {
                const qty = cart[b.sku] || 0;
                const disc = getActiveDiscount(b);
                const salePrice = getUnitSalePrice(b);
                const subTotal = salePrice * qty;

                const targetBadge = b.target === '教用'
                    ? `<span class="badge badge-teach">教用</span>`
                    : (b.target === '學用' ? `<span class="badge badge-student">學用</span>` : '');
                const catBadge = `<span class="badge badge-cat">${b.category}</span>`;

                const isPurchase = isPurchasePricingMode();
                const fixedCost = isFixedCostItem(b);
                const priceLabel = isPurchase ? '進價' : '折後';
                const safeSku = escapeHtml(b.sku);
                const stockVal = Number(b.currentStock) || 0;
                const stockColor = stockVal > 0 ? '#15803d' : (stockVal < 0 ? '#dc2626' : '#64748b');
                const stockHtml = `<span style="background:#f1f5f9; color:${stockColor}; padding:1px 6px; border-radius:4px; font-weight:700;">庫存: ${stockVal}</span>`;

                let remHtml = '';
                if (sourceOrder && sourceRemainingMap[b.sku]) {
                    const rm = sourceRemainingMap[b.sku];
                    remHtml = `<span style="background:#fef3c7; color:#92400e; padding:1px 6px; border-radius:4px; font-weight:700;">原訂 ${rm.orderedQty}｜已轉 ${rm.convertedQty}｜剩 ${rm.remainingQty}</span>`;
                }

                let priceInfo = '';
                if (fixedCost) {
                    priceInfo = `<span style="background:#dcfce7; color:#15803d; padding:1px 6px; border-radius:4px; font-weight:700;">固定進價 $${salePrice}</span>`;
                } else if (b.price > 0) {
                    priceInfo = `<span>定價 $${b.price}</span> ・ <span style="color:#dc2626; font-weight:700;">${priceLabel} $${salePrice}</span>`;
                } else {
                    priceInfo = `<span style="color:#94a3b8;">未設定定價</span>`;
                }

                html += `
                <div class="book-item ${qty > 0 ? 'selected-row' : ''}">
                    <div class="book-info">
                        <div class="book-name">
                            <span>${escapeHtml(b.name)}</span>
                            ${catBadge} ${targetBadge} ${isNonReturnableBook(b) ? '<span class="badge" style="background:#fee2e2; color:#991b1b; border:1px solid #fca5a5;">不可退貨</span>' : ''} ${stockHtml} ${remHtml}
                        </div>
                        <div class="book-meta">
                            ${b.version ? `<span>版本: ${escapeHtml(b.version)}</span>` : ''}
                            ${priceInfo}
                            ${qty > 0 && salePrice > 0 ? `<strong style="color:#1d4ed8;">（小計 $${subTotal.toLocaleString()}）</strong>` : ''}
                        </div>
                    </div>
                    <div class="right-controls">
                        <div class="disc-edit-box" title="可調整此品項折數">
                            <span>折數</span>
                            <input type="number" min="1" max="100" class="disc-input" value="${disc}" onchange="setItemDiscount('${safeSku}', this.value)">
                            <span>%</span>
                        </div>
                        <div class="qty-controls">
                            <button type="button" class="qty-btn" onclick="changeQty('${safeSku}', -1)" ${qty <= 0 ? 'disabled' : ''}>-</button>
                            <input type="number" min="0" max="999" class="qty-input" value="${qty}" ${currentView === 'return' && isNonReturnableBook(b) ? 'disabled' : ''} onchange="setQty('${safeSku}', this.value)">
                            <button type="button" class="qty-btn" onclick="changeQty('${safeSku}', 1)" ${currentView === 'return' && isNonReturnableBook(b) ? 'disabled' : ''}>+</button>
                        </div>
                    </div>
                </div>`;
            });
            html += `</div></div>`;
        });
        container.innerHTML = html;
        updateCartSummary();
    }

    function setItemDiscount(sku, val) {
        const raw = parseInt(val, 10);
        if (raw < 0) showToast('⚠️ 折數不可為負數，已自動調整為 1%', true);
        const num = Math.min(100, Math.max(1, isNaN(raw) ? 100 : raw));
        customDiscounts[sku] = num;
        renderBookList();
    }

    function applyBulkDiscount() {
        const val = parseInt(document.getElementById('bulk-disc-input').value, 10);
        if (!val || val < 1 || val > 100) {
            alert('請輸入 1～100 之間的折數（例如 60 代表 6 折）');
            return;
        }
        const keys = Object.keys(cart).filter(k => cart[k] > 0);
        if (!keys.length) {
            alert('目前尚未選擇任何書籍，請先選書後再套用整單折數。');
            return;
        }
        keys.forEach(sku => { customDiscounts[sku] = val; });
        renderBookList();
        showToast(`✅ 已將已選的 ${keys.length} 項商品折數統一設為 ${val}%`);
    }

    function resetDefaultDiscounts() {
        customDiscounts = {};
        document.getElementById('bulk-disc-input').value = '';
        renderBookList();
        showToast('已恢復所有商品預設折數');
    }

    function isFactoryReturnMode() {
        return currentView === 'return' && returnType === '廠退';
    }
    function isNonReturnableBook(book) {
        return !!(book && String(book.note || '').includes('不可退貨'));
    }

    function getMaxAllowedQty(sku) {
        const b = skuMap[sku];
        if (!b) return 999;
        let maxQ = 999;
        if (sourceOrder && sourceRemainingMap[sku]) {
            maxQ = Math.min(maxQ, sourceRemainingMap[sku].orderedQty);
        }
        if (currentView === 'return' && isNonReturnableBook(b)) return 0;
        if (currentView === 'sale') {
            if ((Number(b.price) || 0) <= 0) return 0;
            maxQ = Math.min(maxQ, Math.max(0, Number(b.currentStock) || 0));
        } else if (isFactoryReturnMode()) {
            maxQ = Math.min(maxQ, Math.max(0, Number(b.currentStock) || 0));
        }
        return maxQ;
    }

    function changeQty(sku, delta) {
        const b = skuMap[sku];
        if (delta > 0 && currentView === 'return' && isNonReturnableBook(b)) {
            showToast(`❌「${b.name}」為不可退貨商品，禁止加入退貨單`, true);
            return;
        }
        const cur = cart[sku] || 0;
        let next = cur + delta;
        if (delta > 0 && (currentView === 'sale' || isFactoryReturnMode()) && b) {
            if (currentView === 'sale' && (Number(b.price) || 0) <= 0) {
                showToast(`❌「${b.name}」尚未定價，禁止轉銷貨`, true);
                return;
            }
            const maxQ = getMaxAllowedQty(sku);
            if (next > maxQ) {
                const modeLabel = currentView === 'sale' ? '銷貨' : '廠退';
                showToast(`⚠️ ${modeLabel}數量不可超過庫存或原訂單上限（上限 ${maxQ} 本）`, true);
                next = maxQ;
            }
        } else if (delta > 0 && sourceOrder && sourceRemainingMap[sku]) {
            const maxQ = sourceRemainingMap[sku].orderedQty;
            if (next > maxQ) {
                showToast(`⚠️ 轉單數量不可超過原訂單數量（${maxQ} 本）`, true);
                next = maxQ;
            }
        }
        next = Math.min(999, Math.max(0, next));
        if (next === 0) {
            delete cart[sku];
            scanOrder = scanOrder.filter(k => k !== sku);
        } else {
            cart[sku] = next;
            if (!scanOrder.includes(sku)) bumpScanOrder(sku);
        }
        renderTabs();
        renderBookList();
    }
    function setQty(sku, val) {
        const b = skuMap[sku];
        let num = parseInt(val, 10);
        if (isNaN(num)) num = 0;
        if (num < 0) {
            showToast('⚠️ 數量不可為負數，已自動歸零', true);
            num = 0;
        }
        if (num > 0 && currentView === 'return' && isNonReturnableBook(b)) {
            showToast(`❌「${b.name}」為不可退貨商品，禁止加入退貨單`, true);
            num = 0;
        }
        if (num > 0 && (currentView === 'sale' || isFactoryReturnMode()) && b) {
            if (currentView === 'sale' && (Number(b.price) || 0) <= 0) {
                showToast(`❌「${b.name}」尚未定價，禁止轉銷貨`, true);
                num = 0;
            } else {
                const maxQ = getMaxAllowedQty(sku);
                if (num > maxQ) {
                    const modeLabel = currentView === 'sale' ? '銷貨' : '廠退';
                    showToast(`⚠️ ${modeLabel}數量不可超過庫存或原訂單上限（已調整為 ${maxQ} 本）`, true);
                    num = maxQ;
                }
            }
        } else if (num > 0 && sourceOrder && sourceRemainingMap[sku]) {
            const maxQ = sourceRemainingMap[sku].orderedQty;
            if (num > maxQ) {
                showToast(`⚠️ 轉單數量不可超過原訂單數量（已調整為 ${maxQ} 本）`, true);
                num = maxQ;
            }
        }
        if (num > 999) {
            alert('單品項單次數量上限為 999 本');
            num = 999;
        }
        if (num === 0) {
            delete cart[sku];
            scanOrder = scanOrder.filter(k => k !== sku);
        } else {
            cart[sku] = num;
            if (!scanOrder.includes(sku)) bumpScanOrder(sku);
        }
        renderTabs();
        renderBookList();
    }
    function removeCartItemWithConfirm(sku) {
        const b = skuMap[sku];
        if (!confirm(`確定要移除「${b ? b.name : sku}」嗎？`)) return;
        setQty(sku, 0);
    }
    function clearCart() {
        if (Object.keys(cart).length && !confirm('確定要清空本單所有已選書目嗎？')) return;
        cart = {};
        customDiscounts = {};
        scanOrder = [];
        scanHistory = [];
        lastHighlightedSku = '';
        lastSuggestedPub = '';
        updatePubSuggestUI();
        renderTabs();
        renderBookList();
        showToast('已清空本單選書數量');
    }

    function calculateCartTotals() {
        let totalQty = 0, totalSkus = 0, origTotal = 0, finalTotal = 0;
        const itemList = [];
        for (const sku in cart) {
            const qty = cart[sku];
            if (qty <= 0) continue;
            const b = skuMap[sku];
            if (!b) continue;
            const disc = getActiveDiscount(b);
            const unitPrice = getUnitSalePrice(b);
            const origSub = (Number(b.price) || 0) * qty;
            const finalSub = unitPrice * qty;
            totalQty += qty;
            totalSkus++;
            origTotal += origSub;
            finalTotal += finalSub;
            itemList.push({ ...b, qty, discount: disc, unitPrice, origSub, finalSub });
        }
        return { totalQty, totalSkus, origTotal, finalTotal, itemList };
    }

    function updateCartSummary() {
        const t = calculateCartTotals();
        document.getElementById('total-qty').innerText = t.totalQty;
        document.getElementById('total-skus').innerText = t.totalSkus;
        document.getElementById('total-orig').innerText = fmtMoney(t.origTotal);
        document.getElementById('total-final').innerText = fmtMoney(t.finalTotal);
        renderLiveScanTable(t);
        const undoBtn = document.getElementById('scan-undo-btn');
        if (undoBtn) undoBtn.disabled = (scanHistory.length === 0);
        updateTradeActionButtons();
    }

    function toggleManualCatalog() {
        const sec = document.getElementById('manual-catalog-section');
        const icon = document.getElementById('manual-catalog-toggle-icon');
        if (!sec || !icon) return;
        const isHidden = sec.classList.toggle('hidden');
        icon.innerText = isHidden ? '▼ 展開選書' : '▲ 收合';
    }

    function setScanMult(n) {
        const inp = document.getElementById('scan-qty-mult');
        if (inp) inp.value = n;
        syncMultButtons();
        if (document.getElementById('scan-focus-lock')?.checked) {
            document.getElementById('barcode-input')?.focus();
        }
    }

    function syncMultButtons() {
        const val = parseInt(document.getElementById('scan-qty-mult')?.value, 10) || 1;
        document.querySelectorAll('.mult-btn').forEach(btn => {
            btn.classList.toggle('active', Number(btn.dataset.mult) === val);
        });
    }

    function updatePubSuggestUI() {
        const el = document.getElementById('target-pub-suggest');
        if (!el) return;
        const curTarget = (document.getElementById('target-name')?.value || '').trim();
        if (isPurchasePricingMode() && !curTarget && lastSuggestedPub) {
            el.innerHTML = `<button type="button" class="pub-suggest-pill" onclick="applySuggestedPub('${escapeHtml(lastSuggestedPub)}')">✨ 帶入「${escapeHtml(lastSuggestedPub)}」</button>`;
        } else {
            el.innerHTML = '';
        }
    }

    function applySuggestedPub(pub) {
        document.getElementById('target-name').value = pub;
        updatePubSuggestUI();
        if (document.getElementById('scan-focus-lock')?.checked) {
            document.getElementById('barcode-input')?.focus();
        }
    }

    function bumpScanOrder(sku) {
        scanOrder = [sku, ...scanOrder.filter(k => k !== sku)];
        lastHighlightedSku = sku;
    }

    function undoLastScan() {
        if (!scanHistory.length) return;
        const last = scanHistory.pop();
        const cur = cart[last.sku] || 0;
        const next = Math.max(0, cur - last.delta);
        if (next === 0) {
            delete cart[last.sku];
            scanOrder = scanOrder.filter(k => k !== last.sku);
        } else {
            cart[last.sku] = next;
        }
        const b = skuMap[last.sku];
        showToast(`↩️ 已撤銷：${b ? b.name : last.sku}（-${last.delta}）`);
        renderTabs();
        renderBookList();
        if (document.getElementById('scan-focus-lock')?.checked) {
            document.getElementById('barcode-input')?.focus();
        }
    }

    function renderLiveScanTable(t) {
        const body = document.getElementById('live-scan-body');
        const badge = document.getElementById('live-scan-count-badge');
        if (!body || !badge) return;
        badge.innerText = `${t.totalSkus} 項 / ${t.totalQty} 本`;

        if (!t.itemList.length) {
            body.innerHTML = `<div style="text-align:center; padding:18px 10px; color:#64748b; font-size:13px;">
                🔫 請直接刷條碼（或點「📷 鏡頭掃碼」），刷入後將在此即時帶出 <strong>出版社、年級、科目、書名、庫存與金額</strong>
            </div>`;
            return;
        }

        // 依 scanOrder 排序（最新刷入在最上面）
        const orderIdx = {};
        scanOrder.forEach((sku, idx) => { orderIdx[sku] = idx; });
        const sorted = [...t.itemList].sort((a, b) => {
            const ia = orderIdx[a.sku] !== undefined ? orderIdx[a.sku] : 9999;
            const ib = orderIdx[b.sku] !== undefined ? orderIdx[b.sku] : 9999;
            return ia - ib;
        });

        const priceColTitle = isPurchasePricingMode() ? '進價' : '售價';
        let html = `<div class="table-wrap" style="max-height:360px;">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>出版社 / 年級科目</th>
                        <th>書名與屬性</th>
                        <th class="center">庫存</th>
                        <th class="num">定價</th>
                        <th class="center">折數%</th>
                        <th class="num">${priceColTitle}</th>
                        <th class="center">數量</th>
                        <th class="num">小計</th>
                        <th class="center">刪</th>
                    </tr>
                </thead><tbody>`;

        sorted.forEach(b => {
            const safeSku = escapeHtml(b.sku);
            const isLatest = (b.sku === lastHighlightedSku);
            const stockVal = Number(b.currentStock) || 0;
            const stockColor = stockVal > 0 ? '#15803d' : (stockVal < 0 ? '#dc2626' : '#64748b');
            const targetBadge = b.target === '教用'
                ? `<span class="badge badge-teach">教用</span>`
                : (b.target === '學用' ? `<span class="badge badge-student">學用</span>` : '');

            html += `<tr class="${isLatest ? 'scan-row-latest' : ''}">
                <td style="white-space:nowrap;">
                    <strong>${escapeHtml(b.publisher)}</strong>
                    ${isLatest ? '<span class="badge" style="background:#10b981; color:white; margin-left:3px;">最新</span>' : ''}<br>
                    <small style="color:#475569;">${escapeHtml(b.grade)} ${escapeHtml(b.subject)}</small>
                </td>
                <td>
                    <strong>${escapeHtml(b.name)}</strong><br>
                    <span class="badge badge-cat">${escapeHtml(b.category)}</span> ${targetBadge} ${isNonReturnableBook(b) ? '<span class="badge" style="background:#fee2e2; color:#991b1b;">不可退貨</span>' : ''}
                    ${b.version ? `<small style="color:#64748b;">${escapeHtml(b.version)}</small>` : ''}
                </td>
                <td class="center" style="font-weight:700; color:${stockColor};">${stockVal}</td>
                <td class="num">${b.price > 0 ? '$' + b.price : (isFixedCostItem(b) ? '固定' : '-')}</td>
                <td class="center">
                    ${isFixedCostItem(b) ? '<span style="color:#64748b;">固定</span>' : `<input type="number" min="1" max="100" value="${b.discount}" style="width:48px; text-align:center; padding:3px; border:1px solid #f59e0b; border-radius:4px; font-weight:700;" onchange="setItemDiscount('${safeSku}', this.value)">`}
                </td>
                <td class="num" style="color:#dc2626;">${b.unitPrice > 0 ? '$' + b.unitPrice : '-'}</td>
                <td class="center" style="white-space:nowrap;">
                    <button type="button" class="qty-btn" style="display:inline-flex; width:28px; height:28px; font-size:15px;" onclick="changeQty('${safeSku}', -1)">-</button>
                    <input type="number" min="0" max="999" value="${b.qty}" style="width:44px; text-align:center; padding:3px; border:1px solid #cbd5e1; border-radius:5px; font-weight:800; margin:0 2px;" onchange="setQty('${safeSku}', this.value)">
                    <button type="button" class="qty-btn" style="display:inline-flex; width:28px; height:28px; font-size:15px;" onclick="changeQty('${safeSku}', 1)">+</button>
                </td>
                <td class="num" style="font-weight:800; color:#1e3a5f;">${b.finalSub > 0 ? '$' + b.finalSub.toLocaleString() : '-'}</td>
                <td class="center"><button type="button" class="btn-sm" style="color:#dc2626; border-color:#fca5a5;" onclick="removeCartItemWithConfirm('${safeSku}')" title="移除此品項">✕</button></td>
            </tr>`;
        });

        html += `</tbody></table></div>`;
        body.innerHTML = html;
    }

    document.getElementById('barcode-input').addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            handleBarcodeScan();
        }
    });

    function handleBarcodeScan(scannedCode) {
        const input = document.getElementById('barcode-input');
        const raw = (typeof scannedCode === 'string' && scannedCode.length > 0) ? scannedCode : input.value;
        const code = String(raw || '').trim().replace(/-/g, '');
        if (!code) {
            if (!scannedCode) {
                showToast('⚠️ 請輸入或刷入條碼', true);
                input.focus();
            }
            return null;
        }

        const unknownBar = document.getElementById('unknown-barcode-bar');
        const book = findBookByBarcode(code);
        if (!book) {
            playBeep(false);
            showToast(`❌ 查無條碼：${code}`, true);
            if (unknownBar) {
                document.getElementById('unknown-barcode-text').innerHTML = `❌ 查無條碼：<strong>${escapeHtml(code)}</strong>（主檔尚未建立此條碼）`;
                document.getElementById('unknown-barcode-add-btn').onclick = () => openAddBookModalWithBarcode(code);
                unknownBar.classList.remove('hidden');
            }
            if (!scannedCode) {
                input.value = '';
                input.focus();
            }
            return { found: false, code };
        }

        if (unknownBar) unknownBar.classList.add('hidden');
        if (currentView === 'return' && isNonReturnableBook(book)) {
            playBeep(false);
            showToast(`❌「${book.name}」為不可退貨商品，禁止刷入退貨單`, true);
            if (!scannedCode) { input.value = ''; if (document.getElementById('scan-focus-lock')?.checked) input.focus(); }
            return { found: false, code };
        }
        if (currentView === 'sale' && (Number(book.price) || 0) <= 0) {
            playBeep(false);
            showToast(`❌「${book.name}」尚未定價，禁止刷入銷貨`, true);
            if (!scannedCode) { input.value = ''; if (document.getElementById('scan-focus-lock')?.checked) input.focus(); }
            return { found: false, code };
        }
        const mult = Math.min(999, Math.max(1, parseInt(document.getElementById('scan-qty-mult')?.value, 10) || 1));
        const prevQty = cart[book.sku] || 0;
        const maxAllowed = getMaxAllowedQty(book.sku);
        const nextQty = Math.min(maxAllowed, 999, prevQty + mult);
        const actualDelta = nextQty - prevQty;
        if (actualDelta <= 0) {
            playBeep(false);
            showToast(`⚠️「${book.name}」已達庫存或原訂單上限（上限 ${maxAllowed} 本）`, true);
            if (!scannedCode) { input.value = ''; if (document.getElementById('scan-focus-lock')?.checked) input.focus(); }
            return { found: true, code, book, qty: prevQty };
        }
        cart[book.sku] = nextQty;
        if (actualDelta > 0) {
            scanHistory.push({ sku: book.sku, delta: actualDelta });
        }
        bumpScanOrder(book.sku);
        lastSuggestedPub = book.publisher || '';
        updatePubSuggestUI();

        playBeep(true);
        if (navigator.vibrate) {
            try { navigator.vibrate(80); } catch(e) {}
        }
        showToast(`✅ ${book.publisher} ${book.grade} ${book.name}（+${actualDelta}，共 ${nextQty} 本）`);

        // 刷碼後不跳轉畫面，直接更新即時明細表與頁籤徽章
        renderTabs();
        renderBookList();

        if (!scannedCode) {
            input.value = '';
            if (document.getElementById('scan-focus-lock')?.checked) {
                input.focus();
            }
        }
        return { found: true, code, book, qty: nextQty };
    }

    function openAddBookModalWithBarcode(code) {
        closeCameraScanner();
        pendingAddToCartAfterCreate = true;
        document.getElementById('nb-name').value = '';
        document.getElementById('nb-barcode').value = code || '';
        document.getElementById('add-book-modal').classList.add('show');
        updateAddBookBtnState();
        document.getElementById('nb-publisher').focus();
    }

    // ==========================================
    // 手機／平板鏡頭條碼掃描模組（Quagga2 一維條碼專用引擎 + 拍照辨識備援）
    // ==========================================
    let quaggaRunning = false;
    let lastScannedCode = '';
    let lastScannedAt = 0;
    let unknownCandidateCode = '';
    let unknownCandidateCount = 0;

    const QUAGGA_READERS = [
        'ean_reader',
        'ean_8_reader',
        'code_128_reader',
        'code_39_reader',
        'upc_reader',
        'upc_e_reader'
    ];

    function stopQuaggaStream() {
        if (typeof Quagga !== 'undefined') {
            try { Quagga.offDetected(onQuaggaDetected); } catch (e) {}
            try { Quagga.stop(); } catch (e) {}
        }
        quaggaRunning = false;
        const readerEl = document.getElementById('camera-reader');
        if (readerEl) {
            const videos = readerEl.querySelectorAll('video');
            videos.forEach(v => {
                try {
                    if (v.srcObject) {
                        v.srcObject.getTracks().forEach(t => t.stop());
                        v.srcObject = null;
                    }
                } catch (e) {}
            });
            readerEl.innerHTML = '';
        }
    }

    function onQuaggaDetected(result) {
        if (!result || !result.codeResult || !result.codeResult.code) return;

        // 過濾雜訊：計算解碼平均誤差率，過高直接忽略
        const decodedCodes = result.codeResult.decodedCodes || [];
        const errors = decodedCodes.filter(x => x.error !== undefined).map(x => x.error);
        if (errors.length > 0) {
            const avgError = errors.reduce((a, b) => a + b, 0) / errors.length;
            if (avgError > 0.16) return;
        }

        const cleaned = String(result.codeResult.code || '').trim().replace(/-/g, '');
        if (!cleaned || cleaned.length < 6) return;

        const now = Date.now();
        // 1.5 秒防連刷冷卻鎖
        if (cleaned === lastScannedCode && (now - lastScannedAt) < 1500) {
            return;
        }

        // 智慧防誤判：若條碼已存在於商品主檔（含 7 碼相容），立即採認；若查無條碼，需連續 3 次一致才顯示查無
        const existsInCatalog = !!findBookByBarcode(cleaned);
        if (!existsInCatalog) {
            if (cleaned === unknownCandidateCode) {
                unknownCandidateCount++;
            } else {
                unknownCandidateCode = cleaned;
                unknownCandidateCount = 1;
            }
            if (unknownCandidateCount < 3) return;
            unknownCandidateCode = '';
            unknownCandidateCount = 0;
        } else {
            unknownCandidateCode = '';
            unknownCandidateCount = 0;
        }

        lastScannedCode = cleaned;
        lastScannedAt = now;

        const res = handleBarcodeScan(cleaned);
        renderCamScanResult(res, cleaned);

        const isContinuous = document.getElementById('cam-continuous-mode').checked;
        if (!isContinuous) {
            setTimeout(() => closeCameraScanner(), 450);
        }
    }

    function renderCamScanResult(res, cleaned) {
        const statusEl = document.getElementById('cam-last-result');
        if (!statusEl) return;
        if (res && res.found) {
            const safeSku = escapeHtml(res.book.sku);
            statusEl.style.background = '#dcfce7';
            statusEl.style.color = '#166534';
            statusEl.innerHTML = `
                <div style="font-weight:800; font-size:14px;">✅ ${escapeHtml(res.book.publisher)}｜${escapeHtml(res.book.grade)} ${escapeHtml(res.book.subject)}</div>
                <div style="margin:2px 0 6px 0;"><strong>${escapeHtml(res.book.name)}</strong>（庫存 ${res.book.currentStock || 0}）</div>
                <div style="display:flex; justify-content:center; align-items:center; gap:8px;">
                    <span>本單數量：</span>
                    <button type="button" class="qty-btn" style="width:32px; height:32px; font-size:16px;" onclick="changeQty('${safeSku}', -1); refreshCamQty('${safeSku}', '${escapeHtml(cleaned)}');">-</button>
                    <strong style="font-size:16px; min-width:28px;">${res.qty}</strong>
                    <button type="button" class="qty-btn" style="width:32px; height:32px; font-size:16px;" onclick="changeQty('${safeSku}', 1); refreshCamQty('${safeSku}', '${escapeHtml(cleaned)}');">+</button>
                </div>
            `;
        } else {
            statusEl.style.background = '#fee2e2';
            statusEl.style.color = '#b91c1c';
            statusEl.innerHTML = `
                <div style="margin-bottom:6px;">❌ 查無此條碼：<strong>${escapeHtml(cleaned)}</strong></div>
                <button type="button" class="btn-sm" style="background:#dc2626; color:white; border-color:#dc2626;" onclick="openAddBookModalWithBarcode('${escapeHtml(cleaned)}')">➕ 用此條碼新增商品</button>
            `;
        }
    }

    function refreshCamQty(sku, cleaned) {
        const b = skuMap[sku];
        if (!b) return;
        renderCamScanResult({ found: true, book: b, qty: cart[sku] || 0 }, cleaned);
    }

    function openCameraScanner() {
        if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
            alert('⚠️ 瀏覽器安全限制：鏡頭掃碼必須在 https:// 網址（如 GitHub Pages）或 localhost 環境下才能開啟相機權限。');
            return;
        }
        if (typeof Quagga === 'undefined') {
            alert('⚠️ Quagga2 掃碼引擎尚未載入完成，請確認網路連線正常後重新整理頁面。');
            return;
        }

        document.getElementById('camera-scanner-modal').classList.add('show');
        lastScannedCode = '';
        lastScannedAt = 0;
        unknownCandidateCode = '';
        unknownCandidateCount = 0;
        startQuaggaLive();
    }

    function startQuaggaLive() {
        stopQuaggaStream();
        const restartBtn = document.getElementById('cam-restart-btn');
        if (restartBtn) restartBtn.style.display = 'none';

        const statusEl = document.getElementById('cam-last-result');
        statusEl.style.background = '#f8fafc';
        statusEl.style.color = '#334155';
        statusEl.innerText = '正在啟動後置鏡頭（Quagga2 HD），請允許相機權限...';

        const targetEl = document.getElementById('camera-reader');
        Quagga.init({
            inputStream: {
                name: 'Live',
                type: 'LiveStream',
                target: targetEl,
                constraints: {
                    facingMode: 'environment',
                    width: { min: 640, ideal: 1280 },
                    height: { min: 480, ideal: 720 }
                },
                area: {
                    top: '22%',
                    right: '8%',
                    left: '8%',
                    bottom: '22%'
                }
            },
            locator: {
                patchSize: 'medium',
                halfSample: true
            },
            numOfWorkers: 0,
            frequency: 10,
            decoder: {
                readers: QUAGGA_READERS,
                multiple: false
            },
            locate: true
        }, function(err) {
            if (err) {
                statusEl.style.background = '#fee2e2';
                statusEl.style.color = '#b91c1c';
                statusEl.innerText = '❌ 無法啟動相機：' + (err.message || err) + '（可改用左下角「📸 拍照辨識」）';
                if (restartBtn) restartBtn.style.display = 'inline-block';
                return;
            }
            Quagga.onDetected(onQuaggaDetected);
            Quagga.start();
            quaggaRunning = true;
            statusEl.innerHTML = '📷 鏡頭已啟動！請將<strong>單一組條碼</strong>水平對準紅線（距離約 15～20 公分）';
        });
    }

    function closeCameraScanner() {
        document.getElementById('camera-scanner-modal').classList.remove('show');
        stopQuaggaStream();
    }

    // 拍照辨識備援：將照片縮放至適當解析度，並依序嘗試多種 patchSize 提高一維條碼辨識率
    function resizeImageToDataUrl(file, maxDim) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('讀取照片失敗'));
            reader.onload = () => {
                const img = new Image();
                img.onerror = () => reject(new Error('載入照片失敗'));
                img.onload = () => {
                    let w = img.width, h = img.height;
                    if (w > maxDim || h > maxDim) {
                        const ratio = Math.min(maxDim / w, maxDim / h);
                        w = Math.round(w * ratio);
                        h = Math.round(h * ratio);
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, w, h);
                    resolve(canvas.toDataURL('image/jpeg', 0.92));
                };
                img.src = reader.result;
            };
            reader.readAsDataURL(file);
        });
    }

    function decodeSingleWithQuagga(dataUrl, patchSize, halfSample) {
        return new Promise((resolve) => {
            Quagga.decodeSingle({
                src: dataUrl,
                numOfWorkers: 0,
                inputStream: { size: 1200 },
                locator: { patchSize: patchSize, halfSample: halfSample },
                decoder: { readers: QUAGGA_READERS },
                locate: true
            }, function(result) {
                if (result && result.codeResult && result.codeResult.code) {
                    resolve(result.codeResult.code);
                } else {
                    resolve(null);
                }
            });
        });
    }

    async function handlePhotoBarcodeScan(inputEl) {
        const file = inputEl.files && inputEl.files[0];
        inputEl.value = '';
        if (!file) return;

        stopQuaggaStream();
        const restartBtn = document.getElementById('cam-restart-btn');
        if (restartBtn) restartBtn.style.display = 'inline-block';

        const statusEl = document.getElementById('cam-last-result');
        statusEl.style.background = '#eff6ff';
        statusEl.style.color = '#1d4ed8';
        statusEl.innerText = '🔍 正在以 Quagga2 高精度解析照片中的條碼...';

        try {
            const dataUrl = await resizeImageToDataUrl(file, 1400);
            let decodedText = await decodeSingleWithQuagga(dataUrl, 'medium', true);
            if (!decodedText) decodedText = await decodeSingleWithQuagga(dataUrl, 'large', false);
            if (!decodedText) decodedText = await decodeSingleWithQuagga(dataUrl, 'small', true);

            if (!decodedText) {
                throw new Error('照片中未偵測到清晰條碼');
            }

            const cleaned = String(decodedText).trim().replace(/-/g, '');
            const res = handleBarcodeScan(cleaned);
            if (res && res.found) {
                statusEl.style.background = '#dcfce7';
                statusEl.style.color = '#166534';
                statusEl.innerHTML = `✅ <strong>${escapeHtml(res.book.publisher)} ${escapeHtml(res.book.name)}</strong><br>已累計數量：<strong>${res.qty}</strong> 本（條碼：${escapeHtml(cleaned)}）`;
            } else {
                statusEl.style.background = '#fee2e2';
                statusEl.style.color = '#b91c1c';
                statusEl.innerHTML = `❌ 查無此條碼：<strong>${escapeHtml(cleaned)}</strong>`;
            }
        } catch (err) {
            statusEl.style.background = '#fee2e2';
            statusEl.style.color = '#b91c1c';
            statusEl.innerText = '❌ 照片中無法辨識條碼，請拉近對準單一組條碼重拍（避開反光）。';
        }
    }

    function openCartModal() {
        const body = document.getElementById('cart-modal-body');
        const t = calculateCartTotals();
        if (!t.itemList.length) {
            body.innerHTML = '<div style="text-align:center; padding:30px; color:#64748b;">目前尚未挑選任何書籍</div>';
        } else {
            let html = `<table class="cart-table" style="width:100%; border-collapse:collapse; font-size:13px;">
                <thead><tr style="background:#f8fafc;">
                    <th style="padding:8px;">出版社/年級</th>
                    <th style="padding:8px;">書名</th>
                    <th class="num" style="padding:8px;">定價</th>
                    <th class="center" style="padding:8px;">折數(%)</th>
                    <th class="num" style="padding:8px;">折後價</th>
                    <th class="center" style="padding:8px;">數量</th>
                    <th class="num" style="padding:8px;">小計</th>
                </tr></thead><tbody>`;
            t.itemList.forEach(b => {
                html += `<tr style="border-bottom:1px solid #edf2f7;">
                    <td style="padding:7px;">${b.publisher}<br><small style="color:#64748b;">${b.grade} ${b.subject}</small></td>
                    <td style="padding:7px;"><strong>${b.name}</strong></td>
                    <td class="num" style="padding:7px;">${b.price > 0 ? '$' + b.price : '固定進價'}</td>
                    <td class="center" style="padding:7px;">
                        ${isFixedCostItem(b) ? '<span style="color:#64748b;">固定</span>' : `<input type="number" min="1" max="100" value="${b.discount}" style="width:50px; text-align:center; padding:3px;" onchange="setItemDiscount('${b.sku}', this.value); openCartModal();">`}
                    </td>
                    <td class="num" style="padding:7px; color:#dc2626;">${b.unitPrice > 0 ? '$' + b.unitPrice : '-'}</td>
                    <td class="center" style="padding:7px; white-space:nowrap;">
                        <button class="qty-btn" style="display:inline-flex;width:24px;height:24px;font-size:14px;" onclick="changeQty('${b.sku}', -1); openCartModal();">-</button>
                        <strong style="margin:0 6px;">${b.qty}</strong>
                        <button class="qty-btn" style="display:inline-flex;width:24px;height:24px;font-size:14px;" onclick="changeQty('${b.sku}', 1); openCartModal();">+</button>
                    </td>
                    <td class="num" style="padding:7px; font-weight:700;">${b.finalSub > 0 ? '$' + b.finalSub.toLocaleString() : '-'}</td>
                </tr>`;
            });
            html += `</tbody></table>
                <div style="margin-top:12px; padding:10px 12px; background:#f8fafc; border-radius:8px; text-align:right; font-size:14px;">
                    總本數：<strong>${t.totalQty}</strong> 本 ｜ 原價總計：<strong>${fmtMoney(t.origTotal)}</strong> ｜
                    折後總金額：<span style="color:#dc2626; font-size:18px; font-weight:800;">${fmtMoney(t.finalTotal)}</span>
                </div>`;
            body.innerHTML = html;
        }
        document.getElementById('cart-modal').classList.add('show');
    }

    async function submitCurrentOrder() {
        if (isSubmittingTrade) return;
        const targetName = document.getElementById('target-name').value.trim();
        const note = document.getElementById('order-note').value.trim();
        const t = calculateCartTotals();

        if (!targetName) {
            alert('請填寫對象（學校 / 客戶 / 廠商名稱）！');
            document.getElementById('target-name').focus();
            return;
        }
        if (!t.itemList.length) {
            alert('尚未挑選任何書籍喔！');
            return;
        }

        let orderType = '銷貨';
        if (currentView === 'purchase') orderType = '進貨';
        else if (currentView === 'return') orderType = returnType;

        const linkedSourceId = (sourceOrder && sourceOrder.convertTo === orderType) ? sourceOrder.orderId : '';

        if (!confirm(`確認送出【${orderType}單】？\n對象：${targetName}\n總本數：${t.totalQty} 本\n折後總金額：${fmtMoney(t.finalTotal)}${linkedSourceId ? '\n關聯來源訂單：' + linkedSourceId : ''}`)) {
            return;
        }

        const shouldPrint = document.getElementById('auto-print-check').checked;
        const hidePrice = document.getElementById('hide-price-print-check').checked;

        const itemsPayload = t.itemList.map(it => ({
            sku: it.sku,
            qty: it.qty,
            discount: it.discount,
            unitPrice: it.unitPrice
        }));

        const requestId = genRequestId();
        isSubmittingTrade = true;
        const submitBtn = document.getElementById('submit-order-btn');
        if (submitBtn) submitBtn.disabled = true;

        showLoading(`正在建立${orderType}單並更新庫存...`);
        try {
            const res = await apiPost({
                action: 'submitOrder',
                requestId,
                type: orderType,
                targetName,
                note,
                items: itemsPayload,
                sourceOrderId: linkedSourceId
            });

            const printItems = t.itemList.map(it => ({ ...it }));

            cart = {};
            customDiscounts = {};
            sourceOrder = null;
            sourceRemainingMap = {};
            document.getElementById('order-note').value = '';
            updateTradeModeUI();

            await refreshAll(false);
            showToast(`✅ ${orderType}單 ${res.orderId} 已建立並同步庫存！`);

            if (shouldPrint) {
                const printFormat = document.getElementById('trade-print-format').value;
                generateNativePDF({
                    orderId: res.orderId,
                    type: orderType,
                    targetName,
                    dateStr: res.dateTime.split(' ')[0],
                    note,
                    items: printItems,
                    hidePrice,
                    printFormat
                });
            }
        } catch (err) {
            alert('單據送出失敗：' + err.message);
        } finally {
            isSubmittingTrade = false;
            const submitBtn = document.getElementById('submit-order-btn');
            if (submitBtn) submitBtn.disabled = false;
            hideLoading();
        }
    }

