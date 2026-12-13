# Clean Code(Robert C. Martin)—與深模組理論的公開辯論

| 項目 | 內容 |
|---|---|
| 作者 | Robert C. Martin(Uncle Bob) |
| 類型 | 書籍 + 公開辯論 |
| 關聯來源 | 「A Philosophy of Software Design(Ousterhout)」第二輪擴展(橫向對照) |

## 概覽

《Clean Code》是另一本軟體工程經典,主張短函式、大量拆分、頻繁抽象化。Ousterhout 出版《A Philosophy of Software Design》後,兩人史無前例地公開對談,逐條比對兩本書的分歧,並整理成 GitHub repo `johnousterhout/aposd-vs-clean-code`。

## 主要分歧點

- **函式長度**:Martin 主張函式要短;Ousterhout 認為過度拆分會增加「認知負荷」——你得跳來跳去才能拼出完整邏輯,反而更難懂。
- **TDD**:Martin 力挺 TDD 是好設計的必要手段;Ousterhout 態度保留,認為 TDD 容易讓人只顧著讓測試通過,忽略整體架構設計(這點跟原始影片提到「Matt Pocock 用 TDD 綁死 AI 的手腳」形成有趣對比——Matt 是刻意「利用」TDD 這個弱點來防止 AI 作弊,而不是把它當作萬靈丹)。
- **註解**:兩人對何時該寫註解、規則该多硬性,看法也不同。
- 一個常見的觀察:Ousterhout 的批評有時把 Martin 的「經驗法則」當成「鐵律」來反駁,雙方其實有一定的立場錯位。

## 跟這條知識線的關聯

這是「深模組」概念的自然橫向延伸——理解 Ousterhout 的主張,同時也該知道業界另一派怎麼想,以及兩人本人是怎麼公開對話厘清分歧的,而不是只聽一家之言。

## 資料來源

- [GitHub - johnousterhout/aposd-vs-clean-code(雙方對談原始記錄)](https://github.com/johnousterhout/aposd-vs-clean-code)
- [APoSD vs Clean Code, a debate](https://tryingthings.wordpress.com/2025/02/25/aposd-vs-clean-code-a-debate/)
- [Clean code vs A Philosophy of Software Design(Mozaic Works)](https://mozaicworks.com/blog/clean-code-vs-a-philosophy-of-software-design)
