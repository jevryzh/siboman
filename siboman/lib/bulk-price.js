// Accio Work (2026-12-28) v2.2.9.234
// 批量改价目标值计算（纯函数，前端 ProductList.js 与单测共用同一口径）。
//
// 口径：
//   - 售价 numeric：数值模式 → 直接等于输入；比例模式 → 当前价 × (1 + pct/100)
//   - 售价最高价 maxPrice：仅作用于售价，计算后若超过则截到 maxPrice（>0 才生效）
//   - 划线价 numeric：同上，比例模式以当前划线价为基准
//   - 留空（null / undefined / ""）表示不改，返回 null
//   - 结果统一保留 2 位小数

export function computeBulkTargets(row, opts = {}) {
  const out = { price: null, old_price: null };
  const cur = Number(row?.price || 0);
  const curOld = Number(row?.old_price || 0);
  const blank = (v) => v === null || v === undefined || v === "";

  if (!blank(opts.newPrice)) {
    const v = Number(opts.newPrice);
    if (Number.isFinite(v)) {
      let p = opts.priceMode === "percent" ? cur * (1 + v / 100) : v;
      if (!blank(opts.maxPrice) && Number(opts.maxPrice) > 0) {
        p = Math.min(p, Number(opts.maxPrice));
      }
      out.price = Math.round(p * 100) / 100;
    }
  }
  if (!blank(opts.newOldPrice)) {
    const v = Number(opts.newOldPrice);
    if (Number.isFinite(v)) {
      const o = opts.oldPriceMode === "percent" ? curOld * (1 + v / 100) : v;
      out.old_price = Math.round(o * 100) / 100;
    }
  }
  return out;
}
