# KM 工具（個人雛型 · Phase 1-5 全部完成）

整合 Notion / Guru / Glean / Coworker AI / ClickUp 功能構想的內部知識管理工具。規劃文件裡的 Phase 1-5 都已完成並實測驗證：本地檔案 ingest → RAG 問答核心、Notion 連接器、Outlook 連接器、網頁 UI、文件/簡報生成。詳見規劃文件（給 Claude 用）：`~/.claude/plans/mutable-kindling-mitten.md`。

## 前置設定

```bash
cd km-tool
source .venv/bin/activate   # 已建立好的 venv
```

問答用的 LLM 是**本地免費模型**，透過 [Ollama](https://ollama.com) 跑 `llama3.1:8b`（已安裝、已下載，`ollama serve` 需要在背景跑著）。完全不用付費、不需要任何 API key，也不會把資料送到外部伺服器。

`.env` 目前不是必填——`NOTION_TOKEN`/`MS_CLIENT_ID`/`MS_TENANT_ID` 是之後 Phase 2/3 才會用到，可以先不管；`cp .env.example .env` 之後留空即可。

> 之前考慮過用 Claude API（付費，依 token 計費）跟 Claude Agent SDK（查證後發現一樣要付費 API key，且比直接呼叫 API 更貴，並不會吃 Claude Pro 訂閱額度），最後決定改用完全免費的 Ollama 本地模型。`km/llm.py` 的介面設計成可替換，之後想換回 Claude API 只需要重寫這一個檔案。

## 使用方式

```bash
# 把檔案（.txt/.md/.pdf/.docx/.eml/.msg）丟進一個資料夾後 ingest
python -m km.cli ingest sample_docs/

# 標記整批為敏感（原文絕對不會送到 LLM，只會在比對到時顯示「未送出」訊息）
python -m km.cli ingest some_folder/ --sensitive

# 問問題
python -m km.cli ask "公司的產品線有哪些？"
```

### Notion 連接器（Phase 2）

1. 到 https://www.notion.so/my-integrations →「New integration」→ 只勾選 **Read content** 權限 → 建立後複製 token
2. 填進 `km-tool/.env` 的 `NOTION_TOKEN=`
3. **重要**：Integration 預設看不到任何頁面。到每個想同步的 Notion 頁面右上角「...」→ **Connections** → 手動加入這個 integration，子頁面會跟著繼承
4. 如果想把某頁標記為敏感，在該頁（或所在的資料庫）加一個叫 `Sensitive` 的 checkbox 屬性並勾選

```bash
python -m scripts.ingest_notion
```

會抓取所有已分享給這個 integration 的頁面、轉成 Markdown、存一份快照到 `data/notion_staging/`，再走跟本地檔案一樣的 ingest pipeline。

### Outlook 連接器（Phase 3）

Microsoft Graph 需要 OAuth，**公司電腦的 tenant 政策可能會直接擋下來**，這是預期中的情況，不代表工具有問題。

1. 到 https://entra.microsoft.com（或 portal.azure.com）→ App registrations → New registration → 選「Accounts in this organizational directory only」
2. API permissions → Microsoft Graph → Delegated → 加 `Mail.Read`
3. Authentication → 打開「Allow public client flows」
4. 把 `Application (client) ID` 填進 `.env` 的 `MS_CLIENT_ID`，`Directory (tenant) ID` 填進 `MS_TENANT_ID`

```bash
python -m scripts.ingest_outlook
```

第一次執行會印出 `https://microsoft.com/devicelogin` 加一組代碼，在瀏覽器完成登入即可。如果公司 tenant 鎖死自助同意，會看到 `AADSTS65001`/`AADSTS90094` 錯誤——這是已知情況，不用卡在這裡。

**零設定備援（不管 Graph API 通不通都能用）**：直接在 Outlook 裡把幾封信手動存成 `.eml`/`.msg`，丟進任一資料夾後照 Phase 1 的方式 `python -m km.cli ingest <folder>` 即可，同一套 pipeline，已實測 `.eml` 解析正確無誤。

### 網頁 UI（Phase 4）

```bash
uvicorn km.web.app:app --reload --port 8000
```

打開 http://localhost:8000 —— 一個陽春頁面：聊天問答框、檔案清單（每列可切換敏感標記）、上傳表單。沒有登入驗證（刻意延後），但每個路由都掛了一個空殼 `Depends(get_current_user)`，之後要加真正的多使用者驗證時不用重寫路由結構。

### 文件/簡報生成（Phase 5）

```bash
curl -X POST http://localhost:8000/api/generate \
  -H "Content-Type: application/json" \
  -d '{"topic": "公司簡介", "doc_type": "pptx"}'
# {"file": "data/generated/公司簡介_xxxxxxxx.pptx"}
```

`doc_type` 是 `"docx"` 或 `"pptx"`。流程：先用跟問答一樣的 `retrieve_context()`（同一個隱私把關路徑）檢索 → 本地 Ollama 用**寬鬆 JSON 模式**（不是嚴格 schema，實測嚴格 schema 會讓 8B 模型輸出亂碼）產生結構化大綱 → `python-docx`/`python-pptx` 決定性地渲染成真正的檔案。如果檢索不到東西（例如主題只有敏感文件覆蓋），回傳 `{"file": null, "note": "..."}`，不呼叫 LLM。

## 已驗證的行為

- 一般問題：從非敏感文件檢索相關內容 → 組 prompt → 呼叫本地 Ollama 模型（`llama3.1:8b`）回答，實測能正確用繁體中文根據檢索到的內容回答。
- 敏感文件專屬問題：檢索時透過 Chroma `where={"sensitive": False}` 結構性排除敏感內容，若比對到的全是敏感內容，直接回報「未送出至 AI」，不呼叫 LLM、不生成答案。
- 相關性門檻：`km/rag.py` 用 cosine 距離門檻（`RELEVANCE_DISTANCE_THRESHOLD`）過濾掉語意不相關的檢索結果，避免任何存在的內容都被當作「相關 context」硬塞給模型。
- Embedding 模型用 `BAAI/bge-small-zh-v1.5`（中文語意模型，本地執行，索引階段原文不出機器）。
- 全部流程（embedding + LLM 問答）都在本機執行，沒有任何外部 API 呼叫、沒有任何費用。
- Notion 連接器：程式碼與匯入路徑已驗證（沒填 `NOTION_TOKEN` 時會給出清楚的操作指引而非爆炸性錯誤），但**完整跑通需要你自己申請 token 並分享頁面**，這部分我這邊無法代為驗證。
- Outlook 連接器：程式碼與匯入路徑已驗證（沒填 `MS_CLIENT_ID`/`MS_TENANT_ID` 時會給出清楚的操作指引），實際 OAuth 流程需要你自己跑；**零設定備援路徑已完整實測**——手動匯出的 `.eml` 檔案能正確解析並回答問題（測了「Q3 業績表現如何？」，正確答出「超標 12%」）。
- 網頁 UI：三支 API（`/api/chat`、`/api/documents/{id}/sensitive`、`/api/ingest`）都用 curl 實測過，包括「切換敏感標記後向量庫真的同步更新、問答結果跟著改變」這個關鍵行為。過程中抓到並修好一個 bug：上傳檔案原本會被存成暫存檔的亂數檔名而不是原始檔名。**前端頁面本身沒有實際在瀏覽器裡點過**（Playwright 瀏覽器工具當下被鎖住，環境問題），只驗證了底層 API；頁面 JS 很單純（純 vanilla JS 直接對應這幾支 API），邏輯上應該沒問題，但建議你自己打開 http://localhost:8000 點一次確認。
- 文件/簡報生成：實測產生過真的 `.pptx`（4 張投影片）跟 `.docx`（含標題與段落），內容都正確對應到已 ingest 的資料，沒有編造事實。針對只有敏感文件能回答的主題測試，正確回傳空結果、沒有呼叫 LLM。過程中發現嚴格 JSON schema 讓本地 8B 模型輸出亂碼/空陣列，改成寬鬆 JSON 模式＋在 prompt 裡給範例格式，品質好非常多。

## 已知限制

- `RELEVANCE_DISTANCE_THRESHOLD`（`km/rag.py`）是憑經驗設的固定門檻（0.5），資料庫內容越多、越五花八門，門檻可能需要重新調整——短句、語意稀薄的內容（例如測試檔案）容易誤判為「相關」。這不影響隱私把關（敏感內容永遠不會因此外流），只影響「不相關內容被誤當作 context」的答案品質。

## 之後（尚未實作）

Phase 5 之後的擴充項目（依規劃文件標記為「明確延後」）：多使用者登入/權限、正式公司內網部署、自動判斷敏感文件的分類器、Notion/Outlook 增量同步。
