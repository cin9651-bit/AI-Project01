"""用 Claude API（含 web_search 工具）研究並寫作條目內容。

品質最好、能查證專有名詞的定義與資料來源，但每篇文章都會實際呼叫 API、產生費用。
需要環境變數 ANTHROPIC_API_KEY（或已用 `ant auth login` 設定好的憑證）。
"""
import json

import anthropic

import config
from writers.base import ArticleWriter, OUTPUT_SCHEMA, SYSTEM_PROMPT_TEMPLATE, build_user_prompt

SYSTEM_PROMPT = SYSTEM_PROMPT_TEMPLATE.format(
    sources_note="請務必用 web_search 工具針對這個詞本身查證至少一個來源，"
    "優先英文原文，不要只因為既有備註已經講清楚定義就跳過查證這一步。"
)


class ClaudeArticleWriter(ArticleWriter):
    def __init__(self, client=None, model=None):
        self.client = client or anthropic.Anthropic()
        self.model = model or config.CLAUDE_MODEL

    def generate(self, term: str, existing_context: str = "", workspace_context: list = None) -> dict:
        user_prompt = build_user_prompt(term, existing_context, workspace_context)
        tools = [{"type": "web_search_20260209", "name": "web_search", "max_uses": 6}]
        messages = [{"role": "user", "content": user_prompt}]

        response = None
        for _ in range(3):  # 最多處理兩次 pause_turn（伺服器端工具輪次上限）續傳
            response = self.client.messages.create(
                model=self.model,
                max_tokens=8000,
                system=SYSTEM_PROMPT,
                tools=tools,
                output_config={"format": {"type": "json_schema", "schema": OUTPUT_SCHEMA}},
                messages=messages,
            )
            if response.stop_reason == "pause_turn":
                messages = [
                    {"role": "user", "content": user_prompt},
                    {"role": "assistant", "content": response.content},
                ]
                continue
            break

        if response.stop_reason == "refusal":
            raise RuntimeError(f"Claude 拒絕產生「{term}」的內容（stop_reason=refusal）")

        text = next((b.text for b in response.content if b.type == "text"), None)
        if not text:
            raise RuntimeError(f"Claude 回應沒有文字內容可解析（term={term}）")
        return json.loads(text)
