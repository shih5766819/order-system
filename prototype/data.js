/* 小森食堂 點餐系統原型：虛構資料與假的「後端」。
   原型沒有真的後端和資料庫，訂單存在這個瀏覽器的 localStorage，
   所以要用同一個瀏覽器打開客人端和廚房端，才看得到同一筆訂單。
   正式版要改成：前端呼叫後端 API，後端把訂單存進資料庫。 */

const SHOP_NAME = '小森食堂';

const TABLES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

const MENU = [
  { id: 1, name: '牛肉麵', price: 180 },
  { id: 2, name: '餛飩湯', price: 90 },
  { id: 3, name: '滷肉飯', price: 60 },
  { id: 4, name: '燙青菜', price: 50 },
  { id: 5, name: '紅茶', price: 30 },
];

/* 訂單狀態：只能照順序往下走 */
const STATUS = {
  pending:   { label: '待接單', customerText: '訂單已送出，等廚房接單', next: 'preparing', action: '接單' },
  preparing: { label: '準備中', customerText: '準備中',                 next: 'completed', action: '已送餐' },
  completed: { label: '已完成', customerText: '訂單已完成，請到櫃檯結帳', next: null,        action: null },
};

const POLL_MS = 5000; // 客人頁、廚房頁每 5 秒查一次

function money(n) { return 'NT$' + n; }
function timeText(iso) {
  const d = new Date(iso);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/* 以下是假的後端：正式版由 Node.js＋資料庫取代 */
const FakeBackend = {
  KEY: 'komori-orders',
  all() { try { return JSON.parse(localStorage.getItem(this.KEY) || '[]'); } catch (_) { return []; } },
  save(list) { localStorage.setItem(this.KEY, JSON.stringify(list)); },
  create(tableNo, items) {
    // 後端自己再檢查一次、自己重算金額
    if (!TABLES.includes(tableNo)) throw new Error('請選擇桌號');
    if (!items.length) throw new Error('請至少選一項餐點');
    const lines = items.map((it) => {
      const m = MENU.find((x) => x.id === it.id);
      if (!m) throw new Error('菜單上沒有這項餐點');
      if (!Number.isInteger(it.qty) || it.qty < 1) throw new Error('數量至少要 1');
      if (it.qty > 20) throw new Error('單項最多 20 份');
      return { id: m.id, name: m.name, price: m.price, qty: it.qty };
    });
    const list = this.all();
    const order = {
      id: list.length ? Math.max(...list.map((o) => o.id)) + 1 : 1,
      tableNo,
      status: 'pending',
      items: lines,
      total: lines.reduce((s, l) => s + l.price * l.qty, 0),
      createdAt: new Date().toISOString(),
    };
    list.push(order);
    this.save(list);
    return order;
  },
  get(id) { return this.all().find((o) => o.id === id) || null; },
  advance(id, to) {
    const list = this.all();
    const o = list.find((x) => x.id === id);
    if (!o) throw new Error('找不到這筆訂單');
    if (STATUS[o.status].next !== to) throw new Error('狀態只能照順序往下走');
    o.status = to;
    this.save(list);
    return o;
  },
  clear() { localStorage.removeItem(this.KEY); },
};
