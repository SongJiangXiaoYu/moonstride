"""web_fetch: fetch a URL with stdlib urllib and extract readable text.

Real behaviour, no headless browser: one GET via ``urllib.request`` with the
configured ``browser.user_agent`` and ``browser.timeout_s`` (HTTPS certificate
verification stays at the default = on). The HTML body is stripped to text
(scripts/styles dropped, tags removed, entities unescaped), sensitive lines
are filtered with the shared memory filter, and the result is truncated to
4000 characters.
"""

from __future__ import annotations

import html
import re
import urllib.error
import urllib.request

from moonstride.tools.base import Tool, ToolContext, ToolError

MAX_FETCH_CHARS = 4000
MAX_BODY_BYTES = 2_000_000

_SCRIPT_RE = re.compile(
    r"<(script|style|noscript|svg)[^>]*>.*?</\1>", re.IGNORECASE | re.DOTALL
)
_TAG_RE = re.compile(r"<[^>]+>")
_BLOCK_RE = re.compile(r"</(p|div|li|tr|h[1-6]|br|section|article)>", re.IGNORECASE)


def html_to_text(body: str) -> str:
    """Very small HTML -> text cleanup (tags out, entities unescaped)."""
    text = _SCRIPT_RE.sub(" ", body)
    text = _BLOCK_RE.sub("\n", text)
    text = _TAG_RE.sub(" ", text)
    text = html.unescape(text)
    lines = [" ".join(line.split()) for line in text.splitlines()]
    return "\n".join(line for line in lines if line).strip()


def _browser_config(ctx: ToolContext, key: str, default):
    if ctx.config is None:
        return default
    return ctx.config.get("browser", key, default=default)


def _web_fetch(ctx: ToolContext, args: dict) -> str:
    url = args.get("url")
    if not isinstance(url, str) or not url.strip():
        raise ToolError("url is required", "needs_alternative")
    url = url.strip()
    if not url.lower().startswith(("http://", "https://")):
        raise ToolError("only http/https URLs are supported", "needs_alternative")

    try:
        timeout = float(_browser_config(ctx, "timeout_s", 30))
    except (TypeError, ValueError):
        timeout = 30.0
    timeout = max(1.0, min(timeout, 300.0))
    user_agent = str(_browser_config(ctx, "user_agent", "Moonstride/0.1"))

    request = urllib.request.Request(url, headers={"User-Agent": user_agent})
    try:
        # default SSL context: HTTPS certificate verification stays enabled
        with urllib.request.urlopen(request, timeout=timeout) as response:
            charset = response.headers.get_content_charset() or "utf-8"
            raw = response.read(MAX_BODY_BYTES)
            body = raw.decode(charset, errors="replace")
            final_url = response.geturl()
            status = getattr(response, "status", 200)
    except urllib.error.HTTPError as exc:
        raise ToolError(f"HTTP {exc.code} for {url}", "needs_alternative")
    except urllib.error.URLError as exc:
        raise ToolError(f"fetch failed for {url}: {exc.reason}", "retryable")
    except TimeoutError:
        raise ToolError(f"fetch timed out after {timeout}s: {url}", "retryable")
    except OSError as exc:
        raise ToolError(f"fetch failed for {url}: {exc}", "retryable")

    from moonstride.memory.filter import strip_sensitive

    text = strip_sensitive(html_to_text(body))[:MAX_FETCH_CHARS]
    header = f"[{status}] {final_url}\n"
    return (header + text).strip()


def build_tools() -> list[Tool]:
    return [
        Tool(
            name="web_fetch",
            description=(
                "Fetch a http/https URL and return the readable page text "
                "(HTML stripped, max 4000 chars). Honours browser.timeout_s and "
                "browser.user_agent settings."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "url": {"type": "string", "description": "http/https URL"},
                },
                "required": ["url"],
            },
            run=_web_fetch,
        )
    ]
