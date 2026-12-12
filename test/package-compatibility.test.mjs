import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dshRange = '>=0.2.1-rc.2 <0.4.0-0';
const dshPeers = [
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-model-selection',
  '@deepseek-ai/dsh-client-ui-plugin-manager',
];

test('DSH 0.3.0-rc.1 兼容声明与 React 19 测试环境保持一致', () => {
  assert.equal(manifest.engines.dsh, dshRange);
  for (const name of dshPeers) {
    assert.equal(manifest.peerDependencies[name], dshRange, name);
    assert.equal(manifest.devDependencies[name], dshRange, name);
  }
  assert.equal(manifest.dsh.compatibility.dshReleases['0.3.0-rc.1'], 'compatible');
  assert.equal(manifest.devDependencies.react, '^19.3.1');
  assert.equal(manifest.devDependencies['react-dom'], '^19.3.1');
  assert.deepEqual([...manifest.dsh.client.inject].sort(), [...dshPeers].sort());
});
