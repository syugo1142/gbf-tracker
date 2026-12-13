// 画面の上に出す知らせ: 保存できなかったときの警告と、保存データを読み込んだときに見つけたこと
import { el, byId } from './util.ts';
import { describeRepairs } from './storage.ts';
import type { LoadIssue } from './storage.ts';
import { app } from './app.ts';
import { exportJson, exportOriginal } from './backup.ts';

// 保存できなかったときの警告は、画面の上に固定したヘッダーの中に置く（下のほうで入力していても見えるように）
const saveWarning = byId('save-warning', HTMLDivElement);
const loadNotice = byId('load-notice', HTMLDivElement);

export function initNotices(): void {
  byId('save-warning-export', HTMLButtonElement).addEventListener('click', exportJson);
  if (app.loadIssue) showLoadIssue(app.loadIssue);
}

// 保存できたかどうかを受け取り、できなければ警告を出し、できたら消す
// 入力のたびに alert を出すと、何度も止められて操作できなくなるので、決まった場所に出したままにする
export function reportSave(ok: boolean): void {
  saveWarning.hidden = ok;
}

// 保存データを読み込んだときに見つけたことを、閉じるまで出しておく（直したデータは保存し直すので、次からは出ない）
function showLoadIssue(issue: LoadIssue): void {
  loadNotice.classList.toggle('warning', issue.kind !== 'repaired');
  loadNotice.replaceChildren(
    el('p', { text: `${issueText(issue)}${backupText(issue.backedUp)}` }),
    el('div', { class: 'row-buttons' }, [
      el('button', { type: 'button', text: '元のデータを書き出す', onclick: () => exportOriginal(issue.raw) }),
      el('button', { type: 'button', text: '閉じる', onclick: () => { loadNotice.hidden = true; } }),
    ]),
  );
  loadNotice.hidden = false;
}

// 見つけたことの文。repaired を先に調べる（そうすると TypeScript も、そのあと issue.repairs があると分かる）
function issueText(issue: LoadIssue): string {
  if (issue.kind === 'repaired') return `このブラウザのデータのうち、${describeRepairs(issue.repairs)}。`;
  if (issue.kind === 'newer') {
    return 'このブラウザのデータは、このページより新しい版で保存されたため読めません。ページを読み込み直してください（新しい版に切り替わるまで、10分ほどかかることがあります）。';
  }
  return 'このブラウザのデータが壊れていて読めなかったため、空の状態で始めました。';
}

// 元のデータの控えを残せたかどうかの文
function backupText(backedUp: boolean): string {
  if (backedUp) return '元のデータは、このブラウザの中に控えとして残しています（「元のデータを書き出す」でファイルにできます）。';
  return '元のデータを控えとして残せませんでした（保存できる量がいっぱいかもしれません）。このまま何かを変えると元のデータは消えるので、先に「元のデータを書き出す」でファイルにしてください。';
}
