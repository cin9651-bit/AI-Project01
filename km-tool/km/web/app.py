import re
import tempfile
import uuid
from pathlib import Path

from fastapi import Depends, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.staticfiles import StaticFiles

from km import db, vectorstore
from km.config import GENERATED_DIR
from km.docgen.docx_render import render_docx
from km.docgen.outline import generate_outline
from km.docgen.pptx_render import render_pptx
from km.ingest.pipeline import ingest_document
from km.rag import answer_question

app = FastAPI(title="KM Tool")

STATIC_DIR = Path(__file__).parent / "static"


def get_current_user():
    """No-op stub — every route depends on this so real auth can be added
    later without restructuring the routes."""
    return "local-user"


@app.post("/api/chat")
def chat(payload: dict, user: str = Depends(get_current_user)):
    question = payload.get("question", "")
    if not question:
        raise HTTPException(400, "question is required")
    return answer_question(question)


@app.get("/api/documents")
def list_documents(user: str = Depends(get_current_user)):
    return db.list_documents()


@app.post("/api/documents/{doc_id}/sensitive")
def set_sensitive(doc_id: str, payload: dict, user: str = Depends(get_current_user)):
    sensitive = bool(payload.get("sensitive", False))
    db.set_sensitive(doc_id, sensitive)
    vectorstore.update_sensitive_for_doc(doc_id, sensitive)
    return {"doc_id": doc_id, "sensitive": sensitive}


@app.post("/api/ingest")
async def ingest_file(
    file: UploadFile = File(...),
    sensitive: bool = Form(False),
    user: str = Depends(get_current_user),
):
    content = await file.read()
    # Use a per-upload temp directory (not NamedTemporaryFile) so the staged
    # path keeps the original filename — ingest_document() derives the
    # stored/displayed filename from path.name.
    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_path = Path(tmp_dir) / file.filename
        tmp_path.write_bytes(content)
        n_chunks = ingest_document(tmp_path, source="upload", sensitive=sensitive)
    return {"filename": file.filename, "chunks": n_chunks}


@app.post("/api/generate")
def generate(payload: dict, user: str = Depends(get_current_user)):
    topic = payload.get("topic", "")
    doc_type = payload.get("doc_type", "docx")
    if not topic:
        raise HTTPException(400, "topic is required")
    if doc_type not in ("docx", "pptx"):
        raise HTTPException(400, "doc_type must be 'docx' or 'pptx'")

    outline = generate_outline(topic, doc_type)
    if outline is None:
        return {"file": None, "note": "Only sensitive-flagged content matched this topic — excluded from generation."}

    safe_name = re.sub(r"[^\w\-一-鿿]+", "_", topic).strip("_")[:60] or "document"
    output_path = GENERATED_DIR / f"{safe_name}_{uuid.uuid4().hex[:8]}.{doc_type}"
    if doc_type == "pptx":
        render_pptx(outline, output_path)
    else:
        render_docx(outline, output_path)

    return {"file": str(output_path.relative_to(GENERATED_DIR.parent.parent))}


# Registered last so /api/* routes above always take priority over the
# catch-all static file mount.
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
