/** Warn about catalog picks in portable layout files. */
export function templatePickerWarnings(schema: unknown, content: unknown): string[] {
  if (!isObj(schema) || !Array.isArray(schema.settings) || !isObj(content)) return [];
  const check = (fields: unknown[], values: unknown, path: string): string[] => {
    if (!isObj(values)) return [];
    return fields.flatMap((field) => {
      if (!isObj(field) || !['product', 'product_list', 'collection', 'collection_list', 'category'].includes(String(field.type))) return [];
      const value = values[String(field.id)];
      if (!(Array.isArray(value) ? value.length : value)) return [];
      return [`${path}.${field.id}: these ids belong to your store and will be removed on install; leave picks empty and let merchants choose.`];
    });
  };
  return [
    ...check(schema.settings, content.settings, 'settings'),
    ...(Array.isArray(content.blocks) ? content.blocks : []).flatMap((block: unknown, i: number) => {
      if (!isObj(block)) return [];
      const type = (Array.isArray(schema.blocks) ? schema.blocks : []).find((type: unknown) => isObj(type) && type.type === block.type);
      return isObj(type) && Array.isArray(type.settings) ? check(type.settings, block.settings, `blocks[${i}].settings`) : [];
    }),
  ];
}

/** Advisory only: catalog references should use merchant pickers. */
export function pickerWarnings(schema: unknown): string[] {
  if (!isObj(schema) || !Array.isArray(schema.settings)) return [];
  const fields = [
    ...schema.settings.map((field: unknown, i: number) => ({ field, path: `settings[${i}]` })),
    ...(Array.isArray(schema.blocks) ? schema.blocks : []).flatMap((block: unknown, i: number) => isObj(block) && Array.isArray(block.settings) ? block.settings.map((field: unknown, j: number) => ({ field, path: `blocks[${i}].settings[${j}]` })) : []),
  ];
  return fields.flatMap(({ field, path }) => {
    if (!isObj(field) || (field.type !== "text" && field.type !== "textarea")) return [];
    const hint = `${field.id} ${field.label}`;
    const kind = /(?:^|[^a-z])(product|collection|category)(?:[^a-z]|$)/i.exec(hint)?.[1]?.toLowerCase();
    if (!/(?:^|[_\s-])id(?=$|[^a-z0-9])/i.test(hint) && !(kind && /(?:^|[_\s-])handle(?=$|[^a-z0-9])/i.test(hint))) return [];
    return [`${path} (${field.id}): use the ${kind ?? "product, collection or category"} picker type instead of a ${field.type} field for catalog IDs or handles.`];
  });
}

const MAX_SETTINGS = 40;
const MAX_SCHEMA_BYTES = 32 * 1024;
const ID_RE = /^[a-z][a-z0-9_]{0,39}$/;
const REF_RE = /^[A-Za-z0-9_-]{1,40}$/;
const METAFIELD_RE = /^[a-z0-9_]{1,40}(\.[a-z0-9_]{1,40})?$/;
const COMMON_KEYS = ["id", "type", "label", "default"];
const EXTRA_KEYS: Record<string, string[]> = {
  text: ["max"], textarea: ["max"], number: ["min", "max"], checkbox: [], select: ["options"], color: [], image: [],
  collection: [], product: [], category: [], link: [], product_list: ["max"], metafield_key: ["max"],
};
const isObj = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const strLen = (value: unknown, min: number, max: number): value is string => typeof value === "string" && value.length >= min && value.length <= max;

function checkField(raw: unknown, path: string, seen: Set<string>): string | null {
  if (!isObj(raw)) return `${path}: must be an object`;
  const type = raw.type;
  if (typeof type !== "string" || !Object.hasOwn(EXTRA_KEYS, type)) return `${path}.type: unknown type`;
  const allowed = [...COMMON_KEYS, ...EXTRA_KEYS[type]];
  for (const key of Object.keys(raw)) if (!allowed.includes(key)) return `${path}.${key}: unknown key for type ${type}`;
  if (typeof raw.id !== "string" || !ID_RE.test(raw.id)) return `${path}.id: must match ${ID_RE}`;
  if (seen.has(raw.id)) return `${path}.id: duplicate id \"${raw.id}\"`;
  seen.add(raw.id);
  if (!strLen(raw.label, 1, 80)) return `${path}.label: 1-80 characters required`;
  const cap = type === "text" ? 500 : type === "textarea" ? 5000 : type === "product_list" ? 24 : type === "metafield_key" ? 8 : 0;
  if (raw.max !== undefined && type !== "number" && !(Number.isInteger(raw.max) && (raw.max as number) >= 1 && (raw.max as number) <= cap)) return `${path}.max: integer 1-${cap} required`;
  if (type === "number") {
    if (!finite(raw.min) || !finite(raw.max)) return `${path}: number needs finite min and max`;
    if (raw.min > raw.max) return `${path}.min: must be <= max`;
  }
  if (type === "select") {
    if (!Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > 30) return `${path}.options: 1-30 options required`;
    const values = new Set<string>();
    for (let i = 0; i < raw.options.length; i++) {
      const option = raw.options[i];
      if (!isObj(option) || Object.keys(option).some((key) => key !== "value" && key !== "label")) return `${path}.options[${i}]: only value and label allowed`;
      if (!strLen(option.value, 1, 60) || !strLen(option.label, 1, 80)) return `${path}.options[${i}]: value (1-60) and label (1-80) required`;
      if (values.has(option.value)) return `${path}.options[${i}].value: duplicate \"${option.value}\"`;
      values.add(option.value);
    }
  }
  const valueError = (value: unknown): string | null => {
    switch (type) {
      case "text": return typeof value === "string" && value.trim().length <= (raw.max as number | undefined ?? 500) && !/[\u0000-\u001f\u007f]/.test(value.trim()) ? null : "Invalid input";
      case "textarea": return typeof value === "string" && value.trim().length <= (raw.max as number | undefined ?? 5000) && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value.trim()) ? null : "Invalid input";
      case "number": return finite(value) && value >= (raw.min as number) && value <= (raw.max as number) ? null : "Too small: expected number to be >= " + raw.min;
      case "checkbox": return typeof value === "boolean" ? null : "Invalid input";
      case "select": return raw.options instanceof Array && raw.options.some((option) => isObj(option) && option.value === value) ? null : "Invalid option";
      case "color": return typeof value === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? null : "Invalid string: must match pattern /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i";
      case "image": return typeof value === "string" && (value === "" || (/^(?![a-z][a-z0-9+.-]*:|\/\/|\\)/i.test(value.trim()) && !/[?#\\\0-\x1f]/.test(value.trim()) && !value.trim().split("/").includes(".."))) ? null : "Use a store upload path";
      case "link": return typeof value === "string" && value.trim().length <= 2048 && (value === "" || (value.startsWith("/") && !value.startsWith("//") && !/[\\\u0000-\u001f]/.test(value) || /^https:\/\//i.test(value) && !/[\\\u0000-\u001f]/.test(value))) ? null : "Use a store path or an https link";
      case "product": case "collection": case "category": return typeof value === "string" && REF_RE.test(value) ? null : "Invalid id";
      case "product_list": return Array.isArray(value) && value.length <= (raw.max as number | undefined ?? 24) && value.every((item) => typeof item === "string" && REF_RE.test(item)) ? null : "Invalid input";
      case "metafield_key": return Array.isArray(value) && value.length <= (raw.max as number | undefined ?? 8) && value.every((item) => typeof item === "string" && METAFIELD_RE.test(item)) ? null : "Invalid input";
      default: return "Invalid input";
    }
  };
  if (raw.default !== undefined) {
    const error = valueError(raw.default);
    if (error) return `${path}.default: ${error}`;
  }
  return null;
}

export function validateSectionSchema(schema: unknown): string | null {
  if (!isObj(schema)) return "schema: must be an object";
  for (const key of Object.keys(schema)) if (!["name", "settings", "max_blocks", "blocks"].includes(key)) return `${key}: unknown key`;
  if (!strLen(schema.name, 1, 80)) return "name: 1-80 characters required";
  if (!Array.isArray(schema.settings) || schema.settings.length > MAX_SETTINGS) return `settings: array of at most ${MAX_SETTINGS} required`;
  const maxBlocks = schema.max_blocks === undefined ? 16 : schema.max_blocks;
  if (!Number.isInteger(maxBlocks) || (maxBlocks as number) < 1 || (maxBlocks as number) > 50) return "max_blocks: integer 1-50 required";
  if (schema.blocks !== undefined && (!Array.isArray(schema.blocks) || schema.blocks.length > 10)) return "blocks: array of at most 10 types required";
  let json: string;
  try { json = JSON.stringify(schema); } catch { return "schema: not serializable"; }
  if (Buffer.byteLength(json, "utf8") > MAX_SCHEMA_BYTES) return "schema: larger than 32 KB";
  const seen = new Set<string>();
  for (let i = 0; i < schema.settings.length; i++) {
    const error = checkField(schema.settings[i], `settings[${i}]`, seen);
    if (error) return error;
  }
  const types = new Set<string>();
  for (let i = 0; i < (Array.isArray(schema.blocks) ? schema.blocks.length : 0); i++) {
    const block = schema.blocks![i];
    const path = `blocks[${i}]`;
    if (!isObj(block)) return `${path}: must be an object`;
    for (const key of Object.keys(block)) if (!["type", "name", "limit", "settings"].includes(key)) return `${path}.${key}: unknown key`;
    if (typeof block.type !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(block.type)) return `${path}.type: invalid block type`;
    if (types.has(block.type)) return `${path}.type: duplicate block type`;
    types.add(block.type);
    if (!strLen(block.name, 1, 80)) return `${path}.name: 1-80 characters required`;
    if (!Array.isArray(block.settings) || block.settings.length > MAX_SETTINGS) return `${path}.settings: array of at most ${MAX_SETTINGS} required`;
    if (block.limit !== undefined && (!Number.isInteger(block.limit) || (block.limit as number) < 1 || (block.limit as number) > (maxBlocks as number))) return `${path}.limit: integer 1-${maxBlocks} required`;
    const ids = new Set<string>();
    for (let j = 0; j < block.settings.length; j++) {
      const error = checkField(block.settings[j], `${path}.settings[${j}]`, ids);
      if (error) return error;
    }
  }
  return null;
}

const MAX_LOCALES = 10;
const MAX_LOCALE_BYTES = 64 * 1024;
const MAX_DEPTH = 5;
const CODE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
const KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

function checkLocaleTree(value: unknown, depth: number): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "Each locale must be a JSON object";
  if (depth > MAX_DEPTH) return `Keys can nest at most ${MAX_DEPTH} levels`;
  for (const [key, item] of Object.entries(value)) {
    if (!KEY_RE.test(key) || key === "__proto__") return `Invalid key \"${key.slice(0, 40)}\": use letters, digits, _ and -`;
    if (typeof item === "string") continue;
    const error = checkLocaleTree(item, depth + 1);
    if (error) return error;
  }
  return null;
}

export function validateLocales(bundle: unknown): string | null {
  if (!isObj(bundle) || typeof bundle.default !== "string" || !bundle.locales || typeof bundle.locales !== "object" || Array.isArray(bundle.locales)) return 'Expected { "default": "en", "locales": { "en": { ... } } }';
  const locales = bundle.locales as Record<string, unknown>;
  const codes = Object.keys(locales);
  if (codes.length > MAX_LOCALES) return `At most ${MAX_LOCALES} locales`;
  if (!codes.includes(bundle.default)) return "The default language must have a locale";
  for (const code of codes) {
    if (!CODE_RE.test(code)) return `Invalid language code \"${code.slice(0, 20)}\"`;
    const error = checkLocaleTree(locales[code], 1);
    if (error) return `${code}: ${error}`;
    if (JSON.stringify(locales[code]).length > MAX_LOCALE_BYTES) return `${code}: locale is over 64 KB`;
  }
  return null;
}

/** Without the slot, products that need platform buy controls silently use the built-in product page. */
export function productBuyBoxWarnings(handle: string, template: string): string[] {
  return handle === "product" && !/\bdata-mc-buy-box(?=[\s=>])/i.test(template)
    ? ["no <div data-mc-buy-box></div>: products with a minimum or step quantity, bulk discounts, line-item fields or local delivery will use the built-in product page"]
    : [];
}

export function cartPageWarnings(handle: string, template: string): string[] {
  if (handle !== 'cart') return [];
  const required: [string, RegExp][] = [
    ['data-mc-behavior="cart-page"', /\bdata-mc-behavior\s*=\s*["']cart-page["']/i],
    ['data-mc-cart-items', /\bdata-mc-cart-items(?=[\s=>])/i],
    ['template[data-mc-cart-item]', /<template\b[^>]*\bdata-mc-cart-item(?=[\s=>])/i],
    ['data-mc-cart-checkout', /\bdata-mc-cart-checkout(?=[\s=>])/i],
  ];
  return required.filter(([, pattern]) => !pattern.test(template)).map(([hook]) => `Cart page is missing ${hook}`);
}
