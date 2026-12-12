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
  setupStorefrontAuth,
  isStaffUser,
  hasAdminAccess,
  canViewOrdersPage,
  canAccessCustomerProfile,
  canManageAllCustomers
} from './modules/auth/auth.js';

let customerIndex = [];
let activeCustomerId = '';
let searchQuery = '';
let draftLocation = undefined;
let leafletMap = null;
let leafletMarker = null;
let leafletWaitBound = false;

let lastAutoGpsAddress = '';
let geocodeReqSeq = 0;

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

function filterCustomerIndex(list, rawQuery) {
  const q = normalizeSearchText(rawQuery);
  if (!q) return list;

  return list.filter((c) => {
    return (
      normalizeSearchText(c.name).includes(q) ||
      normalizeSearchText(c.shopName).includes(q) ||
      normalizeSearchText(c.phone).includes(q) ||
      normalizeSearchText(c.shamCashAccount).includes(q) ||
      (c.usernames || []).some((u) => normalizeSearchText(u).includes(q)) ||
      (c.orderNumbers || []).some((o) => normalizeSearchText(o).includes(q))
    );
  });
}

function updateHeaderForUser() {
  const { user } = getState();
  const authBtn = document.getElementById('auth-btn');
  const navOrdersItem = document.getElementById('nav-orders-item');
  const navProfileLink = document.getElementById('nav-profile-link');
  const navAdminItem = document.getElementById('nav-admin-item');
  const bcLabel = document.getElementById('profile-breadcrumb-label');

  if (authBtn) {
    authBtn.textContent = user ? `خروج (${user.name})` : 'تسجيل الدخول';
  }
  if (navOrdersItem) navOrdersItem.hidden = !canViewOrdersPage(user);
  if (navAdminItem) navAdminItem.hidden = !hasAdminAccess(user);

  const isStaff = canManageAllCustomers(user);
  if (navProfileLink) {
    navProfileLink.textContent = isStaff ? 'ملفات الزبائن' : 'بياناتي وحسابي';
  }
  if (bcLabel) {
    bcLabel.textContent = isStaff
    ? 'إدارة ملفات الزبائن والمواقع الجغرافية'
    : 'بياناتي الشخصية والموقع الجغرافي';
  }
}

function formatArabicAddressFromNominatim(data) {
  const a = data?.address || {};
  const city = a.city || a.town || a.village || a.municipality || a.state_district || a.state || '';
  const district = a.suburb || a.city_district || a.neighbourhood || a.quarter || a.hamlet || '';
  const street = a.road || a.pedestrian || a.residential || a.footway || '';
  const landmark = a.amenity || a.shop || a.building || a.office || a.house_number || '';

  const parts = [];
  for (const part of [city, district, street, landmark]) {
    const clean = String(part || '').trim();
    if (clean && !parts.includes(clean)) {
      parts.push(clean);
    }
  }

  if (parts.length > 0) {
    return parts.join(' — ');
  }

  const fallback = String(data?.display_name || '').trim();
  if (!fallback) return '';
  return fallback
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .slice(0, 4)
  .join(' — ');
}

function setAddressGpsStatus(html) {
  const el = document.getElementById('cp-address-gps-status');
  if (el) el.innerHTML = html;
}

async function resolveAddressFromCoords(lat, lng, { forceApply = false } = {}) {
  const addrInput = document.getElementById('cp-address');
  if (!addrInput || addrInput.disabled || !Number.isFinite(lat) || !Number.isFinite(lng)) return;

  const seq = ++geocodeReqSeq;

  if (!navigator.onLine) {
    setAddressGpsStatus(
      `<span>تم تثبيت إحداثيات GPS — يمكنك كتابة أو إضافة تفاصيل العنوان يدوياً، أو تحديثه تلقائياً عند توفر الإنترنت.</span>`
    );
    return;
  }

  setAddressGpsStatus(`<span>جاري استخراج العنوان تلقائياً من إحداثيات GPS...</span>`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&accept-language=ar&addressdetails=1`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    clearTimeout(timer);

    if (seq !== geocodeReqSeq) return;
    if (!res.ok) throw new Error('Reverse geocode failed');

    const data = await res.json();
    const resolved = formatArabicAddressFromNominatim(data);

    if (!resolved) {
      setAddressGpsStatus(
        `<span>تعذّر تحديد اسم الشارع بدقة لهذه النقطة — يمكنك كتابة تفاصيل العنوان يدوياً في الحقل أعلاه.</span>`
      );
      return;
    }

    const currentVal = addrInput.value.trim();

    if (forceApply || !currentVal || currentVal === lastAutoGpsAddress) {
      addrInput.value = resolved;
      lastAutoGpsAddress = resolved;
      setAddressGpsStatus(
        `<span>✓ تمت تعبئة العنوان تلقائياً من GPS — يمكنك إضافة رقم البناء أو الطابق أو أي تفاصيل أخرى مباشرة.</span>`
      );
      return;
    }

    if (lastAutoGpsAddress && currentVal.startsWith(lastAutoGpsAddress)) {
      const userExtra = currentVal.slice(lastAutoGpsAddress.length).trim();
      const cleanExtra = userExtra.replace(/^[—\-،,:\s]+/, '').trim();
      addrInput.value = cleanExtra ? `${resolved} — ${cleanExtra}` : resolved;
      lastAutoGpsAddress = resolved;
      setAddressGpsStatus(
        `<span>✓ تم تحديث العنوان من GPS مع الحفاظ على تفاصيلك الإضافية.</span>`
      );
      return;
    }

    setAddressGpsStatus(`
    <span>عنوان GPS المقترح: <strong>${escapeHtml(resolved)}</strong></span>
    <span class="flex-gap">
    <button type="button" class="btn btn--secondary btn--sm" id="cp-apply-gps-addr">اعتماد هذا العنوان</button>
    <button type="button" class="btn btn--ghost btn--sm" id="cp-merge-gps-addr">دمج مع العنوان الحالي</button>
    </span>
    `);

    document.getElementById('cp-apply-gps-addr')?.addEventListener('click', () => {
      addrInput.value = resolved;
      lastAutoGpsAddress = resolved;
      setAddressGpsStatus(`<span>✓ تم اعتماد عنوان GPS — يمكنك التعديل أو الإضافة عليه بحرية.</span>`);
    });

    document.getElementById('cp-merge-gps-addr')?.addEventListener('click', () => {
      const existing = addrInput.value.trim();
      addrInput.value = existing ? `${resolved} — ${existing}` : resolved;
      lastAutoGpsAddress = resolved;
      setAddressGpsStatus(`<span>✓ تم دمج عنوان GPS مع تفاصيلك الحالية.</span>`);
    });
  } catch {
    clearTimeout(timer);
    if (seq !== geocodeReqSeq) return;
    setAddressGpsStatus(
      `<span>تم حفظ الإحداثيات — تعذّر جلب اسم الشارع حالياً، يمكنك كتابة العنوان يدوياً أو الضغط على "تعبئة العنوان من GPS" لاحقاً.</span>`
    );
  }
}

function destroyLeafletMap() {
  if (leafletMap) {
    try {
      leafletMap.remove();
    } catch {
      // ignore cleanup error
    }
    leafletMap = null;
    leafletMarker = null;
  }
}

function syncLocationInputsAndBar() {
  const readOnly = isStaffOfflineReadOnly();
  const latInp = document.getElementById('cp-lat');
  const lngInp = document.getElementById('cp-lng');
  const summaryEl = document.getElementById('cp-gps-summary');
  const gmapsLink = document.getElementById('cp-open-gmaps');
  const clearBtn = document.getElementById('cp-clear-gps');
  const fillAddrBtn = document.getElementById('cp-fill-addr-from-gps');

  if (draftLocation && Number.isFinite(draftLocation.lat) && Number.isFinite(draftLocation.lng)) {
    if (latInp) latInp.value = String(draftLocation.lat);
    if (lngInp) lngInp.value = String(draftLocation.lng);
    if (summaryEl) {
      const accTxt = draftLocation.accuracy ? ` (الدقة ±${draftLocation.accuracy}م)` : '';
      summaryEl.innerHTML = `<span class="badge badge--success">✓ تم تحديد الموقع</span> <span dir="ltr">${draftLocation.lat.toFixed(5)}, ${draftLocation.lng.toFixed(5)}</span>${accTxt}`;
    }
    if (gmapsLink) {
      gmapsLink.href = `https://www.google.com/maps?q=${draftLocation.lat},${draftLocation.lng}`;
      gmapsLink.hidden = false;
    }
    if (clearBtn) {
      clearBtn.hidden = false;
      clearBtn.disabled = readOnly;
    }
    if (fillAddrBtn) {
      fillAddrBtn.hidden = false;
      fillAddrBtn.disabled = readOnly;
    }
  } else {
    if (latInp) latInp.value = '';
    if (lngInp) lngInp.value = '';
    if (summaryEl) {
      summaryEl.innerHTML = `<span class="badge badge--muted">لم يتم تحديد موقع GPS بعد</span> <span>${readOnly ? 'الموقع غير محدد لهذا الزبون.' : 'اضغط زر GPS أعلاه أو انقر على الخريطة لتثبيت موقع المحل وتعبئة العنوان تلقائياً.'}</span>`;
    }
    if (gmapsLink) gmapsLink.hidden = true;
    if (clearBtn) clearBtn.hidden = true;
    if (fillAddrBtn) fillAddrBtn.hidden = true;
  }
}

function bindLeafletDeferredLoad() {
  if (leafletWaitBound || typeof window.L !== 'undefined') return;
  leafletWaitBound = true;

  const scriptEl = document.querySelector('script[src*="leaflet"]');
  if (scriptEl) {
    scriptEl.addEventListener('load', () => {
      if (document.getElementById('customer-gps-map') && !leafletMap) {
        mountInteractiveMap();
      }
    });
  }

  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    if (typeof window.L !== 'undefined') {
      clearInterval(timer);
      if (document.getElementById('customer-gps-map') && !leafletMap) {
        mountInteractiveMap();
      }
    } else if (tries >= 20) {
      clearInterval(timer);
    }
  }, 300);
}

function mountInteractiveMap() {
  destroyLeafletMap();
  const stage = document.getElementById('customer-gps-map');
  if (!stage) return;

  const readOnly = isStaffOfflineReadOnly();
  const hasCoords = Boolean(
    draftLocation && Number.isFinite(draftLocation.lat) && Number.isFinite(draftLocation.lng)
  );
  const centerLat = hasCoords ? draftLocation.lat : 33.5138;
  const centerLng = hasCoords ? draftLocation.lng : 36.2765;
  const zoom = hasCoords ? 16 : 12;

  if (typeof window.L !== 'undefined' && navigator.onLine) {
    stage.innerHTML = '';
    leafletMap = window.L.map(stage, { scrollWheelZoom: true }).setView([centerLat, centerLng], zoom);

    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(leafletMap);

    const placeOrMovePin = (lat, lng, accuracy = null, { autoGeocode = false } = {}) => {
      draftLocation = {
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        accuracy,
        updatedAt: new Date().toISOString().slice(0, 10)
      };

      if (!leafletMarker) {
        leafletMarker = window.L.marker([draftLocation.lat, draftLocation.lng], {
          draggable: !readOnly
        }).addTo(leafletMap);

        if (!readOnly) {
          leafletMarker.on('dragend', () => {
            const pos = leafletMarker.getLatLng();
            draftLocation = {
              lat: Number(pos.lat.toFixed(6)),
                           lng: Number(pos.lng.toFixed(6)),
                           accuracy: null,
                           updatedAt: new Date().toISOString().slice(0, 10)
            };
            syncLocationInputsAndBar();
            resolveAddressFromCoords(draftLocation.lat, draftLocation.lng);
          });
        }
      } else {
        leafletMarker.setLatLng([draftLocation.lat, draftLocation.lng]);
      }

      leafletMarker.bindPopup('موقع المحل التجاري / التوصيل').openPopup();
      syncLocationInputsAndBar();
      if (autoGeocode && !readOnly) {
        resolveAddressFromCoords(draftLocation.lat, draftLocation.lng);
      }
    };

    if (hasCoords) {
      placeOrMovePin(draftLocation.lat, draftLocation.lng, draftLocation.accuracy, { autoGeocode: false });
    }

    if (!readOnly) {
      leafletMap.on('click', (e) => {
        placeOrMovePin(e.latlng.lat, e.latlng.lng, null, { autoGeocode: true });
        showToast('تم تثبيت الدبوس على الخريطة وجاري استخراج العنوان تلقائياً');
      });
    }

    setTimeout(() => leafletMap?.invalidateSize(), 200);
    return;
  }

  if (navigator.onLine) {
    bindLeafletDeferredLoad();
  }

  if (hasCoords && navigator.onLine) {
    const delta = 0.006;
    const bbox = `${centerLng - delta},${centerLat - delta},${centerLng + delta},${centerLat + delta}`;
    stage.innerHTML = `
    <iframe
    class="gps-map-iframe"
    title="خريطة موقع الزبون"
    loading="lazy"
    src="https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${encodeURIComponent(`${centerLat},${centerLng}`)}">
    </iframe>`;
  } else {
    stage.innerHTML = `
    <div class="gps-map-empty">
    <div class="field">
    <strong>${hasCoords ? 'تم حفظ إحداثيات GPS محلياً' : 'الخريطة جاهزة لتحديد موقعك'}</strong>
    <p class="text-xs">
    ${
      hasCoords
      ? `الإحداثيات المسجلة: ${draftLocation.lat}, ${draftLocation.lng} — ستظهر الخريطة التفاعلية فور توفر الإنترنت.`
      : 'اضغط "التقاط موقعي الحالي عبر GPS" لتحديد موقع المحل وتعبئة العنوان تلقائياً من هاتفك.'
    }
    </p>
    </div>
    </div>`;
  }
}

function updateMapViewToDraft() {
  if (!draftLocation) {
    mountInteractiveMap();
    return;
  }
  const readOnly = isStaffOfflineReadOnly();
  if (leafletMap) {
    leafletMap.setView([draftLocation.lat, draftLocation.lng], 16);
    if (!leafletMarker) {
      leafletMarker = window.L.marker([draftLocation.lat, draftLocation.lng], {
        draggable: !readOnly
      }).addTo(leafletMap);
      if (!readOnly) {
        leafletMarker.on('dragend', () => {
          const pos = leafletMarker.getLatLng();
          draftLocation = {
            lat: Number(pos.lat.toFixed(6)),
                         lng: Number(pos.lng.toFixed(6)),
                         accuracy: null,
                         updatedAt: new Date().toISOString().slice(0, 10)
          };
          syncLocationInputsAndBar();
          resolveAddressFromCoords(draftLocation.lat, draftLocation.lng);
        });
      }
    } else {
      leafletMarker.setLatLng([draftLocation.lat, draftLocation.lng]);
    }
    leafletMarker.bindPopup('موقع المحل التجاري / التوصيل').openPopup();
  } else {
    mountInteractiveMap();
  }
}

function renderStaffSidebarList(listEl) {
  if (!listEl) return;
  const filtered = filterCustomerIndex(customerIndex, searchQuery);

  if (filtered.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-muted" style="padding: 0.5rem;">لا يوجد زبون مطابق للبحث.</p>`;
    return;
  }

  listEl.innerHTML = filtered
  .map((c) => {
    const selected = c.id === activeCustomerId;
    return `
    <button type="button" class="smart-search-item" data-select-profile-cust="${escapeHtml(c.id)}" aria-selected="${selected}">
    <div style="min-inline-size: 0;">
    <div class="flex-gap">
    <strong class="text-sm">${escapeHtml(c.shopName || c.name)}</strong>
    <span class="badge ${c.tier === 'wholesale' ? 'badge--cream' : 'badge--muted'}">${c.tier === 'wholesale' ? 'جملة' : 'مفرق'}</span>
    </div>
    <div class="text-xs text-muted">
    ${escapeHtml(c.name)} · ${escapeHtml(c.phone || 'بدون هاتف')}
    </div>
    <div class="text-xs text-muted">
    ${c.location ? '📍 موقع GPS مسجل' : 'بدون موقع GPS'}
    ${c.shamCashAccount ? ' · 💳 شام كاش' : ''}
    </div>
    </div>
    </button>`;
  })
  .join('');

  listEl.querySelectorAll('[data-select-profile-cust]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeCustomerId = btn.dataset.selectProfileCust;
      const found = customerIndex.find((x) => x.id === activeCustomerId);
      draftLocation = found?.location ? { ...found.location } : null;
      lastAutoGpsAddress = '';
      renderProfilePage();
    });
  });
}

function openNewCustomerModal() {
  if (isStaffOfflineReadOnly()) {
    showToast('لا يمكن إضافة زبون جديد أثناء عدم الاتصال بالخادم.', 'danger');
    return;
  }

  const { user } = getState();
  let modal = document.getElementById('cp-new-customer-modal');
  if (!modal) {
    modal = document.createElement('dialog');
    modal.id = 'cp-new-customer-modal';
    modal.className = 'modal';
    modal.setAttribute('aria-labelledby', 'cp-nc-title');
    document.body.appendChild(modal);
  }

  modal.innerHTML = `
  <div class="modal__header">
  <h2 id="cp-nc-title" class="text-lg">إضافة ملف زبون جديد</h2>
  <button type="button" class="btn btn--ghost btn--sm" data-close-nc-modal aria-label="إغلاق">&times;</button>
  </div>
  <div class="modal__body">
  <form id="cp-nc-form" class="field" style="gap: var(--space-sm);">
  <div class="form-grid">
  <div class="field">
  <label for="cp-nc-name">اسم الزبون الكامل *</label>
  <input id="cp-nc-name" class="input" required placeholder="مثال: أحمد الحسن">
  </div>
  <div class="field">
  <label for="cp-nc-shop">اسم المحل التجاري / الصيدلية</label>
  <input id="cp-nc-shop" class="input" placeholder="مثال: صيدلية النور">
  </div>
  <div class="field">
  <label for="cp-nc-phone">رقم الهاتف *</label>
  <input id="cp-nc-phone" type="tel" class="input" required placeholder="09xxxxxxxx">
  </div>
  <div class="field">
  <label for="cp-nc-tier">الشريحة السعرية</label>
  <select id="cp-nc-tier">
  <option value="wholesale">جملة B2B</option>
  <option value="retail">مفرق</option>
  </select>
  </div>
  </div>

  <div class="field">
  <label for="cp-nc-sham">رقم حساب شام كاش (اختياري)</label>
  <input id="cp-nc-sham" class="input" dir="ltr" placeholder="مثال: SHAM-933112233">
  </div>

  <div class="field">
  <label for="cp-nc-addr">العنوان التفصيلي (اختياري)</label>
  <input id="cp-nc-addr" class="input" placeholder="المدينة / الحي / أقرب معلم">
  </div>

  <label class="flex-gap text-xs" style="cursor:pointer;">
  <input type="checkbox" id="cp-nc-has-login">
  <span>إنشاء حساب تسجيل دخول للزبون مباشرة</span>
  </label>

  <div id="cp-nc-login-fields" class="form-grid" hidden>
  <div class="field">
  <label for="cp-nc-user" class="text-xs">اسم المستخدم *</label>
  <input id="cp-nc-user" class="input" dir="ltr" placeholder="مثال: noor_pharma">
  </div>
  <div class="field">
  <label for="cp-nc-pass" class="text-xs">كلمة المرور (الافتراضية 1234)</label>
  <input id="cp-nc-pass" class="input" dir="ltr" value="1234" placeholder="1234">
  </div>
  </div>

  <div class="flex-between mt-sm">
  <button type="button" class="btn btn--secondary btn--sm" data-close-nc-modal>إلغاء</button>
  <button type="submit" class="btn btn--primary">إنشاء الملف والمتابعة لتحديد GPS ✓</button>
  </div>
  </form>
  </div>
  `;

  modal.querySelectorAll('[data-close-nc-modal]').forEach((btn) => {
    btn.addEventListener('click', () => modal.close());
  });

  const hasLoginCb = modal.querySelector('#cp-nc-has-login');
  const loginBox = modal.querySelector('#cp-nc-login-fields');
  const userInp = modal.querySelector('#cp-nc-user');
  hasLoginCb?.addEventListener('change', () => {
    const on = hasLoginCb.checked;
    if (loginBox) loginBox.hidden = !on;
    if (userInp) userInp.required = on;
  });

    modal.querySelector('#cp-nc-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const createLogin = Boolean(hasLoginCb?.checked);
        const { customer } = await api.createCustomerWithOptionalAccount({
          name: modal.querySelector('#cp-nc-name')?.value,
                                                                         shopName: modal.querySelector('#cp-nc-shop')?.value,
                                                                         phone: modal.querySelector('#cp-nc-phone')?.value,
                                                                         tier: modal.querySelector('#cp-nc-tier')?.value || 'wholesale',
                                                                         shamCashAccount: modal.querySelector('#cp-nc-sham')?.value,
                                                                         address: modal.querySelector('#cp-nc-addr')?.value,
                                                                         username: createLogin ? modal.querySelector('#cp-nc-user')?.value : '',
                                                                         password: createLogin ? modal.querySelector('#cp-nc-pass')?.value : '',
                                                                         actorRole: user?.role
        });
        modal.close();
        customerIndex = await api.getCustomersSearchIndex();
        activeCustomerId = customer.id;
        draftLocation = null;
        lastAutoGpsAddress = '';
        showToast(`تم إنشاء ملف الزبون "${customer.name}" — يمكنك تحديد موقعه على الخريطة الآن`, 'success');
        renderProfilePage();
      } catch (err) {
        showToast(err.message || 'تعذّر إنشاء ملف الزبون', 'danger');
      }
    });

    modal.showModal();
}

async function renderProfilePage() {
  const root = document.getElementById('profile-root');
  if (!root) return;

  const { user } = getState();

  if (!user) {
    destroyLeafletMap();
    root.innerHTML = `
    <div class="card field" style="max-inline-size: 36rem; margin-inline: auto;">
    <h1 class="text-xl">تسجيل الدخول مطلوب</h1>
    <p class="text-sm text-muted">
    سجّل دخولك كزبون لتعديل بياناتك الشخصية وموقعك الجغرافي وحساب شام كاش وكلمة المرور، أو كمندوب مبيعات لإدارة ملفات الزبائن.
    </p>
    <div>
    <button type="button" id="cp-login-prompt" class="btn btn--primary">تسجيل الدخول</button>
    </div>
    </div>`;
    root.querySelector('#cp-login-prompt')?.addEventListener('click', () => {
      document.getElementById('auth-modal')?.showModal();
    });
    return;
  }

  if (!canAccessCustomerProfile(user)) {
    window.location.replace(hasAdminAccess(user) ? './admin.html' : './index.html');
    return;
  }

  const isStaff = canManageAllCustomers(user);
  const readOnly = isStaffOfflineReadOnly();
  const dis = readOnly ? 'disabled' : '';

  if (!isStaff) {
    activeCustomerId = user.customerId || '';
  } else if (!activeCustomerId || !customerIndex.some((c) => c.id === activeCustomerId)) {
    activeCustomerId = customerIndex[0]?.id || '';
  }

  const targetCustomer = customerIndex.find((c) => c.id === activeCustomerId) || null;
  const linkedUser = targetCustomer ? await api.getUserByCustomerId(targetCustomer.id) : null;

  if (targetCustomer && draftLocation === undefined) {
    draftLocation = targetCustomer.location ? { ...targetCustomer.location } : null;
  }

  const sidebarHtml = isStaff
  ? `
  <aside class="profile-sidebar card">
  <div class="flex-between">
  <h2 class="text-lg">الزبائن (${customerIndex.length})</h2>
  <button type="button" id="cp-new-customer-btn" class="btn btn--primary btn--sm" ${dis}>+ زبون جديد</button>
  </div>
  <input type="search" id="cp-staff-search" class="input" value="${escapeHtml(searchQuery)}" placeholder="ابحث بالاسم، المحل، الهاتف، شام كاش، أو الفاتورة...">
  <div id="cp-staff-list" class="smart-search-results" style="max-block-size: 32rem;" role="listbox" aria-label="قائمة الزبائن"></div>
  </aside>`
  : '';

  const mainEditorHtml = !targetCustomer
  ? `
  <div class="card field">
  <h1 class="text-lg">لا يوجد ملف زبون محدد</h1>
  <p class="text-sm text-muted">اختر زبوناً من القائمة أو أضف زبوناً جديداً.</p>
  </div>`
  : `
  <div class="field" style="gap: var(--space-md);">
  ${
    readOnly
    ? `
    <div class="staff-offline-banner" role="alert">
    <span>لا يوجد اتصال بالخادم حالياً — يمكنك استعراض بيانات الزبون وموقعه فقط؛ تم تعطيل التعديل والحفظ حتى عودة الاتصال.</span>
    </div>`
    : ''
  }

  <section class="card--gold-highlight flex-between">
  <div>
  <div class="flex-gap">
  <h1 class="text-xl">${escapeHtml(targetCustomer.shopName || targetCustomer.name)}</h1>
  <span class="badge ${targetCustomer.tier === 'wholesale' ? 'badge--cream' : 'badge--muted'}">
  ${targetCustomer.tier === 'wholesale' ? 'حساب جملة B2B' : 'حساب مفرق'}
  </span>
  </div>
  <p class="text-xs text-muted mt-xs">
  اسم الزبون: <strong>${escapeHtml(targetCustomer.name)}</strong> ·
  ${linkedUser ? `اسم الدخول: <strong dir="ltr">${escapeHtml(linkedUser.username)}</strong> · ` : 'بدون حساب دخول بعد · '}
  عدد الفواتير: <strong>${targetCustomer.ordersCount || 0}</strong> ·
  الذمة الحالية: <strong>${formatMoney(targetCustomer.balance)}</strong>
  </p>
  </div>
  <a href="./orders.html" class="btn btn--secondary btn--sm">الطلبات والفواتير</a>
  </section>

  <form id="cp-profile-form" class="card field" style="gap: var(--space-md);">
  <h2 class="section-heading text-lg">1. البيانات الأساسية والمحل التجاري وحساب شام كاش</h2>

  <div class="form-grid">
  <div class="field">
  <label for="cp-name">اسم الزبون الكامل *</label>
  <input id="cp-name" class="input" required value="${escapeHtml(targetCustomer.name)}" placeholder="الاسم الكامل لصاحب الحساب" ${dis}>
  </div>
  <div class="field">
  <label for="cp-shop">اسم المحل التجاري / الصيدلية / المركز</label>
  <input id="cp-shop" class="input" value="${escapeHtml(targetCustomer.shopName || '')}" placeholder="مثال: صيدلية الشفاء المركزية" ${dis}>
  </div>
  <div class="field">
  <label for="cp-phone">رقم الهاتف / واتساب *</label>
  <input id="cp-phone" type="tel" class="input" required value="${escapeHtml(targetCustomer.phone || '')}" placeholder="09xxxxxxxx" ${dis}>
  </div>
  ${
    isStaff
    ? `
    <div class="field">
    <label for="cp-tier">الشريحة السعرية (للمبيعات فقط)</label>
    <select id="cp-tier" ${dis}>
    <option value="retail" ${targetCustomer.tier === 'retail' ? 'selected' : ''}>مفرق</option>
    <option value="wholesale" ${targetCustomer.tier === 'wholesale' ? 'selected' : ''}>جملة</option>
    </select>
    </div>`
    : ''
  }
  </div>

  <div class="shamcash-box">
  <div class="flex-between">
  <label for="cp-shamcash" class="text-sm font-bold">رقم حساب شام كاش (اختياري)</label>
  <span class="badge badge--cream">الحساب الافتراضي للدفع</span>
  </div>
  <input id="cp-shamcash" class="input" dir="ltr" value="${escapeHtml(targetCustomer.shamCashAccount || '')}" placeholder="مثال: SHAM-933112233 أو رقم المحفظة" ${dis}>
  <p class="text-xs text-muted">
  سيتم تعبئة هذا الرقم تلقائياً كحساب افتراضي عند اختيار الدفع عبر <strong>شام كاش</strong> أثناء الطلب، مع إمكانية تغييره مؤقتاً في مرحلة الدفع إذا تم التحويل من حساب آخر.
  </p>
  </div>

  <div class="field">
  <div class="flex-between">
  <label for="cp-address">العنوان التفصيلي (يُعبّأ تلقائياً عبر GPS ويمكنك تعديله أو إضافة تفاصيل عليه)</label>
  <button type="button" id="cp-fill-addr-from-gps" class="btn btn--secondary btn--sm" hidden ${dis}>تعبئة العنوان من GPS</button>
  </div>
  <input id="cp-address" class="input" value="${escapeHtml(targetCustomer.address || '')}" placeholder="مثال: دمشق — المزة، بناء رقم 12، الطابق الأرضي" ${dis}>
  <div id="cp-address-gps-status" class="gps-address-status" aria-live="polite">
  <span>عند التقاط موقعك أو تحديده على الخريطة، سيكتب النظام العنوان تلقائياً ويمكنك إضافة أي تفاصيل إضافية كرقم البناء أو أقرب معلم.</span>
  </div>
  </div>

  <div class="field" style="padding-block-start: var(--space-sm); border-block-start: 1px solid var(--color-border);">
  <div class="flex-between">
  <div>
  <h2 class="section-heading text-lg">2. الموقع الجغرافي (GPS) على الخريطة</h2>
  <p class="text-xs text-muted mt-xs">
  اضغط زر التقاط الموقع من الهاتف (GPS) لتحديد موقع المحل وكتابة العنوان تلقائياً، أو انقر مباشرة على الخريطة واسحب الدبوس لتعديله.
  </p>
  </div>
  <div class="flex-gap">
  <button type="button" id="cp-detect-gps" class="btn btn--gold btn--sm" ${dis}>📍 التقاط موقعي الحالي (GPS)</button>
  <a id="cp-open-gmaps" href="#" target="_blank" rel="noopener" class="btn btn--secondary btn--sm" hidden>فتح في خرائط Google ↗</a>
  <button type="button" id="cp-clear-gps" class="btn btn--danger btn--sm" hidden ${dis}>مسح الموقع</button>
  </div>
  </div>

  <div id="cp-gps-summary" class="gps-coords-bar"></div>

  <div id="customer-gps-map" class="gps-map-stage" role="region" aria-label="خريطة تحديد الموقع الجغرافي"></div>

  <div class="form-grid">
  <div class="field">
  <label for="cp-lat" class="text-xs">خط العرض (Latitude)</label>
  <input id="cp-lat" type="number" step="0.000001" class="input input--compact" dir="ltr" placeholder="33.513800" ${dis}>
  </div>
  <div class="field">
  <label for="cp-lng" class="text-xs">خط الطول (Longitude)</label>
  <input id="cp-lng" type="number" step="0.000001" class="input input--compact" dir="ltr" placeholder="36.276500" ${dis}>
  </div>
  </div>
  </div>

  <div class="flex-between">
  <span class="text-xs text-muted">${readOnly ? 'الحفظ معطّل لحين عودة الاتصال بالخادم.' : 'تُحفظ التعديلات مباشرة وتتم مزامنتها تلقائياً مع الخادم.'}</span>
  <button type="submit" class="btn btn--primary" ${dis}>حفظ بيانات الزبون والموقع ✓</button>
  </div>
  </form>

  <section class="card field">
  <h2 class="section-heading text-lg">3. الأمان وكلمة المرور</h2>
  ${
    !isStaff
    ? `
    <p class="text-xs text-muted">يمكنك تغيير كلمة المرور الخاصة بحسابك (<strong dir="ltr">${escapeHtml(user.username)}</strong>) في أي وقت.</p>
    <form id="cp-change-pass-form" class="form-grid mt-xs">
    <div class="field">
    <label for="cp-old-pass">كلمة المرور الحالية *</label>
    <input id="cp-old-pass" type="password" class="input" required autocomplete="current-password" placeholder="أدخل كلمة المرور الحالية">
    </div>
    <div class="field">
    <label for="cp-new-pass">كلمة المرور الجديدة *</label>
    <input id="cp-new-pass" type="password" class="input" required minlength="4" autocomplete="new-password" placeholder="4 أحرف/أرقام على الأقل">
    </div>
    <div class="field">
    <label for="cp-confirm-pass">تأكيد كلمة المرور الجديدة *</label>
    <input id="cp-confirm-pass" type="password" class="input" required minlength="4" autocomplete="new-password" placeholder="أعد كتابة كلمة المرور">
    </div>
    <div class="field" style="align-self: end;">
    <button type="submit" class="btn btn--primary">تحديث كلمة المرور</button>
    </div>
    </form>

    <details class="card--subtle mt-sm">
    <summary class="text-sm font-bold" style="cursor: pointer;">نسيت كلمة المرور الحالية؟ إعادة تعيين عبر رقم الهاتف المسجل</summary>
    <form id="cp-self-reset-form" class="form-grid mt-sm">
    <div class="field">
    <label for="cp-sr-phone" class="text-xs">رقم الهاتف المسجل في ملفك *</label>
    <input id="cp-sr-phone" type="tel" class="input" required placeholder="أدخل رقم هاتفك للتحقق">
    </div>
    <div class="field">
    <label for="cp-sr-new-pass" class="text-xs">كلمة المرور الجديدة *</label>
    <input id="cp-sr-new-pass" type="password" class="input" required minlength="4" autocomplete="new-password" placeholder="4 أحرف/أرقام على الأقل">
    </div>
    <div class="field">
    <label for="cp-sr-confirm-pass" class="text-xs">تأكيد كلمة المرور الجديدة *</label>
    <input id="cp-sr-confirm-pass" type="password" class="input" required minlength="4" autocomplete="new-password" placeholder="أعد كتابة كلمة المرور">
    </div>
    <div class="field" style="align-self: end;">
    <button type="submit" class="btn btn--secondary">إعادة تعيين كلمة المرور</button>
    </div>
    </form>
    </details>`
    : `
    <p class="text-xs text-muted">
    ${
      linkedUser
      ? `حساب الدخول المرتبط بهذا الزبون: <strong dir="ltr">${escapeHtml(linkedUser.username)}</strong>. يمكنك إعادة تعيين كلمة المرور مباشرة في حال نسيانها.`
      : 'لا يملك هذا الزبون حساب تسجيل دخول حتى الآن. يمكنك إنشاء حساب وتعيين كلمة مرور له من هنا.'
    }
    </p>
    <form id="cp-reset-pass-form" class="form-grid mt-xs">
    ${
      !linkedUser
      ? `
      <div class="field">
      <label for="cp-create-username">اسم المستخدم الجديد *</label>
      <input id="cp-create-username" class="input" required dir="ltr" placeholder="مثال: lareen_center" ${dis}>
      </div>`
      : ''
    }
    <div class="field">
    <label for="cp-reset-pass">كلمة المرور الجديدة *</label>
    <input id="cp-reset-pass" type="text" class="input" required minlength="4" value="1234" placeholder="أدخل كلمة المرور الجديدة" ${dis}>
    </div>
    <div class="field" style="align-self: end;">
    <button type="submit" class="btn btn--secondary" ${dis}>
    ${linkedUser ? 'إعادة تعيين كلمة المرور' : 'إنشاء حساب الدخول'}
    </button>
    </div>
    </form>`
  }
  </section>
  </div>
  `;

  root.innerHTML = `
  <div class="profile-layout ${isStaff ? 'profile-layout--with-sidebar' : ''}">
  ${sidebarHtml}
  <div style="min-inline-size: 0;">${mainEditorHtml}</div>
  </div>
  `;

  if (isStaff) {
    const listEl = document.getElementById('cp-staff-list');
    renderStaffSidebarList(listEl);

    document.getElementById('cp-staff-search')?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      renderStaffSidebarList(listEl);
    });

    if (!readOnly) {
      document.getElementById('cp-new-customer-btn')?.addEventListener('click', () => {
        openNewCustomerModal();
      });
    }
  }

  if (!targetCustomer) return;

  syncLocationInputsAndBar();
  mountInteractiveMap();

  if (readOnly) return;

  document.getElementById('cp-fill-addr-from-gps')?.addEventListener('click', () => {
    if (!draftLocation || !Number.isFinite(draftLocation.lat) || !Number.isFinite(draftLocation.lng)) {
      showToast('حدد موقع GPS أولاً ليتم استخراج العنوان منه', 'danger');
      return;
    }
    resolveAddressFromCoords(draftLocation.lat, draftLocation.lng, { forceApply: true });
  });

  document.getElementById('cp-detect-gps')?.addEventListener('click', () => {
    if (!('geolocation' in navigator)) {
      showToast('المتصفح أو الجهاز لا يدعم خدمة تحديد الموقع GPS', 'danger');
      return;
    }

    const btn = document.getElementById('cp-detect-gps');
    const prevText = btn?.textContent || '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'جاري التقاط إشارة GPS...';
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        draftLocation = {
          lat: Number(position.coords.latitude.toFixed(6)),
                                             lng: Number(position.coords.longitude.toFixed(6)),
                                             accuracy: Math.round(position.coords.accuracy || 0),
                                             updatedAt: new Date().toISOString().slice(0, 10)
        };
        syncLocationInputsAndBar();
        updateMapViewToDraft();
        resolveAddressFromCoords(draftLocation.lat, draftLocation.lng);

        if (btn) {
          btn.disabled = false;
          btn.textContent = prevText;
        }
        showToast(
          `تم التقاط موقعك عبر GPS بنجاح (الدقة ±${draftLocation.accuracy}م) وجاري تعبئة العنوان`,
                  'success'
        );
      },
      (err) => {
        if (btn) {
          btn.disabled = false;
          btn.textContent = prevText;
        }
        let msg = 'تعذّر التقاط موقع GPS.';
        if (err.code === 1) {
          msg = 'تم رفض إذن الوصول للموقع — يرجى تفعيل صلاحية الموقع (GPS) من إعدادات المتصفح.';
        } else if (err.code === 2) {
          msg = 'إشارة الـ GPS غير متاحة حالياً — تأكد من تفعيل الموقع في الهاتف أو حدد الموقع بالنقر على الخريطة.';
        } else if (err.code === 3) {
          msg = 'انتهت مهلة التقاط الموقع — حاول مرة أخرى أو انقر مباشرة على الخريطة.';
        }
        showToast(msg, 'danger');
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0
      }
    );
  });

  const handleManualCoords = () => {
    const latStr = document.getElementById('cp-lat')?.value;
    const lngStr = document.getElementById('cp-lng')?.value;
    const lat = Number(latStr);
    const lng = Number(lngStr);
    if (
      latStr !== '' &&
      lngStr !== '' &&
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180
    ) {
      draftLocation = {
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        accuracy: null,
        updatedAt: new Date().toISOString().slice(0, 10)
      };
      syncLocationInputsAndBar();
      updateMapViewToDraft();
      resolveAddressFromCoords(draftLocation.lat, draftLocation.lng);
    }
  };
  document.getElementById('cp-lat')?.addEventListener('change', handleManualCoords);
  document.getElementById('cp-lng')?.addEventListener('change', handleManualCoords);

  document.getElementById('cp-clear-gps')?.addEventListener('click', () => {
    draftLocation = null;
    syncLocationInputsAndBar();
    mountInteractiveMap();
    setAddressGpsStatus(`<span>تم مسح إحداثيات GPS — يمكنك الإبقاء على العنوان المكتوب أو تعديله يدوياً.</span>`);
    showToast('تم مسح إحداثيات الموقع — اضغط حفظ لتأكيد التعديل');
  });

  document.getElementById('cp-profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const updated = await api.updateCustomerProfile(
        targetCustomer.id,
        {
          name: document.getElementById('cp-name')?.value,
                                                      shopName: document.getElementById('cp-shop')?.value,
                                                      phone: document.getElementById('cp-phone')?.value,
                                                      shamCashAccount: document.getElementById('cp-shamcash')?.value,
                                                      address: document.getElementById('cp-address')?.value,
                                                      tier: isStaff ? document.getElementById('cp-tier')?.value : undefined,
                                                      location: draftLocation
        },
        { actorUser: user }
      );

      if (!isStaff && user.customerId === updated.id) {
        const tierLabel = updated.tier === 'wholesale' ? 'جملة' : 'مفرق';
        setState({
          user: {
            ...user,
            name: `${updated.shopName || updated.name} (${tierLabel})`,
                 tier: updated.tier
          }
        });
        updateHeaderForUser();
      }

      customerIndex = await api.getCustomersSearchIndex();
      draftLocation = updated.location ? { ...updated.location } : null;
      lastAutoGpsAddress = '';
      showToast('تم حفظ بيانات الزبون والموقع الجغرافي بنجاح', 'success');
      renderProfilePage();
    } catch (err) {
      showToast(err.message || 'تعذّر حفظ البيانات', 'danger');
    }
  });

  document.getElementById('cp-change-pass-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const oldPass = document.getElementById('cp-old-pass')?.value || '';
    const newPass = document.getElementById('cp-new-pass')?.value || '';
    const confirmPass = document.getElementById('cp-confirm-pass')?.value || '';

    if (newPass !== confirmPass) {
      showToast('كلمة المرور الجديدة وتأكيدها غير متطابقتين', 'danger');
      return;
    }
    try {
      await api.changeUserPassword({
        userId: user.id,
        currentPassword: oldPass,
        newPassword: newPass
      });
      e.target.reset();
      showToast('تم تغيير كلمة المرور بنجاح', 'success');
    } catch (err) {
      showToast(err.message || 'تعذّر تغيير كلمة المرور', 'danger');
    }
  });

  document.getElementById('cp-self-reset-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = document.getElementById('cp-sr-phone')?.value || '';
    const newPass = document.getElementById('cp-sr-new-pass')?.value || '';
    const confirmPass = document.getElementById('cp-sr-confirm-pass')?.value || '';

    if (newPass !== confirmPass) {
      showToast('كلمة المرور الجديدة وتأكيدها غير متطابقتين', 'danger');
      return;
    }
    try {
      await api.selfResetCustomerPassword({
        userId: user.id,
        phone,
        newPassword: newPass
      });
      e.target.reset();
      showToast('تمت إعادة تعيين كلمة المرور بنجاح', 'success');
    } catch (err) {
      showToast(err.message || 'تعذّر إعادة تعيين كلمة المرور', 'danger');
    }
  });

  document.getElementById('cp-reset-pass-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const newPass = document.getElementById('cp-reset-pass')?.value || '';
    const usernameIfCreating = document.getElementById('cp-create-username')?.value || '';
    try {
      const res = await api.resetCustomerPassword({
        customerId: targetCustomer.id,
        newPassword: newPass,
        usernameIfCreating,
        actorRole: user.role
      });
      customerIndex = await api.getCustomersSearchIndex();
      showToast(
        res.created
        ? `تم إنشاء حساب الدخول "${res.user.username}" بنجاح`
        : `تمت إعادة تعيين كلمة المرور للحساب "${res.user.username}" بنجاح`,
        'success'
      );
      renderProfilePage();
    } catch (err) {
      showToast(err.message || 'تعذّر تحديث كلمة المرور', 'danger');
    }
  });
}

async function bootstrapCustomerProfile() {
  registerServiceWorker();
  initNetworkIndicator();
  initPWAInstall();

  const yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  await api.init();
  customerIndex = await api.getCustomersSearchIndex();

  const params = new URLSearchParams(window.location.search);
  const requestedId = params.get('id');
  if (requestedId && customerIndex.some((c) => c.id === requestedId)) {
    activeCustomerId = requestedId;
    const found = customerIndex.find((c) => c.id === requestedId);
    draftLocation = found?.location ? { ...found.location } : null;
  } else {
    draftLocation = undefined;
  }

  window.addEventListener('online', () => {
    if (document.getElementById('customer-gps-map') && !leafletMap) {
      mountInteractiveMap();
    }
  });

  window.addEventListener('activex:connection-change', () => {
    document.getElementById('cp-new-customer-modal')?.close();
    renderProfilePage();
  });

  await setupStorefrontAuth(async () => {
    customerIndex = await api.getCustomersSearchIndex();
    activeCustomerId = '';
    draftLocation = undefined;
    lastAutoGpsAddress = '';
    updateHeaderForUser();
    await renderProfilePage();
  });

  updateHeaderForUser();
  await renderProfilePage();
}

bootstrapCustomerProfile();
