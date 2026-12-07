-- =====================================================================
-- TSAT 階段 2：建立預約用的資料庫函式 create_booking
-- 執行方式：Supabase 後台 > SQL Editor，整份貼上後執行一次
--
-- 為什麼把建立預約寫成資料庫函式：
-- 「檢查規則」和「寫入資料」必須在同一個交易內完成，
-- 否則同一個人同時送出兩次，兩次都會通過檢查而約到兩個時段。
-- =====================================================================

begin;

create or replace function public.create_booking(
  p_date              date,      -- 預約日期（臺灣時間）
  p_hour              integer,   -- 開始時間（13–19）
  p_line_user_id      text,      -- 已由後端驗證過的 LINE 使用者 ID
  p_line_display_name text,      -- LINE 顯示名稱
  p_name              text,      -- 信眾填寫的姓名
  p_service           text       -- 服務事項
)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_now        timestamptz := now();
  v_today      date := (v_now at time zone 'Asia/Taipei')::date;   -- 臺灣的今天
  v_slot_start timestamptz;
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

  -- 4. 鎖住這位使用者，直到本次交易結束。
  --    同一人同時送出的第二個請求會在這裡等待，等第一個完成後才繼續檢查。
  perform pg_advisory_xact_lock(hashtextextended(p_line_user_id, 0));

  -- 5. 每個 LINE 帳號同時只能有一筆尚未到期的預約（時段結束前都算尚未到期）
  if exists (
    select 1
    from bookings
    where line_user_id = p_line_user_id
      and status = 'booked'
      and ((booking_date + make_interval(hours => start_hour + 1)) at time zone 'Asia/Taipei') > v_now
  ) then
    return jsonb_build_object('ok', false, 'error', 'already_booked');
  end if;

  -- 6. 暫停服務的時段不可預約（start_hour 為 null 代表整天暫停）
  if exists (
    select 1
    from closures
    where closure_date = p_date
      and (start_hour is null or start_hour = p_hour)
  ) then
    return jsonb_build_object('ok', false, 'error', 'closed');
  end if;

  -- 7. 寫入。若同一時段已被別人約走，唯一性限制會擋下，轉到下方的例外處理。
  insert into bookings (booking_date, start_hour, line_user_id, line_display_name, name, service)
  values (p_date, p_hour::smallint, p_line_user_id, p_line_display_name, btrim(p_name), p_service)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id);

exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'slot_taken');
  when check_violation or not_null_violation then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
end;
$$;

-- 資料庫函式預設任何人都能透過 API 呼叫，這裡收回，只允許後端使用的 service_role。
revoke all on function public.create_booking(date, integer, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_booking(date, integer, text, text, text, text)
  to service_role;

commit;
