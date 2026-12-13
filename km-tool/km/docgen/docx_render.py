from pathlib import Path

import docx


def render_docx(outline: dict, output_path: Path) -> Path:
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    document = docx.Document()
    document.add_heading(outline.get("title", ""), level=0)

    for section in outline.get("sections", []):
        document.add_heading(section.get("heading", ""), level=1)
        for paragraph in section.get("paragraphs", []):
            document.add_paragraph(paragraph)

    document.save(str(output_path))
    return output_path
