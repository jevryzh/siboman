// Accio Work (2026-11-15 / v2.2.9.233 2026-12-17)
// 「导出毛线订单区间统计」—— 按用户指定的起止订单号区间（含首尾），
// 聚合毛线色号数量，生成双 Sheet 的 Excel。
//
// Sheet1「毛线色号统计」：
//   - 顶部 3 行标题（标题 / 区间+计数摘要 / 导出日期）
//   - 按 YARN_KINDS 顺序逐个渲染每种毛线的子表：
//       色号 | 总个数(=数量×kind.perQty) | 数量(个) | SKU
//       数量合计（<label>） —— 粉底
//       金额（<label>） = 数量合计 × kind.unitPrice
//     子表之间空一行
//   - 总金额合计 = 所有子表金额之和 —— 黄底
//
// Sheet2「毛线订单明细」：
//   - 订单号 | 已接收时间(精确到分) | 毛线明细(#NNxM, #WNNxM, #数字字母xM)
//   - 按接收时间降序；同时间 posting_number 升序；只列含毛线订单
//
// 入参：
//   orders: [{ posting_number, in_process_at, status, products: [{ offer_id, name, quantity }, ...] }]
//           外部保证：区间内已包含首尾两单，status=cancelled 的已剔除（但计数时要知道取消数）
//   meta:   { startPosting, endPosting, cancelledCount }
// 返回：
//   { buf: Buffer, summary: { validCount, cancelledCount, yarnOrderCount,
//                             byKind: { <code>: { qty, totalCount, amount } },
//                             moharQty, moharTotal, alpacaQty, alpacaTotal,
//                             moharAmount, alpacaAmount, totalAmount } }
//   （byKind 是推荐入口；mohar*/alpaca* 字段为向后兼容保留。）

// fflate 延迟到 buildYarnRangeXlsx 内按需 import，避免本地无依赖时阻塞纯函数单元测试

// v2.2.9.232：毛线名识别 + SKU 黑名单统一下沉到 yarn-kinds.js，
// 本文件复用 isYarnProduct，保证拆单 / 拣货 / 区间统计规则一致。
// v2.2.9.233：色号识别、种类换算、金额系数全部走 yarn-kinds.js 的 YARN_KINDS，
// 新增亮片毛线等种类只需改配置，不需要改这里的渲染/聚合代码。
import {
  isYarnProduct as _isYarnProduct,
  extractColor as _extractColor,
  classifyColor as _classifyColor,
  colorKind as _colorKind,
  YARN_KINDS,
  getYarnKindByCode,
} from "./yarn-kinds.js";

// ---------- 常量（v2.2.9.233：改为从 YARN_KINDS 读取，保留旧 export 名称向后兼容） ----------
export const MOHAR_PER_QTY = getYarnKindByCode("mohar")?.perQty ?? 4;
export const ALPACA_PER_QTY = getYarnKindByCode("alpaca")?.perQty ?? 2;
export const MOHAR_UNIT_PRICE = getYarnKindByCode("mohar")?.unitPrice ?? 3.3;
export const ALPACA_UNIT_PRICE = getYarnKindByCode("alpaca")?.unitPrice ?? 4.5;

// ---------- 色号解析（v2.2.9.233：转发到 yarn-kinds.js 统一实现） ----------
// offer_id 示例：
//   jz-260624fwg3-4736604207-01       → "01"      (mohar)
//   ALPACA-YARN-W023-2PCS             → "W023"    (alpaca，末段 "2PCS" 不是色号 → 回退)
//   MOHAIR-SEQUIN-YARN-2PCS-16CAMEL   → "16CAMEL" (sequin，v2.2.9.233 新增)
// 规则：按 "-" 分段，从右往左找第一个能被某个 YARN_KINDS[].colorRe 识别的段。
// v2.2.9.235：name 传入时，商品名结尾 "#数字" 优先（Three Latte 的 offer_id 末段是 SKU 数字）。
export function extractColor(offerId, name) {
  return _extractColor(offerId, name);
}

export function colorKind(color) {
  return _colorKind(color);
}

// 是否毛线商品（v2.2.9.232 起转发到 yarn-kinds.js 统一实现：
// 带词边界的 YARN_NAME_RE + SKU 黑名单 NON_YARN_OFFER_PREFIXES）
export function isYarnProduct(p) {
  return _isYarnProduct(p);
}

// ---------- 聚合 ----------
// 聚合阶段用 classifyColor 判别 kind（而非旧的 colorKind 字符串）：
// 这样 yarn-kinds.js 增加新种类（sequin 等）本文件自动跟随，不留 "unknown" 漏单。
export function aggregateYarnRange(orders) {
  const skuAgg = new Map();        // sku -> { color, kind, qty, name }
  const orderDetails = [];

  for (const order of orders || []) {
    const pn = String(order.posting_number || "").trim();
    if (!pn) continue;
    const products = Array.isArray(order.products) ? order.products : [];
    const perColor = new Map();    // color -> qty（本单内按色号合并）

    for (const p of products) {
      if (!isYarnProduct(p)) continue;
      const offerId = String(p.offer_id || "").trim();
      if (!offerId) continue;
      const color = _extractColor(offerId, p.name);
      if (!color) continue;
      const { kind: kindCfg } = _classifyColor(color);
      if (!kindCfg) continue;
      const kind = kindCfg.code;
      const qty = Number(p.quantity) || 1;

      // 全局 SKU 聚合
      const agg = skuAgg.get(offerId) || { color, kind, qty: 0, name: String(p.name || "") };
      agg.qty += qty;
      if (!agg.name && p.name) agg.name = String(p.name);
      skuAgg.set(offerId, agg);

      // 本单色号聚合（用于 Sheet2 明细）
      perColor.set(color, (perColor.get(color) || 0) + qty);
    }

    if (perColor.size > 0) {
      // 色号在订单明细里的顺序：按出现时的色号字典序（统一预览友好）
      const detailText = [...perColor.entries()]
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]), "en"))
        .map(([c, q]) => `#${c}x${q}`)
        .join(", ");
      orderDetails.push({
        posting_number: pn,
        in_process_at: order.in_process_at || null,
        detailText,
      });
    }
  }

  // Sheet2 排序：接收时间降序 → posting_number 升序
  orderDetails.sort((a, b) => {
    const ta = a.in_process_at ? new Date(a.in_process_at).getTime() : 0;
    const tb = b.in_process_at ? new Date(b.in_process_at).getTime() : 0;
    if (ta !== tb) return tb - ta;
    return String(a.posting_number).localeCompare(String(b.posting_number), "en");
  });

  return { skuAgg, orderDetails };
}

// v2.2.9.233 推荐入口：从 skuAgg 按 YARN_KINDS 顺序分桶，返回 Map<code, rows[]>。
// rows 元素：{ sku, color, qty, totalCount }
// 每桶内按"色号升序"排序；具体排序策略按 kind 决定：
//   - mohar：色号纯数字，按数值升序
//   - alpaca / sequin 或其他字母色号：按字符串升序
export function buildSkuRowsByKind(skuAgg) {
  const byKind = new Map();
  for (const k of YARN_KINDS) byKind.set(k.code, []);

  for (const [sku, agg] of skuAgg.entries()) {
    const cfg = getYarnKindByCode(agg.kind);
    if (!cfg) continue;
    byKind.get(cfg.code).push({
      sku,
      color: agg.color,
      qty: agg.qty,
      totalCount: agg.qty * cfg.perQty,
    });
  }

  // 每 kind 独立排序
  for (const [code, rows] of byKind.entries()) {
    const sampleColor = rows[0]?.color || "";
    const isNumeric = /^\d+$/.test(sampleColor);
    if (isNumeric) {
      rows.sort((a, b) => Number(a.color) - Number(b.color) || a.sku.localeCompare(b.sku, "en"));
    } else {
      rows.sort((a, b) => String(a.color).localeCompare(String(b.color), "en") || a.sku.localeCompare(b.sku, "en"));
    }
  }
  return byKind;
}

// v2.2.9.233 向后兼容：旧签名返回 { mohar, alpaca }，供外部调用方和旧测试复用。
// 新代码请改用 buildSkuRowsByKind 以自动拿到所有 YARN_KINDS（含 sequin 等新增种类）。
export function buildSkuRows(skuAgg) {
  const byKind = buildSkuRowsByKind(skuAgg);
  return {
    mohar: byKind.get("mohar") || [],
    alpaca: byKind.get("alpaca") || [],
  };
}

// ---------- 时间格式化：北京时间，精确到分 ----------
// 不依赖运行时 TZ：直接对 UTC 时间戳 +8h，再用 UTC getter 取各分量
export function formatBeijingMinute(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const bj = new Date(d.getTime() + 8 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} `
    + `${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`;
}

export function formatBeijingDate(iso) {
  if (!iso) return "";
  const s = formatBeijingMinute(iso);
  return s ? s.slice(0, 10) : "";
}

// ---------- XLSX 构建 ----------
// 简化版样式系统：
//   s=0 默认 / s=1 粗体居中 / s=2 表头（蓝底白字） / s=3 居中边框
//   s=4 粉底（数量合计行） / s=5 绿底（金额羊驼毛） / s=6 黄底（总金额合计）
//   s=7 居左边框
const XLSX_STYLES_XML = {
  numFmts: `<numFmts count="1"><numFmt numFmtId="164" formatCode="0.00"/></numFmts>`,
  fonts: `<fonts count="3">`
    + `<font><sz val="11"/><name val="Arial"/></font>`
    + `<font><b/><sz val="11"/><name val="Arial"/></font>`
    + `<font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>`
    + `</fonts>`,
  fills: `<fills count="7">`
    + `<fill><patternFill patternType="none"/></fill>`
    + `<fill><patternFill patternType="gray125"/></fill>`
    // s=2 蓝底（表头）
    + `<fill><patternFill patternType="solid"><fgColor rgb="FF4472C4"/><bgColor indexed="64"/></patternFill></fill>`
    // s=4 粉底（数量合计行）—— 对齐用户截图粉色
    + `<fill><patternFill patternType="solid"><fgColor rgb="FFF8CBAD"/><bgColor indexed="64"/></patternFill></fill>`
    // s=5 绿底（金额羊驼毛）
    + `<fill><patternFill patternType="solid"><fgColor rgb="FFC6E0B4"/><bgColor indexed="64"/></patternFill></fill>`
    // s=6 黄底（总金额合计）
    + `<fill><patternFill patternType="solid"><fgColor rgb="FFFFE699"/><bgColor indexed="64"/></patternFill></fill>`
    // s=3 粉底（金额马海毛行）
    + `<fill><patternFill patternType="solid"><fgColor rgb="FFF4B084"/><bgColor indexed="64"/></patternFill></fill>`
    + `</fills>`,
  borders: `<borders count="2">`
    + `<border><left/><right/><top/><bottom/><diagonal/></border>`
    + `<border>`
    +   `<left style="thin"><color rgb="FF9CA3AF"/></left>`
    +   `<right style="thin"><color rgb="FF9CA3AF"/></right>`
    +   `<top style="thin"><color rgb="FF9CA3AF"/></top>`
    +   `<bottom style="thin"><color rgb="FF9CA3AF"/></bottom>`
    +   `<diagonal/>`
    + `</border>`
    + `</borders>`,
  // cellXfs：各样式 index = 数组下标
  cellXfs: `<cellXfs count="9">`
    // 0 default
    + `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`
    // 1 粗体居中（标题）
    + `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>`
    // 2 表头（蓝底白字 + 边框 + 居中）
    + `<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>`
    // 3 居中边框（数据单元格）
    + `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>`
    // 4 粉底 + 粗体 + 边框 + 居中（数量合计）
    + `<xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>`
    // 5 绿底 + 粗体 + 边框 + 居中（金额-羊驼毛）
    + `<xf numFmtId="164" fontId="1" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>`
    // 6 黄底 + 粗体 + 边框 + 居中（总金额合计）
    + `<xf numFmtId="164" fontId="1" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>`
    // 7 居左边框（SKU / 明细文本）
    + `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>`
    // 8 橙底 + 粗体 + 边框 + 居中（金额-马海毛，用橙色和羊驼毛的绿色做区分）
    + `<xf numFmtId="164" fontId="1" fillId="6" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>`
    + `</cellXfs>`,
};

function esc(v) {
  return String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}
function colName(i) {
  let n = i + 1; let out = "";
  while (n > 0) { const m = (n - 1) % 26; out = String.fromCharCode(65 + m) + out; n = Math.floor((n - 1) / 26); }
  return out;
}

// 把一个二维行数组编译成 <row> 字符串
// rows 元素：{ cells: Array<{ v, s }>, height? }
// merges: Array<{ r1, c1, r2, c2 }>（1-based 行、0-based 列）
function compileSheet(rows, opts = {}) {
  const sheetRows = rows.map((row, ri) => {
    const cells = (row.cells || []).map((cell, ci) => {
      const ref = `${colName(ci)}${ri + 1}`;
      const sAttr = cell.s ? ` s="${cell.s}"` : "";
      if (cell.v == null || cell.v === "") return `<c r="${ref}"${sAttr}/>`;
      if (typeof cell.v === "number" && Number.isFinite(cell.v)) {
        return `<c r="${ref}"${sAttr}><v>${cell.v}</v></c>`;
      }
      return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${esc(cell.v)}</t></is></c>`;
    }).join("");
    const h = row.height;
    return `<row r="${ri + 1}"${h ? ` ht="${h}" customHeight="1"` : ""}>${cells}</row>`;
  }).join("");

  const cols = (opts.colWidths || []).map((w, i) =>
    `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
  const mergeXml = (opts.merges || []).length
    ? `<mergeCells count="${opts.merges.length}">`
      + opts.merges.map((m) => `<mergeCell ref="${colName(m.c1)}${m.r1}:${colName(m.c2)}${m.r2}"/>`).join("")
      + `</mergeCells>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + (cols ? `<cols>${cols}</cols>` : "")
    + `<sheetData>${sheetRows}</sheetData>`
    + mergeXml
    + `</worksheet>`;
}

export async function buildYarnRangeXlsx({ orders, meta }) {
  const { zipSync, strToU8 } = await import("fflate");
  const { skuAgg, orderDetails } = aggregateYarnRange(orders);
  const rowsByKind = buildSkuRowsByKind(skuAgg);

  // ---- 按 kind 汇总数字 ----
  // byKind[code] = { qty, totalCount, amount, label, rows }
  const byKind = {};
  let totalAmount = 0;
  for (const cfg of YARN_KINDS) {
    const rows = rowsByKind.get(cfg.code) || [];
    const qty = rows.reduce((s, r) => s + r.qty, 0);
    const totalCount = rows.reduce((s, r) => s + r.totalCount, 0);
    const amount = Math.round(totalCount * cfg.unitPrice * 100) / 100;
    byKind[cfg.code] = { qty, totalCount, amount, label: cfg.label, rows };
    totalAmount += amount;
  }
  totalAmount = Math.round(totalAmount * 100) / 100;
  const yarnOrderCount = orderDetails.length;

  // 向后兼容字段：外部如果直接读了 moharQty / alpacaAmount 等，不要炸
  const _m = byKind.mohar || { qty: 0, totalCount: 0, amount: 0 };
  const _a = byKind.alpaca || { qty: 0, totalCount: 0, amount: 0 };
  const summary = {
    validCount: meta.validCount || 0,
    cancelledCount: meta.cancelledCount || 0,
    yarnOrderCount,
    byKind: Object.fromEntries(
      Object.entries(byKind).map(([code, b]) => [code, { qty: b.qty, totalCount: b.totalCount, amount: b.amount }])
    ),
    // 旧字段保留
    moharQty: _m.qty, moharTotal: _m.totalCount, moharAmount: _m.amount,
    alpacaQty: _a.qty, alpacaTotal: _a.totalCount, alpacaAmount: _a.amount,
    totalAmount,
  };

  // =========================================================
  // Sheet1「毛线色号统计」
  // =========================================================
  const sheet1Rows = [];
  const merges1 = [];

  // Row 1: 标题
  sheet1Rows.push({
    cells: [
      { v: "毛线订单区间统计（已剔除取消订单）", s: 1 },
      { v: "", s: 1 }, { v: "", s: 1 }, { v: "", s: 1 }, { v: "", s: 1 },
    ],
    height: 22,
  });
  merges1.push({ r1: 1, c1: 0, r2: 1, c2: 4 });

  // Row 2: 区间 + 统计
  const rangeText = `${meta.startPosting} ~ ${meta.endPosting} | 共${summary.validCount}个有效订单（取消${summary.cancelledCount}个）| 毛线${summary.yarnOrderCount}单`;
  sheet1Rows.push({
    cells: [{ v: rangeText, s: 1 }, { v: "", s: 1 }, { v: "", s: 1 }, { v: "", s: 1 }, { v: "", s: 1 }],
    height: 20,
  });
  merges1.push({ r1: 2, c1: 0, r2: 2, c2: 4 });

  // Row 3: 导出日期
  const exportDate = (() => {
    const bj = new Date(Date.now() + 8 * 3600 * 1000);
    return `${bj.getUTCFullYear()}/${String(bj.getUTCMonth() + 1).padStart(2, "0")}/${String(bj.getUTCDate()).padStart(2, "0")}`;
  })();
  sheet1Rows.push({
    cells: [{ v: exportDate, s: 1 }, { v: "", s: 1 }, { v: "", s: 1 }, { v: "", s: 1 }, { v: "", s: 1 }],
    height: 18,
  });
  merges1.push({ r1: 3, c1: 0, r2: 3, c2: 4 });

  // Row 4: 空
  sheet1Rows.push({ cells: [] });

  // ---- 按 YARN_KINDS 顺序逐个渲染每种毛线的子表 ----
  // 样式沿用历史：
  //   - 表头 s=2，数据行 s=3（居中）+ s=7（SKU 居左）
  //   - 数量合计行 s=4（粉底）
  //   - 金额行：历史上马海毛用 s=8（橙底）、羊驼毛用 s=5（绿底）；
  //     新增种类统一使用 s=5（绿底）以沿用用户熟悉的"金额行"视觉。
  // v2.2.9.233：空桶也跳过，不渲染空表，避免视觉噪声。
  const amountStyleByKind = { mohar: 8, alpaca: 5 };
  let isFirstKind = true;
  for (const cfg of YARN_KINDS) {
    const bucket = byKind[cfg.code];
    if (!bucket || bucket.rows.length === 0) continue;   // 当前区间没这种毛线 → 跳过

    if (!isFirstKind) {
      // 子表之间空一行
      sheet1Rows.push({ cells: [{ v: "" }, { v: "" }, { v: "" }, { v: "" }] });
    }
    isFirstKind = false;

    // 表头
    sheet1Rows.push({
      cells: [
        { v: "色号", s: 2 },
        { v: "总个数", s: 2 },
        { v: "数量(个)", s: 2 },
        { v: "SKU", s: 2 },
      ],
      height: 22,
    });

    // 数据行
    for (const r of bucket.rows) {
      sheet1Rows.push({
        cells: [
          { v: `#${r.color}`, s: 3 },
          { v: r.totalCount, s: 3 },
          { v: r.qty, s: 3 },
          { v: r.sku, s: 7 },
        ],
      });
    }

    // 数量合计
    sheet1Rows.push({
      cells: [
        { v: `数量合计（${cfg.label}）`, s: 4 },
        { v: bucket.totalCount, s: 4 },
        { v: bucket.qty, s: 4 },
        { v: "", s: 4 },
      ],
    });

    // 金额 —— A 列留标签、B:C 合并为金额
    const amtRow = sheet1Rows.length + 1;
    const amtStyle = amountStyleByKind[cfg.code] || 5;
    sheet1Rows.push({
      cells: [
        { v: `金额（${cfg.label}）`, s: amtStyle },
        { v: bucket.amount, s: amtStyle },
        { v: "", s: amtStyle },
        { v: "", s: amtStyle },
      ],
    });
    merges1.push({ r1: amtRow, c1: 1, r2: amtRow, c2: 2 });
  }

  // 总金额合计 —— A 列留标签、B:C 合并为金额
  const totalAmtRow = sheet1Rows.length + 1;
  sheet1Rows.push({
    cells: [
      { v: "总金额合计", s: 6 },
      { v: totalAmount, s: 6 },
      { v: "", s: 6 },
      { v: "", s: 6 },
    ],
  });
  merges1.push({ r1: totalAmtRow, c1: 1, r2: totalAmtRow, c2: 2 });

  const sheet1Xml = compileSheet(sheet1Rows, {
    colWidths: [22, 12, 12, 34],
    merges: merges1,
  });

  // =========================================================
  // Sheet2「毛线订单明细」
  // =========================================================
  const sheet2Rows = [];
  sheet2Rows.push({
    cells: [
      { v: "订单号", s: 2 },
      { v: "已接收时间", s: 2 },
      { v: "毛线明细", s: 2 },
    ],
    height: 22,
  });
  for (const d of orderDetails) {
    sheet2Rows.push({
      cells: [
        { v: d.posting_number, s: 7 },
        { v: formatBeijingMinute(d.in_process_at), s: 3 },
        { v: d.detailText, s: 7 },
      ],
    });
  }
  const sheet2Xml = compileSheet(sheet2Rows, {
    colWidths: [22, 20, 32],
  });

  // =========================================================
  // 打包
  // =========================================================
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + XLSX_STYLES_XML.numFmts
    + XLSX_STYLES_XML.fonts
    + XLSX_STYLES_XML.fills
    + XLSX_STYLES_XML.borders
    + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
    + XLSX_STYLES_XML.cellXfs
    + `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>`
    + `</styleSheet>`;

  const files = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
      + `<Default Extension="xml" ContentType="application/xml"/>`
      + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
      + `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      + `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      + `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
      + `</Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>`
      + `</Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
      + `<sheets>`
      + `<sheet name="毛线色号统计" sheetId="1" r:id="rId1"/>`
      + `<sheet name="毛线订单明细" sheetId="2" r:id="rId2"/>`
      + `</sheets>`
      + `</workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>`
      + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>`
      + `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
      + `</Relationships>`,
    "xl/styles.xml": stylesXml,
    "xl/worksheets/sheet1.xml": sheet1Xml,
    "xl/worksheets/sheet2.xml": sheet2Xml,
  };
  const zipped = zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
  return { buf: Buffer.from(zipped), summary };
}
