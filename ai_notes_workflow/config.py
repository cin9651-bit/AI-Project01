"""AI筆記工作流共用設定：Notion 資料來源 ID、範本頁 ID、關聯頁 ID。

這些 ID 來自使用者現有的 Notion 知識庫結構（見 CLAUDE 記憶
project_ai_notes_workflow / project_rich01_tech_article_workflow）。
如果之後知識庫改版（換範本、換 data source），只需要改這個檔案。
"""
import os
from pathlib import Path

_ROOT = Path(__file__).resolve().parent


def _load_dotenv():
    """簡易 .env 載入器，不引入額外套件依賴。已存在的環境變數不會被覆蓋。"""
    env_path = _ROOT / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)


_load_dotenv()

NOTION_VERSION = "2026-03-11"
NOTION_TOKEN = os.environ.get("NOTION_TOKEN", "")

# 「每日待辦」data source（AI筆記頁面來源）
DAILY_TODO_DATA_SOURCE_ID = "33a5d679-de22-805e-9502-000be79d91ab"

# 知識庫「內容」data source（新文章要建到這裡）
CONTENT_DATA_SOURCE_ID = "34d5d679-de22-81df-9710-000b913a2971"

# 科技業文章預設範本頁（含投資開門/近期文章/文章分類 synced block）
ARTICLE_TEMPLATE_ID = "34d5d679de22818ba299f0dec555321c"

# 固定關聯的工作項目「神雲科技PM」
MCT_PM_PAGE_ID = "3645d679de22806c96eac83a93a11c8f"

# 範本內固定沿用的日期（15篇既有文章都是這個日期，不要改成當天日期）
FIXED_MENTION_DATE = "2026-04-25"

# 黃色標注詞若整段等於這些字樣，視為「AI筆記」標籤本身而非要處理的詞
AI_NOTE_LABELS = {"ai筆記", "(ai筆記)", "（ai筆記）"}

# Claude API 寫作用模型
CLAUDE_MODEL = os.environ.get("CLAUDE_ARTICLE_MODEL", "claude-opus-4-8")

# 本機 Ollama 設定
OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434")
OLLAMA_MODEL = os.environ.get("OLLAMA_MODEL", "qwen2.5:7b")
