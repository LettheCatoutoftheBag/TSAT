// =====================================================================
// TSAT 管理畫面
//
// 只有管理者會用到。由 app.js 在確認使用者是管理者後呼叫 init()。
// 這裡只負責顯示與送出；是否為管理者、能不能執行，都由後端判斷，
// 所以即使有人自行打開這個畫面，沒有管理者身分也拿不到任何資料。
//
// 三個區塊：
//   1. 預約名單（即將到來／歷史紀錄）與取消預約
//   2. 暫停服務
//   3. 管理者
// =====================================================================

(() => {
  "use strict";

  const T = window.TSAT;
  const { $, el } = T;

  const view = {
    list: "upcoming",   // 名單範圍：upcoming 即將到來、history 歷史紀錄
    month: null,        // 歷史紀錄正在看的月份，格式 "YYYY-MM"
    cancelling: null,   // 取消表單正在處理的預約
  };

  const me = () => T.state.data.me;

  // -------------------------------------------------------------------
  // 小工具
  // -------------------------------------------------------------------

  // 畫面上方的提示訊息
  function showMessage(text) {
    $("admin-message").textContent = text;
    $("admin-message").hidden = false;
    $("admin-message").scrollIntoView({ block: "center" });
  }

  function emptyNote(text) {
    return el("p", "empty", text);
  }

  // 後端回傳的時間（UTC）→ 臺灣時間的「12/7 21:18」
  function formatDateTime(iso) {
    return new Date(iso).toLocaleString("zh-TW", {
      timeZone: "Asia/Taipei",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  // 呼叫後端；網路失敗時顯示訊息並回傳 null
  async function call(payload) {
    const body = await T.callApi(payload);
    if (!body) showMessage("連線失敗，請確認網路後再試一次。");
    return body;
  }

  // -------------------------------------------------------------------
  // 一、預約名單
  // -------------------------------------------------------------------

  async function loadRecords() {
    const payload = { action: "admin_bookings", view: view.list };
    if (view.list === "history") payload.month = view.month;

    const body = await call(payload);
    if (!body) return;
    if (!body.ok) { showMessage(body.message || "讀取名單失敗。"); return; }
    renderRecords(body.bookings);
  }

  function renderRecords(bookings) {
    const wrap = $("records");
    wrap.textContent = "";

    $("month-nav").hidden = view.list !== "history";
    if (view.list === "history") {
      const [year, month] = view.month.split("-").map(Number);
      $("month-label").textContent = `${year}年${month}月`;
    }

    if (bookings.length === 0) {
      wrap.append(emptyNote(view.list === "upcoming" ? "目前沒有即將到來的預約。" : "這個月沒有紀錄。"));
      return;
    }

    // 依日期分組顯示
    let currentDate = null;
    let group = null;
    for (const b of bookings) {
      if (b.date !== currentDate) {
        currentDate = b.date;
        wrap.append(el("h3", "sub-heading", T.formatDateWithWeekday(b.date)));
        group = el("div", "records");
        wrap.append(group);
      }
      group.append(recordRow(b));
    }
  }

  function recordRow(b) {
    const row = el("article", "record");
    const main = el("div", "record__main");
    main.append(
      el("p", "record__time", T.formatHour(b.hour)),
      el("p", "record__name", `${b.name}　${b.service}`),
      el("p", "record__meta", `LINE：${b.lineDisplayName || "（未取得）"}`),
    );
    if (b.note) main.append(el("p", "record__meta", `備註：${b.note}`));

    if (view.list === "history") {
      if (b.status === "cancelled") {
        row.classList.add("record--cancelled");
        const when = b.cancelledAt ? formatDateTime(b.cancelledAt) : "";
        const who = b.cancelledBy ? `由 ${b.cancelledBy} 取消` : "已取消";
        main.append(el("p", "record__status", `已取消　${when}　${who}`));
      } else {
        main.append(el("p", "record__status", "已完成"));
      }
      row.append(main);
    } else {
      const button = el("button", "btn btn--outline", "取消");
      button.type = "button";
      button.setAttribute("aria-label", `取消 ${b.name} 的預約`);
      button.addEventListener("click", () => openCancel(b, button));
      row.append(main, button);
    }
    return row;
  }

  function switchList(list) {
    view.list = list;
    document.querySelectorAll(".switch__btn").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.list === list));
    });
    loadRecords();
  }

  function shiftMonth(delta) {
    const [year, month] = view.month.split("-").map(Number);
    const d = new Date(Date.UTC(year, month - 1 + delta, 1));
    view.month = d.toISOString().slice(0, 7);
    loadRecords();
  }

  // -------------------------------------------------------------------
  // 取消預約
  // -------------------------------------------------------------------

  function openCancel(booking, opener) {
    view.cancelling = booking;
    $("cancel-date").textContent = T.formatDateWithWeekday(booking.date);
    $("cancel-time").textContent = T.formatHour(booking.hour);
    $("cancel-name").textContent = booking.name;
    $("cancel-line").textContent = booking.lineDisplayName || "（未取得）";
    $("cancel-service").textContent = booking.service;
    $("cancel-note-row").hidden = !booking.note;
    $("cancel-note").textContent = booking.note || "";

    // 防呆：每次開啟都要重新勾選「已通知信眾」，勾選後才能按確認
    $("cancel-notified").checked = false;
    $("btn-cancel-confirm").disabled = true;
    $("cancel-error").hidden = true;

    T.openSheet($("cancel-sheet"), opener);
  }

  async function confirmCancel() {
    const booking = view.cancelling;
    if (!booking || T.state.sending || !$("cancel-notified").checked) return;

    T.state.sending = true;
    $("btn-cancel-confirm").disabled = true;
    $("btn-cancel-confirm").textContent = "取消中…";

    const body = await T.callApi({ action: "admin_cancel", id: booking.id, notified: true });

    T.state.sending = false;
    $("btn-cancel-confirm").textContent = "確認取消預約";
    $("btn-cancel-confirm").disabled = !$("cancel-notified").checked;

    if (!body) {
      T.showError("cancel-error", "連線失敗，請確認網路後再按一次。");
      return;
    }

    T.closeSheet();
    view.cancelling = null;
    showMessage(body.ok ? `已取消 ${booking.name} 的預約，該時段已重新開放。` : (body.message || "取消失敗。"));
    await loadRecords();
  }

  // -------------------------------------------------------------------
  // 二、暫停服務
  // -------------------------------------------------------------------

  // 日期與時段的選項都從後端回傳的時段資料推算，不在這裡寫死服務日與服務時間
  function buildCloseOptions() {
    const days = T.state.data.days;
    const weekdays = [...new Set(days.map((d) => d.weekday))];
    const hours = days.length > 0 ? days[0].slots.map((s) => s.hour) : [];

    // 未來 120 天內的服務日
    const dateSelect = $("close-date");
    dateSelect.textContent = "";
    const start = new Date(`${T.state.data.today}T00:00:00Z`);
    for (let i = 0; i <= 120; i++) {
      const d = new Date(start.getTime() + i * 24 * 60 * 60 * 1000);
      if (!weekdays.includes(d.getUTCDay())) continue;
      const date = d.toISOString().slice(0, 10);
      const option = el("option", "", T.formatDateWithWeekday(date));
      option.value = date;
      dateSelect.append(option);
    }

    const hourSelect = $("close-hour");
    hourSelect.textContent = "";
    const whole = el("option", "", "整天");
    whole.value = "";
    hourSelect.append(whole);
    for (const hour of hours) {
      const option = el("option", "", T.formatHour(hour));
      option.value = String(hour);
      hourSelect.append(option);
    }
  }

  async function submitClose(event) {
    event.preventDefault();
    const errorBox = $("close-error");
    errorBox.hidden = true;

    const date = $("close-date").value;
    const hourValue = $("close-hour").value;
    const reason = $("close-reason").value.trim();
    if (!reason) {
      errorBox.textContent = "請填寫暫停原因。";
      errorBox.hidden = false;
      $("close-reason").focus();
      return;
    }

    const body = await call({
      action: "admin_close",
      date,
      hour: hourValue === "" ? null : Number(hourValue),
      reason,
    });
    if (!body) return;

    if (body.ok) {
      $("close-reason").value = "";
      showMessage("已設定暫停服務。");
      await loadClosures();
      return;
    }

    // 已有預約：列出是哪幾筆，請管理者先聯絡信眾並取消
    errorBox.textContent = "";
    errorBox.append(el("p", "", body.message || "設定失敗。"));
    if (body.error === "has_bookings" && Array.isArray(body.bookings)) {
      const list = el("ul", "conflicts");
      for (const b of body.bookings) {
        list.append(el("li", "", `${T.formatHour(b.hour)}　${b.name}（LINE：${b.lineDisplayName || "未取得"}）`));
      }
      errorBox.append(list, el("p", "", "請到上方的預約名單逐筆取消後，再回來設定。"));
    }
    errorBox.hidden = false;
  }

  async function loadClosures() {
    const body = await call({ action: "admin_closures" });
    if (!body || !body.ok) return;

    const wrap = $("closures");
    wrap.textContent = "";
    if (body.closures.length === 0) {
      wrap.append(emptyNote("目前沒有暫停服務的時段。"));
      return;
    }

    const group = el("div", "records");
    for (const c of body.closures) {
      const row = el("article", "record");
      const main = el("div", "record__main");
      main.append(
        el("p", "record__time", T.formatDateWithWeekday(c.date)),
        el("p", "record__name", c.hour === null ? "整天" : T.formatHour(c.hour)),
        el("p", "record__meta", `原因：${c.reason}`),
      );
      const button = el("button", "btn btn--outline", "解除");
      button.type = "button";
      button.addEventListener("click", async () => {
        button.disabled = true;
        const result = await call({ action: "admin_reopen", id: c.id });
        if (result) showMessage(result.ok ? "已解除暫停，該時段重新開放預約。" : (result.message || "解除失敗。"));
        await loadClosures();
      });
      row.append(main, button);
      group.append(row);
    }
    wrap.append(group);
  }

  // -------------------------------------------------------------------
  // 三、管理者
  // -------------------------------------------------------------------

  async function loadAdmins() {
    const body = await call({ action: "admin_list" });
    if (!body || !body.ok) return;

    const isOwner = me().role === "owner";
    $("admin-add-form").hidden = !isOwner;

    const wrap = $("admins");
    wrap.textContent = "";
    const group = el("div", "records");
    for (const a of body.admins) {
      const row = el("article", "record");
      const main = el("div", "record__main");
      main.append(
        el("p", "record__name", a.isMe ? `${a.displayName}（您）` : a.displayName),
        // 一般管理者只會收到自己那一列，也不顯示權限等級
        el("p", "record__meta", !isOwner ? "管理者" : a.role === "owner" ? "最高權限" : "一般管理者"),
      );
      row.append(main);

      // 只有最高權限可以移除，而且只能移除一般管理者
      if (isOwner && a.role !== "owner") {
        const button = el("button", "btn btn--outline", "移除");
        button.type = "button";
        let armed = false;
        button.addEventListener("click", async () => {
          // 防呆：按第一次只是詢問，三秒內再按一次才真的移除
          if (!armed) {
            armed = true;
            button.textContent = "確定移除";
            setTimeout(() => { armed = false; button.textContent = "移除"; }, 3000);
            return;
          }
          button.disabled = true;
          const result = await call({ action: "admin_remove", userId: a.userId });
          if (result) showMessage(result.ok ? `已移除管理者 ${a.displayName}。` : (result.message || "移除失敗。"));
          await loadAdmins();
        });
        row.append(button);
      }
      group.append(row);
    }
    wrap.append(group);
  }

  async function submitAddAdmin(event) {
    event.preventDefault();
    const errorBox = $("admin-add-error");
    errorBox.hidden = true;

    const userId = $("admin-add-id").value.trim();
    const displayName = $("admin-add-name").value.trim();
    if (!/^U[0-9a-f]{32}$/.test(userId)) {
      T.showError("admin-add-error", "識別碼格式不正確。應為 U 開頭、共 33 個字元，請對方重新複製。");
      return;
    }
    if (!displayName) {
      T.showError("admin-add-error", "請填寫名稱。");
      return;
    }

    const body = await call({ action: "admin_add", userId, displayName });
    if (!body) return;
    if (!body.ok) {
      T.showError("admin-add-error", body.message || "新增失敗。");
      return;
    }

    $("admin-add-id").value = "";
    $("admin-add-name").value = "";
    showMessage(`已新增管理者 ${displayName}。`);
    await loadAdmins();
  }

  // -------------------------------------------------------------------
  // 對外
  // -------------------------------------------------------------------

  function init() {
    view.month = T.state.data.today.slice(0, 7);
    buildCloseOptions();

    document.querySelectorAll(".switch__btn").forEach((b) => {
      b.addEventListener("click", () => switchList(b.dataset.list));
    });
    $("month-prev").addEventListener("click", () => shiftMonth(-1));
    $("month-next").addEventListener("click", () => shiftMonth(1));
    $("cancel-notified").addEventListener("change", () => {
      $("btn-cancel-confirm").disabled = !$("cancel-notified").checked;
    });
    $("btn-cancel-confirm").addEventListener("click", confirmCancel);
    $("close-form").addEventListener("submit", submitClose);
    $("admin-add-form").addEventListener("submit", submitAddAdmin);
  }

  // 每次切到管理畫面，或頁面回到前景時，重新讀取三個區塊
  async function refresh() {
    $("admin-message").hidden = true;
    await Promise.all([loadRecords(), loadClosures(), loadAdmins()]);
  }

  window.TSATAdmin = { init, refresh };
})();
