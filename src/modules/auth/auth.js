import { api } from '../../core/api.js';
import { getState, setState, showToast, escapeHtml } from '../../core/store.js';

export const ROLE_LABELS = {
  admin: 'المدير العام (صلاحية كاملة)',
  warehouse: 'أمين المستودع',
  sales: 'مندوب المبيعات',
  accountant: 'المحاسب المالي',
  customer: 'زبون'
};

export const ROLE_PERMISSIONS = {
  admin: ['dashboard', 'inventory', 'sales', 'finance'],
  warehouse: ['dashboard', 'inventory'],
  sales: ['dashboard', 'sales'],
  accountant: ['dashboard', 'finance']
};

let pendingAfterLoginUrl = '';

export function isStaffUser(user) {
  return Boolean(user && ROLE_PERMISSIONS[user.role]);
}

export function hasAdminAccess(user) {
  return isStaffUser(user);
}

export function canAccessModule(user, moduleName) {
  if (!user) return false;
  return (ROLE_PERMISSIONS[user.role] || []).includes(moduleName);
}

/**
 * Only General Manager (admin) or Sales Rep (sales) can create/assign orders for customers.
 */
export function canCreateCustomerOrder(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'sales'));
}

/**
 * Storefront shopping cart access:
 * Allowed for guests (browsing & adding to cart), customers, sales reps, and admin.
 * Strictly hidden & blocked for warehouse and accountant staff.
 */
export function canUseStorefrontCart(user) {
  if (!user) return true;
  return user.role === 'customer' || user.role === 'sales' || user.role === 'admin';
}

/**
 * Actually completing a checkout requires a logged-in Customer, Sales Rep, or Admin.
 */
export function canCompleteCheckout(user) {
  return Boolean(
    user && (user.role === 'customer' || user.role === 'sales' || user.role === 'admin')
  );
}

export function canPlaceStorefrontOrder(user) {
  return canCompleteCheckout(user);
}

/**
 * Access to Orders & Invoices page (orders.html):
 * - Logged-in Customer (own orders + checkout)
 * - Sales Rep & Admin (all orders + checkout + direct editing)
 * - Accountant / Finance (view invoices & payment details + request payment retry)
 * - Guests see the login gate to sign in first
 * - Warehouse has no access
 */
export function canViewOrdersPage(user) {
  if (!user) return true;
  return (
    user.role === 'customer' ||
    user.role === 'sales' ||
    user.role === 'admin' ||
    user.role === 'accountant'
  );
}

export function canAccessCustomerProfile(user) {
  return Boolean(
    user && (user.role === 'customer' || user.role === 'sales' || user.role === 'admin')
  );
}

export function canManageAllCustomers(user) {
  return Boolean(user && (user.role === 'sales' || user.role === 'admin'));
}

export function canEditProducts(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'warehouse'));
}

export function canViewCostPrice(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'accountant'));
}

export function canEditCostPrice(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'accountant'));
}

export function canViewFinancialSummary(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'accountant'));
}

export function isWarehouseUser(user) {
  return user?.role === 'warehouse';
}

/**
 * Opens the login modal and optionally navigates to a target URL right after successful login.
 */
export function promptLoginModal({ redirectAfterLogin = '', message = '' } = {}) {
  pendingAfterLoginUrl = redirectAfterLogin || '';
  if (message) {
    showToast(message);
  }
  const modal = document.getElementById('auth-modal');
  if (modal && !modal.open) {
    modal.showModal();
  }
}

export async function setupStorefrontAuth(onAuthChange) {
  const modal = document.getElementById('auth-modal');
  const form = document.getElementById('login-form');
  const authBtn = document.getElementById('auth-btn');
  const quickContainer = document.getElementById('quick-demo-logins');

  if (!modal || !form) return;

  const completeLogin = async (user) => {
    setState({ user });
    modal.close();
    showToast(`مرحباً بك، ${user.name}`, 'success');

    const redirectTarget = pendingAfterLoginUrl;
    pendingAfterLoginUrl = '';

    if (redirectTarget) {
      if (canCompleteCheckout(user)) {
        window.location.href = redirectTarget;
        return;
      }
      if (canViewOrdersPage(user) && redirectTarget.includes('orders.html')) {
        window.location.href = './orders.html';
        return;
      }
    }

    await onAuthChange?.(user);
  };

  const users = await api.getUsers();
  if (quickContainer) {
    quickContainer.innerHTML = users
    .map(
      (u) => `
      <button type="button" class="btn btn--secondary btn--sm" data-quick-user="${escapeHtml(u.username)}">
      ${escapeHtml(u.name)}
      </button>`
    )
    .join('');

    quickContainer.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-quick-user]');
      if (!btn) return;
      const username = btn.dataset.quickUser;
      const user = await api.authenticate(username, '1234');
      if (user) {
        await completeLogin(user);
      } else {
        showToast('تم تغيير كلمة المرور لهذا الحساب — يرجى إدخال كلمة المرور الجديدة في النموذج', 'danger');
        const userInp = document.getElementById('login-username');
        const passInp = document.getElementById('login-password');
        if (userInp) userInp.value = username;
        passInp?.focus();
      }
    });
  }

  const openAuthOrLogout = () => {
    const { user } = getState();
    if (user) {
      pendingAfterLoginUrl = '';
      setState({ user: null });
      showToast('تم تسجيل الخروج بنجاح');
      onAuthChange?.(null);
    } else {
      pendingAfterLoginUrl = '';
      modal.showModal();
    }
  };

  authBtn?.addEventListener('click', openAuthOrLogout);

  modal.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pendingAfterLoginUrl = '';
      modal.close();
    });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = document.getElementById('login-username').value;
    const password = document.getElementById('login-password').value;
    const user = await api.authenticate(username, password);
    if (!user) {
      showToast('بيانات الدخول غير صحيحة', 'danger');
      return;
    }
    form.reset();
                        await completeLogin(user);
  });
}
