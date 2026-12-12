/**
 * activeX Unified Printable Invoice Renderer & Order Workflow Helpers (v8)
 */

import { formatMoney, escapeHtml } from './store.js';

export const ORDER_STATUS_OPTIONS = [
  { value: 'awaiting_payment_confirmation', label: 'انتظار تأكيد عملية الدفع', cls: 'badge--warning' },
{ value: 'payment_retry_required', label: 'مطلوب إعادة إدخال بيانات الدفع', cls: 'badge--danger' },
{ value: 'pending', label: 'قيد المراجعة', cls: 'badge--warning' },
{ value: 'preparing', label: 'قيد التجهيز', cls: 'badge' },
{ value: 'shipped', label: 'جاري الشحن', cls: 'badge' },
{ value: 'delivered', label: 'تم التسليم', cls: 'badge--success' },
{ value: 'cancelled', label: 'ملغي', cls: 'badge--danger' }
];

export const ORDER_STATUS_MAP = Object.fromEntries(
  ORDER_STATUS_OPTIONS.map((s) => [s.value, s])
);

export function getPaymentMethodText(paymentType) {
  if (paymentType === 'shamcash') return 'شام كاش (تحويل إلكتروني)';
  if (paymentType === 'credit') return 'آجل (على حساب الزبون)';
  return 'نقدي عند الاستلام';
}

export function getPaymentShortLabel(paymentType) {
  if (paymentType === 'shamcash') return 'شام كاش';
  if (paymentType === 'credit') return 'آجل';
  return 'نقدي';
}

export function getPaymentBadgeHtml(order) {
  if (order.paymentType === 'shamcash') {
    return '<span class="badge badge--cream">شام كاش</span>';
  }
  if (order.paymentType === 'credit') {
    return '<span class="badge badge--warning">آجل</span>';
  }
  return '<span class="badge badge--muted">نقدي</span>';
}

/**
 * Customer can edit the invoice (items, notes, payment) ONLY while:
 * - Payment has NOT been confirmed
 * - Order is still in review / awaiting payment / retry required
 *   (strictly locked once confirmed or moved to preparing / shipped / delivered / cancelled)
 */
export function canCustomerEditOrder(order, user) {
  if (!order || !user || user.role !== 'customer') return false;
  if (order.customerId !== user.customerId) return false;
  if (order.shamCashConfirmedAt) return false;
  return (
    order.status === 'pending' ||
    order.status === 'awaiting_payment_confirmation' ||
    order.status === 'payment_retry_required'
  );
}

/**
 * Staff roles allowed to edit invoice details / status / request payment retry.
 */
export function canStaffManageOrder(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'sales'));
}

/**
 * Staff roles allowed to request re-entry of failed electronic payment details.
 */
export function canRequestPaymentRetry(user) {
  return Boolean(
    user && (user.role === 'admin' || user.role === 'sales' || user.role === 'accountant')
  );
}

/**
 * Builds a clean, print-ready invoice document:
 * - Never displays order status on the invoice
 * - Hides the discount row completely when discount <= 0
 * - Always displays payment method, and for Sham Cash displays account + transfer reference
 */
export function buildPrintableInvoiceHtml(order, customer = null) {
  if (!order) return '';

  const subtotal = Number(order.subtotal || 0);
  const discount = Number(order.discount || 0);
  const total = Number(order.total || 0);
  const hasDiscount = discount > 0.0001;
  const totalPieces = (order.items || []).reduce((s, i) => s + Number(i.qty || 0), 0);

  const paymentDetailsRows =
  order.paymentType === 'shamcash'
  ? `
  <div class="inv-pay-grid">
  <div class="inv-pay-cell">
  <span class="inv-meta-label">طريقة الدفع</span>
  <strong>${getPaymentMethodText(order.paymentType)}</strong>
  </div>
  <div class="inv-pay-cell">
  <span class="inv-meta-label">رقم حساب شام كاش المُرسَل منه</span>
  <strong dir="ltr">${escapeHtml(order.shamCashAccount || '-')}</strong>
  </div>
  <div class="inv-pay-cell">
  <span class="inv-meta-label">رقم الحوالة</span>
  <strong dir="ltr">${escapeHtml(order.shamCashTransferRef || '-')}</strong>
  </div>
  </div>`
  : `
  <div class="inv-pay-grid inv-pay-grid--single">
  <div class="inv-pay-cell">
  <span class="inv-meta-label">طريقة الدفع</span>
  <strong>${getPaymentMethodText(order.paymentType)}</strong>
  </div>
  </div>`;

  return `
  <article class="invoice-sheet" dir="rtl" aria-label="فاتورة مبيعات رقم ${escapeHtml(order.orderNumber)}">
  <header class="invoice-sheet__header">
  <div class="invoice-sheet__brand">
  <div class="invoice-sheet__logo" aria-hidden="true">aX</div>
  <div>
  <h3 class="invoice-sheet__company">شركة activeX لمستحضرات التجميل والعناية</h3>
  <p class="invoice-sheet__tagline">بوابة التوريد والمبيعات المباشرة — دمشق، سوريا</p>
  </div>
  </div>
  <div class="invoice-sheet__doc-meta">
  <div class="invoice-sheet__doc-title">فاتورة مبيعات</div>
  <div>رقم الفاتورة: <strong dir="ltr">${escapeHtml(order.orderNumber)}</strong></div>
  <div>التاريخ: <strong dir="ltr">${escapeHtml(order.createdAt || '')}</strong></div>
  </div>
  </header>

  <section class="invoice-sheet__parties">
  <div class="invoice-sheet__box">
  <div class="inv-meta-label">بيانات الزبون</div>
  <div class="invoice-sheet__party-name">${escapeHtml(order.customerName)}</div>
  ${customer?.phone ? `<div class="invoice-sheet__party-line">الهاتف: <span dir="ltr">${escapeHtml(customer.phone)}</span></div>` : ''}
  ${customer?.address ? `<div class="invoice-sheet__party-line">العنوان: ${escapeHtml(customer.address)}</div>` : ''}
  ${
    customer?.location
    ? `<div class="invoice-sheet__party-line no-print">
    <a href="https://www.google.com/maps?q=${customer.location.lat},${customer.location.lng}" target="_blank" rel="noopener" class="font-bold">📍 فتح موقع التوصيل على خرائط Google ↗</a>
    </div>`
    : ''
  }
  </div>
  <div class="invoice-sheet__box">
  <div class="inv-meta-label">بيانات الدفع</div>
  ${paymentDetailsRows}
  ${order.createdBy ? `<div class="invoice-sheet__party-line mt-xs">مسجّل الفاتورة: ${escapeHtml(order.createdBy)}</div>` : ''}
  </div>
  </section>

  <div class="invoice-sheet__table-wrap">
  <table class="invoice-sheet__table">
  <thead>
  <tr>
  <th style="inline-size: 2.5rem;">#</th>
  <th>المنتج والصنف</th>
  <th>SKU</th>
  <th style="inline-size: 4.5rem;">الكمية</th>
  <th style="inline-size: 6.5rem;">سعر الوحدة</th>
  <th style="inline-size: 7rem;">الإجمالي</th>
  </tr>
  </thead>
  <tbody>
  ${(order.items || [])
    .map(
      (item, idx) => `
      <tr>
      <td>${idx + 1}</td>
      <td>
      <div class="invoice-sheet__item-name">${escapeHtml(item.name)}</div>
      ${item.variantLabel ? `<div class="invoice-sheet__item-sub">${escapeHtml(item.variantLabel)}</div>` : ''}
      </td>
      <td dir="ltr" class="invoice-sheet__mono">${escapeHtml(item.sku || '-')}</td>
      <td class="invoice-sheet__num">${Number(item.qty || 0)}</td>
      <td class="invoice-sheet__num">${formatMoney(item.unitPrice)}</td>
      <td class="invoice-sheet__num font-bold">${formatMoney(Number(item.unitPrice) * Number(item.qty))}</td>
      </tr>`
    )
    .join('')}
    </tbody>
    </table>
    </div>

    ${
      order.notes
      ? `<div class="invoice-sheet__notes"><strong>ملاحظات:</strong> ${escapeHtml(order.notes)}</div>`
      : ''
    }

    <footer class="invoice-sheet__footer">
    <div class="invoice-sheet__count">
    عدد البنود: <strong>${(order.items || []).length}</strong> · إجمالي القطع: <strong>${totalPieces}</strong>
    </div>
    <div class="invoice-sheet__totals">
    ${
      hasDiscount
      ? `
      <div class="invoice-sheet__total-row">
      <span>المجموع الفرعي</span>
      <strong>${formatMoney(subtotal)}</strong>
      </div>
      <div class="invoice-sheet__total-row invoice-sheet__total-row--discount">
      <span>الحسم</span>
      <strong>- ${formatMoney(discount)}</strong>
      </div>`
      : ''
    }
    <div class="invoice-sheet__total-row invoice-sheet__total-row--grand">
    <span>الإجمالي النهائي</span>
    <strong>${formatMoney(total)}</strong>
    </div>
    </div>
    </footer>

    <div class="invoice-sheet__signatures">
    <div class="invoice-sheet__sig-line">توقيع المستلم</div>
    <div class="invoice-sheet__sig-line">توقيع وختم شركة activeX</div>
    </div>
    </article>
    `;
}

/**
 * Triggers clean print mode for a specific invoice sheet so ONLY the invoice prints with zero clipping.
 */
export function printInvoiceElement(invoiceHtml) {
  let host = document.getElementById('activex-print-root');
  if (!host) {
    host = document.createElement('div');
    host.id = 'activex-print-root';
    host.className = 'print-only-root';
    document.body.appendChild(host);
  }
  host.innerHTML = invoiceHtml;
  document.body.classList.add('is-printing-invoice');

  const cleanup = () => {
    document.body.classList.remove('is-printing-invoice');
    host.innerHTML = '';
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);

  setTimeout(() => {
    window.print();
    setTimeout(cleanup, 1200);
  }, 60);
}
