# Refactoring: Improving the Design of Existing Code — Martin Fowler

| 項目 | 內容 |
|---|---|
| 作者 | Martin Fowler |
| 類型 | 書籍(軟體工程經典,1999 初版,2018 第二版) |
| 關聯來源 | 「Matt Pocock 的 AI 開發 Skills(grill-me)拆解」第一輪擴展(下位概念) |

## 核心概念

在不改變外部行為的前提下,一步步調整程式碼內部結構,讓它更好懂、更好維護。書中最有名的貢獻是建立了一套「壞味道(Code Smells)」的分類詞彙,把模糊的「這段程式碼怪怪的」感覺,轉成可以具體指認、討論的專有名詞。

## 影片提到的三個壞味道

- **Shotgun Surgery(散彈槍手術)**:改一個小地方,卻要同時打開十幾個檔案跟著改——邏輯散落各處的徵兆。
- **Feature Envy(依戀情節)**:一段邏輯明明該放在 A 檔案,卻一直跑去 B 檔案拿資料算——代表邏輯放錯地方了。
- **Data Clumps(資料泥團)**:一組資料(如姓名、電話、地址)總是綁在一起出現,卻沒有被包成一個獨立物件,而是散落各處傳遞。

## 跟原始影片的關聯

Matt Pocock 的「Code Review」Skill 直接把 Refactoring 書裡的壞味道分類寫進檢查清單,當作 AI 審查程式碼的具體標準——這正是影片裡強調的「指引詞」技巧:用一個訓練資料裡已經很成熟的專業術語,取代一大段空泛解釋。

## 資料來源

- Martin Fowler, *Refactoring: Improving the Design of Existing Code*(2nd ed., 2018)
- [refactoring.com — Martin Fowler 官方網站](https://refactoring.com/)
