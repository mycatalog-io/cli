import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { checkManifest, checkProjectFiles } from "../dist/core/plugin-check.js";
import { init, appUrl, readManifest, pluginListingErrors } from "../dist/commands/plugin/index.js";

// Never touch the developer's real keychain or config.
process.env.MYCATALOG_TOKEN_STORE = "file";
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), "mc-cli-plugin-test-"));

const errors = (issues) => issues.filter((i) => i.level === "error").map((i) => i.message);

test("manifest: template placeholders and localhost ok in dev, rejected in production", () => {
  const manifest = {
    permissions: ["store.read"],
    webhooks: [{ event: "order.created", target: "http://localhost:4100/webhooks/order" }],
    adminUi: { type: "iframe", src: "{{APP_URL}}/launch" },
  };
  assert.deepEqual(errors(checkManifest(manifest)), []);
  assert.deepEqual(errors(checkManifest(manifest, true)), ["webhooks[0].target must use https"]);
});

test("manifest: bad permissions, events, schemes and privacy policy are errors", () => {
  const found = errors(
    checkManifest({
      permissions: ["customers.read", "BAD", "customers.read"],
      webhooks: [{ event: "x", target: "javascript:alert(1)" }],
      lifecycle: { installed: "http://plugin.example/installed" },
      adminUi: { type: "script", src: "https://user:pw@plugin.example/launch" },
      xMyCatalog: { productionAppUrl: "http://plugin.example" },
    }),
  );
  for (const expected of [
    "invalid permission: BAD",
    "permissions contain duplicates",
    "customers.read / payments.read need privacyPolicyUrl",
    "webhooks[0].event is invalid",
    "webhooks[0].target must use https",
    "lifecycle.installed must use https",
    "adminUi.type must be iframe",
    "adminUi.src must not contain credentials",
    "xMyCatalog.productionAppUrl must use https",
  ]) assert.ok(found.includes(expected), expected);
  assert.deepEqual(errors(checkManifest([])), ["manifest.json must be a JSON object"]);
});

test("project files: unignored .env and key files are errors; baseline gaps are warnings", () => {
  const issues = checkProjectFiles({ names: [".env", "id.pem"], gitignore: "node_modules\n", dockerfile: "FROM node:20\n", packageJson: {} });
  assert.deepEqual(errors(issues), [".env file present but not in .gitignore", "private key file in the plugin folder"]);
  assert.equal(issues.filter((i) => i.level === "warning").length, 4);
  assert.deepEqual(checkProjectFiles({ names: [".env", "package-lock.json"], gitignore: ".env*\n", dockerfile: "FROM node:22.24.0-slim\nENV NODE_ENV=production\n", packageJson: { scripts: { test: "x" } } }), []);
});

test("plugin init: starter passes its own tests and plugin check; refuses non-empty folders and bad names", async () => {
  const base = await mkdtemp(join(tmpdir(), "mc-plugin-"));
  const dir = join(base, "my-plugin");
  const log = console.log;
  console.log = () => {};
  try {
    await init(dir);
  } finally {
    console.log = log;
  }
  execFileSync(process.execPath, ["--test"], { cwd: dir, stdio: "pipe" });
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  assert.deepEqual(errors(checkManifest(manifest, true)), []);
  assert.match(await readFile(join(dir, ".gitignore"), "utf8"), /^\.env\*$/m);

  await assert.rejects(init(dir), /not empty/);
  await assert.rejects(init(join(base, "Bad_Name")), /Folder name/);
  await mkdir(join(base, "keep"));
  await writeFile(join(base, "keep", "file.txt"), "x");
  await assert.rejects(init(join(base, "keep")), /not empty/);
  assert.equal(await readFile(join(base, "keep", "file.txt"), "utf8"), "x");
});

test("appUrl: https or loopback http only, no credentials/query/fragment", () => {
  assert.equal(appUrl("https://plugin.example/app/"), "https://plugin.example/app");
  assert.equal(appUrl("http://localhost:4100"), "http://localhost:4100");
  for (const bad of [undefined, "", "not a url", "http://plugin.example", "https://u:p@plugin.example", "https://plugin.example/?x=1", "https://plugin.example/#x", "javascript:alert(1)", "file:///etc/passwd"]) {
    assert.throws(() => appUrl(bad), String(bad));
  }
});

test("readManifest fills {{APP_URL}} safely and refuses invalid manifests before upload", async () => {
  const root = await mkdtemp(join(tmpdir(), "mc-manifest-"));
  await writeFile(join(root, "manifest.json"), JSON.stringify({ permissions: ["store.read"], adminUi: { type: "iframe", src: "{{APP_URL}}/launch" } }));
  assert.equal((await readManifest("https://p.example", root)).adminUi.src, "https://p.example/launch");
  await writeFile(join(root, "manifest.json"), JSON.stringify({ permissions: ["BAD"] }));
  await assert.rejects(readManifest("https://p.example", root), /invalid permission/);
  await writeFile(join(root, "manifest.json"), "{");
  await assert.rejects(readManifest("https://p.example", root), /not valid JSON/);
});

test("remote commands: create, push, version, dev, submit call the contract and keep IDs safe", async () => {
  const calls = [];
  let fail = null;
  let secret = false;
  const out = [];
  const instance = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    calls.push({ url: request.url, method: request.method, body: JSON.parse(text || "{}"), auth: request.headers.authorization });
    const reply = (status, value) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(value)); };
    if (fail) return reply(fail.status, { error: fail.error });
    if (request.url === "/api/developer/plugins" && request.method === "POST") return reply(201, { plugin: { id: "plug1" }, version: { id: "ver1", version: "0.1.0" } });
    if (request.url === "/api/developer/plugins") return reply(200, { plugins: [{ id: "plug1", name: "P", slug: "p", status: "DEVELOPMENT", versions: [] }] });
    if (request.url.endsWith("/versions") ) return reply(201, { version: { id: "ver2", version: "0.2.0", status: "DRAFT" } });
    if (request.url === "/api/developer/plugins/plug1" && request.method === "GET") return reply(200, { plugin: { id: "plug1", hasSecret: secret, settingsUrl: "https://app.example/developer/apps/plug1/settings" } });
    if (request.url.endsWith("/install")) return reply(200, { installationId: "inst", adminUrl: "https://app.example/a", storefrontUrl: "https://shop.example" });
    return reply(200, { plugin: { status: "SUBMITTED" }, version: {} });
  });
  await new Promise((resolve) => instance.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${instance.address().port}`;
  const root = await mkdtemp(join(tmpdir(), "mc-remote-"));
  const cwd = process.cwd();
  const log = console.log;
  try {
    await (await import("../dist/core/store.js")).saveTokens({ access_token: "mc_access_token_value_long_enough", refresh_token: "mc_refresh_token_value_long_enough", api_url: base, expires_at: Date.now() + 60_000 });
    await writeFile(join(root, "manifest.json"), JSON.stringify({ permissions: ["store.read"], adminUi: { type: "iframe", src: "{{APP_URL}}/launch" } }));
    process.chdir(root);
    console.log = (line) => out.push(String(line));
    const plugin = await import("../dist/commands/plugin/index.js");
    const config = () => readFile(join(root, "mycatalog.json"), "utf8").then(JSON.parse);

    await assert.rejects(plugin.push("https://p.example", false), /plugin create/);
    await plugin.create("My plugin", "https://p.example");
    assert.deepEqual(calls[0].body, { name: "My plugin", appUrl: "https://p.example", manifest: { permissions: ["store.read"], adminUi: { type: "iframe", src: "https://p.example/launch" } } });
    assert.match(calls[0].auth, /^Bearer /);
    assert.deepEqual(await config(), { pluginId: "plug1", pluginVersionId: "ver1" });
    // No app secret yet: the CLI points to the portal page and never prints a secret value.
    assert.match(out.at(-1), /generate the app secret at https:\/\/app\.example\/developer\/apps\/plug1\/settings/);
    assert.match(out.at(-1), /APP_SECRETS/);
    await assert.rejects(plugin.create("Again", "https://p.example"), /already points/);

    await plugin.push("https://p.example", false);
    assert.deepEqual([calls.at(-1).method, calls.at(-1).url, calls.at(-1).body.confirmRemovals], ["PUT", "/api/developer/plugins/plug1/versions/ver1/manifest", false]);

    await plugin.version("0.2.0", "https://p.example", "Fix");
    assert.equal(calls.at(-1).body.changelog, "Fix");
    assert.equal((await config()).pluginVersionId, "ver2");

    await plugin.dev("https://p.example", "store1", true, false);
    assert.deepEqual(calls.filter((c) => c.url.endsWith("/install")).at(-1).body, { storeId: "store1", versionId: "ver2", priceWriteConfirmed: false });
    await plugin.dev("https://p.example", "store1", false, false, true);
    assert.equal(calls.filter((c) => c.url.endsWith("/install")).at(-1).body.priceWriteConfirmed, true);
    secret = true;
    await plugin.dev("https://p.example", "store1", false, false);
    assert.doesNotMatch(out.at(-1), /app secret/);

    await plugin.submit();
    assert.deepEqual([calls.at(-1).url, calls.at(-1).body], ["/api/developer/plugins/plug1/submit", { versionId: "ver2" }]);
    await plugin.list(true);

    // Scope removal refused by the server: message explains --yes, IDs untouched.
    fail = { status: 409, error: "Confirm removed permissions and events before saving" };
    await assert.rejects(plugin.push("https://p.example", false), /--yes/);
    await assert.rejects(plugin.version("0.3.0", "https://p.example"), /Confirm removed/);
    fail = { status: 409, error: "Only draft versions can be updated" };
    await assert.rejects(plugin.push("https://p.example", false), (e) => /Only draft/.test(e.message) && !/--yes/.test(e.message));
    assert.equal((await config()).pluginVersionId, "ver2");

    // An unsafe --url is refused locally: nothing is sent.
    fail = null;
    await writeFile(join(root, "mycatalog.json"), "{}");
    const count = calls.length;
    await assert.rejects(plugin.create("X plugin", "http://evil.example"), /https/);
    assert.equal(calls.length, count, "no request for an invalid --url");
  } finally {
    console.log = log;
    process.chdir(cwd);
    await new Promise((resolve) => instance.close(resolve));
  }
});

test("plugin listing: only known fields, right types, https links", () => {
  assert.deepEqual(pluginListingErrors({ name: "My plugin", supportUrl: "https://s.example", features: ["Fast"] }), []);
  assert.deepEqual(pluginListingErrors({ supportUrl: "http://s.example", ownerId: "x", features: "Fast", name: "x" }), [
    "supportUrl must start with https://", "unknown field: ownerId", "features must be a list of up to 20 short texts", "name must be at least 2 characters",
  ]);
  assert.deepEqual(pluginListingErrors([]), ["listing.json must be a JSON object"]);
});

test("login asks only for what you build: theme, plugin or both", async () => {
  const { loginScope } = await import("../dist/core/auth.js");
  assert.equal(loginScope("theme"), "themes:write");
  assert.equal(loginScope("plugin"), "plugins:write");
  assert.equal(loginScope("both"), "themes:write plugins:write");
  assert.throws(() => loginScope("admin"), /theme, plugin or both/);
});
