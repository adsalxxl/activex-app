import { api } from './core/api.js';
import {
  getState,
  exportToCSV,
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
  canManageAllCustomers
} from './modules/auth/auth.js';
import { getVariantPrice } from './core/variants.js';
import {
  renderCatalog,
  renderCart,
  bindCatalogEvents,
  renderGlobalStockConflictBanner
} from './modules/catalog/catalog.js';

function applyRoleVisibility() {
  const { user } = getState();
  const authBtn = document.getElementById('auth-btn');
  const navOrdersItem = document.getElementById('nav-orders-item');
  const navProfileItem = document.getElementById('nav-profile-item');
  const navProfileLink = document.getElementById('nav-profile-link');
  const navAdminItem = document.getElementById('nav-admin-item');
  const cartToggle = document.getElementById('cart-toggle');
  const exportPriceBtn = document.getElementById('export-pricelist-btn');

  const isStaff = hasAdminAccess(user);
  const canCart = canUseStorefrontCart(user);
  const canOrders = canViewOrdersPage(user);
  const canProfile = canAccessCustomerProfile(user);
  const managesAllCustomers = canManageAllCustomers(user);

  if (authBtn) {
    authBtn.textContent = user ? `خروج (${user.name})` : 'تسجيل الدخول';
  }

  if (navOrdersItem) navOrdersItem.hidden = !canOrders;
  if (navProfileItem) navProfileItem.hidden = !canProfile;
  if (navProfileLink) {
    navProfileLink.textContent = managesAllCustomers ? 'ملفات الزبائن' : 'بياناتي وحسابي';
  }
  if (navAdminItem) navAdminItem.hidden = !isStaff;
  if (cartToggle) cartToggle.hidden = !canCart;

  if (exportPriceBtn) {
    exportPriceBtn.hidden = Boolean(
      user && (user.role === 'warehouse' || user.role === 'accountant')
    );
  }
}

function setupPriceListExport() {
  const btn = document.getElementById('export-pricelist-btn');
  if (!btn) return;

  btn.addEventListener('click', async () => {
    const products = await api.getProducts();
    const { user } = getState();
    const tierName = user?.tier === 'wholesale' ? 'سعر الجملة' : 'سعر المفرق';

    const rows = [];
    for (const p of products) {
      for (const v of p.variants || []) {
        rows.push([
          p.name,
          p.category,
          v.label,
          v.sku,
          getVariantPrice(v, user),
                  v.stock > 0 ? `متوفر (${v.stock})` : 'نفد المخزون',
                  v.expiryDate || '-'
        ]);
      }
    }

    exportToCSV(
      `activex-pricelist-${new Date().toISOString().slice(0, 10)}.csv`,
                ['المنتج', 'التصنيف', 'الصنف الفرعي', 'SKU', tierName, 'التوفر', 'تاريخ الصلاحية'],
                rows
    );
    showToast(`تم تحميل قائمة الأسعار (${tierName}) بنجاح`, 'success');
  });
}

async function bootstrap() {
  registerServiceWorker();
  initNetworkIndicator();
  initPWAInstall();
  setupPriceListExport();

  const yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  await api.init();

  const refreshAll = async () => {
    applyRoleVisibility();
    await Promise.all([
      renderCatalog(),
                      renderCart(),
                      renderGlobalStockConflictBanner(renderCatalog)
    ]);
  };

  await setupStorefrontAuth(refreshAll);

  bindCatalogEvents();

  window.addEventListener('activex:sync-completed', refreshAll);
  window.addEventListener('activex:stock-conflict', refreshAll);

  await refreshAll();
}

bootstrap();
