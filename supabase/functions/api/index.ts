// =====================================================================
// TSAT 後端函式（Supabase Edge Function）
//
// 所有請求都是 POST，內容為 JSON，以 action 欄位區分動作：
//   slots  查詢時段（不需登入；帶 idToken 時會多回傳本人的預約）
//   book   建立預約（需要 idToken）
//
// 身分驗證：前端傳來 LIFF 發的 ID 權杖（ID token），
// 由這裡向 LINE 驗證後才認定是哪位使用者，不採信前端自己報的使用者 ID。
// =====================================================================

import { createClient } from "npm:@supabase/supabase-js@2";

// ---------------------------------------------------------------------
// 設定
// ---------------------------------------------------------------------

// LINE Login 頻道的 Channel ID（公開資訊）
const LINE_CHANNEL_ID = "2013044632";

// 允許呼叫的網頁來源（預約頁面所在的網址）
const ALLOWED_ORIGINS = ["https://letthecatoutofthebag.github.io"];

// 服務日：JavaScript 的星期編號，週日 0、週一 1 … 週六 6
const SERVICE_WEEKDAYS = [4, 6];

// 每個服務日的開始時間，13 代表 13:00–14:00
const START_HOURS = [13, 14, 15, 16, 17, 18, 19];

// 服務事項（須與資料表的 bookings_service_check 相同）
const SERVICES = ["問事", "收驚", "改運解厄", "補財庫"];

// 可預約範圍（須與資料庫函式 create_booking 裡的 30 相同）
const BOOKING_WINDOW_DAYS = 30;

// 臺灣時間固定為 UTC+8，沒有日光節約時間
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

// 錯誤代碼對應的訊息與 HTTP 狀態碼
const ERRORS: Record<string, { status: number; message: string }> = {
  method_not_allowed: { status: 405, message: "不支援的請求方式" },
  invalid_input: { status: 400, message: "填寫的資料有誤，請檢查後再試" },
  unknown_action: { status: 400, message: "不支援的動作" },
  auth_required: { status: 401, message: "請從 LINE 開啟預約頁面" },
  auth_invalid: { status: 401, message: "登入已過期，請重新開啟預約頁面" },
  invalid_slot: { status: 400, message: "這個時段不開放預約" },
  slot_past: { status: 400, message: "這個時段已經過了" },
  too_far: { status: 400, message: `只能預約 ${BOOKING_WINDOW_DAYS} 天內的時段` },
  already_booked: { status: 409, message: "您已有一筆尚未到期的預約" },
  closed: { status: 409, message: "這個時段暫停服務" },
  slot_taken: { status: 409, message: "這個時段剛剛被預約了，請選擇其他時段" },
  server_error: { status: 500, message: "系統發生錯誤，請稍後再試" },
};

// ---------------------------------------------------------------------
// 共用工具
// ---------------------------------------------------------------------

type LineUser = { userId: string; displayName: string | null };
// deno-lint-ignore no-explicit-any
type Db = any;

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") ?? "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function json(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8" },
  });
}

function fail(code: string, cors: Record<string, string>): Response {
  const e = ERRORS[code] ?? ERRORS.server_error;
  return json({ ok: false, error: code, message: e.message }, e.status, cors);
}

// 建立資料庫連線。使用後端專用的金鑰，不受資料列層級安全性限制。
// 金鑰由 Supabase 自動提供給函式，不寫在程式裡。
function createDb(): Db {
  const url = Deno.env.get("SUPABASE_URL")!;
  let key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const secretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretKeys) {
    try {
      key = JSON.parse(secretKeys)["default"] ?? key;
    } catch {
      // 格式不符時沿用 SUPABASE_SERVICE_ROLE_KEY
    }
  }
  if (!key) throw new Error("找不到後端金鑰");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

// 向 LINE 驗證 ID 權杖。驗證成功回傳使用者資料，失敗（偽造、過期、不是本頻道）回傳 null。
async function verifyIdToken(idToken: string): Promise<LineUser | null> {
  const res = await fetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id_token: idToken, client_id: LINE_CHANNEL_ID }),
  });
  if (!res.ok) return null;
  const payload = await res.json();
  if (typeof payload.sub !== "string" || payload.sub === "" || payload.aud !== LINE_CHANNEL_ID) {
    return null;
  }
  const displayName = typeof payload.name === "string" ? payload.name.slice(0, 100) : null;
  return { userId: payload.sub, displayName };
}

// 取得「臺灣現在時間」。回傳的 Date 已位移 8 小時，請一律用 getUTC 系列方法讀取。
function taipeiNow(): Date {
  return new Date(Date.now() + TAIPEI_OFFSET_MS);
}

function toDateString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 24 * 60 * 60 * 1000);
}

// ---------------------------------------------------------------------
// 動作：查詢時段
// ---------------------------------------------------------------------

async function actionSlots(db: Db, user: LineUser | null) {
  const now = taipeiNow();
  const today = toDateString(now);
  const nowHour = now.getUTCHours();
  const lastDay = toDateString(addDays(now, BOOKING_WINDOW_DAYS));

  const [bookingsRes, closuresRes] = await Promise.all([
    db.from("bookings")
      .select("booking_date, start_hour, line_user_id, name, service")
      .eq("status", "booked")
      .gte("booking_date", today)
      .lte("booking_date", lastDay),
    db.from("closures")
      .select("closure_date, start_hour, reason")
      .gte("closure_date", today)
      .lte("closure_date", lastDay),
  ]);
  if (bookingsRes.error) throw bookingsRes.error;
  if (closuresRes.error) throw closuresRes.error;

  // 整理成「日期|時間」對應表，方便查找
  const booked = new Map<string, { line_user_id: string; name: string; service: string }>();
  for (const b of bookingsRes.data) booked.set(`${b.booking_date}|${b.start_hour}`, b);

  const closedDay = new Map<string, string>(); // 整天暫停：日期 → 原因
  const closedSlot = new Map<string, string>(); // 單一時段暫停：日期|時間 → 原因
  for (const c of closuresRes.data) {
    if (c.start_hour === null) closedDay.set(c.closure_date, c.reason);
    else closedSlot.set(`${c.closure_date}|${c.start_hour}`, c.reason);
  }

  const days = [];
  for (let i = 0; i <= BOOKING_WINDOW_DAYS; i++) {
    const d = addDays(now, i);
    if (!SERVICE_WEEKDAYS.includes(d.getUTCDay())) continue;
    const date = toDateString(d);

    const slots = START_HOURS.map((hour) => {
      const key = `${date}|${hour}`;
      const booking = booked.get(key);
      const mine = !!(user && booking && booking.line_user_id === user.userId);
      const reason = closedSlot.get(key) ?? closedDay.get(date);

      // 狀態：past 已過、closed 暫停服務、booked 已被預約、open 可預約
      let status: string;
      if (date === today && hour <= nowHour) status = "past";
      else if (reason !== undefined) status = "closed";
      else if (booking) status = "booked";
      else status = "open";

      // 注意：這裡不回傳其他人的姓名與服務事項，只回傳狀態
      const slot: Record<string, unknown> = { hour, status };
      if (status === "closed") slot.reason = reason;
      if (mine) slot.mine = true;
      return slot;
    });

    days.push({ date, weekday: d.getUTCDay(), slots });
  }

  // 已登入時，附上本人資料與尚未到期的預約
  let me = null;
  if (user) {
    const adminRes = await db.from("admins")
      .select("line_user_id")
      .eq("line_user_id", user.userId)
      .maybeSingle();
    if (adminRes.error) throw adminRes.error;

    // 尚未到期：時段結束前都算
    const mine = bookingsRes.data
      .filter((b: { line_user_id: string }) => b.line_user_id === user.userId)
      .find((b: { booking_date: string; start_hour: number }) =>
        b.booking_date > today || (b.booking_date === today && b.start_hour >= nowHour)
      );

    me = {
      displayName: user.displayName,
      isAdmin: adminRes.data !== null,
      booking: mine
        ? { date: mine.booking_date, hour: mine.start_hour, name: mine.name, service: mine.service }
        : null,
    };
  }

  return { ok: true, today, services: SERVICES, days, me };
}

// ---------------------------------------------------------------------
// 動作：建立預約
// ---------------------------------------------------------------------

// deno-lint-ignore no-explicit-any
async function actionBook(db: Db, user: LineUser, body: any) {
  const date = body.date;
  const hour = body.hour;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const service = body.service;

  // 先做基本格式檢查；完整規則（服務日、30 天內、每人一筆、暫停服務）由資料庫函式把關
  // 日期須為 YYYY-MM-DD 且真實存在（例如 2 月 30 日會被擋下）
  const parsed = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? new Date(`${date}T00:00:00Z`)
    : null;
  const validDate = parsed !== null && !Number.isNaN(parsed.getTime()) &&
    toDateString(parsed) === date;
  const validHour = Number.isInteger(hour) && START_HOURS.includes(hour);
  const validName = [...name].length >= 1 && [...name].length <= 30;
  const validService = typeof service === "string" && SERVICES.includes(service);
  if (!validDate || !validHour || !validName || !validService) {
    return { ok: false, error: "invalid_input" };
  }

  const { data, error } = await db.rpc("create_booking", {
    p_date: date,
    p_hour: hour,
    p_line_user_id: user.userId,
    p_line_display_name: user.displayName,
    p_name: name,
    p_service: service,
  });
  if (error) throw error;
  return data as { ok: boolean; error?: string; id?: number };
}

// ---------------------------------------------------------------------
// 進入點
// ---------------------------------------------------------------------

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req);

  // 瀏覽器在正式請求前會先送 OPTIONS 詢問是否允許跨來源呼叫
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return fail("method_not_allowed", cors);

  try {
    let body;
    try {
      body = await req.json();
    } catch {
      return fail("invalid_input", cors);
    }
    if (body === null || typeof body !== "object") return fail("invalid_input", cors);

    // 有帶 ID 權杖就驗證；驗證不過一律拒絕
    let user: LineUser | null = null;
    if (typeof body.idToken === "string" && body.idToken !== "") {
      user = await verifyIdToken(body.idToken);
      if (!user) return fail("auth_invalid", cors);
    }

    const db = createDb();

    switch (body.action) {
      case "slots": {
        return json(await actionSlots(db, user), 200, cors);
      }
      case "book": {
        if (!user) return fail("auth_required", cors);
        const result = await actionBook(db, user, body);
        if (!result.ok) return fail(result.error ?? "server_error", cors);
        return json({ ok: true, id: result.id }, 200, cors);
      }
      default:
        return fail("unknown_action", cors);
    }
  } catch (e) {
    console.error(e);
    return fail("server_error", cors);
  }
});
