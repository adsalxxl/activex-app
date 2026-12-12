import { api, COMPANY_SHAM_CASH_ACCOUNT } from '../../core/api.js';
import {
  getState,
  formatMoney,
    escapeHtml,
    showToast,
    exportToCSV,
    isServerOnline
} from '../../core/store.js';
import { getVariantPrice } from '../../core/variants.js';
import { canCreateCustomerOrder } from '../auth/auth.js';
import {
  ORDER_STATUS_OPTIONS,
  ORDER_STATUS_MAP,
  getPaymentShortLabel,
  canRequestPaymentRetry,
  buildPrintableInvoiceHtml,
  printInvoiceElement
} from '../../core/invoice.js';

let salesStatusFilter = 'all';
let salesSearchQuery = '';

function normalizeSearchText(str) {
  return String(str || '')
  .trim()
  .toLowerCase()
  .replace(/[أإآ]/g, 'ا')
  .replace(/ة/g, 'ه')
  .replace(/ى/g, 'ي')
  .replace(/\s+/g, ' ');
}

function searchCustomersSmart(customerIndex, rawQuery) {
  const q = normalizeSearchText(rawQuery);
  if (!q) {
    return customerIndex.slice(0, 12).map((c) => ({ customer: c, matchReason: '' }));
  }

  const results = [];
  for (const c of customerIndex) {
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

export async function renderSalesModule(container, openModal, closeModal, onRefresh) {
  const { user, cart } = getState();
  const readOnly = !isServerOnline();
  const dis = readOnly ? 'disabled' : '';
  const canCreateOrder = canCreateCustomerOrder(user);
  const canRetry = canRequestPaymentRetry(user);

  const [orders, products, initialCustomerIndex] = await Promise.all([
    api.getOrders(),
                                                                     api.getProducts(),
                                                                     api.getCustomersSearchIndex()
  ]);

  let customerIndex = initialCustomerIndex;
  const customerById = new Map(customerIndex.map((c) => [c.id, c]));

  const activeOrders = orders.filter((o) => o.status !== 'cancelled');
  const totalRevenue = activeOrders.reduce((s, o) => s + Number(o.total || 0), 0);
  const awaitingPaymentCount = orders.filter(
    (o) => o.status === 'awaiting_payment_confirmation' || o.status === 'payment_retry_required'
  ).length;
  const pendingCount = orders.filter((o) => o.status === 'pending').length;
  const cartQty = (cart || []).reduce((s, i) => s + Number(i.qty || 0), 0);

  const q = normalizeSearchText(salesSearchQuery);
  const filteredOrders = orders.filter((o) => {
    if (salesStatusFilter !== 'all' && o.status !== salesStatusFilter) return false;
    if (!q) return true;
    return (
      normalizeSearchText(o.orderNumber).includes(q) ||
      normalizeSearchText(o.customerName).includes(q) ||
      normalizeSearchText(o.shamCashAccount).includes(q) ||
      normalizeSearchText(o.shamCashTransferRef).includes(q) ||
      normalizeSearchText(o.notes).includes(q)
    );
  });

  const openRetryPaymentModal = (order) => {
    if (readOnly) {
      showToast('لا يمكن طلب إعادة إدخال الدفع أثناء عدم الاتصال بالخادم.', 'danger');
      return;
    }
    openModal(
      `طلب إعادة إدخال بيانات الدفع — ${order.orderNumber}`,
      `
      <form id="sales-retry-pay-form" class="field">
      <div class="card--subtle text-xs">
      سيتم تنبيه الزبون <strong>${escapeHtml(order.customerName)}</strong> لإعادة إدخال رقم حساب شام كاش ورقم الحوالة على نفس الفاتورة دون إعادة إدخال المنتجات.
      </div>
      <div class="field">
      <label for="sales-retry-reason">سبب طلب إعادة إدخال الدفع *</label>
      <textarea id="sales-retry-reason" rows="3" required>${escapeHtml(order.paymentRetryReason || 'تعذّر التحقق من رقم الحوالة — يرجى التأكد وإعادة إدخال رقم الحساب ورقم الحوالة.')}</textarea>
      </div>
      <div class="flex-between">
      <button type="button" id="sales-retry-cancel" class="btn btn--secondary btn--sm">إلغاء</button>
      <button type="submit" class="btn btn--danger">إرسال طلب تصحيح الدفع</button>
      </div>
      </form>`
    );

    document.getElementById('sales-retry-cancel')?.addEventListener('click', closeModal);
    document.getElementById('sales-retry-pay-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.requestOrderPaymentRetry({
          orderId: order.id,
          reason: document.getElementById('sales-retry-reason')?.value.trim() || '',
                                           actorRole: user?.role
        });
        closeModal();
        showToast(`تم إرسال طلب إعادة إدخال الدفع للفاتورة ${order.orderNumber}`, 'success');
        onRefresh();
      } catch (err) {
        showToast(err.message || 'تعذّر إرسال الطلب', 'danger');
      }
    });
  };

  container.innerHTML = `
  ${
    readOnly
    ? `
    <div class="staff-offline-banner" role="alert">
    <span>لا يوجد اتصال بالخادم حالياً — وضع العرض فقط. تم تعطيل إنشاء الطلبات وتعديل الحالات وتأكيد الدفع حتى عودة الاتصال.</span>
    </div>`
    : ''
  }

  <div class="kpi-grid">
  <div class="card kpi-card">
  <span class="kpi-card__label">إجمالي الطلبات</span>
  <span class="kpi-card__value">${orders.length}</span>
  </div>
  <div class="card kpi-card">
  <span class="kpi-card__label">بانتظار تأكيد / تصحيح الدفع</span>
  <span class="kpi-card__value" style="color: var(--color-warning)">${awaitingPaymentCount}</span>
  </div>
  <div class="card kpi-card">
  <span class="kpi-card__label">طلبات بانتظار المراجعة</span>
  <span class="kpi-card__value" style="color: var(--color-warning)">${pendingCount}</span>
  </div>
  <div class="card kpi-card">
  <span class="kpi-card__label">قيمة المبيعات المؤكدة</span>
  <span class="kpi-card__value" style="color: var(--color-primary)">${formatMoney(totalRevenue)}</span>
  </div>
  </div>

  ${
    canCreateOrder && cartQty > 0
    ? `
    <div class="card--gold-highlight flex-between">
    <div>
    <strong class="text-sm">لديك ${cartQty} قطعة في سلة المتجر بانتظار إسنادها لزبون</strong>
    <p class="text-xs text-muted">انتقل لصفحة الطلبات والفواتير لتحديد الزبون بالبحث الذكي أو تسجيل زبون جديد واعتماد السلة فوراً.</p>
    </div>
    <a href="./orders.html#assign-cart" class="btn btn--gold btn--sm">تحديد الزبون وإتمام السلة ←</a>
    </div>`
    : ''
  }

  <section class="card">
  <div class="flex-between">
  <div>
  <h2>سجل المبيعات وطلبات الزبائن</h2>
  <p class="text-xs text-muted">تأكيد حوالات شام كاش، طلب إعادة إدخال الدفع عند الفشل، تحديث حالة الطلبات، وطباعة الفواتير.</p>
  </div>
  <div class="flex-gap">
  <button type="button" id="sales-export-csv" class="btn btn--secondary btn--sm">تصدير المبيعات CSV</button>
  ${
    canCreateOrder
    ? `
    <a href="./customer-profile.html" class="btn btn--secondary btn--sm">ملفات الزبائن والمواقع GPS</a>
    <a href="./orders.html" class="btn btn--secondary btn--sm">صفحة الفواتير والتعديل المباشر</a>
    <button type="button" id="sales-new-order" class="btn btn--primary btn--sm" ${dis}>+ إنشاء طلب لزبون</button>
    `
    : ''
  }
  </div>
  </div>

  <div class="flex-between mt-sm">
  <input type="search" id="sales-filter-search" class="input" style="max-inline-size: 22rem" value="${escapeHtml(salesSearchQuery)}" placeholder="ابحث برقم الطلب، الزبون، أو رقم حوالة شام كاش...">
  <div class="filter-bar" role="group" aria-label="تصفية الطلبات حسب الحالة">
  <button type="button" class="pill-btn" data-sales-status-filter="all" aria-pressed="${salesStatusFilter === 'all'}">الكل (${orders.length})</button>
  <button type="button" class="pill-btn" data-sales-status-filter="awaiting_payment_confirmation" aria-pressed="${salesStatusFilter === 'awaiting_payment_confirmation'}">انتظار تأكيد الدفع</button>
  <button type="button" class="pill-btn" data-sales-status-filter="payment_retry_required" aria-pressed="${salesStatusFilter === 'payment_retry_required'}">إعادة إدخال الدفع</button>
  <button type="button" class="pill-btn" data-sales-status-filter="pending" aria-pressed="${salesStatusFilter === 'pending'}">قيد المراجعة (${pendingCount})</button>
  <button type="button" class="pill-btn" data-sales-status-filter="preparing" aria-pressed="${salesStatusFilter === 'preparing'}">قيد التجهيز</button>
  <button type="button" class="pill-btn" data-sales-status-filter="shipped" aria-pressed="${salesStatusFilter === 'shipped'}">جاري الشحن</button>
  <button type="button" class="pill-btn" data-sales-status-filter="delivered" aria-pressed="${salesStatusFilter === 'delivered'}">تم التسليم</button>
  </div>
  </div>

  <div class="table-wrap mt-md">
  <table class="data-table">
  <thead>
  <tr>
  <th scope="col">رقم الفاتورة</th>
  <th scope="col">التاريخ</th>
  <th scope="col">الزبون / المسجّل</th>
  <th scope="col">بيانات الدفع والحوالة</th>
  <th scope="col">الإجمالي</th>
  <th scope="col">الحالة</th>
  <th scope="col">إجراءات</th>
  </tr>
  </thead>
  <tbody>
  ${
    filteredOrders.length === 0
    ? '<tr><td colspan="7" class="text-xs text-muted">لا توجد طلبات مطابقة للتصفية الحالية.</td></tr>'
    : filteredOrders
    .map((o) => {
      const cust = o.customerId ? customerById.get(o.customerId) : null;
      const payBadge =
      o.paymentType === 'shamcash'
      ? `<span class="badge badge--cream">شام كاش</span>
      <div class="text-xs text-muted mt-xs" style="white-space: normal;">
      حساب: <strong dir="ltr">${escapeHtml(o.shamCashAccount || '-')}</strong><br>
      حوالة: <strong dir="ltr">${escapeHtml(o.shamCashTransferRef || '-')}</strong>
      </div>`
      : o.paymentType === 'credit'
      ? '<span class="badge badge--warning">آجل</span>'
      : '<span class="badge badge--success">نقدي</span>';

      return `
      <tr>
      <td class="font-bold">${escapeHtml(o.orderNumber)}</td>
      <td>${escapeHtml(o.createdAt)}</td>
      <td>
      <div class="flex-gap">
      <strong>${escapeHtml(o.customerName)}</strong>
      ${
        cust
        ? `<a href="./customer-profile.html?id=${encodeURIComponent(cust.id)}" class="badge badge--muted" title="فتح ملف الزبون والموقع الجغرافي">ملف / GPS</a>`
        : ''
      }
      </div>
      <div class="text-xs text-muted">
      ${o.createdBy ? `بواسطة: ${escapeHtml(o.createdBy)}` : ''}
      ${o.notes ? ` · ${escapeHtml(o.notes)}` : ''}
      </div>
      </td>
      <td>${payBadge}</td>
      <td class="font-bold">${formatMoney(o.total)}</td>
      <td>
      <div class="field" style="gap: 0.3rem;">
      <select aria-label="تغيير حالة الطلب ${escapeHtml(o.orderNumber)}" data-status-order="${escapeHtml(o.id)}" ${dis}>
      ${ORDER_STATUS_OPTIONS.map(
        (st) =>
        `<option value="${st.value}" ${o.status === st.value ? 'selected' : ''}>${st.label}</option>`
      ).join('')}
      </select>
      <div class="flex-gap">
      ${
        o.status === 'awaiting_payment_confirmation' || o.status === 'payment_retry_required'
        ? `<button type="button" class="btn btn--gold btn--sm" data-confirm-shamcash="${escapeHtml(o.id)}" ${dis}>تأكيد الدفع ✓</button>`
        : ''
      }
      ${
        canRetry &&
        o.paymentType === 'shamcash' &&
        !['shipped', 'delivered', 'cancelled'].includes(o.status)
        ? `<button type="button" class="btn btn--danger btn--sm" data-sales-retry-pay="${escapeHtml(o.id)}" ${dis}>إعادة إدخال الدفع</button>`
        : ''
      }
      </div>
      </div>
      </td>
      <td>
      <button type="button" class="btn btn--ghost btn--sm" data-print-order="${escapeHtml(o.id)}">عرض / طباعة</button>
      </td>
      </tr>`;
    })
    .join('')
  }
  </tbody>
  </table>
  </div>
  </section>
  `;

  const searchEl = container.querySelector('#sales-filter-search');
  searchEl?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    salesSearchQuery = e.target.value;
    renderSalesModule(container, openModal, closeModal, onRefresh).then(() => {
      const nextEl = container.querySelector('#sales-filter-search');
      if (nextEl) {
        nextEl.focus();
        nextEl.setSelectionRange(pos, pos);
      }
    });
  });

  container.querySelectorAll('[data-sales-status-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      salesStatusFilter = btn.dataset.salesStatusFilter;
      renderSalesModule(container, openModal, closeModal, onRefresh);
    });
  });

  container.querySelectorAll('[data-status-order]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const oid = sel.dataset.statusOrder;
      const ord = orders.find((x) => x.id === oid);
      if (sel.value === 'payment_retry_required' && ord) {
        sel.value = ord.status;
        openRetryPaymentModal(ord);
        return;
      }
      try {
        await api.updateOrderStatus(oid, sel.value, { actorRole: user?.role });
        showToast('تم تحديث حالة الطلب بنجاح', 'success');
        onRefresh();
      } catch (err) {
        showToast(err.message || 'تعذّر تحديث حالة الطلب', 'danger');
        onRefresh();
      }
    });
  });

  container.querySelectorAll('[data-confirm-shamcash]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const oid = btn.dataset.confirmShamcash;
      const ord = orders.find((x) => x.id === oid);
      try {
        await api.updateOrderStatus(oid, 'preparing', { actorRole: user?.role });
        showToast(`تم تأكيد دفع شام كاش للطلب ${ord?.orderNumber || ''} ونقله إلى قيد التجهيز`, 'success');
        onRefresh();
      } catch (err) {
        showToast(err.message || 'تعذّر تأكيد الدفع', 'danger');
      }
    });
  });

  container.querySelectorAll('[data-sales-retry-pay]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = orders.find((x) => x.id === btn.dataset.salesRetryPay);
      if (ord) openRetryPaymentModal(ord);
    });
  });

  // View / Print Clean Printable Invoice
  container.querySelectorAll('[data-print-order]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const order = orders.find((o) => o.id === btn.dataset.printOrder);
      if (!order) return;
      const cust = order.customerId ? customerById.get(order.customerId) : null;
      const invoiceHtml = buildPrintableInvoiceHtml(order, cust);

      openModal(
        `معاينة فاتورة رقم ${order.orderNumber}`,
        `
        <div class="field">
        ${invoiceHtml}
        <div class="flex-gap no-print mt-xs">
        <button type="button" id="trigger-print-btn" class="btn btn--primary">طباعة الفاتورة</button>
        </div>
        </div>`,
        { wide: true }
      );
      document.getElementById('trigger-print-btn')?.addEventListener('click', () => {
        printInvoiceElement(invoiceHtml);
      });
    });
  });

  // Direct Multi-line Order Modal (Admin & Sales Rep ONLY, online only)
  container.querySelector('#sales-new-order')?.addEventListener('click', () => {
    if (readOnly) {
      showToast('لا يمكن إنشاء طلبات أثناء عدم الاتصال بالخادم.', 'danger');
      return;
    }
    if (!canCreateOrder) {
      showToast('هذه الصلاحية محصورة بالمدير العام أو مندوب المبيعات فقط.', 'danger');
      return;
    }

    const draftLines = [];
    const firstCust = customerIndex[0] || null;
    const orderState = {
      customerMode: 'existing',
      searchQuery: '',
      selectedCustId: firstCust?.id || '',
      paymentType: 'cash',
      shamCashAccount: firstCust?.shamCashAccount || '',
      shamCashAccountDirty: false,
      shamCashTransferRef: '',
      notes: '',
      selectedProdId: products[0]?.id || '',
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

    const getEffectiveTierHolder = () => {
      if (orderState.customerMode === 'new') {
        return { tier: orderState.newCust.tier };
      }
      return customerIndex.find((c) => c.id === orderState.selectedCustId) || { tier: 'retail' };
    };

    const syncDefaultSham = () => {
      if (orderState.shamCashAccountDirty) return;
      if (orderState.customerMode === 'new') {
        orderState.shamCashAccount = (orderState.newCust.shamCashAccount || '').trim();
      } else {
        const cust = customerIndex.find((c) => c.id === orderState.selectedCustId);
        orderState.shamCashAccount = (cust?.shamCashAccount || '').trim();
      }
    };

    const repriceDraftLines = () => {
      const tierHolder = getEffectiveTierHolder();
      for (const line of draftLines) {
        const prod = products.find((p) => p.id === line.productId);
        const variant = prod?.variants.find((v) => v.id === line.variantId);
        if (variant) {
          line.unitPrice = getVariantPrice(variant, tierHolder);
        }
      }
    };

    const renderSearchResultsInto = (resultsEl) => {
      if (!resultsEl) return;
      const matches = searchCustomersSmart(customerIndex, orderState.searchQuery);
      if (matches.length === 0) {
        resultsEl.innerHTML = `
        <div class="flex-between" style="padding: 0.4rem;">
        <span class="text-xs text-muted">لا يوجد زبون مطابق لـ "${escapeHtml(orderState.searchQuery)}"</span>
        <button type="button" class="btn btn--primary btn--sm" data-switch-to-new-with-query>
        + تسجيل "${escapeHtml(orderState.searchQuery)}" كزبون جديد
        </button>
        </div>`;
        resultsEl.querySelector('[data-switch-to-new-with-query]')?.addEventListener('click', () => {
          orderState.newCust.name = orderState.searchQuery.trim();
          orderState.customerMode = 'new';
          orderState.shamCashAccountDirty = false;
          syncDefaultSham();
          repriceDraftLines();
          renderRepModal();
        });
        return;
      }

      resultsEl.innerHTML = matches
      .map(({ customer: c, matchReason }) => {
        const isSelected = c.id === orderState.selectedCustId;
        const loginHint = c.usernames?.length ? `دخول: ${c.usernames.join(', ')}` : 'بدون حساب دخول';
        const lastInv = c.orderNumbers?.[0] ? `آخر فاتورة: ${c.orderNumbers[0]}` : 'لا توجد فواتير';
        return `
        <button type="button" class="smart-search-item" data-pick-customer="${escapeHtml(c.id)}" aria-selected="${isSelected}">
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
        </div>
        </div>
        <div class="text-xs font-bold">ذمة: ${formatMoney(c.balance)}</div>
        </button>`;
      })
      .join('');

      resultsEl.querySelectorAll('[data-pick-customer]').forEach((btn) => {
        btn.addEventListener('click', () => {
          orderState.selectedCustId = btn.dataset.pickCustomer;
          orderState.shamCashAccountDirty = false;
          syncDefaultSham();
          repriceDraftLines();
          renderRepModal();
        });
      });
    };

    const renderRepModal = () => {
      syncDefaultSham();
      const selectedCust = customerIndex.find((c) => c.id === orderState.selectedCustId) || null;
      const tierHolder = getEffectiveTierHolder();
      const prod = products.find((p) => p.id === orderState.selectedProdId) || products[0];
      const availableVars = (prod?.variants || []).filter((v) => v.stock > 0);
      const subtotal = draftLines.reduce((s, l) => s + l.unitPrice * l.qty, 0);

      const customerSectionHtml =
      orderState.customerMode === 'existing'
      ? `
      <div class="smart-search-box">
      <label for="qo-cust-search" class="text-xs font-bold">بحث ذكي فوري عن الزبون (بالاسم، المحل، رقم فاتورة، حساب شام كاش، اسم الدخول، أو الهاتف):</label>
      <input type="search" id="qo-cust-search" class="input" autocomplete="off"
      value="${escapeHtml(orderState.searchQuery)}"
      placeholder="مثال: الشفاء، AX-2026-2001، wholesale، 0933...">
      <div id="qo-cust-results" class="smart-search-results" role="listbox" aria-label="نتائج البحث عن الزبائن"></div>
      </div>

      ${
        selectedCust
        ? `
        <div class="selected-customer-card">
        <div>
        <div class="flex-gap">
        <span class="text-xs text-muted">الزبون المحدد:</span>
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
        <a href="./customer-profile.html?id=${encodeURIComponent(selectedCust.id)}" class="btn btn--secondary btn--sm">تعديل البيانات / GPS ↗</a>
        </div>`
        : '<p class="text-xs text-muted">يرجى اختيار زبون من نتائج البحث أعلاه.</p>'
      }`
      : `
      <div class="card--subtle field">
      <strong class="text-sm">بيانات الزبون الجديد</strong>
      <div class="form-grid">
      <div class="field">
      <label for="nc-name" class="text-xs">اسم الزبون الكامل *</label>
      <input id="nc-name" class="input" value="${escapeHtml(orderState.newCust.name)}" placeholder="مثال: د. أحمد الحسن">
      </div>
      <div class="field">
      <label for="nc-shop" class="text-xs">اسم المحل التجاري / الصيدلية</label>
      <input id="nc-shop" class="input" value="${escapeHtml(orderState.newCust.shopName)}" placeholder="مثال: صالون روز للتجميل">
      </div>
      <div class="field">
      <label for="nc-phone" class="text-xs">رقم الهاتف</label>
      <input id="nc-phone" class="input" value="${escapeHtml(orderState.newCust.phone)}" placeholder="09xxxxxxxx">
      </div>
      <div class="field">
      <label for="nc-tier" class="text-xs">الشريحة السعرية</label>
      <select id="nc-tier">
      <option value="retail" ${orderState.newCust.tier === 'retail' ? 'selected' : ''}>مفرق</option>
      <option value="wholesale" ${orderState.newCust.tier === 'wholesale' ? 'selected' : ''}>جملة</option>
      </select>
      </div>
      <div class="field">
      <label for="nc-sham" class="text-xs">رقم حساب شام كاش (اختياري)</label>
      <input id="nc-sham" class="input" dir="ltr" value="${escapeHtml(orderState.newCust.shamCashAccount)}" placeholder="SHAM-xxxxxxxx">
      </div>
      <div class="field">
      <label for="nc-address" class="text-xs">العنوان (اختياري)</label>
      <input id="nc-address" class="input" value="${escapeHtml(orderState.newCust.address)}" placeholder="المدينة / الشارع">
      </div>
      </div>

      <label class="flex-gap text-xs mt-xs" style="cursor:pointer">
      <input type="checkbox" id="nc-create-login" ${orderState.newCust.createLogin ? 'checked' : ''}>
      <span>إنشاء بيانات تسجيل دخول لهذا الزبون لمتابعة طلباته مستقبلاً</span>
      </label>

      ${
        orderState.newCust.createLogin
        ? `
        <div class="form-grid mt-xs">
        <div class="field">
        <label for="nc-username" class="text-xs">اسم المستخدم للدخول *</label>
        <input id="nc-username" class="input" dir="ltr" value="${escapeHtml(orderState.newCust.username)}" placeholder="مثال: rose_salon">
        </div>
        <div class="field">
        <label for="nc-password" class="text-xs">كلمة المرور (الافتراضية: 1234)</label>
        <input id="nc-password" class="input" dir="ltr" value="${escapeHtml(orderState.newCust.password)}" placeholder="1234">
        </div>
        </div>`
        : ''
      }

      <div class="flex-between mt-xs">
      <span class="text-xs text-muted">سيتم تسجيل الزبون تلقائياً عند اعتماد الطلب، أو يمكنك حفظه الآن وتحديده.</span>
      <button type="button" id="nc-save-now" class="btn btn--secondary btn--sm">حفظ الزبون الآن</button>
      </div>
      </div>`;

      const shamCashHtml =
      orderState.paymentType === 'shamcash'
      ? `
      <div class="shamcash-box">
      <div class="shamcash-box__company">
      <div>
      <span class="text-xs text-muted">حساب شام كاش لشركة activeX:</span>
      <div class="shamcash-box__code">${escapeHtml(COMPANY_SHAM_CASH_ACCOUNT)}</div>
      </div>
      <span class="badge badge--warning">المرحلة: انتظار تأكيد عملية الدفع</span>
      </div>
      <div class="form-grid">
      <div class="field">
      <label for="qo-sham-account" class="text-xs">حساب شام كاش المُرسَل منه *</label>
      <input id="qo-sham-account" class="input" dir="ltr" value="${escapeHtml(orderState.shamCashAccount)}" placeholder="SHAM-xxxxxxxx">
      </div>
      <div class="field">
      <label for="qo-sham-ref" class="text-xs">الخطوة الأخيرة: رقم الحوالة *</label>
      <input id="qo-sham-ref" class="input" dir="ltr" value="${escapeHtml(orderState.shamCashTransferRef)}" placeholder="أدخل رقم الحوالة">
      </div>
      </div>
      </div>`
      : '';

      openModal(
        'إنشاء طلب مبيعات جديد',
        `
        <div class="field" id="rep-order-root">
        <div class="mode-tabs" role="tablist" aria-label="نوع الزبون">
        <button type="button" role="tab" class="mode-tabs__btn" data-cust-mode="existing" aria-selected="${orderState.customerMode === 'existing'}">
        زبون مسجل مسبقاً (بحث ذكي)
        </button>
        <button type="button" role="tab" class="mode-tabs__btn" data-cust-mode="new" aria-selected="${orderState.customerMode === 'new'}">
        + تسجيل طلب لزبون جديد
        </button>
        </div>

        ${customerSectionHtml}

        <div class="card--subtle field">
        <strong class="text-xs">إضافة أصناف للطلب (التسعير الحالي: ${tierHolder.tier === 'wholesale' ? 'جملة' : 'مفرق'}):</strong>
        <div class="form-grid">
        <div class="field">
        <label class="text-xs" for="qo-prod">المنتج الرئيسي</label>
        <select id="qo-prod">
        ${products
          .map(
            (p) => `<option value="${escapeHtml(p.id)}" ${p.id === orderState.selectedProdId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
          )
          .join('')}
          </select>
          </div>
          <div class="field">
          <label class="text-xs" for="qo-var">الصنف الفرعي (اللون / الحجم)</label>
          <select id="qo-var">
          ${
            availableVars.length === 0
            ? '<option value="">لا يوجد مخزون متاح</option>'
            : availableVars
            .map(
              (v) =>
              `<option value="${escapeHtml(v.id)}">${escapeHtml(v.label)} — متوفر: ${v.stock} (${formatMoney(getVariantPrice(v, tierHolder))})</option>`
            )
            .join('')
          }
          </select>
          </div>
          <div class="field">
          <label class="text-xs" for="qo-qty">الكمية</label>
          <input id="qo-qty" type="number" min="1" class="input" value="5">
          </div>
          </div>
          <button type="button" id="qo-add-line" class="btn btn--secondary btn--sm" ${availableVars.length === 0 ? 'disabled' : ''}>+ إضافة إلى جدول الطلب</button>
          </div>

          <div class="bulk-list-wrap">
          <div class="bulk-list">
          ${
            draftLines.length === 0
            ? '<p class="text-xs text-muted" style="padding: 0.65rem;">لم تتم إضافة أصناف بعد.</p>'
            : draftLines
            .map(
              (l, i) => `
              <div class="bulk-row">
              <div class="bulk-row__info">
              <div class="bulk-row__text">
              <div class="bulk-row__title">${escapeHtml(l.name)}</div>
              <div class="bulk-row__meta">
              <span>${escapeHtml(l.variantLabel)}</span>
              <span>· ${formatMoney(l.unitPrice)} × ${l.qty}</span>
              </div>
              </div>
              </div>
              <div class="bulk-row__controls">
              <strong class="bulk-row__price">${formatMoney(l.unitPrice * l.qty)}</strong>
              <button type="button" class="btn btn--danger btn--sm" data-rem-line="${i}" aria-label="حذف السطر">&times;</button>
              </div>
              </div>`
            )
            .join('')
          }
          </div>
          </div>

          <div class="form-grid">
          <div class="field">
          <label for="qo-pay">طريقة الدفع</label>
          <select id="qo-pay">
          <option value="cash" ${orderState.paymentType === 'cash' ? 'selected' : ''}>نقدي</option>
          <option value="shamcash" ${orderState.paymentType === 'shamcash' ? 'selected' : ''}>شام كاش (تحويل إلكتروني)</option>
          <option value="credit" ${orderState.paymentType === 'credit' ? 'selected' : ''}>آجل على الحساب</option>
          </select>
          </div>
          <div class="field">
          <label for="qo-note">ملاحظات المندوب / التوصيل</label>
          <input id="qo-note" class="input" value="${escapeHtml(orderState.notes)}" placeholder="مثال: تسليم مع خط الشحن المسائي">
          </div>
          </div>

          ${shamCashHtml}

          <div class="flex-between">
          <strong>الإجمالي: ${formatMoney(subtotal)}</strong>
          <button type="button" id="qo-submit" class="btn btn--primary" ${draftLines.length === 0 ? 'disabled' : ''}>
          ${orderState.paymentType === 'shamcash' ? 'إرسال رقم الحوالة واعتماد الطلب' : 'اعتماد الطلب وخصم المخزون'}
          </button>
          </div>
          </div>`,
          { wide: true }
      );

      document.getElementById('qo-pay')?.addEventListener('change', (e) => {
        orderState.paymentType = e.target.value;
        if (orderState.paymentType === 'shamcash') syncDefaultSham();
        renderRepModal();
      });
      document.getElementById('qo-sham-account')?.addEventListener('input', (e) => {
        orderState.shamCashAccount = e.target.value;
        orderState.shamCashAccountDirty = true;
      });
      document.getElementById('qo-sham-ref')?.addEventListener('input', (e) => {
        orderState.shamCashTransferRef = e.target.value;
      });
      document.getElementById('qo-note')?.addEventListener('input', (e) => {
        orderState.notes = e.target.value;
      });

      document.querySelectorAll('[data-cust-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          orderState.customerMode = btn.dataset.custMode;
          orderState.shamCashAccountDirty = false;
          syncDefaultSham();
          repriceDraftLines();
          renderRepModal();
        });
      });

      if (orderState.customerMode === 'existing') {
        const searchInput = document.getElementById('qo-cust-search');
        const resultsEl = document.getElementById('qo-cust-results');
        renderSearchResultsInto(resultsEl);

        searchInput?.addEventListener('input', (e) => {
          orderState.searchQuery = e.target.value;
          renderSearchResultsInto(resultsEl);
        });

        searchInput?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            const firstMatch = resultsEl?.querySelector('[data-pick-customer]');
            if (firstMatch) firstMatch.click();
          }
        });
      } else {
        document.getElementById('nc-name')?.addEventListener('input', (e) => {
          orderState.newCust.name = e.target.value;
        });
        document.getElementById('nc-shop')?.addEventListener('input', (e) => {
          orderState.newCust.shopName = e.target.value;
        });
        document.getElementById('nc-phone')?.addEventListener('input', (e) => {
          orderState.newCust.phone = e.target.value;
        });
        document.getElementById('nc-sham')?.addEventListener('input', (e) => {
          orderState.newCust.shamCashAccount = e.target.value;
          if (!orderState.shamCashAccountDirty) {
            orderState.shamCashAccount = e.target.value.trim();
            const inp = document.getElementById('qo-sham-account');
            if (inp) inp.value = orderState.shamCashAccount;
          }
        });
        document.getElementById('nc-address')?.addEventListener('input', (e) => {
          orderState.newCust.address = e.target.value;
        });
        document.getElementById('nc-tier')?.addEventListener('change', (e) => {
          orderState.newCust.tier = e.target.value;
          repriceDraftLines();
          renderRepModal();
        });
        document.getElementById('nc-create-login')?.addEventListener('change', (e) => {
          orderState.newCust.createLogin = e.target.checked;
          renderRepModal();
        });
        document.getElementById('nc-username')?.addEventListener('input', (e) => {
          orderState.newCust.username = e.target.value;
        });
        document.getElementById('nc-password')?.addEventListener('input', (e) => {
          orderState.newCust.password = e.target.value;
        });

        document.getElementById('nc-save-now')?.addEventListener('click', async () => {
          try {
            if (orderState.newCust.createLogin && !orderState.newCust.username.trim()) {
              showToast('يرجى إدخال اسم المستخدم لحساب الزبون الجديد', 'danger');
              return;
            }
            const { customer } = await api.createCustomerWithOptionalAccount({
              name: orderState.newCust.name,
              shopName: orderState.newCust.shopName,
              phone: orderState.newCust.phone,
              shamCashAccount: orderState.newCust.shamCashAccount,
              tier: orderState.newCust.tier,
              address: orderState.newCust.address,
              username: orderState.newCust.createLogin ? orderState.newCust.username : '',
              password: orderState.newCust.createLogin ? orderState.newCust.password : '',
              actorRole: user?.role
            });
            customerIndex = await api.getCustomersSearchIndex();
            orderState.selectedCustId = customer.id;
            orderState.customerMode = 'existing';
            orderState.searchQuery = customer.name;
            orderState.shamCashAccountDirty = false;
            orderState.newCust = {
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
            syncDefaultSham();
            repriceDraftLines();
            showToast(`تم تسجيل الزبون "${customer.name}" وتحديده للطلب`, 'success');
            renderRepModal();
          } catch (err) {
            showToast(err.message || 'تعذّر حفظ الزبون', 'danger');
          }
        });
      }

      document.getElementById('qo-prod')?.addEventListener('change', (e) => {
        orderState.selectedProdId = e.target.value;
        renderRepModal();
      });

      document.getElementById('qo-add-line')?.addEventListener('click', () => {
        const varId = document.getElementById('qo-var')?.value;
        const qty = Number(document.getElementById('qo-qty')?.value || 1);
        const variant = prod?.variants.find((v) => v.id === varId);
        if (!prod || !variant || qty <= 0) return;
        const alreadyInDraft = draftLines
        .filter((l) => l.productId === prod.id && l.variantId === variant.id)
        .reduce((s, l) => s + l.qty, 0);
        if (qty + alreadyInDraft > variant.stock) {
          showToast(`المتوفر من هذا الصنف ${variant.stock} فقط`, 'danger');
          return;
        }
        const unitPrice = getVariantPrice(variant, getEffectiveTierHolder());
        const existingIdx = draftLines.findIndex(
          (l) => l.productId === prod.id && l.variantId === variant.id
        );
        if (existingIdx >= 0) {
          draftLines[existingIdx].qty += qty;
          draftLines[existingIdx].unitPrice = unitPrice;
        } else {
          draftLines.push({
            productId: prod.id,
            variantId: variant.id,
            sku: variant.sku,
            name: prod.name,
            variantLabel: variant.label,
            qty,
            unitPrice,
            costPrice: variant.costPrice
          });
        }
        renderRepModal();
      });

      document.querySelectorAll('[data-rem-line]').forEach((b) => {
        b.addEventListener('click', () => {
          draftLines.splice(Number(b.dataset.remLine), 1);
          renderRepModal();
        });
      });

      document.getElementById('qo-submit')?.addEventListener('click', async () => {
        try {
          if (orderState.paymentType === 'shamcash') {
            if (!orderState.shamCashAccount.trim()) {
              showToast('يرجى إدخال رقم حساب شام كاش المُرسَل منه', 'danger');
              return;
            }
            if (!orderState.shamCashTransferRef.trim()) {
              showToast('يرجى إدخال رقم الحوالة كخطوة أخيرة للدفع عبر شام كاش', 'danger');
              return;
            }
          }

          let targetCustomer = null;

          if (orderState.customerMode === 'new') {
            if (!orderState.newCust.name.trim()) {
              showToast('يرجى إدخال اسم الزبون الجديد', 'danger');
              return;
            }
            if (orderState.newCust.createLogin && !orderState.newCust.username.trim()) {
              showToast('يرجى إدخال اسم المستخدم للزبون الجديد أو إلغاء خيار إنشاء الحساب', 'danger');
              return;
            }
            const created = await api.createCustomerWithOptionalAccount({
              name: orderState.newCust.name,
              shopName: orderState.newCust.shopName,
              phone: orderState.newCust.phone,
              shamCashAccount: orderState.newCust.shamCashAccount,
              tier: orderState.newCust.tier,
              address: orderState.newCust.address,
              username: orderState.newCust.createLogin ? orderState.newCust.username : '',
              password: orderState.newCust.createLogin ? orderState.newCust.password : '',
              actorRole: user?.role
            });
            targetCustomer = created.customer;
          } else {
            targetCustomer = customerIndex.find((c) => c.id === orderState.selectedCustId);
            if (!targetCustomer) {
              showToast('يرجى البحث عن زبون مسجل وتحديده أولاً', 'danger');
              return;
            }
          }

          const displayCustomerName = targetCustomer.shopName
          ? `${targetCustomer.name} — ${targetCustomer.shopName}`
          : targetCustomer.name;

          const order = await api.createOrder({
            customerId: targetCustomer.id,
            customerName: displayCustomerName,
            items: draftLines,
            discount: 0,
            paymentType: orderState.paymentType,
            shamCashAccount: orderState.paymentType === 'shamcash' ? orderState.shamCashAccount.trim() : '',
                                              shamCashTransferRef: orderState.paymentType === 'shamcash' ? orderState.shamCashTransferRef.trim() : '',
                                              notes: orderState.notes.trim(),
                                              actorRole: user?.role || null,
                                              createdByUserId: user?.id || '',
                                              createdBy: user?.name || ''
          });

          closeModal();
          showToast(
            orderState.paymentType === 'shamcash'
            ? `تم إنشاء الطلب ${order.orderNumber} — الحالة الآن: انتظار تأكيد عملية الدفع`
            : `تم إنشاء الطلب ${order.orderNumber} للزبون "${displayCustomerName}" بنجاح`,
            'success'
          );
          onRefresh();
        } catch (err) {
          showToast(err.message || 'حدث خطأ أثناء اعتماد الطلب', 'danger');
        }
      });
    };

    renderRepModal();
  });

  container.querySelector('#sales-export-csv')?.addEventListener('click', () => {
    exportToCSV(
      'activex-sales.csv',
      [
        'رقم الطلب',
        'التاريخ',
        'الزبون',
        'مسجل الطلب',
        'طريقة الدفع',
        'حساب شام كاش',
        'رقم الحوالة',
        'المجموع الفرعي',
        'الخصم',
        'الإجمالي',
        'الحالة'
      ],
      orders.map((o) => [
        o.orderNumber,
        o.createdAt,
        o.customerName,
        o.createdBy || '',
        getPaymentShortLabel(o.paymentType),
                 o.shamCashAccount || '',
                 o.shamCashTransferRef || '',
                 o.subtotal,
                 o.discount,
                 o.total,
                 ORDER_STATUS_MAP[o.status]?.label || o.status
      ])
    );
  });
}
