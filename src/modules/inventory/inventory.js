import { api } from '../../core/api.js';
import {
  getState,
  formatMoney,
    escapeHtml,
    showToast,
    exportToCSV,
    compressImageFile,
    isServerOnline
} from '../../core/store.js';
import { canViewCostPrice } from '../auth/auth.js';
import { daysUntil, getProductSummary } from '../../core/variants.js';

let expandedProductIds = new Set();
let invSearchQuery = '';
let invFilterMode = 'all'; // 'all' | 'low' | 'expiry'

export async function renderInventoryModule(container, openModal, closeModal, onRefresh) {
  const { user } = getState();
  const readOnly = !isServerOnline();
  const dis = readOnly ? 'disabled' : '';
  const showCost = canViewCostPrice(user);

  const [products, movements] = await Promise.all([api.getProducts(), api.getStockMovements()]);

  const allVariants = products.flatMap((p) =>
  p.variants.map((v) => ({ product: p, variant: v }))
  );
  const totalPieces = allVariants.reduce((s, x) => s + Number(x.variant.stock || 0), 0);
  const lowVariants = allVariants.filter((x) => x.variant.stock <= x.variant.minStock);
  const nearExpiryVariants = allVariants.filter((x) => daysUntil(x.variant.expiryDate) <= 120);

  const q = invSearchQuery.trim().toLowerCase();
  const filteredProducts = products.filter((p) => {
    const sum = getProductSummary(p);
    if (invFilterMode === 'low' && sum.lowStockCount === 0) return false;
    if (invFilterMode === 'expiry' && sum.nearExpiryCount === 0) return false;
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.baseSku.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q) ||
      p.variants.some(
        (v) =>
        v.label.toLowerCase().includes(q) ||
        v.sku.toLowerCase().includes(q) ||
        (v.colorCode || '').toLowerCase().includes(q)
      )
    );
  });

  container.innerHTML = `
  ${
    readOnly
    ? `
    <div class="staff-offline-banner" role="alert">
    <span>لا يوجد اتصال بالخادم حالياً — وضع العرض فقط. تم تعطيل إضافة وتعديل المنتجات وحركات المخزون والصور حتى عودة الاتصال.</span>
    </div>`
    : ''
  }

  <div class="kpi-grid">
  <div class="card kpi-card">
  <span class="kpi-card__label">المنتجات الرئيسية / الأصناف الفرعية</span>
  <span class="kpi-card__value">${products.length} <span class="text-sm text-muted">(${allVariants.length} SKU)</span></span>
  </div>
  <div class="card kpi-card">
  <span class="kpi-card__label">إجمالي القطع بالمستودع</span>
  <span class="kpi-card__value">${totalPieces}</span>
  </div>
  <div class="card kpi-card">
  <span class="kpi-card__label">أصناف فرعية تحت الحد الأدنى</span>
  <span class="kpi-card__value" style="color: var(--color-warning)">${lowVariants.length}</span>
  </div>
  <div class="card kpi-card">
  <span class="kpi-card__label">قريبة انتهاء الصلاحية (&le; 4 أشهر)</span>
  <span class="kpi-card__value" style="color: var(--color-danger)">${nearExpiryVariants.length}</span>
  </div>
  </div>

  <section class="card">
  <div class="flex-between">
  <div>
  <h2>إدارة المنتجات والأصناف الفرعية (SKU Matrix)</h2>
  <p class="text-xs text-muted">
  ${
    showCost
    ? 'أضف وعدّل المنتجات والمتغيرات الفرعية عبر الصفحة المخصصة لإدارة المنتجات.'
    : 'أضف وعدّل المنتجات والكميات والصور عبر الصفحة المخصصة. (بيانات تكلفة الإنتاج خاصة بقسم المالية).'
  }
  </p>
  </div>
  <div class="flex-gap">
  <button type="button" id="inv-export-csv" class="btn btn--secondary btn--sm">تصدير الجرد CSV</button>
  <a href="./product-editor.html" class="btn btn--primary btn--sm ${readOnly ? 'is-readonly-disabled' : ''}" ${readOnly ? 'aria-disabled="true" tabindex="-1"' : ''}>+ إضافة منتج جديد</a>
  </div>
  </div>

  <div class="flex-between mt-sm">
  <input type="search" id="inv-search" class="input" style="max-inline-size: 22rem" value="${escapeHtml(invSearchQuery)}" placeholder="ابحث بالمنتج، الدرجة (7.1)، أو SKU...">
  <div class="flex-gap">
  <button type="button" class="pill-btn" data-inv-filter="all" aria-pressed="${invFilterMode === 'all'}">الكل (${products.length})</button>
  <button type="button" class="pill-btn" data-inv-filter="low" aria-pressed="${invFilterMode === 'low'}">فيها نواقص</button>
  <button type="button" class="pill-btn" data-inv-filter="expiry" aria-pressed="${invFilterMode === 'expiry'}">قريبة الصلاحية</button>
  </div>
  </div>

  <div class="table-wrap mt-md">
  <table class="data-table">
  <thead>
  <tr>
  <th scope="col">المنتج الرئيسي</th>
  <th scope="col">بنية المتغيرات</th>
  <th scope="col">الأصناف والصور</th>
  <th scope="col">إجمالي الرصيد</th>
  <th scope="col">التنبيهات</th>
  <th scope="col">إجراءات</th>
  </tr>
  </thead>
  <tbody>
  ${filteredProducts
    .map((p) => {
      const sum = getProductSummary(p);
      const isExpanded = expandedProductIds.has(p.id);
      const hasHierarchy = p.attributes.some((a) => Boolean(a.parentKey));
      const attrDesc =
      p.attributes.length > 0
      ? p.attributes.map((a) => a.label).join(hasHierarchy ? ' ← ' : ' × ')
      : 'منتج بسيط';

      const subTableRow = isExpanded
      ? `
      <tr class="variant-subrow">
      <td colspan="6">
      <div class="table-wrap">
      <table class="data-table">
      <thead>
      <tr>
      <th>الصنف الفرعي</th>
      <th>صورة الصنف</th>
      <th>SKU</th>
      <th>التشغيلة / الصلاحية</th>
      <th>${showCost ? 'تكلفة / جملة / مفرق' : 'سعر الجملة / المفرق'}</th>
      <th>الرصيد</th>
      <th>حركة مخزنية</th>
      </tr>
      </thead>
      <tbody>
      ${p.variants
        .map((v) => {
          const expWarn = daysUntil(v.expiryDate) <= 120;
          const stockBadge =
          v.stock <= 0
          ? '<span class="badge badge--danger">0 (نفد)</span>'
          : v.stock <= v.minStock
          ? `<span class="badge badge--warning">${v.stock} (منخفض)</span>`
          : `<span class="badge badge--success">${v.stock}</span>`;
          const priceCell = showCost
          ? `${formatMoney(v.costPrice)} / ${formatMoney(v.wholesalePrice)} / <strong>${formatMoney(v.retailPrice)}</strong>`
          : `${formatMoney(v.wholesalePrice)} / <strong>${formatMoney(v.retailPrice)}</strong>`;
          return `
          <tr>
          <td>
          <div class="flex-gap">
          ${v.colorHex ? `<span class="swatch-dot swatch-dot--sm" style="background:${escapeHtml(v.colorHex)}"></span>` : ''}
          <strong class="text-xs">${escapeHtml(v.label)}</strong>
          </div>
          </td>
          <td>
          <div class="variant-img-cell">
          ${
            v.image
            ? `<img class="img-thumb-mini" src="${escapeHtml(v.image)}" alt="${escapeHtml(v.label)}">`
            : '<span class="text-xs text-muted">بدون</span>'
          }
          <label class="btn btn--secondary btn--sm file-btn-label ${readOnly ? 'is-readonly-disabled' : ''}">
          ${v.image ? 'تغيير' : 'رفع صورة'}
          <input type="file" accept="image/*" hidden data-quick-var-img-prod="${escapeHtml(p.id)}" data-quick-var-img-id="${escapeHtml(v.id)}" ${dis}>
          </label>
          ${
            v.image
            ? `<button type="button" class="btn btn--danger btn--sm" data-quick-var-img-del-prod="${escapeHtml(p.id)}" data-quick-var-img-del-id="${escapeHtml(v.id)}" aria-label="حذف صورة الصنف" ${dis}>&times;</button>`
            : ''
          }
          </div>
          </td>
          <td class="text-xs text-muted">${escapeHtml(v.sku)}</td>
          <td class="text-xs">
          ${escapeHtml(v.batchNumber || '-')} ·
          ${expWarn ? `<span class="badge badge--danger">${escapeHtml(v.expiryDate)}</span>` : escapeHtml(v.expiryDate)}
          </td>
          <td class="text-xs">${priceCell}</td>
          <td>${stockBadge}</td>
          <td>
          <button type="button" class="btn btn--secondary btn--sm"
          data-stock-move-prod="${escapeHtml(p.id)}"
          data-stock-move-var="${escapeHtml(v.id)}" ${dis}>
          إدخال / إخراج
          </button>
          </td>
          </tr>`;
        })
        .join('')}
        </tbody>
        </table>
        </div>
        </td>
        </tr>`
        : '';

        return `
        <tr>
        <td>
        <div class="flex-gap">
        ${
          p.image
          ? `<img class="img-thumb-mini" src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}">`
          : `<span aria-hidden="true">${escapeHtml(p.emoji || '🧴')}</span>`
        }
        <div>
        <strong class="text-sm">${escapeHtml(p.name)}</strong>
        <div class="text-xs text-muted">${escapeHtml(p.baseSku)} · ${escapeHtml(p.category)}</div>
        </div>
        </div>
        </td>
        <td><span class="badge ${hasHierarchy ? 'badge--cream' : 'badge--muted'}">${escapeHtml(attrDesc)}</span></td>
        <td>
        <div class="flex-gap">
        <button type="button" class="btn btn--secondary btn--sm" data-toggle-expand="${escapeHtml(p.id)}">
        ${isExpanded ? 'إخفاء' : 'عرض'} الأصناف (${sum.variantCount})
        </button>
        ${sum.variantImagesCount > 0 ? `<span class="badge">${sum.variantImagesCount} صور أصناف</span>` : ''}
        </div>
        </td>
        <td class="font-bold">${sum.totalStock} قطعة</td>
        <td>
        <div class="flex-gap">
        ${sum.lowStockCount > 0 ? `<span class="badge badge--warning">${sum.lowStockCount} منخفض</span>` : ''}
        ${sum.nearExpiryCount > 0 ? `<span class="badge badge--danger">${sum.nearExpiryCount} صلاحية</span>` : ''}
        ${sum.lowStockCount === 0 && sum.nearExpiryCount === 0 ? '<span class="badge badge--success">سليم</span>' : ''}
        </div>
        </td>
        <td>
        <div class="flex-gap">
        <a href="./product-editor.html?id=${encodeURIComponent(p.id)}" class="btn btn--ghost btn--sm">${readOnly ? 'استعراض' : 'تعديل / متغيرات'}</a>
        <a href="./product.html?id=${encodeURIComponent(p.id)}" target="_blank" class="btn btn--secondary btn--sm">معاينة</a>
        </div>
        </td>
        </tr>
        ${subTableRow}`;
    })
    .join('')}
    </tbody>
    </table>
    </div>
    </section>

    <section class="card">
    <h2>سجل حركات المستودع الأخيرة</h2>
    <div class="table-wrap mt-sm">
    <table class="data-table">
    <thead>
    <tr>
    <th scope="col">التاريخ</th>
    <th scope="col">المنتج والصنف الفرعي</th>
    <th scope="col">الحركة</th>
    <th scope="col">الكمية</th>
    <th scope="col">التشغيلة</th>
    <th scope="col">الملاحظة</th>
    </tr>
    </thead>
    <tbody>
    ${movements
      .slice(0, 15)
      .map((m) => {
        const badge =
        m.type === 'in'
        ? '<span class="badge badge--success">توريد (+)</span>'
        : m.type === 'out'
        ? '<span class="badge badge--danger">صرف (-)</span>'
        : '<span class="badge badge--warning">تسوية جرد</span>';
        return `
        <tr>
        <td>${escapeHtml(m.date)}</td>
        <td>
        <strong class="text-xs">${escapeHtml(m.productName)}</strong>
        ${m.variantLabel ? `<div class="text-xs text-muted">${escapeHtml(m.variantLabel)} (${escapeHtml(m.sku || '')})</div>` : ''}
        </td>
        <td>${badge}</td>
        <td class="font-bold">${m.qty}</td>
        <td>${escapeHtml(m.batchNumber || '-')}</td>
        <td class="text-xs text-muted">${escapeHtml(m.note)}</td>
        </tr>`;
      })
      .join('')}
      </tbody>
      </table>
      </div>
      </section>
      `;

      const searchEl = container.querySelector('#inv-search');
      searchEl?.addEventListener('input', (e) => {
        const pos = e.target.selectionStart;
        invSearchQuery = e.target.value;
        renderInventoryModule(container, openModal, closeModal, onRefresh).then(() => {
          const nextEl = container.querySelector('#inv-search');
          if (nextEl) {
            nextEl.focus();
            nextEl.setSelectionRange(pos, pos);
          }
        });
      });

      container.querySelectorAll('[data-inv-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          invFilterMode = btn.dataset.invFilter;
          renderInventoryModule(container, openModal, closeModal, onRefresh);
        });
      });

      container.querySelectorAll('[data-toggle-expand]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pid = btn.dataset.toggleExpand;
          if (expandedProductIds.has(pid)) expandedProductIds.delete(pid);
          else expandedProductIds.add(pid);
          renderInventoryModule(container, openModal, closeModal, onRefresh);
        });
      });

      container.querySelector('#inv-export-csv')?.addEventListener('click', () => {
        const headers = showCost
        ? ['المنتج الرئيسي', 'الصنف الفرعي', 'SKU', 'التصنيف', 'التشغيلة', 'تاريخ الصلاحية', 'تكلفة الإنتاج', 'الجملة', 'المفرق', 'الكمية']
        : ['المنتج الرئيسي', 'الصنف الفرعي', 'SKU', 'التصنيف', 'التشغيلة', 'تاريخ الصلاحية', 'الجملة', 'المفرق', 'الكمية'];

        const rows = allVariants.map(({ product: p, variant: v }) =>
        showCost
        ? [p.name, v.label, v.sku, p.category, v.batchNumber, v.expiryDate, v.costPrice, v.wholesalePrice, v.retailPrice, v.stock]
        : [p.name, v.label, v.sku, p.category, v.batchNumber, v.expiryDate, v.wholesalePrice, v.retailPrice, v.stock]
        );

        exportToCSV('activex-inventory-variants.csv', headers, rows);
      });

      if (readOnly) return;

      container.querySelectorAll('[data-quick-var-img-id]').forEach((inp) => {
        inp.addEventListener('change', async () => {
          const file = inp.files?.[0];
          if (!file) return;
          try {
            const dataUrl = await compressImageFile(file, { maxSize: 600, quality: 0.8 });
            const prod = await api.getProductById(inp.dataset.quickVarImgProd);
            const variant = prod?.variants.find((v) => v.id === inp.dataset.quickVarImgId);
            if (!prod || !variant) return;
            variant.image = dataUrl;
            await api.saveProduct(prod, { actorRole: user?.role });
            showToast(`تم حفظ صورة الصنف "${variant.label}" بنجاح`, 'success');
            onRefresh();
          } catch (err) {
            showToast(err.message || 'تعذّر رفع الصورة', 'danger');
          }
        });
      });

      container.querySelectorAll('[data-quick-var-img-del-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const prod = await api.getProductById(btn.dataset.quickVarImgDelProd);
            const variant = prod?.variants.find((v) => v.id === btn.dataset.quickVarImgDelId);
            if (!prod || !variant) return;
            variant.image = '';
            await api.saveProduct(prod, { actorRole: user?.role });
            showToast('تمت إزالة صورة الصنف');
            onRefresh();
          } catch (err) {
            showToast(err.message || 'تعذّر حذف الصورة', 'danger');
          }
        });
      });

      container.querySelectorAll('[data-stock-move-var]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const prod = products.find((p) => p.id === btn.dataset.stockMoveProd);
          const variant = prod?.variants.find((v) => v.id === btn.dataset.stockMoveVar);
          if (!prod || !variant) return;

          openModal(
            `حركة مخزنية: ${prod.name}`,
            `
            <form id="move-form" class="field">
            <div class="card--subtle flex-between">
            <div class="flex-gap">
            ${
              variant.image
              ? `<img class="img-thumb-mini" src="${escapeHtml(variant.image)}" alt="">`
              : variant.colorHex
              ? `<span class="swatch-dot" style="background:${escapeHtml(variant.colorHex)}"></span>`
              : ''
            }
            <strong>${escapeHtml(variant.label)}</strong>
            <span class="text-xs text-muted">(${escapeHtml(variant.sku)})</span>
            </div>
            <span class="badge">الرصيد الحالي: ${variant.stock}</span>
            </div>
            <div class="field">
            <label for="mf-type">نوع الحركة</label>
            <select id="mf-type">
            <option value="in">توريد / إدخال بضاعة (+)</option>
            <option value="out">إخراج / تالف (-)</option>
            <option value="adjust">تعديل جرد فعلي (تعيين الرصيد)</option>
            </select>
            </div>
            <div class="field">
            <label for="mf-qty">الكمية</label>
            <input id="mf-qty" type="number" min="0" class="input" required value="10">
            </div>
            <div class="form-grid">
            <div class="field">
            <label for="mf-batch">رقم التشغيلة</label>
            <input id="mf-batch" class="input" value="${escapeHtml(variant.batchNumber)}">
            </div>
            <div class="field">
            <label for="mf-exp">تاريخ الصلاحية</label>
            <input id="mf-exp" type="date" class="input" value="${escapeHtml(variant.expiryDate)}">
            </div>
            </div>
            <div class="field">
            <label for="mf-note">السبب / الملاحظة</label>
            <input id="mf-note" class="input" placeholder="مثال: فاتورة توريد رقم 88">
            </div>
            <button type="submit" class="btn btn--primary mt-sm">تأكيد الحركة</button>
            </form>`
          );

          document.getElementById('move-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              await api.adjustVariantStock({
                productId: prod.id,
                variantId: variant.id,
                type: document.getElementById('mf-type').value,
                                           qty: document.getElementById('mf-qty').value,
                                           batchNumber: document.getElementById('mf-batch').value.trim(),
                                           expiryDate: document.getElementById('mf-exp').value,
                                           note: document.getElementById('mf-note').value.trim(),
                                           actorRole: user?.role
              });
              closeModal();
              showToast('تم تحديث رصيد الصنف الفرعي وتوثيق الحركة', 'success');
              onRefresh();
            } catch (err) {
              showToast(err.message || 'تعذّر تسجيل الحركة', 'danger');
            }
          });
        });
      });
}
