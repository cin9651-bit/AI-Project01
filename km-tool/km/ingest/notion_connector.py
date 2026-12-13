from notion_client import Client

from km.config import NOTION_TOKEN

RICH_TEXT_BLOCK_TYPES = {
    "paragraph": "",
    "heading_1": "# ",
    "heading_2": "## ",
    "heading_3": "### ",
    "bulleted_list_item": "- ",
    "numbered_list_item": "1. ",
    "quote": "> ",
    "to_do": None,  # handled specially (checkbox state)
}


def get_client() -> Client:
    if not NOTION_TOKEN:
        raise RuntimeError("NOTION_TOKEN is not set in .env — create an internal integration "
                            "at https://www.notion.so/my-integrations first")
    return Client(auth=NOTION_TOKEN)


def _rich_text_to_plain(rich_text: list[dict]) -> str:
    return "".join(t.get("plain_text", "") for t in rich_text)


def _block_to_markdown_line(block: dict) -> str | None:
    block_type = block.get("type")
    data = block.get(block_type, {})
    rich_text = data.get("rich_text", [])
    text = _rich_text_to_plain(rich_text)

    if block_type == "to_do":
        checked = data.get("checked", False)
        box = "[x]" if checked else "[ ]"
        return f"- {box} {text}"
    if block_type == "code":
        language = data.get("language", "")
        return f"```{language}\n{text}\n```"
    if block_type == "divider":
        return "---"
    if block_type in RICH_TEXT_BLOCK_TYPES:
        prefix = RICH_TEXT_BLOCK_TYPES[block_type]
        return f"{prefix}{text}" if text else None
    # Unsupported/exotic block types (child_page, image, embed, table, ...) are skipped for now.
    return None


def _fetch_block_children_markdown(client: Client, block_id: str, depth: int = 0) -> list[str]:
    lines = []
    cursor = None
    while True:
        response = client.blocks.children.list(block_id=block_id, start_cursor=cursor)
        for block in response.get("results", []):
            line = _block_to_markdown_line(block)
            if line is not None:
                lines.append(("  " * depth) + line)
            if block.get("has_children"):
                lines.extend(_fetch_block_children_markdown(client, block["id"], depth + 1))
        if response.get("has_more"):
            cursor = response.get("next_cursor")
        else:
            break
    return lines


def _get_page_title(page: dict) -> str:
    properties = page.get("properties", {})
    for prop in properties.values():
        if prop.get("type") == "title":
            return _rich_text_to_plain(prop.get("title", [])) or "(untitled)"
    return "(untitled)"


def _get_page_sensitive(page: dict) -> bool:
    properties = page.get("properties", {})
    sensitive_prop = properties.get("Sensitive")
    if sensitive_prop and sensitive_prop.get("type") == "checkbox":
        return bool(sensitive_prop.get("checkbox"))
    return False


def fetch_all_pages() -> list[dict]:
    """Enumerate every page the integration has been explicitly shared with
    (see README for the Notion "Connections" sharing step)."""
    client = get_client()
    pages = []
    cursor = None
    while True:
        response = client.search(
            filter={"property": "object", "value": "page"},
            start_cursor=cursor,
        )
        pages.extend(response.get("results", []))
        if response.get("has_more"):
            cursor = response.get("next_cursor")
        else:
            break
    return pages


def page_to_markdown(page: dict) -> tuple[str, str, bool]:
    """Returns (title, markdown_text, sensitive)."""
    client = get_client()
    title = _get_page_title(page)
    sensitive = _get_page_sensitive(page)
    lines = _fetch_block_children_markdown(client, page["id"])
    markdown = f"# {title}\n\n" + "\n".join(lines)
    return title, markdown, sensitive
