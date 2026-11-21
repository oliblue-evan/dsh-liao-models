/**
 * 可用性圆点（v7）：绿点＝实测可用，红点＝实测不可用，无点＝未检测。
 *
 * 这个功能最容易做错的地方，正是「未检测」和「可用」的区别：
 * 若把缺失项补成 ok，一个从没试过的模型会被显示成能用 —— 比显示成不能用更骗人。
 * 所以这里每条断言都围绕「三态不能塌成两态」来写。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { clientScope } from './extract-client.mjs';
import { createPluginEnv, settle, mountSettingsCard, chooseSetting } from './load-client.mjs';
import { defaultSpec, mountModelMenu, openPanelViaHeading } from './harness.mjs';

const STORAGE = 'dsh-liao-models-state-v1';
const AVAIL_ATTR = 'data-mo-avail';
const idKey = (provider, model) => JSON.stringify(['id', provider, model]);
const stored = env => JSON.parse(env.window.localStorage.getItem(STORAGE));
const L = clientScope([
  'normalizeState', 'emptyState', 'serializeState', 'resetUserData', 'readPreferenceBackup',
  'makePreferenceBackup', 'mergePreferenceBackup', 'STATE_VERSION', 'BROWSE_DEFAULTS',
]);

// ── 纯逻辑 ──────────────────────────────────────────────────────────────

test('默认打开圆点显示；availability 默认空表＝全部未检测', () => {
  const s = L.normalizeState({});
  assert.equal(s.showAvailability, true);
  assert.deepEqual(s.availability, {});
  assert.equal(L.emptyState().showAvailability, true);
  assert.equal(L.STATE_VERSION, 7);
});

test('只认 ok / bad：脏值被丢弃而不是降级成「可用」', () => {
  const k = idKey('p', 'a'), k2 = idKey('p', 'b'), k3 = idKey('p', 'c'), k4 = idKey('p', 'd');
  const s = L.normalizeState({ availability: {
    [k]: 'ok', [k2]: 'bad', [k3]: 'working', [k4]: true,
    [idKey('p', 'e')]: '', [idKey('p', 'f')]: 'OK', [idKey('p', 'g')]: null,
  } });
  assert.deepEqual(s.availability, { [k]: 'ok', [k2]: 'bad' }, '未识别值必须整条丢掉，不能变成 ok');
});

test('v6 老数据升 v7：记录原样保留，新字段补默认', () => {
  const k = idKey('p', 'a');
  const s = L.normalizeState({ version: 6, favorites: [k], hidden: [k], aliases: { [k]: '小闪' }, fontSize: 14 });
  assert.equal(s.version, 7);
  assert.deepEqual(s.favorites, [k]);
  assert.deepEqual(s.hidden, [k]);
  assert.equal(s.aliases[k], '小闪');
  assert.equal(s.fontSize, 14);
  assert.deepEqual(s.availability, {});
  assert.equal(s.showAvailability, true);
});

test('v1 显示名键迁移同样作用于可用性标记', () => {
  // v1 的键是 `来源::模型` 拼串，迁到 v2 的 JSON 二元组（三元组 idKey 由目录确认后再映射）。
  const legacy = 'DeepSeek::DeepSeek-V4-Pro';
  const s = L.normalizeState({ version: 1, hidden: [legacy], availability: { [legacy]: 'bad' } });
  assert.deepEqual(s.availability, { [JSON.stringify(['DeepSeek', 'DeepSeek-V4-Pro'])]: 'bad' });
  assert.deepEqual(s.hidden, [JSON.stringify(['DeepSeek', 'DeepSeek-V4-Pro'])]);
});

test('「清空偏好数据」连可用性一起清（它是记录，不是显示设置）', () => {
  const k = idKey('p', 'a');
  const cleared = L.resetUserData({ availability: { [k]: 'ok' }, favorites: [k], fontSize: 14, showAvailability: false });
  assert.deepEqual(cleared.availability, {});
  assert.deepEqual(cleared.favorites, []);
  assert.equal(cleared.fontSize, 14, '字号属于设置，不该被清空');
  assert.equal(cleared.showAvailability, false, '开关属于设置，不该被清空');
});

test('备份往返：availability 能导出也能导入', () => {
  const k = idKey('p', 'a'), k2 = idKey('p', 'b');
  const state = { version: 7, hidden: [k], availability: { [k]: 'bad', [k2]: 'ok' } };
  const text = JSON.stringify(L.makePreferenceBackup(state));
  assert.deepEqual(L.readPreferenceBackup(text).availability, { [k]: 'bad', [k2]: 'ok' });
});

test('备份校验：availability 形状不对要拒绝（不能静默吞掉）', () => {
  const k = idKey('p', 'a');
  const wrap = availability => JSON.stringify({ format: 'dsh-liao-models', version: 1, state: { version: 7, favorites: [], recents: [], hidden: [], aliases: {}, availability } });
  assert.doesNotThrow(() => L.readPreferenceBackup(wrap({ [k]: 'ok' })));
  assert.doesNotThrow(() => L.readPreferenceBackup(wrap(undefined)), '老备份没有该字段，必须仍可导入');
  assert.throws(() => L.readPreferenceBackup(wrap({ [k]: 'maybe' })), /availability/);
  assert.throws(() => L.readPreferenceBackup(wrap({ garbage: 'ok' })), /availability/, '键必须是合法模型键');
  assert.throws(() => L.readPreferenceBackup(wrap([])), /availability/);
});

test('合并导入：本机标记优先，导入只填补本机没有的（可用性是外部事实）', () => {
  const mine = idKey('p', 'a'), theirs = idKey('p', 'b'), both = idKey('p', 'c');
  const local = { version: 7, availability: { [mine]: 'ok', [both]: 'ok' } };
  const incoming = { version: 7, availability: { [theirs]: 'bad', [both]: 'bad' } };
  const merged = L.mergePreferenceBackup(local, incoming, 'merge');
  assert.deepEqual(merged.availability, { [mine]: 'ok', [theirs]: 'bad', [both]: 'ok' },
    '冲突时保留本机（本机可能刚被用户手动改过）');
});

test('替换导入：availability 整体换掉', () => {
  const mine = idKey('p', 'a'), theirs = idKey('p', 'b');
  const merged = L.mergePreferenceBackup({ version: 7, availability: { [mine]: 'ok' } }, { version: 7, availability: { [theirs]: 'bad' } }, 'replace');
  assert.deepEqual(merged.availability, { [theirs]: 'bad' });
});

test('序列化往返不丢标记（落盘的永远是干净数据）', () => {
  const k = idKey('p', 'a');
  const s = L.normalizeState(L.serializeState({ version: 7, availability: { [k]: 'bad' } }));
  assert.equal(s.availability[k], 'bad');
});

// ── 真实 DOM：原生菜单行 ─────────────────────────────────────────────────

const catalogOf = spec => spec.providers.map(p => ({ id: p.id, name: p.label, models: p.models.map(m => ({ ...m })) }));

async function setupMenu({ state, spec = defaultSpec() } = {}) {
  // autoMount:false —— 偏好必须在 plugin.apply 之前落盘，否则启动时读到的是空状态。
  const env = createPluginEnv({ autoMount: false });
  // 必须注入宿主目录：没有它，插件会把键回退成「显示名二元组」，
  // 而真实环境里落盘的是 ["id", providerId, modelId] 三元组。
  const groups = catalogOf(spec);
  env.ctx.get = name => name === 'modelDirectories'
    ? { catalog: { store: { getSnapshot: () => ({ value: { groups } }), subscribe: () => () => {} } } }
    : null;
  if (state) env.window.localStorage.setItem(STORAGE, JSON.stringify(state));
  env.plugin.apply(env.ctx);
  const view = mountModelMenu(env.document, spec);
  await settle(env.window);
  return { env, view };
}

test('原生行：ok 画绿点、bad 画红点、未检测不写属性', async () => {
  const { env, view } = await setupMenu({ state: {
    version: 7,
    availability: { [idKey('deepseek-account', 'DeepSeek-V4.1-Flash')]: 'ok', [idKey('deepseek-account', 'DeepSeek-V4-Pro')]: 'bad' },
  } });
  const items = view.sections[0].querySelectorAll('button[role="menuitemradio"]');
  assert.equal(items[0].getAttribute(AVAIL_ATTR), 'ok');
  assert.equal(items[1].getAttribute(AVAIL_ATTR), 'bad');
  assert.equal(items[2].hasAttribute(AVAIL_ATTR), false, '未检测的行不能有属性');
  assert.equal(items[3].hasAttribute(AVAIL_ATTR), false);
  env.dispose();
});

test('关掉开关：属性被摘掉，但数据仍在（重新打开就回来）', async () => {
  const key = idKey('deepseek-account', 'DeepSeek-V4-Pro');
  const { env, view } = await setupMenu({ state: { version: 7, showAvailability: false, availability: { [key]: 'bad' } } });
  const items = view.sections[0].querySelectorAll('button[role="menuitemradio"]');
  assert.equal(items[1].hasAttribute(AVAIL_ATTR), false, '开关关掉时不该显示圆点');
  assert.equal(stored(env).availability[key], 'bad', '关掉显示不能顺手删数据');
  env.dispose();
});

test('★ React 换掉行节点后圆点必须回来（与隐藏标记同一类回归）', async () => {
  const key = idKey('deepseek-account', 'DeepSeek-V4.1-Flash');
  const { env, view } = await setupMenu({ state: { version: 7, availability: { [key]: 'ok' } } });
  const section = view.sections[0];
  const old = section.querySelector('button[role="menuitemradio"]');
  assert.equal(old.getAttribute(AVAIL_ATTR), 'ok');
  // 模拟 React 按 key 复用/替换：新节点没有我们的属性，而组内条数完全没变。
  const fresh = old.cloneNode(true);
  fresh.removeAttribute(AVAIL_ATTR);
  section.replaceChild(fresh, old);
  await settle(env.window);
  assert.equal(fresh.getAttribute(AVAIL_ATTR), 'ok', '标记必须被重新贴上，否则圆点静默消失');
  env.dispose();
});

test('卸载时还原圆点属性', async () => {
  const key = idKey('deepseek-account', 'DeepSeek-V4.1-Flash');
  const { env, view } = await setupMenu({ state: { version: 7, availability: { [key]: 'ok' } } });
  const row = view.sections[0].querySelector('button[role="menuitemradio"]');
  assert.equal(row.getAttribute(AVAIL_ATTR), 'ok');
  env.dispose();
  assert.equal(row.hasAttribute(AVAIL_ATTR), false, 'dispose 不该在宿主 DOM 上留下痕迹');
});

// ── 真实 DOM：插件面板行 ─────────────────────────────────────────────────

test('面板行显示圆点；整理视图里三态循环标记', async () => {
  const okKey = idKey('deepseek-account', 'DeepSeek-V4.1-Flash');
  const { env, view } = await setupMenu({ state: { version: 7, availability: { [okKey]: 'ok' } } });
  const panel = openPanelViaHeading(env, view);
  // 槽位**整表统一**：4 行都有 7px 槽，只有被标记的那行上色。
  // 只给已标记的行插元素会让有/无标记的行文字左右错开，看着像排版坏了。
  const dots = panel.querySelectorAll('.mo-avail');
  assert.equal(dots.length, 4, '有标记时该来源所有行都预留槽位（保证对齐）');
  assert.deepEqual([...dots].map(d => d.getAttribute('data-avail')),
    ['ok', 'none', 'none', 'none'], '未标记的行保留空槽，不是没有槽');
  assert.equal(panel.getAttribute('data-mo-avail-mode'), '1');
  for (const dot of dots) assert.equal(dot.getAttribute('aria-hidden'), 'true', '圆点是装饰，读屏靠标题文本');

  // 进入整理视图，点「标可用」→ ok（未检测的行）
  panel.querySelector('[data-act="manage"]').click();
  await settle(env.window);
  const badRow = [...panel.querySelectorAll('[data-act="mark-avail"]')].find(b => b.dataset.key === idKey('deepseek-account', 'DeepSeek-V4-Pro'));
  assert.equal(badRow.textContent, '标可用');
  badRow.click(); await settle(env.window);
  assert.equal(stored(env).availability[idKey('deepseek-account', 'DeepSeek-V4-Pro')], 'ok');
  // 再点 → bad（红）
  const again = [...panel.querySelectorAll('[data-act="mark-avail"]')].find(b => b.dataset.key === idKey('deepseek-account', 'DeepSeek-V4-Pro'));
  assert.equal(again.textContent, '可用');
  again.click(); await settle(env.window);
  assert.equal(stored(env).availability[idKey('deepseek-account', 'DeepSeek-V4-Pro')], 'bad');
  // 再点 → 回到未检测：键必须被删掉，而不是留个空串
  const third = [...panel.querySelectorAll('[data-act="mark-avail"]')].find(b => b.dataset.key === idKey('deepseek-account', 'DeepSeek-V4-Pro'));
  assert.equal(third.textContent, '不可用');
  third.click(); await settle(env.window);
  assert.equal('availability' in stored(env) && idKey('deepseek-account', 'DeepSeek-V4-Pro') in stored(env).availability, false,
    '未检测必须是「没有这条记录」，否则导出备份里会留空串残迹');
  env.dispose();
});

test('整理按手动标记筛选，圆点关闭时仍可搜索和更新筛选结果', async (t) => {
  const goodKey = idKey('deepseek-account', 'DeepSeek-V4.1-Flash');
  const badKey = idKey('deepseek-account', 'DeepSeek-V4-Pro');
  const { env, view } = await setupMenu({ state: { version: 7, showAvailability: false, seriesState: 'collapsed', availability: { [goodKey]: 'ok', [badKey]: 'bad' } } });
  t.after(() => env.dispose());
  const panel = openPanelViaHeading(env, view);
  panel.querySelector('[data-act="manage"]').click();
  const filter = value => panel.querySelector('[data-filter="' + value + '"]');
  const marks = () => Array.from(panel.querySelectorAll('[data-act="mark-avail"]'));
  filter('none').click();
  assert.deepEqual(marks().map(button => button.dataset.availState), ['none', 'none']);
  assert.equal(marks()[0].closest('[hidden]'), null);
  filter('ok').click();
  assert.deepEqual(marks().map(button => button.dataset.key), [goodKey]);
  assert.equal(panel.querySelector('.mo-avail'), null);
  const mark = marks()[0];
  mark.focus();
  mark.click();
  assert.equal(marks().length, 0);
  assert.equal(env.document.activeElement, filter('ok'));
  filter('bad').click();
  assert.deepEqual(new Set(marks().map(button => button.dataset.key)), new Set([goodKey, badKey]));
  const search = panel.querySelector('.mo-search');
  search.value = 'deepseek pro';
  search.dispatchEvent(new env.window.Event('input', { bubbles: true }));
  assert.deepEqual(marks().map(button => button.dataset.key), [badKey]);
});

test('一个标记都没有时，面板不插槽、原生菜单不加缩进', async () => {
  const { env, view } = await setupMenu({ state: { version: 7 } });
  const panel = openPanelViaHeading(env, view);
  assert.equal(panel.querySelectorAll('.mo-avail').length, 0, '没标记就别占位');
  assert.equal(panel.hasAttribute('data-mo-avail-mode'), false);
  const surface = view.menu.closest('[data-menu-material]') || view.menu;
  assert.equal(surface.hasAttribute('data-mo-avail-mode'), false, '原生菜单不应凭空多一层缩进');
  env.dispose();
});

test('面板圆点与原生行同步（改一处，两处都变）', async () => {
  const key = idKey('deepseek-account', 'DeepSeek-V4-Flash');
  const { env, view } = await setupMenu({ state: { version: 7 } });
  const panel = openPanelViaHeading(env, view);
  panel.querySelector('[data-act="manage"]').click(); await settle(env.window);
  const btn = [...panel.querySelectorAll('[data-act="mark-avail"]')].find(b => b.dataset.key === key);
  btn.click(); await settle(env.window);
  const rows = view.sections[0].querySelectorAll('button[role="menuitemradio"]');
  assert.equal(rows[2].getAttribute(AVAIL_ATTR), 'ok', '面板里标记后，原生菜单行要立刻有圆点');
  env.dispose();
});

// ── 设置卡 ───────────────────────────────────────────────────────────────

test('设置卡：开关可切换，统计分开计数可用/不可用', async () => {
  const env = createPluginEnv({ autoMount: false });
  const spec = defaultSpec();
  const groups = spec.providers.map(p => ({ id: p.id, name: p.label, models: p.models.map(m => ({ ...m })) }));
  const okKey = idKey('deepseek-account', 'DeepSeek-V4.1-Flash'), badKey = idKey('deepseek-account', 'DeepSeek-V4-Pro');
  env.window.localStorage.setItem(STORAGE, JSON.stringify({
    version: 7, fontSize: 13, availability: { [okKey]: 'ok', [badKey]: 'bad' },
  }));
  env.ctx.get = name => name === 'modelDirectories'
    ? { catalog: { store: { getSnapshot: () => ({ value: { groups } }), subscribe: () => () => {} } } }
    : null;
  env.plugin.apply(env.ctx);
  const card = mountSettingsCard(env);
  await settle(env.window, 60);
  const root = card.container;
  const statTexts = [...root.querySelectorAll('.mo-stat')].map(x => x.textContent);
  assert.ok(statTexts.includes('1可用'), '可用计数应独立成项：' + statTexts.join('/'));
  assert.ok(statTexts.includes('1不可用'), '不可用计数应独立成项：' + statTexts.join('/'));
  const toggle = root.querySelector('[role="switch"][aria-label="显示可用性圆点"]');
  assert.ok(toggle, '设置卡应有可用性开关');
  assert.equal(toggle.getAttribute('aria-checked'), 'true');
  toggle.click();
  await settle(env.window, 40);
  assert.equal(stored(env).showAvailability, false);
  assert.deepEqual(Object.keys(stored(env).availability).sort(), [badKey, okKey].sort(), '关显示不动数据');
  card.unmount(); env.dispose();
});

// ── 徽标计数（顺带修复的回归）─────────────────────────────────────────────

const badgeOf = view => view.sections[0].querySelector('[data-menu-group-heading]').getAttribute('data-mo-badge');

test('★ 徽标只数可见模型：隐藏后来源标题的数字要变小', async () => {
  // 回归：applyHeadings 曾用「显示名二元组」去 indexOf 三元组的 state.hidden，
  // 永不命中 → 隐藏任意数量的模型，徽标始终等于总数，看起来像隐藏没生效。
  const hidden = [idKey('deepseek-account', 'DeepSeek-V4-Pro'), idKey('deepseek-account', 'DeepSeek-V4-Flash')];
  const { env, view } = await setupMenu({ state: { version: 7, hidden } });
  assert.equal(badgeOf(view), '(2)', '4 个模型隐藏 2 个后应显示 (2)');
  env.dispose();
});

test('徽标：全部隐藏显示 (0)，而不是虚高的总数', async () => {
  const spec = defaultSpec();
  const all = spec.providers[0].models.map(m => idKey('deepseek-account', m.id));
  const { env, view } = await setupMenu({ state: { version: 7, hidden: all } });
  assert.equal(badgeOf(view), '(0)');
  env.dispose();
});

test('徽标：未设置任何隐藏时仍等于总数（修复没把正常路径改坏）', async () => {
  const { env, view } = await setupMenu({});
  assert.equal(badgeOf(view), '(4)');
  env.dispose();
});

test('在面板里点隐藏，徽标当场跟着变（不必重开菜单）', async () => {
  const key = idKey('deepseek-account', 'DeepSeek-V4-Flash-Vision-Exp');
  const { env, view } = await setupMenu({ state: { version: 7 } });
  assert.equal(badgeOf(view), '(4)');
  const panel = openPanelViaHeading(env, view);
  panel.querySelector('[data-act="manage"]').click(); await settle(env.window);
  const hideBtn = [...panel.querySelectorAll('[data-act="hide"]')].find(b => b.dataset.key === key);
  hideBtn.click(); await settle(env.window);
  assert.equal(badgeOf(view), '(3)', '隐藏一个后徽标应立刻反映');
  env.dispose();
});
