const CACHE_VERSION = 'activex-v8.1.0';

const STATIC_ASSETS = [
  './',
'./index.html',
'./product.html',
'./orders.html',
'./customer-profile.html',
'./product-editor.html',
'./admin.html',
'./manifest.json',
'./assets/icons/favicon.svg',
'./assets/icons/icon-192.png',
'./assets/icons/icon-512.png',
'./assets/css/tokens.css',
'./assets/css/base.css',
'./assets/css/layout.css',
'./assets/css/components.css',
'./src/app.js',
'./src/product.js',
'./src/orders.js',
'./src/customer-profile.js',
'./src/product-editor.js',
'./src/admin.js',
'./src/core/variants.js',
'./src/core/offline-db.js',
'./src/core/sync.js',
'./src/core/invoice.js',
'./src/core/store.js',
'./src/core/api.js',
'./src/modules/auth/auth.js',
'./src/modules/catalog/catalog.js',
'./src/modules/inventory/inventory.js',
'./src/modules/sales/sales.js',
'./src/modules/finance/finance.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) =>
    Promise.allSettled(
      STATIC_ASSETS.map((asset) =>
      cache.add(new Request(asset, { cache: 'reload' }))
      )
    )
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
    .keys()
    .then((keys) =>
    Promise.all(
      keys
      .filter((key) => key !== CACHE_VERSION)
      .map((key) => caches.delete(key))
    )
    )
    .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function fetchWithTimeout(request, timeoutMs = 2200) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Network timeout')), timeoutMs);
    fetch(request)
    .then((response) => {
      clearTimeout(timer);
      resolve(response);
    })
    .catch((err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin) return;

  // لا تخزّن طلبات الخادم وفحص الاتصال أبداً لضمان دقة حالة الاتصال والمخزون
  if (url.pathname.includes('/api/') || url.searchParams.has('_ping')) {
    event.respondWith(
      fetch(request).catch(
        () =>
        new Response(JSON.stringify({ ok: false, offline: true }), {
          status: 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8' }
        })
      )
    );
    return;
  }

  if (request.method !== 'GET') return;

  if (request.mode === 'navigate' || request.headers.get('accept')?.includes('text/html')) {
    event.respondWith(
      fetchWithTimeout(request, 2200)
      .then((response) => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() =>
      caches
      .match(request, { ignoreSearch: true })
      .then((cached) => cached || caches.match('./index.html', { ignoreSearch: true }))
      )
    );
    return;
  }

  event.respondWith(
    caches.match(request, { ignoreSearch: false }).then((cached) => {
      const networkFetch = fetch(request)
      .then((response) => {
        if (response && response.status === 200) {
          const clone = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => cached);

      return cached || networkFetch;
    })
  );
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'activex-sync') {
    event.waitUntil(
      self.clients.matchAll({ includeUncontrolled: true, type: 'window' }).then((clients) => {
        clients.forEach((client) => client.postMessage({ type: 'ACTIVEX_TRIGGER_SYNC' }));
      })
    );
  }
});
