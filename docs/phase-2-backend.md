# 階段 2：後端

完成日期：2026-12-07

## 一、LINE Developers 設定

後台網址：https://developers.line.biz/console/ （介面為英文）

| 項目 | 內容 |
|---|---|
| 服務提供者（Provider） | 建在管理員的 LINE 帳號底下 |
| 頻道類型 | LINE Login |
| Channel ID | `2013044632` |
| LIFF ID | `2013044632-qTRlMzht` |
| LIFF 連結 | https://liff.line.me/2013044632-qTRlMzht |
| LIFF Endpoint URL | https://letthecatoutofthebag.github.io/TSAT/ |
| LIFF Size | Full |
| LIFF Scopes | `openid`、`profile` |
| 頻道狀態 | Developing（上線時改為 Published，見階段 5） |

Channel ID 與 LIFF ID 是公開資訊，可以出現在程式裡。Channel secret 不可外流，這套系統也沒有用到它。

### 重要：日後啟用 Messaging API 時

LINE 使用者 ID 是以服務提供者為單位，同一個人在不同服務提供者底下的 ID 不同。日後若要加推播功能、需要為官方帳號啟用 Messaging API，啟用時**必須選擇同一個服務提供者**，選定後不能更改。選錯的話，資料庫裡存的使用者 ID 會對不到推播對象。

### 交接管理權限

服務提供者和頻道的「Roles」分頁可以把其他 LINE 帳號加為管理員，不需要重建。

## 二、後端的組成

| 部分 | 檔案 | 位置 |
|---|---|---|
| 資料庫函式 `create_booking` | `supabase/migrations/002_create_booking_function.sql` | Supabase 資料庫 |
| 後端函式 `api` | `supabase/functions/api/index.ts` | Supabase Edge Functions |

後端函式網址：`https://zrvpspqepmyvyuvxdyao.supabase.co/functions/v1/api`

### 身分驗證

前端傳來 LIFF 發的 ID 權杖（ID token），後端把它送到 LINE 的驗證端點檢查。通過後才採信 LINE 回傳的使用者 ID 與顯示名稱。前端自己報的使用者 ID 一律不採信，所以無法冒充他人或管理者。

### 為什麼建立預約寫在資料庫函式裡

「檢查規則」和「寫入資料」必須在同一個交易內完成。`create_booking` 會先鎖住該使用者，同一人同時送出的第二個請求要等第一個完成後才檢查，不會約到兩個時段。兩個人同時搶同一時段，則由資料表的唯一性限制擋下第二筆。

## 三、後端函式的使用方式

一律用 POST，內容為 JSON，以 `action` 區分動作。

### 查詢時段 `slots`

請求：

```json
{ "action": "slots", "idToken": "（可省略）" }
```

回應：

```json
{
  "ok": true,
  "today": "2026-12-07",
  "services": ["問事", "收驚", "改運解厄", "補財庫"],
  "days": [
    {
      "date": "2026-12-10",
      "weekday": 4,
      "slots": [
        { "hour": 13, "status": "booked" },
        { "hour": 14, "status": "open" },
        { "hour": 15, "status": "closed", "reason": "暫停原因" },
        { "hour": 16, "status": "booked", "mine": true }
      ]
    }
  ],
  "me": {
    "displayName": "LINE 顯示名稱",
    "isAdmin": false,
    "booking": { "date": "2026-12-10", "hour": 16, "name": "姓名", "service": "問事" }
  }
}
```

- `status`：`open` 可預約、`booked` 已被預約、`closed` 暫停服務、`past` 已過。
- `weekday`：週日 0、週一 1 … 週六 6。
- 沒帶 `idToken` 時 `me` 為 `null`。
- 不會回傳其他人的姓名與服務事項。

### 建立預約 `book`

請求：

```json
{ "action": "book", "idToken": "必填", "date": "2026-12-10", "hour": 14, "name": "姓名", "service": "問事" }
```

成功回應：`{ "ok": true, "id": 12 }`

### 錯誤回應

格式：`{ "ok": false, "error": "代碼", "message": "給使用者看的訊息" }`

| 代碼 | HTTP 狀態碼 | 意義 |
|---|---|---|
| `auth_required` | 401 | 沒有帶 ID 權杖 |
| `auth_invalid` | 401 | ID 權杖無效或過期 |
| `invalid_input` | 400 | 欄位格式有誤 |
| `invalid_slot` | 400 | 不是服務日或服務時段 |
| `slot_past` | 400 | 時段已經開始或過去 |
| `too_far` | 400 | 超過 30 天 |
| `already_booked` | 409 | 已有一筆尚未到期的預約 |
| `closed` | 409 | 該時段暫停服務 |
| `slot_taken` | 409 | 該時段已被別人預約 |
| `unknown_action` | 400 | 不支援的動作 |
| `server_error` | 500 | 系統錯誤，請看函式的 Logs |

## 四、預約規則

| 規則 | 判斷位置 |
|---|---|
| 只接受週四、週六的 13–19 點 | 資料庫函式與資料表限制 |
| 時段尚未開始 | 資料庫函式 |
| 只能預約 30 天內 | 資料庫函式 |
| 每個 LINE 帳號同時只能有一筆尚未到期的預約（時段結束前都算） | 資料庫函式 |
| 暫停服務的時段不可預約 | 資料庫函式 |
| 同一時段只能有一筆 | 資料表的唯一性限制 |

「一個月內」實作為 30 天。所有時間以臺灣時間（UTC+8）計算。

## 五、修改規則時要改哪些地方

同一個設定出現在多個地方，修改時要一起改。

| 要改的設定 | 資料表限制 | 資料庫函式 `create_booking` | 後端函式 `index.ts` |
|---|---|---|---|
| 服務日 | `bookings_weekday_check` | 第 1 項檢查的 `(4, 6)` | `SERVICE_WEEKDAYS` |
| 服務時間 | `bookings_start_hour_check`、`closures_start_hour_check` | 第 1 項檢查的 `13 and 19` | `START_HOURS` |
| 服務事項 | `bookings_service_check` | 不用改 | `SERVICES` |
| 可預約天數 | 不用改 | 第 3 項檢查的 `30` | `BOOKING_WINDOW_DAYS` |

注意星期編號不同：資料庫的 `isodow` 是週一 1 到週日 7，JavaScript 是週日 0 到週六 6。週四（4）與週六（6）在兩邊剛好相同，若加開週日，資料庫填 7、JavaScript 填 0。

前端的選項與時段都由後端提供，不需要修改。

資料表與資料庫函式的修改，請新增一份 `003_...sql` 並在 SQL Editor 執行，做法見階段 1 的說明文件。

## 六、部署與更新後端函式

採用 Supabase 後台網頁部署。

### 第一次部署（已完成）

1. 後台側邊欄 Edge Functions，按「Deploy a new function」，選「Via Editor」。
2. 左側檔案名稱維持 `index.ts`，把編輯器內容全部換成儲存庫的 `supabase/functions/api/index.ts`。
3. 頁面最右下角的函式名稱填 `api`，按「Deploy function」。
4. 進入函式的設定頁，把「Verify JWT with legacy secret」關閉並儲存。

第 4 步必須做。這個開關開啟時，呼叫者要附上 Supabase 的金鑰才能進到我們的程式，查詢時段會直接得到 401。

### 日後修改

1. 修改儲存庫的 `supabase/functions/api/index.ts` 並提交。
2. 後台進入 Edge Functions 的 `api` 函式，開啟程式碼編輯器。
3. 全選刪除，貼上新的檔案內容，重新部署。
4. 執行下方的測試確認。

儲存庫與線上版本是否一致要靠人工確保：貼上去的必須是已提交的那一份。

### 金鑰

不需要設定。Supabase 會自動把專案網址與後端金鑰提供給函式，程式從環境變數讀取。

## 七、測試方式

### 資料庫函式

在 SQL Editor 一次執行下列整段。日期請換成未來 30 天內的週四與週六。

```sql
drop table if exists t_result;
create temp table t_result (step int, expected text, actual jsonb);

insert into t_result values (1, 'ok: true',
  public.create_booking('2026-12-10', 13, 'test-user-1', '測試帳號一', '測試一', '問事'));
insert into t_result values (2, 'slot_taken',
  public.create_booking('2026-12-10', 13, 'test-user-2', '測試帳號二', '測試二', '收驚'));
insert into t_result values (3, 'already_booked',
  public.create_booking('2026-12-12', 14, 'test-user-1', '測試帳號一', '測試一', '問事'));
insert into t_result values (4, 'invalid_slot',
  public.create_booking('2026-12-09', 13, 'test-user-2', '測試帳號二', '測試二', '收驚'));
insert into t_result values (5, 'too_far',
  public.create_booking('2027-02-04', 13, 'test-user-2', '測試帳號二', '測試二', '收驚'));

insert into public.closures (closure_date, start_hour, reason, created_by)
values ('2026-12-12', 15, '測試暫停', 'test-admin');

insert into t_result values (6, 'closed',
  public.create_booking('2026-12-12', 15, 'test-user-2', '測試帳號二', '測試二', '收驚'));
insert into t_result values (7, 'slot_past',
  public.create_booking('2026-12-05', 13, 'test-user-2', '測試帳號二', '測試二', '收驚'));

select step, expected, actual from t_result order by step;
```

`actual` 欄應與 `expected` 欄相符。測試完清除：

```sql
delete from public.bookings where line_user_id like 'test-user-%';
delete from public.closures where created_by = 'test-admin';
```

### 後端函式

在 PowerShell 執行：

```powershell
$url = "https://zrvpspqepmyvyuvxdyao.supabase.co/functions/v1/api"
$r = Invoke-RestMethod -Uri $url -Method Post -ContentType "application/json" -Body '{"action":"slots"}'
$r.today
$r.days.Count
$r.days[0] | ConvertTo-Json -Depth 5
```

應顯示今天的日期、8 或 9 個服務日，以及第一個服務日的各時段狀態。

```powershell
Invoke-RestMethod -Uri $url -Method Post -ContentType "application/json" -Body '{"action":"book","date":"2026-12-12","hour":16,"name":"test","service":"問事"}'
```

應出現「(401) 未經授權」，代表沒有 LINE 身分無法預約。

## 八、驗收紀錄

| 項目 | 結果 |
|---|---|
| 資料庫函式 7 項規則測試 | 符合預期 |
| 查詢時段回傳正確的日期、已預約與暫停狀態 | 符合預期 |
| 查詢時段不回傳他人的姓名與服務事項 | 符合預期 |
| 不帶身分建立預約被拒絕（401） | 符合預期 |
| 以真實 LINE 帳號從手機建立預約（於階段 3 驗證） | 符合預期 |

## 九、常見狀況

| 狀況 | 原因與處理 |
|---|---|
| 查詢時段就得到 401 | 「Verify JWT with legacy secret」被開啟，到函式設定頁關閉 |
| SQL Editor 出現 `syntax error at or near "//"` | 貼到了 `index.ts` 的內容。SQL 檔以 `--` 開頭，TypeScript 檔以 `//` 開頭 |
| PowerShell 出現「無法辨識 'delete' 詞彙」 | SQL 指令要在 Supabase 的 SQL Editor 執行，不是 PowerShell |
| 回應 `server_error` | 到後台 Edge Functions 的 `api` 函式看 Logs，裡面有實際的錯誤內容 |
