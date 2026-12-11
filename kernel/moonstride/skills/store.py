"""Skill engine storage: ``skills/<id>/skill.json`` + ``SKILL.md`` per skill.

A skill is a self-evolving procedure record::

    {id, name, description, keywords, steps/body, enabled, uses,
     success_count, source: 'user'|'extracted', created_at, history[]}

``skill.json`` holds the metadata, ``SKILL.md`` the body (steps). Extracted
skills enter the observation area (``enabled=false``) and only get promoted
after the gate in :meth:`SkillsStore.check_promotion` (uses >= 3 and success
rate >= 0.8). A skill used in 3 consecutive failed turns is retired
(``enabled=false`` + ``skill_retired`` history entry).
"""

from __future__ import annotations

import datetime as dt
import json
import re
import shutil
import uuid
from pathlib import Path

from moonstride.config import safe_id
from moonstride.memory.scoring import match_score, shared_tokens

VALID_SOURCES = ("user", "extracted")
PROMOTE_MIN_USES = 3
PROMOTE_MIN_RATE = 0.8
RETIRE_AFTER_FAILURES = 3
MATCH_MIN_SCORE = 0.2


def _now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


def parse_skill_md(body: str, fallback_name: str = "") -> dict:
    """Parse a SKILL.md (YAML-ish frontmatter or first heading/paragraph)."""
    text = body or ""
    lines = text.splitlines()
    meta: dict[str, str] = {}
    start = 0
    if lines and lines[0].strip() == "---":
        for i in range(1, min(len(lines), 40)):
            if lines[i].strip() == "---":
                start = i + 1
                break
            key, sep, value = lines[i].partition(":")
            if sep and key.strip():
                meta[key.strip().lower()] = value.strip()
    name = meta.get("name") or ""
    description = meta.get("description") or ""
    keywords_raw = meta.get("keywords") or meta.get("triggers") or ""
    if not name:
        for line in lines[start:]:
            if line.startswith("# "):
                name = line[2:].strip()
                break
    if not description:
        for line in lines[start:]:
            line = line.strip()
            if line and not line.startswith("#") and not line.startswith("-"):
                description = line
                break
    keywords = [k.strip() for k in re.split(r"[,，]", keywords_raw) if k.strip()]
    if not keywords:
        from moonstride.skills.extractor import task_keywords

        keywords = task_keywords(f"{name} {description}")
    return {
        "name": (name or fallback_name or "未命名技能")[:120],
        "description": description[:400],
        "keywords": keywords[:20],
    }


class SkillsStore:
    def __init__(self, skills_dir: str | Path):
        self.dir = Path(skills_dir)
        self.dir.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------------
    # persistence
    def _entry(self, skill_id: str) -> Path:
        return self.dir / safe_id(skill_id)

    def _read_json(self, path: Path) -> dict | None:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        return data if isinstance(data, dict) else None

    def _read_body(self, entry: Path) -> str:
        skill_md = entry / "SKILL.md"
        if not skill_md.exists():
            return ""
        try:
            return skill_md.read_text(encoding="utf-8")
        except OSError:
            return ""

    def _write(self, skill: dict) -> None:
        entry = self._entry(skill["id"])
        entry.mkdir(parents=True, exist_ok=True)
        meta = {k: v for k, v in skill.items() if k != "body"}
        (entry / "skill.json").write_text(
            json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8"
        )
        (entry / "SKILL.md").write_text(skill.get("body") or "", encoding="utf-8")

    def _normalize(self, meta: dict, body: str) -> dict:
        """Canonical in-memory skill dict (tolerates legacy trigger fields)."""
        keywords = meta.get("keywords")
        if not isinstance(keywords, list):
            keywords = meta.get("triggers") or []
        source = str(meta.get("source") or "user")
        if source not in VALID_SOURCES:
            source = "user"
        history = meta.get("history")
        if not isinstance(history, list):
            history = []
        history = [
            {"at": str(h.get("at") or ""), "event": str(h.get("event") or "")}
            for h in history
            if isinstance(h, dict)
        ]
        uses = max(0, int(meta.get("uses") or 0))
        return {
            "id": str(meta.get("id") or ""),
            "name": str(meta.get("name") or meta.get("id") or ""),
            "description": str(meta.get("description") or ""),
            "keywords": [str(k) for k in keywords if str(k).strip()],
            "body": body,
            "enabled": bool(meta.get("enabled", source == "user")),
            "uses": uses,
            "success_count": max(0, int(meta.get("success_count") or 0)),
            "consecutive_failures": max(0, int(meta.get("consecutive_failures") or 0)),
            "source": source,
            "created_at": str(meta.get("created_at") or _now()),
            "history": history,
        }

    # ------------------------------------------------------------------
    # queries
    @staticmethod
    def success_rate(skill: dict) -> float:
        uses = int(skill.get("uses") or 0)
        if uses <= 0:
            return 0.0
        return round(min(1.0, int(skill.get("success_count") or 0) / uses), 4)

    @staticmethod
    def list_item(skill: dict) -> dict:
        """The RPC ``skills/list`` item shape (exact keys)."""
        return {
            "id": skill["id"],
            "name": skill["name"],
            "description": skill["description"],
            "enabled": bool(skill["enabled"]),
            "source": skill["source"],
            "uses": int(skill["uses"]),
            "success_rate": SkillsStore.success_rate(skill),
            "created_at": skill["created_at"],
        }

    def load(self, skill_id: str) -> dict | None:
        try:
            entry = self._entry(skill_id)
        except ValueError:
            return None
        meta = self._read_json(entry / "skill.json")
        if not meta or not meta.get("id"):
            return None
        return self._normalize(meta, self._read_body(entry))

    def list(self) -> list[dict]:
        """All skills as RPC list items (sorted by creation time)."""
        out: list[dict] = []
        if not self.dir.exists():
            return out
        for entry in sorted(self.dir.iterdir()):
            if not entry.is_dir():
                continue
            meta = self._read_json(entry / "skill.json")
            if not meta or not meta.get("id"):
                continue
            out.append(self.list_item(self._normalize(meta, "")))
        out.sort(key=lambda s: (s["created_at"], s["id"]))
        return out

    def full(self, skill_id: str) -> dict | None:
        """The RPC ``skills/get`` result shape (exact keys)."""
        skill = self.load(skill_id)
        if skill is None:
            return None
        return {
            "id": skill["id"],
            "name": skill["name"],
            "description": skill["description"],
            "body": skill["body"],
            "keywords": skill["keywords"],
            "enabled": bool(skill["enabled"]),
            "uses": int(skill["uses"]),
            "success_rate": self.success_rate(skill),
            "source": skill["source"],
            "history": skill["history"],
        }

    # ------------------------------------------------------------------
    # mutation
    def create(
        self,
        *,
        name: str,
        description: str,
        keywords: list[str],
        body: str,
        source: str = "extracted",
        enabled: bool = False,
        uses: int = 1,
        success_count: int = 1,
        skill_id: str | None = None,
        first_event: str = "created",
    ) -> dict:
        if source not in VALID_SOURCES:
            raise ValueError(f"invalid source: {source}")
        skill = {
            "id": skill_id or ("sk-" + uuid.uuid4().hex[:10]),
            "name": name[:120],
            "description": description[:400],
            "keywords": [str(k)[:40] for k in keywords][:20],
            "body": body,
            "enabled": bool(enabled),
            "uses": max(0, int(uses)),
            "success_count": max(0, int(success_count)),
            "consecutive_failures": 0,
            "source": source,
            "created_at": _now(),
            "history": [{"at": _now(), "event": first_event}],
        }
        self._write(skill)
        return skill

    def _save_history(self, skill: dict, event: str) -> None:
        skill["history"].append({"at": _now(), "event": event[:300]})
        self._write(skill)

    def record_use(self, skill_id: str, success: bool, event: str = "") -> dict | None:
        """Record one application of the skill (uses + 1, success accounting).

        Returns ``{"skill": item, "retired": bool}``; after 3 consecutive
        failures the skill is disabled (retired) automatically.
        """
        skill = self.load(skill_id)
        if skill is None:
            return None
        skill["uses"] += 1
        retired = False
        if success:
            skill["success_count"] += 1
            skill["consecutive_failures"] = 0
        else:
            skill["consecutive_failures"] += 1
            if skill["consecutive_failures"] >= RETIRE_AFTER_FAILURES and skill["enabled"]:
                skill["enabled"] = False
                retired = True
        note = event or ("used: success" if success else "used: failure")
        if retired:
            note += " -> retired (3 consecutive failures)"
        self._save_history(skill, note)
        return {"skill": self.list_item(skill), "retired": retired, "id": skill["id"]}

    def reinforce(self, skill_id: str, event: str) -> dict | None:
        """Merge a similar successful task into the skill (uses + 1)."""
        return self.record_use(skill_id, True, event)

    def check_promotion(self, skill_id: str) -> bool:
        """Promotion gate: uses >= 3 and success rate >= 0.8 -> enabled."""
        skill = self.load(skill_id)
        if skill is None or skill["enabled"]:
            return False
        if skill["uses"] < PROMOTE_MIN_USES:
            return False
        if self.success_rate(skill) < PROMOTE_MIN_RATE:
            return False
        skill["enabled"] = True
        self._save_history(
            skill,
            f"promoted (uses={skill['uses']}, success_rate={self.success_rate(skill):.2f})",
        )
        return True

    def set_enabled(self, skill_id: str, enabled: bool) -> dict | None:
        skill = self.load(skill_id)
        if skill is None:
            return None
        skill["enabled"] = bool(enabled)
        self._save_history(skill, f"{'enabled' if enabled else 'disabled'} by user")
        return self.list_item(skill)

    def save_fields(
        self,
        skill_id: str,
        *,
        name: str | None = None,
        description: str | None = None,
        keywords: list[str] | None = None,
        body: str | None = None,
    ) -> dict | None:
        """Update SKILL.md + skill.json in place (skills/save RPC)."""
        skill = self.load(skill_id)
        if skill is None:
            return None
        if name is not None:
            skill["name"] = str(name)[:120]
        if description is not None:
            skill["description"] = str(description)[:400]
        if keywords is not None:
            skill["keywords"] = [str(k)[:40] for k in keywords][:20]
        if body is not None:
            skill["body"] = str(body)
        self._save_history(skill, "saved by user")
        return self.list_item(skill)

    def delete(self, skill_id: str) -> bool:
        """Remove skills/<id>/ entirely (skills/delete RPC)."""
        try:
            entry = self._entry(skill_id)
        except ValueError:
            return False
        if not (entry / "skill.json").exists():
            return False
        shutil.rmtree(entry, ignore_errors=True)
        return True

    # ------------------------------------------------------------------
    # matching (auto-selection / extraction merging)
    def match(
        self,
        text: str,
        enabled_only: bool = True,
        min_score: float = MATCH_MIN_SCORE,
        limit: int = 2,
    ) -> list[dict]:
        """Skills whose keywords match *text* (CJK n-gram + set overlap).

        Returns ``[{skill, score, hits}]`` sorted by score desc.
        """
        results: list[dict] = []
        for item in self.list():
            if enabled_only and not item["enabled"]:
                continue
            skill = self.load(item["id"])
            if skill is None:
                continue
            score = match_score(skill["keywords"], text)
            if score < min_score:
                continue
            results.append(
                {
                    "skill": skill,
                    "score": round(float(score), 4),
                    "hits": shared_tokens(skill["keywords"], text),
                }
            )
        results.sort(key=lambda r: (-r["score"], r["skill"]["id"]))
        return results[: max(1, int(limit))]
