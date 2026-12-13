import ollama

from km.config import OLLAMA_MODEL


def complete(system: str, user_prompt: str, max_tokens: int = 2048, json_mode: bool = False) -> str:
    """Runs entirely on the local Ollama model — no external API call, no cost.

    json_mode=True uses Ollama's loose JSON mode (format="json"). A strict
    JSON-schema constraint was tested and produced garbled/empty content on
    this 8B model — loose JSON mode plus an example shape in the prompt gives
    much better real-world quality, so callers needing structured output
    should describe the exact shape in `user_prompt` themselves.
    """
    response = ollama.chat(
        model=OLLAMA_MODEL,
        messages=[
            {"role": "system", "content": system},
            {"role": "user", "content": user_prompt},
        ],
        options={"num_predict": max_tokens},
        format="json" if json_mode else None,
    )
    return response["message"]["content"]
