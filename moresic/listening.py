"""Listening statistics. One pass indexes the usual ranges together.

Use local calendar days, including across clock changes. Only the device log
measures time heard. Provider history can supply plays, dates and credits.
"""

from __future__ import annotations

import heapq
import json
import math
import os
import threading
import time
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path

from .core import AppError
from .youtube import _seen_lock, library, seen, track


@dataclass(slots=True)
class Totals:
    plays: int = 0
    seconds: int = 0
    last: float = -1
    last_day: int = 0
    measured: int = 0

    def add(self, seconds: int, at: float, count: int = 1, *, day=0, measured=True) -> None:
        self.seconds += seconds
        self.plays += count
        if measured:
            self.measured += count
        if day > self.last_day or (day == self.last_day and at > self.last):
            self.last_day, self.last = day, at

    def copy(self):
        return Totals(self.plays, self.seconds, self.last, self.last_day, self.measured)

    def values(self) -> dict:
        return {"plays": self.plays, "seconds": self.seconds, "minutes": round(self.seconds / 60)}


def _streak(active: list[int], today: int) -> dict:
    length = longest = previous = 0
    for day in active:
        length = length + 1 if day == previous + 1 else 1
        longest, previous = max(longest, length), day
    return {"current": length if previous >= today - 1 else 0, "longest": longest}


def _series(first: int, today: int, daily: dict[int, Totals]) -> tuple[dict, list[dict]]:
    start, end = date.fromordinal(first), date.fromordinal(today)
    period = {"from": start.isoformat(), "to": end.isoformat(), "unit": "day"}
    if today - first < 365:
        points = [{"date": date.fromordinal(day).isoformat(), **daily.get(day, Totals()).values()}
                  for day in range(first, today + 1)]
    else:
        period["unit"] = "month"
        months = defaultdict(Totals)
        for day, total in daily.items():
            d = date.fromordinal(day)
            months[d.year, d.month].add(total.seconds, total.last, total.plays)
        points = []
        year, month = start.year, start.month
        while (year, month) <= (end.year, end.month):
            points.append({"date": date(year, month, 1).isoformat(), **months[year, month].values()})
            year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return period, points


def _names(row: dict) -> list[str]:
    # Older plays record the display byline only. New ones preserve artist names
    # containing a comma, as long as the catalogue supplied separate credits.
    names = row.get("artist_names")
    if not isinstance(names, list):
        names = (row.get("artists") or "").split(", ")
    return list(dict.fromkeys(a.strip() for a in names if isinstance(a, str) and a.strip()))


def _credits(row: dict) -> list[dict]:
    names, ids = row.get("artist_names"), row.get("artist_ids")
    if not isinstance(names, list) or not isinstance(ids, list):
        return [{"name": name} for name in _names(row)]
    return [{"name": name, "id": ids[i] if i < len(ids) and isinstance(ids[i], str) else ""}
            for i, name in enumerate(names) if isinstance(name, str) and name.strip()]


def _display(primary: dict, other: dict) -> dict:
    """Fill gaps from a second play of the same ID, keeping time and origin intact."""
    extra = {k: other[k] for k in ("title", "length", "album", "albumId", "thumb", "episode", "explicit")
             if not primary.get(k) and other.get(k)}
    if (not primary.get("artists") and other.get("artists")
            or (primary.get("artists") == other.get("artists") and not any(primary.get("artist_ids") or [])
                and any(other.get("artist_ids") or []))):
        for k in ("artists", "artist_names", "artist_ids"):
            if other.get(k):
                extra[k] = other[k]
    return {**primary, **extra} if extra else primary


def _tracks(ids: set[str], details: dict[str, dict], totals: dict[str, Totals], extended=False) -> dict[str, dict]:
    """Resolve up to 80 songs in a single pass over the in-memory library."""
    with _seen_lock:
        known = {v: seen[v] for v in ids if v in seen}
    missing = {v for v in ids - known.keys() if not extended or not details[v].get("title")}
    for playlist in library.cached_playlists():
        if not missing:
            break
        for t in playlist["tracks"]:
            if t.get("videoId") in missing:
                known[t["videoId"]] = t
                missing.remove(t["videoId"])
    out = {}
    for v in ids:
        t, row = known.get(v), details[v]
        length = row.get("length")
        if not isinstance(length, int) or not 0 < length <= 36_000:
            length = 0
        # A previous view can have put this ID in the catalogue index. For
        # imported reports, keep the current profile's own display metadata.
        if not t or t.get("title") == "Untitled" or (extended and row.get("title")):
            t = track({"videoId": v, "title": row.get("title"), "album": row.get("album"),
                       "artists": _credits(row), "duration_seconds": length,
                       "isExplicit": row.get("explicit")}, thumb=row.get("thumb"), episode=bool(row.get("episode")),
                      albumId=row.get("albumId"))
        elif row.get("artist_ids") and not any(p.get("id") for p in t.get("people") or []):
            t = {**t, "people": _credits(row)}
        stats = totals[v]
        out[v] = {**t, "setVideoId": "", "seconds": t.get("seconds") or length,
                  "episode": bool(t.get("episode") or row.get("episode")),
                  "explicit": bool(t.get("explicit") or row.get("explicit")), "plays": stats.plays,
                  "seconds_listened": stats.seconds, "last_at": stats.last if stats.last >= 0 else None}
        if extended:
            out[v].update(measured_plays=stats.measured, last_origin=row.get("origin", "local"),
                          last_date=date.fromordinal(stats.last_day).isoformat() if stats.last_day else None,
                          last_label=row.get("label") or "")
    return out


class Window:
    def __init__(self, days: int):
        self.days = days
        self.total = Totals()
        self.previous = Totals()
        self.earlier: set[str] = set()
        self.daily: dict[int, Totals] = defaultdict(Totals)
        self.hours = [Totals() for _ in range(24)]
        self.songs: dict[str, Totals] = defaultdict(Totals)
        self.artists: dict[str, Totals] = defaultdict(Totals)
        self.origins = {"local": 0, "youtube": 0, "takeout": 0}
        self.day_only = self.undated = self.undated_total = self.overlap = 0
        self.leaders = None

    def local_copy(self):
        """Keep the incremental local index immutable while merging a provider revision."""
        other = Window(self.days)
        other.total, other.previous = self.total.copy(), self.previous.copy()
        other.earlier = self.earlier.copy()
        other.hours = [t.copy() for t in self.hours]
        for name in ("daily", "songs", "artists"):
            getattr(other, name).update((k, t.copy()) for k, t in getattr(self, name).items())
        other.origins = self.origins.copy()
        return other

    def add(self, day: int, age: int, hour: int | None, at: float, seconds: int, video: str,
            artists: list[str], origin="local") -> None:
        if not day:
            self.undated_total += 1
            if self.days:
                return
            self.undated += 1
        measured = origin == "local"
        if self.days and age >= self.days:
            if age < 2 * self.days:
                self.previous.add(seconds, at, measured=measured)
                self.earlier.add(video)
            return
        self.origins[origin] = self.origins.get(origin, 0) + 1
        self.leaders = None
        self.total.add(seconds, at, measured=measured)
        if day:
            self.daily[day].add(seconds, at, measured=measured)
            if hour is None:
                self.day_only += 1
            else:
                self.hours[hour].add(seconds, at, measured=measured)
        self.songs[video].add(seconds, at, measured=measured, day=day)
        for name in artists:
            self.artists[name].add(seconds, at, measured=measured)

    def report(self, today: int, details: dict[str, dict], source=None) -> dict:
        current = {**self.total.values(), "different_songs": len(self.songs)}
        external = self.total.plays - self.origins["local"]
        rank = ("plays", "seconds") if external else ("seconds", "plays")

        def priority(t):
            return getattr(t, rank[0]), getattr(t, rank[1])

        def recency(v):
            t = self.songs[v]
            return t.last_day, t.last

        previous = delta = None
        if self.days:
            previous = {**self.previous.values(), "different_songs": len(self.earlier)}
            delta = {k: current[k] - previous[k] for k in current}
        active = sorted(self.daily)
        first = today - self.days + 1 if self.days else (active[0] if active else today)
        period, series = _series(first, today, self.daily)
        if not active and self.undated:
            period, series = {"from": None, "to": None, "unit": "day"}, []
        weekdays = [Totals() for _ in range(7)]
        for day, total in self.daily.items():
            weekdays[date.fromordinal(day).weekday()].add(total.seconds, total.last, total.plays)
        top_days = heapq.nlargest(7, active, key=lambda d: (*priority(self.daily[d]), d))
        days = [{"date": date.fromordinal(day).isoformat(), **self.daily[day].values()} for day in top_days]
        hours = [{"hour": hour, **total.values()} for hour, total in enumerate(self.hours)]
        exact = self.total.plays - self.day_only - self.undated
        peak = max(hours, key=lambda h: (h[rank[0]], h[rank[1]])) if exact else None
        if self.leaders is None:
            top = heapq.nlargest(50, self.songs, key=lambda v: (self.songs[v].plays, self.songs[v].seconds, *recency(v)))
            recent = heapq.nlargest(30, (v for v, t in self.songs.items() if t.last_day), key=recency)
            artists = heapq.nlargest(30, self.artists, key=lambda a: priority(self.artists[a]))
            self.leaders = top, recent, artists
        top, recent, artists = self.leaders
        songs = _tracks(set(top + recent), details, self.songs, extended=bool(source))
        result = {
            **current, "days": self.days, "different_artists": len(self.artists), "active_days": len(active),
            "period": period, "series": series, "previous": previous, "delta": delta, "streak": _streak(active, today),
            "hours": hours, "peak_hour": peak, "top_days": days, "best_day": days[0] if days else None,
            "weekdays": [{"weekday": i, **total.values()} for i, total in enumerate(weekdays)],
            "tracks": [songs[v] for v in top], "recent": [songs[v] for v in recent],
            "top_artists": [{"name": a, **self.artists[a].values()} for a in artists],
        }
        if source:
            result.update(source=source, rank_by=rank[0], coverage={
                **self.origins, "external": external, "overlap": self.overlap,
                "exact": exact, "day_only": self.day_only, "undated": self.undated,
                "dated": exact + self.day_only, "undated_total": self.undated_total,
                "measured": self.total.measured, "unmeasured": self.total.plays - self.total.measured,
            })
            if external:
                for a in result["top_artists"]:
                    a["measured_plays"] = self.artists[a["name"]].measured
        return result


class Index:
    def __init__(self, account: str, today: int, days: int):
        self.account, self.today = account, today
        self.windows = {n: Window(n) for n in {0, 7, 30, 365, days}}
        self.details: dict[str, dict] = {}
        self.size = self.modified = 0
        self.tail = b""
        self.latest_at, self.next_at = -1, math.inf
        # Enough to pair repeated plays without keeping a second copy of the
        # complete log (titles, artwork, artist lists, etc.) in memory.
        self.moments: list[tuple[str, int, float, int]] = []

    def ingest(self, raw: bytes, now: float) -> None:
        try:
            row = json.loads(raw)
        except (ValueError, RecursionError):
            return
        if not isinstance(row, dict) or row.get("account", self.account) != self.account:
            return
        v, at, seconds = row.get("videoId"), row.get("at"), row.get("seconds")
        if not (isinstance(v, str) and v and isinstance(row.get("artists") or "", str)
                and isinstance(row.get("title") or "", str) and type(at) in (int, float) and 0 <= at
                and type(seconds) in (int, float) and 0 <= seconds <= 36_000):
            return
        if at > now:
            self.next_at = min(self.next_at, at)
            return
        try:
            when = datetime.fromtimestamp(at)
        except (ValueError, OverflowError, OSError):
            return
        day = when.toordinal()
        if v not in self.details or self.details[v]["at"] <= at:
            self.details[v] = row
        self.latest_at = max(at, self.latest_at)
        self.moments.append((v, day, at, int(seconds)))
        names = _names(row)
        for window in self.windows.values():
            window.add(day, self.today - day, when.hour, int(at), int(seconds), v, names)


@dataclass(slots=True)
class Event:
    row: dict
    day: int        # ordinal, zero for an undated event
    at: float       # -1 for an unknown time of day
    hour: int | None


def _overlap(local: Index, events: list[Event]) -> set[int]:
    """Pair a provider entry with at most one device play of this ID on this day.

    The device records a finish time. A provider can record the start or a
    point during playback. Allow 45 s of clock/reporting skew on either side.
    First match exact events, assigning the eligible interval that ends soonest.
    Use residual counts for day-only events, then trustworthy date ranges.
    A label with no bounds cannot identify a duplicate.
    """
    intervals = defaultdict(list)
    for v, day, finish, heard in local.moments:
        intervals[v, day].append((finish - heard - 45, finish + 45))
    by_day, ranges = defaultdict(list), defaultdict(list)
    for i, event in enumerate(events):
        key = event.row["videoId"], event.day
        if key in intervals:
            by_day[key].append(i)
        elif not event.day and (bounds := event.row.get("bounds")):
            try:
                start, end = (date.fromisoformat(d).toordinal() for d in bounds)
            except (TypeError, ValueError):
                continue
            if start <= end:
                ranges[key[0]].append((start, end, i))
    matched = set()
    residual = defaultdict(list)
    for key, windows in intervals.items():
        v, day = key
        if key not in by_day:
            if v in ranges:
                residual[v].append((day, len(windows)))
            continue
        indices = by_day[key]
        remaining = len(windows)
        windows.sort(reverse=True)
        ends = []
        for at, i in sorted((events[i].at, i) for i in indices if events[i].hour is not None):
            while windows and windows[-1][0] <= at:
                heapq.heappush(ends, windows.pop()[1])
            while ends and ends[0] < at:
                heapq.heappop(ends)
            if ends:
                heapq.heappop(ends)
                matched.add(i)
                remaining -= 1
        for i in indices:
            if not remaining:
                break
            if events[i].hour is None:
                matched.add(i)
                remaining -= 1
        if remaining and v in ranges:
            residual[v].append((day, remaining))
    # Assign a remaining day to the narrowest closing interval first. These
    # entries are still undated for every chart and limited-period report.
    for v, available in residual.items():
        periods = sorted(ranges[v], reverse=True)
        pending = []
        for day, count in sorted(available):
            while periods and periods[-1][0] <= day:
                _, end, i = periods.pop()
                heapq.heappush(pending, (end, i))
            while pending and pending[0][0] < day:
                heapq.heappop(pending)
            for _ in range(min(count, len(pending))):
                matched.add(heapq.heappop(pending)[1])
    return matched


class History:
    """A provider revision can be reused across sources, periods and local appends."""

    def __init__(self, account, today, now, rows):
        self.account, self.today = account, today
        self.latest_at, self.next_at = -1, math.inf
        self.events: list[Event] = []
        self.views = {}
        for row in rows:
            if (not isinstance(row, dict) or row.get("account", account) != account
                    or not isinstance(row.get("videoId"), str) or not row["videoId"]
                    or row.get("origin") not in ("youtube", "account", "takeout")
                    or not isinstance(row.get("artists") or "", str) or not isinstance(row.get("title") or "", str)):
                continue
            at, label = row.get("at"), row.get("date")
            try:
                if at is not None:
                    if type(at) not in (int, float) or not 0 <= at < math.inf:
                        continue
                    if at > now:
                        self.next_at = min(at, self.next_at)
                        continue
                    when = datetime.fromtimestamp(at)
                    event = Event(row, when.toordinal(), at, when.hour)
                    self.latest_at = max(self.latest_at, at)
                elif label:
                    day = date.fromisoformat(label).toordinal()
                    if day > today:
                        continue
                    event = Event(row, day, -1, None)
                else:
                    event = Event(row, 0, -1, None)
            except (ValueError, TypeError, OverflowError, OSError):
                continue
            self.events.append(event)

    def view(self, days: int, local: Index | None) -> Index:
        combine = bool(local and local.moments)
        revision = (local, local.size, local.modified) if combine else None
        saved, previous = self.views.get(combine, (None, None))
        if previous and saved == revision and days in previous.windows:
            return previous
        result = Index(self.account, self.today, days)
        if combine:
            result.windows = {n: w.local_copy() for n, w in local.windows.items()}
            result.details = local.details.copy()
            matched = _overlap(local, self.events)
        else:
            matched = set()
        all_time = result.windows[0]
        for i, event in enumerate(self.events):
            row, day, at = event.row, event.day, event.at
            v = row["videoId"]
            age = self.today - day
            if i in matched:
                result.details[v] = _display(result.details[v], row)
                for window in result.windows.values():
                    if not window.days or age < window.days:
                        window.overlap += 1
                continue
            prior = all_time.songs.get(v)
            if prior is None:
                result.details[v] = row
            elif (day, at) > (prior.last_day, prior.last):
                result.details[v] = _display(row, result.details[v])
            else:
                result.details[v] = _display(result.details[v], row)
            artists = _names(row)
            for window in result.windows.values():
                # Video length and watch history never supply time heard.
                window.add(day, age, event.hour, at, 0, v, artists, row["origin"])
        self.views[combine] = revision, result
        return result


_lock = threading.Lock()
_cache: tuple[tuple, Index] | None = None
_history: tuple[tuple, History] | None = None


def _local(path: Path, days: int, now: float, account: str, today: int, key: tuple) -> Index:
    """Rebuild on account changes, local midnight, file replacement or truncation.
    For ordinary appends only the new bytes need parsing.
    """
    global _cache
    try:
        with path.open("rb") as f:
            info = os.fstat(f.fileno())
            key = (*key, info.st_dev, info.st_ino)
            previous = _cache[1] if _cache and _cache[0] == key else None
            if previous and days in previous.windows and previous.latest_at <= now < previous.next_at:
                if (info.st_size, info.st_mtime_ns) == (previous.size, previous.modified):
                    return previous
                # A longer file can still be a replacement. Verify the end of
                # the old log and retry an unfinished line on the next append.
                f.seek(max(0, previous.size - len(previous.tail)))
                if (info.st_size <= previous.size or not previous.tail.endswith(b"\n")
                        or f.read(len(previous.tail)) != previous.tail):
                    previous = None
            else:
                previous = None
            index = previous or Index(account, today, days)
            _cache = None
            f.seek(index.size)
            for line in f:
                index.ingest(line, now)
            index.size = f.tell()
            f.seek(max(0, index.size - 128))
            index.tail = f.read(128)
            index.modified = info.st_mtime_ns
            _cache = key, index
            return index
    except OSError:
        _cache = None
        return Index(account, today, days)


def statistics(path: Path, days: int, now: float, *, history=None, source="all") -> dict:
    """The provider owns revision changes, including edits to dates and credits."""
    global _history
    account, today = library.account_key, date.fromtimestamp(now).toordinal()
    if not 0 <= days < today:
        raise AppError("Use a positive number of days, or zero for all time.")
    if source not in ("all", "youtube", "local"):
        raise AppError("Choose all, YouTube Music or Moresic history.")
    key = account, today, time.tzname, time.timezone, path
    with _lock:
        if history is not None and history.get("account", account) != account:
            raise AppError("Your account changed. Open your listening history again.")
        index = None if source == "youtube" else _local(path, days, now, account, today, key)
        if source != "local" and (history is not None or source == "youtube"):
            rows = (history or {}).get("rows", [])
            revision = (history or {}).get("revision")
            version = (*key, revision, len(rows))
            external = _history[1] if revision and _history and _history[0] == version else None
            if not external or not external.latest_at <= now < external.next_at:
                _history = None
                external = History(account, today, now, rows)
                _history = version, external
            if external.events or index is None:
                index = external.view(days, index)
        if library.account_key != account:
            raise AppError("Your account changed. Open your listening history again.")
        extended = history is not None or source == "youtube"
        result = index.windows[days].report(today, index.details, source if extended else None)
        if library.account_key != account:
            raise AppError("Your account changed. Open your listening history again.")
        return result
