/**
 * activeX Flexible Product & Hierarchical Multi-Variant Engine (v5)
 * Supports:
 * - Zero attributes => Simple single-SKU product
 * - Flexible attributes: type 'swatch' (color) or 'pills' (buttons), with custom label & description
 * - Hierarchical Sub-Attributes (parentKey + valuesByParent): e.g., Shampoo Size -> Different Formulas per Size
 * - Quick optional templates to speed up data entry without locking the user in
 */

import { uid } from './store.js';

export const CLASSIFICATION_PRESETS = {
  simple: {
    id: 'simple',
    name: 'منتج بسيط (بدون متغيرات)',
    emoji: '✨',
    category: 'الوقاية والعناية',
    attributes: []
  },
  'hair-dye': {
    id: 'hair-dye',
    name: 'قالب صبغة شعر (درجات لونية)',
    emoji: '🎨',
    category: 'صبغات الشعر',
    attributes: [
      {
        key: 'shade',
        label: 'الدرجة اللونية',
        description: 'اختر رقم واسم الدرجة اللونية المطلوبة للصبغة',
        displayType: 'swatch',
        parentKey: '',
        values: [
          { label: '1.0 أسود فاحم', colorCode: '1.0', colorHex: '#141416' },
          { label: '5.0 بني فاتح طبيعي', colorCode: '5.0', colorHex: '#5b3c29' },
          { label: '7.1 أشقر رمادي', colorCode: '7.1', colorHex: '#8f816d' }
        ],
        valuesByParent: {}
      }
    ]
  },
  shampoo: {
    id: 'shampoo',
    name: 'قالب شامبو (أحجام + أنواع فرعية)',
    emoji: '🧴',
    category: 'العناية بالشعر',
    attributes: [
      {
        key: 'size',
        label: 'حجم العبوة',
        description: 'اختر الحجم أولاً لعرض التركيبات المتوفرة لهذا الحجم',
        displayType: 'pills',
        parentKey: '',
        values: [
          { label: 'صغير 200مل', colorCode: '', colorHex: '' },
          { label: 'وسط 400مل', colorCode: '', colorHex: '' },
          { label: 'كبير 750مل', colorCode: '', colorHex: '' }
        ],
        valuesByParent: {}
      },
      {
        key: 'formula',
        label: 'النوع / التركيبة',
        description: 'تتفاوت التركيبات والكميات حسب حجم العبوة المختار',
        displayType: 'pills',
        parentKey: 'size',
        values: [],
        valuesByParent: {
          'صغير 200مل': [
            { label: 'ضد القشرة', colorCode: '', colorHex: '' },
            { label: 'للشعر الدهني', colorCode: '', colorHex: '' }
          ],
          'وسط 400مل': [
            { label: 'ضد القشرة', colorCode: '', colorHex: '' },
            { label: 'للشعر المجعد', colorCode: '', colorHex: '' },
            { label: 'للشعر الدهني', colorCode: '', colorHex: '' }
          ],
          'كبير 750مل': [
            { label: 'ضد القشرة', colorCode: '', colorHex: '' },
            { label: 'ضد التساقط بالبيوتين', colorCode: '', colorHex: '' }
          ]
        }
      }
    ]
  },
  skincare: {
    id: 'skincare',
    name: 'قالب كريمات (نوع البشرة × الحجم)',
    emoji: '🫧',
    category: 'العناية بالوجه',
    attributes: [
      {
        key: 'skinType',
        label: 'نوع البشرة',
        description: 'حدد نوع البشرة المناسب للتركيبة',
        displayType: 'pills',
        parentKey: '',
        values: [
          { label: 'للبشرة الجافة', colorCode: '', colorHex: '' },
          { label: 'للبشرة الدهنية والمختلطة', colorCode: '', colorHex: '' },
          { label: 'للبشرة الحساسة', colorCode: '', colorHex: '' }
        ],
        valuesByParent: {}
      },
      {
        key: 'size',
        label: 'الحجم',
        description: 'حجم العبوة بالملليتر',
        displayType: 'pills',
        parentKey: '',
        values: [
          { label: '50مل', colorCode: '', colorHex: '' },
          { label: '100مل', colorCode: '', colorHex: '' }
        ],
        valuesByParent: {}
      }
    ]
  },
  makeup: {
    id: 'makeup',
    name: 'قالب مكياج (لون + لمسة)',
    emoji: '💄',
    category: 'مكياج وتجميل',
    attributes: [
      {
        key: 'shade',
        label: 'الدرجة اللونية',
        description: 'اختر درجة اللون المناسبة',
        displayType: 'swatch',
        parentKey: '',
        values: [
          { label: '01 نود وردي', colorCode: '01', colorHex: '#c98a82' },
          { label: '02 أحمر كلاسيكي', colorCode: '02', colorHex: '#b31b2c' }
        ],
        valuesByParent: {}
      }
    ]
  }
};

export function daysUntil(dateStr) {
  if (!dateStr) return 999;
  const diff = new Date(dateStr) - new Date();
  return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

export function buildVariantLabel(variant, attributes = []) {
  if (variant.label && variant.label.trim()) return variant.label.trim();
  const attrs = variant.attributes || {};
  const parts = attributes
  .map((ax) => attrs[ax.key])
  .filter(Boolean);
  if (parts.length > 0) return parts.join(' · ');
  const vals = Object.values(attrs).filter(Boolean);
  return vals.length > 0 ? vals.join(' · ') : 'العبوة الأساسية';
}

function normalizeAttributeDef(ax, variants = []) {
  const key = ax.key || uid('attr');
  const displayType = ax.displayType === 'swatch' ? 'swatch' : 'pills';
  const parentKey = ax.parentKey || '';

  let values = Array.isArray(ax.values) ? ax.values : [];
  let valuesByParent = ax.valuesByParent && typeof ax.valuesByParent === 'object'
  ? ax.valuesByParent
  : {};

  // Auto-hydrate attribute values from variants if missing (for older records)
  if (!parentKey && values.length === 0 && variants.length > 0) {
    const seen = new Map();
    for (const v of variants) {
      const val = v.attributes?.[key];
      if (val && !seen.has(val)) {
        seen.set(val, {
          label: val,
          colorCode: displayType === 'swatch' ? (v.colorCode || '') : '',
                 colorHex: displayType === 'swatch' ? (v.colorHex || '#6b4423') : ''
        });
      }
    }
    values = Array.from(seen.values());
  }

  if (parentKey && Object.keys(valuesByParent).length === 0 && variants.length > 0) {
    const map = {};
    for (const v of variants) {
      const pVal = v.attributes?.[parentKey];
      const cVal = v.attributes?.[key];
      if (!pVal || !cVal) continue;
      if (!map[pVal]) map[pVal] = [];
      if (!map[pVal].some((x) => x.label === cVal)) {
        map[pVal].push({
          label: cVal,
          colorCode: displayType === 'swatch' ? (v.colorCode || '') : '',
                       colorHex: displayType === 'swatch' ? (v.colorHex || '#6b4423') : ''
        });
      }
    }
    valuesByParent = map;
  }

  return {
    key,
    label: ax.label || 'متغير',
    description: ax.description || '',
    displayType,
    parentKey,
    values,
    valuesByParent
  };
}

export function normalizeProduct(raw) {
  if (!raw) return null;
  if (Array.isArray(raw.variants) && raw.variants.length > 0) {
    const rawAttrs = Array.isArray(raw.attributes) ? raw.attributes : [];
    const attributes = rawAttrs.map((ax) => normalizeAttributeDef(ax, raw.variants));
    return {
      ...raw,
      baseSku: raw.baseSku || raw.sku || raw.id,
      image: raw.image || '',
      attributes,
      variants: raw.variants.map((v) => ({
        ...v,
        id: v.id || uid('v'),
                                         sku: v.sku || `${raw.baseSku || 'AX'}-01`,
                                         attributes: v.attributes || {},
                                         label: buildVariantLabel(v, attributes),
                                         image: v.image || '',
                                         colorCode: v.colorCode || '',
                                         colorHex: v.colorHex || '',
                                         costPrice: Number(v.costPrice || 0),
                                         wholesalePrice: Number(v.wholesalePrice || 0),
                                         retailPrice: Number(v.retailPrice || 0),
                                         stock: Number(v.stock || 0),
                                         minStock: Number(v.minStock ?? 5),
                                         batchNumber: v.batchNumber || '',
                                         expiryDate: v.expiryDate || ''
      }))
    };
  }

  return {
    id: raw.id || uid('p'),
    baseSku: raw.sku || raw.baseSku || uid('SKU'),
    name: raw.name || 'منتج',
    category: raw.category || 'عام',
    emoji: raw.emoji || '🧴',
    image: raw.image || '',
    description: raw.description || '',
    classification: 'simple',
    attributes: [],
    variants: [
      {
        id: `${raw.id || uid('p')}-v1`,
        sku: raw.sku || `${raw.id}-01`,
        label: 'العبوة الأساسية',
        attributes: {},
        image: '',
        colorCode: '',
        colorHex: '',
        costPrice: Number(raw.costPrice || 0),
        wholesalePrice: Number(raw.wholesalePrice || 0),
        retailPrice: Number(raw.retailPrice || 0),
        stock: Number(raw.stock || 0),
        minStock: Number(raw.minStock ?? 8),
        batchNumber: raw.batchNumber || 'B26-01',
        expiryDate: raw.expiryDate || '2028-01-01'
      }
    ]
  };
}

export function getVariantPrice(variant, user) {
  return user?.tier === 'wholesale'
  ? Number(variant.wholesalePrice || 0)
  : Number(variant.retailPrice || 0);
}

export function getProductSummary(product, user = null) {
  const variants = product.variants || [];
  const totalStock = variants.reduce((s, v) => s + Number(v.stock || 0), 0);
  const inStockVariants = variants.filter((v) => v.stock > 0).length;
  const lowStockCount = variants.filter((v) => v.stock <= v.minStock).length;
  const nearExpiryCount = variants.filter((v) => daysUntil(v.expiryDate) <= 120).length;
  const variantImagesCount = variants.filter((v) => Boolean(v.image)).length;
  const missingCostCount = variants.filter((v) => Number(v.costPrice || 0) <= 0).length;

  const prices = variants.map((v) => getVariantPrice(v, user));
  const minPrice = prices.length ? Math.min(...prices) : 0;
  const maxPrice = prices.length ? Math.max(...prices) : 0;

  const swatchAttr = (product.attributes || []).find((a) => a.displayType === 'swatch');
  const swatchVariants = swatchAttr ? variants.filter((v) => v.colorHex) : [];

  const axisCounts = (product.attributes || []).map((ax) => {
    const uniq = new Set(variants.map((v) => v.attributes?.[ax.key]).filter(Boolean));
    return {
      key: ax.key,
      label: ax.label,
      displayType: ax.displayType,
      parentKey: ax.parentKey || '',
      count: uniq.size
    };
  });

  return {
    variantCount: variants.length,
    isSingleVariant: variants.length === 1 && (product.attributes || []).length === 0,
    totalStock,
    inStockVariants,
    lowStockCount,
    nearExpiryCount,
    variantImagesCount,
    missingCostCount,
    minPrice,
    maxPrice,
    hasPriceRange: minPrice !== maxPrice,
    hasSwatch: Boolean(swatchAttr && swatchVariants.length > 0),
    swatchPreview: swatchVariants.slice(0, 8),
    extraSwatchCount: Math.max(0, swatchVariants.length - 8),
    axisCounts
  };
}

/**
 * Returns distinct option values for an attribute axis.
 * If this axis is a sub-attribute (has parentKey) and a parent value is selected,
 * returns ONLY the sub-options that belong to that parent value!
 */
export function getDistinctValuesForAxis(product, axisKey, selectedAttrs = {}) {
  const axis = (product.attributes || []).find((a) => a.key === axisKey);
  const parentKey = axis?.parentKey || '';
  const selectedParentVal = parentKey ? selectedAttrs[parentKey] : '';

  const seen = new Map();
  for (const v of product.variants || []) {
    if (parentKey && selectedParentVal && v.attributes?.[parentKey] !== selectedParentVal) {
      continue;
    }
    const val = v.attributes?.[axisKey];
    if (val && !seen.has(val)) {
      seen.set(val, {
        value: val,
        colorHex: v.colorHex || null,
        colorCode: v.colorCode || '',
        image: v.image || ''
      });
    } else if (val && seen.has(val) && !seen.get(val).image && v.image) {
      seen.get(val).image = v.image;
    }
  }
  return Array.from(seen.values());
}

/**
 * Keeps selectedAttrs valid whenever a parent attribute changes:
 * If a sub-attribute's value doesn't exist under the new parent, auto-picks the first valid option (preferring in-stock).
 */
export function reconcileSelectedAttrs(product, draftSelected = {}) {
  const next = { ...draftSelected };
  const attrs = product.attributes || [];
  if (attrs.length === 0) return next;

  // Order roots first, then children
  const ordered = [
    ...attrs.filter((a) => !a.parentKey),
    ...attrs.filter((a) => Boolean(a.parentKey))
  ];

  for (const ax of ordered) {
    const validOpts = getDistinctValuesForAxis(product, ax.key, next);
    if (validOpts.length === 0) {
      delete next[ax.key];
      continue;
    }
    const currentValid = validOpts.some((o) => o.value === next[ax.key]);
    if (!currentValid) {
      const inStockOpt = validOpts.find((o) =>
      isOptionInStock(product, ax.key, o.value, next)
      );
      next[ax.key] = (inStockOpt || validOpts[0]).value;
    }
  }

  return next;
}

export function findMatchingVariant(product, selectedAttrs) {
  const attrs = product.attributes || [];
  if (attrs.length === 0) return product.variants?.[0] || null;
  return (
    (product.variants || []).find((v) =>
    attrs.every((ax) => {
      if (!v.attributes?.[ax.key] && !selectedAttrs[ax.key]) return true;
      return v.attributes?.[ax.key] === selectedAttrs[ax.key];
    })
    ) || null
  );
}

export function isOptionInStock(product, axisKey, candidateValue, selectedAttrs) {
  const attrs = product.attributes || [];
  const exactMatches = (product.variants || []).filter((v) => {
    if (v.attributes?.[axisKey] !== candidateValue) return false;
    return attrs.every((ax) => {
      if (ax.key === axisKey) return true;
      // Ignore child axes when testing a parent axis so parent shows as available if any child is in stock
      if (ax.parentKey === axisKey) return true;
      return !selectedAttrs[ax.key] || v.attributes?.[ax.key] === selectedAttrs[ax.key];
    });
  });
  if (exactMatches.length > 0) {
    return exactMatches.some((v) => v.stock > 0);
  }
  return (product.variants || []).some(
    (v) => v.attributes?.[axisKey] === candidateValue && v.stock > 0
  );
}

function variantAttrSignature(attrsObj = {}, orderedKeys = []) {
  return orderedKeys.map((k) => `${k}=${String(attrsObj[k] || '').trim()}`).join('|');
}

/**
 * Hierarchical & Multi-Axis Variant Generator.
 * - Supports 0 attributes -> Simple single variant
 * - Supports independent axes AND parent-child sub-attributes (valuesByParent)
 * - Smartly preserves existing variant fields (stock, prices, costPrice, images, SKU, batch, expiry)
 */
export function generateHierarchicalVariants({
  baseSku = 'AX',
  attributes = [],
  defaults = {},
  existingVariants = []
}) {
  if (!attributes || attributes.length === 0) {
    const prev = existingVariants[0];
    return [
      {
        id: prev?.id || uid('v'),
        sku: prev?.sku || `${baseSku}-01`,
        label: prev?.label || 'العبوة الأساسية',
        attributes: {},
        image: prev?.image || '',
        colorHex: '',
        colorCode: '',
        costPrice: Number(prev?.costPrice ?? defaults.costPrice ?? 0),
        wholesalePrice: Number(prev?.wholesalePrice ?? defaults.wholesalePrice ?? 0),
        retailPrice: Number(prev?.retailPrice ?? defaults.retailPrice ?? 0),
        stock: Number(prev?.stock ?? defaults.stock ?? 0),
        minStock: Number(prev?.minStock ?? defaults.minStock ?? 8),
        batchNumber: prev?.batchNumber || defaults.batchNumber || 'B26-01',
        expiryDate: prev?.expiryDate || defaults.expiryDate || '2028-06-01'
      }
    ];
  }

  // Sort roots before children so parent values exist when expanding children
  const orderedAxes = [
    ...attributes.filter((a) => !a.parentKey),
    ...attributes.filter((a) => Boolean(a.parentKey))
  ];

  let combos = [{ attrs: {}, colorHex: '', colorCode: '' }];

  for (const ax of orderedAxes) {
    const next = [];
    for (const c of combos) {
      let opts = [];
      if (ax.parentKey) {
        const parentVal = c.attrs[ax.parentKey];
        opts = (ax.valuesByParent?.[parentVal] || []).filter((o) => o && String(o.label || '').trim());
      } else {
        opts = (ax.values || []).filter((o) => o && String(o.label || '').trim());
      }

      if (opts.length === 0) {
        // Keep combo as-is if this axis has no options for this branch
        next.push(c);
        continue;
      }

      for (const opt of opts) {
        const cleanLabel = String(opt.label).trim();
        next.push({
          attrs: { ...c.attrs, [ax.key]: cleanLabel },
          colorHex: ax.displayType === 'swatch' ? (opt.colorHex || '#6b4423') : c.colorHex,
                  colorCode: ax.displayType === 'swatch' ? (opt.colorCode || '') : c.colorCode
        });
      }
    }
    combos = next;
  }

  // Filter out empty combo if nothing had options
  combos = combos.filter((c) => Object.keys(c.attrs).length > 0);
  if (combos.length === 0) return [];

  const keys = orderedAxes.map((a) => a.key);
  const existingBySig = new Map();
  const existingByLabel = new Map();
  for (const v of existingVariants) {
    existingBySig.set(variantAttrSignature(v.attributes, keys), v);
    if (v.label) existingByLabel.set(v.label.trim(), v);
  }

  return combos.map((c, idx) => {
    const label = orderedAxes.map((a) => c.attrs[a.key]).filter(Boolean).join(' · ');
    const sig = variantAttrSignature(c.attrs, keys);
    const prev = existingBySig.get(sig) || existingByLabel.get(label);
    const seq = String(idx + 1).padStart(2, '0');
    const codePart = c.colorCode ? c.colorCode.replace(/\s+/g, '') : seq;

    return {
      id: prev?.id || uid('v'),
                    sku: prev?.sku || `${baseSku}-${codePart}`,
                    label,
                    attributes: c.attrs,
                    image: prev?.image || '',
                    colorHex: c.colorHex || prev?.colorHex || '',
                    colorCode: c.colorCode || prev?.colorCode || '',
                    costPrice: Number(prev?.costPrice ?? defaults.costPrice ?? 0),
                    wholesalePrice: Number(prev?.wholesalePrice ?? defaults.wholesalePrice ?? 0),
                    retailPrice: Number(prev?.retailPrice ?? defaults.retailPrice ?? 0),
                    stock: Number(prev?.stock ?? defaults.stock ?? 0),
                    minStock: Number(prev?.minStock ?? defaults.minStock ?? 6),
                    batchNumber: prev?.batchNumber || defaults.batchNumber || 'B26-01',
                    expiryDate: prev?.expiryDate || defaults.expiryDate || '2028-06-01'
    };
  });
}

/**
 * Parses bulk color lines (Code | Name | #Hex) into attribute option objects.
 */
export function parseBulkSwatchOptions(rawText) {
  const lines = String(rawText || '')
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter(Boolean);

  return lines.map((line, idx) => {
    const parts = line.split(/[|,،]/).map((p) => p.trim());
    const code = parts[0] || String(idx + 1);
    const name = parts[1] || '';
    const hex = parts[2] && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(parts[2]) ? parts[2] : '#6b4423';
    const label = name ? `${code} ${name}` : code;
    return { label, colorCode: code, colorHex: hex };
  });
}

export function productMatchesSearch(product, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return { matched: true, matchingVariants: product.variants || [], variantMatchCount: 0 };

  const parentMatch =
  product.name.toLowerCase().includes(q) ||
  (product.baseSku || '').toLowerCase().includes(q) ||
  (product.category || '').toLowerCase().includes(q) ||
  (product.description || '').toLowerCase().includes(q);

  const matchingVariants = (product.variants || []).filter(
    (v) =>
    (v.label || '').toLowerCase().includes(q) ||
    (v.sku || '').toLowerCase().includes(q) ||
    (v.colorCode || '').toLowerCase().includes(q) ||
    Object.values(v.attributes || {}).some((val) => String(val).toLowerCase().includes(q))
  );

  return {
    matched: parentMatch || matchingVariants.length > 0,
    matchingVariants: matchingVariants.length > 0 ? matchingVariants : product.variants || [],
    variantMatchCount: matchingVariants.length
  };
}
