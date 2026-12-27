"""YouTube Music listening metadata and optional local Google Takeout records.

The music history page contains grouped plays, not a lifetime event log. Pin its
date labels to the time of the fetch. Takeout can fill in older or more precise
plays. Keep the account snapshot separate from the append-only Moresic log.
"""
from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
import uuid
from bisect import bisect_left
from collections import defaultdict
from contextlib import contextmanager
from datetime import date, datetime, timedelta

from .cache import DAY, pages
from .collection import profile
from .core import DATA_DIR, AppError, fold
from .takeout import music_video_id, parse_history
from .youtube import library, track

FILE = DATA_DIR / "takeout.db"
_REFRESH = 5 * 60
_sync = threading.Lock()
_archive_lock = threading.Lock()
_loaded = None
_MONTHS = {name: n for n, names in enumerate((
    "", "january jan janeiro ene enero", "february feb fevereiro fev febrero",
    "march mar marco marzo", "april apr abril abr", "may maio mai mayo",
    "june jun junho junio", "july jul julho julio", "august aug agosto ago",
    "september sep sept setembro set septiembre", "october oct outubro out octubre",
    "november nov novembro noviembre", "december dec dezembro dez diciembre dic",
)) for name in names.split()}


def _check(account: str) -> None:
    if account != library.account_key:
        raise AppError("Your account changed. Open Listening stats again.")


def _require(profile_id: str) -> str:
    account = library.account_key
    if not account or profile_id != profile(account) or not library.method:
        raise AppError("Sign in to the matching YouTube Music account and reopen Listening stats.")
    return account


def _date(label: str, today: date) -> date | None:
    """Only resolve a day when the provider actually identified one."""
    value = fold(label).strip(" .")
    if value in ("today", "hoje", "hoy"):
        return today
    if value in ("yesterday", "ontem", "ayer"):
        return today - timedelta(days=1)
    if value in ("the day before yesterday", "anteontem", "anteayer"):
        return today - timedelta(days=2)
    days = re.fullmatch(r"(?:(?:ha|hace) )?(\d{1,4}) (?:days? ago|dias?)", value)
    if days:
        return today - timedelta(days=int(days[1]))
    # Unambiguous dates in English and local equivalents. Leave relative
    # weeks, months and unknown translations out of the calendar.
    try:
        if re.fullmatch(r"\d{4}-\d\d-\d\d", value):
            parsed = date.fromisoformat(value)
            return parsed if parsed <= today else None
        words = re.sub(r"[.,]|\bde\b", " ", value).split()
        if len(words) in (2, 3):
            first, second = words[:2]
            month, day = (first, second) if first in _MONTHS else (second, first)
            if month in _MONTHS and day.isdigit():
                year = int(words[2]) if len(words) == 3 else today.year
                parsed = date(year, _MONTHS[month], int(day))
                if len(words) == 2 and parsed > today:
                    parsed = parsed.replace(year=year - 1)
                if parsed <= today and parsed.year >= 2005:
                    return parsed
    except (ValueError, OverflowError):
        pass
    return None


def _window(label: str, today: date) -> tuple[str, str] | None:
    """Coarse periods help reconcile duplicates, never place them on a fake date."""
    key = fold(label)
    monday = today - timedelta(days=today.weekday())
    month = today.replace(day=1)
    if key in ("this week", "esta semana", "nesta semana"):
        start, end = monday, today
    elif key in ("last week", "semana passada", "la semana pasada"):
        start, end = monday - timedelta(days=7), monday - timedelta(days=1)
    elif key in ("this month", "este mes", "neste mes"):
        start, end = month, today
    elif key in ("last month", "mes passado", "el mes pasado"):
        end = month - timedelta(days=1)
        start = end.replace(day=1)
    else:
        return None
    return start.isoformat(), end.isoformat()


def read_page(account: str, *, verified_only: bool = False) -> dict:
    raw = library.read(lambda yt: yt.get_history())
    _check(account)
    if not isinstance(raw, list):
        raise AppError("YouTube Music did not return a history page.")
    tracks, unverified = [], 0
    for item in raw:
        if not isinstance(item, dict) or not item.get("videoId"):
            continue
        # History is shared across YouTube products. A song, a music video,
        # membership in the Music shelf or an official artist credit does not
        # identify which application played it. Check this occurrence only.
        verified = music_video_id(item) == item["videoId"]
        if verified_only and not verified:
            unverified += 1
            continue
        clean = track(item)
        if verified:
            clean["verifiedMusicPlay"] = True
        for field in ("historyToken", "tokens", "pinTokens"):
            clean.pop(field, None)
        tracks.append(clean)
    page = {"tracks": tracks, "observed": time.time()}
    if verified_only:
        page["unverified"] = unverified
    return page


def _event(t: dict, today: date) -> dict | None:
    if (not isinstance(t, dict) or t.get("verifiedMusicPlay") is not True
            or not isinstance(t.get("videoId"), str) or not t["videoId"]):
        return None
    label = str(t.get("played") or "").strip()[:128]
    people = [a for a in t.get("people") or [] if isinstance(a, dict) and a.get("name")]
    row = {k: t.get(k) for k in ("videoId", "title", "artists", "album", "thumb", "episode", "explicit")}
    row.update(origin="youtube", label=label, length=t.get("seconds") or 0, seconds=0)
    if people:
        row.update(artist_names=[a["name"] for a in people], artist_ids=[a.get("id") or "" for a in people])
    day = _date(label, today)
    if day:
        row["date"] = day.isoformat()
    elif bounds := _window(label, today):
        row["bounds"] = bounds
    return row


def _provider(account: str, refresh: bool, cached_only: bool) -> tuple[dict, str]:
    if not account or not library.method:
        return {}, "guest"
    # Keep this snapshot separate from the shared service history displayed
    # under Library. Rejected plays never enter saved stats or seed the DJ.
    key = pages.key(account, "listening_history", {})
    started = time.time()
    def cached():
        kept = pages.get(key)
        if not kept or kept[1] >= 7 * DAY:
            return {}, 7 * DAY
        return kept

    page, age = cached()
    if not refresh and age < _REFRESH:
        return page, "ready"
    if cached_only:
        return page, "pending"
    with _sync:
        _check(account)
        page, age = cached()
        if age < _REFRESH and (not refresh or page.get("observed", 0) >= started):
            return page, "ready"
        try:
            page = read_page(account, verified_only=True)
        except AppError:
            _check(account)
            return page, "stale" if page else "unavailable"
        pages.put(key, "listening_history", page)
        return page, "ready"


@contextmanager
def _storage():
    db = None
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(FILE, timeout=8)
        with db:
            db.execute("CREATE TABLE IF NOT EXISTS plays (profile TEXT, video TEXT, at REAL, body TEXT,"
                       "PRIMARY KEY(profile, video, at)) WITHOUT ROWID")
            db.execute("CREATE TABLE IF NOT EXISTS archive (profile TEXT PRIMARY KEY, revision TEXT, changed REAL)")
            yield db
    except (sqlite3.Error, OSError, ValueError) as error:
        raise AppError("Could not read or update the local YouTube Music history file.") from error
    finally:
        if db is not None:
            db.close()


def import_file(profile_id: str, payload: bytes) -> dict:
    """Archive only whitelisted song fields. Identical imports are a no-op."""
    account = _require(profile_id)
    parsed = parse_history(payload)
    rows = parsed["rows"]
    with _archive_lock, _storage() as db:
        _check(account)
        db.executemany("INSERT OR IGNORE INTO plays VALUES (?,?,?,?)",
                       ((profile_id, row["videoId"], row["at"], json.dumps(row, ensure_ascii=False)) for row in rows))
        added = db.total_changes
        if added:
            db.execute("REPLACE INTO archive VALUES (?,?,?)", (profile_id, uuid.uuid4().hex, time.time()))
        _check(account)
    return {"added": added, "duplicates": len(rows) - added, "skipped": parsed["skipped"]}


def clear_archive(profile_id: str) -> dict:
    global _loaded
    account = _require(profile_id)
    with _archive_lock, _storage() as db:
        _check(account)
        removed = db.execute("DELETE FROM plays WHERE profile=?", (profile_id,)).rowcount
        db.execute("DELETE FROM archive WHERE profile=?", (profile_id,))
        _loaded = None
        _check(account)
    return {"removed": removed}


def _archive(account: str) -> tuple[str, list, float]:
    global _loaded
    if not account or not FILE.exists():
        return "", [], 0
    key = profile(account)
    with _archive_lock, _storage() as db:
        status = db.execute("SELECT revision, changed FROM archive WHERE profile=?", (key,)).fetchone()
        if not status:
            return "", [], 0
        revision, changed = status
        if not _loaded or _loaded[0] != (FILE, key, revision):
            rows = [json.loads(body) for body, in db.execute("SELECT body FROM plays WHERE profile=?", (key,))]
            _loaded = (FILE, key, revision), rows
        return revision, _loaded[1], changed


def _combine(remote: list[dict], archive: list[dict]) -> list[dict]:
    """Match a day-level play to at most one archive event, preserving repeats."""
    if not archive or not remote:
        return archive or remote
    available = defaultdict(list)
    videos = {t["videoId"] for t in remote}
    for row in archive:
        if row["videoId"] in videos:
            available[row["videoId"]].append(datetime.fromtimestamp(row["at"]).date().isoformat())
    for days in available.values():
        days.sort()
    unmatched = []
    for row in sorted(remote, key=lambda r: "date" not in r):
        days = available.get(row["videoId"])
        bounds = (row["date"], row["date"]) if "date" in row else row.get("bounds")
        if days and bounds:
            i = bisect_left(days, bounds[0])
            if i < len(days) and days[i] <= bounds[1]:
                days.pop(i)
                continue
        unmatched.append(row)
    return archive + unmatched


def snapshot(account: str, *, refresh=False, cached_only=False, local_only=False) -> tuple[dict, dict]:
    """Return the immutable input for listening.statistics and the UI sync status."""
    page, state = _provider(account, refresh, cached_only or local_only)
    observed = page.get("observed") or 0
    today = date.fromtimestamp(observed)
    remote = [event for t in page.get("tracks", ()) if (event := _event(t, today))]
    archive_error = False
    try:
        stamp, rows, imported = _archive(account)
    except AppError:
        stamp, rows, imported = "", [], 0
        archive_error = True
    _check(account)
    combined = [] if local_only else _combine(remote, rows)
    info = {"state": state, "observed": observed, "remote": len(remote), "imported": imported, "archive": len(rows),
            "unverified": page.get("unverified", 0) + len(page.get("tracks", ())) - len(remote),
            "archive_error": archive_error, "matched": 0 if local_only else len(remote) + len(rows) - len(combined)}
    return {"account": account, "revision": f"{stamp}:{observed}:{local_only}", "rows": combined}, info
