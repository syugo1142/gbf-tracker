// アプリ全体の状態（素材と目標）。どのファイルも、この app を読み書きする
import { loadState, saveState } from './storage.ts';

const loaded = loadState();

export const app = {
  state: loaded.state,
  // 保存データを読み込んだときに見つけたこと（壊れていた・一部を直した など。なければ undefined）
  // notice.ts が、画面の上で知らせる
  loadIssue: loaded.issue,
  // 今の状態を localStorage に保存する。保存できなかったら false
  save(): boolean {
    return saveState(app.state);
  },
};

// 昼／夜の切り替えは廃止した。前に保存された設定が残っていたら消しておく
try {
  localStorage.removeItem('gbf-tools-theme');
} catch {
  // localStorage が使えないときは、消すものもないので何もしない
}
