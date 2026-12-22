// 保存データの確かめ方（src/storage.ts の normalizeState）と、localStorage からの読み込み（loadState）のテスト
// 画面の部品（DOM）を使わない関数なので、Node.js で直接動かす。npm test で動かす
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKUP_KEY,
  MAX_ID_LENGTH,
  MAX_MATERIALS,
  MAX_NAME_LENGTH,
  MAX_REQS,
  MAX_TARGETS,
  loadState,
  normalizeState,
  saveState,
} from '../src/storage.ts';
import type { AppState } from '../src/storage.ts';

// 正しいデータの見本（今の版で保存したデータ。分類のある目標・分類のない古い目標・完了済みの目標・小数の1周平均を含む）
function sample(): AppState {
  return {
    schemaVersion: 1,
    materials: [
      { id: 'm1', name: 'ヒヒイロカネ', owned: 3, perRun: 0 },
      { id: 'm2', name: '天司の羽根', owned: 120, perRun: 2.5 },
    ],
    targets: [
      { id: 't1', name: 'ウーノ：最終', category: 'キャラ', done: false, reqs: [{ materialId: 'm1', qty: 2 }, { materialId: 'm2', qty: 100 }] },
      { id: 't2', name: 'ヒヒイロカネ ほか1種', done: true, reqs: [{ materialId: 'm2', qty: 10 }] },
    ],
  };
}

// 素材の画像を登録できたころ（2026-12-21 まで）の古いデータ。素材に画像（icon）が付いている
function oldDataWithIcons(): unknown {
  return { ...sample(), materials: sample().materials.map((m) => ({ ...m, icon: 'data:image/webp;base64,UklGRg==' })) };
}

// normalizeState が読み込めた（ok）ことを確かめて、読み込んだ状態を返す
function readOk(data: unknown): AppState {
  const result = normalizeState(data);
  if (!result.ok) assert.fail(`読み込めるはずが、断られた（${result.reason}）`);
  return result.state;
}

// データ全体を断る（invalid）ことを確かめる。message は落ちたときにどのデータかを示す
function assertInvalid(data: unknown, message: string): void {
  assert.deepEqual(normalizeState(data), { ok: false, reason: 'invalid' }, message);
}

// 見本の素材を差し替えたデータ（目標はなし）と、目標を差し替えたデータ（素材は見本の m1・m2）
function withMaterials(materials: unknown[]): unknown {
  return { ...sample(), materials, targets: [] };
}
function withTargets(targets: unknown[]): unknown {
  return { ...sample(), targets };
}

describe('読み込めるデータ', () => {
  test('正しいデータは内容を変えずにそのまま通る（書き出して読み込むと、同じデータに戻る）', () => {
    const state = readOk(sample());
    assert.deepEqual(state, sample());
    // 書き出す JSON の文字も同じ（項目の並びも変わらない）
    assert.equal(JSON.stringify(state), JSON.stringify(sample()));
  });

  test('版のないデータ（版を付ける前のデータ）は、版 1 として読む', () => {
    const { schemaVersion: _version, ...old } = sample();
    assert.deepEqual(readOk(old), sample());
  });

  test('画像（icon）の付いた古いデータも読み、画像は外す', () => {
    assert.deepEqual(readOk(oldDataWithIcons()), sample());
  });

  test('知らない項目と、天井計算の値（spark）は外して読む', () => {
    const state = readOk({
      ...sample(),
      exportedAt: '2026-12-14',
      spark: { crystals: 3000 },
      materials: [{ id: 'm1', name: 'A', owned: 1, perRun: 0, color: 'red' }],
      targets: [{ id: 't1', name: '目標', done: false, reqs: [{ materialId: 'm1', qty: 2, memo: 'x' }], priority: 1 }],
    });
    assert.deepEqual(state, {
      schemaVersion: 1,
      materials: [{ id: 'm1', name: 'A', owned: 1, perRun: 0 }],
      targets: [{ id: 't1', name: '目標', done: false, reqs: [{ materialId: 'm1', qty: 2 }] }],
    });
  });

  test('空のデータと、素材の行がない目標も読む', () => {
    assert.deepEqual(readOk({ materials: [], targets: [] }), { schemaVersion: 1, materials: [], targets: [] });
    // 素材を消して、行がなくなった目標
    assert.deepEqual(readOk(withTargets([{ id: 't1', name: '目標', done: false, reqs: [] }])).targets[0].reqs, []);
  });

  test('読み込んだデータ（元のオブジェクト）は書き換えない', () => {
    const data = oldDataWithIcons();
    const copy = structuredClone(data);
    normalizeState(data);
    assert.deepEqual(data, copy);
  });
});

describe('データの版', () => {
  test('このページより新しい版のデータは断る', () => {
    assert.deepEqual(normalizeState({ ...sample(), schemaVersion: 2 }), { ok: false, reason: 'newer' });
    // 新しい版では項目の名前が変わっているかもしれないので、形より先に版を見る
    assert.deepEqual(normalizeState({ schemaVersion: 99, items: [] }), { ok: false, reason: 'newer' });
  });

  test('形の違う版は断る', () => {
    for (const version of ['1', 0, -1, 1.5, null]) {
      assertInvalid({ ...sample(), schemaVersion: version }, `版 ${JSON.stringify(version)}`);
    }
  });
});

describe('形の違うデータは全体を断る', () => {
  test('このツールのデータでないもの（オブジェクトでない、素材と目標が両方とも配列でない）', () => {
    const { materials, targets } = sample();
    const cases: unknown[] = [
      null, undefined, 1, 'abc', [], [sample()], {},
      { crystals: 3000, tickets: 10 }, // 天井計算の JSON
      { materials: 'abc', targets: 1 },
      { materials },                   // 目標がない
      { targets },                     // 素材がない
    ];
    for (const data of cases) assertInvalid(data, JSON.stringify(data));
  });

  test('素材の1つが文字や null・ID か名前が読めない・数の形が違う', () => {
    const good = { id: 'ok', name: '正しい素材', owned: 1, perRun: 0 };
    readOk(withMaterials([good]));
    const broken: unknown[] = [
      'ただの文字',
      null,
      { name: 'ID がない', owned: 1, perRun: 0 },
      { id: '', name: 'ID が空', owned: 1, perRun: 0 },
      { id: 5, name: 'ID が数', owned: 1, perRun: 0 },
      { id: 'x'.repeat(MAX_ID_LENGTH + 1), name: 'ID が長すぎる', owned: 1, perRun: 0 },
      { id: 'n1', owned: 1, perRun: 0 },
      { id: 'n2', name: '   ', owned: 1, perRun: 0 },
      { id: 'n3', name: 'あ'.repeat(MAX_NAME_LENGTH + 1), owned: 1, perRun: 0 },
      ...[2.5, -1, '12', null, Number.POSITIVE_INFINITY, Number.NaN, undefined].map((owned, i) => ({ id: `o${i}`, name: `所持数${i}`, owned, perRun: 0 })),
      ...[-1, 'x', Number.POSITIVE_INFINITY, Number.NaN, undefined].map((perRun, i) => ({ id: `p${i}`, name: `1周平均${i}`, owned: 0, perRun })),
    ];
    for (const material of broken) assertInvalid(withMaterials([good, material]), JSON.stringify(material) ?? String(material));
  });

  test('ID か名前が同じ素材が2つある', () => {
    const good = { id: 'm1', name: 'A', owned: 1, perRun: 0 };
    assertInvalid(withMaterials([good, { ...good, name: 'B' }]), 'ID が同じ');
    assertInvalid(withMaterials([good, { ...good, id: 'm2' }]), '名前が同じ');
  });

  test('目標の1つが文字や null・ID か名前が読めない・完了や分類の形が違う', () => {
    const good = sample().targets[0];
    const broken: unknown[] = [
      'ただの文字',
      null,
      { ...good, id: undefined },
      { ...good, id: '' },
      { ...good, id: 'x'.repeat(MAX_ID_LENGTH + 1) },
      { ...good, name: undefined },
      { ...good, name: '' },
      { ...good, name: 'あ'.repeat(MAX_NAME_LENGTH + 1) },
      { ...good, done: 'true' },
      { ...good, done: undefined },
      { ...good, category: '召喚石' },
      { ...good, category: null },
      { ...good, reqs: { m1: 2 } },
      { ...good, reqs: undefined },
    ];
    for (const target of broken) assertInvalid(withTargets([target]), JSON.stringify(target) ?? String(target));
  });

  test('目標の中の素材の行が、ない素材を指す・必要数が 1 以上の整数でない・同じ素材の行が2つある', () => {
    const rows: unknown[] = [
      'ただの文字',
      { qty: 1 },
      { materialId: 'ない素材', qty: 1 },
      ...[-1, 0, 0.5, '5', undefined].map((qty) => ({ materialId: 'm1', qty })),
    ];
    for (const row of rows) {
      assertInvalid(withTargets([{ id: 't1', name: '目標', done: false, reqs: [{ materialId: 'm2', qty: 1 }, row] }]), JSON.stringify(row));
    }
    assertInvalid(withTargets([{ id: 't1', name: '目標', done: false, reqs: [{ materialId: 'm1', qty: 1 }, { materialId: 'm1', qty: 2 }] }]), '同じ素材の行');
  });

  test('ID が同じ目標が2つある', () => {
    assertInvalid(withTargets([sample().targets[0], { ...sample().targets[1], id: 't1' }]), 'ID が同じ');
  });

  test(`素材と目標は ${MAX_MATERIALS} 件まで、1つの目標の素材は ${MAX_REQS} 種類まで`, () => {
    const materials = Array.from({ length: MAX_MATERIALS + 1 }, (_, i) => ({ id: `m${i}`, name: `素材${i}`, owned: 0, perRun: 0 }));
    const reqs = materials.slice(0, MAX_REQS + 1).map((m) => ({ materialId: m.id, qty: 1 }));
    const targets = Array.from({ length: MAX_TARGETS + 1 }, (_, i) => ({ id: `t${i}`, name: `目標${i}`, done: false, reqs: [] }));
    // 上限ちょうどまでは読む
    readOk({ materials: materials.slice(0, MAX_MATERIALS), targets: [...targets.slice(0, MAX_TARGETS - 1), { ...targets[0], id: 'tx', reqs: reqs.slice(0, MAX_REQS) }] });
    // 1つでも超えたら断る
    assertInvalid({ materials, targets: [] }, '素材が多すぎる');
    assertInvalid({ materials: [], targets }, '目標が多すぎる');
    // 素材の数は上限より少なくして、1つの目標の素材の数だけが上限を超える形にする
    assertInvalid({ materials: materials.slice(0, MAX_REQS + 1), targets: [{ ...targets[0], reqs }] }, '1つの目標の素材が多すぎる');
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
const EMPTY: AppState = { schemaVersion: 1, materials: [], targets: [] };

describe('localStorage からの読み込み（loadState）', () => {
  beforeEach(() => {
    globalThis.localStorage = memoryStorage();
  });

  test('何も保存されていなければ、空の状態で始める', () => {
    assert.deepEqual(loadState(), { state: EMPTY });
  });

  test('正しいデータは、知らせも控えもなしで読む', () => {
    const raw = JSON.stringify(sample());
    localStorage.setItem(KEY, raw);
    assert.deepEqual(loadState(), { state: sample() });
    assert.equal(localStorage.getItem(KEY), raw);
    assert.equal(localStorage.getItem(BACKUP_KEY), null);
  });

  test('画像の付いた古いデータは画像を外して読み、次に保存すると保存データから画像が消える', () => {
    const raw = JSON.stringify(oldDataWithIcons());
    localStorage.setItem(KEY, raw);
    const { state, issue } = loadState();
    assert.deepEqual(state, sample());
    assert.equal(issue, undefined);
    // 読み込んだだけでは保存し直さない
    assert.equal(localStorage.getItem(KEY), raw);
    // 何かを変えて保存すると、画像のない形で保存され、もう一度読んでも同じデータになる
    state.materials[0].owned = 4;
    assert.equal(saveState(state), true);
    assert.equal(localStorage.getItem(KEY)?.includes('icon'), false);
    assert.deepEqual(loadState().state, state);
  });

  test('名前が同じで ID の違う目標（複製した目標）は、保存して読み直しても別々の目標のまま残る', () => {
    const original = sample().targets[0];
    const copy = { ...original, id: 't3', done: true, reqs: original.reqs.map((r) => ({ ...r })) };
    const state: AppState = { ...sample(), targets: [original, copy] };
    assert.equal(saveState(state), true);
    const loaded = loadState();
    assert.equal(loaded.issue, undefined);
    assert.deepEqual(loaded.state, state);
    // 名前は同じでも、ID と完了の状態はそれぞれのまま
    assert.deepEqual(loaded.state.targets.map((t) => [t.id, t.name, t.done]), [['t1', 'ウーノ：最終', false], ['t3', 'ウーノ：最終', true]]);
  });

  test('形の違うデータは元の文字列を控えに残して空の状態で始め、空の状態をすぐには保存しない', () => {
    const raw = JSON.stringify({ ...sample(), materials: [...sample().materials, 'こわれた'] });
    localStorage.setItem(KEY, raw);
    const { state, issue } = loadState();
    assert.deepEqual(state, EMPTY);
    assert.deepEqual(issue, { kind: 'invalid', raw, backedUp: true });
    assert.equal(localStorage.getItem(BACKUP_KEY), raw);
    assert.equal(localStorage.getItem(KEY), raw);
  });

  test('JSON として読めないデータも控えに残して空の状態で始める', () => {
    localStorage.setItem(KEY, '{"materials": [');
    const { state, issue } = loadState();
    assert.deepEqual(state, EMPTY);
    assert.deepEqual(issue, { kind: 'invalid', raw: '{"materials": [', backedUp: true });
    assert.equal(localStorage.getItem(KEY), '{"materials": [');
  });

  test('新しい版のデータは、控えに残して空の状態で始め、元のデータを上書きしない', () => {
    const raw = JSON.stringify({ ...sample(), schemaVersion: 2 });
    localStorage.setItem(KEY, raw);
    const { state, issue } = loadState();
    assert.deepEqual(state, EMPTY);
    assert.deepEqual(issue, { kind: 'newer', raw, backedUp: true });
    assert.equal(localStorage.getItem(KEY), raw);
    assert.equal(localStorage.getItem(BACKUP_KEY), raw);
  });

  test('控えを残せなくても、元のデータは上書きしない（知らせで控えを残せなかったと伝える）', () => {
    const raw = JSON.stringify({ ...sample(), materials: 'こわれた' });
    // 元のデータは入るが、控えを入れるとあふれる大きさにする
    globalThis.localStorage = memoryStorage(KEY.length + raw.length + 10);
    localStorage.setItem(KEY, raw);
    const { state, issue } = loadState();
    assert.deepEqual(state, EMPTY);
    assert.deepEqual(issue, { kind: 'invalid', raw, backedUp: false });
    assert.equal(localStorage.getItem(KEY), raw);
  });

  test('天井計算の値は、天井計算のキーに移してから読む（知らせない）', () => {
    localStorage.setItem(KEY, JSON.stringify({ ...sample(), spark: { crystals: 3000 } }));
    const { state, issue } = loadState();
    assert.deepEqual(state, sample());
    assert.equal(issue, undefined);
    assert.equal(localStorage.getItem('gbf-spark-v1'), '{"crystals":3000}');
  });
});
