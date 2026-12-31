    const API_URL = 'https://script.google.com/macros/s/AKfycbxHrE1zJCseWCNFrRuvhrcz-xLHIWZra_eUwHMtJKi9vCB3C6twK6ef55bJ-wyqOnxN/exec';
    const GRADE_ORDER = ['一年級', '二年級', '三年級', '四年級', '五年級', '六年級'];
    const SUBJECT_ORDER = ['國語', '數學', '生活', '自然', '社會', '英語', '其他'];
    const MAJOR_PUBS = ['康軒', '南一', '翰林'];
    const CAT_FILTERS = ['全部', '自修', '評量', '測驗卷', '講義', '簿本'];

    const LS_CART_KEY = 'hj_order_cart_v2';
    const LS_CUST_KEY = 'hj_order_cust_v2';

    let catalog = [];
    let skuMap = {};
    let cart = {};
    let currentSemester = '全部';
    let availableSemesters = [];
    let currentPubGroup = 'major'; // 'major' | 'other'
    let currentGrade = '一年級';
    let currentPublisher = '';
    let currentVersion = '全部';
    let currentCategory = '全部';
    let currentTarget = '學用'; // '學用' | '全部' | '教用'
    let searchKeyword = '';
    let lastSubmittedReceipt = null;
    let queriedOrders = [];
    let isSubmittingOrder = false;

    // ==========================================
    // PWA / 桌面 APP & PC 捷徑安裝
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
            if (choice && choice.outcome === 'accepted') deferredInstallPrompt = null;
            return;
        }
        document.getElementById('pwa-modal-title').innerText = `📲 安裝「${appTitle}」至桌面 / 主畫面`;
        document.getElementById('pwa-modal').classList.add('show');
    }

    function downloadWindowsShortcut(shortcutName) {
        const content = `[InternetShortcut]\r\nURL=${window.location.href}\r\nIconIndex=0\r\n`;
        const blob = new Blob([content], { type: 'application/internet-shortcut' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${shortcutName}.url`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }

    // ==========================================
    // 共用工具函式
    // ==========================================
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

    function showLoading(txt) {
        document.getElementById('loading-text').innerText = txt;
        document.getElementById('loading-overlay').classList.add('show');
    }
    function hideLoading() {
        document.getElementById('loading-overlay').classList.remove('show');
    }
    function closeModal(id) { document.getElementById(id).classList.remove('show'); }
    function fmtMoney(n) { return '$' + (Number(n) || 0).toLocaleString('zh-TW'); }

    let toastTimer = null;
    function showToast(msg, isWarn = false) {
        const el = document.getElementById('order-toast');
        if (!el) return;
        el.innerText = msg;
        el.style.background = isWarn ? '#b91c1c' : '#0f172a';
        el.style.display = 'block';
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.style.display = 'none'; }, 2800);
    }

    function isValidEmail(val) {
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(val || '').trim());
    }

    function isValidPhone(val) {
        return String(val || '').replace(/\D/g, '').length >= 4;
    }

    const touchedCustFields = new Set();

    function validateCustField(fieldId, markTouched = false) {
        if (markTouched) touchedCustFields.add(fieldId);
        const inp = document.getElementById(fieldId);
        const err = document.getElementById('err-' + fieldId);
        if (!inp || !err) return true;
        const val = inp.value.trim();
        let ok = val.length > 0;
        if (fieldId === 'cust-phone') ok = isValidPhone(val);
        if (fieldId === 'cust-email') ok = isValidEmail(val);

        const showErr = !ok && touchedCustFields.has(fieldId);
        inp.classList.toggle('input-error', showErr);
        err.classList.toggle('show', showErr);
        return ok;
    }

    function getMissingCustFields() {
        const missing = [];
        const c = document.getElementById('cust-company').value.trim();
        const p = document.getElementById('cust-contact').value.trim();
        const ph = document.getElementById('cust-phone').value.trim();
        const em = document.getElementById('cust-email').value.trim();
        if (!c) missing.push('客戶名稱');
        if (!p) missing.push('聯絡人');
        if (!isValidPhone(ph)) missing.push(ph ? '連絡電話(至少4碼)' : '連絡電話');
        if (!isValidEmail(em)) missing.push(em ? 'Email格式不正確' : 'Email');
        return missing;
    }

    function isCustFormValid() {
        return getMissingCustFields().length === 0;
    }

    function updateSubmitButtonsState() {
        const hasItems = Object.values(cart).some(q => q > 0);
        const missing = getMissingCustFields();
        const formOk = (missing.length === 0);
        const canSubmit = hasItems && formOk && !isSubmittingOrder;

        ['order-submit-btn', 'pc-submit-btn'].forEach(id => {
            const btn = document.getElementById(id);
            if (btn) btn.disabled = !canSubmit;
        });
        ['btn-pc-print', 'btn-bar-print', 'btn-modal-print', 'btn-pc-clear', 'btn-modal-clear'].forEach(id => {
            const btn = document.getElementById(id);
            if (btn) btn.disabled = !hasItems;
        });

        const pcHint = document.getElementById('pc-submit-hint');
        if (pcHint) {
            if (!hasItems) {
                pcHint.innerText = '請先挑選書籍並填妥下方聯絡資料';
                pcHint.style.display = 'block';
            } else if (!formOk) {
                pcHint.innerText = `⚠️ 尚缺：${missing.join('、')}`;
                pcHint.style.display = 'block';
            } else {
                pcHint.style.display = 'none';
            }
        }
    }

    function toggleGuide() {
        const body = document.getElementById('guide-body');
        const icon = document.getElementById('guide-toggle-icon');
        const isHidden = body.classList.toggle('hidden');
        icon.innerText = isHidden ? '▼ 展開' : '▲ 收合';
    }

    function toggleCustCard(forceOpen) {
        if (window.innerWidth >= 1100) return; // PC 側邊欄固定展開
        const body = document.getElementById('cust-body');
        const icon = document.getElementById('cust-toggle-icon');
        const shouldHide = forceOpen ? false : !body.classList.contains('hidden');
        body.classList.toggle('hidden', shouldHide);
        icon.innerText = shouldHide ? '▼ 展開填寫' : '▲ 收合';
    }

    // ==========================================
    // localStorage 暫存（購物車 & 客戶資料）
    // ==========================================
    function saveCartToStorage() {
        try { localStorage.setItem(LS_CART_KEY, JSON.stringify(cart)); } catch (e) {}
    }

    function loadCartFromStorage() {
        try {
            const raw = localStorage.getItem(LS_CART_KEY);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                const cleaned = {};
                for (const k in parsed) {
                    const q = parseInt(parsed[k], 10) || 0;
                    if (q > 0 && skuMap[k]) cleaned[k] = Math.min(999, q);
                }
                cart = cleaned;
            }
        } catch (e) {}
    }

    function onCustInfoChange(fieldId) {
        const data = {
            company: document.getElementById('cust-company').value.trim(),
            contact: document.getElementById('cust-contact').value.trim(),
            phone: document.getElementById('cust-phone').value.trim(),
            email: document.getElementById('cust-email').value.trim()
        };
        try { localStorage.setItem(LS_CUST_KEY, JSON.stringify(data)); } catch (e) {}
        if (fieldId) validateCustField(fieldId, true);
        updateCustStatusPill();
        updateSubmitButtonsState();
    }

    function loadCustInfoFromStorage() {
        try {
            const raw = localStorage.getItem(LS_CUST_KEY);
            if (!raw) { updateCustStatusPill(); return; }
            const d = JSON.parse(raw);
            if (d.company) document.getElementById('cust-company').value = d.company;
            if (d.contact) document.getElementById('cust-contact').value = d.contact;
            if (d.phone) document.getElementById('cust-phone').value = d.phone;
            if (d.email) document.getElementById('cust-email').value = d.email;
            updateCustStatusPill();
            // 若手機版已自動帶入完整聯絡資料，預設收合客戶表單卡片讓畫面更俐落
            if (window.innerWidth < 1100 && d.company && d.contact && d.phone && d.email) {
                document.getElementById('cust-body').classList.add('hidden');
                document.getElementById('cust-toggle-icon').innerText = '▼ 展開修改';
            }
        } catch (e) {
            updateCustStatusPill();
        }
    }

    function clearSavedCustInfo() {
        if (!confirm('確定要清除本裝置記住的客戶聯絡資料嗎？')) return;
        try { localStorage.removeItem(LS_CUST_KEY); } catch (e) {}
        touchedCustFields.clear();
        ['cust-company', 'cust-contact', 'cust-phone', 'cust-email', 'buyer-note'].forEach(id => {
            const el = document.getElementById(id);
            if (el) { el.value = ''; el.classList.remove('input-error'); }
            const err = document.getElementById('err-' + id);
            if (err) err.classList.remove('show');
        });
        updateCustStatusPill();
        updateSubmitButtonsState();
    }

    function updateCustStatusPill() {
        const company = document.getElementById('cust-company').value.trim();
        const contact = document.getElementById('cust-contact').value.trim();
        const phone = document.getElementById('cust-phone').value.trim();
        const email = document.getElementById('cust-email').value.trim();
        const pill = document.getElementById('cust-status-pill');
        if (company && contact && isValidPhone(phone) && isValidEmail(email)) {
            pill.className = 'cust-status-pill ready';
            pill.innerText = `✅ ${company}`;
        } else {
            pill.className = 'cust-status-pill';
            pill.innerText = '請填寫資料';
        }
    }

    function switchFrontMode(mode) {
        const isOrder = (mode === 'order');
        document.getElementById('tab-mode-order').classList.toggle('active', isOrder);
        document.getElementById('tab-mode-query').classList.toggle('active', !isOrder);
        document.getElementById('panel-order').classList.toggle('hidden', !isOrder);
        document.getElementById('panel-query').classList.toggle('hidden', isOrder);
        document.getElementById('order-bottom-bar').classList.toggle('hidden', !isOrder);

        if (!isOrder) {
            const savedEmail = document.getElementById('cust-email').value.trim();
            const savedPhone = document.getElementById('cust-phone').value.trim();
            const qInput = document.getElementById('query-email-input');
            const pInput = document.getElementById('query-phone-input');
            if (savedEmail && !qInput.value) qInput.value = savedEmail;
            if (savedPhone && !pInput.value) pInput.value = savedPhone;
        }
    }

    // ==========================================
    // 折數與價格邏輯（對齊七大出版社）
    // ==========================================
    function getDefaultDiscount(book) {
        if (['良品', '明霖', '奇鼎', '鼎甲'].includes(book.publisher)) return 50;
        if (['康軒', '南一', '翰林'].includes(book.publisher)) {
            if (book.category === '自修') return 75;
            if (['評量', '測驗卷', '講義', '自修評量'].includes(book.category)) return 65;
            return 100;
        }
        return 100;
    }

    function getBookDiscount(book) {
        const d = Number(book.discount);
        if (book.discount !== undefined && book.discount !== '' && d >= 1 && d <= 100) return d;
        return getDefaultDiscount(book);
    }

    function getUnitSalePrice(book) {
        const price = Math.max(0, Number(book.price) || 0);
        const disc = getBookDiscount(book);
        return Math.round(price * disc / 100);
    }

    function formatDiscLabel(disc) {
        if (disc >= 100) return '';
        return `${Number((disc / 10).toFixed(2))}折`;
    }

    function isFrontendVisible(book) {
        const name = book.name || '';
        const cat = book.category || '';
        if (cat === '習寫簿') return false;
        if (name.includes('甲本') || name.includes('乙本') || name.includes('習寫簿')) return false;
        if (name.endsWith('甲') || name.endsWith('乙')) return false;
        return true;
    }

    function getPubGroup(pub) {
        return MAJOR_PUBS.includes(pub) ? 'major' : 'other';
    }

    function matchesCategoryFilter(book, filter) {
        if (filter === '全部') return true;
        const cat = book.category || '';
        if (filter === '簿本') return ['練習簿', '重點複習', '作業簿', '隨堂演練', '課堂練習'].includes(cat);
        if (filter === '評量') return ['評量', '資優評量', '自修評量'].includes(cat);
        return cat === filter;
    }

    // ==========================================
    // 載入書目與頁籤渲染
    // ==========================================
    function getScopedCatalog() {
        if (!currentSemester || currentSemester === '全部') return catalog;
        return catalog.filter(b => (b.semester || '') === currentSemester);
    }

    function normalizeGradeParam(raw) {
        const s = String(raw || '').trim();
        if (!s) return '';
        const numMap = { '1':'一年級', '2':'二年級', '3':'三年級', '4':'四年級', '5':'五年級', '6':'六年級',
                         '一':'一年級', '二':'二年級', '三':'三年級', '四':'四年級', '五':'五年級', '六':'六年級' };
        if (numMap[s]) return numMap[s];
        if (GRADE_ORDER.includes(s)) return s;
        return '';
    }

    function applyUrlFilters() {
        const params = new URLSearchParams(location.search);
        const sem = (params.get('sem') || params.get('semester') || '').trim();
        if (sem && (sem === '全部' || availableSemesters.includes(sem))) {
            currentSemester = sem;
        }

        const scoped = getScopedCatalog();
        const allPubs = [...new Set(scoped.map(b => b.publisher).filter(Boolean))];

        const grp = (params.get('group') || '').trim().toLowerCase();
        if (grp === 'major' || grp === 'other') currentPubGroup = grp;

        const pub = (params.get('pub') || params.get('publisher') || '').trim();
        if (pub && allPubs.includes(pub)) {
            currentPublisher = pub;
            currentPubGroup = getPubGroup(pub);
        }

        const grade = normalizeGradeParam(params.get('grade'));
        if (grade) currentGrade = grade;

        const ver = (params.get('ver') || params.get('version') || '').trim();
        if (ver) currentVersion = ver;

        const cat = (params.get('cat') || params.get('category') || '').trim();
        if (cat && CAT_FILTERS.includes(cat)) currentCategory = cat;

        const target = (params.get('target') || '').trim();
        if (['學用', '教用', '全部'].includes(target)) {
            currentTarget = target;
            document.querySelectorAll('#target-seg button').forEach(btn => {
                btn.classList.toggle('active', btn.textContent.trim() === target);
            });
        }

        const q = (params.get('q') || params.get('search') || '').trim();
        if (q) {
            searchKeyword = q.toLowerCase();
            const inp = document.getElementById('book-search-input');
            if (inp) inp.value = q;
            document.getElementById('search-clear-btn')?.classList.add('show');
        }
    }

    function setSemester(sem) {
        currentSemester = sem || '全部';
        currentVersion = '全部';
        currentCategory = '全部';
        renderTabs();
        renderBookList();
    }

    function copyCurrentFilterLink() {
        const url = new URL(location.href);
        url.search = '';
        if (currentSemester && currentSemester !== '全部') url.searchParams.set('sem', currentSemester);
        if (searchKeyword) {
            const rawQ = (document.getElementById('book-search-input')?.value || '').trim();
            if (rawQ) url.searchParams.set('q', rawQ);
        } else {
            if (currentPublisher) url.searchParams.set('pub', currentPublisher);
            if (currentGrade) url.searchParams.set('grade', currentGrade);
            if (currentVersion && currentVersion !== '全部') url.searchParams.set('ver', currentVersion);
            if (currentCategory && currentCategory !== '全部') url.searchParams.set('cat', currentCategory);
        }
        if (currentTarget && currentTarget !== '學用') url.searchParams.set('target', currentTarget);

        const shareUrl = url.toString();
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(shareUrl)
                .then(() => showToast('🔗 已複製專屬分類連結，可直接貼到 LINE 分享！'))
                .catch(() => fallbackCopy(shareUrl));
        } else {
            fallbackCopy(shareUrl);
        }
    }

    function renderSemesterBar() {
        const bar = document.getElementById('semester-bar');
        if (!bar) return;
        if (availableSemesters.length > 1) {
            const opts = availableSemesters.map(s =>
                `<option value="${escapeHtml(s)}" ${s === currentSemester ? 'selected' : ''}>${escapeHtml(s)}</option>`
            ).join('') + `<option value="全部" ${currentSemester === '全部' ? 'selected' : ''}>全部學期</option>`;
            bar.innerHTML = `<span>📅 學期：</span><select onchange="setSemester(this.value)" style="padding:3px 8px; border:1px solid var(--border); border-radius:6px; font-size:12.5px; font-weight:700; color:var(--navy); background:#f8fafc;">${opts}</select>`;
        } else if (availableSemesters.length === 1) {
            bar.innerHTML = `<span style="background:#eff6ff; color:var(--navy); border:1px solid #bfdbfe; padding:2px 8px; border-radius:12px;">📅 現行學期：${escapeHtml(availableSemesters[0])}</span>`;
        } else {
            bar.innerHTML = '';
        }
    }

    async function loadCatalog() {
        showLoading('正在載入最新書單與價格...');
        try {
            const res = await fetch(`${API_URL}?action=getCatalog`);
            const json = await res.json();
            if (!json.success) throw new Error(json.error || '載入失敗');

            catalog = json.data.filter(isFrontendVisible);
            skuMap = {};
            const normSem = s => {
                const v = String(s || '').trim();
                if (!v || ['2026下', '2026(下)', '2026-2', '115下', '115(下)', '115-2'].includes(v)) return '115(二)';
                return v;
            };
            catalog.forEach(b => {
                b.semester = normSem(b.semester);
                b.discount = getBookDiscount(b);
                b.salePrice = getUnitSalePrice(b);
                skuMap[b.sku] = b;
            });

            // 整理可用學期清單（依字串降冪排列，預設選取最新學期）
            availableSemesters = [...new Set(catalog.map(b => String(b.semester || '').trim()).filter(Boolean))]
                .sort((a, b) => b.localeCompare(a, 'zh-Hant'));
            currentSemester = availableSemesters.length ? availableSemesters[0] : '全部';

            loadCartFromStorage();
            loadCustInfoFromStorage();

            const scoped = getScopedCatalog();
            const majorAvailable = MAJOR_PUBS.filter(p => scoped.some(b => b.publisher === p));
            currentPubGroup = majorAvailable.length ? 'major' : 'other';
            currentPublisher = majorAvailable[0] || (scoped[0] ? scoped[0].publisher : '');

            applyUrlFilters();
            renderSemesterBar();
            renderTabs();
            renderBookList();
            updateTotals();
        } catch (err) {
            alert('書單載入失敗，請稍後再試：' + err.message);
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
        renderSemesterBar();
        const counts = getCartCounts();
        const scoped = getScopedCatalog();
        const allPubs = [...new Set(scoped.map(b => b.publisher).filter(Boolean))];
        const majorPubs = MAJOR_PUBS.filter(p => allPubs.includes(p));
        const otherPubs = allPubs.filter(p => !MAJOR_PUBS.includes(p));

        // 1. 兩大分類按鈕（徽章明確標示「X本」）
        document.getElementById('pub-group-bar').innerHTML = `
            <button class="pub-group-btn ${currentPubGroup === 'major' ? 'active' : ''}" onclick="setPubGroup('major')">
                🏫 原廠教材 ${counts.byGroup.major > 0 ? `<span class="tab-count-badge" title="已選 ${counts.byGroup.major} 本">${counts.byGroup.major}本</span>` : ''}
            </button>
            <button class="pub-group-btn ${currentPubGroup === 'other' ? 'active' : ''}" onclick="setPubGroup('other')">
                📚 綜合副牌 ${counts.byGroup.other > 0 ? `<span class="tab-count-badge" title="已選 ${counts.byGroup.other} 本">${counts.byGroup.other}本</span>` : ''}
            </button>
        `;

        // 2. 該分類下的出版社
        const activePubList = currentPubGroup === 'major' ? majorPubs : otherPubs;
        if (activePubList.length && !activePubList.includes(currentPublisher)) {
            currentPublisher = activePubList[0];
        }
        document.getElementById('publisher-tabs').innerHTML = activePubList.map(p => {
            const c = counts.byPub[p] || 0;
            return `<button class="tab-btn ${p === currentPublisher ? 'active' : ''}" onclick="setPublisher('${escapeHtml(p)}')">
                ${escapeHtml(p)} ${c > 0 ? `<span class="tab-count-badge" title="已選 ${c} 本">${c}本</span>` : ''}
            </button>`;
        }).join('');

        // 3. 年級
        document.getElementById('grade-tabs').innerHTML = GRADE_ORDER.map(g => {
            const c = counts.byGrade[g] || 0;
            return `<button class="tab-btn ${g === currentGrade ? 'active' : ''}" onclick="setGrade('${escapeHtml(g)}')">
                ${escapeHtml(g)} ${c > 0 ? `<span class="tab-count-badge" title="${escapeHtml(currentPublisher)} ${escapeHtml(g)} 已選 ${c} 本">${c}本</span>` : ''}
            </button>`;
        }).join('');

        // 4. 適用版本（當該出版社該年級有多個版本時顯示）
        const scopeBase = scoped.filter(b => b.publisher === currentPublisher && b.grade === currentGrade);
        const versions = [...new Set(scopeBase.map(b => b.version).filter(Boolean))];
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

        // 5. 商品類別篩選（僅顯示目前分類下有書的類別，避免點進誤導性 0 項）
        let catScope = scopeBase;
        if (currentVersion !== '全部') catScope = catScope.filter(b => b.version === currentVersion);
        if (currentTarget !== '全部') catScope = catScope.filter(b => (b.target || '學用') === currentTarget);
        const availCats = CAT_FILTERS.filter(c => c === '全部' || catScope.some(b => matchesCategoryFilter(b, c)));
        if (!availCats.includes(currentCategory)) currentCategory = '全部';
        document.getElementById('category-tabs').innerHTML = availCats.map(c =>
            `<button class="tab-btn ${c === currentCategory ? 'active' : ''}" onclick="setCategory('${escapeHtml(c)}')">${escapeHtml(c)}</button>`
        ).join('');
    }

    function scrollToBookList() {
        const anchor = document.getElementById('tabs-anchor');
        if (!anchor) return;
        const rect = anchor.getBoundingClientRect();
        if (rect.top < 0) {
            anchor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }

    function resetSearchSilent() {
        searchKeyword = '';
        const inp = document.getElementById('book-search-input');
        if (inp) inp.value = '';
        document.getElementById('search-clear-btn')?.classList.remove('show');
    }
    function setPubGroup(grp) {
        currentPubGroup = grp;
        currentVersion = '全部';
        currentCategory = '全部';
        resetSearchSilent();
        renderTabs();
        renderBookList();
        scrollToBookList();
    }
    function setPublisher(p) {
        currentPublisher = p;
        currentVersion = '全部';
        currentCategory = '全部';
        resetSearchSilent();
        renderTabs();
        renderBookList();
        scrollToBookList();
    }
    function setGrade(g) {
        currentGrade = g;
        currentVersion = '全部';
        currentCategory = '全部';
        resetSearchSilent();
        renderTabs();
        renderBookList();
        scrollToBookList();
    }
    function setVersion(v) {
        currentVersion = v;
        currentCategory = '全部';
        renderTabs();
        renderBookList();
    }
    function setCategory(c) {
        currentCategory = c;
        renderTabs();
        renderBookList();
    }
    function setTargetFilter(t) {
        currentTarget = t;
        document.querySelectorAll('#target-seg button').forEach(btn => {
            btn.classList.toggle('active', btn.innerText === t);
        });
        renderTabs();
        renderBookList();
    }

    // 智慧模糊搜尋：支援中阿數字互通、年級學期拆解（例：「三下國語」➔ 三年級 + 下 + 國語）、空白分詞與跳字比對
    const ZH_TO_NUM = { '一':'1', '二':'2', '三':'3', '四':'4', '五':'5', '六':'6' };
    const NUM_TO_GRADE = { '1':'一年級', '2':'二年級', '3':'三年級', '4':'四年級', '5':'五年級', '6':'六年級' };

    function isSubsequence(needle, haystack) {
        let i = 0;
        for (let j = 0; j < haystack.length && i < needle.length; j++) {
            if (haystack[j] === needle[i]) i++;
        }
        return i === needle.length;
    }

    function expandSearchTokens(rawKw) {
        let s = String(rawKw || '').trim().toLowerCase();
        if (!s) return [];
        // 將「三下國語」「3下國語」「三年級國語」等拆解出獨立條件詞
        const extracted = [];
        s = s.replace(/([一二三四五六1-6])(年級)?([上下])?/g, (m, gCh, yr, sem) => {
            const num = ZH_TO_NUM[gCh] || gCh;
            if (NUM_TO_GRADE[num]) extracted.push(NUM_TO_GRADE[num]);
            if (sem) extracted.push(sem);
            return ' ';
        });
        const rest = s.split(/\s+/).filter(Boolean);
        return [...extracted, ...rest];
    }

    function matchesSearchKeyword(book, rawKw) {
        const tokens = expandSearchTokens(rawKw);
        if (!tokens.length) return true;
        const fullText = `${book.publisher} ${book.grade} ${book.subject} ${book.name} ${book.category} ${book.version}`.toLowerCase();
        const compactText = fullText.replace(/\s+/g, '');
        return tokens.every(tok => {
            if (fullText.includes(tok)) return true;
            return tok.length >= 2 && isSubsequence(tok, compactText);
        });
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
        const scoped = getScopedCatalog();
        const isGlobalSearch = searchKeyword.length > 0;
        let list = isGlobalSearch
            ? scoped.filter(b => matchesSearchKeyword(b, searchKeyword))
            : scoped.filter(b => b.grade === currentGrade && b.publisher === currentPublisher);

        if (!isGlobalSearch) {
            if (currentVersion !== '全部') list = list.filter(b => b.version === currentVersion);
            if (currentCategory !== '全部') list = list.filter(b => matchesCategoryFilter(b, currentCategory));
        }
        if (currentTarget !== '全部') {
            list = list.filter(b => (b.target || '學用') === currentTarget);
        }

        let html = '';
        if (isGlobalSearch) {
            html += `<div class="search-result-banner">
                <span>🔍 <strong>全書單搜尋「${escapeHtml(document.getElementById('book-search-input').value.trim())}」</strong>（跨年級、跨出版社）：共找到 <strong>${list.length}</strong> 項</span>
                <button type="button" class="link-btn" onclick="clearSearch()">清除搜尋，返回分類瀏覽</button>
            </div>`;
        }

        if (!list.length) {
            container.innerHTML = html + `<div style="text-align:center; padding:32px 16px; color:#64748b;">
                查無符合條件的書目${currentTarget === '教用' ? '<br><small>（部分出版社僅提供學用版本，可切換為「學用」或「全部」）</small>' : ''}
            </div>`;
            return;
        }

        const subjects = [...new Set(list.map(b => b.subject))].sort((a, b) => {
            const ia = SUBJECT_ORDER.indexOf(a), ib = SUBJECT_ORDER.indexOf(b);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        });

        subjects.forEach(subj => {
            const subjBooks = list.filter(b => b.subject === subj);
            html += `<div class="subject-group">
                <div class="subject-title"><span>${escapeHtml(subj)}</span><small style="font-weight:600; color:#64748b;">${subjBooks.length} 項</small></div>
                <div class="book-grid">`;
            subjBooks.forEach(b => {
                const qty = cart[b.sku] || 0;
                const safeSku = escapeHtml(b.sku);
                const targetBadge = b.target === '教用'
                    ? `<span class="badge badge-teach">教用</span>`
                    : (b.target === '學用' ? `<span class="badge badge-student">學用</span>` : '');
                const pubGradeBadge = isGlobalSearch
                    ? `<span class="badge badge-pub-grade">${escapeHtml(b.publisher)}・${escapeHtml(b.grade)}</span>`
                    : '';

                let priceHtml = '';
                if (b.price > 0) {
                    if (b.discount < 100) {
                        priceHtml = `<span class="badge badge-disc">${escapeHtml(formatDiscLabel(b.discount))}</span> <span class="price-orig">$${b.price}</span> <span class="price-sale">$${b.salePrice}</span>`;
                    } else {
                        priceHtml = `<span class="badge badge-fixed">專案特價</span> <span class="price-plain">$${b.salePrice}</span>`;
                    }
                } else {
                    priceHtml = `<span style="color:#94a3b8;">價格另計</span>`;
                }

                const subHtml = (qty > 0 && b.price > 0)
                    ? `<span class="subtotal-chip" data-sub-sku="${safeSku}">小計 $${(b.salePrice * qty).toLocaleString()}</span>`
                    : `<span class="subtotal-chip hidden" data-sub-sku="${safeSku}"></span>`;

                html += `
                <div class="book-item ${qty > 0 ? 'selected-row' : ''}" data-row-sku="${safeSku}">
                    <div class="book-info">
                        <div class="book-name">
                            ${pubGradeBadge}
                            <span>${escapeHtml(b.name)}</span>
                            <span class="badge badge-cat">${escapeHtml(b.category)}</span>
                            ${targetBadge}
                            ${b.nonReturnable ? '<span class="badge" style="background:#fef2f2; color:#b91c1c; border:1px solid #fecaca;">不可退貨</span>' : ''}
                        </div>
                        <div class="book-meta">
                            ${b.version ? `<span>${escapeHtml(b.version)}</span>` : ''}
                            ${priceHtml}
                            ${subHtml}
                        </div>
                    </div>
                    <div class="qty-controls">
                        <button type="button" class="qty-btn" data-dec-sku="${safeSku}" onclick="changeQty('${safeSku}', -1)" ${qty <= 0 ? 'disabled' : ''}>−</button>
                        <input type="number" inputmode="numeric" step="1" min="0" max="999" class="qty-input" data-input-sku="${safeSku}" value="${qty}" onchange="setQty('${safeSku}', this.value)">
                        <button type="button" class="qty-btn" onclick="changeQty('${safeSku}', 1)">＋</button>
                    </div>
                </div>`;
            });
            html += `</div></div>`;
        });
        container.innerHTML = html;
    }

    // 局部更新單一書目列，避免整頁重繪造成手機畫面跳動
    function syncBookRowUI(sku) {
        const qty = cart[sku] || 0;
        const b = skuMap[sku];
        const row = document.querySelector(`[data-row-sku="${CSS.escape(sku)}"]`);
        if (row) row.classList.toggle('selected-row', qty > 0);
        const inp = document.querySelector(`[data-input-sku="${CSS.escape(sku)}"]`);
        if (inp) inp.value = qty;
        const decBtn = document.querySelector(`[data-dec-sku="${CSS.escape(sku)}"]`);
        if (decBtn) decBtn.disabled = (qty <= 0);
        const sub = document.querySelector(`[data-sub-sku="${CSS.escape(sku)}"]`);
        if (sub && b) {
            if (qty > 0 && b.price > 0) {
                sub.innerText = `小計 $${(b.salePrice * qty).toLocaleString()}`;
                sub.classList.remove('hidden');
            } else {
                sub.classList.add('hidden');
            }
        }
    }

    function changeQty(sku, delta) {
        const next = Math.min(999, Math.max(0, (cart[sku] || 0) + delta));
        if (next === 0) delete cart[sku]; else cart[sku] = next;
        saveCartToStorage();
        syncBookRowUI(sku);
        renderTabs();
        updateTotals();
    }

    function setQty(sku, val) {
        const rawStr = String(val ?? '').trim();
        const rawFloat = Number(rawStr);
        let num = 0;
        if (rawStr === '' || isNaN(rawFloat)) {
            if (rawStr !== '') showToast('⚠️ 請輸入有效正整數，已自動歸零', true);
            num = 0;
        } else if (rawFloat < 0) {
            showToast('⚠️ 數量不可為負數，已自動歸零', true);
            num = 0;
        } else if (!Number.isInteger(rawFloat)) {
            num = Math.floor(rawFloat);
            showToast(`⚠️ 數量須為整數，已自動調整為 ${num} 本`, true);
        } else {
            num = rawFloat;
        }
        if (num > 999) {
            alert('單品項單次訂購數量上限為 999 本，若需更多請分單或來電 04-8392577 洽詢。');
            num = 999;
        }
        if (num === 0) delete cart[sku]; else cart[sku] = num;
        saveCartToStorage();
        syncBookRowUI(sku);
        renderTabs();
        updateTotals();
    }

    function clearCart() {
        if (Object.keys(cart).length && !confirm('確定要清空目前已挑選的書籍嗎？')) return;
        cart = {};
        saveCartToStorage();
        renderTabs();
        renderBookList();
        updateTotals();
    }

    function calculateCartTotals() {
        let totalQty = 0, origTotal = 0, finalTotal = 0;
        const itemList = [];
        for (const sku in cart) {
            const qty = cart[sku];
            if (qty <= 0) continue;
            const b = skuMap[sku];
            if (!b) continue;
            const origSub = b.price * qty;
            const finalSub = b.salePrice * qty;
            totalQty += qty;
            origTotal += origSub;
            finalTotal += finalSub;
            itemList.push({ ...b, qty, origSub, finalSub });
        }
        return { totalQty, origTotal, finalTotal, savedTotal: origTotal - finalTotal, itemList };
    }

    function updateTotals() {
        const t = calculateCartTotals();
        document.getElementById('total-qty').innerText = t.totalQty;
        document.getElementById('total-final').innerText = fmtMoney(t.finalTotal);
        const subEl = document.getElementById('total-sub-line');
        if (t.totalQty === 0) {
            subEl.innerText = '尚未挑選書籍';
        } else if (!isCustFormValid()) {
            const miss = getMissingCustFields();
            subEl.innerHTML = `<span style="color:#b45309; font-weight:700; cursor:pointer; text-decoration:underline;" onclick="toggleCustCard(true); document.getElementById('cust-card').scrollIntoView({behavior:'smooth', block:'center'});">⚠️ 尚缺：${escapeHtml(miss.join('、'))}</span>`;
        } else if (t.savedTotal > 0) {
            subEl.innerHTML = `原價 ${fmtMoney(t.origTotal)}・省 <strong style="color:#15803d;">${fmtMoney(t.savedTotal)}</strong>`;
        } else {
            subEl.innerText = `共 ${t.itemList.length} 項書籍`;
        }
        renderPcSidebarCart(t);
        updateSubmitButtonsState();
    }

    function renderPcSidebarCart(t) {
        const body = document.getElementById('pc-cart-body');
        const sum = document.getElementById('pc-cart-summary');
        if (!body || !sum) return;
        if (!t.itemList.length) {
            body.innerHTML = '<div style="text-align:center; padding:18px 8px; color:#94a3b8; font-size:13px;">尚未挑選書籍，請從左側選書</div>';
            sum.innerHTML = '';
            return;
        }
        body.innerHTML = t.itemList.map(b => {
            const safeSku = escapeHtml(b.sku);
            return `<div class="sc-row">
                <div style="min-width:0; flex:1;">
                    <div class="sc-name">${escapeHtml(b.name)}</div>
                    <div class="sc-meta">${escapeHtml(b.publisher)} ${escapeHtml(b.grade)}・$${b.salePrice} × ${b.qty} = <strong style="color:#dc2626;">$${b.finalSub.toLocaleString()}</strong></div>
                </div>
                <div style="display:flex; align-items:center; gap:4px; flex-shrink:0;">
                    <button type="button" class="sc-qty-btn" onclick="changeQty('${safeSku}', -1)">−</button>
                    <strong style="min-width:20px; text-align:center;">${b.qty}</strong>
                    <button type="button" class="sc-qty-btn" onclick="changeQty('${safeSku}', 1)">＋</button>
                </div>
            </div>`;
        }).join('');

        sum.innerHTML = `
            <div style="display:flex; justify-content:space-between;"><span>總本數：</span><strong>${t.totalQty} 本（${t.itemList.length} 項）</strong></div>
            ${t.savedTotal > 0 ? `<div style="display:flex; justify-content:space-between; color:#15803d;"><span>專案折扣省下：</span><strong>-${fmtMoney(t.savedTotal)}</strong></div>` : ''}
            <div style="display:flex; justify-content:space-between; font-size:16px; margin-top:2px;">
                <strong>應付總額：</strong><strong style="color:#dc2626; font-size:18px;">${fmtMoney(t.finalTotal)}</strong>
            </div>
        `;
    }

    function openCartModal() {
        const body = document.getElementById('cart-modal-body');
        const t = calculateCartTotals();
        if (!t.itemList.length) {
            body.innerHTML = '<div style="text-align:center; padding:25px; color:#64748b;">您尚未挑選任何書籍</div>';
        } else {
            // 手機卡片式
            const cardsHtml = `<div class="mobile-detail-cards">` + t.itemList.map(b => {
                const safeSku = escapeHtml(b.sku);
                const hasDisc = b.discount < 100;
                return `<div class="m-card">
                    <div class="m-card-top">
                        <div>
                            <div class="m-card-title">${escapeHtml(b.name)}</div>
                            <div class="m-card-sub">${escapeHtml(b.publisher)}・${escapeHtml(b.grade)} ${escapeHtml(b.subject)} ${hasDisc ? `(${escapeHtml(formatDiscLabel(b.discount))})` : ''}</div>
                        </div>
                        <div style="font-weight:800; color:#dc2626; white-space:nowrap;">$${b.finalSub.toLocaleString()}</div>
                    </div>
                    <div class="m-card-bottom">
                        <span>單價 $${b.salePrice}</span>
                        <div style="display:flex; align-items:center; gap:6px;">
                            <button type="button" class="qty-btn" style="width:32px;height:32px;font-size:16px;" onclick="changeQty('${safeSku}', -1); openCartModal();">−</button>
                            <strong style="min-width:22px; text-align:center;">${b.qty}</strong>
                            <button type="button" class="qty-btn" style="width:32px;height:32px;font-size:16px;" onclick="changeQty('${safeSku}', 1); openCartModal();">＋</button>
                        </div>
                    </div>
                </div>`;
            }).join('') + `</div>`;

            // 平板／筆電表格式
            let tableHtml = `<div class="desktop-table-wrap"><table class="cart-table">
                <thead>
                    <tr>
                        <th>出版社 / 年級</th><th>書名</th><th class="num">定價</th>
                        <th style="text-align:center;">折數</th><th class="num">單價</th>
                        <th style="text-align:center;">數量</th><th class="num">小計</th>
                    </tr>
                </thead><tbody>`;
            t.itemList.forEach(b => {
                const hasDisc = b.discount < 100;
                const safeSku = escapeHtml(b.sku);
                tableHtml += `<tr>
                    <td>${escapeHtml(b.publisher)}<br><small style="color:#64748b;">${escapeHtml(b.grade)} ${escapeHtml(b.subject)}</small></td>
                    <td><strong>${escapeHtml(b.name)}</strong></td>
                    <td class="num">${b.price > 0 && hasDisc ? '$' + b.price : '-'}</td>
                    <td style="text-align:center;">${hasDisc ? escapeHtml(formatDiscLabel(b.discount)) : '-'}</td>
                    <td class="num" style="color:#dc2626; font-weight:700;">${b.price > 0 ? '$' + b.salePrice : '另計'}</td>
                    <td style="text-align:center; white-space:nowrap;">
                        <button class="qty-btn" style="display:inline-flex;width:26px;height:26px;font-size:14px;" onclick="changeQty('${safeSku}', -1); openCartModal();">−</button>
                        <strong style="margin:0 5px;">${b.qty}</strong>
                        <button class="qty-btn" style="display:inline-flex;width:26px;height:26px;font-size:14px;" onclick="changeQty('${safeSku}', 1); openCartModal();">＋</button>
                    </td>
                    <td class="num" style="font-weight:700;">${b.price > 0 ? '$' + b.finalSub.toLocaleString() : '-'}</td>
                </tr>`;
            });
            tableHtml += `</tbody></table></div>`;

            const summaryHtml = `<div style="margin-top:12px; padding:10px 12px; background:#f8fafc; border-radius:8px; text-align:right; font-size:14px; line-height:1.8;">
                合計本數：<strong>${t.totalQty}</strong> 本
                ${t.savedTotal > 0 ? `｜ 原價：<strong>${fmtMoney(t.origTotal)}</strong> ｜ 省下：<span style="color:#15803d; font-weight:700;">-${fmtMoney(t.savedTotal)}</span>` : ''}<br>
                優惠應付總金額：<span style="color:#dc2626; font-size:18px; font-weight:800;">${fmtMoney(t.finalTotal)}</span>
            </div>`;
            body.innerHTML = cardsHtml + tableHtml + summaryHtml;
        }
        document.getElementById('cart-modal').classList.add('show');
    }

    // ==========================================
    // 原生列印留底單
    // ==========================================
    function printDraftReceipt() {
        const t = calculateCartTotals();
        if (!t.itemList.length) {
            alert('您尚未挑選任何書籍，請先選書後再列印留底單喔！');
            return;
        }
        const company = document.getElementById('cust-company').value.trim() || '（尚未填寫客戶名稱）';
        const contact = document.getElementById('cust-contact').value.trim() || '（尚未填寫聯絡人）';
        const phone = document.getElementById('cust-phone').value.trim() || '（尚未填寫電話）';
        const email = document.getElementById('cust-email').value.trim() || '（尚未填寫 Email）';
        const note = document.getElementById('buyer-note').value.trim();
        const nowStr = new Date().toLocaleString('zh-TW', { hour12: false });

        renderAndPrintCustomerReceipt({
            orderId: '草稿預覽單（尚未正式送出）',
            isOfficial: false,
            statusLabel: '草稿預覽',
            dateTime: nowStr,
            company, contact, phone, email, note,
            totals: t
        });
    }

    function renderAndPrintCustomerReceipt(receipt) {
        const { orderId, isOfficial, statusLabel, dateTime, company, contact, phone, email, note, totals } = receipt;
        const rowsHtml = totals.itemList.map((it, idx) => {
            const hasDisc = Number(it.discount) < 100;
            return `
            <tr>
                <td style="text-align:center;">${idx + 1}</td>
                <td style="text-align:center;">${escapeHtml(it.publisher)}</td>
                <td style="text-align:center; white-space:nowrap; font-size:11.5px;">${escapeHtml(it.grade)} ${escapeHtml(it.subject)}</td>
                <td><strong>${escapeHtml(it.name)}</strong> <span style="font-size:11px; color:#475569;">(${escapeHtml(it.version || '')} / ${escapeHtml(it.target || '學用')})</span></td>
                <td class="num">${it.price > 0 && hasDisc ? '$' + it.price : '-'}</td>
                <td style="text-align:center;">${hasDisc ? escapeHtml(formatDiscLabel(Number(it.discount))) : '-'}</td>
                <td class="num">${it.price > 0 ? '$' + it.salePrice : '另計'}</td>
                <td style="text-align:center; font-weight:700;">${it.qty}</td>
                <td class="num" style="font-weight:700;">${it.price > 0 ? '$' + it.finalSub.toLocaleString() : '-'}</td>
            </tr>`;
        }).join('');

        document.getElementById('print-area').innerHTML = `
            <div class="receipt-header">
                <div>
                    <h1 class="receipt-title">鍠嘉文化教育用品社（有誠意書坊）</h1>
                    <p class="receipt-sub">國小參考書・評量・測驗卷 線上訂購留底單</p>
                </div>
                <div style="text-align:right; font-size:12px;">
                    <span style="display:inline-block; padding:3px 9px; border:1px solid #1e3a5f; border-radius:4px; font-weight:700; color:#1e3a5f;">
                        ${isOfficial ? `正式訂購留底聯（${escapeHtml(statusLabel || '已送出')}）` : '訂購明細預覽聯'}
                    </span>
                </div>
            </div>

            <div class="receipt-meta-grid">
                <div><strong>訂單編號：</strong><span style="font-family:Consolas,monospace;">${escapeHtml(orderId)}</span></div>
                <div><strong>訂購 / 列印時間：</strong>${escapeHtml(dateTime)}</div>
                <div><strong>客戶名稱：</strong>${escapeHtml(company)}</div>
                <div><strong>聯絡人：</strong>${escapeHtml(contact)}</div>
                <div><strong>連絡電話：</strong>${escapeHtml(phone)}</div>
                <div><strong>Email：</strong>${escapeHtml(email)}</div>
                ${note ? `<div style="grid-column: 1 / -1;"><strong>訂單備註：</strong>${escapeHtml(note)}</div>` : ''}
            </div>

            <table class="receipt-table">
                <thead>
                    <tr>
                        <th style="width:32px;">項次</th><th style="width:48px;">出版社</th>
                        <th style="width:108px; white-space:nowrap;">年級/科目</th><th>書名與版本</th>
                        <th style="width:50px;">定價</th><th style="width:46px;">折數</th>
                        <th style="width:54px;">單價</th><th style="width:40px;">數量</th><th style="width:60px;">小計</th>
                    </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
            </table>

            <div class="receipt-summary">
                <div style="font-size:12px; color:#475569; line-height:1.7; flex:1;">
                    <strong>【訂購須知與留底說明】</strong><br>
                    1. 本單為客戶訂購留底憑證，請妥善保存以利核對書目與金額。<br>
                    2. 實際出貨品項與金額以本公司專人核對確認後為準。<br>
                    3. 您可隨時至線上訂購系統輸入 Email <strong>${escapeHtml(email)}</strong> 與連絡電話查詢進度與補印帳單。
                </div>
                <div class="receipt-totals-box">
                    <div style="display:flex; justify-content:space-between;"><span>訂購總本數：</span><strong>${totals.totalQty} 本</strong></div>
                    ${totals.savedTotal > 0 ? `
                    <div style="display:flex; justify-content:space-between;"><span>原價總計：</span><span>${fmtMoney(totals.origTotal)}</span></div>
                    <div style="display:flex; justify-content:space-between; color:#15803d;"><span>專案折扣省下：</span><span>-${fmtMoney(totals.savedTotal)}</span></div>
                    ` : ''}
                    <div style="display:flex; justify-content:space-between; border-top:1px solid #cbd5e1; margin-top:4px; padding-top:4px; font-size:16px; color:#dc2626;">
                        <strong>應付總金額：</strong><strong>${fmtMoney(totals.finalTotal)}</strong>
                    </div>
                </div>
            </div>

            <div class="receipt-footer">
                <div>鍠嘉文化教育用品社（有誠意書坊）｜彰化縣員林市員大路一段250巷15號</div>
                <div>電話：04-8392577 ｜ Email：kingwolfe01@gmail.com</div>
            </div>
        `;

        const origTitle = document.title;
        let restored = false;
        const restorePrintState = () => {
            if (restored) return;
            restored = true;
            document.title = origTitle;
            document.getElementById('print-area').innerHTML = '';
        };
        window.addEventListener('afterprint', restorePrintState, { once: true });
        document.title = `訂購留底單_${company}_${isOfficial ? orderId : '預覽'}`;
        setTimeout(() => {
            window.print();
            setTimeout(restorePrintState, 1500);
        }, 60);
    }

    // ==========================================
    // 送出線上訂單 ＋ 複製 LINE 摘要
    // ==========================================
    function copyOrderSummaryToLine(receipt) {
        const lines = [
            `📦 鍠嘉文化（有誠意書坊）線上訂購回報`,
            `訂單編號：${receipt.orderId}`,
            `客戶名稱：${receipt.company}`,
            `聯絡人：${receipt.contact}（${receipt.phone}）`,
            `訂購總數：${receipt.totals.totalQty} 本`,
            `應付總額：${fmtMoney(receipt.totals.finalTotal)}`,
            `--- 書目明細 ---`,
            ...receipt.totals.itemList.map(it => `・${it.publisher} ${it.grade} ${it.name} × ${it.qty}`)
        ];
        const text = lines.join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => {
                alert('✅ 已複製訂單摘要，可直接貼到 LINE 傳給書坊！');
            }).catch(() => fallbackCopy(text));
        } else {
            fallbackCopy(text);
        }
    }

    function fallbackCopy(text) {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try {
            document.execCommand('copy');
            alert('✅ 已複製訂單摘要，可直接貼到 LINE 傳給書坊！');
        } catch (e) {
            alert('請手動複製訂單編號回報。');
        }
        document.body.removeChild(ta);
    }

    async function submitOnlineOrder() {
        if (isSubmittingOrder) return;

        const company = document.getElementById('cust-company').value.trim();
        const contact = document.getElementById('cust-contact').value.trim();
        const phone = document.getElementById('cust-phone').value.trim();
        const email = document.getElementById('cust-email').value.trim();
        const note = document.getElementById('buyer-note').value.trim();
        const t = calculateCartTotals();

        if (!t.itemList.length) {
            alert('您還沒有挑選任何書籍喔！');
            return;
        }
        const v1 = validateCustField('cust-company', true);
        const v2 = validateCustField('cust-contact', true);
        const v3 = validateCustField('cust-phone', true);
        const v4 = validateCustField('cust-email', true);
        if (!v1 || !v2 || !v3 || !v4) {
            toggleCustCard(true);
            showToast('⚠️ 請補齊標紅的必填客戶聯絡資料', true);
            document.getElementById('cust-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
        }

        if (!confirm(`確認送出訂購單？\n客戶名稱：${company}\n聯絡人：${contact}（${phone}）\nEmail：${email}\n總本數：${t.totalQty} 本\n應付總金額：${fmtMoney(t.finalTotal)}`)) return;

        const itemsPayload = t.itemList.map(it => ({ sku: it.sku, qty: it.qty }));
        const requestId = genRequestId();
        isSubmittingOrder = true;
        ['order-submit-btn', 'pc-submit-btn'].forEach(id => {
            const btn = document.getElementById(id);
            if (btn) { btn.disabled = true; btn.innerText = '傳送中...'; }
        });

        showLoading('正在安全傳送您的訂單，請勿關閉視窗...');
        try {
            const res = await fetch(API_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({
                    action: 'submitOnlineOrder',
                    requestId,
                    customerName: company,
                    contactPerson: contact,
                    phone,
                    email,
                    note,
                    items: itemsPayload
                })
            });
            const json = await res.json();
            if (!json.success) throw new Error(json.error || '送出失敗');

            lastSubmittedReceipt = {
                orderId: json.orderId,
                isOfficial: true,
                statusLabel: '待處理',
                dateTime: json.dateTime,
                company, contact, phone, email, note,
                totals: t
            };

            const orderedSummary = t.itemList.map(it =>
                `<li>${escapeHtml(it.publisher)} ${escapeHtml(it.grade)} ${escapeHtml(it.name)} × <strong>${it.qty}</strong>（$${it.salePrice}，小計 $${it.finalSub.toLocaleString()}）</li>`
            ).join('');

            document.getElementById('success-modal-body').innerHTML = `
                <div class="success-box">
                    <div style="font-size:40px; margin-bottom:4px;">🎉</div>
                    <h3 style="margin:0 0 6px 0; color:#15803d;">感謝您的訂購！</h3>
                    <p style="margin:0; font-size:13.5px; color:#475569;">您的訂單已傳送至鍠嘉文化（有誠意書坊），我們將盡快為您核對備書。</p>
                    <div class="order-id-pill">訂單編號：${escapeHtml(json.orderId)}</div>
                </div>
                <div style="background:#f8fafc; padding:12px; border-radius:8px; font-size:13px; border:1px solid #e2e8f0; line-height:1.7;">
                    <strong>客戶名稱：</strong>${escapeHtml(company)} ｜ <strong>聯絡人：</strong>${escapeHtml(contact)} (${escapeHtml(phone)})<br>
                    <strong>查詢用 Email：</strong>${escapeHtml(email)}<br>
                    <strong>總本數：</strong>${t.totalQty} 本 ｜ <strong>應付總金額：</strong><span style="color:#dc2626; font-size:16px; font-weight:800;">${fmtMoney(t.finalTotal)}</span>
                    <ul style="margin:8px 0 0 0; padding-left:18px; line-height:1.6;">${orderedSummary}</ul>
                </div>
            `;

            document.getElementById('success-copy-btn').onclick = () => copyOrderSummaryToLine(lastSubmittedReceipt);
            document.getElementById('success-print-btn').onclick = () => renderAndPrintCustomerReceipt(lastSubmittedReceipt);

            cart = {};
            saveCartToStorage();
            document.getElementById('buyer-note').value = '';
            renderTabs();
            renderBookList();
            updateTotals();
            document.getElementById('success-modal').classList.add('show');
        } catch (err) {
            alert('訂單送出失敗，請稍後再試：' + err.message);
        } finally {
            isSubmittingOrder = false;
            const b1 = document.getElementById('order-submit-btn');
            if (b1) b1.innerText = '送出訂單';
            const b2 = document.getElementById('pc-submit-btn');
            if (b2) b2.innerText = '確認送出訂單';
            updateSubmitButtonsState();
            hideLoading();
        }
    }

    // ==========================================
    // Email + 電話查詢訂單與補印帳單
    // ==========================================
    async function searchOrdersByEmail() {
        const email = document.getElementById('query-email-input').value.trim();
        const phone = document.getElementById('query-phone-input').value.trim();
        if (!email || !email.includes('@')) {
            alert('請輸入正確的 Email 地址！');
            document.getElementById('query-email-input').focus();
            return;
        }
        if (!phone || phone.replace(/\D/g, '').length < 4) {
            alert('請輸入下單時的連絡電話（或至少輸入電話末 4 碼）進行身分核對！');
            document.getElementById('query-phone-input').focus();
            return;
        }

        showLoading('正在核對資料並查詢訂購紀錄...');
        try {
            const qs = new URLSearchParams({ action: 'getOrdersByEmail', email, phone }).toString();
            const res = await fetch(`${API_URL}?${qs}`);
            const json = await res.json();
            if (!json.success) throw new Error(json.error || '查詢失敗');
            queriedOrders = json.data || [];
            renderQueriedOrders(email);
        } catch (err) {
            alert('查詢失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    function renderQueriedOrders(email) {
        const area = document.getElementById('query-results-area');
        if (!queriedOrders.length) {
            area.innerHTML = `
                <div class="card" style="text-align:center; padding:32px 16px; color:#64748b;">
                    <div style="font-size:36px; margin-bottom:8px;">📭</div>
                    <strong>查無與「${escapeHtml(email)}」及該電話相符的線上訂購紀錄</strong><br>
                    <span style="font-size:13px;">請確認輸入的 Email 與連絡電話是否與下單時一致，或來電 04-8392577 洽詢。</span>
                </div>`;
            return;
        }

        area.innerHTML = queriedOrders.map((o, idx) => {
            let badgeStyle = 'background:#fef3c7; color:#b45309; border:1px solid #fcd34d;';
            let statusDisplay = o.status;
            if (o.status === '已叫貨') {
                badgeStyle = 'background:#dbeafe; color:#1d4ed8; border:1px solid #93c5fd;';
                statusDisplay = '已叫貨（備貨中）';
            } else if (o.status === '已到貨') {
                badgeStyle = 'background:#ccfbf1; color:#0f766e; border:1px solid #5eead4;';
                statusDisplay = '📦 書籍已到店，可聯繫取書';
            } else if (o.status === '已出貨') {
                badgeStyle = 'background:#dcfce7; color:#15803d; border:1px solid #86efac;';
            } else if (o.status === '已取消' || o.status === '作廢') {
                badgeStyle = 'background:#f1f5f9; color:#64748b; border:1px solid #cbd5e1;';
            }

            const safeOrderId = escapeHtml(o.orderId);
            return `
            <div class="order-history-card">
                <div class="oh-top">
                    <div>
                        <span class="oh-id">${safeOrderId}</span>
                        <span style="font-size:12px; color:#64748b; margin-left:8px;">${escapeHtml(o.dateTime)}</span>
                    </div>
                    <span class="badge" style="${badgeStyle}">${escapeHtml(statusDisplay)}</span>
                </div>
                <div class="oh-meta">
                    <strong>客戶名稱：</strong>${escapeHtml(o.customerName)}（聯絡人：${escapeHtml(o.contactPerson || '-')} / 電話：${escapeHtml(o.phone || '-')}）<br>
                    <strong>訂購本數：</strong>${o.totalQty} 本 ｜
                    <strong>應付總金額：</strong><span style="color:#dc2626; font-weight:800; font-size:15px;">${fmtMoney(o.finalTotal)}</span>
                    ${o.note ? `<br><strong>備註：</strong>${escapeHtml(o.note)}` : ''}
                </div>
                <div class="oh-actions">
                    <button class="btn-outline" onclick="toggleOrderDetailBox('${safeOrderId}', ${idx})">📄 檢視書目明細</button>
                    <button class="btn-print" onclick="reprintCustomerOrder('${safeOrderId}', ${idx})">🖨️ 補印留底帳單</button>
                    <button class="btn-outline" style="border-color:var(--teal); color:var(--teal);" onclick="reorderFromHistory('${safeOrderId}', ${idx})">🔄 帶入購物車再訂購</button>
                </div>
                <div class="oh-detail-box hidden" id="oh-detail-${idx}"></div>
            </div>`;
        }).join('');
    }

    async function reorderFromHistory(orderId, idx) {
        showLoading('正在讀取歷史訂單明細並帶入購物車...');
        try {
            const totals = await fetchEnrichedOrderDetails(orderId);
            if (!totals.itemList.length) {
                alert('此訂單沒有可帶入的書籍明細。');
                return;
            }
            const hasExisting = Object.values(cart).some(q => q > 0);
            if (hasExisting) {
                const replace = confirm('目前購物車已有已選書籍。\n按「確定」清空並覆蓋為此訂單書目；按「取消」則累加合併到現有購物車。');
                if (replace) cart = {};
            }

            let addedBooks = 0;
            let skippedNames = [];
            totals.itemList.forEach(it => {
                if (!skuMap[it.sku]) {
                    skippedNames.push(it.name || it.sku);
                    return;
                }
                const nextQty = Math.min(999, (cart[it.sku] || 0) + (Number(it.qty) || 0));
                if (nextQty > 0) {
                    cart[it.sku] = nextQty;
                    addedBooks += Number(it.qty) || 0;
                }
            });

            saveCartToStorage();
            renderTabs();
            renderBookList();
            updateTotals();
            switchFrontMode('order');

            if (skippedNames.length > 0) {
                alert(`已帶入 ${addedBooks} 本書到購物車！\n以下 ${skippedNames.length} 項舊書目已不在最新書單中，已自動略過：\n- ${skippedNames.join('\n- ')}`);
            } else {
                showToast(`🔄 已將歷史訂單 ${orderId}（共 ${addedBooks} 本）帶入購物車！`);
            }
        } catch (err) {
            alert('帶入購物車失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    async function fetchEnrichedOrderDetails(orderId) {
        const email = document.getElementById('query-email-input').value.trim();
        const phone = document.getElementById('query-phone-input').value.trim();
        const qs = new URLSearchParams({ action: 'getOrderDetail', orderId, email, phone }).toString();
        const res = await fetch(`${API_URL}?${qs}`);
        const json = await res.json();
        if (!json.success) throw new Error(json.error || '讀取明細失敗');

        let origTotal = 0, finalTotal = 0, totalQty = 0;
        const itemList = (json.data || []).map(d => {
            const b = skuMap[d.sku] || {};
            const price = Number(d.price) || Number(b.price) || 0;
            const discount = (d.discount !== undefined && Number(d.discount) > 0) ? Number(d.discount) : (b.discount || 100);
            const salePrice = (d.unitPrice !== undefined && d.unitPrice !== '') ? Number(d.unitPrice) : Math.round(price * discount / 100);
            const finalSub = (d.subTotal !== undefined && d.subTotal !== '') ? Number(d.subTotal) : (salePrice * d.qty);
            const origSub = price * d.qty;

            totalQty += d.qty;
            origTotal += origSub;
            finalTotal += finalSub;

            return {
                sku: d.sku,
                publisher: d.publisher || b.publisher || '',
                grade: d.grade || b.grade || '',
                subject: d.subject || b.subject || '',
                name: d.name || b.name || '',
                version: b.version || '',
                target: b.target || '',
                price, discount, salePrice, qty: d.qty, origSub, finalSub
            };
        });
        return { totalQty, origTotal, finalTotal, savedTotal: origTotal - finalTotal, itemList };
    }

    async function toggleOrderDetailBox(orderId, idx) {
        const box = document.getElementById(`oh-detail-${idx}`);
        if (!box.classList.contains('hidden')) {
            box.classList.add('hidden');
            return;
        }
        showLoading('讀取書目明細...');
        try {
            const totals = await fetchEnrichedOrderDetails(orderId);
            if (!totals.itemList.length) {
                box.innerHTML = '<div style="color:#64748b; font-size:13px;">此訂單無書籍明細。</div>';
            } else {
                const cardsHtml = `<div class="mobile-detail-cards">` + totals.itemList.map(it => {
                    const hasDisc = it.discount < 100;
                    return `<div class="m-card">
                        <div class="m-card-top">
                            <div>
                                <div class="m-card-title">${escapeHtml(it.name)}</div>
                                <div class="m-card-sub">${escapeHtml(it.publisher)}・${escapeHtml(it.grade)} ${escapeHtml(it.subject)} ${hasDisc ? `(${escapeHtml(formatDiscLabel(it.discount))})` : ''}</div>
                            </div>
                            <div style="font-weight:800; color:#dc2626;">$${it.finalSub.toLocaleString()}</div>
                        </div>
                        <div class="m-card-bottom">
                            <span>單價 $${it.salePrice}</span>
                            <strong>數量 × ${it.qty}</strong>
                        </div>
                    </div>`;
                }).join('') + `</div>`;

                let tableHtml = `<div class="desktop-table-wrap"><table class="cart-table"><thead><tr>
                    <th>出版社</th><th>年級/科目</th><th>書名</th>
                    <th class="num">定價</th><th style="text-align:center;">折數</th><th class="num">單價</th><th style="text-align:center;">數量</th><th class="num">小計</th>
                </tr></thead><tbody>`;
                totals.itemList.forEach(it => {
                    const hasDisc = it.discount < 100;
                    tableHtml += `<tr>
                        <td>${escapeHtml(it.publisher)}</td>
                        <td>${escapeHtml(it.grade)} ${escapeHtml(it.subject)}</td>
                        <td><strong>${escapeHtml(it.name)}</strong></td>
                        <td class="num">${it.price > 0 && hasDisc ? '$' + it.price : '-'}</td>
                        <td style="text-align:center;">${hasDisc ? escapeHtml(formatDiscLabel(it.discount)) : '-'}</td>
                        <td class="num">${it.price > 0 ? '$' + it.salePrice : '-'}</td>
                        <td style="text-align:center;">${it.qty}</td>
                        <td class="num" style="font-weight:700;">${it.price > 0 ? '$' + it.finalSub.toLocaleString() : '-'}</td>
                    </tr>`;
                });
                tableHtml += '</tbody></table></div>';
                box.innerHTML = cardsHtml + tableHtml;
            }
            box.classList.remove('hidden');
        } catch (err) {
            alert('讀取明細失敗：' + err.message);
        } finally {
            hideLoading();
        }
    }

    async function reprintCustomerOrder(orderId, idx) {
        const o = queriedOrders[idx];
        if (!o) return;
        showLoading('正在產生留底帳單...');
        try {
            const totals = await fetchEnrichedOrderDetails(orderId);
            hideLoading();
            renderAndPrintCustomerReceipt({
                orderId: o.orderId,
                isOfficial: true,
                statusLabel: o.status,
                dateTime: o.dateTime,
                company: o.customerName || o.targetName,
                contact: o.contactPerson || '-',
                phone: o.phone || '-',
                email: o.email || document.getElementById('query-email-input').value.trim(),
                note: o.note || '',
                totals: totals
            });
        } catch (err) {
            hideLoading();
            alert('補印帳單失敗：' + err.message);
        }
    }

    window.onload = loadCatalog;
