import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listingErrors, listingBody, readListingFolder, missingForReview, imageErrors, STARTER_LISTING } from "../dist/core/listing.js";

const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(8)]);
const ok = { description: "Short", longDescription: "Long", category: "FASHION", tags: ["a", "b"] };

test("listing.json rules match the server", () => {
  assert.deepEqual(listingErrors(ok), []);
  assert.deepEqual(listingErrors(JSON.parse(STARTER_LISTING)), []);
  for (const patch of [{ category: "NOPE" }, { category: undefined }, { description: "x".repeat(241) }, { longDescription: "x".repeat(4001) }, { tags: "a" }, { tags: ["a,b"] }, { tags: Array(11).fill("t") }, { tags: ["x".repeat(201)] }, { description: 5 }]) {
    assert.ok(listingErrors({ ...ok, ...patch }).length, JSON.stringify(patch));
  }
  assert.ok(listingErrors([]).length);
  assert.deepEqual(listingBody(ok), { description: "Short", longDescription: "Long", category: "FASHION", tags: "a, b" });
});

test("image checks reject empty, oversize and spoofed files", () => {
  assert.deepEqual(imageErrors("a.png", PNG, "image/png"), []);
  assert.equal(imageErrors("a.png", Buffer.alloc(0), "image/png").length, 1);
  assert.equal(imageErrors("a.png", Buffer.alloc(10 * 1024 * 1024 + 1), "image/png").length, 1);
  assert.equal(imageErrors("a.jpg", PNG, "image/jpeg").length, 1);
});

test("listing folder reads banner first, screenshots in number order, and reports problems", async () => {
  const dir = await mkdtemp(join(tmpdir(), "listing-"));
  try {
    await writeFile(join(dir, "listing.json"), JSON.stringify(ok));
    for (const f of ["screenshot-2.png", "screenshot-10.png", "banner.png", "screenshot-1.png"]) await writeFile(join(dir, f), PNG);
    const r = await readListingFolder(dir);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.images.map((i) => i.name), ["banner.png", "screenshot-1.png", "screenshot-2.png", "screenshot-10.png"]);
    await writeFile(join(dir, "screenshot-3.gif"), PNG);
    await writeFile(join(dir, "banner.webp"), PNG);
    const bad = await readListingFolder(dir);
    assert.ok(bad.errors.some((e) => e.includes("screenshot-3.gif")));
    assert.ok(bad.errors.some((e) => e.includes("banner.webp")));
    for (let i = 3; i <= 9; i++) await writeFile(join(dir, `screenshot-${i}.png`), PNG);
    assert.ok((await readListingFolder(dir)).errors.some((e) => e.includes("at most 8")));
  } finally { await rm(dir, { recursive: true }); }
});

test("missing listing.json and incomplete review data are listed exactly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "listing-"));
  try { assert.ok((await readListingFolder(dir)).errors[0].includes("not found")); } finally { await rm(dir, { recursive: true }); }
  assert.equal(missingForReview({ description: " ", previewUrl: null }).length, 2);
  assert.equal(missingForReview({ description: "d", previewUrl: null }).length, 1);
  assert.deepEqual(missingForReview({ description: "d", previewUrl: "u" }), []);
});

test("submit: first publish lists what is missing, then sends REVIEW; approved themes keep the version path", async () => {
  const { createServer } = await import("node:http");
  const calls = [];
  const state = { status: "DRAFT", description: "", previewUrl: null };
  const srv = createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      calls.push(`${req.method} ${req.url}`);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.method === "GET" ? state : { success: true }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const root = await mkdtemp(join(tmpdir(), "mc-sub-"));
  const cwd = process.cwd(); const log = console.log; console.log = () => {};
  try {
    const store = await import("../dist/core/store.js");
    await store.saveTokens({ access_token: "mc_at_x", refresh_token: "mc_rt_x", expires_at: Date.now() + 3600_000, api_url: `http://127.0.0.1:${srv.address().port}` });
    await writeFile(join(root, "mycatalog.json"), JSON.stringify({ themeId: "t", versionId: "v" }));
    process.chdir(root);
    const { submit } = await import("../dist/commands/theme/index.js");
    await assert.rejects(submit(), /Missing:\n- description[\s\S]*- banner/);
    assert.ok(!calls.some((c) => c.includes("/status")));
    Object.assign(state, { description: "d", previewUrl: "u" });
    await submit();
    assert.equal(calls.at(-1), "POST /api/developer/themes/t/status");
    state.status = "REVIEW"; await assert.rejects(submit(), /cannot be submitted/);
    state.status = "APPROVED"; await submit();
    assert.equal(calls.at(-1), "POST /api/developer/themes/t/versions/v/submit");
  } finally { console.log = log; process.chdir(cwd); srv.close(); await rm(root, { recursive: true, force: true }); }
});

test("theme listing: dry-run sends nothing; upload replaces old images; bad folder sends nothing", async () => {
  const { createServer } = await import("node:http");
  const calls = [];
  const srv = createServer((req, res) => {
    req.resume(); req.on("end", () => {
      calls.push(`${req.method} ${req.url}`);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.method === "GET" ? { screenshotUrls: ["old1", "old2"] } : { success: true }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const root = await mkdtemp(join(tmpdir(), "mc-list-"));
  const cwd = process.cwd(); const log = console.log; console.log = () => {};
  try {
    const store = await import("../dist/core/store.js");
    await store.saveTokens({ access_token: "mc_at_x", refresh_token: "mc_rt_x", expires_at: Date.now() + 3600_000, api_url: `http://127.0.0.1:${srv.address().port}` });
    await writeFile(join(root, "mycatalog.json"), JSON.stringify({ themeId: "t" }));
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(root, "listing"));
    await writeFile(join(root, "listing/listing.json"), JSON.stringify(ok));
    await writeFile(join(root, "listing/banner.png"), PNG);
    process.chdir(root);
    const { listing } = await import("../dist/commands/theme/index.js");
    await listing(true); assert.deepEqual(calls, []);
    await listing();
    assert.deepEqual(calls, ["PATCH /api/developer/themes/t", "GET /api/developer/themes/t", "POST /api/developer/themes/t/screenshots", "DELETE /api/developer/themes/t/screenshots?url=old1", "DELETE /api/developer/themes/t/screenshots?url=old2"]);
    calls.length = 0;
    await writeFile(join(root, "listing/banner.png"), Buffer.from("nope"));
    await assert.rejects(listing(), /content does not match/); assert.deepEqual(calls, []);
  } finally { console.log = log; process.chdir(cwd); srv.close(); await rm(root, { recursive: true, force: true }); }
});

test("loadConfig treats the empty ids init writes as unset, but rejects bad ids", async () => {
  const { loadConfig } = await import("../dist/core/config.js");
  const dir = await mkdtemp(join(tmpdir(), "mc-cfg-"));
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    await writeFile("mycatalog.json", JSON.stringify({ themeId: "abc123", versionId: "", storeId: "" }));
    assert.deepEqual(await loadConfig(), { themeId: "abc123" });
    await writeFile("mycatalog.json", JSON.stringify({ themeId: "../x" }));
    await assert.rejects(loadConfig(), /Invalid themeId/);
  } finally {
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  }
});

test("readListingFolder rejects symlinked and oversized images without reading them", async () => {
  const { symlink, truncate } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "mc-listing-sec-"));
  try {
    await writeFile(join(dir, "listing.json"), STARTER_LISTING);
    await symlink("/dev/zero", join(dir, "banner.png"));
    await writeFile(join(dir, "screenshot-1.png"), "");
    await truncate(join(dir, "screenshot-1.png"), 11 * 1024 * 1024);
    const { images, errors } = await readListingFolder(dir);
    assert.equal(images.length, 0);
    assert.ok(errors.some((e) => e.startsWith("banner.png: must be a regular file")));
    assert.ok(errors.some((e) => e.startsWith("screenshot-1.png: must be between")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("theme create: makes theme + 1.0.0 draft, saves both ids; a failed draft retries without a second theme", async () => {
  const { createServer } = await import("node:http");
  const calls = [];
  let failDraft = true;
  const srv = createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      calls.push(`${req.method} ${req.url} ${b}`);
      res.setHeader("content-type", "application/json");
      if (req.url.endsWith("/versions") && failDraft) { res.statusCode = 500; return res.end(JSON.stringify({ error: "boom" })); }
      res.statusCode = 201;
      res.end(JSON.stringify(req.url.endsWith("/versions") ? { version: { id: "v1" } } : { theme: { id: "t1" } }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const root = await mkdtemp(join(tmpdir(), "mc-create-"));
  const cwd = process.cwd(); const log = console.log; console.log = () => {};
  try {
    const store = await import("../dist/core/store.js");
    await store.saveTokens({ access_token: "mc_at_x", refresh_token: "mc_rt_x", expires_at: Date.now() + 3600_000, api_url: `http://127.0.0.1:${srv.address().port}` });
    await writeFile(join(root, "mycatalog.json"), JSON.stringify({ themeId: "", versionId: "", storeId: "" }));
    process.chdir(root);
    const { create } = await import("../dist/commands/theme/index.js");
    const { loadConfig } = await import("../dist/core/config.js");
    await assert.rejects(create("x"), /2 to 60 characters/); assert.deepEqual(calls, []);
    await assert.rejects(create("Atelier"));
    assert.deepEqual(await loadConfig(), { themeId: "t1" });
    failDraft = false;
    await create();
    assert.equal(calls.filter((c) => c.startsWith("POST /api/developer/themes ")).length, 1);
    assert.match(calls[0], /"name":"Atelier".*"liquidDraft":true/);
    assert.match(calls.at(-1), /^POST \/api\/developer\/themes\/t1\/versions .*"emptyLiquidDraft":true/);
    assert.deepEqual(await loadConfig(), { themeId: "t1", versionId: "v1" });
    await assert.rejects(create("Other"), /already points at a theme/);
  } finally { console.log = log; process.chdir(cwd); srv.close(); await rm(root, { recursive: true, force: true }); }
});

test("buy-box: init's product starter has the slot; check warns when a product template lacks it", async () => {
  const { init, check } = await import("../dist/commands/theme/index.js");
  const { readFile } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "mc-buybox-"));
  const cwd = process.cwd(); const log = console.log; const warn = console.warn; const warnings = [];
  console.log = () => {}; console.warn = (m) => warnings.push(String(m));
  try {
    await init(root); process.chdir(root);
    assert.match(await readFile(join(root, "sections/product.liquid"), "utf8"), /data-mc-buy-box/);
    await check();
    assert.ok(!warnings.some((w) => w.includes("data-mc-buy-box")));
    await writeFile(join(root, "sections/product.liquid"), '<h1>{{ product.title }}</h1>{% schema %}{"name":"Product","settings":[]}{% endschema %}');
    await check();
    assert.ok(warnings.some((w) => w.startsWith("Warning: sections/product.liquid:") && w.includes("data-mc-buy-box")));
  } finally { console.log = log; console.warn = warn; process.chdir(cwd); await rm(root, { recursive: true, force: true }); }
});

test("push prints server warnings for any file (sections and snippets), at most 10, strings only", async () => {
  const { printServerWarnings } = await import("../dist/commands/theme/index.js");
  const warn = console.warn; const out = [];
  console.warn = (m) => out.push(String(m));
  try {
    printServerWarnings("snippets/tb-card.liquid", { warnings: ["Buy box has option buttons but no variant markers", 5, null] });
    printServerWarnings("snippets/x.liquid", { success: true });
    printServerWarnings("snippets/y.liquid", { warnings: Array.from({ length: 15 }, (_, i) => `w${i}`) });
  } finally { console.warn = warn; }
  assert.equal(out[0], "Warning: snippets/tb-card.liquid: Buy box has option buttons but no variant markers");
  assert.equal(out.length, 11);
});
