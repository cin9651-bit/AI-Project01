from pathlib import Path

from km.ingest.parsers import PARSERS
from km.ingest.pipeline import ingest_document


def ingest_folder(folder: Path, sensitive: bool = False) -> tuple[int, int]:
    folder = Path(folder)
    doc_count = 0
    chunk_count = 0
    for path in sorted(folder.iterdir()):
        if not path.is_file():
            continue
        if path.suffix.lower() not in PARSERS:
            continue
        n_chunks = ingest_document(path, source="local_folder", sensitive=sensitive)
        if n_chunks:
            doc_count += 1
            chunk_count += n_chunks
    return doc_count, chunk_count
