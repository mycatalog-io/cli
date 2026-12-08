import test from "node:test";
import assert from "node:assert/strict";
import { pluginLayoutError } from "../dist/core/plugin-layout.js";

const plugin = { type: '@plugin', plugin: 'reviews', block: 'reviews.widget', title: 'Reviews', width: 'full', settings: { count: 2 } };
test('portable plugin entry accepts presentation and rejects IDs, malformed input and excess settings', () => {
  assert.equal(pluginLayoutError(plugin), null);
  for (const patch of [{ plugin: 'Bad slug' }, { block: '../widget' }, { block: '' }, { title: 42 }, { width: 'wide' }, { settings: [] }, { settings: null }, { settings: { value: 'é'.repeat(4096) } }, { installationId: 'foreign' }, { pluginInstallationId: 'foreign' }, { pluginId: 'foreign' }, { settings: { nested: { pluginId: 'foreign' } } }]) {
    assert.ok(pluginLayoutError({ ...plugin, ...patch }), JSON.stringify(patch));
  }
  assert.equal(pluginLayoutError({ ...plugin, settings: { value: 'x'.repeat(8178) } }), null);
});


test('theme check validates plugin limits and product main ordering in actual layout files', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { check } = await import('../dist/commands/theme/index.js');
  const root = await mkdtemp(join(tmpdir(), 'plugin-layout-'));
  const previous = process.cwd();
  const log = console.log;
  try {
    await mkdir(join(root, 'templates'));
    await mkdir(join(root, 'sections'));
    process.chdir(root);
    console.log = () => {};
    for (const file of ['index', 'product']) {
      const path = join(root, `templates/${file}.json`);
      const sections = Array.from({ length: 10 }, () => plugin);
      if (file === 'product') sections.splice(5, 0, { type: '@main' });
      await writeFile(path, JSON.stringify({ sections }));
      await check();
      await writeFile(path, JSON.stringify({ sections: [...sections, plugin] }));
      await assert.rejects(check(), /at most 10/);
      for (const patch of [{ pluginId: 'foreign' }, { plugin: 'Bad' }, { block: '../bad' }, { settings: { data: 'x'.repeat(8192) } }, { settings: { installationId: 'foreign' } }]) {
        const sections = [{ ...plugin, ...patch }];
        if (file === 'product') sections.push({ type: '@main' });
        await writeFile(path, JSON.stringify({ sections }));
        await assert.rejects(check());
      }
      if (file === 'product') for (const sections of [[plugin], [plugin, { type: '@main' }, { type: '@main' }], [{ type: '@main', settings: {} }]]) {
        await writeFile(path, JSON.stringify({ sections }));
        await assert.rejects(check(), /@main/);
      }
      await rm(path);
    }
  } finally {
    console.log = log;
    process.chdir(previous);
    await rm(root, { recursive: true, force: true });
  }
});
