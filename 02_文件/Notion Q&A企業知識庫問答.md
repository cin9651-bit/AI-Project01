# Introducing Q&A — Notion AI 的企業知識庫問答功能

| 項目 | 內容 |
|---|---|
| 來源 | Notion 官方部落格 |
| 發布日期 | 2023-11-14(功能持續擴充至今，現已發展為 Enterprise Search) |
| 網址 | https://www.notion.com/blog/introducing-q-and-a |
| 關聯來源 | 「RAG vs LLM Wiki」第二輪擴展(橫向對照/企業實際應用) |

## 核心概念

Notion Q&A(現擴充為 Enterprise Search)是 RAG 架構在真實企業產品裡落地的具體案例，剛好就是本篇作者自己拿來管理知識庫的同一套平台：

- 使用者對整個 workspace 提問，AI 會檢索有權限存取的頁面內容，生成有根據的答案，並附上來源連結可回頭查證。
- 案例：遠端 HR 平台 Remote 導入後，原本要花 10 分鐘才能找到的資訊，現在幾秒鐘就有答案。
- **權限感知**：Q&A 只會參考使用者「自己有權限看」的頁面，不會洩漏跨部門/跨權限的內容。
- 後續擴充的 Enterprise Search 更進一步，能連結 Slack、Google Drive、Jira 等外部工具，把整個公司散落在不同系統的知識都納入同一個問答入口。

## 跟主線的關聯

這是「RAG vs LLM Wiki」對照筆記裡提到的企業級 RAG 應用，具體落到一個大家都在用的產品上：Notion 的 Q&A／Enterprise Search 本質上就是「切塊 → 向量化 → 檢索 → 生成」這套 RAG 流程包裝成使用者看不到技術細節的問答框。這也直接呼應了公司知識管理的實際場景——把散落各處的文件、對話、專案筆記變成一個「問了就有答案」的介面，是目前企業導入 AI 知識管理最常見的第一步。

## 資料來源

- [Introducing Q&A: get instant answers to your questions from Notion AI(Notion 官方部落格)](https://www.notion.com/blog/introducing-q-and-a)
- [Enterprise Search – Notion Help Center](https://www.notion.com/help/enterprise-search)
