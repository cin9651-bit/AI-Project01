"""用本機 Ollama 寫作條目內容。

免費、電腦已裝好 Ollama 就能跑，但沒有網路查證能力，中文長文寫作品質也明顯
不如 Claude——請把這個版本產出的文章當草稿，資料來源尤其務必人工複核，
模型不確定網址時應該回傳空陣列，不會自己編造，但仍可能記錯細節。

需要先 `ollama pull <model>` 準備一個支援中文、且支援 structured output 的
聊天模型（預設 qwen2.5:7b，可用環境變數 OLLAMA_MODEL 換掉）。
"""
import json

import requests

import config
from writers.base import ArticleWriter, OUTPUT_SCHEMA, SYSTEM_PROMPT_TEMPLATE, build_user_prompt

SYSTEM_PROMPT = SYSTEM_PROMPT_TEMPLATE.format(
    sources_note="你沒有即時網路查證能力，sources 若不確定正確網址，"
    "請直接回傳空陣列，絕對不要編造網址。"
)


class OllamaArticleWriter(ArticleWriter):
    def __init__(self, base_url=None, model=None):
        self.base_url = base_url or config.OLLAMA_URL
        self.model = model or config.OLLAMA_MODEL

    def generate(self, term: str, existing_context: str = "", workspace_context: list = None) -> dict:
        user_prompt = build_user_prompt(term, existing_context, workspace_context)
        payload = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": user_prompt},
            ],
            "format": OUTPUT_SCHEMA,
            "stream": False,
            "options": {"temperature": 0.3},
        }
        try:
            resp = requests.post(f"{self.base_url}/api/chat", json=payload, timeout=300)
        except requests.exceptions.ConnectionError as e:
            raise RuntimeError(
                f"連不到本機 Ollama（{self.base_url}）。請確認 Ollama 已啟動：`ollama serve`"
            ) from e
        if not resp.ok:
            raise RuntimeError(f"Ollama 回應失敗 [{resp.status_code}]: {resp.text}")
        data = resp.json()
        content = data.get("message", {}).get("content", "")
        if not content:
            raise RuntimeError(f"Ollama 沒有回傳內容（term={term}），請確認模型 {self.model} 已 pull")
        return json.loads(content)
