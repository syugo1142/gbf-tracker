// 目標と素材の計算（必要数の合計・不足数・完了したときの消費と取り消し・素材をまとめる）
// 画面の部品（DOM）を使わないので、node:test でそのまま確かめられる（test/calc.test.ts）
import type { Material, Requirement, Target } from './storage.ts';

// 同じ素材が複数行にあれば、1行にまとめて個数を足す（最初に出てきた順）
export function mergeReqs(reqs: Requirement[]): Requirement[] {
  const totals = new Map<string, number>();
  for (const r of reqs) {
    totals.set(r.materialId, (totals.get(r.materialId) || 0) + r.qty);
  }
  return [...totals].map(([materialId, qty]) => ({ materialId, qty }));
}

// 未完了の目標から、素材ごとの必要数を合計する（素材 ID → 必要数）
// 同じ素材を使う目標がいくつかあれば、その分を足す（「全素材の合計」の必要数）
export function requiredTotals(targets: Target[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const t of targets) {
    if (t.done) continue;
    for (const r of t.reqs) {
      totals.set(r.materialId, (totals.get(r.materialId) || 0) + r.qty);
    }
  }
  return totals;
}

// 必要数に対して、いくつ足りないか（足りていれば 0）
export function shortOf(need: number, owned: number): number {
  return Math.max(0, need - owned);
}

// 目標を完了にするときに、使う素材を所持数から差し引く。所持数が足りない素材は 0 で止める
// 削除済みの素材（materials にない素材）は飛ばす
export function consumeMaterials(materials: Material[], t: Target): void {
  for (const r of t.reqs) {
    const m = materials.find((x) => x.id === r.materialId);
    if (m) m.owned = Math.max(0, m.owned - r.qty);
  }
}

// 完了を取り消すときに、差し引いた素材を所持数に戻す
export function returnMaterials(materials: Material[], t: Target): void {
  for (const r of t.reqs) {
    const m = materials.find((x) => x.id === r.materialId);
    if (m) m.owned += r.qty;
  }
}

// 同じ素材 from の値を、to に足し込む（素材を1つにまとめるとき）
// 所持数は足す。1周平均と画像は、to になければ from のものを使う
export function mergeMaterialValues(to: Material, from: Material): void {
  to.owned += from.owned;
  to.perRun = to.perRun || from.perRun;
  if (!to.icon && from.icon) to.icon = from.icon;
}
