import os
from pathlib import Path

from dotenv import load_dotenv

ROOT_DIR = Path(__file__).resolve().parent.parent
load_dotenv(ROOT_DIR / ".env")

ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY")
NOTION_TOKEN = os.environ.get("NOTION_TOKEN")
MS_CLIENT_ID = os.environ.get("MS_CLIENT_ID")
MS_TENANT_ID = os.environ.get("MS_TENANT_ID")

CLAUDE_MODEL = "claude-opus-4-8"  # unused for now; kept for an easy switch back to the paid API later

OLLAMA_MODEL = os.environ.get("OLLAMA_MODEL", "llama3.1:8b")

DATA_DIR = ROOT_DIR / "data"
FILES_DIR = DATA_DIR / "files"
GENERATED_DIR = DATA_DIR / "generated"
CHROMA_DIR = DATA_DIR / "chroma"
SQLITE_PATH = DATA_DIR / "km.sqlite3"
MSAL_CACHE_PATH = DATA_DIR / "msal_cache.bin"

EMBEDDING_MODEL = "BAAI/bge-small-zh-v1.5"
