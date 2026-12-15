const DAY_MS = 86400000;
export const ADVERTISING_TYPES = new Set([3, 4, 19, 23, 33, 41, 49, 54, 87, 130]);
export const STATUS_NAMES = {
  delivered: '已签收', cancelled: '已取消', cancelled_from_split_pending: '已取消',
  delivering: '运输中', awaiting_packaging: '等待备货', awaiting_deliver: '等待发运',
  awaiting_approve: '等待确认', acceptance_in_progress: '接收中', driver_pickup: '等待揽收',
  sent_by_seller: '卖家已发货', arbitrage: '有争议', client_arbitration: '买家争议', returned: '已退货',
};
const CANCELLATION_NAMES = new Map([
  ['Покупатель отказался при вручении: товар не подошел', '买家收货时拒收：商品不合适'],
  ['Покупатель отказался при вручении: недоволен качеством товара', '买家收货时拒收：不满意商品质量'],
  ['Покупатель не забрал заказ', '买家未领取订单'],
  ['Не удалось доставить заказ', '配送失败，未能送达'],
  ['Покупатель отменил заказ: нашел дешевле', '买家取消：找到更便宜的商品'],
  ['Покупатель отменил заказ: не устроил срок доставки', '买家取消：不满意配送时效'],
  ['Покупатель отменил заказ', '买家取消订单'],
]);

export function fail(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export function shanghaiDate(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

// Shanghai's early morning can still be the previous date at Ozon.
export function financialDate(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function monthBounds(month) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(String(month))) throw fail('月份格式应为 YYYY-MM');
  const start = `${month}-01`;
  const next = new Date(`${start}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { start, end: new Date(next.getTime() - DAY_MS).toISOString().slice(0, 10) };
}

export function datesBetween(start, end) {
  const days = [];
  for (let time = Date.parse(`${start}T00:00:00Z`); time <= Date.parse(`${end}T00:00:00Z`); time += DAY_MS) {
    days.push(new Date(time).toISOString().slice(0, 10));
  }
  return days;
}

export function moneyCents(value) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) throw fail('金额必须是最多两位小数的有效数字');
  const result = (Number(match[2]) * 100 + Number((match[3] || '').padEnd(2, '0'))) * (match[1] ? -1 : 1);
  if (!Number.isSafeInteger(result)) throw fail('金额超出支持范围');
  return result;
}
export const rounded = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const rub = (value) => value / 100;
const completePosting = (value) => /^\d+-\d+-\d+$/.test(value || '');
const parentPosting = (value) => /^\d+-\d+$/.test(value || '');
export const parentOf = (value) => String(value || '').split('-').slice(0, 2).join('-');

export function feeTypes(entry) {
  if (entry.non_item_fee) return [Number(entry.non_item_fee.type_id)];
  return (entry.item_fees?.fees || []).flatMap((product) => product.fees.map((fee) => Number(fee.type_id)));
}

function isAcquiringFeeOnly(entry) {
  const types = feeTypes(entry);
  return types.length > 0 && types.every((id) => id === 1);
}

export function isFormalAccrual(entry) {
  return completePosting(entry.unit_number) && !isAcquiringFeeOnly(entry);
}

export function cancellationReason(order) {
  if (!String(order.status || '').startsWith('cancelled')) return null;
  const raw = order.cancellation?.cancel_reason;
  if (!raw) return order.cancel_reason_id != null ? `取消原因待补充（代码 ${order.cancel_reason_id}）` : '取消原因待补充';
  const stage = order.cancellation.cancelled_after_ship;
  return (CANCELLATION_NAMES.get(raw) || raw) + (typeof stage === 'boolean' ? (stage ? '（发货后）' : '（发货前）') : '');
}

export function normalizeOrder(item, schema) {
  const posting = String(item.posting_number || '');
  if (!completePosting(posting)) throw fail('Ozon 返回的订单号无效', 502);
  return {
    posting_number: posting, order_number: String(item.order_number || parentOf(posting)), schema,
    status: item.status || '', substatus: item.substatus || '',
    created_at: item.created_at || null, in_process_at: item.in_process_at || null,
    cancellation: item.cancellation || null, cancel_reason_id: item.cancel_reason_id ?? null,
    products: (item.products || []).map((p) => ({ sku: String(p.sku), offer_id: p.offer_id || '', quantity: Number(p.quantity) || 0 })),
  };
}

export function validateAccrual(entry, date) {
  if (!/^\d+$/.test(String(entry.accrual_id || ''))) throw fail('应计流水缺少有效 ID', 502);
  if (entry.date !== date || entry.total_amount?.currency !== 'RUB') throw fail('应计流水日期或币种与请求不一致', 502);
  moneyCents(entry.total_amount.amount);
  return { ...entry, accrual_id: String(entry.accrual_id), unit_number: String(entry.unit_number || '') };
}

export function buildSettlementReport({ month, accruals, orders, costs = [], settings = {}, defaultRate = null, coverage = null, byAccrualMonth = false }) {
  const { start, end } = monthBounds(month);
  const metadata = new Map(orders.map((o) => [o.posting_number, o]));
  const byParent = new Map();
  for (const order of metadata.values()) {
    const parent = parentOf(order.posting_number);
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(order.posting_number);
  }
  const costMap = new Map(costs.map((c) => [c.posting_number, c]));
  const latest = new Map(), firstSale = new Map(), firstFormal = new Map();
  const rememberFirst = (index, posting, date) => {
    if (!index.has(posting) || date < index.get(posting)) index.set(posting, date);
  };
  const whdPostings = new Set();
  const seen = new Set();
  for (const entry of accruals) {
    if (seen.has(entry.accrual_id)) throw fail('应计流水 ID 重复', 500);
    seen.add(entry.accrual_id);
    if (entry.posting?.delivery_schema === 'Whd') whdPostings.add(entry.unit_number);
    const formal = isFormalAccrual(entry);
    if (formal && entry.date > (latest.get(entry.unit_number) || '')) latest.set(entry.unit_number, entry.date);
    if (!byAccrualMonth) continue;
    const amount = moneyCents(entry.total_amount.amount);
    const children = byParent.get(entry.unit_number);
    const posting = completePosting(entry.unit_number) ? entry.unit_number : children?.length === 1 ? children[0] : null;
    if (posting && entry.posting && amount > 0) rememberFirst(firstSale, posting, entry.date);
    if (formal && amount) {
      const types = feeTypes(entry);
      if (entry.posting || !types.length || !types.every((id) => ADVERTISING_TYPES.has(id))) rememberFirst(firstFormal, entry.unit_number, entry.date);
    }
  }
  const states = new Map();
  const pending = [], shop = [], ledger = [];
  const state = (posting) => {
    if (!states.has(posting)) states.set(posting, { positive: 0, negative: 0, pending_positive: false, pending_non_acquiring_positive: false, pending_negative: false, date: '' });
    return states.get(posting);
  };
  const allocate = (posting, entry, amount, method) => {
    const acc = state(posting);
    acc.positive += Math.max(amount, 0);
    acc.negative += Math.max(-amount, 0);
    if (entry.date > acc.date) acc.date = entry.date;
    const types = entry.posting ? (entry.posting.products || []).flatMap((p) => (p.delivery?.services || []).map((s) => Number(s.type_id))) : feeTypes(entry);
    ledger.push({ posting_number: posting, accrual_id: entry.accrual_id, date: entry.date, amount_rub: rub(amount), method, types: [...new Set(types)] });
  };
  const defer = (entry, amount, postings) => {
    const candidates = [...new Set(postings)];
    pending.push({ accrual_id: entry.accrual_id, date: entry.date, amount_rub: rub(amount), unit_number: entry.unit_number, postings: candidates });
    const acquiringRefund = amount > 0 && !entry.posting && isAcquiringFeeOnly(entry);
    for (const posting of candidates) {
      if (amount > 0) {
        const acc = state(posting);
        acc.pending_positive = true;
        if (!acquiringRefund) acc.pending_non_acquiring_positive = true;
      }
      if (amount < 0) state(posting).pending_negative = true;
    }
  };
  let sourcePositive = 0, sourceNegative = 0;
  for (const entry of accruals) {
    if (entry.date < start || entry.date > end) continue;
    const amount = moneyCents(entry.total_amount.amount);
    sourcePositive += Math.max(amount, 0); sourceNegative += Math.max(-amount, 0);
    const unit = entry.unit_number;
    if (completePosting(unit)) { allocate(unit, entry, amount, '完整订单号'); continue; }
    if (!parentPosting(unit)) {
      const types = feeTypes(entry);
      shop.push({ ...entry, amount_rub: rub(amount), is_advertising: types.length > 0 && types.every((id) => ADVERTISING_TYPES.has(id)) });
      continue;
    }
    const children = byParent.get(unit) || [];
    if (children.length === 1) { allocate(children[0], entry, amount, '唯一主订单号'); continue; }
    const parts = (entry.item_fees?.fees || []).map((part) => ({ sku: String(part.sku), amount: part.fees.reduce((sum, fee) => sum + moneyCents(fee.accrued.amount), 0) }));
    if (!children.length || !parts.length || parts.reduce((sum, p) => sum + p.amount, 0) !== amount || !parts.every((p) => p.amount === 0 || Math.sign(p.amount) === Math.sign(amount))) {
      defer(entry, amount, children); continue;
    }
    let remaining = 0;
    const ambiguous = [];
    for (const part of parts) {
      const candidates = children.filter((id) => (metadata.get(id).products || []).some((p) => String(p.sku) === part.sku));
      if (candidates.length === 1) allocate(candidates[0], entry, part.amount, 'SKU唯一匹配');
      else { remaining += part.amount; ambiguous.push(...(candidates.length ? candidates : children)); }
    }
    if (remaining) defer(entry, remaining, ambiguous);
  }
  const rate = settings.exchange_rate == null ? defaultRate : Number(settings.exchange_rate);
  const validRate = Number.isFinite(rate) && rate > 0 && rate <= 1;
  const rows = [], excluded = [], awaiting = [];
  for (const [posting, sum] of states) {
    const settlement = latest.get(posting) || null;
    const order = metadata.get(posting);
    // 「记账日」= 订单表上的 settled_date（签收入账日 / 取消日），只有订单真正落地才有值。
    // 不能用 settlement（= 最后一笔流水日）：在途单发货时就扣了广告费，流水日期非空，
    // 但订单还没签收，不能算本月订单。
    const booked = order?.settled_date || null;
    // ─────────────── 订单是否进本月的判定（改前必读）───────────────
    // 【业务规则 · 2026-12-11 修正】在途订单（settled_date 为空）一律不进报表。
    //
    //   settled_date 的语义（见 statistics-analysis.js updateSettledFromSales / writeSettledDates）：
    //     · 非取消单 → 该订单首笔正数货款（POSTING）的应计日，也就是「签收入账」那天
    //     · 取消单   → Ozon 后台的取消日
    //     · 在途单   → 两种都没有，settled_date 为空
    //
    //   ⚠ 历史坑：这里曾经写成 `byAccrualMonth ? !sum.date : ...`，月度口径只看「有没有流水日期」，
    //     把 settled_date 完全绕过。结果 4,065 个 delivering（运输中）订单因为「发货时就扣了
    //     广告费/佣金/物流费」而有了 sum.date，被当成 11 月订单拉进报表：
    //        · 订单数 2,645 → 7,382（虚增 4,737）
    //        · 销售额 1,454,370 → 1,454,318（几乎没变，因为它们在途没有货款）
    //        · 广告费 176,003 → 426,097（虚增 250,094，全被在途单背走）
    //        · 毛利 22,303 → null
    //     在途单的价值要等签收才确认，不能凭「发货时扣的费用」就进当月报表。
    //
    //   口径（用户 2026-12-11 定）：
    //     ① **没有结算日期的订单不进报表，单列到「待结算」**（用户原话）。
    //        这类订单已发货、已扣费，但还没签收/没货款，价值未确认。
    //     ② **有结算日期的订单，按 settled_date 归属月份**。落在本月才算本月，
    //        落在 12 月的不进 11 月（即使 11 月已扣广告费，那笔费用在 12 月体现）。
    //        这样每张订单只在一个月出现一次，不会跨月重复，也不会出现「有费用没收入」的半张单。
    if (!booked) {
      // 待结算：用订单自身状态判断，不再依赖流水日期
      awaiting.push({
        posting_number: posting, status: order?.status || '',
        status_name: order?.substatus === 'posting_in_pickup_point' ? '待买家取件' : (STATUS_NAMES[order?.status] || order?.status || '资料待核对'),
        ordered_at: order ? (order.schema === 'fbo' ? (order.created_at || order.in_process_at) : (order.in_process_at || order.created_at)) : null,
        last_accrual_date: sum.date || null,
        income_rub: rub(sum.positive), ozon_fees_rub: rub(sum.negative),
      });
      continue;
    }
    if (booked < start || booked > end) {
      excluded.push({ posting_number: posting, settled_date: booked, income_rub: rub(sum.positive), ozon_fees_rub: rub(sum.negative) });
      continue;
    }
    const cost = costMap.get(posting);
    const isWhd = whdPostings.has(posting) || order?.schema === 'fbo';
    const rawStatus = order?.status || '';
    const closedWithoutSale = rawStatus.startsWith('cancelled') || rawStatus === 'returned';
    // A later fee is not a new cost month, and an open posting's fees do not establish a sale.
    const costMonth = (firstSale.get(posting) || (closedWithoutSale ? firstFormal.get(posting) : null))?.slice(0, 7) ?? null;
    const costInMonth = !isWhd && (!byAccrualMonth || costMonth === month);
    const purchase = !costInMonth ? 0 : cost?.purchase_cny == null ? null : Number(cost.purchase_cny);
    const label = !costInMonth ? 0 : cost?.label_cny == null ? 1.5 : Number(cost.label_cny);
    // A shared acquiring refund is not evidence of a sale on a cancelled posting.
    const pendingIncome = sum.pending_positive && (!rawStatus.startsWith('cancelled') || sum.pending_non_acquiring_positive || !coverage?.complete);
    const income = !sum.positive && pendingIncome ? null : rub(sum.positive);
    const fees = !sum.negative && sum.pending_negative ? null : rub(sum.negative);
    const missingMetadata = !order;
    const profitReady = purchase !== null && validRate && !sum.pending_positive && !sum.pending_negative && !missingMetadata && !!coverage?.complete;
    rows.push({
      posting_number: posting, status: order?.substatus === 'posting_in_pickup_point' ? '待买家取件' : (STATUS_NAMES[rawStatus] || rawStatus || '资料待核对'), raw_status: rawStatus,
      ordered_at: order ? (order.schema === 'fbo' ? (order.created_at || order.in_process_at) : (order.in_process_at || order.created_at)) : null,
      settled_date: settlement, order_type: isWhd ? 'WHD订单' : '正常销售订单',
      ...(byAccrualMonth ? { accrual_date: sum.date, cost_month: isWhd ? null : costMonth, cost_in_month: costInMonth } : {}),
      cancel_reason: order ? cancellationReason(order) : null, purchase_cny: purchase, label_cny: label,
      income_rub: income, ozon_fees_rub: fees, profit_cny: profitReady ? rounded((income - fees) * rate - purchase - label) : null,
      pending_positive: sum.pending_positive, pending_income: pendingIncome, pending_negative: sum.pending_negative, metadata_missing: missingMetadata,
      version: Number(cost?.version || 0), low_income: income !== null && income < 100,
    });
  }
  rows.sort((a, b) => (byAccrualMonth ? a.accrual_date.localeCompare(b.accrual_date) : a.settled_date.localeCompare(b.settled_date)) || a.posting_number.localeCompare(b.posting_number));
  const selected = new Set(rows.map((r) => r.posting_number));
  const sum = (key, items = rows) => items.reduce((total, row) => total + moneyCents(row[key] ?? 0), 0);
  const advertisingAuto = -shop.filter((r) => r.is_advertising).reduce((total, r) => total + moneyCents(r.total_amount.amount), 0);
  const adManual = settings.advertising_amount == null ? null : Number(settings.advertising_amount);
  const adCny = adManual === null ? (validRate ? rounded(rub(advertisingAuto) * rate) : null) : settings.advertising_currency === 'CNY' ? adManual : validRate ? rounded(adManual * rate) : null;
  const adRub = adManual === null ? rub(advertisingAuto) : settings.advertising_currency === 'RUB' ? adManual : validRate ? rounded(adManual / rate) : null;
  const shopOther = shop.filter((r) => !r.is_advertising).reduce((total, r) => total + moneyCents(r.total_amount.amount), 0);
  const shared = pending.filter((p) => p.postings.some((id) => selected.has(id)));
  // ─────────────── 总额校验 ───────────────
  // 每一笔流水**在分配阶段**只会落到 ledger / pending / shop 三者之一，这三者是互斥且穷尽的，
  // 所以对平只在这三者之间做。
  //
  // ⚠ 不要把 excluded / awaiting 算进来：它们不是「流水的落点」，而是**订单的落点**。
  //   excluded / awaiting 里记的是整张订单在区间内所有流水的汇总（income_rub + ozon_fees_rub），
  //   而同一批流水早已逐笔记进 ledger 了。再算一遍就是重复计数，
  //   会稳定地报出「不平」：一条 -2 ₽ 的失败流水 → sourceNegative=200 而 allocated=400。
  //   它们只是给前端展示「这张单为什么没进本月」用的分类视图。
  const positiveOf = (list) => list.reduce((n, r) => n + Math.max(moneyCents(r.amount_rub), 0), 0);
  const negativeOf = (list) => list.reduce((n, r) => n + Math.max(-moneyCents(r.amount_rub), 0), 0);
  const sourceAllocatedPositive = positiveOf(ledger) + positiveOf(pending) + positiveOf(shop);
  const sourceAllocatedNegative = negativeOf(ledger) + negativeOf(pending) + negativeOf(shop);
  if (sourceAllocatedPositive !== sourcePositive || sourceAllocatedNegative !== sourceNegative) throw fail('月度流水未对平，请检查数据', 500);
  const missingPurchase = rows.filter((r) => r.purchase_cny === null).length;
  const missingMetadata = rows.filter((r) => r.metadata_missing).length;
  const unresolved = pending.filter((r) => !r.postings.length || (byAccrualMonth && !r.postings.some((id) => selected.has(id))));
  const ready = rows.length > 0 && validRate && !missingPurchase && !missingMetadata && !shared.length && !unresolved.length && !!coverage?.complete;
  // Exclude the whole uncosted order, not just its missing purchase amount. Explicit zero is maintained.
  const profitRows = rows.filter((r) => r.profit_cny !== null);
  const netRub = rub(sum('income_rub', profitRows) - sum('ozon_fees_rub', profitRows));
  const afterAdvertising = adManual !== null && settings.advertising_currency === 'CNY'
    ? netRub * rate - adManual : (netRub - adRub) * rate;
  const knownProfit = validRate && adCny !== null && coverage?.complete ? rounded(afterAdvertising - rub(sum('purchase_cny', profitRows)) - rub(sum('label_cny', profitRows))) : null;
  return {
    rows, pending, unresolved, shop, excluded, awaiting, ledger,
    summary: {
      month, orders: rows.length, normal_orders: rows.filter((r) => r.order_type === '正常销售订单').length,
      whd_orders: rows.filter((r) => r.order_type === 'WHD订单').length, income_rub: rub(sum('income_rub')), ozon_fees_rub: rub(sum('ozon_fees_rub')),
      purchase_cny: rub(sum('purchase_cny')), label_cny: rub(sum('label_cny')), exchange_rate: validRate ? rate : null,
      advertising_auto_rub: rub(advertisingAuto), advertising_rub: adRub, advertising_cny: adCny, advertising_source: adManual === null ? 'api' : 'manual',
      other_shop_net_rub: rub(shopOther), profit_cny: ready ? knownProfit : null, known_cost_profit_cny: knownProfit,
      profit_orders: profitRows.length, profit_excluded_orders: rows.length - profitRows.length,
      missing_purchase: missingPurchase, missing_metadata: missingMetadata, pending_rows: shared.length,
      unresolved_parents: unresolved.length,
      // 待结算：订单已发货/已扣费，但还没有结算日期（没签收、没货款），不进本月报表
      awaiting_settlement_orders: awaiting.length,
      // 注意：income_rub / ozon_fees_rub 已经是正数，直接相加；reduce 的初始值 0 用了就不要再套 rub()
      // （rub 会除以 100，把已经算好的合计再缩小 100 倍）
      awaiting_settlement_income_rub: rounded(awaiting.reduce((n, r) => n + Number(r.income_rub || 0), 0)),
      awaiting_settlement_fees_rub: rounded(awaiting.reduce((n, r) => n + Number(r.ozon_fees_rub || 0), 0)),
      excluded_other_month_orders: excluded.length,
      low_income_orders: rows.filter((r) => r.low_income).length, income_unknown_orders: rows.filter((r) => r.income_rub === null).length,
      source_positive_rub: rub(sourcePositive), source_negative_rub: rub(sourceNegative), reconciliation_difference_rub: 0,
      latest_formal_cutoff: accruals.reduce((latest, r) => r.date > latest ? r.date : latest, ''), coverage,
      settings_version: Number(settings.version || 0), exchange_rate_override: settings.exchange_rate == null ? null : Number(settings.exchange_rate),
      advertising_amount: adManual, advertising_currency: settings.advertising_currency || 'RUB',
    },
  };
}

export function csvCell(value) {
  const text = value == null ? '' : String(value);
  return `"${(typeof value !== 'number' && /^[=+@\-\t\r]/.test(text) ? "'" : '') + text.replaceAll('"', '""')}"`;
}
