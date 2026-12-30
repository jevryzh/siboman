// Accio Work (2026-11-17) v2.2.9.226
// 验证毛线种类识别配置、以及拣货单/标签接口的 kind 分段排序。
// 不涉及 DB，纯函数单测。

import assert from 'node:assert/strict';
import {
  YARN_KINDS,
  getYarnKindByCode,
  extractColor,
  classifyColor,
  classifyOfferId,
  colorKind,
  isYarnName,
  isNonYarnOfferId,
  isYarnProduct,
  NON_YARN_OFFER_PREFIXES,
} from '../lib/yarn-kinds.js';
import { sortYarnOrderRows } from '../lib/yarn-order-sort.js';

// ---------- 配置表基本断言 ----------
assert.ok(Array.isArray(YARN_KINDS) && YARN_KINDS.length >= 2, 'YARN_KINDS 至少有 mohar 和 alpaca 两类');
assert.ok(getYarnKindByCode('mohar'), '马海毛配置存在');
assert.ok(getYarnKindByCode('alpaca'), '羊驼毛配置存在');
assert.equal(getYarnKindByCode('nonexistent'), null, '未知 code 返回 null');
assert.equal(getYarnKindByCode('mohar').perQty, 4, '马海毛 1 绞 = 4 根');
assert.equal(getYarnKindByCode('alpaca').perQty, 2, '羊驼毛 1 绞 = 2 根');

// v2.2.9.233：亮片毛线配置
assert.ok(getYarnKindByCode('sequin'), '亮片毛线配置存在');
assert.equal(getYarnKindByCode('sequin').perQty, 2, '亮片毛线 1 件（卷）= 2 根');
assert.equal(getYarnKindByCode('sequin').unitPrice, 6.3, '亮片毛线每根 6.3 元（1 件 2PCS = 12.60）');
assert.equal(getYarnKindByCode('sequin').label, '亮片毛线', '亮片毛线中文标签');

// ---------- extractColor + classifyColor ----------
// 马海毛：offer_id 最后一段是色号
assert.equal(extractColor('jz-260624fwg3-4736604207-01'), '01', '马海毛纯数字色号');
assert.equal(extractColor('jz-260624fwg3-4736604207-18'), '18');
assert.equal(extractColor('jz-260624fwg3-4736604207-32'), '32');

// 羊驼毛：倒数第二段是色号（最后一段 "2PCS" 不是合法色号 → 回退）
assert.equal(extractColor('ALPACA-YARN-W023-2PCS'), 'W023', '羊驼毛 W 色号（跳过 2PCS）');
assert.equal(extractColor('alpaca-yarn-w001-5pcs'), 'W001', '大小写不敏感 + 规范化为大写');
assert.equal(extractColor('ALPACA-YARN-W999'), 'W999', '最后一段就是 W 色号');

// v2.2.9.233：亮片毛线 —— 末段为"数字+英文字母"
assert.equal(extractColor('MOHAIR-SEQUIN-YARN-2PCS-16CAMEL'), '16CAMEL', '亮片色号 16CAMEL');
assert.equal(extractColor('mohair-sequin-yarn-2pcs-07black'), '07BLACK', '亮片色号大小写不敏感 → 规范化大写');
assert.equal(extractColor('MOHAIR-SEQUIN-YARN-2PCS-23WHITE'), '23WHITE');
// 防回退误伤：末段 "2PCS" 会被旧规则当色号，必须由新色号从右扫时抢先命中
assert.equal(extractColor('MOHAIR-SEQUIN-YARN-16CAMEL-2PCS'), '16CAMEL', '末段 2PCS 不是亮片色号，回退一段取 16CAMEL');

// 边界
assert.equal(extractColor(''), '', '空串');
assert.equal(extractColor(null), '');
assert.equal(extractColor('no-color-here'), '', '没有合法色号');

// classifyColor 返回 { kind, color }
const mohColor = classifyColor('01');
assert.equal(mohColor.kind?.code, 'mohar');
assert.equal(mohColor.color, '01');

const alpColor = classifyColor('W023');
assert.equal(alpColor.kind?.code, 'alpaca');
assert.equal(alpColor.color, 'W023');

const alpColorLower = classifyColor('w023');
assert.equal(alpColorLower.kind?.code, 'alpaca');
assert.equal(alpColorLower.color, 'W023', '小写输入也规范化为大写');

const unk = classifyColor('xyz');
assert.equal(unk.kind, null, '非法色号 kind 为 null');
assert.equal(unk.color, 'xyz', '原值保留');

// classifyOfferId 组合调用
const combo = classifyOfferId('ALPACA-YARN-W023-2PCS');
assert.equal(combo.kind?.code, 'alpaca');
assert.equal(combo.color, 'W023');

// v2.2.9.233：亮片毛线 classifyColor / classifyOfferId
const seqColor = classifyColor('16CAMEL');
assert.equal(seqColor.kind?.code, 'sequin', '亮片色号识别');
assert.equal(seqColor.color, '16CAMEL');
const seqColorLower = classifyColor('07black');
assert.equal(seqColorLower.kind?.code, 'sequin');
assert.equal(seqColorLower.color, '07BLACK', '亮片色号小写输入规范化为大写');
const seqCombo = classifyOfferId('MOHAIR-SEQUIN-YARN-2PCS-16CAMEL');
assert.equal(seqCombo.kind?.code, 'sequin');
assert.equal(seqCombo.color, '16CAMEL');
// mohar / sequin 严格互斥：纯数字仍是 mohar、数字+1 字母不算亮片
assert.equal(classifyColor('07').kind?.code, 'mohar', '纯数字仍归 mohar，不会被亮片正则抢走');
assert.equal(classifyColor('16A').kind, null, '数字+1 字母不算亮片色号（需要 ≥2 字母）');

// 向后兼容 colorKind（返回字符串 code）
assert.equal(colorKind('01'), 'mohar');
assert.equal(colorKind('W023'), 'alpaca');
assert.equal(colorKind('16CAMEL'), 'sequin', 'v2.2.9.233 亮片 colorKind');
assert.equal(colorKind(''), 'unknown');

// ---------- v2.2.9.235：商品名结尾 "#数字" 优先于 offer_id ----------
// Three Latte 的 offer_id 末段是 SKU 数字（GM260920ivhn-5639774412），
// 旧逻辑会把 5639774412 当成 mohar 色号 → Color×Qty 显示成 SKU 号。
import { extractColorFromName } from '../lib/yarn-kinds.js';
assert.equal(extractColorFromName('Пряжа кид мохер,ЧЁРНЫЙ, 4 мотка,#21'), '21', '名称结尾 #21');
assert.equal(extractColorFromName('Пряжа кид мохер, СВЕТЛО-РОЗОВЫЙ, 4 мотка,#02'), '02', '保留前导 0');
assert.equal(extractColorFromName('Пряжа кид мохер,БОРДОВЫЙ'), '', '名称无 #数字 → 空');
assert.equal(extractColorFromName('Толстый шнур, пряжа для вязания'), '', '无 # 前缀 → 空');
assert.equal(extractColorFromName('3 Прозрачных Мешка Для Хранения Пряжи'), '', '无 # → 空');

// 名称优先：即使 offer_id 末段是纯数字（会被 mohar 正则匹配），也取名称里的 #数字
assert.equal(
  extractColor('GM260920ivhn-5639774412', 'Пряжа кид мохер,ЧЁРНЫЙ, 4 мотка,#21'),
  '21',
  'offer_id 末段是 SKU 数字，名称 #21 优先'
);
// 其它店铺商品名无 #数字 → 退回原 offer_id 规则，行为不变
assert.equal(
  extractColor('jz-260624fwg3-4736604207-01', 'Пряжа кид мохер,БОРДОВЫЙ'),
  '01',
  '其它店铺退回 offer_id 规则，不受影响'
);
// 名称 # 后面跟了识别不了的 token → 不采纳，继续退回 offer_id
assert.equal(
  extractColor('jz-260624fwg3-4736604207-18', 'Пряжа кид мохер, #КРАСНЫЙ'),
  '18',
  '#后面的 token 不匹配任何 kind → 退回 offer_id'
);
// 分类链：classifyOfferId(offer, name) 也能走名称优先
assert.equal(
  classifyOfferId('GM260920ivhn-5639774412', 'Пряжа кид мохер,ЧЁРНЫЙ, 4 мотка,#21').kind?.code,
  'mohar'
);
assert.equal(
  classifyOfferId('GM260920ivhn-5639774412', 'Пряжа кид мохер,ЧЁРНЫЙ, 4 мотка,#21').color,
  '21'
);

// ---------- isYarnName ----------
assert.equal(isYarnName('Пряжа кид мохер,БОРДОВЫЙ'), true, '俄文 пряж 关键词');
assert.equal(isYarnName('ПРЯЖА из шерсти альпаки'), true, '大小写不敏感');
assert.equal(isYarnName('T-shirt cotton'), false, '非毛线商品');

// v2.2.9.232：词边界 —— 俄文 пряж 子串被同词根无关词误伤
// 真实事故样本：Маска для снятия напряжения и восстановления, повязка на глаза
//   （放松修复眼罩）里 "напряжения" 含 "пряж" 子串，旧实现误判为毛线。
assert.equal(
  isYarnName('Маска для снятия напряжения и восстановления, повязка на глаза'),
  false,
  'напряжения (紧张的属格) 含 пряж 子串，词边界约束下不应匹中'
);
assert.equal(isYarnName('напряжение'), false, 'напряжение 不是毛线');
assert.equal(isYarnName('напряжённый'), false, 'напряжённый 不是毛线');
assert.equal(isYarnName('упряжка'), false, 'упряжка (挽具) 不是毛线');
// 边界正向：前面是空白 / 标点 / 行首，仍应命中
assert.equal(isYarnName('Купить пряжу онлайн'), true, '前面是空格，正常命中');
assert.equal(isYarnName('пряжа'), true, '行首直接命中');
assert.equal(isYarnName('Товар: Пряжа мохер'), true, '前面是冒号+空格');

// ---------- isNonYarnOfferId ----------
assert.ok(Array.isArray(NON_YARN_OFFER_PREFIXES) && NON_YARN_OFFER_PREFIXES.length > 0,
  '至少有一条非毛线 SKU 前缀黑名单（当前 GYS-*）');
assert.equal(isNonYarnOfferId('GYS-nznb1s-1785986021'), true, 'GYS- 眼罩系列命中黑名单');
assert.equal(isNonYarnOfferId('gys-abcdef-123'), true, '前缀大小写不敏感');
assert.equal(isNonYarnOfferId('jz-260624fwg3-4736604207-01'), false, '常规毛线 offer_id 不命中');
assert.equal(isNonYarnOfferId('ALPACA-YARN-W023-2PCS'), false, '羊驼毛 SKU 不命中');
assert.equal(isNonYarnOfferId(''), false, '空值不命中');
assert.equal(isNonYarnOfferId(null), false, 'null 不命中');

// ---------- isYarnProduct（名字 + SKU 黑名单组合判定）----------
// 正常毛线：名字 + 常规 offer_id
assert.equal(
  isYarnProduct({ name: 'Пряжа кид мохер', offer_id: 'jz-260624fwg3-4736604207-01' }),
  true, '常规毛线商品'
);
// 名字含 пряж 子串但是误伤词 —— L1 挡住
assert.equal(
  isYarnProduct({
    name: 'Маска для снятия напряжения и восстановления, повязка на глаза',
    offer_id: 'GYS-nznb1s-1785986021'
  }),
  false, 'L1 (词边界) 先挡住眼罩名字'
);
// 名字刚好命中 пряж（例如供应商关键词堆砌），但 SKU 在黑名单 —— L3 挡住
assert.equal(
  isYarnProduct({ name: 'Пряжа', offer_id: 'GYS-xxx-123' }),
  false, 'L3 (SKU 黑名单) 挡住 GYS 系列即便名字命中'
);
// 单独 isYarnName 兼容：只传 name 等价于旧行为
assert.equal(isYarnProduct({ name: 'Пряжа мохер' }), true, '只给 name 时等价于 isYarnName');
assert.equal(isYarnProduct({ name: 'Hat' }), false);
assert.equal(isYarnProduct(null), false);
assert.equal(isYarnProduct(undefined), false);
assert.equal(isYarnProduct({}), false);

// ---------- 排序器按 kind 分段 ----------
// 构造混合测试样本：
//   - A 马海毛 1 件单色
//   - B 马海毛 2 件单色
//   - C 羊驼毛 1 件单色
//   - D 混种订单（kind=mixed）
//   - E 羊驼毛 2 件单色
const samples = [
  { pn: 'E', kind: 'alpaca', color_kinds: 1, total_qty: 2, first_color: 'W001' },
  { pn: 'D', kind: 'mixed', color_kinds: 2, total_qty: 3, first_color: '05' },
  { pn: 'C', kind: 'alpaca', color_kinds: 1, total_qty: 1, first_color: 'W023' },
  { pn: 'B', kind: 'mohar', color_kinds: 1, total_qty: 2, first_color: '01' },
  { pn: 'A', kind: 'mohar', color_kinds: 1, total_qty: 1, first_color: '18' },
];
const sorted = sortYarnOrderRows(samples);
const order = sorted.map((r) => r.pn).join(',');
assert.equal(order, 'A,B,C,E,D',
  `kind 分段 + 件数升序：mohar(A,B) → alpaca(C,E) → mixed(D), got ${order}`);

// 无 kind 字段时（例如未升级的旧调用）：排在最后，但不报错
const legacyMix = [
  { pn: 'X', color_kinds: 1, total_qty: 1, first_color: '01' },  // 无 kind
  { pn: 'A', kind: 'mohar', color_kinds: 1, total_qty: 1, first_color: '01' },
  { pn: 'C', kind: 'alpaca', color_kinds: 1, total_qty: 1, first_color: 'W001' },
];
const sortedLegacy = sortYarnOrderRows(legacyMix);
assert.equal(sortedLegacy.map(r => r.pn).join(','), 'A,C,X', '无 kind 的排在最后');

// mixed 内部也按件数 → 色号 → pn
const mixedOnly = [
  { pn: 'M2', kind: 'mixed', color_kinds: 2, total_qty: 3, first_color: '01' },
  { pn: 'M1', kind: 'mixed', color_kinds: 3, total_qty: 2, first_color: '05' },
];
assert.equal(
  sortYarnOrderRows(mixedOnly).map(r => r.pn).join(','),
  'M1,M2',
  'mixed 内部按件数升序',
);

console.log('yarn kinds + sort kind-aware: OK');
