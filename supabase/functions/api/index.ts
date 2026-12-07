// =====================================================================
// TSAT 後端函式（Supabase Edge Function）
//
// 所有請求都是 POST，內容為 JSON，以 action 欄位區分動作。
//
// 信眾可用：
//   slots           查詢時段（不需登入；帶 idToken 時會多回傳本人的預約）
//   book            建立預約
//
// 管理者可用：
//   admin_bookings  預約名單（即將到來／歷史紀錄）
//   admin_cancel    取消預約
//   admin_closures  暫停服務清單
//   admin_close     設定暫停服務
//   admin_reopen    解除暫停服務
//   admin_list      管理者名單（一般管理者只看得到自己）
//
// 僅最高權限管理者可用：
//   admin_add       新增一般管理者
//   admin_remove    移除一般管理者
//
// 身分驗證：前端傳來 LIFF 發的 ID 權杖（ID token），
// 由這裡向 LINE 驗證後才認定是哪位使用者，不採信前端自己報的使用者 ID。
// 是否為管理者，則以驗證後的使用者 ID 查 admins 資料表決定。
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
  forbidden: { status: 403, message: "您沒有這項操作的權限" },
  not_found: { status: 404, message: "找不到這筆資料，可能已經被處理過了" },
  invalid_slot: { status: 400, message: "這個時段不在服務時間內" },
  slot_past: { status: 400, message: "這個時段已經過了" },
  too_far: { status: 400, message: `只能預約 ${BOOKING_WINDOW_DAYS} 天內的時段` },
  notify_required: { status: 400, message: "請先通知信眾，並勾選確認" },
  already_booked: { status: 409, message: "您已有一筆尚未到期的預約" },
  closed: { status: 409, message: "這個時段暫停服務" },
  slot_taken: { status: 409, message: "這個時段剛剛被預約了，請選擇其他時段" },
  has_bookings: { status: 409, message: "這個時段已有預約，請先聯絡信眾並取消後再暫停" },
  already_closed: { status: 409, message: "這個時段已經暫停服務" },
  admin_exists: { status: 409, message: "這個帳號已經是管理者" },
  server_error: { status: 500, message: "系統發生錯誤，請稍後再試" },
};

// ---------------------------------------------------------------------
// 共用工具
// ---------------------------------------------------------------------

type LineUser = { userId: string; displayName: string | null };
type Admin = { line_user_id: string; display_name: string; role: string };
type Result = { ok: boolean; error?: string; [key: string]: unknown };
// deno-lint-ignore no-explicit-any
type Db = any;
// deno-lint-ignore no-explicit-any
type Body = any;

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

// 把動作的結果轉成回應。失敗時補上給使用者看的訊息與對應的狀態碼。
function respond(result: Result, cors: Record<string, string>): Response {
  if (result.ok) return json(result, 200, cors);
  const code = result.error ?? "server_error";
  const e = ERRORS[code] ?? ERRORS.server_error;
  return json({ ...result, ok: false, error: code, message: e.message }, e.status, cors);
}

const err = (error: string): Result => ({ ok: false, error });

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

// 查這位使用者是不是管理者。不是的話回傳 null。
async function findAdmin(db: Db, user: LineUser): Promise<Admin | null> {
  const { data, error } = await db.from("admins")
    .select("line_user_id, display_name, role")
    .eq("line_user_id", user.userId)
    .maybeSingle();
  if (error) throw error;
  return data;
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

// 檢查字串是否為真實存在的日期（YYYY-MM-DD），例如 2 月 30 日會回傳 false
function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && toDateString(parsed) === value;
}

// 去除前後空白後，檢查字數是否在範圍內；不符合回傳 null
function cleanText(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const length = [...text].length;
  return length >= min && length <= max ? text : null;
}

// 這筆預約是否尚未到期（時段結束前都算）
function isActive(date: string, hour: number, today: string, nowHour: number): boolean {
  return date > today || (date === today && hour >= nowHour);
}

// ---------------------------------------------------------------------
// 信眾：查詢時段
// ---------------------------------------------------------------------

async function actionSlots(db: Db, user: LineUser | null, admin: Admin | null): Promise<Result> {
  const now = taipeiNow();
  const today = toDateString(now);
  const nowHour = now.getUTCHours();
  const lastDay = toDateString(addDays(now, BOOKING_WINDOW_DAYS));

  const [bookingsRes, closuresRes] = await Promise.all([
    db.from("bookings")
      .select("id, booking_date, start_hour, line_user_id, name, service")
      .eq("status", "booked")
      .gte("booking_date", today)
      .lte("booking_date", lastDay)
      .order("booking_date")
      .order("start_hour"),
    db.from("closures")
      .select("closure_date, start_hour, reason")
      .gte("closure_date", today)
      .lte("closure_date", lastDay),
  ]);
  if (bookingsRes.error) throw bookingsRes.error;
  if (closuresRes.error) throw closuresRes.error;

  // 整理成「日期|時間」對應表，方便查找
  const booked = new Map<string, { line_user_id: string }>();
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
    const bookings = bookingsRes.data
      // deno-lint-ignore no-explicit-any
      .filter((b: any) => b.line_user_id === user.userId)
      // deno-lint-ignore no-explicit-any
      .filter((b: any) => isActive(b.booking_date, b.start_hour, today, nowHour))
      // deno-lint-ignore no-explicit-any
      .map((b: any) => ({ date: b.booking_date, hour: b.start_hour, name: b.name, service: b.service }));

    me = {
      displayName: user.displayName,
      isAdmin: admin !== null,
      role: admin ? admin.role : null,
      bookings,                      // 一般信眾最多一筆；管理者可能有多筆
      booking: bookings[0] ?? null,  // 保留給舊版頁面使用
    };
  }

  return { ok: true, today, services: SERVICES, days, me };
}

// ---------------------------------------------------------------------
// 信眾：建立預約
// ---------------------------------------------------------------------

async function actionBook(db: Db, user: LineUser, admin: Admin | null, body: Body): Promise<Result> {
  // 先做基本格式檢查；完整規則（服務日、30 天內、每人一筆、暫停服務）由資料庫函式把關
  const name = cleanText(body.name, 1, 30);
  const validHour = Number.isInteger(body.hour) && START_HOURS.includes(body.hour);
  const validService = typeof body.service === "string" && SERVICES.includes(body.service);
  if (!isValidDate(body.date) || !validHour || name === null || !validService) {
    return err("invalid_input");
  }

  // 備註只有管理者可以填
  let note: string | null = null;
  if (admin && body.note !== undefined && body.note !== null && body.note !== "") {
    note = cleanText(body.note, 0, 200);
    if (note === null) return err("invalid_input");
  }

  const { data, error } = await db.rpc("create_booking", {
    p_date: body.date,
    p_hour: body.hour,
    p_line_user_id: user.userId,
    p_line_display_name: user.displayName,
    p_name: name,
    p_service: body.service,
    p_note: note,
  });
  if (error) throw error;
  return data as Result;
}

// ---------------------------------------------------------------------
// 管理者：預約名單
// ---------------------------------------------------------------------

// view = "upcoming"：今天以後尚未到期的預約
// view = "history" ：指定月份（month: "YYYY-MM"）已結束與已取消的預約
async function actionAdminBookings(db: Db, body: Body): Promise<Result> {
  const now = taipeiNow();
  const today = toDateString(now);
  const nowHour = now.getUTCHours();

  let query = db.from("bookings")
    .select(
      "id, booking_date, start_hour, name, line_display_name, service, note, status, created_at, cancelled_at, cancelled_by",
    )
    .order("booking_date")
    .order("start_hour")
    .order("id");

  if (body.view === "upcoming") {
    query = query.eq("status", "booked").gte("booking_date", today);
  } else if (body.view === "history") {
    if (typeof body.month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month)) {
      return err("invalid_input");
    }
    const [year, month] = body.month.split("-").map(Number);
    const lastDate = new Date(Date.UTC(year, month, 0)).getUTCDate(); // 該月最後一天
    query = query
      .gte("booking_date", `${body.month}-01`)
      .lte("booking_date", `${body.month}-${String(lastDate).padStart(2, "0")}`);
  } else {
    return err("invalid_input");
  }

  const [bookingsRes, adminsRes] = await Promise.all([
    query,
    db.from("admins").select("line_user_id, display_name"),
  ]);
  if (bookingsRes.error) throw bookingsRes.error;
  if (adminsRes.error) throw adminsRes.error;

  // 把「取消者的使用者 ID」換成管理者的名稱
  const adminNames = new Map<string, string>();
  for (const a of adminsRes.data) adminNames.set(a.line_user_id, a.display_name);

  // deno-lint-ignore no-explicit-any
  const rows = bookingsRes.data.filter((b: any) => {
    const active = b.status === "booked" && isActive(b.booking_date, b.start_hour, today, nowHour);
    return body.view === "upcoming" ? active : !active;
  });

  return {
    ok: true,
    // deno-lint-ignore no-explicit-any
    bookings: rows.map((b: any) => ({
      id: b.id,
      date: b.booking_date,
      hour: b.start_hour,
      name: b.name,
      lineDisplayName: b.line_display_name,
      service: b.service,
      note: b.note,
      status: b.status,
      createdAt: b.created_at,
      cancelledAt: b.cancelled_at,
      cancelledBy: b.cancelled_by ? (adminNames.get(b.cancelled_by) ?? "已移除的管理者") : null,
    })),
  };
}

// ---------------------------------------------------------------------
// 管理者：取消預約
// ---------------------------------------------------------------------

async function actionAdminCancel(db: Db, admin: Admin, body: Body): Promise<Result> {
  if (!Number.isInteger(body.id)) return err("invalid_input");

  // 防呆：必須先通知信眾。頁面上要勾選，後端這裡再確認一次。
  if (body.notified !== true) return err("notify_required");

  const found = await db.from("bookings")
    .select("id, booking_date, start_hour, status")
    .eq("id", body.id)
    .maybeSingle();
  if (found.error) throw found.error;
  if (!found.data || found.data.status !== "booked") return err("not_found");

  const now = taipeiNow();
  if (!isActive(found.data.booking_date, found.data.start_hour, toDateString(now), now.getUTCHours())) {
    return err("slot_past");
  }

  // 加上 status 條件：若同一時間已被另一位管理者取消，這裡不會重複更新
  const updated = await db.from("bookings")
    .update({
      status: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancelled_by: admin.line_user_id,
    })
    .eq("id", body.id)
    .eq("status", "booked")
    .select("id");
  if (updated.error) throw updated.error;
  if (updated.data.length === 0) return err("not_found");

  return { ok: true };
}

// ---------------------------------------------------------------------
// 管理者：暫停服務
// ---------------------------------------------------------------------

async function actionAdminClosures(db: Db): Promise<Result> {
  const today = toDateString(taipeiNow());
  const { data, error } = await db.from("closures")
    .select("id, closure_date, start_hour, reason")
    .gte("closure_date", today)
    .order("closure_date")
    .order("start_hour", { nullsFirst: true });
  if (error) throw error;

  return {
    ok: true,
    // deno-lint-ignore no-explicit-any
    closures: data.map((c: any) => ({
      id: c.id,
      date: c.closure_date,
      hour: c.start_hour, // null 代表整天
      reason: c.reason,
    })),
  };
}

async function actionAdminClose(db: Db, admin: Admin, body: Body): Promise<Result> {
  const reason = cleanText(body.reason, 1, 50);
  const hour = body.hour === undefined ? null : body.hour;
  const validHour = hour === null || (Number.isInteger(hour) && START_HOURS.includes(hour));
  if (!isValidDate(body.date) || !validHour || reason === null) return err("invalid_input");

  // 已有預約時，資料庫函式會回傳 has_bookings 與受影響的預約清單
  const { data, error } = await db.rpc("add_closure", {
    p_date: body.date,
    p_hour: hour,
    p_reason: reason,
    p_admin_id: admin.line_user_id,
  });
  if (error) throw error;
  return data as Result;
}

async function actionAdminReopen(db: Db, body: Body): Promise<Result> {
  if (!Number.isInteger(body.id)) return err("invalid_input");
  const { data, error } = await db.from("closures").delete().eq("id", body.id).select("id");
  if (error) throw error;
  return data.length === 0 ? err("not_found") : { ok: true };
}

// ---------------------------------------------------------------------
// 管理者名單
// ---------------------------------------------------------------------

async function actionAdminList(db: Db, admin: Admin): Promise<Result> {
  // 一般管理者只看得到自己那一列，而且不回傳識別碼。
  // 完整名單與識別碼只給最高權限（移除管理者時需要識別碼）。
  if (admin.role !== "owner") {
    return {
      ok: true,
      admins: [{ displayName: admin.display_name, role: admin.role, isMe: true }],
    };
  }

  const { data, error } = await db.from("admins")
    .select("line_user_id, display_name, role, created_at")
    .order("created_at");
  if (error) throw error;

  // 最高權限排在前面
  // deno-lint-ignore no-explicit-any
  const sorted = [...data].sort((a: any, b: any) =>
    (a.role === "owner" ? 0 : 1) - (b.role === "owner" ? 0 : 1)
  );

  return {
    ok: true,
    // deno-lint-ignore no-explicit-any
    admins: sorted.map((a: any) => ({
      userId: a.line_user_id,
      displayName: a.display_name,
      role: a.role,
      isMe: a.line_user_id === admin.line_user_id,
    })),
  };
}

// 新增的一律是一般管理者。最高權限只能在 Supabase 的 SQL Editor 設定。
async function actionAdminAdd(db: Db, body: Body): Promise<Result> {
  const displayName = cleanText(body.displayName, 1, 30);
  const userId = typeof body.userId === "string" ? body.userId.trim() : "";
  // LINE 使用者 ID 的格式：U 開頭，後面 32 個十六進位字元
  if (!/^U[0-9a-f]{32}$/.test(userId) || displayName === null) return err("invalid_input");

  const { error } = await db.from("admins")
    .insert({ line_user_id: userId, display_name: displayName, role: "admin" });
  if (error) {
    if (error.code === "23505") return err("admin_exists"); // 主鍵重複
    throw error;
  }
  return { ok: true };
}

// 只能移除一般管理者。加上 role 條件，所以最高權限管理者不會被移除。
async function actionAdminRemove(db: Db, body: Body): Promise<Result> {
  if (typeof body.userId !== "string" || body.userId === "") return err("invalid_input");
  const { data, error } = await db.from("admins")
    .delete()
    .eq("line_user_id", body.userId)
    .eq("role", "admin")
    .select("line_user_id");
  if (error) throw error;
  return data.length === 0 ? err("not_found") : { ok: true };
}

// ---------------------------------------------------------------------
// 進入點
// ---------------------------------------------------------------------

async function handle(body: Body): Promise<Result> {
  const action = body.action;

  // 有帶 ID 權杖就驗證；驗證不過一律拒絕
  let user: LineUser | null = null;
  if (typeof body.idToken === "string" && body.idToken !== "") {
    user = await verifyIdToken(body.idToken);
    if (!user) return err("auth_invalid");
  }

  const db = createDb();
  const admin = user ? await findAdmin(db, user) : null;

  // 不需登入
  if (action === "slots") return await actionSlots(db, user, admin);

  // 以下都需要登入
  if (!user) return err("auth_required");
  if (action === "book") return await actionBook(db, user, admin, body);

  // 以下都需要是管理者
  if (typeof action !== "string" || !action.startsWith("admin_")) return err("unknown_action");
  if (!admin) return err("forbidden");

  switch (action) {
    case "admin_bookings": return await actionAdminBookings(db, body);
    case "admin_cancel": return await actionAdminCancel(db, admin, body);
    case "admin_closures": return await actionAdminClosures(db);
    case "admin_close": return await actionAdminClose(db, admin, body);
    case "admin_reopen": return await actionAdminReopen(db, body);
    case "admin_list": return await actionAdminList(db, admin);
  }

  // 以下需要最高權限
  if (action === "admin_add" || action === "admin_remove") {
    if (admin.role !== "owner") return err("forbidden");
    return action === "admin_add" ? await actionAdminAdd(db, body) : await actionAdminRemove(db, body);
  }

  return err("unknown_action");
}

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req);

  // 瀏覽器在正式請求前會先送 OPTIONS 詢問是否允許跨來源呼叫
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return respond(err("method_not_allowed"), cors);

  try {
    let body;
    try {
      body = await req.json();
    } catch {
      return respond(err("invalid_input"), cors);
    }
    if (body === null || typeof body !== "object") return respond(err("invalid_input"), cors);

    return respond(await handle(body), cors);
  } catch (e) {
    console.error(e);
    return respond(err("server_error"), cors);
  }
});
