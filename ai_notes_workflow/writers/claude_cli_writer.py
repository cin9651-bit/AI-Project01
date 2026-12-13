"""用本機 `claude` CLI（Claude Code，走你的 Claude.ai/Max 訂閱額度）寫作條目內容，
不需要另外開 Anthropic API 帳單／額度。

跟 claude_writer.py（走 Anthropic API，需要 ANTHROPIC_API_KEY + API 額度）的差別：
這個版本直接呼叫 `claude -p`（headless 模式），用你登入 Claude Code 的帳號驗證，
吃的是訂閱方案的用量額度（跟你平常用 Claude Code 聊天是同一個額度池），不是
另外計費的 API credit。品質等同於正常跟 Claude 對話，比 Ollama 好很多，但注意
每次呼叫都會消耗這個額度池的用量——批次跑很多詞之前，記得抓一下目前剩餘額度。
"""
import json
import os
import shutil
import subprocess

from writers.base import ArticleWriter, OUTPUT_SCHEMA, SYSTEM_PROMPT_TEMPLATE, build_user_prompt

# .env 裡如果設了 ANTHROPIC_API_KEY（例如之前試過走 API 版），config.py 會把它
# 載進這個 process 的環境變數。claude CLI 子行程如果繼承到這個變數，會被判斷
# 成要用 API key 計費模式，導致「claude.ai connectors are disabled」——
# workspace connectors（包含 WebSearch）整個被停用，只能憑自己知識瞎猜。
# 這支 writer 的整個賣點就是走訂閱登入不要碰 API 額度，所以呼叫子行程時
# 一定要把這幾個變數從環境裡拿掉，強制它用 OAuth 登入。
_ANTHROPIC_AUTH_ENV_KEYS = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")

SYSTEM_PROMPT = SYSTEM_PROMPT_TEMPLATE.format(
    sources_note="請務必用 WebSearch 工具針對這個詞本身查證至少一個來源"
    "（原廠文件/技術規格/專業技術媒體），優先英文原文，不要只因為既有備註"
    "已經講清楚定義就跳過查證這一步。"
)


class ClaudeCliArticleWriter(ArticleWriter):
    def __init__(self, model="claude-sonnet-5", timeout=180):
        if shutil.which("claude") is None:
            raise RuntimeError("找不到 claude 指令，請先確認 Claude Code CLI 已安裝並登入")
        self.model = model
        self.timeout = timeout

    def generate(self, term: str, existing_context: str = "", workspace_context: list = None) -> dict:
        user_prompt = build_user_prompt(term, existing_context, workspace_context)
        cmd = [
            "claude", "-p", user_prompt,
            "--output-format", "json",
            "--json-schema", json.dumps(OUTPUT_SCHEMA, ensure_ascii=False),
            "--system-prompt", SYSTEM_PROMPT,
            "--tools", "WebSearch",
            # --tools 只是「有哪些工具可用」，headless 模式下沒有互動視窗可以按
            # 允許，實測沒加 --allowedTools 的話每次呼叫 WebSearch 都會被權限
            # 機制擋掉（permission_denials），模型只能憑自己知識瞎猜，這是
            # sources 一直是空陣列的真正原因，不是查不到資料。
            "--allowedTools", "WebSearch",
        ]
        if self.model:
            cmd += ["--model", self.model]

        clean_env = {k: v for k, v in os.environ.items() if k not in _ANTHROPIC_AUTH_ENV_KEYS}

        try:
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=self.timeout,
                                     env=clean_env)
        except subprocess.TimeoutExpired as e:
            raise RuntimeError(f"claude CLI 逾時（term={term}，{self.timeout}s）") from e

        if result.returncode != 0:
            raise RuntimeError(f"claude CLI 執行失敗（term={term}）: {result.stderr.strip()[:500]}")

        try:
            payload = json.loads(result.stdout)
        except json.JSONDecodeError as e:
            raise RuntimeError(f"claude CLI 輸出不是合法 JSON（term={term}）: {result.stdout[:300]}") from e

        if payload.get("is_error"):
            raise RuntimeError(f"claude CLI 回傳錯誤（term={term}）: {payload.get('result')}")

        structured = payload.get("structured_output")
        if structured:
            return structured
        return json.loads(payload["result"])
