# MCSManager x Discord Minecraft 白名單全自動化審核系統

> 一套專為 Minecraft 伺服器打造的高彈性自動化白名單管理中樞。透過 Discord 機器人引導玩家完成 1 對 1 獨立問答並提供即時作答修改面板；提交後即時寫入 Google 試算表存檔。管理員一鍵批准後，系統自動透過 MCSManager API 將白名單指令精準派發至各伺服器實例，並支援 **純基岩版專屬服 (BDS)**、**純 Java 版伺服器** 與 **Geyser/Floodgate 雙端互通跨平台伺服器**，並自動完成 Discord 暱稱標準化格式與身分組發放。

---

## 核心特色

* **三大伺服器架構模式支援**：
  * **雙端互通 (Geyser / Floodgate)**：智慧辨識前綴自動分流，防止基岩版指令誤送純 Java 模組服。
  * **純基岩版專屬服 (BDS / Nukkit / PowerNukkit)**：原生支援包含空格之 Xbox 玩家 ID（自動包裹引號，且不會誤加 Floodgate 點號前綴），支援 `allowlist add` / `whitelist add`。
  * **純 Java 版伺服器 (Vanilla / Paper / Purpur / Fabric)**：標準 Java 版白名單排程。
* **內建本地可視化 Web 管理後台**：內嵌多國語言（繁中、簡中、英文、日文）與黑白深淺主題控制面板；首次開啟網頁會引導建立管理員帳號密碼（`scrypt` 雜湊 + `HttpOnly` Session Cookie 驗證），並支援在後台隨時修改帳密或登出。
* **1 對 1 獨立動態申請頻道**：點擊按鈕即時建立隔離頻道進行線性引導問答，並將進度持久化至 `data/sessions.json`，重啟後自動恢復。
* **防呆與指令注入防護**：嚴格驗證 Java / Bedrock 玩家 ID 格式，並確保 MCSManager API 真正回傳 `status: 200` 才標記審核通過（失敗時保留按鈕供一鍵重試）。
* **MCSManager 多節點調度**：支援跨守護進程（Daemon）遠端 API 指令派發。
* **Google 試算表雙向同步**：支援自動初始化表頭與手動同步表頭；透過 `LockService` 防止併發覆寫與公式注入。
* **Discord 成員狀態聯動**：審核通過自動改暱稱為 `名稱 (遊戲ID)`（安全截斷至 32 字元內）並自動補上身分組。

---

## 前置需求

### 1. 執行環境
* **Node.js**：`v18.x`、`v20.x+` 或更新版本
* **MCSManager**：`v9.x` 或 `v10.x`（已在使用者管理生成管理員 API Key）

### 2. 伺服器核心支援
* **純基岩版服**：需在 `server.properties` 設定 `white-list=true` 或 `allow-list=true`。
* **雙端互通服**：Java 核心需掛載 **Geyser** 與 **Floodgate** 插件/模組。

---

## 快速安裝與部署

### 1. 複製專案與安裝依賴

```bash
git clone https://github.com/baooooge/mc-whitelist-bot.git
cd mc-whitelist-bot
npm install
```

### 2. 配置環境變數 (`.env`)

複製 `.env.example` 為 `.env` 並填入參數：

```ini
# Discord 設定
DISCORD_TOKEN=你的BotToken
CLIENT_ID=你的Bot應用程式ID
GUILD_ID=你的Discord伺服器ID
APPLY_PANEL_CHANNEL_ID=放置申請按鈕的文字頻道ID
ADMIN_REVIEW_CHANNEL_ID=管理員接收審核卡片的文字頻道ID
CATEGORY_ID=動態建立申請頻道的目錄分類ID
VERIFIED_ROLE_ID=通過驗證後發放的身分組ID

# Google Apps Script Webhook
GAS_WEBHOOK_URL=你的GAS部署網址

# MCSManager API 設定
MCSM_URL=http://你的MCSM面板IP:23333
MCSM_API_KEY=你的API金鑰

# 本地 Web 控制台設定
PORT=3000
HOST=127.0.0.1
```

> **控制台帳號與安全性**：
> - Web 控制台預設綁定本機 `HOST=127.0.0.1`；第一次連進網頁時會自動跳出「建立管理員帳號與密碼」畫面，設定完成後儲存於 `data/auth.json`（採隨機鹽 `scrypt` 雜湊儲存）。
> - 若忘記管理員密碼，停止程式並刪除 `data/auth.json` 後重開網頁即可重新設定。

### 3. 部署 Google Apps Script

1. 建立一份新的 Google 試算表。
2. 點擊頂部選單 **擴充功能 > Apps Script**。
3. 將專案中的 `Code.gs` 代碼覆蓋貼入並存檔。
4. 點擊右上角 **部署 > 新增部署作業**。
5. 類型選擇 **網頁應用程式 (Web App)**：
   * **誰可以存取**：選擇 **所有人 (Anyone)**。
6. 複製產生的網頁應用程式網址，填入 `.env` 中的 `GAS_WEBHOOK_URL`。

### 4. 啟動機器人與測試

```bash
npm start
```

執行自動化測試：

```bash
npm test
```

啟動後終端機將顯示 Web 管理面板網址（預設 `http://127.0.0.1:3000`），打開瀏覽器即可視覺化切換架構模式、增減題目與管理伺服器實例。

---

## 開源授權

本專案採用 [MIT License](LICENSE) 授權開源。
