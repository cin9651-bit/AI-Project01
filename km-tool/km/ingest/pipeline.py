import uuid
from pathlib import Path

from km import db, storage, vectorstore
from km.ingest.chunker import chunk_text
from km.ingest.parsers import parse_file


def ingest_document(path: Path, source: str = "local_folder", source_ref: str | None = None,
                     tags: list[str] | None = None, sensitive: bool = False) -> int:
    path = Path(path)
    text = parse_file(path)
    chunks = chunk_text(text)
    if not chunks:
        return 0

    doc_id = str(uuid.uuid4())
    stored_path = storage.save_file(doc_id, path)

    db.insert_document(
        doc_id=doc_id,
        filename=path.name,
        source=source,
        source_ref=source_ref,
        tags=tags,
        sensitive=sensitive,
        path=stored_path.relative_to(stored_path.parent.parent.parent),
    )

    vectorstore.add_chunks(
        doc_id,
        chunks,
        metadata_base={
            "doc_id": doc_id,
            "source": source,
            "sensitive": sensitive,
        },
    )
    return len(chunks)
