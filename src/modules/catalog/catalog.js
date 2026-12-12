import { api } from '../../core/api.js';
import {
  getState,
  setState,
  formatMoney,
    escapeHtml,
    showToast,
    getStockConflictAlert,
    clearStockConflictAlert
} from '../../core/store.js';
import {
  canUseStorefrontCart,
  canCompleteCheckout,
  canEditProducts,
  promptLoginModal
} from '../auth/auth.js';
import {
  getProductSummary,
  getVariantPrice,
  getDistinctValuesForAxis,
  reconcileSelectedAttrs,
  findMatchingVariant,
  isOptionInStock,
  productMatchesSearch
} from '../../core/variants.js';

const PAGE_SIZE = 12; // Max 12 products per page
let currentPage = 1;

/**
 * Inspects current cart items against live product stock and returns any conflicts.
 */
export async function findCartStockConflicts(productsOverride = null) {
  const { cart } = getState();
  if (!cart || cart.length === 0) return [];

  const products = productsOverride || (await api.getProducts());
  const prodMap = new Map(products.map((p) => [p.id, p]));
  const conflicts = [];

  for (const entry of cart) {
    const prod = prodMap.get(entry.productId);
    const variant = prod?.variants.find((v) => v.id === entry.variantId) || prod?.variants?.[0];
    const available = variant ? Math.max(0, Number(variant.stock || 0)) : 0;
    const requested = Number(entry.qty || 0);

    if (!prod || !variant || available < requested) {
      conflicts.push({
        productId: entry.productId,
        variantId: entry.variantId,
        name: prod?.name || 'منتج غير متوفر',
        variantLabel: variant?.label || '',
        requested,
        available
      });
    }
  }
  return conflicts;
}

/**
 * Renders the top Stock Conflict Banner whenever offline items became out-of-stock upon reconnecting.
 */
export async function renderGlobalStockConflictBanner(onCartUpdated) {
  const host = document.getElementById('global-stock-conflict-host');
  if (!host) return;

  const storedAlert = getStockConflictAlert();
  const liveConflicts = await findCartStockConflicts();

  if (!storedAlert && liveConflicts.length === 0) {
    host.hidden = true;
    host.innerHTML = '';
    return;
  }

  const items = liveConflicts.length > 0 ? liveConflicts : storedAlert?.items || [];
  if (items.length === 0) {
    clearStockConflictAlert();
    host.hidden = true;
    host.innerHTML = '';
    return;
  }

  host.hidden = false;
  host.innerHTML = `
  <div class="stock-conflict-banner" role="alert">
  <div class="flex-between">
  <div>
  <strong>تنبيه هام: نفدت كمية بعض المنتجات في سلة مشترياتك</strong>
  <p class="text-xs mt-xs">
  ${
    storedAlert?.source === 'offline_order'
    ? 'بعد عودة الاتصال بالخادم، تبيّن أن بعض المنتجات في طلبك المحفوظ قد نفدت من المستودع. تم إيقاف إتمام الطلب وإعادة الأصناف لسلة المشتريات — يرجى إزالة المنتج غير المتوفر أو تعديل كميته للمتابعة.'
    : 'بعض المنتجات الموجودة في سلة مشترياتك لم تعد متوفرة بالكمية المطلوبة في المستودع. لا يمكن إتمام الطلب قبل إزالة المنتج غير المتوفر أو تعديل كميته.'
  }
  </p>
  </div>
  <button type="button" class="btn btn--danger btn--sm" id="global-fix-cart-btn">
  إزالة / تعديل الأصناف غير المتوفرة تلقائياً
  </button>
  </div>
  <div class="stock-conflict-list">
  ${items
    .map(
      (it) => `
      <div class="stock-conflict-item">
      <div>
      <strong>${escapeHtml(it.name)}</strong>
      ${it.variantLabel ? `<span class="text-muted"> — ${escapeHtml(it.variantLabel)}</span>` : ''}
      <span class="badge badge--danger" style="margin-inline-start: 0.35rem;">
      ${it.available <= 0 ? 'نفد من المستودع' : `المتوفر حالياً: ${it.available} (طلبت ${it.requested})`}
      </span>
      </div>
      <button type="button" class="btn btn--danger btn--sm"
      data-remove-conflict-item="${escapeHtml(`${it.productId}::${it.variantId}`)}">
      إزالة من السلة
      </button>
      </div>`
    )
    .join('')}
    </div>
    </div>
    `;

    host.querySelectorAll('[data-remove-conflict-item]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [pid, vid] = btn.dataset.removeConflictItem.split('::');
        const nextCart = getState().cart.filter(
          (c) => !(c.productId === pid && c.variantId === vid)
        );
        setState({ cart: nextCart });
        const remaining = await findCartStockConflicts();
        if (remaining.length === 0) clearStockConflictAlert();
        await renderCart();
        await renderGlobalStockConflictBanner(onCartUpdated);
        onCartUpdated?.();
        showToast('تمت إزالة المنتج غير المتوفر من السلة', 'success');
      });
    });

    host.querySelector('#global-fix-cart-btn')?.addEventListener('click', async () => {
      const products = await api.getProducts();
      const prodMap = new Map(products.map((p) => [p.id, p]));
      const cleaned = [];

      for (const entry of getState().cart) {
        const prod = prodMap.get(entry.productId);
        const variant = prod?.variants.find((v) => v.id === entry.variantId) || prod?.variants?.[0];
        const available = variant ? Math.max(0, Number(variant.stock || 0)) : 0;
        if (available <= 0) continue;
        cleaned.push({ ...entry, qty: Math.min(available, entry.qty) });
      }

      setState({ cart: cleaned });
      clearStockConflictAlert();
      await renderCart();
      await renderGlobalStockConflictBanner(onCartUpdated);
      onCartUpdated?.();
      showToast('تم تحديث سلة المشتريات وإزالة المنتجات غير المتوفرة بنجاح', 'success');
    });
}

/**
 * Adds items to cart while enforcing role permissions and live warehouse stock.
 */
async function addItemsToCart(entriesToAdd) {
  const { user, cart } = getState();
  if (!canUseStorefrontCart(user)) {
    return false;
  }

  const products = await api.getProducts();
  const productMap = new Map(products.map((p) => [p.id, p]));
  const nextCart = [...cart];
  let clampedAny = false;
  let addedAny = false;

  for (const { productId, variantId, qty } of entriesToAdd) {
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

function renderPagination(totalItems, totalPages, startIdx, endIdx) {
  const nav = document.getElementById('catalog-pagination');
  if (!nav) return;

  if (totalPages <= 1) {
    nav.hidden = true;
    nav.innerHTML = '';
    return;
  }

  nav.hidden = false;
  const pageButtons = [];
  for (let p = 1; p <= totalPages; p++) {
    pageButtons.push(`
    <button type="button"
    class="pagination__btn"
    data-catalog-page="${p}"
    aria-current="${p === currentPage ? 'page' : 'false'}"
    aria-label="الصفحة ${p}">
    ${p}
    </button>
    `);
  }

  nav.innerHTML = `
  <span class="pagination__info">
  عرض المنتجات ${startIdx + 1}–${endIdx} من إجمالي ${totalItems} منتج (صفحة ${currentPage} من ${totalPages})
  </span>
  <div class="pagination__pages">
  <button type="button" class="pagination__btn" data-catalog-page="${currentPage - 1}" ${currentPage <= 1 ? 'disabled' : ''}>
  السابق
  </button>
  ${pageButtons.join('')}
  <button type="button" class="pagination__btn" data-catalog-page="${currentPage + 1}" ${currentPage >= totalPages ? 'disabled' : ''}>
  التالي
  </button>
  </div>
  `;
}

export async function renderCatalog() {
  const grid = document.getElementById('product-grid');
  const filtersEl = document.getElementById('category-filters');
  const countBadge = document.getElementById('catalog-count-badge');
  if (!grid || !filtersEl) return;

  grid.setAttribute('aria-busy', 'true');
  const products = await api.getProducts();
  const { user, activeCategory, searchQuery } = getState();
  const canCart = canUseStorefrontCart(user);
  const canEdit = canEditProducts(user);

  const categories = ['الكل', ...new Set(products.map((p) => p.category))];
  filtersEl.innerHTML = categories
  .map(
    (cat) => `
    <button type="button" class="pill-btn" data-category="${escapeHtml(cat)}" aria-pressed="${cat === activeCategory}">
    ${escapeHtml(cat)}
    </button>`
  )
  .join('');

  const filtered = products
  .filter((p) => activeCategory === 'الكل' || p.category === activeCategory)
  .map((p) => ({ product: p, match: productMatchesSearch(p, searchQuery) }))
  .filter((x) => x.match.matched);

  const totalItems = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;

  const startIdx = (currentPage - 1) * PAGE_SIZE;
  const endIdx = Math.min(totalItems, startIdx + PAGE_SIZE);
  const pageItems = filtered.slice(startIdx, endIdx);

  if (countBadge) {
    countBadge.textContent =
    totalItems === 0
    ? '0 منتج'
    : totalPages > 1
    ? `عرض ${startIdx + 1}–${endIdx} من ${totalItems} منتج`
    : `عرض ${totalItems} منتج`;
  }

  if (totalItems === 0) {
    grid.innerHTML = `<div class="card"><p class="text-muted">لا توجد منتجات أو درجات مطابقة لبحثك حالياً.</p></div>`;
    renderPagination(0, 1, 0, 0);
    grid.setAttribute('aria-busy', 'false');
    return;
  }

  const priceTierLabel = user?.tier === 'wholesale' ? 'سعر الجملة' : 'سعر المفرق';

  grid.innerHTML = pageItems
  .map(({ product: p, match }) => {
    const sum = getProductSummary(p, user);
    const isOut = sum.totalStock <= 0;
    const detailUrl = `./product.html?id=${encodeURIComponent(p.id)}`;
    const singleVariant = p.variants?.[0];

    const stockBadge = isOut
    ? `<span class="badge badge--danger">نفد المخزون</span>`
    : sum.inStockVariants < sum.variantCount
    ? `<span class="badge badge--success">✓ متوفر (${sum.inStockVariants}/${sum.variantCount} صنف)</span>`
    : `<span class="badge badge--success">✓ متوفر بالمخزون</span>`;

    const priceHtml = sum.hasPriceRange
    ? `<strong class="text-base">من ${formatMoney(sum.minPrice)} إلى ${formatMoney(sum.maxPrice)}</strong>`
    : `<strong class="text-lg">${formatMoney(sum.minPrice)}</strong>`;

    let previewHtml = '';
    if (sum.hasSwatch) {
      previewHtml = `
      <div class="product-card__preview" aria-label="معاينة التدرجات اللونية">
      ${sum.swatchPreview
        .map(
          (v) =>
          `<span class="swatch-dot" style="background:${escapeHtml(v.colorHex)}" title="${escapeHtml(v.label)}"></span>`
        )
        .join('')}
        ${sum.extraSwatchCount > 0 ? `<span class="badge badge--muted">+${sum.extraSwatchCount} درجة</span>` : ''}
        </div>`;
    } else if (sum.axisCounts.length > 0) {
      previewHtml = `
      <div class="product-card__preview">
      ${sum.axisCounts
        .map((ax) => `<span class="badge badge--muted">${ax.count} ${escapeHtml(ax.label)}</span>`)
        .join('')}
        </div>`;
    }

    const searchMatchNote =
    searchQuery.trim() && match.variantMatchCount > 0 && !sum.isSingleVariant
    ? `<span class="badge badge--cream">تطابق في ${match.variantMatchCount} أصناف فرعية</span>`
    : '';

    let footerHtml = '';
    if (canCart) {
      const actionsHtml = sum.isSingleVariant
      ? `
      <button type="button" class="btn btn--primary btn--sm btn--add-order" data-quick-add-single="${escapeHtml(p.id)}" ${isOut ? 'disabled' : ''}>إضافة الطلب</button>
      <div class="qty-stepper" aria-label="الكمية">
      <button type="button" class="qty-stepper__btn" data-card-qty-dec ${isOut ? 'disabled' : ''} aria-label="إنقاص">-</button>
      <input type="number" class="qty-stepper__input" data-card-qty-input min="1" max="${Math.max(1, singleVariant?.stock || 1)}" value="1" ${isOut ? 'disabled' : ''} aria-label="الكمية">
      <button type="button" class="qty-stepper__btn" data-card-qty-inc ${isOut ? 'disabled' : ''} aria-label="زيادة">+</button>
      </div>`
      : `
      <button type="button" class="btn btn--primary btn--sm btn--add-order" data-open-variants="${escapeHtml(p.id)}" ${isOut ? 'disabled' : ''}>إضافة الطلب</button>`;

      footerHtml = `
      <div class="product-card__footer">
      <div class="product-card__actions">
      ${actionsHtml}
      </div>
      </div>`;
    } else if (canEdit) {
      footerHtml = `
      <div class="product-card__footer">
      <div class="product-card__actions">
      <a href="./product-editor.html?id=${encodeURIComponent(p.id)}" class="btn btn--secondary btn--sm">تعديل بيانات المنتج</a>
      </div>
      </div>`;
    }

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
    ${stockBadge}
    <span class="text-xs text-muted">SKU: ${escapeHtml(p.baseSku)}</span>
    </div>
    <h3 class="product-card__title">
    <a href="${detailUrl}" class="product-card__link">${escapeHtml(p.name)}</a>
    </h3>
    <p class="text-xs text-muted product-card__desc">${escapeHtml(p.description || '')}</p>
    ${previewHtml}
    ${searchMatchNote}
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

  renderPagination(totalItems, totalPages, startIdx, endIdx);
  grid.setAttribute('aria-busy', 'false');
}

/**
 * SMART VARIANT SELECTOR MODAL (Fixed-label "إضافة الطلب" buttons)
 */
export async function openVariantModal(productId, initialSearch = '') {
  const modal = document.getElementById('variant-modal');
  const titleEl = document.getElementById('variant-modal-title');
  const subEl = document.getElementById('variant-modal-subtitle');
  const bodyEl = document.getElementById('variant-modal-body');
  if (!modal || !bodyEl) return;

  const product = await api.getProductById(productId);
  if (!product) return;

  const { user } = getState();
  const canCart = canUseStorefrontCart(user);
  const sum = getProductSummary(product, user);
  const priceLabel = user?.tier === 'wholesale' ? 'سعر الجملة' : 'سعر المفرق';

  titleEl.textContent = product.name;
  subEl.textContent = `${product.category} · ${sum.variantCount} أصناف فرعية · التسعير المفعّل: ${priceLabel}`;

  const firstInStock = product.variants.find((v) => v.stock > 0) || product.variants[0];
  const modalState = {
    mode: user?.tier === 'wholesale' && sum.variantCount >= 6 ? 'bulk' : 'single',
    selectedAttrs: reconcileSelectedAttrs(product, { ...(firstInStock?.attributes || {}) }),
    filterQuery: initialSearch || '',
    onlyInStock: false,
    bulkFilterAxisValue: 'الكل',
    selectedQuantities: {}
  };

  function getQueuedSummary() {
    let lines = 0;
    let pieces = 0;
    let total = 0;
    const entries = [];
    for (const v of product.variants || []) {
      const qty = Number(modalState.selectedQuantities[v.id] || 0);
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

  function getQueuedQtyForAxisOption(axisKey, optionVal) {
    const axis = (product.attributes || []).find((a) => a.key === axisKey);
    let total = 0;
    for (const v of product.variants || []) {
      const qty = Number(modalState.selectedQuantities[v.id] || 0);
      if (qty <= 0) continue;
      if (v.attributes?.[axisKey] !== optionVal) continue;
      if (axis?.parentKey && modalState.selectedAttrs[axis.parentKey]) {
        if (v.attributes?.[axis.parentKey] !== modalState.selectedAttrs[axis.parentKey]) continue;
      }
      total += qty;
    }
    return total;
  }

  function buildTrayHtml(activeVariant) {
    const summary = getQueuedSummary();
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
    <button type="button" class="btn btn--ghost btn--sm" id="vm-clear-queued">مسح التحديد</button>
    </div>
    <div class="selection-tray__chips" role="list">
    ${summary.entries
      .map(({ variant: v, qty }) => {
        const isCurrent = activeVariant?.id === v.id;
        return `
        <span class="selection-chip" role="listitem" style="${isCurrent ? 'border-color: var(--color-primary); background: var(--color-primary-soft);' : ''}">
        <button type="button" class="selection-chip__jump" data-vm-jump-queued="${escapeHtml(v.id)}">
        ${v.colorHex ? `<span class="swatch-dot swatch-dot--sm" style="background:${escapeHtml(v.colorHex)}"></span>` : ''}
        <span>${escapeHtml(v.label)}</span>
        <span class="badge badge--cream" style="padding-block: 0.05rem;">×${qty}</span>
        </button>
        <button type="button" class="selection-chip__remove" data-vm-remove-queued="${escapeHtml(v.id)}" aria-label="إزالة">&times;</button>
        </span>`;
      })
      .join('')}
      </div>
      </div>
      `;
  }

  function bindTrayEvents(activeVariant) {
    bodyEl.querySelector('#vm-clear-queued')?.addEventListener('click', () => {
      modalState.selectedQuantities = {};
      const inp = bodyEl.querySelector('#vm-qty-input');
      if (inp) inp.value = '0';
      syncModalSingleUI(activeVariant);
    });

    bodyEl.querySelectorAll('[data-vm-remove-queued]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vid = btn.dataset.vmRemoveQueued;
        delete modalState.selectedQuantities[vid];
        if (activeVariant && activeVariant.id === vid) {
          const inp = bodyEl.querySelector('#vm-qty-input');
          if (inp) inp.value = '0';
        }
        syncModalSingleUI(activeVariant);
      });
    });

    bodyEl.querySelectorAll('[data-vm-jump-queued]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = product.variants.find((item) => item.id === btn.dataset.vmJumpQueued);
        if (!v) return;
        modalState.selectedAttrs = reconcileSelectedAttrs(product, { ...(v.attributes || {}) });
        renderModalContent({ preserveSwatchScroll: true });
      });
    });
  }

  function syncModalSingleUI(activeVariant) {
    const summary = getQueuedSummary();
    const curQty = activeVariant ? Number(modalState.selectedQuantities[activeVariant.id] || 0) : 0;
    const unitPrice = activeVariant ? getVariantPrice(activeVariant, user) : 0;

    bodyEl.querySelectorAll('[data-pick-axis]').forEach((btn) => {
      const axKey = btn.dataset.pickAxis;
      const val = btn.dataset.pickVal;
      const qOpt = getQueuedQtyForAxisOption(axKey, val);
      btn.classList.toggle('has-queued', qOpt > 0);
      const isSwatch = btn.classList.contains('swatch-card');
      const cls = isSwatch ? 'swatch-card__qty-badge' : 'attr-pill__qty';
      let badge = btn.querySelector(`.${cls}`);
      if (qOpt > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = cls;
          btn.appendChild(badge);
        }
        badge.textContent = `×${qOpt}`;
      } else if (badge) {
        badge.remove();
      }
    });

    const noteEl = bodyEl.querySelector('#vm-active-qty-note');
    if (noteEl && activeVariant) {
      noteEl.textContent =
      curQty > 0
      ? `محدد لهذا الصنف: ${curQty} × ${formatMoney(unitPrice)} = ${formatMoney(curQty * unitPrice)}`
      : 'اختر الكمية ثم انتقل لأي صنف آخر — يتم حفظ جميع اختياراتك لإضافتها دفعة واحدة.';
    }

    const trayHost = bodyEl.querySelector('#vm-selection-tray-host');
    if (trayHost) {
      trayHost.innerHTML = buildTrayHtml(activeVariant);
      bindTrayEvents(activeVariant);
    }

    const addBtn = bodyEl.querySelector('#vm-add-single');
    if (addBtn) {
      const canAddOne = Boolean(activeVariant && activeVariant.stock > 0);
      addBtn.disabled = !(summary.pieces > 0 || canAddOne);
    }
  }

  function syncModalBulkRowUI(variantId, { syncInputValue = true } = {}) {
    const qty = Number(modalState.selectedQuantities[variantId] || 0);
    const escId = CSS.escape(variantId);

    const rowEl = bodyEl.querySelector(`[data-vm-bulk-row="${escId}"]`);
    if (rowEl) rowEl.classList.toggle('is-selected', qty > 0);

    if (syncInputValue) {
      const inpEl = bodyEl.querySelector(`[data-bulk-input="${escId}"]`);
      if (inpEl) inpEl.value = String(qty);
    }

    const summary = getQueuedSummary();
    const linesEl = bodyEl.querySelector('#vm-bulk-lines');
    const piecesEl = bodyEl.querySelector('#vm-bulk-pieces');
    const totalEl = bodyEl.querySelector('#vm-bulk-total');
    const addBtn = bodyEl.querySelector('#vm-add-bulk');
    const clearBtn = bodyEl.querySelector('#vm-bulk-clear');

    if (linesEl) linesEl.textContent = String(summary.lines);
    if (piecesEl) piecesEl.textContent = String(summary.pieces);
    if (totalEl) totalEl.textContent = formatMoney(summary.total);
    if (addBtn) addBtn.disabled = summary.pieces === 0;
    if (clearBtn) clearBtn.hidden = summary.pieces === 0;
  }

  function renderModalContent({ preserveSwatchScroll = false } = {}) {
    const prevSwatchScroll = preserveSwatchScroll
    ? bodyEl.querySelector('.swatch-grid')?.scrollTop || 0
    : 0;

    const attrs = product.attributes || [];
    const activeVariant = findMatchingVariant(product, modalState.selectedAttrs) || product.variants[0];
    const q = modalState.filterQuery.trim().toLowerCase();
    const detailHref = `./product.html?id=${encodeURIComponent(product.id)}${activeVariant ? `&variant=${encodeURIComponent(activeVariant.id)}` : ''}`;
    const summary = getQueuedSummary();

    const headerBarHtml = `
    <div class="flex-between">
    <div class="mode-tabs" role="tablist" aria-label="طريقة الاختيار" style="flex: 1 1 16rem;">
    <button type="button" role="tab" class="mode-tabs__btn" data-vm-mode="single" aria-selected="${modalState.mode === 'single'}">
    اختيار فردي مرئي
    ${summary.pieces > 0 ? `<span class="badge badge--cream" style="margin-inline-start:0.25rem;">${summary.pieces}</span>` : ''}
    </button>
    <button type="button" role="tab" class="mode-tabs__btn" data-vm-mode="bulk" aria-selected="${modalState.mode === 'bulk'}">
    طلب متعدد الأصناف (جملة)
    </button>
    </div>
    <a href="${detailHref}" class="btn btn--secondary btn--sm">صفحة المنتج الكاملة</a>
    </div>`;

    if (modalState.mode === 'single') {
      const orderedAxes = [
        ...attrs.filter((a) => !a.parentKey),
        ...attrs.filter((a) => Boolean(a.parentKey))
      ];

      const axesHtml = orderedAxes
      .map((ax) => {
        const allOptions = getDistinctValuesForAxis(product, ax.key, modalState.selectedAttrs);
        if (allOptions.length === 0) return '';

        const parentAxis = ax.parentKey ? attrs.find((p) => p.key === ax.parentKey) : null;
        const parentHint =
        parentAxis && modalState.selectedAttrs[ax.parentKey]
        ? ` <span class="badge badge--cream">تابع لـ: ${escapeHtml(modalState.selectedAttrs[ax.parentKey])}</span>`
        : '';

        if (ax.displayType === 'swatch') {
          const filteredOpts = allOptions.filter((opt) => {
            const matchingVar = product.variants.find(
              (v) =>
              v.attributes?.[ax.key] === opt.value &&
              (!ax.parentKey || v.attributes?.[ax.parentKey] === modalState.selectedAttrs[ax.parentKey])
            );
            const inStock = isOptionInStock(product, ax.key, opt.value, modalState.selectedAttrs);
            if (modalState.onlyInStock && !inStock) return false;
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
          <span class="text-xs text-muted">المختار: <strong>${escapeHtml(modalState.selectedAttrs[ax.key] || '-')}</strong></span>
          </div>
          ${ax.description ? `<p class="attr-group__desc">${escapeHtml(ax.description)}</p>` : ''}
          <div class="flex-between">
          <input type="search" id="vm-swatch-search" class="input" style="max-inline-size: 22rem" value="${escapeHtml(modalState.filterQuery)}" placeholder="ابحث برقم الدرجة (مثل 7.1) أو اللون...">
          <label class="flex-gap text-xs" style="cursor:pointer">
          <input type="checkbox" id="vm-only-stock" ${modalState.onlyInStock ? 'checked' : ''}>
          <span>عرض المتوفر فقط</span>
          </label>
          </div>
          <div class="swatch-grid" role="group" aria-label="${escapeHtml(ax.label)}">
          ${
            filteredOpts.length === 0
            ? '<p class="text-xs text-muted">لا توجد درجات مطابقة للبحث.</p>'
            : filteredOpts
            .map((opt) => {
              const selected = modalState.selectedAttrs[ax.key] === opt.value;
              const inStock = isOptionInStock(product, ax.key, opt.value, modalState.selectedAttrs);
              const qOpt = getQueuedQtyForAxisOption(ax.key, opt.value);
              const vMatch = product.variants.find(
                (v) =>
                v.attributes?.[ax.key] === opt.value &&
                (!ax.parentKey || v.attributes?.[ax.parentKey] === modalState.selectedAttrs[ax.parentKey])
              );
              const displayName = opt.colorCode
              ? opt.value.replace(opt.colorCode, '').trim()
              : opt.value;
              return `
              <button type="button"
              class="swatch-card ${inStock ? '' : 'is-out'} ${qOpt > 0 ? 'has-queued' : ''}"
              data-pick-axis="${escapeHtml(ax.key)}"
              data-pick-val="${escapeHtml(opt.value)}"
              aria-pressed="${selected}">
              ${qOpt > 0 ? `<span class="swatch-card__qty-badge">×${qOpt}</span>` : ''}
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
        <span class="text-xs text-muted">${escapeHtml(modalState.selectedAttrs[ax.key] || '')}</span>
        </div>
        ${ax.description ? `<p class="attr-group__desc">${escapeHtml(ax.description)}</p>` : ''}
        <div class="attr-pills" role="group" aria-label="${escapeHtml(ax.label)}">
        ${allOptions
          .map((opt) => {
            const selected = modalState.selectedAttrs[ax.key] === opt.value;
            const inStock = isOptionInStock(product, ax.key, opt.value, modalState.selectedAttrs);
            const qOpt = getQueuedQtyForAxisOption(ax.key, opt.value);
            return `
            <button type="button"
            class="attr-pill ${inStock ? '' : 'is-unavailable'} ${qOpt > 0 ? 'has-queued' : ''}"
            data-pick-axis="${escapeHtml(ax.key)}"
            data-pick-val="${escapeHtml(opt.value)}"
            aria-pressed="${selected}">
            ${opt.image ? `<img class="attr-pill__thumb" src="${escapeHtml(opt.image)}" alt="">` : ''}
            <span>${escapeHtml(opt.value)}</span>
            ${qOpt > 0 ? `<span class="attr-pill__qty">×${qOpt}</span>` : ''}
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
      const activeQty = activeVariant
      ? Math.min(maxQty, Number(modalState.selectedQuantities[activeVariant.id] || 0))
      : 0;
      const previewImg = activeVariant?.image || product.image || '';
      const addBtnDisabled = !(summary.pieces > 0 || canAddVariant);

      bodyEl.innerHTML = `
      ${headerBarHtml}
      ${axesHtml}
      <div class="selected-variant-box">
      <div class="flex-between">
      <div class="flex-gap">
      ${
        previewImg
        ? `<img class="selected-variant-preview-img" src="${escapeHtml(previewImg)}" alt="${escapeHtml(activeVariant?.label || product.name)}">`
        : activeVariant?.colorHex
        ? `<span class="swatch-dot" style="background:${escapeHtml(activeVariant.colorHex)}; inline-size:1.8rem; block-size:1.8rem"></span>`
        : ''
      }
      <div style="min-inline-size: 0;">
      <strong style="overflow-wrap: anywhere;">${escapeHtml(activeVariant?.label || 'غير متوفر')}</strong>
      <div class="text-xs text-muted">
      SKU: ${escapeHtml(activeVariant?.sku || '-')} · الصلاحية: ${escapeHtml(activeVariant?.expiryDate || '-')}
      </div>
      </div>
      </div>
      <div>
      ${
        activeVariant && activeVariant.stock > 0
        ? `<span class="badge badge--success">✓ متوفر: ${activeVariant.stock}</span>`
        : `<span class="badge badge--danger">نفد المخزون</span>`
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
        <div class="qty-stepper" aria-label="تحديد الكمية">
        <button type="button" class="qty-stepper__btn" id="vm-qty-dec" ${!canAddVariant ? 'disabled' : ''} aria-label="إنقاص">-</button>
        <input type="number" id="vm-qty-input" class="qty-stepper__input" min="0" max="${Math.max(1, maxQty)}" value="${activeQty}" ${!canAddVariant ? 'disabled' : ''}>
        <button type="button" class="qty-stepper__btn" id="vm-qty-inc" ${!canAddVariant ? 'disabled' : ''} aria-label="زيادة">+</button>
        </div>
        <button type="button" id="vm-add-single" class="btn btn--primary btn--add-order" ${addBtnDisabled ? 'disabled' : ''}>إضافة الطلب</button>
        </div>`
        : ''
      }
      </div>
      ${
        canCart
        ? `<p id="vm-active-qty-note" class="text-xs text-muted">
        ${
          activeQty > 0
          ? `محدد لهذا الصنف: ${activeQty} × ${formatMoney(unitPrice)} = ${formatMoney(activeQty * unitPrice)}`
          : 'اختر الكمية ثم انتقل لأي صنف آخر — يتم حفظ جميع اختياراتك لإضافتها دفعة واحدة.'
        }
        </p>`
        : ''
      }
      </div>
      ${canCart ? `<div id="vm-selection-tray-host">${buildTrayHtml(activeVariant)}</div>` : ''}
      `;

      if (preserveSwatchScroll) {
        const sw = bodyEl.querySelector('.swatch-grid');
        if (sw) sw.scrollTop = prevSwatchScroll;
      }

      const searchEl = bodyEl.querySelector('#vm-swatch-search');
      if (searchEl) {
        searchEl.addEventListener('input', (e) => {
          const pos = e.target.selectionStart;
          modalState.filterQuery = e.target.value;
          renderModalContent();
          const newEl = bodyEl.querySelector('#vm-swatch-search');
          if (newEl) {
            newEl.focus();
            newEl.setSelectionRange(pos, pos);
          }
        });
      }

      bodyEl.querySelector('#vm-only-stock')?.addEventListener('change', (e) => {
        modalState.onlyInStock = e.target.checked;
        renderModalContent();
      });

      bodyEl.querySelectorAll('[data-pick-axis]').forEach((btn) => {
        btn.addEventListener('click', () => {
          modalState.selectedAttrs[btn.dataset.pickAxis] = btn.dataset.pickVal;
          modalState.selectedAttrs = reconcileSelectedAttrs(product, modalState.selectedAttrs);
          renderModalContent({ preserveSwatchScroll: true });
        });
      });

      const setModalActiveQty = (nextVal, { syncInput = true } = {}) => {
        if (!activeVariant || activeVariant.stock <= 0) return;
        const clamped = Math.max(0, Math.min(maxQty, Number(nextVal) || 0));
        if (clamped > 0) modalState.selectedQuantities[activeVariant.id] = clamped;
        else delete modalState.selectedQuantities[activeVariant.id];
        if (syncInput) {
          const inp = bodyEl.querySelector('#vm-qty-input');
          if (inp) inp.value = String(clamped);
        }
        syncModalSingleUI(activeVariant);
      };

      bodyEl.querySelector('#vm-qty-dec')?.addEventListener('click', () => {
        const cur = Number(modalState.selectedQuantities[activeVariant?.id] || 0);
        setModalActiveQty(cur - 1);
      });
      bodyEl.querySelector('#vm-qty-inc')?.addEventListener('click', () => {
        const cur = Number(modalState.selectedQuantities[activeVariant?.id] || 0);
        setModalActiveQty(cur + 1);
      });
      bodyEl.querySelector('#vm-qty-input')?.addEventListener('input', (e) => {
        setModalActiveQty(e.target.value, { syncInput: false });
      });
      bodyEl.querySelector('#vm-qty-input')?.addEventListener('change', (e) => {
        setModalActiveQty(e.target.value, { syncInput: true });
      });

      bindTrayEvents(activeVariant);

      bodyEl.querySelector('#vm-add-single')?.addEventListener('click', async () => {
        const curSummary = getQueuedSummary();
        let entries = [];
        if (curSummary.entries.length > 0) {
          entries = curSummary.entries.map(({ variant, qty }) => ({
            productId: product.id,
            variantId: variant.id,
            qty
          }));
        } else if (activeVariant && activeVariant.stock > 0) {
          entries = [{ productId: product.id, variantId: activeVariant.id, qty: 1 }];
        } else {
          return;
        }

        const ok = await addItemsToCart(entries);
        if (ok) {
          await renderCart();
          showToast(
            entries.length > 1
            ? `تمت إضافة ${entries.length} أصناف فرعية إلى السلة بنجاح`
            : `تمت إضافة "${activeVariant?.label || product.name}" (×${entries[0].qty}) إلى السلة`,
                    'success'
          );
          modal.close();
        }
      });
    } else {
      const primaryAxis = attrs.find((a) => !a.parentKey) || attrs[0];
      const quickFilterPills =
      primaryAxis && primaryAxis.displayType !== 'swatch'
      ? ['الكل', ...getDistinctValuesForAxis(product, primaryAxis.key).map((o) => o.value)]
      : [];

      const visibleVariants = product.variants.filter((v) => {
        if (modalState.onlyInStock && v.stock <= 0) return false;
        if (
          quickFilterPills.length > 0 &&
          modalState.bulkFilterAxisValue !== 'الكل' &&
          v.attributes?.[primaryAxis.key] !== modalState.bulkFilterAxisValue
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

      bodyEl.innerHTML = `
      ${headerBarHtml}
      <div class="flex-between">
      <input type="search" id="vm-bulk-search" class="input" style="max-inline-size: 22rem" value="${escapeHtml(modalState.filterQuery)}" placeholder="تصفية سريعة للأصناف بالاسم أو الكود...">
      <label class="flex-gap text-xs" style="cursor:pointer">
      <input type="checkbox" id="vm-bulk-only-stock" ${modalState.onlyInStock ? 'checked' : ''}>
      <span>المتوفر فقط</span>
      </label>
      </div>

      ${
        quickFilterPills.length > 0
        ? `<div class="attr-pills">
        ${quickFilterPills
          .map(
            (val) => `
            <button type="button" class="pill-btn" data-bulk-axis-filter="${escapeHtml(val)}" aria-pressed="${modalState.bulkFilterAxisValue === val}">
            ${escapeHtml(val)}
            </button>`
          )
          .join('')}
          </div>`
          : ''
      }

      <div class="bulk-list-wrap">
      <div id="vm-bulk-list" class="bulk-list" role="list" aria-label="قائمة الأصناف">
      ${
        visibleVariants.length === 0
        ? '<p class="text-xs text-muted" style="padding: 0.75rem;">لا توجد أصناف مطابقة للتصفية الحالية.</p>'
        : visibleVariants
        .map((v) => {
          const qty = Number(modalState.selectedQuantities[v.id] || 0);
          const price = getVariantPrice(v, user);
          const out = v.stock <= 0 || !canCart;
          const visualHtml = v.image
          ? `<img class="img-thumb-mini" src="${escapeHtml(v.image)}" alt="">`
          : v.colorHex
          ? `<span class="swatch-dot" style="background:${escapeHtml(v.colorHex)}; inline-size:1.5rem; block-size:1.5rem;"></span>`
          : '';

          return `
          <div class="bulk-row ${qty > 0 ? 'is-selected' : ''} ${v.stock <= 0 ? 'is-out' : ''}" data-vm-bulk-row="${escapeHtml(v.id)}" role="listitem">
          <div class="bulk-row__info">
          ${visualHtml ? `<div class="bulk-row__visual">${visualHtml}</div>` : ''}
          <div class="bulk-row__text">
          <div class="bulk-row__title">${escapeHtml(v.label)}</div>
          <div class="bulk-row__meta">
          <span>SKU: ${escapeHtml(v.sku)}</span>
          ${
            v.stock <= 0
            ? '<span class="badge badge--danger">نفد المخزون</span>'
            : `<span class="badge badge--success">متوفر: ${v.stock}</span>`
          }
          </div>
          </div>
          </div>

          <div class="bulk-row__controls">
          <span class="bulk-row__price">${formatMoney(price)}</span>
          ${
            canCart
            ? `
            <div class="qty-stepper" aria-label="الكمية لـ ${escapeHtml(v.label)}">
            <button type="button" class="qty-stepper__btn" data-bulk-dec="${escapeHtml(v.id)}" ${out ? 'disabled' : ''} aria-label="إنقاص">-</button>
            <input type="number" class="qty-stepper__input" data-bulk-input="${escapeHtml(v.id)}" min="0" max="${v.stock}" value="${qty}" ${out ? 'disabled' : ''}>
            <button type="button" class="qty-stepper__btn" data-bulk-inc="${escapeHtml(v.id)}" ${out ? 'disabled' : ''} aria-label="زيادة">+</button>
            </div>`
            : ''
          }
          </div>
          </div>`;
        })
        .join('')
      }
      </div>
      </div>

      ${
        canCart
        ? `
        <div class="bulk-footer">
        <div class="text-sm">
        تم تحديد <strong id="vm-bulk-lines">${summary.lines}</strong> أصناف (<strong id="vm-bulk-pieces">${summary.pieces}</strong> قطعة) ·
        الإجمالي: <strong id="vm-bulk-total" class="text-lg">${formatMoney(summary.total)}</strong>
        </div>
        <div class="flex-gap">
        <button type="button" id="vm-bulk-clear" class="btn btn--ghost btn--sm" ${summary.pieces === 0 ? 'hidden' : ''}>مسح الكل</button>
        <button type="button" id="vm-add-bulk" class="btn btn--primary btn--add-order" ${summary.pieces === 0 ? 'disabled' : ''}>إضافة الطلب</button>
        </div>
        </div>`
        : ''
      }
      `;

      const bulkSearch = bodyEl.querySelector('#vm-bulk-search');
      if (bulkSearch) {
        bulkSearch.addEventListener('input', (e) => {
          const pos = e.target.selectionStart;
          modalState.filterQuery = e.target.value;
          renderModalContent();
          const newEl = bodyEl.querySelector('#vm-bulk-search');
          if (newEl) {
            newEl.focus();
            newEl.setSelectionRange(pos, pos);
          }
        });
      }

      bodyEl.querySelector('#vm-bulk-only-stock')?.addEventListener('change', (e) => {
        modalState.onlyInStock = e.target.checked;
        renderModalContent();
      });

      bodyEl.querySelectorAll('[data-bulk-axis-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          modalState.bulkFilterAxisValue = btn.dataset.bulkAxisFilter;
          renderModalContent();
        });
      });

      const bulkListEl = bodyEl.querySelector('#vm-bulk-list');
      bulkListEl?.addEventListener('click', (e) => {
        const incBtn = e.target.closest('[data-bulk-inc]');
        if (incBtn) {
          const vid = incBtn.dataset.bulkInc;
          const v = product.variants.find((x) => x.id === vid);
          if (!v || v.stock <= 0) return;
          modalState.selectedQuantities[vid] = Math.min(
            v.stock,
            Number(modalState.selectedQuantities[vid] || 0) + 1
          );
          syncModalBulkRowUI(vid, { syncInputValue: true });
          return;
        }

        const decBtn = e.target.closest('[data-bulk-dec]');
        if (decBtn) {
          const vid = decBtn.dataset.bulkDec;
          const next = Math.max(0, Number(modalState.selectedQuantities[vid] || 0) - 1);
          if (next > 0) modalState.selectedQuantities[vid] = next;
          else delete modalState.selectedQuantities[vid];
          syncModalBulkRowUI(vid, { syncInputValue: true });
        }
      });

      bulkListEl?.addEventListener('input', (e) => {
        const inp = e.target.closest('[data-bulk-input]');
        if (!inp) return;
        const vid = inp.dataset.bulkInput;
        const v = product.variants.find((x) => x.id === vid);
        if (!v) return;
        const next = Math.max(0, Math.min(v.stock, parseInt(inp.value, 10) || 0));
        if (next > 0) modalState.selectedQuantities[vid] = next;
        else delete modalState.selectedQuantities[vid];
        syncModalBulkRowUI(vid, { syncInputValue: false });
      });

      bulkListEl?.addEventListener('change', (e) => {
        const inp = e.target.closest('[data-bulk-input]');
        if (!inp) return;
        const vid = inp.dataset.bulkInput;
        const v = product.variants.find((x) => x.id === vid);
        if (!v) return;
        const next = Math.max(0, Math.min(v.stock, parseInt(inp.value, 10) || 0));
        if (next > 0) modalState.selectedQuantities[vid] = next;
        else delete modalState.selectedQuantities[vid];
        syncModalBulkRowUI(vid, { syncInputValue: true });
      });

      bodyEl.querySelector('#vm-bulk-clear')?.addEventListener('click', () => {
        const affected = Object.keys(modalState.selectedQuantities);
        modalState.selectedQuantities = {};
        for (const vid of affected) {
          syncModalBulkRowUI(vid, { syncInputValue: true });
        }
      });

      bodyEl.querySelector('#vm-add-bulk')?.addEventListener('click', async () => {
        const entries = Object.entries(modalState.selectedQuantities)
        .filter(([, qVal]) => Number(qVal) > 0)
        .map(([variantId, qty]) => ({ productId: product.id, variantId, qty: Number(qty) }));
        if (entries.length === 0) return;
        const ok = await addItemsToCart(entries);
        if (ok) {
          await renderCart();
          showToast(`تمت إضافة ${entries.length} أصناف فرعية إلى السلة بنجاح`, 'success');
          modal.close();
        }
      });
    }

    bodyEl.querySelectorAll('[data-vm-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        modalState.mode = btn.dataset.vmMode;
        renderModalContent();
      });
    });
  }

  renderModalContent();
  modal.showModal();
}

/**
 * Clean Side Cart Renderer:
 * - Shows items, live stock conflicts, total, and "إتمام الشراء" button ONLY
 * - Payment method and coupon are handled strictly inside the checkout page (orders.html)
 */
export async function renderCart() {
  const { cart, user } = getState();
  const countEl = document.getElementById('cart-count');
  const itemsEl = document.getElementById('cart-items');
  const totalEl = document.getElementById('cart-total');
  const checkoutBtn = document.getElementById('checkout-btn');
  const stockWarnEl = document.getElementById('cart-stock-warning');
  const loginHintEl = document.getElementById('cart-login-hint');

  const canCart = canUseStorefrontCart(user);
  const totalQty = cart.reduce((s, i) => s + i.qty, 0);
  if (countEl) countEl.textContent = String(totalQty);
  if (!itemsEl) return;

  const products = await api.getProducts();
  const productMap = new Map(products.map((p) => [p.id, p]));
  const conflicts = await findCartStockConflicts(products);
  const hasStockConflict = conflicts.length > 0;

  if (cart.length === 0) {
    itemsEl.innerHTML = `<p class="text-muted text-sm">السلة فارغة حالياً. أضف منتجات من الكتالوج للبدء.</p>`;
    if (totalEl) totalEl.textContent = formatMoney(0);
    if (stockWarnEl) stockWarnEl.hidden = true;
    if (loginHintEl) loginHintEl.hidden = true;
    if (checkoutBtn) {
      checkoutBtn.hidden = !canCart;
      checkoutBtn.disabled = true;
      checkoutBtn.textContent = 'إتمام الشراء';
    }
    return;
  }

  let total = 0;
  itemsEl.innerHTML = cart
  .map((entry) => {
    const prod = productMap.get(entry.productId);
    const variant = prod?.variants.find((v) => v.id === entry.variantId) || prod?.variants?.[0];
    const key = `${entry.productId}::${entry.variantId}`;

    if (!prod || !variant) {
      return `
      <div class="cart-item is-conflict">
      <div class="flex-between">
      <strong class="text-sm">منتج لم يعد متوفراً</strong>
      <button type="button" class="btn btn--danger btn--sm" data-cart-remove="${escapeHtml(key)}" aria-label="حذف الصنف">إزالة</button>
      </div>
      <span class="badge badge--danger" style="justify-self: start;">غير متوفر في المستودع — يرجى إزالته للمتابعة</span>
      </div>`;
    }

    const unitPrice = getVariantPrice(variant, user);
    const lineTotal = unitPrice * entry.qty;
    total += lineTotal;
    const thumb = variant.image || prod.image || '';
    const available = Math.max(0, Number(variant.stock || 0));
    const isConflict = available < entry.qty;
    const atMax = entry.qty >= available;

    return `
    <div class="cart-item ${isConflict ? 'is-conflict' : ''}">
    <div class="flex-between">
    <div class="flex-gap" style="flex: 1; min-inline-size: 0;">
    ${thumb ? `<img class="img-thumb-mini" src="${escapeHtml(thumb)}" alt="">` : ''}
    <strong class="text-sm" style="overflow-wrap: anywhere;">${escapeHtml(prod.name)}</strong>
    </div>
    <button type="button" class="btn btn--danger btn--sm" data-cart-remove="${escapeHtml(key)}" aria-label="حذف الصنف">&times;</button>
    </div>
    <div class="flex-gap text-xs text-muted">
    ${variant.colorHex ? `<span class="swatch-dot swatch-dot--sm" style="background:${escapeHtml(variant.colorHex)}"></span>` : ''}
    <span>${escapeHtml(variant.label)}</span>
    <span>(${escapeHtml(variant.sku)})</span>
    </div>
    ${
      isConflict
      ? `<div class="flex-between">
      <span class="badge badge--danger">
      ${available <= 0 ? 'نفد من المستودع — يرجى إزالته' : `المتوفر حالياً ${available} فقط (طلبت ${entry.qty})`}
      </span>
      ${
        available > 0
        ? `<button type="button" class="btn btn--secondary btn--sm" data-cart-clamp="${escapeHtml(key)}" data-max-qty="${available}">تعديل إلى ${available}</button>`
        : ''
      }
      </div>`
      : ''
    }
    <div class="flex-between">
    <span class="text-xs font-bold">${formatMoney(unitPrice)} × ${entry.qty} = ${formatMoney(lineTotal)}</span>
    <div class="flex-gap">
    <button type="button" class="btn btn--secondary btn--sm" data-cart-dec="${escapeHtml(key)}" aria-label="إنقاص">-</button>
    <span class="font-bold text-sm">${entry.qty}</span>
    <button type="button" class="btn btn--secondary btn--sm" data-cart-inc="${escapeHtml(key)}" ${atMax ? 'disabled' : ''} aria-label="زيادة">+</button>
    </div>
    </div>
    </div>`;
  })
  .join('');

  if (totalEl) totalEl.textContent = formatMoney(total);

  if (stockWarnEl) {
    stockWarnEl.hidden = !hasStockConflict;
    if (hasStockConflict) {
      stockWarnEl.innerHTML = `
      <strong>لا يمكن إتمام الشراء حالياً</strong>
      <span>يوجد منتج أو أكثر في السلة قد نفدت كميته من المستودع — يرجى إزالته أو تعديل كميته أولاً.</span>
      `;
    }
  }

  if (loginHintEl) {
    loginHintEl.hidden = Boolean(user) || hasStockConflict;
  }

  if (checkoutBtn) {
    checkoutBtn.hidden = !canCart;
    checkoutBtn.disabled = !canCart || cart.length === 0 || hasStockConflict;
    checkoutBtn.textContent = 'إتمام الشراء';
  }
}

export function bindCatalogEvents() {
  const filtersEl = document.getElementById('category-filters');
  const searchForm = document.getElementById('product-search-form');
  const searchInput = document.getElementById('search-input');
  const grid = document.getElementById('product-grid');
  const paginationEl = document.getElementById('catalog-pagination');
  const drawer = document.getElementById('cart-drawer');
  const backdrop = document.getElementById('drawer-backdrop');
  const cartToggle = document.getElementById('cart-toggle');
  const cartClose = document.getElementById('cart-close');
  const cartItemsEl = document.getElementById('cart-items');
  const checkoutBtn = document.getElementById('checkout-btn');
  const variantModal = document.getElementById('variant-modal');

  variantModal?.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => variantModal.close());
  });

  const toggleDrawer = (open) => {
    if (!drawer || !backdrop) return;
    drawer.hidden = !open;
    backdrop.hidden = !open;
    cartToggle?.setAttribute('aria-expanded', String(open));
    if (open) {
      renderCart();
      cartClose?.focus();
    }
  };

  cartToggle?.addEventListener('click', () => toggleDrawer(true));
  cartClose?.addEventListener('click', () => toggleDrawer(false));
  backdrop?.addEventListener('click', () => toggleDrawer(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drawer && !drawer.hidden) toggleDrawer(false);
  });

    filtersEl?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-category]');
      if (!btn) return;
      currentPage = 1;
      setState({ activeCategory: btn.dataset.category });
      renderCatalog();
    });

    searchForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth' });
    });

    searchInput?.addEventListener('input', (e) => {
      currentPage = 1;
      setState({ searchQuery: e.target.value });
      renderCatalog();
    });

    paginationEl?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-catalog-page]');
      if (!btn || btn.disabled) return;
      const nextPage = Number(btn.dataset.catalogPage);
      if (!Number.isFinite(nextPage) || nextPage === currentPage) return;
      currentPage = nextPage;
      renderCatalog();
      document.getElementById('catalog')?.scrollIntoView({ behavior: 'smooth' });
    });

    grid?.addEventListener('click', async (e) => {
      const qtyInput = e.target.closest('[data-card-qty-input]');
      if (qtyInput) {
        e.stopPropagation();
        return;
      }

      const qtyInc = e.target.closest('[data-card-qty-inc]');
      if (qtyInc) {
        e.preventDefault();
        e.stopPropagation();
        const inp = qtyInc.parentElement?.querySelector('[data-card-qty-input]');
        if (inp) {
          const max = Number(inp.max || 999);
          inp.value = String(Math.min(max, (Number(inp.value) || 1) + 1));
        }
        return;
      }

      const qtyDec = e.target.closest('[data-card-qty-dec]');
      if (qtyDec) {
        e.preventDefault();
        e.stopPropagation();
        const inp = qtyDec.parentElement?.querySelector('[data-card-qty-input]');
        if (inp) {
          inp.value = String(Math.max(1, (Number(inp.value) || 1) - 1));
        }
        return;
      }

      const openVarBtn = e.target.closest('[data-open-variants]');
      if (openVarBtn) {
        e.preventDefault();
        e.stopPropagation();
        const { searchQuery } = getState();
        await openVariantModal(openVarBtn.dataset.openVariants, searchQuery);
        return;
      }

      const singleBtn = e.target.closest('[data-quick-add-single]');
      if (singleBtn) {
        e.preventDefault();
        e.stopPropagation();
        const prod = await api.getProductById(singleBtn.dataset.quickAddSingle);
        const variant = prod?.variants?.[0];
        if (!prod || !variant || variant.stock <= 0) return;

        const card = singleBtn.closest('.product-card');
        const qtyEl = card?.querySelector('[data-card-qty-input]');
        const qty = Math.max(1, Math.min(variant.stock, Number(qtyEl?.value) || 1));

        const ok = await addItemsToCart([{ productId: prod.id, variantId: variant.id, qty }]);
        if (ok) {
          if (qtyEl) qtyEl.value = '1';
          await renderCart();
          showToast(`تمت إضافة "${prod.name}" (×${qty}) إلى السلة`, 'success');
        }
      }
    });

    cartItemsEl?.addEventListener('click', async (e) => {
      const inc = e.target.closest('[data-cart-inc]');
      const dec = e.target.closest('[data-cart-dec]');
      const rem = e.target.closest('[data-cart-remove]');
      const clamp = e.target.closest('[data-cart-clamp]');
      const { cart } = getState();
      const splitKey = (k) => k.split('::');

      if (clamp) {
        const [pid, vid] = splitKey(clamp.dataset.cartClamp);
        const maxQty = Math.max(1, Number(clamp.dataset.maxQty || 1));
        setState({
          cart: cart.map((c) =>
          c.productId === pid && c.variantId === vid ? { ...c, qty: maxQty } : c
          )
        });
      } else if (inc) {
        const [pid, vid] = splitKey(inc.dataset.cartInc);
        const prod = await api.getProductById(pid);
        const variant = prod?.variants.find((v) => v.id === vid) || prod?.variants?.[0];
        const maxStock = variant ? Number(variant.stock || 0) : 0;

        const existing = cart.find((c) => c.productId === pid && c.variantId === vid);
        if (existing && existing.qty >= maxStock) {
          showToast(`الكمية القصوى المتوفرة في المستودع هي ${maxStock} فقط`, 'danger');
          return;
        }

        setState({
          cart: cart.map((c) =>
          c.productId === pid && c.variantId === vid
          ? { ...c, qty: Math.min(maxStock, c.qty + 1) }
          : c
          )
        });
      } else if (dec) {
        const [pid, vid] = splitKey(dec.dataset.cartDec);
        setState({
          cart: cart
          .map((c) => (c.productId === pid && c.variantId === vid ? { ...c, qty: c.qty - 1 } : c))
          .filter((c) => c.qty > 0)
        });
      } else if (rem) {
        const [pid, vid] = splitKey(rem.dataset.cartRemove);
        setState({ cart: cart.filter((c) => !(c.productId === pid && c.variantId === vid)) });
      } else {
        return;
      }

      const remainingConflicts = await findCartStockConflicts();
      if (remainingConflicts.length === 0) clearStockConflictAlert();
      await Promise.all([renderCart(), renderGlobalStockConflictBanner()]);
    });

    // "إتمام الشراء" — يتحقق من المخزون ويلزم تسجيل الدخول ثم ينقل لصفحة إتمام الطلب
    checkoutBtn?.addEventListener('click', async () => {
      const { cart, user } = getState();
      if (cart.length === 0) {
        showToast('السلة فارغة', 'danger');
        return;
      }

      const conflicts = await findCartStockConflicts();
      if (conflicts.length > 0) {
        await renderCart();
        await renderGlobalStockConflictBanner();
        showToast('يوجد منتج غير متوفر في سلتك — يرجى إزالته أو تعديل كميته قبل إتمام الشراء', 'danger');
        return;
      }

      if (!user) {
        toggleDrawer(false);
        promptLoginModal({
          redirectAfterLogin: './orders.html#assign-cart',
          message: 'يرجى تسجيل الدخول أولاً لإتمام طلب الشراء'
        });
        return;
      }

      if (!canCompleteCheckout(user)) {
        return;
      }

      window.location.href = './orders.html#assign-cart';
    });
}
