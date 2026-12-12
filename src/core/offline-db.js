/**
 * activeX Offline-First IndexedDB Engine (v7 - Offline Sync Queue, Customer Profiles, GPS & Sham Cash)
 */

import { normalizeProduct } from './variants.js';

const DB_NAME = 'activeX_ERP_DB';
const DB_VERSION = 4;
const SEED_FLAG = 'activex_seed_version_v6';

const STORES = [
  'products',
'customers',
'orders',
'stockMovements',
'financeEntries',
'users',
'syncQueue'
];

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      STORES.forEach((storeName) => {
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, { keyPath: 'id' });
        }
      });
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

export async function getAll(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function getById(storeName, id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function putRecord(storeName, record) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteRecord(storeName, id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearStore(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

function makeSimpleProduct({ id, sku, name, category, emoji, desc, cost, whole, retail, stock, exp }) {
  return {
    id,
    baseSku: sku,
    name,
    category,
    emoji,
    image: '',
    classification: 'simple',
    description: desc,
    attributes: [],
    variants: [
      {
        id: `v-${id}`,
        sku,
        label: 'العبوة الأساسية',
        attributes: {},
        image: '',
        colorCode: '',
        colorHex: '',
        costPrice: cost,
        wholesalePrice: whole,
        retailPrice: retail,
        stock,
        minStock: 8,
        batchNumber: `B26-${sku.slice(-3)}`,
        expiryDate: exp || '2028-07-01'
      }
    ]
  };
}

function buildShowcaseProducts() {
  const hairDyeShades = [
    ['1.0', 'أسود فاحم', '#141416', 40],
    ['1.1', 'أسود مزرق', '#1a2033', 22],
    ['3.0', 'بني داكن جداً', '#2b1d17', 35],
    ['4.0', 'بني متوسط', '#3f281d', 28],
    ['4.3', 'كستنائي ذهبي داكن', '#523420', 16],
    ['5.0', 'بني فاتح طبيعي', '#5b3c29', 30],
    ['5.3', 'كستنائي ذهبي', '#6e4726', 18],
    ['5.5', 'ماهوجني عميق', '#5f2326', 12],
    ['6.0', 'أشقر غامق', '#755438', 24],
    ['6.1', 'أشقر غامق رمادي', '#6f5f4e', 7],
    ['6.45', 'نحاسي ماهوجني', '#8b3e24', 14],
    ['7.0', 'أشقر متوسط', '#94744e', 26],
    ['7.1', 'أشقر رمادي', '#8f816d', 5],
    ['7.3', 'أشقر ذهبي', '#aa8446', 19],
    ['8.0', 'أشقر فاتح', '#b39567', 21],
    ['8.3', 'أشقر فاتح ذهبي', '#c7a257', 15],
    ['9.1', 'أشقر فاتح جداً رمادي', '#c4bcab', 0],
    ['10.0', 'أشقر بلاتيني', '#ded4b8', 11]
  ];

  const hairDyeProduct = {
    id: 'p-dye-01',
    baseSku: 'AX-DYE',
    name: 'صبغة الشعر الاحترافية activeX Color Cream 100مل',
    category: 'صبغات الشعر',
    emoji: '🎨',
    image: '',
    classification: 'hair-dye',
    description: 'تغطية 100% للشيب بتركيبة غنية بزيت الأرغان والكيراتين — 18 درجة لونية احترافية.',
    attributes: [
      {
        key: 'shade',
        label: 'الدرجة اللونية',
        description: 'اختر رقم الدرجة اللونية أو ابحث مباشرة بالكود مثل 7.1',
        displayType: 'swatch',
        parentKey: '',
        values: hairDyeShades.map(([code, name, hex]) => ({
          label: `${code} ${name}`,
          colorCode: code,
          colorHex: hex
        })),
        valuesByParent: {}
      }
    ],
    variants: hairDyeShades.map(([code, name, hex, stock], i) => ({
      id: `v-dye-${code.replace('.', '_')}`,
                                                                  sku: `AX-DYE-${code}`,
                                                                  label: `${code} ${name}`,
                                                                  attributes: { shade: `${code} ${name}` },
                                                                  image: '',
                                                                  colorCode: code,
                                                                  colorHex: hex,
                                                                  costPrice: 2.6,
                                                                  wholesalePrice: 4.2,
                                                                  retailPrice: 6.5,
                                                                  stock,
                                                                  minStock: 8,
                                                                  batchNumber: `B26-D${String(i + 1).padStart(2, '0')}`,
                                                                  expiryDate: i % 5 === 0 ? '2027-02-20' : '2028-08-30'
    }))
  };

  const shampooBySize = {
    'صغير 200مل': [
      { label: 'ضد القشرة', code: 'DN', cost: 2.1, whole: 3.4, retail: 5.0, stock: 34 },
      { label: 'للشعر الدهني', code: 'OL', cost: 2.0, whole: 3.3, retail: 4.9, stock: 25 },
      { label: 'للشعر الجاف والتالف', code: 'DR', cost: 2.2, whole: 3.6, retail: 5.2, stock: 18 }
    ],
    'وسط 400مل': [
      { label: 'ضد القشرة', code: 'DN', cost: 3.6, whole: 5.8, retail: 8.5, stock: 28 },
      { label: 'للشعر المجعد بالكيراتين', code: 'CR', cost: 3.9, whole: 6.2, retail: 9.0, stock: 19 },
      { label: 'للشعر الدهني', code: 'OL', cost: 3.5, whole: 5.6, retail: 8.2, stock: 12 },
      { label: 'ضد التساقط بالبيوتين', code: 'HF', cost: 4.0, whole: 6.4, retail: 9.2, stock: 6 }
    ],
    'كبير 750مل': [
      { label: 'ضد القشرة', code: 'DN', cost: 5.5, whole: 8.9, retail: 13.0, stock: 16 },
      { label: 'ضد التساقط بالبيوتين', code: 'HF', cost: 5.9, whole: 9.5, retail: 14.0, stock: 11 }
    ]
  };

  const shampooVariants = [];
  const shampooValuesByParent = {};
  for (const [sizeLabel, formulas] of Object.entries(shampooBySize)) {
    const sCode = sizeLabel.includes('200') ? '200' : sizeLabel.includes('400') ? '400' : '750';
    shampooValuesByParent[sizeLabel] = formulas.map((f) => ({
      label: f.label,
      colorCode: '',
      colorHex: ''
    }));
    for (const f of formulas) {
      shampooVariants.push({
        id: `v-shp-${sCode}-${f.code}`,
        sku: `AX-SHP-${sCode}-${f.code}`,
        label: `${sizeLabel} · ${f.label}`,
        attributes: { size: sizeLabel, formula: f.label },
        image: '',
        colorCode: '',
        colorHex: '',
        costPrice: f.cost,
        wholesalePrice: f.whole,
        retailPrice: f.retail,
        stock: f.stock,
        minStock: 10,
        batchNumber: `B26-S${sCode}`,
        expiryDate: '2028-05-15'
      });
    }
  }

  const shampooProduct = {
    id: 'p-shp-01',
    baseSku: 'AX-SHP',
    name: 'شامبو activeX الطبي المتخصص (أحجام وتركيبات متفاوتة)',
    category: 'الشامبو والبلسم',
    emoji: '🧴',
    image: '',
    classification: 'shampoo',
    description: 'تركيبة خالية من البارابين والسلفات القاسية — اختر الحجم أولاً لعرض التركيبات المتوفرة فيه.',
    attributes: [
      {
        key: 'size',
        label: 'حجم العبوة',
        description: 'المتغير الرئيسي: اختر الحجم لعرض التركيبات المخصصة له',
        displayType: 'pills',
        parentKey: '',
        values: Object.keys(shampooBySize).map((label) => ({ label, colorCode: '', colorHex: '' })),
        valuesByParent: {}
      },
      {
        key: 'formula',
        label: 'النوع / التركيبة',
        description: 'متغير فرعي تابع للحجم — تختلف الأنواع والكميات حسب الحجم المختار',
        displayType: 'pills',
        parentKey: 'size',
        values: [],
        valuesByParent: shampooValuesByParent
      }
    ],
    variants: shampooVariants
  };

  const skinTypes = ['للبشرة الجافة', 'للبشرة الدهنية والمختلطة', 'للبشرة الحساسة'];
  const creamSizes = [
    { label: '50مل', code: '50', cost: 5.2, whole: 8.5, retail: 12.5 },
    { label: '100مل (عائلي)', code: '100', cost: 8.8, whole: 14.0, retail: 20.0 }
  ];
  const creamVariants = [];
  skinTypes.forEach((st, si) => {
    creamSizes.forEach((sz, zi) => {
      const code = si === 0 ? 'DRY' : si === 1 ? 'OIL' : 'SEN';
      creamVariants.push({
        id: `v-crm-${code}-${sz.code}`,
        sku: `AX-CRM-${code}-${sz.code}`,
        label: `${st} · ${sz.label}`,
        attributes: { skinType: st, size: sz.label },
        image: '',
        colorCode: '',
        colorHex: '',
        costPrice: sz.cost,
        wholesalePrice: sz.whole,
        retailPrice: sz.retail,
        stock: si === 2 && zi === 1 ? 5 : 18 + si * 4,
        minStock: 8,
        batchNumber: `B26-C${si + 1}`,
        expiryDate: si === 1 ? '2027-03-10' : '2028-02-28'
      });
    });
  });

  const faceCreamProduct = {
    id: 'p-crm-01',
    baseSku: 'AX-CRM',
    name: 'كريم ترطيب الوجه بالهيالورونيك والسيراميد',
    category: 'كريمات العناية',
    emoji: '🫧',
    image: '',
    classification: 'skincare',
    description: 'ترطيب متوازن لمدة 24 ساعة مخصص حسب نوع البشرة مع خيارين للحجم.',
    attributes: [
      {
        key: 'skinType',
        label: 'نوع البشرة',
        description: 'اختر التركيبة المناسبة لنوع بشرتك',
        displayType: 'pills',
        parentKey: '',
        values: skinTypes.map((label) => ({ label, colorCode: '', colorHex: '' })),
        valuesByParent: {}
      },
      {
        key: 'size',
        label: 'الحجم',
        description: 'العبوة القياسية أو العائلية',
        displayType: 'pills',
        parentKey: '',
        values: creamSizes.map((s) => ({ label: s.label, colorCode: '', colorHex: '' })),
        valuesByParent: {}
      }
    ],
    variants: creamVariants
  };

  const lipShades = [
    ['01', 'نود وردي ناعم', '#c98a82', 24],
    ['02', 'كراميل دافئ', '#a86954', 18],
    ['03', 'أحمر كلاسيكي', '#b31b2c', 30],
    ['04', 'توتي عميق', '#7d2042', 14],
    ['05', 'مرجاني مشرق', '#d95b4c', 6],
    ['06', 'موف هادئ', '#9e6274', 22],
    ['07', 'بني شوكولا', '#693c2d', 12],
    ['08', 'وردي فوشيا', '#c93877', 0]
  ];

  const lipstickProduct = {
    id: 'p-lip-01',
    baseSku: 'AX-LIP',
    name: 'أحمر شفاه فيلفيت مات ثابت 16 ساعة',
    category: 'مكياج وتجميل',
    emoji: '💄',
    image: '',
    classification: 'makeup',
    description: 'قوام مخملي خفيف لا يسبب جفاف الشفاه، متوفر بـ 8 درجات الأكثر طلباً.',
    attributes: [
      {
        key: 'shade',
        label: 'الدرجة اللونية',
        description: 'اختر الدرجة المطلوبة من الألوان المخملية',
        displayType: 'swatch',
        parentKey: '',
        values: lipShades.map(([code, name, hex]) => ({
          label: `${code} ${name}`,
          colorCode: code,
          colorHex: hex
        })),
        valuesByParent: {}
      }
    ],
    variants: lipShades.map(([code, name, hex, stock]) => ({
      id: `v-lip-${code}`,
      sku: `AX-LIP-${code}`,
      label: `${code} ${name}`,
      attributes: { shade: `${code} ${name}` },
      image: '',
      colorCode: code,
      colorHex: hex,
      costPrice: 2.2,
      wholesalePrice: 3.8,
      retailPrice: 6.0,
      stock,
      minStock: 8,
      batchNumber: 'B26-L09',
      expiryDate: '2028-10-01'
    }))
  };

  const oxVols = [
    ['10 Vol (3%)', '10', 1.4, 2.3, 3.5, 45],
    ['20 Vol (6%)', '20', 1.5, 2.5, 3.8, 52],
    ['30 Vol (9%)', '30', 1.6, 2.7, 4.0, 38],
    ['40 Vol (12%)', '40', 1.7, 2.9, 4.2, 20]
  ];
  const oxidantProduct = {
    id: 'p-ox-01',
    baseSku: 'AX-OX',
    name: 'أوكسجين كريمي مظهر للصبغة activeX 1000مل',
    category: 'صبغات الشعر',
    emoji: '🧪',
    image: '',
    classification: 'custom',
    description: 'تركيبة كريمية ثابتة تحمي فروة الرأس وتضمن ثبات وتجانس لون الصبغة.',
    attributes: [
      {
        key: 'volume',
        label: 'العيار / التركيز',
        description: 'اختر العيار المناسب لدرجة التفتيح المطلوبة',
        displayType: 'pills',
        parentKey: '',
        values: oxVols.map(([label]) => ({ label, colorCode: '', colorHex: '' })),
        valuesByParent: {}
      }
    ],
    variants: oxVols.map(([label, code, cost, whole, retail, stock]) => ({
      id: `v-ox-${code}`,
      sku: `AX-OX-${code}`,
      label,
      attributes: { volume: label },
      image: '',
      colorCode: '',
      colorHex: '',
      costPrice: cost,
      wholesalePrice: whole,
      retailPrice: retail,
      stock,
      minStock: 10,
      batchNumber: `B26-OX${code}`,
      expiryDate: '2028-09-01'
    }))
  };

  const moreProducts = [
    makeSimpleProduct({
      id: 'p-sun-01',
      sku: 'AX-SUN-50',
      name: 'واقي شمسي SPF 50+ بلمسة جافة غير دهنية 50مل',
      category: 'كريمات العناية',
      emoji: '☀️',
      desc: 'حماية واسعة الطيف UVA/UVB بدون أثر أبيض، مثالي للاستخدام اليومي تحت المكياج.',
      cost: 5.5, whole: 8.8, retail: 13.0, stock: 27, exp: '2027-09-30'
    }),
    makeSimpleProduct({
      id: 'p-msk-01',
      sku: 'AX-MSK-500',
      name: 'ماسك التغذية المكثفة وإصلاح الشعر بالكيراتين 500مل',
      category: 'الشامبو والبلسم',
      emoji: '🏺',
      desc: 'يعيد بناء ألياف الشعر التالف والمصبوغ ويمنحه لمعاناً حريرياً من أول استخدام.',
      cost: 4.8, whole: 7.9, retail: 12.0, stock: 31, exp: '2028-04-15'
    }),
    makeSimpleProduct({
      id: 'p-arg-01',
      sku: 'AX-ARG-100',
      name: 'سيروم زيت الأرغان المغربي النقي للشعر 100مل',
      category: 'الشامبو والبلسم',
      emoji: '💧',
      desc: 'يقلل الهيشان ويحمي الشعر من حرارة السيشوار والمكواة بامتصاص فوري غير دهني.',
      cost: 4.1, whole: 6.9, retail: 10.5, stock: 23, exp: '2028-11-20'
    }),
    makeSimpleProduct({
      id: 'p-vitc-01',
      sku: 'AX-VTC-30',
      name: 'سيروم فيتامين C المركز 15% لتوحيد لون البشرة 30مل',
      category: 'كريمات العناية',
      emoji: '🍊',
      desc: 'يعزز نضارة البشرة ويقلل التصبغات بتركيبة مستقرة مع حمض الفيروليك.',
      cost: 6.2, whole: 10.0, retail: 15.0, stock: 19, exp: '2027-12-01'
    }),
    makeSimpleProduct({
      id: 'p-mic-01',
      sku: 'AX-MIC-400',
      name: 'ماء ميسيلار مزيل للمكياج المقاوم للماء 400مل',
      category: 'كريمات العناية',
      emoji: '🌊',
      desc: 'ينظف البشرة والعيون بلطف دون الحاجة للفرك، مناسب للبشرة الحساسة.',
      cost: 2.9, whole: 4.8, retail: 7.5, stock: 42, exp: '2028-06-18'
    }),
    makeSimpleProduct({
      id: 'p-cond-01',
      sku: 'AX-CND-400',
      name: 'بلسم فك التشابك والترطيب العميق بزبدة الشيا 400مل',
      category: 'الشامبو والبلسم',
      emoji: '🌿',
      desc: 'يفك التشابك فوراً ويمنح الشعر نعومة فائقة وسهولة في التصفيف.',
      cost: 3.1, whole: 5.2, retail: 8.0, stock: 29, exp: '2028-05-01'
    }),
    makeSimpleProduct({
      id: 'p-bleach-01',
      sku: 'AX-BLC-500',
      name: 'بودرة سحب لون زرقاء خالية من الغبار 500غ',
      category: 'صبغات الشعر',
      emoji: '❄️',
      desc: 'تفتيح حتى 8 درجات بأمان مع معادلة التدرجات الصفراء غير المرغوبة.',
      cost: 5.8, whole: 9.2, retail: 14.0, stock: 16, exp: '2028-08-10'
    }),
    makeSimpleProduct({
      id: 'p-mascara-01',
      sku: 'AX-MSC-01',
      name: 'ماسكارا تكثيف وتطويل الرموش المقاومة للتكتل',
      category: 'مكياج وتجميل',
      emoji: '🖤',
      desc: 'فرشاة سيليكون دقيقة تمنح الرموش كثافة مضاعفة وثباتاً يدوم طوال اليوم.',
      cost: 2.8, whole: 4.9, retail: 7.8, stock: 36, exp: '2028-03-15'
    }),
    makeSimpleProduct({
      id: 'p-primer-01',
      sku: 'AX-PRM-30',
      name: 'برايمر مخملي لإخفاء المسام وتثبيت المكياج 30مل',
      category: 'مكياج وتجميل',
      emoji: '💎',
      desc: 'يمهد البشرة قبل كريم الأساس ويمنح لمسة مات ناعمة لساعات طويلة.',
      cost: 4.4, whole: 7.2, retail: 11.0, stock: 21, exp: '2028-01-25'
    }),
    makeSimpleProduct({
      id: 'p-body-01',
      sku: 'AX-BDY-250',
      name: 'لوشن مرطب للجسم بمسك الفانيليا واللوز الحلو 250مل',
      category: 'الوقاية والعناية',
      emoji: '🌸',
      desc: 'ترطيب سريع الامتصاص مع عطر ناعم ثابت يدوم طويلاً.',
      cost: 0, whole: 5.4, retail: 8.5, stock: 24, exp: '2028-09-12'
    })
  ];

  return [
    hairDyeProduct,
    shampooProduct,
    faceCreamProduct,
    lipstickProduct,
    oxidantProduct,
    ...moreProducts
  ];
}

const DEFAULT_CUSTOMERS = [
  {
    id: 'c-1',
    name: 'د. مازن الحلبي',
    shopName: 'صيدلية الشفاء المركزية',
    phone: '0933112233',
    shamCashAccount: 'SHAM-933112233',
    address: 'دمشق — شارع الحمرا، بناء الشفاء',
    location: { lat: 33.5138, lng: 36.2765, accuracy: 25, updatedAt: '2026-12-10' },
    tier: 'wholesale',
    balance: 196.2
  },
{
  id: 'c-2',
  name: 'سارة الأحمد',
  shopName: 'بوتيك سارة للعناية',
  phone: '0944556677',
  shamCashAccount: 'SHAM-944556677',
  address: 'دمشق — المزة أوتوستراد',
  location: { lat: 33.5015, lng: 36.2569, accuracy: 30, updatedAt: '2026-12-10' },
  tier: 'retail',
  balance: 0
},
{
  id: 'c-3',
  name: 'ندى الشامي',
  shopName: 'مركز لارين للتجميل',
  phone: '0955889900',
  shamCashAccount: '',
  address: 'دمشق — جرمانا، الشارع الرئيسي',
  location: { lat: 33.4867, lng: 36.3469, accuracy: 40, updatedAt: '2026-12-10' },
  tier: 'wholesale',
  balance: 420
}
];

export async function seedInitialData() {
  const alreadyV6 = localStorage.getItem(SEED_FLAG) === '1';
  const existingUsers = await getAll('users');
  const existingProducts = await getAll('products');
  const existingCustomers = await getAll('customers');
  const today = new Date().toISOString().slice(0, 10);

  if (existingUsers.length === 0) {
    const users = [
      { id: 'u-admin', name: 'المدير العام', username: 'admin', password: '1234', role: 'admin' },
      { id: 'u-warehouse', name: 'أمين المستودع', username: 'warehouse', password: '1234', role: 'warehouse' },
      { id: 'u-sales', name: 'مندوب المبيعات', username: 'sales', password: '1234', role: 'sales' },
      { id: 'u-accountant', name: 'المحاسب المالي', username: 'finance', password: '1234', role: 'accountant' },
      { id: 'u-cust-w', name: 'صيدلية الشفاء (جملة)', username: 'wholesale', password: '1234', role: 'customer', customerId: 'c-1' },
      { id: 'u-cust-r', name: 'سارة الأحمد (مفرق)', username: 'customer1', password: '1234', role: 'customer', customerId: 'c-2' }
    ];
    for (const u of users) await putRecord('users', u);
  }

  if (existingCustomers.length === 0) {
    for (const c of DEFAULT_CUSTOMERS) await putRecord('customers', c);
  } else if (!alreadyV6) {
    const defaultsById = new Map(DEFAULT_CUSTOMERS.map((c) => [c.id, c]));
    for (const c of existingCustomers) {
      const def = defaultsById.get(c.id);
      const patched = {
        ...c,
        shopName: c.shopName ?? def?.shopName ?? '',
        shamCashAccount: c.shamCashAccount ?? def?.shamCashAccount ?? '',
        address: c.address ?? def?.address ?? '',
        location: c.location ?? def?.location ?? null
      };
      await putRecord('customers', patched);
    }
  }

  if (existingProducts.length === 0) {
    const showcase = buildShowcaseProducts();
    for (const p of showcase) await putRecord('products', p);

    const existingOrders = await getAll('orders');
    if (existingOrders.length === 0) {
      const orders = [
        {
          id: 'ord-2001',
          orderNumber: 'AX-2026-2001',
          customerId: 'c-1',
          customerName: 'د. مازن الحلبي — صيدلية الشفاء المركزية',
          createdByUserId: 'u-sales',
          createdByRole: 'sales',
          createdBy: 'مندوب المبيعات',
          items: [
            {
              productId: 'p-dye-01',
              variantId: 'v-dye-1_0',
              sku: 'AX-DYE-1.0',
              name: 'صبغة الشعر الاحترافية activeX Color Cream 100مل',
              variantLabel: '1.0 أسود فاحم',
              qty: 12,
              unitPrice: 4.2,
              costPrice: 2.6
            },
            {
              productId: 'p-shp-01',
              variantId: 'v-shp-750-DN',
              sku: 'AX-SHP-750-DN',
              name: 'شامبو activeX الطبي المتخصص (أحجام وتركيبات متفاوتة)',
              variantLabel: 'كبير 750مل · ضد القشرة',
              qty: 10,
              unitPrice: 8.9,
              costPrice: 5.5
            }
          ],
          subtotal: 139.4,
          discount: 0,
          total: 139.4,
          status: 'delivered',
          paymentType: 'credit',
          shamCashAccount: '',
          shamCashTransferRef: '',
          notes: 'طلبية أسبوعية للصيدلية — تم تسجيلها عبر مندوب المبيعات',
          createdAt: today,
          synced: true
        }
      ];

      const stockMovements = [
        {
          id: 'mv-201',
          productId: 'p-dye-01',
          variantId: 'v-dye-1_0',
          sku: 'AX-DYE-1.0',
          productName: 'صبغة الشعر الاحترافية activeX Color Cream 100مل',
          variantLabel: '1.0 أسود فاحم',
          type: 'out',
          qty: 12,
          batchNumber: 'B26-D01',
          expiryDate: '2028-08-30',
          note: 'صرف للطلب AX-2026-2001',
          date: today
        },
        {
          id: 'mv-202',
          productId: 'p-shp-01',
          variantId: 'v-shp-750-DN',
          sku: 'AX-SHP-750-DN',
          productName: 'شامبو activeX الطبي المتخصص (أحجام وتركيبات متفاوتة)',
          variantLabel: 'كبير 750مل · ضد القشرة',
          type: 'in',
          qty: 26,
          batchNumber: 'B26-S750',
          expiryDate: '2028-05-15',
          note: 'توريد دفعة المستودع الرئيسي',
          date: today
        }
      ];

      const financeEntries = [
        {
          id: 'fin-201',
          type: 'income',
          category: 'مبيعات فواتير',
          amount: 139.4,
          relatedOrderId: 'AX-2026-2001',
          customerId: 'c-1',
          note: 'فاتورة جملة - صيدلية الشفاء (آجل)',
          date: today
        },
        {
          id: 'fin-202',
          type: 'expense',
          category: 'نقل وتوصيل',
          amount: 25,
          relatedOrderId: '',
          customerId: '',
          note: 'توصيل طلبات الأسبوع',
          date: today
        }
      ];

      for (const o of orders) await putRecord('orders', o);
      for (const m of stockMovements) await putRecord('stockMovements', m);
      for (const f of financeEntries) await putRecord('financeEntries', f);
    }
  } else {
    for (const raw of existingProducts) {
      if (!Array.isArray(raw.variants) || raw.variants.length === 0) {
        await putRecord('products', normalizeProduct(raw));
      }
    }
  }

  localStorage.setItem(SEED_FLAG, '1');
}

export async function resetToShowcaseData() {
  localStorage.removeItem(SEED_FLAG);
  for (const s of STORES) {
    await clearStore(s);
  }
  await seedInitialData();
}

export async function exportFullBackup() {
  const backup = { exportedAt: new Date().toISOString(), app: 'activeX-v7', data: {} };
  for (const storeName of STORES) {
    backup.data[storeName] = await getAll(storeName);
  }
  return backup;
}
