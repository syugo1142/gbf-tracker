// 目標と素材の計算（src/calc.ts）のテスト。npm test で動かす
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { consumeMaterials, mergeMaterialValues, mergeReqs, requiredTotals, returnMaterials, shortOf } from '../src/calc.ts';
import type { Material, Target } from '../src/storage.ts';

// 素材と目標を短く書くための関数
function material(id: string, owned: number): Material {
  return { id, name: `素材${id}`, owned, perRun: 0 };
}
function target(id: string, reqs: [string, number][], done = false): Target {
  return { id, name: `目標${id}`, done, reqs: reqs.map(([materialId, qty]) => ({ materialId, qty })) };
}

describe('不足の計算', () => {
  test('同じ素材の行は、1行にまとめて個数を足す（最初に出てきた順）', () => {
    assert.deepEqual(
      mergeReqs([{ materialId: 'b', qty: 1 }, { materialId: 'a', qty: 2 }, { materialId: 'b', qty: 3 }]),
      [{ materialId: 'b', qty: 4 }, { materialId: 'a', qty: 2 }],
    );
  });

  test('必要数は、未完了の目標の分を素材ごとに足す（共通の素材は合計し、完了済みの目標は数えない）', () => {
    const totals = requiredTotals([
      target('t1', [['a', 2], ['b', 5]]),
      target('t2', [['a', 3]]),
      target('t3', [['a', 100], ['c', 1]], true),
    ]);
    assert.deepEqual([...totals], [['a', 5], ['b', 5]]);
  });

  test('不足数は、必要数から所持数を引いた数（足りていれば 0）', () => {
    assert.equal(shortOf(10, 3), 7);
    assert.equal(shortOf(10, 10), 0);
    assert.equal(shortOf(10, 25), 0);
    assert.equal(shortOf(0, 0), 0);
  });
});

describe('完了したときの消費と取り消し', () => {
  test('完了すると、使う素材の分だけ所持数が減る（ほかの素材は変わらない）', () => {
    const materials = [material('a', 10), material('b', 7), material('c', 4)];
    consumeMaterials(materials, target('t1', [['a', 3], ['b', 7]]));
    assert.deepEqual(materials.map((m) => m.owned), [7, 0, 4]);
  });

  test('所持数が足りない素材は、0 で止める（マイナスにしない）', () => {
    const materials = [material('a', 2)];
    consumeMaterials(materials, target('t1', [['a', 5]]));
    assert.equal(materials[0].owned, 0);
  });

  test('取り消すと、差し引いた分が所持数に戻る', () => {
    const materials = [material('a', 10), material('b', 7)];
    const t = target('t1', [['a', 3], ['b', 7]]);
    consumeMaterials(materials, t);
    returnMaterials(materials, t);
    assert.deepEqual(materials.map((m) => m.owned), [10, 7]);
  });

  test('削除済みの素材の行は飛ばす', () => {
    const materials = [material('a', 10)];
    const t = target('t1', [['a', 1], ['消した素材', 5]]);
    consumeMaterials(materials, t);
    assert.equal(materials[0].owned, 9);
    returnMaterials(materials, t);
    assert.equal(materials[0].owned, 10);
  });
});

describe('素材をまとめる', () => {
  test('所持数を足し、1周平均と画像は、まとめる先になければ使う', () => {
    const to: Material = { id: 'a', name: 'A', owned: 3, perRun: 0 };
    mergeMaterialValues(to, { id: 'b', name: 'A', owned: 4, perRun: 1.5, icon: 'data:image/png;base64,AAAA' });
    assert.deepEqual(to, { id: 'a', name: 'A', owned: 7, perRun: 1.5, icon: 'data:image/png;base64,AAAA' });
  });

  test('まとめる先に1周平均と画像があれば、そのまま使う', () => {
    const to: Material = { id: 'a', name: 'A', owned: 3, perRun: 2, icon: 'data:image/png;base64,TO' };
    mergeMaterialValues(to, { id: 'b', name: 'A', owned: 4, perRun: 1.5, icon: 'data:image/png;base64,FROM' });
    assert.deepEqual(to, { id: 'a', name: 'A', owned: 7, perRun: 2, icon: 'data:image/png;base64,TO' });
  });
});
