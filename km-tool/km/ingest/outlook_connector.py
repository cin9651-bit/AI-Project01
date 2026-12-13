import tempfile
from pathlib import Path

import msal
import requests
from bs4 import BeautifulSoup

from km.config import MS_CLIENT_ID, MS_TENANT_ID, MSAL_CACHE_PATH

GRAPH_BASE = "https://graph.microsoft.com/v1.0"
SCOPES = ["Mail.Read"]

KNOWN_CONSENT_FAILURE_CODES = ("AADSTS65001", "AADSTS90094")


def _load_cache() -> msal.SerializableTokenCache:
    cache = msal.SerializableTokenCache()
    if MSAL_CACHE_PATH.exists():
        cache.deserialize(MSAL_CACHE_PATH.read_text())
    return cache


def _save_cache(cache: msal.SerializableTokenCache):
    if cache.has_state_changed:
        MSAL_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        MSAL_CACHE_PATH.write_text(cache.serialize())


def get_access_token() -> str:
    if not MS_CLIENT_ID or not MS_TENANT_ID:
        raise RuntimeError(
            "MS_CLIENT_ID / MS_TENANT_ID not set in .env — register an app in "
            "https://entra.microsoft.com (or portal.azure.com) first. See README for the exact steps."
        )

    cache = _load_cache()
    app = msal.PublicClientApplication(
        client_id=MS_CLIENT_ID,
        authority=f"https://login.microsoftonline.com/{MS_TENANT_ID}",
        token_cache=cache,
    )

    accounts = app.get_accounts()
    result = None
    if accounts:
        result = app.acquire_token_silent(SCOPES, account=accounts[0])

    if not result:
        flow = app.initiate_device_flow(scopes=SCOPES)
        if "user_code" not in flow:
            raise RuntimeError(f"Failed to start device flow: {flow}")
        print(flow["message"])  # prints the microsoft.com/devicelogin code+URL
        result = app.acquire_token_by_device_flow(flow)

    _save_cache(cache)

    if "access_token" not in result:
        error_desc = result.get("error_description", "")
        for code in KNOWN_CONSENT_FAILURE_CODES:
            if code in error_desc:
                raise RuntimeError(
                    f"{code}: this tenant's policy blocks self-service consent for this app. "
                    "This is a known/expected failure mode on locked-down company tenants — "
                    "see README's zero-setup fallback (manually export .eml/.msg files instead)."
                )
        raise RuntimeError(f"Failed to acquire token: {result.get('error')}: {error_desc}")

    return result["access_token"]


def _html_to_text(html: str) -> str:
    return BeautifulSoup(html, "html.parser").get_text(separator="\n")


def fetch_inbox_messages(access_token: str, top: int = 50) -> list[dict]:
    headers = {"Authorization": f"Bearer {access_token}"}
    url = f"{GRAPH_BASE}/me/mailFolders/Inbox/messages?$top={top}"
    messages = []
    while url:
        response = requests.get(url, headers=headers)
        response.raise_for_status()
        data = response.json()
        messages.extend(data.get("value", []))
        url = data.get("@odata.nextLink")
    return messages


def message_to_text(message: dict) -> str:
    subject = message.get("subject", "")
    body = message.get("body", {})
    content = body.get("content", "")
    if body.get("contentType") == "html":
        content = _html_to_text(content)
    return f"Subject: {subject}\n\n{content}"


def download_attachments(access_token: str, message_id: str, dest_dir: Path) -> list[Path]:
    headers = {"Authorization": f"Bearer {access_token}"}
    url = f"{GRAPH_BASE}/me/messages/{message_id}/attachments"
    response = requests.get(url, headers=headers)
    response.raise_for_status()
    paths = []
    dest_dir.mkdir(parents=True, exist_ok=True)
    for attachment in response.json().get("value", []):
        if attachment.get("@odata.type") != "#microsoft.graph.fileAttachment":
            continue
        name = attachment.get("name", "attachment")
        content_bytes = attachment.get("contentBytes")
        if not content_bytes:
            continue
        import base64
        dest_path = dest_dir / name
        dest_path.write_bytes(base64.b64decode(content_bytes))
        paths.append(dest_path)
    return paths
