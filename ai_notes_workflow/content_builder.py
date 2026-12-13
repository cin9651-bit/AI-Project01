"""把 writer 產生的文章資料（dict）轉成 Notion block JSON。

writer 輸出格式（見 writers/base.py）：
{
  "one_liner": "（Solid State Drive，固態硬碟）",
  "sections": [
      {"title": "一、定義", "paragraphs": ["說明文字，可用 **粗體**", "- 條列項目"]},
      ...
  ],
  "sources": [{"title": "...", "url": "https://..."}]
}
"""
import re

_CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十",
              "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十"]


def cn_number(n: int) -> str:
    if 0 <= n < len(_CN_DIGITS):
        return _CN_DIGITS[n]
    return str(n)


_BOLD_RE = re.compile(r"\*\*(.+?)\*\*")


def parse_inline(text: str) -> list:
    """把 **粗體** 標記轉成 Notion rich_text 陣列，其餘為一般文字。"""
    rich_text = []
    pos = 0
    for m in _BOLD_RE.finditer(text):
        if m.start() > pos:
            rich_text.append(_text_run(text[pos:m.start()]))
        rich_text.append(_text_run(m.group(1), bold=True))
        pos = m.end()
    if pos < len(text):
        rich_text.append(_text_run(text[pos:]))
    if not rich_text:
        rich_text.append(_text_run(""))
    return rich_text


def _text_run(content: str, bold: bool = False, link: str = None) -> dict:
    text_obj = {"content": content}
    if link:
        text_obj["link"] = {"url": link}
    run = {"type": "text", "text": text_obj}
    if bold:
        run["annotations"] = {"bold": True}
    return run


def paragraph_block(text: str) -> dict:
    return {"object": "block", "type": "paragraph",
            "paragraph": {"rich_text": parse_inline(text)}}


def bulleted_block(text: str) -> dict:
    return {"object": "block", "type": "bulleted_list_item",
            "bulleted_list_item": {"rich_text": parse_inline(text)}}


def heading4_block(text: str, color: str = "blue_background") -> dict:
    return {"object": "block", "type": "heading_4",
            "heading_4": {"rich_text": parse_inline(text), "color": color}}


def build_section_blocks(article: dict) -> list:
    """只產生章節內容（標題/段落/條列），不含日期跟一句話說明——
    範本裡日期是固定的、「一句話說明」的 Abstract 佔位段落是另外用
    notion_helpers.update_block_rich_text 直接改值，不走這裡。"""
    blocks = []
    for i, section in enumerate(article.get("sections", []), start=1):
        title = section.get("title") or f"{cn_number(i)}、"
        blocks.append(heading4_block(title))
        for para in section.get("paragraphs", []):
            para = para.strip()
            if not para:
                continue
            if para.startswith("- "):
                blocks.append(bulleted_block(para[2:].strip()))
            else:
                blocks.append(paragraph_block(para))
    return blocks


def divider_block() -> dict:
    return {"object": "block", "type": "divider", "divider": {}}


def sources_toggle_block() -> dict:
    return {"object": "block", "type": "toggle",
            "toggle": {"rich_text": parse_inline("資料來源")}}


def build_footer_blocks() -> list:
    """章節內容後面固定接的結構：分隔線、延伸閱讀標題、分隔線、空白的資料來源 toggle。
    因為 Notion API 在 column 底下沒辦法插在中間（見 notion_helpers.replace_article_content
    的說明），這段連同章節內容一起整段重建，所以這裡要把它產生出來，不能只留給範本本身。"""
    return [
        divider_block(),
        paragraph_block("延伸閱讀"),
        divider_block(),
        sources_toggle_block(),
    ]


def build_source_blocks(sources: list) -> list:
    blocks = []
    for src in sources:
        title = src.get("title") or src.get("url", "")
        url = src.get("url", "")
        if not url:
            continue
        rich_text = [_text_run(title, link=url)]
        blocks.append({"object": "block", "type": "paragraph",
                        "paragraph": {"rich_text": rich_text}})
    return blocks
