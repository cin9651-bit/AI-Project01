#!/usr/bin/env python3
"""Fully offline coding agent. Talks only to a local Ollama daemon (127.0.0.1);
shell commands run inside a sandbox-exec profile that denies all network access."""

import json
import os
import re
import subprocess
import sys
import urllib.request
import urllib.error

OLLAMA_URL = "http://127.0.0.1:11434/api/chat"
MODEL = "llama3.1:8b"
AGENT_DIR = os.path.dirname(os.path.abspath(__file__))
SANDBOX_PROFILE = os.path.join(AGENT_DIR, "no-network.sb")
ROOT_DIR = os.getcwd()

SYSTEM_PROMPT = f"""You are a fully offline coding assistant running on the user's machine.
You have NO internet access and no web search / web fetch tool exists — never claim to browse
the web or fetch a URL. Only local filesystem and shell tools are available. Working directory: {ROOT_DIR}.

Use tools to inspect files before editing them. Prefer edit_file for small changes and
write_file only for new files or full rewrites. Keep responses concise."""

SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", ".DS_Store"}


# ---------------------------------------------------------------------------
# Tool implementations (local filesystem / shell only)
# ---------------------------------------------------------------------------

def tool_read_file(path, offset=1, limit=2000):
    if not os.path.isfile(path):
        return f"Error: file not found: {path}"
    with open(path, "r", errors="replace") as f:
        lines = f.readlines()
    offset = max(1, int(offset or 1))
    limit = int(limit or 2000)
    chunk = lines[offset - 1: offset - 1 + limit]
    return "".join(f"{i}\t{line}" for i, line in enumerate(chunk, start=offset))


def tool_write_file(path, content):
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    with open(path, "w") as f:
        f.write(content)
    return f"Wrote {len(content)} bytes to {path}"


def tool_edit_file(path, old_string, new_string, replace_all=False):
    if not os.path.isfile(path):
        return f"Error: file not found: {path}"
    with open(path, "r") as f:
        text = f.read()
    count = text.count(old_string)
    if count == 0:
        return "Error: old_string not found in file"
    if count > 1 and not replace_all:
        return f"Error: old_string appears {count} times; set replace_all=true or provide more context"
    new_text = text.replace(old_string, new_string) if replace_all else text.replace(old_string, new_string, 1)
    with open(path, "w") as f:
        f.write(new_text)
    return f"Edited {path} ({count} replacement{'s' if count > 1 else ''})"


def tool_list_dir(path="."):
    if not os.path.isdir(path):
        return f"Error: not a directory: {path}"
    entries = sorted(os.listdir(path))
    lines = []
    for e in entries:
        if e in SKIP_DIRS:
            continue
        full = os.path.join(path, e)
        lines.append(f"{'d' if os.path.isdir(full) else 'f'}  {e}")
    return "\n".join(lines) or "(empty)"


def tool_glob_search(pattern, path="."):
    import fnmatch
    matches = []
    for root, dirs, files in os.walk(path):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            full = os.path.relpath(os.path.join(root, name), path)
            if fnmatch.fnmatch(full, pattern) or fnmatch.fnmatch(name, pattern):
                matches.append(full)
    matches.sort()
    return "\n".join(matches[:200]) or "(no matches)"


def tool_grep_search(pattern, path=".", glob=None):
    import fnmatch
    try:
        regex = re.compile(pattern)
    except re.error as e:
        return f"Error: invalid regex: {e}"
    results = []
    for root, dirs, files in os.walk(path):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            if glob and not fnmatch.fnmatch(name, glob):
                continue
            full = os.path.join(root, name)
            try:
                with open(full, "r", errors="ignore") as f:
                    for i, line in enumerate(f, start=1):
                        if regex.search(line):
                            results.append(f"{full}:{i}:{line.rstrip()}")
                            if len(results) >= 200:
                                return "\n".join(results)
            except (UnicodeDecodeError, PermissionError, OSError):
                continue
    return "\n".join(results) or "(no matches)"


def tool_run_shell(command, cwd=None, timeout=60):
    try:
        proc = subprocess.run(
            ["sandbox-exec", "-f", SANDBOX_PROFILE, "/bin/sh", "-c", command],
            cwd=cwd or ROOT_DIR,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        out = proc.stdout + proc.stderr
        return out[:8000] if out else f"(no output, exit code {proc.returncode})"
    except subprocess.TimeoutExpired:
        return f"Error: command timed out after {timeout}s"


TOOL_SCHEMAS = [
    {"type": "function", "function": {
        "name": "read_file", "description": "Read a local text file with line numbers.",
        "parameters": {"type": "object", "properties": {
            "path": {"type": "string"},
            "offset": {"type": "integer", "description": "1-indexed starting line"},
            "limit": {"type": "integer", "description": "max lines to read"},
        }, "required": ["path"]}}},
    {"type": "function", "function": {
        "name": "write_file", "description": "Create or overwrite a local file with the given content.",
        "parameters": {"type": "object", "properties": {
            "path": {"type": "string"}, "content": {"type": "string"},
        }, "required": ["path", "content"]}}},
    {"type": "function", "function": {
        "name": "edit_file", "description": "Replace an exact substring in a local file (old_string must be unique unless replace_all).",
        "parameters": {"type": "object", "properties": {
            "path": {"type": "string"},
            "old_string": {"type": "string"},
            "new_string": {"type": "string"},
            "replace_all": {"type": "boolean"},
        }, "required": ["path", "old_string", "new_string"]}}},
    {"type": "function", "function": {
        "name": "list_dir", "description": "List entries in a local directory.",
        "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": []}}},
    {"type": "function", "function": {
        "name": "glob_search", "description": "Find local files matching a glob pattern, e.g. '**/*.py'.",
        "parameters": {"type": "object", "properties": {
            "pattern": {"type": "string"}, "path": {"type": "string"},
        }, "required": ["pattern"]}}},
    {"type": "function", "function": {
        "name": "grep_search", "description": "Search local file contents with a regex pattern.",
        "parameters": {"type": "object", "properties": {
            "pattern": {"type": "string"}, "path": {"type": "string"}, "glob": {"type": "string"},
        }, "required": ["pattern"]}}},
    {"type": "function", "function": {
        "name": "run_shell",
        "description": "Run a shell command locally. Network access is blocked at the OS sandbox level.",
        "parameters": {"type": "object", "properties": {
            "command": {"type": "string"}, "timeout": {"type": "integer"},
        }, "required": ["command"]}}},
]

DISPATCH = {
    "read_file": tool_read_file,
    "write_file": tool_write_file,
    "edit_file": tool_edit_file,
    "list_dir": tool_list_dir,
    "glob_search": tool_glob_search,
    "grep_search": tool_grep_search,
    "run_shell": tool_run_shell,
}

MUTATING_TOOLS = {"write_file", "edit_file", "run_shell"}


# ---------------------------------------------------------------------------
# Agent loop
# ---------------------------------------------------------------------------

def call_ollama(messages):
    payload = {"model": MODEL, "messages": messages, "tools": TOOL_SCHEMAS, "stream": False}
    req = urllib.request.Request(
        OLLAMA_URL, data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            return json.loads(resp.read())
    except urllib.error.URLError as e:
        print(f"\n[error] Could not reach local Ollama daemon at {OLLAMA_URL}: {e}")
        print("Is it running? Try: brew services start ollama")
        sys.exit(1)


def confirm(description):
    ans = input(f"  Run this? [y/N] ").strip().lower()
    return ans == "y"


def execute_tool_call(name, args):
    fn = DISPATCH.get(name)
    if fn is None:
        return f"Error: unknown tool {name}"

    if name in MUTATING_TOOLS:
        print(f"\n[tool] {name}({json.dumps(args, ensure_ascii=False)})")
        if not confirm(name):
            return "User declined to run this tool call."
    else:
        print(f"\n[tool] {name}({json.dumps(args, ensure_ascii=False)})")

    try:
        return str(fn(**args))
    except TypeError as e:
        return f"Error: bad arguments for {name}: {e}"
    except Exception as e:
        return f"Error: {e}"


def main():
    print(f"Local offline agent — model: {MODEL} (via 127.0.0.1 only, no internet).")
    print(f"Working directory: {ROOT_DIR}")
    print("Mutating actions (write_file/edit_file/run_shell) ask for confirmation. Type 'exit' to quit.\n")

    messages = [{"role": "system", "content": SYSTEM_PROMPT}]

    while True:
        try:
            user_input = input("You> ").strip()
        except EOFError:
            break
        if not user_input:
            continue
        if user_input.lower() in ("exit", "quit"):
            break

        messages.append({"role": "user", "content": user_input})

        while True:
            resp = call_ollama(messages)
            msg = resp.get("message", {})
            messages.append(msg)
            tool_calls = msg.get("tool_calls")

            if not tool_calls:
                print(f"\nAgent> {msg.get('content', '')}\n")
                break

            for tc in tool_calls:
                fn_info = tc.get("function", {})
                name = fn_info.get("name")
                args = fn_info.get("arguments", {})
                if isinstance(args, str):
                    try:
                        args = json.loads(args)
                    except json.JSONDecodeError:
                        args = {}
                result = execute_tool_call(name, args)
                messages.append({"role": "tool", "name": name, "content": result})


if __name__ == "__main__":
    main()
