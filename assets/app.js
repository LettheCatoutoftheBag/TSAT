// =====================================================================
// TSAT 預約頁面
//
// 流程：
//   1. 啟動 LIFF，確認使用者已登入 LINE，取得 ID 權杖（ID token）
//   2. 向後端查詢時段（slots），畫出日期與時段
//   3. 使用者選時段、填表單、確認後，向後端建立預約（book）
//
// 所有規則都由後端判斷，這裡只負責顯示與送出。
// 管理畫面的程式在 admin.js，共用這裡放在 window.TSAT 的工具。
// =====================================================================

(() => {
  "use strict";

  // -------------------------------------------------------------------
  // 設定
  // -------------------------------------------------------------------

  const CONFIG = {
    liffId: "2013044632-qTRlMzht",
    apiUrl: "https://zrvpspqepmyvyuvxdyao.supabase.co/functions/v1/api",
  };

  const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
  const RELOGIN_KEY = "tsat_relogin_at";
  const NAME_KEY = "tsat_name";

  // 畫面目前的狀態
  const state = {
    data: null,          // 後端回傳的時段資料
    selectedDate: null,  // 目前選到的日期
    picked: null,        // 表單正在預約的時段 { date, weekday, hour }
    sending: false,      // 是否正在送出
    view: "booking",     // 目前顯示的畫面：booking 或 admin
    sheet: null,         // 目前開啟的表單元素
    opener: null,        // 開啟表單前的焦點位置，關閉後還原
    adminReady: false,   // 管理畫面是否已啟動
  };

  const $ = (id) => document.getElementById(id);

  // -------------------------------------------------------------------
  // 小工具
  // -------------------------------------------------------------------

  // "2026-12-10" → "12月10日"
  function formatDate(date) {
    const [, m, d] = date.split("-").map(Number);
    return `${m}月${d}日`;
  }

  // "2026-12-10" → "12/10"
  function formatShortDate(date) {
    const [, m, d] = date.split("-").map(Number);
    return `${m}/${d}`;
  }

  // "2026-12-10" → 4（週四）。用 UTC 計算，避免手機時區影響結果。
  function weekdayOf(date) {
    return new Date(`${date}T00:00:00Z`).getUTCDay();
  }

  // "2026-12-10" → "12月10日（四）"
  function formatDateWithWeekday(date) {
    return `${formatDate(date)}（${WEEKDAYS[weekdayOf(date)]}）`;
  }

  // 13 → "13:00–14:00"
  function formatHour(hour) {
    return `${hour}:00–${hour + 1}:00`;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // 瀏覽器的儲存空間在某些情況下不能用，一律包起來避免整頁壞掉
  function storageGet(store, key) {
    try { return store.getItem(key); } catch { return null; }
  }
  function storageSet(store, key, value) {
    try { store.setItem(key, value); } catch { /* 存不了就算了 */ }
  }

  const isAdmin = () => !!(state.data && state.data.me && state.data.me.isAdmin);
  const myBookings = () => (state.data && state.data.me && state.data.me.bookings) || [];

  // -------------------------------------------------------------------
  // 狀態訊息
  // -------------------------------------------------------------------

  function showStatus(text, canRetry) {
    $("status").hidden = false;
    $("status-text").textContent = text;
    $("status-retry").hidden = !canRetry;
  }

  function hideStatus() {
    $("status").hidden = true;
  }

  // -------------------------------------------------------------------
  // LINE 身分
  // -------------------------------------------------------------------

  // 取得尚未過期的 ID 權杖；過期或取不到時回傳 null
  function getIdToken() {
    const token = liff.getIDToken();
    const decoded = liff.getDecodedIDToken();
    if (!token || !decoded || !decoded.exp) return null;
    if (decoded.exp * 1000 < Date.now() + 60 * 1000) return null; // 一分鐘內到期也視為過期
    return token;
  }

  // ID 權杖過期時重新登入。30 秒內連續發生兩次就停下來，避免無限重新整理。
  function relogin() {
    const last = Number(storageGet(sessionStorage, RELOGIN_KEY) || 0);
    if (Date.now() - last < 30 * 1000) {
      showView("booking");
      showStatus("無法確認您的 LINE 身分，請關閉頁面後重新開啟。", false);
      return;
    }
    storageSet(sessionStorage, RELOGIN_KEY, String(Date.now()));
    showStatus("正在重新確認 LINE 身分…", false);
    liff.logout();
    if (liff.isInClient()) location.reload();
    else liff.login({ redirectUri: location.href });
  }

  // -------------------------------------------------------------------
  // 呼叫後端
  // -------------------------------------------------------------------

  // 帶著 ID 權杖呼叫後端，回傳後端的 JSON。
  // 回傳 null 代表沒有結果：網路失敗，或身分過期正在重新登入。
  async function callApi(payload) {
    const idToken = getIdToken();
    if (!idToken) { relogin(); return null; }

    let res;
    try {
      res = await fetch(CONFIG.apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, idToken }),
      });
    } catch {
      return null;
    }

    if (res.status === 401) { relogin(); return null; }
    try { return await res.json(); } catch { return null; }
  }

  async function loadSlots() {
    const body = await callApi({ action: "slots" });
    if (!body || !body.ok) {
      if (!state.data) showStatus("讀取失敗，請確認網路連線後再試一次。", true);
      return false;
    }

    state.data = body;
    chooseDate();
    hideStatus();
    render();
    setupAdmin();
    return true;
  }

  // 決定要顯示哪一天：沿用原本選的；否則選自己預約的那天；再否則選第一個還有空位的日子
  function chooseDate() {
    const days = state.data.days;
    if (days.length === 0) { state.selectedDate = null; return; }
    if (days.some((d) => d.date === state.selectedDate)) return;

    const first = myBookings()[0];
    const mineDay = first && days.find((d) => d.date === first.date);
    const openDay = days.find((d) => d.slots.some((s) => s.status === "open"));
    state.selectedDate = (mineDay || openDay || days[0]).date;
  }

  // -------------------------------------------------------------------
  // 預約畫面
  // -------------------------------------------------------------------

  function render() {
    renderMyBooking();
    renderDates();
    renderSlots();
  }

  function renderMyBooking() {
    const bookings = myBookings();
    $("my-booking").hidden = bookings.length === 0;
    if (bookings.length === 0) return;

    const list = $("mine-list");
    list.textContent = "";
    for (const b of bookings) {
      const item = el("li", "mine__item");
      const when = el("p", "mine__when");
      when.append(el("span", "", formatDateWithWeekday(b.date)), " ", el("span", "", formatHour(b.hour)));
      item.append(when, el("p", "mine__detail", `${b.name}　${b.service}`));
      list.append(item);
    }

    $("mine-hint").textContent = isAdmin()
      ? "如需取消，請到「管理」畫面的預約名單處理。"
      : "如需取消或更改，請直接傳訊息給本官方帳號，由宮方為您處理。";
  }

  function renderDates() {
    const wrap = $("dates");
    wrap.textContent = "";
    $("dates-section").hidden = false;

    if (state.data.days.length === 0) {
      wrap.append(el("p", "slots-note", "目前沒有開放預約的日期。"));
      return;
    }

    for (const day of state.data.days) {
      const open = day.slots.filter((s) => s.status === "open").length;
      const allClosed = day.slots.every((s) => s.status === "closed");
      const hasMine = day.slots.some((s) => s.mine);

      let left;
      let modifier = "";
      if (hasMine && !isAdmin()) { left = "已預約"; modifier = " date--mine"; }
      else if (allClosed) { left = "暫停"; modifier = " date--closed"; }
      else if (open === 0) { left = "額滿"; modifier = " date--full"; }
      else left = `餘 ${open} 位`;

      const button = el("button", `date${modifier}`);
      button.type = "button";
      button.setAttribute("aria-pressed", String(day.date === state.selectedDate));
      button.append(
        el("span", "date__day", formatShortDate(day.date)),
        el("span", "date__week", `週${WEEKDAYS[day.weekday]}`),
        el("span", "date__left", left),
      );
      button.addEventListener("click", () => {
        state.selectedDate = day.date;
        renderDates();
        renderSlots();
      });
      wrap.append(button);
    }
  }

  function renderSlots() {
    const day = state.data.days.find((d) => d.date === state.selectedDate);
    $("slots-section").hidden = !day;
    if (!day) return;

    // 一般信眾已有預約就不能再約；管理者不受限（可替他人代訂）
    const canBook = isAdmin() || myBookings().length === 0;
    $("slots-heading").textContent = `${formatDateWithWeekday(day.date)}的時段`;
    $("slots-note").hidden = canBook;

    const list = $("slots");
    list.textContent = "";

    for (const slot of day.slots) {
      const row = el("li", "slot");
      row.append(el("span", "slot__time", formatHour(slot.hour)));

      if (slot.mine) {
        row.classList.add("slot--mine");
        row.append(el("span", "slot__state", "您的預約"));
      } else if (slot.status === "open" && canBook) {
        const button = el("button", "btn btn--outline", "預約");
        button.type = "button";
        button.setAttribute("aria-label", `預約 ${formatHour(slot.hour)}`);
        button.addEventListener("click", () => openBookingSheet(day, slot.hour, button));
        row.append(button);
      } else if (slot.status === "open") {
        row.classList.add("slot--free");
        row.append(el("span", "slot__state", "可預約"));
      } else {
        row.classList.add("slot--off");
        const stateText = el("span", "slot__state");
        if (slot.status === "closed") {
          stateText.append("暫停服務");
          if (slot.reason) stateText.append(el("span", "slot__reason", slot.reason));
        } else if (slot.status === "booked") {
          stateText.textContent = "已預約";
        } else {
          stateText.textContent = "已結束";
        }
        row.append(stateText);
      }

      list.append(row);
    }
  }

  // -------------------------------------------------------------------
  // 從下方滑出的表單（預約表單與管理者的取消表單共用）
  // -------------------------------------------------------------------

  function openSheet(sheet, opener) {
    state.sheet = sheet;
    state.opener = opener || null;
    $("sheet-backdrop").hidden = false;
    sheet.hidden = false;
    document.body.classList.add("sheet-open");
  }

  function closeSheet() {
    if (state.sending || !state.sheet) return;
    $("sheet-backdrop").hidden = true;
    state.sheet.hidden = true;
    state.sheet = null;
    document.body.classList.remove("sheet-open");
    state.picked = null;
    if (state.opener && document.contains(state.opener)) state.opener.focus();
    state.opener = null;
  }

  // -------------------------------------------------------------------
  // 預約表單
  // -------------------------------------------------------------------

  function openBookingSheet(day, hour, opener) {
    state.picked = { date: day.date, weekday: day.weekday, hour };
    $("success").hidden = true;

    $("sheet-heading").textContent = `${formatDateWithWeekday(day.date)}${formatHour(hour)}`;

    const admin = isAdmin();
    const displayName = state.data.me && state.data.me.displayName;
    if (admin) {
      $("sheet-account").textContent = "您是管理者，可以替自己或他人預約。";
    } else {
      $("sheet-account").textContent = displayName ? `以 LINE 帳號「${displayName}」預約` : "";
    }

    // 管理者常替他人代訂，所以欄位名稱不同，也不自動帶入上次的姓名
    $("label-name").textContent = admin ? "預約人的真實姓名" : "真實姓名";
    $("field-note").hidden = !admin;
    $("input-note").value = "";
    if (admin) $("input-name").value = "";
    else if (!$("input-name").value) $("input-name").value = storageGet(localStorage, NAME_KEY) || "";

    // 服務事項的選項由後端提供，後端改了這裡會自動跟著變
    const services = $("services");
    services.textContent = "";
    for (const name of state.data.services) {
      const label = el("label", "service");
      const input = el("input");
      input.type = "radio";
      input.name = "service";
      input.value = name;
      label.append(input, el("span", "", name));
      services.append(label);
    }

    showStep("form");
    openSheet($("sheet"), opener);
    $("input-name").focus();
  }

  function showStep(step) {
    $("step-form").hidden = step !== "form";
    $("step-confirm").hidden = step !== "confirm";
    $("form-error").hidden = true;
    $("confirm-error").hidden = true;
  }

  function showError(id, text) {
    $(id).textContent = text;
    $(id).hidden = false;
  }

  function readForm() {
    const name = $("input-name").value.trim();
    const checked = document.querySelector('input[name="service"]:checked');
    const note = isAdmin() ? $("input-note").value.trim() : "";
    return { name, service: checked ? checked.value : "", note };
  }

  // 第一步 → 第二步
  function goConfirm(event) {
    event.preventDefault();
    const { name, service, note } = readForm();

    if (!name) { showError("form-error", "請填寫真實姓名。"); $("input-name").focus(); return; }
    if ([...name].length > 30) { showError("form-error", "姓名請勿超過 30 個字。"); return; }
    if (!service) { showError("form-error", "請選擇服務事項。"); return; }

    const p = state.picked;
    $("confirm-date").textContent = formatDateWithWeekday(p.date);
    $("confirm-time").textContent = formatHour(p.hour);
    $("confirm-name").textContent = name;
    $("confirm-service").textContent = service;
    $("confirm-note-row").hidden = !note;
    $("confirm-note").textContent = note;
    showStep("confirm");
    $("btn-submit").focus();
  }

  // 送出預約
  async function submitBooking() {
    if (state.sending || !state.picked) return;

    const { name, service, note } = readForm();
    const { date, hour } = state.picked;
    const admin = isAdmin();

    state.sending = true;
    $("btn-submit").disabled = true;
    $("btn-submit").textContent = "預約中…";
    $("confirm-error").hidden = true;

    const body = await callApi({ action: "book", date, hour, name, service, note });

    state.sending = false;
    $("btn-submit").disabled = false;
    $("btn-submit").textContent = "確認預約";

    if (!body) {
      showError("confirm-error", "送出失敗，請確認網路連線後再按一次。");
      return;
    }

    if (body.ok) {
      if (!admin) storageSet(localStorage, NAME_KEY, name);
      closeSheet();
      await loadSlots();
      $("success").hidden = false;
      window.scrollTo({ top: 0 });
      return;
    }

    // 時段被約走、暫停服務或已有預約：時段表已經不準了，重新讀取讓畫面更新
    const message = body.message || "預約失敗，請稍後再試一次。";
    if (["slot_taken", "closed", "already_booked", "slot_past"].includes(body.error)) {
      closeSheet();
      await loadSlots();
      showStatus(message, false);
      window.scrollTo({ top: 0 });
      return;
    }
    showError("confirm-error", message);
  }

  // -------------------------------------------------------------------
  // 管理者：切換畫面
  // -------------------------------------------------------------------

  function setupAdmin() {
    if (!isAdmin() || !window.TSATAdmin) {
      $("tabs").hidden = true;
      if (state.view === "admin") showView("booking");
      return;
    }
    $("tabs").hidden = false;
    if (!state.adminReady) {
      state.adminReady = true;
      window.TSATAdmin.init();
    }
  }

  function showView(view) {
    state.view = view;
    $("view-booking").hidden = view !== "booking";
    $("view-admin").hidden = view !== "admin";
    document.querySelectorAll(".tab").forEach((tab) => {
      tab.setAttribute("aria-pressed", String(tab.dataset.view === view));
    });
    if (view === "admin" && window.TSATAdmin) window.TSATAdmin.refresh();
    if (view === "booking" && state.data) loadSlots();
  }

  // -------------------------------------------------------------------
  // 複製自己的識別碼（LINE 使用者 ID），新增管理者時使用
  // -------------------------------------------------------------------

  async function copyMyId() {
    const decoded = liff.getDecodedIDToken();
    const userId = decoded && decoded.sub;
    if (!userId) return;

    try {
      await navigator.clipboard.writeText(userId);
      $("copy-id").textContent = "已複製識別碼";
      setTimeout(() => { $("copy-id").textContent = "複製我的識別碼"; }, 2500);
    } catch {
      // 有些環境不允許自動複製，改成顯示出來讓使用者長按複製
      const box = $("copy-id-text");
      box.value = userId;
      box.hidden = false;
      box.focus();
      box.select();
    }
  }

  // -------------------------------------------------------------------
  // 啟動
  // -------------------------------------------------------------------

  function bindEvents() {
    $("status-retry").addEventListener("click", () => {
      showStatus("正在讀取可預約的時段…", false);
      loadSlots();
    });
    $("step-form").addEventListener("submit", goConfirm);
    $("btn-submit").addEventListener("click", submitBooking);
    $("btn-back").addEventListener("click", () => { showStep("form"); $("input-name").focus(); });
    $("sheet-backdrop").addEventListener("click", closeSheet);
    $("copy-id").addEventListener("click", copyMyId);
    document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeSheet));
    document.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => showView(tab.dataset.view));
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.sheet) closeSheet();
    });

    // 頁面從背景回到前景時更新資料，避免看到舊的內容
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || !state.data || state.sheet) return;
      if (state.view === "admin" && window.TSATAdmin) window.TSATAdmin.refresh();
      else loadSlots();
    });
  }

  async function start() {
    bindEvents();

    if (typeof liff === "undefined") {
      showStatus("無法載入 LINE 元件，請確認網路連線後重新開啟頁面。", false);
      return;
    }

    try {
      await liff.init({ liffId: CONFIG.liffId });
    } catch {
      showStatus("無法啟動 LINE 登入，請關閉頁面後重新開啟。", false);
      return;
    }

    // 在 LINE 裡開啟時會自動登入；用一般瀏覽器開啟時導向 LINE 登入頁
    if (!liff.isLoggedIn()) {
      liff.login({ redirectUri: location.href });
      return;
    }

    $("copy-id").hidden = false;
    await loadSlots();
  }

  // 提供給 admin.js 共用
  window.TSAT = {
    state, $, el, callApi, loadSlots, openSheet, closeSheet, showError,
    formatDate, formatDateWithWeekday, formatHour, WEEKDAYS, weekdayOf,
  };

  start();
})();
