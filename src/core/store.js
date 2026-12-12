/**
 * Central Lightweight State Store + Formatting + Mandatory PWA Update + Image Utilities
 */

import {
  initNetworkIndicator as initRealNetworkIndicator,
  isServerOnline,
  flushSyncQueue,
  getStockConflictAlert,
  clearStockConflictAlert
} from './sync.js';

export const CURRENCY = '$'; // عدّل رمز العملة هنا حسب سياسة الشركة (مثال: 'ل.س' أو '$')

const SESSION_KEY = 'activex_session_v1';
const CART_KEY = 'activex_cart_v2';
const PWA_INSTALLED_KEY = 'activex_pwa_installed_v1';

const listeners = new Set();
let deferredInstallPrompt = null;
let pwaInstallBound = false;
let waitingSwWorker = null;
let swUpdateReloading = false;

const state = {
  user: loadJSON(SESSION_KEY, null),
  cart: loadJSON(CART_KEY, []), // [{ productId, variantId, qty }]
  coupon: null,
  activeCategory: 'الكل',
  searchQuery: ''
};

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function getState() {
  return state;
}

export function setState(patch) {
  Object.assign(state, patch);
  if ('user' in patch) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(state.user));
  }
  if ('cart' in patch) {
    localStorage.setItem(CART_KEY, JSON.stringify(state.cart));
  }
  listeners.forEach((fn) => fn(state));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function formatMoney(amount) {
  const num = Number(amount || 0);
  return `${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${CURRENCY}`;
}

export function escapeHtml(str) {
  return String(str ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');
}

export function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function showToast(message, variant = 'default') {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const el = document.createElement('div');
  el.className = `toast ${variant !== 'default' ? `toast--${variant}` : ''}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

export function initNetworkIndicator() {
  initRealNetworkIndicator();
}

export {
  isServerOnline,
  flushSyncQueue,
  getStockConflictAlert,
  clearStockConflictAlert
};

function isAppAlreadyInstalled() {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.matchMedia?.('(display-mode: fullscreen)').matches ||
    window.navigator.standalone === true ||
    localStorage.getItem(PWA_INSTALLED_KEY) === '1'
  );
}

/**
 * Mandatory Full-Screen Centered Update Modal:
 * Appears whenever a newer Service Worker version is ready so users always run the latest version.
 */
function showMandatoryUpdateModal(worker) {
  if (!worker) return;
  waitingSwWorker = worker;

  // إظهار زر التحديث في الشريط العلوي أيضاً إذا كان موجوداً
  const topBtn = document.getElementById('install-pwa-btn');
  if (topBtn) {
    topBtn.hidden = false;
    topBtn.textContent = 'تحديث التطبيق';
    topBtn.dataset.mode = 'update';
  }

  let overlay = document.getElementById('activex-mandatory-update-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'activex-mandatory-update-overlay';
    overlay.className = 'mandatory-update-overlay no-print';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'mandatory-update-title');
    overlay.innerHTML = `
    <div class="mandatory-update-card">
    <div class="brand__mark" style="margin-inline: auto; inline-size: 3.25rem; block-size: 3.25rem; font-size: 1.35rem;" aria-hidden="true">aX</div>
    <h2 id="mandatory-update-title" class="text-xl mt-sm">تتوفر نسخة محدثة من تطبيق activeX</h2>
    <p class="text-sm text-muted mt-xs">
    لضمان تطابق البيانات وسلامة الطلبات وأفضل تجربة استخدام، يجب تحديث التطبيق الآن قبل المتابعة.
    </p>
    <button type="button" id="mandatory-update-btn" class="btn btn--gold mt-md" style="inline-size: 100%; min-block-size: 3rem; font-size: var(--text-base);">
    تحديث التطبيق الآن
    </button>
    </div>
    `;
    document.body.appendChild(overlay);

    const triggerUpdate = () => {
      const btn = document.getElementById('mandatory-update-btn');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'جاري تطبيق التحديث...';
      }
      if (waitingSwWorker) {
        waitingSwWorker.postMessage({ type: 'SKIP_WAITING' });
      } else {
        window.location.reload();
      }
    };

    overlay.querySelector('#mandatory-update-btn')?.addEventListener('click', triggerUpdate);
  }

  overlay.hidden = false;
}

export function initPWAInstall() {
  const btn = document.getElementById('install-pwa-btn');
  if (!btn || pwaInstallBound) return;
  pwaInstallBound = true;

  // إخفاء زر التثبيت تماماً إذا كان التطبيق مثبّتاً بالفعل
  if (isAppAlreadyInstalled()) {
    btn.hidden = true;
    localStorage.setItem(PWA_INSTALLED_KEY, '1');
  } else if (deferredInstallPrompt) {
    btn.hidden = false;
    btn.textContent = 'تثبيت التطبيق';
    btn.dataset.mode = 'install';
  }

  // التحقق من التطبيقات المثبتة إن دعم المتصفح getInstalledRelatedApps
  if (typeof navigator.getInstalledRelatedApps === 'function') {
    navigator
    .getInstalledRelatedApps()
    .then((apps) => {
      if (apps && apps.length > 0) {
        localStorage.setItem(PWA_INSTALLED_KEY, '1');
        if (btn.dataset.mode !== 'update') btn.hidden = true;
      }
    })
    .catch(() => {});
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    if (isAppAlreadyInstalled()) {
      if (btn.dataset.mode !== 'update') btn.hidden = true;
      return;
    }
    deferredInstallPrompt = e;
    if (btn.dataset.mode !== 'update') {
      btn.textContent = 'تثبيت التطبيق';
      btn.dataset.mode = 'install';
      btn.hidden = false;
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    localStorage.setItem(PWA_INSTALLED_KEY, '1');
    if (btn.dataset.mode !== 'update') {
      btn.hidden = true;
    }
    showToast('تم تثبيت تطبيق activeX على جهازك بنجاح', 'success');
  });

  btn.addEventListener('click', async () => {
    if (btn.dataset.mode === 'update' && waitingSwWorker) {
      waitingSwWorker.postMessage({ type: 'SKIP_WAITING' });
      return;
    }
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    if (choice?.outcome === 'accepted') {
      localStorage.setItem(PWA_INSTALLED_KEY, '1');
      btn.hidden = true;
    }
  });
}

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swUpdateReloading) return;
    swUpdateReloading = true;
    window.location.reload();
  });

  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });

      // إذا وُجد تحديث منتظر مسبقاً أظهر نافذة التحديث الإلزامي فوراً
      if (reg.waiting && navigator.serviceWorker.controller) {
        showMandatoryUpdateModal(reg.waiting);
      }

      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            showMandatoryUpdateModal(newWorker);
          }
        });
      });

      // فحص دوري عن التحديثات عند عودة التطبيق للواجهة أو عند الاتصال
      const checkForUpdate = () => {
        if (navigator.onLine) {
          reg.update().catch(() => {});
        }
      };

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkForUpdate();
      });
        window.addEventListener('online', checkForUpdate);
        setInterval(checkForUpdate, 5 * 60 * 1000);
    } catch (err) {
      console.warn('SW registration skipped:', err.message);
    }
  });
}

export function exportToCSV(filename, headers, rows) {
  const bom = '\uFEFF';
  const lines = [
    headers.join(','),
    ...rows.map((r) =>
    r.map((cell) => `"${String(cell ?? '').replaceAll('"', '""')}"`).join(',')
    )
  ];
  const blob = new Blob([bom + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function compressImageFile(file, { maxSize = 720, quality = 0.82 } = {}) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('يرجى اختيار ملف صورة صالح (JPG, PNG, WebP)'));
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      try {
        let { naturalWidth: w, naturalHeight: h } = img;
        if (w > maxSize || h > maxSize) {
          const ratio = Math.min(maxSize / w, maxSize / h);
          w = Math.max(1, Math.round(w * ratio));
          h = Math.max(1, Math.round(h * ratio));
        }

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        let dataUrl = canvas.toDataURL('image/webp', quality);
        if (!dataUrl.startsWith('data:image/webp')) {
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }
        URL.revokeObjectURL(objectUrl);
        resolve(dataUrl);
      } catch {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('تعذّرت معالجة الصورة، جرّب صورة أخرى'));
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('تعذّر قراءة ملف الصورة'));
    };

    img.src = objectUrl;
  });
}
