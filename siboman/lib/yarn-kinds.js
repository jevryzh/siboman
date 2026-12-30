// Accio Work (2026-12-17) v2.2.9.233
// 毛线种类配置中心 —— 拣货单、标签、区间统计、拆单都从这里读取规则，
// 保证多处的色号识别/分类/换算 100% 一致。
//
// 未来新增毛线种类（比如人造丝 #R+N、麻线 #M+N）：
//   只需在 YARN_KINDS 数组里追加一条，所有导出接口自动识别。
//   颜色正则应和其他种类互斥；同一色号只能匹配一种 kind。
//
// 导出的核心能力：
//   - YARN_KINDS                 : 配置数组
//   - getYarnKindByCode          : 按 code 取配置
//   - extractColor               : 从 offer_id 抽色号（和 yarn-range-export.js 同款）
//   - classifyColor              : 色号 → { kind, color }（kind=null 表示 unknown）
//   - isYarnName                 : 商品名是否含毛线关键词（俄文 пряж；带词边界避免 напряжения 等误伤）
//   - isNonYarnOfferId           : SKU 前缀黑名单（例如 GYS-* 眼罩系列）
//   - isYarnProduct              : 推荐入口；既看商品名又看 SKU 黑名单
//
// v2.2.9.232 变更：
//   1) YARN_NAME_RE 加前词边界，避免 напряжения / напряжённый 等含 "пряж" 子串的无关俄文词被误判。
//   2) 新增 SKU 前缀黑名单 NON_YARN_OFFER_PREFIXES（当前仅 GYS-，用于眼罩等非毛线商品）。
//   3) 新增 isYarnProduct(p)，作为所有调用方（区间统计 / 拆单 / 拣货）推荐使用的毛线判定入口。
//
// v2.2.9.233 变更：
//   1) YARN_KINDS 新增 sequin（亮片毛线）：
//      - 色号格式：数字 + 2 位及以上英文字母，如 16CAMEL / 07BLACK（对应 offer_id 末段）
//      - 1 件 = 2 根，每根价 6.3（用户口径："数量（个）=1 的单价 6.3，2PCS = 6.3×2 = 12.60"）
//      - 色号正则 /^\d+(?!PCS?$)[A-Z]{2,}$/ 要求至少 2 位字母并排除 "NPCS" 包装末段，
//        和 mohar /^\d+$/、alpaca /^W\d+$/ 严格互斥，不会误吃羊驼毛末段 "2PCS"。

// 毛线商品名识别（俄文：пряжа = 毛线）
// 前词边界 (?<![А-Яа-яЁё])：保证 "пряж" 前面不是俄文字母，
// 从而排除 напряжения / напряжённый / упряжка 这类正好含 "пряж" 子串的无关词。
// 保留 /i 以兼容 ПРЯЖА / Пряжа 等大小写变体。
export const YARN_NAME_RE = /(?<![А-Яа-яЁё])пряж/i;

// SKU 前缀黑名单：这些 offer_id 前缀对应的商品一定不是毛线，
// 即便商品名里恰好含 "пряж"（供应商蹭关键词、同音词等），也必须排除。
// 维护规则：发现新的"名字含 пряж 但不是毛线"的系列时，在这里追加前缀。
export const NON_YARN_OFFER_PREFIXES = [
  /^GYS-/i,   // 眼罩、放松用品（如 GYS-nznb1s-*）
];

/**
 * 判断一个 offer_id 是否命中"非毛线 SKU 前缀黑名单"。
 * 命中即可直接判定非毛线，无需再看商品名。
 */
export function isNonYarnOfferId(offerId) {
  const s = String(offerId || "");
  if (!s) return false;
  for (const re of NON_YARN_OFFER_PREFIXES) {
    if (re.test(s)) return true;
  }
  return false;
}

// -------- 种类配置 --------
export const YARN_KINDS = [
  {
    code: "mohar",
    label: "马海毛",
    // 色号识别：纯数字（01、02、18、32 等）
    colorRe: /^(\d+)$/,
    // 展示时保留原值（不足 2 位 Excel 可能把 "01" 变成 1，所以统一字符串）
    colorFmt: (c) => String(c),
    // 1 绞 = 4 根
    perQty: 4,
    unitPrice: 3.3,
  },
  {
    code: "alpaca",
    label: "羊驼毛",
    // 色号识别：W 开头 + 数字（W001、W023 等），大小写不敏感
    colorRe: /^W\d+$/i,
    colorFmt: (c) => String(c).toUpperCase(),
    // 1 绞 = 2 根
    perQty: 2,
    unitPrice: 4.5,
  },
  {
    // v2.2.9.233 新增：亮片毛线
    // offer_id 示例：MOHAIR-SEQUIN-YARN-2PCS-16CAMEL / MOHAIR-SEQUIN-YARN-2PCS-07BLACK
    // 色号 = 末段，格式"数字+英文字母（≥2 位）"，对应商品的"数字色号+英文色名"命名。
    // 展示色号沿用原值的大写形式（例如 "#16CAMEL"）。
    //
    // 负先行断言 (?!PCS?$)：排除 "2PCS" / "5PCS" / "10PC" 这类"数量+单位"末段，
    // 这些段是其他 kind（如羊驼毛 ALPACA-YARN-W023-2PCS）的包装件数标识，
    // 不能被误当成亮片色号。
    code: "sequin",
    label: "亮片毛线",
    colorRe: /^\d+(?!PCS?$)[A-Z]{2,}$/i,
    colorFmt: (c) => String(c).toUpperCase(),
    // 1 件 = 1 个 2PCS 包装 = 2 根；用户口径："数量（个）为 1 的单价 6.3 元，2PCS 即 6.3×2 = 12.60"
    // 因此 "每根成本 = 6.3 元"；金额 = 总根数 × 6.3（3 件 #16CAMEL → 6 根 × 6.3 = 37.80）
    perQty: 2,
    unitPrice: 6.3,
  },
  // 示例：未来加其他种类时取消注释、按实际规则改
  // {
  //   code: "rayon",
  //   label: "人造丝",
  //   colorRe: /^R\d+$/i,
  //   colorFmt: (c) => String(c).toUpperCase(),
  //   perQty: 3,
  //   unitPrice: 5.0,
  // },
];

export function getYarnKindByCode(code) {
  return YARN_KINDS.find((k) => k.code === code) || null;
}

// -------- 色号解析 --------
// offer_id 示例：
//   jz-260624fwg3-4736604207-01        → "01"   (mohar)
//   ALPACA-YARN-W023-2PCS              → "W023" (alpaca, 最后一段 "2PCS" 不是合法色号 → 回退一段)
// 规则：按 "-" 分段，从右往左找第一个能被某个 kind.colorRe 识别的段作为色号。
//
// v2.2.9.235：部分店铺（Three Latte）的 offer_id 末段是 SKU 数字而非色号，
//   例如 GM260920ivhn-5639774412 会被 mohar 的 /^\d+$/ 误当色号。
//   这些商品的真实色号写在商品名结尾的 "#数字"，如
//   "Пряжа кид мохер,ЧЁРНЫЙ, 4 мотка,#21" → 色号 21。
//   因此 extractColor(offerId, name)：name 结尾的 #色号 优先；取不到再退回 offer_id 扫描。
//   其它店铺商品名不以 #数字 结尾，行为与原来完全一致。
const NAME_HASH_TAIL_RE = /#\s*([^\s#,]+)\s*$/;

// 从商品名结尾取 "#色号"；只有当 token 能被现有 YARN_KINDS 规则识别时才采纳。
export function extractColorFromName(name) {
  const m = NAME_HASH_TAIL_RE.exec(String(name || "").trim());
  if (!m) return "";
  const token = m[1];
  const { kind } = classifyColor(token);
  if (!kind) return "";
  return kind.colorFmt(token);
}

export function extractColor(offerId, name) {
  const fromName = extractColorFromName(name);
  if (fromName) return fromName;
  const s = String(offerId || "").trim();
  if (!s) return "";
  const parts = s.split("-");
  for (let i = parts.length - 1; i >= 0; i--) {
    const seg = parts[i];
    for (const kind of YARN_KINDS) {
      if (kind.colorRe.test(seg)) {
        return kind.colorFmt(seg);
      }
    }
  }
  return "";
}

// 色号 → 种类 + 规范化色号。未识别返回 { kind: null, color: "" }。
export function classifyColor(color) {
  const c = String(color || "").trim();
  if (!c) return { kind: null, color: "" };
  for (const kind of YARN_KINDS) {
    if (kind.colorRe.test(c)) return { kind, color: kind.colorFmt(c) };
  }
  return { kind: null, color: c };
}

// 从 offer_id（可选商品名）直接到 { kind, color }
// v2.2.9.235：name 传入时，名称结尾 "#数字" 优先于 offer_id 扫描
export function classifyOfferId(offerId, name) {
  return classifyColor(extractColor(offerId, name));
}

// 商品名是否含毛线关键词（俄文 пряж；带词边界，不会被 напряжения 等词误伤）
export function isYarnName(name) {
  return YARN_NAME_RE.test(String(name || ""));
}

/**
 * 推荐入口：判断一个商品行是否毛线。
 * 规则：
 *   1) 若 offer_id 命中 SKU 前缀黑名单（例如 GYS-* 眼罩） → 立即判非毛线
 *   2) 否则按商品名 isYarnName 判定
 * 入参可以是 { name, offer_id } 结构体，也可以是只带 name 的旧结构（此时等价于 isYarnName）。
 * 所有调用方（区间统计 / 拆单 / 拣货）应优先使用本函数，
 * 以便后续新增黑名单规则时统一生效。
 */
export function isYarnProduct(p) {
  if (!p) return false;
  if (isNonYarnOfferId(p.offer_id)) return false;
  return isYarnName(p.name);
}

// 兼容 yarn-range-export.js 老接口（返回字符串 code）
export function colorKind(color) {
  const { kind } = classifyColor(color);
  return kind ? kind.code : "unknown";
}
