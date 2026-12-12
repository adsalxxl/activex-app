import { api } from '../../core/api.js';
import {
  getState,
  formatMoney,
    escapeHtml,
    showToast,
    exportToCSV,
    isServerOnline
} from '../../core/store.js';
import { canEditCostPrice } from '../auth/auth.js';
import {
  ORDER_STATUS_MAP,
  buildPrintableInvoiceHtml,
  printInvoiceElement
} from '../../core/invoice.js';

let activeFinanceTab = 'overview'; // 'overview' | 'payments' | 'costing'
let costSearchQuery = '';
let costFilterMode = 'all'; // 'all' | 'missing'
let expandedCostProductIds = new Set();

export async function renderFinanceModule(container, openModal, closeModal, onRefresh) {
  const { user } = getState();
  const readOnly = !isServerOnline();
  const dis = readOnly ? 'disabled' : '';
  const canEditCost = canEditCostPrice(user) && !readOnly;

  const [entries, orders, customers, products] = await Promise.all([
    api.getFinanceEntries(),
                                                                   api.getOrders(),
                                                                   api.getCustomers(),
                                                                   api.getProducts()
  ]);

  const customerById = new Map(customers.map((c) => [c.id, c]));
  const activeOrders = orders.filter((o) => o.status !== 'cancelled');
  const totalSales = activeOrders.reduce((s, o) => s + Number(o.total || 0), 0);
  const totalCOGS = activeOrders.reduce(
    (s, o) => s + o.items.reduce((is, item) => is + Number(item.costPrice || 0) * item.qty, 0),
                                        0
  );
  const totalExpenses = entries
  .filter((e) => e.type === 'expense')
  .reduce((s, e) => s + Number(e.amount || 0), 0);
  const netProfit = totalSales - totalCOGS - totalExpenses;
  const totalReceivables = customers.reduce((s, c) => s + Number(c.balance || 0), 0);

  const allVariants = products.flatMap((p) =>
  p.variants.map((v) => ({ product: p, variant: v }))
  );
  const missingCostCount = allVariants.filter((x) => Number(x.variant.costPrice || 0) <= 0).length;
  const shamOrdersCount = orders.filter((o) => o.paymentType === 'shamcash').length;

  const offlineBannerHtml = readOnly
  ? `
  <div class="staff-offline-banner" role="alert">
  <span>لا يوجد اتصال بالخادم حالياً — وضع العرض فقط. تم تعطيل تعديل التكلفة وتسجيل المصاريف والدفعات حتى عودة الاتصال.</span>
  </div>`
  : '';

  const tabsHtml = `
  <div class="mode-tabs" style="grid-template-columns: repeat(3, minmax(0, 1fr));" role="tablist" aria-label="أقسام الإدارة المالية">
  <button type="button" role="tab" class="mode-tabs__btn" data-fin-tab="overview" aria-selected="${activeFinanceTab === 'overview'}">
  الأرباح والذمم والمصاريف
  </button>
  <button type="button" role="tab" class="mode-tabs__btn" data-fin-tab="payments" aria-selected="${activeFinanceTab === 'payments'}">
  الفواتير وبيانات الدفع (${orders.length})
  </button>
  <button type="button" role="tab" class="mode-tabs__btn" data-fin-tab="costing" aria-selected="${activeFinanceTab === 'costing'}">
  تكلفة الإنتاج
  ${missingCostCount > 0 ? `<span class="badge badge--danger" style="margin-inline-start:0.35rem;">${missingCostCount}</span>` : ''}
  </button>
  </div>
  `;

  // TAB 2: INVOICES & PAYMENT DETAILS (Cash / Credit / Sham Cash Account & Transfer Ref)
  if (activeFinanceTab === 'payments') {
    container.innerHTML = `
    ${offlineBannerHtml}
    ${tabsHtml}

    <section class="card field">
    <div class="flex-between">
    <div>
    <h2>سجل الفواتير وبيانات الدفع الإلكتروني (${orders.length})</h2>
    <p class="text-xs text-muted mt-xs">
    عرض كامل لطريقة الدفع ورقم حساب شام كاش ورقم الحوالة (${shamOrdersCount} فاتورة شام كاش)، مع إمكانية طباعة الفاتورة أو طلب إعادة إدخال بيانات الدفع عند فشل التحويل.
    </p>
    </div>
    <a href="./orders.html" class="btn btn--secondary btn--sm">فتح صفحة الفواتير الكاملة</a>
    </div>

    <div class="table-wrap mt-sm">
    <table class="data-table">
    <thead>
    <tr>
    <th>رقم الفاتورة</th>
    <th>التاريخ</th>
    <th>الزبون</th>
    <th>طريقة الدفع</th>
    <th>حساب شام كاش</th>
    <th>رقم الحوالة</th>
    <th>الإجمالي</th>
    <th>الحالة</th>
    <th>إجراءات</th>
    </tr>
    </thead>
    <tbody>
    ${
      orders.length === 0
      ? '<tr><td colspan="9" class="text-xs text-muted">لا توجد فواتير مسجلة.</td></tr>'
      : orders
      .map((o) => {
        const st = ORDER_STATUS_MAP[o.status] || { label: o.status, cls: 'badge--muted' };
        const payBadge =
        o.paymentType === 'shamcash'
        ? '<span class="badge badge--cream">شام كاش</span>'
        : o.paymentType === 'credit'
        ? '<span class="badge badge--warning">آجل</span>'
        : '<span class="badge badge--success">نقدي</span>';
        return `
        <tr>
        <td class="font-bold">${escapeHtml(o.orderNumber)}</td>
        <td>${escapeHtml(o.createdAt)}</td>
        <td>${escapeHtml(o.customerName)}</td>
        <td>${payBadge}</td>
        <td dir="ltr">${escapeHtml(o.shamCashAccount || '-')}</td>
        <td dir="ltr" class="font-bold">${escapeHtml(o.shamCashTransferRef || '-')}</td>
        <td class="font-bold">${formatMoney(o.total)}</td>
        <td><span class="badge ${st.cls}">${st.label}</span></td>
        <td>
        <div class="flex-gap">
        <button type="button" class="btn btn--secondary btn--sm" data-fin-print-order="${escapeHtml(o.id)}">عرض / طباعة</button>
        ${
          o.paymentType === 'shamcash' &&
          !['shipped', 'delivered', 'cancelled'].includes(o.status)
          ? `<button type="button" class="btn btn--danger btn--sm" data-fin-retry-pay="${escapeHtml(o.id)}" ${dis}>إعادة إدخال الدفع</button>`
          : ''
        }
        </div>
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

    container.querySelectorAll('[data-fin-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeFinanceTab = btn.dataset.finTab;
        renderFinanceModule(container, openModal, closeModal, onRefresh);
      });
    });

    container.querySelectorAll('[data-fin-print-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const order = orders.find((o) => o.id === btn.dataset.finPrintOrder);
        if (!order) return;
        const cust = order.customerId ? customerById.get(order.customerId) : null;
        const invoiceHtml = buildPrintableInvoiceHtml(order, cust);
        openModal(
          `معاينة فاتورة رقم ${order.orderNumber}`,
          `
          <div class="field">
          ${invoiceHtml}
          <div class="flex-gap no-print mt-xs">
          <button type="button" id="fin-trigger-print-btn" class="btn btn--primary">طباعة الفاتورة</button>
          </div>
          </div>`,
          { wide: true }
        );
        document.getElementById('fin-trigger-print-btn')?.addEventListener('click', () => {
          printInvoiceElement(invoiceHtml);
        });
      });
    });

    if (!readOnly) {
      container.querySelectorAll('[data-fin-retry-pay]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const order = orders.find((o) => o.id === btn.dataset.finRetryPay);
          if (!order) return;
          openModal(
            `طلب إعادة إدخال بيانات الدفع — ${order.orderNumber}`,
            `
            <form id="fin-retry-form" class="field">
            <div class="field">
            <label for="fin-retry-reason">سبب طلب إعادة إدخال بيانات الدفع *</label>
            <textarea id="fin-retry-reason" rows="3" required>${escapeHtml(order.paymentRetryReason || 'تعذّر مطابقة الحوالة المالية — يرجى إعادة إدخال رقم الحساب ورقم الحوالة.')}</textarea>
            </div>
            <div class="flex-between">
            <button type="button" id="fin-retry-cancel" class="btn btn--secondary btn--sm">إلغاء</button>
            <button type="submit" class="btn btn--danger">إرسال طلب التصحيح للزبون</button>
            </div>
            </form>`
          );
          document.getElementById('fin-retry-cancel')?.addEventListener('click', closeModal);
          document.getElementById('fin-retry-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              await api.requestOrderPaymentRetry({
                orderId: order.id,
                reason: document.getElementById('fin-retry-reason')?.value.trim() || '',
                                                 actorRole: user?.role
              });
              closeModal();
              showToast(`تم إرسال طلب إعادة إدخال الدفع للفاتورة ${order.orderNumber}`, 'success');
              onRefresh();
            } catch (err) {
              showToast(err.message || 'تعذّر إرسال الطلب', 'danger');
            }
          });
        });
      });
    }

    return;
  }

  // TAB 3: PRODUCTION COSTING
  if (activeFinanceTab === 'costing') {
    const q = costSearchQuery.trim().toLowerCase();
    const filteredProducts = products.filter((p) => {
      const hasMissing = p.variants.some((v) => Number(v.costPrice || 0) <= 0);
      if (costFilterMode === 'missing' && !hasMissing) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.baseSku.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.variants.some(
          (v) => v.label.toLowerCase().includes(q) || v.sku.toLowerCase().includes(q)
        )
      );
    });

    if (expandedCostProductIds.size === 0 && filteredProducts.length > 0) {
      const firstMissing = filteredProducts.find((p) =>
      p.variants.some((v) => Number(v.costPrice || 0) <= 0)
      );
      expandedCostProductIds.add((firstMissing || filteredProducts[0]).id);
    }

    container.innerHTML = `
    ${offlineBannerHtml}
    ${tabsHtml}

    <div class="kpi-grid">
    <div class="card kpi-card">
    <span class="kpi-card__label">إجمالي الأصناف (SKU)</span>
    <span class="kpi-card__value">${allVariants.length}</span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">أصناف بانتظار تحديد التكلفة</span>
    <span class="kpi-card__value" style="color: ${missingCostCount > 0 ? 'var(--color-danger)' : 'var(--color-success)'}">${missingCostCount}</span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">إجمالي تكلفة المبيعات (COGS)</span>
    <span class="kpi-card__value">${formatMoney(totalCOGS)}</span>
    </div>
    </div>

    <section class="card field">
    <div class="flex-between">
    <div>
    <h2>تعديل تكلفة الإنتاج (حصر بالإدارة المالية)</h2>
    <p class="text-xs text-muted mt-xs">
    جميع بيانات المنتج للعرض فقط ولا يمكن تعديلها من هنا — يمكنك تعديل خانة <strong>تكلفة الإنتاج</strong> فقط.
    </p>
    </div>
    <button type="button" id="fin-export-costs-csv" class="btn btn--secondary btn--sm">تصدير جدول التكاليف CSV</button>
    </div>

    <div class="flex-between mt-xs">
    <input type="search" id="fin-cost-search" class="input" style="max-inline-size: 22rem" value="${escapeHtml(costSearchQuery)}" placeholder="ابحث باسم المنتج، الصنف، أو SKU...">
    <div class="flex-gap">
    <button type="button" class="pill-btn" data-cost-filter="all" aria-pressed="${costFilterMode === 'all'}">الكل (${products.length})</button>
    <button type="button" class="pill-btn" data-cost-filter="missing" aria-pressed="${costFilterMode === 'missing'}">غير مسعّر بالتكلفة (${missingCostCount})</button>
    </div>
    </div>

    <div class="field mt-sm">
    ${
      filteredProducts.length === 0
      ? '<p class="text-sm text-muted">لا توجد منتجات مطابقة للتصفية الحالية.</p>'
      : filteredProducts
      .map((p) => {
        const isOpen = expandedCostProductIds.has(p.id);
        const missingInProd = p.variants.filter((v) => Number(v.costPrice || 0) <= 0).length;
        const costs = p.variants.map((v) => Number(v.costPrice || 0));
        const minC = Math.min(...costs);
        const maxC = Math.max(...costs);
        const costRangeText =
        minC === maxC ? formatMoney(minC) : `${formatMoney(minC)} — ${formatMoney(maxC)}`;

        return `
        <div class="card--subtle field" data-cost-product-card="${escapeHtml(p.id)}">
        <div class="flex-between">
        <div class="flex-gap">
        ${
          p.image
          ? `<img class="img-thumb-mini" src="${escapeHtml(p.image)}" alt="">`
          : `<span aria-hidden="true">${escapeHtml(p.emoji || '🧴')}</span>`
        }
        <div>
        <strong class="text-sm">${escapeHtml(p.name)}</strong>
        <div class="text-xs text-muted">
        ${escapeHtml(p.baseSku)} · ${escapeHtml(p.category)} · ${p.variants.length} صنف · نطاق التكلفة: <strong>${costRangeText}</strong>
        </div>
        </div>
        </div>
        <div class="flex-gap">
        ${
          missingInProd > 0
          ? `<span class="badge badge--danger">${missingInProd} بدون تكلفة</span>`
          : '<span class="badge badge--success">مُكتمل</span>'
        }
        <button type="button" class="btn btn--secondary btn--sm" data-toggle-cost-prod="${escapeHtml(p.id)}">
        ${isOpen ? 'إخفاء الأصناف' : 'عرض / تعديل التكلفة'}
        </button>
        </div>
        </div>

        ${
          isOpen
          ? `
          <div class="flex-between mt-xs" style="padding-block: 0.35rem; border-block-start: 1px solid var(--color-border);">
          <div class="flex-gap">
          <span class="text-xs font-bold">تعيين تكلفة موحّدة لكل أصناف هذا المنتج:</span>
          <input type="number" step="0.01" min="0" class="input input--compact" style="inline-size: 6.5rem;" data-bulk-cost-val="${escapeHtml(p.id)}" placeholder="مثال: 3.50" ${!canEditCost ? 'disabled' : ''}>
          <button type="button" class="btn btn--secondary btn--sm" data-apply-bulk-cost="${escapeHtml(p.id)}" ${!canEditCost ? 'disabled' : ''}>تطبيق على الكل</button>
          </div>
          <button type="button" class="btn btn--primary btn--sm" data-save-prod-costs="${escapeHtml(p.id)}" ${!canEditCost ? 'disabled' : ''}>
          حفظ تكلفة الإنتاج لهذا المنتج ✓
          </button>
          </div>

          <div class="table-wrap">
          <table class="data-table">
          <thead>
          <tr>
          <th>الصنف الفرعي (للعرض فقط)</th>
          <th>SKU</th>
          <th>سعر الجملة</th>
          <th>سعر المفرق</th>
          <th>تكلفة الإنتاج</th>
          <th>هامش الجملة / المفرق</th>
          </tr>
          </thead>
          <tbody>
          ${p.variants
            .map((v) => {
              const cost = Number(v.costPrice || 0);
              const wholeMargin = Number(v.wholesalePrice || 0) - cost;
              const retailMargin = Number(v.retailPrice || 0) - cost;
              return `
              <tr>
              <td>
              <div class="flex-gap">
              ${v.colorHex ? `<span class="swatch-dot swatch-dot--sm" style="background:${escapeHtml(v.colorHex)}"></span>` : ''}
              <strong class="text-xs">${escapeHtml(v.label)}</strong>
              </div>
              </td>
              <td class="text-xs text-muted">${escapeHtml(v.sku)}</td>
              <td class="text-xs">${formatMoney(v.wholesalePrice)}</td>
              <td class="text-xs">${formatMoney(v.retailPrice)}</td>
              <td>
              <input type="number"
              step="0.01"
              min="0"
              class="input input--compact"
              style="inline-size: 6.5rem; font-weight: 700;"
              data-cost-input-prod="${escapeHtml(p.id)}"
              data-cost-input-var="${escapeHtml(v.id)}"
              data-whole-price="${v.wholesalePrice}"
              data-retail-price="${v.retailPrice}"
              value="${cost}"
              ${!canEditCost ? 'disabled' : ''}>
              </td>
              <td class="text-xs" data-margin-cell="${escapeHtml(v.id)}">
              <span class="badge ${wholeMargin >= 0 ? 'badge--success' : 'badge--danger'}">جملة: ${formatMoney(wholeMargin)}</span>
              <span class="badge ${retailMargin >= 0 ? 'badge--muted' : 'badge--danger'}">مفرق: ${formatMoney(retailMargin)}</span>
              </td>
              </tr>`;
            })
            .join('')}
            </tbody>
            </table>
            </div>`
            : ''
        }
        </div>`;
      })
      .join('')
    }
    </div>
    </section>
    `;

    container.querySelectorAll('[data-fin-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeFinanceTab = btn.dataset.finTab;
        renderFinanceModule(container, openModal, closeModal, onRefresh);
      });
    });

    const searchEl = container.querySelector('#fin-cost-search');
    searchEl?.addEventListener('input', (e) => {
      const pos = e.target.selectionStart;
      costSearchQuery = e.target.value;
      renderFinanceModule(container, openModal, closeModal, onRefresh).then(() => {
        const nextEl = container.querySelector('#fin-cost-search');
        if (nextEl) {
          nextEl.focus();
          nextEl.setSelectionRange(pos, pos);
        }
      });
    });

    container.querySelectorAll('[data-cost-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        costFilterMode = btn.dataset.costFilter;
        renderFinanceModule(container, openModal, closeModal, onRefresh);
      });
    });

    container.querySelectorAll('[data-toggle-cost-prod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.toggleCostProd;
        if (expandedCostProductIds.has(pid)) expandedCostProductIds.delete(pid);
        else expandedCostProductIds.add(pid);
        renderFinanceModule(container, openModal, closeModal, onRefresh);
      });
    });

    container.querySelector('#fin-export-costs-csv')?.addEventListener('click', () => {
      exportToCSV(
        'activex-production-costs.csv',
        ['المنتج الرئيسي', 'الصنف الفرعي', 'SKU', 'تكلفة الإنتاج', 'سعر الجملة', 'سعر المفرق', 'هامش الجملة', 'هامش المفرق'],
        allVariants.map(({ product: p, variant: v }) => [
          p.name,
          v.label,
          v.sku,
          v.costPrice,
          v.wholesalePrice,
          v.retailPrice,
          Number((v.wholesalePrice - v.costPrice).toFixed(2)),
                        Number((v.retailPrice - v.costPrice).toFixed(2))
        ])
      );
    });

    if (!canEditCost) return;

    container.querySelectorAll('[data-cost-input-var]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const vid = inp.dataset.costInputVar;
        const cost = Number(inp.value || 0);
        const wholeMargin = Number(inp.dataset.wholePrice || 0) - cost;
        const retailMargin = Number(inp.dataset.retailPrice || 0) - cost;
        const cell = container.querySelector(`[data-margin-cell="${CSS.escape(vid)}"]`);
        if (cell) {
          cell.innerHTML = `
          <span class="badge ${wholeMargin >= 0 ? 'badge--success' : 'badge--danger'}">جملة: ${formatMoney(wholeMargin)}</span>
          <span class="badge ${retailMargin >= 0 ? 'badge--muted' : 'badge--danger'}">مفرق: ${formatMoney(retailMargin)}</span>
          `;
        }
      });
    });

    container.querySelectorAll('[data-apply-bulk-cost]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.applyBulkCost;
        const bulkValInp = container.querySelector(`[data-bulk-cost-val="${CSS.escape(pid)}"]`);
        const val = Number(bulkValInp?.value);
        if (bulkValInp?.value === '' || Number.isNaN(val) || val < 0) {
          showToast('أدخل قيمة تكلفة صالحة أولاً', 'danger');
          return;
        }
        container.querySelectorAll(`[data-cost-input-prod="${CSS.escape(pid)}"]`).forEach((inp) => {
          inp.value = String(val);
          inp.dispatchEvent(new Event('input'));
        });
        showToast('تم تعبئة التكلفة لجميع أصناف المنتج — اضغط "حفظ" للاعتماد');
      });
    });

    container.querySelectorAll('[data-save-prod-costs]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pid = btn.dataset.saveProdCosts;
        const costMap = {};
        container.querySelectorAll(`[data-cost-input-prod="${CSS.escape(pid)}"]`).forEach((inp) => {
          costMap[inp.dataset.costInputVar] = Math.max(0, Number(inp.value || 0));
        });
        try {
          await api.updateVariantCosts(pid, costMap, { actorRole: user?.role });
          showToast('تم حفظ تكلفة الإنتاج بنجاح دون تعديل أي بيانات أخرى للمنتج', 'success');
          onRefresh();
        } catch (err) {
          showToast(err.message || 'تعذّر حفظ التكلفة', 'danger');
        }
      });
    });

    return;
  }

  // TAB 1: OVERVIEW (Profit, Receivables, Expenses)
  container.innerHTML = `
  ${offlineBannerHtml}
  ${tabsHtml}

  <div class="kpi-grid">
  <div class="card kpi-card">
  <span class="kpi-card__label">إجمالي المبيعات</span>
  <span class="kpi-card__value">${formatMoney(totalSales)}</span>
  </div>
  <div class="card kpi-card">
  <span class="kpi-card__label">المصاريف التشغيلية</span>
  <span class="kpi-card__value" style="color: var(--color-danger)">${formatMoney(totalExpenses)}</span>
  </div>
  <div class="card kpi-card">
  <span class="kpi-card__label">صافي الربح التقديري</span>
  <span class="kpi-card__value" style="color: var(--color-success)">${formatMoney(netProfit)}</span>
  </div>
  <div class="card kpi-card">
  <span class="kpi-card__label">إجمالي الذمم عند الزبائن</span>
  <span class="kpi-card__value" style="color: var(--color-warning)">${formatMoney(totalReceivables)}</span>
  </div>
  </div>

  <div class="two-col-grid">
  <section class="card">
  <div class="flex-between">
  <h2>ذمم وحسابات الزبائن</h2>
  <button type="button" id="fin-add-payment" class="btn btn--primary btn--sm" ${dis}>+ تسجيل دفعة زبون</button>
  </div>
  <div class="table-wrap mt-sm">
  <table class="data-table">
  <thead>
  <tr>
  <th scope="col">الزبون</th>
  <th scope="col">الشريحة</th>
  <th scope="col">الهاتف</th>
  <th scope="col">الذمة المتبقية</th>
  </tr>
  </thead>
  <tbody>
  ${customers
    .map(
      (c) => `
      <tr>
      <td class="font-bold">${escapeHtml(c.name)}</td>
      <td>${c.tier === 'wholesale' ? '<span class="badge">جملة</span>' : '<span class="badge badge--muted">مفرق</span>'}</td>
      <td>${escapeHtml(c.phone)}</td>
      <td class="font-bold">${formatMoney(c.balance)}</td>
      </tr>`
    )
    .join('')}
    </tbody>
    </table>
    </div>
    </section>

    <section class="card">
    <div class="flex-between">
    <h2>السجل المالي والمصاريف</h2>
    <div class="flex-gap">
    <button type="button" id="fin-export-csv" class="btn btn--secondary btn--sm">تصدير CSV</button>
    <button type="button" id="fin-add-expense" class="btn btn--danger btn--sm" ${dis}>+ تسجيل مصروف</button>
    </div>
    </div>
    <div class="table-wrap mt-sm">
    <table class="data-table">
    <thead>
    <tr>
    <th scope="col">التاريخ</th>
    <th scope="col">النوع</th>
    <th scope="col">البند</th>
    <th scope="col">المبلغ</th>
    <th scope="col">البيان</th>
    </tr>
    </thead>
    <tbody>
    ${entries
      .slice(0, 15)
      .map((e) => {
        const badge =
        e.type === 'income'
        ? '<span class="badge badge--success">إيراد</span>'
        : e.type === 'payment'
        ? '<span class="badge">تحصيل ذمة</span>'
        : '<span class="badge badge--danger">مصروف</span>';
        return `
        <tr>
        <td>${escapeHtml(e.date)}</td>
        <td>${badge}</td>
        <td>${escapeHtml(e.category)}</td>
        <td class="font-bold">${formatMoney(e.amount)}</td>
        <td class="text-xs text-muted">${escapeHtml(e.note)}</td>
        </tr>`;
      })
      .join('')}
      </tbody>
      </table>
      </div>
      </section>
      </div>
      `;

      container.querySelectorAll('[data-fin-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeFinanceTab = btn.dataset.finTab;
          renderFinanceModule(container, openModal, closeModal, onRefresh);
        });
      });

      container.querySelector('#fin-export-csv')?.addEventListener('click', () => {
        exportToCSV(
          'activex-finance.csv',
          ['التاريخ', 'النوع', 'البند', 'المبلغ', 'البيان'],
          entries.map((e) => [e.date, e.type, e.category, e.amount, e.note])
        );
      });

      if (readOnly) return;

      container.querySelector('#fin-add-expense')?.addEventListener('click', () => {
        openModal(
          'تسجيل مصروف تشغيلي',
          `
          <form id="expense-form" class="field">
          <div class="field">
          <label for="ex-cat">بند المصروف</label>
          <select id="ex-cat">
          <option value="نقل وتوصيل">نقل وتوصيل</option>
          <option value="إيجار ومرافق">إيجار ومرافق</option>
          <option value="تسويق وإعلانات">تسويق وإعلانات</option>
          <option value="رواتب وعمولات">رواتب وعمولات</option>
          <option value="مصاريف أخرى">مصاريف أخرى</option>
          </select>
          </div>
          <div class="field">
          <label for="ex-amount">المبلغ</label>
          <input id="ex-amount" type="number" step="0.01" min="0.01" class="input" required>
          </div>
          <div class="field">
          <label for="ex-note">البيان / التفاصيل</label>
          <input id="ex-note" class="input" required placeholder="مثال: شحن طلبات المحافظات">
          </div>
          <button type="submit" class="btn btn--danger mt-sm">تسجيل المصروف</button>
          </form>`
        );

        document.getElementById('expense-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await api.addFinanceEntry({
              type: 'expense',
              category: document.getElementById('ex-cat').value,
                                      amount: document.getElementById('ex-amount').value,
                                      note: document.getElementById('ex-note').value.trim(),
                                      actorRole: user?.role
            });
            closeModal();
            showToast('تم تسجيل المصروف بنجاح', 'success');
            onRefresh();
          } catch (err) {
            showToast(err.message || 'تعذّر تسجيل المصروف', 'danger');
          }
        });
      });

      container.querySelector('#fin-add-payment')?.addEventListener('click', () => {
        openModal(
          'تسجيل دفعة تحصيل من زبون',
          `
          <form id="payment-form" class="field">
          <div class="field">
          <label for="pm-cust">الزبون</label>
          <select id="pm-cust">
          ${customers
            .map(
              (c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)} (الذمة: ${formatMoney(c.balance)})</option>`
            )
            .join('')}
            </select>
            </div>
            <div class="field">
            <label for="pm-amount">المبلغ المقبوض</label>
            <input id="pm-amount" type="number" step="0.01" min="0.01" class="input" required>
            </div>
            <div class="field">
            <label for="pm-note">ملاحظة / رقم الإيصال</label>
            <input id="pm-note" class="input" placeholder="مثال: دفعة نقدية بإيصال رقم 104">
            </div>
            <button type="submit" class="btn btn--primary mt-sm">تأكيد التحصيل وتحديث الذمة</button>
            </form>`
        );

        document.getElementById('payment-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const custId = document.getElementById('pm-cust').value;
            const cust = customers.find((c) => c.id === custId);
            await api.addFinanceEntry({
              type: 'payment',
              category: 'تحصيل ذمم',
              amount: document.getElementById('pm-amount').value,
                                      customerId: custId,
                                      note: document.getElementById('pm-note').value.trim() || `دفعة من ${cust?.name || ''}`,
                                      actorRole: user?.role
            });
            closeModal();
            showToast('تم تسجيل الدفعة وتخفيض ذمة الزبون', 'success');
            onRefresh();
          } catch (err) {
            showToast(err.message || 'تعذّر تسجيل الدفعة', 'danger');
          }
        });
      });
}
