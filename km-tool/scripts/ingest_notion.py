"""python -m scripts.ingest_notion — fetch every Notion page shared with the
integration, convert to Markdown, and ingest via the shared pipeline."""
import re
import sys
from pathlib import Path

from km.config import DATA_DIR
from km.ingest.notion_connector import fetch_all_pages, page_to_markdown
from km.ingest.pipeline import ingest_document

STAGING_DIR = DATA_DIR / "notion_staging"


def _safe_filename(title: str, page_id: str) -> str:
    safe = re.sub(r"[^\w\-一-鿿]+", "_", title).strip("_") or "untitled"
    return f"{safe}_{page_id[:8]}.md"


def main():
    STAGING_DIR.mkdir(parents=True, exist_ok=True)
    pages = fetch_all_pages()
    if not pages:
        print("Fetched 0 Notion pages. Check that you've shared pages with the "
              "integration via '...' -> Connections in Notion.")
        return

    total_chunks = 0
    ingested = 0
    for page in pages:
        title, markdown, sensitive = page_to_markdown(page)
        staging_path = STAGING_DIR / _safe_filename(title, page["id"])
        staging_path.write_text(markdown, encoding="utf-8")
        n_chunks = ingest_document(
            staging_path,
            source="notion",
            source_ref=page["id"],
            sensitive=sensitive,
        )
        if n_chunks:
            ingested += 1
            total_chunks += n_chunks

    print(f"Fetched {len(pages)} Notion pages, ingested {ingested} documents, {total_chunks} chunks")


if __name__ == "__main__":
    sys.exit(main())
