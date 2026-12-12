import test from 'node:test';
import assert from 'node:assert/strict';
import { openSync, readSync, closeSync, existsSync } from 'node:fs';
import { act } from 'react';
import { createPluginEnv, mountSettingsCard, settle } from './load-client.mjs';
import { defaultSpec, mountModelMenu } from './harness.mjs';

const asar = process.env.DSH_ASAR || '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar';

function readAsar(file) {
  const fd = openSync(asar, 'r');
  try {
    const header = Buffer.alloc(16);
    readSync(fd, header, 0, header.length, 0);
    const index = Buffer.alloc(header.readUInt32LE(12));
    readSync(fd, index, 0, index.length, 16);
    let entry = JSON.parse(index.toString());
    for (const name of file.split('/')) entry = entry.files[name];
    const data = Buffer.alloc(entry.size);
    readSync(fd, data, 0, data.length, 8 + header.readUInt32LE(4) + Number(entry.offset));
    return data.toString();
  } finally { closeSync(fd); }
}

test('DSH 0.3 模块表清理不再全局扫 data-plugin，菜单和设置页样式保活', {
  skip: existsSync(asar) ? false : 'Set DSH_ASAR to an installed DeepSeek Harness app.asar',
}, async () => {
  const root = 'dsh/node_modules/@deepseek-ai/dsh-client-modules/';
  // 校验对象是加载器契约（样式归属与生命周期清理），不是某个具体补丁版本：
  // 宿主升级后只要仍是 0.2/0.3 的模块加载器就该继续跑，避免测试因版本号漂移而假失败。
  const hostVersion = JSON.parse(readAsar(root + 'package.json')).version;
  assert.match(hostVersion, /^0\.[23]\./, `unexpected host line: ${hostVersion}`);
  const prior = Object.fromEntries(['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const env = createPluginEnv();
  let card;
  try {
    const view = mountModelMenu(env.document, defaultSpec());
    await settle(env.window);
    await act(async () => { card = mountSettingsCard(env); });
    const styles = ['dsh-liao-models-style', 'dsh-liao-models-settings-style'].map(id => env.document.getElementById(id));
    assert.ok(styles.every(Boolean), 'Both real style injection paths must have mounted');
    const display = env.window.getComputedStyle(view.items[1]).display;
    const preferences = env.window.localStorage.getItem('dsh-liao-models-state-v1');

    let registration;
    env.window.__ModuleLoader__ = { load: value => { registration = value; } };
    new Function('window', 'document', readAsar(root + 'lib/client.js'))(env.window, env.document);
    const bootstrap = { id: '@deepseek-ai/dsh-client-modules', exports: registration.factory(() => { throw Error('Unexpected loader dependency'); }) };
    const target = { mode: 'queue', pendingQueue: [], load(value) { this.pendingQueue.push(value); } };
    const modules = new bootstrap.exports.ClientModuleSystem({ manifest: { modules: [] }, staticModules: [], registrationTarget: target, bootstrapModule: bootstrap });

    for (let cycle = 0; cycle < 2; cycle++) {
      const id = `foreign-style-probe-${cycle}`;
      modules.updateManifest({
        modules: [{ id, rev: '1', url: `/??${id}/client.js&rev=1`, inject: [], external: [], isolation: { script: false, style: false } }],
        plugins: [],
      }, []);
      modules.register({ id, factory() {
        const other = env.document.createElement('style');
        other.setAttribute('data-plugin', id);
        other.textContent = '.foreign-probe { display: block; }';
        env.document.head.append(other);
        return { apply() {} };
      } });
      await modules.import(id);
      const owners = styles.map(style => style.getAttribute('data-plugin'));
      modules.updateManifest({ modules: [], plugins: [] }, []);
      modules.prune([]);
      assert.ok(styles.every(style => style.isConnected), `Module pruning removed organizer styles claimed as ${owners}`);
      assert.deepEqual(owners, ['dsh-liao-models', 'dsh-liao-models']);
      // 0.3 的 DocumentStyles 只清理它按 meta().stylesheets 创建的节点；模块表不会扫掉
      // 其他插件自持的 <style>。这里保留反例，防止以后又退化为全局清理。
      const foreignStyle = env.document.querySelector(`style[data-plugin="${id}"]`);
      assert.ok(foreignStyle, 'Module pruning must not sweep arbitrary data-plugin styles');
      foreignStyle.remove();
      assert.equal(env.window.getComputedStyle(view.items[1]).display, display);
      assert.equal(env.window.localStorage.getItem('dsh-liao-models-state-v1'), preferences);
    }

    await act(async () => { card.unmount(); card = null; });
    assert.equal(styles[1].isConnected, false);
    assert.equal(styles[0].isConnected, true, 'Settings unmount must not remove menu styles');
    env.dispose();
    assert.equal(styles[0].isConnected, false);
  } finally {
    if (card) await act(async () => card.unmount());
    env.dispose();
    env.window.close();
    for (const [key, descriptor] of Object.entries(prior)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('DSH 0.3 的模型菜单与分组原语仍提供插件依赖的语义标记', {
  skip: existsSync(asar) ? false : 'Set DSH_ASAR to an installed DeepSeek Harness app.asar',
}, () => {
  const root = 'dsh/node_modules/@deepseek-ai/';
  const hostVersion = JSON.parse(readAsar(root + 'dsh/package.json')).version;
  if (!/^0\.3\./.test(hostVersion)) return;

  const modelSelect = readAsar(root + 'dsh-client-ui-model-selection/src/client/ModelSelect.tsx');
  const menuSurface = readAsar(root + 'dsh-client-ui-primitives/src/client/MenuSurface.tsx');
  const menuGroup = readAsar(root + 'dsh-client-ui-primitives/src/client/MenuGroup.tsx');
  const documentStyles = readAsar(root + 'dsh-client-ui-renderer/src/client/styles/document-styles.ts');

  assert.match(modelSelect, /role="menuitemradio"/);
  assert.match(modelSelect, /role="searchbox"/);
  assert.match(modelSelect, /aria-controls=\{`\$\{id\}-models`\}/);
  assert.match(modelSelect, /role="menu"/);
  assert.match(modelSelect, /css\.modelName/);
  assert.match(menuSurface, /data-menu-material="translucent"/);
  assert.match(menuGroup, /section role="group"/);
  assert.match(menuGroup, /data-menu-group-heading/);
  assert.match(documentStyles, /record\.element\.remove\(\)/);
  assert.match(documentStyles, /element\.setAttribute\('data-plugin', owner\)/);
  assert.match(documentStyles, /element\.setAttribute\('data-path', path\)/);
  assert.doesNotMatch(documentStyles, /querySelectorAll\(['"]style/);
});
