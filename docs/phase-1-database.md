# 階段 1：資料庫

完成日期：2026-12-07

## 一、基本資訊

| 項目 | 內容 |
|---|---|
| 平台 | Supabase（免費方案） |
| 專案網址 | https://zrvpspqepmyvyuvxdyao.supabase.co |
| 建表指令 | `supabase/migrations/001_create_tables.sql` |

資料表是在 Supabase 後台的 SQL Editor 執行建表指令建立的。儲存庫裡的 SQL 檔是紀錄，日後要重建或搬移專案時，執行同一份檔案即可還原。

## 二、資料表

### 預約（bookings）

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | bigint | 主鍵，自動編號 |
| booking_date | date | 預約日期（臺灣時間） |
| start_hour | smallint | 開始時間，13 代表 13:00–14:00 |
| line_user_id | text | 預約人的 LINE 使用者 ID |
| line_display_name | text | 預約人的 LINE 顯示名稱，方便管理者在官方帳號聊天列表找到人 |
| name | text | 信眾填寫的姓名 |
| service | text | 服務事項 |
| status | text | `booked` 已預約／`cancelled` 已取消 |
| created_at | timestamptz | 建立時間 |
| cancelled_at | timestamptz | 取消時間 |
| cancelled_by | text | 執行取消的管理者 LINE 使用者 ID |

### 管理者（admins）

| 欄位 | 型別 | 說明 |
|---|---|---|
| line_user_id | text | 主鍵，管理者的 LINE 使用者 ID |
| display_name | text | 備註名稱 |
| created_at | timestamptz | 建立時間 |

### 暫停服務（closures）

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | bigint | 主鍵，自動編號 |
| closure_date | date | 暫停日期 |
| start_hour | smallint | 暫停的時段；留空（null）代表整天 |
| reason | text | 暫停原因，顯示在格子上 |
| created_by | text | 設定的管理者 LINE 使用者 ID |
| created_at | timestamptz | 建立時間 |

## 三、資料庫層的規則

這些規則由資料庫強制執行，即使後端程式有疏漏也擋得住。

| 名稱 | 規則 |
|---|---|
| `bookings_slot_unique` | 同一日期、同一時段只能有一筆「已預約」。只對 `status = 'booked'` 生效，所以取消後時段自動重新開放 |
| `bookings_start_hour_check` | 開始時間只接受 13–19 |
| `bookings_weekday_check` | 日期只接受週四與週六 |
| `bookings_service_check` | 服務事項只接受：問事、收驚、改運解厄、補財庫 |
| `bookings_name_check` | 姓名去除前後空白後須為 1–30 字 |
| `bookings_status_check` | 狀態只接受 `booked`、`cancelled` |
| `closures_slot_unique` | 同一天的同一時段（或整天）不重複設定暫停 |
| `closures_start_hour_check` | 暫停時段留空或為 13–19 |
| `closures_reason_check` | 暫停原因須為 1–50 字 |

不在資料庫層處理、由後端函式負責的規則（階段 2）：

- 只能預約未來一個月內、尚未過去的時段
- 每個 LINE 帳號同時只能有一筆未到期的預約
- 暫停服務的時段不可預約

## 四、權限

三張表都開啟資料列層級安全性（Row Level Security），且沒有建立任何放行規則，並收回前端角色（`anon`、`authenticated`）的資料表權限。結果是：

- 前端無法直接讀寫任何一張表
- 只有後端函式使用的 `service_role` 可以存取

SQL Editor 是以管理員身分執行，不受這些限制。

## 五、驗收紀錄

在 SQL Editor 執行以下測試，結果皆符合預期：

| 測試 | 預期 | 結果 |
|---|---|---|
| 正常預約（週四 13 點） | 成功 | 符合 |
| 同一時段再預約一次 | 失敗，`bookings_slot_unique` | 符合 |
| 預約週三 | 失敗，`bookings_weekday_check` | 符合 |
| 取消後重新預約同一時段 | 成功 | 符合 |

## 六、日後維護

每次調整資料表結構，都在 `supabase/migrations/` 新增一份編號遞增的 SQL 檔（`002_...sql`、`003_...sql`），在 SQL Editor 執行後一併提交，不要回頭修改已執行過的檔案。

### 新增或修改服務事項

```sql
alter table public.bookings drop constraint bookings_service_check;
alter table public.bookings add constraint bookings_service_check
  check (service in ('問事', '收驚', '改運解厄', '補財庫', '新的事項'));
```

後端函式與預約頁面上的選項清單也要同步修改。

### 調整服務日

`isodow` 的編號是週一 1 到週日 7。例如加開週日：

```sql
alter table public.bookings drop constraint bookings_weekday_check;
alter table public.bookings add constraint bookings_weekday_check
  check (extract(isodow from booking_date) in (4, 6, 7));
```

### 調整服務時間

修改 `bookings_start_hour_check` 與 `closures_start_hour_check` 的範圍，做法同上。

### 新增或移除管理者

```sql
insert into public.admins (line_user_id, display_name)
values ('管理者的 LINE 使用者 ID', '備註名稱');

delete from public.admins where line_user_id = '管理者的 LINE 使用者 ID';
```

LINE 使用者 ID 的取得方式會在階段 3 說明。

### 查看結構是否完整

```sql
select 'constraint' as kind, conname as name
from pg_constraint
where conrelid = 'public.bookings'::regclass
union all
select 'index', indexname
from pg_indexes
where schemaname = 'public' and tablename in ('bookings', 'closures')
union all
select 'rls', relname || ' = ' || relrowsecurity
from pg_class
where relnamespace = 'public'::regnamespace
  and relname in ('bookings', 'admins', 'closures')
order by 1, 2;
```

應有 14 列：constraint 6 列、index 5 列、rls 3 列（皆為 `true`）。
