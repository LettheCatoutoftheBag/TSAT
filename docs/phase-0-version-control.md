# 階段 0：版本控制

完成日期：2026-12-07

## 一、基本資訊

| 項目 | 內容 |
|---|---|
| 儲存庫 | https://github.com/LettheCatoutoftheBag/TSAT （公開） |
| 專案全名 | Temple-service appointment time |
| 本機路徑 | `D:\Programming\TSAT` |
| 主要分支 | `main` |
| 提交用電子郵件 | GitHub 匿名信箱（只設定在這個專案，不影響其他專案） |

## 二、分支流程

`main` 只放驗收過的內容。每個階段的做法：

1. 從 `main` 開一個分支，在分支上開發。
2. 把分支推送到 GitHub，實際測試。
3. 測試沒問題後合併進 `main`，再刪除分支。

### 開始一個階段

```powershell
cd D:\Programming\TSAT
git switch main
git pull
git switch -c phase-N-名稱
```

### 提交並推送分支

```powershell
git add 檔案或資料夾
git commit -m "說明這次改了什麼"
git push -u origin phase-N-名稱
```

`-u` 只有第一次推送這個分支時需要，之後打 `git push` 即可。

### 驗收後合併

```powershell
git switch main
git merge phase-N-名稱
git push
git branch -d phase-N-名稱
git push origin --delete phase-N-名稱
```

`git branch -d` 只會刪除已合併的分支，尚未合併的會被擋下。

## 三、`.gitignore`

列出 Git 要忽略的檔案，主要目的是防止金鑰被提交到公開儲存庫。

| 規則 | 用途 |
|---|---|
| `.env`、`.env.*`、`supabase/.env` | 存放金鑰的設定檔，不可提交 |
| `!.env.example` | 例外：範例檔只有欄位名稱、沒有實際金鑰，可以提交 |
| `supabase/.temp/`、`node_modules/` | 工具產生的暫存與套件 |
| `Thumbs.db`、`.DS_Store`、`.vscode/` | 系統與編輯器產生的檔案 |

## 四、安全原則

這是公開儲存庫，以下內容不可出現在任何提交的檔案中：

- Supabase 資料庫密碼
- Supabase 的 `service_role` 金鑰（或標示為 secret 的金鑰）
- LINE 頻道密鑰（Channel secret）

可以公開的：Supabase 專案網址、LIFF ID。

## 五、常見狀況

| 訊息 | 原因與處理 |
|---|---|
| `fatal: not in a git directory` | 目前不在專案資料夾內，先 `cd D:\Programming\TSAT` |
| 改名或搬移資料夾時「拒絕存取」 | 有其他程式開著該資料夾（檔案總管、編輯器），關閉後重試 |
