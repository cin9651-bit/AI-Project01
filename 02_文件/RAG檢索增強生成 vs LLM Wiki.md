# RAG(Retrieval-Augmented Generation)——企業級知識管理的主流架構

| 項目 | 內容 |
|---|---|
| 參考影片 | Is RAG Still Needed? Choosing the Best Approach for LLMs |
| 頻道 | IBM Technology |
| 類型 | 影片(技術概念說明) |
| 關聯來源 | 「LLM Wiki 個人知識庫」第一輪擴展(橫向對照) |

## 核心概念

RAG(檢索增強生成)是目前企業導入 AI 知識管理最主流的技術架構，運作方式：

1. **切塊(Chunking)**：把文件切成小段落。
2. **嵌入(Embedding)**：把每個段落轉成向量，存進向量資料庫。
3. **檢索(Retrieval)**：使用者提問時，先用語意相似度從向量資料庫撈出最相關的段落。
4. **生成(Generation)**：把撈出的段落當作上下文，交給 LLM 生成有根據、可附引用來源的答案。

RAG 的強項是能處理**大量、即時更新、未經人工整理**的文件庫(數千份文件、持續變動的內容)，每次提問都即時重新檢索，不需要事先整理。

## 跟 LLM Wiki 的對照(橫向比較)

種子影片(LLM Wiki Explained)裡明確拿 RAG 當對照組：

| | RAG | LLM Wiki |
|---|---|---|
| 處理時機 | 每次提問都即時檢索、重新組裝答案 | 知識**只處理一次**，事先編譯成結構化 wiki |
| 累積性 | 不累積，每次從頭來 | 持續累積、互相連結，越用越豐富 |
| 適用規模 | 上千份文件、大型/即時語料庫 | 個人規模，約 100~200 份來源以內 |
| 基礎設施 | 需要向量資料庫、embedding pipeline | 只需要 Markdown 檔案 |
| 透明度 | 檢索過程是黑盒，答案可附來源但過程不易檢視 | 完全透明，可直接打開 wiki 頁面閱讀、編輯 |

兩者不是取代關係，而是**規模與場景的取捨**：企業級、跨部門、持續變動的知識庫，RAG 搭配完整基礎設施仍是較穩健的選擇；個人或小團隊規模的知識整理，LLM Wiki 這種「一次編譯、持續維護」的模式更輕量、更透明。

## 資料來源

- [Is RAG Still Needed? Choosing the Best Approach for LLMs(IBM Technology)](https://www.youtube.com/watch?v=UabBYexBD4k)
- [Karpathy 原始 LLM Wiki gist](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)
