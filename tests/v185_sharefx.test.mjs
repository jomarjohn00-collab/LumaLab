// LumaLab 1.8.5 Share FX presets: strict validation (only FX preset settings), the self-contained LL1. code, links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSharedPreset, presetToShare, shareToPreset, encodeShareCode, decodeShareCode, parseShareInput, shareWebUrl, shareAppUrl, ShareError, SHARE_MAX_CHAIN } from '../src/js/model/shared-fx.js';
import { parseRoute } from '../src/js/model/social-rules.js';
import { EFFECTS } from '../src/js/model/effects-def.js';

const T = Object.keys(EFFECTS).filter(t => t !== 'sidechain');
const mine = { id: 'pre_x', name: 'Bright Vox', chain: [[T[0], { ...Object.fromEntries(Object.entries(EFFECTS[T[0]].params).map(([k, p]) => [k, p.def])) }, true], [T[1], {}, false]], blend: 0.7, author: 'sala', created: 1, updated: 2, fav: true, imageUrl: 'https://x/y.jpg', tracks: [{ audio: 'x' }] };

test('presetToShare keeps only name/chain/blend/color/art/creator', () => {
  const s = presetToShare(mine, 'SaLa');
  assert.deepEqual(Object.keys(s).sort(), ['art', 'blend', 'chain', 'color', 'creator', 'name', 'v']);
  assert.equal(s.creator, 'SaLa'); assert.equal(s.blend, 0.7); assert.equal(s.chain.length, 2); assert.equal(s.chain[1][2], false);
  const p = shareToPreset(s); assert.equal(p.name, 'Bright Vox'); assert.ok(!('id' in p) && !('tracks' in p));
});
test('rejects unknown keys, unknown effects, unknown params, sidechain, huge chains', () => {
  const ok = { name: 'A', chain: [[T[0], {}, true]] };
  assert.throws(() => validateSharedPreset({ ...ok, audio: 'data:' }), ShareError);
  assert.throws(() => validateSharedPreset({ ...ok, project: {} }), ShareError);
  assert.throws(() => validateSharedPreset({ name: 'A', chain: [['evil', {}, true]] }), ShareError);
  assert.throws(() => validateSharedPreset({ name: 'A', chain: [[T[0], { __proto__x: 1, nope: 2 }, true]] }), ShareError);
  assert.throws(() => validateSharedPreset({ name: 'A', chain: [['sidechain', {}, true]] }), ShareError);
  assert.throws(() => validateSharedPreset({ name: 'A', chain: Array(SHARE_MAX_CHAIN + 1).fill([T[0], {}, true]) }), ShareError);
  assert.throws(() => validateSharedPreset({ name: '', chain: [[T[0], {}, true]] }), ShareError);
  assert.throws(() => validateSharedPreset('{"name":"x"}'), ShareError);
});
test('clamps params to catalogue ranges, strips html from text', () => {
  const [k, p] = Object.entries(EFFECTS[T[0]].params).find(([, p]) => p.max != null);
  const s = validateSharedPreset({ name: '<b>X</b>', creator: '<img>', chain: [[T[0], { [k]: 1e9 }, true]], blend: 7, color: 'red; x' });
  assert.equal(s.chain[0][1][k], p.max); assert.equal(s.blend, 1); assert.equal(s.color, ''); assert.equal(s.name, 'bX/b');
});
test('custom effect in a chain is sanitised and loses identity/art', () => {
  const s = validateSharedPreset({ name: 'C', chain: [['custom', { mix: 5, evil: 1 }, true, { id: 'cfx_1', name: 'Mine', artwork: 'data:image/png;base64,AA', slots: [{ type: T[0], params: {} }] }]] });
  assert.equal(s.chain[0][1].mix, 1); assert.ok(!('evil' in s.chain[0][1])); assert.ok(!('id' in s.chain[0][3]) && !('artwork' in s.chain[0][3]));
  assert.throws(() => validateSharedPreset({ name: 'C', chain: [['custom', {}, true, { slots: [{ type: 'sidechain' }] }]] }), ShareError);
});
test('LL1 code round-trips without a server and never carries art', async () => {
  const s = presetToShare({ ...mine, image: 'data:image/png;base64,AAAA' }, 'SaLa');
  const code = await encodeShareCode(s); assert.match(code, /^LL1\.[A-Za-z0-9_-]+$/);
  const back = await decodeShareCode(`check this https://x.io/#/fx/c/${code} !`);
  assert.deepEqual(back.chain, s.chain); assert.equal(back.name, s.name); assert.equal(back.art, '');
  await assert.rejects(decodeShareCode('LL1.AAAAAAAAAAAA'), ShareError);
  await assert.rejects(decodeShareCode('hello'), ShareError);
  const raw = 'LL0.' + Buffer.from(JSON.stringify({ name: 'Z', chain: [[T[0], {}, true]], tracks: [] })).toString('base64url');
  await assert.rejects(decodeShareCode(raw), /Unexpected field/);
});
test('links + routes', () => {
  assert.deepEqual(parseShareInput('lumalab://fx/abcDEF12345'), { id: 'abcDEF12345' });
  assert.deepEqual(parseShareInput('https://a.github.io/LumaLab/#/fx/abcDEF12345'), { id: 'abcDEF12345' });
  assert.deepEqual(parseShareInput('LL1.abcdefghijk'), { code: 'LL1.abcdefghijk' });
  assert.equal(parseShareInput('nothing here!'), null);
  assert.equal(shareWebUrl('https://a.io/L/#home', { id: 'abcDEF12345' }), 'https://a.io/L/#/fx/abcDEF12345');
  assert.equal(shareAppUrl({ code: 'LL1.x' }), 'lumalab://fx/c/LL1.x');
  assert.equal(parseRoute('#/fx/abcDEF12345').fxId, 'abcDEF12345');
  assert.equal(parseRoute('#/fx/c/LL1.abcdefghijk').fxCode, 'LL1.abcdefghijk');
  assert.equal(parseRoute('#/u/sala').view, 'profile');
});
