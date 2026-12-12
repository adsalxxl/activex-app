import { api } from './core/api.js';
import {
  getState,
  setState,
  formatMoney,
    escapeHtml,
    showToast,
    initNetworkIndicator,
    initPWAInstall,
    registerServiceWorker
} from './core/store.js';
import {
  setupStorefrontAuth,
  hasAdminAccess,
  canUseStorefrontCart,
  canViewOrdersPage,
  canAccessCustomerProfile,
  canManageAllCustomers,
  canEditProducts
} from './modules/auth/auth.js';
import {
  getProductSummary,
  getVariantPrice,
  getDistinctValuesForAxis,
  reconcileSelectedAttrs,
  findMatchingVariant,
  isOptionInStock
} from './core/variants.js';
import {
  renderCart,
  bindCatalogEvents,
  openVariantModal,
  renderGlobalStockConflictBanner
} from './modules/catalog/catalog.js';

let currentProduct = null;
let pageState = {
  mode: 'single',
  selectedAttrs: {},
  filterQuery: '',
  onlyInStock: false,
  bulkFilterAxisValue: 'الكل',
  selectedQuantities: {}
};

async function addEntriesToCart(entries) {
  const { user, cart } = getState();
  if (!canUseStorefrontCart(user)) {
    return false;
  }

  const products = await api.getProducts();
  const productMap = new Map(products.map((p) => [p.id, p]));
  const nextCart = [...cart];
  let clampedAny = false;
  let addedAny = false;

  for (const { productId, variantId, qty } of entries) {
    const reqQty = Number(qty || 0);
    if (reqQty <= 0) continue;

    const prod = productMap.get(productId);
    const variant = prod?.variants.find((v) => v.id === variantId) || prod?.variants?.[0];
    if (!prod || !variant || variant.stock <= 0) continue;

    const idx = nextCart.findIndex(
      (c) => c.productId === productId && c.variantId === variant.id
    );
    const currentQty = idx >= 0 ? nextCart[idx].qty : 0;
    const targetQty = Math.min(variant.stock, currentQty + reqQty);

    if (currentQty + reqQty > variant.stock) {
      clampedAny = true;
    }
    if (targetQty > currentQty) {
      addedAny = true;
      if (idx >= 0) {
        nextCart[idx] = { ...nextCart[idx], qty: targetQty };
      } else {
        nextCart.push({ productId, variantId: variant.id, qty: targetQty });
      }
    }
  }

  setState({ cart: nextCart });

  if (clampedAny && !addedAny) {
    showToast('وصلت إلى الحد الأقصى المتوفر في المستودع لهذا الصنف.', 'danger');
    return false;
  }
  if (clampedAny) {
    showToast('تمت إضافة الكمية المتاحة فقط وفق رصيد المستودع.', 'default');
  }
  return addedAny;
}

function updateHeaderForUser() {
  const { user } = getState();
  const authBtn = document.getElementById('auth-btn');
  const navOrdersItem = document.getElementById('nav-orders-item');
  const navProfileItem = document.getElementById('nav-profile-item');
  const navProfileLink = document.getElementById('nav-profile-link');
  const navAdminItem = document.getElementById('nav-admin-item');
  const cartToggle = document.getElementById('cart-toggle');

  const canCart = canUseStorefrontCart(user);
  const canProfile = canAccessCustomerProfile(user);
  const managesAll = canManageAllCustomers(user);

  if (authBtn) {
    authBtn.textContent = user ? `خروج (${user.name})` : 'تسجيل الدخول';
  }
  if (navOrdersItem) navOrdersItem.hidden = !canViewOrdersPage(user);
  if (navProfileItem) navProfileItem.hidden = !canProfile;
  if (navProfileLink) {
    navProfileLink.textContent = managesAll ? 'ملفات الزبائن' : 'بياناتي وحسابي';
  }
  if (navAdminItem) navAdminItem.hidden = !hasAdminAccess(user);
  if (cartToggle) cartToggle.hidden = !canCart;
}

function initPageStateForProduct(product, initialVariantId = '') {
  const picked =
  (initialVariantId && product.variants.find((v) => v.id === initialVariantId)) ||
  product.variants.find((v) => v.stock > 0) ||
  product.variants[0];

  const isSimple = (product.variants?.length || 0) <= 1;
  const initialQuantities = {};
  if (isSimple && picked && picked.stock > 0) {
    initialQuantities[picked.id] = 1;
  }

  pageState = {
    mode: 'single',
    selectedAttrs: reconcileSelectedAttrs(product, { ...(picked?.attributes || {}) }),
    filterQuery: '',
    onlyInStock: false,
    bulkFilterAxisValue: 'الكل',
    selectedQuantities: initialQuantities
  };
}

function getQueuedSummary(product, user) {
  let lines = 0;
  let pieces = 0;
  let total = 0;
  const entries = [];

  for (const v of product.variants || []) {
    const qty = Number(pageState.selectedQuantities[v.id] || 0);
    if (qty > 0 && v.stock > 0) {
      const clamped = Math.min(v.stock, qty);
      lines++;
      pieces += clamped;
      const unitPrice = getVariantPrice(v, user);
      total += clamped * unitPrice;
      entries.push({ variant: v, qty: clamped, unitPrice });
    }
  }
  return { lines, pieces, total, entries };
}

function getQueuedQtyForAxisOption(product, axisKey, optionVal, selectedAttrs) {
  const axis = (product.attributes || []).find((a) => a.key === axisKey);
  let sum = 0;
  for (const v of product.variants || []) {
    const qty = Number(pageState.selectedQuantities[v.id] || 0);
    if (qty <= 0) continue;
    if (v.attributes?.[axisKey] !== optionVal) continue;
    if (axis?.parentKey && selectedAttrs[axis.parentKey]) {
      if (v.attributes?.[axis.parentKey] !== selectedAttrs[axis.parentKey]) continue;
    }
    sum += qty;
  }
  return sum;
}

function buildSelectionTrayHtml(product, user, activeVariant) {
  const summary = getQueuedSummary(product, user);
  if (summary.lines === 0) return '';

  return `
  <div class="selection-tray">
  <div class="flex-between">
  <div class="text-xs font-bold">
  الأصناف المحفوظة للإضافة الجماعية:
  <span class="badge badge--cream">${summary.lines} صنف</span>
  <span class="badge badge--success">${summary.pieces} قطعة</span>
  <span class="badge">${formatMoney(summary.total)}</span>
  </div>
  <button type="button" class="btn btn--ghost btn--sm" id="pd-clear-queued">مسح التحديد</button>
  </div>
  <div class="selection-tray__chips" role="list" aria-label="الأصناف المحددة">
  ${summary.entries
    .map(({ variant: v, qty }) => {
      const isCurrent = activeVariant?.id === v.id;
      return `
      <span class="selection-chip" role="listitem" style="${isCurrent ? 'border-color: var(--color-primary); background: var(--color-primary-soft);' : ''}">
      <button type="button" class="selection-chip__jump" data-pd-jump-queued="${escapeHtml(v.id)}" title="معاينة هذا الصنف">
      ${v.colorHex ? `<span class="swatch-dot swatch-dot--sm" style="background:${escapeHtml(v.colorHex)}"></span>` : ''}
      <span>${escapeHtml(v.label)}</span>
      <span class="badge badge--cream" style="padding-block: 0.05rem;">×${qty}</span>
      </button>
      <button type="button" class="selection-chip__remove" data-pd-remove-queued="${escapeHtml(v.id)}" aria-label="إزالة ${escapeHtml(v.label)}">&times;</button>
      </span>`;
    })
    .join('')}
    </div>
    </div>
    `;
}

function buildGalleryHtml(product, activeVariant) {
  const hasGeneralImg = Boolean(product.image);
  const hasVariantImg = Boolean(activeVariant?.image);
  const isSplit = hasVariantImg;

  const generalFrameHtml = `
  <div class="product-media-frame">
  <span class="badge product-media-frame__tag">الصورة العامة للمنتج</span>
  ${
    hasGeneralImg
    ? `<img class="product-media-frame__img" src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}">`
    : `<div class="product-media-frame__placeholder">
    <span class="product-media-frame__emoji" aria-hidden="true">${escapeHtml(product.emoji || '🧴')}</span>
    <span class="text-xs text-muted">${escapeHtml(product.category)}</span>
    </div>`
  }
  </div>
  `;

  const variantFrameHtml = hasVariantImg
  ? `
  <div class="product-media-frame is-variant-highlight">
  <span class="badge product-media-frame__tag">
  ${activeVariant.colorHex ? `<span class="swatch-dot swatch-dot--sm" style="background:${escapeHtml(activeVariant.colorHex)}"></span>` : ''}
  صورة الصنف: ${escapeHtml(activeVariant.label)}
  </span>
  <img class="product-media-frame__img" src="${escapeHtml(activeVariant.image)}" alt="${escapeHtml(`${product.name} - ${activeVariant.label}`)}">
  </div>
  `
  : '';

  const variantsWithImages = product.variants.filter((v) => Boolean(v.image));
  const thumbsHtml =
  variantsWithImages.length > 0
  ? `
  <div class="field">
  <span class="text-xs text-muted">صور الأصناف المتوفرة (${variantsWithImages.length}) — انقر للمعاينة والتحديد:</span>
  <div class="product-thumbs" role="group" aria-label="صور الأصناف الفرعية">
  ${variantsWithImages
    .map(
      (v) => `
      <button type="button"
      class="product-thumb-btn"
      data-select-variant-id="${escapeHtml(v.id)}"
      aria-pressed="${activeVariant?.id === v.id}"
      title="${escapeHtml(v.label)}">
      <img class="product-thumb-btn__img" src="${escapeHtml(v.image)}" alt="${escapeHtml(v.label)}" loading="lazy">
      <span class="product-thumb-btn__label">${escapeHtml(v.colorCode || v.label)}</span>
      </button>`
    )
    .join('')}
    </div>
    </div>`
    : '';

    return `
    <div class="product-gallery">
    <div class="product-gallery__stage ${isSplit ? 'is-split' : ''}">
    ${variantFrameHtml}
    ${generalFrameHtml}
    </div>
    ${
      !hasVariantImg && product.variants.length > 1
      ? `<p class="text-xs text-muted">عند اختيار صنف يملك صورة خاصة ستظهر صورته مباشرة بجانب الصورة العامة للمنتج.</p>`
      : ''
    }
    ${thumbsHtml}
    </div>
    `;
}

function syncSingleModeSelectionUI(root, product, activeVariant) {
  const { user } = getState();
  const isSimple = (product.variants?.length || 0) <= 1;
  const summary = getQueuedSummary(product, user);
  const currentQty = activeVariant ? Number(pageState.selectedQuantities[activeVariant.id] || 0) : 0;
  const unitPrice = activeVariant ? getVariantPrice(activeVariant, user) : 0;

  root.querySelectorAll('[data-pd-pick-axis]').forEach((btn) => {
    const axKey = btn.dataset.pdPickAxis;
    const val = btn.dataset.pdPickVal;
    const queuedForOpt = getQueuedQtyForAxisOption(product, axKey, val, pageState.selectedAttrs);
    btn.classList.toggle('has-queued', queuedForOpt > 0);

    const isSwatch = btn.classList.contains('swatch-card');
    const badgeCls = isSwatch ? 'swatch-card__qty-badge' : 'attr-pill__qty';
    let badge = btn.querySelector(`.${badgeCls}`);
    if (queuedForOpt > 0) {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = badgeCls;
        btn.appendChild(badge);
      }
      badge.textContent = `×${queuedForOpt}`;
    } else if (badge) {
      badge.remove();
    }
  });

  const activeSubEl = root.querySelector('#pd-active-qty-note');
  if (activeSubEl && activeVariant) {
    if (currentQty > 0) {
      activeSubEl.textContent = `محدد لهذا الصنف: ${currentQty} × ${formatMoney(unitPrice)} = ${formatMoney(currentQty * unitPrice)}`;
    } else {
      activeSubEl.textContent = 'اختر الكمية لهذا الصنف أو انتقل لأصناف أخرى لحفظها وإضافتها معاً.';
    }
  }

  const trayHost = root.querySelector('#pd-selection-tray-host');
  if (trayHost && !isSimple) {
    trayHost.innerHTML = buildSelectionTrayHtml(product, user, activeVariant);
    bindSelectionTrayEvents(root, product, activeVariant);
  }

  const addBtn = root.querySelector('#pd-add-single');
  if (addBtn) {
    const canAddActive = Boolean(activeVariant && activeVariant.stock > 0);
    addBtn.disabled = isSimple ? !canAddActive : !(summary.pieces > 0 || canAddActive);
  }

  root.querySelectorAll('[data-spec-var-badge]').forEach((el) => {
    const vid = el.dataset.specVarBadge;
    const qVal = Number(pageState.selectedQuantities[vid] || 0);
    el.hidden = qVal <= 0;
    el.textContent = `محدد ×${qVal}`;
  });
}

function bindSelectionTrayEvents(root, product, activeVariant) {
  root.querySelector('#pd-clear-queued')?.addEventListener('click', () => {
    pageState.selectedQuantities = {};
    const qtyInp = root.querySelector('#pd-qty-input');
    if (qtyInp) qtyInp.value = '0';
    syncSingleModeSelectionUI(root, product, activeVariant);
    showToast('تم مسح الكميات المحددة');
  });

  root.querySelectorAll('[data-pd-remove-queued]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const vid = btn.dataset.pdRemoveQueued;
      delete pageState.selectedQuantities[vid];
      if (activeVariant && activeVariant.id === vid) {
        const qtyInp = root.querySelector('#pd-qty-input');
        if (qtyInp) qtyInp.value = '0';
      }
      syncSingleModeSelectionUI(root, product, activeVariant);
    });
  });

  root.querySelectorAll('[data-pd-jump-queued]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = product.variants.find((item) => item.id === btn.dataset.pdJumpQueued);
      if (!v) return;
      pageState.selectedAttrs = reconcileSelectedAttrs(product, { ...(v.attributes || {}) });
      renderProductPage({ preserveSwatchScroll: true });
    });
  });
}

function syncBulkRowAndFooterUI(root, product, variantId, { syncInputValue = true } = {}) {
  const { user } = getState();
  const qty = Number(pageState.selectedQuantities[variantId] || 0);
  const escId = CSS.escape(variantId);

  const rowEl = root.querySelector(`[data-pd-bulk-row="${escId}"]`);
  if (rowEl) {
    rowEl.classList.toggle('is-selected', qty > 0);
  }
  if (syncInputValue) {
    const inpEl = root.querySelector(`[data-pd-bulk-input="${escId}"]`);
    if (inpEl) inpEl.value = String(qty);
  }

  const summary = getQueuedSummary(product, user);
  const linesEl = root.querySelector('#pd-bulk-lines');
  const piecesEl = root.querySelector('#pd-bulk-pieces');
  const totalEl = root.querySelector('#pd-bulk-total');
  const addBtn = root.querySelector('#pd-add-bulk');
  const clearBtn = root.querySelector('#pd-bulk-clear');

  if (linesEl) linesEl.textContent = String(summary.lines);
  if (piecesEl) piecesEl.textContent = String(summary.pieces);
  if (totalEl) totalEl.textContent = formatMoney(summary.total);
  if (addBtn) addBtn.disabled = summary.pieces === 0;
  if (clearBtn) clearBtn.hidden = summary.pieces === 0;

  const specBadge = root.querySelector(`[data-spec-var-badge="${escId}"]`);
  if (specBadge) {
    specBadge.hidden = qty <= 0;
    specBadge.textContent = `محدد ×${qty}`;
  }
}

function renderProductPage({ preserveSwatchScroll = false, preserveBulkScroll = false } = {}) {
  const root = document.getElementById('product-detail-root');
  const breadcrumb = document.getElementById('product-breadcrumb');
  if (!root) return;

  const prevSwatchScroll = preserveSwatchScroll
  ? root.querySelector('.swatch-grid')?.scrollTop || 0
  : 0;
  const prevBulkScroll = preserveBulkScroll
  ? root.querySelector('#pd-bulk-list')?.scrollTop || 0
  : 0;

  if (!currentProduct) {
    root.innerHTML = `
    <div class="card field">
    <h1>المنتج غير موجود</h1>
    <p class="text-sm text-muted">تعذّر العثور على المنتج المطلوب، ربما تم حذفه أو أن الرابط غير صحيح.</p>
    <div>
    <a href="./index.html#catalog" class="btn btn--primary btn--sm">العودة إلى الكتالوج</a>
    </div>
    </div>`;
    return;
  }

  const product = currentProduct;
  const { user } = getState();
  const canCart = canUseStorefrontCart(user);
  const canEdit = canEditProducts(user);
  const sum = getProductSummary(product, user);
  const attrs = product.attributes || [];
  const activeVariant =
  findMatchingVariant(product, pageState.selectedAttrs) || product.variants[0];
  const priceLabel = user?.tier === 'wholesale' ? 'سعر الجملة' : 'سعر المفرق';
  const summary = getQueuedSummary(product, user);

  document.title = `${product.name} | activeX`;

  if (breadcrumb) {
    breadcrumb.innerHTML = `
    <a href="./index.html">الرئيسية</a>
    <span aria-hidden="true">/</span>
    <a href="./index.html#catalog">المنتجات</a>
    <span aria-hidden="true">/</span>
    <span>${escapeHtml(product.category)}</span>
    <span aria-hidden="true">/</span>
    <strong aria-current="page">${escapeHtml(product.name)}</strong>
    `;
  }

  const galleryHtml = buildGalleryHtml(product, activeVariant);
  const q = pageState.filterQuery.trim().toLowerCase();

  const modeTabsHtml =
  !sum.isSingleVariant && canCart
  ? `
  <div class="mode-tabs" role="tablist" aria-label="طريقة الطلب">
  <button type="button" role="tab" class="mode-tabs__btn" data-pd-mode="single" aria-selected="${pageState.mode === 'single'}">
  اختيار فردي ومعاينة الصنف
  ${summary.pieces > 0 ? `<span class="badge badge--cream" style="margin-inline-start:0.25rem;">${summary.pieces}</span>` : ''}
  </button>
  <button type="button" role="tab" class="mode-tabs__btn" data-pd-mode="bulk" aria-selected="${pageState.mode === 'bulk'}">
  طلب متعدد الأصناف (جملة)
  </button>
  </div>`
  : '';

  let selectorBodyHtml = '';

  if (pageState.mode === 'single' || sum.isSingleVariant || !canCart) {
    const orderedAxes = [
      ...attrs.filter((a) => !a.parentKey),
      ...attrs.filter((a) => Boolean(a.parentKey))
    ];

    const axesHtml = orderedAxes
    .map((ax) => {
      const allOptions = getDistinctValuesForAxis(product, ax.key, pageState.selectedAttrs);
      if (allOptions.length === 0) return '';

      const parentAxis = ax.parentKey ? attrs.find((p) => p.key === ax.parentKey) : null;
      const parentHint =
      parentAxis && pageState.selectedAttrs[ax.parentKey]
      ? ` <span class="badge badge--cream">تابع لـ: ${escapeHtml(pageState.selectedAttrs[ax.parentKey])}</span>`
      : '';

      if (ax.displayType === 'swatch') {
        const filteredOpts = allOptions.filter((opt) => {
          const matchingVar = product.variants.find(
            (v) =>
            v.attributes?.[ax.key] === opt.value &&
            (!ax.parentKey || v.attributes?.[ax.parentKey] === pageState.selectedAttrs[ax.parentKey])
          );
          const inStock = isOptionInStock(product, ax.key, opt.value, pageState.selectedAttrs);
          if (pageState.onlyInStock && !inStock) return false;
          if (!q) return true;
          return (
            opt.value.toLowerCase().includes(q) ||
            (opt.colorCode || '').toLowerCase().includes(q) ||
            (matchingVar?.sku || '').toLowerCase().includes(q)
          );
        });

        return `
        <div class="attr-group">
        <div class="attr-group__label">
        <span>${escapeHtml(ax.label)} (${filteredOpts.length} / ${allOptions.length})${parentHint}</span>
        <span class="text-xs text-muted">المختار: <strong>${escapeHtml(pageState.selectedAttrs[ax.key] || '-')}</strong></span>
        </div>
        ${ax.description ? `<p class="attr-group__desc">${escapeHtml(ax.description)}</p>` : ''}
        <div class="flex-between">
        <input type="search" id="pd-swatch-search" class="input" style="max-inline-size: 20rem" value="${escapeHtml(pageState.filterQuery)}" placeholder="ابحث برقم الدرجة (7.1) أو اللون...">
        <label class="flex-gap text-xs" style="cursor:pointer">
        <input type="checkbox" id="pd-only-stock" ${pageState.onlyInStock ? 'checked' : ''}>
        <span>المتوفر فقط</span>
        </label>
        </div>
        <div class="swatch-grid" role="group" aria-label="${escapeHtml(ax.label)}">
        ${
          filteredOpts.length === 0
          ? '<p class="text-xs text-muted">لا توجد درجات مطابقة للبحث.</p>'
          : filteredOpts
          .map((opt) => {
            const selected = pageState.selectedAttrs[ax.key] === opt.value;
            const inStock = isOptionInStock(product, ax.key, opt.value, pageState.selectedAttrs);
            const queuedOptQty = getQueuedQtyForAxisOption(product, ax.key, opt.value, pageState.selectedAttrs);
            const vMatch = product.variants.find(
              (v) =>
              v.attributes?.[ax.key] === opt.value &&
              (!ax.parentKey || v.attributes?.[ax.parentKey] === pageState.selectedAttrs[ax.parentKey])
            );
            const displayName = opt.colorCode
            ? opt.value.replace(opt.colorCode, '').trim()
            : opt.value;
            return `
            <button type="button"
            class="swatch-card ${inStock ? '' : 'is-out'} ${queuedOptQty > 0 ? 'has-queued' : ''}"
            data-pd-pick-axis="${escapeHtml(ax.key)}"
            data-pd-pick-val="${escapeHtml(opt.value)}"
            aria-pressed="${selected}">
            ${queuedOptQty > 0 ? `<span class="swatch-card__qty-badge">×${queuedOptQty}</span>` : ''}
            ${
              vMatch?.image
              ? `<img class="swatch-card__thumb" src="${escapeHtml(vMatch.image)}" alt="${escapeHtml(opt.value)}" loading="lazy">`
              : `<span class="swatch-card__circle" style="background:${escapeHtml(opt.colorHex || '#888')}"></span>`
            }
            ${opt.colorCode ? `<span class="swatch-card__code">${escapeHtml(opt.colorCode)}</span>` : ''}
            <span class="swatch-card__name">${escapeHtml(displayName)}</span>
            <span class="badge ${inStock ? 'badge--success' : 'badge--danger'}" style="font-size:0.68rem">
            ${inStock ? `متوفر ${vMatch?.stock ?? ''}` : 'نفد'}
            </span>
            </button>`;
          })
          .join('')
        }
        </div>
        </div>`;
      }

      return `
      <div class="attr-group">
      <div class="attr-group__label">
      <span>${escapeHtml(ax.label)}${parentHint}</span>
      <span class="text-xs text-muted">${escapeHtml(pageState.selectedAttrs[ax.key] || '')}</span>
      </div>
      ${ax.description ? `<p class="attr-group__desc">${escapeHtml(ax.description)}</p>` : ''}
      <div class="attr-pills" role="group" aria-label="${escapeHtml(ax.label)}">
      ${allOptions
        .map((opt) => {
          const selected = pageState.selectedAttrs[ax.key] === opt.value;
          const inStock = isOptionInStock(product, ax.key, opt.value, pageState.selectedAttrs);
          const queuedOptQty = getQueuedQtyForAxisOption(product, ax.key, opt.value, pageState.selectedAttrs);
          return `
          <button type="button"
          class="attr-pill ${inStock ? '' : 'is-unavailable'} ${queuedOptQty > 0 ? 'has-queued' : ''}"
          data-pd-pick-axis="${escapeHtml(ax.key)}"
          data-pd-pick-val="${escapeHtml(opt.value)}"
          aria-pressed="${selected}">
          ${opt.image ? `<img class="attr-pill__thumb" src="${escapeHtml(opt.image)}" alt="">` : ''}
          <span>${escapeHtml(opt.value)}</span>
          ${queuedOptQty > 0 ? `<span class="attr-pill__qty">×${queuedOptQty}</span>` : ''}
          </button>`;
        })
        .join('')}
        </div>
        </div>`;
    })
    .join('');

    const unitPrice = activeVariant ? getVariantPrice(activeVariant, user) : 0;
    const canAddVariant = Boolean(canCart && activeVariant && activeVariant.stock > 0);
    const maxQty = activeVariant ? Math.max(0, activeVariant.stock) : 0;
    const minQty = sum.isSingleVariant ? 1 : 0;
    const activeQty = activeVariant
    ? Math.min(
      maxQty,
      sum.isSingleVariant
      ? Math.max(1, Number(pageState.selectedQuantities[activeVariant.id] || 1))
      : Number(pageState.selectedQuantities[activeVariant.id] || 0)
    )
    : 0;

    const addBtnDisabled = sum.isSingleVariant
    ? !canAddVariant
    : !(summary.pieces > 0 || canAddVariant);

    selectorBodyHtml = `
    ${axesHtml}
    <div class="selected-variant-box">
    <div class="flex-between">
    <div class="flex-gap">
    ${
      activeVariant?.image
      ? `<img class="selected-variant-preview-img" src="${escapeHtml(activeVariant.image)}" alt="${escapeHtml(activeVariant.label)}">`
      : activeVariant?.colorHex
      ? `<span class="swatch-dot" style="background:${escapeHtml(activeVariant.colorHex)}; inline-size:2rem; block-size:2rem"></span>`
      : ''
    }
    <div style="min-inline-size: 0;">
    <strong style="overflow-wrap: anywhere;">${escapeHtml(activeVariant?.label || 'العبوة الأساسية')}</strong>
    <div class="text-xs text-muted">
    SKU: ${escapeHtml(activeVariant?.sku || '-')} · التشغيلة: ${escapeHtml(activeVariant?.batchNumber || '-')} · الصلاحية: ${escapeHtml(activeVariant?.expiryDate || '-')}
    </div>
    </div>
    </div>
    <div>
    ${
      activeVariant && activeVariant.stock > 0
      ? `<span class="badge badge--success">✓ متوفر بالمخزون: ${activeVariant.stock}</span>`
      : `<span class="badge badge--danger">نفد المخزون لهذا الصنف</span>`
    }
    </div>
    </div>

    <div class="flex-between">
    <div>
    <span class="text-xs text-muted">${priceLabel}:</span>
    <div class="text-xl font-bold">${formatMoney(unitPrice)}</div>
    </div>
    ${
      canCart
      ? `
      <div class="flex-gap">
      <div class="qty-stepper" aria-label="تحديد الكمية لهذا الصنف">
      <button type="button" class="qty-stepper__btn" id="pd-qty-dec" ${!canAddVariant ? 'disabled' : ''} aria-label="إنقاص">-</button>
      <input type="number" id="pd-qty-input" class="qty-stepper__input" min="${minQty}" max="${Math.max(1, maxQty)}" value="${activeQty}" ${!canAddVariant ? 'disabled' : ''}>
      <button type="button" class="qty-stepper__btn" id="pd-qty-inc" ${!canAddVariant ? 'disabled' : ''} aria-label="زيادة">+</button>
      </div>
      <button type="button" id="pd-add-single" class="btn btn--primary btn--add-order" ${addBtnDisabled ? 'disabled' : ''}>إضافة الطلب</button>
      </div>`
      : canEdit
      ? `<a href="./product-editor.html?id=${encodeURIComponent(product.id)}" class="btn btn--primary btn--sm">تعديل المنتج في محرر المستودع</a>`
      : `<a href="./admin.html" class="btn btn--secondary btn--sm">الانتقال إلى لوحة الإدارة</a>`
    }
    </div>
    ${
      canCart
      ? `<p id="pd-active-qty-note" class="text-xs text-muted">
      ${
        activeQty > 0
        ? `محدد لهذا الصنف: ${activeQty} × ${formatMoney(unitPrice)} = ${formatMoney(activeQty * unitPrice)}`
        : 'اختر الكمية لهذا الصنف ثم انتقل لأي صنف آخر — سيحفظ التطبيق اختياراتك تلقائياً لإضافتها معاً.'
      }
      </p>`
      : ''
    }
    </div>
    ${
      !sum.isSingleVariant && canCart
      ? `<div id="pd-selection-tray-host">${buildSelectionTrayHtml(product, user, activeVariant)}</div>`
      : ''
    }
    `;
  } else {
    const primaryAxis = attrs.find((a) => !a.parentKey) || attrs[0];
    const quickFilterPills =
    primaryAxis && primaryAxis.displayType !== 'swatch'
    ? ['الكل', ...getDistinctValuesForAxis(product, primaryAxis.key).map((o) => o.value)]
    : [];

    const visibleVariants = product.variants.filter((v) => {
      if (pageState.onlyInStock && v.stock <= 0) return false;
      if (
        quickFilterPills.length > 0 &&
        pageState.bulkFilterAxisValue !== 'الكل' &&
        v.attributes?.[primaryAxis.key] !== pageState.bulkFilterAxisValue
      ) {
        return false;
      }
      if (!q) return true;
      return (
        v.label.toLowerCase().includes(q) ||
        v.sku.toLowerCase().includes(q) ||
        (v.colorCode || '').toLowerCase().includes(q)
      );
    });

    selectorBodyHtml = `
    <div class="flex-between">
    <input type="search" id="pd-bulk-search" class="input" style="max-inline-size: 20rem" value="${escapeHtml(pageState.filterQuery)}" placeholder="تصفية سريعة للأصناف بالاسم أو الكود...">
    <label class="flex-gap text-xs" style="cursor:pointer">
    <input type="checkbox" id="pd-bulk-only-stock" ${pageState.onlyInStock ? 'checked' : ''}>
    <span>المتوفر فقط</span>
    </label>
    </div>

    ${
      quickFilterPills.length > 0
      ? `<div class="attr-pills">
      ${quickFilterPills
        .map(
          (val) => `
          <button type="button" class="pill-btn" data-pd-bulk-axis="${escapeHtml(val)}" aria-pressed="${pageState.bulkFilterAxisValue === val}">
          ${escapeHtml(val)}
          </button>`
        )
        .join('')}
        </div>`
        : ''
    }

    <div class="bulk-list-wrap">
    <div id="pd-bulk-list" class="bulk-list" role="list" aria-label="قائمة الأصناف">
    ${
      visibleVariants.length === 0
      ? '<p class="text-xs text-muted" style="padding: 0.75rem;">لا توجد أصناف مطابقة للتصفية الحالية.</p>'
      : visibleVariants
      .map((v) => {
        const qty = Number(pageState.selectedQuantities[v.id] || 0);
        const price = getVariantPrice(v, user);
        const out = v.stock <= 0;
        const visualHtml = v.image
        ? `<img class="img-thumb-mini" src="${escapeHtml(v.image)}" alt="">`
        : v.colorHex
        ? `<span class="swatch-dot" style="background:${escapeHtml(v.colorHex)}; inline-size:1.5rem; block-size:1.5rem;"></span>`
        : '';

        return `
        <div class="bulk-row ${qty > 0 ? 'is-selected' : ''} ${out ? 'is-out' : ''}" data-pd-bulk-row="${escapeHtml(v.id)}" role="listitem">
        <div class="bulk-row__info">
        ${visualHtml ? `<div class="bulk-row__visual">${visualHtml}</div>` : ''}
        <div class="bulk-row__text">
        <div class="bulk-row__title">${escapeHtml(v.label)}</div>
        <div class="bulk-row__meta">
        <span>SKU: ${escapeHtml(v.sku)}</span>
        ${
          out
          ? '<span class="badge badge--danger">نفد</span>'
          : `<span class="badge badge--success">متوفر: ${v.stock}</span>`
        }
        </div>
        </div>
        </div>

        <div class="bulk-row__controls">
        <span class="bulk-row__price">${formatMoney(price)}</span>
        <div class="qty-stepper" aria-label="الكمية لـ ${escapeHtml(v.label)}">
        <button type="button" class="qty-stepper__btn" data-pd-bulk-dec="${escapeHtml(v.id)}" ${out ? 'disabled' : ''} aria-label="إنقاص">-</button>
        <input type="number" class="qty-stepper__input" data-pd-bulk-input="${escapeHtml(v.id)}" min="0" max="${v.stock}" value="${qty}" ${out ? 'disabled' : ''} aria-label="الكمية">
        <button type="button" class="qty-stepper__btn" data-pd-bulk-inc="${escapeHtml(v.id)}" ${out ? 'disabled' : ''} aria-label="زيادة">+</button>
        </div>
        </div>
        </div>`;
      })
      .join('')
    }
    </div>
    </div>

    <div class="bulk-footer">
    <div class="text-sm">
    تم تحديد <strong id="pd-bulk-lines">${summary.lines}</strong> أصناف (<strong id="pd-bulk-pieces">${summary.pieces}</strong> قطعة) ·
    الإجمالي: <strong id="pd-bulk-total" class="text-lg">${formatMoney(summary.total)}</strong>
    </div>
    <div class="flex-gap">
    <button type="button" id="pd-bulk-clear" class="btn btn--ghost btn--sm" ${summary.pieces === 0 ? 'hidden' : ''}>مسح الكل</button>
    <button type="button" id="pd-add-bulk" class="btn btn--primary btn--add-order" ${summary.pieces === 0 ? 'disabled' : ''}>إضافة الطلب</button>
    </div>
    </div>
    `;
  }

  root.innerHTML = `
  <div class="product-detail-grid">
  <div>${galleryHtml}</div>

  <div class="card field">
  <div class="flex-between">
  <div class="flex-gap">
  <span class="badge badge--cream">${escapeHtml(product.category)}</span>
  <span class="badge badge--muted">الرمز: ${escapeHtml(product.baseSku)}</span>
  </div>
  <div class="flex-gap">
  ${
    sum.totalStock <= 0
    ? '<span class="badge badge--danger">نفد بالكامل</span>'
    : `<span class="badge badge--success">✓ متوفر ${sum.inStockVariants}/${sum.variantCount} أصناف (${sum.totalStock} قطعة)</span>`
  }
  ${
    canEdit
    ? `<a href="./product-editor.html?id=${encodeURIComponent(product.id)}" class="btn btn--secondary btn--sm">تعديل المنتج</a>`
    : ''
  }
  </div>
  </div>

  <h1 class="text-xl">${escapeHtml(product.name)}</h1>
  <p class="text-sm text-muted">${escapeHtml(product.description || 'لا يوجد وصف إضافي لهذا المنتج.')}</p>

  <div class="product-specs-grid">
  <div class="spec-box">
  <span class="spec-box__label">نطاق السعر (${priceLabel})</span>
  <span class="spec-box__value">
  ${sum.hasPriceRange ? `${formatMoney(sum.minPrice)} — ${formatMoney(sum.maxPrice)}` : formatMoney(sum.minPrice)}
  </span>
  </div>
  <div class="spec-box">
  <span class="spec-box__label">عدد الأصناف الفرعية</span>
  <span class="spec-box__value">${sum.variantCount} صنف</span>
  </div>
  <div class="spec-box">
  <span class="spec-box__label">إجمالي الرصيد</span>
  <span class="spec-box__value">${sum.totalStock} قطعة</span>
  </div>
  <div class="spec-box">
  <span class="spec-box__label">محاور التصنيف</span>
  <span class="spec-box__value">${attrs.length ? attrs.map((a) => escapeHtml(a.label)).join(' ← ') : 'صنف واحد'}</span>
  </div>
  </div>

  ${modeTabsHtml}
  ${selectorBodyHtml}
  </div>
  </div>

  <section class="card mt-md">
  <div class="flex-between">
  <div>
  <h2 class="section-heading text-lg">البيانات التفصيلية لجميع الأصناف الفرعية (${product.variants.length})</h2>
  <p class="text-xs text-muted mt-xs">انقر على "معاينة واختيار" لأي صنف لعرض صورته الخاصة وتحديده مباشرة في الأعلى مع الحفاظ على الكميات المحددة.</p>
  </div>
  </div>

  <div class="bulk-list-wrap mt-md">
  <div class="bulk-list bulk-list--unbounded" role="list" aria-label="تفاصيل الأصناف الفرعية">
  ${product.variants
    .map((v) => {
      const isCurrent = activeVariant?.id === v.id;
      const qVal = Number(pageState.selectedQuantities[v.id] || 0);
      const visualHtml = v.image
      ? `<img class="img-thumb-mini" src="${escapeHtml(v.image)}" alt="">`
      : v.colorHex
      ? `<span class="swatch-dot" style="background:${escapeHtml(v.colorHex)}; inline-size:1.45rem; block-size:1.45rem;"></span>`
      : '';

      return `
      <div class="bulk-row ${isCurrent ? 'is-selected' : ''} ${v.stock <= 0 ? 'is-out' : ''}" role="listitem">
      <div class="bulk-row__info">
      ${visualHtml ? `<div class="bulk-row__visual">${visualHtml}</div>` : ''}
      <div class="bulk-row__text">
      <div class="bulk-row__title">${escapeHtml(v.label)}</div>
      <div class="bulk-row__meta">
      <span>SKU: ${escapeHtml(v.sku)}</span>
      <span>· التشغيلة: ${escapeHtml(v.batchNumber || '-')}</span>
      <span>· الصلاحية: ${escapeHtml(v.expiryDate || '-')}</span>
      </div>
      </div>
      </div>

      <div class="bulk-row__controls">
      <span class="badge badge--cream" data-spec-var-badge="${escapeHtml(v.id)}" ${qVal <= 0 ? 'hidden' : ''}>محدد ×${qVal}</span>
      ${
        v.stock <= 0
        ? '<span class="badge badge--danger">نفد</span>'
        : `<span class="badge badge--success">متوفر ${v.stock}</span>`
      }
      <span class="bulk-row__price">${formatMoney(getVariantPrice(v, user))}</span>
      <button type="button" class="btn ${isCurrent ? 'btn--primary' : 'btn--secondary'} btn--sm" data-select-variant-id="${escapeHtml(v.id)}">
      ${isCurrent ? 'مُحدد حالياً' : 'معاينة واختيار'}
      </button>
      </div>
      </div>`;
    })
    .join('')}
    </div>
    </div>
    </section>
    `;

    if (preserveSwatchScroll) {
      const sw = root.querySelector('.swatch-grid');
      if (sw) sw.scrollTop = prevSwatchScroll;
    }
    if (preserveBulkScroll) {
      const bl = root.querySelector('#pd-bulk-list');
      if (bl) bl.scrollTop = prevBulkScroll;
    }

    bindProductPageEvents(root, product, activeVariant);
}

function bindProductPageEvents(root, product, activeVariant) {
  const isSimple = (product.variants?.length || 0) <= 1;

  root.querySelectorAll('[data-pd-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pageState.mode = btn.dataset.pdMode;
      renderProductPage();
    });
  });

  root.querySelectorAll('[data-select-variant-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = product.variants.find((item) => item.id === btn.dataset.selectVariantId);
      if (!v) return;
      pageState.mode = 'single';
      pageState.selectedAttrs = reconcileSelectedAttrs(product, { ...(v.attributes || {}) });
      renderProductPage({ preserveSwatchScroll: true });
      root.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  const searchEl = root.querySelector('#pd-swatch-search');
  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      const pos = e.target.selectionStart;
      pageState.filterQuery = e.target.value;
      renderProductPage();
      const nextEl = document.getElementById('pd-swatch-search');
      if (nextEl) {
        nextEl.focus();
        nextEl.setSelectionRange(pos, pos);
      }
    });
  }

  root.querySelector('#pd-only-stock')?.addEventListener('change', (e) => {
    pageState.onlyInStock = e.target.checked;
    renderProductPage();
  });

  root.querySelectorAll('[data-pd-pick-axis]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pageState.selectedAttrs[btn.dataset.pdPickAxis] = btn.dataset.pdPickVal;
      pageState.selectedAttrs = reconcileSelectedAttrs(product, pageState.selectedAttrs);
      renderProductPage({ preserveSwatchScroll: true });
    });
  });

  const maxQty = activeVariant ? Math.max(0, activeVariant.stock) : 0;
  const minQty = isSimple ? 1 : 0;

  const setActiveVariantQty = (nextVal, { syncInput = true } = {}) => {
    if (!activeVariant || activeVariant.stock <= 0) return;
    const clamped = Math.max(minQty, Math.min(maxQty, Number(nextVal) || 0));
    if (clamped > 0) {
      pageState.selectedQuantities[activeVariant.id] = clamped;
    } else {
      delete pageState.selectedQuantities[activeVariant.id];
    }
    if (syncInput) {
      const qtyInp = root.querySelector('#pd-qty-input');
      if (qtyInp) qtyInp.value = String(clamped);
    }
    syncSingleModeSelectionUI(root, product, activeVariant);
  };

  root.querySelector('#pd-qty-dec')?.addEventListener('click', () => {
    const cur = Number(pageState.selectedQuantities[activeVariant?.id] || (isSimple ? 1 : 0));
    setActiveVariantQty(cur - 1);
  });

  root.querySelector('#pd-qty-inc')?.addEventListener('click', () => {
    const cur = Number(pageState.selectedQuantities[activeVariant?.id] || (isSimple ? 1 : 0));
    setActiveVariantQty(cur + 1);
  });

  root.querySelector('#pd-qty-input')?.addEventListener('input', (e) => {
    setActiveVariantQty(e.target.value, { syncInput: false });
  });

  root.querySelector('#pd-qty-input')?.addEventListener('change', (e) => {
    setActiveVariantQty(e.target.value, { syncInput: true });
  });

  bindSelectionTrayEvents(root, product, activeVariant);

  root.querySelector('#pd-add-single')?.addEventListener('click', async () => {
    const { user } = getState();
    const summary = getQueuedSummary(product, user);

    let entries = [];
    if (isSimple) {
      if (!activeVariant || activeVariant.stock <= 0) return;
      const qty = Math.max(1, Number(pageState.selectedQuantities[activeVariant.id] || 1));
      entries = [{ productId: product.id, variantId: activeVariant.id, qty }];
    } else if (summary.entries.length > 0) {
      entries = summary.entries.map(({ variant, qty }) => ({
        productId: product.id,
        variantId: variant.id,
        qty
      }));
    } else if (activeVariant && activeVariant.stock > 0) {
      entries = [{ productId: product.id, variantId: activeVariant.id, qty: 1 }];
    } else {
      return;
    }

    const ok = await addEntriesToCart(entries);
    if (ok) {
      if (isSimple && activeVariant) {
        pageState.selectedQuantities = { [activeVariant.id]: 1 };
      } else {
        pageState.selectedQuantities = {};
      }
      await renderCart();
      renderProductPage({ preserveSwatchScroll: true });
      showToast(
        entries.length > 1
        ? `تمت إضافة ${entries.length} أصناف فرعية إلى السلة بنجاح`
        : `تمت إضافة "${activeVariant?.label || product.name}" (×${entries[0].qty}) إلى السلة`,
                'success'
      );
    }
  });

  const bulkSearch = root.querySelector('#pd-bulk-search');
  if (bulkSearch) {
    bulkSearch.addEventListener('input', (e) => {
      const pos = e.target.selectionStart;
      pageState.filterQuery = e.target.value;
      renderProductPage();
      const nextEl = document.getElementById('pd-bulk-search');
      if (nextEl) {
        nextEl.focus();
        nextEl.setSelectionRange(pos, pos);
      }
    });
  }

  root.querySelector('#pd-bulk-only-stock')?.addEventListener('change', (e) => {
    pageState.onlyInStock = e.target.checked;
    renderProductPage();
  });

  root.querySelectorAll('[data-pd-bulk-axis]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pageState.bulkFilterAxisValue = btn.dataset.pdBulkAxis;
      renderProductPage();
    });
  });

  const bulkListEl = root.querySelector('#pd-bulk-list');
  bulkListEl?.addEventListener('click', (e) => {
    const incBtn = e.target.closest('[data-pd-bulk-inc]');
    if (incBtn) {
      const vid = incBtn.dataset.pdBulkInc;
      const v = product.variants.find((x) => x.id === vid);
      if (!v || v.stock <= 0) return;
      const next = Math.min(v.stock, Number(pageState.selectedQuantities[vid] || 0) + 1);
      pageState.selectedQuantities[vid] = next;
      syncBulkRowAndFooterUI(root, product, vid, { syncInputValue: true });
      return;
    }

    const decBtn = e.target.closest('[data-pd-bulk-dec]');
    if (decBtn) {
      const vid = decBtn.dataset.pdBulkDec;
      const next = Math.max(0, Number(pageState.selectedQuantities[vid] || 0) - 1);
      if (next > 0) pageState.selectedQuantities[vid] = next;
      else delete pageState.selectedQuantities[vid];
      syncBulkRowAndFooterUI(root, product, vid, { syncInputValue: true });
    }
  });

  bulkListEl?.addEventListener('input', (e) => {
    const inp = e.target.closest('[data-pd-bulk-input]');
    if (!inp) return;
    const vid = inp.dataset.pdBulkInput;
    const v = product.variants.find((x) => x.id === vid);
    if (!v) return;
    const next = Math.max(0, Math.min(v.stock, parseInt(inp.value, 10) || 0));
    if (next > 0) pageState.selectedQuantities[vid] = next;
    else delete pageState.selectedQuantities[vid];
    syncBulkRowAndFooterUI(root, product, vid, { syncInputValue: false });
  });

  bulkListEl?.addEventListener('change', (e) => {
    const inp = e.target.closest('[data-pd-bulk-input]');
    if (!inp) return;
    const vid = inp.dataset.pdBulkInput;
    const v = product.variants.find((x) => x.id === vid);
    if (!v) return;
    const next = Math.max(0, Math.min(v.stock, parseInt(inp.value, 10) || 0));
    if (next > 0) pageState.selectedQuantities[vid] = next;
    else delete pageState.selectedQuantities[vid];
    syncBulkRowAndFooterUI(root, product, vid, { syncInputValue: true });
  });

  root.querySelector('#pd-bulk-clear')?.addEventListener('click', () => {
    const affected = Object.keys(pageState.selectedQuantities);
    pageState.selectedQuantities = {};
    for (const vid of affected) {
      syncBulkRowAndFooterUI(root, product, vid, { syncInputValue: true });
    }
    showToast('تم مسح جميع الكميات المحددة');
  });

  root.querySelector('#pd-add-bulk')?.addEventListener('click', async () => {
    const entries = Object.entries(pageState.selectedQuantities)
    .filter(([, qVal]) => Number(qVal) > 0)
    .map(([variantId, qty]) => ({ productId: product.id, variantId, qty: Number(qty) }));
    if (entries.length === 0) return;
    const ok = await addEntriesToCart(entries);
    if (ok) {
      pageState.selectedQuantities = {};
      await renderCart();
      renderProductPage({ preserveBulkScroll: true });
      showToast(`تمت إضافة ${entries.length} أصناف فرعية إلى السلة بنجاح`, 'success');
    }
  });
}

async function renderRelatedProducts() {
  const section = document.getElementById('related-section');
  const grid = document.getElementById('related-products-grid');
  if (!section || !grid || !currentProduct) return;

  const all = await api.getProducts();
  const related = all
  .filter((p) => p.id !== currentProduct.id)
  .sort((a, b) => (a.category === currentProduct.category ? -1 : b.category === currentProduct.category ? 1 : 0))
  .slice(0, 3);

  if (related.length === 0) {
    section.hidden = true;
    return;
  }

  const { user } = getState();
  const canCart = canUseStorefrontCart(user);
  const priceTierLabel = user?.tier === 'wholesale' ? 'سعر الجملة' : 'سعر المفرق';

  section.hidden = false;
  grid.innerHTML = related
  .map((p) => {
    const sum = getProductSummary(p, user);
    const isOut = sum.totalStock <= 0;
    const detailUrl = `./product.html?id=${encodeURIComponent(p.id)}`;
    const singleVariant = p.variants?.[0];
    const priceHtml = sum.hasPriceRange
    ? `<strong class="text-base">من ${formatMoney(sum.minPrice)} إلى ${formatMoney(sum.maxPrice)}</strong>`
    : `<strong class="text-lg">${formatMoney(sum.minPrice)}</strong>`;

    const footerHtml = canCart
    ? `
    <div class="product-card__footer">
    <div class="product-card__actions">
    ${
      sum.isSingleVariant
      ? `
      <button type="button" class="btn btn--primary btn--sm btn--add-order" data-rel-quick-add="${escapeHtml(p.id)}" ${isOut ? 'disabled' : ''}>إضافة الطلب</button>
      <div class="qty-stepper" aria-label="الكمية">
      <button type="button" class="qty-stepper__btn" data-rel-qty-dec ${isOut ? 'disabled' : ''} aria-label="إنقاص">-</button>
      <input type="number" class="qty-stepper__input" data-rel-qty-input min="1" max="${Math.max(1, singleVariant?.stock || 1)}" value="1" ${isOut ? 'disabled' : ''} aria-label="الكمية">
      <button type="button" class="qty-stepper__btn" data-rel-qty-inc ${isOut ? 'disabled' : ''} aria-label="زيادة">+</button>
      </div>`
      : `
      <button type="button" class="btn btn--primary btn--sm btn--add-order" data-rel-open-variants="${escapeHtml(p.id)}" ${isOut ? 'disabled' : ''}>إضافة الطلب</button>`
    }
    </div>
    </div>`
    : '';

    return `
    <div class="product-card-wrap">
    <article class="product-card" aria-label="${escapeHtml(p.name)}">
    <div class="product-card__visual ${p.image ? 'has-image' : ''}">
    <span class="badge badge--cream product-card__cat">${escapeHtml(p.category)}</span>
    ${
      !sum.isSingleVariant
      ? `<span class="badge badge--muted product-card__variants-count">${sum.variantCount} صنف</span>`
      : `<span class="badge badge--muted product-card__variants-count">${sum.totalStock} قطعة</span>`
    }
    ${
      p.image
      ? `<img class="product-card__img" src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" loading="lazy">`
      : `<span class="product-card__emoji" aria-hidden="true">${escapeHtml(p.emoji || '🧴')}</span>`
    }
    </div>
    <div class="product-card__body">
    <div class="flex-between">
    ${isOut ? '<span class="badge badge--danger">نفد المخزون</span>' : '<span class="badge badge--success">✓ متوفر بالمخزون</span>'}
    <span class="text-xs text-muted">SKU: ${escapeHtml(p.baseSku)}</span>
    </div>
    <h3 class="product-card__title">
    <a href="${detailUrl}" class="product-card__link">${escapeHtml(p.name)}</a>
    </h3>
    <p class="text-xs text-muted product-card__desc">${escapeHtml(p.description || '')}</p>
    <div class="product-card__price-line">
    <span class="text-xs text-muted">${priceTierLabel}:</span>
    ${priceHtml}
    </div>
    ${footerHtml}
    </div>
    </article>
    </div>`;
  })
  .join('');
}

async function bootstrapProductPage() {
  registerServiceWorker();
  initNetworkIndicator();
  initPWAInstall();

  const yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  await api.init();

  const params = new URLSearchParams(window.location.search);
  const productId = params.get('id');
  const initialVariantId = params.get('variant') || '';

  if (productId) {
    currentProduct = await api.getProductById(productId);
  }
  if (!currentProduct && !productId) {
    const all = await api.getProducts();
    currentProduct = all[0] || null;
  }

  if (currentProduct) {
    initPageStateForProduct(currentProduct, initialVariantId);
  }

  const refreshAll = async () => {
    if (currentProduct) {
      currentProduct = await api.getProductById(currentProduct.id);
    }
    updateHeaderForUser();
    renderProductPage();
    await Promise.all([
      renderCart(),
                      renderRelatedProducts(),
                      renderGlobalStockConflictBanner()
    ]);
  };

  await setupStorefrontAuth(refreshAll);

  bindCatalogEvents();

  window.addEventListener('activex:sync-completed', refreshAll);
  window.addEventListener('activex:stock-conflict', refreshAll);

  const relatedGrid = document.getElementById('related-products-grid');
  relatedGrid?.addEventListener('click', async (e) => {
    const qtyInput = e.target.closest('[data-rel-qty-input]');
    if (qtyInput) {
      e.stopPropagation();
      return;
    }

    const qtyInc = e.target.closest('[data-rel-qty-inc]');
    if (qtyInc) {
      e.preventDefault();
      e.stopPropagation();
      const inp = qtyInc.parentElement?.querySelector('[data-rel-qty-input]');
      if (inp) {
        const max = Number(inp.max || 999);
        inp.value = String(Math.min(max, (Number(inp.value) || 1) + 1));
      }
      return;
    }

    const qtyDec = e.target.closest('[data-rel-qty-dec]');
    if (qtyDec) {
      e.preventDefault();
      e.stopPropagation();
      const inp = qtyDec.parentElement?.querySelector('[data-rel-qty-input]');
      if (inp) {
        inp.value = String(Math.max(1, (Number(inp.value) || 1) - 1));
      }
      return;
    }

    const openVarBtn = e.target.closest('[data-rel-open-variants]');
    if (openVarBtn) {
      e.preventDefault();
      e.stopPropagation();
      await openVariantModal(openVarBtn.dataset.relOpenVariants);
      return;
    }

    const quickBtn = e.target.closest('[data-rel-quick-add]');
    if (quickBtn) {
      e.preventDefault();
      e.stopPropagation();
      const prod = await api.getProductById(quickBtn.dataset.relQuickAdd);
      const variant = prod?.variants?.[0];
      if (!prod || !variant || variant.stock <= 0) return;

      const card = quickBtn.closest('.product-card');
      const qtyEl = card?.querySelector('[data-rel-qty-input]');
      const qty = Math.max(1, Math.min(variant.stock, Number(qtyEl?.value) || 1));

      const ok = await addEntriesToCart([{ productId: prod.id, variantId: variant.id, qty }]);
      if (ok) {
        if (qtyEl) qtyEl.value = '1';
        await renderCart();
        showToast(`تمت إضافة "${prod.name}" (×${qty}) إلى السلة`, 'success');
      }
    }
  });

  await refreshAll();
}

bootstrapProductPage();
