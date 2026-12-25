/** Starter plugin files. No dependencies: Node built-ins only, signing rules identical to core. */
export function pluginTemplate(name: string): Record<string, string> {
  return {
    "package.json": JSON.stringify(
      {
        name,
        version: "0.1.0",
        private: true,
        type: "module",
        engines: { node: ">=22" },
        scripts: { dev: "node --env-file-if-exists=.env --watch server.js", start: "NODE_ENV=production node server.js", test: "node --test" },
      },
      null,
      2,
    ) + "\n",

    "security.js": `import crypto from "node:crypto";

const MAX_SKEW_MS = 5 * 60 * 1000;

function safeEqualHex(a, b) {
  return /^[a-f0-9]{64}$/i.test(String(a)) && crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** Admin launch: core signs every query param except hmac, hmac2 and storeSlug (hmac2 uses ts in seconds). */
export function verifyLaunch(urlString, secret, now = Date.now()) {
  const params = new URL(urlString, "http://local").searchParams;
  const hmac2 = params.get("hmac2");
  const signature = hmac2 || params.get("hmac");
  if (!signature || !secret) return null;
  params.delete("hmac");
  params.delete("hmac2");
  params.delete("storeSlug");
  if (hmac2) params.delete("timestamp");
  const tsMs = hmac2 ? Number(params.get("ts")) * 1000 : Number(params.get("timestamp"));
  if (!Number.isFinite(tsMs) || Math.abs(now - tsMs) > MAX_SKEW_MS) return null;
  const canonical = [...params.keys()].sort().map((k) => \`\${encodeURIComponent(k)}=\${encodeURIComponent(params.get(k) ?? "")}\`).join("&");
  const expected = crypto.createHmac("sha256", secret).update(canonical).digest("hex");
  if (!safeEqualHex(signature, expected)) return null;
  return { installationId: params.get("installationId"), storeId: params.get("storeId"), apiBase: params.get("apiBase") };
}

/** Webhooks and lifecycle: HMAC of "<timestamp ms>.<raw body>", rejected outside 5 minutes (replay). */
export function verifyWebhook(rawBody, timestamp, signature, secret, now = Date.now()) {
  if (!secret || !/^\\d{13}$/.test(String(timestamp)) || Math.abs(now - Number(timestamp)) > MAX_SKEW_MS) return false;
  const expected = crypto.createHmac("sha256", secret).update(\`\${timestamp}.\${rawBody}\`).digest("hex");
  return safeEqualHex(signature, expected);
}

const escapeHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Starter admin screen. Replace with your own UI; always escape values you print. */
export function adminPage(launch) {
  return \`<!doctype html><html><head><meta charset="utf-8"><title>Plugin settings</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;color:#1f2937}code{background:#f3f4f6;padding:2px 6px;border-radius:4px}dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px}</style></head>
<body><h1>Plugin settings</h1>
<p>Your plugin is connected. The launch link was verified.</p>
<dl><dt>Store ID</dt><dd><code>\${escapeHtml(launch.storeId)}</code></dd><dt>Installation ID</dt><dd><code>\${escapeHtml(launch.installationId)}</code></dd></dl>
<p>Build your settings screen by editing <code>adminPage()</code> in <code>security.js</code> or the <code>/launch</code> route in <code>server.js</code>.</p>
</body></html>\`;
}

/** Only MyCatalog may frame the admin UI. */
export function frameAncestors(apiBase) {
  try {
    const url = new URL(apiBase);
    return url.protocol === "https:" || url.hostname === "localhost" ? url.origin : "'none'";
  } catch {
    return "'none'";
  }
}
`,

    "server.js": `import { createServer } from "node:http";
import { verifyLaunch, verifyWebhook, frameAncestors, adminPage } from "./security.js";

const PORT = Number(process.env.PORT || 4100);
const SECRET = process.env.APP_SECRETS || "";
const MAX_BODY = 1024 * 1024;
if (!SECRET) console.warn("APP_SECRETS is not set: launches and webhooks will be rejected");

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin", ...headers });
  res.end(body);
}

async function handleWebhook(event, payload) {
  // Keep handlers fast and idempotent: MyCatalog may retry a delivery.
  console.log(\`webhook \${event}\`);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://local");
    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, "ok");

    if (req.method === "GET" && url.pathname === "/launch") {
      const launch = verifyLaunch(req.url || "", SECRET);
      if (!launch) return send(res, 401, "Invalid or expired launch link");
      return send(res, 200, adminPage(launch), {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": \`frame-ancestors \${frameAncestors(launch.apiBase)}\`,
        "Cache-Control": "no-store",
      });
    }

    if (req.method === "POST" && url.pathname.startsWith("/webhooks/")) {
      const raw = await readBody(req);
      const ok = verifyWebhook(raw, req.headers["x-mc-timestamp"], req.headers["x-mc-signature"], SECRET);
      if (!ok) return send(res, 401, "Invalid signature");
      await handleWebhook(req.headers["x-mc-event"] || url.pathname.slice(10), JSON.parse(raw || "{}"));
      return send(res, 200, "ok");
    }
    return send(res, 404, "Not found");
  } catch (error) {
    // Never log request bodies, tokens or secrets.
    console.error("request failed:", error instanceof Error ? error.message : "unknown");
    return send(res, 500, "Server error");
  }
}).listen(PORT, () => console.log(\`plugin listening on \${PORT}\`));
`,

    "security.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { verifyLaunch, verifyWebhook, frameAncestors, adminPage } from "./security.js";

const secret = "test-secret";
const sign = (text) => crypto.createHmac("sha256", secret).update(text).digest("hex");

test("launch: valid hmac2 accepted, context params signed, tampering and expiry rejected", () => {
  const now = Date.now();
  const ts = Math.floor(now / 1000);
  const canonical = \`apiBase=https%3A%2F%2Fapp.mycatalog.io&installationId=i1&nonce=n1&productId=p1&storeId=s1&ts=\${ts}\`;
  const url = \`/launch?\${canonical}&timestamp=\${now}&storeSlug=shop&hmac=x&hmac2=\${sign(canonical)}\`;
  assert.deepEqual(verifyLaunch(url, secret, now), { installationId: "i1", storeId: "s1", apiBase: "https://app.mycatalog.io" });
  assert.equal(verifyLaunch(url.replace("storeId=s1", "storeId=s2"), secret, now), null);
  assert.equal(verifyLaunch(url, secret, now + 6 * 60 * 1000), null);
  assert.equal(verifyLaunch("/launch?installationId=i1", secret, now), null);
});

test("webhook: valid accepted, wrong signature / old timestamp rejected", () => {
  const now = Date.now();
  const body = '{"id":1}';
  const sig = sign(\`\${now}.\${body}\`);
  assert.equal(verifyWebhook(body, String(now), sig, secret, now), true);
  assert.equal(verifyWebhook(body + " ", String(now), sig, secret, now), false);
  assert.equal(verifyWebhook(body, String(now), sig, secret, now + 6 * 60 * 1000), false);
  assert.equal(verifyWebhook(body, String(now), "zz", secret, now), false);
  assert.equal(verifyWebhook(body, String(now), sig, "", now), false);
});

test("admin page shows the signed ids and escapes them", () => {
  const html = adminPage({ storeId: "store_1", installationId: "<script>x</script>" });
  assert.match(html, /store_1/);
  assert.match(html, /&lt;script&gt;x&lt;\\/script&gt;/);
  assert.doesNotMatch(html, /<script>x/);
});

test("frame-ancestors only allows an https MyCatalog origin", () => {
  assert.equal(frameAncestors("https://app.mycatalog.io/api"), "https://app.mycatalog.io");
  assert.equal(frameAncestors("javascript:alert(1)"), "'none'");
  assert.equal(frameAncestors("http://evil.example"), "'none'");
});
`,

    "manifest.json": JSON.stringify(
      {
        // order.created needs orders.read; request only what the plugin uses.
        permissions: ["store.read", "orders.read"],
        webhooks: [{ event: "order.created", target: "{{APP_URL}}/webhooks/order-created" }],
        lifecycle: { installed: "{{APP_URL}}/webhooks/installed", uninstalled: "{{APP_URL}}/webhooks/uninstalled" },
        adminUi: { type: "iframe", src: "{{APP_URL}}/launch" },
      },
      null,
      2,
    ) + "\n",

    Dockerfile: `FROM node:22.24.0-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
# Add COPY package-lock.json and RUN npm ci --omit=dev when you add dependencies.
COPY package.json server.js security.js ./
USER node
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4100)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
`,

    ".env.example": "PORT=4100\n# Shared secret from the developer portal (Credentials). Never commit the real value.\nAPP_SECRETS=\n",
    ".gitignore": "node_modules\n.env*\n!.env.example\n",
    ".dockerignore": "node_modules\n.env*\n.git\n",

    "README.md": `# ${name}

MyCatalog plugin starter.

- \`npm run dev\`, then open the plugin from your dev store (Developer portal → install on store).
- \`npm test\` runs the signature tests. Add a test with every feature.
- \`mycatalog plugin check\` validates the manifest and the security baseline.

The live manifest is stored per version in the developer portal; \`manifest.json\` here is only a
template (\`{{APP_URL}}\` is your app URL). Request only the permissions you use.

Need a database? Use Prisma with \`prisma migrate deploy\` on start and never \`db push --accept-data-loss\`.
`,
  };
}
