-- =====================================================================
-- TSAT（Temple-service appointment time）階段 1：建立資料表
-- 執行方式：Supabase 後台 > SQL Editor，整份貼上後執行一次
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 一、預約（bookings）
-- ---------------------------------------------------------------------
create table public.bookings (
  id                bigint generated always as identity primary key,
  booking_date      date        not null,               -- 預約日期（臺灣時間）
  start_hour        smallint    not null,               -- 開始時間，13 代表 13:00–14:00
  line_user_id      text        not null,               -- 預約人的 LINE 使用者 ID
  line_display_name text,                               -- 預約人的 LINE 顯示名稱
  name              text        not null,               -- 信眾填寫的姓名
  service           text        not null,               -- 服務事項
  status            text        not null default 'booked',  -- booked 已預約／cancelled 已取消
  created_at        timestamptz not null default now(),
  cancelled_at      timestamptz,                        -- 取消時間
  cancelled_by      text,                               -- 執行取消的管理者 LINE 使用者 ID

  -- 只接受 13–19 點開始的時段
  constraint bookings_start_hour_check
    check (start_hour between 13 and 19),

  -- 只接受週四（4）與週六（6）
  constraint bookings_weekday_check
    check (extract(isodow from booking_date) in (4, 6)),

  -- 姓名去除前後空白後須為 1–30 字
  constraint bookings_name_check
    check (char_length(btrim(name)) between 1 and 30),

  -- 服務事項只接受這四項
  constraint bookings_service_check
    check (service in ('問事', '收驚', '改運解厄', '補財庫')),

  constraint bookings_status_check
    check (status in ('booked', 'cancelled'))
);

-- 同一日期、同一時段只能有一筆「已預約」。
-- 只對 status = 'booked' 生效，所以取消後該時段會自動重新開放，取消紀錄也保留。
create unique index bookings_slot_unique
  on public.bookings (booking_date, start_hour)
  where status = 'booked';

-- 加快「查某位信眾目前的預約」
create index bookings_user_idx
  on public.bookings (line_user_id)
  where status = 'booked';

-- ---------------------------------------------------------------------
-- 二、管理者（admins）
-- ---------------------------------------------------------------------
create table public.admins (
  line_user_id text primary key,                        -- 管理者的 LINE 使用者 ID
  display_name text        not null,                    -- 備註名稱，方便辨識是誰
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 三、暫停服務（closures）
-- ---------------------------------------------------------------------
create table public.closures (
  id           bigint generated always as identity primary key,
  closure_date date        not null,                    -- 暫停日期
  start_hour   smallint,                                -- 暫停的時段；留空（null）代表整天
  reason       text        not null,                    -- 暫停原因，顯示在格子上
  created_by   text        not null,                    -- 設定的管理者 LINE 使用者 ID
  created_at   timestamptz not null default now(),

  constraint closures_start_hour_check
    check (start_hour is null or start_hour between 13 and 19),

  constraint closures_reason_check
    check (char_length(btrim(reason)) between 1 and 50)
);

-- 同一天的同一時段（或整天）不重複設定。
-- 整天暫停的 start_hour 是 null，這裡以 0 代表，才能納入唯一性檢查。
create unique index closures_slot_unique
  on public.closures (closure_date, coalesce(start_hour, 0));

-- ---------------------------------------------------------------------
-- 四、權限：前端一律不能直接讀寫，只有後端函式可以
-- ---------------------------------------------------------------------

-- 開啟資料列層級安全性（Row Level Security）。
-- 不建立任何放行規則，等於拒絕所有來自前端的存取。
alter table public.bookings enable row level security;
alter table public.admins   enable row level security;
alter table public.closures enable row level security;

-- 再收回前端角色的資料表權限，作為第二道防線
revoke all on public.bookings, public.admins, public.closures from anon, authenticated;

-- 後端函式使用的 service_role 擁有完整權限
grant all on public.bookings, public.admins, public.closures to service_role;

commit;
