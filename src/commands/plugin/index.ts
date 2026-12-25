import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { checkManifest, checkProjectFiles, type PluginIssue } from "../../core/plugin-check.js";
import { print } from "../../core/output.js";
import { Api } from "../../core/api.js";
import { loadConfig, saveConfig, type ProjectConfig } from "../../core/config.js";
import { selectStore } from "../theme/index.js";
import { pluginTemplate } from "./template.js";

const NAME = /^[a-z0-9][a-z0-9-]{1,49}$/;

/** Scaffold a starter plugin into an empty or new folder; never overwrites files. */
export async function init(directory?: string): Promise<void> {
  if (!directory) throw new Error("Usage: mycatalog plugin init <directory>");
  const root = resolve(directory);
  const name = basename(root);
  if (!NAME.test(name)) throw new Error("Folder name must be lowercase letters, numbers and dashes (2-50 chars)");
  await mkdir(root, { recursive: true });
  if ((await readdir(root)).some((entry) => entry !== ".git" && entry !== ".DS_Store")) throw new Error(`${root} is not empty`);
  for (const [file, content] of Object.entries(pluginTemplate(name))) {
    await writeFile(join(root, file), content, { flag: "wx" });
  }
  print(`Created plugin ${name} in ${root}\nNext: cd ${directory} && npm test && npm run dev`);
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/** Validate manifest.json and the folder against the plugin guides. Exit code 1 on errors. */
export async function check(production: boolean, json: boolean): Promise<void> {
  const root = process.cwd();
  const issues: PluginIssue[] = [];
  const manifestText = await readText(join(root, "manifest.json"));
  if (manifestText === null) issues.push({ level: "error", message: "manifest.json not found (run inside the plugin folder)" });
  else {
    try {
      issues.push(...checkManifest(JSON.parse(manifestText), production));
    } catch {
      issues.push({ level: "error", message: "manifest.json is not valid JSON" });
    }
  }
  const packageText = await readText(join(root, "package.json"));
  let packageJson: Record<string, unknown> | null = null;
  try {
    packageJson = packageText ? JSON.parse(packageText) : null;
  } catch {
    issues.push({ level: "error", message: "package.json is not valid JSON" });
  }
  issues.push(
    ...checkProjectFiles({
      names: await readdir(root),
      gitignore: (await readText(join(root, ".gitignore"))) ?? "",
      dockerfile: await readText(join(root, "Dockerfile")),
      packageJson,
    }),
  );

  const errors = issues.filter((issue) => issue.level === "error").length;
  if (json) print({ ok: errors === 0, issues }, true);
  else print(issues.length ? issues.map((i) => `${i.level === "error" ? "✗" : "!"} ${i.message}`).join("\n") : "✓ Plugin checks passed");
  if (errors) process.exitCode = 1;
}

// ---- Remote commands (developer plugin API, see docs/theme-dev-tools/plugin-cli-plan.md) ----

const API = "/api/developer/plugins";
const VALID_ID = /^[A-Za-z0-9_-]{1,128}$/;
const JSON_HEADERS = { "content-type": "application/json" };

function id(value: unknown, what: string): string {
  if (typeof value !== "string" || !VALID_ID.test(value)) throw new Error(`${what} response did not include a valid ID`);
  return value;
}

function requirePlugin(config: ProjectConfig): { pluginId: string; pluginVersionId: string } {
  if (!config.pluginId || !config.pluginVersionId) throw new Error("mycatalog.json has no pluginId/pluginVersionId. Run mycatalog plugin create <name> --url <app URL> first.");
  return { pluginId: config.pluginId, pluginVersionId: config.pluginVersionId };
}

/** App URL the platform will call: https, or http only on loopback for local development. */
export function appUrl(value: unknown): string {
  if (typeof value !== "string" || !value) throw new Error("Pass your plugin's public URL with --url https://…");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("--url is not a valid URL");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.username || url.password || url.search || url.hash) throw new Error("--url must be a plain origin or path, without credentials, query or fragment");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new Error("--url must use https (http is allowed only for localhost)");
  return url.href.replace(/\/$/, "");
}

/** Read manifest.json, fill {{APP_URL}} and stop on local errors before anything is uploaded. */
export async function readManifest(url: string, root = process.cwd()): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(join(root, "manifest.json"), "utf8");
  } catch {
    throw new Error("manifest.json not found (run inside the plugin folder)");
  }
  let manifest: unknown;
  try {
    // JSON.stringify keeps the URL a valid JSON string value.
    manifest = JSON.parse(text.split("{{APP_URL}}").join(JSON.stringify(url).slice(1, -1)));
  } catch {
    throw new Error("manifest.json is not valid JSON");
  }
  const errors = checkManifest(manifest).filter((issue) => issue.level === "error");
  if (errors.length) throw new Error(`manifest.json has errors:\n${errors.map((e) => `  ✗ ${e.message}`).join("\n")}`);
  return manifest as Record<string, unknown>;
}

/** The admin launch and webhooks need the app secret; the CLI never creates or shows it (portal re-confirms identity). */
async function secretHint(api: Api, pluginId: string): Promise<string> {
  const result = await api.request(`${API}/${encodeURIComponent(pluginId)}`).catch(() => null);
  if (!result?.plugin || result.plugin.hasSecret) return "";
  return `\nNext: generate the app secret at ${result.plugin.settingsUrl ?? "the developer portal (App settings)"}\n      and put it in .env as APP_SECRETS. Until then the admin screen and webhooks cannot be verified.`;
}

export async function list(json: boolean): Promise<void> {
  const api = await Api.fromStore();
  const result = await api.request(API);
  if (json) return print(result, true);
  const plugins = Array.isArray(result.plugins) ? result.plugins : [];
  if (!plugins.length) return print("No plugins yet. Run mycatalog plugin create <name> --url <app URL>.");
  print(plugins.map((p: any) => `${p.name} (${p.slug}) ${p.status} ${p.id}\n${(p.versions ?? []).map((v: any) => `  ${v.version} ${v.status} ${v.id}`).join("\n")}`).join("\n"));
}

/** Register the plugin from manifest.json and save its IDs in mycatalog.json. */
export async function create(name: string, url: unknown): Promise<void> {
  const config = await loadConfig();
  if (config.pluginId) throw new Error("mycatalog.json already points at a plugin. Use mycatalog plugin push.");
  const title = name.trim();
  if (title.length < 2 || title.length > 60) throw new Error('Give the plugin a name of 2 to 60 characters: mycatalog plugin create "My plugin" --url https://…');
  const base = appUrl(url);
  const manifest = await readManifest(base);
  const api = await Api.fromStore();
  const result = await api.request(API, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ name: title, appUrl: base, manifest }) });
  const pluginId = id(result.plugin?.id, "Plugin");
  const pluginVersionId = id(result.version?.id, "Version");
  await saveConfig({ ...config, pluginId, pluginVersionId });
  print(`Created plugin ${title} (${pluginId}) with draft ${result.version?.version ?? ""}. Saved IDs in mycatalog.json.${await secretHint(api, pluginId)}`);
}

/** Upload manifest.json to the current DRAFT version. Removing scopes needs --yes. */
export async function push(url: unknown, yes: boolean): Promise<void> {
  const ids = requirePlugin(await loadConfig());
  const base = appUrl(url);
  const manifest = await readManifest(base);
  const api = await Api.fromStore();
  await api.request(`${API}/${encodeURIComponent(ids.pluginId)}/versions/${encodeURIComponent(ids.pluginVersionId)}/manifest`, {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify({ appUrl: base, manifest, confirmRemovals: yes }),
  }).catch((error: Error) => {
    // Only the scope-removal refusal can be fixed with --yes.
    const removal = !yes && /confirm removed/i.test(error.message);
    throw new Error(`${error.message}${removal ? "\nRun again with --yes to confirm removing these permissions or webhooks." : ""}`);
  });
  print(`Manifest saved to draft ${ids.pluginVersionId}.`);
}

/** Start a new DRAFT version from manifest.json and point mycatalog.json at it. */
export async function version(value: string | undefined, url: unknown, changelog?: string): Promise<void> {
  if (!/^\d+\.\d+\.\d+$/.test(value ?? "")) throw new Error("Use a version like 1.0.1");
  const config = await loadConfig();
  const { pluginId } = requirePlugin(config);
  const base = appUrl(url);
  const manifest = await readManifest(base);
  const api = await Api.fromStore();
  const result = await api.request(`${API}/${encodeURIComponent(pluginId)}/versions`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ version: value, appUrl: base, manifest, ...(changelog ? { changelog } : {}) }),
  });
  const pluginVersionId = id(result.version?.id, "Version");
  await saveConfig({ ...config, pluginVersionId });
  print(`Created draft ${value} (${pluginVersionId}). Saved in mycatalog.json.`);
}

/** Push the manifest, install the draft on one of your stores and print where to open it. */
export async function dev(url: unknown, store: string | undefined, yes: boolean, json: boolean, confirmPriceWrite = false): Promise<void> {
  await push(url, yes);
  const config = await loadConfig();
  const ids = requirePlugin(config);
  const api = await Api.fromStore();
  const storeId = store || config.storeId || await selectStore(api);
  const result = await api.request(`${API}/${encodeURIComponent(ids.pluginId)}/install`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ storeId, versionId: ids.pluginVersionId, priceWriteConfirmed: confirmPriceWrite }),
  });
  if (json) return print(result, true);
  print(`Installed on store ${storeId} (development).\nAdmin:      ${result.adminUrl ?? "-"}\nStorefront: ${result.storefrontUrl ?? "-"}${await secretHint(api, ids.pluginId)}`);
}

export async function submit(versionId?: string): Promise<void> {
  const ids = requirePlugin(await loadConfig());
  const api = await Api.fromStore();
  const result = await api.request(`${API}/${encodeURIComponent(ids.pluginId)}/submit`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ versionId: versionId || ids.pluginVersionId }),
  });
  print(`Submitted for review. Status: ${result.plugin?.status ?? "submitted"}`);
}

const LISTING_TEXT = ["name", "shortDescription", "description", "icon", "iconColor", "category", "pricingType", "developerName", "supportUrl", "privacyPolicyUrl", "termsUrl"] as const;
const LISTING_LISTS = ["screenshots", "features", "changelog"] as const;

/** Validate listing/listing.json locally; only known fields, right types, https links. */
export function pluginListingErrors(input: unknown): string[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return ["listing.json must be a JSON object"];
  const errors: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if ((LISTING_TEXT as readonly string[]).includes(key)) {
      if (typeof value !== "string" || value.length > 5000) errors.push(`${key} must be text (max 5000 characters)`);
      else if (/Url$/.test(key) && value && !/^https:\/\//.test(value)) errors.push(`${key} must start with https://`);
    } else if ((LISTING_LISTS as readonly string[]).includes(key)) {
      if (!Array.isArray(value) || value.length > 20 || value.some((item) => typeof item !== "string" || item.length > 500)) errors.push(`${key} must be a list of up to 20 short texts`);
    } else if (key !== "descriptionJson") errors.push(`unknown field: ${key}`);
  }
  const name = (input as Record<string, unknown>).name;
  if (name !== undefined && (typeof name !== "string" || name.trim().length < 2)) errors.push("name must be at least 2 characters");
  return errors;
}

/** Upload listing/listing.json. Only the fields in the file change; others keep their value. */
export async function listing(dryRun: boolean): Promise<void> {
  let input: unknown;
  try {
    input = JSON.parse(await readFile(join(process.cwd(), "listing", "listing.json"), "utf8"));
  } catch (error) {
    throw new Error((error as NodeJS.ErrnoException).code === "ENOENT" ? "listing/listing.json not found" : "listing/listing.json is not valid JSON");
  }
  const errors = pluginListingErrors(input);
  if (errors.length) throw new Error(`listing.json has errors:\n${errors.map((e) => `  ✗ ${e}`).join("\n")}`);
  if (dryRun) return print("✓ listing.json is valid (dry run, nothing uploaded)");
  const { pluginId } = requirePlugin(await loadConfig());
  const api = await Api.fromStore();
  await api.request(`${API}/${encodeURIComponent(pluginId)}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(input) });
  print("Listing saved.");
}
