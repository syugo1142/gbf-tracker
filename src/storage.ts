// 保存データの形（型）と確かめ方、localStorage への保存・読み込み
import { mergeMaterialValues, mergeReqs } from './calc.ts';

// ---------- 保存データの形 ----------

// 保存データの形。ほかのファイルからも import して使う
export interface Material {
  id: string;
  name: string;
  owned: number;   // 所持数（0 以上の整数）
  perRun: number;  // 1周あたりの平均ドロップ数（0 は未入力。小数のこともある）
  icon?: string;   // 登録した画像の data URL（ないこともある）
}

// 目標の大分類。この順に、プリセットの選択肢と目標の一覧を分けて並べる
// as const を付けると、この3つの文字そのものの、書き換えられない配列になる。Category は、その中のどれか1つの型
export const CATEGORIES = ['キャラ', '武器', 'その他'] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Requirement {
  materialId: string;
  qty: number;     // 必要数（1 以上の整数）
}

export interface Target {
  id: string;
  name: string;
  category?: Category; // 古いデータにはないことがある（そのときは名前から決める）
  done: boolean;
  reqs: Requirement[];
}

// 保存データの形の版。形を変える（項目の意味を変える、なくてはならない項目を足す など）ときは1つ上げ、
// normalizeState で、古い版のデータを新しい形に直してから確かめる
// 版を付ける前のデータ（schemaVersion がない）は、版 1 として読む
export const SCHEMA_VERSION = 1;

export interface AppState {
  schemaVersion: typeof SCHEMA_VERSION;
  materials: Material[];
  targets: Target[];
}

// 何も保存されていないときの状態
export function defaultState(): AppState {
  return {
    schemaVersion: SCHEMA_VERSION,
    materials: [],
    targets: [],
  };
}

// ---------- 読み込んだデータを確かめる ----------

// 読み込むデータの上限。壊れた・悪意のある JSON を読み込んでも、画面が固まらないようにする
// どれも、ふつうに使って届く数より十分大きくしている（プリセットの素材は 337 種類、1つのプリセットの素材は最大 59 種類）
// テスト（test/storage.test.ts）でも使うので export する
export const MAX_MATERIALS = 1000;
export const MAX_TARGETS = 1000;
export const MAX_REQS = 100;             // 1つの目標の中の素材の種類
export const MAX_ID_LENGTH = 100;        // ID（uid() で作る ID は 14 文字）。超えたものは、壊れたデータとして外す
export const MAX_NAME_LENGTH = 200;      // 素材名・目標名。超えた分は切る
export const MAX_ICON_LENGTH = 100_000;  // 画像の data URL（64×64 に縮めて保存するので、多くても約 2 万 2 千文字）

// 知っている項目。ほかの項目は外す（型の項目を変えたら、ここも変える）
// spark は、天井計算の値を入れていた古いデータの項目（loadState が先に天井計算のキーへ移すので、外しても数えない）
const STATE_KEYS = ['schemaVersion', 'materials', 'targets', 'spark'];
const MATERIAL_KEYS = ['id', 'name', 'owned', 'perRun', 'icon'];
const TARGET_KEYS = ['id', 'name', 'category', 'done', 'reqs'];
const REQ_KEYS = ['materialId', 'qty'];

// 確かめたときに外した・直した数（読み込んだ人に知らせるために数える）
export interface Repairs {
  materials: number; // 外した素材
  targets: number;   // 外した目標
  reqs: number;      // 外した、目標の中の素材の行
  fixes: number;     // 直したところ（形の違う数を 0 にした、重複をまとめた、知らない項目を外した など）
}

// 確かめた結果。ok が false のときは読み込まない
// newer: このページより新しい版のデータ。invalid: このツールのデータの形ではない
export type NormalizeResult =
  | { ok: true; state: AppState; repairs: Repairs }
  | { ok: false; reason: 'newer' | 'invalid' };

// 読み込んだデータ（JSON.parse の結果。どんな形か分からないので unknown）を確かめ、保存データの形にそろえる
// 全部を捨てずに、読めるところは残し、読めないところだけを外したり直したりして、その数を repairs で返す
// 正しいデータは、内容を変えずにそのまま返す（書き出して読み込むと、同じデータに戻る）
export function normalizeState(data: unknown): NormalizeResult {
  if (!isRecord(data)) return { ok: false, reason: 'invalid' };
  // 版は、形を確かめるより先に見る（新しい版では、項目の名前が変わっているかもしれないため）
  const version = checkVersion(data.schemaVersion);
  if (version === 'newer') return { ok: false, reason: 'newer' };
  // 素材も目標も配列でなければ、このツールのデータではない（天井計算の JSON を選んだ、など）
  if (!Array.isArray(data.materials) && !Array.isArray(data.targets)) return { ok: false, reason: 'invalid' };

  const repairs: Repairs = { materials: 0, targets: 0, reqs: 0, fixes: 0 };
  if (version === 'fixed') repairs.fixes++;
  repairs.fixes += countUnknownKeys(data, STATE_KEYS);
  const { materials, idMap } = normalizeMaterials(listOf(data.materials, repairs), repairs);
  const targets = normalizeTargets(listOf(data.targets, repairs), idMap, repairs);
  return { ok: true, state: { schemaVersion: SCHEMA_VERSION, materials, targets }, repairs };
}

// 外した・直したものがあるか
export function hasRepairs(r: Repairs): boolean {
  return r.materials + r.targets + r.reqs + r.fixes > 0;
}

// 素材も目標も、読めるものが1つもなかったか（あったものを全部外した）。JSON や同期のデータの読み込みを断るのに使う
export function nothingReadable(state: AppState, r: Repairs): boolean {
  return state.materials.length === 0 && state.targets.length === 0 && r.materials + r.targets > 0;
}

// 外した・直した数を、知らせる文にする（例:「読めなかった素材 1 件・目標 2 件を外し、ほかに 3 か所を直しました」）
export function describeRepairs(r: Repairs): string {
  const dropped = [
    countLabel('素材', r.materials, '件'),
    countLabel('目標', r.targets, '件'),
    countLabel('目標の中の素材', r.reqs, '行'),
  ].filter((text) => text !== '');
  if (dropped.length === 0) return `形の違う値や重複など ${r.fixes} か所を直しました`;
  const head = `読めなかった${dropped.join('・')}を外し`;
  if (r.fixes === 0) return `${head}ました`;
  return `${head}、ほかに ${r.fixes} か所を直しました`;
}

// 「素材 2 件」のような文字。0 なら空
function countLabel(what: string, count: number, unit: string): string {
  return count > 0 ? `${what} ${count} ${unit}` : '';
}

// 版を確かめる。ok: 読める版（版がないのは版 1）、newer: このページより新しい版、fixed: 版の形が違う（版 1 として読む）
function checkVersion(value: unknown): 'ok' | 'newer' | 'fixed' {
  if (value === undefined || value === SCHEMA_VERSION) return 'ok';
  if (typeof value === 'number' && Number.isInteger(value) && value > SCHEMA_VERSION) return 'newer';
  return 'fixed';
}

// 素材を確かめる
// 外した素材とまとめた素材の ID も、残した素材の ID に結びつけて idMap に入れる（目標の中の素材を、この表で探し直す）
function normalizeMaterials(list: unknown[], repairs: Repairs): { materials: Material[]; idMap: Map<string, string> } {
  const materials: Material[] = [];
  const idMap = new Map<string, string>();    // 素材 ID → 残した素材の ID
  const byName = new Map<string, Material>(); // 素材名 → 残した素材
  for (const item of list) {
    const read = toMaterial(item);
    // 読めない素材と、前に同じ ID があった素材は外す
    if (!read || idMap.has(read.material.id)) {
      repairs.materials++;
      continue;
    }
    const { material, fixes } = read;
    // 前に同じ名前の素材があれば、そちらにまとめる（素材の名前の移行と同じく、所持数を足す）
    const same = byName.get(material.name);
    if (same) {
      mergeMaterialValues(same, material);
      idMap.set(material.id, same.id);
      repairs.fixes += fixes + 1;
      continue;
    }
    if (materials.length >= MAX_MATERIALS) {
      repairs.materials++;
      continue;
    }
    materials.push(material);
    idMap.set(material.id, material.id);
    byName.set(material.name, material);
    repairs.fixes += fixes;
  }
  return { materials, idMap };
}

// 素材1つ分を確かめる。ID か名前が読めなければ null（外す）
// 数・画像は直せるので直し、直したところの数を fixes で返す
function toMaterial(item: unknown): { material: Material; fixes: number } | null {
  if (!isRecord(item)) return null;
  const id = toId(item.id);
  const name = toName(item.name);
  if (id === null || name === null) return null;
  const material: Material = { id, name, owned: toCount(item.owned), perRun: toRate(item.perRun) };
  const icon = toIcon(item.icon);
  if (icon !== undefined) material.icon = icon;

  let fixes = countUnknownKeys(item, MATERIAL_KEYS);
  if (name !== item.name) fixes++;
  if (material.owned !== item.owned) fixes++;
  if (material.perRun !== item.perRun) fixes++;
  if (icon !== item.icon) fixes++;
  return { material, fixes };
}

// 目標を確かめる。idMap は、素材 ID → 残した素材の ID の表（normalizeMaterials が作る）
function normalizeTargets(list: unknown[], idMap: Map<string, string>, repairs: Repairs): Target[] {
  const targets: Target[] = [];
  const ids = new Set<string>();
  for (const item of list) {
    const read = toTarget(item, idMap);
    // 読めない目標と、前に同じ ID があった目標と、上限を超えた目標は外す
    if (!read || ids.has(read.target.id) || targets.length >= MAX_TARGETS) {
      repairs.targets++;
      continue;
    }
    targets.push(read.target);
    ids.add(read.target.id);
    repairs.fixes += read.fixes;
    repairs.reqs += read.droppedReqs;
  }
  return targets;
}

// 目標1つ分を確かめる。ID か名前が読めなければ null（外す）
function toTarget(item: unknown, idMap: Map<string, string>): { target: Target; fixes: number; droppedReqs: number } | null {
  if (!isRecord(item)) return null;
  const id = toId(item.id);
  const name = toName(item.name);
  if (id === null || name === null) return null;
  const category = toCategory(item.category);
  const reqs = toReqs(item.reqs, idMap);
  const target: Target = {
    id,
    name,
    // 分類は、決まった3つのどれかのときだけ入れる（ないときは、名前から決める今までの動きに任せる）
    ...(category ? { category } : {}),
    // 真偽値でなければ、未完了にする
    done: item.done === true,
    reqs: reqs.list,
  };

  let fixes = countUnknownKeys(item, TARGET_KEYS) + reqs.fixes;
  if (name !== item.name) fixes++;
  if (category !== item.category) fixes++;
  if (target.done !== item.done) fixes++;
  return { target, fixes, droppedReqs: reqs.dropped };
}

// 目標の中の素材の行を確かめる
// 残した素材を指していない行と、個数が 1 未満の行は外し（dropped）、同じ素材の行は1行にまとめる
function toReqs(value: unknown, idMap: Map<string, string>): { list: Requirement[]; dropped: number; fixes: number } {
  if (!Array.isArray(value)) return { list: [], dropped: 0, fixes: 1 };
  const rows: Requirement[] = [];
  let dropped = 0;
  let fixes = 0;
  for (const item of value) {
    const read = toReq(item, idMap);
    if (!read) {
      dropped++;
      continue;
    }
    rows.push(read.req);
    fixes += read.fixes;
  }
  const list = mergeReqs(rows);
  // まとめた行の数も、直したと数える
  fixes += rows.length - list.length;
  if (list.length > MAX_REQS) {
    dropped += list.length - MAX_REQS;
    list.length = MAX_REQS;
  }
  return { list, dropped, fixes };
}

// 目標の中の素材1行分を確かめる。素材が見つからないか、個数が 1 未満なら null（外す）
// まとめた素材を指していれば、まとめた先の素材を指すように直す（これは素材をまとめたときに数えたので、数えない）
function toReq(item: unknown, idMap: Map<string, string>): { req: Requirement; fixes: number } | null {
  if (!isRecord(item)) return null;
  const materialId = typeof item.materialId === 'string' ? idMap.get(item.materialId) : undefined;
  const qty = toQty(item.qty);
  if (materialId === undefined || qty === null) return null;
  let fixes = countUnknownKeys(item, REQ_KEYS);
  if (qty !== item.qty) fixes++;
  return { req: { materialId, qty }, fixes };
}

// ---------- 値1つ分の確かめ方 ----------

// 配列でないオブジェクト（JSON の { ... }）か
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 配列ならそのまま、なければ空の配列にする。配列でない値が入っていたら、直したと数える
function listOf(value: unknown, repairs: Repairs): unknown[] {
  if (Array.isArray(value)) return value;
  if (value !== undefined) repairs.fixes++;
  return [];
}

// 知っている項目のほかにある項目の数（読み込むときに外すので、直したと数える）
function countUnknownKeys(item: Record<string, unknown>, known: string[]): number {
  return Object.keys(item).filter((key) => !known.includes(key)).length;
}

// ID: 空でない文字列。長すぎるものは、壊れたデータとして読まない（null）
function toId(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_ID_LENGTH) return null;
  return value;
}

// 名前: 空でない文字列。長すぎる分は切る。読めなければ null
function toName(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return value.slice(0, MAX_NAME_LENGTH);
}

// 所持数: 0 以上の整数。小数は切り捨て、マイナス・数でないもの（無限大や、"12" のような文字も）は 0
function toCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

// 1周平均: 0 以上の数（小数のまま）。マイナス・数でないものは 0
function toRate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return value;
}

// 必要数: 1 以上の整数。小数は切り捨て、1 未満・数でないものは null（その行を外す）
function toQty(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const qty = Math.floor(value);
  return qty >= 1 ? qty : null;
}

// 画像: 画像の data URL（data:image/ で始まる文字列）だけを残す。長すぎるものも外す（undefined）
function toIcon(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('data:image/') || value.length > MAX_ICON_LENGTH) return undefined;
  return value;
}

// 分類: 決まった3つのどれかのときだけ残す（undefined）
function toCategory(value: unknown): Category | undefined {
  return CATEGORIES.find((c) => c === value);
}

// ---------- localStorage ----------

// localStorage のキー。変えると、使っている人のデータが読めなくなるので変えない
const KEY = 'gbf-tools-v1';
// 読めないところがあったときに、元の文字列を残しておくキー（全データを削除すると消える）
export const BACKUP_KEY = 'gbf-tools-v1-backup';
// 天井計算（gbf-tenjou-keisan）が使うキー
const SPARK_KEY = 'gbf-spark-v1';

// 保存データを読み込んだときに見つけたこと。画面の上で知らせる（notice.ts）
// newer: このページより新しい版のデータ。invalid: 壊れていて読めない。repaired: 一部を外したり直したりした
// raw は元の文字列、backedUp は元の文字列を控えのキーに残せたか
export type LoadIssue =
  | { kind: 'newer' | 'invalid'; raw: string; backedUp: boolean }
  | { kind: 'repaired'; raw: string; backedUp: boolean; repairs: Repairs };

export interface LoadResult {
  state: AppState;
  issue?: LoadIssue;
}

// localStorage から読み込む
// 読めないところがあれば、元の文字列を控えのキーに残してから、読めるところだけを使い、そのことを issue で返す
export function loadState(): LoadResult {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch (e) {
    // localStorage が使えないブラウザ（設定で止めている など）では、空の状態で始める
    console.warn('読み込みに失敗しました', e);
    return { state: defaultState() };
  }
  if (!raw) return { state: defaultState() };

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return startEmpty('invalid', raw);
  }
  // 天井計算の値は、確かめる前に移す（確かめると、知らない項目として外れるため）
  moveSparkData(data);
  const result = normalizeState(data);
  if (!result.ok) return startEmpty(result.reason, raw);
  if (!hasRepairs(result.repairs)) return { state: result.state };

  const backedUp = saveBackup(raw);
  // 控えを残せたら、直したデータを保存しておく（次に開いたときに、同じ知らせをもう一度出さないため）
  // 残せなかったら、まだ保存しない（元のデータが、どこにもなくなってしまうため）
  if (backedUp) saveState(result.state);
  return { state: result.state, issue: { kind: 'repaired', raw, backedUp, repairs: result.repairs } };
}

// 読めなかったときは、元の文字列を控えのキーに残して、空の状態で始める
// 空の状態は、ここでは保存しない（新しい版のデータなどを、黙って上書きしないため。何かを変えたときに初めて保存する）
function startEmpty(kind: 'newer' | 'invalid', raw: string): LoadResult {
  return { state: defaultState(), issue: { kind, raw, backedUp: saveBackup(raw) } };
}

// localStorage に保存する。容量が足りないなどで保存できなかったら false
export function saveState(state: AppState): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch (e) {
    console.warn('保存に失敗しました', e);
    return false;
  }
}

// 元の文字列を、控えのキーに残す。残せたら true
function saveBackup(raw: string): boolean {
  try {
    localStorage.setItem(BACKUP_KEY, raw);
    return true;
  } catch (e) {
    console.warn('元のデータを控えに残せませんでした', e);
    return false;
  }
}

// 控えを消す（全データを削除したとき）
export function removeBackup(): void {
  try {
    localStorage.removeItem(BACKUP_KEY);
  } catch {
    // localStorage が使えなければ、控えもないので何もしない
  }
}

// 以前は天井計算の手持ちも同じキーに入れていた。天井計算は別のツール（gbf-tenjou-keisan）になったので、
// そちらのキーがまだ空なら移しておく（このキーからは次の保存で消える）
function moveSparkData(data: unknown): void {
  if (typeof data !== 'object' || data === null || !('spark' in data) || !data.spark) return;
  try {
    // 天井計算のほうで入力し直したデータを上書きしないように、空のときだけ移す
    if (localStorage.getItem(SPARK_KEY) === null) {
      localStorage.setItem(SPARK_KEY, JSON.stringify(data.spark));
    }
  } catch {
    // 移せなくても、素材管理は使えるので何もしない
  }
}
