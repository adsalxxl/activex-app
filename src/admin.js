import { api } from './core/api.js';
import {
  getState,
  setState,
  formatMoney,
    escapeHtml,
    showToast,
    initNetworkIndicator,
    initPWAInstall,
    registerServiceWorker,
    isServerOnline
} from './core/store.js';
import {
  hasAdminAccess,
  canAccessModule,
  canEditProducts,
  canCreateCustomerOrder,
  canManageAllCustomers,
  canViewFinancialSummary,
  canEditCostPrice,
  ROLE_LABELS
} from './modules/auth/auth.js';
import { ORDER_STATUS_MAP } from './core/invoice.js';
import { daysUntil } from './core/variants.js';
import { renderInventoryModule } from './modules/inventory/inventory.js';
import { renderSalesModule } from './modules/sales/sales.js';
import { renderFinanceModule } from './modules/finance/finance.js';

let activeView = 'dashboard';

const VIEW_TITLES = {
  dashboard: 'نظرة عامة على أداء activeX',
  inventory: 'إدارة المستودع والأصناف الفرعية (SKU)',
  sales: 'إدارة المبيعات وطلبات الزبائن',
  finance: 'الإدارة المالية والذمم وتكلفة الإنتاج'
};

function openModal(title, htmlContent, options = {}) {
  const modal = document.getElementById('admin-modal');
  const titleEl = document.getElementById('admin-modal-title');
  const bodyEl = document.getElementById('admin-modal-body');
  if (!modal || !titleEl || !bodyEl) return;
  modal.classList.toggle('modal--wide', Boolean(options.wide));
  titleEl.textContent = title;
  bodyEl.innerHTML = htmlContent;
  if (!modal.open) modal.showModal();
}

function closeModal() {
  document.getElementById('admin-modal')?.close();
}

function buildStaffOfflineBannerHtml() {
  if (isServerOnline()) return '';
  return `
  <div class="staff-offline-banner" role="alert">
  <span>لا يوجد اتصال بالخادم حالياً — وضع العرض فقط (القراءة فقط). تم تعطيل كافة حقول وأزرار التعديل لمنع تضارب البيانات حتى عودة الاتصال.</span>
  </div>
  `;
}

/**
 * Role-aware Dashboard: renders ONLY KPIs, alerts, and actions authorized for the current staff role.
 */
async function renderDashboard(container) {
  const { user } = getState();
  const readOnly = !isServerOnline();
  const canInv = canAccessModule(user, 'inventory');
  const canSales = canAccessModule(user, 'sales');
  const canFin = canViewFinancialSummary(user);

  const [products, orders, customers, entries] = await Promise.all([
    canInv || canEditCostPrice(user) ? api.getProducts() : Promise.resolve([]),
                                                                   canSales || canFin ? api.getOrders() : Promise.resolve([]),
                                                                   canFin ? api.getCustomers() : Promise.resolve([]),
                                                                   canFin ? api.getFinanceEntries() : Promise.resolve([])
  ]);

  const allVariants = products.flatMap((p) =>
  p.variants.map((v) => ({ product: p, variant: v }))
  );
  const totalPieces = allVariants.reduce((s, x) => s + Number(x.variant.stock || 0), 0);
  const lowVariants = allVariants.filter((x) => x.variant.stock <= x.variant.minStock);
  const nearExpiryVariants = allVariants.filter((x) => daysUntil(x.variant.expiryDate) <= 120);
  const missingCostVariants = allVariants.filter((x) => Number(x.variant.costPrice || 0) <= 0);

  const awaitingPaymentOrders = orders.filter(
    (o) => o.status === 'awaiting_payment_confirmation' || o.status === 'payment_retry_required'
  );
  const pendingOrders = orders.filter((o) => o.status === 'pending');
  const activeOrders = orders.filter((o) => o.status !== 'cancelled');
  const totalSales = activeOrders.reduce((s, o) => s + Number(o.total || 0), 0);
  const totalReceivables = customers.reduce((s, c) => s + Number(c.balance || 0), 0);
  const totalExpenses = entries
  .filter((e) => e.type === 'expense')
  .reduce((s, e) => s + Number(e.amount || 0), 0);

  const kpiCards = [];

  if (canInv) {
    kpiCards.push(`
    <div class="card kpi-card">
    <span class="kpi-card__label">المنتجات / الأصناف الفرعية</span>
    <span class="kpi-card__value">${products.length} <span class="text-sm text-muted">(${allVariants.length} SKU)</span></span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">إجمالي القطع بالمستودع</span>
    <span class="kpi-card__value" style="color: var(--color-primary)">${totalPieces}</span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">نواقص الأصناف الفرعية</span>
    <span class="kpi-card__value" style="color: var(--color-warning)">${lowVariants.length}</span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">قريبة انتهاء الصلاحية</span>
    <span class="kpi-card__value" style="color: var(--color-danger)">${nearExpiryVariants.length}</span>
    </div>
    `);
  }

  if (canSales) {
    kpiCards.push(`
    <div class="card kpi-card">
    <span class="kpi-card__label">إجمالي المبيعات المؤكدة</span>
    <span class="kpi-card__value" style="color: var(--color-primary)">${formatMoney(totalSales)}</span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">بانتظار تأكيد / تصحيح الدفع</span>
    <span class="kpi-card__value" style="color: var(--color-warning)">${awaitingPaymentOrders.length}</span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">طلبات قيد المراجعة</span>
    <span class="kpi-card__value" style="color: var(--color-warning)">${pendingOrders.length}</span>
    </div>
    `);
  }

  if (canFin) {
    if (!canSales) {
      kpiCards.push(`
      <div class="card kpi-card">
      <span class="kpi-card__label">إجمالي إيرادات المبيعات</span>
      <span class="kpi-card__value" style="color: var(--color-primary)">${formatMoney(totalSales)}</span>
      </div>
      `);
    }
    kpiCards.push(`
    <div class="card kpi-card">
    <span class="kpi-card__label">الذمم / المصاريف</span>
    <span class="kpi-card__value text-lg">${formatMoney(totalReceivables)} / ${formatMoney(totalExpenses)}</span>
    </div>
    <div class="card kpi-card">
    <span class="kpi-card__label">أصناف بانتظار تسعير التكلفة</span>
    <span class="kpi-card__value" style="color: ${missingCostVariants.length > 0 ? 'var(--color-danger)' : 'var(--color-success)'}">${missingCostVariants.length}</span>
    </div>
    `);
  }

  const panels = [];

  if (canInv) {
    panels.push(`
    <section class="card field">
    <div class="flex-between">
    <h2>تنبيهات نواقص الأصناف الفرعية</h2>
    <div class="flex-gap">
    ${
      canEditProducts(user)
      ? `<a href="./product-editor.html" class="btn btn--primary btn--sm ${readOnly ? 'is-readonly-disabled' : ''}" ${readOnly ? 'aria-disabled="true" tabindex="-1"' : ''}>+ منتج جديد</a>`
      : ''
    }
    <button type="button" class="btn btn--secondary btn--sm" data-jump-view="inventory">فتح المستودع</button>
    </div>
    </div>
    ${
      lowVariants.length === 0
      ? '<p class="text-sm text-muted">جميع الأصناف والدرجات ضمن الحد الآمن.</p>'
      : `<ul class="field">
      ${lowVariants
        .slice(0, 8)
        .map(
          ({ product: p, variant: v }) => `
          <li class="flex-between text-sm">
          <div class="flex-gap">
          ${v.colorHex ? `<span class="swatch-dot swatch-dot--sm" style="background:${escapeHtml(v.colorHex)}"></span>` : ''}
          <span>${escapeHtml(p.name)} — <strong>${escapeHtml(v.label)}</strong></span>
          </div>
          <span class="badge ${v.stock <= 0 ? 'badge--danger' : 'badge--warning'}">متبقي ${v.stock}</span>
          </li>`
        )
        .join('')}
        </ul>`
    }
    </section>
    `);
  }

  if (canSales) {
    panels.push(`
    <section class="card field">
    <div class="flex-between">
    <h2>أحدث طلبات الزبائن وحوالات شام كاش</h2>
    <div class="flex-gap">
    ${canManageAllCustomers(user) ? '<a href="./customer-profile.html" class="btn btn--secondary btn--sm">ملفات الزبائن و GPS</a>' : ''}
    ${canCreateCustomerOrder(user) ? '<a href="./orders.html#assign-cart" class="btn btn--gold-outline btn--sm">صفحة الفواتير والسلة</a>' : ''}
    <button type="button" class="btn btn--secondary btn--sm" data-jump-view="sales">فتح المبيعات</button>
    </div>
    </div>
    ${
      awaitingPaymentOrders.length > 0
      ? `
      <div class="shamcash-box">
      <div class="flex-between">
      <strong class="text-xs">يوجد ${awaitingPaymentOrders.length} طلبات شام كاش بانتظار تأكيد أو تصحيح الدفع</strong>
      <button type="button" class="btn btn--gold btn--sm" data-jump-view="sales">مراجعة الحوالات ←</button>
      </div>
      </div>`
      : ''
    }
    <div class="table-wrap">
    <table class="data-table">
    <thead>
    <tr>
    <th>الطلب</th>
    <th>الزبون</th>
    <th>الدفع</th>
    <th>الإجمالي</th>
    <th>الحالة</th>
    </tr>
    </thead>
    <tbody>
    ${
      orders.length === 0
      ? '<tr><td colspan="5" class="text-xs text-muted">لا توجد طلبات مسجلة بعد.</td></tr>'
      : orders
      .slice(0, 6)
      .map((o) => {
        const st = ORDER_STATUS_MAP[o.status] || { label: o.status, cls: 'badge--muted' };
        const payBadge =
        o.paymentType === 'shamcash'
        ? '<span class="badge badge--cream">شام كاش</span>'
        : o.paymentType === 'credit'
        ? '<span class="badge badge--warning">آجل</span>'
        : '<span class="badge badge--muted">نقدي</span>';
        return `
        <tr>
        <td class="font-bold">${escapeHtml(o.orderNumber)}</td>
        <td>${escapeHtml(o.customerName)}</td>
        <td>${payBadge}</td>
        <td>${formatMoney(o.total)}</td>
        <td><span class="badge ${st.cls}">${st.label}</span></td>
        </tr>`;
      })
      .join('')
    }
    </tbody>
    </table>
    </div>
    </section>
    `);
  }

  if (canFin) {
    panels.push(`
    <section class="card field">
    <div class="flex-between">
    <h2>أصناف بانتظار تحديد تكلفة الإنتاج</h2>
    <div class="flex-gap">
    <a href="./orders.html" class="btn btn--secondary btn--sm">مراجعة الفواتير والدفع</a>
    <button type="button" class="btn btn--primary btn--sm" data-jump-view="finance">فتح الإدارة المالية والتكلفة</button>
    </div>
    </div>
    ${
      missingCostVariants.length === 0
      ? '<p class="text-sm text-muted">جميع الأصناف في المستودع تم تسعير تكلفة إنتاجها بنجاح.</p>'
      : `<ul class="field">
      ${missingCostVariants
        .slice(0, 8)
        .map(
          ({ product: p, variant: v }) => `
          <li class="flex-between text-sm">
          <span>${escapeHtml(p.name)} — <strong>${escapeHtml(v.label)}</strong></span>
          <span class="badge badge--danger">التكلفة: 0</span>
          </li>`
        )
        .join('')}
        </ul>`
    }
    </section>
    `);
  }

  container.innerHTML = `
  ${buildStaffOfflineBannerHtml()}
  <div class="kpi-grid">
  ${kpiCards.join('')}
  </div>
  <div class="${panels.length > 1 ? 'two-col-grid' : 'field'}">
  ${panels.join('')}
  </div>
  `;

  container.querySelectorAll('[data-jump-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.jumpView;
      if (canAccessModule(user, target)) {
        activeView = target;
        window.location.hash = target;
        renderCurrentView();
      }
    });
  });
}

async function updateSidebarBadges() {
  const { user } = getState();
  const lowBadge = document.getElementById('nav-lowstock-badge');
  const pendBadge = document.getElementById('nav-pending-badge');

  if (canAccessModule(user, 'inventory')) {
    const products = await api.getProducts();
    const lowCount = products
    .flatMap((p) => p.variants)
    .filter((v) => v.stock <= v.minStock).length;
    if (lowBadge) {
      lowBadge.textContent = String(lowCount);
      lowBadge.hidden = lowCount === 0;
    }
  } else if (lowBadge) {
    lowBadge.hidden = true;
  }

  if (canAccessModule(user, 'sales')) {
    const orders = await api.getOrders();
    const actionNeededCount = orders.filter(
      (o) =>
      o.status === 'pending' ||
      o.status === 'awaiting_payment_confirmation' ||
      o.status === 'payment_retry_required'
    ).length;
    if (pendBadge) {
      pendBadge.textContent = String(actionNeededCount);
      pendBadge.hidden = actionNeededCount === 0;
    }
  } else if (pendBadge) {
    pendBadge.hidden = true;
  }
}

async function renderCurrentView() {
  const { user } = getState();
  if (!hasAdminAccess(user)) {
    window.location.replace('./index.html');
    return;
  }

  const container = document.getElementById('admin-main-content');
  const titleEl = document.getElementById('admin-page-title');
  if (!container) return;

  await updateSidebarBadges();

  if (!canAccessModule(user, activeView)) {
    activeView = 'dashboard';
  }

  if (titleEl) titleEl.textContent = VIEW_TITLES[activeView] || 'لوحة الإدارة';

  document.querySelectorAll('.side-nav__btn[data-view]').forEach((btn) => {
    const view = btn.dataset.view;
    btn.setAttribute('aria-current', view === activeView ? 'page' : 'false');
  });

  if (activeView === 'dashboard') {
    await renderDashboard(container);
  } else if (activeView === 'inventory') {
    await renderInventoryModule(container, openModal, closeModal, renderCurrentView);
  } else if (activeView === 'sales') {
    await renderSalesModule(container, openModal, closeModal, renderCurrentView);
  } else if (activeView === 'finance') {
    await renderFinanceModule(container, openModal, closeModal, renderCurrentView);
  }
}

function applyRoleUI() {
  const { user } = getState();
  const nameEl = document.getElementById('staff-name');
  const roleEl = document.getElementById('staff-role');
  const backupBtn = document.getElementById('backup-export-btn');
  const customersLink = document.getElementById('nav-admin-customers-link');

  if (nameEl) nameEl.textContent = user ? user.name : '';
  if (roleEl) roleEl.textContent = user ? ROLE_LABELS[user.role] || user.role : '';

  if (backupBtn) {
    backupBtn.hidden = user?.role !== 'admin';
  }

  if (customersLink) {
    customersLink.hidden = !canManageAllCustomers(user);
  }

  document.querySelectorAll('.side-nav__btn[data-view]').forEach((btn) => {
    const view = btn.dataset.view;
    btn.hidden = !canAccessModule(user, view);
  });
}

async function bootstrapAdmin() {
  const { user } = getState();
  if (!hasAdminAccess(user)) {
    window.location.replace('./index.html');
    return;
  }

  await api.init();

  const allUsers = await api.getUsers();
  const verifiedStaff = allUsers.find(
    (u) => u.id === user.id && u.role === user.role && hasAdminAccess(u)
  );
  if (!verifiedStaff) {
    setState({ user: null });
    window.location.replace('./index.html');
    return;
  }

  document.documentElement.classList.remove('auth-checking');

  registerServiceWorker();
  initNetworkIndicator();
  initPWAInstall();

  const hashView = window.location.hash.replace('#', '').trim();
  if (['dashboard', 'inventory', 'sales', 'finance'].includes(hashView)) {
    activeView = hashView;
  }

  const sidebar = document.getElementById('admin-sidebar');
  const openBtn = document.getElementById('open-sidebar-btn');
  const closeBtn = document.getElementById('close-sidebar-btn');

  openBtn?.addEventListener('click', () => {
    sidebar?.classList.add('is-open');
    openBtn.setAttribute('aria-expanded', 'true');
  });
  closeBtn?.addEventListener('click', () => {
    sidebar?.classList.remove('is-open');
    openBtn.setAttribute('aria-expanded', 'false');
  });

  document.querySelectorAll('.side-nav__btn[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeView = btn.dataset.view;
      window.location.hash = activeView;
      sidebar?.classList.remove('is-open');
      renderCurrentView();
    });
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', closeModal);
  });

  document.getElementById('admin-logout-btn')?.addEventListener('click', () => {
    setState({ user: null });
    window.location.replace('./index.html');
  });

  document.getElementById('backup-export-btn')?.addEventListener('click', async () => {
    const { user: currentUser } = getState();
    if (currentUser?.role !== 'admin') {
      showToast('النسخ الاحتياطي الكامل محصور بالمدير العام فقط.', 'danger');
      return;
    }
    const backup = await api.exportBackup();
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `activex-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('تم تحميل النسخة الاحتياطية بنجاح', 'success');
  });

  window.addEventListener('activex:sync-completed', () => {
    renderCurrentView();
  });

  window.addEventListener('activex:connection-change', () => {
    closeModal();
    renderCurrentView();
  });

  applyRoleUI();
  await renderCurrentView();
}

bootstrapAdmin();
