import { mkdtempSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, symlink, chmod, writeFile, readFile, rm, stat, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeRelative, assertSafeTarget, validateUpload, ignored } from "../dist/core/paths.js";
import { clean, redact } from "../dist/core/output.js";
import { Api, apiBase } from "../dist/core/api.js";
import { login } from "../dist/core/auth.js";

// Tests must never touch the developer's real keychain or config: force the private file store in a temp dir.
process.env.MYCATALOG_TOKEN_STORE = "file";
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), "mc-cli-test-"));


const tokens = {
  access_token: "mc_access_token_value_long_enough",
  refresh_token: "mc_refresh_token_value_long_enough",
  api_url: "http://127.0.0.1",
  expires_at: Date.now() + 60_000,
};

async function server(handler) {
  const instance = createServer((request, response) => {
    void handler(request, response);
  });
  await new Promise((resolve) => instance.listen(0, "127.0.0.1", resolve));
  const address = instance.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => instance.close((error) => error ? reject(error) : resolve())),
  };
}

async function body(request) {
  let text = "";
  for await (const chunk of request) {
    text += chunk;
  }
  return JSON.parse(text || "{}");
}

function json(response, status, value, headers = {}) {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(value));
}

test("path validation rejects traversal, absolute, drive, backslash, NUL, hidden and unknown paths", () => {
  for (const path of [
    "../x", "/etc/passwd", "C:/x", "\\\\server\\file", "sections\\x.liquid", "sections/a\0.liquid",
    "sections/.env", "sections/.secret.json", "other/a.liquid", "sections/a.txt", "sections/a/b.liquid",
    "assets/file.js", "assets/file.svg",
    "templates/other.json", "templates/index.txt",
  ]) {
    assert.throws(() => safeRelative(path));
  }
  assert.equal(safeRelative("sections/good.liquid"), "sections/good.liquid");
  assert.equal(safeRelative("templates/index.json"), "templates/index.json");
  assert.equal(safeRelative("templates/product.json"), "templates/product.json");
});

test("pull target rejects symlink parents and stays in the project root", async () => {
  const root = await mkdtemp(join(tmpdir(), "mc-path-"));
  try {
    await mkdir(join(root, "sections"));
    await symlink(tmpdir(), join(root, "sections", "link"));
    await assert.rejects(assertSafeTarget(root, "sections/link/file.liquid"));
    assert.equal(
      await assertSafeTarget(root, "sections/ok.liquid"),
      join(await realpath(root), "sections/ok.liquid"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("upload byte limits are enforced before requests", () => {
  assert.throws(() => validateUpload("sections/a.liquid", 256 * 1024 + 1));
  assert.throws(() => validateUpload("assets/a.png", 2 * 1024 * 1024 + 1));
  assert.throws(() => validateUpload("templates/index.json", 64 * 1024 + 1));
});

test("ignore rules handle comments, simple patterns, directory patterns, and ordered negation", () => {
  assert.equal(ignored("assets/private.svg", ["# note", "*.svg"]), true);
  assert.equal(ignored("sections/a.liquid", ["sections/*"]), true);
  assert.equal(ignored("assets/public.css", ["assets/", "!assets/public.css"]), false);
  assert.equal(ignored("sections/.env", [".env"]), true);
});

test("server output strips terminal controls and token-shaped strings", () => {
  assert.equal(clean("a\u001b[31mb\u0007"), "a[31mb");
  assert.match(redact("token mc_abcdefghijklmnop"), /\[REDACTED\]/);
  assert.match(redact("access_token=secret-value"), /\[REDACTED\]/);
  assert.doesNotMatch(redact("access_token=secret-value"), /secret-value/);
});

test("API URL requires HTTPS except explicit loopback opt-in", () => {
  assert.throws(() => apiBase("http://example.com", true));
  assert.throws(() => apiBase("http://localhost"));
  assert.equal(apiBase("http://localhost:3000", true), "http://localhost:3000");
  assert.throws(() => apiBase("https://user:pass@example.com"));
});

test("fallback token files have private modes and permissive files are refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "mc-store-"));
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = root;
  try {
    const store = await import("../dist/core/store.js");
    await store.saveTokens({ ...tokens, api_url: "https://example.test" });
    assert.equal((await stat(join(root, "mycatalog"))).mode & 0o777, 0o700);
    assert.equal((await stat(join(root, "mycatalog/tokens.json"))).mode & 0o777, 0o600);
    await chmod(join(root, "mycatalog/tokens.json"), 0o644);
    await assert.rejects(store.loadTokens(), /permissions are too wide/);
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("theme assets reject JavaScript on push and pull paths", () => {
  assert.throws(() => validateUpload("assets/theme.js", 20));
  assert.throws(() => safeRelative("assets/theme.js"));
});

test("theme check rejects invalid JSON, unsafe markup, unprefixed keyframes, and oversized files", async () => {
  const root = await mkdtemp(join(tmpdir(), "mc-check-"));
  const previous = process.cwd();
  try {
    for (const folder of ["sections", "snippets", "locales", "assets"]) {
      await mkdir(join(root, folder));
    }
    await writeFile(join(root, "sections/bad.liquid"), '<input onload="x" style="color:red">');
    await writeFile(join(root, "locales/bad.json"), "{");
    await writeFile(join(root, "assets/bad.css"), "@keyframes spin { to { opacity: 1; } }");
    process.chdir(root);
    const { check } = await import("../dist/commands/theme/index.js");
    await assert.rejects(check(), /invalid JSON|forbidden markup|keyframes/);
  } finally {
    process.chdir(previous);
    await rm(root, { recursive: true, force: true });
  }
});

test("theme check validates local layouts", async () => {
  const root = await mkdtemp(join(tmpdir(), "mc-layout-check-"));
  const cwd = process.cwd();
  try {
    await mkdir(join(root, "sections")); await mkdir(join(root, "templates"));
    await writeFile(join(root, "sections/hero.liquid"), '<section></section>\n{% schema %}{"name":"Hero","settings":[]}\n{% endschema %}');
    await writeFile(join(root, "templates/index.json"), JSON.stringify({ sections: [{ type: "hero", width: "full", blocks: [{ id: "b1", type: "item", settings: {} }] }] }));
    process.chdir(root);
    const { check } = await import("../dist/commands/theme/index.js");
    await check();
    for (const [layout, expected] of [
      [{ sections: [{ type: "missing" }] }, /unknown section handle/],
      [{ sections: [{ type: "hero", extra: true }] }, /invalid keys/],
      [{ sections: Array.from({ length: 26 }, () => ({ type: "hero" })) }, /at most 25/],
      [{ sections: [{ type: "hero", width: "wide" }] }, /width must be/],
      [{ sections: [{ type: "hero", blocks: [{ type: "item" }] }] }, /needs a string id/],
    ]) {
      await writeFile(join(root, "templates/index.json"), JSON.stringify(layout));
      await assert.rejects(check(), expected);
    }
    await writeFile(join(root, "templates/product.json"), JSON.stringify({ sections: [{ type: "hero" }, { type: "@main" }] }));
    await assert.rejects(check(), /@main exactly once/);
  } finally { process.chdir(cwd); await rm(root, { recursive: true, force: true }); }
});

test("theme push uploads layouts after section files", async () => {
  const calls = [];
  const mock = await server(async (request, response) => {
    calls.push({ url: request.url, method: request.method, body: request.method === "PUT" ? await body(request) : null });
    json(response, 200, {});
  });
  const root = await mkdtemp(join(tmpdir(), "mc-layout-push-"));
  const cwd = process.cwd();
  const configRoot = await mkdtemp(join(tmpdir(), "mc-layout-store-"));
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = configRoot;
  try {
    const store = await import("../dist/core/store.js");
    await store.saveTokens({ ...tokens, api_url: mock.url });
    await mkdir(join(root, "sections")); await mkdir(join(root, "templates"));
    await writeFile(join(root, "mycatalog.json"), JSON.stringify({ themeId: "t1", versionId: "v1" }));
    await writeFile(join(root, "sections/cart.liquid"), '<section data-mc-behavior="cart-page"><div data-mc-cart-items></div><template data-mc-cart-item><article></article></template><a data-mc-cart-checkout></a></section>{% schema %}{"name":"Cart","settings":[]}{% endschema %}');
    await writeFile(join(root, "sections/hero.liquid"), '{% schema %}{"name":"Hero","settings":[]}{% endschema %}');
    await writeFile(join(root, "templates/index.json"), JSON.stringify({ sections: [{ type: "hero" }] }));
    await mkdir(join(root, "snippets")); await writeFile(join(root, "snippets/card.liquid"), "{{ product.title }}");
    process.chdir(root);
    const { push } = await import("../dist/commands/theme/index.js");
    const log = console.log; console.log = () => {};
    try { await push(undefined, true); } finally { console.log = log; }
    assert.ok(calls.some((call) => call.url.includes("/sections/cart")));
    assert.ok(calls.findIndex((call) => call.url.includes("/sections/hero")) < calls.findIndex((call) => call.url.endsWith("/layout")));
    assert.deepEqual(calls.find((call) => call.url.endsWith("/layout")).body, { layout: { index: { sections: [{ type: "hero" }] } } });
    // Regression: push once uploaded only sections/, so themes lost their snippets.
    assert.deepEqual(calls.find((call) => call.url.endsWith("/snippets")).body, { name: "card", source: "{{ product.title }}" });
    // theme dev re-sends only changed files; the server replaces all layouts, so product.json must still be sent.
    await writeFile(join(root, "templates/product.json"), JSON.stringify({ sections: [{ type: "@main" }] }));
    calls.length = 0;
    console.log = () => {};
    try { await push(undefined, true, new Set(["templates/index.json"])); } finally { console.log = log; }
    assert.deepEqual(calls.find((call) => call.url.endsWith("/layout")).body, { layout: { index: { sections: [{ type: "hero" }] }, product: { sections: [{ type: "@main" }] } } });
  } finally {
    process.chdir(cwd); if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous;
    await rm(root, { recursive: true, force: true }); await rm(configRoot, { recursive: true, force: true }); await mock.close();
  }
});

test("theme push sends a section's motion file; a changed motion file re-uploads only its section", async () => {
  const calls = [];
  const mock = await server(async (request, response) => {
    calls.push({ url: request.url, method: request.method, body: request.method === "PUT" ? await body(request) : null });
    json(response, 200, {});
  });
  const root = await mkdtemp(join(tmpdir(), "mc-motion-push-"));
  const cwd = process.cwd();
  const configRoot = await mkdtemp(join(tmpdir(), "mc-motion-store-"));
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = configRoot;
  try {
    const store = await import("../dist/core/store.js");
    await store.saveTokens({ ...tokens, api_url: mock.url });
    await mkdir(join(root, "sections"));
    await writeFile(join(root, "mycatalog.json"), JSON.stringify({ themeId: "t1", versionId: "v1" }));
    await writeFile(join(root, "sections/hero.liquid"), '{% schema %}{"name":"Hero","settings":[]}{% endschema %}');
    await writeFile(join(root, "sections/hero.motion.json"), '{ "preset": "fade-up" }');
    await writeFile(join(root, "sections/plain.liquid"), '{% schema %}{"name":"Plain","settings":[]}{% endschema %}');
    process.chdir(root);
    const { push, check } = await import("../dist/commands/theme/index.js");
    const log = console.log; console.log = () => {};
    try { await push(undefined, true); } finally { console.log = log; }
    assert.deepEqual(calls.find((call) => call.url.endsWith("/sections/hero")).body.motion, { preset: "fade-up" });
    assert.equal(calls.find((call) => call.url.endsWith("/sections/plain")).body.motion, null);
    calls.length = 0;
    console.log = () => {};
    try { await push(undefined, true, new Set(["sections/hero.motion.json"])); } finally { console.log = log; }
    assert.deepEqual(calls.filter((call) => call.method === "PUT").map((call) => call.url.split("/").pop()), ["hero"]);
    await writeFile(join(root, "sections/hero.motion.json"), '["fade-up"]');
    await assert.rejects(check(), /motion must be an object/);
  } finally {
    process.chdir(cwd); if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous;
    await rm(root, { recursive: true, force: true }); await rm(configRoot, { recursive: true, force: true }); await mock.close();
  }
});

test("theme pull writes layouts and protects local edits", async () => {
  const mock = await server(async (request, response) => {
    if (request.url.endsWith("/layout")) return json(response, 200, { layout: { index: { sections: [{ type: "hero" }] }, product: { sections: [{ type: "@main" }] } } });
    if (request.url.endsWith("/sections/cart")) return json(response, 200, { section: { template: '<section data-mc-behavior="cart-page"></section>', schema: { name: "Cart", settings: [] }, css: "" } });
    if (request.url.endsWith("/sections")) return json(response, 200, { sections: [{ handle: "cart" }] });
    if (request.url.includes("/snippets?name=price")) return json(response, 200, { source: "{{ price }}" });
    if (request.url.endsWith("/snippets")) return json(response, 200, { snippets: [{ name: "price" }] });
    if (request.url.endsWith("/assets")) return json(response, 200, { assets: [] });
    json(response, 200, {});
  });
  const root = await mkdtemp(join(tmpdir(), "mc-layout-pull-"));
  const cwd = process.cwd(); const configRoot = await mkdtemp(join(tmpdir(), "mc-layout-pull-store-"));
  const previous = process.env.XDG_CONFIG_HOME; process.env.XDG_CONFIG_HOME = configRoot;
  try {
    await (await import("../dist/core/store.js")).saveTokens({ ...tokens, api_url: mock.url });
    await writeFile(join(root, "mycatalog.json"), JSON.stringify({ themeId: "t1", versionId: "v1" }));
    process.chdir(root);
    const { pull } = await import("../dist/commands/theme/index.js");
    await pull();
    assert.match(await readFile(join(root, "sections/cart.liquid"), "utf8"), /cart-page/);
    assert.equal(await readFile(join(root, "snippets/price.liquid"), "utf8"), "{{ price }}"); // fresh folder: snippets/ is created
    assert.match(await (await import("node:fs/promises")).readFile(join(root, "templates/index.json"), "utf8"), /\n  "sections"/);
    await writeFile(join(root, "templates/index.json"), "local edit");
    await assert.rejects(pull(), /Refusing to overwrite changed/);
    await pull(undefined, true);
  } finally {
    process.chdir(cwd); if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous;
    await rm(root, { recursive: true, force: true }); await rm(configRoot, { recursive: true, force: true }); await mock.close();
  }
});

test("theme schema and locale validators match server rules", async () => {
  const { validateSectionSchema, validateLocales } = await import("../dist/core/validate.js");
  const valid = { name: "Example", settings: [] };
  assert.equal(validateSectionSchema({ ...valid, max_blocks: 0 }), "max_blocks: integer 1-50 required");
  assert.equal(validateSectionSchema({ ...valid, max_blocks: 51 }), "max_blocks: integer 1-50 required");
  assert.equal(validateSectionSchema(valid), null);
  assert.equal(validateSectionSchema({ ...valid, settings: [{ id: "thing", type: "mystery", label: "Thing" }] }), "settings[0].type: unknown type");
  assert.equal(validateLocales({ default: "en", locales: { en: { "cart.title": "Cart" } } }), 'en: Invalid key "cart.title": use letters, digits, _ and -');
  assert.equal(validateLocales({ default: "en", locales: { en: { cart: { title: "Cart" } } } }), null);
});

test("device flow honors pending, slow_down, expired, and denied responses", async (t) => {
  for (const scenario of ["pending-slow-success", "expired", "denied"]) {
    await t.test(scenario, async () => {
      let polls = 0;
      const mock = await server(async (request, response) => {
        if (request.url === "/api/cli/device/code") {
          json(response, 200, {
            device_code: "device-secret",
            user_code: "ABCD-EFGH",
            verification_uri: "https://example.test/verify",
            expires_in: 20,
            interval: 1,
          });
          return;
        }
        polls += 1;
        if (scenario === "pending-slow-success" && polls === 1) {
          json(response, 400, { error: "authorization_pending" });
        } else if (scenario === "pending-slow-success" && polls === 2) {
          json(response, 400, { error: "slow_down" });
        } else if (scenario === "pending-slow-success") {
          json(response, 200, {
            access_token: "access-secret",
            refresh_token: "refresh-secret",
            expires_in: 600,
          });
        } else {
          json(response, 400, { error: scenario === "expired" ? "expired_token" : "access_denied" });
        }
      });
      const configRoot = await mkdtemp(join(tmpdir(), "mc-login-"));
      const previous = process.env.XDG_CONFIG_HOME;
      process.env.XDG_CONFIG_HOME = configRoot;
      const originalLog = console.log;
      const logs = [];
      console.log = (...values) => logs.push(values.join(" "));
      try {
        if (scenario === "pending-slow-success") {
          await login(mock.url, true, false);
          const store = await import("../dist/core/store.js");
          assert.ok(await store.loadTokens());
          assert.doesNotMatch(logs.join(" "), /access-secret|refresh-secret|device-secret/);
        } else {
          await assert.rejects(login(mock.url, true, false), scenario === "expired" ? /expired/ : /denied/);
        }
      } finally {
        console.log = originalLog;
        if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
        else process.env.XDG_CONFIG_HOME = previous;
        await rm(configRoot, { recursive: true, force: true });
        await mock.close();
      }
    });
  }
});

test("refresh rotation and 401 refresh retry happen exactly once", async () => {
  let resourceCalls = 0;
  let refreshCalls = 0;
  let seenAuthorization = [];
  const mock = await server(async (request, response) => {
    if (request.url === "/api/cli/token/refresh") {
      refreshCalls += 1;
      assert.deepEqual(await body(request), { refresh_token: tokens.refresh_token });
      json(response, 200, {
        access_token: "mc_new_access_token_value_long_enough",
        refresh_token: "mc_new_refresh_token_value_long_enough",
        expires_in: 600,
      });
      return;
    }
    resourceCalls += 1;
    seenAuthorization.push(request.headers.authorization);
    if (resourceCalls === 1) {
      json(response, 401, { error: "Expired" });
      return;
    }
    json(response, 200, { ok: true });
  });
  const root = await mkdtemp(join(tmpdir(), "mc-refresh-"));
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = root;
  try {
    const api = new Api({ ...tokens, api_url: mock.url }, mock.url);
    assert.deepEqual(await api.request("/resource"), { ok: true });
    assert.equal(resourceCalls, 2);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(seenAuthorization, [
      `Bearer ${tokens.access_token}`,
      "Bearer mc_new_access_token_value_long_enough",
    ]);
    const store = await import("../dist/core/store.js");
    assert.equal((await store.loadTokens()).refresh_token, "mc_new_refresh_token_value_long_enough");
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    await rm(root, { recursive: true, force: true });
    await mock.close();
  }
});

test("429 responses honor Retry-After backoff", async () => {
  let calls = 0;
  const mock = await server(async (_request, response) => {
    calls += 1;
    if (calls === 1) {
      json(response, 429, { error: "Slow down" }, { "retry-after": "0.01" });
      return;
    }
    json(response, 200, { ok: true });
  });
  try {
    assert.deepEqual(await new Api(null, mock.url).request("/resource"), { ok: true });
    assert.equal(calls, 2);
  } finally {
    await mock.close();
  }
});

test("409 read-only server messages are control-cleaned and preserved", async () => {
  const mock = await server(async (_request, response) => {
    json(response, 409, { error: "This theme version is installed and read-only.\u001b[31m" });
  });
  try {
    await assert.rejects(new Api(null, mock.url).request("/write"), /installed and read-only\.\[31m/);
  } finally {
    await mock.close();
  }
});

test("update notifier compares versions strictly and is disabled by env", async () => {
  const { isNewer, checkForUpdate } = await import("../dist/core/update.js");
  assert.equal(isNewer("0.2.0", "0.1.0"), true);
  assert.equal(isNewer("0.1.0", "0.1.0"), false);
  assert.equal(isNewer("0.0.9", "0.1.0"), false);
  assert.equal(isNewer("1.0.0-beta", "0.1.0"), false);
  assert.equal(isNewer("\u001b[31m9.9.9", "0.1.0"), false);
  process.env.MYCATALOG_NO_UPDATE_CHECK = "1";
  const realFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error("no"); };
  try { await checkForUpdate("0.1.0"); } finally { globalThis.fetch = realFetch; }
  assert.equal(called, false);
});

test("API client refuses redirects so tokens never follow to another host", async () => {
  let leaked = false;
  const evil = createServer((req, res) => { if (req.headers.authorization) leaked = true; res.end("{}"); });
  await new Promise((r) => evil.listen(0, "127.0.0.1", r));
  const server = createServer((req, res) => {
    res.writeHead(307, { location: `http://127.0.0.1:${evil.address().port}/steal` });
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = apiBase(`http://127.0.0.1:${server.address().port}`, true);
  const api = new Api({ access_token: "mcat_test_access", refresh_token: "mcrt_test", api_url: base }, base);
  await assert.rejects(api.request("/api/cli/me", { retryAuth: false }));
  server.close(); evil.close();
  assert.equal(leaked, false);
});

test("redaction covers JSON token fields", () => {
  const out = redact('{"access_token":"abc123secret","refresh_token": "def456secret"}');
  assert.ok(!out.includes("abc123secret") && !out.includes("def456secret"), out);
});

test("print shows objects as JSON, never [object Object], and still redacts", async () => {
  const { print } = await import("../dist/core/output.js");
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(line);
  try {
    print({ name: "Dev", token: "mc_at_abcdefghijklmnopqrstuvwxyz" });
    print({ name: "Dev" }, true);
  } finally { console.log = log; }
  assert.ok(lines[0].includes('"name": "Dev"'), lines[0]);
  assert.ok(!lines.join("").includes("[object Object]"));
  assert.ok(!lines[0].includes("abcdefghijklmnop"), lines[0]);
  assert.equal(lines[1], '{"name":"Dev"}');
});

test("locale files become one { default, locales } bundle", async () => {
  const { localeBundle } = await import("../dist/commands/theme/index.js");
  const b = (s) => Buffer.from(s);
  assert.deepEqual(localeBundle([
    { path: "locales/hi.json", bytes: b('{"a":"नमस्ते"}') },
    { path: "locales/en.default.json", bytes: b('{"a":"Hello"}') },
  ]), { default: "en", locales: { hi: { a: "नमस्ते" }, en: { a: "Hello" } } });
  assert.equal(localeBundle([{ path: "locales/fr.json", bytes: b("{}") }]).default, "fr");
  assert.throws(() => localeBundle([{ path: "locales/en.json", bytes: b("{bad") }]), /not valid JSON/);
});

test("store picker accepts a menu number or exact id and rejects anything else", async () => {
  const { pickStore } = await import("../dist/commands/theme/index.js");
  const stores = [{ id: "s1", name: "One" }, { id: "s2", name: "Two" }];
  assert.equal(pickStore(stores, "2"), "s2");
  assert.equal(pickStore(stores, " s1 "), "s1");
  for (const bad of ["0", "3", "", "-1", "1.5", "s3", "one"]) assert.equal(pickStore(stores, bad), undefined);
});

test("preview 404 explains that storeId must be an ID, not a slug", async () => {
  const mock = await server(async (_request, response) => json(response, 404, { error: "Not found" }));
  const root = await mkdtemp(join(tmpdir(), "mc-preview-"));
  const cwd = process.cwd();
  try {
    const store = await import("../dist/core/store.js");
    await store.saveTokens({ ...tokens, api_url: mock.url });
    await writeFile(join(root, "mycatalog.json"), JSON.stringify({ themeId: "t1", versionId: "v1", storeId: "my-store" }));
    process.chdir(root);
    const { preview } = await import("../dist/commands/theme/index.js");
    await assert.rejects(preview(), /storeId must be a store ID from `mycatalog whoami` \(not a slug/);
  } finally {
    process.chdir(cwd);
    await mock.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("theme-wide settings file is allowed; other config files and types are not", () => {
  assert.equal(safeRelative("config/settings_schema.json"), "config/settings_schema.json");
  assert.throws(() => safeRelative("config/settings.liquid"));
  assert.throws(() => validateUpload("config/settings_schema.json", 64 * 1024 + 1));
});

test("version and submit use manifest IDs, overrides, and preserve the manifest on API errors", async () => {
  const calls = [];
  let fail = false;
  const mock = await server(async (request, response) => {
    calls.push({ url: request.url, method: request.method, body: await body(request) });
    json(response, fail ? 409 : 200, fail ? { error: "Version already exists" } : request.method === "GET" ? { status: "APPROVED" } : request.url.endsWith("/duplicate") ? { id: "new-draft" } : { success: true, state: "in_review" });
  });
  const root = await mkdtemp(join(tmpdir(), "mc-version-"));
  const cwd = process.cwd();
  const log = console.log;
  try {
    await (await import("../dist/core/store.js")).saveTokens({ ...tokens, api_url: mock.url });
    await writeFile(join(root, "mycatalog.json"), JSON.stringify({ themeId: "theme", versionId: "old", storeId: "store" }));
    process.chdir(root);
    console.log = () => {};
    const { version, submit, push } = await import("../dist/commands/theme/index.js");
    await version("1.0.1");
    const manifest = () => readFile(join(root, "mycatalog.json"), "utf8").then(JSON.parse);
    assert.deepEqual(await manifest(), { themeId: "theme", versionId: "new-draft", storeId: "store" });
    assert.deepEqual(calls[0], { url: "/api/developer/themes/theme/versions/old/duplicate", method: "POST", body: { version: "1.0.1" } });
    await mkdir(join(root, "snippets"));
    await writeFile(join(root, "snippets/card.liquid"), "Hello");
    await push(undefined, true);
    assert.equal(calls.at(-1).url, "/api/developer/themes/theme/versions/new-draft/snippets");
    await submit(undefined, "New layout");
    assert.deepEqual(calls.at(-1), { url: "/api/developer/themes/theme/versions/new-draft/submit", method: "POST", body: { changelog: "New layout" } });
    await version("1.0.2", "source-override");
    assert.equal(calls.at(-1).url, "/api/developer/themes/theme/versions/source-override/duplicate");
    await submit("submit-override");
    assert.equal(calls.at(-1).url, "/api/developer/themes/theme/versions/submit-override/submit");
    assert.deepEqual(calls.at(-1).body, {});
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const bin = new URL("../dist/bin.js", import.meta.url).pathname;
    const run = (...args) => promisify(execFile)(process.execPath, [bin, ...args, "--json"]);
    await run("theme", "submit", "--version", "cli-override", "--changelog", "CLI update");
    assert.deepEqual(calls.at(-1), { url: "/api/developer/themes/theme/versions/cli-override/submit", method: "POST", body: { changelog: "CLI update" } });
    await run("theme", "version", "1.0.4", "--from", "cli-source");
    assert.equal(calls.at(-1).url, "/api/developer/themes/theme/versions/cli-source/duplicate");
    assert.match((await run("theme", "--help")).stdout, /submit.*--version/);
    const before = await manifest();
    fail = true;
    await assert.rejects(version("1.0.3"), /Version already exists/);
    await assert.rejects(submit(), /Version already exists/);
    assert.deepEqual(await manifest(), before);
    const count = calls.length;
    await assert.rejects(version("invalid"), /version like/);
    await assert.rejects(submit(undefined, "x".repeat(501)), /500/);
    assert.equal(calls.length, count);
  } finally {
    console.log = log;
    process.chdir(cwd);
    await rm(root, { recursive: true, force: true });
    await mock.close();
  }
});

test('theme init includes a valid reserved cart starter and check rejects it in home layouts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mc-cart-init-')); const cwd = process.cwd();
  try {
    const { init, check } = await import('../dist/commands/theme/index.js');
    await init(root); process.chdir(root); await check();
    assert.match(await readFile(join(root, 'sections/cart.liquid'), 'utf8'), /data-mc-cart-checkout/);
    await writeFile(join(root, 'templates/index.json'), JSON.stringify({ sections: [{ type: 'cart' }] }));
    await assert.rejects(check(), /unknown section handle cart/);
  } finally { process.chdir(cwd); await rm(root, { recursive: true, force: true }); }
});
