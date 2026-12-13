import chromadb

from km.config import CHROMA_DIR
from km.embeddings import embed

_client = None
_collection = None

COLLECTION_NAME = "km_documents"


def get_collection():
    global _client, _collection
    if _collection is None:
        CHROMA_DIR.mkdir(parents=True, exist_ok=True)
        _client = chromadb.PersistentClient(path=str(CHROMA_DIR))
        _collection = _client.get_or_create_collection(
            COLLECTION_NAME, metadata={"hnsw:space": "cosine"}
        )
    return _collection


def add_chunks(doc_id: str, chunks: list[str], metadata_base: dict):
    collection = get_collection()
    ids = [f"{doc_id}::{i}" for i in range(len(chunks))]
    metadatas = []
    for i, chunk in enumerate(chunks):
        meta = dict(metadata_base)
        meta["text"] = chunk
        metadatas.append(meta)
    embeddings = embed(chunks)
    collection.add(ids=ids, embeddings=embeddings, metadatas=metadatas, documents=chunks)


def query(question: str, k: int = 6, where: dict | None = None):
    collection = get_collection()
    query_embedding = embed([question])[0]
    return collection.query(
        query_embeddings=[query_embedding],
        n_results=k,
        where=where,
        include=["metadatas", "distances"],
    )


def update_sensitive_for_doc(doc_id: str, sensitive: bool):
    collection = get_collection()
    existing = collection.get(where={"doc_id": doc_id})
    ids = existing["ids"]
    if not ids:
        return
    metadatas = existing["metadatas"]
    for meta in metadatas:
        meta["sensitive"] = sensitive
    collection.update(ids=ids, metadatas=metadatas)
