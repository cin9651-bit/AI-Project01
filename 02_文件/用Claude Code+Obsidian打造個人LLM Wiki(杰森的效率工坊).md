# 矽谷頂尖 AI 大佬如何搭建個人AI知識庫？從0開始用Claude Code + Obsidian搭建Karpathy的LLM Wiki知識庫

| 項目 | 內容 |
|---|---|
| 頻道 | 杰森的效率工坊(@JasonEfficiencyLab) |
| 發布日期 | 約 2026-04(3 個月前) |
| 觀看次數 | 3 萬次 |
| 網址 | https://www.youtube.com/watch?v=CTyx5XF2KVA |
| 關聯來源 | 「LLM Wiki 個人知識庫」第一輪擴展(下位概念/實作教學) |

## 核心概念

這部影片是 Karpathy「LLM Wiki」概念的**手把手實作教學**，把種子影片(LLM Wiki Explained)裡講的抽象架構，具體落地成一套可以直接跟著做的工具組合：

- **工具組合**：Claude Code(AI 智能體，負責讀寫維護)＋ Obsidian(本機 Markdown 筆記軟體，當作知識庫載體)。
- **三層架構**：`raw`(原始素材，唯讀)／`wiki`(AI 生成維護的知識頁面)／`schema`(CLAUDE.md，定義規則與結構)——跟種子影片描述的架構一致，但這裡示範怎麼在 Obsidian vault 裡實際建出這三層目錄。
- **三個核心操作**：
  - **Ingest(摄取)**：用 Obsidian Web Clipper 收集資料丟進 raw 資料夾，AI 自動讀取、寫成 wiki 筆記、建立交叉連結。
  - **Query(查詢)**：直接向 AI 提問，答案從已經整理好的 wiki 沉澱出新知識，而不是每次重新翻找原始資料。
  - **Lint(巡檢)**：定期請 AI 檢查孤立筆記(沒有連結到任何東西)跟死鏈，維持整個知識庫的健康度。
- 影片也提醒兩個實務地雷：**Token 消耗**(每次 AI 讀寫 wiki 都要吃 token，架構設計不好會很燒錢)與**幻覺問題**(AI 整理知識庫時可能自己編造連結或摘要，需要人工複核)。

## 跟主線的關聯

種子影片(LLM Wiki Explained)介紹的是「是什麼」與「為什麼」，這部影片補上「怎麼做」——用具體的 Obsidian + Claude Code 組合，把抽象的 raw/wiki/schema 架構變成任何人下午就能動手蓋出來的實體知識庫，是最直接的「下位概念(實作層)」延伸。

## 資料來源

- [矽谷頂尖 AI 大佬如何搭建個人AI知識庫？(YouTube)](https://www.youtube.com/watch?v=CTyx5XF2KVA)
- [用 Claude Code 和 Obsidian 搭建Karpathy的LLM Wiki(杰森的效率工坊部落格)](https://jasonai.me/blog/claude-code-obsidian--karpathyllm-wiki/)
