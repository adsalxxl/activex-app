import { api } from './core/api.js';
import {
  getState,
  setState,
  escapeHtml,
  showToast,
  uid,
  compressImageFile,
  initNetworkIndicator,
  initPWAInstall,
  registerServiceWorker,
  isServerOnline
} from './core/store.js';
import {
  hasAdminAccess,
  canEditProducts,
  canViewCostPrice,
  canEditCostPrice,
  ROLE_LABELS
} from './modules/auth/auth.js';
import {
  CLASSIFICATION_PRESETS,
  generateHierarchicalVariants,
  parseBulkSwatchOptions
} from './core/variants.js';

let existingCategories = [];
let isEditing = false;
let draft = null;

const defaults = {
  costPrice: 0,
  wholesalePrice: 5.0,
  retailPrice: 7.5,
  stock: 15,
  minStock: 8,
  batchNumber: 'B26-NEW',
  expiryDate: '2028-06-01'
};

function createEmptyDraft() {
  return {
    id: null,
    baseSku: `AX-${Math.floor(100 + Math.random() * 900)}`,
    name: '',
    category: 'العناية بالشعر',
    emoji: '🧴',
    image: '',
    description: '',
    classification: 'simple',
    attributes: [],
    variants: [
      {
        id: uid('v'),
        sku: 'AX-NEW-01',
        label: 'العبوة الأساسية',
        attributes: {},
        image: '',
        colorHex: '',
        colorCode: '',
        costPrice: 0,
        wholesalePrice: defaults.wholesalePrice,
        retailPrice: defaults.retailPrice,
        stock: defaults.stock,
        minStock: defaults.minStock,
        batchNumber: defaults.batchNumber,
        expiryDate: defaults.expiryDate
      }
    ]
  };
}

function updateStaffBadge() {
  const { user } = getState();
  const badge = document.getElementById('editor-staff-badge');
  if (!badge || !user) return;
  badge.textContent = `${user.name} (${ROLE_LABELS[user.role] || user.role})`;
}

function syncBasicFieldsFromDOM() {
  const nameEl = document.getElementById('pe-name');
  if (!nameEl) return;

  draft.name = nameEl.value.trim();
  draft.baseSku = document.getElementById('pe-sku')?.value.trim() || 'AX';
  draft.category = document.getElementById('pe-cat')?.value.trim() || 'عام';
  draft.emoji = document.getElementById('pe-emoji')?.value.trim() || '🧴';
  draft.description = document.getElementById('pe-desc')?.value.trim() || '';

  const costDefEl = document.getElementById('pe-def-cost');
  if (costDefEl) defaults.costPrice = Number(costDefEl.value || 0);
  defaults.wholesalePrice = Number(document.getElementById('pe-def-whole')?.value || 0);
  defaults.retailPrice = Number(document.getElementById('pe-def-retail')?.value || 0);
  defaults.stock = Number(document.getElementById('pe-def-stock')?.value || 0);
  defaults.minStock = Number(document.getElementById('pe-def-min')?.value || 6);
  defaults.batchNumber = document.getElementById('pe-def-batch')?.value.trim() || 'B26-01';
  defaults.expiryDate = document.getElementById('pe-def-exp')?.value || '2028-06-01';
}

function buildOptionChipsHtml(options, attrIdx, parentVal = '', readOnly = false) {
  if (!options || options.length === 0) {
    return '<span class="text-xs text-muted">لم تتم إضافة خيارات بعد.</span>';
  }
  return options
  .map(
    (opt, optIdx) => `
    <span class="attr-option-chip">
    ${opt.colorHex ? `<span class="swatch-dot swatch-dot--sm" style="background:${escapeHtml(opt.colorHex)}"></span>` : ''}
    <span>${escapeHtml(opt.label)}</span>
    <button type="button"
    class="attr-option-chip__del"
    data-del-opt-attr="${attrIdx}"
    data-del-opt-parent="${escapeHtml(parentVal)}"
    data-del-opt-idx="${optIdx}"
    ${readOnly ? 'disabled' : ''}
    aria-label="حذف الخيار ${escapeHtml(opt.label)}">&times;</button>
    </span>`
  )
  .join('');
}

function buildAddOptionBarHtml(ax, attrIdx, parentVal = '', readOnly = false) {
  const safeId = `${attrIdx}-${parentVal ? parentVal.replace(/[^a-zA-Z0-9\u0600-\u06FF]/g, '_') : 'root'}`;
  const dis = readOnly ? 'disabled' : '';

  if (ax.displayType === 'swatch') {
    return `
    <div class="field mt-xs">
    <div class="flex-gap">
    <input type="color" id="opt-hex-${safeId}" class="color-input-mini" value="#6b4423" aria-label="اختيار اللون" ${dis}>
    <input type="text" id="opt-code-${safeId}" class="input input--compact" style="inline-size: 5.5rem;" placeholder="الكود (7.1)" ${dis}>
    <input type="text" id="opt-name-${safeId}" class="input input--compact" style="flex: 1; min-inline-size: 10rem;" placeholder="اسم اللون (مثال: أشقر رمادي)" ${dis}>
    <button type="button" class="btn btn--secondary btn--sm"
    data-add-swatch-opt="${attrIdx}"
    data-add-opt-parent="${escapeHtml(parentVal)}"
    data-safe-id="${safeId}" ${dis}>+ إضافة لون</button>
    </div>
    <details class="mt-xs">
    <summary class="text-xs font-bold" style="cursor:pointer; color: var(--color-primary);">+ لصق عدة درجات لونية دفعة واحدة</summary>
    <div class="field mt-xs">
    <textarea id="opt-bulk-${safeId}" rows="3" placeholder="سطر لكل درجة: الكود | الاسم | #اللون&#10;1.0 | أسود فاحم | #141416&#10;7.1 | أشقر رمادي | #8f816d" ${dis}></textarea>
    <div>
    <button type="button" class="btn btn--secondary btn--sm"
    data-add-bulk-swatch="${attrIdx}"
    data-add-opt-parent="${escapeHtml(parentVal)}"
    data-safe-id="${safeId}" ${dis}>إضافة الدرجات من النص</button>
    </div>
    </div>
    </details>
    </div>`;
  }

  return `
  <div class="flex-gap mt-xs">
  <input type="text" id="opt-text-${safeId}" class="input input--compact" style="flex: 1; min-inline-size: 13rem;"
  placeholder="أدخل خياراً أو عدة خيارات مفصولة بفاصلة (مثال: ضد القشرة، للشعر المجعد، للشعر الدهني)" ${dis}>
  <button type="button" class="btn btn--secondary btn--sm"
  data-add-pill-opt="${attrIdx}"
  data-add-opt-parent="${escapeHtml(parentVal)}"
  data-safe-id="${safeId}" ${dis}>+ إضافة خيار</button>
  </div>`;
}

function renderAttributesBuilderHtml(readOnly = false) {
  const dis = readOnly ? 'disabled' : '';
  const rootAttrs = draft.attributes
  .map((ax, idx) => ({ ax, idx }))
  .filter(({ ax }) => !ax.parentKey);

  if (draft.attributes.length === 0) {
    return `
    <div class="card--subtle field">
    <strong class="text-sm">منتج بسيط (صنف واحد فقط)</strong>
    <p class="text-xs text-muted">
    لم تقم بإضافة أي متغيرات — سيتم التعامل مع هذا المنتج كصنف واحد مباشر. يمكنك إضافة متغير أزرار (مثل الحجم أو النوع) أو متغير ألوان (مثل درجات الصبغة) في أي وقت من الأزرار أعلاه.
    </p>
    </div>`;
  }

  const orderedIndices = [];
  for (const r of rootAttrs) {
    orderedIndices.push(r.idx);
    draft.attributes.forEach((ax, idx) => {
      if (ax.parentKey === r.ax.key) orderedIndices.push(idx);
    });
  }
  draft.attributes.forEach((_, idx) => {
    if (!orderedIndices.includes(idx)) orderedIndices.push(idx);
  });

    return orderedIndices
    .map((idx) => {
      const ax = draft.attributes[idx];
      const isChild = Boolean(ax.parentKey);
      const parentAttr = isChild ? draft.attributes.find((a) => a.key === ax.parentKey) : null;

      let optionsEditorHtml = '';
      if (!isChild) {
        optionsEditorHtml = `
        <div class="field">
        <span class="text-xs font-bold">خيارات هذا المتغير (${(ax.values || []).length}):</span>
        <div class="attr-option-list">
        ${buildOptionChipsHtml(ax.values || [], idx, '', readOnly)}
        </div>
        ${buildAddOptionBarHtml(ax, idx, '', readOnly)}
        </div>`;
      } else {
        const parentValues = parentAttr?.values || [];
        if (parentValues.length === 0) {
          optionsEditorHtml = `
          <div class="card--subtle text-xs text-muted">
          أضف خيارات أولاً للمتغير الرئيسي "<strong>${escapeHtml(parentAttr?.label || '')}</strong>" لتتمكن من تحديد الخيارات الفرعية الخاصة بكل منها هنا.
          </div>`;
        } else {
          optionsEditorHtml = `
          <div class="field">
          <div class="flex-between">
          <span class="text-xs font-bold">
          حدد الخيارات الفرعية الخاصة بكل قيمة من "${escapeHtml(parentAttr.label)}" (يمكن التفاوت بينها بحرية):
          </span>
          <button type="button" class="btn btn--ghost btn--sm" data-copy-first-branch="${idx}" ${dis}>
          نسخ خيارات الفرع الأول لباقي الفروع
          </button>
          </div>
          ${parentValues
            .map((pOpt) => {
              const pLabel = pOpt.label;
              const branchOpts = ax.valuesByParent?.[pLabel] || [];
              return `
              <div class="parent-branch-box">
              <div class="flex-between">
              <div class="flex-gap">
              ${pOpt.colorHex ? `<span class="swatch-dot swatch-dot--sm" style="background:${escapeHtml(pOpt.colorHex)}"></span>` : ''}
              <strong class="text-sm">${escapeHtml(parentAttr.label)}: ${escapeHtml(pLabel)}</strong>
              </div>
              <span class="badge badge--muted">${branchOpts.length} خيارات فرعية</span>
              </div>
              <div class="attr-option-list">
              ${buildOptionChipsHtml(branchOpts, idx, pLabel, readOnly)}
              </div>
              ${buildAddOptionBarHtml(ax, idx, pLabel, readOnly)}
              </div>`;
            })
            .join('')}
            </div>`;
        }
      }

      return `
      <div class="attr-builder-card ${isChild ? 'attr-builder-card--child' : ''}">
      <div class="flex-between">
      <div class="flex-gap">
      <span class="badge ${isChild ? 'badge--cream' : ''}">
      ${isChild ? `↳ متغير فرعي تابع لـ: ${escapeHtml(parentAttr?.label || 'متغير رئيسي')}` : 'متغير رئيسي'}
      </span>
      <span class="badge badge--muted">
      ${ax.displayType === 'swatch' ? '🎨 نوع: ألوان' : '🔘 نوع: أزرار اختيار'}
      </span>
      </div>
      <div class="flex-gap">
      ${
        !isChild
        ? `<button type="button" class="btn btn--secondary btn--sm" data-add-child-for="${escapeHtml(ax.key)}" ${dis}>+ إضافة متغير فرعي تابع له</button>`
        : ''
      }
      <button type="button" class="btn btn--danger btn--sm" data-del-attr="${idx}" ${dis}>حذف المتغير</button>
      </div>
      </div>

      <div class="form-grid">
      <div class="field">
      <label class="text-xs">اسم المتغير (يظهر للزبون والإدارة) *</label>
      <input class="input input--compact" data-attr-label="${idx}" value="${escapeHtml(ax.label)}" placeholder="مثال: حجم العبوة، الدرجة اللونية، نوع الشعر" ${dis}>
      </div>
      <div class="field">
      <label class="text-xs">نوع العرض</label>
      <select class="input--compact" data-attr-type="${idx}" ${dis}>
      <option value="pills" ${ax.displayType === 'pills' ? 'selected' : ''}>أزرار اختيار (أحجام / أنواع / تراكيز)</option>
      <option value="swatch" ${ax.displayType === 'swatch' ? 'selected' : ''}>بطاقات ألوان (درجات صبغات / مكياج)</option>
      </select>
      </div>
      ${
        isChild
        ? `
        <div class="field">
        <label class="text-xs">يتبع للمتغير الرئيسي</label>
        <select class="input--compact" data-attr-parent="${idx}" ${dis}>
        ${rootAttrs
          .map(
            ({ ax: r }) =>
            `<option value="${escapeHtml(r.key)}" ${r.key === ax.parentKey ? 'selected' : ''}>${escapeHtml(r.label)}</option>`
          )
          .join('')}
          </select>
          </div>`
          : ''
      }
      </div>

      <div class="field">
      <label class="text-xs">وصف وتوضيح وظيفة المتغير (اختياري — يظهر للزبون أسفل عنوان المتغير)</label>
      <input class="input input--compact" data-attr-desc="${idx}" value="${escapeHtml(ax.description || '')}" placeholder="مثال: اختر حجم العبوة أولاً لعرض التركيبات المتوفرة لهذا الحجم" ${dis}>
      </div>

      ${optionsEditorHtml}
      </div>`;
    })
    .join('');
}

function renderEditor() {
  const root = document.getElementById('editor-root');
  const bcTitle = document.getElementById('editor-breadcrumb-title');
  if (!root) return;

  const { user } = getState();
  if (!canEditProducts(user)) {
    window.location.replace(hasAdminAccess(user) ? './admin.html' : './index.html');
    return;
  }

  const readOnly = !isServerOnline();
  const dis = readOnly ? 'disabled' : '';
  const showCost = canViewCostPrice(user) && canEditCostPrice(user);
  const hasSwatchAxis = draft.attributes.some((a) => a.displayType === 'swatch');
  const rootAttrs = draft.attributes.filter((a) => !a.parentKey);

  const pageHeading = isEditing ? `تعديل المنتج: ${draft.name || draft.baseSku}` : 'إنشاء منتج جديد';
  document.title = `${pageHeading} | activeX ERP`;
  if (bcTitle) bcTitle.textContent = pageHeading;

  root.innerHTML = `
  ${
    readOnly
    ? `
    <div class="staff-offline-banner" role="alert">
    <span>لا يوجد اتصال بالخادم حالياً — يمكنك استعراض بيانات المنتج فقط؛ تم تعطيل التعديل والحفظ حتى عودة الاتصال لتجنب تضارب البيانات.</span>
    </div>`
    : ''
  }

  <!-- Section 1: Optional Quick Templates -->
  <section class="card field">
  <div class="flex-between">
  <div>
  <h1 class="section-heading text-xl">${escapeHtml(pageHeading)}</h1>
  <p class="text-xs text-muted mt-xs">
  يمكنك بناء المتغيرات بحرية تامة، أو استخدام أحد القوالب الجاهزة أدناه كنقطة بداية سريعة ثم تعديلها كما تشاء.
  </p>
  </div>
  ${
    isEditing
    ? `<a href="./product.html?id=${encodeURIComponent(draft.id)}" target="_blank" class="btn btn--secondary btn--sm">معاينة صفحة المنتج ↗</a>`
    : ''
  }
  </div>

  <div class="card--subtle field mt-xs">
  <strong class="text-xs">قوالب سريعة لتسريع الإدخال (اختياري):</strong>
  <div class="builder-preset-bar">
  ${Object.values(CLASSIFICATION_PRESETS)
    .map(
      (pr) => `
      <button type="button" class="pill-btn" data-apply-preset="${pr.id}" aria-pressed="${draft.classification === pr.id}" ${dis}>
      ${pr.emoji} ${escapeHtml(pr.name)}
      </button>`
    )
    .join('')}
    </div>
    </div>
    </section>

    <!-- Section 2: General Product Details & General Image -->
    <section class="card field">
    <h2 class="section-heading text-lg">1. البيانات الأساسية والصورة العامة للمنتج</h2>

    <div class="img-upload-box">
    <div class="img-upload-preview">
    ${
      draft.image
      ? `<img src="${escapeHtml(draft.image)}" alt="الصورة العامة للمنتج">`
      : `<span aria-hidden="true">${escapeHtml(draft.emoji || '🧴')}</span>`
    }
    </div>
    <div class="field" style="flex: 1;">
    <strong class="text-sm">الصورة العامة للمنتج</strong>
    <span class="text-xs text-muted">تظهر في بطاقة المنتج الرئيسية وكصورة أساسية في صفحة التفاصيل (تُضغط تلقائياً).</span>
    <div class="flex-gap mt-xs">
    <label class="btn btn--primary btn--sm file-btn-label ${readOnly ? 'is-readonly-disabled' : ''}">
    ${draft.image ? 'تغيير الصورة العامة' : 'رفع صورة عامة للمنتج'}
    <input type="file" id="pe-general-img" accept="image/*" hidden ${dis}>
    </label>
    ${
      draft.image
      ? `<button type="button" id="pe-general-img-del" class="btn btn--danger btn--sm" ${dis}>حذف الصورة</button>`
      : ''
    }
    </div>
    </div>
    </div>

    <div class="form-grid">
    <div class="field">
    <label for="pe-name">اسم المنتج الرئيسي *</label>
    <input id="pe-name" class="input" required value="${escapeHtml(draft.name)}" placeholder="مثال: شامبو activeX الطبي المتخصص" ${dis}>
    </div>
    <div class="field">
    <label for="pe-sku">الرمز الأساسي (Base SKU) *</label>
    <input id="pe-sku" class="input" required value="${escapeHtml(draft.baseSku)}" placeholder="AX-SHP" ${dis}>
    </div>
    <div class="field">
    <label for="pe-cat">التصنيف الرئيسي *</label>
    <input id="pe-cat" class="input" list="pe-cat-list" required value="${escapeHtml(draft.category)}" placeholder="صبغات الشعر، الشامبو والبلسم..." ${dis}>
    <datalist id="pe-cat-list">
    ${existingCategories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('')}
    </datalist>
    </div>
    <div class="field">
    <label for="pe-emoji">الأيقونة البديلة</label>
    <input id="pe-emoji" class="input" value="${escapeHtml(draft.emoji)}" ${dis}>
    </div>
    </div>

    <div class="field">
    <label for="pe-desc">وصف المنتج التفصيلي (يظهر للزبائن في البطاقة وصفحة المنتج)</label>
    <textarea id="pe-desc" rows="3" placeholder="اكتب المزايا، المكونات، وطريقة الاستخدام..." ${dis}>${escapeHtml(draft.description)}</textarea>
    </div>
    </section>

    <!-- Section 3: Flexible & Hierarchical Attributes Builder -->
    <section class="card field">
    <div class="flex-between">
    <div>
    <h2 class="section-heading text-lg">2. المتغيرات الرئيسية والمتغيرات الفرعية</h2>
    <p class="text-xs text-muted mt-xs">
    أضف متغيراً رئيسياً (أزرار أو ألوان)، ويمكنك ربط متغير فرعي به لتخصيص خيارات مختلفة لكل قيمة (مثل: أحجام الشامبو ← أنواع مختلفة لكل حجم).
    </p>
    </div>
    <div class="flex-gap">
    <button type="button" id="pe-add-pill-attr" class="btn btn--secondary btn--sm" ${dis}>+ متغير أزرار (حجم / نوع)</button>
    <button type="button" id="pe-add-swatch-attr" class="btn btn--secondary btn--sm" ${dis}>+ متغير ألوان (درجات)</button>
    <button type="button" id="pe-add-child-attr" class="btn btn--gold-outline btn--sm" ${rootAttrs.length === 0 || readOnly ? 'disabled' : ''}>
    ↳ + متغير فرعي تابع
    </button>
    </div>
    </div>

    <div class="field mt-xs">
    ${renderAttributesBuilderHtml(readOnly)}
    </div>

    <div class="card--subtle flex-between mt-xs">
    <span class="text-xs text-muted">
    بعد إضافة أو تعديل المتغيرات، اضغط "توليد / تحديث الأصناف" لإنشاء التوليفات تلقائياً مع الحفاظ على الكميات والأسعار والصور المُدخلة مسبقاً.
    </span>
    <button type="button" id="pe-sync-variants" class="btn btn--primary btn--sm" ${dis}>
    ⚡ توليد / تحديث جدول الأصناف (${draft.variants.length})
    </button>
    </div>
    </section>

    <!-- Section 4: Variants Matrix -->
    <section class="card field">
    <div class="flex-between">
    <div>
    <h2 class="section-heading text-lg">3. الأصناف النهائية والأسعار والمخزون وصور كل صنف (${draft.variants.length})</h2>
    <p class="text-xs text-muted mt-xs">
    ${
      showCost
      ? 'يمكنك تعديل كل صنف فرعي على حدة (السعر، التكلفة، الكمية، الصلاحية، والصورة الخاصة به).'
      : 'يمكنك تعديل سعر الجملة والمفرق والكمية والصلاحية والصورة الخاصة لكل صنف. (خانة تكلفة الإنتاج تُدار حصراً من قسم المالية).'
    }
    </p>
    </div>
    <button type="button" id="pe-add-manual-var" class="btn btn--secondary btn--sm" ${dis}>+ إضافة صنف يدوي</button>
    </div>

    <div class="card--subtle field">
    <strong class="text-xs">قيم افتراضية وأداة التطبيق الجماعي على الأصناف:</strong>
    <div class="form-grid">
    ${
      showCost
      ? `
      <div class="field">
      <label class="text-xs" for="pe-def-cost">تكلفة الإنتاج الافتراضية</label>
      <input id="pe-def-cost" type="number" step="0.01" min="0" class="input input--compact" value="${defaults.costPrice}" ${dis}>
      </div>`
      : ''
    }
    <div class="field">
    <label class="text-xs" for="pe-def-whole">سعر الجملة الافتراضي</label>
    <input id="pe-def-whole" type="number" step="0.01" min="0" class="input input--compact" value="${defaults.wholesalePrice}" ${dis}>
    </div>
    <div class="field">
    <label class="text-xs" for="pe-def-retail">سعر المفرق الافتراضي</label>
    <input id="pe-def-retail" type="number" step="0.01" min="0" class="input input--compact" value="${defaults.retailPrice}" ${dis}>
    </div>
    <div class="field">
    <label class="text-xs" for="pe-def-stock">الكمية الافتراضية</label>
    <input id="pe-def-stock" type="number" min="0" class="input input--compact" value="${defaults.stock}" ${dis}>
    </div>
    <div class="field">
    <label class="text-xs" for="pe-def-min">الحد الأدنى للتنبيه</label>
    <input id="pe-def-min" type="number" min="0" class="input input--compact" value="${defaults.minStock}" ${dis}>
    </div>
    <div class="field">
    <label class="text-xs" for="pe-def-batch">التشغيلة الافتراضية</label>
    <input id="pe-def-batch" class="input input--compact" value="${escapeHtml(defaults.batchNumber)}" ${dis}>
    </div>
    <div class="field">
    <label class="text-xs" for="pe-def-exp">تاريخ الصلاحية</label>
    <input id="pe-def-exp" type="date" class="input input--compact" value="${escapeHtml(defaults.expiryDate)}" ${dis}>
    </div>
    </div>

    <div class="flex-between mt-xs">
    <input id="pe-bulk-match" class="input input--compact" style="max-inline-size: 20rem;" placeholder="فلتر بالاسم (مثال: 750مل) أو اتركه فارغاً لتطبيق على الكل" ${dis}>
    <button type="button" id="pe-apply-bulk" class="btn btn--secondary btn--sm" ${dis}>تطبيق الأسعار والصلاحية على الأصناف المطابقة</button>
    </div>
    </div>

    <div class="table-wrap">
    <table class="data-table">
    <thead>
    <tr>
    <th>صورة الصنف</th>
    ${hasSwatchAxis ? '<th>اللون</th><th>الكود</th>' : ''}
    <th>اسم الصنف الفرعي</th>
    <th>SKU</th>
    ${showCost ? '<th>تكلفة الإنتاج</th>' : ''}
    <th>سعر الجملة</th>
    <th>سعر المفرق</th>
    <th>الكمية</th>
    <th>الحد الأدنى</th>
    <th>التشغيلة</th>
    <th>الصلاحية</th>
    <th>حذف</th>
    </tr>
    </thead>
    <tbody>
    ${
      draft.variants.length === 0
      ? '<tr><td colspan="13" class="text-xs text-muted">لا توجد أصناف حالياً — اضغط "توليد / تحديث جدول الأصناف" أعلاه.</td></tr>'
      : draft.variants
      .map(
        (v, i) => `
        <tr>
        <td>
        <div class="variant-img-cell">
        ${v.image ? `<img class="img-thumb-mini" src="${escapeHtml(v.image)}" alt="">` : ''}
        <label class="btn btn--secondary btn--sm file-btn-label ${readOnly ? 'is-readonly-disabled' : ''}">
        ${v.image ? 'تغيير' : 'رفع'}
        <input type="file" accept="image/*" hidden data-v-img-upload="${i}" ${dis}>
        </label>
        ${
          v.image
          ? `<button type="button" class="btn btn--danger btn--sm" data-v-img-del="${i}" aria-label="حذف صورة الصنف" ${dis}>&times;</button>`
          : ''
        }
        </div>
        </td>
        ${
          hasSwatchAxis
          ? `
          <td><input type="color" class="color-input-mini" data-v-field="colorHex" data-v-idx="${i}" value="${escapeHtml(v.colorHex || '#6b4423')}" ${dis}></td>
          <td><input class="input input--compact" style="inline-size:4.2rem" data-v-field="colorCode" data-v-idx="${i}" value="${escapeHtml(v.colorCode || '')}" ${dis}></td>`
          : ''
        }
        <td><input class="input input--compact" style="min-inline-size:11rem" data-v-field="label" data-v-idx="${i}" value="${escapeHtml(v.label)}" ${dis}></td>
        <td><input class="input input--compact" style="inline-size:8rem" data-v-field="sku" data-v-idx="${i}" value="${escapeHtml(v.sku)}" ${dis}></td>
        ${
          showCost
          ? `<td><input type="number" step="0.01" min="0" class="input input--compact" style="inline-size:5.2rem" data-v-field="costPrice" data-v-idx="${i}" value="${v.costPrice}" ${dis}></td>`
          : ''
        }
        <td><input type="number" step="0.01" min="0" class="input input--compact" style="inline-size:5.2rem" data-v-field="wholesalePrice" data-v-idx="${i}" value="${v.wholesalePrice}" ${dis}></td>
        <td><input type="number" step="0.01" min="0" class="input input--compact" style="inline-size:5.2rem" data-v-field="retailPrice" data-v-idx="${i}" value="${v.retailPrice}" ${dis}></td>
        <td><input type="number" min="0" class="input input--compact" style="inline-size:4.8rem" data-v-field="stock" data-v-idx="${i}" value="${v.stock}" ${dis}></td>
        <td><input type="number" min="0" class="input input--compact" style="inline-size:4.2rem" data-v-field="minStock" data-v-idx="${i}" value="${v.minStock ?? 6}" ${dis}></td>
        <td><input class="input input--compact" style="inline-size:6.5rem" data-v-field="batchNumber" data-v-idx="${i}" value="${escapeHtml(v.batchNumber || '')}" ${dis}></td>
        <td><input type="date" class="input input--compact" data-v-field="expiryDate" data-v-idx="${i}" value="${escapeHtml(v.expiryDate || '')}" ${dis}></td>
        <td><button type="button" class="btn btn--danger btn--sm" data-del-variant="${i}" aria-label="حذف الصنف" ${dis}>&times;</button></td>
        </tr>`
      )
      .join('')
    }
    </tbody>
    </table>
    </div>
    </section>

    <!-- Sticky Action Footer -->
    <div class="editor-sticky-bar">
    <div class="flex-gap">
    <a href="./admin.html#inventory" class="btn btn--secondary btn--sm">إلغاء وعودة</a>
    ${
      isEditing
      ? `<button type="button" id="pe-delete-product" class="btn btn--danger btn--sm" ${dis}>حذف المنتج بالكامل</button>`
      : ''
    }
    </div>
    <div class="flex-gap">
    <span class="text-xs text-muted">عدد الأصناف الجاهزة للحفظ: <strong>${draft.variants.length}</strong></span>
    <button type="button" id="pe-save-product" class="btn btn--gold" ${dis}>
    ${isEditing ? 'حفظ التعديلات ✓' : 'حفظ ونشر المنتج ✓'}
    </button>
    </div>
    </div>
    `;

    if (!readOnly) {
      bindEditorEvents(root, showCost);
    }
}

function bindEditorEvents(root, showCost) {
  const { user } = getState();

  root.querySelectorAll('[data-apply-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBasicFieldsFromDOM();
      const preset = CLASSIFICATION_PRESETS[btn.dataset.applyPreset];
      if (!preset) return;
      draft.classification = preset.id;
      draft.emoji = preset.emoji;
      if (!isEditing) draft.category = preset.category;
      draft.attributes = structuredClone(preset.attributes);
      draft.variants = generateHierarchicalVariants({
        baseSku: draft.baseSku,
        attributes: draft.attributes,
        defaults: { ...defaults, costPrice: showCost ? defaults.costPrice : 0 },
          existingVariants: draft.variants
      });
      showToast(`تم تطبيق "${preset.name}" — يمكنك تعديل المتغيرات بحرية`, 'success');
      renderEditor();
    });
  });

  root.querySelector('#pe-general-img')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    syncBasicFieldsFromDOM();
    try {
      draft.image = await compressImageFile(file, { maxSize: 720, quality: 0.82 });
      showToast('تم تجهيز الصورة العامة للمنتج', 'success');
      renderEditor();
    } catch (err) {
      showToast(err.message || 'تعذّر معالجة الصورة', 'danger');
    }
  });

  root.querySelector('#pe-general-img-del')?.addEventListener('click', () => {
    syncBasicFieldsFromDOM();
    draft.image = '';
    renderEditor();
  });

  const addRootAttr = (displayType) => {
    syncBasicFieldsFromDOM();
    draft.classification = 'custom';
    draft.attributes.push({
      key: uid('attr'),
                          label: displayType === 'swatch' ? 'الدرجة اللونية' : 'الحجم / النوع',
                          description: '',
                          displayType,
                          parentKey: '',
                          values: [],
                          valuesByParent: {}
    });
    renderEditor();
  };

  root.querySelector('#pe-add-pill-attr')?.addEventListener('click', () => addRootAttr('pills'));
  root.querySelector('#pe-add-swatch-attr')?.addEventListener('click', () => addRootAttr('swatch'));

  const addChildAttr = (parentKey) => {
    syncBasicFieldsFromDOM();
    const targetParent = parentKey || draft.attributes.find((a) => !a.parentKey)?.key;
    if (!targetParent) {
      showToast('أضف متغيراً رئيسياً أولاً قبل إضافة متغير فرعي', 'danger');
      return;
    }
    draft.classification = 'custom';
    draft.attributes.push({
      key: uid('sub'),
                          label: 'نوع فرعي / تركيبة',
                          description: 'تتفاوت الخيارات حسب القيمة المختارة من المتغير الرئيسي',
                          displayType: 'pills',
                          parentKey: targetParent,
                          values: [],
                          valuesByParent: {}
    });
    renderEditor();
  };

  root.querySelector('#pe-add-child-attr')?.addEventListener('click', () => addChildAttr(''));
  root.querySelectorAll('[data-add-child-for]').forEach((btn) => {
    btn.addEventListener('click', () => addChildAttr(btn.dataset.addChildFor));
  });

  root.querySelectorAll('[data-attr-label]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const idx = Number(inp.dataset.attrLabel);
      if (draft.attributes[idx]) draft.attributes[idx].label = inp.value;
    });
  });

  root.querySelectorAll('[data-attr-desc]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const idx = Number(inp.dataset.attrDesc);
      if (draft.attributes[idx]) draft.attributes[idx].description = inp.value;
    });
  });

  root.querySelectorAll('[data-attr-type]').forEach((sel) => {
    sel.addEventListener('change', () => {
      syncBasicFieldsFromDOM();
      const idx = Number(sel.dataset.attrType);
      if (draft.attributes[idx]) {
        draft.attributes[idx].displayType = sel.value;
        renderEditor();
      }
    });
  });

  root.querySelectorAll('[data-attr-parent]').forEach((sel) => {
    sel.addEventListener('change', () => {
      syncBasicFieldsFromDOM();
      const idx = Number(sel.dataset.attrParent);
      if (draft.attributes[idx]) {
        draft.attributes[idx].parentKey = sel.value;
        renderEditor();
      }
    });
  });

  root.querySelectorAll('[data-del-attr]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBasicFieldsFromDOM();
      const idx = Number(btn.dataset.delAttr);
      const removed = draft.attributes[idx];
      if (!removed) return;
      draft.attributes.splice(idx, 1);
      draft.attributes.forEach((a) => {
        if (a.parentKey === removed.key) {
          a.parentKey = '';
          const merged = Object.values(a.valuesByParent || {}).flat();
          const seen = new Set();
          a.values = merged.filter((x) => {
            if (seen.has(x.label)) return false;
            seen.add(x.label);
            return true;
          });
          a.valuesByParent = {};
        }
      });
      renderEditor();
    });
  });

  root.querySelectorAll('[data-add-pill-opt]').forEach((btn) => {
    const triggerAdd = () => {
      syncBasicFieldsFromDOM();
      const attrIdx = Number(btn.dataset.addPillOpt);
      const parentVal = btn.dataset.addOptParent || '';
      const safeId = btn.dataset.safeId;
      const inp = document.getElementById(`opt-text-${safeId}`);
      const raw = inp?.value || '';
      const parts = raw
      .split(/[,،]/)
      .map((s) => s.trim())
      .filter(Boolean);
      if (parts.length === 0) return;

      const ax = draft.attributes[attrIdx];
      if (!ax) return;
      const targetList = parentVal
      ? (ax.valuesByParent[parentVal] = ax.valuesByParent[parentVal] || [])
      : (ax.values = ax.values || []);

      for (const label of parts) {
        if (!targetList.some((o) => o.label === label)) {
          targetList.push({ label, colorCode: '', colorHex: '' });
        }
      }
      renderEditor();
    };

    btn.addEventListener('click', triggerAdd);
    const inp = document.getElementById(`opt-text-${btn.dataset.safeId}`);
    inp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        triggerAdd();
      }
    });
  });

  root.querySelectorAll('[data-add-swatch-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBasicFieldsFromDOM();
      const attrIdx = Number(btn.dataset.addSwatchOpt);
      const parentVal = btn.dataset.addOptParent || '';
      const safeId = btn.dataset.safeId;
      const hex = document.getElementById(`opt-hex-${safeId}`)?.value || '#6b4423';
      const code = document.getElementById(`opt-code-${safeId}`)?.value.trim() || '';
      const name = document.getElementById(`opt-name-${safeId}`)?.value.trim() || '';
      const label = [code, name].filter(Boolean).join(' ');
      if (!label) {
        showToast('أدخل كود اللون أو اسمه أولاً', 'danger');
        return;
      }

      const ax = draft.attributes[attrIdx];
      if (!ax) return;
      const targetList = parentVal
      ? (ax.valuesByParent[parentVal] = ax.valuesByParent[parentVal] || [])
      : (ax.values = ax.values || []);

      if (!targetList.some((o) => o.label === label)) {
        targetList.push({ label, colorCode: code, colorHex: hex });
      }
      renderEditor();
    });
  });

  root.querySelectorAll('[data-add-bulk-swatch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBasicFieldsFromDOM();
      const attrIdx = Number(btn.dataset.addBulkSwatch);
      const parentVal = btn.dataset.addOptParent || '';
      const safeId = btn.dataset.safeId;
      const raw = document.getElementById(`opt-bulk-${safeId}`)?.value || '';
      const parsed = parseBulkSwatchOptions(raw);
      if (parsed.length === 0) {
        showToast('أدخل سطراً واحداً على الأقل بصيغة: الكود | الاسم | #اللون', 'danger');
        return;
      }

      const ax = draft.attributes[attrIdx];
      if (!ax) return;
      const targetList = parentVal
      ? (ax.valuesByParent[parentVal] = ax.valuesByParent[parentVal] || [])
      : (ax.values = ax.values || []);

      for (const opt of parsed) {
        if (!targetList.some((o) => o.label === opt.label)) {
          targetList.push(opt);
        }
      }
      showToast(`تمت إضافة ${parsed.length} درجة لونية`, 'success');
      renderEditor();
    });
  });

  root.querySelectorAll('[data-del-opt-attr]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBasicFieldsFromDOM();
      const attrIdx = Number(btn.dataset.delOptAttr);
      const parentVal = btn.dataset.delOptParent || '';
      const optIdx = Number(btn.dataset.delOptIdx);
      const ax = draft.attributes[attrIdx];
      if (!ax) return;

      if (parentVal) {
        ax.valuesByParent?.[parentVal]?.splice(optIdx, 1);
      } else {
        const removed = ax.values?.[optIdx];
        ax.values?.splice(optIdx, 1);
        if (removed) {
          draft.attributes.forEach((child) => {
            if (child.parentKey === ax.key && child.valuesByParent?.[removed.label]) {
              delete child.valuesByParent[removed.label];
            }
          });
        }
      }
      renderEditor();
    });
  });

  root.querySelectorAll('[data-copy-first-branch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBasicFieldsFromDOM();
      const attrIdx = Number(btn.dataset.copyFirstBranch);
      const ax = draft.attributes[attrIdx];
      const parentAttr = draft.attributes.find((a) => a.key === ax?.parentKey);
      if (!ax || !parentAttr || !parentAttr.values?.length) return;

      const firstKey = parentAttr.values[0].label;
      const sourceList = ax.valuesByParent?.[firstKey] || [];
      if (sourceList.length === 0) {
        showToast('أضف خيارات للفرع الأول أولاً ثم اضغط نسخ', 'danger');
        return;
      }

      parentAttr.values.forEach((pOpt) => {
        ax.valuesByParent[pOpt.label] = structuredClone(sourceList);
      });
      showToast('تم نسخ الخيارات الفرعية لجميع فروع المتغير الرئيسي', 'success');
      renderEditor();
    });
  });

  root.querySelector('#pe-sync-variants')?.addEventListener('click', () => {
    syncBasicFieldsFromDOM();
    const generated = generateHierarchicalVariants({
      baseSku: draft.baseSku,
      attributes: draft.attributes,
      defaults: { ...defaults, costPrice: showCost ? defaults.costPrice : 0 },
        existingVariants: draft.variants
    });

    if (generated.length === 0) {
      showToast('أضف خيارات للمتغيرات أولاً لتوليد الأصناف الفرعية', 'danger');
      return;
    }

    draft.variants = generated;
    showToast(`تم توليد وتحديث ${generated.length} صنفاً بنجاح مع الحفاظ على البيانات السابقة`, 'success');
    renderEditor();
  });

  root.querySelector('#pe-add-manual-var')?.addEventListener('click', () => {
    syncBasicFieldsFromDOM();
    const seq = String(draft.variants.length + 1).padStart(2, '0');
    const firstRoot = draft.attributes.find((a) => !a.parentKey);
    const label = firstRoot?.displayType === 'swatch' ? `${seq} درجة جديدة` : `صنف ${seq}`;
    draft.variants.push({
      id: uid('v'),
                        sku: `${draft.baseSku}-${seq}`,
                        label,
                        attributes: firstRoot ? { [firstRoot.key]: label } : {},
                        image: '',
                        colorHex: firstRoot?.displayType === 'swatch' ? '#8b5e3c' : '',
                        colorCode: firstRoot?.displayType === 'swatch' ? seq : '',
                        costPrice: showCost ? defaults.costPrice : 0,
                        wholesalePrice: defaults.wholesalePrice,
                        retailPrice: defaults.retailPrice,
                        stock: defaults.stock,
                        minStock: defaults.minStock,
                        batchNumber: defaults.batchNumber,
                        expiryDate: defaults.expiryDate
    });
    renderEditor();
  });

  root.querySelector('#pe-apply-bulk')?.addEventListener('click', () => {
    syncBasicFieldsFromDOM();
    const filterTxt = (document.getElementById('pe-bulk-match')?.value || '').trim().toLowerCase();
    let count = 0;
    draft.variants.forEach((v) => {
      if (!filterTxt || v.label.toLowerCase().includes(filterTxt) || v.sku.toLowerCase().includes(filterTxt)) {
        if (showCost) v.costPrice = defaults.costPrice;
        v.wholesalePrice = defaults.wholesalePrice;
        v.retailPrice = defaults.retailPrice;
        v.minStock = defaults.minStock;
        v.batchNumber = defaults.batchNumber;
        v.expiryDate = defaults.expiryDate;
        count++;
      }
    });
    showToast(`تم تطبيق القيم الافتراضية على ${count} صنف`, 'success');
    renderEditor();
  });

  root.querySelectorAll('[data-v-img-upload]').forEach((inp) => {
    inp.addEventListener('change', async () => {
      const file = inp.files?.[0];
      if (!file) return;
      syncBasicFieldsFromDOM();
      const idx = Number(inp.dataset.vImgUpload);
      if (!draft.variants[idx]) return;
      try {
        draft.variants[idx].image = await compressImageFile(file, { maxSize: 600, quality: 0.8 });
        showToast(`تم تجهيز صورة الصنف "${draft.variants[idx].label}"`, 'success');
        renderEditor();
      } catch (err) {
        showToast(err.message || 'تعذّر رفع الصورة', 'danger');
      }
    });
  });

  root.querySelectorAll('[data-v-img-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBasicFieldsFromDOM();
      const idx = Number(btn.dataset.vImgDel);
      if (draft.variants[idx]) {
        draft.variants[idx].image = '';
        renderEditor();
      }
    });
  });

  root.querySelectorAll('[data-v-field]').forEach((inp) => {
    const handler = () => {
      const i = Number(inp.dataset.vIdx);
      const field = inp.dataset.vField;
      const v = draft.variants[i];
      if (!v) return;
      if (field === 'costPrice' && !showCost) return;

      if (['costPrice', 'wholesalePrice', 'retailPrice', 'stock', 'minStock'].includes(field)) {
        v[field] = Number(inp.value || 0);
      } else {
        v[field] = inp.value;
        if (field === 'label' && draft.attributes.length === 1 && !draft.attributes[0].parentKey) {
          v.attributes = { [draft.attributes[0].key]: inp.value.trim() };
        }
      }
    };
    inp.addEventListener('input', handler);
    inp.addEventListener('change', handler);
  });

  root.querySelectorAll('[data-del-variant]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBasicFieldsFromDOM();
      draft.variants.splice(Number(btn.dataset.delVariant), 1);
      renderEditor();
    });
  });

  root.querySelector('#pe-delete-product')?.addEventListener('click', async () => {
    if (!draft.id) return;
    const confirmed = window.confirm(`هل أنت متأكد من حذف المنتج "${draft.name}" بجميع أصنافه نهائياً؟`);
    if (!confirmed) return;
    try {
      await api.deleteProduct(draft.id, { actorRole: user?.role });
      showToast('تم حذف المنتج بنجاح', 'success');
      window.location.href = './admin.html#inventory';
    } catch (err) {
      showToast(err.message || 'تعذّر حذف المنتج', 'danger');
    }
  });

  root.querySelector('#pe-save-product')?.addEventListener('click', async () => {
    syncBasicFieldsFromDOM();

    if (!draft.name) {
      showToast('يرجى إدخال اسم المنتج الرئيسي', 'danger');
      document.getElementById('pe-name')?.focus();
      return;
    }

    if (draft.variants.length === 0) {
      draft.variants = generateHierarchicalVariants({
        baseSku: draft.baseSku,
        attributes: draft.attributes,
        defaults: { ...defaults, costPrice: showCost ? defaults.costPrice : 0 },
          existingVariants: []
      });
    }

    if (draft.variants.length === 0) {
      showToast('يرجى إضافة خيارات للمتغيرات أو صنف واحد على الأقل قبل الحفظ', 'danger');
      return;
    }

    if (draft.attributes.length === 0) {
      draft.classification = 'simple';
    }

    try {
      await api.saveProduct(draft, { actorRole: user?.role });
      showToast(`تم حفظ "${draft.name}" (${draft.variants.length} صنف) بنجاح`, 'success');
      setTimeout(() => {
        window.location.href = './admin.html#inventory';
      }, 450);
    } catch (err) {
      showToast(err.message || 'حدث خطأ أثناء حفظ المنتج', 'danger');
    }
  });
}

async function bootstrapProductEditor() {
  const { user } = getState();
  if (!user || user.role === 'customer') {
    window.location.replace('./index.html');
    return;
  }
  if (!canEditProducts(user)) {
    window.location.replace('./admin.html');
    return;
  }

  await api.init();

  const allUsers = await api.getUsers();
  const verifiedUser = allUsers.find(
    (u) => u.id === user.id && u.role === user.role && canEditProducts(u)
  );
  if (!verifiedUser) {
    if (!hasAdminAccess(user)) {
      setState({ user: null });
      window.location.replace('./index.html');
    } else {
      window.location.replace('./admin.html');
    }
    return;
  }

  document.documentElement.classList.remove('auth-checking');

  registerServiceWorker();
  initNetworkIndicator();
  initPWAInstall();

  const yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  updateStaffBadge();

  const allProds = await api.getProducts();
  existingCategories = [...new Set(allProds.map((p) => p.category).filter(Boolean))];

  const params = new URLSearchParams(window.location.search);
  const editId = params.get('id');

  if (editId) {
    const found = await api.getProductById(editId);
    if (found) {
      isEditing = true;
      draft = structuredClone(found);
      if (draft.variants[0]) {
        defaults.costPrice = draft.variants[0].costPrice || 0;
        defaults.wholesalePrice = draft.variants[0].wholesalePrice || 5;
        defaults.retailPrice = draft.variants[0].retailPrice || 7.5;
        defaults.expiryDate = draft.variants[0].expiryDate || '2028-06-01';
      }
    } else {
      draft = createEmptyDraft();
    }
  } else {
    draft = createEmptyDraft();
  }

  window.addEventListener('activex:connection-change', () => {
    syncBasicFieldsFromDOM();
    renderEditor();
  });

  renderEditor();
}

bootstrapProductEditor();
