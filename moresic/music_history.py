"""YouTube Music listening metadata, bulk account imports and optional exports.

The music history page contains grouped plays, not a lifetime event log. Pin its
date labels to the time of the fetch. Takeout can fill in older or more precise
plays. Automatic refresh requires explicit source evidence. A listener can
also import estimated song plays from the shared account history in bulk.
"""
from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
import uuid
from bisect import bisect_left
from collections import Counter, defaultdict
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import date, timedelta

from .cache import DAY, pages
from .collection import Song, profile
from .core import DATA_DIR, AppError, fold
from .takeout import music_video_id, parse_history
from .youtube import format_track, library, track

FILE = DATA_DIR / "takeout.db"
_REFRESH = 5 * 60
_sync = threading.Lock()
_archive_lock = threading.Lock()
_loaded = None
_PREVIEW_TTL = 15 * 60
_previews: dict[str, Preview] = {}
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


def _fetch(account: str) -> list:
    raw = library.read(lambda yt: yt.get_history())
    _check(account)
    if not isinstance(raw, list):
        raise AppError("YouTube Music did not return a history page.")
    return raw


def read_page(account: str, *, verified_only: bool = False) -> dict:
    raw = _fetch(account)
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


def _grouped_play(t: dict, today: date, origin: str) -> dict:
    label = str(t.get("played") or "").strip()[:128]
    people = [a for a in t.get("people") or [] if isinstance(a, dict) and a.get("name")]
    row = {k: t.get(k) for k in ("videoId", "title", "artists", "album", "albumId", "thumb", "episode", "explicit")}
    row.update(origin=origin, label=label, length=t.get("seconds") or 0, seconds=0)
    if people:
        row.update(artist_names=[a["name"] for a in people], artist_ids=[a.get("id") or "" for a in people])
    day = _date(label, today)
    if day:
        row["date"] = day.isoformat()
    elif bounds := _window(label, today):
        row["bounds"] = bounds
    return row


def _event(t: dict, today: date) -> dict | None:
    if (not isinstance(t, dict) or t.get("verifiedMusicPlay") is not True
            or not isinstance(t.get("videoId"), str) or not t["videoId"]):
        return None
    return _grouped_play(t, today, "youtube")


def _is_song(item: dict) -> bool:
    """Filter content, not playback origin. The history feed can mix YouTube apps."""
    if (item.get("podcast") or str(item.get("browseId") or "").startswith("MPED")
            or item.get("resultType") not in (None, "", "song")):
        return False
    kind = item.get("videoType")
    if kind:
        # An explicit video, podcast or unknown type overrides album credits.
        return kind in ("MUSIC_VIDEO_TYPE_ATV", "MUSIC_VIDEO_TYPE_PRIVATELY_OWNED_TRACK")
    if item.get("resultType") == "song":
        return True
    # Some Music shelves omit videoType. Require a catalogue release AND
    # credited artists rather than guessing from the title or channel name.
    album = item.get("album")
    release = album.get("id") if isinstance(album, dict) else None
    return (isinstance(release, str) and release.startswith(("MPRE", "FEmusic_library_privately_owned_release"))
            and any(isinstance(a, dict) and a.get("name") for a in item.get("artists") or []))


def _candidate(item: dict, today: date) -> dict | None:
    """Estimate song plays, excluding explicit YouTube and conflicting sources."""
    if not isinstance(item, dict) or item.get("isAvailable") is False:
        return None
    video, title = item.get("videoId"), item.get("title")
    if (not isinstance(video, str) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", video)
            or not isinstance(title, str) or not title.strip() or title == video):
        return None
    if (item.get("header") or item.get("titleUrl")) and music_video_id(item) != video:
        return None
    try:
        if not _is_song(item):
            return None
        # A preview must not seed the shared catalogue, save provider action
        # tokens or treat a track's duration as time listened.
        formatted = format_track(item)
        for artist in formatted["people"]:
            artist["id"] = artist.get("id") or ""
        track_data = Song.model_validate({k: v for k, v in formatted.items() if v is not None}).public()
        track_data["played"] = item.get("played") if isinstance(item.get("played"), str) else ""
        return _grouped_play(track_data, today, "account")
    except (TypeError, ValueError, KeyError, AttributeError, OverflowError):
        return None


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
            db.execute("CREATE TABLE IF NOT EXISTS account_plays (profile TEXT NOT NULL, body TEXT NOT NULL)")
            db.execute("CREATE INDEX IF NOT EXISTS account_profile ON account_plays(profile)")
            db.execute("CREATE TABLE IF NOT EXISTS archive (profile TEXT PRIMARY KEY, revision TEXT, changed REAL)")
            yield db
    except (sqlite3.Error, OSError, ValueError) as error:
        raise AppError("Could not read or update the local YouTube Music history file.") from error
    finally:
        if db is not None:
            db.close()


def _changed(db, profile_id: str) -> None:
    global _loaded
    db.execute("REPLACE INTO archive VALUES (?,?,?)", (profile_id, uuid.uuid4().hex, time.time()))
    _loaded = None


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
            _changed(db, profile_id)
        _check(account)
    return {"added": added, "duplicates": len(rows) - added, "skipped": parsed["skipped"]}


def clear_archive(profile_id: str, source: str = "takeout") -> dict:
    """Remove only the chosen local import, leaving the other source intact."""
    account = _require(profile_id)
    with _archive_lock, _storage() as db:
        _check(account)
        if source == "account":
            removed = db.execute("DELETE FROM account_plays WHERE profile=?", (profile_id,)).rowcount
        elif source == "takeout":
            removed = db.execute("DELETE FROM plays WHERE profile=?", (profile_id,)).rowcount
        else:
            raise AppError("Choose an import to remove.")
        if removed:
            _changed(db, profile_id)
        _check(account)
    return {"removed": removed}


@dataclass(frozen=True)
class Archive:
    revision: str = ""
    rows: list[dict] = field(default_factory=list)
    changed: float = 0
    files: int = 0
    account_plays: list[dict] = field(default_factory=list)


def _archive(account: str) -> Archive:
    global _loaded
    if not account or not FILE.exists():
        return Archive()
    key = profile(account)
    with _archive_lock, _storage() as db:
        db.execute("BEGIN")
        status = db.execute("SELECT revision, changed FROM archive WHERE profile=?", (key,)).fetchone()
        if not status:
            return Archive()
        revision, changed = status
        version = FILE, key, revision, time.tzname, time.timezone
        if not _loaded or _loaded[0] != version:
            rows = [json.loads(body) for body, in db.execute("SELECT body FROM plays WHERE profile=?", (key,))]
            saved = [json.loads(body) for body, in db.execute("SELECT body FROM account_plays WHERE profile=?", (key,))]
            _loaded = version, Archive(revision, _combine(saved, rows), changed, len(rows), saved)
        return _loaded[1]


def _new_plays(remote: list[dict], archive: list[dict]) -> list[dict]:
    """Spend a saved occurrence only once, preferring day matches to broad groups.

    A play can move from Today to Yesterday to Last week on successive visits.
    Compare resolved dates and contained periods, never the fetch timestamp.
    Without bounds only identical undated groups can match each other.
    """
    if not archive or not remote:
        return remote
    available, periods, unknown = defaultdict(Counter), defaultdict(Counter), Counter()
    videos = {t["videoId"] for t in remote}
    for row in archive:
        video = row["videoId"]
        if video not in videos:
            continue
        if "at" in row:
            available[video][date.fromtimestamp(row["at"]).isoformat()] += 1
        elif "date" in row:
            available[video][row["date"]] += 1
        elif "bounds" in row:
            periods[video][tuple(row["bounds"])] += 1
        else:
            unknown[video, fold(row.get("label"))] += 1

    # Repeats of a song on one day take one counter, even for large imports.
    matched, ranges = set(), []
    for index, row in enumerate(remote):
        video = row["videoId"]
        if "bounds" in row:
            ranges.append(index)
            continue
        if "date" in row:
            counts, key = available[video], row["date"]
        else:
            counts, key = unknown, (video, fold(row.get("label")))
        if counts[key]:
            counts[key] -= 1
            if not counts[key]:
                del counts[key]
            matched.add(index)

    # Match the earliest closing periods first, using only dates left over.
    remaining = {}
    for index in sorted(ranges, key=lambda i: remote[i]["bounds"][1]):
        row = remote[index]
        video, (start, end) = row["videoId"], row["bounds"]
        groups = periods.get(video)
        if groups:
            prior = next((pair for pair in groups if start <= pair[0] <= pair[1] <= end), None)
            if prior:
                groups[prior] -= 1
                if not groups[prior]:
                    del groups[prior]
                matched.add(index)
                continue
        if video not in remaining:
            remaining[video] = sorted(available.get(video, ()))
        days = remaining[video]
        i = bisect_left(days, start)
        if i < len(days) and days[i] <= end:
            available[video][days[i]] -= 1
            if not available[video][days[i]]:
                days.pop(i)
            matched.add(index)
    return [row for i, row in enumerate(remote) if i not in matched]


def _combine(remote: list[dict], archive: list[dict]) -> list[dict]:
    if not archive or not remote:
        return archive or remote
    return archive + _new_plays(remote, archive)


@dataclass(frozen=True)
class Preview:
    profile: str
    revision: str
    expires: float
    rows: list[dict]


def preview_account(profile_id: str) -> dict:
    """Scan the entire available feed once. Only summary counts go to the UI."""
    account = _require(profile_id)
    raw = _fetch(account)
    today = date.today()
    eligible = [row for item in raw if (row := _candidate(item, today))]
    saved = _archive(account)
    # Deduplicate within the account import here. Cross-source overlaps are
    # resolved once in _archive so a file cannot consume a second genuine play.
    rows = _new_plays(eligible, saved.account_plays)
    token = ""
    with _archive_lock:
        _check(account)
        now = time.monotonic()
        for key in list(_previews):
            if _previews[key].expires <= now:
                del _previews[key]
        if rows:
            # Bound abandoned previews even if a tab closes mid-request.
            while len(_previews) >= 8:
                del _previews[next(iter(_previews))]
            token = uuid.uuid4().hex
            _previews[token] = Preview(profile_id, saved.revision, now + _PREVIEW_TTL, rows)
    return {"preview": token, "plays": len(rows), "songs": len({r["videoId"] for r in rows}),
            "undated": sum("date" not in r for r in rows),
            "duplicates": len(eligible) - len(rows), "skipped": len(raw) - len(eligible)}


def cancel_preview(profile_id: str, token: str) -> None:
    with _archive_lock:
        if (preview := _previews.get(token)) and preview.profile == profile_id:
            del _previews[token]


def import_account(profile_id: str, token: str) -> dict:
    """Commit all new songs atomically, with no client-supplied play data."""
    account = _require(profile_id)
    with _archive_lock:
        preview = _previews.get(token)
        if not preview or preview.profile != profile_id or preview.expires <= time.monotonic():
            raise AppError("This preview expired. Reload to check for new plays.")
        with _storage() as db:
            # Another tab may have saved or cleared plays since this preview.
            # Check the revision and append in the same write transaction.
            db.execute("BEGIN IMMEDIATE")
            _check(account)
            status = db.execute("SELECT revision FROM archive WHERE profile=?", (profile_id,)).fetchone()
            if (status[0] if status else "") != preview.revision:
                raise AppError("Your saved history changed. Reload to check for new plays.")
            db.executemany("INSERT INTO account_plays (profile, body) VALUES (?,?)",
                           ((profile_id, json.dumps(row, ensure_ascii=False)) for row in preview.rows))
            _changed(db, profile_id)
            _check(account)
        del _previews[token]
    return {"added": len(preview.rows)}


def snapshot(account: str, *, refresh=False, cached_only=False, local_only=False) -> tuple[dict, dict]:
    """Return the immutable input for listening.statistics and the UI sync status."""
    page, state = _provider(account, refresh, cached_only or local_only)
    observed = page.get("observed") or 0
    today = date.fromtimestamp(observed)
    remote = [event for t in page.get("tracks", ()) if (event := _event(t, today))]
    archive_error = False
    try:
        saved = _archive(account)
    except AppError:
        saved = Archive()
        archive_error = True
    _check(account)
    combined = [] if local_only else _combine(remote, saved.rows)
    info = {"state": state, "observed": observed, "remote": len(remote), "imported": saved.changed,
            "archive": saved.files, "account": len(saved.account_plays),
            "unverified": page.get("unverified", 0) + len(page.get("tracks", ())) - len(remote),
            "archive_error": archive_error,
            "matched": 0 if local_only else len(remote) + saved.files + len(saved.account_plays) - len(combined)}
    return {"account": account, "revision": f"{saved.revision}:{observed}:{local_only}", "rows": combined}, info
