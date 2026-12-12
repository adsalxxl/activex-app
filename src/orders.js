import { api, COMPANY_SHAM_CASH_ACCOUNT } from './core/api.js';
import {
  getState,
  setState,
  formatMoney,
    escapeHtml,
    showToast,
    initNetworkIndicator,
    initPWAInstall,
    registerServiceWorker,
    isServerOnline,
    clearStockConflictAlert
} from './core/store.js';
import {
  setupStorefrontAuth,
  isStaffUser,
  hasAdminAccess,
  canCreateCustomerOrder,
  canCompleteCheckout,
  canViewOrdersPage,
  canAccessCustomerProfile,
  canManageAllCustomers,
  promptLoginModal
} from './modules/auth/auth.js';
import {
  ORDER_STATUS_OPTIONS,
  ORDER_STATUS_MAP,
  getPaymentBadgeHtml,
  canCustomerEditOrder,
  canStaffManageOrder,
  canRequestPaymentRetry,
  buildPrintableInvoiceHtml,
  printInvoiceElement
} from './core/invoice.js';
import { getVariantPrice } from './core/variants.js';
import {
  findCartStockConflicts,
  renderGlobalStockConflictBanner
} from './modules/catalog/catalog.js';

let customerIndex = [];
let allProducts = [];
let allOrders = [];

const assignState = {
  customerMode: 'existing', // 'existing' | 'new'
  searchQuery: '',
  selectedCustId: '',
  paymentType: 'cash',
  shamCashAccount: '',
  shamCashAccountDirty: false,
  shamCashTransferRef: '',
  notes: '',
  couponInput: '',
  newCust: {
    name: '',
    shopName: '',
    phone: '',
    shamCashAccount: '',
    tier: 'retail',
    address: '',
    createLogin: false,
    username: '',
    password: ''
  }
};

const historyState = {
  searchQuery: '',
  statusFilter: 'all',
  salesScope: 'mine' // 'mine' | 'all' for sales rep
};

function isStaffOfflineReadOnly() {
  const { user } = getState();
  return isStaffUser(user) && !isServerOnline();
}

function normalizeSearchText(str) {
  return String(str || '')
  .trim()
  .toLowerCase()
  .replace(/[أإآ]/g, 'ا')
  .replace(/ة/g, 'ه')
  .replace(/ى/g, 'ي')
  .replace(/\s+/g, ' ');
}

function searchCustomersSmart(index, rawQuery) {
  const q = normalizeSearchText(rawQuery);
  if (!q) {
    return index.slice(0, 12).map((c) => ({ customer: c, matchReason: '' }));
  }

  const results = [];
  for (const c of index) {
    const matchedOrder = (c.orderNumbers || []).find((ordNo) =>
    normalizeSearchText(ordNo).includes(q)
    );
    const matchedUsername = (c.usernames || []).find((u) =>
    normalizeSearchText(u).includes(q)
    );
    const matchedLoginName = (c.loginNames || []).find((n) =>
    normalizeSearchText(n).includes(q)
    );
    const matchedShop = normalizeSearchText(c.shopName).includes(q);
    const matchedName = normalizeSearchText(c.name).includes(q);
    const matchedPhone = normalizeSearchText(c.phone).includes(q);
    const matchedSham = normalizeSearchText(c.shamCashAccount).includes(q);

    if (matchedOrder) {
      results.push({ customer: c, score: 100, matchReason: `رقم فاتورة: ${matchedOrder}` });
    } else if (matchedUsername) {
      results.push({ customer: c, score: 95, matchReason: `بيانات الدخول: ${matchedUsername}` });
    } else if (matchedShop) {
      const starts = normalizeSearchText(c.shopName).startsWith(q);
      results.push({ customer: c, score: starts ? 92 : 85, matchReason: 'تطابق باسم المحل' });
    } else if (matchedName) {
      const starts = normalizeSearchText(c.name).startsWith(q);
      results.push({ customer: c, score: starts ? 90 : 80, matchReason: 'تطابق بالاسم' });
    } else if (matchedPhone) {
      results.push({ customer: c, score: 75, matchReason: `الهاتف: ${c.phone}` });
    } else if (matchedSham) {
      results.push({ customer: c, score: 72, matchReason: `شام كاش: ${c.shamCashAccount}` });
    } else if (matchedLoginName) {
      results.push({ customer: c, score: 70, matchReason: `حساب الدخول: ${matchedLoginName}` });
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, 15);
}

function getTargetDefaultShamCashAccount() {
  const { user } = getState();
  if (canCreateCustomerOrder(user)) {
    if (assignState.customerMode === 'new') {
      return (assignState.newCust.shamCashAccount || '').trim();
    }
    const picked = customerIndex.find((c) => c.id === assignState.selectedCustId);
    return (picked?.shamCashAccount || '').trim();
  }
  if (user?.customerId) {
    const cust = customerIndex.find((c) => c.id === user.customerId);
    return (cust?.shamCashAccount || '').trim();
  }
  return '';
}

function syncDefaultShamCashIfClean() {
  if (!assignState.shamCashAccountDirty) {
    assignState.shamCashAccount = getTargetDefaultShamCashAccount();
  }
}

function getEffectiveTierHolder() {
  const { user } = getState();
  if (canCreateCustomerOrder(user)) {
    if (assignState.customerMode === 'new') {
      return { tier: assignState.newCust.tier };
    }
    return customerIndex.find((c) => c.id === assignState.selectedCustId) || { tier: 'retail' };
  }
  return user || { tier: 'retail' };
}

function updateHeaderForUser() {
  const { user } = getState();
  const authBtn = document.getElementById('auth-btn');
  const navOrdersItem = document.getElementById('nav-orders-item');
  const navProfileItem = document.getElementById('nav-profile-item');
  const navProfileLink = document.getElementById('nav-profile-link');
  const navAdminItem = document.getElementById('nav-admin-item');

  if (authBtn) {
    authBtn.textContent = user ? `خروج (${user.name})` : 'تسجيل الدخول';
  }
  if (navOrdersItem) navOrdersItem.hidden = !canViewOrdersPage(user);
  if (navProfileItem) navProfileItem.hidden = !canAccessCustomerProfile(user);
  if (navProfileLink) {
    navProfileLink.textContent = canManageAllCustomers(user) ? 'ملفات الزبائن' : 'بياناتي وحسابي';
  }
  if (navAdminItem) navAdminItem.hidden = !hasAdminAccess(user);
}

/**
 * Clean Printable Invoice Preview Modal
 * - Zero status displayed on the invoice itself
 * - Zero discount row when discount <= 0
 * - Displays full payment details (Cash / Credit / Sham Cash account + transfer ref)
 */
function openInvoiceModal(order) {
  const modal = document.getElementById('invoice-modal');
  const titleEl = document.getElementById('invoice-modal-title');
  const bodyEl = document.getElementById('invoice-modal-body');
  if (!modal || !titleEl || !bodyEl || !order) return;

  const { user } = getState();
  const staffManage = canStaffManageOrder(user);
  const canRetry = canRequestPaymentRetry(user);
  const custEditable = canCustomerEditOrder(order, user);
  const readOnly = isStaffOfflineReadOnly();

  const cust =
  order.customerId && order.customerId !== 'guest'
  ? customerIndex.find((c) => c.id === order.customerId)
  : null;

  const invoiceHtml = buildPrintableInvoiceHtml(order, cust);
  titleEl.textContent = `معاينة فاتورة رقم ${order.orderNumber}`;

  const retryAlertHtml =
  order.status === 'payment_retry_required'
  ? `
  <div class="payment-retry-box no-print">
  <strong>مطلوب إعادة إدخال بيانات الدفع الإلكتروني</strong>
  <span>${escapeHtml(order.paymentRetryReason || 'يرجى التحقق من رقم الحساب ورقم الحوالة وإعادة إدخالهما.')}</span>
  </div>`
  : '';

  bodyEl.innerHTML = `
  <div class="field">
  ${retryAlertHtml}
  ${invoiceHtml}

  <div class="flex-gap no-print mt-xs">
  <button type="button" id="orders-print-invoice-btn" class="btn btn--primary">طباعة الفاتورة</button>
  ${
    staffManage && (order.status === 'awaiting_payment_confirmation' || order.status === 'payment_retry_required')
    ? `<button type="button" id="orders-confirm-sham-modal-btn" class="btn btn--gold" ${readOnly ? 'disabled' : ''}>تأكيد استلام الحوالة (شام كاش) ✓</button>`
    : ''
  }
  ${
    canRetry &&
    order.paymentType === 'shamcash' &&
    !['shipped', 'delivered', 'cancelled'].includes(order.status)
    ? `<button type="button" id="orders-retry-pay-modal-btn" class="btn btn--danger btn--sm" ${readOnly ? 'disabled' : ''}>طلب إعادة إدخال الدفع</button>`
    : ''
  }
  ${
    staffManage || custEditable
    ? `<button type="button" id="orders-edit-from-inv-btn" class="btn btn--secondary btn--sm" ${staffManage && readOnly ? 'disabled' : ''}>
    ${order.status === 'payment_retry_required' && custEditable ? 'تصحيح بيانات الدفع / تعديل الفاتورة' : 'تعديل الفاتورة'}
    </button>`
    : ''
  }
  </div>
  </div>
  `;

  bodyEl.querySelector('#orders-print-invoice-btn')?.addEventListener('click', () => {
    printInvoiceElement(invoiceHtml);
  });

  bodyEl.querySelector('#orders-confirm-sham-modal-btn')?.addEventListener('click', async () => {
    try {
      const updated = await api.updateOrderStatus(order.id, 'preparing', { actorRole: user?.role });
      await refreshAllData();
      await renderOrdersHistory();
      openInvoiceModal(updated);
      showToast(`تم تأكيد دفع شام كاش للطلب ${order.orderNumber} ونقله إلى قيد التجهيز`, 'success');
    } catch (err) {
      showToast(err.message || 'تعذّر تأكيد الدفع', 'danger');
    }
  });

  bodyEl.querySelector('#orders-retry-pay-modal-btn')?.addEventListener('click', () => {
    modal.close();
    openRequestPaymentRetryModal(order);
  });

  bodyEl.querySelector('#orders-edit-from-inv-btn')?.addEventListener('click', () => {
    modal.close();
    openOrderEditModal(order);
  });

  if (!modal.open) modal.showModal();
}

/**
 * Staff Modal (Admin / Sales / Finance) to request customer to re-enter failed electronic payment details.
 */
function openRequestPaymentRetryModal(order) {
  const modal = document.getElementById('order-edit-modal');
  const titleEl = document.getElementById('order-edit-modal-title');
  const bodyEl = document.getElementById('order-edit-modal-body');
  const { user } = getState();
  if (!modal || !titleEl || !bodyEl || !order) return;

  if (isStaffOfflineReadOnly()) {
    showToast('لا يمكن طلب إعادة الدفع أثناء عدم الاتصال بالخادم.', 'danger');
    return;
  }

  titleEl.textContent = `طلب إعادة إدخال بيانات الدفع — ${order.orderNumber}`;
  bodyEl.innerHTML = `
  <form id="retry-pay-form" class="field" style="gap: var(--space-sm);">
  <div class="card--subtle text-xs">
  سيتم تنبيه الزبون <strong>${escapeHtml(order.customerName)}</strong> مباشرة في صفحة فواتيره لتصحيح رقم الحساب ورقم الحوالة على نفس الفاتورة دون الحاجة لإعادة إدخال المنتجات.
  </div>
  <div class="field">
  <label for="retry-pay-reason">سبب طلب إعادة إدخال بيانات الدفع *</label>
  <textarea id="retry-pay-reason" rows="3" required placeholder="مثال: رقم الحوالة غير مطابق أو المبلغ المحوّل ناقص...">${escapeHtml(order.paymentRetryReason || 'تعذّر مطابقة رقم الحوالة — يرجى التحقق وإعادة إدخال رقم حساب شام كاش ورقم الحوالة بشكل صحيح.')}</textarea>
  </div>
  <div class="flex-between">
  <button type="button" class="btn btn--secondary btn--sm" id="retry-pay-cancel">إلغاء</button>
  <button type="submit" class="btn btn--danger">إرسال طلب تصحيح الدفع للزبون</button>
  </div>
  </form>
  `;

  bodyEl.querySelector('#retry-pay-cancel')?.addEventListener('click', () => modal.close());

  bodyEl.querySelector('#retry-pay-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const reason = bodyEl.querySelector('#retry-pay-reason')?.value.trim() || '';
    try {
      await api.requestOrderPaymentRetry({
        orderId: order.id,
        reason,
        actorRole: user?.role
      });
      modal.close();
      await refreshAllData();
      await renderOrdersHistory();
      showToast(`تم إرسال طلب إعادة إدخال بيانات الدفع للفاتورة ${order.orderNumber}`, 'success');
    } catch (err) {
      showToast(err.message || 'تعذّر إرسال الطلب', 'danger');
    }
  });

  if (!modal.open) modal.showModal();
}

/**
 * Direct Invoice Editor Modal:
 * - For Customer: edit items/quantities, notes, payment method & Sham Cash details ONLY while unconfirmed & in review/retry
 * - For Staff (Admin / Sales): edit items, discount, payment details, notes, and status directly from orders.html
 */
function openOrderEditModal(order) {
  const modal = document.getElementById('order-edit-modal');
  const titleEl = document.getElementById('order-edit-modal-title');
  const bodyEl = document.getElementById('order-edit-modal-body');
  const { user } = getState();
  if (!modal || !titleEl || !bodyEl || !order || !user) return;

  const isStaffEditor = canStaffManageOrder(user);
  const isCustEditor = canCustomerEditOrder(order, user);

  if (!isStaffEditor && !isCustEditor) {
    showToast('لا يمكن تعديل هذه الفاتورة في مرحلتها الحالية.', 'danger');
    return;
  }

  if (isStaffEditor && isStaffOfflineReadOnly()) {
    showToast('لا يمكن تعديل الفاتورة أثناء عدم الاتصال بالخادم.', 'danger');
    return;
  }

  const productMap = new Map(allProducts.map((p) => [p.id, p]));
  const originalQtyMap = new Map(
    (order.items || []).map((it) => [`${it.productId}::${it.variantId}`, Number(it.qty || 0)])
  );

  const editDraft = {
    items: (order.items || []).map((it) => ({ ...it, qty: Number(it.qty || 1) })),
    discount: Number(order.discount || 0),
    paymentType: order.paymentType || 'cash',
    shamCashAccount: order.shamCashAccount || '',
    shamCashTransferRef: order.shamCashTransferRef || '',
    notes: order.notes || '',
    status: order.status || 'pending'
  };

  titleEl.textContent =
  order.status === 'payment_retry_required' && !isStaffEditor
  ? `تصحيح بيانات الدفع وتعديل الفاتورة ${order.orderNumber}`
  : `تعديل الفاتورة ${order.orderNumber}`;

  const renderEditForm = () => {
    const subtotal = editDraft.items.reduce(
      (s, it) => s + Number(it.unitPrice) * Number(it.qty),
                                            0
    );
    const total = Math.max(0, subtotal - Number(editDraft.discount || 0));

    const retryBanner =
    order.status === 'payment_retry_required'
    ? `
    <div class="payment-retry-box">
    <strong>مطلوب تصحيح بيانات الدفع الإلكتروني لهذه الفاتورة</strong>
    <span>${escapeHtml(order.paymentRetryReason || 'يرجى التحقق من رقم الحساب ورقم الحوالة ثم حفظ التعديل لإعادة المراجعة.')}</span>
    </div>`
    : '';

    const shamFieldsHtml =
    editDraft.paymentType === 'shamcash'
    ? `
    <div class="shamcash-box">
    <div class="shamcash-box__company">
    <div>
    <span class="text-xs text-muted">حساب شام كاش لشركة activeX:</span>
    <div class="shamcash-box__code">${escapeHtml(COMPANY_SHAM_CASH_ACCOUNT)}</div>
    </div>
    <button type="button" id="edit-copy-sham" class="btn btn--secondary btn--sm">نسخ الرقم</button>
    </div>
    <div class="form-grid">
    <div class="field">
    <label for="edit-sham-account" class="text-xs">رقم حساب شام كاش المُرسَل منه *</label>
    <input id="edit-sham-account" class="input" dir="ltr" value="${escapeHtml(editDraft.shamCashAccount)}" placeholder="مثال: SHAM-933112233">
    </div>
    <div class="field">
    <label for="edit-sham-ref" class="text-xs">رقم الحوالة *</label>
    <input id="edit-sham-ref" class="input" dir="ltr" value="${escapeHtml(editDraft.shamCashTransferRef)}" placeholder="أدخل رقم الحوالة الصحيح">
    </div>
    </div>
    </div>`
    : '';

    bodyEl.innerHTML = `
    <div class="field" style="gap: var(--space-md);">
    ${retryBanner}

    <div class="field">
    <strong class="text-sm">الأصناف داخل الفاتورة (${editDraft.items.length})</strong>
    <div class="bulk-list-wrap">
    <div class="bulk-list">
    ${editDraft.items
      .map((it, idx) => {
        const key = `${it.productId}::${it.variantId}`;
        const prod = productMap.get(it.productId);
        const variant = prod?.variants.find((v) => v.id === it.variantId) || prod?.variants?.[0];
        const origQty = originalQtyMap.get(key) || 0;
        const maxAllowed =
        order.status === 'cancelled'
        ? Math.max(1, it.qty)
        : Math.max(1, Number(variant?.stock || 0) + origQty);

        return `
        <div class="bulk-row">
        <div class="bulk-row__info">
        <div class="bulk-row__text">
        <div class="bulk-row__title">${escapeHtml(it.name)}</div>
        <div class="bulk-row__meta">
        ${it.variantLabel ? `<span>${escapeHtml(it.variantLabel)}</span>` : ''}
        <span>· سعر الوحدة: ${formatMoney(it.unitPrice)}</span>
        </div>
        </div>
        </div>
        <div class="bulk-row__controls">
        <div class="qty-stepper">
        <button type="button" class="qty-stepper__btn" data-ed-dec="${idx}" ${it.qty <= 1 ? 'disabled' : ''} aria-label="إنقاص">-</button>
        <span class="qty-stepper__input" style="display:grid; place-items:center;">${it.qty}</span>
        <button type="button" class="qty-stepper__btn" data-ed-inc="${idx}" ${it.qty >= maxAllowed ? 'disabled' : ''} aria-label="زيادة">+</button>
        </div>
        <strong class="bulk-row__price">${formatMoney(Number(it.unitPrice) * Number(it.qty))}</strong>
        <button type="button" class="btn btn--danger btn--sm" data-ed-rem="${idx}" ${editDraft.items.length <= 1 ? 'disabled' : ''} aria-label="حذف الصنف">&times;</button>
        </div>
        </div>`;
      })
      .join('')}
      </div>
      </div>
      </div>

      <div class="form-grid">
      <div class="field">
      <label for="edit-pay-type" class="text-xs">طريقة الدفع</label>
      <select id="edit-pay-type">
      <option value="cash" ${editDraft.paymentType === 'cash' ? 'selected' : ''}>نقدي عند الاستلام</option>
      <option value="shamcash" ${editDraft.paymentType === 'shamcash' ? 'selected' : ''}>شام كاش (تحويل إلكتروني)</option>
      <option value="credit" ${editDraft.paymentType === 'credit' ? 'selected' : ''}>آجل (على حساب الزبون)</option>
      </select>
      </div>
      ${
        isStaffEditor
        ? `
        <div class="field">
        <label for="edit-order-status" class="text-xs">حالة الطلب</label>
        <select id="edit-order-status">
        ${ORDER_STATUS_OPTIONS.map(
          (st) =>
          `<option value="${st.value}" ${editDraft.status === st.value ? 'selected' : ''}>${st.label}</option>`
        ).join('')}
        </select>
        </div>
        <div class="field">
        <label for="edit-order-discount" class="text-xs">قيمة الحسم</label>
        <input id="edit-order-discount" type="number" step="0.01" min="0" class="input" value="${editDraft.discount}">
        </div>`
        : ''
      }
      <div class="field">
      <label for="edit-order-notes" class="text-xs">ملاحظات التوصيل</label>
      <input id="edit-order-notes" class="input" value="${escapeHtml(editDraft.notes)}" placeholder="ملاحظات إضافية">
      </div>
      </div>

      ${shamFieldsHtml}

      <div class="flex-between">
      <div class="text-sm">
      المجموع الفرعي: <strong>${formatMoney(subtotal)}</strong>
      ${editDraft.discount > 0 ? ` · الحسم: <strong>${formatMoney(editDraft.discount)}</strong>` : ''}
      · الإجمالي: <strong class="text-lg">${formatMoney(total)}</strong>
      </div>
      <div class="flex-gap">
      <button type="button" id="edit-order-cancel" class="btn btn--secondary btn--sm">إلغاء</button>
      <button type="button" id="edit-order-save" class="btn btn--gold">حفظ تعديلات الفاتورة ✓</button>
      </div>
      </div>
      </div>
      `;

      bodyEl.querySelectorAll('[data-ed-inc]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.edInc);
          if (editDraft.items[i]) {
            editDraft.items[i].qty += 1;
            renderEditForm();
          }
        });
      });

      bodyEl.querySelectorAll('[data-ed-dec]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.edDec);
          if (editDraft.items[i] && editDraft.items[i].qty > 1) {
            editDraft.items[i].qty -= 1;
            renderEditForm();
          }
        });
      });

      bodyEl.querySelectorAll('[data-ed-rem]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.edRem);
          if (editDraft.items.length <= 1) return;
          editDraft.items.splice(i, 1);
          renderEditForm();
        });
      });

      bodyEl.querySelector('#edit-pay-type')?.addEventListener('change', (e) => {
        editDraft.paymentType = e.target.value;
        renderEditForm();
      });

      bodyEl.querySelector('#edit-order-status')?.addEventListener('change', (e) => {
        editDraft.status = e.target.value;
      });

      bodyEl.querySelector('#edit-order-discount')?.addEventListener('input', (e) => {
        editDraft.discount = Math.max(0, Number(e.target.value || 0));
      });

      bodyEl.querySelector('#edit-order-notes')?.addEventListener('input', (e) => {
        editDraft.notes = e.target.value;
      });

      bodyEl.querySelector('#edit-sham-account')?.addEventListener('input', (e) => {
        editDraft.shamCashAccount = e.target.value;
      });

      bodyEl.querySelector('#edit-sham-ref')?.addEventListener('input', (e) => {
        editDraft.shamCashTransferRef = e.target.value;
      });

      bodyEl.querySelector('#edit-copy-sham')?.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(COMPANY_SHAM_CASH_ACCOUNT);
          showToast(`تم نسخ رقم حساب شام كاش للشركة: ${COMPANY_SHAM_CASH_ACCOUNT}`, 'success');
        } catch {
          showToast(`رقم حساب شام كاش للشركة: ${COMPANY_SHAM_CASH_ACCOUNT}`);
        }
      });

      bodyEl.querySelector('#edit-order-cancel')?.addEventListener('click', () => modal.close());

      bodyEl.querySelector('#edit-order-save')?.addEventListener('click', async () => {
        try {
          await api.updateOrderDetails({
            orderId: order.id,
            items: editDraft.items,
            discount: isStaffEditor ? editDraft.discount : undefined,
            paymentType: editDraft.paymentType,
            shamCashAccount: editDraft.shamCashAccount,
            shamCashTransferRef: editDraft.shamCashTransferRef,
            notes: editDraft.notes,
            status: isStaffEditor ? editDraft.status : undefined,
            actorUser: user
          });
          modal.close();
          await refreshAllData();
          await renderPage();
          showToast(`تم حفظ التعديلات على الفاتورة ${order.orderNumber} بنجاح`, 'success');
        } catch (err) {
          showToast(err.message || 'تعذّر حفظ تعديلات الفاتورة', 'danger');
        }
      });
  };

  renderEditForm();
  if (!modal.open) modal.showModal();
}

function renderSmartCustomerResults(resultsEl) {
  if (!resultsEl) return;
  const matches = searchCustomersSmart(customerIndex, assignState.searchQuery);

  if (matches.length === 0) {
    resultsEl.innerHTML = `
    <div class="flex-between" style="padding: 0.45rem;">
    <span class="text-xs text-muted">لا يوجد زبون مطابق لـ "${escapeHtml(assignState.searchQuery)}"</span>
    <button type="button" class="btn btn--primary btn--sm" data-ord-switch-new>
    + تسجيل "${escapeHtml(assignState.searchQuery)}" كزبون جديد
    </button>
    </div>`;
    resultsEl.querySelector('[data-ord-switch-new]')?.addEventListener('click', () => {
      assignState.newCust.name = assignState.searchQuery.trim();
      assignState.customerMode = 'new';
      assignState.shamCashAccountDirty = false;
      syncDefaultShamCashIfClean();
      renderAssignCartSection();
    });
    return;
  }

  resultsEl.innerHTML = matches
  .map(({ customer: c, matchReason }) => {
    const isSelected = c.id === assignState.selectedCustId;
    const loginHint = c.usernames?.length ? `دخول: ${c.usernames.join(', ')}` : 'بدون حساب دخول';
    const lastInv = c.orderNumbers?.[0] ? `فاتورة: ${c.orderNumbers[0]}` : 'لا توجد فواتير';
    return `
    <button type="button" class="smart-search-item" data-ord-pick-cust="${escapeHtml(c.id)}" aria-selected="${isSelected}">
    <div>
    <div class="flex-gap">
    <strong class="text-sm">${escapeHtml(c.shopName || c.name)}</strong>
    ${c.shopName ? `<span class="text-xs text-muted">(${escapeHtml(c.name)})</span>` : ''}
    <span class="badge ${c.tier === 'wholesale' ? 'badge--cream' : 'badge--muted'}">${c.tier === 'wholesale' ? 'جملة' : 'مفرق'}</span>
    ${matchReason ? `<span class="badge badge--success">${escapeHtml(matchReason)}</span>` : ''}
    </div>
    <div class="text-xs text-muted">
    ${escapeHtml(c.phone || 'بدون هاتف')} · ${escapeHtml(loginHint)} · ${escapeHtml(lastInv)}
    ${c.shamCashAccount ? ` · 💳 ${escapeHtml(c.shamCashAccount)}` : ''}
    ${c.location ? ' · 📍 GPS' : ''}
    </div>
    </div>
    <div class="text-xs font-bold">ذمة: ${formatMoney(c.balance)}</div>
    </button>`;
  })
  .join('');

  resultsEl.querySelectorAll('[data-ord-pick-cust]').forEach((btn) => {
    btn.addEventListener('click', () => {
      assignState.selectedCustId = btn.dataset.ordPickCust;
      assignState.shamCashAccountDirty = false;
      syncDefaultShamCashIfClean();
      renderAssignCartSection();
    });
  });
}

async function renderAssignCartSection() {
  const section = document.getElementById('assign-cart');
  if (!section) return;

  const { user, cart, coupon } = getState();

  // إخفاء قسم إتمام الطلب تماماً لغير المخولين بإنشاء طلبات (مثل الزوار أو المحاسب)
  if (!user || !canCompleteCheckout(user)) {
    section.innerHTML = '';
    return;
  }

  const isStaffCreator = canCreateCustomerOrder(user);
  const readOnly = isStaffOfflineReadOnly();

  if (cart.length === 0) {
    if (isStaffCreator) {
      section.innerHTML = `
      <div class="card--gold-highlight flex-between">
      <div>
      <h2 id="assign-cart-title" class="text-lg">إعداد طلب جديد لزبون من سلة المشتريات</h2>
      <p class="text-sm text-muted mt-xs">
      سلتك فارغة حالياً. أضف المنتجات المطلوبة من <a href="./index.html#catalog" class="font-bold">صفحة المنتجات</a> ثم عد إلى هنا لإتمام الطلب.
      </p>
      </div>
      <a href="./index.html#catalog" class="btn btn--primary btn--sm">تصفح المنتجات ←</a>
      </div>`;
    } else {
      section.innerHTML = '';
    }
    return;
  }

  syncDefaultShamCashIfClean();

  const productMap = new Map(allProducts.map((p) => [p.id, p]));
  const tierHolder = getEffectiveTierHolder();
  const tierLabel = tierHolder.tier === 'wholesale' ? 'سعر الجملة' : 'سعر المفرق';

  let subtotal = 0;
  let hasStockConflict = false;
  const resolvedRows = [];

  for (const entry of cart) {
    const prod = productMap.get(entry.productId);
    const variant = prod?.variants.find((v) => v.id === entry.variantId) || prod?.variants?.[0];
    const available = variant ? Math.max(0, Number(variant.stock || 0)) : 0;
    const isConflict = !prod || !variant || available < entry.qty;
    if (isConflict) hasStockConflict = true;

    const unitPrice = variant ? getVariantPrice(variant, tierHolder) : 0;
    const lineTotal = unitPrice * entry.qty;
    subtotal += lineTotal;
    resolvedRows.push({
      entry,
      prod,
      variant,
      qty: entry.qty,
      available,
      isConflict,
      unitPrice,
      lineTotal
    });
  }

  const discount = coupon === 'ACTIVEX10' ? subtotal * 0.1 : 0;
  const total = Math.max(0, subtotal - discount);

  const selectedCust = customerIndex.find((c) => c.id === assignState.selectedCustId) || null;
  const defaultSham = getTargetDefaultShamCashAccount();

  const customerSelectorHtml = isStaffCreator
  ? `
  <div class="field">
  <div class="mode-tabs" role="tablist" aria-label="اختيار الزبون للطلب">
  <button type="button" role="tab" class="mode-tabs__btn" data-ord-cust-mode="existing" aria-selected="${assignState.customerMode === 'existing'}" ${readOnly ? 'disabled' : ''}>
  زبون مسجل مسبقاً (بحث ذكي سريع)
  </button>
  <button type="button" role="tab" class="mode-tabs__btn" data-ord-cust-mode="new" aria-selected="${assignState.customerMode === 'new'}" ${readOnly ? 'disabled' : ''}>
  + تسجيل طلب لزبون جديد
  </button>
  </div>

  ${
    assignState.customerMode === 'existing'
    ? `
    <div class="smart-search-box mt-xs">
    <label for="ord-cust-search" class="text-xs font-bold">
    ابحث عن الزبون بالاسم، اسم المحل، رقم فاتورة سابقة، حساب شام كاش، اسم الدخول، أو الهاتف:
    </label>
    <input type="search" id="ord-cust-search" class="input" autocomplete="off"
    value="${escapeHtml(assignState.searchQuery)}"
    placeholder="مثال: الشفاء، AX-2026-2001، wholesale، 0933..." ${readOnly ? 'disabled' : ''}>
    <div id="ord-cust-results" class="smart-search-results" role="listbox" aria-label="نتائج البحث عن الزبائن"></div>
    </div>

    ${
      selectedCust
      ? `
      <div class="selected-customer-card mt-xs">
      <div>
      <div class="flex-gap">
      <span class="text-xs text-muted">الزبون المحدد للطلب:</span>
      <strong>${escapeHtml(selectedCust.shopName || selectedCust.name)}</strong>
      ${selectedCust.shopName ? `<span class="text-xs text-muted">(${escapeHtml(selectedCust.name)})</span>` : ''}
      <span class="badge badge--cream">${selectedCust.tier === 'wholesale' ? 'تسعير جملة' : 'تسعير مفرق'}</span>
      </div>
      <div class="text-xs text-muted">
      الهاتف: ${escapeHtml(selectedCust.phone || '-')} ·
      ${selectedCust.shamCashAccount ? `شام كاش: <strong dir="ltr">${escapeHtml(selectedCust.shamCashAccount)}</strong> · ` : ''}
      الذمة الحالية: <strong>${formatMoney(selectedCust.balance)}</strong>
      </div>
      </div>
      <div class="flex-gap">
      <a href="./customer-profile.html?id=${encodeURIComponent(selectedCust.id)}" class="btn btn--secondary btn--sm">ملف الزبون و GPS ↗</a>
      <span class="badge badge--success">✓ تم تحديث الأسعار</span>
      </div>
      </div>`
      : '<p class="text-xs text-muted mt-xs">حدد زبوناً من القائمة أعلاه لاعتماد الطلب باسمه.</p>'
    }`
    : `
    <div class="card--subtle field mt-xs">
    <strong class="text-sm">بيانات الزبون الجديد</strong>
    <div class="form-grid">
    <div class="field">
    <label for="ord-nc-name" class="text-xs">اسم الزبون الكامل *</label>
    <input id="ord-nc-name" class="input" value="${escapeHtml(assignState.newCust.name)}" placeholder="مثال: د. أحمد الحسن" ${readOnly ? 'disabled' : ''}>
    </div>
    <div class="field">
    <label for="ord-nc-shop" class="text-xs">اسم المحل التجاري / الصيدلية</label>
    <input id="ord-nc-shop" class="input" value="${escapeHtml(assignState.newCust.shopName)}" placeholder="مثال: صيدلية النور" ${readOnly ? 'disabled' : ''}>
    </div>
    <div class="field">
    <label for="ord-nc-phone" class="text-xs">رقم الهاتف</label>
    <input id="ord-nc-phone" class="input" value="${escapeHtml(assignState.newCust.phone)}" placeholder="09xxxxxxxx" ${readOnly ? 'disabled' : ''}>
    </div>
    <div class="field">
    <label for="ord-nc-tier" class="text-xs">الشريحة السعرية</label>
    <select id="ord-nc-tier" ${readOnly ? 'disabled' : ''}>
    <option value="retail" ${assignState.newCust.tier === 'retail' ? 'selected' : ''}>مفرق</option>
    <option value="wholesale" ${assignState.newCust.tier === 'wholesale' ? 'selected' : ''}>جملة</option>
    </select>
    </div>
    <div class="field">
    <label for="ord-nc-sham" class="text-xs">رقم حساب شام كاش (اختياري)</label>
    <input id="ord-nc-sham" class="input" dir="ltr" value="${escapeHtml(assignState.newCust.shamCashAccount)}" placeholder="SHAM-xxxxxxxx" ${readOnly ? 'disabled' : ''}>
    </div>
    <div class="field">
    <label for="ord-nc-address" class="text-xs">العنوان (اختياري)</label>
    <input id="ord-nc-address" class="input" value="${escapeHtml(assignState.newCust.address)}" placeholder="المدينة / المنطقة" ${readOnly ? 'disabled' : ''}>
    </div>
    </div>

    <label class="flex-gap text-xs mt-xs" style="cursor:pointer">
    <input type="checkbox" id="ord-nc-create-login" ${assignState.newCust.createLogin ? 'checked' : ''} ${readOnly ? 'disabled' : ''}>
    <span>إنشاء حساب دخول للزبون الجديد ليتمكن من متابعة فواتيره وتحديد موقعه GPS</span>
    </label>

    ${
      assignState.newCust.createLogin
      ? `
      <div class="form-grid mt-xs">
      <div class="field">
      <label for="ord-nc-username" class="text-xs">اسم المستخدم للدخول *</label>
      <input id="ord-nc-username" class="input" dir="ltr" value="${escapeHtml(assignState.newCust.username)}" placeholder="مثال: noor_pharma" ${readOnly ? 'disabled' : ''}>
      </div>
      <div class="field">
      <label for="ord-nc-password" class="text-xs">كلمة المرور (الافتراضية: 1234)</label>
      <input id="ord-nc-password" class="input" dir="ltr" value="${escapeHtml(assignState.newCust.password)}" placeholder="1234" ${readOnly ? 'disabled' : ''}>
      </div>
      </div>`
      : ''
    }
    </div>`
  }
  </div>`
  : '';

  const shamCashSectionHtml =
  assignState.paymentType === 'shamcash'
  ? `
  <div class="shamcash-box">
  <div class="shamcash-box__company">
  <div>
  <span class="text-xs text-muted">حساب شام كاش لشركة activeX:</span>
  <div class="shamcash-box__code">${escapeHtml(COMPANY_SHAM_CASH_ACCOUNT)}</div>
  </div>
  <button type="button" id="ord-copy-shamcash" class="btn btn--secondary btn--sm">نسخ الرقم</button>
  </div>
  <div class="form-grid">
  <div class="field">
  <label for="ord-shamcash-account" class="text-xs">رقم حساب شام كاش المُرسَل منه *</label>
  <input id="ord-shamcash-account" class="input" dir="ltr" value="${escapeHtml(assignState.shamCashAccount)}" placeholder="مثال: SHAM-933112233" ${readOnly ? 'disabled' : ''}>
  <span class="text-xs text-muted">
  ${
    defaultSham
    ? `الافتراضي المسجل: <strong dir="ltr">${escapeHtml(defaultSham)}</strong> (يمكنك تعديله إذا تم الدفع من حساب آخر).`
    : 'أدخل رقم حساب شام كاش الذي تم التحويل منه.'
  }
  </span>
  </div>
  <div class="field">
  <label for="ord-shamcash-ref" class="text-xs">الخطوة الأخيرة: رقم الحوالة *</label>
  <input id="ord-shamcash-ref" class="input" dir="ltr" value="${escapeHtml(assignState.shamCashTransferRef)}" placeholder="أدخل رقم الحوالة بعد التحويل" ${readOnly ? 'disabled' : ''}>
  <span class="text-xs text-muted">سيتم تسجيل الطلب تحت مرحلة: <strong>انتظار تأكيد عملية الدفع</strong>.</span>
  </div>
  </div>
  </div>`
  : '';

  section.innerHTML = `
  <div class="card--gold-highlight field">
  <div class="flex-between">
  <div>
  <h2 id="assign-cart-title" class="section-heading text-xl">
  ${isStaffCreator ? 'إتمام الشراء وتحديد الزبون' : 'إتمام الشراء'}
  </h2>
  <p class="text-xs text-muted mt-xs">
  ${
    isStaffCreator
    ? `التسعير المطبق حالياً: ${tierLabel}. حدد الزبون وطريقة الدفع ثم أكد إصدار الفاتورة.`
    : `راجع منتجات سلتك وحدد طريقة الدفع وأدخل كود الخصم إن وجد (${tierLabel}).`
  }
  </p>
  </div>
  <a href="./index.html#catalog" class="btn btn--secondary btn--sm">+ إضافة المزيد من المنتجات</a>
  </div>

  ${
    hasStockConflict
    ? `
    <div class="payment-retry-box" role="alert">
    <strong>لا يمكن إتمام الطلب حالياً لوجود منتج نفدت كميته من المستودع</strong>
    <span>يرجى إزالة المنتج المظلّل بالأحمر من سلة المشتريات أو تعديل كميته إلى المتوفر في المستودع للمتابعة.</span>
    </div>`
    : ''
  }

  ${customerSelectorHtml}

  <div class="bulk-list-wrap">
  <div class="bulk-list" role="list" aria-label="أصناف السلة الحالية">
  ${resolvedRows
    .map(({ entry, prod, variant, qty, available, isConflict, unitPrice, lineTotal }) => {
      const key = `${entry.productId}::${entry.variantId}`;
      const thumb = variant?.image || prod?.image || '';
      return `
      <div class="bulk-row ${isConflict ? 'is-conflict' : ''}" role="listitem">
      <div class="bulk-row__info">
      ${
        thumb
        ? `<div class="bulk-row__visual"><img class="img-thumb-mini" src="${escapeHtml(thumb)}" alt=""></div>`
        : variant?.colorHex
        ? `<div class="bulk-row__visual"><span class="swatch-dot" style="background:${escapeHtml(variant.colorHex)}; inline-size:1.5rem; block-size:1.5rem;"></span></div>`
        : ''
      }
      <div class="bulk-row__text">
      <div class="bulk-row__title">${escapeHtml(prod?.name || 'منتج غير متوفر')}</div>
      <div class="bulk-row__meta">
      ${variant?.label ? `<span>${escapeHtml(variant.label)}</span>` : ''}
      ${variant?.sku ? `<span>· SKU: ${escapeHtml(variant.sku)}</span>` : ''}
      <span>· سعر الوحدة: ${formatMoney(unitPrice)}</span>
      ${
        isConflict
        ? `<span class="badge badge--danger">${available <= 0 ? 'نفد من المستودع — أزِله للمتابعة' : `المتوفر حالياً: ${available} فقط`}</span>`
        : ''
      }
      </div>
      </div>
      </div>
      <div class="bulk-row__controls">
      ${
        isConflict && available > 0
        ? `<button type="button" class="btn btn--secondary btn--sm" data-ord-cart-clamp="${escapeHtml(key)}" data-max-qty="${available}">تعديل إلى ${available}</button>`
        : ''
      }
      <div class="qty-stepper">
      <button type="button" class="qty-stepper__btn" data-ord-cart-dec="${escapeHtml(key)}" aria-label="إنقاص">-</button>
      <span class="qty-stepper__input" style="display:grid; place-items:center;">${qty}</span>
      <button type="button" class="qty-stepper__btn" data-ord-cart-inc="${escapeHtml(key)}" ${qty >= available ? 'disabled' : ''} aria-label="زيادة">+</button>
      </div>
      <strong class="bulk-row__price">${formatMoney(lineTotal)}</strong>
      <button type="button" class="btn btn--danger btn--sm" data-ord-cart-rem="${escapeHtml(key)}" aria-label="حذف">&times;</button>
      </div>
      </div>`;
    })
    .join('')}
    </div>
    </div>

    <div class="form-grid">
    <div class="field">
    <label for="ord-pay-type" class="text-xs">طريقة الدفع</label>
    <select id="ord-pay-type" ${readOnly ? 'disabled' : ''}>
    <option value="cash" ${assignState.paymentType === 'cash' ? 'selected' : ''}>نقدي عند الاستلام</option>
    <option value="shamcash" ${assignState.paymentType === 'shamcash' ? 'selected' : ''}>شام كاش (تحويل إلكتروني)</option>
    <option value="credit" ${assignState.paymentType === 'credit' ? 'selected' : ''}>آجل (على حساب الزبون)</option>
    </select>
    </div>
    <div class="field">
    <label for="ord-coupon" class="text-xs">كود خصم (إن وجد — مثال: ACTIVEX10)</label>
    <div class="flex-gap">
    <input id="ord-coupon" class="input" value="${escapeHtml(coupon || assignState.couponInput)}" placeholder="أدخل الكود" ${readOnly ? 'disabled' : ''}>
    <button type="button" id="ord-apply-coupon" class="btn btn--secondary btn--sm" ${readOnly ? 'disabled' : ''}>تطبيق</button>
    </div>
    </div>
    <div class="field">
    <label for="ord-notes" class="text-xs">ملاحظات الطلب والتوصيل</label>
    <input id="ord-notes" class="input" value="${escapeHtml(assignState.notes)}" placeholder="العنوان، وقت التسليم، أو ملاحظات إضافية" ${readOnly ? 'disabled' : ''}>
    </div>
    </div>

    ${shamCashSectionHtml}

    <div class="flex-between">
    <div class="text-sm">
    المجموع: <strong>${formatMoney(subtotal)}</strong>
    ${discount > 0 ? ` · الحسم: <strong>${formatMoney(discount)}</strong>` : ''}
    · الإجمالي النهائي: <strong class="text-xl">${formatMoney(total)}</strong>
    </div>
    <button type="button" id="ord-confirm-btn" class="btn btn--gold" ${hasStockConflict || readOnly ? 'disabled' : ''}>
    ${
      assignState.paymentType === 'shamcash'
      ? 'إرسال رقم الحوالة وتأكيد الطلب ✓'
      : isStaffCreator
      ? 'اعتماد الطلب وإصدار الفاتورة ✓'
      : 'تأكيد وإرسال الطلب ✓'
    }
    </button>
    </div>
    </div>
    `;

    // Cart item qty controls
    const afterCartEdit = async () => {
      const remaining = await findCartStockConflicts(allProducts);
      if (remaining.length === 0) clearStockConflictAlert();
      await renderGlobalStockConflictBanner(() => renderAssignCartSection());
      await renderAssignCartSection();
    };

    section.querySelectorAll('[data-ord-cart-clamp]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [pid, vid] = btn.dataset.ordCartClamp.split('::');
        const maxQty = Math.max(1, Number(btn.dataset.maxQty || 1));
        setState({
          cart: getState().cart.map((c) =>
          c.productId === pid && c.variantId === vid ? { ...c, qty: maxQty } : c
          )
        });
        await afterCartEdit();
      });
    });

    section.querySelectorAll('[data-ord-cart-inc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [pid, vid] = btn.dataset.ordCartInc.split('::');
        const prod = productMap.get(pid);
        const variant = prod?.variants.find((v) => v.id === vid);
        const maxStock = variant ? Number(variant.stock || 0) : 0;
        const nextCart = getState().cart.map((c) =>
        c.productId === pid && c.variantId === vid
        ? { ...c, qty: Math.min(maxStock, c.qty + 1) }
        : c
        );
        setState({ cart: nextCart });
        await afterCartEdit();
      });
    });

    section.querySelectorAll('[data-ord-cart-dec]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [pid, vid] = btn.dataset.ordCartDec.split('::');
        const nextCart = getState()
        .cart.map((c) =>
        c.productId === pid && c.variantId === vid ? { ...c, qty: c.qty - 1 } : c
        )
        .filter((c) => c.qty > 0);
        setState({ cart: nextCart });
        await afterCartEdit();
      });
    });

    section.querySelectorAll('[data-ord-cart-rem]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const [pid, vid] = btn.dataset.ordCartRem.split('::');
        const nextCart = getState().cart.filter(
          (c) => !(c.productId === pid && c.variantId === vid)
        );
        setState({ cart: nextCart });
        await afterCartEdit();
      });
    });

    // Staff customer selector controls
    if (isStaffCreator && !readOnly) {
      section.querySelectorAll('[data-ord-cust-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          assignState.customerMode = btn.dataset.ordCustMode;
          assignState.shamCashAccountDirty = false;
          syncDefaultShamCashIfClean();
          renderAssignCartSection();
        });
      });

      if (assignState.customerMode === 'existing') {
        const searchInput = section.querySelector('#ord-cust-search');
        const resultsEl = section.querySelector('#ord-cust-results');
        renderSmartCustomerResults(resultsEl);

        searchInput?.addEventListener('input', (e) => {
          assignState.searchQuery = e.target.value;
          renderSmartCustomerResults(resultsEl);
        });

        searchInput?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const first = resultsEl?.querySelector('[data-ord-pick-cust]');
            if (first) first.click();
          }
        });
      } else {
        section.querySelector('#ord-nc-name')?.addEventListener('input', (e) => {
          assignState.newCust.name = e.target.value;
        });
        section.querySelector('#ord-nc-shop')?.addEventListener('input', (e) => {
          assignState.newCust.shopName = e.target.value;
        });
        section.querySelector('#ord-nc-phone')?.addEventListener('input', (e) => {
          assignState.newCust.phone = e.target.value;
        });
        section.querySelector('#ord-nc-sham')?.addEventListener('input', (e) => {
          assignState.newCust.shamCashAccount = e.target.value;
          if (!assignState.shamCashAccountDirty) {
            assignState.shamCashAccount = e.target.value.trim();
            const shamInp = section.querySelector('#ord-shamcash-account');
            if (shamInp) shamInp.value = assignState.shamCashAccount;
          }
        });
        section.querySelector('#ord-nc-address')?.addEventListener('input', (e) => {
          assignState.newCust.address = e.target.value;
        });
        section.querySelector('#ord-nc-tier')?.addEventListener('change', (e) => {
          assignState.newCust.tier = e.target.value;
          renderAssignCartSection();
        });
        section.querySelector('#ord-nc-create-login')?.addEventListener('change', (e) => {
          assignState.newCust.createLogin = e.target.checked;
          renderAssignCartSection();
        });
        section.querySelector('#ord-nc-username')?.addEventListener('input', (e) => {
          assignState.newCust.username = e.target.value;
        });
        section.querySelector('#ord-nc-password')?.addEventListener('input', (e) => {
          assignState.newCust.password = e.target.value;
        });
      }
    }

    section.querySelector('#ord-pay-type')?.addEventListener('change', (e) => {
      assignState.paymentType = e.target.value;
      if (assignState.paymentType === 'shamcash') {
        syncDefaultShamCashIfClean();
      }
      renderAssignCartSection();
    });

    section.querySelector('#ord-copy-shamcash')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(COMPANY_SHAM_CASH_ACCOUNT);
        showToast(`تم نسخ رقم حساب شام كاش للشركة: ${COMPANY_SHAM_CASH_ACCOUNT}`, 'success');
      } catch {
        showToast(`رقم حساب شام كاش للشركة: ${COMPANY_SHAM_CASH_ACCOUNT}`);
      }
    });

    section.querySelector('#ord-shamcash-account')?.addEventListener('input', (e) => {
      assignState.shamCashAccount = e.target.value;
      assignState.shamCashAccountDirty = true;
    });

    section.querySelector('#ord-shamcash-ref')?.addEventListener('input', (e) => {
      assignState.shamCashTransferRef = e.target.value;
    });

    section.querySelector('#ord-notes')?.addEventListener('input', (e) => {
      assignState.notes = e.target.value;
    });

    section.querySelector('#ord-coupon')?.addEventListener('input', (e) => {
      assignState.couponInput = e.target.value;
    });

    section.querySelector('#ord-apply-coupon')?.addEventListener('click', () => {
      const code = (section.querySelector('#ord-coupon')?.value || '').trim().toUpperCase();
      if (code === 'ACTIVEX10') {
        setState({ coupon: code });
        showToast('تم تفعيل خصم 10% بنجاح', 'success');
      } else {
        setState({ coupon: null });
        showToast('كود الخصم غير صالح', 'danger');
      }
      renderAssignCartSection();
    });

    // Confirm & Create Order
    section.querySelector('#ord-confirm-btn')?.addEventListener('click', async () => {
      try {
        const currentUser = getState().user;
        if (!currentUser || !canCompleteCheckout(currentUser)) {
          await renderPage();
          promptLoginModal({ message: 'يرجى تسجيل الدخول أولاً لإتمام طلب الشراء' });
          return;
        }

        if (isStaffOfflineReadOnly()) {
          showToast('لا يمكن للحسابات الإدارية اعتماد طلبات أثناء عدم الاتصال بالخادم.', 'danger');
          return;
        }

        const liveConflicts = await findCartStockConflicts();
        if (liveConflicts.length > 0) {
          await refreshAllData();
          await renderGlobalStockConflictBanner(() => renderAssignCartSection());
          await renderAssignCartSection();
          showToast('لا يمكن إتمام الطلب — يوجد منتج نفدت كميته من المستودع، يرجى إزالته من السلة أولاً.', 'danger');
          return;
        }

        let targetCustomerId = currentUser.customerId || '';
        let targetCustomerName = currentUser.name;

        if (assignState.paymentType === 'shamcash') {
          if (!assignState.shamCashAccount.trim()) {
            showToast('يرجى إدخال رقم حساب شام كاش المُرسَل منه', 'danger');
            section.querySelector('#ord-shamcash-account')?.focus();
            return;
          }
          if (!assignState.shamCashTransferRef.trim()) {
            showToast('يرجى إدخال رقم الحوالة كخطوة أخيرة لإتمام الدفع عبر شام كاش', 'danger');
            section.querySelector('#ord-shamcash-ref')?.focus();
            return;
          }
        }

        if (isStaffCreator) {
          if (assignState.customerMode === 'new') {
            if (!assignState.newCust.name.trim()) {
              showToast('يرجى إدخال اسم الزبون الجديد', 'danger');
              return;
            }
            if (assignState.newCust.createLogin && !assignState.newCust.username.trim()) {
              showToast('يرجى إدخال اسم المستخدم للزبون الجديد أو إلغاء خيار إنشاء الحساب', 'danger');
              return;
            }
            const created = await api.createCustomerWithOptionalAccount({
              name: assignState.newCust.name,
              shopName: assignState.newCust.shopName,
              phone: assignState.newCust.phone,
              shamCashAccount: assignState.newCust.shamCashAccount,
              tier: assignState.newCust.tier,
              address: assignState.newCust.address,
              username: assignState.newCust.createLogin ? assignState.newCust.username : '',
              password: assignState.newCust.createLogin ? assignState.newCust.password : '',
              actorRole: currentUser.role
            });
            targetCustomerId = created.customer.id;
            targetCustomerName = created.customer.shopName
            ? `${created.customer.name} — ${created.customer.shopName}`
            : created.customer.name;
            assignState.newCust = {
              name: '',
              shopName: '',
              phone: '',
              shamCashAccount: '',
              tier: 'retail',
              address: '',
              createLogin: false,
              username: '',
              password: ''
            };
            assignState.customerMode = 'existing';
            assignState.selectedCustId = targetCustomerId;
          } else {
            const picked = customerIndex.find((c) => c.id === assignState.selectedCustId);
            if (!picked) {
              showToast('يرجى البحث عن الزبون المسجل وتحديده قبل اعتماد الطلب', 'danger');
              return;
            }
            targetCustomerId = picked.id;
            targetCustomerName = picked.shopName
            ? `${picked.name} — ${picked.shopName}`
            : picked.name;
          }
        } else if (assignState.paymentType === 'credit' && !currentUser.customerId) {
          showToast('الدفع الآجل متاح فقط للزبائن المسجلين بحساب', 'danger');
          return;
        }

        const items = resolvedRows
        .filter((r) => r.prod && r.variant)
        .map(({ prod, variant, qty, unitPrice }) => ({
          productId: prod.id,
          variantId: variant.id,
          sku: variant.sku,
          name: prod.name,
          variantLabel: variant.label,
          qty,
          unitPrice,
          costPrice: variant.costPrice
        }));

        const order = await api.createOrder({
          customerId: targetCustomerId,
          customerName: targetCustomerName,
          items,
          discount,
          paymentType: assignState.paymentType,
          shamCashAccount: assignState.paymentType === 'shamcash' ? assignState.shamCashAccount.trim() : '',
                                            shamCashTransferRef: assignState.paymentType === 'shamcash' ? assignState.shamCashTransferRef.trim() : '',
                                            notes: assignState.notes.trim(),
                                            actorRole: currentUser.role,
                                            createdByUserId: currentUser.id,
                                            createdBy: currentUser.name
        });

        const wasSham = assignState.paymentType === 'shamcash';
        setState({ cart: [], coupon: null });
        clearStockConflictAlert();
        assignState.notes = '';
        assignState.couponInput = '';
        assignState.shamCashTransferRef = '';
        assignState.shamCashAccountDirty = false;
        assignState.paymentType = 'cash';

        await refreshAllData();
        await renderPage();
        openInvoiceModal(order);

        if (!order.synced) {
          showToast(
            `تم حفظ الفاتورة ${order.orderNumber} محلياً وسيتم إرسالها للخادم تلقائياً فور عودة الإنترنت`,
            'default'
          );
        } else {
          showToast(
            wasSham
            ? `تم تسجيل الفاتورة ${order.orderNumber} — الحالة الآن: انتظار تأكيد عملية الدفع`
            : `تم تسجيل الفاتورة ${order.orderNumber} باسم "${targetCustomerName}" بنجاح`,
            'success'
          );
        }
      } catch (err) {
        showToast(err.message || 'تعذّر اعتماد الطلب', 'danger');
      }
    });
}

async function renderOrdersHistory() {
  const { user } = getState();
  const root = document.getElementById('orders-list-root');
  const subtitleEl = document.getElementById('orders-history-subtitle');
  const kpiRow = document.getElementById('orders-kpi-row');
  const filtersEl = document.getElementById('orders-status-filters');
  const balancePill = document.getElementById('orders-balance-pill');
  const balanceVal = document.getElementById('orders-balance-val');
  if (!root || !user) return;

  const staffManage = canStaffManageOrder(user);
  const canRetry = canRequestPaymentRetry(user);
  const readOnly = isStaffOfflineReadOnly();

  if (user.role === 'customer' && user.customerId && balancePill && balanceVal) {
    const cust = await api.getCustomerById(user.customerId);
    balancePill.hidden = false;
    balanceVal.textContent = formatMoney(cust?.balance || 0);
  } else if (balancePill) {
    balancePill.hidden = true;
  }

  let scopedOrders = [];
  if (user.role === 'customer') {
    scopedOrders = allOrders.filter((o) => o.customerId === user.customerId);
    if (subtitleEl) {
      subtitleEl.textContent =
      'فواتيرك وطلباتك المسجلة — يمكنك تعديل الفاتورة أو تصحيح بيانات الدفع طالما لم يتم تأكيد الدفع ولم تنتقل من مرحلة المراجعة.';
    }
  } else if (user.role === 'sales') {
    if (historyState.salesScope === 'mine') {
      scopedOrders = allOrders.filter(
        (o) => o.createdByUserId === user.id || o.createdBy === user.name
      );
    } else {
      scopedOrders = allOrders;
    }
    if (subtitleEl) {
      subtitleEl.textContent =
      'يمكنك تعديل حالة الفواتير وبياناتها وتأكيد حوالات شام كاش أو طلب إعادة إدخال الدفع مباشرة من هنا.';
    }
  } else if (user.role === 'accountant') {
    scopedOrders = allOrders;
    if (subtitleEl) {
      subtitleEl.textContent =
      'استعراض كافة الفواتير وبيانات الدفع (نقدي / آجل / شام كاش ورقم الحوالة) وطلب إعادة إدخال بيانات الدفع عند فشل التحويل.';
    }
  } else {
    scopedOrders = allOrders;
    if (subtitleEl) {
      subtitleEl.textContent =
      'إدارة جميع الفواتير والطلبات وتعديل حالاتها وبياناتها ومراجعة حوالات شام كاش مباشرة من هذه الصفحة.';
    }
  }

  const activeOrders = scopedOrders.filter((o) => o.status !== 'cancelled');
  const totalAmount = activeOrders.reduce((s, o) => s + Number(o.total || 0), 0);
  const awaitingPayCount = scopedOrders.filter(
    (o) => o.status === 'awaiting_payment_confirmation' || o.status === 'payment_retry_required'
  ).length;
  const pendingCount = scopedOrders.filter((o) => o.status === 'pending').length;

  if (kpiRow) {
    kpiRow.innerHTML = `
    <div class="card kpi-card">
    <span class="kpi-card__label">عدد الفواتير</span>
    <span class="kpi-card__value">${scopedOrders.length}</span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">بانتظار تأكيد / تصحيح الدفع</span>
    <span class="kpi-card__value" style="color: var(--color-warning)">${awaitingPayCount}</span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">قيد المراجعة</span>
    <span class="kpi-card__value" style="color: var(--color-warning)">${pendingCount}</span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">إجمالي القيمة المؤكدة</span>
    <span class="kpi-card__value" style="color: var(--color-primary)">${formatMoney(totalAmount)}</span>
    </div>
    `;
  }

  const statusList = [
    { key: 'all', label: 'الكل' },
    { key: 'awaiting_payment_confirmation', label: 'انتظار تأكيد الدفع' },
    { key: 'payment_retry_required', label: 'إعادة إدخال الدفع' },
    { key: 'pending', label: 'قيد المراجعة' },
    { key: 'preparing', label: 'قيد التجهيز' },
    { key: 'shipped', label: 'جاري الشحن' },
    { key: 'delivered', label: 'تم التسليم' },
    { key: 'cancelled', label: 'ملغي' }
  ];

  if (filtersEl) {
    const scopeBtns =
    user.role === 'sales'
    ? `
    <button type="button" class="pill-btn" data-sales-scope="mine" aria-pressed="${historyState.salesScope === 'mine'}">طلباتي كمندوب</button>
    <button type="button" class="pill-btn" data-sales-scope="all" aria-pressed="${historyState.salesScope === 'all'}">كل الطلبات</button>
    <span aria-hidden="true" style="color: var(--color-border);">|</span>`
    : '';

    filtersEl.innerHTML = `
    ${scopeBtns}
    ${statusList
      .map(
        (st) => `
        <button type="button" class="pill-btn" data-ord-status="${st.key}" aria-pressed="${historyState.statusFilter === st.key}">
        ${st.label}
        </button>`
      )
      .join('')}
      `;
  }

  const q = normalizeSearchText(historyState.searchQuery);
  const visible = scopedOrders.filter((o) => {
    if (historyState.statusFilter !== 'all' && o.status !== historyState.statusFilter) return false;
    if (!q) return true;
    return (
      normalizeSearchText(o.orderNumber).includes(q) ||
      normalizeSearchText(o.customerName).includes(q) ||
      normalizeSearchText(o.notes).includes(q) ||
      normalizeSearchText(o.shamCashAccount).includes(q) ||
      normalizeSearchText(o.shamCashTransferRef).includes(q) ||
      (o.items || []).some(
        (i) =>
        normalizeSearchText(i.name).includes(q) ||
        normalizeSearchText(i.variantLabel).includes(q) ||
        normalizeSearchText(i.sku).includes(q)
      )
    );
  });

  if (visible.length === 0) {
    root.innerHTML = `<p class="text-sm text-muted">لا توجد فواتير أو طلبات مطابقة حالياً.</p>`;
    return;
  }

  root.innerHTML = `
  <div class="bulk-list-wrap">
  <div class="bulk-list bulk-list--unbounded" role="list" aria-label="قائمة الطلبات والفواتير">
  ${visible
    .map((o) => {
      const st = ORDER_STATUS_MAP[o.status] || { label: o.status, cls: 'badge--muted' };
      const previewItems = o.items
      .slice(0, 3)
      .map((i) => `${i.variantLabel || i.name} (×${i.qty})`)
      .join('، ');
      const extra = o.items.length > 3 ? ` +${o.items.length - 3} أصناف` : '';
      const shamMeta =
      o.paymentType === 'shamcash'
      ? `<span>· حساب شام كاش: <strong dir="ltr">${escapeHtml(o.shamCashAccount || '-')}</strong> · حوالة: <strong dir="ltr">${escapeHtml(o.shamCashTransferRef || '-')}</strong></span>`
      : '';

      const custEditable = canCustomerEditOrder(o, user);
      const showRetryNotice = o.status === 'payment_retry_required';

      return `
      <div class="bulk-row ${showRetryNotice ? 'is-conflict' : ''}" role="listitem">
      <div class="bulk-row__info">
      <div class="bulk-row__text">
      <div class="bulk-row__title">
      فاتورة ${escapeHtml(o.orderNumber)} — ${escapeHtml(o.customerName)}
      </div>
      <div class="bulk-row__meta">
      <span>التاريخ: ${escapeHtml(o.createdAt)}</span>
      ${o.createdBy ? `<span>· بواسطة: ${escapeHtml(o.createdBy)}</span>` : ''}
      ${shamMeta}
      <span>· ${escapeHtml(previewItems + extra)}</span>
      </div>
      ${
        showRetryNotice
        ? `<div class="text-xs font-bold mt-xs" style="color: var(--color-danger);">
        ⚠️ ${escapeHtml(o.paymentRetryReason || 'مطلوب إعادة إدخال بيانات الدفع الإلكتروني')}
        </div>`
        : ''
      }
      </div>
      </div>
      <div class="bulk-row__controls">
      ${!o.synced ? '<span class="badge badge--warning">بانتظار الإرسال للخادم</span>' : ''}
      ${getPaymentBadgeHtml(o)}
      ${
        staffManage
        ? `<select class="input--compact" style="inline-size: auto; min-inline-size: 10.5rem;" aria-label="تغيير حالة الفاتورة ${escapeHtml(o.orderNumber)}" data-inline-status-order="${escapeHtml(o.id)}" ${readOnly ? 'disabled' : ''}>
        ${ORDER_STATUS_OPTIONS.map(
          (opt) =>
          `<option value="${opt.value}" ${o.status === opt.value ? 'selected' : ''}>${opt.label}</option>`
        ).join('')}
        </select>`
        : `<span class="badge ${st.cls}">${st.label}</span>`
      }
      <strong class="bulk-row__price">${formatMoney(o.total)}</strong>
      ${
        staffManage && (o.status === 'awaiting_payment_confirmation' || o.status === 'payment_retry_required')
        ? `<button type="button" class="btn btn--gold btn--sm" data-confirm-sham-order="${escapeHtml(o.id)}" ${readOnly ? 'disabled' : ''}>تأكيد الدفع ✓</button>`
        : ''
      }
      ${
        canRetry &&
        o.paymentType === 'shamcash' &&
        !['shipped', 'delivered', 'cancelled'].includes(o.status)
        ? `<button type="button" class="btn btn--danger btn--sm" data-request-retry-order="${escapeHtml(o.id)}" ${readOnly ? 'disabled' : ''}>إعادة إدخال الدفع</button>`
        : ''
      }
      ${
        staffManage
        ? `<button type="button" class="btn btn--secondary btn--sm" data-edit-order="${escapeHtml(o.id)}" ${readOnly ? 'disabled' : ''}>تعديل</button>`
        : custEditable
        ? `<button type="button" class="btn ${showRetryNotice ? 'btn--gold' : 'btn--secondary'} btn--sm" data-edit-order="${escapeHtml(o.id)}">
        ${showRetryNotice ? 'تصحيح الدفع / تعديل' : 'تعديل'}
        </button>`
        : ''
      }
      <button type="button" class="btn btn--secondary btn--sm" data-open-invoice="${escapeHtml(o.id)}">
      عرض / طباعة
      </button>
      </div>
      </div>`;
    })
    .join('')}
    </div>
    </div>
    `;

    root.querySelectorAll('[data-open-invoice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const order = allOrders.find((o) => o.id === btn.dataset.openInvoice);
        if (order) openInvoiceModal(order);
      });
    });

    root.querySelectorAll('[data-edit-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const order = allOrders.find((o) => o.id === btn.dataset.editOrder);
        if (order) openOrderEditModal(order);
      });
    });

    root.querySelectorAll('[data-request-retry-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const order = allOrders.find((o) => o.id === btn.dataset.requestRetryOrder);
        if (order) openRequestPaymentRetryModal(order);
      });
    });

    root.querySelectorAll('[data-inline-status-order]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const orderId = sel.dataset.inlineStatusOrder;
        const nextStatus = sel.value;
        const order = allOrders.find((o) => o.id === orderId);

        if (nextStatus === 'payment_retry_required' && order) {
          sel.value = order.status;
          openRequestPaymentRetryModal(order);
          return;
        }

        try {
          await api.updateOrderStatus(orderId, nextStatus, { actorRole: user?.role });
          await refreshAllData();
          await renderOrdersHistory();
          showToast('تم تحديث حالة الفاتورة بنجاح', 'success');
        } catch (err) {
          showToast(err.message || 'تعذّر تحديث حالة الفاتورة', 'danger');
          await renderOrdersHistory();
        }
      });
    });

    root.querySelectorAll('[data-confirm-sham-order]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const orderId = btn.dataset.confirmShamOrder;
        const order = allOrders.find((o) => o.id === orderId);
        try {
          await api.updateOrderStatus(orderId, 'preparing', { actorRole: user?.role });
          await refreshAllData();
          await renderOrdersHistory();
          showToast(
            `تم تأكيد حوالة شام كاش للطلب ${order?.orderNumber || ''} ونقله إلى قيد التجهيز`,
            'success'
          );
        } catch (err) {
          showToast(err.message || 'تعذّر تأكيد عملية الدفع', 'danger');
        }
      });
    });
}

async function refreshAllData() {
  const [products, orders, cIndex] = await Promise.all([
    api.getProducts(),
                                                       api.getOrders(),
                                                       api.getCustomersSearchIndex()
  ]);
  allProducts = products;
  allOrders = orders;
  customerIndex = cIndex;
  if (!assignState.selectedCustId && customerIndex.length > 0) {
    assignState.selectedCustId = customerIndex[0].id;
  }
}

async function renderPage() {
  const { user, cart } = getState();
  const loginGateEl = document.getElementById('orders-login-gate');
  const loginGateDesc = document.getElementById('orders-login-gate-desc');
  const contentEl = document.getElementById('orders-page-content');
  const offlineBanner = document.getElementById('orders-staff-offline-banner');
  const assignSection = document.getElementById('assign-cart');
  const listRoot = document.getElementById('orders-list-root');

  // في حال كان المستخدم لا يملك صلاحية الوصول لصفحة الفواتير (مثل أمين المستودع) يُنقل مباشرة للوحة الإدارة
  if (user && !canViewOrdersPage(user)) {
    window.location.replace('./admin.html');
    return;
  }

  // إخفاء ومسح كامل البيانات فوراً إذا لم يكن هناك تسجيل دخول (بما في ذلك بعد الضغط على تسجيل الخروج)
  if (!user) {
    document.getElementById('invoice-modal')?.close();
    document.getElementById('order-edit-modal')?.close();
    if (offlineBanner) offlineBanner.hidden = true;
    if (contentEl) contentEl.hidden = true;
    if (assignSection) assignSection.innerHTML = '';
    if (listRoot) listRoot.innerHTML = '';
    if (loginGateEl) loginGateEl.hidden = false;
    if (loginGateDesc) {
      loginGateDesc.textContent =
      cart.length > 0
      ? `لديك ${cart.reduce((s, i) => s + i.qty, 0)} قطعة محفوظة في سلة المشتريات — سجّل دخولك الآن لإتمام الطلب واختيار طريقة الدفع.`
      : 'يرجى تسجيل الدخول بحسابك كزبون أو موظف لإتمام طلب الشراء واستعراض الفواتير.';
    }
    return;
  }

  if (loginGateEl) loginGateEl.hidden = true;
  if (contentEl) contentEl.hidden = false;
  if (offlineBanner) offlineBanner.hidden = !isStaffOfflineReadOnly();

  await renderGlobalStockConflictBanner(() => renderAssignCartSection());
  await renderAssignCartSection();
  await renderOrdersHistory();
}

async function bootstrapOrdersPage() {
  registerServiceWorker();
  initNetworkIndicator();
  initPWAInstall();

  const yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  await api.init();
  await refreshAllData();

  await setupStorefrontAuth(async () => {
    assignState.shamCashAccountDirty = false;
    updateHeaderForUser();
    await refreshAllData();
    await renderPage();
  });

  document.getElementById('orders-gate-login-btn')?.addEventListener('click', () => {
    promptLoginModal();
  });

  document.getElementById('invoice-modal')?.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => document.getElementById('invoice-modal')?.close());
  });

  document.getElementById('order-edit-modal')?.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => document.getElementById('order-edit-modal')?.close());
  });

  document.getElementById('orders-filter-search')?.addEventListener('input', (e) => {
    historyState.searchQuery = e.target.value;
    renderOrdersHistory();
  });

  document.getElementById('orders-status-filters')?.addEventListener('click', (e) => {
    const scopeBtn = e.target.closest('[data-sales-scope]');
    if (scopeBtn) {
      historyState.salesScope = scopeBtn.dataset.salesScope;
      renderOrdersHistory();
      return;
    }
    const statusBtn = e.target.closest('[data-ord-status]');
    if (statusBtn) {
      historyState.statusFilter = statusBtn.dataset.ordStatus;
      renderOrdersHistory();
    }
  });

  const handleLiveRefresh = async () => {
    await refreshAllData();
    await renderPage();
  };

  window.addEventListener('activex:sync-completed', handleLiveRefresh);
  window.addEventListener('activex:stock-conflict', handleLiveRefresh);
  window.addEventListener('activex:connection-change', handleLiveRefresh);

  updateHeaderForUser();
  await renderPage();
}

bootstrapOrdersPage();
