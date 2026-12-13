# A Philosophy of Software Design — John Ousterhout

| 項目 | 內容 |
|---|---|
| 作者 | John Ousterhout(史丹佛大學教授,Tcl 語言與 Raft 共識演算法作者) |
| 類型 | 書籍 |
| 關聯來源 | 「Matt Pocock 的 AI 開發 Skills(grill-me)拆解」第一輪擴展(下位概念) |

## 核心概念

軟體設計的核心是管理複雜度。模組的「成本」是它的介面(interface),「效益」是它提供的功能(functionality)。

- **深模組(Deep Module)**:介面很簡單,但背後藏了大量功能/複雜度。對外只暴露必要的東西,把複雜邏輯留在內部。
- **淺模組(Shallow Module)**:介面複雜度跟它實際提供的功能不成比例——介面幾乎跟實作一樣複雜,沒有真正「藏」住什麼,價值很低。
- 關鍵原則:**「介面簡單」比「實作簡單」更重要**。如果複雜度跟模組的功能密切相關,應該把它拉進模組內部處理,而不是丟給呼叫者。

## 跟原始影片的關聯

Gary Chen 拆解 Matt Pocock 的 AI 開發 Skills 時,提到 Matt 用「深模組 vs 淺模組」來解釋為什麼 AI 寫程式容易做出一堆房間分很細但沒有大門的爛架構,並用這套理論設計了「Improve Code-based Architecture」這個 Skill。

## 資料來源

- [Philosophy of Software Design - by John K. Ousterhout | Derek Sivers](https://sive.rs/book/PoSD)
- [The Philosophy of Software Design – with John Ousterhout(Pragmatic Engineer)](https://newsletter.pragmaticengineer.com/p/the-philosophy-of-software-design)
- [Modules Should Be Deep!(Software Engineering: A Modern Approach)](https://softengbook.org/articles/deep-modules)
