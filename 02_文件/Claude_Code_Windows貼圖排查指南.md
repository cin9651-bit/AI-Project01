# Claude Code 在 Windows 電腦貼圖失敗排查指南

> 用途：這台 Mac 上 Claude Code 貼圖/上傳圖片正常，是因為終端機 + 模型都支援多模態圖片輸入。
> 另一台 Windows 電腦若貼圖失敗，通常不是模型問題，而是「終端機能不能把圖片二進位資料送進去」的環境問題。
> 依下方順序排查，多數情況第一步就能解決。

---

## Step 1：先確認版本

```
claude --version
```

若版本較舊，先更新到最新版：

```
npm install -g @anthropic-ai/claude-code@latest
```

已知圖片貼上相關修復曾在版本更新中出現（例如 WSL 的 Alt+V 快捷鍵支援），版本太舊可能功能根本不存在。

---

## Step 2：判斷你在哪種環境

### 情況 A：WSL（Windows Subsystem for Linux）
- **症狀**：Ctrl+V 貼不進圖片，因為 WSL2 的剪貼簿不會傳輸圖片二進位資料。
- **解法**：改用 **Alt+V**（新版 CLI 內建），它會呼叫 `powershell.exe` 直接讀取 Windows 剪貼簿裡的圖片。
- 若 Alt+V 沒反應，檢查 `.claude/keybindings.json` 有沒有把這個快捷鍵改掉或覆蓋掉。

### 情況 B：Windows 原生終端機（cmd.exe / PowerShell / Windows Terminal）
- **症狀**：Ctrl+V 貼圖「無聲失敗」——這是已知的環境限制，不是 bug。
- **最穩定的替代方案（依方便程度排序）**：
  1. **直接拖曳圖片檔案**到 Claude Code 視窗（若圖片已存在硬碟上，最快）
  2. **先截圖存檔，再給路徑**：`Win+Shift+S` 截圖 → 存成 `.png` → 在對話裡直接貼上檔案路徑，讓 Claude 用 Read 工具讀取
  3. 確認是用 **Windows Terminal (wt.exe)**，而不是舊版 cmd.exe/PowerShell 主控台，支援度較完整
- 若急著用貼圖功能，也可以先把圖片複製到剪貼簿，改用 **Claude.ai 網頁版**貼上（非 CLI 限定情境）

---

## Step 3：仍無法解決時

- 用 `/feedback` 在 Claude Code 裡直接回報問題（附上版本號 + 環境描述）
- 或到 GitHub 回報：https://github.com/anthropics/claude-code/issues

---

## 快速結論

| 你的情境 | 建議做法 |
|---|---|
| WSL，版本夠新 | 用 **Alt+V** |
| WSL，版本舊 | 先 `npm install -g @anthropic-ai/claude-code@latest`，再用 Alt+V |
| Windows 原生 + Windows Terminal | Ctrl+V 貼上不穩定 → 改**拖曳**或**給檔案路徑** |
| Windows 原生 + 舊版 cmd.exe/PowerShell | 同上，且建議先換裝 Windows Terminal |

---

*本文件於 2026-08-03 由 Claude Code 整理，資料來源見下方，實際行為以當下 CLI 版本為準，若跟本文件不符請以 `/feedback` 或 GitHub issue 為準。*

**參考來源：**
- https://github.com/anthropics/claude-code/issues/32791
- https://github.com/anthropics/claude-code/issues/57316
- https://rajveerbachkaniwala.com/blog/2026/05/24/on-the-difficulty-of-pasting-a-picture/
- https://harishgarg.com/pasting-images-in-claude-code-complete-cross-platform-guide
- https://code.claude.com/docs/en/troubleshooting.md
