"""python -m scripts.ingest_outlook — fetch Inbox messages + attachments via
Microsoft Graph (MSAL device-code flow) and ingest via the shared pipeline.

Expected to fail on locked-down company tenants (AADSTS65001/AADSTS90094) —
see README's zero-setup fallback: manually export .eml/.msg files into a
folder and run `python -m km.cli ingest <folder>` instead."""
import re
import sys

from km.config import DATA_DIR
from km.ingest.outlook_connector import (
    download_attachments,
    fetch_inbox_messages,
    get_access_token,
    message_to_text,
)
from km.ingest.pipeline import ingest_document

STAGING_DIR = DATA_DIR / "outlook_staging"


def _safe_filename(subject: str, message_id: str) -> str:
    safe = re.sub(r"[^\w\-一-鿿]+", "_", subject or "no_subject").strip("_") or "message"
    return f"{safe}_{message_id[-8:]}.txt"


def main():
    try:
        access_token = get_access_token()
    except RuntimeError as e:
        print(f"Outlook connector failed: {e}")
        return

    STAGING_DIR.mkdir(parents=True, exist_ok=True)
    messages = fetch_inbox_messages(access_token)

    total_chunks = 0
    ingested = 0
    for message in messages:
        text = message_to_text(message)
        staging_path = STAGING_DIR / _safe_filename(message.get("subject", ""), message["id"])
        staging_path.write_text(text, encoding="utf-8")
        n_chunks = ingest_document(staging_path, source="outlook", source_ref=message["id"], sensitive=False)
        if n_chunks:
            ingested += 1
            total_chunks += n_chunks

        if message.get("hasAttachments"):
            attachment_dir = STAGING_DIR / message["id"]
            for att_path in download_attachments(access_token, message["id"], attachment_dir):
                if att_path.suffix.lower() not in {".txt", ".md", ".pdf", ".docx", ".eml", ".msg"}:
                    continue
                n = ingest_document(att_path, source="outlook", source_ref=message["id"], sensitive=False)
                if n:
                    ingested += 1
                    total_chunks += n

    print(f"Fetched {len(messages)} messages from Inbox, ingested {ingested} documents, {total_chunks} chunks")


if __name__ == "__main__":
    sys.exit(main())
