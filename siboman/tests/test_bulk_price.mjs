// Accio Work (2026-12-28) v2.2.9.234 批量改价目标值计算单测
import assert from "node:assert/strict";
import { computeBulkTargets } from "../lib/bulk-price.js";

// 数值模式
{
  const r = computeBulkTargets({ price: 100, old_price: 150 }, { newPrice: 88, priceMode: "value" });
  assert.equal(r.price, 88);
  assert.equal(r.old_price, null, "划线价留空不改");
}
// 比例模式：-10% 降价
{
  const r = computeBulkTargets({ price: 200 }, { newPrice: -10, priceMode: "percent" });
  assert.equal(r.price, 180);
}
// 比例模式：划线价 +10%，以当前划线价为基准
{
  const r = computeBulkTargets({ price: 100, old_price: 250 }, { newOldPrice: 10, oldPriceMode: "percent" });
  assert.equal(r.old_price, 275);
  assert.equal(r.price, null);
}
// 最高价截断：数值 300 > 最高 250 → 250
{
  const r = computeBulkTargets({ price: 100 }, { newPrice: 300, priceMode: "value", maxPrice: 250 });
  assert.equal(r.price, 250);
}
// 最高价截断：比例 +50% 得 150 ≤ 最高 250 → 不截断
{
  const r = computeBulkTargets({ price: 100 }, { newPrice: 50, priceMode: "percent", maxPrice: 250 });
  assert.equal(r.price, 150);
}
// 最高价只作用于售价，不作用于划线价
{
  const r = computeBulkTargets({ price: 100, old_price: 400 }, { newPrice: 100, newOldPrice: 500, maxPrice: 250, priceMode: "value", oldPriceMode: "value" });
  assert.equal(r.price, 100);
  assert.equal(r.old_price, 500, "划线价不受售价最高价限制");
}
// 最高价留空/0 = 不限
{
  const r = computeBulkTargets({ price: 100 }, { newPrice: 300, priceMode: "value", maxPrice: null });
  assert.equal(r.price, 300);
  const r2 = computeBulkTargets({ price: 100 }, { newPrice: 300, priceMode: "value", maxPrice: 0 });
  assert.equal(r2.price, 300);
}
// 两位小数舍入：100 × (1 + 33.333/100) = 133.333 → 133.33
{
  const r = computeBulkTargets({ price: 100 }, { newPrice: 33.333, priceMode: "percent" });
  assert.equal(r.price, 133.33);
}
// 全部留空 → 都 null
{
  const r = computeBulkTargets({ price: 100, old_price: 120 }, { newPrice: null, newOldPrice: "" });
  assert.equal(r.price, null);
  assert.equal(r.old_price, null);
}
console.log("bulk-price tests OK");
