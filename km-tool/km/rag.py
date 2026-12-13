from km import llm, vectorstore

SYSTEM_PROMPT = (
    "You are a knowledge-base assistant. Answer the question using only the "
    "provided context. If the context does not contain the answer, say so "
    "explicitly instead of guessing."
)

# Cosine distance cutoff (0 = identical, 2 = opposite). Chunks farther than
# this from the query are treated as "no real match" rather than forced into
# context just because they were the top-k nearest of an otherwise-empty set.
RELEVANCE_DISTANCE_THRESHOLD = 0.5


def retrieve_context(question: str, k: int = 6) -> tuple[str, list[dict]]:
    """The sole choke point every Claude-API-calling code path must use.

    Layer 1: structural exclusion via the Chroma `where` filter.
    Layer 2: defensive assertion in case a caller elsewhere forgets the filter.
    """
    results = vectorstore.query(question, k=k, where={"sensitive": False})
    metadatas = results.get("metadatas", [[]])[0]
    distances = results.get("distances", [[]])[0]
    relevant = [m for m, d in zip(metadatas, distances) if d <= RELEVANCE_DISTANCE_THRESHOLD]
    for meta in relevant:
        assert not meta.get("sensitive"), "sensitive chunk leaked past the where-filter"
    context_text = "\n\n".join(meta["text"] for meta in relevant)
    return context_text, relevant


def retrieve_sensitive_matches(question: str, k: int = 6) -> list[dict]:
    """Separate query path used only for raw display — never fed to Claude."""
    results = vectorstore.query(question, k=k, where={"sensitive": True})
    metadatas = results.get("metadatas", [[]])[0]
    distances = results.get("distances", [[]])[0]
    return [m for m, d in zip(metadatas, distances) if d <= RELEVANCE_DISTANCE_THRESHOLD]


def answer_question(question: str) -> dict:
    context_text, chunks = retrieve_context(question)
    if not chunks:
        sensitive_hits = retrieve_sensitive_matches(question)
        if sensitive_hits:
            return {
                "answer": None,
                "sources": [],
                "sensitive_matches": sensitive_hits,
                "note": "Only sensitive-flagged content matched this question — excluded from AI answer.",
            }
        return {"answer": "找不到相關資料。", "sources": [], "sensitive_matches": []}

    prompt = f"Context:\n{context_text}\n\nQuestion: {question}"
    answer = llm.complete(SYSTEM_PROMPT, prompt)
    return {"answer": answer, "sources": chunks, "sensitive_matches": []}
