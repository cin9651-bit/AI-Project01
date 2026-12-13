# Test-Driven Development: By Example — Kent Beck

| 項目 | 內容 |
|---|---|
| 作者 | Kent Beck |
| 類型 | 書籍(2002,Addison-Wesley),極限編程(Extreme Programming)方法論的一部分 |
| 關聯來源 | 「Superpowers—Claude Code Skill 框架」第二輪擴展(下位概念,兩個來源都提到 TDD) |

## 核心概念:紅燈-綠燈-重構(Red-Green-Refactor)

1. **Red(紅燈)**:先寫一個會失敗的測試(甚至可能編譯不過)。
2. **Green(綠燈)**:用最快的方式讓測試通過,不擇手段也沒關係。
3. **Refactor(重構)**:把剛剛為了通過測試留下的重複/髒東西清乾淨。

Kent Beck 自述 TDD 不是他發明的,是他在一本古老的程式設計書裡讀到「先手動打好預期輸出、再寫程式讓實際輸出對上」的做法,寫完第一個 xUnit 框架後重新試出來的「再發現」。

## 跟這條知識線的關聯

- 原始影片(Matt Pocock 的 Implement Skill)跟 Superpowers 框架都把 TDD 當作核心引擎,理由相同:**AI 很會作弊**,如果先寫程式再補測試,AI 容易端出一個保證通過、但邏輯是錯的假測試。TDD 強制「測試先於程式碼」,讓紅燈是真的紅燈。
- 對照組(Round 2 的 Clean Code 條目):Ousterhout 對 TDD 抱持保留態度,認為它容易讓人見樹不見林。這條知識線同時保留了「TDD 的原始定義」跟「業界對它的正反意見」。

## 資料來源

- Kent Beck, *Test-Driven Development: By Example*(Addison-Wesley, 2002)
- [Test-driven development - Wikipedia(Red-Green-Refactor)](https://en.wikipedia.org/wiki/Red-green-refactor)
- [bliki: Test Driven Development(Martin Fowler)](https://martinfowler.com/bliki/TestDrivenDevelopment.html)
