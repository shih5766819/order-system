/* 小森食堂 點餐系統：後端
   - 提供 public/ 裡的三個畫面
   - 提供 API：查菜單、送出訂單、查訂單、廚房清單、廚房改狀態
   - 用 secret key 連 Supabase；金鑰只從 .env 讀，不會送到前端 */

require('dotenv').config({ quiet: true });
const path = require('node:path');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const PORT = Number(process.env.PORT) || 3000;
const TABLES = { min: 1, max: 10 };
const QTY = { min: 1, max: 20 };
const STATUS_FLOW = ['pending', 'preparing', 'completed'];
// 別台平板已經改過時，回給廚房的話
const ALREADY_DONE = { preparing: '這筆訂單已經接單', completed: '這筆訂單已經送餐' };

/* ---------- 啟動前檢查 .env ---------- */

// 檢查 .env 有沒有填好；沒填好就用白話說明缺什麼，然後結束
function checkEnv() {
  const problems = [];
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SECRET_KEY || '').trim();
  if (!url) problems.push('缺少 SUPABASE_URL：請在 .env 填入 Supabase 專案網址（Project Settings → Data API → API URL）。');
  else if (!/^https:\/\/[^/]+\.supabase\.co\/?$/.test(url)) problems.push('SUPABASE_URL 的格式不對：只要到 .supabase.co 為止，例如 https://abcdefgh.supabase.co，後面不要有 /rest/v1/。');
  if (!key) problems.push('缺少 SUPABASE_SECRET_KEY：請在 .env 填入 Supabase 的 secret key（Settings → API Keys）。');
  else if (key.startsWith('sb_publishable_')) problems.push('SUPABASE_SECRET_KEY 填到的是 publishable key，請改填 secret key（Settings → API Keys）。');
  if (problems.length) {
    console.error('\n伺服器沒有啟動，因為 .env 還沒設好：');
    problems.forEach((p) => console.error('  - ' + p));
    console.error('\n.env 放在專案根目錄，格式可以參考 .env.example。變數名稱固定，等號前後不要空白，值不要加引號。\n');
    process.exit(1);
  }
  return { url: url.replace(/\/$/, ''), key };
}

const env = checkEnv();
const db = createClient(env.url, env.key, { auth: { persistSession: false, autoRefreshToken: false } });

/* ---------- 共用小工具 ---------- */

// 回傳一個帶原因的錯誤，讓路由統一處理
function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// 判斷是不是在範圍內的整數（字串、小數、空值都不算）
function isIntBetween(v, min, max) {
  return Number.isInteger(v) && v >= min && v <= max;
}

// 把網址上的訂單編號轉成數字；不是正整數就回傳 null
function parseOrderId(raw) {
  return /^[1-9]\d{0,15}$/.test(String(raw)) ? Number(raw) : null;
}

// 把資料庫的一筆訂單轉成前端用的格式
function toOrder(row) {
  return {
    id: row.id,
    tableNo: row.table_no,
    status: row.status,
    total: row.total,
    createdAt: row.created_at,
    acceptedAt: row.accepted_at,
    completedAt: row.completed_at,
    items: (row.order_items || [])
      .slice()
      .sort((a, b) => a.id - b.id)
      .map((it) => ({ menuItemId: it.menu_item_id, name: it.name, price: it.unit_price, qty: it.qty })),
  };
}

// 台灣時間今天 00:00 的時間點（ISO 格式），用來篩今天完成的訂單
function startOfTaiwanToday() {
  const tw = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return `${tw.toISOString().slice(0, 10)}T00:00:00+08:00`;
}

// 依編號讀一筆訂單（含品項）；找不到回傳 null
async function findOrder(id) {
  const { data, error } = await db.from('orders').select('*, order_items(*)').eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? toOrder(data) : null;
}

// 檢查客人送來的訂單內容；不合格就丟出 400 與原因，合格回傳合併後的品項
function validateOrderInput(body) {
  const { tableNo, items } = body || {};
  if (!isIntBetween(tableNo, TABLES.min, TABLES.max)) throw httpError(400, '請選擇桌號');
  if (!Array.isArray(items) || items.length === 0) throw httpError(400, '請至少選一項餐點');

  const merged = new Map(); // 同一項出現兩次時，先合併數量
  for (const it of items) {
    const id = it && it.menuItemId;
    const qty = it && it.qty;
    if (!Number.isInteger(id)) throw httpError(400, '菜單上沒有這項餐點');
    if (!Number.isInteger(qty) || qty < QTY.min) throw httpError(400, '數量至少要 1');
    merged.set(id, (merged.get(id) || 0) + qty);
  }
  for (const qty of merged.values()) {
    if (qty > QTY.max) throw httpError(400, '單項最多 20 份');
  }
  return merged;
}

/* ---------- API ---------- */

const app = express();
app.use(express.json({ limit: '20kb' }));

// 查菜單：依排序回傳每項餐點的編號、名稱、價格
app.get('/api/menu', async (req, res, next) => {
  try {
    const { data, error } = await db.from('menu_items').select('id, name, price').order('sort_order');
    if (error) throw error;
    res.json(data);
  } catch (err) {
    next(Object.assign(err, { publicMessage: '菜單載入失敗：伺服器讀不到資料庫，請稍後再試一次。' }));
  }
});

// 送出訂單：檢查、照菜單價格重算金額，再存進資料庫
app.post('/api/orders', async (req, res, next) => {
  try {
    const merged = validateOrderInput(req.body);

    const { data: menu, error: menuErr } = await db.from('menu_items').select('id, name, price').in('id', [...merged.keys()]);
    if (menuErr) throw menuErr;
    const byId = new Map(menu.map((m) => [m.id, m]));

    const lines = [];
    for (const [id, qty] of merged) {
      const m = byId.get(id);
      if (!m) throw httpError(400, '菜單上沒有這項餐點');
      lines.push({ menu_item_id: m.id, name: m.name, unit_price: m.price, qty });
    }
    const total = lines.reduce((sum, l) => sum + l.unit_price * l.qty, 0);

    const { data: newId, error: rpcErr } = await db.rpc('create_order', {
      p_table_no: req.body.tableNo,
      p_total: total,
      p_items: lines,
    });
    if (rpcErr) throw rpcErr;

    res.status(201).json(await findOrder(newId));
  } catch (err) {
    next(err);
  }
});

// 查一筆訂單：訂單狀態頁每 5 秒呼叫一次
app.get('/api/orders/:id', async (req, res, next) => {
  try {
    const id = parseOrderId(req.params.id);
    const order = id && (await findOrder(id));
    if (!order) throw httpError(404, '找不到這筆訂單');
    res.json(order);
  } catch (err) {
    next(err);
  }
});

// 廚房清單：所有待接單、準備中，加上今天完成的；最早送出的在前面
app.get('/api/orders', async (req, res, next) => {
  try {
    const { data, error } = await db
      .from('orders')
      .select('*, order_items(*)')
      .or(`status.in.(pending,preparing),completed_at.gte.${startOfTaiwanToday()}`)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true });
    if (error) throw error;
    res.json(data.map(toOrder));
  } catch (err) {
    next(Object.assign(err, { publicMessage: '訂單清單讀取失敗：伺服器讀不到資料庫。' }));
  }
});

// 廚房改狀態：只能往下走一步；兩台平板同時按時只有一台成功
app.patch('/api/orders/:id/status', async (req, res, next) => {
  try {
    const id = parseOrderId(req.params.id);
    const order = id && (await findOrder(id));
    if (!order) throw httpError(404, '找不到這筆訂單');

    const to = req.body && req.body.status;
    const toIdx = STATUS_FLOW.indexOf(to);
    const curIdx = STATUS_FLOW.indexOf(order.status);
    if (toIdx < 1) throw httpError(400, '狀態只能照順序往下走');
    if (toIdx <= curIdx) throw httpError(409, ALREADY_DONE[to]);
    if (toIdx !== curIdx + 1) throw httpError(400, '狀態只能照順序往下走');

    const now = new Date().toISOString();
    const patch = to === 'preparing' ? { status: to, accepted_at: now } : { status: to, completed_at: now };
    // 條件更新：只有狀態還是原本那個時才改，避免兩台平板重複改
    const { data, error } = await db.from('orders').update(patch).eq('id', id).eq('status', order.status).select('id');
    if (error) throw error;
    if (!data.length) throw httpError(409, ALREADY_DONE[to]);

    res.json(await findOrder(id));
  } catch (err) {
    next(err);
  }
});

// 沒有這個 API
app.use('/api', (req, res) => res.status(404).json({ error: '沒有這個 API' }));

/* ---------- 畫面 ---------- */

app.get('/', (req, res) => res.redirect('/order.html'));
app.use(express.static(path.join(__dirname, 'public')));

/* ---------- 錯誤處理 ---------- */

// 統一回傳錯誤：給客人看白話原因；技術細節只印在伺服器的終端機
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: '送來的資料格式不正確' });
  if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
  console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} 失敗：`, err.message || err);
  res.status(500).json({ error: err.publicMessage || '伺服器暫時出了問題，請再試一次。' });
});

app.listen(PORT, () => {
  console.log('小森食堂 點餐系統已啟動：');
  console.log(`  客人點餐頁  http://localhost:${PORT}/order.html`);
  console.log(`  廚房頁      http://localhost:${PORT}/kitchen.html`);
});
