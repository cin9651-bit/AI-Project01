"""文章寫作器的共用介面與輸出格式（JSON Schema）。

輸出格式：
{
  "one_liner": "（Solid State Drive，固態硬碟）",
  "sections": [
      {"title": "一、定義", "paragraphs": ["說明文字，可用 **粗體**", "- 條列項目"]},
      ...
  ],
  "sources": [{"title": "...", "url": "https://..."}]
}
"""
from abc import ABC, abstractmethod

OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "one_liner": {
            "type": "string",
            "description": "粗體一句話定義，通常是「英文全稱，中文翻譯」",
        },
        "sections": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {
                        "type": "string",
                        "description": "章節標題，需以中文數字開頭，例如「一、定義」",
                    },
                    "paragraphs": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "段落或條列文字，條列請以「- 」開頭，重點可用 **粗體**",
                    },
                },
                "required": ["title", "paragraphs"],
                "additionalProperties": False,
            },
        },
        "sources": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "url": {"type": "string"},
                },
                "required": ["title", "url"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["one_liner", "sections", "sources"],
    "additionalProperties": False,
}

SYSTEM_PROMPT_TEMPLATE = (
    "你是「勝利先生」科技業知識庫的專欄作者，要幫某個專有名詞寫一篇完整條目。\n"
    "使用者是硬體/半導體製造業的工程師，這些詞通常是他工作中遇到的業界術語、"
    "縮寫或代號，**不是**網路上最常見或 AI/軟體圈常見的意思——同一個縮寫在不同"
    "領域意思可能完全不同（例如 CFG 對他來說是 Configuration/測試設定檔，"
    "不是 AI 領域的 Classifier-Free Guidance）。\n"
    "判斷詞義請照這個優先順序：\n"
    "1. 【最優先】如果附上「既有備註」，那是使用者自己或先前對話已經確認過的"
    "正確解讀，文章內容必須以這個為準，不能被你自己的通用知識蓋過去或帶偏方向。\n"
    "2. 如果附上「workspace 其他頁面參考」，拿來補充細節或交叉確認；"
    "如果跟既有備註衝突，以既有備註優先。\n"
    "3. 只有在既有備註/workspace參考都不夠清楚、或還有其他你需要查證的細節時，"
    "才用網路查證或你自己的知識補充，而且要確保補充的內容跟前面的既有脈絡是"
    "同一個意思，不要因為網路上更常見的解釋就換掉正確答案。\n"
    "寫作規則：\n"
    "1. one_liner：一句話定義，格式通常是「英文全稱，中文翻譯」，例如"
    "「Solid State Drive，固態硬碟」；如果是廠內慣用縮寫、沒有標準英文全稱，"
    "就直接寫清楚的中文說明。\n"
    "2. sections：依主題拆成 3~8 個章節，第一節必須是「一、定義」，"
    "章節標題以中文數字開頭（一、二、三...）。每節 paragraphs 可以是短段落或條列，"
    "條列項目請以「- 」開頭；重點可用 **粗體** 標示。\n"
    "3. sources：**一定要盡力找出至少一個真實存在的外部連結**（原廠官方文件、"
    "技術規格書、專業技術媒體/部落格、廠商資料等），優先英文原文；"
    "即使詞義主要是從既有備註/workspace 參考判斷出來的，也要另外針對這個詞"
    "本身（例如它的技術原理、標準定義）去查證找來源，不能因為「答案已經知道了」"
    "就不找來源。**絕對不能用 Wikipedia**，即使英文、即使內容正確也不行。"
    "禁止寫「內部筆記」這種空泛說法，也不能編造網址。只有在真的窮盡查證手段"
    "還是找不到任何合適來源時，才留空陣列。{sources_note}\n"
    "只回傳結構化資料本身，不要額外的開場白、結尾或 markdown 以外的說明文字。"
)


def build_user_prompt(term: str, existing_context: str = "", workspace_context: list = None) -> str:
    """把詞、既有備註、workspace 參考組成統一格式的 user prompt，三個 writer 共用。"""
    parts = [f"專有名詞：{term}"]
    if existing_context and existing_context.strip():
        parts.append(f"\n既有備註（優先度最高，判斷詞義以此為準）：\n{existing_context.strip()}")
    if workspace_context:
        lines = []
        for item in workspace_context:
            snippet = item.get("snippet", "").strip()
            lines.append(f"- 《{item.get('title', '')}》：{snippet[:300]}")
        if lines:
            parts.append("\nworkspace 其他頁面參考：\n" + "\n".join(lines))
    return "\n".join(parts)


class ArticleWriter(ABC):
    @abstractmethod
    def generate(self, term: str, existing_context: str = "", workspace_context: list = None) -> dict:
        """針對給定的專有名詞產生文章內容，回傳符合 OUTPUT_SCHEMA 的 dict。

        existing_context：這個詞在原本 AI筆記頁面 toggle 裡已經有的備註/前後文
        （通常是先前 AI 對話留下的解讀），是判斷詞義最重要的依據。
        workspace_context：[{"title", "url", "snippet"}, ...]，同一個 Notion
        workspace 裡其他頁面提到這個詞的地方，用來交叉確認/補充細節。
        """
        raise NotImplementedError
