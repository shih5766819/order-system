/* 三個畫面共用的小工具：金額、時間、狀態文字、呼叫後端 API */

const SHOP_NAME = '小森食堂';
const TABLES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const POLL_MS = 5000; // 客人頁、廚房頁每 5 秒向後端查一次
const MAX_QTY = 20;

/* 訂單狀態：只能照順序往下走 */
const STATUS = {
  pending:   { label: '待接單', customerText: '訂單已送出，等廚房接單', next: 'preparing', action: '接單' },
  preparing: { label: '準備中', customerText: '準備中',                 next: 'completed', action: '已送餐' },
  completed: { label: '已完成', customerText: '訂單已完成，請到櫃檯結帳', next: null,        action: null },
};

// 金額顯示成 NT$180
function money(n) { return 'NT$' + n; }

// 把時間顯示成台灣時間的「時:分」
function timeText(iso) {
  return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}

// 把文字裡的特殊符號換掉，避免被當成 HTML
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 呼叫自己的後端 API；連不上時 network 為 true，否則帶回狀態碼與資料
async function api(path, options = {}) {
  const init = { method: options.method || 'GET', headers: { Accept: 'application/json' } };
  if (options.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (_) {
    return { ok: false, network: true, status: 0, data: null };
  }
  let data = null;
  try { data = await res.json(); } catch (_) { /* 回應不是 JSON 時維持 null */ }
  return { ok: res.ok, network: false, status: res.status, data };
}
