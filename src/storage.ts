// 保存データの形（型）と確かめ方、localStorage への保存・読み込み

// ---------- 保存データの形 ----------

// 保存データの形。ほかのファイルからも import して使う
export interface Material {
  id: string;
  name: string;
  owned: number;   // 所持数（0 以上の整数）
  perRun: number;  // 1周あたりの平均ドロップ数（0 は未入力。小数のこともある）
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

// 読み込むデータの上限。大きすぎる JSON を読み込んで、画面が固まらないようにする
// どれも、ふつうに使って届く数より十分大きくしている（プリセットの素材は 337 種類、1つのプリセットの素材は最大 59 種類）
// 画面（tracker.ts）とテスト（test/storage.test.ts）でも使うので export する
export const MAX_MATERIALS = 1000;
export const MAX_TARGETS = 1000;
export const MAX_REQS = 100;             // 1つの目標の中の素材の種類
export const MAX_ID_LENGTH = 100;        // ID（uid() で作る ID は 14 文字）
export const MAX_NAME_LENGTH = 200;      // 素材名・目標名

// 確かめた結果。ok が false のときは、データ全体を読み込まない
// newer: このページより新しい版のデータ。invalid: 決めた形になっていない（このツールのデータでない、一部の形が違う など）
export type NormalizeResult =
  | { ok: true; state: AppState }
  | { ok: false; reason: 'newer' | 'invalid' };

// 読み込んだデータ（JSON.parse の結果。どんな形か分からないので unknown）が、保存データの形になっているかを確かめる
// 1か所でも形が違えば、全体を読み込まない（読めるところだけを使ったり、形を直したりはしない）
// 知らない項目（素材の画像を登録できたころの icon など）は、確かめずに外す
// 正しいデータは、内容を変えずにそのまま返す（書き出して読み込むと、同じデータに戻る）
export function normalizeState(data: unknown): NormalizeResult {
  if (!isRecord(data)) return { ok: false, reason: 'invalid' };
  // 版は、形を確かめるより先に見る（新しい版では、項目の名前が変わっているかもしれないため）
  const version = data.schemaVersion;
  if (isInteger(version) && version > SCHEMA_VERSION) return { ok: false, reason: 'newer' };
  // 版がない（版を付ける前のデータ）か、このページと同じ版のときだけ読む
  if (version !== undefined && version !== SCHEMA_VERSION) return { ok: false, reason: 'invalid' };
  const materials = readMaterials(data.materials);
  if (!materials) return { ok: false, reason: 'invalid' };
  const targets = readTargets(data.targets, materials);
  if (!targets) return { ok: false, reason: 'invalid' };
  return { ok: true, state: { schemaVersion: SCHEMA_VERSION, materials, targets } };
}

// 素材の一覧を確かめる。形が違う素材や、ID か名前が前の素材と同じ素材が1つでもあれば null
function readMaterials(value: unknown): Material[] | null {
  if (!Array.isArray(value) || value.length > MAX_MATERIALS) return null;
  const materials: Material[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of value) {
    const material = readMaterial(item);
    if (!material || ids.has(material.id) || names.has(material.name)) return null;
    ids.add(material.id);
    names.add(material.name);
    materials.push(material);
  }
  return materials;
}

// 素材1つ分を確かめる。所持数は 0 以上の整数、1周平均は 0 以上の数（小数も使う）。形が違えば null
function readMaterial(item: unknown): Material | null {
  if (!isRecord(item)) return null;
  const { id, name, owned, perRun } = item;
  if (!isId(id) || !isName(name)) return null;
  if (!isInteger(owned) || owned < 0 || !isFiniteNumber(perRun) || perRun < 0) return null;
  return { id, name, owned, perRun };
}

// 目標の一覧を確かめる。形が違う目標や、ID が前の目標と同じ目標が1つでもあれば null
// materials は確かめ終わった素材の一覧（目標の中の素材の行が、この中の素材を指しているかを見る）
function readTargets(value: unknown, materials: Material[]): Target[] | null {
  if (!Array.isArray(value) || value.length > MAX_TARGETS) return null;
  const materialIds = new Set(materials.map((m) => m.id));
  const targets: Target[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    const target = readTarget(item, materialIds);
    if (!target || ids.has(target.id)) return null;
    ids.add(target.id);
    targets.push(target);
  }
  return targets;
}

// 目標1つ分を確かめる。形が違えば null
function readTarget(item: unknown, materialIds: Set<string>): Target | null {
  if (!isRecord(item)) return null;
  const { id, name, category, done } = item;
  if (!isId(id) || !isName(name) || typeof done !== 'boolean') return null;
  const reqs = readReqs(item.reqs, materialIds);
  if (!reqs) return null;
  // 分類がない古い目標は受け付ける（そのときは、名前から決める今までの動きに任せる）
  if (category === undefined) return { id, name, done, reqs };
  if (!isCategory(category)) return null;
  return { id, name, category, done, reqs };
}

// 目標の中の素材の行を確かめる
// どの行も、素材の一覧にある素材を指し、必要数は 1 以上の整数。同じ素材の行が2つあってもいけない。形が違えば null
function readReqs(value: unknown, materialIds: Set<string>): Requirement[] | null {
  if (!Array.isArray(value) || value.length > MAX_REQS) return null;
  const reqs: Requirement[] = [];
  const used = new Set<string>();
  for (const item of value) {
    if (!isRecord(item)) return null;
    const { materialId, qty } = item;
    if (typeof materialId !== 'string' || !materialIds.has(materialId) || used.has(materialId)) return null;
    if (!isInteger(qty) || qty < 1) return null;
    used.add(materialId);
    reqs.push({ materialId, qty });
  }
  return reqs;
}

// ---------- 値1つ分の確かめ方 ----------

// 配列でないオブジェクト（JSON の { ... }）か
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ID: 空でない文字列で、長すぎない
function isId(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_ID_LENGTH;
}

// 名前: 空でない文字列で、長すぎない
function isName(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_NAME_LENGTH;
}

// 整数か（"12" のような文字や、小数・無限大は違う）
function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

// ふつうの数か（"12" のような文字や、無限大・NaN は違う）
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// 分類: 決まった3つのどれかか
function isCategory(value: unknown): value is Category {
  return CATEGORIES.some((c) => c === value);
}

// ---------- localStorage ----------

// localStorage のキー。変えると、使っている人のデータが読めなくなるので変えない
const KEY = 'gbf-tools-v1';
// 読み込めなかったときに、元の文字列を残しておくキー（全データを削除すると消える）
export const BACKUP_KEY = 'gbf-tools-v1-backup';
// 天井計算（gbf-tenjou-keisan）が使うキー
const SPARK_KEY = 'gbf-spark-v1';

// 保存データを読み込めなかったこと。画面の上で知らせる（notice.ts）
// kind は newer: このページより新しい版のデータ、invalid: 壊れていて読めない
// raw は元の文字列、backedUp は元の文字列を控えのキーに残せたか
export interface LoadIssue {
  kind: 'newer' | 'invalid';
  raw: string;
  backedUp: boolean;
}

export interface LoadResult {
  state: AppState;
  issue?: LoadIssue;
}

// localStorage から読み込む
// 読み込めなければ、元の文字列を控えのキーに残して空の状態で始め、そのことを issue で返す
// 古いデータの画像（icon）のような知らない項目は、読み込んだ状態からは外れるが、ここでは保存し直さない
// （次に何かを変えて保存したときに、外れた形で保存される）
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
  return { state: result.state };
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
