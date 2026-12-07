-- =====================================================================
-- TSAT 階段 4：管理功能
-- 執行方式：Supabase 後台 > SQL Editor，整份貼上後執行一次
--
-- 內容：
--   1. 管理者分成兩種權限：最高權限（owner）與一般管理者（admin）
--   2. 預約增加「備註」欄，只有管理者代訂時可填、只有管理者看得到
--   3. 更新 create_booking：管理者不受「每人一筆」限制
--   4. 新增 add_closure：設定暫停服務
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 一、管理者權限
-- ---------------------------------------------------------------------
-- owner：最高權限，可新增與移除一般管理者。只能在這裡（SQL Editor）設定，
--        網頁上無法新增、移除或變更，帳號被盜也動不了最高權限名單。
-- admin：一般管理者，可查看名單、取消預約、暫停服務。
alter table public.admins
  add column role text not null default 'admin';

alter table public.admins
  add constraint admins_role_check check (role in ('owner', 'admin'));

-- ---------------------------------------------------------------------
-- 二、預約備註
-- ---------------------------------------------------------------------
alter table public.bookings
  add column note text;

alter table public.bookings
  add constraint bookings_note_check
  check (note is null or char_length(note) <= 200);

-- ---------------------------------------------------------------------
-- 三、更新 create_booking
-- ---------------------------------------------------------------------
-- 參數多了一個 p_note，所以先移除舊版再建立新版
drop function public.create_booking(date, integer, text, text, text, text);

create function public.create_booking(
  p_date              date,      -- 預約日期（臺灣時間）
  p_hour              integer,   -- 開始時間（13–19）
  p_line_user_id      text,      -- 已由後端驗證過的 LINE 使用者 ID
  p_line_display_name text,      -- LINE 顯示名稱
  p_name              text,      -- 姓名（管理者代訂時為被代訂者的姓名）
  p_service           text,      -- 服務事項
  p_note              text default null   -- 備註（只有管理者的預約會存）
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_now        timestamptz := now();
  v_today      date := (v_now at time zone 'Asia/Taipei')::date;
  v_slot_start timestamptz;
  v_is_admin   boolean;
  v_id         bigint;
begin
  -- 1. 時段必須是週四或週六的 13–19 點
  if p_date is null or p_hour is null
     or p_hour not between 13 and 19
     or extract(isodow from p_date) not in (4, 6) then
    return jsonb_build_object('ok', false, 'error', 'invalid_slot');
  end if;

  -- 2. 時段尚未開始
  v_slot_start := (p_date + make_interval(hours => p_hour)) at time zone 'Asia/Taipei';
  if v_slot_start <= v_now then
    return jsonb_build_object('ok', false, 'error', 'slot_past');
  end if;

  -- 3. 只能預約 30 天內（此數字須與後端函式的 BOOKING_WINDOW_DAYS 相同）
  if p_date > v_today + 30 then
    return jsonb_build_object('ok', false, 'error', 'too_far');
  end if;

  -- 4. 鎖住這位使用者，避免同一人同時送出兩次
  perform pg_advisory_xact_lock(hashtextextended(p_line_user_id, 0));

  -- 5. 鎖住這一天，避免「預約」與「設定暫停服務」同時進行而互相錯過
  perform pg_advisory_xact_lock(hashtextextended('day:' || to_char(p_date, 'YYYY-MM-DD'), 0));

  v_is_admin := exists (select 1 from admins where line_user_id = p_line_user_id);

  -- 6. 每個 LINE 帳號同時只能有一筆尚未到期的預約；管理者不受此限
  if not v_is_admin and exists (
    select 1
    from bookings
    where line_user_id = p_line_user_id
      and status = 'booked'
      and ((booking_date + make_interval(hours => start_hour + 1)) at time zone 'Asia/Taipei') > v_now
  ) then
    return jsonb_build_object('ok', false, 'error', 'already_booked');
  end if;

  -- 7. 暫停服務的時段不可預約（start_hour 為 null 代表整天暫停）
  if exists (
    select 1
    from closures
    where closure_date = p_date
      and (start_hour is null or start_hour = p_hour)
  ) then
    return jsonb_build_object('ok', false, 'error', 'closed');
  end if;

  -- 8. 寫入。備註只有管理者的預約會存。
  insert into bookings (booking_date, start_hour, line_user_id, line_display_name, name, service, note)
  values (
    p_date, p_hour::smallint, p_line_user_id, p_line_display_name, btrim(p_name), p_service,
    case when v_is_admin then nullif(btrim(p_note), '') else null end
  )
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id);

exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'slot_taken');
  when check_violation or not_null_violation then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
end;
$$;

revoke all on function public.create_booking(date, integer, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_booking(date, integer, text, text, text, text, text)
  to service_role;

-- ---------------------------------------------------------------------
-- 四、新增 add_closure：設定暫停服務
-- ---------------------------------------------------------------------
-- 該時段已有尚未到期的預約時不會暫停，而是回傳這些預約，
-- 由管理者逐筆聯絡信眾並取消後，再重新設定。
create function public.add_closure(
  p_date     date,      -- 暫停日期
  p_hour     integer,   -- 暫停的時段；null 代表整天
  p_reason   text,      -- 暫停原因
  p_admin_id text       -- 設定的管理者 LINE 使用者 ID
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_now       timestamptz := now();
  v_today     date := (v_now at time zone 'Asia/Taipei')::date;
  v_conflicts jsonb;
  v_id        bigint;
begin
  if p_date is null
     or extract(isodow from p_date) not in (4, 6)
     or (p_hour is not null and p_hour not between 13 and 19) then
    return jsonb_build_object('ok', false, 'error', 'invalid_slot');
  end if;

  if p_date < v_today then
    return jsonb_build_object('ok', false, 'error', 'slot_past');
  end if;

  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 50 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  -- 鎖住這一天（與 create_booking 的第 5 步是同一把鎖）
  perform pg_advisory_xact_lock(hashtextextended('day:' || to_char(p_date, 'YYYY-MM-DD'), 0));

  -- 找出會受影響、尚未到期的預約
  select jsonb_agg(
           jsonb_build_object('id', id, 'hour', start_hour, 'name', name,
                              'lineDisplayName', line_display_name)
           order by start_hour)
    into v_conflicts
  from bookings
  where booking_date = p_date
    and status = 'booked'
    and (p_hour is null or start_hour = p_hour)
    and ((booking_date + make_interval(hours => start_hour + 1)) at time zone 'Asia/Taipei') > v_now;

  if v_conflicts is not null then
    return jsonb_build_object('ok', false, 'error', 'has_bookings', 'bookings', v_conflicts);
  end if;

  -- 已經整天暫停就不用再設定
  if exists (select 1 from closures where closure_date = p_date and start_hour is null) then
    return jsonb_build_object('ok', false, 'error', 'already_closed');
  end if;

  -- 設定整天暫停時，先清掉同一天原有的單一時段暫停，避免重複
  if p_hour is null then
    delete from closures where closure_date = p_date;
  end if;

  insert into closures (closure_date, start_hour, reason, created_by)
  values (p_date, p_hour::smallint, btrim(p_reason), p_admin_id)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id);

exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'already_closed');
end;
$$;

revoke all on function public.add_closure(date, integer, text, text)
  from public, anon, authenticated;
grant execute on function public.add_closure(date, integer, text, text)
  to service_role;

commit;
