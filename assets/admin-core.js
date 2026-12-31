    const API_URL = 'https://script.google.com/macros/s/AKfycbxHrE1zJCseWCNFrRuvhrcz-xLHIWZra_eUwHMtJKi9vCB3C6twK6ef55bJ-wyqOnxN/exec';

    const GRADE_ORDER = ['一年級', '二年級', '三年級', '四年級', '五年級', '六年級'];
    const GRADE_SHORT = { '一年級':'一', '二年級':'二', '三年級':'三', '四年級':'四', '五年級':'五', '六年級':'六' };
    const SUBJECT_ORDER = ['國語', '數學', '生活', '自然', '社會', '英語', '其他'];
    const MAJOR_PUBS = ['康軒', '南一', '翰林'];
    const CAT_FILTERS = ['全部', '自修', '評量', '測驗卷', '講義', '簿本'];

    let catalog = [];
    let skuMap = {};
    let barcodeMap = {};
    let cart = {};           // sku -> qty
    let customDiscounts = {}; // sku -> discount % (overrides default)
    let ordersCache = [];

    let currentView = 'records';
    let returnType = '客退';
    let currentPubGroup = 'major';
    let currentGrade = '一年級';
    let currentPublisher = '';
    let currentVersion = '全部';
    let currentCategory = '全部';
    let currentTarget = '全部';
    let searchKeyword = '';
    let sourceOrder = null;
    let sourceRemainingMap = {}; // sku -> { orderedQty, convertedQty, remainingQty }
    let isSubmittingTrade = false;
    let scanOrder = [];          // 最近刷入或修改的 SKU 排序（最新在最前）
    let scanHistory = [];        // 撤銷用歷史紀錄 [{ sku, delta }]
    let lastHighlightedSku = '';
    let lastSuggestedPub = '';
    let pendingAddToCartAfterCreate = false;

    function escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function genRequestId() {
        return 'REQ-' + Date.now() + '-' + Math.random().toString(36).substring(2, 9).toUpperCase();
    }

    function getAdminToken() {
        return sessionStorage.getItem('hj_admin_token') || '';
    }

    function handleAuthError(msg) {
        sessionStorage.removeItem('hj_admin_token');
        document.getElementById('admin-lock-screen').classList.remove('hidden');
        alert('🔒 登入逾時或未授權，請重新輸入管理員密碼：' + (msg || ''));
    }

    function showLoading(text = '資料處理中...') {
        document.getElementById('loading-text').innerText = text;
        document.getElementById('loading-overlay').classList.add('show');
    }
    function hideLoading() {
        document.getElementById('loading-overlay').classList.remove('show');
    }
    let toastTimer = null;
    function showToast(msg, isError = false) {
        const el = document.getElementById('toast');
        el.innerText = msg;
        el.style.background = isError ? '#dc2626' : '#0f172a';
        el.style.display = 'block';
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.style.display = 'none'; }, 2800);
    }
    function playBeep(success = true) {
        try {
            const ctx = new (window.AudioContext || window.webkitAudioContext)();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = success ? 'sine' : 'sawtooth';
            osc.frequency.value = success ? 1050 : 280;
            gain.gain.value = 0.12;
            osc.connect(gain); gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + (success ? 0.09 : 0.22));
        } catch(e) {}
    }
    function closeModal(id) { document.getElementById(id).classList.remove('show'); }

    function formatDateYMD(d) {
        const dt = d || new Date();
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, '0');
        const day = String(dt.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function updateTradeActionButtons() {
        const target = (document.getElementById('target-name')?.value || '').trim();
        const hasItems = Object.values(cart).some(q => q > 0);
        const submitBtn = document.getElementById('submit-order-btn');
        if (submitBtn) submitBtn.disabled = isSubmittingTrade || !target || !hasItems;
        ['btn-clear-cart-top', 'btn-clear-cart-live', 'btn-apply-bulk-disc', 'btn-open-cart-modal'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.disabled = !hasItems;
        });
    }

    function updateAddBookBtnState() {
        const reqIds = ['nb-publisher', 'nb-version', 'nb-subject', 'nb-category', 'nb-name'];
        const allFilled = reqIds.every(id => (document.getElementById(id)?.value || '').trim().length > 0);
        const btn = document.getElementById('submit-new-book-btn');
        if (btn) btn.disabled = !allFilled;
    }

    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
            const openModals = Array.from(document.querySelectorAll('.modal-overlay.show'));
            if (!openModals.length) return;
            const topModal = openModals[openModals.length - 1];
            if (topModal.id === 'camera-scanner-modal') closeCameraScanner();
            else topModal.classList.remove('show');
        }
    });

    function fmtMoney(n) { return '$' + (Number(n) || 0).toLocaleString('zh-TW'); }

    function getFallbackDiscount(book) {
        if (['良品', '明霖', '奇鼎', '鼎甲'].includes(book.publisher)) return 50;
        if (['康軒', '南一', '翰林'].includes(book.publisher)) {
            if (book.category === '自修') return 75;
            if (['評量', '測驗卷', '講義', '自修評量'].includes(book.category)) return 65;
            return 100;
        }
        return 100;
    }

    function getFallbackPurchaseDiscount(book) {
        if (['良品', '鼎甲'].includes(book.publisher)) return 35;
        if (book.publisher === '明霖') return 40;
        if (book.publisher === '奇鼎') return 42;
        if (book.publisher === '康軒') {
            if (book.category === '自修') return 66;
            if (['評量', '測驗卷', '講義', '自修評量'].includes(book.category)) return 58;
            return 100;
        }
        if (['南一', '翰林'].includes(book.publisher)) {
            if (book.category === '自修') return 70;
            if (['評量', '測驗卷'].includes(book.category)) return 60;
            if (['講義', '自修評量'].includes(book.category)) return 58;
            return 100;
        }
        return 100;
    }

    function getPubGroup(pub) {
        return MAJOR_PUBS.includes(pub) ? 'major' : 'other';
    }

    function matchesCategoryFilter(book, filter) {
        if (filter === '全部') return true;
        const cat = book.category || '';
        if (filter === '簿本') return ['練習簿', '重點複習', '習寫簿', '作業簿', '隨堂演練', '課堂練習'].includes(cat);
        if (filter === '評量') return ['評量', '資優評量', '自修評量'].includes(cat);
        return cat === filter;
    }

    function isPurchasePricingMode() {
        return currentView === 'purchase' || (currentView === 'return' && returnType === '廠退');
    }

    function isFixedCostItem(book) {
        // 進貨／廠退模式下，若商品無定價但有設定進貨單價，視為固定進價品項
        return (isPurchasePricingMode() && (!Number(book.price) || Number(book.price) <= 0) && Number(book.purchasePrice) > 0);
    }

    function getActiveDiscount(book) {
        if (customDiscounts[book.sku] !== undefined) return Number(customDiscounts[book.sku]);
        if (isPurchasePricingMode()) {
            if (isFixedCostItem(book)) return 100;
            if (book.purchaseDiscount !== undefined && book.purchaseDiscount !== '' && Number(book.purchaseDiscount) > 0) {
                return Number(book.purchaseDiscount);
            }
            return getFallbackPurchaseDiscount(book);
        }
        if (book.discount !== undefined && book.discount !== '' && Number(book.discount) > 0) return Number(book.discount);
        return getFallbackDiscount(book);
    }

    function getUnitSalePrice(book) {
        const p = Number(book.price) || 0;
        const d = getActiveDiscount(book);
        if (isPurchasePricingMode()) {
            if (isFixedCostItem(book)) {
                return Number(book.purchasePrice) || 0;
            }
            // 若未手動修改折數且試算表已有預設進貨單價，直接採用以確保與試算表完全一致
            if (customDiscounts[book.sku] === undefined && Number(book.purchasePrice) > 0) {
                return Number(book.purchasePrice);
            }
        }
        return Math.round(p * d / 100);
    }

    function findBookByBarcode(code) {
        const cleaned = String(code || '').trim().replace(/-/g, '');
        if (!cleaned) return null;
        return barcodeMap[cleaned] || (cleaned.length >= 7 ? barcodeMap[cleaned.slice(0, 7)] : null);
    }

    async function apiGet(params) {
        const fullParams = { ...params, adminToken: getAdminToken() };
        const qs = new URLSearchParams(fullParams).toString();
        const res = await fetch(`${API_URL}?${qs}`);
        const json = await res.json();
        if (json.unauthorized) {
            handleAuthError(json.error);
            throw new Error(json.error || '未授權');
        }
        if (!json.success) throw new Error(json.error || '讀取失敗');
        return json.data;
    }

    async function apiPost(payload) {
        const fullPayload = { ...payload, adminToken: getAdminToken() };
        const res = await fetch(API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(fullPayload)
        });
        const json = await res.json();
        if (json.unauthorized) {
            handleAuthError(json.error);
            throw new Error(json.error || '未授權');
        }
        if (!json.success) throw new Error(json.error || '寫入失敗');
        return json;
    }

    async function refreshAll(showMsg = true) {
        showLoading('正在同步書目、折數與最新訂單...');
        try {
            const [catData, ordData] = await Promise.all([
                apiGet({ action: 'getAdminCatalog' }),
                apiGet({ action: 'getOrders' })
            ]);

            catalog = catData;
            skuMap = {};
            barcodeMap = {};
            const pubs = [];

            catalog.forEach(b => {
                b.defaultDiscount = (b.discount !== undefined && b.discount !== '' && Number(b.discount) > 0)
                    ? Number(b.discount) : getFallbackDiscount(b);
                b.defaultPurchaseDiscount = (b.purchaseDiscount !== undefined && b.purchaseDiscount !== '' && Number(b.purchaseDiscount) > 0)
                    ? Number(b.purchaseDiscount) : getFallbackPurchaseDiscount(b);
                b.purchasePrice = Number(b.purchasePrice) || 0;
                b.currentStock = Number(b.currentStock) || 0;
                skuMap[b.sku] = b;
                if (b.barcode) barcodeMap[b.barcode.trim()] = b;
                if (b.subBarcode) barcodeMap[b.subBarcode.trim()] = b;
                if (b.pubCode) barcodeMap[b.pubCode.trim()] = b;
                if (b.publisher && !pubs.includes(b.publisher)) pubs.push(b.publisher);
            });

            if (!currentPublisher || !pubs.includes(currentPublisher)) {
                const majorAvail = MAJOR_PUBS.filter(p => pubs.includes(p));
                currentPubGroup = majorAvail.length ? 'major' : 'other';
                currentPublisher = majorAvail[0] || pubs[0] || '';
            } else {
                currentPubGroup = getPubGroup(currentPublisher);
            }

            ordersCache = ordData;
            renderTabs();
            renderBookList();
            renderOrders();
            if (currentView === 'ar') renderArView();
            if (showMsg) showToast(`✅ 已同步（${catalog.length} 筆書目 / ${ordersCache.length} 筆單據）`);
        } catch (err) {
            alert('同步失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    function switchView(view) {
        currentView = view;
        document.querySelectorAll('.nav-item').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.view === view);
        });

        const isTrade = ['sale', 'purchase', 'return'].includes(view);
        document.getElementById('view-records').classList.toggle('hidden', view !== 'records');
        document.getElementById('view-trade').classList.toggle('hidden', !isTrade);
        document.getElementById('view-ar').classList.toggle('hidden', view !== 'ar');
        document.getElementById('view-catalog').classList.toggle('hidden', view !== 'catalog');
        document.getElementById('trade-bottom-bar').classList.toggle('hidden', !isTrade);

        if (isTrade) {
            updateTradeModeUI();
            renderBookList();
        } else if (view === 'ar') {
            renderArView();
        } else if (view === 'catalog') {
            populateCatalogPubFilter();
            renderCatalogEditor();
        } else {
            renderOrders();
        }
    }


    // ==========================================
    // PWA / 桌面 APP & PC 捷徑一鍵安裝引擎
    // ==========================================
    let deferredInstallPrompt = null;
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        const btn = document.getElementById('pwa-install-btn');
        if (btn) btn.style.display = 'inline-flex';
    });

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    async function triggerAppInstall(appTitle) {
        if (deferredInstallPrompt) {
            deferredInstallPrompt.prompt();
            const choice = await deferredInstallPrompt.userChoice;
            if (choice && choice.outcome === 'accepted') {
                deferredInstallPrompt = null;
            }
            return;
        }
        // 開啟跨平台安裝引導與 PC 捷徑下載視窗
        document.getElementById('pwa-modal-title').innerText = `📲 安裝「${appTitle}」至桌面 / 主畫面`;
        document.getElementById('pwa-modal').classList.add('show');
    }

    function downloadWindowsShortcut(shortcutName) {
        const targetUrl = window.location.href;
        const content = `[InternetShortcut]\r\nURL=${targetUrl}\r\nIconIndex=0\r\n`;
        const blob = new Blob([content], { type: 'application/internet-shortcut' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${shortcutName}.url`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }

    // ==========================================
    // 管理員後端 Token 驗證（前端不含任何密碼明文）
    // ==========================================
    function checkAdminAuth() {
        if (getAdminToken()) {
            document.getElementById('admin-lock-screen').classList.add('hidden');
            return true;
        }
        return false;
    }
    async function unlockAdmin() {
        const val = (document.getElementById('admin-pass-input').value || '').trim();
        if (!val) {
            alert('請輸入管理員密碼！');
            return;
        }
        const btn = document.getElementById('admin-login-btn');
        if (btn) {
            btn.disabled = true;
            btn.innerText = '正在驗證伺服器密碼...';
        }
        try {
            const res = await fetch(API_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({ action: 'loginAdmin', password: val })
            });
            const json = await res.json();
            if (!json.success || !json.token) {
                alert('❌ ' + (json.error || '管理員密碼錯誤'));
                document.getElementById('admin-pass-input').select();
                return;
            }
            sessionStorage.setItem('hj_admin_token', json.token);
            document.getElementById('admin-lock-screen').classList.add('hidden');
            document.getElementById('admin-pass-input').value = '';
            refreshAll(false);
        } catch (err) {
            alert('登入驗證失敗：' + err.message);
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerText = '🔓 驗證並登入後台';
            }
        }
    }
    function lockAdmin() {
        sessionStorage.removeItem('hj_admin_token');
        document.getElementById('admin-lock-screen').classList.remove('hidden');
    }


