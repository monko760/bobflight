/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* N6 Modes tab: 8-row firmware shows editable BEEPER/PREARM/AIRMODE/FAILSAFE ranges with Apply and quick-assign;
   4-row (pre-N6) firmware keeps the existing 4 modes and shows the new modes honestly disabled. */
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadUiTs } = require('./load-ui-ts.cjs');
const P = require('../dist');
let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log('PASS ' + name); }

const mock = new P.MockPortsModes();
const raw8 = mock.handle('modes', false, false).replace('arm_semantics: preview', 'arm_semantics: configured');
const newRows = ['mode: BEEPER,0,1,1700,2100,0', 'mode: PREARM,0,1,1700,2100,0', 'mode: AIRMODE,0,1,1700,2100,0', 'mode: FAILSAFE,0,1,1700,2100,0'];
const s8 = P.parseModes(raw8);
const s4 = P.parseModes(raw8.split('\r\n').filter((l) => !newRows.includes(l)).join('\r\n'));
const file = path.resolve(__dirname, '../../ui/src/pages/ModesPage.tsx');
function page(snapshot, connected = true) {
  const calls = [];
  const query = { snapshot, connected, pending: false, error: '', loadedAt: 1, execute: async (cmd, verify) => { calls.push(cmd); verify?.(snapshot); return snapshot; } };
  const react = { ...require('react'), useEffect: () => {}, useState: (initial) => [initial === null ? snapshot?.modes ?? null : initial, () => {}] };
  const component = loadUiTs(file, { react, '../protocol': P, './useConfigSnapshot': { useConfigSnapshot: () => query }, '../hooks/useHost': { useHost: () => { throw Error('Storage hook is outside the ModesPage unit render'); } } });
  return { tree: component.ModesPage(), calls };
}
function nodes(tree) { if (Array.isArray(tree)) return tree.flatMap(nodes); if (!tree || typeof tree !== 'object') return []; return [tree, ...nodes(tree.props?.children)]; }
function text(t) { return Array.isArray(t) ? t.map(text).join('') : t && typeof t === 'object' ? text(t.props?.children) : String(t ?? ''); }
const byId = (tree, id) => nodes(tree).find((n) => n.props?.['data-testid'] === id);
const labeled = (tree, label) => nodes(tree).filter((n) => (n.type === 'input' || n.type === 'select') && n.props?.['aria-label'] === label);
const button = (tree, label) => nodes(tree).find((n) => n.type === 'button' && text(n) === label);
const receiver = (tree) => nodes(tree).find((n) => typeof n.type === 'function' && n.type.name === 'ModeReceiver');
const NEW = ['BEEPER', 'PREARM', 'AIRMODE', 'FAILSAFE'];

async function main() {
  await test('N6 firmware (8 rows): all 4 radio-switch modes editable with AUX 1..12, bounds, Apply', async () => {
    const p = page(s8);
    assert.equal(byId(p.tree, 'modes-aux-unsupported'), undefined);
    assert.match(text(p.tree), /Radio-switch modes/);
    for (const n of NEW) {
      const fs = byId(p.tree, 'mode-range-' + n);
      assert.ok(fs, n + ' fieldset');
      assert.equal(fs.props.disabled, false, n + ' editable while disarmed');
      assert.equal(labeled(p.tree, n + ' enabled').length, 1);
      const aux = labeled(p.tree, n + ' AUX')[0];
      assert.equal(nodes(aux).filter((x) => x.type === 'option').length, 12);
      assert.equal(labeled(p.tree, n + ' minimum')[0].props.min, 900);
      assert.equal(labeled(p.tree, n + ' maximum')[0].props.max, 2100);
    }
    await button(p.tree, 'Apply Prearm').props.onClick();
    assert.deepEqual(p.calls, ['mode_range PREARM 0 1 1700 2100']);
    assert.deepEqual([...receiver(p.tree).props.assignable], ['ARM', ...NEW]);
    assert.ok(labeled(p.tree, 'ARM AUX').length >= 1 || nodes(p.tree).some((n) => n.props?.['aria-label'] === 'ARM AUX'), 'ARM editor kept');
  });
  await test('N6 firmware: armed disables the new mode editors', async () => {
    const armed = { ...s8, armed: true };
    const p = page(armed);
    for (const n of NEW) assert.equal(byId(p.tree, 'mode-range-' + n).props.disabled, true);
  });
  await test('pre-N6 firmware (4 rows): existing 4 modes unchanged, new modes honestly disabled', async () => {
    const p = page(s4);
    assert.match(text(byId(p.tree, 'modes-aux-unsupported')), /Requires firmware with modes_aux support/);
    for (const n of NEW) {
      const fs = byId(p.tree, 'mode-range-' + n);
      assert.ok(fs, n);
      assert.equal(fs.props.disabled, true);
      assert.equal(button(p.tree, 'Apply ' + { BEEPER: 'Beeper', PREARM: 'Prearm', AIRMODE: 'AirMode', FAILSAFE: 'Failsafe' }[n]).props.disabled, true);
    }
    assert.deepEqual([...receiver(p.tree).props.assignable], ['ARM']);
    assert.ok(nodes(p.tree).some((n) => n.props?.['aria-label'] === 'ARM AUX'), 'ARM editor kept on pre-N6');
    assert.match(text(p.tree), /Unsupported for mode selection/);
  });
  await test('disconnected: no snapshot, no unsupported claim crash', async () => {
    const p = page(s8, false);
    assert.doesNotMatch(text(p.tree), /Radio-switch modes/);
  });
  console.log('PASS N6 Modes tab: ' + passed + ' tests');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
