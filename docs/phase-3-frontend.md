# 階段 3：信眾預約頁面

完成日期：2026-12-07

## 一、基本資訊

| 項目 | 內容 |
|---|---|
| 頁面網址 | https://letthecatoutofthebag.github.io/TSAT/ |
| LIFF 連結（給信眾與圖文選單用） | https://liff.line.me/2013044632-qTRlMzht |
| 發布方式 | GitHub Pages，從 `main` 分支的根目錄發布 |

信眾一律從 LIFF 連結進入。直接開啟頁面網址也能使用，但會先被導向 LINE 登入頁。

## 二、檔案

| 檔案 | 內容 |
|---|---|
| `index.html` | 頁面結構，以及宮廟名稱、預約須知等固定文字 |
| `assets/style.css` | 樣式 |
| `assets/app.js` | 程式：LINE 登入、讀取時段、顯示、送出預約 |
| `assets/deity.jpg` | 頁首的主神關聖帝君照片 |
| `.nojekyll` | 空檔案，讓 GitHub Pages 不加工、直接照原樣發布 |

頁面本身不含任何規則。服務日、時段、服務事項、每格的狀態全部由後端提供，後端改了頁面會自動跟著變。

## 三、畫面與流程

1. 開啟頁面，啟動 LIFF 並取得 ID 權杖（ID token）。
2. 向後端查詢時段，顯示日期與各時段狀態。
3. 信眾點選可預約的時段，從下方滑出表單。
4. 第一步填寫真實姓名、選擇服務事項；第二步確認內容後送出。
5. 預約成功後，頁面最上方顯示「您的預約」。

| 時段狀態 | 顯示 |
|---|---|
| 可預約 | 「預約」按鈕 |
| 已被預約 | 反灰，「已預約」 |
| 暫停服務 | 反灰，「暫停服務」與原因 |
| 已過 | 反灰，「已結束」 |
| 自己的預約 | 金色底，「您的預約」 |

已有預約的信眾，其他時段只顯示「可預約」文字，不出現按鈕。

其他行為：

- 姓名填過一次會記在該手機上，下次自動帶入。
- LINE 顯示名稱不用信眾填寫，後端驗證身分時自動取得並存入資料庫。
- 頁面從背景回到前景時會自動更新時段。
- 時段在送出瞬間被別人約走時，顯示提示並更新時段表。
- ID 權杖約一小時過期，過期時頁面會自動重新登入。

## 四、常見的修改

修改任何檔案後都要提交並推送到 `main`，GitHub Pages 會在一到兩分鐘內自動更新。

### 宮廟名稱

`index.html` 中：

```html
<h1 class="plaque__name">○○宮</h1>
```

直接改文字。名稱較長時字會自動換行；若想縮小，調整 `style.css` 裡 `.plaque__name` 的 `font-size`。

### 預約須知

`index.html` 中「預約須知」區塊，每個 `<li>…</li>` 是一點，直接增刪或改文字。

### 主神照片

替換 `assets/deity.jpg`。建議先裁成橫幅（寬約 960 像素、寬高比約 4:3）並壓縮到 200 KB 以下。

位置微調在 `style.css`：

| 設定 | 位置 | 效果 |
|---|---|---|
| `object-position: 50% 60%` | `.hero__image` | 第二個數字越大，神尊在畫面中的位置越高 |
| `height: 20%` | `.hero::after` | 數字越大，照片下緣被朱紅漸層蓋住越多 |
| `max-height: 300px` | `.hero` | 照片區塊的最大高度 |

### 顏色

`style.css` 最上方的 `:root` 區塊集中定義了所有顏色，改這裡整頁會一起變。

### 重要：修改後要更新版本編號

手機會快取樣式、程式與圖片。修改 `style.css`、`app.js` 或 `deity.jpg` 後，要把 `index.html` 裡對應連結的 `v=` 數字加 1，手機才會載入新版：

```html
<link rel="stylesheet" href="assets/style.css?v=3">
<img class="hero__image" src="assets/deity.jpg?v=2" ...>
<script src="assets/app.js?v=1"></script>
```

只改 `index.html` 的文字則不需要。

## 五、設定值

`assets/app.js` 最上方：

```js
const CONFIG = {
  liffId: "2013044632-qTRlMzht",
  apiUrl: "https://zrvpspqepmyvyuvxdyao.supabase.co/functions/v1/api",
};
```

兩者都是公開資訊。若更換 Supabase 專案或 LIFF 應用程式，改這裡。

後端函式的 `ALLOWED_ORIGINS` 限定只有 `https://letthecatoutofthebag.github.io` 的頁面可以呼叫。若日後頁面搬到其他網址，後端的這個設定和 LIFF 的 Endpoint URL 都要跟著改。

## 六、GitHub Pages 設定

儲存庫的 Settings，左側 Pages：

- Source：Deploy from a branch
- Branch：`main`，資料夾 `/ (root)`

開發新功能需要在手機上測試時，可以暫時把 Branch 改成開發中的分支，驗收合併後再改回 `main`。這段期間信眾看到的會是開發中的版本，上線後請避開服務時段操作。

## 七、驗收紀錄

以管理員的 LINE 帳號在手機上測試：

| 項目 | 結果 |
|---|---|
| 第一次開啟出現授權同意畫面 | 符合預期 |
| 頁面顯示日期與時段 | 符合預期 |
| 選時段、填表單、確認後預約成功 | 符合預期 |
| 關閉後重新開啟，預約仍顯示 | 符合預期 |
| 資料庫 `bookings` 表有對應資料，含 LINE 使用者 ID 與顯示名稱 | 符合預期 |
| 頁首照片位置 | 經調整後確認 |

## 八、常見狀況

| 狀況 | 原因與處理 |
|---|---|
| 修改後手機畫面沒變 | 快取。確認已更新 `v=` 編號，關閉 LINE 內的頁面重開；GitHub Pages 發布本身也需要一到兩分鐘 |
| 停在「正在讀取可預約的時段」後顯示讀取失敗 | 後端函式無回應。用階段 2 文件的 PowerShell 指令測試後端 |
| 顯示「無法確認您的 LINE 身分」 | 重新登入連續失敗。關閉頁面重開；持續發生時檢查 LIFF ID 與後端的 Channel ID 是否屬於同一個頻道 |
| 其他人開啟時無法登入 | 頻道仍是 Developing 狀態，只有管理員與測試人員能登入，上線時要改為 Published |
| 顯示「無法啟動 LINE 登入」 | LIFF ID 錯誤，或頁面網址與 LIFF 的 Endpoint URL 不一致 |
