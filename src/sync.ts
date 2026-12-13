// 同期: 同期コードを合言葉にして、データを同期サーバー（server/server.ts）に送ったり取ってきたりする
// 素材のアイコンは送らない（ゲームの画像をサーバーに預からないため。データも小さくなる）。アイコンは端末ごとに登録する
import { byId } from './util.ts';
import { describeRepairs, hasRepairs, normalizeState, nothingReadable } from './storage.ts';
import type { AppState } from './storage.ts';
import { app } from './app.ts';

// つなぐ先は、公開用では Cloudflare Workers のサーバー、開発用サーバー（npm run dev）では手元のサーバー（npm start）
// import.meta.env.DEV は Vite が入れる値で、npm run dev のときは true、npm run build で作った公開用では false になる
const SERVER = import.meta.env.DEV ? 'http://localhost:3000' : 'https://gbf-tracker-sync.syugo1142.workers.dev';

// 同期コードはデータとは別のキーに置く（バックアップの JSON に入れたり、ほかの端末に送ったりしないため）
const CODE_KEY = 'gbf-tools-sync';
// この端末が最後に取ってきた・送ったときの、サーバーのデータの版（ETag）。同期コードと組にして置く
// 送るときにこの版を付け、サーバーのデータがそのあと変わっていたら（ほかの端末から送られていたら）、サーバーが 412 で断る
const VERSION_KEY = 'gbf-tools-sync-version';
// サーバーと同じきまり。英数字と - _ だけの 32〜64 文字
const CODE_PATTERN = /^[A-Za-z0-9_-]{32,64}$/;
// サーバーが返事をしないときに、待つのをやめるまでの時間（ミリ秒）
const TIMEOUT = 10000;

const NETWORK_ERROR = import.meta.env.DEV
  ? 'サーバーにつながりませんでした。同期サーバー（npm start）が動いているか確かめてください'
  : 'サーバーにつながりませんでした。インターネットにつながっているか確かめて、しばらくしてからもう一度お試しください';

const codeInput = byId('sync-code', HTMLInputElement);
const newBtn = byId('sync-new', HTMLButtonElement);
const copyBtn = byId('sync-copy', HTMLButtonElement);
const pushBtn = byId('sync-push', HTMLButtonElement);
const pullBtn = byId('sync-pull', HTMLButtonElement);
const deleteBtn = byId('sync-delete', HTMLButtonElement);
const status = byId('sync-status', HTMLParagraphElement);

export function initSync(): void {
  codeInput.value = loadCode();
  codeInput.addEventListener('change', onCodeChange);
  newBtn.addEventListener('click', createCode);
  copyBtn.addEventListener('click', copyCode);
  pushBtn.addEventListener('click', push);
  pullBtn.addEventListener('click', pull);
  deleteBtn.addEventListener('click', remove);
}

// ---------- 同期コード ----------

// 推測されない同期コードを作る。でたらめな 32 バイトを、URL に使える文字（英数字と - _）の 43 文字にする
// btoa で作った base64 の + と / を - と _ に置き換え、最後の = を取る（base64url という書き方）
function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function loadCode(): string {
  try {
    return localStorage.getItem(CODE_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveCode(code: string): void {
  try {
    localStorage.setItem(CODE_KEY, code);
  } catch {
    // 覚えられなくても、欄に入っている間は使えるので何もしない
  }
}

// 覚えている版を読む。同期コードが違えば（ほかの同期コードを貼り付けたあとなら）、版を知らないことにする
function loadVersion(code: string): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(VERSION_KEY) ?? 'null') as { code?: unknown; etag?: unknown } | null;
    if (saved?.code === code && typeof saved.etag === 'string') return saved.etag;
  } catch {
    // 読めなければ、版を知らないことにする（送るときに、上書きしてよいか聞くだけで済む）
  }
  return null;
}

// 版を覚える。null なら忘れる（サーバーにデータがないと分かったとき）
function saveVersion(code: string, etag: string | null): void {
  try {
    if (etag) localStorage.setItem(VERSION_KEY, JSON.stringify({ code, etag }));
    else localStorage.removeItem(VERSION_KEY);
  } catch {
    // 覚えられなくても、次に送るときに上書きしてよいか聞くだけなので、何もしない
  }
}

// 入力欄の同期コードを読む。形が違えば、そのことを知らせて null を返す
function currentCode(): string | null {
  const code = codeInput.value.trim();
  if (CODE_PATTERN.test(code)) return code;
  status.textContent = code
    ? '同期コードの形が違います（英数字と - _ だけの 32〜64 文字）'
    : '同期コードがありません。「新しく作る」を押すか、ほかの端末の同期コードを貼り付けてください';
  return null;
}

// ほかの端末の同期コードを貼り付けたときに覚えておく。空にしたときは空を覚え、形が違うものは覚えない
function onCodeChange(): void {
  if (codeInput.value.trim() === '') {
    saveCode('');
    return;
  }
  const code = currentCode();
  if (code) saveCode(code);
}

// 「新しく作る」
function createCode(): void {
  if (codeInput.value && !confirm('今の同期コードを捨てて、新しい同期コードを作りますか？')) return;
  codeInput.value = newCode();
  saveCode(codeInput.value);
  status.textContent = '新しい同期コードを作りました。「コピー」を押して、ほかの端末の同期コードの欄に貼り付けてください';
}

// 同期コードは 43 文字あって手で写すのは大変なので、コピーできるようにする
// クリップボードは https のページ（と localhost）でしか使えず、ブラウザが断ることもあるので、失敗したら欄を選んだ状態にする
async function copyCode(): Promise<void> {
  const code = currentCode();
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    status.textContent = '同期コードをコピーしました。人に見られる場所には貼らないでください';
  } catch {
    codeInput.select();
    status.textContent = 'コピーできませんでした。同期コードの欄を選んだので、手でコピーしてください';
  }
}

// ---------- サーバーとのやりとり ----------

// 通信している間はボタンを押せなくする（二重に送らないため）
function setBusy(busy: boolean): void {
  for (const btn of [newBtn, copyBtn, pushBtn, pullBtn, deleteBtn]) {
    btn.disabled = busy;
  }
}

// サーバーにリクエストを送り、返事の番号（ステータスコード）と中身の JSON と、データの版（ETag）を返す
// 同期コードは URL に入れず、Authorization ヘッダーで送る（URL はログや閲覧の履歴に残りやすいため）
// headers は、ほかに付けるヘッダー（送るときの版の条件）
// サーバーにつながらないときは fetch がエラーを投げる
async function request(
  method: 'GET' | 'PUT' | 'DELETE',
  code: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: unknown; etag: string | null }> {
  const res = await fetch(`${SERVER}/api/sync`, {
    method,
    headers: {
      // Bearer は、持っている人なら使える合言葉（トークン）を送るときの決まった書き方
      Authorization: `Bearer ${code}`,
      // データを送るときだけ、中身が JSON だと伝える
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  // 中身が JSON でないときは null にする
  const json: unknown = await res.json().catch(() => null);
  return { status: res.status, json, etag: res.headers.get('ETag') };
}

// 送るときに付ける、版の条件
// 版を知っていれば「この版のときだけ上書きして」（If-Match）、知らなければ「まだデータがないときだけ作って」（If-None-Match: *）
function versionCondition(etag: string | null): Record<string, string> {
  return etag ? { 'If-Match': etag } : { 'If-None-Match': '*' };
}

// サーバーのデータが、この端末の知らないうちに変わっていたとき（412）に、上書きしてよいか聞く文
// knew: この端末が版を知っていたか。time: サーバーのデータを保存した日時（データがなければ空）
function conflictMessage(knew: boolean, time: string): string {
  if (!time) {
    return 'サーバーのデータは、この端末で最後に送った・取ってきたあとに消えています（ほかの端末で「サーバーから消す」を押したか、180日間送られなかったため）。\n\nこの端末のデータを送りますか？';
  }
  const what = knew
    ? `サーバーのデータが、この端末で最後に送った・取ってきたあとに変わっています（${time} に保存。ほかの端末から送ったようです）。`
    : `サーバーには、この端末でまだ取ってきていないデータがあります（${time} に保存）。`;
  return `${what}\n\nこの端末のデータで上書きしますか？\nサーバーのデータを使うときは「キャンセル」を押してから、「サーバーから取ってくる」を押してください。`;
}

// 送るデータから、素材のアイコンを抜く
// { icon: _icon, ...m } は、icon を _icon という名前で取り出して捨て、残りの項目だけを m にする書き方
function withoutIcons(state: AppState): AppState {
  return { ...state, materials: state.materials.map(({ icon: _icon, ...m }) => m) };
}

// 取ってきたデータに、この端末のアイコンを付け直す。同じ素材は ID で探し、見つからなければ名前で探す
// （同期する前にそれぞれの端末で登録した素材は、同じ素材でも ID が違うため）
function withLocalIcons(next: AppState, current: AppState): AppState {
  const iconById = new Map<string, string>();
  const iconByName = new Map<string, string>();
  for (const m of current.materials) {
    if (!m.icon) continue;
    iconById.set(m.id, m.icon);
    iconByName.set(m.name, m.icon);
  }
  return {
    ...next,
    materials: next.materials.map((m) => {
      const { icon: _icon, ...rest } = m;
      const icon = iconById.get(m.id) ?? iconByName.get(m.name);
      return icon ? { ...rest, icon } : rest;
    }),
  };
}

// ISO 形式の日時（2026-11-02T03:04:05.000Z）を、日本の書き方（2026/11/2 12:04:05）にする
function formatTime(value: unknown): string {
  const date = new Date(typeof value === 'string' ? value : NaN);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('ja-JP');
}

// 「サーバーに送る」
async function push(): Promise<void> {
  const code = currentCode();
  if (!code) return;
  setBusy(true);
  status.textContent = '送っています…';
  try {
    const body = withoutIcons(app.state);
    const known = loadVersion(code);
    let res = await request('PUT', code, body, versionCondition(known));
    if (res.status === 412) {
      // サーバーのデータが、この端末の知らないうちに変わっていた。黙って上書きせず、使う人に聞く
      const time = res.etag ? formatTime((res.json as { updatedAt?: unknown } | null)?.updatedAt) : '';
      if (!confirm(conflictMessage(known !== null, time))) {
        status.textContent = '送るのをやめました。サーバーのデータを使うときは「サーバーから取ってくる」を押してください';
        return;
      }
      // 上書きしてよいと答えたので、412 で返ってきた今の版を付けて送り直す（データがなければ、作る）
      res = await request('PUT', code, body, versionCondition(res.etag));
    }
    if (res.status === 200) {
      saveVersion(code, res.etag);
      const time = formatTime((res.json as { updatedAt?: unknown } | null)?.updatedAt);
      status.textContent = `サーバーに送りました（${time}）`;
    } else if (res.status === 412) {
      status.textContent = '送れませんでした。確かめている間に、サーバーのデータがまた変わりました。もう一度「サーバーに送る」を押してください';
    } else if (res.status === 413) {
      status.textContent = 'データが大きすぎて送れませんでした（128KB まで）';
    } else if (res.status === 503) {
      status.textContent = 'サーバーに保存できる同期コードの数がいっぱいで、新しい同期コードでは送れませんでした';
    } else {
      status.textContent = `送れませんでした（エラー ${res.status}）`;
    }
  } catch {
    status.textContent = NETWORK_ERROR;
  } finally {
    setBusy(false);
  }
}

// 「サーバーから取ってくる」
async function pull(): Promise<void> {
  const code = currentCode();
  if (!code) return;
  setBusy(true);
  status.textContent = '取ってきています…';
  try {
    const res = await request('GET', code);
    if (res.status === 404) {
      saveVersion(code, null);
      status.textContent = 'この同期コードのデータは、サーバーにありません。先にほかの端末から送ってください（180日間送られなかったデータは消えます）';
      return;
    }
    if (res.status !== 200) {
      status.textContent = `取ってこられませんでした（エラー ${res.status}）`;
      return;
    }
    // 返事の中身は { data, updatedAt } の形のはず
    // JSON の読み込み（backup.ts）と同じく、上書きしてよいかを聞く前に data を確かめ、読めないところがあれば一緒に聞く
    const saved = res.json as { data?: unknown; updatedAt?: unknown } | null;
    const result = normalizeState(saved?.data);
    if (!result.ok) {
      status.textContent = result.reason === 'newer'
        ? '取ってきたデータは、このページより新しい版で送られたため読み込めません。ページを読み込み直してから、もう一度お試しください'
        : '取ってきたデータの形が違うため、読み込めませんでした';
      return;
    }
    if (nothingReadable(result.state, result.repairs)) {
      status.textContent = '取ってきたデータには、読めるデータがありませんでした';
      return;
    }
    const time = formatTime(saved?.updatedAt);
    const note = hasRepairs(result.repairs) ? `取ってきたデータのうち、${describeRepairs(result.repairs)}。\n\n` : '';
    if (!confirm(`${note}サーバーのデータ（${time} に保存）で、この端末のデータを上書きしますか？`)) {
      status.textContent = '取ってくるのをやめました';
      return;
    }
    // 確かめたデータを保存し、画面を作り直す。アイコンはこの端末のものを残す
    const before = app.state;
    app.state = withLocalIcons(result.state, app.state);
    // 保存できなかったら（ブラウザの保存できる量がいっぱいなど）、元に戻して知らせる
    // 版だけ覚えてしまうと、この端末の古いデータを、ほかの端末のデータに気づかないまま送れてしまうため
    if (!app.save()) {
      app.state = before;
      status.textContent = '取ってきたデータを、この端末に保存できませんでした（ブラウザに保存できる量がいっぱいかもしれません）';
      return;
    }
    // 取ってきたデータの版を覚える（次に送るとき、そのあとほかの端末から送られていないかをサーバーが確かめる）
    saveVersion(code, res.etag);
    location.reload();
  } catch {
    status.textContent = NETWORK_ERROR;
  } finally {
    setBusy(false);
  }
}

// 「サーバーから消す」: サーバーにあるこの同期コードのデータを消す
// この端末のデータと同期コードは残す（もう一度送れば、また同期できる）
async function remove(): Promise<void> {
  const code = currentCode();
  if (!code) return;
  if (!confirm('サーバーにあるこの同期コードのデータを消しますか？\nこの端末のデータは消えません。ほかの端末からは取ってこられなくなります。')) return;
  setBusy(true);
  status.textContent = '消しています…';
  try {
    const res = await request('DELETE', code);
    // サーバーにデータがなくなったので、版を忘れる（次に送るときは「まだデータがないときだけ作って」になる）
    if (res.status === 200 || res.status === 404) saveVersion(code, null);
    if (res.status === 200) {
      status.textContent = 'サーバーのデータを消しました。この端末のデータは残っています';
    } else if (res.status === 404) {
      status.textContent = 'この同期コードのデータは、サーバーにありません（消してあるか、180日間送られなかったため消えています）';
    } else {
      status.textContent = `消せませんでした（エラー ${res.status}）`;
    }
  } catch {
    status.textContent = NETWORK_ERROR;
  } finally {
    setBusy(false);
  }
}
