// バックアップ: データを JSON ファイルに書き出す・読み込む、全データを削除する
import { el, byId } from './util.ts';
import { defaultState, describeRepairs, hasRepairs, normalizeState, nothingReadable, removeBackup } from './storage.ts';
import { app } from './app.ts';

// ファイル選択欄は見た目を整えにくいので隠し、キーボードでも押せる普通のボタンから開く
const importFile = byId('import-file', HTMLInputElement);

export function initBackup(): void {
  byId('export-btn', HTMLButtonElement).addEventListener('click', exportJson);
  byId('import-btn', HTMLButtonElement).addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', importJson);
  byId('reset-btn', HTMLButtonElement).addEventListener('click', resetAll);
}

// 今のデータを JSON ファイルにして、ダウンロードさせる（保存できなかったときの警告のボタンからも呼ぶ）
export function exportJson(): void {
  download(JSON.stringify(app.state, null, 2), `gbf-tracker-${today()}.json`);
}

// 読めなかった元のデータ（loadState が控えに残した文字列）を、そのままファイルにしてダウンロードさせる
export function exportOriginal(raw: string): void {
  download(raw, `gbf-tracker-original-${today()}.json`);
}

// 文字列をファイルにして、ダウンロードさせる
function download(text: string, filename: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: filename });
  a.click();
  URL.revokeObjectURL(a.href);
}

// 今日の日付を 2026-11-06 の形にする
// toISOString() は UTC（日本時間より9時間遅い）の日付になり、朝0時〜9時に書き出すと前の日になるので、この端末の時刻で作る
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 選ばれた JSON ファイルを読み込んで、今のデータを上書きする
async function importJson(): Promise<void> {
  const file = importFile.files?.[0];
  // 同じファイルをもう一度選んでも change が起きるように、選んだ状態を空にしておく
  importFile.value = '';
  if (!file) return;
  // JSON の中身はどんな形か分からないので unknown にし、normalizeState で確かめる
  let data: unknown;
  try {
    data = JSON.parse(await file.text());
  } catch {
    alert('JSONの読み込みに失敗しました（JSON の形になっていません）');
    return;
  }
  // 上書きしてよいかを聞く前に確かめ、読めないところがあれば、そのことも一緒に聞く
  const result = normalizeState(data);
  if (!result.ok) {
    alert(result.reason === 'newer'
      ? 'このファイルは、このページより新しい版で書き出されたため読み込めません。ページを読み込み直してから、もう一度お試しください'
      : 'このファイルは、グラブル素材管理のデータではないため読み込めません');
    return;
  }
  if (nothingReadable(result.state, result.repairs)) {
    alert('このファイルには、読めるデータがありませんでした');
    return;
  }
  const note = hasRepairs(result.repairs) ? `読み込んだデータのうち、${describeRepairs(result.repairs)}。\n\n` : '';
  if (!confirm(`${note}現在のデータを読み込んだデータで上書きしますか？`)) return;
  const before = app.state;
  app.state = result.state;
  // 保存できなかったら、元に戻して知らせる（読み込み直すと、読み込んだデータが消えてしまうため）
  if (!app.save()) {
    app.state = before;
    alert('読み込んだデータを保存できませんでした（ブラウザに保存できる量がいっぱいかもしれません）。今のデータはそのままです');
    return;
  }
  location.reload();
}

function resetAll(): void {
  if (!confirm('すべてのデータを削除します。よろしいですか？')) return;
  const before = app.state;
  app.state = defaultState();
  // 保存できなかったら、元に戻して知らせる（読み込み直すと、消えていないデータがまた出てきて紛らわしいため）
  if (!app.save()) {
    app.state = before;
    alert('データを削除できませんでした（ブラウザに保存できないようです）');
    return;
  }
  // 読めなかったときに残した、元のデータの控えも消す
  removeBackup();
  location.reload();
}
