# Vector Databases Explained Simply — 向量資料庫與 Embeddings

| 項目 | 內容 |
|---|---|
| 頻道 | CodeCraft Academy |
| 觀看次數 | 564 次 |
| 時長 | 06:46 |
| 網址 | https://www.youtube.com/watch?v=NTNK8RTsPHo |
| 關聯來源 | 「RAG vs LLM Wiki」第二輪擴展(下位概念/技術基礎) |

## 核心概念

向量資料庫(Vector Database)與 Embedding(嵌入)是 RAG 架構能運作的技術地基：

- **Embedding**：把文字(一段話、一份文件片段)透過模型轉換成一串高維度數字(向量)，這串數字代表這段文字的「語意位置」——意思相近的文字，向量在空間裡的位置也相近。
- **向量資料庫**：專門儲存、索引這些向量，並且能快速做「相似度搜尋」(找出跟查詢向量最接近的其他向量)的資料庫，例如 Pinecone、Weaviate、Milvus。
- **語意搜尋(Semantic Search)**：跟關鍵字搜尋不同，語意搜尋比對的是「意思」而不是「字面」——就算使用者的提問完全沒有出現文件裡的原字，只要語意相近，還是能被檢索到。
- 這正是 RAG 流程裡「檢索(Retrieval)」那一步的底層機制：文件先被切塊、轉成向量存進向量資料庫，使用者提問時也轉成向量，兩邊做相似度比對，撈出最相關的段落交給 LLM 生成答案。

## 跟主線的關聯

上一輪筆記(RAG 檢索增強生成 vs LLM Wiki)提到 RAG 需要「向量資料庫、embedding pipeline」這些基礎設施，而 LLM Wiki 不需要——這篇筆記把這句話拆開來看：向量資料庫跟 embedding 到底具體在做什麼、為什麼它們能讓 AI 在數千份文件裡準確找到相關段落。理解這一層,才能真正判斷「公司規模的知識庫該選 RAG 還是 LLM Wiki 這類輕量方案」這個問題背後的技術權衡是什麼。

## 資料來源

- [Vector Databases Explained Simply(CodeCraft Academy)](https://www.youtube.com/watch?v=NTNK8RTsPHo)
- [What is a Vector Database & How Does it Work?(Pinecone)](https://www.pinecone.io/learn/vector-database/)
