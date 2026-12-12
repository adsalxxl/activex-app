/**
 * Unified Data API Layer (v8.0 - Staff Online Guard, Login-Required Checkout,
 * Invoice Editing, Payment Retry Workflow & Live Stock Sync)
 */

import {
  seedInitialData,
  resetToShowcaseData,
  getAll,
  getById,
  putRecord,
  deleteRecord,
  exportFullBackup
} from './offline-db.js';
import { normalizeProduct } from './variants.js';
import { uid } from './store.js';
import { enqueueSyncOperation, isServerOnline } from './sync.js';

export const COMPANY_SHAM_CASH_ACCOUNT = 'AX-SHAM-88004422';

const STAFF_ROLES = new Set(['admin', 'warehouse', 'sales', 'accountant']);

function isStaffRole(role) {
  return STAFF_ROLES.has(role);
}

/**
 * Staff accounts cannot modify data while offline to prevent data conflicts.
 */
function assertStaffOnline(actorRole) {
  if (isStaffRole(actorRole) && !isServerOnline()) {
    throw new Error('لا يمكن للحسابات الإدارية تعديل البيانات أثناء عدم الاتصال بالخادم — يرجى الاتصال بالإنترنت أولاً.');
  }
}

function normalizePhoneDigits(phone) {
  return String(phone || '').replace(/[^\d]/g, '');
}

async function syncOrderFinanceEntry(order) {
  const entries = await getAll('financeEntries');
  const existing = entries.find((e) => e.relatedOrderId === order.orderNumber);
  const payLabel =
  order.paymentType === 'credit'
  ? 'آجل'
  : order.paymentType === 'shamcash'
  ? `شام كاش (حساب: ${order.shamCashAccount || '-'} · حوالة: ${order.shamCashTransferRef || '-'})`
  : 'نقدي';

  const note = `طلب ${order.orderNumber} - ${order.customerName} (${payLabel})`;
  if (existing) {
    existing.amount = Number(order.total || 0);
    existing.note = note;
    await putRecord('financeEntries', existing);
  } else {
    await putRecord('financeEntries', {
      id: uid('fin'),
                    type: 'income',
                    category: 'مبيعات فواتير',
                    amount: Number(order.total || 0),
                    relatedOrderId: order.orderNumber,
                    customerId: order.customerId || '',
                    note,
                    date: order.createdAt || new Date().toISOString().slice(0, 10)
    });
  }
}

export const api = {
  async init() {
    await seedInitialData();
  },

  async resetDemoData() {
    await resetToShowcaseData();
  },

  async getPendingSyncOperations() {
    return getAll('syncQueue');
  },

  // --- Auth & Users ---
  async getUsers() {
    return getAll('users');
  },

  async getUserByCustomerId(customerId) {
    if (!customerId) return null;
    const users = await getAll('users');
    return users.find((u) => u.customerId === customerId) || null;
  },

  async authenticate(username, password) {
    const users = await getAll('users');
    const found = users.find(
      (u) => u.username.toLowerCase() === username.trim().toLowerCase() && u.password === password
    );
    if (!found) return null;
    let customer = null;
    if (found.customerId) {
      customer = await getById('customers', found.customerId);
    }
    return {
      id: found.id,
      name: found.name,
      username: found.username,
      role: found.role,
      customerId: found.customerId || null,
      tier: customer?.tier || 'retail'
    };
  },

  async changeUserPassword({ userId, currentPassword, newPassword }) {
    const user = await getById('users', userId);
    if (!user) throw new Error('الحساب غير موجود');
    assertStaffOnline(user.role);
    if (user.password !== String(currentPassword || '')) {
      throw new Error('كلمة المرور الحالية غير صحيحة');
    }
    const cleanNew = String(newPassword || '').trim();
    if (cleanNew.length < 4) {
      throw new Error('يجب أن تتكون كلمة المرور الجديدة من 4 أحرف أو أرقام على الأقل');
    }
    user.password = cleanNew;
    await putRecord('users', user);
    await enqueueSyncOperation({
      action: 'change_password',
      entityType: 'user',
      entityId: user.id,
      payload: { userId: user.id, username: user.username }
    });
    return true;
  },

  async selfResetCustomerPassword({ userId, phone, newPassword }) {
    const user = await getById('users', userId);
    if (!user || !user.customerId) {
      throw new Error('لا يمكن إعادة تعيين كلمة المرور لهذا الحساب من هنا');
    }
    const customer = await getById('customers', user.customerId);
    if (!customer) throw new Error('ملف الزبون غير موجود');

    const storedDigits = normalizePhoneDigits(customer.phone);
    const inputDigits = normalizePhoneDigits(phone);

    if (!storedDigits) {
      throw new Error('لا يوجد رقم هاتف مسجل في ملفك بعد — يرجى مراجعة مندوب المبيعات لإعادة تعيين كلمة المرور');
    }
    if (!inputDigits || storedDigits !== inputDigits) {
      throw new Error('رقم الهاتف المدخل غير مطابق للرقم المسجل في ملفك');
    }

    const cleanNew = String(newPassword || '').trim();
    if (cleanNew.length < 4) {
      throw new Error('يجب أن تتكون كلمة المرور الجديدة من 4 أحرف أو أرقام على الأقل');
    }
    user.password = cleanNew;
    await putRecord('users', user);
    await enqueueSyncOperation({
      action: 'self_reset_password',
      entityType: 'user',
      entityId: user.id,
      payload: { userId: user.id, customerId: customer.id }
    });
    return true;
  },

  async resetCustomerPassword({ customerId, newPassword = '1234', usernameIfCreating = '', actorRole = null }) {
    assertStaffOnline(actorRole);
    if (actorRole !== 'admin' && actorRole !== 'sales') {
      throw new Error('إعادة تعيين كلمة مرور الزبون محصورة بالمبيعات والمدير العام فقط');
    }
    const customer = await getById('customers', customerId);
    if (!customer) throw new Error('الزبون غير موجود');

    const cleanPass = String(newPassword || '').trim();
    if (cleanPass.length < 4) {
      throw new Error('كلمة المرور يجب أن تكون 4 أحرف أو أرقام على الأقل');
    }

    const users = await getAll('users');
    const existing = users.find((u) => u.customerId === customerId);

    if (existing) {
      existing.password = cleanPass;
      await putRecord('users', existing);
      await enqueueSyncOperation({
        action: 'reset_customer_password',
        entityType: 'user',
        entityId: existing.id,
        payload: { userId: existing.id, customerId }
      });
      return { user: existing, created: false };
    }

    const cleanUsername = String(usernameIfCreating || '').trim();
    if (!cleanUsername) {
      throw new Error('لا يملك هذا الزبون حساب دخول بعد — أدخل اسم مستخدم لإنشاء حساب له');
    }
    const dup = users.some((u) => u.username.toLowerCase() === cleanUsername.toLowerCase());
    if (dup) {
      throw new Error(`اسم المستخدم "${cleanUsername}" مستخدم مسبقاً`);
    }

    const tierLabel = customer.tier === 'wholesale' ? 'جملة' : 'مفرق';
    const createdUser = {
      id: uid('u-cust'),
      name: `${customer.shopName || customer.name} (${tierLabel})`,
      username: cleanUsername,
      password: cleanPass,
      role: 'customer',
      customerId: customer.id
    };
    await putRecord('users', createdUser);
    await enqueueSyncOperation({
      action: 'create_customer_login',
      entityType: 'user',
      entityId: createdUser.id,
      payload: { userId: createdUser.id, username: createdUser.username, customerId: customer.id }
    });
    return { user: createdUser, created: true };
  },

  // --- Products & Multi-Variants ---
  async getProducts() {
    const list = await getAll('products');
    return list
    .map(normalizeProduct)
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  },

  async getProductById(id) {
    const raw = await getById('products', id);
    return normalizeProduct(raw);
  },

  async saveProduct(product, { actorRole = null } = {}) {
    assertStaffOnline(actorRole);
    if (actorRole === 'accountant' || actorRole === 'sales' || actorRole === 'customer') {
      throw new Error('لا تملك صلاحية تعديل بيانات المنتج. يمكن للمالية تعديل تكلفة الإنتاج فقط من قسم المالية.');
    }

    const normalized = normalizeProduct({
      ...product,
      id: product.id || uid('p')
    });

    if (actorRole === 'warehouse') {
      const existing = product.id ? await this.getProductById(product.id) : null;
      const existingCostById = new Map(
        (existing?.variants || []).map((v) => [v.id, Number(v.costPrice || 0)])
      );
      const existingCostBySku = new Map(
        (existing?.variants || []).map((v) => [v.sku, Number(v.costPrice || 0)])
      );

      normalized.variants = normalized.variants.map((v) => ({
        ...v,
        costPrice: existingCostById.has(v.id)
        ? existingCostById.get(v.id)
        : existingCostBySku.has(v.sku)
        ? existingCostBySku.get(v.sku)
        : 0
      }));
    }

    const saved = await putRecord('products', normalized);
    await enqueueSyncOperation({
      action: 'save_product',
      entityType: 'product',
      entityId: saved.id,
      payload: saved
    });
    return saved;
  },

  async updateVariantCosts(productId, costByVariantId, { actorRole = null } = {}) {
    assertStaffOnline(actorRole);
    if (actorRole !== 'accountant' && actorRole !== 'admin') {
      throw new Error('تعديل تكلفة الإنتاج محصور بالإدارة المالية أو المدير العام فقط.');
    }
    const product = await this.getProductById(productId);
    if (!product) throw new Error('المنتج غير موجود');

    product.variants = product.variants.map((v) => {
      if (Object.prototype.hasOwnProperty.call(costByVariantId, v.id)) {
        const nextCost = Math.max(0, Number(costByVariantId[v.id] || 0));
        return { ...v, costPrice: nextCost };
      }
      return v;
    });

    const saved = await putRecord('products', product);
    await enqueueSyncOperation({
      action: 'update_variant_costs',
      entityType: 'product',
      entityId: saved.id,
      payload: { productId: saved.id, costByVariantId }
    });
    return saved;
  },

  async deleteProduct(id, { actorRole = null } = {}) {
    assertStaffOnline(actorRole);
    if (actorRole && actorRole !== 'admin' && actorRole !== 'warehouse') {
      throw new Error('لا تملك صلاحية حذف المنتجات.');
    }
    const res = await deleteRecord('products', id);
    await enqueueSyncOperation({
      action: 'delete_product',
      entityType: 'product',
      entityId: id,
      payload: { productId: id }
    });
    return res;
  },

  async adjustVariantStock({ productId, variantId, type, qty, batchNumber, expiryDate, note, actorRole = 'warehouse' }) {
    assertStaffOnline(actorRole);
    const product = await this.getProductById(productId);
    if (!product) throw new Error('المنتج غير موجود');

    const variant = product.variants.find((v) => v.id === variantId) || product.variants[0];
    if (!variant) throw new Error('الصنف الفرعي غير موجود');

    const delta = Number(qty);
    if (type === 'in') variant.stock += delta;
    else if (type === 'out') variant.stock = Math.max(0, variant.stock - delta);
    else if (type === 'adjust') variant.stock = Math.max(0, delta);

    if (batchNumber) variant.batchNumber = batchNumber;
    if (expiryDate) variant.expiryDate = expiryDate;

    await putRecord('products', product);

    const movement = {
      id: uid('mv'),
      productId: product.id,
      variantId: variant.id,
      sku: variant.sku,
      productName: product.name,
      variantLabel: variant.label,
      type,
      qty: delta,
      resultingStock: variant.stock,
      batchNumber: variant.batchNumber,
      expiryDate: variant.expiryDate,
      note: note || '',
      date: new Date().toISOString().slice(0, 10)
    };
    await putRecord('stockMovements', movement);
    await enqueueSyncOperation({
      action: 'adjust_stock',
      entityType: 'stockMovement',
      entityId: movement.id,
      payload: movement
    });
    return { product, variant, movement };
  },

  async getStockMovements() {
    const list = await getAll('stockMovements');
    return list.reverse();
  },

  // --- Customers, Profiles & Smart Search Index ---
  async getCustomers() {
    return getAll('customers');
  },

  async getCustomerById(id) {
    return getById('customers', id);
  },

  async saveCustomer(customer, { actorRole = null } = {}) {
    assertStaffOnline(actorRole);
    const record = {
      ...customer,
      id: customer.id || uid('c'),
      shopName: customer.shopName || '',
      shamCashAccount: customer.shamCashAccount || '',
      address: customer.address || '',
      location: customer.location || null,
      balance: Number(customer.balance || 0)
    };
    const saved = await putRecord('customers', record);
    await enqueueSyncOperation({
      action: 'save_customer',
      entityType: 'customer',
      entityId: saved.id,
      payload: saved
    });
    return saved;
  },

  async updateCustomerProfile(customerId, patch, { actorUser = null } = {}) {
    if (!actorUser) throw new Error('يرجى تسجيل الدخول أولاً');
    assertStaffOnline(actorUser.role);

    const isStaff = actorUser.role === 'admin' || actorUser.role === 'sales';
    const isSelf = actorUser.role === 'customer' && actorUser.customerId === customerId;

    if (!isStaff && !isSelf) {
      throw new Error('لا تملك صلاحية تعديل بيانات هذا الزبون');
    }

    const existing = await getById('customers', customerId);
    if (!existing) throw new Error('ملف الزبون غير موجود');

    const cleanName = String(patch.name ?? existing.name ?? '').trim();
    if (!cleanName) throw new Error('يرجى إدخال اسم الزبون');

    let nextLocation = existing.location || null;
    if (patch.location === null) {
      nextLocation = null;
    } else if (
      patch.location &&
      Number.isFinite(Number(patch.location.lat)) &&
      Number.isFinite(Number(patch.location.lng))
    ) {
      nextLocation = {
        lat: Number(Number(patch.location.lat).toFixed(6)),
        lng: Number(Number(patch.location.lng).toFixed(6)),
        accuracy: patch.location.accuracy ? Math.round(Number(patch.location.accuracy)) : null,
        updatedAt: new Date().toISOString().slice(0, 10)
      };
    }

    const updated = {
      ...existing,
      name: cleanName,
      shopName: String(patch.shopName ?? existing.shopName ?? '').trim(),
      phone: String(patch.phone ?? existing.phone ?? '').trim(),
      shamCashAccount: String(patch.shamCashAccount ?? existing.shamCashAccount ?? '').trim(),
      address: String(patch.address ?? existing.address ?? '').trim(),
      location: nextLocation,
      tier: isStaff && patch.tier ? (patch.tier === 'wholesale' ? 'wholesale' : 'retail') : existing.tier
    };

    await putRecord('customers', updated);

    const linkedUser = await this.getUserByCustomerId(customerId);
    if (linkedUser) {
      const tierText = updated.tier === 'wholesale' ? 'جملة' : 'مفرق';
      linkedUser.name = `${updated.shopName || updated.name} (${tierText})`;
      await putRecord('users', linkedUser);
    }

    await enqueueSyncOperation({
      action: 'update_customer_profile',
      entityType: 'customer',
      entityId: updated.id,
      payload: updated
    });

    return updated;
  },

  async getCustomersSearchIndex() {
    const [customers, users, orders] = await Promise.all([
      getAll('customers'),
                                                         getAll('users'),
                                                         getAll('orders')
    ]);

    const usersByCustomer = new Map();
    for (const u of users) {
      if (!u.customerId) continue;
      const list = usersByCustomer.get(u.customerId) || [];
      list.push(u);
      usersByCustomer.set(u.customerId, list);
    }

    const ordersByCustomer = new Map();
    for (const o of orders) {
      if (!o.customerId || o.customerId === 'guest') continue;
      const list = ordersByCustomer.get(o.customerId) || [];
      list.push(o.orderNumber);
      ordersByCustomer.set(o.customerId, list);
    }

    return customers.map((c) => {
      const linkedUsers = usersByCustomer.get(c.id) || [];
      const orderNumbers = ordersByCustomer.get(c.id) || [];
      return {
        ...c,
        shopName: c.shopName || '',
        shamCashAccount: c.shamCashAccount || '',
        address: c.address || '',
        location: c.location || null,
        usernames: linkedUsers.map((u) => u.username).filter(Boolean),
                         loginNames: linkedUsers.map((u) => u.name).filter(Boolean),
                         orderNumbers,
                         ordersCount: orderNumbers.length
      };
    });
  },

  async createCustomerWithOptionalAccount({
    name,
    shopName = '',
    phone = '',
    tier = 'retail',
    address = '',
    shamCashAccount = '',
    location = null,
    username = '',
    password = '',
    actorRole = 'sales'
  }) {
    assertStaffOnline(actorRole);
    const cleanName = String(name || '').trim();
    const cleanShop = String(shopName || '').trim();
    const cleanPhone = String(phone || '').trim();
    const cleanUsername = String(username || '').trim();
    const cleanAddress = String(address || '').trim();
    const cleanSham = String(shamCashAccount || '').trim();

    if (!cleanName) throw new Error('يرجى إدخال اسم الزبون');

    if (cleanUsername) {
      const users = await getAll('users');
      const exists = users.some(
        (u) => u.username.toLowerCase() === cleanUsername.toLowerCase()
      );
      if (exists) {
        throw new Error(`اسم المستخدم "${cleanUsername}" مسجل مسبقاً، يرجى اختيار اسم آخر`);
      }
    }

    const customer = {
      id: uid('c'),
      name: cleanName,
      shopName: cleanShop,
      phone: cleanPhone,
      shamCashAccount: cleanSham,
      tier: tier === 'wholesale' ? 'wholesale' : 'retail',
      address: cleanAddress,
      location: location || null,
      balance: 0,
      createdAt: new Date().toISOString().slice(0, 10)
    };
    await putRecord('customers', customer);

    let userAccount = null;
    if (cleanUsername) {
      const tierText = customer.tier === 'wholesale' ? 'جملة' : 'مفرق';
      userAccount = {
        id: uid('u-cust'),
        name: `${cleanShop || cleanName} (${tierText})`,
        username: cleanUsername,
        password: String(password || '1234').trim() || '1234',
        role: 'customer',
        customerId: customer.id
      };
      await putRecord('users', userAccount);
    }

    await enqueueSyncOperation({
      action: 'create_customer',
      entityType: 'customer',
      entityId: customer.id,
      payload: {
        customer,
        username: userAccount?.username || ''
      }
    });

    return { customer, userAccount };
  },

  // --- Orders & Sales ---
  async getOrders() {
    const list = await getAll('orders');
    return list.sort((a, b) => (b.id > a.id ? 1 : -1));
  },

  async getOrderById(id) {
    return getById('orders', id);
  },

  async createOrder({
    customerId,
    customerName,
    items,
    discount = 0,
    paymentType = 'cash',
    shamCashAccount = '',
    shamCashTransferRef = '',
    notes = '',
    actorRole = null,
    createdByUserId = '',
    createdBy = ''
  }) {
    // إلزام تسجيل الدخول لإتمام أي طلب شراء
    if (!actorRole || actorRole === 'guest' || !createdByUserId) {
      throw new Error('يجب تسجيل الدخول أولاً لإتمام طلب الشراء.');
    }

    assertStaffOnline(actorRole);

    if (actorRole === 'warehouse' || actorRole === 'accountant') {
      throw new Error('لا يملك حسابك صلاحية إنشاء طلبات مبيعات.');
    }

    if (!items || items.length === 0) throw new Error('السلة فارغة');

    const cleanShamAccount = String(shamCashAccount || '').trim();
    const cleanShamRef = String(shamCashTransferRef || '').trim();

    if (paymentType === 'shamcash') {
      if (!cleanShamAccount) {
        throw new Error('يرجى إدخال رقم حساب شام كاش المُرسَل منه لإتمام الدفع');
      }
      if (!cleanShamRef) {
        throw new Error('يرجى إدخال رقم الحوالة كخطوة أخيرة لتأكيد الدفع عبر شام كاش');
      }
    }

    const productCache = new Map();
    const plannedDeductions = [];

    for (const item of items) {
      let prod = productCache.get(item.productId);
      if (!prod) {
        prod = await this.getProductById(item.productId);
        if (!prod) throw new Error(`المنتج غير موجود: ${item.name}`);
        productCache.set(prod.id, prod);
      }
      const variant = prod.variants.find((v) => v.id === item.variantId) || prod.variants[0];
      if (!variant) throw new Error(`الصنف الفرعي غير موجود: ${item.variantLabel || item.name}`);
      if (variant.stock < item.qty) {
        throw new Error(
          `نفدت الكمية المطلوبة من "${prod.name} (${variant.label})" — المتوفر في المستودع حالياً ${variant.stock} فقط. يرجى تعديل سلة مشترياتك.`
        );
      }
      plannedDeductions.push({ prod, variant, item });
    }

    const subtotal = items.reduce((sum, i) => sum + Number(i.unitPrice) * Number(i.qty), 0);
    const total = Math.max(0, subtotal - Number(discount));
    const orderNumber = `AX-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const today = new Date().toISOString().slice(0, 10);

    for (const { prod, variant, item } of plannedDeductions) {
      variant.stock -= Number(item.qty);
      await putRecord('stockMovements', {
        id: uid('mv'),
                      productId: prod.id,
                      variantId: variant.id,
                      sku: variant.sku,
                      productName: prod.name,
                      variantLabel: variant.label,
                      type: 'out',
                      qty: Number(item.qty),
                      batchNumber: variant.batchNumber,
                      expiryDate: variant.expiryDate,
                      note: `حجز للطلب ${orderNumber}`,
                      date: today
      });
    }

    for (const prod of productCache.values()) {
      await putRecord('products', prod);
    }

    const initialStatus =
    paymentType === 'shamcash' ? 'awaiting_payment_confirmation' : 'pending';

    const order = {
      id: uid('ord'),
      orderNumber,
      customerId: customerId || 'guest',
      customerName: customerName || 'زبون مسجل',
      items,
      subtotal,
      discount: Number(discount),
      total,
      status: initialStatus,
      paymentType,
      shamCashAccount: paymentType === 'shamcash' ? cleanShamAccount : '',
      shamCashTransferRef: paymentType === 'shamcash' ? cleanShamRef : '',
      shamCashConfirmedAt: '',
      paymentRetryReason: '',
      notes,
      createdByUserId: createdByUserId || '',
      createdByRole: actorRole,
      createdBy: createdBy || '',
      createdAt: today,
      synced: false
    };
    await putRecord('orders', order);

    if (paymentType === 'credit' && customerId && customerId !== 'guest') {
      const customer = await getById('customers', customerId);
      if (customer) {
        customer.balance = Number(customer.balance || 0) + total;
        await putRecord('customers', customer);
      }
    }

    await syncOrderFinanceEntry(order);

    await enqueueSyncOperation({
      action: 'create_order',
      entityType: 'order',
      entityId: order.id,
      payload: order
    });

    const refreshed = await getById('orders', order.id);
    return refreshed || order;
  },

  /**
   * Direct Invoice Editing:
   * - Customer: allowed ONLY on own order while payment is NOT confirmed and status is still editable
   *   (pending / awaiting_payment_confirmation / payment_retry_required).
   * - Staff (Admin / Sales): allowed while online to edit items, notes, payment details, and status.
   */
  async updateOrderDetails({
    orderId,
    items,
    discount,
    paymentType,
    shamCashAccount = '',
    shamCashTransferRef = '',
    notes,
    status,
    actorUser = null
  }) {
    if (!actorUser) throw new Error('يجب تسجيل الدخول أولاً لتعديل الفاتورة.');
    assertStaffOnline(actorUser.role);

    const order = await getById('orders', orderId);
    if (!order) throw new Error('الفاتورة غير موجودة');

    const isStaffEditor = actorUser.role === 'admin' || actorUser.role === 'sales';
    const isCustomerOwner = actorUser.role === 'customer' && order.customerId === actorUser.customerId;

    if (!isStaffEditor && !isCustomerOwner) {
      throw new Error('لا تملك صلاحية تعديل هذه الفاتورة.');
    }

    if (isCustomerOwner && !isStaffEditor) {
      if (order.shamCashConfirmedAt) {
        throw new Error('لا يمكن تعديل الفاتورة بعد تأكيد عملية الدفع.');
      }
      if (!['pending', 'awaiting_payment_confirmation', 'payment_retry_required'].includes(order.status)) {
        throw new Error('لا يمكن تعديل الفاتورة بعد تجاوز مرحلة المراجعة.');
      }
    }

    const nextItems = Array.isArray(items) && items.length > 0 ? items : order.items;
    if (!nextItems || nextItems.length === 0) {
      throw new Error('يجب أن تحتوي الفاتورة على صنف واحد على الأقل.');
    }

    const nextPaymentType = paymentType || order.paymentType;
    const cleanShamAcc = String(shamCashAccount ?? order.shamCashAccount ?? '').trim();
    const cleanShamRef = String(shamCashTransferRef ?? order.shamCashTransferRef ?? '').trim();

    if (nextPaymentType === 'shamcash') {
      if (!cleanShamAcc) throw new Error('يرجى إدخال رقم حساب شام كاش المُرسَل منه');
      if (!cleanShamRef) throw new Error('يرجى إدخال رقم الحوالة');
    }

    const today = new Date().toISOString().slice(0, 10);

    // 1. مطابقة فروقات المخزون بين الأصناف القديمة والجديدة (إن لم تكن الفاتورة ملغية)
    if (order.status !== 'cancelled') {
      const productCache = new Map();
      const loadProd = async (pid) => {
        if (!productCache.has(pid)) {
          const p = await this.getProductById(pid);
          if (p) productCache.set(pid, p);
        }
        return productCache.get(pid);
      };

      // استرجاع مؤقت للكميات القديمة في الذاكرة ثم التحقق من الكميات الجديدة
      const deltaByKey = new Map(); // key: prodId::varId -> { prodId, varId, delta } (positive = deduct more)
      for (const oldItem of order.items || []) {
        const k = `${oldItem.productId}::${oldItem.variantId}`;
        const cur = deltaByKey.get(k) || { productId: oldItem.productId, variantId: oldItem.variantId, delta: 0, name: oldItem.name, label: oldItem.variantLabel };
        cur.delta -= Number(oldItem.qty || 0);
        deltaByKey.set(k, cur);
      }
      for (const newItem of nextItems) {
        const k = `${newItem.productId}::${newItem.variantId}`;
        const cur = deltaByKey.get(k) || { productId: newItem.productId, variantId: newItem.variantId, delta: 0, name: newItem.name, label: newItem.variantLabel };
        cur.delta += Number(newItem.qty || 0);
        deltaByKey.set(k, cur);
      }

      // التحقق أولاً من توفر الزيادات
      for (const entry of deltaByKey.values()) {
        if (entry.delta <= 0) continue;
        const prod = await loadProd(entry.productId);
        const variant = prod?.variants.find((v) => v.id === entry.variantId) || prod?.variants?.[0];
        if (!prod || !variant || variant.stock < entry.delta) {
          throw new Error(
            `الكمية الإضافية المطلوبة من "${entry.name} (${entry.label || ''})" غير متوفرة في المستودع (المتاح: ${variant?.stock ?? 0}).`
          );
        }
      }

      // تطبيق التعديلات على المخزون
      for (const entry of deltaByKey.values()) {
        if (entry.delta === 0) continue;
        const prod = await loadProd(entry.productId);
        const variant = prod?.variants.find((v) => v.id === entry.variantId) || prod?.variants?.[0];
        if (!prod || !variant) continue;
        variant.stock = Math.max(0, Number(variant.stock) - entry.delta);
        await putRecord('stockMovements', {
          id: uid('mv'),
                        productId: prod.id,
                        variantId: variant.id,
                        sku: variant.sku,
                        productName: prod.name,
                        variantLabel: variant.label,
                        type: entry.delta > 0 ? 'out' : 'in',
                        qty: Math.abs(entry.delta),
                        resultingStock: variant.stock,
                        batchNumber: variant.batchNumber,
                        expiryDate: variant.expiryDate,
                        note: `تعديل الفاتورة ${order.orderNumber}`,
                        date: today
        });
      }

      for (const prod of productCache.values()) {
        await putRecord('products', prod);
      }
    }

    const prevPaymentType = order.paymentType;
    const prevTotal = Number(order.total || 0);

    const nextSubtotal = nextItems.reduce((s, i) => s + Number(i.unitPrice) * Number(i.qty), 0);
    const nextDiscount = discount !== undefined ? Math.max(0, Number(discount || 0)) : Number(order.discount || 0);
    const nextTotal = Math.max(0, nextSubtotal - nextDiscount);

    // تحديث الذمة الآجلة إن تغير نوع الدفع أو المبلغ
    if (order.customerId && order.customerId !== 'guest' && order.status !== 'cancelled') {
      const cust = await getById('customers', order.customerId);
      if (cust) {
        let nextBalance = Number(cust.balance || 0);
        if (prevPaymentType === 'credit') nextBalance = Math.max(0, nextBalance - prevTotal);
        if (nextPaymentType === 'credit') nextBalance += nextTotal;
        if (nextBalance !== Number(cust.balance || 0)) {
          cust.balance = nextBalance;
          await putRecord('customers', cust);
        }
      }
    }

    order.items = nextItems;
    order.subtotal = nextSubtotal;
    order.discount = nextDiscount;
    order.total = nextTotal;
    order.paymentType = nextPaymentType;
    order.shamCashAccount = nextPaymentType === 'shamcash' ? cleanShamAcc : '';
    order.shamCashTransferRef = nextPaymentType === 'shamcash' ? cleanShamRef : '';
    order.notes = notes !== undefined ? String(notes).trim() : order.notes;

    // إذا أعاد الزبون تعديل بيانات الدفع بعد طلب التصحيح نعيدها لانتظار التأكيد أو المراجعة
    if (!isStaffEditor) {
      if (nextPaymentType === 'shamcash') {
        order.status = 'awaiting_payment_confirmation';
        order.paymentRetryReason = '';
      } else if (order.status === 'payment_retry_required' || order.status === 'awaiting_payment_confirmation') {
        order.status = 'pending';
        order.paymentRetryReason = '';
      }
    } else if (status && status !== order.status) {
      await putRecord('orders', order);
      await syncOrderFinanceEntry(order);
      return this.updateOrderStatus(order.id, status, { actorRole: actorUser.role });
    }

    await putRecord('orders', order);
    await syncOrderFinanceEntry(order);

    await enqueueSyncOperation({
      action: 'update_order_details',
      entityType: 'order',
      entityId: order.id,
      payload: order
    });

    return order;
  },

  /**
   * Staff (Admin / Sales / Finance) requests customer to re-enter failed electronic payment details
   * without recreating the invoice or re-adding products.
   */
  async requestOrderPaymentRetry({ orderId, reason = '', actorRole = null }) {
    assertStaffOnline(actorRole);
    if (!['admin', 'sales', 'accountant'].includes(actorRole)) {
      throw new Error('لا تملك صلاحية طلب إعادة إدخال بيانات الدفع.');
    }
    const order = await getById('orders', orderId);
    if (!order) throw new Error('الطلب غير موجود');
    if (order.status === 'shipped' || order.status === 'delivered' || order.status === 'cancelled') {
      throw new Error('لا يمكن طلب إعادة الدفع لطلب تم شحنه أو تسليمه أو إلغاؤه.');
    }

    order.status = 'payment_retry_required';
    order.shamCashConfirmedAt = '';
    order.paymentRetryReason =
    String(reason || '').trim() ||
    'تعذّر التحقق من بيانات الحوالة الإلكترونية — يرجى التحقق وإعادة إدخال رقم الحساب ورقم الحوالة.';

    await putRecord('orders', order);
    await enqueueSyncOperation({
      action: 'request_payment_retry',
      entityType: 'order',
      entityId: order.id,
      payload: {
        orderId: order.id,
        orderNumber: order.orderNumber,
        reason: order.paymentRetryReason
      }
    });
    return order;
  },

  async updateOrderStatus(orderId, newStatus, { actorRole = null, paymentRetryReason = '' } = {}) {
    assertStaffOnline(actorRole);
    const order = await getById('orders', orderId);
    if (!order) throw new Error('الطلب غير موجود');
    const prevStatus = order.status;
    const today = new Date().toISOString().slice(0, 10);

    order.status = newStatus;

    if (newStatus === 'payment_retry_required') {
      order.shamCashConfirmedAt = '';
      order.paymentRetryReason =
      String(paymentRetryReason || '').trim() ||
      order.paymentRetryReason ||
      'يرجى إعادة إدخال بيانات الدفع الإلكتروني بشكل صحيح.';
    } else if (
      (prevStatus === 'awaiting_payment_confirmation' || prevStatus === 'payment_retry_required') &&
      !['awaiting_payment_confirmation', 'payment_retry_required', 'cancelled'].includes(newStatus)
    ) {
      if (order.paymentType === 'shamcash' && !order.shamCashConfirmedAt) {
        order.shamCashConfirmedAt = today;
      }
      order.paymentRetryReason = '';
    }

    await putRecord('orders', order);

    let restoredItems = [];
    if (newStatus === 'cancelled' && prevStatus !== 'cancelled') {
      const productCache = new Map();

      for (const item of order.items) {
        let prod = productCache.get(item.productId);
        if (!prod) {
          prod = await this.getProductById(item.productId);
          if (prod) productCache.set(prod.id, prod);
        }
        if (!prod) continue;
        const variant = prod.variants.find((v) => v.id === item.variantId) || prod.variants[0];
        if (variant) {
          variant.stock += Number(item.qty);
          restoredItems.push({ productId: prod.id, variantId: variant.id, qty: Number(item.qty) });
          await putRecord('stockMovements', {
            id: uid('mv'),
                          productId: prod.id,
                          variantId: variant.id,
                          sku: variant.sku,
                          productName: prod.name,
                          variantLabel: variant.label,
                          type: 'in',
                          qty: Number(item.qty),
                          resultingStock: variant.stock,
                          batchNumber: variant.batchNumber,
                          expiryDate: variant.expiryDate,
                          note: `استرجاع بسبب إلغاء الطلب ${order.orderNumber}`,
                          date: today
          });
        }
      }

      for (const prod of productCache.values()) {
        await putRecord('products', prod);
      }

      if (order.paymentType === 'credit' && order.customerId && order.customerId !== 'guest') {
        const customer = await getById('customers', order.customerId);
        if (customer) {
          customer.balance = Math.max(0, Number(customer.balance || 0) - Number(order.total || 0));
          await putRecord('customers', customer);
        }
      }
    }

    await enqueueSyncOperation({
      action: 'update_order_status',
      entityType: 'order',
      entityId: order.id,
      payload: {
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: newStatus,
        paymentRetryReason: order.paymentRetryReason || '',
        restoredItems
      }
    });

    return order;
  },

  // --- Finance ---
  async getFinanceEntries() {
    const list = await getAll('financeEntries');
    return list.reverse();
  },

  async addFinanceEntry({ type, category, amount, customerId = '', note = '', actorRole = 'accountant' }) {
    assertStaffOnline(actorRole);
    const numAmount = Number(amount);
    const today = new Date().toISOString().slice(0, 10);

    if (type === 'payment' && customerId) {
      const customer = await getById('customers', customerId);
      if (customer) {
        customer.balance = Math.max(0, Number(customer.balance || 0) - numAmount);
        await putRecord('customers', customer);
      }
    }

    const entry = {
      id: uid('fin'),
      type,
      category,
      amount: numAmount,
      relatedOrderId: '',
      customerId,
      note,
      date: today
    };
    const saved = await putRecord('financeEntries', entry);
    await enqueueSyncOperation({
      action: 'add_finance_entry',
      entityType: 'financeEntry',
      entityId: saved.id,
      payload: saved
    });
    return saved;
  },

  async exportBackup() {
    return exportFullBackup();
  }
};
