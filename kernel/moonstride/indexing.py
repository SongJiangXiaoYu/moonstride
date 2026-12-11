"""Workspace inverted-index cache (config.general.indexing).

``<config>/cache/index.json`` holds an inverted index of workspace text files:
each posting is a ``(token, file, line)`` triple. The cache is invalidated
**per file by mtime** — changed files are re-indexed incrementally, deleted
files drop out, untouched files keep their postings. When ``general.indexing``
is off the search tool scans in real time instead.
"""

from __future__ import annotations

import json
from pathlib import Path

from moonstride.memory.scoring import text_tokens

INDEX_VERSION = 1
MAX_FILE_BYTES = 512 * 1024
MAX_FILES = 2000
TEXT_SUFFIXES = {
    ".txt", ".md", ".py", ".js", ".ts", ".tsx", ".json", ".yml", ".yaml",
    ".toml", ".cfg", ".ini", ".html", ".css", ".sh", ".bat", ".ps1", ".rs",
    ".go", ".java", ".c", ".h", ".cpp", ".sql", ".log",
}


class WorkspaceIndex:
    def __init__(self, config):
        self.config = config
        self.workspace = Path(config.workspace_dir)
        self.path = Path(config.base_dir) / "cache" / "index.json"

    # ------------------------------------------------------------------
    def _iter_files(self):
        count = 0
        for path in sorted(self.workspace.rglob("*")):
            if count >= MAX_FILES:
                return
            if not path.is_file():
                continue
            if path.suffix.lower() not in TEXT_SUFFIXES:
                continue
            try:
                if path.stat().st_size > MAX_FILE_BYTES:
                    continue
            except OSError:
                continue
            count += 1
            yield path

    @staticmethod
    def _index_file(rel: str, text: str) -> dict:
        """{token: [line_no, ...]} for one file (line-level postings)."""
        postings: dict[str, list[int]] = {}
        for lineno, line in enumerate(text.splitlines(), start=1):
            for token in text_tokens(line):
                postings.setdefault(token, []).append(lineno)
        return postings

    def _load(self) -> dict:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        if not isinstance(data, dict) or data.get("version") != INDEX_VERSION:
            return {}
        return data

    def build(self, force: bool = False) -> dict:
        """Build/refresh the index incrementally (mtime per file)."""
        state = {} if force else self._load()
        files: dict[str, dict] = state.get("files") or {}
        postings: dict[str, list] = state.get("postings") or {}
        current: set[str] = set()

        for path in self._iter_files():
            rel = path.relative_to(self.workspace).as_posix()
            current.add(rel)
            try:
                stat = path.stat()
            except OSError:
                continue
            known = files.get(rel)
            if (
                not force
                and known is not None
                and abs(float(known.get("mtime", 0)) - stat.st_mtime) < 1e-6
                and int(known.get("size", -1)) == stat.st_size
            ):
                continue  # unchanged: keep postings
            # (re-)index this file
            for token, locations in list(postings.items()):
                kept = [
                    loc for loc in locations if str(loc[0]) != rel
                ]
                if kept:
                    postings[token] = kept
                else:
                    postings.pop(token, None)
            try:
                text = path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            for token, lines in self._index_file(rel, text).items():
                postings.setdefault(token, []).extend([[rel, n] for n in lines])
            files[rel] = {"mtime": stat.st_mtime, "size": stat.st_size}

        # drop deleted files
        for rel in list(files.keys()):
            if rel not in current:
                files.pop(rel, None)
                for token in list(postings.keys()):
                    kept = [loc for loc in postings[token] if str(loc[0]) != rel]
                    if kept:
                        postings[token] = kept
                    else:
                        postings.pop(token, None)

        data = {"version": INDEX_VERSION, "files": files, "postings": postings}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        return data

    def search(self, query: str, limit: int = 20) -> list[dict]:
        """Ranked search over the cached index (builds/refreshes first)."""
        data = self.build()
        postings = data.get("postings") or {}
        query_tokens = text_tokens(query)
        scores: dict[tuple[str, int], int] = {}
        texts: dict[tuple[str, int], str] = {}
        for token in query_tokens:
            for loc in postings.get(token, []):
                key = (str(loc[0]), int(loc[1]))
                scores[key] = scores.get(key, 0) + 1
        ranked = sorted(scores.items(), key=lambda kv: (-kv[1], kv[0][0], kv[0][1]))
        out = []
        for (rel, lineno), score in ranked[:limit]:
            out.append(
                {
                    "file": rel,
                    "line": lineno,
                    "score": score,
                    "text": self._line_text(rel, lineno),
                }
            )
        return out

    def _line_text(self, rel: str, lineno: int) -> str:
        try:
            path = self.workspace / rel
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
            return (lines[lineno - 1] if 0 < lineno <= len(lines) else "")[:200]
        except OSError:
            return ""


def realtime_search(workspace: Path, query: str, limit: int = 20) -> list[dict]:
    """Live scan fallback used when general.indexing is off."""
    query_tokens = text_tokens(query)
    results = []
    for path in sorted(Path(workspace).rglob("*")):
        if not path.is_file() or path.suffix.lower() not in TEXT_SUFFIXES:
            continue
        try:
            if path.stat().st_size > MAX_FILE_BYTES:
                continue
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for lineno, line in enumerate(lines, start=1):
            score = len(query_tokens & text_tokens(line))
            if score:
                rel = path.relative_to(Path(workspace)).as_posix()
                results.append(
                    {"file": rel, "line": lineno, "score": score, "text": line[:200]}
                )
    results.sort(key=lambda r: (-r["score"], r["file"], r["line"]))
    return results[:limit]
