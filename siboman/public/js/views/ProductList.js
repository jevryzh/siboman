window.ProductListView = {
  setup() {
    const products = Vue.ref([]);
    const loading = Vue.ref(false);
    const syncLoading = Vue.ref(false);
    const saveLoading = Vue.ref(false);
    const activeTab = Vue.ref('ALL');
    const search = Vue.ref('');
    const priceFilter = Vue.ref('all'); // all | promo(当前价与划线价不一致) | price_changed(本地价与Ozon价不一致)
    const drawer = Vue.reactive({ visible: false, itemId: '', form: {}, categoryPath: [] });
    const pagination = Vue.reactive({ currentPage: 1, pageSize: 50, total: 0 });
    const statusCounts = Vue.reactive({ ALL: 0 });
    const selectedRows = Vue.ref([]);
    const bulkLoading = Vue.ref(false);
    const bulkStockDialog = Vue.reactive({
      visible: false,
      submitting: false,
      loadingDetails: false,
      warehouseMode: 'default',
      warehouse_id: '',
      warehouseByStore: {},
      target_stock: 0,
      submitNow: false,
      preview: [],
      skipped: 0,
    });
    const bulkPriceDialog = Vue.reactive({
      visible: false,
      submitting: false,
      priceMode: 'value',
      oldPriceMode: 'value',
      newPrice: null,
      newOldPrice: null,
      maxPrice: null,
      rows: [],
    });
    const shops = Vue.ref([]);
    const ALL_STORES = '__all__';
    const CURRENT_STORE = '__current__';
    const storeScope = Vue.ref([CURRENT_STORE]);
    let previousStoreScope = [CURRENT_STORE];

    // v0.3.2: 不用 Vue.computed 缓存 localStorage (localStorage 非响应式).
    // 动态读取; 请求拦截器会自动往请求里注入 store_id.
    const getStoreId = () => String(
      window.getCurrentStoreId ? window.getCurrentStoreId() : (localStorage.getItem('currentStoreId') || ''),
    ).split(',').map((value) => value.trim()).find(Boolean) || '';
    const shopById = (storeId) => shops.value.find((shop) => String(shop.id) === String(storeId)) || null;
    const storeNameById = (storeId) => shopById(storeId)?.name || (storeId ? '未命名店铺' : '当前店铺');
    const activeStoreIds = () => shops.value.map((shop) => String(shop.id || '').trim()).filter(Boolean);
    const storeScopeValues = () => (Array.isArray(storeScope.value) ? storeScope.value : [storeScope.value])
      .map((value) => String(value || '').trim())
      .filter(Boolean);
    const isAllStoresScope = () => storeScopeValues().includes(ALL_STORES);
    const selectedStoreIds = () => {
      const values = storeScopeValues();
      if (values.includes(ALL_STORES)) return activeStoreIds();
      const ids = values.map((value) => value === CURRENT_STORE ? getStoreId() : value).filter(Boolean);
      return [...new Set(ids)];
    };
    const effectiveStoreIdForProduct = (row) => String(row?.store_id || row?.storeId || drawer.form?.store_id || getStoreId() || '').trim();
    const currentStoreName = Vue.computed(() => {
      if (isAllStoresScope()) return `全部店铺 (${activeStoreIds().length})`;
      const ids = selectedStoreIds();
      if (!ids.length) return '未选择店铺';
      if (ids.length === 1) return storeNameById(ids[0]);
      return `已选 ${ids.length} 个店铺`;
    });
    const storeScopeOptions = Vue.computed(() => [
      { label: `全部店铺 (${activeStoreIds().length})`, value: ALL_STORES },
      { label: `当前店铺 · ${storeNameById(getStoreId())}`, value: CURRENT_STORE },
      ...shops.value.map((shop) => ({ label: shop.name || '未命名店铺', value: String(shop.id) })),
    ]);

    const notify = {
      success: (msg) => (window.ElementPlus?.ElMessage || console).success?.(msg),
      warning: (msg) => (window.ElementPlus?.ElMessage || console).warning?.(msg),
      error: (msg) => (window.ElementPlus?.ElMessage || console).error?.(msg),
      // v2.2.9.130：补上 info。之前只声明了三个，代码里调 notify.info 直接抛
      //   TypeError: notify.info is not a function，整段逻辑中断。
      info: (msg) => (window.ElementPlus?.ElMessage || console).info?.(msg) || (window.ElementPlus?.ElMessage || console).success?.(msg),
    };

    const statusTabs = [
      { label: '全部', value: 'ALL' },
      { label: '销售中', value: 'VISIBLE' },
      { label: '准备销售', value: 'READY_TO_SUPPLY' },
      { label: '错误', value: 'FAILED_MODERATION' },
      { label: '待修改', value: 'NEED_ATTENTION' },
      { label: '待审核', value: 'NOT_MODERATED' },
      { label: '商品已下架', value: 'IN_ACTIVE' },
      { label: '归档', value: 'ARCHIVED' },
    ];
    const statusCn = (status) => ({
      ALL: '全部',
      VISIBLE: '销售中',
      READY_TO_SUPPLY: '准备销售',
      NEED_ATTENTION: '待修改',
      NOT_MODERATED: '待审核',
      FAILED_MODERATION: '错误',
      IN_ACTIVE: '商品已下架',
      ARCHIVED: '归档',
    }[status] || '未知状态');
    const statusHint = (status) => ({
      ALL: 'Ozon 商品列表中的全部商品',
      VISIBLE: 'Ozon 前台可见, 可正常售卖',
      READY_TO_SUPPLY: '资料已准备, 待补库存或供货后销售',
      NEED_ATTENTION: 'Ozon 要求补齐资料, 请先查看体检问题',
      NOT_MODERATED: '已提交 Ozon, 正在审核中',
      FAILED_MODERATION: 'Ozon 后台错误/审核失败状态, 先查看失败/体检原因再保存同步',
      IN_ACTIVE: '商品已下架, 可用重新上架恢复',
      ARCHIVED: 'Ozon 商品档案/归档商品',
    }[status] || '未知状态');
    const productStatusLabel = (row) => statusCn(row?.status) || row?.status_name || row?.status || '未知状态';
    const statusCount = (value) => Number(statusCounts[value] || 0);
    const statusTabItems = Vue.computed(() => statusTabs.map((tab) => ({ ...tab, count: statusCount(tab.value) })));
    const selectStatusTab = (value) => {
      activeTab.value = value;
      pagination.currentPage = 1;
      selectedRows.value = [];
      fetchProducts();
    };
    const issueSummary = (row) => {
      const issues = Array.isArray(row.compliance_issues) ? row.compliance_issues.filter(Boolean) : [];
      if (issues.length) return issues.join('；');
      return row.status_name || row.status || '暂无后端返回的详细原因';
    };
    const syncFieldsNote = '保存会先更新本地商品资料，并尝试同步价格和图片到 Ozon；库存和仓库不在这里编辑，请到库存管理处理。';

    const submitWithConflictCheck = async (url, payload, config = {}) => {
      try {
        return await axios.post(url, payload, config);
      } catch (error) {
        const data = error.response?.data || {};
        if (error.response?.status !== 409 || data.code !== 'STOCK_CONFLICT') throw error;
        const conflicts = Array.isArray(data.conflicts) ? data.conflicts : [];
        const details = conflicts.slice(0, 8).map((item) =>
          `${item.offer_id} / 仓${item.warehouse_id}: 原 ${item.expected_stock}，现 ${item.live_stock}，目标 ${item.target_stock}`
        ).join('\n');
        try {
          await window.ElementPlus.ElMessageBox.confirm(
            `${conflicts.length} 条库存已被其他操作修改：\n${details}${conflicts.length > 8 ? '\n…' : ''}\n\n是否以当前目标库存覆盖？`,
            '发现 Ozon 实时库存冲突',
            { type: 'warning', confirmButtonText: '确认覆盖', cancelButtonText: '取消', dangerouslyUseHTMLString: false },
          );
        } catch {
          const cancelled = new Error('已取消覆盖实时库存');
          cancelled.code = 'STOCK_CONFLICT_CANCELLED';
          throw cancelled;
        }
        return axios.post(url, { ...payload, force: true }, config);
      }
    };

    const parseStocks = (row) => {
      const raw = row?.stocks_json;
      if (!raw) return [];
      if (Array.isArray(raw)) return raw;
      try { return JSON.parse(raw); } catch { return []; }
    };
    const stockDisplay = (row) => {
      const stocks = parseStocks(row);
      if (!stocks.length) return Number(row?.stock || 0);
      return stocks.reduce((sum, item) => sum + Number(item.present || 0), 0);
    };
    const warehouseLabel = (source) => {
      const map = { fbs: 'FBS 卖家仓', fbo: 'FBO 官方仓', crossborder: '跨境仓', rfbs: 'RFBS 自发货' };
      return map[String(source || '').toLowerCase()] || String(source || '未知仓');
    };
    const bulkStockDetailCache = new Map();
    const rowStocks = (row) => {
      const detailed = Array.isArray(row?._bulk_stocks) ? row._bulk_stocks : [];
      return detailed.length ? detailed : parseStocks(row);
    };
    const firstStock = (row) => rowStocks(row).find((stock) => Number(stock.warehouse_id) > 0) || null;
    const selectedWarehouseOptions = Vue.computed(() => {
      const map = new Map();
      for (const row of selectedRows.value || []) {
        const storeId = effectiveStoreIdForProduct(row);
        for (const stock of rowStocks(row)) {
          const wid = Number(stock.warehouse_id || 0);
          if (!wid) continue;
          const key = `${storeId}|${wid}`;
          if (map.has(key)) continue;
          map.set(key, {
            value: key,
            store_id: storeId,
            warehouse_id: wid,
            label: `${storeNameById(storeId)} · ${stock.warehouse_name || stock.name || warehouseLabel(stock.source)} / ${wid}${stock.city ? ` · ${stock.city}` : ''}`,
          });
        }
      }
      return Array.from(map.values());
    });
    const selectedStoreWarehouseGroups = Vue.computed(() => {
      const groups = new Map();
      for (const option of selectedWarehouseOptions.value) {
        const storeId = String(option.store_id || '').trim();
        if (!storeId) continue;
        if (!groups.has(storeId)) {
          groups.set(storeId, {
            store_id: storeId,
            store_name: storeNameById(storeId),
            options: [],
          });
        }
        groups.get(storeId).options.push({
          warehouse_id: option.warehouse_id,
          label: option.label.replace(`${storeNameById(storeId)} · `, ''),
        });
      }
      return Array.from(groups.values());
    });

    const initializeWarehouseByStore = () => {
      const next = {};
      for (const group of selectedStoreWarehouseGroups.value) {
        const current = bulkStockDialog.warehouseByStore[group.store_id];
        const valid = group.options.some((item) => Number(item.warehouse_id) === Number(current));
        next[group.store_id] = valid ? Number(current) : Number(group.options[0]?.warehouse_id || 0);
      }
      bulkStockDialog.warehouseByStore = next;
    };

    const buildBulkStockRows = () => {
      const targetStock = Math.floor(Number(bulkStockDialog.target_stock));
      if (!Number.isFinite(targetStock) || targetStock < 0) return [];
      return (selectedRows.value || []).map((row) => {
        const storeId = effectiveStoreIdForProduct(row);
        const stock = bulkStockDialog.warehouseMode === 'specific'
          ? rowStocks(row).find((item) => Number(item.warehouse_id) === Number(bulkStockDialog.warehouseByStore[storeId]))
          : firstStock(row);
        if (!storeId || !stock || !row.offer_id) return null;
        return {
          store_id: storeId,
          store_name: row.store_name || storeNameById(storeId),
          offer_id: row.offer_id,
          product_id: row.product_id,
          warehouse_id: Number(stock.warehouse_id),
          current_stock: Number(stock.present ?? row.stock ?? 0),
          target_stock: targetStock,
          name: row.name,
        };
      }).filter(Boolean);
    };

    const refreshBulkStockPreview = () => {
      bulkStockDialog.preview = buildBulkStockRows();
      bulkStockDialog.skipped = Math.max(0, selectedRows.value.length - bulkStockDialog.preview.length);
    };

    const loadBulkStockDetails = async () => {
      const rows = selectedRows.value || [];
      if (!rows.length) return;
      bulkStockDialog.loadingDetails = true;
      try {
        const tasks = rows.map(async (row) => {
          const storeId = effectiveStoreIdForProduct(row);
          const offerId = String(row.offer_id || '').trim();
          if (!storeId || !offerId) return;
          const key = `${storeId}|${offerId}`;
          if (bulkStockDetailCache.has(key)) {
            row._bulk_stocks = bulkStockDetailCache.get(key);
            return;
          }
          const res = await axios.get('/api/seller/products/stocks/detail', {
            params: { store_id: storeId, offer_id: offerId },
          });
          const stocks = (res.data?.warehouses || [])
            .filter((stock) => Number(stock.warehouse_id) > 0)
            .map((stock) => ({
              warehouse_id: Number(stock.warehouse_id),
              warehouse_name: stock.warehouse_name || stock.name || `WH-${stock.warehouse_id}`,
              name: stock.name || stock.warehouse_name || `WH-${stock.warehouse_id}`,
              source: stock.source || 'fbs',
              city: stock.city || '',
              present: Number(stock.present || 0),
              reserved: Number(stock.reserved || 0),
              has_stock: stock.has_stock !== false,
            }));
          bulkStockDetailCache.set(key, stocks);
          row._bulk_stocks = stocks;
        });
        const results = await Promise.allSettled(tasks);
        const failed = results.filter((result) => result.status === 'rejected').length;
        selectedRows.value = selectedRows.value.slice();
        if (failed) notify.warning(`有 ${failed} 个商品仓库明细读取失败，已用本地缓存兜底`);
      } finally {
        bulkStockDialog.loadingDetails = false;
      }
    };

    // v2.2.9.234：批量改价支持「售价 / 划线价」各自按数值或按比例修改，售价可设最高价上限
    //   - 数值模式：直接设为输入值（留空 = 不改）
    //   - 比例模式：新值 = 当前值 × (1 + pct/100)，pct 可为负（留空 = 不改）
    //   - 最高价：仅作用于售价，计算后若超过则截断到最高价（留空 = 不限）
    //   - 划线价 old_price 仅在有值且大于 0 时提交；售价与划线价都没填则拒绝提交
    const openBulkPriceEditor = () => {
      if (!selectedRows.value.length) return notify.warning('请先勾选要批量改价的商品');
      bulkPriceDialog.rows = selectedRows.value.map((row) => ({
        offer_id: row.offer_id,
        store_id: row.store_id || row.storeId,
        name: row.name || row.offer_id,
        price: Number(row.price || 0),
        old_price: Number(row.old_price || 0),
        currency_code: row.currency_code || 'RUB',
        marketing_seller_price: Number(row.marketing_seller_price || 0),
        selected: true,
      }));
      bulkPriceDialog.priceMode = 'value';   // value | percent
      bulkPriceDialog.oldPriceMode = 'value';
      bulkPriceDialog.newPrice = null;        // 售价数值 / 比例
      bulkPriceDialog.newOldPrice = null;     // 划线价数值 / 比例
      bulkPriceDialog.maxPrice = null;        // 售价最高价上限
      bulkPriceDialog.visible = true;
    };

    // 计算单行目标价（纯函数，便于阅读/测试）
    const computeBulkTargets = (row, opts) => {
      const out = { price: null, old_price: null };
      const cur = Number(row.price || 0);
      const curOld = Number(row.old_price || 0);
      if (opts.newPrice != null && opts.newPrice !== '') {
        const v = Number(opts.newPrice);
        if (Number.isFinite(v)) {
          let p = opts.priceMode === 'percent' ? cur * (1 + v / 100) : v;
          if (opts.maxPrice != null && opts.maxPrice !== '' && Number(opts.maxPrice) > 0) {
            p = Math.min(p, Number(opts.maxPrice));
          }
          out.price = Math.round(p * 100) / 100;
        }
      }
      if (opts.newOldPrice != null && opts.newOldPrice !== '') {
        const v = Number(opts.newOldPrice);
        if (Number.isFinite(v)) {
          const o = opts.oldPriceMode === 'percent' ? curOld * (1 + v / 100) : v;
          out.old_price = Math.round(o * 100) / 100;
        }
      }
      return out;
    };

    const saveBulkPrices = async () => {
      const rows = bulkPriceDialog.rows.filter((r) => r.selected);
      if (!rows.length) return notify.warning('没有勾选要改价的商品');
      const hasPrice = bulkPriceDialog.newPrice != null && bulkPriceDialog.newPrice !== '';
      const hasOld = bulkPriceDialog.newOldPrice != null && bulkPriceDialog.newOldPrice !== '';
      if (!hasPrice && !hasOld) return notify.warning('请至少填写售价或划线价');
      const opts = {
        newPrice: bulkPriceDialog.newPrice,
        priceMode: bulkPriceDialog.priceMode,
        newOldPrice: bulkPriceDialog.newOldPrice,
        oldPriceMode: bulkPriceDialog.oldPriceMode,
        maxPrice: bulkPriceDialog.maxPrice,
      };
      // 计算每行目标值，并做有效性校验
      const payloadRows = [];
      for (const r of rows) {
        const t = computeBulkTargets(r, opts);
        if (t.price != null && t.price <= 0) return notify.warning(`${r.offer_id} 计算后的售价 ≤ 0，请检查输入`);
        if (t.old_price != null && t.old_price < 0) return notify.warning(`${r.offer_id} 计算后的划线价为负，请检查输入`);
        if (t.price == null && t.old_price == null) continue;
        payloadRows.push({ ...r, target: t });
      }
      if (!payloadRows.length) return notify.warning('所选商品均无有效改价值');
      bulkPriceDialog.submitting = true;
      try {
        // 按店铺分组，每店一次 import/prices 批量提交（跨店铺同 SKU 价格统一）
        const groups = payloadRows.reduce((map, row) => {
          if (!map.has(row.store_id)) map.set(row.store_id, []);
          map.get(row.store_id).push(row);
          return map;
        }, new Map());
        let succeeded = 0;
        const errors = [];
        for (const [storeId, items] of groups.entries()) {
          try {
            const res = await axios.post('/api/seller/products/prices/bulk', {
              store_id: storeId,
              prices: items.map((r) => ({
                offer_id: r.offer_id,
                // 没算出售价的行：沿用当前售价（服务端要求 price 必填）
                price: r.target.price != null ? r.target.price : r.price,
                ...(r.target.old_price != null ? { old_price: r.target.old_price } : {}),
                currency_code: r.currency_code,
              })),
            });
            succeeded += Number(res.data?.succeeded || items.length);
            if (res.data?.errors?.length) errors.push(...res.data.errors.map((e) => `${e.offer_id}: ${e.message}`));
          } catch (e) {
            errors.push(`${storeId.slice(0, 8)}: ${e.response?.data?.error || e.message}`);
          }
        }
        if (errors.length) notify.warning(`批量改价部分完成：成功 ${succeeded} 个，失败 ${errors.length} 个。${errors.slice(0, 3).join('；')}`);
        else notify.success(`批量改价完成：${succeeded} 个商品已提交 Ozon`);
        bulkPriceDialog.visible = false;
        await fetchProducts();
      } finally {
        bulkPriceDialog.submitting = false;
      }
    };

    const openBulkStockEditor = async () => {
      if (!selectedRows.value.length) return notify.warning('请先勾选要批量修改库存的商品');
      bulkStockDialog.warehouseMode = 'default';
      bulkStockDialog.warehouseByStore = {};
      bulkStockDialog.target_stock = 0;
      bulkStockDialog.submitNow = false;
      bulkStockDialog.visible = true;
      await loadBulkStockDetails();
      initializeWarehouseByStore();
      bulkStockDialog.warehouse_id = selectedWarehouseOptions.value[0]?.value || '';
      refreshBulkStockPreview();
    };

    const saveBulkStockDrafts = async () => {
      const rows = buildBulkStockRows();
      if (!rows.length) return notify.warning('所选商品没有可用仓库，或目标库存无效');
      bulkStockDialog.submitting = true;
      try {
        const groups = rows.reduce((map, row) => {
          if (!map.has(row.store_id)) map.set(row.store_id, []);
          map.get(row.store_id).push(row);
          return map;
        }, new Map());
        let saved = 0;
        let submitted = 0;
        let succeeded = 0;
        let failed = 0;
        const errors = [];
        for (const [storeId, stocks] of groups.entries()) {
          try {
            const saveRes = await axios.post('/api/seller/stocks/save-draft', { store_id: storeId, stocks });
            saved += Number(saveRes.data.saved || 0);
            const savedIds = (saveRes.data.items || []).map((item) => item.id).filter(Boolean);
            if (bulkStockDialog.submitNow && savedIds.length) {
              const submitRes = await submitWithConflictCheck('/api/seller/products/stocks/bulk', {
                store_id: storeId,
                ids: savedIds,
              }, { validateStatus: (status) => status === 200 || status === 207 });
              submitted += Number(submitRes.data.submitted || 0);
              succeeded += Number(submitRes.data.succeeded || 0);
              failed += Number(submitRes.data.failed || 0);
              if (Array.isArray(submitRes.data.errors)) errors.push(...submitRes.data.errors.map((err) => ({ ...err, store_name: storeNameById(storeId) })));
            }
          } catch (e) {
            if (e.code === 'STOCK_CONFLICT_CANCELLED') throw e;
            errors.push({ store_name: storeNameById(storeId), error: e.response?.data?.error || e.message });
          }
        }
        const skippedText = bulkStockDialog.skipped ? `，跳过 ${bulkStockDialog.skipped} 个无仓库商品` : '';
        if (bulkStockDialog.submitNow) {
          const message = `提交 ${submitted} 条：成功 ${succeeded}，失败 ${failed}${skippedText}`;
          if (failed || errors.length) notify.warning(message);
          else notify.success(message);
        } else {
          const message = `已保存 ${saved} 条库存草稿${skippedText}`;
          if (errors.length) notify.warning(`${message}，部分店铺失败`);
          else notify.success(message);
        }
        if (errors.length) console.warn('[ProductBulkStock]', errors);
        bulkStockDialog.visible = false;
        selectedRows.value = [];
        await fetchProducts();
      } catch (e) {
        if (e.code !== 'STOCK_CONFLICT_CANCELLED') notify.error('批量修改库存失败: ' + (e.response?.data?.error || e.message));
      } finally {
        bulkStockDialog.submitting = false;
      }
    };

    const fetchShops = async () => {
      try {
        const res = await axios.get('/api/seller/shops');
        shops.value = (res.data?.shops || []).filter((shop) => shop.active !== false);
        if (!storeScopeValues().length) storeScope.value = [CURRENT_STORE];
      } catch (e) {
        notify.warning('店铺列表读取失败: ' + (e.response?.data?.error || e.message));
      }
    };

    const fetchProducts = async () => {
      const storeIds = selectedStoreIds();
      if (!storeIds.length) return;
      loading.value = true;
      try {
        const aggregateStoreMode = isAllStoresScope() || storeIds.length > 1;
        const limit = aggregateStoreMode ? Math.min(200, Math.max(pagination.pageSize, 50)) : pagination.pageSize;
        const offset = aggregateStoreMode ? 0 : (pagination.currentPage - 1) * pagination.pageSize;
        const results = await Promise.allSettled(storeIds.map((sid) => axios.post('/api/seller/products', {
          visibility: activeTab.value,
          store_id: sid,
          search: search.value,
          price_filter: priceFilter.value,
          limit,
          offset,
        }).then((res) => ({ sid, data: res.data }))));
        const rows = [];
        let total = 0;
        const mergedCounts = { ALL: 0 };
        const failures = [];
        for (const result of results) {
          if (result.status !== 'fulfilled') {
            failures.push(result.reason?.response?.data?.error || result.reason?.message || '未知错误');
            continue;
          }
          const { sid, data } = result.value;
          const storeName = storeNameById(sid);
          rows.push(...(data.items || []).map((row) => ({ ...row, store_id: sid, store_name: storeName })));
          total += Number(data.total || 0);
          for (const [key, value] of Object.entries(data.status_counts || {})) {
            mergedCounts[key] = Number(mergedCounts[key] || 0) + Number(value || 0);
          }
        }
        rows.sort((a, b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0));
        // v2.2.9.102 双保险：促销筛选时前端再过滤一次，绝不让活动价为空的商品出现在结果里
        const visibleRows = priceFilter.value === 'promo'
          ? rows.filter((row) => row.marketing_seller_price && Number(row.marketing_seller_price) > 0 && Number(row.marketing_seller_price) !== Number(row.price))
          : rows;
        products.value = aggregateStoreMode
          ? visibleRows.slice((pagination.currentPage - 1) * pagination.pageSize, pagination.currentPage * pagination.pageSize)
          : visibleRows;
        if (priceFilter.value === 'promo') pagination.total = visibleRows.length;
        else pagination.total = total;
        Object.assign(statusCounts, { ALL: 0 }, mergedCounts);
        if (failures.length) notify.warning(`部分店铺读取失败：${failures.slice(0, 2).join('；')}`);
      } catch (e) {
        notify.error('获取列表失败: ' + (e.response?.data?.error || e.message));
      } finally {
        loading.value = false;
      }
    };

    const handleSyncAll = async () => {
      const sid = getStoreId();
      if (!sid) return notify.warning('请先选择店铺');
      syncLoading.value = true;
      try {
        const res = await axios.post('/api/seller/products/sync-all', { store_id: sid }, { timeout: 300000 });
        notify.success(`同步成功：${res.data.count} 个 SKU 落库`);
        pagination.currentPage = 1;
        await fetchProducts();
      } catch (e) {
        notify.error('同步失败: ' + (e.response?.data?.error || e.message));
      } finally {
        syncLoading.value = false;
      }
    };

    const normalizeCategoryFields = (form) => {
      const readonly = form.category_readonly || {};
      const categoryId = Number(form.description_category_id || readonly.description_category_id || 0);
      const typeId = Number(form.type_id || readonly.type_id || 0);
      if (categoryId > 0) form.description_category_id = categoryId;
      if (typeId > 0) form.type_id = typeId;
      if (!form.category_name) {
        form.category_name = readonly.category_name || form.category_display || (categoryId > 0 ? `Ozon 类目 ${categoryId}` : '');
      }
      form.category_path = form.category_path || form.category_name || '';
      return form;
    };

    const editProduct = (row) => {
      drawer.itemId = row.offer_id;
      drawer.form = JSON.parse(JSON.stringify(row));
      normalizeCategoryFields(drawer.form);
      for (const key of ['price', 'old_price', 'min_price', 'purchase_price_cny', 'weight', 'width', 'depth', 'height']) {
        const value = drawer.form[key];
        drawer.form[key] = value === null || value === undefined || value === '' ? null : Number(value);
      }
      if (!Array.isArray(drawer.form.images)) {
        try { drawer.form.images = JSON.parse(drawer.form.images || '[]'); } catch { drawer.form.images = []; }
      }
      drawer.categoryPath = [];
      drawer.visible = true;
      if (categoryTreeLoaded.value) syncCategoryPathFromForm();
      else ensureCategoryTree(true);
    };

    // v0.3.5 类目三级 cascader
    const categoryTree = Vue.ref([]);
    const categoryTreeLoaded = Vue.ref(false);
    const categoryLoading = Vue.ref(false);
    const categoryNodeByKey = new Map();
    const makeCategoryKey = (node, indexPath, inheritedCategoryId = 0) => {
      const categoryId = Number(node.description_category_id || 0);
      const typeId = Number(node.type_id || 0);
      if (typeId > 0) return `type:${typeId}`;
      if (categoryId > 0 || inheritedCategoryId > 0) return `cat:${categoryId || inheritedCategoryId}`;
      return `name:${indexPath.join('.')}:${node.category_name || node.type_name || 'unknown'}`;
    };
    const syncCategoryPathFromForm = () => {
      if (!categoryTreeLoaded.value) return;
      normalizeCategoryFields(drawer.form);
      const categoryId = Number(drawer.form.description_category_id || drawer.form.category_readonly?.description_category_id || 0);
      const typeId = Number(drawer.form.type_id || drawer.form.category_readonly?.type_id || 0);
      const currentName = String(drawer.form.category_name || drawer.form.category_readonly?.category_name || '').trim();
      let foundPath = [];
      const walk = (nodes, path = []) => {
        for (const node of nodes || []) {
          const nextPath = [...path, node.category_key];
          if ((typeId > 0 && Number(node.type_id || 0) === typeId)
            || (!typeId && categoryId > 0 && Number(node.description_category_id || 0) === categoryId)
            || (!categoryId && currentName && node.category_name === currentName)) {
            foundPath = nextPath;
            return true;
          }
          if (walk(node.children || [], nextPath)) return true;
        }
        return false;
      };
      walk(categoryTree.value);
      drawer.categoryPath = foundPath;
      if (foundPath.length) onCategoryChange(foundPath);
    };
    const ensureCategoryTree = async (visible) => {
      if (categoryTreeLoaded.value || !visible) return;
      categoryLoading.value = true;
      try {
        const r = await axios.post('/api/seller/categories/tree', { store_id: getStoreId() });
        const raw = r.data?.data?.result || [];
        categoryNodeByKey.clear();
        const clean = (nodes, indexPath = [], inherited = {}) => (nodes || []).map((n, index) => {
          const nextIndexPath = [...indexPath, index];
          const label = n.category_name_zh || n.category_name || n.type_name || '未命名类目';
          const ownCategoryId = Number(n.description_category_id || 0) || 0;
          const ownTypeId = Number(n.type_id || 0) || 0;
          const inheritedCategoryId = ownCategoryId || Number(inherited.description_category_id || 0) || null;
          const inheritedCategoryName = n.category_name || inherited.category_name || '';
          const categoryKey = makeCategoryKey(n, nextIndexPath, inheritedCategoryId);
          const node = {
            label,
            category_key: categoryKey,
            category_name: n.category_name || inheritedCategoryName || label,
            category_name_zh: n.category_name_zh || label,
            description_category_id: inheritedCategoryId,
            type_id: ownTypeId || null,
            children: n.children && n.children.length ? clean(n.children, nextIndexPath, {
              description_category_id: inheritedCategoryId,
              category_name: inheritedCategoryName || label,
            }) : undefined,
          };
          categoryNodeByKey.set(categoryKey, node);
          return node;
        });
        categoryTree.value = clean(raw);
        categoryTreeLoaded.value = true;
        syncCategoryPathFromForm();
      } catch (e) {
        notify.error('加载类目树失败: ' + (e.response?.data?.error || e.message));
      } finally {
        categoryLoading.value = false;
      }
    };
    const onCategoryChange = (path) => {
      if (Array.isArray(path) && path.length) {
        const selected = categoryNodeByKey.get(path[path.length - 1]);
        const names = path.map((key) => categoryNodeByKey.get(key)?.label).filter(Boolean);
        drawer.form.category_name = selected?.category_name || names[names.length - 1] || '';
        drawer.form.category_path = names.join(' / ');
        if (selected?.description_category_id) drawer.form.description_category_id = selected.description_category_id;
        if (selected?.type_id) drawer.form.type_id = selected.type_id;
      }
    };
    const currentCategoryText = Vue.computed(() => {
      const categoryId = Number(drawer.form.description_category_id || drawer.form.category_readonly?.description_category_id || 0);
      return drawer.form.category_path
        || drawer.form.category_name
        || drawer.form.category_readonly?.category_name
        || drawer.form.category_display
        || (categoryId > 0 ? `Ozon 类目 ${categoryId}` : '未设置');
    });
    const categoryPathMissing = Vue.computed(() => (
      drawer.visible
      && Number(drawer.form.description_category_id || drawer.form.category_readonly?.description_category_id || 0) > 0
      && categoryTreeLoaded.value
      && !drawer.categoryPath.length
    ));

    // v0.3.4 图片工具
    const allPreviewList = () => {
      const imgs = Array.isArray(drawer.form.images) ? drawer.form.images : [];
      return imgs.length ? imgs : (drawer.form.image ? [drawer.form.image] : []);
    };
    const productPreviewList = (row) => {
      const images = Array.isArray(row.images) ? row.images : [];
      const list = [row.image, ...images].filter(Boolean);
      return Array.from(new Set(list));
    };
    const uploadImage = async (opts, mode) => {
      const fd = new FormData();
      fd.append('file', opts.file);
      try {
        const res = await axios.post('/api/upload', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
        const url = res.data.url;
        if (mode === 'primary') {
          drawer.form.image = url;
          notify.success('主图已替换 (记得保存)');
        } else {
          if (!Array.isArray(drawer.form.images)) drawer.form.images = [];
          drawer.form.images.push(url);
          notify.success('副图已上传 (记得保存)');
        }
      } catch (e) {
        notify.error('上传失败: ' + (e.response?.data?.error || e.message));
      }
    };
    const removeGalleryImage = (i) => {
      drawer.form.images.splice(i, 1);
    };

    // v0.3.4 AI 增强能力
    const aiImageLoading = Vue.ref(false);
    const aiFillLoading = Vue.ref(false);
    const aiPriceLoading = Vue.ref(false);
    const aiRefineImage = async () => {
      if (!drawer.form.image) return notify.warning('请先上传主图');
      aiImageLoading.value = true;
      try {
        const res = await axios.post('/api/seller/images/generate', {
          store_id: getStoreId(),
          image: drawer.form.image,
          prompt: '保持商品主体、颜色、结构和全部细节不变，去除画面杂物，替换为纯白背景，增强清晰度与真实质感，生成适合 Ozon 商品主图的专业电商摄影图。',
          aspectRatio: '1:1',
          n: 1,
          scenePreset: '商品主图优化',
        });
        const generated = res.data?.data?.images?.[0];
        if (!generated) throw new Error('AI 服务未返回图片');
        drawer.form.image = generated;
        notify.success('AI 已生成优化主图，保存商品后同步至 Ozon');
      } catch (e) { notify.error('AI 改图失败: ' + (e.response?.data?.error || e.message)); }
      finally { aiImageLoading.value = false; }
    };
    const aiFillProduct = async () => {
      if (!drawer.form.name) return notify.warning('请先填商品名称');
      aiFillLoading.value = true;
      try {
        const res = await axios.post('/api/ai/analyze', { store_id: getStoreId(), title: drawer.form.name });
        const d = res.data?.data || {};
        if (d.brand && !drawer.form.brand) drawer.form.brand = d.brand;
        if (d.description) drawer.form.description = d.description;
        if (d.category_name && !drawer.form.category_name) drawer.form.category_name = d.category_name;
        notify.success('AI 已填充可用字段');
      } catch (e) { notify.error('AI 填充失败: ' + (e.response?.data?.error || e.message)); }
      finally { aiFillLoading.value = false; }
    };
    const aiPricing = async () => {
      aiPriceLoading.value = true;
      try {
        const res = await axios.post('/api/ai/pricing', {
          store_id: getStoreId(),
          offer_id: drawer.form.offer_id,
          name: drawer.form.name,
          weight: drawer.form.weight,
        });
        const d = res.data?.data || {};
        if (d.suggested_price) drawer.form.price = d.suggested_price;
        if (d.min_price) drawer.form.min_price = d.min_price;
        notify.success('AI 建议价格已填入');
      } catch (e) { notify.error('AI 核价失败: ' + (e.response?.data?.error || e.message)); }
      finally { aiPriceLoading.value = false; }
    };

    // v0.3.3 归档 / 上架 (调 Ozon /v1/product/archive|unarchive)
    const archiveProduct = async (row) => {
      try {
        await window.ElementPlus.ElMessageBox.confirm(
          `确定归档商品「${row.name || row.offer_id}」？归档会调用 Ozon archive 接口, 前台不可见, 可再上架恢复。`,
          '归档确认',
          { confirmButtonText: '确定归档', cancelButtonText: '取消', type: 'warning' },
        );
      } catch { return; }
      try {
        await axios.post('/api/seller/products/archive', {
          store_id: effectiveStoreIdForProduct(row),
          offer_id: [row.offer_id],
        });
        notify.success('归档成功, 本地状态已同步');
        fetchProducts();
      } catch (e) {
        notify.error('归档失败: ' + (e.response?.data?.payload?.message || e.response?.data?.error || e.message));
      }
    };
    const unarchiveProduct = async (row) => {
      try {
        await window.ElementPlus.ElMessageBox.confirm(
          `确定重新上架「${row.name || row.offer_id}」？这里仅恢复归档商品可见性, 不会新建商品。`,
          '重新上架确认',
          { confirmButtonText: '确认上架', cancelButtonText: '取消', type: 'warning' },
        );
      } catch { return; }
      try {
        await axios.post('/api/seller/products/unarchive', {
          store_id: effectiveStoreIdForProduct(row),
          offer_id: [row.offer_id],
        });
        notify.success('已上架, 本地状态已同步');
        fetchProducts();
      } catch (e) {
        notify.error('上架失败: ' + (e.response?.data?.payload?.message || e.response?.data?.error || e.message));
      }
    };

    const saveProduct = async () => {
      saveLoading.value = true;
      try {
        const response = await axios.patch(`/api/seller/products/${encodeURIComponent(drawer.itemId)}/full-update`, {
          ...drawer.form,
          store_id: effectiveStoreIdForProduct(drawer.form),
        });
        if (response.data?.success) notify.success('商品资料已保存，价格和图片已提交 Ozon');
        else notify.warning((response.data?.errors || []).join('；') || '本地资料已保存，部分 Ozon 同步失败');
        drawer.visible = false;
        await fetchProducts();
      } catch (e) {
        notify.error('同步失败: ' + (e.response?.data?.error || e.message));
      } finally {
        saveLoading.value = false;
      }
    };

    const onPageChange = () => fetchProducts();
    const onSizeChange = () => { pagination.currentPage = 1; fetchProducts(); };
    const onTabChange = () => { pagination.currentPage = 1; fetchProducts(); };
    const onSearch = () => { pagination.currentPage = 1; fetchProducts(); };
    // v2.2.9.102 (fix): el-select @change 时 v-model 可能尚未同步（读到旧值导致筛选不生效）。
    //   显式接收 change 事件的选中值并立即赋值，再刷新列表。
    const onPriceFilterChange = (val) => { priceFilter.value = val === undefined ? priceFilter.value : val; pagination.currentPage = 1; fetchProducts(); };
    let searchTimer = null;
    const onSearchInput = () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(onSearch, 400);
    };

    const copyOfferId = async (offerId) => {
      try {
        await navigator.clipboard.writeText(String(offerId || ''));
        notify.success('货号已复制');
      } catch {
        notify.warning('复制失败，请手动复制');
      }
    };
    // 拼 Ozon 前台商品链接：优先 sku（数字商品 ID），无 sku 时从货号里提取数字段兜底
    const productFrontUrl = (row) => {
      const sku = String(row?.sku || '').trim();
      if (/^\d+$/.test(sku)) return `https://www.ozon.ru/product/${sku}/`;
      const offer = String(row?.offer_id || row?.sourceSku || '').trim();
      const digits = offer.match(/\d{6,}/);
      if (digits) return `https://www.ozon.ru/product/${digits[0]}/`;
      return `https://www.ozon.ru/search/?text=${encodeURIComponent(offer || row?.name || '')}`;
    };
    const handleProductAction = ({ action, row }) => {
      if (action === 'edit') return editProduct(row);
      if (action === 'archive') return archiveProduct(row);
      if (action === 'unarchive') return unarchiveProduct(row);
    };

    const onSelectionChange = (rows) => { selectedRows.value = rows || []; };
    const bulkArchive = async () => {
      const candidates = selectedRows.value.filter((row) => row.status !== 'IN_ACTIVE' && row.offer_id);
      if (!selectedRows.value.length) return notify.warning('请先选择商品');
      if (!candidates.length) return notify.warning('所选商品都已下架或已归档');
      if (candidates.length > 100) return notify.warning('单次最多处理 100 个商品');
      try {
        await window.ElementPlus.ElMessageBox.confirm(
          `确定归档选中的 ${candidates.length} 个商品？归档会调用 Ozon 商品 archive 接口，前台不可见，可再上架恢复。`,
          '批量归档商品确认',
          { confirmButtonText: '确定归档', cancelButtonText: '取消', type: 'warning' },
        );
      } catch { return; }
      bulkLoading.value = true;
      try {
        const groups = candidates.reduce((map, row) => {
          const storeId = effectiveStoreIdForProduct(row);
          if (!storeId) return map;
          if (!map.has(storeId)) map.set(storeId, []);
          map.get(storeId).push(row.offer_id);
          return map;
        }, new Map());
        let archived = 0;
        const errors = [];
        for (const [storeId, offerIds] of groups.entries()) {
          try {
            await axios.post('/api/seller/products/archive', {
              store_id: storeId,
              offer_id: offerIds,
            });
            archived += offerIds.length;
          } catch (e) {
            errors.push(`${storeNameById(storeId)}: ${e.response?.data?.error || e.message}`);
          }
        }
        if (errors.length) notify.warning(`已归档 ${archived} 个商品，失败 ${errors.length} 个店铺`);
        else notify.success(`已归档 ${archived} 个商品`);
        selectedRows.value = [];
        await fetchProducts();
        if (errors.length) console.warn('[ProductBulkArchive]', errors);
      } catch (e) {
        notify.error('批量归档失败: ' + (e.response?.data?.error || e.message));
      } finally { bulkLoading.value = false; }
    };

    const exportCsv = async () => {
      if (!pagination.total) return notify.warning('当前筛选条件没有可导出的商品');
      try {
        const response = await axios.post('/api/seller/products/export', {
          store_id: selectedStoreIds()[0] || getStoreId(), visibility: activeTab.value, search: search.value,
        }, { responseType: 'blob', timeout: 120000 });
        const url = URL.createObjectURL(response.data);
        const a = document.createElement('a');
        a.href = url;
        a.download = `ozon-products-${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
      } catch (e) {
        notify.error('导出失败: ' + (e.response?.data?.error || e.message));
      }
    };

    // 店铺切换: 重置分页 + 清空数据 + 拉新店铺
    const onShopChanged = () => {
      pagination.currentPage = 1;
      products.value = [];
      pagination.total = 0;
      selectedRows.value = [];
      fetchProducts();
    };
    const onStoreScopeChange = (value = storeScope.value) => {
      const incoming = (Array.isArray(value) ? value : [value]).map((item) => String(item || '').trim()).filter(Boolean);
      const hadAll = previousStoreScope.includes(ALL_STORES);
      const hasAll = incoming.includes(ALL_STORES);
      let normalized = incoming;
      if (hasAll && (!hadAll || incoming.length === 1)) {
        normalized = [ALL_STORES];
      } else if (hasAll) {
        normalized = incoming.filter((item) => item !== ALL_STORES);
      }
      if (!normalized.length) normalized = [CURRENT_STORE];
      storeScope.value = [...new Set(normalized)];
      previousStoreScope = storeScope.value.slice();
      pagination.currentPage = 1;
      selectedRows.value = [];
      products.value = [];
      pagination.total = 0;
      fetchProducts();
    };
    window.addEventListener('shop-changed', onShopChanged);
    Vue.onBeforeUnmount(() => {
      clearTimeout(searchTimer);
      stopFollowPoll();
      window.removeEventListener('shop-changed', onShopChanged);
    });

    // ===== v2.2.9.126 被跟卖商品 =====
    // 数据来源：插件「巡查跟卖」采集（Ozon 商品卡片上的其他卖家报价）→ ozon_follow_sellers 表。
    // 服务端 /api/ozon/followed-products 按 offer_id 聚合，并关联 app_products 补主图/名称/我的售价。
    const follow = Vue.reactive({
      visible: false, loading: false, collecting: false,
      items: [], total: 0, page: 1, pageSize: 50,
      q: '', storeName: '', minFollowers: 1,
      summary: { products: 0, followers: 0, scanned_at: null, excluded_followers: 0, class_counts: { lower: 0, not_lower: 0, unknown: 0 } },
      stores: [],
      // v1.5：排除店铺（卖家名）—— 把自己店群剔掉，免得自家店被算成跟卖。
      //        存 localStorage，免得每次重开都重填。
      excludeSellers: (() => { try { return localStorage.getItem('followExcludeSellers') || ''; } catch (_e) { return ''; } })(),
      priceClass: 'all',
      // v2.2.9.132 批次：默认只看最新一次查询的结果，可切「全部」
      batch: (() => { try { return localStorage.getItem('followBatchMode') || 'latest'; } catch (_e) { return 'latest'; } })(),
      selected: [],        // v2.2.9.133 批量删除用
      deleting: false,
      // v2.2.9.136 是否同时查「变体 SKU」——默认关闭。
      //   查变体需要把奥森标签页导航到商品页，会额外产生浏览/请求，用户担心影响销量，故默认不开。
      queryVariants: (() => { try { return localStorage.getItem('followQueryVariants') === '1'; } catch (_e) { return false; } })(),
      batchId: '',       // v2.2.9.145 列表当前实际显示的那个批次，导出/复制要锁到同一批
      // v2.2.9.127 定向查询：批量粘贴 SKU/货号，只查这些商品，不整店跑
      batchText: '', batchBusy: false,
      jobId: '', jobStatus: '', jobPhase: '', jobProcessed: 0, jobTotal: 0,
    });
    // v1.5 缩略图悬浮放大（列表图太小看不清；不依赖任何组件库）
    const zoom = Vue.reactive({ visible: false, src: '', title: '', x: 0, y: 0 });
    const moveZoom = (ev) => {
      const SIZE = 320, PAD = 16;
      let x = Number(ev?.clientX || 0) + PAD;
      let y = Number(ev?.clientY || 0) + PAD;
      if (x + SIZE > window.innerWidth - 8) x = Number(ev?.clientX || 0) - SIZE - PAD;
      if (y + SIZE > window.innerHeight - 8) y = Math.max(8, window.innerHeight - SIZE - 8);
      zoom.x = Math.max(8, x);
      zoom.y = Math.max(8, y);
    };
    const showZoom = (src, title, ev) => {
      if (!src) return;
      zoom.src = String(src);
      zoom.title = title || '';
      zoom.visible = true;
      moveZoom(ev);
    };
    const hideZoom = () => { zoom.visible = false; };

    const followerDrawer = Vue.reactive({
      visible: false, offerId: '', name: '', loading: false, items: [],
      // v1.5：排除标记 / 比我低标记 / 我的价
      myPrice: null, myCurrency: '', myPriceRub: null, rubCnyRate: null,
      myPriceSource: '', listPriceText: '',
      selected: [], deleting: false,   // v2.2.9.133
      variantSkus: [],                 // v2.2.9.138 该卡片的变体 SKU 清单
      rivalMin: null, rivalCurrency: '',
      excludedCount: 0, lowerCount: 0, hideExcluded: false, onlyLower: false,
    });
    // v2.2.9.149 CSV 必须转义：之前直接 join(',')，而价格是 "28,62 ¥"（逗号小数），
    //   会把一列拆成两列，导出的表整个错位。
    const csvCell = (v) => {
      const t = String(v == null ? '' : v);
      return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const parsePriceText = (s) => {
      if (!s) return 0;
      const n = String(s).replace(/[^\d.,]/g, '').replace(/\s/g, '').replace(',', '.');
      return parseFloat(n) || 0;
    };
    const fmtTime = (s) => {
      if (!s) return '-';
      try {
        const d = new Date(s);
        if (Number.isNaN(d.getTime())) return String(s);
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
      } catch { return String(s); }
    };
    const loadFollowed = async (resetPage = false) => {
      if (resetPage) follow.page = 1;
      follow.loading = true;
      try {
        const res = await axios.get('/api/ozon/followed-products', {
          params: {
            page: follow.page,
            page_size: follow.pageSize,
            q: follow.q || undefined,
            store_name: follow.storeName || undefined,
            min_followers: follow.minFollowers || 1,
            exclude_sellers: follow.excludeSellers || undefined,
            price_class: follow.priceClass || 'all',
            batch: follow.batch || 'latest',
          },
        });
        follow.items = res.data?.items || [];
        follow.batchId = res.data?.batch_id || '';   // v2.2.9.145 供导出/复制锁批次
        follow.total = Number(res.data?.total || 0);
        follow.summary = res.data?.summary || follow.summary;
        follow.stores = res.data?.stores || [];
      } catch (e) {
        notify.error(e.response?.data?.error || e.message || '读取被跟卖商品失败');
      } finally {
        follow.loading = false;
      }
    };
    // v1.5 一键复制「比我低价」的跟卖 SKU（会带上排除名单，自家店群不算）
    const lowerBusy = Vue.ref(false);
    const fetchLowerSkus = async () => {
      const res = await axios.get('/api/ozon/followed-products/lower-skus', {
        params: {
          q: follow.q || undefined,
          store_name: follow.storeName || undefined,
          min_followers: follow.minFollowers || 1,
          exclude_sellers: follow.excludeSellers || undefined,
          // v2.2.9.145 锁定列表当前那一批：否则并发查询时「最新批次」会漂移，
          //   出现「头部 162 条、导出 174 条」这种对不上的情况
          batch: follow.batch === 'all' ? 'all' : (follow.batchId || 'latest'),
        },
      });
      return res.data || {};
    };
    const copyLowerSkus = async () => {
      lowerBusy.value = true;
      try {
        const d = await fetchLowerSkus();
        const skus = d.skus || [];
        if (!skus.length) return notify.warning('没有找到「比我低价」的跟卖 SKU');
        await navigator.clipboard.writeText(skus.join('\n'));
        notify.success(`已复制 ${skus.length} 个「比我低价」的跟卖 SKU（涉及 ${d.product_count} 个商品）`
          + (d.warn_no_exclude ? '｜提醒：还没设置排除店铺，自家店群可能也在里面' : ''));
      } catch (e) {
        notify.error(e.response?.data?.error || e.message || '获取失败');
      } finally { lowerBusy.value = false; }
    };
    const exportLowerSkusCsv = async () => {
      lowerBusy.value = true;
      try {
        const d = await fetchLowerSkus();
        // ⚠️ 必须和「复制比我低价的跟卖 SKU」用**同一份集合**：
        //   同一个跟卖 SKU 可能挂在我的多个商品下（尤其我查的 SKU 本身是同一变体家族，
        //   每个商品的变体家族互相重叠），按商品展开就会重复。
        //   复制那边用的是去重后的扁平列表，这里也按 SKU 去重，并多给一列「出现商品数」，
        //   信息不丢、条数也对得上。
        const bySku = new Map();
        let rawRows = 0;
        for (const p of (d.by_product || [])) {
          for (const x of p.skus) {
            rawRows += 1;
            const key = String(x.sku || '');
            if (!key) continue;
            if (bySku.has(key)) { bySku.get(key).hits += 1; continue; }
            bySku.set(key, {
              hits: 1,
              row: [p.offer_id, String(p.name || '').replace(/[,\r\n]/g, ' '), p.my_price, x.sku,
                String(x.name || '').replace(/[,\r\n]/g, ' '), x.price_num, x.price,
                x.from_variant ? '变体补全' : '主列表'],
            });
          }
        }
        const rows = [...bySku.values()].map((v) => [...v.row, v.hits]);
        if (!rows.length) return notify.warning('没有找到「比我低价」的跟卖 SKU');
        // v2.2.9.149 表头原来写死「₽」，但实际价格是「¥」（Ozon 按账号显示币种）→ 按数据识别
        const curLabel = (() => {
          const blob = rows.slice(0, 200).map((r) => String(r[6] || '')).join(' ');
          if (blob.includes('¥')) return '¥';
          if (blob.includes('₽')) return '₽';
          return '';
        })();
        const head = ['我的货号', '商品名', '我的价' + (curLabel ? `(${curLabel})` : ''), '跟卖SKU', '跟卖卖家', '跟卖价(数值' + (curLabel ? curLabel : '') + ')', '跟卖价', '来源', '出现商品数'];
        const csv = '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
        a.download = `比我低价的跟卖SKU_${rows.length}条.csv`;
        a.click();
        URL.revokeObjectURL(a.href);
        const dupNote = rawRows > rows.length ? `（原始 ${rawRows} 行，跨商品重复的 ${rawRows - rows.length} 行已合并）` : '';
        notify.success(`已导出 ${rows.length} 条${dupNote}`);
      } catch (e) {
        notify.error(e.response?.data?.error || e.message || '导出失败');
      } finally { lowerBusy.value = false; }
    };

    // v1.5 排除店铺：保存 + 一键填我的店铺 + 分类计数/标签
    // v2.2.9.133 批量删除：查出来的跟卖里偶尔混进别的商品，删掉即可（软删，可恢复）
    const deleteSelectedProducts = async () => {
      const ids = (follow.selected || []).map((r) => r.offer_id).filter(Boolean);
      if (!ids.length) return notify.warning('请先勾选要删除的商品');
      try {
        await confirmBox(`确定删除所选的 ${ids.length} 个商品及其跟卖数据吗？\n（软删除，可在「恢复已删除」里找回）`);
      } catch (_e) { return; }
      follow.deleting = true;
      try {
        const res = await axios.post('/api/ozon/followed-products/delete', { offer_ids: ids });
        notify.success(`已删除 ${res.data?.products || ids.length} 个商品（${res.data?.deleted || 0} 条跟卖记录）`);
        follow.selected = [];
        await loadFollowed(true);
      } catch (e) {
        notify.error(e.response?.data?.error || e.message || '删除失败');
      } finally { follow.deleting = false; }
    };
    const restoreDeletedProducts = async () => {
      try { await confirmBox('恢复所有已删除的商品和跟卖数据？'); } catch (_e) { return; }
      try {
        const res = await axios.post('/api/ozon/followed-products/restore', { offer_ids: [] });
        notify.success(`已恢复 ${res.data?.restored || 0} 条跟卖记录`);
        await loadFollowed(true);
      } catch (e) { notify.error(e.response?.data?.error || e.message || '恢复失败'); }
    };
    const confirmBox = (msg) => {
      const EP = window.ElementPlus;
      if (EP?.ElMessageBox?.confirm) return EP.ElMessageBox.confirm(msg, '请确认', { type: 'warning' });
      return window.confirm(msg) ? Promise.resolve() : Promise.reject(new Error('cancel'));
    };

    const setQueryVariants = (v) => {
      follow.queryVariants = !!v;
      try { localStorage.setItem('followQueryVariants', v ? '1' : '0'); } catch (_e) { /* 忽略 */ }
      notify.info && notify.info(v
        ? '已开启变体查询：会把 Ozon 标签页打开到商品页，可能影响该商品的浏览数据，且每个商品多几次请求'
        : '已关闭变体查询');
    };
    const setFollowBatch = (v) => {
      follow.batch = v;
      try { localStorage.setItem('followBatchMode', v); } catch (_e) { /* 忽略 */ }
      loadFollowed(true);
    };
    const saveFollowExclude = () => {
      try { localStorage.setItem('followExcludeSellers', follow.excludeSellers || ''); } catch (_e) { /* 忽略 */ }
      loadFollowed(true);
    };
    const fillMyStoresAsExclude = () => {
      const names = (follow.stores || []).map((x) => x.store_name).filter(Boolean);
      if (!names.length) return notify.warning('还没读到店铺列表');
      const cur = String(follow.excludeSellers || '').split(/[,，;；\r\n]+/).map((x) => x.trim()).filter(Boolean);
      const merged = [...new Set([...cur, ...names])];
      follow.excludeSellers = merged.join(',');
      saveFollowExclude();
      notify.success(`已填入 ${names.length} 个店铺`);
    };
    const classCount = (k) => Number(follow.summary?.class_counts?.[k] || 0);
    const classTag = (row) => {
      if (row.price_class === 'lower') return { type: 'danger', text: '有比我低价' };
      if (row.price_class === 'not_lower') return { type: 'success', text: '没人比我低' };
      return { type: 'info', text: '价格未知' };
    };
    // 有多少个变体 SKU 是真的有别的卖家在卖（其余是只有主卖家）
    const variantWithFollowers = Vue.computed(() => {
      const skus = new Set((followerDrawer.variantSkus || []).map(String));
      const hit = new Set();
      for (const x of (followerDrawer.items || [])) {
        if (x.from_variant) hit.add(String(x.follower_sku || '').slice(-10));
      }
      return hit.size;
    });
    const followerRows = Vue.computed(() => (followerDrawer.items || [])
      .filter((x) => !followerDrawer.hideExcluded || !x.excluded)
      .filter((x) => !followerDrawer.onlyLower || x.lower_than_my));
    // 一键复制「比我低价」的卖家 SKU —— 比价已折算到同一币种（见 /api/ozon/follow-sellers）
    const copyLowerFollowerSku = async () => {
      const skus = followerRows.value.filter((x) => x.lower_than_my && !x.excluded && x.follower_sku)
        .map((x) => x.follower_sku);
      if (!skus.length) return notify.warning('没有「比我低价」的卖家');
      try { await navigator.clipboard.writeText(skus.join('\n')); notify.success(`已复制 ${skus.length} 个「比我低」的卖家 SKU`); }
      catch { notify.warning('复制失败，请手动复制'); }
    };
    // 导出当前筛选结果（含卖家名/售价/是否比我低/是否已排除）
    // v2.2.9.133 批量删除卖家（软删；删掉的不会再出现在复制/导出里）
    const deleteSelectedSellers = async () => {
      const sel = followerDrawer.selected || [];
      if (!sel.length) return notify.warning('请先勾选要删除的卖家');
      try { await confirmBox(`确定删除所选的 ${sel.length} 个卖家吗？\n（软删除，可联系管理员恢复）`); } catch (_e) { return; }
      followerDrawer.deleting = true;
      try {
        const res = await axios.post('/api/ozon/follow-sellers/delete', {
          offer_id: followerDrawer.offerId,
          follower_skus: sel.map((x) => x.follower_sku).filter(Boolean),
        });
        notify.success(`已删除 ${res.data?.deleted || 0} 个卖家`);
        followerDrawer.selected = [];
        await openFollowers({ offer_id: followerDrawer.offerId, name: followerDrawer.name });
      } catch (e) {
        notify.error(e.response?.data?.error || e.message || '删除失败');
      } finally { followerDrawer.deleting = false; }
    };

    const exportFollowerCsv = () => {
      const rows = followerRows.value || [];
      if (!rows.length) return notify.warning('没有可导出的行');
      const curLabel2 = (() => {
        const blob = rows.slice(0, 200).map((x) => String(x.follower_price || '')).join(' ');
        if (blob.includes('¥')) return '¥';
        if (blob.includes('₽')) return '₽';
        return '';
      })();
      const head = ['卖家SKU', '卖家名', '售价', '售价(数值' + (curLabel2 ? curLabel2 : '') + ')', '比我低', '已排除', '来源'];
      const body = rows.map((x) => [
        x.follower_sku || '', String(x.follower_name || '').replace(/[,\r\n]/g, ' '),
        x.follower_price || '', x.price_num ?? '',
        x.lower_than_my ? '是' : '', x.excluded ? '是' : '',
        // v2.2.9.135 标明这条是主接口给的，还是「变体 SKU → 查它的卖家」补出来的
        x.from_variant ? '变体补全' : '主列表',
      ]);
      const csv = '\ufeff' + [head, ...body].map((r) => r.map(csvCell).join(',')).join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      a.download = `跟卖卖家_${followerDrawer.offerId || ''}_${rows.length}条.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      notify.success(`已导出 ${rows.length} 条`);
    };
    const openFollowed = async () => {
      follow.visible = true;
      await loadFollowed(true);
    };
    const openFollowers = async (row) => {
      followerDrawer.visible = true;
      followerDrawer.offerId = row.offer_id;
      followerDrawer.name = row.name || '';
      followerDrawer.items = [];
      followerDrawer.loading = true;
      try {
        const res = await axios.get('/api/ozon/follow-sellers', {
          params: { offer_id: row.offer_id, exclude_sellers: follow.excludeSellers || undefined },
        });
        const items = res.data?.items || [];
        // 比我低的排前面，再按价格从高到低
        items.sort((a, b) => (Number(b.lower_than_my) - Number(a.lower_than_my))
          || (parsePriceText(b.follower_price) - parsePriceText(a.follower_price)));
        followerDrawer.items = items;
        followerDrawer.myPrice = res.data?.my_price ?? null;
        followerDrawer.myPriceRub = res.data?.my_price_rub ?? null;
        followerDrawer.myPriceSource = res.data?.my_price_source || '';
        followerDrawer.listPriceText = res.data?.list_price_text || '';
        followerDrawer.variantSkus = Array.isArray(res.data?.variant_skus) ? res.data.variant_skus : [];
        followerDrawer.rubCnyRate = res.data?.rub_cny_rate ?? null;
        followerDrawer.rivalMin = res.data?.rival_min ?? null;
        followerDrawer.excludedCount = Number(res.data?.excluded_count || 0);
        followerDrawer.lowerCount = items.filter((x) => x.lower_than_my).length;
      } catch (e) {
        notify.error(e.response?.data?.error || e.message || '读取跟卖卖家失败');
      } finally {
        followerDrawer.loading = false;
      }
    };
    const copyText = async (text, label = '内容') => {
      if (!text) return notify.warning('没有可复制的内容');
      try { await navigator.clipboard.writeText(String(text)); notify.success(`已复制${label}`); }
      catch { notify.warning('复制失败，请手动复制：' + text); }
    };
    const copyAllFollowerSku = async () => {
      // v2.2.9.133 跟随**当前显示的列表**（已排除删除的、以及筛选/隐藏开关的影响）
      const skus = followerRows.value.map((s) => s.follower_sku).filter(Boolean);
      if (!skus.length) return notify.warning('没有可复制的跟卖 SKU');
      try { await navigator.clipboard.writeText(skus.join('\n')); notify.success(`已复制 ${skus.length} 个跟卖 SKU`); }
      catch { notify.warning('复制失败，请手动复制'); }
    };
    // 粘贴框里的 token（换行/逗号/空格/分号都能分）
    // v2.2.9.129 支持直接粘**整条 Ozon 商品链接**（以前只认纯数字 SKU，
    //   粘链接会被服务端判成「解析不出」直接丢掉）。这里从链接里抠出 SKU。
    //   这样「查跟卖」可以查任意 Ozon 商品，不要求商品在自己商品库里。
    const extractFollowToken = (raw) => {
      const t = String(raw || '').trim().replace(/[)\]】>，,;；]+$/, '');
      if (!t) return '';
      if (/^\d{5,20}$/.test(t)) return t;              // 纯 SKU 直接用
      // 只有确认是 Ozon 链接才抠数字 —— 本地货号（jz-260624fwg3-4736604207-18）
      // 里也带数字，按「取最后一段」会抠成 4736604207，那就查错商品了。
      if (/^https?:\/\//i.test(t) || /ozon\.ru\//i.test(t)) {
        const ms = t.match(/\d{5,20}/g);
        if (ms && ms.length) return ms[ms.length - 1];
      }
      return t;
    };
    const followBatchTokens = Vue.computed(() => [...new Set(
      String(follow.batchText || '').split(/[\s,，;；]+/).map(extractFollowToken).filter(Boolean),
    )]);
    let followPollTimer = null;
    const stopFollowPoll = () => { if (followPollTimer) { clearInterval(followPollTimer); followPollTimer = null; } };
    const pollFollowJob = (jobId) => {
      stopFollowPoll();
      let tries = 0;
      followPollTimer = setInterval(async () => {
        tries += 1;
        try {
          const st = await axios.get(`/api/jobs/${encodeURIComponent(jobId)}`, { params: { light: 1 } });
          const job = st.data?.job || {};
          follow.jobStatus = job.status || '';
          follow.jobPhase = job.phase || '';
          follow.jobProcessed = Number(job.processed || 0);
          follow.jobTotal = Number(job.total || 0);
          if (['done', 'error', 'canceled'].includes(follow.jobStatus)) {
            stopFollowPoll();
            if (follow.jobStatus === 'done') {
              // v2.2.9.128：以前只要是 done 就弹绿色「已完成」—— 哪怕逐个商品全失败了，
              //   用户看到成功提示却拿不到数据，根本不知道发生了什么。
              //   这里把结果拉出来，有失败就如实报错并说明原因。
              let failed = 0; let okCount = 0; let firstErr = '';
              try {
                const full = await axios.get(`/api/jobs/${encodeURIComponent(jobId)}`);
                const results = full.data?.job?.results || [];
                for (const r of results) {
                  if (r && r.error) { failed += 1; if (!firstErr) firstErr = String(r.error); }
                  else okCount += 1;
                }
              } catch (_e) { /* 拉不到就按原样提示 */ }
              if (failed && !okCount) {
                notify.error(`跟卖查询失败（${failed} 个商品全部失败）：${firstErr.slice(0, 120)}`, 12000);
                follow.jobPhase = `失败：${firstErr.slice(0, 80)}`;
              } else if (failed) {
                notify.warning(`跟卖查询部分完成：成功 ${okCount} 个 / 失败 ${failed} 个。首个错误：${firstErr.slice(0, 90)}`, 10000);
              } else {
                notify.success(`跟卖查询完成：抓到 ${okCount} 个商品的跟卖数据`);
              }
            }
            else if (follow.jobStatus === 'canceled') notify.warning('跟卖查询已取消');
            else notify.error('跟卖查询失败：' + (job.error || job.phase || '未知错误'));
            await loadFollowed(true);
            return;
          }
        } catch (_e) { /* 轮询失败忽略，下一轮再试 */ }
        if (tries > 900) stopFollowPoll(); // 最多约 1 小时
      }, 4000);
    };
    const ensureCapablePlugin = async () => {
      try {
        const st = await axios.get('/api/worker/status');
        const workers = st.data?.workers || [];
        const minVer = workers[0]?.minVersion || '';
        // 重要：main.js 的 axios 拦截器会自动给 GET 注入 store_id，而 canClaimJobs 里含
        // storeMatch（店铺要一致）。巡查跟卖任务本身不受店铺限制，所以这里必须用与店铺无关的
        // canClaimAnyKind；否则哪怕插件在线且版本达标，也会一直误报「没检测到可用插件」。
        const capable = workers.filter((w) => w.online
          && (w.canClaimAnyKind !== undefined ? w.canClaimAnyKind : (w.canClaimJobs && w.storeMatch !== false))).length;
        if (capable > 0) return true;
        const online = workers.filter((w) => w.online);
        if (!online.length) {
          notify.warning('没检测到在线的采集插件：请确认浏览器开着这个 ERP 页面，并在 chrome://extensions 点一下插件的「重新加载」。');
        } else {
          // v2.2.9.144 以前所有「领不到任务」都笼统说成「版本低于要求」，
          //   实际还可能是「被停用」—— 用户明明升到最新版还是被这么提示，完全误导。
          const disabled = online.filter((w) => !w.versionTooOld && w.canClaimAnyKind === false);
          const tooOld = online.filter((w) => w.versionTooOld);
          const parts = [];
          if (tooOld.length) {
            const vers = [...new Set(tooOld.map((w) => `v${w.version || '未知'}`))].join('、');
            parts.push(`版本过旧：${vers}，最低要求${minVer ? ` v${minVer}` : '更高版本'}`);
          }
          if (disabled.length) {
            const names = [...new Set(disabled.map((w) => w.workerName || '未知采集端'))].join('、');
            parts.push(`被停用：${names}${disabled[0]?.currentPhase ? `（${disabled[0].currentPhase}）` : ''}`);
          }
          notify.warning(`在线插件领不到任务 —— ${parts.join('；') || '状态异常'}`,
            parts.some((x) => x.startsWith('版本过旧'))
              ? '请到「店铺管理 → 立即下载插件」重新下载，再在 chrome://extensions 重新加载。'
              : '被停用的采集端请联系管理员在服务端恢复，或改用其它浏览器的采集端。');
        }
        return false;
      } catch (_e) { /* 状态查不到就不拦 */ }
      return true;
    };
    // v2.2.9.127 主入口：只查粘贴框里的 SKU（不整店扫描，快很多）
    const collectFollowBySkus = async () => {
      const skus = followBatchTokens.value;
      if (!skus.length) return notify.warning('请先粘贴要查询的 Ozon SKU 或本地货号（每行一个）');
      if (skus.length > 2000) return notify.warning(`一次最多 2000 个，当前 ${skus.length} 个`);
      follow.batchBusy = true;
      try {
        await ensureCapablePlugin();
        const res = await axios.post('/api/ozon/patrol/collect', {
          skus,
          query_variants: !!follow.queryVariants,
          // 限定店铺：同一货号常同时铺在多个店铺，不限定会取到别的店的商品
          store_name: follow.storeName || undefined,
        }, { timeout: 120000 });
        const d = res.data || {};
        if (d.existing) {
          notify.info(`这批 SKU 已经在查询中了（${d.status || 'queued'}，共 ${d.total || '?'} 个），本次直接复用该任务。想查别的 SKU 可以继续提交，多个任务会并行排队。`);

          follow.jobId = d.jobId || '';
          follow.jobStatus = d.status || 'running';
          follow.jobPhase = d.phase || '';
          follow.jobTotal = Number(d.total || 0);
          return;
        }
        follow.jobId = d.jobId || '';
        follow.jobStatus = 'queued';
        follow.jobProcessed = 0;
        follow.jobTotal = Number(d.total || skus.length);
        // v2.2.9.128：立刻唤醒插件去领取，别干等 30 秒 alarm 轮询
        try { window.__zhumeng_send__?.('pollNow.request', {}, 5000); } catch (_e) { /* 插件不在也没关系，靠轮询兜底 */ }
        const skipped = Number(d.unresolved || 0);
        const multi = Number(d.multi_store || 0);
        notify.success(`已提交 ${d.total} 个商品的跟卖查询${skipped ? `（${skipped} 个没解析出来已跳过）` : ''}，插件抓取中…`);
        if (multi > 0) {
          notify.warning(`有 ${multi} 个货号在多个店铺都有，本次取的是最近更新的那条商品。想只查某个店，请在上方「查询范围」里选中该店铺再查。`);
        }
        pollFollowJob(d.jobId);
      } catch (e) {
        notify.error(e.response?.data?.error || e.message || '提交跟卖查询失败');
      } finally {
        follow.batchBusy = false;
      }
    };
    // 整店采集（慢，3000+ 商品约 25-35 分钟）：保留但降级为次要入口
    const collectFollowData = async () => {
      follow.collecting = true;
      try {
        if (!(await ensureCapablePlugin())) return;
        const res = await axios.post('/api/ozon/patrol/collect', {}, { timeout: 300000 });
        const d = res.data || {};
        if (d.existing) {
          notify.warning(`已有跟卖任务在跑（${d.status || 'queued'}，共 ${d.total || '?'} 个）`);
          follow.jobId = d.jobId || ''; follow.jobStatus = d.status || 'running';
          follow.jobTotal = Number(d.total || 0);
          return;
        }
        follow.jobId = d.jobId || '';
        follow.jobStatus = 'queued';
        follow.jobProcessed = 0;
        follow.jobTotal = Number(d.total || 0);
        notify.success(`已提交整店跟卖采集（${d.total || '?'} 个商品），后台跑，约 25-35 分钟，完成后自动入库。`);
        pollFollowJob(follow.jobId);
      } catch (e) {
        notify.error(e.response?.data?.error || e.message || '提交采集任务失败');
      } finally {
        follow.collecting = false;
      }
    };
    // 已有任务在跑时，允许取消后立刻提交新的定向查询
    const cancelFollowJob = async () => {
      if (!follow.jobId) return notify.warning('没有可取消的任务');
      try {
        await window.ElementPlus.ElMessageBox.confirm('取消当前跟卖采集任务？已采集的部分结果会保留。', '取消任务', { type: 'warning', confirmButtonText: '取消任务', cancelButtonText: '再等等' });
      } catch { return; }
      try {
        await axios.post(`/api/jobs/${encodeURIComponent(follow.jobId)}/cancel`);
        notify.success('已请求取消');
        follow.jobStatus = 'canceled';
        stopFollowPoll();
      } catch (e) {
        notify.error(e.response?.data?.error || e.message || '取消失败');
      }
    };
    // 跟卖价是买家侧 RUB，我的价是店铺结算币；只有同为 RUB 时才给价差，避免拿人民币和卢布直接相减。
    const sameCurrency = (row) => String(row.currency_code || '').toUpperCase() === 'RUB';
    const diffText = (row) => {
      if (row.min_follower_price === null || row.min_follower_price === undefined) return '-';
      if (row.my_price === null || row.my_price === undefined) return '-';
      if (!sameCurrency(row)) return '-';
      const d = row.min_follower_price - row.my_price;
      return (d > 0 ? '+' : '') + d.toFixed(0);
    };
    const diffColor = (row) => {
      if (!sameCurrency(row) || row.min_follower_price === null || row.my_price === null) return '#94a3b8';
      const d = row.min_follower_price - row.my_price;
      if (d < 0) return '#dc2626';
      if (d > 0) return '#16a34a';
      return '#64748b';
    };

    Vue.onMounted(() => fetchShops().finally(() => fetchProducts()));

    return {
      follow, followerDrawer, openFollowed, loadFollowed, openFollowers,
      saveFollowExclude, fillMyStoresAsExclude, classCount, classTag, followerRows, setFollowBatch,
      deleteSelectedProducts, restoreDeletedProducts, setQueryVariants,
      copyLowerFollowerSku, exportFollowerCsv, deleteSelectedSellers, variantWithFollowers,
      zoom, showZoom, moveZoom, hideZoom, lowerBusy, copyLowerSkus, exportLowerSkusCsv,
      copyText, copyAllFollowerSku, collectFollowData, fmtTime, diffText, diffColor,
      followBatchTokens, collectFollowBySkus, cancelFollowJob,
      products, loading, syncLoading, saveLoading,
      activeTab, statusTabs, statusCounts, statusTabItems, search, drawer, pagination,
      selectedRows, bulkLoading, bulkStockDialog, selectedWarehouseOptions, selectedStoreWarehouseGroups, storeScope, storeScopeOptions, currentStoreName,
      fetchProducts, handleSyncAll, editProduct, saveProduct,
      archiveProduct, unarchiveProduct,
      onPageChange, onSizeChange, onTabChange, onSearch, onPriceFilterChange, onSearchInput,
      copyOfferId, productFrontUrl, onSelectionChange, bulkArchive, openBulkStockEditor, refreshBulkStockPreview, saveBulkStockDrafts,
      bulkPriceDialog, openBulkPriceEditor, saveBulkPrices,
      exportCsv, onStoreScopeChange, selectStatusTab, handleProductAction,
      statusCn, statusHint, productStatusLabel, issueSummary, syncFieldsNote,
      parseStocks, stockDisplay, warehouseLabel,
      // v0.3.5
      categoryTree, categoryLoading, ensureCategoryTree, onCategoryChange,
      currentCategoryText, categoryPathMissing,
      allPreviewList, uploadImage, removeGalleryImage,
      productPreviewList,
      aiRefineImage, aiFillProduct, aiPricing,
      aiImageLoading, aiFillLoading, aiPriceLoading,
    };
  },
  template: `
    <div class="product-list-v3" style="padding:28px 34px; background:#f8fafc; min-height:calc(100vh - 64px)">
      <div style="max-width:1600px; margin:0 auto">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:16px; margin-bottom:18px">
          <div>
            <div style="font-size:28px; line-height:1; font-weight:800; color:#111827; letter-spacing:0">商品</div>
            <div style="margin-top:14px; font-size:14px; color:#64748b">{{ currentStoreName }} · 共 {{ pagination.total }} 个 SKU</div>
            <div v-if="priceFilter !== 'all'" style="margin-top:8px; display:inline-flex; align-items:center; gap:6px; padding:4px 10px; background:#fef2f2; border:1px solid #fecaca; border-radius:6px; font-size:12px; color:#dc2626; font-weight:700">
              <span style="width:6px; height:6px; border-radius:50%; background:#ef4444"></span>
              已筛选：价格与促销价不一致（活动价≠设置价），仅显示被促销/调价的商品
            </div>
          </div>
          <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap; justify-content:flex-end">
            <el-button size="large" @click="fetchProducts">
              <el-icon><Refresh /></el-icon><span>刷新</span>
            </el-button>
            <el-button size="large" type="primary" style="background:#111827; border-color:#111827" :loading="syncLoading" @click="handleSyncAll">
              <el-icon><RefreshRight /></el-icon><span>同步 Ozon 商品</span>
            </el-button>
            <el-button size="large" type="success" @click="() => (window.location.hash = '#/collection')">从采集箱新增</el-button>
            <el-button size="large" type="warning" plain @click="exportCsv">
              <el-icon><Download /></el-icon><span>导出筛选结果</span>
            </el-button>
            <el-button size="large" type="danger" plain @click="openFollowed">
              <span>🔍 被跟卖商品</span>
            </el-button>
          </div>
        </div>

        <div style="display:flex; align-items:center; gap:10px; border:1px solid #dfe7f1; border-radius:8px; background:#fff; padding:5px; width:max-content; max-width:100%; margin-bottom:14px; overflow-x:auto">
          <button
            v-for="tab in statusTabItems"
            :key="tab.value"
            @click="selectStatusTab(tab.value)"
            :style="{
              border:'none',
              borderRadius:'6px',
              padding:'8px 14px',
              cursor:'pointer',
              fontWeight:800,
              whiteSpace:'nowrap',
              background: activeTab === tab.value ? '#111827' : 'transparent',
              color: activeTab === tab.value ? '#fff' : '#64748b'
            }">
            {{ tab.label }}
            <span :style="{ marginLeft:'6px', padding:'1px 8px', borderRadius:'999px', background: activeTab === tab.value ? 'rgba(255,255,255,.18)' : '#eef2f7', color: activeTab === tab.value ? '#fff' : '#64748b' }">{{ tab.count }}</span>
          </button>
        </div>

        <div style="display:grid; grid-template-columns:260px minmax(200px,1fr) 230px 70px 70px; gap:10px; align-items:center; margin-bottom:14px">
          <el-select
            v-model="storeScope"
            size="large"
            multiple
            collapse-tags
            collapse-tags-tooltip
            :max-collapse-tags="1"
            filterable
            placeholder="选择店铺"
            style="width:100%"
            @change="onStoreScopeChange">
            <template #prefix><el-icon><Shop /></el-icon></template>
            <el-option v-for="option in storeScopeOptions" :key="'product-filter-' + option.value" :label="option.label" :value="option.value" />
          </el-select>
          <el-input v-model="search" size="large" placeholder="搜索 SKU / 货号 / 标题..." clearable style="width:100%" @input="onSearchInput" @keyup.enter="onSearch">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
          <el-select v-model="priceFilter" size="large" style="width:100%" @change="onPriceFilterChange">
            <el-option label="全部价格" value="all" />
            <el-option label="价格与促销价不一致" value="promo" />
          </el-select>
          <el-button size="large" style="width:100%" @click="onSearch">筛选</el-button>
          <el-button size="large" style="width:100%" @click="() => { search=''; priceFilter='all'; activeTab='ALL'; pagination.currentPage=1; fetchProducts(); }">重置</el-button>
        </div>

        <div v-if="selectedRows.length" style="display:flex; justify-content:space-between; align-items:center; padding:12px 14px; margin-bottom:12px; background:#eff6ff; border:1px solid #bfdbfe; border-radius:8px">
          <span style="font-size:13px; font-weight:700; color:#1e3a8a">已选择 {{ selectedRows.length }} 个商品</span>
          <div style="display:flex; gap:8px">
            <el-button type="primary" size="small" plain :loading="bulkStockDialog.loadingDetails" @click="openBulkStockEditor">批量改库存</el-button>
            <el-button type="warning" size="small" plain :disabled="!selectedRows.length" @click="openBulkPriceEditor">批量改价</el-button>
            <el-button type="danger" size="small" :loading="bulkLoading" @click="bulkArchive">批量归档</el-button>
            <el-button size="small" @click="exportCsv">导出当前筛选</el-button>
          </div>
        </div>

        <el-table :data="products" v-loading="loading" element-loading-text="正在读取商品..." border size="large" empty-text="暂无商品。请先选择店铺，或点击同步 Ozon 商品刷新本地缓存。" style="border-radius:8px; overflow:hidden; box-shadow:0 8px 24px rgba(15,23,42,.04)" @selection-change="onSelectionChange">
          <el-table-column type="selection" width="52" />
          <el-table-column label="店铺" width="135">
            <template #default="{ row }">
              <div style="display:inline-flex; align-items:center; gap:8px; max-width:112px; background:#f1f5f9; border-radius:7px; padding:8px 10px; color:#475569; font-weight:800">
                <span style="width:5px; height:5px; border-radius:50%; background:#6366f1; flex-shrink:0"></span>
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap">{{ row.store_name || currentStoreName }}</span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="图片" width="96">
            <template #default="{ row }">
              <el-tooltip content="点击图片可放大查看图册" placement="top">
                <el-image
                  :src="row.image"
                  style="width:58px; height:58px; border-radius:8px; background:#f1f5f9; cursor:zoom-in"
                  fit="cover"
                  preview-teleported
                  :preview-src-list="productPreviewList(row)"
                  :initial-index="0">
                  <template #error>
                    <div style="width:58px; height:58px; background:#f1f5f9; display:flex; align-items:center; justify-content:center">
                      <el-icon color="#cbd5e1"><Picture /></el-icon>
                    </div>
                  </template>
                </el-image>
              </el-tooltip>
            </template>
          </el-table-column>
          <el-table-column label="商品" min-width="390">
            <template #default="{ row }">
              <div style="min-width:0">
                <a
                  :href="productFrontUrl(row)"
                  target="_blank"
                  rel="noopener noreferrer"
                  style="font-size:15px; color:#1e40af; font-weight:800; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block; text-decoration:none"
                  :title="'打开 Ozon 前台：' + productFrontUrl(row)">{{ row.name || '(无标题)' }}</a>
                <div style="margin-top:6px; display:flex; align-items:center; gap:6px; font-size:12px; color:#94a3b8; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">
                  <span>SKU {{ row.sku || '-' }}</span>
                  <span>货号 {{ row.offer_id || '-' }}</span>
                  <el-button link type="primary" size="small" title="复制货号" @click.stop="copyOfferId(row.offer_id)"><el-icon><CopyDocument /></el-icon></el-button>
                  <el-button link type="primary" size="small" title="打开 Ozon 前台" @click.stop="window.open(productFrontUrl(row), '_blank')">前台 ›</el-button>
                </div>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="120">
            <template #default="{ row }">
              <el-tooltip :content="statusHint(row.status) + (row.status_name ? '；Ozon 原始状态：' + row.status_name : '')" placement="top">
                <el-tag size="small" :type="row.status === 'VISIBLE' ? 'success' : (['NEED_ATTENTION', 'FAILED_MODERATION'].includes(row.status) ? 'danger' : 'info')">
                  {{ productStatusLabel(row) }}
                </el-tag>
              </el-tooltip>
            </template>
          </el-table-column>
          <el-table-column label="体检" width="110">
            <template #default="{ row }">
              <el-tag v-if="row.compliance_ok" size="small" type="success">通过</el-tag>
              <el-tooltip v-else :content="issueSummary(row)" placement="top">
                <el-tag size="small" type="danger">{{ (row.compliance_issues || []).length }} 项问题</el-tag>
              </el-tooltip>
            </template>
          </el-table-column>
          <el-table-column label="失败/处理原因" min-width="180" show-overflow-tooltip>
            <template #default="{ row }">
              <span v-if="['NEED_ATTENTION', 'FAILED_MODERATION'].includes(row.status)" style="color:#f56c6c; font-size:12px">{{ issueSummary(row) }}</span>
              <span v-else style="color:#909399; font-size:12px">{{ statusHint(row.status) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="价格" width="110" sortable prop="price">
            <template #default="{ row }">
              <span style="font-weight:bold">{{ row.currency_code || 'RUB' }} {{ Number(row.price).toFixed(2) }}</span>
              <div v-if="row.old_price && Number(row.old_price) > Number(row.price)" style="font-size:11px; color:#999; text-decoration:line-through">
                {{ row.currency_code }} {{ Number(row.old_price).toFixed(2) }}
              </div>
            </template>
          </el-table-column>
          <el-table-column label="活动价" width="120" sortable>
            <template #default="{ row }">
              <template v-if="row.marketing_seller_price && Number(row.marketing_seller_price) > 0">
                <!-- 活动价 < 设置价：红色（被平台拉低促销） -->
                <span v-if="Number(row.marketing_seller_price) < Number(row.price)" style="color:#f56c6c; font-weight:900">{{ row.currency_code }} {{ Number(row.marketing_seller_price).toFixed(2) }}</span>
                <!-- 活动价 > 设置价：蓝色（高于设置价） -->
                <span v-else-if="Number(row.marketing_seller_price) > Number(row.price)" style="color:#2563eb; font-weight:900">{{ row.currency_code }} {{ Number(row.marketing_seller_price).toFixed(2) }}</span>
                <span v-else style="color:#94a3b8">{{ row.currency_code }} {{ Number(row.marketing_seller_price).toFixed(2) }}</span>
                <div v-if="Number(row.marketing_seller_price) !== Number(row.price)">
                  <el-tag v-if="Number(row.marketing_seller_price) < Number(row.price)" type="danger" size="small" effect="dark">已促销</el-tag>
                  <el-tag v-else type="primary" size="small" effect="dark">高于售价</el-tag>
                </div>
              </template>
              <span v-else style="color:#c0c4cc">-</span>
            </template>
          </el-table-column>
          <el-table-column label="库存" prop="stock" width="120" sortable>
            <template #default="{ row }">
              <div style="font-weight:900; color:#111827">{{ stockDisplay(row) }}</div>
              <div v-if="parseStocks(row).length" style="font-size:11px; color:#94a3b8">{{ parseStocks(row).length }} 仓</div>
            </template>
          </el-table-column>
          <el-table-column label="品牌" prop="brand" width="120" show-overflow-tooltip />
          <el-table-column label="1688 货源" width="120">
            <template #default="{ row }">
              <a v-if="row.source_url_1688" :href="row.source_url_1688" target="_blank" rel="noopener noreferrer">查看货源</a>
              <span v-else style="color:#c0c4cc">未维护</span>
            </template>
          </el-table-column>
          <el-table-column label="原产国" prop="country_of_origin" width="90" />
          <el-table-column label="尺寸(mm)" width="130">
            <template #default="{ row }">
              <span v-if="row.weight" style="font-size:12px">{{ row.width }}×{{ row.depth }}×{{ row.height }}</span>
              <span v-else style="color:#ccc">-</span>
            </template>
          </el-table-column>
          <el-table-column label="重量(g)" prop="weight" width="80" />
          <el-table-column label="最后同步" prop="updated_at" width="150">
            <template #default="{ row }">
              <span style="font-size:11px; color:#666">{{ (row.updated_at || '').slice(0,19).replace('T',' ') }}</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="72" fixed="right" align="center">
            <template #default="{ row }">
              <el-dropdown trigger="click" placement="bottom-end" @command="handleProductAction">
                <el-button link style="width:28px; height:28px; padding:0; color:#64748b">
                  <el-icon size="18"><MoreFilled /></el-icon>
                </el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item :command="{ action: 'edit', row }">
                      <el-icon><EditPen /></el-icon><span>编辑商品</span>
                    </el-dropdown-item>
                    <el-dropdown-item v-if="row.status !== 'IN_ACTIVE'" :command="{ action: 'archive', row }" divided>
                      <el-icon><CircleClose /></el-icon><span style="color:#ef4444">归档商品</span>
                    </el-dropdown-item>
                    <el-dropdown-item v-else :command="{ action: 'unarchive', row }" divided>
                      <el-icon><CircleCheck /></el-icon><span style="color:#059669">重新上架</span>
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </template>
          </el-table-column>
        </el-table>

        <div style="position:sticky; bottom:0; left:0; right:0; margin-top:0; padding:12px 0; background:#f8fafc; z-index:10; display:flex; justify-content:flex-end">
          <el-pagination
            v-model:current-page="pagination.currentPage"
            v-model:page-size="pagination.pageSize"
            :total="pagination.total"
            :page-sizes="[20, 50, 100]"
            layout="total, sizes, prev, pager, next"
            @size-change="onSizeChange"
            @current-change="onPageChange"
          />
        </div>
      </div>

      <!-- 生产力级编辑抽屉 (v0.3.3 加主图预览 + 归档) -->
      <el-drawer v-model="drawer.visible" title="商品资料编辑" size="760px" destroy-on-close>
        <el-form :model="drawer.form" label-position="top" size="small">
          <el-alert :title="syncFieldsNote" type="info" :closable="false" show-icon style="margin-bottom:12px" />
          <el-alert
            v-if="drawer.form.status === 'FAILED_MODERATION' || drawer.form.status === 'NEED_ATTENTION'"
            :title="issueSummary(drawer.form)"
            type="warning"
            :closable="false"
            show-icon
            style="margin-bottom:12px" />
          <!-- v0.3.4 主图 + 图册 + 编辑/替换/新增/删除 -->
          <el-divider content-position="left">
            商品主图与图册
            <span style="font-size:11px; color:#999; margin-left:8px">支持上传替换、拖拽排序、AI 改图</span>
          </el-divider>
          <div style="display:flex; gap:12px; margin-bottom:12px">
            <div style="position:relative; width:180px; height:180px; flex-shrink:0">
              <el-image
                :src="drawer.form.image"
                style="width:180px; height:180px; border:1px solid #ebeef5; border-radius:6px"
                fit="cover"
                preview-teleported
                :preview-src-list="allPreviewList()"
                :initial-index="0">
                <template #error>
                  <div style="width:180px; height:180px; background:#f5f7fa; display:flex; flex-direction:column; align-items:center; justify-content:center; color:#c0c4cc">
                    <el-icon size="32"><Picture /></el-icon>
                    <span style="font-size:12px; margin-top:8px">暂无主图</span>
                  </div>
                </template>
              </el-image>
              <el-upload
                :show-file-list="false"
                :http-request="(o) => uploadImage(o, 'primary')"
                accept="image/*"
                style="position:absolute; bottom:6px; right:6px">
                <el-button size="small" type="primary" circle>
                  <el-icon><Edit /></el-icon>
                </el-button>
              </el-upload>
            </div>
            <div style="flex:1; overflow:hidden">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px">
                <span style="font-size:13px; color:#666">图册 ({{ (drawer.form.images || []).length }} 张)</span>
                <div>
                  <el-upload
                    :show-file-list="false"
                    :http-request="(o) => uploadImage(o, 'gallery')"
                    accept="image/*"
                    style="display:inline-block">
                    <el-button size="small" type="success" plain>
                      <el-icon><Plus /></el-icon>&nbsp;上传副图
                    </el-button>
                  </el-upload>
                  <el-button size="small" type="warning" plain @click="aiRefineImage" :loading="aiImageLoading">
                    ✨ AI 改图
                  </el-button>
                </div>
              </div>
              <div style="display:flex; flex-wrap:wrap; gap:6px; max-height:180px; overflow-y:auto; padding:4px; border:1px dashed #ebeef5; border-radius:4px; min-height:60px">
                <div v-for="(u, i) in (drawer.form.images || [])" :key="i"
                     style="position:relative; width:52px; height:52px">
                  <el-image :src="u" style="width:52px; height:52px; border-radius:4px" fit="cover"
                            preview-teleported :preview-src-list="drawer.form.images" :initial-index="i" />
                  <el-icon @click="removeGalleryImage(i)"
                           style="position:absolute; top:-4px; right:-4px; background:#f56c6c; color:white; border-radius:50%; cursor:pointer; font-size:14px; padding:2px">
                    <Close />
                  </el-icon>
                </div>
                <div v-if="!drawer.form.images?.length" style="font-size:12px; color:#c0c4cc; padding:8px">无副图 · 点击上方"上传副图"新增</div>
              </div>
              <div style="margin-top:8px; display:flex; gap:6px">
                <el-button size="small" plain @click="aiFillProduct" :loading="aiFillLoading">
                  🤖 AI 自动填充商品信息
                </el-button>
                <el-button size="small" plain @click="aiPricing" :loading="aiPriceLoading">
                  💰 AI 智能核价
                </el-button>
              </div>
            </div>
          </div>

          <el-divider content-position="left">基础信息</el-divider>
          <el-row :gutter="16">
            <el-col :span="18">
              <el-form-item label="1. 商品名称 (俄语)">
                <el-input v-model="drawer.form.name" placeholder="Ozon 页面显示的标题" />
              </el-form-item>
            </el-col>
            <el-col :span="6">
              <el-form-item label="2. 品牌">
                <el-input v-model="drawer.form.brand" />
              </el-form-item>
            </el-col>
          </el-row>

          <el-row :gutter="16">
            <el-col :span="8">
              <el-form-item label="3. 原产国">
                <el-select v-model="drawer.form.country_of_origin" style="width:100%" filterable>
                  <el-option label="中国 (Китай)" value="Китай" />
                  <el-option label="俄罗斯 (Россия)" value="Россия" />
                  <el-option label="美国" value="США" />
                  <el-option label="日本" value="Япония" />
                  <el-option label="韩国" value="Республика Корея" />
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <!-- v0.3.5: 类目三级 cascader, 支持逐级选择 + 搜索, 数据来自 Ozon /v1/description-category/tree -->
              <el-form-item label="4. 类目 (三级 Cascader)">
                <el-cascader
                  v-model="drawer.categoryPath"
                  :options="categoryTree"
                  :props="{ label: 'label', value: 'category_key', children: 'children', checkStrictly: true, emitPath: true }"
                  filterable
                  clearable
                  :loading="categoryLoading"
                  placeholder="选择或搜索 Ozon 类目"
                  style="width:100%"
                  @change="onCategoryChange"
                  @visible-change="ensureCategoryTree" />
                <div style="margin-top:6px; font-size:12px; color:#909399">
                  当前：{{ currentCategoryText }}
                  <span v-if="drawer.form.description_category_id"> · 类目 ID {{ drawer.form.description_category_id }}</span>
                  <span v-if="drawer.form.type_id"> · Type ID {{ drawer.form.type_id }}</span>
                </div>
                <div v-if="categoryPathMissing" style="margin-top:4px; font-size:12px; color:#e6a23c">
                  已有类目 ID，但未在当前店铺类目树中匹配到三级路径；请搜索并重新选择一次 Ozon 类目。
                </div>
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="5. 条形码 Barcode">
                <el-input v-model="drawer.form.barcode" />
              </el-form-item>
            </el-col>
          </el-row>

          <el-divider content-position="left">价格</el-divider>
          <el-row :gutter="16">
            <el-col :span="6">
              <el-form-item label="6. 售价">
                <el-input-number v-model="drawer.form.price" :min="0" :precision="2" style="width:100%" />
              </el-form-item>
            </el-col>
            <el-col :span="6">
              <el-form-item label="7. 划线价 (Old)">
                <el-input-number v-model="drawer.form.old_price" :min="0" :precision="2" style="width:100%" />
              </el-form-item>
            </el-col>
            <el-col :span="6">
              <el-form-item label="8. 最低价 (Min)">
                <el-input-number v-model="drawer.form.min_price" :min="0" :precision="2" style="width:100%" />
              </el-form-item>
            </el-col>
            <el-col :span="3">
              <el-form-item label="9. 币种">
                <el-select v-model="drawer.form.currency_code" style="width:100%">
                  <el-option label="RUB" value="RUB" />
                  <el-option label="CNY" value="CNY" />
                  <el-option label="USD" value="USD" />
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="9">
              <el-alert
                type="info"
                :closable="false"
                show-icon
                style="margin-top:22px"
                :title="'当前总库存 ' + (drawer.form.stock ?? 0) + '，库存和仓库请到库存管理修改'" />
            </el-col>
          </el-row>

          <el-divider content-position="left">物流尺寸 & 重量</el-divider>
          <el-row :gutter="16">
            <el-col :span="6">
              <el-form-item label="10. 重量 (g)">
                <el-input-number v-model="drawer.form.weight" :min="0" style="width:100%" />
              </el-form-item>
            </el-col>
            <el-col :span="6">
              <el-form-item label="11. 宽度 (mm)">
                <el-input-number v-model="drawer.form.width" :min="0" style="width:100%" />
              </el-form-item>
            </el-col>
            <el-col :span="6">
              <el-form-item label="12. 深度 (mm)">
                <el-input-number v-model="drawer.form.depth" :min="0" style="width:100%" />
              </el-form-item>
            </el-col>
            <el-col :span="6">
              <el-form-item label="13. 高度 (mm)">
                <el-input-number v-model="drawer.form.height" :min="0" style="width:100%" />
              </el-form-item>
            </el-col>
          </el-row>

          <el-divider content-position="left">采购信息</el-divider>
          <el-row :gutter="16">
            <el-col :span="8">
              <el-form-item label="采购价 (CNY)">
                <el-input-number v-model="drawer.form.purchase_price_cny" :min="0" :precision="2" style="width:100%" />
              </el-form-item>
            </el-col>
            <el-col :span="16">
              <el-form-item label="1688 采购链接">
                <el-input v-model="drawer.form.source_url_1688" clearable placeholder="https://detail.1688.com/offer/..." />
              </el-form-item>
            </el-col>
          </el-row>

          <el-divider content-position="left">商品描述</el-divider>
          <el-form-item label="14. 详细描述 (Description)">
            <el-input v-model="drawer.form.description" type="textarea" :rows="8" placeholder="Ozon 详情页正文" />
          </el-form-item>

          <el-divider content-position="left">系统只读字段</el-divider>
          <el-descriptions :column="3" size="small" border>
            <el-descriptions-item label="Ozon Product ID">{{ drawer.form.product_id || '-' }}</el-descriptions-item>
            <el-descriptions-item label="Ozon SKU">{{ drawer.form.sku || '-' }}</el-descriptions-item>
            <el-descriptions-item label="Ozon Model ID">{{ drawer.form.model_id || '-' }}</el-descriptions-item>
            <el-descriptions-item label="状态">{{ productStatusLabel(drawer.form) }}</el-descriptions-item>
            <el-descriptions-item label="Ozon 状态">{{ drawer.form.status_name || '-' }}</el-descriptions-item>
            <el-descriptions-item label="类目 ID">{{ drawer.form.description_category_id || '-' }}</el-descriptions-item>
            <el-descriptions-item label="价格指数">{{ drawer.form.price_index || '-' }}</el-descriptions-item>
            <el-descriptions-item label="本地更新" :span="3">{{ (drawer.form.updated_at || '').slice(0,19).replace('T',' ') }}</el-descriptions-item>
          </el-descriptions>
        </el-form>

        <template #footer>
          <el-button @click="drawer.visible = false">取消</el-button>
          <el-button v-if="drawer.form.status !== 'IN_ACTIVE'" type="danger" plain @click="() => { archiveProduct(drawer.form); drawer.visible = false; }">
            归档商品
          </el-button>
          <el-button v-else type="success" plain @click="() => { unarchiveProduct(drawer.form); drawer.visible = false; }">
            重新上架
          </el-button>
          <el-button type="primary" :loading="saveLoading" @click="saveProduct">保存并同步价格/图片</el-button>
        </template>
      </el-drawer>

      <el-dialog v-model="bulkStockDialog.visible" title="批量设置库存" width="680px" destroy-on-close>
        <div style="display:flex; flex-direction:column; gap:14px">
          <el-alert
            type="info"
            :closable="false"
            show-icon
            :title="bulkStockDialog.loadingDetails ? '正在读取所选商品的分仓库存明细...' : '批量设置会按所选商品归属店铺分别生成库存草稿；勾选立即提交时，会继续走 Ozon 实时库存冲突检查。'" />
          <el-form label-position="top" size="large">
            <el-form-item label="设置范围">
              <el-radio-group v-model="bulkStockDialog.warehouseMode" @change="refreshBulkStockPreview">
                <el-radio-button label="default">每个商品默认仓库</el-radio-button>
                <el-radio-button label="specific">指定仓库</el-radio-button>
              </el-radio-group>
            </el-form-item>
            <el-form-item v-if="bulkStockDialog.warehouseMode === 'specific'" label="仓库">
              <div v-if="bulkStockDialog.loadingDetails" style="color:#64748b; font-size:13px; font-weight:700">正在读取仓库...</div>
              <el-empty v-else-if="!selectedStoreWarehouseGroups.length" description="未读取到可指定仓库" :image-size="64" />
              <div v-else style="display:flex; flex-direction:column; gap:10px; width:100%">
                <div
                  v-for="group in selectedStoreWarehouseGroups"
                  :key="'bulk-stock-store-' + group.store_id"
                  style="display:grid; grid-template-columns:150px minmax(0,1fr); gap:10px; align-items:center; padding:10px 12px; border:1px solid #e2e8f0; border-radius:8px; background:#f8fafc">
                  <div style="min-width:0; color:#334155; font-weight:900; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">
                    {{ group.store_name }}
                  </div>
                  <el-select
                    v-model="bulkStockDialog.warehouseByStore[group.store_id]"
                    filterable
                    placeholder="选择该店铺仓库"
                    style="width:100%"
                    @change="refreshBulkStockPreview">
                    <el-option v-for="item in group.options" :key="group.store_id + '-' + item.warehouse_id" :label="item.label" :value="item.warehouse_id" />
                  </el-select>
                </div>
              </div>
            </el-form-item>
            <el-form-item label="目标库存">
              <el-input-number v-model="bulkStockDialog.target_stock" :min="0" :precision="0" :step="1" controls-position="right" style="width:180px" @change="refreshBulkStockPreview" />
            </el-form-item>
            <el-form-item>
              <el-checkbox v-model="bulkStockDialog.submitNow">保存草稿后立即提交至 Ozon</el-checkbox>
            </el-form-item>
          </el-form>
          <div style="display:flex; justify-content:space-between; align-items:center; color:#64748b; font-size:13px; font-weight:700">
            <span>{{ bulkStockDialog.loadingDetails ? '正在读取仓库...' : '将生成 ' + bulkStockDialog.preview.length + ' 条库存草稿' }}</span>
            <span v-if="bulkStockDialog.skipped">跳过 {{ bulkStockDialog.skipped }} 个无可用仓库商品</span>
          </div>
          <el-table :data="bulkStockDialog.preview.slice(0, 8)" size="small" border max-height="260">
            <el-table-column prop="store_name" label="店铺" width="120" show-overflow-tooltip />
            <el-table-column prop="offer_id" label="货号" min-width="150" show-overflow-tooltip />
            <el-table-column prop="warehouse_id" label="仓库 ID" width="110" />
            <el-table-column prop="current_stock" label="当前库存" width="100" />
            <el-table-column prop="target_stock" label="目标库存" width="100" />
          </el-table>
          <div v-if="bulkStockDialog.preview.length > 8" style="font-size:12px; color:#94a3b8">仅预览前 8 条，其余会一起处理。</div>
        </div>
        <template #footer>
          <el-button @click="bulkStockDialog.visible=false">取消</el-button>
          <el-button type="primary" :loading="bulkStockDialog.submitting" @click="saveBulkStockDrafts">
            {{ bulkStockDialog.submitNow ? '保存并提交' : '保存草稿' }}
          </el-button>
        </template>
      </el-dialog>

      <el-dialog v-model="bulkPriceDialog.visible" title="批量改价（跨店铺同 SKU 统一价格）" width="720px" destroy-on-close>
        <el-alert type="info" :closable="false" show-icon style="margin-bottom:12px">
          勾选要改价的商品，可分别设置售价与划线价：按数值直接设定，或按当前值的百分比增减（如 -10 表示降 10%）。售价可设最高价上限，超过则截到上限。留空表示不改。提交后逐店铺提交 Ozon。
        </el-alert>
        <div style="display:flex; flex-direction:column; gap:10px; margin-bottom:14px">
          <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap">
            <span style="font-weight:700; color:#0f172a; white-space:nowrap; width:120px">售价（{{ bulkPriceDialog.rows[0]?.currency_code || 'RUB' }}）</span>
            <el-radio-group v-model="bulkPriceDialog.priceMode" size="small">
              <el-radio-button label="value">按数值</el-radio-button>
              <el-radio-button label="percent">按比例 %</el-radio-button>
            </el-radio-group>
            <el-input-number v-model="bulkPriceDialog.newPrice" :controls="false" :precision="2" :placeholder="bulkPriceDialog.priceMode === 'percent' ? '如 -10' : '新售价'" style="width:160px" />
          </div>
          <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap">
            <span style="font-weight:700; color:#0f172a; white-space:nowrap; width:120px">售价最高价</span>
            <el-input-number v-model="bulkPriceDialog.maxPrice" :min="0" :controls="false" :precision="2" placeholder="不限" style="width:160px" />
            <span style="font-size:12px; color:#94a3b8">仅限制售价，计算后超过则截到此值</span>
          </div>
          <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap">
            <span style="font-weight:700; color:#0f172a; white-space:nowrap; width:120px">划线价（{{ bulkPriceDialog.rows[0]?.currency_code || 'RUB' }}）</span>
            <el-radio-group v-model="bulkPriceDialog.oldPriceMode" size="small">
              <el-radio-button label="value">按数值</el-radio-button>
              <el-radio-button label="percent">按比例 %</el-radio-button>
            </el-radio-group>
            <el-input-number v-model="bulkPriceDialog.newOldPrice" :controls="false" :precision="2" :placeholder="bulkPriceDialog.oldPriceMode === 'percent' ? '如 10' : '新划线价'" style="width:160px" />
          </div>
        </div>
        <el-table :data="bulkPriceDialog.rows" max-height="360" border size="small" style="width:100%">
          <el-table-column type="selection" width="44" :selectable="() => true" @selection-change="(rows) => { bulkPriceDialog.rows.forEach(r => r.selected = rows.includes(r)); }" />
          <el-table-column label="货号" min-width="150" show-overflow-tooltip prop="offer_id" />
          <el-table-column label="商品" min-width="160" show-overflow-tooltip prop="name" />
          <el-table-column label="当前售价" width="100" align="right">
            <template #default="{ row }">{{ row.currency_code }} {{ Number(row.price).toFixed(2) }}</template>
          </el-table-column>
          <el-table-column label="当前划线价" width="110" align="right">
            <template #default="{ row }">
              <span v-if="row.old_price > 0">{{ row.currency_code }} {{ Number(row.old_price).toFixed(2) }}</span>
              <span v-else style="color:#c0c4cc">-</span>
            </template>
          </el-table-column>
          <el-table-column label="促销价" width="100" align="right">
            <template #default="{ row }">
              <span v-if="row.marketing_seller_price > 0" style="color:#f56c6c; font-weight:700">{{ Number(row.marketing_seller_price).toFixed(2) }}</span>
              <span v-else style="color:#c0c4cc">-</span>
            </template>
          </el-table-column>
        </el-table>
        <template #footer>
          <el-button @click="bulkPriceDialog.visible=false">取消</el-button>
          <el-button type="primary" :loading="bulkPriceDialog.submitting" @click="saveBulkPrices">提交改价</el-button>
        </template>
      </el-dialog>

      <!-- ===== v2.2.9.126 被跟卖商品（插件巡查跟卖采集 → ozon_follow_sellers）===== -->
      <el-drawer v-model="follow.visible" title="被跟卖商品" size="1180px" append-to-body destroy-on-close>
        <div style="display:flex; flex-direction:column; gap:12px">
          <!-- v2.2.9.127 定向查询：只查你粘贴的 SKU，不做整店扫描 -->
          <div style="border:1px solid #dbeafe; border-radius:10px; padding:14px 16px; background:#f8fbff">
            <div style="display:flex; align-items:center; gap:8px; margin-bottom:8px; flex-wrap:wrap">
              <span style="font-size:14px; font-weight:800; color:#0f172a">批量查询跟卖</span>
              <el-tag size="small" type="success" effect="plain">推荐</el-tag>
              <span style="font-size:12px; color:#94a3b8">只查你输入的 SKU，不整店扫描，几十个通常几秒~几十秒出结果</span>
            </div>
            <el-input v-model="follow.batchText" type="textarea" :rows="3" spellcheck="false"
              placeholder="每行一条：Ozon 商品链接、SKU（纯数字）或本地货号都可以；逗号/空格/分号分隔也行。&#10;https://www.ozon.ru/product/pryazha-kid-moher-belyy-4-motka-5618810078/&#10;3859920996" />
            <!-- v2.2.9.136 变体查询开关（默认关）：开了会打开商品页，用户担心影响销量 -->
            <div style="display:flex; align-items:center; gap:8px; margin-top:10px; flex-wrap:wrap">
              <el-switch :model-value="follow.queryVariants" @change="setQueryVariants" />
              <span style="font-size:13px; font-weight:700; color:#334155">同时查变体 SKU</span>
              <el-tag size="small" :type="follow.queryVariants ? 'warning' : 'info'" effect="plain">
                {{ follow.queryVariants ? '已开启' : '默认关闭' }}
              </el-tag>
              <span style="font-size:12px; color:#94a3b8">
                跟卖者在同一卡片下挂的其它 SKU。开启后会把 Ozon 标签页打开到商品页逐个抓，
                <b>可能影响该商品的浏览数据、且多花时间</b>；不需要就保持关闭。
              </span>
            </div>

            <div style="display:flex; align-items:center; gap:10px; margin-top:10px; flex-wrap:wrap">
              <span style="font-size:13px; font-weight:700; color:#334155; white-space:nowrap">查询范围</span>
              <el-select v-model="follow.storeName" clearable placeholder="全部店铺" style="width:210px" @change="loadFollowed(true)">
                <el-option v-for="s in follow.stores" :key="s.store_name" :label="s.store_name + '（' + s.products + '）'" :value="s.store_name" />
              </el-select>
              <el-button type="primary" :loading="follow.batchBusy" @click="collectFollowBySkus">
                查询这些 SKU 的跟卖（{{ followBatchTokens.length }} 个）
              </el-button>
              <el-button v-if="follow.jobId && ['queued','claimed','running'].includes(follow.jobStatus)" @click="cancelFollowJob">取消当前任务</el-button>
              <span v-if="follow.jobId && ['queued','claimed','running'].includes(follow.jobStatus)" style="font-size:12px; color:#2563eb; font-weight:600">
                进行中：{{ follow.jobPhase || follow.jobStatus }}（{{ follow.jobProcessed }}/{{ follow.jobTotal }}）
              </span>
              <span style="flex:1"></span>
              <el-button link type="info" :loading="follow.collecting" @click="collectFollowData">整店采集（慢，约 25–35 分钟）</el-button>
            </div>
            <div style="font-size:12px; color:#94a3b8; margin-top:8px; line-height:1.7">
              同一货号常同时铺在多个店铺。想只查某个店，先在「查询范围」里选中它 —— 否则可能取到别的店的同名商品。
            </div>
          </div>

          <!-- v1.5 排除店铺：按卖家名把自己店群剔掉，否则自家店会被算成跟卖 -->
          <div style="border:1px solid #fde68a; border-radius:10px; padding:12px 14px; background:#fffbeb">
            <div style="display:flex; gap:12px; align-items:flex-start; flex-wrap:wrap">
              <div style="flex:1; min-width:320px">
                <div style="font-size:13px; font-weight:800; color:#92400e; margin-bottom:6px">
                  排除店铺（卖家名）
                  <span style="font-weight:400; color:#b45309; margin-left:6px">逗号或换行分隔，不分大小写。把自己店群都填进来，避免把自家店当成跟卖踢掉。</span>
                </div>
                <el-input v-model="follow.excludeSellers" type="textarea" :rows="2" spellcheck="false"
                  placeholder="例：Xiami Official Store,Three Latte,Eight middle" />
              </div>
              <div style="display:flex; flex-direction:column; gap:6px">
                <el-button size="small" @click="fillMyStoresAsExclude">一键填入我的店铺</el-button>
                <el-button size="small" type="primary" plain @click="saveFollowExclude">应用</el-button>
              </div>
            </div>
            <div v-if="follow.summary.excluded_followers" style="font-size:12px; color:#b45309; margin-top:8px">
              已按排除名单剔掉 <b>{{ follow.summary.excluded_followers }}</b> 条跟卖记录
            </div>
          </div>

          <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center">
            <el-input v-model="follow.q" clearable placeholder="搜索货号 / 商品名" style="width:260px" @keyup.enter="loadFollowed(true)" />
            <el-input-number v-model="follow.minFollowers" :min="1" :max="999" style="width:140px" @change="loadFollowed(true)" />
            <span style="font-size:12px; color:#94a3b8; margin-left:-4px">最少跟卖卖家数</span>
            <el-button @click="loadFollowed(true)">刷新列表</el-button>
            <!-- v1.5 一键复制：不用再一个个点进「跟卖卖家」看 -->
            <el-button type="danger" plain :loading="lowerBusy" @click="copyLowerSkus">
              复制比我低价的跟卖 SKU
            </el-button>
            <el-button plain :loading="lowerBusy" @click="exportLowerSkusCsv">导出这些 SKU</el-button>
            <el-button type="danger" :disabled="!follow.selected.length" :loading="follow.deleting" @click="deleteSelectedProducts">
              删除所选{{ follow.selected.length ? '（' + follow.selected.length + '）' : '' }}
            </el-button>
            <el-button link type="info" size="small" @click="restoreDeletedProducts">恢复已删除</el-button>
            <span style="font-size:12px; color:#94a3b8">（列表按上面的「查询范围」店铺筛选）</span>
          </div>

          <!-- v2.2.9.132 查询范围：默认只看最新一次查询，避免新旧数据混在一起 -->
          <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap">
            <span style="font-size:13px; font-weight:700; color:#334155; white-space:nowrap">查询范围</span>
            <el-radio-group :model-value="follow.batch" size="small" @change="setFollowBatch">
              <el-radio-button value="latest">只看最新一次查询</el-radio-button>
              <el-radio-button value="all">全部（含之前查的）</el-radio-button>
            </el-radio-group>
            <span style="font-size:12px; color:#94a3b8">默认只显示最近一次提交的结果，避免分不清哪批是这次的</span>
          </div>

          <!-- v1.5 分类：按「有没人比我低价」划分（比价用 Ozon 的竞品最低价，同币种） -->
          <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap">
            <span style="font-size:13px; font-weight:700; color:#334155; white-space:nowrap">分类</span>
            <el-radio-group v-model="follow.priceClass" size="small" @change="loadFollowed(true)">
              <el-radio-button value="all">全部</el-radio-button>
              <el-radio-button value="lower">有比我低价（{{ classCount('lower') }}）</el-radio-button>
              <el-radio-button value="not_lower">没人比我低（{{ classCount('not_lower') }}）</el-radio-button>
              <el-radio-button value="unknown">价格未知（{{ classCount('unknown') }}）</el-radio-button>
            </el-radio-group>
            <span style="font-size:12px; color:#94a3b8">「我的价」= 你在该商品卡片上的自家报价（卢布），与跟卖价同币种；不需要商品在商品库里</span>
          </div>

          <!-- 算不出「我的价」时给出可操作的原因 -->
          <el-alert
            v-if="classCount('unknown') > 0 && !follow.excludeSellers"
            type="warning" :closable="false" show-icon style="margin-bottom:2px">
            <template #title>
              还有 {{ classCount('unknown') }} 个商品算不出「谁比你低」：<b>没有设置「排除店铺（卖家名）」</b>。
            </template>
            <div style="font-size:12px; line-height:1.8">
              Ozon 的商品卡片上<b>没有「这是我」的标记</b>，系统只能靠店名认出哪个卖家是你（同时也是卡片主卖家时不在“其他卖家”列表里）。
              请把你自己的 Ozon 店名填进上面的黄色输入框并点「应用」，就能算出你和别人的价差。
            </div>
          </el-alert>
          <el-alert
            v-else-if="classCount('unknown') > 0"
            type="info" :closable="false" show-icon style="margin-bottom:2px">
            <template #title>
              还有 {{ classCount('unknown') }} 个商品没算出价：<b>采集插件版本较旧</b>，不返回商品页上的价格。
            </template>
            <div style="font-size:12px; line-height:1.8">
              「我的价」优先读 Ozon 商品页上的绿标价（2.2.9.131+ 的插件才会带回来），
              拿不到时才回退商品库价。请到「店铺管理 → 下载插件」更新到最新版（当前 2.2.9.132）后重载插件，
              再重查一次即可。
            </div>
          </el-alert>

          <div style="font-size:13px; color:#475569">
            被跟卖商品 <b style="color:#dc2626">{{ follow.summary.products }}</b> 个 ·
            跟卖卖家合计 <b>{{ follow.summary.followers }}</b> 条 ·
            数据时间 {{ fmtTime(follow.summary.scanned_at) }}
          </div>

          <el-table :data="follow.items" v-loading="follow.loading" border size="small"
            max-height="calc(100vh - 330px)"
            @selection-change="(rows) => { follow.selected = rows; }">
            <el-table-column type="selection" width="42" />
            <template #empty>
              <div style="padding:26px 12px; display:flex; flex-direction:column; align-items:center; gap:10px">
                <div style="font-size:15px; font-weight:800; color:#64748b">还没有跟卖数据</div>
                <div style="font-size:12px; color:#94a3b8; max-width:620px; line-height:1.8; text-align:center">
                  跟卖数据靠插件在浏览器里抓 Ozon 商品卡片上的其他卖家（服务端抓不到）。<br />
                  把要查的 SKU 粘到上面的「批量查询跟卖」里点按钮即可 —— 几十个 SKU 通常几秒到几十秒就有结果。
                </div>
                <el-button type="primary" :loading="follow.batchBusy" @click="collectFollowBySkus">查询上面的 SKU（{{ followBatchTokens.length }} 个）</el-button>
              </div>
            </template>
            <el-table-column label="图" width="70">
              <template #default="{ row }">
                <span style="display:inline-block" @mouseenter="showZoom(row.image, row.name || row.offer_id, $event)" @mousemove="moveZoom" @mouseleave="hideZoom">
                <el-image :src="row.image" style="width:46px; height:46px; border-radius:6px; background:#f1f5f9; cursor:zoom-in" fit="cover" preview-teleported hide-on-click-modal :preview-src-list="row.image ? [row.image] : []">
                  <template #error><div style="height:46px; display:flex; align-items:center; justify-content:center; color:#cbd5e1; font-size:11px">无图</div></template>
                </el-image>
                </span>
              </template>
            </el-table-column>
            <el-table-column label="商品" min-width="260" show-overflow-tooltip>
              <template #default="{ row }">
                <div style="font-weight:700; color:#0f172a">
                  {{ row.name || '(卡片上没抓到商品名)' }}
                  <el-tag v-if="row.from_card" size="small" type="success" effect="plain" style="margin-left:4px">卡片</el-tag>
                </div>
                <div style="font-size:12px; color:#94a3b8">货号 {{ row.offer_id }} · Ozon SKU {{ row.product_id || '-' }}</div>
              </template>
            </el-table-column>
            <el-table-column label="店铺" width="130" show-overflow-tooltip>
              <template #default="{ row }">{{ row.follow_store_name || '-' }}</template>
            </el-table-column>
            <el-table-column label="跟卖卖家" width="100" align="center">
              <template #default="{ row }"><el-tag type="danger" size="small" effect="dark">{{ row.follower_count }}</el-tag></template>
            </el-table-column>
            <el-table-column label="分类" width="130" align="center">
              <template #default="{ row }">
                <el-tag :type="classTag(row).type" size="small" effect="plain">{{ classTag(row).text }}</el-tag>
                <div v-if="row.lower_count" style="font-size:10px; color:#dc2626">{{ row.lower_count }} 个比我低</div>
              </template>
            </el-table-column>
            <el-table-column label="我的价(我店铺报价)" width="150" align="right">
              <template #default="{ row }">
                <span v-if="row.my_price !== null" style="font-weight:700">{{ row.my_price }} ₽</span>
                <span v-else style="color:#c0c4cc">-</span>
                <div v-if="row.my_price_source === 'card-price'" style="font-size:10px; color:#16a34a">
                  Ozon 商品页绿标价<span v-if="row.list_price_text">（常规 {{ row.list_price_text }}）</span>
                </div>
                <div v-else-if="row.my_price_source === 'card-store'" style="font-size:10px; color:#16a34a">
                  {{ row.my_store_name || '我的店铺' }} 在卡片上的报价
                </div>
                <div v-else-if="row.my_price_source === 'db'" style="font-size:10px; color:#f59e0b">
                  卡片上没找到「{{ row.my_store_name || '我的店铺' }}」（可能是主卖家），用的是库里价折算
                </div>
                <div v-else-if="row.my_price_source === 'card-group'" style="font-size:10px; color:#94a3b8">
                  库里没这商品，取自家店群最低
                </div>
              </template>
            </el-table-column>
            <el-table-column label="我店群在卡片上的报价" width="180" align="right">
              <template #default="{ row }">
                <div v-for="g in (row.my_group_prices || [])" :key="g.name" style="font-size:11px; color:#64748b">
                  {{ g.name }} <span style="font-family:monospace">{{ g.price }} ₽</span>
                </div>
                <span v-if="!(row.my_group_prices || []).length" style="color:#c0c4cc">-</span>
              </template>
            </el-table-column>
            <el-table-column label="别人最低价" width="110" align="right">
              <template #default="{ row }">
                <span v-if="row.rival_min_price !== null" style="font-weight:700; color:#dc2626">{{ row.rival_min_price }} ₽</span>
                <span v-else style="color:#c0c4cc">-</span>
              </template>
            </el-table-column>
            <el-table-column label="价差" width="100" align="right">
              <template #default="{ row }">
                <span v-if="row.price_gap !== null" :style="{ color: row.price_gap < 0 ? '#dc2626' : '#16a34a', fontWeight: 700 }">
                  {{ row.price_gap > 0 ? '+' : '' }}{{ row.price_gap }}
                </span>
                <span v-else style="color:#c0c4cc">-</span>
              </template>
            </el-table-column>
            <el-table-column label="最低跟卖价(买家币种)" width="150" align="right">
              <template #default="{ row }">
                <span v-if="row.min_follower_price !== null" style="color:#64748b">{{ row.min_follower_price }} ₽</span>
                <span v-else style="color:#c0c4cc">-</span>
              </template>
            </el-table-column>
            <el-table-column label="数据时间" width="140">
              <template #default="{ row }">{{ fmtTime(row.scanned_at) }}</template>
            </el-table-column>
            <el-table-column label="操作" width="160" fixed="right">
              <template #default="{ row }">
                <el-button link type="primary" size="small" @click="openFollowers(row)">跟卖卖家</el-button>
                <el-button link type="primary" size="small" @click="copyText(row.offer_id, '货号')">复制货号</el-button>
              </template>
            </el-table-column>
          </el-table>

          <div style="display:flex; justify-content:flex-end">
            <el-pagination
              v-model:current-page="follow.page"
              v-model:page-size="follow.pageSize"
              :total="follow.total"
              :page-sizes="[20, 50, 100, 200]"
              layout="total, sizes, prev, pager, next"
              @size-change="loadFollowed(true)"
              @current-change="loadFollowed(false)" />
          </div>
        </div>

        <!-- v2.2.9.133 加宽到 760：多了「删除所选」按钮 + 多选列，560 会把按钮行挤出去 -->
        <el-drawer v-model="followerDrawer.visible" title="跟卖卖家列表" size="760px" append-to-body destroy-on-close>
          <div v-if="followerDrawer.name" style="font-size:13px; color:#475569; margin-bottom:6px">{{ followerDrawer.name }}</div>
          <div style="font-size:12px; color:#94a3b8; margin-bottom:6px">货号：{{ followerDrawer.offerId }}</div>
          <div style="font-size:12px; color:#475569; margin-bottom:6px; line-height:1.9">
            <span v-if="followerDrawer.myPriceRub !== null">
              我的价
              <b v-if="followerDrawer.myPriceSource === 'card-price'">{{ followerDrawer.myPriceRub }} ₽</b>
              <b v-else>{{ followerDrawer.myPrice }} CNY（≈ {{ followerDrawer.myPriceRub }} ₽）</b>
              <span v-if="followerDrawer.myPriceSource === 'card-price'" style="color:#16a34a">（Ozon 卡片绿标价{{ followerDrawer.listPriceText ? '，常规 ' + followerDrawer.listPriceText : '' }}）</span>
              ·
            </span>
            共 <b>{{ followerDrawer.items.length }}</b> 个卖家
            <span style="color:#dc2626; font-weight:700"> · 比我低 {{ followerDrawer.lowerCount }} 个</span>
            <span v-if="followerDrawer.excludedCount" style="color:#b45309"> · 已在排除名单里 {{ followerDrawer.excludedCount }} 个</span>
            <span v-if="followerDrawer.items.filter(x => x.from_variant).length" style="color:#2563eb"> · 其中 <b>{{ followerDrawer.items.filter(x => x.from_variant).length }}</b> 条来自变体补全</span>
          </div>
          <!-- v2.2.9.138 「变体 SKU 数」和「卖家数」是两回事，之前用户把两者混了，这里分开写清楚 -->
          <div v-if="followerDrawer.variantSkus.length" style="font-size:12px; color:#475569; margin-bottom:6px">
            该卡片共 <b style="color:#2563eb">{{ followerDrawer.variantSkus.length }}</b> 个变体 SKU（规格组合）
            <el-tooltip placement="top">
              <template #content>
                <div style="max-width:420px; line-height:1.8">
                  <div style="margin-bottom:4px">来自商品页 webAspects（规格矩阵），是<b>整个卡片有多少个 SKU</b>，与「卖家数」不是一个概念。</div>
                  <div style="font-family:monospace">{{ followerDrawer.variantSkus.join(', ') }}</div>
                </div>
              </template>
              <span style="color:#2563eb; cursor:pointer; margin-left:4px">查看全部</span>
            </el-tooltip>
            <span style="color:#94a3b8"> · 其中 {{ variantWithFollowers }} 个有其他卖家</span>
          </div>
          <div style="font-size:11px; color:#94a3b8; margin-bottom:10px">
            我的价取自 Ozon 商品页上的绿标价（与跟卖价同为卢布，直接比较）；只有卡片上取不到时才回退库里价折汇率 —— 与列表页同一套口径。
          </div>
          <div style="margin-bottom:10px; display:flex; gap:10px; align-items:center; flex-wrap:wrap">
            <el-button size="small" @click="copyAllFollowerSku">复制全部跟卖 SKU</el-button>
            <el-button size="small" type="danger" plain :disabled="!followerDrawer.lowerCount" @click="copyLowerFollowerSku">
              复制「比我低价」SKU（{{ followerDrawer.lowerCount }}）
            </el-button>
            <el-button size="small" @click="exportFollowerCsv">导出 CSV</el-button>
            <el-button size="small" type="danger" :disabled="!followerDrawer.selected.length"
              :loading="followerDrawer.deleting" @click="deleteSelectedSellers">
              删除所选{{ followerDrawer.selected.length ? '（' + followerDrawer.selected.length + '）' : '' }}
            </el-button>
            <el-checkbox v-model="followerDrawer.onlyLower" size="small">只看比我低价（{{ followerDrawer.lowerCount }}）</el-checkbox>
            <el-checkbox v-model="followerDrawer.hideExcluded" size="small">隐藏已排除的卖家</el-checkbox>
          </div>
          <el-table :data="followerRows" v-loading="followerDrawer.loading" size="small" border max-height="70vh"
            @selection-change="(rows) => { followerDrawer.selected = rows; }">
            <el-table-column type="selection" width="42" />
            <el-table-column label="图" width="60">
              <template #default="{ row }">
                <el-image v-if="row.follower_image" :src="row.follower_image" style="width:38px; height:38px; border-radius:5px; background:#f1f5f9" fit="cover" preview-teleported hide-on-click-modal :preview-src-list="[row.follower_image]">
                  <template #error><div style="height:38px; display:flex; align-items:center; justify-content:center; color:#cbd5e1; font-size:10px">无图</div></template>
                </el-image>
                <span v-else style="color:#cbd5e1; font-size:11px">-</span>
              </template>
            </el-table-column>
            <el-table-column label="卖家 SKU" min-width="130">
              <template #default="{ row }"><span style="font-family:monospace">{{ row.follower_sku }}</span></template>
            </el-table-column>
            <!-- ⚠️ 这一列**不能加 show-overflow-tooltip**：它会给单元格加
                 overflow:hidden + 单行省略号，把行内的「比我低 / 已排除」标签直接裁掉
                 （数据是对的、排序也对，就是看不见标签 —— 用户反馈过）。
                 所以标签单独放一行用 block 渲染，永远可见。 -->
            <el-table-column label="卖家名" min-width="150">
              <template #default="{ row }">
                <div :style="{ color: row.excluded ? '#b45309' : '#0f172a', wordBreak: 'break-all' }">{{ row.follower_name || '-' }}</div>
                <div v-if="row.lower_than_my || row.excluded || row.from_variant" style="margin-top:2px; display:flex; gap:4px; flex-wrap:wrap">
                  <el-tag v-if="row.lower_than_my" size="small" type="danger" effect="dark">比我低</el-tag>
                  <el-tag v-if="row.excluded" size="small" type="warning" effect="plain">已排除</el-tag>
                  <!-- v2.2.9.134 这条是通过「变体 SKU → 查它的卖家」补出来的，
                       即该卖家在同一卡片下挂的其它 SKU -->
                  <el-tag v-if="row.from_variant" size="small" type="primary" effect="plain">变体</el-tag>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="售价" width="110" align="right">
              <template #default="{ row }">{{ row.follower_price || '-' }}</template>
            </el-table-column>
            <el-table-column label="操作" width="80">
              <template #default="{ row }">
                <el-button link type="primary" size="small" @click="copyText(row.follower_sku, 'SKU')">复制</el-button>
              </template>
            </el-table-column>
          </el-table>
        </el-drawer>
      </el-drawer>

      <!-- v1.5 缩略图悬浮放大 -->
      <div v-if="zoom.visible" :style="{ position: 'fixed', left: zoom.x + 'px', top: zoom.y + 'px', zIndex: 3000, pointerEvents: 'none' }">
        <img :src="zoom.src" style="width:320px; height:320px; object-fit:contain; background:#fff; border:1px solid #e2e8f0; border-radius:10px; box-shadow:0 12px 34px rgba(15,23,42,.24)" />
        <div v-if="zoom.title" style="margin-top:4px; max-width:320px; font-size:12px; color:#475569; background:rgba(255,255,255,.96); border:1px solid #e2e8f0; border-radius:6px; padding:4px 8px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">{{ zoom.title }}</div>
      </div>
    </div>
  `
};
