import { buildSettlementReport, datesBetween, fail, moneyCents, monthBounds, parentOf, rounded } from './ozon-settlement.js';

// ═══════════════════════════════════════════════════════════════════════
//  Ozon 广告费口径总纲（业务方 2026-12-11 确认，改任何相关逻辑前先读这里）
//
//  Ozon 结算里的广告只有两个科目：
//    54 = 按订单付费（Продвижение с оплатой за заказ）
//         · 一天一个总数，无法拆到单笔订单 → 只用于跟「逐日逐单导入表」核对，不分摊
//         · 核对等式：当天导入表 CPO+CPC 合计 == 当天结算明细 54 合计
//           （2026-10 逐日验证 31 天全部相等；差额只可能来自结算顺延）
//         · 实现见 statistics-analysis.js 的 importOrderAdReport()
//    41 = 按点击付费（Оплата за клик）
//         · 活动级扣费，没有订单归属 → 平分给「当天下单」的全部非 WHD 订单
//         · 当天 Ozon 没有 41 就不分；延后出账的，分给「出账那几天」的订单
//         · 实现见 statistics-analysis.js 的 rebuildClickAllocations()
//
//  两条铁律：
//    1. 41 的分母是「当天下单的全部订单」，含在途、取消、已签收。任何「必须有结算流水
//       才算」的过滤都是错的（旧实现叫 visible，已删除，别再恢复）。
//    2. 广告待核对按「订单」判定，不按报表行判定（一个订单在结算明细里会拆成多行）。
//       判定规则见 summarize() 里的注释。
//
//  订单归日一律用莫斯科业务日 businessDate()，不要用 in_process_at 的 UTC 日期，
//  两者差 3 小时，会导致每天有几单落到相邻日期。
// ═══════════════════════════════════════════════════════════════════════

export const DEFAULT_AD_TIMEZONE = 'Europe/Moscow';
export const REPORT_FIELDS = [
  { key: 'posting_number', label: '订单号', type: 'text' },
  { key: 'status', label: '状态', type: 'text' },
  { key: 'ordered_at', label: '下单日期', type: 'date' },
  { key: 'order_settled_date', label: '结算日期', type: 'date' },
  { key: 'settled_date', label: '末笔流水日', type: 'date' },
  { key: 'receipt_cny', label: '实收（¥）', type: 'number' },
  { key: 'purchase_cny', label: '采购（¥）', type: 'number' },
  { key: 'label_cny', label: '贴单（¥）', type: 'number' },
  { key: 'profit_cny', label: '毛利（¥）', type: 'number' },
  { key: 'margin_pct', label: '毛利率（%）', type: 'number' },
  { key: 'income_rub', label: '销售（₽）', type: 'number' },
  { key: 'ozon_fees_rub', label: '代扣（₽）', type: 'number' },
  { key: 'advertising_cpo_rub', label: '推广-订单（₽）', type: 'number' },
  { key: 'advertising_cpc_rub', label: '推广-点击（₽）', type: 'number' },
  { key: 'allocated_ad_rub', label: '点击广告分摊（₽）', type: 'number' },
  { key: 'receipt_rub', label: '实收（₽）', type: 'number' },
  { key: 'cancel_reason', label: '取消原因', type: 'text' },
  { key: 'order_type', label: '订单类型', type: 'text' },
];

const dateFormatters = new Map();
export function businessDate(value, timezone = DEFAULT_AD_TIMEZONE) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return null;
  try {
    if (!dateFormatters.has(timezone)) dateFormatters.set(timezone, new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }));
    return dateFormatters.get(timezone).format(new Date(value));
  }
  catch { throw fail('广告业务时区无效'); }
}
export function orderTimestamp(order) {
  return order.schema === 'fbo' ? (order.created_at || order.in_process_at) : (order.in_process_at || order.created_at);
}
const total = (items, key) => items.reduce((sum, row) => sum + moneyCents(row[key] ?? 0), 0) / 100;
const completeTotal = (items, key) => items.some((row) => row[key] == null) ? null : total(items, key);
const CLICK_AD = 41, ORDER_AD = 54;

// Only split fee components whose sum exactly reconciles to the root entry.
function attributedAds(entry, ledger, metadata) {
  if (!entry) return null;
  const amount = moneyCents(ledger.amount_rub);
  let fees;
  if (entry.non_item_fee) fees = [[Number(entry.non_item_fee.type_id), amount]];
  else {
    const parts = entry.item_fees?.fees || [];
    if (!parts.length || parts.flatMap((p) => p.fees).reduce((n, f) => n + moneyCents(f.accrued.amount), 0) !== moneyCents(entry.total_amount.amount)) return null;
    const selected = ledger.method === 'SKU唯一匹配'
      ? parts.filter((p) => metadata.get(ledger.posting_number)?.products?.some((item) => String(item.sku) === String(p.sku))) : parts;
    fees = selected.flatMap((p) => p.fees).map((f) => [Number(f.type_id), moneyCents(f.accrued.amount)]);
    if (fees.reduce((n, [, value]) => n + value, 0) !== amount) return null;
  }
  const order = fees.filter(([type]) => type === ORDER_AD);
  const cpo = order.length ? order.reduce((n, [, value]) => n + value, 0) : null;
  const cpc = fees.reduce((n, [type, value]) => n + (type === CLICK_AD ? value : 0), 0);
  return { cpo, cpc };
}

export function matchOrderAdRows(entries, orders) {
  const candidates = new Map(), occurrences = new Map(), centsByPosting = new Map(), cpoByPosting = new Map(), cpcByPosting = new Map(), unmatched = [];
  // matchedRows：逐条记录「哪个包裹、哪一天、哪种模式、多少钱」，供写入结算明细用
  const matchedRows = [];
  if (!entries.length) return { centsByPosting, cpoByPosting, cpcByPosting, unmatched, matchedRows };
  const key = (order, sku) => `${order}:${sku}`;
  const add = (posting, cents, mode, date) => {
    centsByPosting.set(posting, (centsByPosting.get(posting) || 0) + cents);
    const target = mode === 'cpc' ? cpcByPosting : cpoByPosting;
    target.set(posting, (target.get(posting) || 0) + cents);
    if (date) matchedRows.push({ posting_number: posting, cents, mode, date });
  };
  for (const order of orders) {
    const parent = order.posting_number.split('-').slice(0, 2).join('-');
    for (const product of order.products || []) {
      if (!Number.isSafeInteger(product.quantity) || product.quantity <= 0) continue;
      for (const number of new Set([parent, order.posting_number])) {
        const k = key(number, product.sku), map = candidates.get(k) || new Map();
        map.set(order.posting_number, (map.get(order.posting_number) || 0) + product.quantity);
        candidates.set(k, map);
      }
    }
  }
  for (const entry of entries) {
    const k = key(entry.order_number, entry.sku);
    occurrences.set(k, (occurrences.get(k) || 0) + 1);
  }
  // 包裹状态（用户 2026-12-15 定）：
  //   ① 该主单该 SKU 只命中 **1 个包裹** → 广告费无条件记到这一个包裹上（不再要求「包裹数量 ≥ 导入数量」）
  //   ② 命中多个包裹：只看还活着的（已签收/在途；取消的不算）；
  //        若只剩 1 个 → 记给它；若还是多个 → 数量合计 == 导入数量 才按数量分摊
  //   ③ 都不符合 → unmatched，归「主单级费用」
  const statusOf = new Map(orders.map((order) => [order.posting_number, String(order.status || '')]));
  const alive = (posting) => {
    const s = statusOf.get(posting) || '';
    return s !== 'cancelled' && !s.startsWith('cancelled') && s !== 'returned';
  };
  for (const entry of entries) {
    const k = key(entry.order_number, entry.sku), all = [...(candidates.get(k) || [])];
    // ① 唯一包裹：不管数量够不够、不管签收还是取消，都归它
    if (all.length === 1) {
      const [posting] = all[0];
      add(posting, entry.cents, entry.mode, entry.date);
      continue;
    }
    // ② 多个包裹：先剔除取消的
    const live = all.filter(([posting]) => alive(posting));
    if (live.length === 1) {
      const [posting] = live[0];
      add(posting, entry.cents, entry.mode, entry.date);
      continue;
    }
    const matches = live.length ? live : all;
    const count = matches.reduce((n, [, qty]) => n + qty, 0);
    if (matches.length > 1 && occurrences.get(k) === 1 && count === entry.quantity && entry.cents % count === 0) {
      for (const [posting, qty] of matches) add(posting, entry.cents / count * qty, entry.mode, entry.date);
    } else unmatched.push(entry);
  }
  // 兜底：找不到订单/包裹的广告费（主单号写错、或拆单后包裹缺失），
  // 不能丢掉也不能硬塞给某个订单 —— 统一归到「主单级费用」（order_number 仍是导入表里的主单号），
  // 月度汇总里落在「其他状态订单（主单级费用）」组，和拆不到包裹的流水一样按发生月归月。
  // ⚠ 不能改写 entry.order_number（导入表按 订单号+SKU+模式 去重核对），只在返回里单独列出。
  for (const entry of unmatched) matchedRows.push({ posting_number: entry.order_number, cents: entry.cents, mode: entry.mode, date: entry.date, loose: true });
  return { centsByPosting, cpoByPosting, cpcByPosting, unmatched, matchedRows };
}

export function monthlyAccrualReport(options) {
  const scoped = { ...options, byAccrualMonth: true };
  return dailySettlementReport(buildSettlementReport(scoped), scoped);
}

export function dailySettlementReport(base, { month, orders = [], accruals = [], adDays = [], orderDays = [], orderAdEntries = [], clickAllocs = [], timezone = DEFAULT_AD_TIMEZONE, now = new Date(), configured = false, byAccrualMonth = false } = {}) {
  const metadata = new Map(orders.map((order) => [order.posting_number, order]));
  const withinMonth = (date) => date?.slice(0, 7) === month;
  const matchingEntries = byAccrualMonth ? orderAdEntries.filter((entry) => withinMonth(entry.date)) : orderAdEntries;
  const { centsByPosting, cpoByPosting, cpcByPosting, unmatched } = matchOrderAdRows(matchingEntries, orders);
  const hasAnyAd = cpoByPosting.size > 0 || cpcByPosting.size > 0;
  // 月度口径：推广-订单 / 推广-点击 直接取结算明细里 source=ad_report 的凭证
  //   54 = 商品推广·按订单付费，41 = 商品推广·按点击付费
  // 按包裹号关联；凭证只挂了主单号时，若该主单只有一个包裹就归到包裹上
  const adjCpo = new Map(), adjCpc = new Map();
  const siblings = new Map();
  for (const order of metadata.values()) {
    const parent = parentOf(order.posting_number);
    if (!siblings.has(parent)) siblings.set(parent, []);
    siblings.get(parent).push(order.posting_number);
  }
  if (byAccrualMonth) {
    for (const entry of accruals) {
      if ((entry.source || 'ozon') !== 'ad_report') continue;
      const day = String(entry.date || '').slice(0, 10);
      if (!withinMonth(day)) continue;
      const typeId = entry.non_item_fee?.type_id;
      if (typeId !== 54 && typeId !== 41) continue;
      let unit = entry.unit_number;
      if (!unit) continue;
      if (!metadata.has(unit)) {
        const list = siblings.get(unit);
        if (!list || list.length !== 1) continue;
        unit = list[0];
      }
      const cents = Math.round(Math.abs(Number(entry.non_item_fee?.accrued?.amount ?? entry.total_amount?.amount ?? 0)) * 100);
      const target = typeId === 54 ? adjCpo : adjCpc;
      target.set(unit, (target.get(unit) || 0) + cents);
    }
  }
  const cpoMap = byAccrualMonth ? adjCpo : cpoByPosting;
  const cpcMap = byAccrualMonth ? adjCpc : cpcByPosting;
  const hasOrderAd = byAccrualMonth ? adjCpo.size + adjCpc.size > 0 : hasAnyAd;
  const whd = new Set(orders.filter((o) => o.schema === 'fbo').map((o) => o.posting_number));
  for (const entry of accruals) if (entry.posting?.delivery_schema === 'Whd') whd.add(entry.unit_number);
  const cohorts = new Map(), checked = new Set(orderDays.filter((d) => d.business_timezone === timezone).map((d) => String(d.ordered_date).slice(0, 10)));
  // 41 当月均分的分母。口径必须与 statistics-analysis.js 的 rebuildClickAllocations() 完全一致，
  // 否则「报表现算」和「库里落库」两套结果会打架，天天冒出假的待核对：
  //   · 分母 = 当天下单的全部订单（在途 / 取消 / 已签收都算），按莫斯科业务日归日；
  //   · 只排除 WHD / fbo；
  //   · ⚠ 千万不要在这里加「必须有结算流水」的过滤（旧版叫 visible）。
  //     加了会把在途和取消订单挤出分母，单均成本偏高，且与库里落库结果对不上。
  for (const order of metadata.values()) {
    if (whd.has(order.posting_number)) continue;
    const date = businessDate(orderTimestamp(order), timezone);
    if (!date || (byAccrualMonth && !withinMonth(date))) continue;
    if (!cohorts.has(date)) cohorts.set(date, []);
    cohorts.get(date).push(order.posting_number);
  }
  const daily = new Map(adDays.filter((d) => d.business_timezone === timezone).map((d) => [String(d.spend_date).slice(0, 10), d]));
  // 结算明细里的 type 41 点击广告：活动级扣费，没有订单归属，只能按应计日平分到当天订单
  const clickByDate = new Map();
  if (byAccrualMonth) {
    for (const entry of accruals) {
      if ((entry.source || 'ozon') !== 'ozon') continue;
      if (Number(entry.non_item_fee?.type_id) !== CLICK_AD) continue;
      const day = String(entry.date || '').slice(0, 10);
      if (!withinMonth(day)) continue;
      // 结算里 41 记为负数（扣费），分摊到订单时按正的成本口径记
      const cents = Math.abs(moneyCents(entry.non_item_fee?.accrued?.amount ?? entry.total_amount?.amount ?? 0));
      if (cents) clickByDate.set(day, (clickByDate.get(day) || 0) + cents);
    }
  }
  const shares = new Map(), today = businessDate(now, timezone), unallocated = [];
  // 导入广告明细 / 同步结算流水后会把 41 的分摊结果落库（app_statistics_click_allocations），
  // 这里优先用它；库里没有的日期才按当前规则现算，两者结果一致但库里的更快且可追溯。
  const allocByDate = new Map();
  if (byAccrualMonth) for (const row of clickAllocs) {
    const day = String(row.ad_date || row.date || '').slice(0, 10);
    if (!day || !withinMonth(day)) continue;
    if (!allocByDate.has(day)) allocByDate.set(day, new Map());
    allocByDate.get(day).set(row.order_number, { amount: Number(row.cents) / 100, count: Number(row.order_count) || 0 });
  }
  // 只有库里的分摊与报表当天的订单集合完全一致时才采用，否则回退现算，
  // 避免库里多出/缺少订单导致总额缺口或出现「待核对」
  const allocUsed = new Set();
  for (const [day, byOrder] of allocByDate) {
    const members = cohorts.get(day) || [];
    if (!members.length || members.length !== byOrder.size || !members.every((posting) => byOrder.has(posting))) continue;
    for (const [posting, share] of byOrder) shares.set(posting, share);
    allocUsed.add(day);
  }
  const spread = (date, budget) => {
    const members = [...(cohorts.get(date) || [])].sort();
    if (!members.length) { if (budget) unallocated.push({ date, amount_rub: budget / 100 }); return; }
    const sign = budget < 0 ? -1 : 1, amount = Math.abs(budget), perOrder = Math.floor(amount / members.length), remainder = amount % members.length;
    members.forEach((posting, index) => shares.set(posting, { amount: sign * (perOrder + (index < remainder ? 1 : 0)) / 100, count: members.length }));
  };
  if (!byAccrualMonth) for (const [date, day] of daily) {
    if (date >= today || !checked.has(date)) continue;
    spread(date, moneyCents(day.cpc_rub));
  }
  for (const [date, cents] of clickByDate) if (!allocUsed.has(date)) spread(date, cents);
  let orderAdsChecked = false;
  const unresolvedOrderNumbers = new Set(unmatched.map((entry) => entry.order_number));
  const adsWithoutFinance = new Map();
  if (byAccrualMonth) {
    const { start, end } = monthBounds(month);
    const totals = new Map();
    for (const e of matchingEntries) totals.set(e.date, (totals.get(e.date) || 0) + e.cents);
    orderAdsChecked = end < today && datesBetween(start, end).every((date) =>
      daily.has(date) && moneyCents(daily.get(date).cpo_rub) === (totals.get(date) || 0));
    const posted = new Set(base.rows.map((r) => r.posting_number));
    const addOutside = (id, cents) => {
      if (!posted.has(id) && cents) adsWithoutFinance.set(id, (adsWithoutFinance.get(id) || 0) + cents);
    };
    for (const [id, cents] of centsByPosting) addOutside(id, cents);
    for (const [id, share] of shares) addOutside(id, moneyCents(share.amount));
  }
  const raw = new Map(accruals.map((entry) => [entry.accrual_id, entry]));
  // 归到「主单级费用」的未匹配广告费：按 单号|月份|类型 汇总，挂在主单级虚拟行上
  // 只认导入表里匹配不到订单/包裹的行（matchOrderAdRows 的 unmatched）：它们已被写成挂主单号/异常单号的
  // ad_report 凭证。已经匹配到具体订单的广告按「订单自己结算日期归月」，不在这里重复算（否则会在
  // 广告发生的月份凭空多出一笔主单级费用，而订单的结算月里又算一次）。
  const looseAds = new Map();
  for (const entry of unmatched) {
    const key = `${entry.order_number}|${String(entry.date).slice(0, 7)}|${entry.mode}`;
    looseAds.set(key, (looseAds.get(key) || 0) + Math.abs(entry.cents));
  }
  const adjustments = new Map();
  for (const ledger of base.ledger) {
    if (!byAccrualMonth && whd.has(ledger.posting_number)) continue;
    const ads = attributedAds(raw.get(ledger.accrual_id), ledger, metadata);
    if (!ads || (ads.cpo == null && !ads.cpc)) continue;
    const value = adjustments.get(ledger.posting_number) || { sales: 0, fees: 0, cpo: null };
    const original = moneyCents(ledger.amount_rub), withoutAds = original - (ads.cpo ?? 0) - ads.cpc;
    value.sales += Math.max(withoutAds, 0) - Math.max(original, 0);
    value.fees += Math.max(-withoutAds, 0) - Math.max(-original, 0);
    if (ads.cpo != null) value.cpo = (value.cpo ?? 0) - ads.cpo;
    adjustments.set(ledger.posting_number, value);
  }
  const rows = base.rows.map((row) => {
    const isWhd = row.order_type === 'WHD订单', date = businessDate(row.ordered_at, timezone), share = shares.get(row.posting_number);
    const otherClickMonth = byAccrualMonth && !!date && !withinMonth(date);
    const adjustment = adjustments.get(row.posting_number) || { sales: 0, fees: 0, cpo: null };
    const sales = row.income_rub == null ? null : (moneyCents(row.income_rub) + adjustment.sales) / 100;
    const fees = row.ozon_fees_rub == null ? null : (moneyCents(row.ozon_fees_rub) + adjustment.fees) / 100;
    const adState = isWhd ? 'whd_excluded' : otherClickMonth ? 'other_month' : !date ? 'missing_date'
      : byAccrualMonth ? 'confirmed'
      : date >= today ? 'pending_day'
      : !daily.has(date) ? (configured ? 'not_synced' : 'missing_config') : !checked.has(date) ? 'incomplete_cohort' : !share ? 'not_synced' : 'confirmed';
    // 月度口径下点击广告 = 41 按应计日平分（优先取落库结果），当天没有 41 就是 0；WHD 订单不参与
    const allocated = isWhd ? 0
      : otherClickMonth ? 0
      : share ? share.amount
      : byAccrualMonth ? (date && (allocUsed.has(date) || clickByDate.has(date)) ? null : 0)
      : null;
    // Use the posted charge when available; the same fee must not be counted from both sources.
    const orderAdCents = adjustment.cpo ?? centsByPosting.get(row.posting_number);
    const zeroOrderAd = orderAdsChecked && !unresolvedOrderNumbers.has(row.posting_number) && !unresolvedOrderNumbers.has(parentOf(row.posting_number));
    const orderAd = isWhd && !byAccrualMonth ? 0 : orderAdCents == null ? (zeroOrderAd ? 0 : null) : orderAdCents / 100;
    const financeReady = !!base.summary.coverage?.complete && !row.metadata_missing;
    const receipt = allocated != null && sales != null && fees != null && financeReady ? rounded(sales - fees - (orderAd ?? 0) - allocated) : null;
    const receiptCny = receipt != null && base.summary.exchange_rate ? rounded(receipt * base.summary.exchange_rate) : null;
    const profit = receiptCny != null && row.purchase_cny != null ? rounded(receiptCny - row.purchase_cny - row.label_cny) : null;
    return { ...row, income_rub: sales, ozon_fees_rub: fees, advertising_rub: orderAd,
      // 广告费按计费模式拆开：按订单付费 / 按点击付费
      advertising_cpo_rub: isWhd && !byAccrualMonth ? 0 : hasOrderAd ? (cpoMap.get(row.posting_number) || 0) / 100 : null,
      advertising_cpc_rub: isWhd && !byAccrualMonth ? 0 : hasOrderAd ? (cpcMap.get(row.posting_number) || 0) / 100 : null,
      // 订单表上的结算日期（取消订单在被发现取消那天写入），供明细展示
      order_settled_date: metadata.get(row.posting_number)?.settled_date ?? null,
      platform_net_rub: row.income_rub == null || row.ozon_fees_rub == null ? null : rounded(row.income_rub - row.ozon_fees_rub),
      allocated_ad_rub: allocated, receipt_rub: receipt, receipt_cny: receiptCny, profit_cny: profit,
      margin_pct: profit != null && sales > 0 && base.summary.exchange_rate ? rounded(profit / (sales * base.summary.exchange_rate) * 100) : null,
      advertising_state: adState, allocation_date: otherClickMonth ? null : date, allocation_order_count: share?.count ?? null, low_income: sales != null && sales < 100,
      product_quantity: metadata.get(row.posting_number)?.products?.reduce((n, p) => n + Number(p.quantity || 0), 0) ?? null,
    };
  });
  const summarize = (items, key = 'total', label = base.summary.month) => {
    const known = items.filter((row) => row.profit_cny != null), missingAds = items.filter((row) => row.allocated_ad_rub == null).length;
    const orderAds = total(items, 'advertising_rub'), clickAds = completeTotal(items, 'allocated_ad_rub');
    // ─────────────── 广告待核对（missing_order_advertising）───────────────
    // 【业务规则 · 改代码前必读】
    //
    //   先看清一个陷阱：items 是「结算明细行」，一个订单在结算明细里会被拆成多行
    //   （销售额 / 佣金 / 物流 / 广告 …），实测大量订单是 5 行。
    //   广告费是订单级的，只落在其中一行。用「行」去判定待核对，
    //   同一个订单会被重复计 4 次，而且「本来就没投广告」的订单也会被算成异常。
    //   ⚠ 历史上这里写的是 items.filter(row => row.advertising_rub == null)，
    //     2026-11 因此虚报 3,313 单，实际为 0。不要再改回按行判断。
    //
    //   正确做法：按「订单」去重判定，规则如下（用户 2026-12-11 定）：
    //     ① 41 已经分到这个订单           → 广告已加入，不算待核对
    //     ② 41 没分到，看它的结算日：
    //         逐日统计表覆盖了结算日       → 那天数据已拉全，广告已加入，不算
    //         有一天没覆盖                 → 待核对（广告未加入）
    //     ③ WHD 海外仓不参与投放分摊      → 不计入待核对
    //     ④ 本月没有结算流水              → 本来就不在报表里，不计入
    //
    //   注意：41 没分到 ≠ 有问题。Ozon 当天没有 41 时那一整天都不分（见 rebuildClickAllocations
    //   的规则第 2 条），这类订单要靠 ② 用「结算日是否已被逐日统计表覆盖」来放行。
    const adSettledDays = new Map();   // 订单 → 结算日集合
    if (byAccrualMonth) for (const entry of accruals) {
      if ((entry.source || 'ozon') === 'ad_report') continue;
      const posting = entry.unit_number;
      const day = String(entry.date || '').slice(0, 10);
      if (!posting || !day || !withinMonth(day)) continue;
      if (!adSettledDays.has(posting)) adSettledDays.set(posting, new Set());
      adSettledDays.get(posting).add(day);
    }
    const unverified = new Set();
    if (byAccrualMonth) for (const posting of new Set(items.map((row) => row.posting_number))) {
      if (whd.has(posting)) continue;                        // 海外仓不参与投放分摊
      if (shares.has(posting)) continue;                     // 41 已分到这个订单
      const settled = adSettledDays.get(posting);
      if (!settled) continue;                                // 本月没有结算流水，本就不在报表里
      // 结算日全部被逐日统计表覆盖 → 广告已加入；只要有一天没覆盖，就是广告还没进来
      if ([...settled].every((day) => checked.has(day))) continue;
      unverified.add(posting);
    }
    const unverifiedOrderAds = unverified.size;
    const rubReceipts = items.filter((row) => row.receipt_rub != null), cnyReceipts = items.filter((row) => row.receipt_cny != null);
    return { ...base.summary, id: `${base.summary.month}:${key}`, group: key, label, is_group: key !== 'total', orders: items.length,
      normal_orders: items.filter((r) => r.order_type !== 'WHD订单').length, whd_orders: items.filter((r) => r.order_type === 'WHD订单').length,
      income_rub: total(items, 'income_rub'), ozon_fees_rub: total(items, 'ozon_fees_rub'), purchase_cny: total(items, 'purchase_cny'), label_cny: total(items, 'label_cny'),
      advertising_rub: clickAds == null ? null : rounded(orderAds + clickAds), allocated_ad_rub: clickAds,
      order_ad_rub: orderAds, missing_order_advertising: unverifiedOrderAds,
      receipt_rub: completeTotal(items, 'receipt_rub'), receipt_cny: completeTotal(items, 'receipt_cny'),
      known_receipt_rub: rubReceipts.length || !items.length ? total(rubReceipts, 'receipt_rub') : null,
      known_receipt_cny: cnyReceipts.length || !items.length ? total(cnyReceipts, 'receipt_cny') : null,
      missing_receipt_rub: items.length - rubReceipts.length, missing_receipt_cny: items.length - cnyReceipts.length,
      profit_cny: known.length === items.length && !unverifiedOrderAds && (!byAccrualMonth || key !== 'total' || orderAdsChecked && !adsWithoutFinance.size && !unmatched.length && !unallocated.length && !base.summary.pending_rows && !base.summary.unresolved_parents) ? total(known, 'profit_cny') : null,
      known_cost_profit_cny: known.length ? total(known, 'profit_cny') : items.length ? null : 0,
      profit_orders: known.length, profit_excluded_orders: items.length - known.length,
      missing_purchase: items.filter((r) => r.purchase_cny == null).length, missing_metadata: items.filter((r) => r.metadata_missing).length,
      missing_advertising: missingAds, pending_rows: items.filter((r) => r.pending_positive || r.pending_negative).length,
      income_unknown_orders: items.filter((r) => r.income_rub == null).length, low_income_orders: items.filter((r) => r.low_income).length,
      advertising_source: 'performance-daily', business_timezone: timezone,
      unresolved_parents: key === 'total' ? base.summary.unresolved_parents : 0,
    };
  };
  // ⚠ 未匹配广告费的「主单级费用」虚拟行必须在 summarize(rows) 之前追加进 rows，
  //   否则顶部合计（summary.advertising_rub / children 的「其他状态订单」组）不会包含这部分钱。
  // 未匹配广告费（找不到订单 / 订单还在途）→ 追加「主单级费用」虚拟行（与本单号本月已有的主单级行合并）
  if (looseAds.size) {
    const looseRow = new Map(rows.filter((row) => row.loose_month && row.loose_month === month && row.raw_status === 'loose')
      .map((row) => [row.posting_number, row]));
    const byPosting = new Map();
    for (const [key, cents] of looseAds) {
      const [posting_number, m, mode] = key.split('|');
      if (m !== month) continue;
      const slot = byPosting.get(posting_number) || { cpo: 0, cpc: 0, dates: [] };
      if (mode === 'cpc') slot.cpc += cents; else slot.cpo += cents;
      byPosting.set(posting_number, slot);
    }
    const lastDates = new Map();
    for (const entry of unmatched) {
      if (String(entry.date || '').slice(0, 7) !== month) continue;
      const slot = lastDates.get(entry.order_number) || [];
      if (entry.date && !slot.includes(entry.date)) slot.push(entry.date);
      lastDates.set(entry.order_number, slot);
    }
    for (const [posting_number, slot] of byPosting) {
      const cpo = slot.cpo / 100, cpc = slot.cpc / 100, ad = cpo + cpc;
      const existing = looseRow.get(posting_number);
      if (existing) {
        existing.advertising_cpo_rub = rounded((existing.advertising_cpo_rub || 0) + cpo);
        existing.advertising_cpc_rub = rounded((existing.advertising_cpc_rub || 0) + cpc);
        existing.advertising_rub = rounded((existing.advertising_rub || 0) + ad);
        existing.receipt_rub = rounded((existing.receipt_rub || 0) - ad);
        existing.receipt_cny = existing.receipt_cny == null ? null : rounded(existing.receipt_cny - ad * base.summary.exchange_rate);
        existing.platform_net_rub = rounded((existing.platform_net_rub || 0) - ad);
        continue;
      }
      const date = lastDates.get(posting_number)?.slice().sort().pop() || null;
      rows.push({
        posting_number, status: '主单级费用', raw_status: 'loose', ordered_at: date ? `${date}T00:00:00Z` : null,
        settled_date: null, order_settled_date: null, accrual_date: date, order_type: '主单级费用', cancel_reason: '',
        income_rub: null, ozon_fees_rub: null,
        advertising_cpo_rub: cpo, advertising_cpc_rub: cpc, allocated_ad_rub: null, advertising_rub: ad,
        receipt_rub: rounded(-ad), receipt_cny: base.summary.exchange_rate ? rounded(-ad * base.summary.exchange_rate) : null,
        purchase_cny: null, label_cny: null, profit_cny: null, version: 0, margin_pct: null,
        platform_net_rub: rounded(-ad), low_income: false, no_accrual: false, metadata_missing: false,
        pending_positive: false, pending_negative: false, cost_in_month: false, allocation_date: null,
        allocation_order_count: null, advertising_state: 'not_synced', loose_month: month, loose_flows: 1,
      });
    }
  }
  const summary = summarize(rows);
  summary.children = Object.entries(SETTLEMENT_GROUPS).map(([key, label]) => summarize(rows.filter((row) => settlementGroup(row) === key), key, label)).filter((g) => g.group !== 'other' || g.orders);
  summary.unallocated_ad_days = unallocated.length;
  if (byAccrualMonth) {
    summary.order_ad_report_verified = orderAdsChecked;
    summary.unmatched_order_ad_rows = unmatched.length;
    summary.unmatched_order_ad_rub = unmatched.reduce((sum, entry) => sum + entry.cents, 0) / 100;
    summary.loose_ads = [...looseAds.entries()].map(([key, cents]) => {
      const [posting_number, month, mode] = key.split('|');
      return { posting_number, month, mode, cents };
    });
    summary.ad_without_finance_orders = adsWithoutFinance.size;
    summary.ad_without_finance_rub = [...adsWithoutFinance.values()].reduce((sum, cents) => sum + cents, 0) / 100;
  }
  return { ...base, rows, summary, advertising: { configured, timezone, unallocated,
    missing_days: [...new Set(rows.filter((r) => r.allocated_ad_rub == null).map((r) => r.allocation_date).filter(Boolean))] } };
}

const SETTLEMENT_GROUPS = { delivered: '正常签收订单', cancelled: '取消订单', whd: 'WHD订单', other: '其他状态订单' };
function settlementGroup(row) {
  if (row.order_type === 'WHD订单') return 'whd';
  if (row.raw_status === 'delivered') return 'delivered';
  return row.raw_status.startsWith('cancelled') ? 'cancelled' : 'other';
}

export function settlementExceptions(report, group, kind) {
  if (group !== 'total' && !Object.hasOwn(SETTLEMENT_GROUPS, group)) throw fail('未知订单分组');
  if (kind === 'unresolved') {
    if (group !== 'total') throw fail('未匹配流水仅属于月度合计');
    return (report.unresolved || report.pending.filter((entry) => !entry.postings.length)).slice().sort((a, b) => a.date.localeCompare(b.date) || a.accrual_id.localeCompare(b.accrual_id));
  }
  if (kind === 'awaiting') {
    // 待结算：订单已发货、已产生费用，但还没有结算日期（没签收、没货款），所以不进本月报表。
    // 这是分类视图，不是异常——用它让用户能点开看到「哪些单被挡在报表外面」。
    if (group !== 'total') throw fail('待结算订单仅属于月度合计');
    return (report.awaiting || []).slice()
      .sort((a, b) => String(a.ordered_at || '').localeCompare(String(b.ordered_at || '')) || a.posting_number.localeCompare(b.posting_number));
  }
  const filters = {
    receipt_rub: (row) => row.receipt_rub == null,
    receipt_cny: (row) => row.receipt_cny == null,
    pending: (row) => row.pending_positive || row.pending_negative,
    ads: (row) => row.allocated_ad_rub == null,
    order_ads: (row) => row.advertising_rub == null,
    purchase: (row) => row.purchase_cny == null && !row.loose_month,
    metadata: (row) => row.metadata_missing,
  };
  if (!Object.hasOwn(filters, kind)) throw fail('未知核对类型');
  return report.rows.filter((row) => (group === 'total' || settlementGroup(row) === group) && filters[kind](row));
}

export function filterReportRows(rows, params = {}) {
  let postings = null;
  // 空数组 / null 视为「没有批量筛选」，不能当成非法输入拒绝掉（导出与列表请求都会带上这个字段）
  const batchList = params.posting_numbers;
  if (Array.isArray(batchList) ? batchList.length > 0 : batchList !== undefined && batchList !== null) {
    const numbers = batchList;
    if (!Array.isArray(numbers) || !numbers.length || numbers.length > 5000) throw fail('批量订单号须为 1 至 5000 个');
    if (numbers.some((number) => typeof number !== 'string' || number.length > 64 || !/^\d+-\d+-\d+$/.test(number))) throw fail('批量筛选需要完整订单号');
    postings = new Set(numbers);
  }
  const catalog = new Map(REPORT_FIELDS.map((field) => [field.key, field]));
  let rules = [];
  try { rules = typeof params.filters === 'string' ? JSON.parse(params.filters) : params.filters || []; }
  catch { throw fail('筛选条件格式无效'); }
  if (!Array.isArray(rules) || rules.length > 30) throw fail('最多支持30条筛选条件');
  const tests = rules.map((rule) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw fail('筛选条件格式无效');
    const field = catalog.get(rule.field), op = rule.op;
    if (!field || !['empty','not_empty','eq','ne','gt','gte','lt','lte','between','contains','not_contains'].includes(op)) throw fail('筛选字段或操作无效');
    if (op === 'empty' || op === 'not_empty') return (row) => (row[field.key] == null || row[field.key] === '') === (op === 'empty');
    const value = rule.value;
    if (value == null || typeof value === 'boolean' || Array.isArray(value) || typeof value === 'object' || String(value).length > 300) throw fail('筛选值无效');
    if (field.type === 'number') {
      const number = (v) => { if (v === '' || v == null || typeof v === 'boolean' || !Number.isFinite(Number(v)) || Math.abs(Number(v)) > 1e12) throw fail('金额筛选值无效'); return Number(v); };
      const lower = number(value), upper = op === 'between' ? number(rule.value2) : null;
      if (op === 'between' && lower > upper) throw fail('区间下限不能大于上限');
      const compare = { eq: (x) => x === lower, ne: (x) => x !== lower, gt: (x) => x > lower, gte: (x) => x >= lower, lt: (x) => x < lower, lte: (x) => x <= lower, between: (x) => x >= lower && x <= upper }[op];
      if (!compare) throw fail('金额筛选操作无效');
      return (row) => row[field.key] != null && compare(row[field.key]);
    }
    if (field.type === 'date') {
      const valid = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
      if (!valid(value) || op === 'between' && (!valid(rule.value2) || value > rule.value2)) throw fail('日期筛选范围无效');
      const compare = { eq: (s) => s === value, gt: (s) => s > value, gte: (s) => s >= value, lt: (s) => s < value, lte: (s) => s <= value, between: (s) => s >= value && s <= rule.value2 }[op];
      if (!compare) throw fail('日期筛选操作无效');
      return (row) => { const date = field.key === 'ordered_at' ? businessDate(row.ordered_at, 'Asia/Shanghai') : row[field.key]; return date != null && compare(date); };
    }
    const text = String(value).toLocaleLowerCase();
    const compare = { contains: (s) => s.includes(text), not_contains: (s) => !s.includes(text), eq: (s) => s === text, ne: (s) => s !== text }[op];
    if (!compare) throw fail('文本筛选操作无效');
    return (row) => row[field.key] != null && compare(String(row[field.key]).toLocaleLowerCase());
  });
  const search = String(params.search || '').trim().toLowerCase();
  const filtered = rows.filter((row) => (!postings || postings.has(row.posting_number))
    && (!search || row.posting_number.toLowerCase().includes(search))
    && (!params.status || (params.status === 'cancelled' ? row.raw_status.startsWith('cancelled') : row.raw_status === params.status))
    && (!params.order_type || row.order_type === params.order_type) && (params.low_income !== '1' || row.low_income)
    // 主单级费用行（loose_month 有值）挂不到具体订单、也没有结算概念：
    // 既不进「缺采购」，也不进「未结算」
    && (params.missing_cost !== '1' || (row.purchase_cny == null && !row.loose_month))
    && (params.unsettled !== '1' || (row.order_settled_date == null && !row.loose_month))
    && tests.every((test) => test(row)));
  // 不传排序时默认按下单日期倒序（口径：列表最新的单在上面）
  const explicitSort = catalog.has(params.sort);
  const key = explicitSort ? params.sort : 'ordered_at';
  const direction = params.direction === 'desc' ? -1 : params.direction === 'asc' ? 1 : (explicitSort ? 1 : -1);
  return filtered.sort((a, b) => a[key] == null ? (b[key] == null ? 0 : 1) : b[key] == null ? -1
    : direction * (typeof a[key] === 'number' ? a[key] - b[key] : String(a[key]).localeCompare(String(b[key]))));
}
