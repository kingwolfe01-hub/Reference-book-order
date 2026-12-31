// Service Worker：快取靜態頁面以支援離線殼層與 PWA 安裝；跨站 API 請求保持即時連線不快取
const CACHE_NAME = 'reference-book-order-v2';
const APP_SHELL_URLS = [
  './',
  './index.html',
  './admin.html',
  './manifest-order.json',
  './manifest-admin.json',
  './assets/order.css',
  './assets/order.js',
  './assets/admin.css',
  './assets/admin-core.js',
  './assets/admin-trade.js',
  './assets/admin-records.js',
  './assets/admin-finance.js'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_URLS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;

  const url = new URL(e.request.url);
  // GAS 後端 API 與其他跨站資源不進快取，確保書單與訂單資料永遠即時
  if (url.origin !== self.location.origin) return;

  e.respondWith(
    fetch(e.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(e.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(e.request))
  );
});
