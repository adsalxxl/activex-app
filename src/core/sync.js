/**
 * activeX Real Server Connectivity, Live Stock Reconciliation & Offline Sync Queue Engine (v8)
 */

import { getAll, getById, putRecord, deleteRecord } from './offline-db.js';
import { getState, setState, showToast, uid } from './store.js';

const HEALTH_URL = './api/health';
const SYNC_URL = './api/sync';
const STOCK_URL = './api/stock';
const HEARTBEAT_MS = 15000;
const PING_TIMEOUT_MS = 3500;
const STOCK_CONFLICT_KEY = 'activex_stock_conflict_v1';

let serverOnline = navigator.onLine;
let supportsSyncApi = true;
let isSyncing = false;
let pendingCount = 0;
let initialized = false;
let heartbeatTimer = null;

export function isServerOnline() {
  return serverOnline;
}

export function getPendingSyncCount() {
  return pendingCount;
}

export function getStockConflictAlert() {
  try {
    const raw = localStorage.getItem(STOCK_CONFLICT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setStockConflictAlert(conflict) {
  try {
    if (!conflict) localStorage.removeItem(STOCK_CONFLICT_KEY);
    else localStorage.setItem(STOCK_CONFLICT_KEY, JSON.stringify(conflict));
  } catch {
    // ignore storage errors
  }
  window.dispatchEvent(new CustomEvent('activex:stock-conflict', { detail: conflict }));
}

export function clearStockConflictAlert() {
  setStockConflictAlert(null);
}

function renderNetworkBadge() {
  const badge = document.getElementById('network-badge');
  if (!badge) return;

  if (isSyncing) {
    badge.textContent = `جاري مزامنة (${pendingCount})...`;
    badge.className = 'badge badge--cream net-status';
    badge.title = 'جاري إرسال الإجراءات المؤجلة إلى الخادم';
    return;
  }

  if (serverOnline) {
    if (pendingCount > 0) {
      badge.textContent = `متصل · بانتظار إرسال (${pendingCount})`;
      badge.className = 'badge badge--warning net-status';
      badge.title = 'انقر لإعادة محاولة المزامنة الآن';
    } else {
      badge.textContent = 'متصل بالخادم';
      badge.className = 'badge badge--success net-status';
      badge.title = 'متصل بالخادم وجميع البيانات متزامنة';
    }
  } else {
    badge.textContent =
    pendingCount > 0
    ? `لا يوجد إنترنت · مؤجل (${pendingCount})`
    : 'لا يوجد إنترنت';
    badge.className = 'badge badge--danger net-status';
    badge.title = 'التطبيق يعمل محلياً؛ سيتم إرسال عملياتك تلقائياً عند عودة الاتصال بالخادم';
  }
}

async function refreshPendingCount() {
  try {
    const ops = await getAll('syncQueue');
    pendingCount = ops.length;
  } catch {
    pendingCount = 0;
  }
  renderNetworkBadge();
  return pendingCount;
}

async function pingUrl(url, method = 'GET') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method,
      cache: 'no-store',
      signal: controller.signal
    });
    clearTimeout(timer);
    return res;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

async function applyServerStockSnapshot(stockMap) {
  if (!stockMap || typeof stockMap !== 'object') return false;
  const keys = Object.keys(stockMap);
  if (keys.length === 0) return false;

  const products = await getAll('products');
  let changed = false;

  for (const prod of products) {
    let prodChanged = false;
    for (const v of prod.variants || []) {
      if (Object.prototype.hasOwnProperty.call(stockMap, v.id)) {
        const nextStock = Math.max(0, Number(stockMap[v.id] || 0));
        if (Number(v.stock) !== nextStock) {
          v.stock = nextStock;
          prodChanged = true;
          changed = true;
        }
      }
    }
    if (prodChanged) {
      await putRecord('products', prod);
    }
  }

  return changed;
}

export async function syncLiveStockFromServer() {
  if (!serverOnline || !supportsSyncApi) return false;
  try {
    const res = await pingUrl(`${STOCK_URL}?_ping=1&t=${Date.now()}`, 'GET');
    if (!res || !res.ok) return false;
    const data = await res.json();
    const stock = data?.stock || {};

    if (Object.keys(stock).length === 0) {
      // تهيئة أولية لرصيد الخادم من المنتجات المحلية إن كان فارغاً
      const products = await getAll('products');
      const snapshot = {};
      for (const p of products) {
        for (const v of p.variants || []) {
          if (v?.id) snapshot[v.id] = Math.max(0, Number(v.stock || 0));
        }
      }
      await fetch(STOCK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ stock: snapshot, overwrite: false })
      }).catch(() => {});
      return false;
    }

    const changed = await applyServerStockSnapshot(stock);
    if (changed) {
      await checkActiveCartStockConflicts();
    }
    return changed;
  } catch {
    return false;
  }
}

export async function checkActiveCartStockConflicts() {
  const { cart } = getState();
  if (!cart || cart.length === 0) return [];

  const products = await getAll('products');
  const prodMap = new Map(products.map((p) => [p.id, p]));
  const issues = [];

  for (const entry of cart) {
    const prod = prodMap.get(entry.productId);
    const variant = prod?.variants?.find((v) => v.id === entry.variantId) || prod?.variants?.[0];
    if (!prod || !variant) {
      issues.push({
        productId: entry.productId,
        variantId: entry.variantId,
        name: 'منتج غير متوفر',
        variantLabel: '',
        requested: entry.qty,
        available: 0
      });
    } else if (Number(variant.stock || 0) < Number(entry.qty || 0)) {
      issues.push({
        productId: prod.id,
        variantId: variant.id,
        name: prod.name,
        variantLabel: variant.label || '',
        requested: Number(entry.qty || 0),
                  available: Math.max(0, Number(variant.stock || 0))
      });
    }
  }

  if (issues.length > 0) {
    setStockConflictAlert({
      source: 'cart',
      orderNumber: '',
      items: issues,
      updatedAt: new Date().toISOString()
    });
  }
  return issues;
}

async function handleRejectedOfflineOrder(rejection, op) {
  const orderId = rejection.orderId || op.entityId;
  const order = orderId ? await getById('orders', orderId) : null;

  // حذف الطلب المؤجل محلياً واسترجاع الرصيد الآجل إن وجد، ثم إعادة الأصناف للسلة لتعديلها
  if (order) {
    if (order.paymentType === 'credit' && order.customerId && order.customerId !== 'guest') {
      const cust = await getById('customers', order.customerId);
      if (cust) {
        cust.balance = Math.max(0, Number(cust.balance || 0) - Number(order.total || 0));
        await putRecord('customers', cust);
      }
    }

    // حذف القيد المالي المؤقت المرتبط بالطلب المرفوض
    const financeEntries = await getAll('financeEntries');
    for (const fe of financeEntries) {
      if (fe.relatedOrderId === order.orderNumber) {
        await deleteRecord('financeEntries', fe.id);
      }
    }

    // إعادة أصناف الطلب إلى السلة حتى يقوم الزبون بإزالة المنتج النافد وإعادة التأكيد
    const currentCart = [...(getState().cart || [])];
    for (const item of order.items || []) {
      const idx = currentCart.findIndex(
        (c) => c.productId === item.productId && c.variantId === item.variantId
      );
      if (idx >= 0) {
        currentCart[idx] = { ...currentCart[idx], qty: currentCart[idx].qty + Number(item.qty || 0) };
      } else {
        currentCart.push({
          productId: item.productId,
          variantId: item.variantId,
          qty: Number(item.qty || 1)
        });
      }
    }
    setState({ cart: currentCart });

    await deleteRecord('orders', order.id);
  }

  await deleteRecord('syncQueue', op.id);

  setStockConflictAlert({
    source: 'offline_order',
    orderNumber: rejection.orderNumber || order?.orderNumber || '',
    items: rejection.unavailableItems || [],
    updatedAt: new Date().toISOString()
  });

  showToast(
    'تعذّر إتمام طلبك المحفوظ دون إنترنت بسبب نفاد كمية أحد المنتجات — يرجى تعديل سلة مشترياتك وإزالة المنتج غير المتوفر',
    'danger'
  );
}

export async function checkServerConnection({ silent = false } = {}) {
  const prevOnline = serverOnline;

  if (navigator.onLine === false) {
    serverOnline = false;
  } else {
    const res = await pingUrl(`${HEALTH_URL}?_ping=1&t=${Date.now()}`, 'GET');
    if (res && res.ok) {
      serverOnline = true;
      supportsSyncApi = true;
    } else if (res && res.status === 404) {
      const fallbackRes = await pingUrl(`./manifest.json?_ping=1&t=${Date.now()}`, 'HEAD');
      serverOnline = Boolean(fallbackRes && fallbackRes.ok);
      supportsSyncApi = false;
    } else {
      serverOnline = false;
    }
  }

  await refreshPendingCount();

  if (prevOnline !== serverOnline) {
    window.dispatchEvent(
      new CustomEvent('activex:connection-change', {
        detail: { online: serverOnline, pendingCount }
      })
    );
  }

  if (!prevOnline && serverOnline) {
    await syncLiveStockFromServer();
    if (pendingCount > 0) {
      await flushSyncQueue({ notify: true });
    } else if (!silent) {
      showToast('تمت استعادة الاتصال بالخادم بنجاح', 'success');
    }
  } else if (prevOnline && !serverOnline && !silent) {
    showToast('لا يوجد اتصال بالخادم — سيعمل التطبيق محلياً ويُرسل عمليات الزبائن فور عودة الإنترنت');
  }

  return serverOnline;
}

export async function enqueueSyncOperation({ action, entityType, entityId = '', payload = null }) {
  const op = {
    id: uid('sync'),
    action,
    entityType,
    entityId,
    payload,
    createdAt: new Date().toISOString(),
    attempts: 0
  };

  try {
    await putRecord('syncQueue', op);
  } catch (err) {
    console.warn('Failed to persist sync operation:', err);
  }

  await refreshPendingCount();

  if ('serviceWorker' in navigator && 'SyncManager' in window) {
    navigator.serviceWorker.ready
    .then((reg) => reg.sync.register('activex-sync'))
    .catch(() => {});
  }

  const onlineNow = await checkServerConnection({ silent: true });
  if (onlineNow) {
    await flushSyncQueue({ notify: false });
  }

  return op;
}

export async function flushSyncQueue({ notify = false } = {}) {
  if (isSyncing) return { synced: 0, remaining: pendingCount, rejectedCount: 0 };

  let queue = [];
  try {
    queue = await getAll('syncQueue');
  } catch {
    return { synced: 0, remaining: 0, rejectedCount: 0 };
  }

  queue.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  pendingCount = queue.length;

  if (queue.length === 0) {
    renderNetworkBadge();
    return { synced: 0, remaining: 0, rejectedCount: 0 };
  }

  if (!serverOnline) {
    renderNetworkBadge();
    return { synced: 0, remaining: queue.length, rejectedCount: 0 };
  }

  isSyncing = true;
  renderNetworkBadge();

  try {
    if (!supportsSyncApi) {
      isSyncing = false;
      renderNetworkBadge();
      return { synced: 0, remaining: queue.length, rejectedCount: 0 };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    const res = await fetch(SYNC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ operations: queue }),
                            signal: controller.signal
    });
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`Sync HTTP ${res.status}`);
    }

    const data = await res.json().catch(() => ({}));
    const syncedIds = Array.isArray(data.syncedIds) ? data.syncedIds : [];
    const rejectedList = Array.isArray(data.rejected) ? data.rejected : [];
    const syncedSet = new Set(syncedIds);
    const opById = new Map(queue.map((q) => [q.id, q]));

    if (data.stock) {
      await applyServerStockSnapshot(data.stock);
    }

    for (const op of queue) {
      if (!syncedSet.has(op.id)) continue;
      await deleteRecord('syncQueue', op.id);

      if (op.entityType === 'order' && op.entityId) {
        const ord = await getById('orders', op.entityId);
        if (ord && !ord.synced) {
          ord.synced = true;
          await putRecord('orders', ord);
        }
      }
    }

    for (const rej of rejectedList) {
      const op = opById.get(rej.opId);
      if (op && rej.code === 'OUT_OF_STOCK') {
        await handleRejectedOfflineOrder(rej, op);
      }
    }

    isSyncing = false;
    await refreshPendingCount();

    const syncedCount = syncedIds.length;
    const rejectedCount = rejectedList.length;

    if (syncedCount > 0 || rejectedCount > 0) {
      window.dispatchEvent(
        new CustomEvent('activex:sync-completed', {
          detail: { syncedCount, rejectedCount, remaining: pendingCount }
        })
      );
      if (notify && syncedCount > 0) {
        showToast(`عادت الشبكة وتم إرسال ومزامنة ${syncedCount} إجراء مع الخادم بنجاح`, 'success');
      }
    }

    return { synced: syncedCount, remaining: pendingCount, rejectedCount };
  } catch {
    serverOnline = false;
    isSyncing = false;
    for (const op of queue) {
      op.attempts = Number(op.attempts || 0) + 1;
      await putRecord('syncQueue', op).catch(() => {});
    }
    await refreshPendingCount();
    return { synced: 0, remaining: pendingCount, rejectedCount: 0 };
  }
}

export function initNetworkIndicator() {
  if (initialized) {
    renderNetworkBadge();
    return;
  }
  initialized = true;

  const badge = document.getElementById('network-badge');
  if (badge) {
    badge.style.cursor = 'pointer';
    badge.addEventListener('click', async () => {
      const ok = await checkServerConnection({ silent: true });
      if (ok) {
        await syncLiveStockFromServer();
        if (pendingCount > 0) {
          await flushSyncQueue({ notify: true });
        } else {
          showToast('متصل بالخادم وجميع بياناتك محدثة', 'success');
        }
      } else {
        showToast('لا يوجد اتصال بالخادم حالياً — سيتم الإرسال تلقائياً فور عودة الإنترنت');
      }
    });
  }

  window.addEventListener('online', () => {
    checkServerConnection({ silent: false });
  });

  window.addEventListener('offline', () => {
    serverOnline = false;
    refreshPendingCount();
    window.dispatchEvent(
      new CustomEvent('activex:connection-change', {
        detail: { online: false, pendingCount }
      })
    );
    showToast('لا يوجد اتصال بالإنترنت — التطبيق مستمر بالعمل محلياً');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkServerConnection({ silent: true });
    }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'ACTIVEX_TRIGGER_SYNC') {
        checkServerConnection({ silent: true }).then((ok) => {
          if (ok) flushSyncQueue({ notify: true });
        });
      }
    });
  }

  heartbeatTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      checkServerConnection({ silent: true });
    }
  }, HEARTBEAT_MS);

  refreshPendingCount().then(() => {
    checkServerConnection({ silent: true }).then(async (ok) => {
      if (ok) {
        await syncLiveStockFromServer();
        if (pendingCount > 0) {
          await flushSyncQueue({ notify: true });
        }
      }
    });
  });
}
