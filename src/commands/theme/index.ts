import { pluginLayoutError } from "../../core/plugin-layout.js";
import { constants } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Api } from "../../core/api.js";
import { loadConfig, saveConfig } from "../../core/config.js";
import { assertSafeTarget, DIRS, ignored, safeRelative, validateUpload } from "../../core/paths.js";
import { listingBody, missingForReview, readListingFolder, STARTER_LISTING } from "../../core/listing.js";
import { clean, print } from "../../core/output.js";
import { cartPageWarnings, productBuyBoxWarnings, templatePickerWarnings, pickerWarnings, validateLocales, validateSectionSchema } from "../../core/validate.js";

const API = "/api/developer/themes";
const FORBIDDEN = /<(?:script|form|input)\b|\bon\w+\s*=|\bstyle\s*=/i;

type LocalFile = { path: string; bytes: Buffer };

async function projectFiles(root = process.cwd()): Promise<LocalFile[]> {
  const patterns: string[] = [];
  for (const file of [".gitignore", ".mycatalogignore"]) {
    try {
      patterns.push(...(await readFile(join(root, file), "utf8")).split(/\r?\n/));
    } catch {
      // Ignore files are optional.
    }
  }

  const files: LocalFile[] = [];
  for (const directory of DIRS) { // a missing folder is fine (readdir falls back to [])
    for (const entry of await readdir(join(root, directory), { withFileTypes: true }).catch(() => [])) {
      const path = `${directory}/${entry.name}`;
      if (!entry.isFile() || ignored(path, patterns) || (directory === "templates" && !["templates/index.json", "templates/product.json"].includes(path)) || (directory === "config" && path !== "config/settings_schema.json")) {
        continue;
      }
      const safe = safeRelative(path);
      const bytes = await readFile(join(root, safe));
      validateUpload(safe, bytes.length);
      files.push({ path: safe, bytes });
    }
  }
  return files;
}

function requireIds(config: Awaited<ReturnType<typeof loadConfig>>) {
  if (!config.themeId || !config.versionId) {
    throw new Error("Set themeId and versionId in mycatalog.json. Run `mycatalog theme create <name>` for a new theme, or `mycatalog theme list` to find the IDs of an existing one.");
  }
  return { themeId: config.themeId, versionId: config.versionId };
}

function versionPath(themeId: string, versionId: string): string {
  return `${API}/${encodeURIComponent(themeId)}/versions/${encodeURIComponent(versionId)}`;
}

/** Create a minimal theme folder and identifier-only project configuration. */
export async function init(directory = "."): Promise<void> {
  const root = resolve(directory);
  for (const folder of DIRS) {
    await mkdir(join(root, folder), { recursive: true });
  }
  await writeFile(
    join(root, "sections/example.liquid"),
    `<section><h2>{{ section.settings.heading }}</h2></section>\n{% schema %}\n` +
      `{"name":"Example","settings":[{"id":"heading","type":"text","label":"Heading","default":"Hello"}]}\n{% endschema %}\n`,
  );
  await writeFile(join(root, "sections/cart.liquid"), `<section data-mc-behavior="cart-page" aria-label="Shopping cart">
  <h1>{{ section.settings.heading }}</h1>
  <a data-mc-cart-continue href="{{ routes.products_url }}">Continue shopping</a>
  <div data-mc-cart-loading role="status">Loading cart…</div>
  <p data-mc-cart-empty hidden>Your cart is empty.</p>
  <div data-mc-cart-content hidden>
    <p><span data-mc-cart-count></span> items</p>
    <button type="button" data-mc-cart-clear>Clear cart</button>
    <div data-mc-cart-items></div>
    <dl>
      <dt>Subtotal</dt><dd data-mc-cart-subtotal></dd>
      <dt>Savings</dt><dd data-mc-cart-savings></dd>
      <dt>Tax</dt><dd data-mc-cart-tax></dd>
      <dt>Included tax</dt><dd data-mc-cart-inclusive-tax></dd>
      <dt>Local delivery</dt><dd data-mc-cart-delivery-fee></dd>
      <dt>Total</dt><dd data-mc-cart-total></dd>
    </dl>
    <p data-mc-cart-shipping-note>Shipping and final prices calculated at checkout.</p>
    <div data-mc-cart-coupon>
      <span data-mc-cart-coupon-input></span>
      <button type="button" data-mc-cart-coupon-apply>Apply coupon</button>
      <button type="button" data-mc-cart-coupon-remove hidden>Remove coupon</button>
      <span data-mc-cart-coupon-code></span><span data-mc-cart-coupon-discount></span>
    </div>
    <p data-mc-cart-minimum-message hidden>Add <span data-mc-cart-remaining></span> more. Minimum: <span data-mc-cart-minimum></span>.</p>
    <a data-mc-cart-checkout aria-disabled="true">Checkout</a>
    <div data-mc-cart-help hidden></div>
  </div>
  <template data-mc-cart-item>
    <article>
      <a data-mc-cart-link><img data-mc-cart-image alt=""></a>
      <a data-mc-cart-link><span data-mc-cart-title></span></a>
      <p data-mc-cart-sku></p><p data-mc-cart-variant></p>
      <p data-mc-cart-delivery></p><div data-mc-cart-fields></div><p data-mc-cart-options></p>
      <del data-mc-cart-compare-at></del><span data-mc-cart-price></span>
      <button type="button" data-mc-cart-dec aria-label="Decrease quantity">−</button>
      <span data-mc-cart-quantity></span>
      <button type="button" data-mc-cart-inc aria-label="Increase quantity">+</button>
      <button type="button" data-mc-cart-remove>Remove</button>
    </article>
  </template>
  <p data-mc-cart-status role="status" aria-live="polite"></p>
</section>
{% schema %}
{"name":"Cart page","settings":[{"id":"heading","type":"text","label":"Heading","default":"Your cart"}]}
{% endschema %}
`);
  // Reserved product template; data-mc-buy-box keeps quantity rules, bulk discounts and line-item fields working.
  await writeFile(join(root, "sections/product.liquid"), `<section class="product">
  {% if product.images.first %}<img src="{{ product.images.first.src }}" alt="{{ product.images.first.alt }}" width="{{ product.images.first.width }}" height="{{ product.images.first.height }}">{% endif %}
  <h1>{{ product.title }}</h1>
  {% if product.price %}<p><span data-mc-money="{{ product.price.amount }}">{{ product.price.amount | money: product.price.currency }}</span></p>{% endif %}
  <div data-mc-buy-box></div>
  <div>{{ product.description }}</div>
</section>
{% schema %}
{"name":"Product page","settings":[]}
{% endschema %}
`);
  await writeFile(join(root, "templates/index.json"), '{\n  "sections": [\n    { "type": "example", "settings": { "heading": "Hello" } }\n  ]\n}\n');
  await writeFile(join(root, "locales/en.default.json"), '{"general":{"hello":"Hello"}}\n');
  await mkdir(join(root, "listing"), { recursive: true });
  await writeFile(join(root, "listing/listing.json"), STARTER_LISTING);
  await writeFile(join(root, "mycatalog.json"), '{\n  "themeId": "",\n  "versionId": "",\n  "storeId": ""\n}\n');
  await writeFile(join(root, ".mycatalogignore"), "# files not uploaded\n");
  console.log(`Initialized theme in ${clean(root)}`);
}

/** Check required folders, JSON, forbidden markup, animation prefixes, and byte limits locally. */
export async function check(): Promise<void> {
  const errors: string[] = [];
  for (const directory of ["sections"]) { // snippets, locales and assets are optional on the server
    try {
      if (!(await stat(directory)).isDirectory()) {
        errors.push(`Missing folder ${directory}/`);
      }
    } catch {
      errors.push(`Missing folder ${directory}/`);
    }
  }

  for (const file of await projectFiles()) {
    const text = file.bytes.toString("utf8");
    if (file.path.endsWith(".json")) {
      try {
        const parsed = JSON.parse(text);
        if (file.path.endsWith(".motion.json") && (!parsed || typeof parsed !== "object" || Array.isArray(parsed))) errors.push(`${file.path}: motion must be an object, e.g. { "preset": "fade-up" }`);
      } catch {
        errors.push(`${file.path}: invalid JSON`);
      }
    }
    if (FORBIDDEN.test(text)) {
      errors.push(`${file.path}: forbidden markup`);
    }
    if (file.path.endsWith(".css") && /@keyframes\s+(?!theme-)[\w-]+/i.test(text)) {
      errors.push(`${file.path}: @keyframes names must start with theme-`);
    }
  }
  const files = await projectFiles();
  const sectionHandles = new Set(files.filter((file) => file.path.startsWith("sections/") && file.path.endsWith(".liquid"))
    .map((file) => file.path.slice("sections/".length, -".liquid".length)));
  for (const file of files.filter((candidate) => candidate.path.startsWith("templates/"))) {
    try {
      const layout = JSON.parse(file.bytes.toString("utf8"));
      if (!layout || typeof layout !== "object" || Array.isArray(layout) || Object.keys(layout).some((key) => key !== "sections") || !Array.isArray(layout.sections)) throw new Error("must be an object containing only sections");
      if (layout.sections.length > 25) throw new Error("at most 25 sections are allowed");
      if (Buffer.byteLength(JSON.stringify(layout), 'utf8') > 64 * 1024) throw new Error("layout exceeds 64 KB");
      if (layout.sections.filter((section: any) => section?.type === '@plugin').length > 10) throw new Error("at most 10 plugin entries per layout");
      if (file.path === 'templates/product.json' && (layout.sections.filter((section: any) => section?.type === '@main').length !== 1 || layout.sections.find((section: any) => section?.type !== '@plugin')?.type !== '@main')) throw new Error("Product layout must start with @main exactly once (plugins may precede it)");
      layout.sections.forEach((section: any, index: number) => {
        if (section?.type === '@plugin') {
          const error = pluginLayoutError(section);
          if (error) throw new Error(`sections[${index}]: ${error}`);
          return;
        }
        if (!section || typeof section !== "object" || Array.isArray(section) || Object.keys(section).some((key) => !["type", "settings", "blocks", "width"].includes(key))) throw new Error(`sections[${index}] has invalid keys`);
        if (section.width !== undefined && section.width !== "full" && section.width !== "container") throw new Error(`sections[${index}].width must be "full" or "container"`);
        if (section.blocks !== undefined && (!Array.isArray(section.blocks) || section.blocks.some((block: any) => !block || typeof block.id !== "string" || !block.id))) throw new Error(`sections[${index}].blocks: every block needs a string id`);
        const sectionFile = files.find((candidate) => candidate.path === `sections/${section.type}.liquid`);
        if (sectionFile) {
          const { schema } = sectionPayload(sectionFile, files);
          for (const warning of templatePickerWarnings(schema, section)) console.warn(`Warning: ${file.path}: sections[${index}].${warning}`);
        }
        const reserved = ["header", "footer", "product", "collection", "catalog", "search", "collections", "categories", "catalogs", "cart-drawer", "cart"];
        if (section.type === "@main" && file.path === "templates/product.json") {
          if (Object.keys(section).some(key => key !== "type")) throw new Error("@main only accepts type");
        } else if (["@reviews", "@related"].includes(section.type) && file.path === "templates/product.json") {
          if (section.settings !== undefined || section.blocks !== undefined || section.width !== undefined) throw new Error(`${section.type} cannot have settings, blocks or width`);
        } else if (typeof section.type !== "string" || section.type.startsWith("@") || reserved.includes(section.type) || !sectionHandles.has(section.type)) {
          throw new Error(`unknown section handle ${String(section.type)}`);
        }
      });
    } catch (error) { errors.push(`${file.path}: ${error instanceof Error ? error.message : "invalid layout"}`); }
  }
  for (const file of files.filter((candidate) => candidate.path.startsWith("sections/") && candidate.path.endsWith(".liquid"))) {
    try {
      const { schema } = sectionPayload(file, files);
      for (const warning of [...cartPageWarnings(file.path.slice(9, -7), file.bytes.toString("utf8")), ...productBuyBoxWarnings(file.path.slice(9, -7), file.bytes.toString("utf8"))]) console.warn(`Warning: ${file.path}: ${warning}`);
      const error = validateSectionSchema(schema);
      if (error) errors.push(`${file.path}: ${error}`);
      else for (const warning of pickerWarnings(schema)) console.warn(`Warning: ${file.path}: ${warning}`);
    } catch (error) {
      errors.push(`${file.path}: ${error instanceof Error ? error.message : "invalid schema"}`);
    }
  }
  const localeFiles = files.filter((file) => file.path.startsWith("locales/"));
  if (localeFiles.length) {
    try {
      const error = validateLocales(localeBundle(localeFiles));
      if (error) errors.push(`locales/: ${error}`);
    } catch (error) {
      errors.push(`locales/: ${error instanceof Error ? error.message : "invalid locale bundle"}`);
    }
  }
  if (errors.length) {
    throw new Error(errors.join("\n"));
  }
  const { errors: listingProblems, images } = await readListingFolder("listing");
  const listingNote = listingProblems.length ? listingProblems : images.length ? [] : ["no banner image (listing/banner.png)"];
  for (const note of listingNote) console.warn(`Listing warning: ${clean(note)}`);
  console.log("Theme checks passed.");
}

async function confirmPush(): Promise<boolean> {
  if (!stdin.isTTY || !stdout.isTTY) {
    return false;
  }
  const readline = createInterface({ input: stdin, output: stdout });
  try {
    return /^y(es)?$/i.test((await readline.question("Continue? [y/N] ")).trim());
  } finally {
    readline.close();
  }
}

/** Upload validated theme files to a draft version after showing the full upload summary. */
export async function push(version?: string, yes = false, only?: Set<string>): Promise<void> {
  const ids = requireIds(await loadConfig());
  const api = await Api.fromStore();
  const all = await projectFiles();
  // A changed section .css re-uploads its .liquid; any locale change re-sends all locales (one request).
  const wanted = (path: string) => !only || only.has(path) ||
    (path.startsWith("templates/") && [...only].some((p) => p.startsWith("templates/"))) ||
    (path.endsWith(".liquid") && (only.has(path.replace(/\.liquid$/, ".css")) || only.has(path.replace(/\.liquid$/, ".motion.json")))) ||
    (path.startsWith("locales/") && [...only].some((p) => p.startsWith("locales/")));
  const files = all.filter((file) => wanted(file.path));
  const layouts = all.filter((file) => file.path.startsWith("templates/"));
  const selectedLayouts = layouts.filter((file) => !only || only.has(file.path) || files.some((candidate) => candidate.path.startsWith("sections/")));
  if (!files.length && !layouts.length) return;
  const selectedVersion = version || ids.versionId;
  console.log(`Uploading ${files.length} files to theme ${ids.themeId}, version ${selectedVersion}:\n` +
    files.map((file) => `  ${file.path} (${file.bytes.length} bytes)`).join("\n"));
  if (!yes && !await confirmPush()) {
    return;
  }

  const base = versionPath(ids.themeId, selectedVersion);
  for (const file of files) {
    if (file.path.startsWith("sections/")) {
      await pushSection(api, base, file, files);
    } else if (file.path.startsWith("snippets/")) {
      const saved = await api.request(`${base}/snippets`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: file.path.slice("snippets/".length).replace(/\.liquid$/, ""),
          source: file.bytes.toString("utf8"),
        }),
      });
      printServerWarnings(file.path, saved);
    } else if (file.path.startsWith("assets/")) {
      const form = new FormData();
      form.set("file", new Blob([new Uint8Array(file.bytes)]), file.path.slice("assets/".length));
      await api.request(`${base}/assets`, { method: "POST", body: form });
    }
  }
  const localeFiles = all.filter((file) => file.path.startsWith("locales/"));
  if (files.some((file) => file.path.startsWith("locales/"))) {
    await api.request(`${base}/locales`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locales: localeBundle(localeFiles) }),
    });
  }
  const settingsFile = files.find((file) => file.path === "config/settings_schema.json");
  if (settingsFile) {
    let schema: unknown;
    try { schema = JSON.parse(settingsFile.bytes.toString("utf8")); }
    catch { throw new Error("config/settings_schema.json is not valid JSON"); }
    await api.request(`${base}/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ schema }) });
  }
  if (selectedLayouts.length) {
    const layout: Record<string, unknown> = {};
    // The server replaces all layouts at once, so always send every local layout file, not only the changed one.
    for (const file of layouts) {
      try { layout[file.path.endsWith("index.json") ? "index" : "product"] = JSON.parse(file.bytes.toString("utf8")); }
      catch { throw new Error(`${file.path} is not valid JSON`); }
    }
    await api.request(`${base}/layout`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ layout }) });
  }
  console.log(`Uploaded ${files.length} files.`);
}

/** locales/<code>.json and locales/<code>.default.json → the platform's { default, locales } shape. */
export function localeBundle(files: { path: string; bytes: Buffer }[]): { default: string; locales: Record<string, unknown> } {
  const locales: Record<string, unknown> = {};
  let fallback: string | undefined;
  for (const file of files) {
    const match = /^locales\/(.+?)(\.default)?\.json$/.exec(file.path);
    if (!match) continue;
    try {
      locales[match[1]] = JSON.parse(file.bytes.toString("utf8"));
    } catch {
      throw new Error(`${file.path} is not valid JSON`);
    }
    if (match[2]) fallback = match[1];
  }
  const codes = Object.keys(locales);
  return { default: fallback ?? (codes.includes("en") ? "en" : codes[0]), locales };
}

async function pushSection(api: Api, base: string, file: LocalFile, files: LocalFile[]): Promise<void> {
  const name = file.path.slice("sections/".length);
  if (!name.endsWith(".liquid")) {
    return;
  }
  const { template, schema } = sectionPayload(file, files);
  const cssFile = files.find((candidate) => candidate.path === `sections/${name.replace(/\.liquid$/, ".css")}`);
  const motionFile = files.find((candidate) => candidate.path === `sections/${name.replace(/\.liquid$/, ".motion.json")}`);
  const saved = await api.request(`${base}/sections/${encodeURIComponent(name.replace(/\.liquid$/, ""))}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ template, schema, css: cssFile?.bytes.toString("utf8") ?? null, motion: motionFile ? JSON.parse(motionFile.bytes.toString("utf8")) : null }),
  });
  printServerWarnings(file.path, saved);
}

/** Prints up to 10 string warnings the server returned for a pushed file. */
export function printServerWarnings(path: string, saved: unknown): void {
  const warnings = (saved as { warnings?: unknown } | null)?.warnings;
  for (const warning of Array.isArray(warnings) ? warnings.slice(0, 10) : []) if (typeof warning === "string") console.warn(`Warning: ${path}: ${clean(warning)}`);
}

function sectionPayload(file: LocalFile, files: LocalFile[]): { template: string; schema: unknown } {
  const name = file.path.slice("sections/".length);
  const source = file.bytes.toString("utf8");
  const schemaMatch = /{%[-]?\s*schema\s*[-]?%}([\s\S]*?){%[-]?\s*endschema\s*[-]?%}/.exec(source);
  let template = source;
  let schema: unknown;
  if (schemaMatch) {
    template = (source.slice(0, schemaMatch.index) + source.slice(schemaMatch.index + schemaMatch[0].length)).trim() + "\n";
    schema = JSON.parse(schemaMatch[1]);
  } else {
    const sidecar = files.find((candidate) => candidate.path === `sections/${name.replace(/\.liquid$/, ".schema.json")}`);
    if (!sidecar) {
      throw new Error(`Missing schema for sections/${name}`);
    }
    schema = JSON.parse(sidecar.bytes.toString("utf8"));
  }
  return { template, schema };
}

/** List themes returned by the developer API. */
export async function list(): Promise<void> {
  print(await (await Api.fromStore()).request(API));
}

/** Pull safe theme section files and preserve local edits unless --force is supplied. */
export async function pull(version?: string, force = false): Promise<void> {
  const ids = requireIds(await loadConfig());
  const api = await Api.fromStore();
  const selectedVersion = version || ids.versionId;
  const base = versionPath(ids.themeId, selectedVersion);
  const root = process.cwd();
  const layouts = await api.request(`${base}/layout`);
  if (layouts.layout?.index || layouts.layout?.product) await mkdir(join(root, "templates"), { recursive: true });
  for (const name of ["index", "product"]) {
    if (layouts.layout?.[name]) await writePulledFile(root, `templates/${name}.json`, `${JSON.stringify(layouts.layout[name], null, 2)}\n`, force);
  }
  const response = await api.request(`${base}/sections`);
  for (const section of response.sections || []) {
    const path = `sections/${section.handle}.liquid`;
    const target = await assertSafeTarget(root, path);
    await mkdir(join(root, "sections"), { recursive: true });
    const data = await api.request(`${base}/sections/${encodeURIComponent(section.handle)}`);
    const stored = data.section;
    let content = stored?.template || "";
    if (stored?.schema) {
      content += `\n{% schema %}\n${JSON.stringify(stored.schema, null, 2)}\n{% endschema %}\n`;
    }
    await writePulledFile(root, path, content, force);
    if (stored?.css) {
      await writePulledFile(root, `sections/${section.handle}.css`, stored.css, force);
    }
    if (stored?.motion) {
      await writePulledFile(root, `sections/${section.handle}.motion.json`, `${JSON.stringify(stored.motion, null, 2)}\n`, force);
    }
  }

  const snippetList = await api.request(`${base}/snippets`);
  for (const snippet of snippetList.snippets || []) {
    const result = await api.request(`${base}/snippets?name=${encodeURIComponent(snippet.name)}`);
    await writePulledFile(root, `snippets/${snippet.name}.liquid`, result.source, force);
  }

  const assetList = await api.request(`${base}/assets`);
  for (const asset of assetList.assets || []) {
    if (assetList.base) {
      await assertSafeTarget(root, `assets/${asset.name}`);
      const response = await fetch(`${assetList.base}/${encodeURIComponent(asset.name)}`,
        { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) {
        throw new Error(`Could not download asset ${asset.name} (${response.status})`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > 2 * 1024 * 1024) throw new Error(`Asset ${asset.name} is over 2 MB`);
      await writePulledFile(root, `assets/${asset.name}`, bytes, force);
    }
  }
}

async function writePulledFile(root: string, path: string, contents: string | Buffer, force: boolean): Promise<void> {
  // The top folder is always one of ours (sections/, snippets/, ...); create it so pulls into a fresh folder work.
  await mkdir(join(root, path.split("/")[0]), { recursive: true });
  const target = await assertSafeTarget(root, path);
  try {
    const local = await readFile(target);
    if (!force && !local.equals(Buffer.isBuffer(contents) ? contents : Buffer.from(contents))) {
      throw new Error(`Refusing to overwrite changed ${path}; use --force`);
    }
    if (!force) {
      return;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  // O_NOFOLLOW: refuse a symlink swapped in after assertSafeTarget.
  await writeFile(target, contents, {
    flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    mode: 0o644,
  });
}

type StoreChoice = { id: string; name: string };

/** Resolve a menu answer (1-based number or exact store ID) to a store ID, or undefined if invalid. */
export function pickStore(stores: StoreChoice[], answer: string): string | undefined {
  const value = answer.trim();
  const index = /^\d+$/.test(value) ? Number(value) - 1 : -1;
  return stores[index]?.id ?? stores.find((s) => s.id === value)?.id;
}

/** Ask which owned store to preview on; one store is chosen automatically. */
export async function selectStore(api: Api): Promise<string> {
  const me = await api.request("/api/cli/me");
  const stores: StoreChoice[] = Array.isArray(me.stores) ? me.stores.filter((s: any) => typeof s?.id === "string") : [];
  if (stores.length === 0) throw new Error("You don't own any stores. Create one in the dashboard, then try again.");
  if (stores.length === 1) {
    console.log(`Using store ${clean(String(stores[0].name))} (${clean(stores[0].id)})`);
    return stores[0].id;
  }
  stores.forEach((s, i) => console.log(`  ${i + 1}) ${clean(String(s.name))}  ${clean(s.id)}`));
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("Provide --store or set storeId in mycatalog.json");
  const readline = createInterface({ input: stdin, output: stdout });
  try {
    const id = pickStore(stores, await readline.question(`Choose a store [1-${stores.length}]: `));
    if (!id) throw new Error("Invalid choice. Run again, or pass --store <id>.");
    console.log(`Tip: set "storeId": "${clean(id)}" in mycatalog.json to skip this question.`);
    return id;
  } finally {
    readline.close();
  }
}

/** Print a preview URL for the configured draft and an explicitly selected owned store. */
export async function preview(store?: string): Promise<void> {
  const config = await loadConfig();
  const ids = requireIds(config);
  const api = await Api.fromStore();
  const storeId = store || config.storeId || await selectStore(api);
  const response = await api.request(
    `${versionPath(ids.themeId, ids.versionId)}/preview`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeId }),
    },
  ).catch((error: Error) => {
    if (!/\(404\)|not found/i.test(error.message)) throw error;
    throw new Error(`${error.message}. Check mycatalog.json: storeId must be a store ID from \`mycatalog whoami\` (not a slug such as "my-store") for a store you own, and themeId/versionId must come from \`mycatalog theme list\`.`);
  });
  if (typeof response.url !== "string") {
    throw new Error("Preview response did not include a URL");
  }
  console.log(clean(response.url));
}

/** Push once and debounce subsequent file changes into draft uploads. */
export async function dev(store?: string): Promise<void> {
  await push(undefined, true);
  await preview(store);
  const { watch } = await import("node:fs");
  let timer: NodeJS.Timeout | undefined;
  const changed = new Set<string>();
  watch(process.cwd(), { recursive: true }, (_event, name) => {
    if (!name) {
      return;
    }
    try { safeRelative(String(name)); } catch { return; }
    changed.add(String(name).split("\\").join("/"));
    clearTimeout(timer);
    timer = setTimeout(() => {
      const batch = new Set(changed);
      changed.clear();
      void push(undefined, true, batch).catch((error: unknown) => {
        console.error(clean(error instanceof Error ? error.message : error));
      });
    }, 400);
  });
  console.log("Watching theme files. Press Ctrl+C to stop.");
}

const VALID_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Create a theme and its 1.0.0 draft, and save both IDs to mycatalog.json. */
export async function create(name?: string): Promise<void> {
  const config = await loadConfig();
  if (config.themeId && config.versionId) throw new Error("mycatalog.json already points at a theme. Create a new folder with `mycatalog theme init` first.");
  const api = await Api.fromStore();
  let themeId = config.themeId;
  if (!themeId) {
    const title = name?.trim() ?? "";
    if (title.length < 2 || title.length > 60) throw new Error("Give the theme a name of 2 to 60 characters: mycatalog theme create \"My theme\"");
    const result = await api.request(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: title, category: "OTHER", description: "", liquidDraft: true }) });
    themeId = result.theme?.id;
    if (typeof themeId !== "string" || !VALID_ID.test(themeId)) throw new Error("Theme response did not include a valid ID");
    // Saved before the draft so a failed draft request can be retried without a second theme.
    await saveConfig({ ...config, themeId });
    console.log(`Created theme ${clean(title)}: ${clean(themeId)}`);
  }
  const draft = await api.request(`${API}/${encodeURIComponent(themeId)}/versions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: "1.0.0", emptyLiquidDraft: true }) });
  const versionId = draft.version?.id;
  if (typeof versionId !== "string" || !VALID_ID.test(versionId)) throw new Error("Version response did not include a valid ID");
  await saveConfig({ ...config, themeId, versionId });
  console.log(`Created draft 1.0.0: ${clean(versionId)}. Saved both IDs in mycatalog.json; run mycatalog theme push next.`);
}

/** Copy a version into a draft and point subsequent uploads at it. */
export async function version(value: string, from?: string): Promise<void> {
  if (!/^\d+\.\d+\.\d+$/.test(value ?? "")) throw new Error("Use a version like 1.0.0");
  const config = await loadConfig();
  const ids = requireIds({ ...config, versionId: from || config.versionId });
  const result = await (await Api.fromStore()).request(`${versionPath(ids.themeId, ids.versionId)}/duplicate`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: value }),
  });
  if (typeof result.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(result.id)) throw new Error("Version response did not include a valid ID");
  console.log(`Created version ${clean(value)}: ${clean(result.id)}`);
  await saveConfig({ ...config, versionId: result.id });
  if (result.assetCopyFailed?.length) console.warn(`Asset copies failed: ${clean(result.assetCopyFailed.join(", "))}. Upload these assets before submitting.`);
}

/** Upload listing text and images from ./listing; images are replaced, never duplicated. */
export async function listing(dryRun = false): Promise<void> {
  const { listing: data, images, errors } = await readListingFolder("listing");
  if (errors.length || !data) throw new Error(errors.map(clean).join("\n"));
  const { themeId } = await loadConfig();
  if (!themeId) throw new Error("Set themeId in mycatalog.json");
  const base = `${API}/${encodeURIComponent(themeId)}`;
  if (dryRun) {
    console.log(`Dry run: would save the listing text and replace images with ${images.length} file(s): ${images.map((i) => clean(i.name)).join(", ") || "none"}`);
    return;
  }
  const api = await Api.fromStore();
  await api.request(base, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(listingBody(data)) });
  console.log("Saved listing text.");
  if (!images.length) return console.log("No images in listing/, existing images left as they are.");
  const old: string[] = (await api.request(base)).screenshotUrls ?? [];
  const remove = (urls: string[]) => urls.reduce((p, url) => p.then(() => api.request(`${base}/screenshots?url=${encodeURIComponent(url)}`, { method: "DELETE" })), Promise.resolve());
  // Make room first only when the new set would not fit next to the old one.
  if (old.length + images.length > 8) await remove(old);
  const form = new FormData();
  for (const image of images) form.append("files", new Blob([new Uint8Array(image.bytes)], { type: image.type }), image.name);
  await api.request(`${base}/screenshots`, { method: "POST", body: form });
  if (old.length + images.length <= 8) await remove(old);
  console.log(`Uploaded ${images.length} image(s); the first is the marketplace cover.`);
}

/** Send a first publish request for an unapproved theme, or submit a version of an approved one. */
export async function submit(version?: string, changelog?: string): Promise<void> {
  if (changelog !== undefined && changelog.length > 500) throw new Error("Changelog must be at most 500 characters");
  const config = await loadConfig();
  if (!config.themeId) throw new Error("Set themeId in mycatalog.json");
  const api = await Api.fromStore();
  const base = `${API}/${encodeURIComponent(config.themeId)}`;
  const current = await api.request(base);
  if (current.status !== "APPROVED") {
    if (current.status !== "DRAFT" && current.status !== "REJECTED") throw new Error(`A theme in ${clean(current.status)} cannot be submitted`);
    const missing = missingForReview(current);
    if (missing.length) throw new Error(`Listing is incomplete. Missing:\n- ${missing.join("\n- ")}\nRun mycatalog theme listing first.`);
    await api.request(`${base}/status`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "REVIEW" }) });
    console.log("Submitted the theme for its first marketplace review.");
    return;
  }
  const ids = requireIds({ ...config, ...(version ? { versionId: version } : {}) });
  await api.request(`${versionPath(ids.themeId, ids.versionId)}/submit`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ changelog }),
  });
  console.log(`Submitted version ${clean(ids.versionId)} for review.`);
}
