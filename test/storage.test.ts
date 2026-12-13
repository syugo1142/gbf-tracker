// 保存データの確かめ方（src/storage.ts の normalizeState）と、localStorage からの読み込み（loadState）のテスト
// 画面の部品（DOM）を使わない関数なので、Node.js で直接動かす。npm test で動かす
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKUP_KEY,
  MAX_ICON_LENGTH,
  MAX_ID_LENGTH,
  MAX_MATERIALS,
  MAX_NAME_LENGTH,
  MAX_REQS,
  MAX_TARGETS,
  describeRepairs,
  loadState,
  normalizeState,
  nothingReadable,
} from '../src/storage.ts';
import type { AppState, Repairs } from '../src/storage.ts';

// 正しいデータの見本（今の版で保存したデータ。画像・分類のある目標・完了済みの目標・小数の1周平均を含む）
function sample(): AppState {
  return {
    schemaVersion: 1,
    materials: [
      { id: 'm1', name: 'ヒヒイロカネ', owned: 3, perRun: 0 },
      { id: 'm2', name: '天司の羽根', owned: 120, perRun: 2.5, icon: 'data:image/webp;base64,UklGRg==' },
    ],
    targets: [
      { id: 't1', name: 'ウーノ：最終', category: 'キャラ', done: false, reqs: [{ materialId: 'm1', qty: 2 }, { materialId: 'm2', qty: 100 }] },
      { id: 't2', name: 'ヒヒイロカネ ほか1種', done: true, reqs: [{ materialId: 'm2', qty: 10 }] },
    ],
  };
}

const NO_REPAIRS: Repairs = { materials: 0, targets: 0, reqs: 0, fixes: 0 };

// normalizeState が読み込めた（ok）ことを確かめて、結果を返す
function readOk(data: unknown): { state: AppState; repairs: Repairs } {
  const result = normalizeState(data);
  if (!result.ok) assert.fail(`読み込めるはずが、断られた（${result.reason}）`);
  return result;
}

// 正しい見本の一部だけを差し替えたデータ（壊れたところを1つずつ作るのに使う）
function withMaterials(materials: unknown[]): unknown {
  return { ...sample(), materials, targets: [] };
}
function withTargets(targets: unknown[]): unknown {
  return { ...sample(), targets };
}

describe('正しいデータ', () => {
  test('内容を変えずにそのまま通る（書き出して読み込むと、同じデータに戻る）', () => {
    const { state, repairs } = readOk(sample());
    assert.deepEqual(state, sample());
    assert.deepEqual(repairs, NO_REPAIRS);
    // 書き出す JSON の文字も同じ（項目の並びも変わらない）
    assert.equal(JSON.stringify(state), JSON.stringify(sample()));
  });

  test('読み込んだデータ（元のオブジェクト）は書き換えない', () => {
    const data = withMaterials([{ id: 'm1', name: 'A', owned: 2.5, perRun: -1, extra: 1 }, 'こわれた']);
    const copy = structuredClone(data);
    normalizeState(data);
    assert.deepEqual(data, copy);
  });

  test('空のデータも読める', () => {
    const { state, repairs } = readOk({ schemaVersion: 1, materials: [], targets: [] });
    assert.deepEqual(state, { schemaVersion: 1, materials: [], targets: [] });
    assert.deepEqual(repairs, NO_REPAIRS);
  });
});

describe('データの版', () => {
  test('版のないデータ（版を付ける前のデータ）は版 1 として読み、直したとは数えない', () => {
    const { schemaVersion: _version, ...old } = sample();
    const { state, repairs } = readOk(old);
    assert.deepEqual(state, sample());
    assert.deepEqual(repairs, NO_REPAIRS);
  });

  test('このページより新しい版のデータは断る', () => {
    assert.deepEqual(normalizeState({ ...sample(), schemaVersion: 2 }), { ok: false, reason: 'newer' });
    // 新しい版では項目の名前が変わっているかもしれないので、形より先に版を見る
    assert.deepEqual(normalizeState({ schemaVersion: 99, items: [] }), { ok: false, reason: 'newer' });
  });

  test('形の違う版は、版 1 として読んで直したと数える', () => {
    for (const version of ['1', 0, -1, 1.5, null]) {
      const { state, repairs } = readOk({ ...sample(), schemaVersion: version });
      assert.equal(state.schemaVersion, 1);
      assert.equal(repairs.fixes, 1, `版 ${JSON.stringify(version)}`);
    }
  });

  test('このツールのデータでないものは断る', () => {
    // 天井計算の JSON のように、素材も目標もないものも断る（読み込むと、今のデータが空で上書きされてしまうため）
    for (const data of [null, undefined, 1, 'abc', [], [sample()], {}, { crystals: 3000, tickets: 10 }, { materials: 'abc', targets: 1 }]) {
      assert.deepEqual(normalizeState(data), { ok: false, reason: 'invalid' }, JSON.stringify(data));
    }
  });

  test('素材か目標のどちらかが配列なら、もう片方がなくても読む', () => {
    const { state, repairs } = readOk({ materials: sample().materials });
    assert.deepEqual(state.targets, []);
    assert.deepEqual(repairs, NO_REPAIRS);
    // 配列でない値が入っていたら、空の配列にして直したと数える
    assert.equal(readOk({ materials: sample().materials, targets: 'abc' }).repairs.fixes, 1);
  });
});

describe('素材', () => {
  test('壊れた素材だけを外し、ほかは残す', () => {
    const good = { id: 'ok', name: '正しい素材', owned: 1, perRun: 0 };
    const { state, repairs } = readOk(withMaterials([
      'ただの文字',
      null,
      ['配列'],
      { name: 'ID がない', owned: 1, perRun: 0 },
      { id: '', name: 'ID が空', owned: 1, perRun: 0 },
      { id: 5, name: 'ID が数', owned: 1, perRun: 0 },
      { id: 'x'.repeat(MAX_ID_LENGTH + 1), name: 'ID が長すぎる', owned: 1, perRun: 0 },
      { id: 'n1', owned: 1, perRun: 0 },
      { id: 'n2', name: '   ', owned: 1, perRun: 0 },
      good,
    ]));
    assert.deepEqual(state.materials, [good]);
    assert.deepEqual(repairs, { ...NO_REPAIRS, materials: 9 });
  });

  test('所持数は 0 以上の整数にする（小数は切り捨て、マイナスや数でないものは 0）', () => {
    const owned = [2.9, -5, '12', null, Number.POSITIVE_INFINITY, Number.NaN, undefined, 7];
    const { state, repairs } = readOk(withMaterials(owned.map((n, i) => ({ id: `m${i}`, name: `素材${i}`, owned: n, perRun: 0 }))));
    assert.deepEqual(state.materials.map((m) => m.owned), [2, 0, 0, 0, 0, 0, 0, 7]);
    assert.equal(repairs.fixes, 7);
  });

  test('1周平均は 0 以上の数にする（小数はそのまま）', () => {
    const perRun = [0.25, -1, 'x', 3];
    const { state, repairs } = readOk(withMaterials(perRun.map((n, i) => ({ id: `m${i}`, name: `素材${i}`, owned: 0, perRun: n }))));
    assert.deepEqual(state.materials.map((m) => m.perRun), [0.25, 0, 0, 3]);
    assert.equal(repairs.fixes, 2);
  });

  test('画像は、長すぎない data:image/ の文字だけを残す', () => {
    const long = `data:image/png;base64,${'A'.repeat(MAX_ICON_LENGTH)}`;
    const icons = ['data:image/png;base64,AAAA', 'https://example.com/a.png', 'javascript:alert(1)', 123, long];
    const { state, repairs } = readOk(withMaterials(icons.map((icon, i) => ({ id: `m${i}`, name: `素材${i}`, owned: 0, perRun: 0, icon }))));
    assert.deepEqual(state.materials.map((m) => m.icon), ['data:image/png;base64,AAAA', undefined, undefined, undefined, undefined]);
    // 画像を外した素材には、icon の項目そのものを残さない
    assert.equal('icon' in state.materials[1], false);
    assert.equal(repairs.fixes, 4);
  });

  test('長すぎる名前は、上限で切る', () => {
    const { state, repairs } = readOk(withMaterials([{ id: 'm1', name: 'あ'.repeat(MAX_NAME_LENGTH + 50), owned: 0, perRun: 0 }]));
    assert.equal(state.materials[0].name, 'あ'.repeat(MAX_NAME_LENGTH));
    assert.equal(repairs.fixes, 1);
  });

  test('ID が同じ素材は、後のものを外す', () => {
    const { state, repairs } = readOk({
      materials: [{ id: 'm1', name: 'A', owned: 1, perRun: 0 }, { id: 'm1', name: 'B', owned: 5, perRun: 0 }],
      targets: [{ id: 't1', name: '目標', done: false, reqs: [{ materialId: 'm1', qty: 2 }] }],
    });
    assert.deepEqual(state.materials, [{ id: 'm1', name: 'A', owned: 1, perRun: 0 }]);
    assert.deepEqual(state.targets[0].reqs, [{ materialId: 'm1', qty: 2 }]);
    assert.deepEqual(repairs, { ...NO_REPAIRS, materials: 1 });
  });

  test('名前が同じ素材は1つにまとめ、所持数を足して、目標の中の素材もまとめた先に寄せる', () => {
    const { state, repairs } = readOk({
      materials: [
        { id: 'm1', name: '同じ名前', owned: 3, perRun: 0 },
        { id: 'm2', name: '別の素材', owned: 1, perRun: 0 },
        { id: 'm3', name: '同じ名前', owned: 4, perRun: 1.5, icon: 'data:image/png;base64,AAAA' },
      ],
      targets: [{ id: 't1', name: '目標', done: false, reqs: [{ materialId: 'm1', qty: 2 }, { materialId: 'm3', qty: 5 }, { materialId: 'm2', qty: 1 }] }],
    });
    // 1周平均と画像は、まとめる先になかったので、まとめた素材のものを使う
    assert.deepEqual(state.materials, [
      { id: 'm1', name: '同じ名前', owned: 7, perRun: 1.5, icon: 'data:image/png;base64,AAAA' },
      { id: 'm2', name: '別の素材', owned: 1, perRun: 0 },
    ]);
    // 同じ素材になった2行は、1行にまとめて個数を足す
    assert.deepEqual(state.targets[0].reqs, [{ materialId: 'm1', qty: 7 }, { materialId: 'm2', qty: 1 }]);
    // 素材をまとめた 1 か所と、目標の中の行をまとめた 1 か所
    assert.deepEqual(repairs, { ...NO_REPAIRS, fixes: 2 });
  });

  test('知らない項目は外して、直したと数える', () => {
    const { state, repairs } = readOk({
      schemaVersion: 1,
      exportedAt: '2026-12-14',
      materials: [{ id: 'm1', name: 'A', owned: 1, perRun: 0, color: 'red', note: 'メモ' }],
      targets: [{ id: 't1', name: '目標', done: false, reqs: [{ materialId: 'm1', qty: 2, memo: 'x' }], priority: 1 }],
    });
    assert.deepEqual(state, {
      schemaVersion: 1,
      materials: [{ id: 'm1', name: 'A', owned: 1, perRun: 0 }],
      targets: [{ id: 't1', name: '目標', done: false, reqs: [{ materialId: 'm1', qty: 2 }] }],
    });
    assert.deepEqual(repairs, { ...NO_REPAIRS, fixes: 5 });
  });

  test('天井計算の値（spark）は、古いデータの項目なので外しても数えない', () => {
    const { state, repairs } = readOk({ ...sample(), spark: { crystals: 3000 } });
    assert.deepEqual(state, sample());
    assert.deepEqual(repairs, NO_REPAIRS);
  });

  test(`素材は ${MAX_MATERIALS} 件までにして、超えた分は外す`, () => {
    const materials = Array.from({ length: MAX_MATERIALS + 2 }, (_, i) => ({ id: `m${i}`, name: `素材${i}`, owned: 0, perRun: 0 }));
    const { state, repairs } = readOk(withMaterials(materials));
    assert.equal(state.materials.length, MAX_MATERIALS);
    assert.equal(state.materials.at(-1)?.id, `m${MAX_MATERIALS - 1}`);
    assert.deepEqual(repairs, { ...NO_REPAIRS, materials: 2 });
  });
});

describe('目標', () => {
  test('壊れた目標だけを外し、ほかは残す', () => {
    const { state, repairs } = readOk(withTargets([
      'ただの文字',
      { name: 'ID がない', done: false, reqs: [] },
      { id: 't9', name: '', done: false, reqs: [] },
      sample().targets[0],
      { ...sample().targets[1], id: 't1' }, // ID が前の目標と同じ
    ]));
    assert.deepEqual(state.targets, [sample().targets[0]]);
    assert.deepEqual(repairs, { ...NO_REPAIRS, targets: 4 });
  });

  test('完了・分類・素材の行の形が違えば直す', () => {
    const { state, repairs } = readOk(withTargets([
      { id: 't1', name: '完了が文字', done: 'true', reqs: [] },
      { id: 't2', name: '完了がない', reqs: [] },
      { id: 't3', name: '分類が違う', category: '召喚石', done: false, reqs: [] },
      { id: 't4', name: '素材の行が配列でない', done: false, reqs: { m1: 2 } },
    ]));
    assert.deepEqual(state.targets, [
      { id: 't1', name: '完了が文字', done: false, reqs: [] },
      { id: 't2', name: '完了がない', done: false, reqs: [] },
      // 分類は外す（名前から分類を決める、今までの動きに任せる）
      { id: 't3', name: '分類が違う', done: false, reqs: [] },
      { id: 't4', name: '素材の行が配列でない', done: false, reqs: [] },
    ]);
    assert.deepEqual(repairs, { ...NO_REPAIRS, fixes: 4 });
  });

  test('目標の中の素材は、ある素材を指していて個数が 1 以上の行だけを残す', () => {
    const { state, repairs } = readOk(withTargets([{
      id: 't1', name: '目標', done: false,
      reqs: [
        { materialId: 'm1', qty: 2 },
        { materialId: 'ない素材', qty: 1 },
        { materialId: 'm2', qty: -3 },
        { materialId: 'm2', qty: 0.5 },
        { materialId: 'm2', qty: '5' },
        { qty: 1 },
        'ただの文字',
        { materialId: 'm2', qty: 9.8 },
      ],
    }]));
    assert.deepEqual(state.targets[0].reqs, [{ materialId: 'm1', qty: 2 }, { materialId: 'm2', qty: 9 }]);
    // 外した 6 行と、小数を切り捨てた 1 か所
    assert.deepEqual(repairs, { ...NO_REPAIRS, reqs: 6, fixes: 1 });
  });

  test('同じ素材の行は、1行にまとめて個数を足す', () => {
    const { state, repairs } = readOk(withTargets([{
      id: 't1', name: '目標', done: false,
      reqs: [{ materialId: 'm2', qty: 1 }, { materialId: 'm1', qty: 2 }, { materialId: 'm2', qty: 3 }],
    }]));
    assert.deepEqual(state.targets[0].reqs, [{ materialId: 'm2', qty: 4 }, { materialId: 'm1', qty: 2 }]);
    assert.deepEqual(repairs, { ...NO_REPAIRS, fixes: 1 });
  });

  test(`目標は ${MAX_TARGETS} 件まで、1つの目標の素材は ${MAX_REQS} 種類までにして、超えた分は外す`, () => {
    const materials = Array.from({ length: MAX_REQS + 1 }, (_, i) => ({ id: `m${i}`, name: `素材${i}`, owned: 0, perRun: 0 }));
    const reqs = materials.map((m) => ({ materialId: m.id, qty: 1 }));
    const targets = Array.from({ length: MAX_TARGETS + 1 }, (_, i) => ({ id: `t${i}`, name: `目標${i}`, done: false, reqs: i === 0 ? reqs : [] }));
    const { state, repairs } = readOk({ materials, targets });
    assert.equal(state.targets.length, MAX_TARGETS);
    assert.equal(state.targets[0].reqs.length, MAX_REQS);
    assert.deepEqual(repairs, { ...NO_REPAIRS, targets: 1, reqs: 1 });
  });
});

describe('知らせる文と、読み込みを断る決まり', () => {
  test('壊れた JSON（素材の一部が文字、個数がマイナス、ない素材、知らない項目）は、読めるところだけ残して数を知らせる', () => {
    const { state, repairs } = readOk({
      materials: ['こわれた素材', { id: 'm1', name: 'ヒヒイロカネ', owned: 3, perRun: 0 }],
      targets: [{ id: 't1', name: '目標', done: false, reqs: [{ materialId: 'm1', qty: -1 }, { materialId: 'm9', qty: 1 }, { materialId: 'm1', qty: 2 }], memo: 'x' }],
    });
    assert.deepEqual(state.targets[0].reqs, [{ materialId: 'm1', qty: 2 }]);
    assert.equal(describeRepairs(repairs), '読めなかった素材 1 件・目標の中の素材 2 行を外し、ほかに 1 か所を直しました');
    assert.equal(nothingReadable(state, repairs), false);
  });

  test('外しただけ・直しただけのときの文', () => {
    assert.equal(describeRepairs({ materials: 0, targets: 2, reqs: 0, fixes: 0 }), '読めなかった目標 2 件を外しました');
    assert.equal(describeRepairs({ materials: 0, targets: 0, reqs: 0, fixes: 3 }), '形の違う値や重複など 3 か所を直しました');
  });

  test('読めるものが1つもなければ、読み込みを断る（空のデータを読み込むのは断らない）', () => {
    const broken = readOk({ materials: ['こわれた'], targets: [{ id: 1 }] });
    assert.equal(nothingReadable(broken.state, broken.repairs), true);
    const empty = readOk({ materials: [], targets: [] });
    assert.equal(nothingReadable(empty.state, empty.repairs), false);
  });
});

// ---------- localStorage からの読み込み ----------

// localStorage の代わり。Node.js には中身がないので、テストでは Map に入れる
// limit を超える大きさになる保存はエラーにする（ブラウザに保存できる量がいっぱいのときの代わり）
function memoryStorage(limit = Number.POSITIVE_INFINITY): Storage {
  const items = new Map<string, string>();
  const size = () => [...items].reduce((n, [key, value]) => n + key.length + value.length, 0);
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => {
      items.delete(key);
    },
    setItem: (key, value) => {
      const next = size() - (items.has(key) ? key.length + (items.get(key)?.length ?? 0) : 0) + key.length + value.length;
      if (next > limit) throw new Error('QuotaExceededError');
      items.set(key, value);
    },
  };
}

const KEY = 'gbf-tools-v1';

describe('localStorage からの読み込み（loadState）', () => {
  beforeEach(() => {
    globalThis.localStorage = memoryStorage();
  });

  test('何も保存されていなければ、空の状態で始める', () => {
    assert.deepEqual(loadState(), { state: { schemaVersion: 1, materials: [], targets: [] } });
  });

  test('正しいデータは、知らせも控えもなしで読む', () => {
    const raw = JSON.stringify(sample());
    localStorage.setItem(KEY, raw);
    assert.deepEqual(loadState(), { state: sample() });
    assert.equal(localStorage.getItem(KEY), raw);
    assert.equal(localStorage.getItem(BACKUP_KEY), null);
  });

  test('一部が読めなければ、元の文字列を控えに残し、直したデータを保存して知らせる', () => {
    const raw = JSON.stringify({ ...sample(), materials: [...sample().materials, 'こわれた'] });
    localStorage.setItem(KEY, raw);
    const { state, issue } = loadState();
    assert.deepEqual(state, sample());
    assert.deepEqual(issue, { kind: 'repaired', raw, backedUp: true, repairs: { ...NO_REPAIRS, materials: 1 } });
    assert.equal(localStorage.getItem(BACKUP_KEY), raw);
    // 次に開いたときに同じ知らせを出さないよう、直したデータを保存しておく
    assert.equal(localStorage.getItem(KEY), JSON.stringify(sample()));
    assert.equal(loadState().issue, undefined);
  });

  test('控えを残せなければ、直したデータはまだ保存しない（元のデータがどこにもなくなるため）', () => {
    const raw = JSON.stringify({ ...sample(), materials: [...sample().materials, 'こわれた'] });
    // 元のデータは入るが、控えを入れるとあふれる大きさにする
    globalThis.localStorage = memoryStorage(KEY.length + raw.length + 10);
    localStorage.setItem(KEY, raw);
    const { state, issue } = loadState();
    assert.deepEqual(state, sample());
    assert.equal(issue?.kind, 'repaired');
    assert.equal(issue?.backedUp, false);
    assert.equal(localStorage.getItem(KEY), raw);
  });

  test('新しい版のデータは、控えに残して空の状態で始め、元のデータを上書きしない', () => {
    const raw = JSON.stringify({ ...sample(), schemaVersion: 2 });
    localStorage.setItem(KEY, raw);
    const { state, issue } = loadState();
    assert.deepEqual(state, { schemaVersion: 1, materials: [], targets: [] });
    assert.deepEqual(issue, { kind: 'newer', raw, backedUp: true });
    assert.equal(localStorage.getItem(KEY), raw);
    assert.equal(localStorage.getItem(BACKUP_KEY), raw);
  });

  test('JSON として読めないデータも、控えに残して空の状態で始める', () => {
    localStorage.setItem(KEY, '{"materials": [');
    const { state, issue } = loadState();
    assert.deepEqual(state, { schemaVersion: 1, materials: [], targets: [] });
    assert.deepEqual(issue, { kind: 'invalid', raw: '{"materials": [', backedUp: true });
    assert.equal(localStorage.getItem(KEY), '{"materials": [');
  });

  test('天井計算の値は、天井計算のキーに移してから読む（知らせない）', () => {
    localStorage.setItem(KEY, JSON.stringify({ ...sample(), spark: { crystals: 3000 } }));
    const { state, issue } = loadState();
    assert.deepEqual(state, sample());
    assert.equal(issue, undefined);
    assert.equal(localStorage.getItem('gbf-spark-v1'), '{"crystals":3000}');
  });
});
