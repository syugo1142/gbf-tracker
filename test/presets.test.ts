// 目標のプリセット（src/presets.ts）のデータが、決まりを守っているかのテスト。npm test で動かす
// プリセットは手で書いた表から作るので、書き間違い（同じ ID、0 個の素材 など）がないかを確かめる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../src/presets.ts';

test('プリセットの ID は重ならない（選んだプリセットを ID で探すため）', () => {
  const seen = new Set<string>();
  const duplicated = PRESETS.filter((p) => {
    const dup = seen.has(p.id);
    seen.add(p.id);
    return dup;
  });
  assert.deepEqual(duplicated.map((p) => p.id), []);
});

test('どのプリセットにも、素材が1つ以上ある', () => {
  assert.deepEqual(PRESETS.filter((p) => p.reqs.length === 0).map((p) => p.id), []);
});

test('素材の個数は、正の整数', () => {
  const bad = PRESETS.flatMap((p) => p.reqs
    .filter((r) => !Number.isInteger(r.qty) || r.qty <= 0)
    .map((r) => `${p.id}: ${r.name} ${r.qty}`));
  assert.deepEqual(bad, []);
});

test('同じプリセットの中に、同じ素材は1回しか出てこない（出てくるなら、1行にまとめて書く）', () => {
  const bad = PRESETS.filter((p) => new Set(p.reqs.map((r) => r.name)).size !== p.reqs.length).map((p) => p.id);
  assert.deepEqual(bad, []);
});
