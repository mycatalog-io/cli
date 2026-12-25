/** Local checks for a plugin folder, following pluginsDocs (manifest-example, deployment checklist). */
export type PluginIssue = { level: "error" | "warning"; message: string };

const PERMISSION = /^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/;
const EVENT = /^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/;

function urlIssue(field: string, value: unknown, production: boolean): string | null {
  if (typeof value !== "string" || !value) return `${field} must be a URL`;
  // Template placeholder, filled per environment when the version is saved.
  if (value.startsWith("{{APP_URL}}")) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `${field} is not a valid URL`;
  }
  if (url.username || url.password) return `${field} must not contain credentials`;
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol === "https:") return production && local ? `${field} points to localhost` : null;
  if (url.protocol === "http:" && local && !production) return null;
  return `${field} must use https`;
}

/** Validate a manifest template. `production` rejects localhost and http entirely. */
export function checkManifest(manifest: unknown, production = false): PluginIssue[] {
  const issues: PluginIssue[] = [];
  const error = (message: string) => issues.push({ level: "error", message });
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return [{ level: "error", message: "manifest.json must be a JSON object" }];
  const m = manifest as Record<string, unknown>;

  const permissions = m.permissions;
  if (!Array.isArray(permissions)) error("permissions must be an array");
  else {
    for (const p of permissions) if (typeof p !== "string" || !PERMISSION.test(p)) error(`invalid permission: ${String(p)}`);
    if (new Set(permissions).size !== permissions.length) error("permissions contain duplicates");
    if ((permissions as string[]).some((p) => p === "customers.read" || p === "payments.read") && typeof m.privacyPolicyUrl !== "string") {
      error("customers.read / payments.read need privacyPolicyUrl");
    }
  }

  if (m.webhooks !== undefined) {
    if (!Array.isArray(m.webhooks)) error("webhooks must be an array");
    else
      for (const [i, hook] of (m.webhooks as Record<string, unknown>[]).entries()) {
        if (typeof hook?.event !== "string" || !EVENT.test(hook.event)) error(`webhooks[${i}].event is invalid`);
        const issue = urlIssue(`webhooks[${i}].target`, hook?.target, production);
        if (issue) error(issue);
      }
  }

  for (const key of ["installed", "uninstalled"]) {
    const value = (m.lifecycle as Record<string, unknown> | undefined)?.[key];
    if (value !== undefined) {
      const issue = urlIssue(`lifecycle.${key}`, value, production);
      if (issue) error(issue);
    }
  }

  const adminUi = m.adminUi as Record<string, unknown> | undefined;
  if (adminUi !== undefined) {
    if (adminUi?.type !== "iframe") error("adminUi.type must be iframe");
    const issue = urlIssue("adminUi.src", adminUi?.src, production);
    if (issue) error(issue);
  }

  const x = m.xMyCatalog as Record<string, unknown> | undefined;
  if (x?.productionAppUrl) {
    const issue = urlIssue("xMyCatalog.productionAppUrl", x.productionAppUrl, true);
    if (issue) error(issue);
  }
  return issues;
}

/** Checks on the folder itself: secrets, Docker baseline, tests. */
export function checkProjectFiles(files: { names: string[]; gitignore: string; dockerfile: string | null; packageJson: Record<string, unknown> | null }): PluginIssue[] {
  const issues: PluginIssue[] = [];
  const warn = (message: string) => issues.push({ level: "warning", message });
  const hasEnv = files.names.some((name) => /^\.env(\..+)?$/.test(name) && name !== ".env.example");
  if (hasEnv && !/^\.env\*?$/m.test(files.gitignore)) issues.push({ level: "error", message: ".env file present but not in .gitignore" });
  if (files.names.some((name) => /\.(pem|key)$/.test(name))) issues.push({ level: "error", message: "private key file in the plugin folder" });
  if (!files.dockerfile) warn("no Dockerfile");
  else {
    if (!/^FROM node:22\.24\.0/m.test(files.dockerfile)) warn("Dockerfile should use node:22.24.0 (security baseline)");
    if (!/NODE_ENV=production/.test(files.dockerfile)) warn("Dockerfile should set NODE_ENV=production");
  }
  const scripts = files.packageJson?.scripts as Record<string, unknown> | undefined;
  if (!scripts?.test) warn("package.json has no test script (tests are required)");
  if (!files.names.includes("package-lock.json")) warn("no package-lock.json (run npm install, then npm audit)");
  return issues;
}
