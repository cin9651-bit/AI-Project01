import json

from km.llm import complete
from km.rag import retrieve_context

SYSTEM_PROMPT = (
    "You are a document outline generator. Produce a structured outline "
    "based only on the provided context — never invent facts that are not "
    "present in it. If the provided content does not actually relate to the "
    "requested topic, return an outline with an empty sections/slides array "
    "instead of fabricating content from unrelated context. Output only "
    "JSON, no other text or explanation."
)

DOCX_EXAMPLE_SHAPE = (
    '{"title": "文件標題", "sections": [{"heading": "段落標題", "paragraphs": ["段落內容"]}]}'
)
PPTX_EXAMPLE_SHAPE = (
    '{"title": "簡報標題", "slides": [{"title": "投影片標題", "bullets": ["重點一", "重點二"]}]}'
)


def generate_outline(topic: str, doc_type: str) -> dict | None:
    """Returns None if the topic is only covered by sensitive-flagged content
    (retrieve_context() already excludes it — same choke point as chat Q&A)."""
    context_text, chunks = retrieve_context(topic)
    if not chunks:
        return None

    example_shape = PPTX_EXAMPLE_SHAPE if doc_type == "pptx" else DOCX_EXAMPLE_SHAPE
    prompt = (
        f"內容:\n{context_text}\n\n"
        f"主題: {topic}\n\n"
        f"請輸出 JSON，格式為:\n{example_shape}"
    )
    raw = complete(SYSTEM_PROMPT, prompt, json_mode=True)
    return json.loads(raw)
