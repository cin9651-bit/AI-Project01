# Superpowers — Claude Code Skill 框架

| 項目 | 內容 |
|---|---|
| 作者/維護者 | Jesse Vincent(obra) |
| 類型 | 開源工具/框架 |
| GitHub | obra/superpowers |
| 關聯來源 | 「Matt Pocock 的 AI 開發 Skills(grill-me)拆解」第一輪擴展(橫向比較對象) |

## 概覽

Claude Code 的多平台 agentic skills 框架,把一整套「工程文化」包裝成一堆 markdown 檔案。2025 年 10 月推出,7 個月內累積超過 17.4 萬顆 GitHub 星,2026 年初上架 Anthropic 官方 marketplace。

## 運作方式

裝了 14 個結構化的 Skill(skills/ 資料夾裡的 SKILL.md 檔案),搭配一個 session hook 強制 agent 開工前先讀過。典型任務會依序走過:腦力激盪 → git worktree → 寫計畫 → subagent 驅動實作(內建 TDD)→ 全新 agent 做 code review → 收尾關分支。每個階段各自有一個 Skill,前一階段沒完成不會進到下一階段——**流程本身就是這些 Skill 的執行順序**。

## 跟 Matt Pocock 方案的差異(原始影片的比較觀點)

| | Superpowers | Matt Pocock 的 Skills |
|---|---|---|
| 哲學 | 寫死流程,重度防呆 | 極簡模組化,自由拼裝 |
| 適合情境 | 模型還不夠聰明、容易偏題時 | 現在的高階模型,理解力夠強時 |
| 缺點 | 一步走歪,錯誤會傳染到整條線 | 需要使用者自己知道該呼叫哪個 Skill |
| 接手性 | 產出文件是為下一步量身打造,別人難接手 | 只要有規格,任何來源都能直接丟給 ToTickets |

## 資料來源

- [Superpowers: The Claude Code Skills Framework Shipped as Markdown(Marc Nuri)](https://blog.marcnuri.com/superpowers-claude-code-skills-framework)
- [GitHub - obra/superpowers](https://github.com/obra/superpowers)
- [The Superpowers Plugin for Claude Code(Builder.io)](https://www.builder.io/blog/claude-code-superpowers-plugin)
