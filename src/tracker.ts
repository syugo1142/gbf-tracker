// 素材トラッカー: 目標と素材の一覧を表示し、所持数の入力や、目標の追加・完了などを受け付ける
import { el, byId, uid, toNum, formatNum } from './util.ts';
import type { Props, Child } from './util.ts';
import { CATEGORIES, MAX_NAME_LENGTH } from './storage.ts';
import type { Category, Material, Requirement, Target } from './storage.ts';
import { consumeMaterials, mergeMaterialValues, mergeReqs, requiredTotals, returnMaterials, shortOf } from './calc.ts';
import { app } from './app.ts';
import { reportSave } from './notice.ts';
import { PRESETS, PRESET_RENAMES, presetCategory, presetLabel } from './presets.ts';
import type { Preset } from './presets.ts';
import { initPresetForm } from './presetForm.ts';

// index.html の要素
const activeCount = byId('active-count', HTMLSpanElement);
const leadSummary = byId('lead-summary', HTMLParagraphElement);
const addOpen = byId('add-open', HTMLButtonElement);
const addPanel = byId('add-panel', HTMLDivElement);
const reqRows = byId('req-rows', HTMLDivElement);
const targetForm = byId('target-form', HTMLFormElement);
const materialsTotal = byId('materials-total', HTMLDetailsElement);
const materialsStatus = byId('materials-status', HTMLSpanElement);
const materialsDesc = byId('materials-desc', HTMLParagraphElement);
const materialList = byId('material-list', HTMLDivElement);
const materialNames = byId('material-names', HTMLDataListElement);
const targetList = byId('target-list', HTMLDivElement);
const targetTabs = byId('target-tabs', HTMLDivElement);

// プリセットに出てくる素材の名前（重複なし、最初に出てきた順）。素材名の入力欄の候補に使う
const PRESET_MATERIAL_NAMES = [...new Set(PRESETS.flatMap((p) => p.reqs.map((r) => r.name)))];

// プリセットの目標名 → 分類 の表。分類を持たない以前の目標の分類を、名前から決めるのに使う
const PRESET_LABEL_CATEGORIES = new Map(PRESETS.map((p) => [presetLabel(p), presetCategory(p)]));

// ---------- 開閉の状態 ----------

// 開いている目標などの ID。再描画しても開閉状態を保つため、この閲覧者のブラウザに覚えておく
const OPEN_KEY = 'gbf-tools-open';
const openIds = new Set(loadOpenIds());

function loadOpenIds(): string[] {
  try {
    const raw = localStorage.getItem(OPEN_KEY);
    // 保存されている値はどんな形か分からないので、文字列の配列のときだけ使う
    const ids: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function setOpen(id: string, open: boolean): void {
  if (open) {
    openIds.add(id);
  } else {
    openIds.delete(id);
  }
  try {
    localStorage.setItem(OPEN_KEY, JSON.stringify([...openIds]));
  } catch {
    // 覚えられなくても、開いている間は開閉できるので何もしない
  }
}

// <details> の開閉状態を id の名前で覚える。覚えていれば開いた状態にする
function rememberOpen(node: HTMLDetailsElement, id: string): void {
  node.open = openIds.has(id);
  node.addEventListener('toggle', () => setOpen(id, node.open));
}

// 開閉状態を覚える <details> を作る
function details(id: string, props: Props, children: Child[]): HTMLDetailsElement {
  const node = el('details', props, children);
  rememberOpen(node, id);
  return node;
}

// 「すべて開く」「すべて閉じる」
function setAllTargetsOpen(open: boolean): void {
  for (const t of app.state.targets) {
    setOpen(t.id, open);
  }
  render();
}

// ---------- 目標の一覧のタブ ----------

// 選んでいるタブ。「すべて」か分類の名前。再読み込みしても保つため、この閲覧者のブラウザに覚えておく
type Tab = Category | 'すべて';
const TAB_KEY = 'gbf-tools-tab';
let currentTab: Tab = loadTab();

function loadTab(): Tab {
  try {
    // 保存されている値が分類の名前のときだけ使う
    const saved = localStorage.getItem(TAB_KEY);
    return CATEGORIES.find((c) => c === saved) ?? 'すべて';
  } catch {
    return 'すべて';
  }
}

function saveTab(tab: Tab): void {
  currentTab = tab;
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    // 覚えられなくても、今のタブは currentTab で分かるので何もしない
  }
}

// 目標の一覧だけでなく全体を描き直す（render() が、押したタブにフォーカスを戻すため）
function selectTab(tab: Tab): void {
  saveTab(tab);
  render();
}

// 目標を追加したとき、ほかの分類のタブを開いていたら、追加した目標が見えるタブに切り替える
function showCategory(category: Category): void {
  if (currentTab !== 'すべて' && currentTab !== category) saveTab(category);
}

// ---------- 全素材の合計の「不足だけ」「すべて」 ----------

// 選んでいる表示。short は不足している素材だけ、all は登録してある素材すべて
// 画面の好みなので、保存データ（JSON の書き出しと同期で送るもの）には入れず、この閲覧者のブラウザにだけ覚える
type MaterialFilter = 'short' | 'all';
const FILTER_KEY = 'gbf-tools-material-filter';
let materialFilter: MaterialFilter = loadMaterialFilter();

function loadMaterialFilter(): MaterialFilter {
  try {
    // 'all' が保存されているときだけ「すべて」にする。ほかの値や、まだ何もないときは「不足だけ」
    return localStorage.getItem(FILTER_KEY) === 'all' ? 'all' : 'short';
  } catch {
    return 'short';
  }
}

function selectMaterialFilter(filter: MaterialFilter): void {
  materialFilter = filter;
  try {
    localStorage.setItem(FILTER_KEY, filter);
  } catch {
    // 覚えられなくても、今の表示は materialFilter で分かるので何もしない
  }
  render();
}

// ---------- 目標を追加するフォームの開閉 ----------

// aria-expanded は、ボタンで開くものが今開いているかを読み上げソフトに伝える
function setAddPanelOpen(open: boolean): void {
  addPanel.hidden = !open;
  addOpen.setAttribute('aria-expanded', String(open));
}

// ---------- 準備 ----------

export function initTracker(): void {
  byId('add-req-row', HTMLButtonElement).addEventListener('click', addReqRow);
  targetForm.addEventListener('submit', (e) => {
    // フォームを送ると、ふつうはページが読み込み直されるので、それを止める
    e.preventDefault();
    addCustomTarget();
  });

  // 目標を追加するフォームは、目標が1件もないときだけ最初から開く（何から始めればよいかが分かるように）
  setAddPanelOpen(app.state.targets.length === 0);
  addOpen.addEventListener('click', () => {
    // 今閉じていれば開き、開いていれば閉じる
    const open = addOpen.getAttribute('aria-expanded') !== 'true';
    setAddPanelOpen(open);
    // 開いたら最初の選択欄に移る（キーボードで続けて選べるように）
    if (open) addPanel.querySelector('select')?.focus();
  });
  byId('open-all', HTMLButtonElement).addEventListener('click', () => setAllTargetsOpen(true));
  byId('close-all', HTMLButtonElement).addEventListener('click', () => setAllTargetsOpen(false));
  // 全素材の合計の開閉も、目標と同じくこのブラウザに覚える（覚えていなければ閉じた状態で始まる）
  rememberOpen(materialsTotal, 'materials-total');

  migrateMaterialNames();
  initPresetForm(addTargetFromPreset);
  addReqRow();
  render();
}

// ---------- 素材の名前の移行 ----------

// 前の版の仮の名前なら正式名称を、そうでなければそのままの名前を返す
// Object.hasOwn で、移行表に自分で書いた名前だけを見る（「constructor」など、どのオブジェクトにもある名前を拾わないため）
function renamed(name: string): string {
  return Object.hasOwn(PRESET_RENAMES, name) ? PRESET_RENAMES[name] : name;
}

// 仮の名前で登録済みの素材を正式名称に置き換える。同名の素材がすでにあれば1つにまとめる
function migrateMaterialNames(): void {
  let changed = false;
  // 途中で素材を消すことがあるので、写し（[...]）を順に見る
  for (const m of [...app.state.materials]) {
    const newName = renamed(m.name);
    if (newName === m.name) continue;
    const existing = app.state.materials.find((x) => x.name === newName);
    if (existing) {
      mergeMaterialInto(m, existing);
    } else {
      m.name = newName;
    }
    changed = true;
  }
  if (changed) reportSave(app.save());
}

// 素材 from を素材 to にまとめる。所持数を足し、目標の中の from を to に置き換えて、from を消す
function mergeMaterialInto(from: Material, to: Material): void {
  mergeMaterialValues(to, from);
  for (const t of app.state.targets) {
    for (const r of t.reqs) {
      if (r.materialId === from.id) r.materialId = to.id;
    }
    t.reqs = mergeReqs(t.reqs);
  }
  app.state.materials = app.state.materials.filter((x) => x !== from);
}

// ---------- 自分で素材を指定して登録 ----------

// 素材名と個数の入力欄を1行足す
function addReqRow(): void {
  const row = el('div', { class: 'req-row' });
  row.append(
    // list で候補（index.html の <datalist id="material-names">）をつなぐ。autocomplete は、ブラウザが覚えた入力履歴を混ぜないために切る
    // maxlength で、保存データの上限（MAX_NAME_LENGTH）より長い素材名を入れられないようにする（次に開いたときに読み込めなくなるため）
    el('input', {
      class: 'req-name', list: 'material-names', autocomplete: 'off', maxlength: MAX_NAME_LENGTH,
      placeholder: '素材名（入力すると候補が出ます）', 'aria-label': '素材名',
    }),
    el('input', { class: 'req-qty', type: 'number', min: '1', placeholder: '個数', 'aria-label': '個数' }),
    el('button', { type: 'button', text: '×', class: 'icon', 'aria-label': 'この行を削除', onclick: () => row.remove() }),
  );
  reqRows.append(row);
}

// 入力された行を読む。素材名が空の行と、個数が 1 未満の行は飛ばす
function readReqRows(): { name: string; qty: number }[] {
  const rows: { name: string; qty: number }[] = [];
  for (const row of reqRows.querySelectorAll('.req-row')) {
    // 前の版の仮の名前で入力されても、正式名称にそろえる
    const name = renamed(row.querySelector<HTMLInputElement>('.req-name')?.value.trim() ?? '');
    // 個数は整数にする（保存データの確かめ方 normalizeState のきまり。小数のまま保存すると、次に開いたときにデータ全体を読み込めなくなる）
    const qty = Math.floor(toNum(row.querySelector<HTMLInputElement>('.req-qty')?.value));
    if (name && qty >= 1) rows.push({ name, qty });
  }
  return rows;
}

// 「目標を登録」: 入力された素材で目標を作る
function addCustomTarget(): void {
  const rows = readReqRows();
  if (rows.length === 0) {
    alert('素材名を1つ以上（個数1以上）入力してください');
    return;
  }
  // 未登録の素材は、ここで所持数0で登録される
  const reqs = mergeReqs(rows.map((r) => ({ materialId: materialByName(r.name).id, qty: r.qty })));
  app.state.targets.push({ id: uid(), name: customTargetName(reqs), done: false, reqs });
  showCategory('その他');
  targetForm.reset();
  reqRows.replaceChildren();
  addReqRow();
  commit();
}

// 自分で指定した目標の名前を、素材から付ける（例:「ヒヒイロカネ ほか2種」）
// 保存データの上限（MAX_NAME_LENGTH）で切る（長い素材名でも、次に開いたときに読み込めるように）
function customTargetName(reqs: Requirement[]): string {
  const first = findMaterial(reqs[0].materialId)?.name ?? '';
  const name = reqs.length > 1 ? `${first} ほか${reqs.length - 1}種` : first;
  return name.slice(0, MAX_NAME_LENGTH);
}

// ---------- 目標と素材を作る・探す ----------

// プリセットから目標を作る（presetForm.ts から呼ばれる）。未登録の素材は所持数0で自動追加する
function addTargetFromPreset(preset: Preset, count: number): void {
  const reqs = preset.reqs.map((r) => ({ materialId: materialByName(r.name).id, qty: r.qty * count }));
  const label = presetLabel(preset);
  app.state.targets.push({
    id: uid(),
    name: count > 1 ? `${label} ×${count}` : label,
    category: presetCategory(preset),
    done: false,
    reqs: mergeReqs(reqs),
  });
  showCategory(presetCategory(preset));
  commit();
}

// 名前で素材を探す。まだ登録されていなければ所持数0で登録する
function materialByName(name: string): Material {
  const found = app.state.materials.find((m) => m.name === name);
  if (found) return found;
  const created = { id: uid(), name, owned: 0, perRun: 0 };
  app.state.materials.push(created);
  return created;
}

// 素材が見つからないとき（削除済みなど）は undefined
function findMaterial(id: string): Material | undefined {
  return app.state.materials.find((m) => m.id === id);
}

// ---------- 描画 ----------

// 状態を保存して、画面を作り直す。保存できなかったら、画面の上に警告を出す（notice.ts）
function commit(): void {
  reportSave(app.save());
  render();
}

// 入力欄の値を変えたときの commit()
// Tab で次の部品に移るときにも change が起きるが、そのときはまだ次の部品にフォーカスが移っていない
// 描き直すのを、フォーカスが移ったあと（setTimeout で今の処理が終わったあと）にして、移った先にフォーカスを戻せるようにする
function commitAfterFocusMoves(): void {
  setTimeout(commit);
}

// フォーカスを戻すときに、部品の順番を数えるまとまり
// まとまりごとに数えるのは、あるまとまりの行が増えたり減ったりしても、ほかのまとまりの部品の順番が変わらないようにするため
// （「不足だけ」では、目標の中の表で ＋ を押して不足がなくなると、全素材の合計の表の行が消える。
//   画面全体で数えると、目標の中の表のフォーカスがずれて、続けて押した Enter で別の素材が増えてしまう）
const FOCUS_AREAS = [
  '#material-list > .mat-filter, #material-list > .table-wrap', // 全素材の合計の「不足だけ」「すべて」と表
  '#material-list > .mat-settings', // 1周平均・削除
  '#target-tabs', // 目標の分類のタブ
  '#target-list', // 目標の一覧
];

// 描き直すと部品が作り直されて、キーボードで選んでいた場所（フォーカス）がなくなる
// そのままだと、＋を Enter で続けて押せず、Tab でも表の先頭に戻ってしまうので、
// 描き直す前にフォーカスのあった部品がどのまとまりの何番目かを覚えておき、描き直したあとに同じまとまりの同じ順番の部品へ戻す
function render(): void {
  const area = FOCUS_AREAS.find((selector) => document.activeElement?.closest(selector));
  const focused = area ? focusables(area).findIndex((x) => x === document.activeElement) : -1;
  renderSummary();
  renderMaterials();
  renderTargets();
  refreshMaterialNames();
  if (!area || focused < 0) return;
  const after = focusables(area);
  // 部品が減って同じ順番の部品がなくなったときは、そのまとまりの最後の部品に移す
  // （完了や削除のとき。「不足だけ」で表の最後の行が消えたときは1つ上の行の部品に、行が全部消えたときは「すべて」のボタンに移る）
  // まとまりの部品が1つもなくなったとき（最後の素材や目標を削除したとき）は、全素材の合計の見出しに移す
  (after[Math.min(focused, after.length - 1)] ?? materialsTotal.querySelector('summary'))?.focus();
}

// まとまりの中のフォーカスできる部品
// 閉じた折りたたみの中の部品は画面に出ていないのでフォーカスできない。checkVisibility() で画面に出ている部品だけを数える
function focusables(area: string): HTMLElement[] {
  const all = document.querySelectorAll<HTMLElement>(`:is(${area}) :is(button, input, summary)`);
  return [...all].filter((x) => x.checkVisibility());
}

// ヘッダーの未完了の目標の数と、その下の要約（不足している素材の種類の数・素材がそろった目標の数）
function renderSummary(): void {
  const active = app.state.targets.filter((t) => !t.done);
  const lackCount = lackingMaterials(requiredTotals(app.state.targets)).length;
  const readyCount = active.filter((t) => isReady(t)).length;
  activeCount.textContent = `未完了 ${active.length}件`;
  // 0 のときは色を付けない（赤い 0 や緑の 0 は目立つわりに伝えることがないため）
  leadSummary.replaceChildren(
    el('strong', {}, ['不足している素材 ', el('span', { class: lackCount > 0 ? 'lack-num' : '', text: `${lackCount}種` })]),
    el('br'),
    '素材がそろった目標 ',
    el('span', { class: readyCount > 0 ? 'ready-num' : '', text: `${readyCount}件` }),
  );
}

// 素材名の入力欄の候補を、登録済みの素材（先に並べる）とプリセットに出てくる素材に合わせる
function refreshMaterialNames(): void {
  const names = new Set([...app.state.materials.map((m) => m.name), ...PRESET_MATERIAL_NAMES]);
  materialNames.replaceChildren(...[...names].map((name) => el('option', { value: name })));
}

// 不足している素材（未完了の目標で使う数の合計より、所持数が少ない素材）。登録した順のまま
function lackingMaterials(totals: Map<string, number>): Material[] {
  return app.state.materials.filter((m) => shortOf(totals.get(m.id) || 0, m.owned) > 0);
}

// 「全素材の合計」の見出しの件数と、開いた中身（「不足だけ」「すべて」・表・「1周平均・削除」）
function renderMaterials(): void {
  const materials = app.state.materials;
  const totals = requiredTotals(app.state.targets);
  const lacking = lackingMaterials(totals);
  // 見出しの件数。不足が 0 種のときは赤くしない（上の要約と同じ）
  materialsStatus.replaceChildren(
    lacking.length > 0
      ? el('b', { class: 'status-short', text: `不足 ${lacking.length}種` })
      : el('span', { text: '不足 0種' }),
    el('span', { text: `全${materials.length}種` }),
  );
  // 素材がないときは、説明と切り替えを出さずに「まだ素材がありません。」だけを出す
  materialsDesc.hidden = materials.length === 0;
  materialList.replaceChildren();
  if (materials.length === 0) {
    materialList.append(el('p', { class: 'empty', text: 'まだ素材がありません。' }));
    return;
  }
  const shown = materialFilter === 'short' ? lacking : materials;
  materialList.append(
    el('div', { class: 'tabs mat-filter', role: 'group', 'aria-label': '表示する素材' }, [
      filterButton('short', '不足だけ', lacking.length),
      filterButton('all', 'すべて', materials.length),
    ]),
    // 「不足だけ」で不足している素材がないときは、空の表ではなく文で伝える
    // 「不足・目安」の見出しは、スマホの幅では「不足・」と「目安」の2行に分けて、列の幅を狭くする（<wbr> の所でだけ折り返す）
    shown.length > 0
      ? table(['素材', '所持', '必要', el('span', {}, ['不足・', el('wbr'), '目安'])], shown.map((m) => materialTotalRow(m, totals.get(m.id) || 0)), 'mat-table')
      : el('p', { class: 'empty', text: '不足している素材はありません。' }),
    // 1周平均と削除は「不足だけ」を選んでいても全部の素材を出す（そろった素材や使っていない素材も変えられるように）
    details('mat-settings', { class: 'mat-settings' }, [
      el('summary', { text: '1周平均・削除' }),
      table(['素材', '1周平均', '削除'], materials.map(materialSettingsRow), 'settings-table'),
    ]),
  );
}

// 「不足だけ」「すべて」のボタン。選んでいるほうは、目標の分類のタブと同じく青い文字と青い下線で示す
function filterButton(filter: MaterialFilter, label: string, count: number): HTMLButtonElement {
  // aria-pressed は、押されている（選ばれている）ボタンを読み上げソフトに伝える
  return el('button', {
    type: 'button', class: 'tab', 'aria-pressed': String(filter === materialFilter),
    onclick: () => selectMaterialFilter(filter),
  }, [label, el('span', { class: 'tab-count', text: String(count) })]);
}

// 表を作る。見出しは、1列目（素材名）のほかは数の列として右に寄せる
function table(headers: Child[], rows: HTMLTableRowElement[], className: string): HTMLDivElement {
  const ths = headers.map((h, i) => el('th', { class: i === 0 ? '' : 'num' }, h));
  return el('div', { class: 'table-wrap' }, el('table', { class: className }, [
    el('thead', {}, el('tr', {}, ths)),
    el('tbody', {}, rows),
  ]));
}

// ---------- 素材1つ分の部品（全素材の合計の表と、各目標の中の表で使う） ----------

// 不足していれば short、足りていれば ok（どの目標にも使っていなければ空）。行の色分けに使う
function statusClass(need: number, short: number): string {
  if (short > 0) return 'short';
  if (need > 0) return 'ok';
  return '';
}

// 不足分を集める周回数の目安。不足していて、1周平均が入っている素材だけに出す（ほかは null）
function runsText(m: Material, short: number): string | null {
  if (short > 0 && m.perRun > 0) return `約${formatNum(Math.ceil(short / m.perRun))}周`;
  return null;
}

// 表の素材名の欄。足りている素材は色だけでなく名前の前の「✓」でも分かるようにする
// 名前はクリックで変更できる。after は名前の後ろに付けるもの（目標の中の表の「共通」）
function nameCell(m: Material, ok: boolean, after: Child = null): HTMLTableCellElement {
  return el('td', {}, el('div', { class: 'mat-name' }, [
    ok ? el('span', { class: 'check', text: '✓' }) : null,
    el('button', {
      type: 'button', class: 'link', text: m.name, title: 'クリックで名前を変更',
      onclick: () => renameMaterial(m),
    }),
    after,
  ]));
}

// 不足数の欄。どの目標にも使っていない素材は「—」にする（0 と書くと、足りているように読めるため）
// 全素材の合計の表では、周回数の目安（runs）があれば、不足数の下に小さく出す。目安がなければ何も足さない
// 目安の前には、読み上げソフトにだけ「目安」と読ませる文字を置き、不足数と同じ欄の目安だと分かるようにする
function shortCell(need: number, short: number, runs: string | null = null): HTMLTableCellElement {
  return el('td', { class: 'num short-cell' }, [
    need > 0 ? formatNum(short) : '—',
    runs ? el('span', { class: 'estimate' }, [el('span', { class: 'visually-hidden', text: '目安' }), runs]) : null,
  ]);
}

// 所持数の入力欄と −・+ ボタン
function ownedStepper(m: Material): HTMLDivElement {
  const input = el('input', {
    type: 'number', min: '0', value: m.owned, class: 'num',
    'aria-label': `${m.name}の所持数`,
  });
  input.addEventListener('change', () => {
    // 所持数は整数にする（個数と同じく、小数は切り捨てる）
    m.owned = Math.floor(toNum(input.value));
    commitAfterFocusMoves();
  });
  return el('div', { class: 'stepper' }, [
    el('button', { type: 'button', text: '−', 'aria-label': `${m.name}を1減らす`, onclick: () => addOwned(m, -1) }),
    input,
    el('button', { type: 'button', text: '+', 'aria-label': `${m.name}を1増やす`, onclick: () => addOwned(m, 1) }),
  ]);
}

// 所持数を diff だけ増やす（マイナスなら減らす）。0 より下にはしない
function addOwned(m: Material, diff: number): void {
  m.owned = Math.max(0, m.owned + diff);
  commit();
}

// 1周あたりの平均ドロップ数の入力欄
function perRunInput(m: Material): HTMLInputElement {
  const input = el('input', {
    type: 'number', min: '0', step: '0.01', value: m.perRun || '', class: 'num',
    'aria-label': `${m.name}の1周あたり平均ドロップ`,
  });
  input.addEventListener('change', () => {
    m.perRun = toNum(input.value);
    commitAfterFocusMoves();
  });
  return input;
}

// 全素材の合計の表の素材1行分（素材・所持・必要・不足・目安）。不足数と周回数の目安は同じ欄に出す
function materialTotalRow(m: Material, need: number): HTMLTableRowElement {
  const short = shortOf(need, m.owned);
  const status = statusClass(need, short);
  return el('tr', { class: status }, [
    nameCell(m, status === 'ok'),
    el('td', { class: 'num' }, ownedStepper(m)),
    el('td', { class: 'num', text: formatNum(need) }),
    shortCell(need, short, runsText(m, short)),
  ]);
}

// 「1周平均・削除」の表の素材1行分
function materialSettingsRow(m: Material): HTMLTableRowElement {
  return el('tr', {}, [
    el('td', { text: m.name }),
    el('td', { class: 'num' }, perRunInput(m)),
    el('td', { class: 'num' }, el('button', {
      type: 'button', class: 'danger', text: '削除', 'aria-label': `${m.name}を削除`,
      onclick: () => deleteMaterial(m),
    })),
  ]);
}

// 目標の中の表の素材1行分（素材・所持・必要・不足）。sharedWith はこの素材を使うほかの目標の名前
function materialRow(m: Material, need: number, sharedWith: string[]): HTMLTableRowElement {
  const short = shortOf(need, m.owned);
  const status = statusClass(need, short);
  // ほかの目標でも使う素材は名前の後ろに「共通」と書く。使う目標の名前はマウスを載せると出る
  const shared = sharedWith.length > 0
    ? el('span', { class: 'shared', text: '共通', title: `ほかの目標でも使用: ${sharedWith.join('、')}` })
    : null;
  return el('tr', { class: status }, [
    nameCell(m, status === 'ok', shared),
    el('td', { class: 'num' }, ownedStepper(m)),
    el('td', { class: 'num', text: formatNum(need) }),
    shortCell(need, short),
  ]);
}

// ---------- 素材の操作 ----------

function renameMaterial(m: Material): void {
  const name = prompt('新しい素材名', m.name)?.trim();
  if (!name || name === m.name) return;
  // 保存データの上限より長い名前は、次に開いたときにデータ全体を読み込めなくなるので断る
  if (name.length > MAX_NAME_LENGTH) {
    alert(`素材名は ${MAX_NAME_LENGTH} 文字までにしてください`);
    return;
  }
  if (app.state.materials.some((x) => x.name === name)) {
    alert('同じ名前の素材がすでにあります');
    return;
  }
  m.name = name;
  commit();
}

function deleteMaterial(m: Material): void {
  const used = app.state.targets.filter((t) => t.reqs.some((r) => r.materialId === m.id));
  const message = used.length > 0
    ? `「${m.name}」は ${used.length} 件の目標で使われています。目標からも取り除いて削除しますか？`
    : `「${m.name}」を削除しますか？`;
  if (!confirm(message)) return;
  app.state.materials = app.state.materials.filter((x) => x.id !== m.id);
  for (const t of app.state.targets) {
    t.reqs = t.reqs.filter((r) => r.materialId !== m.id);
  }
  commit();
}

// ---------- 目標の一覧 ----------

// 分類ごとにまとめた、未完了の目標
interface CategoryGroup {
  category: Category;
  items: Target[];
}

function renderTargets(): void {
  targetList.replaceChildren();
  targetTabs.replaceChildren();
  if (app.state.targets.length === 0) {
    targetList.append(el('p', { class: 'empty', text: 'まだ目標がありません。「目標を追加」から追加してください。' }));
    return;
  }

  const active = app.state.targets.filter((t) => !t.done);
  const done = app.state.targets.filter((t) => t.done);
  const groups = groupByCategory(active);
  // 選んでいた分類の目標がなくなったときは「すべて」に戻す
  if (currentTab !== 'すべて' && !groups.some((g) => g.category === currentTab)) saveTab('すべて');

  if (active.length > 0) renderTabs(active.length, groups);
  renderActiveTargets(groups, active);
  if (active.length === 0) targetList.append(el('p', { class: 'empty', text: '未完了の目標はありません。' }));
  renderDoneTargets(done, active);
}

// 未完了の目標を、キャラ・武器・その他（自分で素材を指定した目標）に分ける。目標がない分類は除く
function groupByCategory(active: Target[]): CategoryGroup[] {
  return CATEGORIES
    .map((category) => ({ category, items: active.filter((t) => categoryOf(t) === category) }))
    .filter((g) => g.items.length > 0);
}

// 分類のタブ（「すべて」と、未完了の目標がある分類）を並べる
function renderTabs(activeCount: number, groups: CategoryGroup[]): void {
  targetTabs.append(
    tabButton('すべて', activeCount),
    ...groups.map((g) => tabButton(g.category, g.items.length)),
  );
}

function tabButton(tab: Tab, count: number): HTMLButtonElement {
  // aria-pressed は、押されている（選ばれている）ボタンを読み上げソフトに伝える
  return el('button', {
    type: 'button', class: 'tab', 'aria-pressed': String(tab === currentTab), onclick: () => selectTab(tab),
  }, [tab, el('span', { class: 'tab-count', text: String(count) })]);
}

// 未完了の目標を並べる。「すべて」では分類ごとに見出しを付け、ほかのタブでは選んだ分類だけを並べる
// active は未完了の目標の一覧（「共通」の印を付けるのに使う）
function renderActiveTargets(groups: CategoryGroup[], active: Target[]): void {
  if (currentTab === 'すべて') {
    for (const g of groups) {
      targetList.append(groupHeading(g), ...g.items.map((t) => targetCard(t, active)));
    }
    return;
  }
  const group = groups.find((g) => g.category === currentTab);
  if (group) targetList.append(...group.items.map((t) => targetCard(t, active)));
}

// 「すべて」のタブの、分類の見出し（「キャラ 3件」など）
function groupHeading(g: CategoryGroup): HTMLHeadingElement {
  return el('h3', { class: 'target-group' }, [g.category, el('span', { class: 'target-group-count', text: `${g.items.length}件` })]);
}

// 完了済みの目標を、折りたたみの中に並べる
function renderDoneTargets(done: Target[], active: Target[]): void {
  const shown = currentTab === 'すべて' ? done : done.filter((t) => categoryOf(t) === currentTab);
  if (shown.length === 0) return;
  targetList.append(details('done-list', { class: 'done-list' }, [
    el('summary', { text: `完了済み（${shown.length}件）` }),
    ...shown.map((t) => targetCard(t, active)),
  ]));
}

// 目標の大分類。分類を持たない以前の目標は、名前からプリセットを探して決める
function categoryOf(t: Target): Category {
  if (t.category) return t.category;
  // 「（コピー）」と「 ×2」のような個数を外して、プリセットの目標名に戻す
  // （2026-12-22 までは、複製した目標の名前の後ろに「（コピー）」を付けていた。その古い目標のために外す）
  const base = t.name.replace(/(（コピー）)+$/, '').replace(/ ×\d+$/, '');
  return PRESET_LABEL_CATEGORIES.get(base) || 'その他';
}

// 素材ごとの達成率の平均（ルピのように桁が大きい素材があっても偏らないように）と、足りている素材の数
function progressOf(t: Target): { ratio: number; readyCount: number } {
  if (t.reqs.length === 0) return { ratio: 1, readyCount: 0 };
  let sum = 0;
  let readyCount = 0;
  for (const r of t.reqs) {
    const owned = findMaterial(r.materialId)?.owned || 0;
    sum += Math.min(1, owned / r.qty);
    if (owned >= r.qty) readyCount++;
  }
  return { ratio: sum / t.reqs.length, readyCount };
}

// 素材が全部そろっているか
function isReady(t: Target): boolean {
  return progressOf(t).readyCount === t.reqs.length;
}

// ---------- 目標1つ分 ----------

// active は未完了の目標の一覧（「共通」の印を付けるのに使う）
function targetCard(t: Target, active: Target[]): HTMLDetailsElement {
  const { ratio, readyCount } = progressOf(t);
  const ready = readyCount === t.reqs.length;
  const body = t.done ? doneItems(t) : requirementTable(t, active);
  return details(t.id, { class: t.done ? 'target done' : 'target' }, [
    targetSummary(t, ratio, readyCount),
    el('div', { class: 'target-body' }, [
      body,
      el('div', { class: 'actions' }, targetButtons(t, ready)),
    ]),
  ]);
}

// 見出し（目標名・状態・進捗バー）。クリックで開閉する
// 閉じたままでも、不足している素材の種類の数と、進み具合の割合が分かるようにする
function targetSummary(t: Target, ratio: number, readyCount: number): HTMLElement {
  const head = el('div', { class: 'target-head' }, [
    el('strong', { class: 'target-name', text: t.name }),
    el('span', { class: 'target-status' }, targetStatus(t, readyCount)),
  ]);
  // 完了済みの目標には、進捗バーを出さない
  if (t.done) return el('summary', {}, head);
  // 割合は切り捨てる（99.6% を 100% と出すと、そろったように見えるため）
  const progress = el('div', { class: 'progress' }, [
    el('div', { class: 'bar' }, el('div', { class: 'bar-fill', style: `width:${ratio * 100}%` })),
    el('span', { class: 'progress-num', text: `${Math.floor(ratio * 100)}%` }),
  ]);
  return el('summary', {}, [head, progress]);
}

// 状態の文字。「完了」は完了ボタンを押した目標にだけ使い、素材がそろっただけの目標は「素材OK」にして区別する
function targetStatus(t: Target, readyCount: number): HTMLElement[] {
  if (t.done) return [el('b', { class: 'status-ok', text: '完了' })];
  const lack = t.reqs.length - readyCount;
  const state = lack > 0
    ? el('b', { class: 'status-short', text: `不足 ${lack}種` })
    : el('b', { class: 'status-ok', text: '素材OK' });
  return [state, el('span', { text: `素材 ${readyCount}/${t.reqs.length}種` })];
}

// 完了済みの目標の中身: 使った素材の一覧
function doneItems(t: Target): HTMLUListElement {
  const items = t.reqs.map((r) => {
    const m = findMaterial(r.materialId);
    const name = m?.name ?? '(削除済み)';
    return el('li', { text: `${name} × ${formatNum(r.qty)}` });
  });
  return el('ul', { class: 'done-items' }, items);
}

// 未完了の目標の中身: 素材ごとの所持数・必要数・不足数の表（1周平均と目安は全素材の合計の表にだけ出す）
function requirementTable(t: Target, active: Target[]): HTMLDivElement {
  const rows: HTMLTableRowElement[] = [];
  for (const r of t.reqs) {
    const m = findMaterial(r.materialId);
    // 削除済みの素材は、表に出さない
    if (!m) continue;
    rows.push(materialRow(m, r.qty, sharedTargetNames(m, t, active)));
  }
  return table(['素材', '所持', '必要', '不足'], rows, 'target-table');
}

// 素材 m を使う、t のほかの未完了の目標の名前
function sharedTargetNames(m: Material, t: Target, active: Target[]): string[] {
  return active
    .filter((other) => other !== t && other.reqs.some((r) => r.materialId === m.id))
    .map((other) => other.name);
}

// カードの下のボタン（完了／未完了に戻す・複製・削除）
function targetButtons(t: Target, ready: boolean): HTMLButtonElement[] {
  return [
    t.done ? undoButton(t) : completeButton(t, ready),
    el('button', { type: 'button', text: '複製', onclick: () => duplicateTarget(t) }),
    el('button', { type: 'button', class: 'danger', text: '削除', onclick: () => deleteTarget(t) }),
  ];
}

// 素材が足りるまでは押せない
function completeButton(t: Target, ready: boolean): HTMLButtonElement {
  return el('button', {
    type: 'button', text: '完了（素材を消費）', disabled: !ready,
    title: ready ? '' : '素材が足りていません',
    onclick: () => completeTarget(t),
  });
}

function undoButton(t: Target): HTMLButtonElement {
  return el('button', { type: 'button', text: '未完了に戻す', onclick: () => undoTarget(t) });
}

// ---------- 目標の操作 ----------

// 目標を完了にして、使う素材を所持数から差し引く
function completeTarget(t: Target): void {
  if (!confirm(`「${t.name}」を完了にして、所持数から素材を差し引きますか？`)) return;
  consumeMaterials(app.state.materials, t);
  t.done = true;
  commit();
}

// 完了を取り消して、差し引いた素材を所持数に戻す
function undoTarget(t: Target): void {
  if (!confirm(`「${t.name}」を未完了に戻して、消費した素材を所持数に戻しますか？`)) return;
  returnMaterials(app.state.materials, t);
  t.done = false;
  commit();
}

function duplicateTarget(t: Target): void {
  app.state.targets.push({
    id: uid(),
    // 名前は元の目標とまったく同じにする。同じ名前の目標があっても、ID が違うので別の目標として扱う
    // （保存・読み込み・同期・完了・削除は、どれも名前ではなく ID か目標そのもので見分ける）
    name: t.name,
    category: categoryOf(t),
    done: false,
    // 素材の行も写す（同じものを指すと、片方を変えたときにもう片方も変わってしまうため）
    reqs: t.reqs.map((r) => ({ ...r })),
  });
  commit();
}

function deleteTarget(t: Target): void {
  if (!confirm(`「${t.name}」を削除しますか？（所持数は変わりません）`)) return;
  app.state.targets = app.state.targets.filter((x) => x.id !== t.id);
  setOpen(t.id, false);
  commit();
}
