# TSAT

Temple-service appointment time：齊麟宮的 LINE 問事預約系統。

信眾從 LINE 官方帳號的圖文選單進入預約頁面，查看可預約的時段並完成預約。宮方的管理者用同一個頁面查看預約名單、取消預約、設定暫停服務。

## 規則

- 服務時段：每週四、六，13:00 至 20:00，每小時一位
- 可預約範圍：未來 30 天內
- 服務事項：問事、收驚、改運解厄、補財庫
- 每個 LINE 帳號同時只能有一筆尚未到期的預約（管理者不受此限，可代訂）
- 取消一律由管理者處理

## 架構

| 部分 | 技術 | 位置 |
|---|---|---|
| 預約頁面 | 靜態網頁，LIFF（LINE Front-end Framework） | `index.html`、`assets/`，以 GitHub Pages 發布 |
| 後端 | Supabase Edge Function | `supabase/functions/api/` |
| 資料庫 | Supabase（PostgreSQL） | `supabase/migrations/` |
| 身分驗證 | LINE Login 的 ID 權杖，由後端向 LINE 驗證 | |
| 防暫停排程 | GitHub Actions | `.github/workflows/` |

前端不能直接存取資料庫，所有讀寫都經過後端函式；管理者身分由後端以 LINE 使用者 ID 比對資料庫判斷。

## 文件

| 文件 | 內容 |
|---|---|
| [階段 0：版本控制](docs/phase-0-version-control.md) | 儲存庫、分支流程 |
| [階段 1：資料庫](docs/phase-1-database.md) | 資料表、限制條件、權限 |
| [階段 2：後端](docs/phase-2-backend.md) | LINE 設定、後端函式、預約規則、部署方式 |
| [階段 3：信眾預約頁面](docs/phase-3-frontend.md) | 頁面檔案、常見的修改 |
| [階段 4：管理功能](docs/phase-4-admin.md) | 管理者權限、管理畫面的使用方式 |
| [階段 5：上線](docs/phase-5-launch.md) | 上線設定、日常維運、出狀況時先看哪裡 |

要修改系統時，先看階段 5 文件的「日後修改的流程」。

## 注意

這是公開的儲存庫。資料庫密碼、Supabase 的後端金鑰、LINE 的 Channel secret，以及任何含有信眾姓名的匯出檔，都不可以提交進來。
