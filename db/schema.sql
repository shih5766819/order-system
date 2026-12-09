-- 小森食堂 點餐系統：建表語法
-- 用法：整段複製，貼到 Supabase 的 SQL Editor，按 Run。
-- 重複執行也可以：資料表已經存在就跳過，菜單示範資料不會重複新增。

-- 菜單餐點：五項示範資料，這一版不提供修改畫面
create table if not exists public.menu_items (
  id          smallint primary key,
  name        text     not null,
  price       integer  not null check (price > 0),
  sort_order  integer  not null
);

-- 訂單：一張單一筆，編號從 1 開始的流水號
create table if not exists public.orders (
  id            bigint generated always as identity primary key,
  table_no      smallint    not null check (table_no between 1 and 10),
  status        text        not null default 'pending'
                            check (status in ('pending', 'preparing', 'completed')),
  total         integer     not null check (total >= 0),
  created_at    timestamptz not null default now(),
  accepted_at   timestamptz,
  completed_at  timestamptz
);

-- 訂單品項：名稱與單價在送出時抄一份，之後菜單改價不影響舊訂單
create table if not exists public.order_items (
  id            bigint generated always as identity primary key,
  order_id      bigint   not null references public.orders (id) on delete cascade,
  menu_item_id  smallint not null references public.menu_items (id),
  name          text     not null,
  unit_price    integer  not null check (unit_price > 0),
  qty           integer  not null check (qty between 1 and 20)
);

create index if not exists orders_status_created_idx on public.orders (status, created_at);
create index if not exists order_items_order_idx on public.order_items (order_id);

-- 菜單示範資料（虛構）
insert into public.menu_items (id, name, price, sort_order) values
  (1, '牛肉麵', 180, 1),
  (2, '餛飩湯',  90, 2),
  (3, '滷肉飯',  60, 3),
  (4, '燙青菜',  50, 4),
  (5, '紅茶',    30, 5)
on conflict (id) do nothing;

-- 開啟 Row Level Security，不建立任何 policy：
-- 網頁上的任何人都不能直接讀寫，只有後端用 secret key 能存取
alter table public.menu_items  enable row level security;
alter table public.orders      enable row level security;
alter table public.order_items enable row level security;

-- 建立訂單：訂單與品項在同一個交易裡寫入，要嘛全部成功、要嘛全部不算
-- p_items 的格式：[{"menu_item_id":1,"name":"牛肉麵","unit_price":180,"qty":1}, ...]
-- 欄位檢查與金額計算由後端先做好；這裡的 check 限制是第二道防線
create or replace function public.create_order(p_table_no smallint, p_total integer, p_items jsonb)
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  new_id bigint;
begin
  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception '請至少選一項餐點';
  end if;

  insert into public.orders (table_no, total)
  values (p_table_no, p_total)
  returning id into new_id;

  insert into public.order_items (order_id, menu_item_id, name, unit_price, qty)
  select new_id,
         (item ->> 'menu_item_id')::smallint,
         item ->> 'name',
         (item ->> 'unit_price')::integer,
         (item ->> 'qty')::integer
  from jsonb_array_elements(p_items) as item;

  return new_id;
end;
$$;

-- 只讓後端（secret key）呼叫這個函式
revoke execute on function public.create_order(smallint, integer, jsonb) from public, anon, authenticated;
grant  execute on function public.create_order(smallint, integer, jsonb) to service_role;
