import test from "node:test";
import assert from "node:assert/strict";
import { pickerWarnings, validateSectionSchema } from "../dist/core/validate.js";

test("catalog text references warn without failing schema validation", () => {
  const schema = { name: "Pickers", settings: [
    { id: "product_id", type: "text", label: "Product" },
    { id: "collection_handle", type: "textarea", label: "Collection" },
    { id: "chosen_id", type: "text", label: "Category ID" },
    { id: "heading", type: "text", label: "Heading" },
    { id: "featured_id", type: "text", label: "Featured" },
    { id: "product", type: "product", label: "Product" },
    { id: "handle", type: "text", label: "Social handle" },
  ], blocks: [{ type: "slide", name: "Slide", settings: [{ id: "chosen", type: "text", label: "Product ID" }] }] };
  assert.equal(validateSectionSchema(schema), null);
  const warnings = pickerWarnings(schema);
  assert.equal(warnings.length, 5);
  assert.match(warnings[0], /settings\[0\].*product picker/);
  assert.match(warnings[1], /collection picker/);
  assert.match(warnings[2], /category picker/);
  assert.match(warnings[4], /blocks\[0\].*product picker/);
});

test("theme check prints picker warnings and still passes", async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { check } = await import('../dist/commands/theme/index.js');
  const root = await mkdtemp(join(tmpdir(), 'picker-check-'));
  const previous = process.cwd();
  const warn = console.warn;
  const log = console.log;
  const warnings = [];
  const messages = [];
  try {
    await mkdir(join(root, 'sections'));
    await writeFile(join(root, 'sections/slide.liquid'), '<p>Slide</p>{% schema %}' + JSON.stringify({ name: 'Slide', settings: [{ id: 'product_id', type: 'text', label: 'Product ID' }] }) + '{% endschema %}');
    process.chdir(root);
    console.warn = (message) => warnings.push(message);
    console.log = (message) => messages.push(message);
    await check();
    assert.match(warnings[0], /Warning: sections\/slide.liquid:.*product picker/);
    assert.ok(messages.includes('Theme checks passed.'));
  } finally {
    console.warn = warn;
    console.log = log;
    process.chdir(previous);
    await rm(root, { recursive: true, force: true });
  }
});

test('theme check warns for section and block picker values in templates and still passes', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { check } = await import('../dist/commands/theme/index.js');
  const root = await mkdtemp(join(tmpdir(), 'layout-picks-'));
  const previous = process.cwd();
  const warn = console.warn;
  const log = console.log;
  const warnings = [];
  try {
    await mkdir(join(root, 'sections'));
    await mkdir(join(root, 'templates'));
    const schema = { name: 'Hero', settings: [{ id: 'items', type: 'product_list', label: 'Items' }], blocks: [{ type: 'slide', name: 'Slide', settings: [{ id: 'buy', type: 'product', label: 'Buy' }] }] };
    await writeFile(join(root, 'sections/hero.liquid'), '<p>Hero</p>{% schema %}' + JSON.stringify(schema) + '{% endschema %}');
    await writeFile(join(root, 'templates/index.json'), JSON.stringify({ sections: [{ type: 'hero', settings: { items: ['foreign'] }, blocks: [{ id: 'a', type: 'slide', settings: { buy: 'foreign' } }] }] }));
    process.chdir(root);
    console.warn = (message) => warnings.push(message);
    console.log = () => {};
    await check();
    assert.ok(warnings.some((w) => /^Listing warning/.test(w)), 'incomplete listing warns');
    warnings.splice(0, warnings.length, ...warnings.filter((w) => !/^Listing warning/.test(w)));
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /templates\/index.json: sections\[0\].settings.items: these ids belong to your store/);
    assert.match(warnings[1], /blocks\[0\].settings.buy/);
  } finally {
    console.warn = warn;
    console.log = log;
    process.chdir(previous);
    await rm(root, { recursive: true, force: true });
  }
});

test('cart page contract warnings identify required hooks without affecting other sections', async () => {
  const { cartPageWarnings } = await import('../dist/core/validate.js');
  assert.equal(cartPageWarnings('rail', '<div></div>').length, 0);
  assert.equal(cartPageWarnings('cart', '<div></div>').length, 4);
  assert.ok(cartPageWarnings('cart', '<div data-mc-cart-items></div>').some((warning) => warning.includes('template[data-mc-cart-item]')));
  assert.deepEqual(cartPageWarnings('cart', `<section data-mc-behavior="cart-page"><div data-mc-cart-items></div><template data-mc-cart-item><article></article></template><a data-mc-cart-checkout></a></section>`), []);
});
