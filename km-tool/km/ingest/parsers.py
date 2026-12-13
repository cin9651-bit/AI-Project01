import email
from email import policy
from pathlib import Path


def parse_txt(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="ignore")


def parse_pdf(path: Path) -> str:
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    return "\n".join(page.extract_text() or "" for page in reader.pages)


def parse_docx(path: Path) -> str:
    import docx

    doc = docx.Document(str(path))
    return "\n".join(p.text for p in doc.paragraphs)


def parse_eml(path: Path) -> str:
    with open(path, "rb") as f:
        msg = email.message_from_binary_file(f, policy=policy.default)
    subject = msg.get("subject", "")
    body = msg.get_body(preferencelist=("plain", "html"))
    text = body.get_content() if body else ""
    return f"Subject: {subject}\n\n{text}"


def parse_msg(path: Path) -> str:
    import extract_msg

    msg = extract_msg.Message(str(path))
    subject = msg.subject or ""
    body = msg.body or ""
    return f"Subject: {subject}\n\n{body}"


PARSERS = {
    ".txt": parse_txt,
    ".md": parse_txt,
    ".pdf": parse_pdf,
    ".docx": parse_docx,
    ".eml": parse_eml,
    ".msg": parse_msg,
}


def parse_file(path: Path) -> str:
    suffix = path.suffix.lower()
    parser = PARSERS.get(suffix)
    if parser is None:
        raise ValueError(f"Unsupported file type: {suffix}")
    return parser(path)
