# AI筆記工作流（自動執行版）

把「掃 Notion 每日待辦裡的 (AI筆記) 頁面 → 抓黃色標注詞 → 寫知識庫文章 →
回填連結」這套流程做成兩支可以直接執行的 Python 腳本：

- `ai_notes_claude.py` —— 用本機 `claude` CLI 寫文章，走 Claude Code/Claude.ai
  **訂閱額度**，不用另外開 Anthropic API 帳單。品質最好，會用 WebSearch 查證。
- `ai_notes_ollama.py` —— 用本機 Ollama 寫文章，完全免費，但品質明顯較弱
  （已實測 `llama3.1:8b` 品質不被接受，目前不建議當主要方案）

雙擊 `AI筆記_Claude版.app` / `AI筆記_Ollama版.app` 就能跑，不用開 Terminal。

兩支腳本共用同一套 Notion 存取邏輯（`notion_helpers.py` / `runner.py` /
`content_builder.py`），差別只在「文章內容誰寫」（`writers/` 底下）。

## 最關鍵的規則：既有備註優先，不要被通用知識帶偏

黃色標注詞在 AI筆記頁面裡，實際上是一個 **toggle 的標題**，toggle 底下通常
已經有先前 AI 對話留下的既有備註——這是判斷詞義最重要、最優先的依據。

判斷詞義的優先順序（寫進 `writers/base.py` 的 system prompt，不可跳過/顛倒）：

1. **既有備註**（toggle 底下已經有的內容）—— 最高優先
2. **workspace 其他頁面**有沒有相關關鍵字 —— 交叉確認、補充細節
3. **網路查證** —— 只在前兩者都不夠清楚時才用

真實踩過的坑：`CFG` 這個詞的既有備註寫著「測試用的設定檔」，第一版工具沒讀
這段備註，讓 AI 憑通用知識瞎猜，寫成 AI 領域的 Classifier-Free Guidance，
完全文不對題。

**資料來源規則**：文末一定要盡力找至少一個真實外部連結，**絕對不能用
Wikipedia**，只有窮盡查證還是找不到才留空。

## 這支工具做的事，跟 Claude Code 裡手動跑的差在哪

Claude Code 平常是透過 Notion 官方 MCP server 操作 Notion，那個 MCP server
有「用 template_id 建頁後可以直接整頁 markdown 搜尋取代」這種內部便利功能。
獨立 Python 腳本連不到那個 MCP server，改直接呼叫 Notion 公開 REST API。

範本實際結構是 `column_list` 分兩欄，文章內容包在左欄裡；Notion 公開 API
在 column 底下的區塊**不支援插在中間**（`after` 參數會被拒絕），所以策略是：
找到 💡 callout，把它後面到區塊結尾整段（含固定的延伸閱讀/資料來源結構）都
刪掉，章節內容 + 重建的固定結構在**單次 API 呼叫**裡依正確順序一起送出去
（見 `notion_helpers.replace_article_content()`）。

## 一、Notion 設定（只需要做一次）

1. 到 https://www.notion.so/my-integrations 建立一個 **Internal Integration**，
   Authentication method 選 **Access token**，複製它的 Secret，填進 `.env`
   的 `NOTION_TOKEN`。
2. 把這個 integration 分享到（在 integration 管理頁的 Content access →
   Edit access，或個別頁面右上角 `...` → Connections）：
   - 「每日待辦」資料庫（AI筆記頁面來源）
   - 知識庫「內容」的父頁面（新文章要建在底下的 data source）
   - 「神雲科技PM」工作項目頁（每篇文章都會自動關聯到它）

   科技業文章範本頁預期會透過知識庫父頁面繼承權限，不用單獨分享。如果腳本
   跑起來出現 `[404]` 或 `[403]`，通常就是漏分享。

## 二、安裝

```bash
cd "ai_notes_workflow"
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env
# 編輯 .env，填入 NOTION_TOKEN。不要設定 ANTHROPIC_API_KEY（見下方說明）。
```

> **macOS 系統限制**：Homebrew 的 Python 預設鎖住不給系統層級 `pip install`
> （PEP 668），所以一定要用虛擬環境（上面的 `.venv`），不能直接
> `pip install -r requirements.txt`。`.command`/`.app` launcher 已經處理好
> 這件事，第一次雙擊執行時會自動建立 `.venv` 並安裝套件。

Ollama 版額外需要本機已經跑起來、且已經 `ollama pull` 一個支援中文與
structured output 的聊天模型（預設抓 `qwen2.5:7b`，可用 `.env` 的
`OLLAMA_MODEL` 換成你已經裝的模型，例如 `llama3.1:8b`）：

```bash
ollama pull qwen2.5:7b
ollama serve   # 如果還沒在跑
```

Claude 版需要本機已經裝好 **Claude Code CLI**（`claude` 指令）並且已經用
`claude login`（或直接開一個 Claude Code session）登入你的 Claude.ai/Max
訂閱帳號。**絕對不要設定 `ANTHROPIC_API_KEY` 環境變數**——如果有設，`claude`
CLI 子行程會誤判成要用付費 API 模式，導致 workspace connectors（含
WebSearch）被停用，模型只能憑自己知識瞎猜，資料來源永遠找不到。

## 三、建立雙擊執行的 `.app`（選用，但強烈建議）

`.py` / `.command` 檔案在 macOS 常被關聯到 VSCode 之類的編輯器開啟，雙擊只會
看到程式碼、不會真的執行。用 `osacompile` 編譯成真正的 `.app` 才能保證雙擊
就是執行：

```bash
cat > /tmp/ai_notes_claude_launcher.applescript <<'EOF'
set scriptPath to "/絕對路徑/ai_notes_workflow/AI筆記_Claude版.command"
tell application "Terminal"
    activate
    do script quoted form of scriptPath
end tell
EOF
osacompile -o "/絕對路徑/ai_notes_workflow/AI筆記_Claude版.app" /tmp/ai_notes_claude_launcher.applescript
```

`AI筆記_Ollama版.app` 依樣畫葫蘆，把腳本路徑換成 `AI筆記_Ollama版.command`。
兩個 `.command` 檔案本身也要 `chmod +x`。

## 四、執行

```bash
# 第一次先確認會抓到哪些詞、不寫入 Notion
python3 ai_notes_claude.py --dry-run

# 確認沒問題後正式跑：預設會先列出待處理清單，輸入 y 才繼續
python3 ai_notes_claude.py

# 排程 / 完全不想手動按 y 的話（例如接 cron），加 --yes 略過確認
python3 ai_notes_claude.py --yes

# 連已經處理過的詞（黃色標注已有連結）也強制重新處理一次
python3 ai_notes_claude.py --redo
```

**預設會自動跳過已經做過的詞**：判斷依據是黃色標注詞本身有沒有連結
（`backfill_link` 處理過的詞會有）——不用額外的狀態檔案，可以放心隨時重跑
整個流程，只會處理新出現的詞。

不管程式是正常跑完、中途出錯、還是被使用者按 Ctrl+C 中斷，都會跳系統通知
（`runner.run()` 用 try/except 包住整個執行過程，`.command` 腳本另外在 shell
層對非 0 結束碼補一道保底通知，防止連 Python 都啟動不了時完全沒人知道）。

## 已知限制

- **範本結構假設**：靠 💡 callout、「延伸閱讀」文字、「資料來源」toggle 三個
  錨點確認範本結構符合預期才動手，不符合就直接報錯停止（不會亂刪東西）。
  如果哪天範本改版，要調整 `notion_helpers.find_anchor_range()`。
- **Ollama 版品質不被接受**（已實測 `llama3.1:8b`），沒有網路查證能力，
  中文長文寫作品質也明顯不如 Claude 版，目前不建議當主要方案。
- **Claude 版吃 Claude Code 訂閱額度**：每次呼叫都會消耗你目前對話同一個
  額度池的用量，批次跑很多詞之前記得留意一下。
- **workspace 搜尋範圍有限**：`search_workspace()` 只搜得到已經分享給這個
  integration 的頁面（每日待辦/知識庫/神雲科技PM 底下），不是整個 workspace。
