"""Personal discovery. The only network input is YouTube Music's catalogue metadata.

Keep candidate lists, never a finished mix. Every request reconsiders the current
queue, recent listening and explicit feedback, including when the app is offline.
"""

from __future__ import annotations

import hashlib
import heapq
import json
import math
import random
import re
import threading
import time
import unicodedata
from collections import Counter, defaultdict, deque
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from functools import lru_cache
from itertools import islice
from pathlib import Path

from . import collection
from .cache import DAY, HOUR, pages
from .core import DATA_DIR, AppError, Cancelled, fold, load_json, save_json
from .youtube import _seen_lock, library, remember, seen, track

# An answer here can outlive a playlist, a login and the feedback tokens on a
# track. Keep only the stable fields needed to display and play the song.
_FIELDS = ("videoId", "title", "artists", "people", "album", "albumId", "duration", "seconds", "thumb",
           "available", "explicit", "video", "episode", "like", "inLibrary")


def _public(t: dict) -> dict:
    return {k: t[k] for k in _FIELDS if k in t}


def _music(t: dict) -> bool:
    return bool(isinstance(t, dict) and isinstance(t.get("videoId"), str) and t["videoId"]
                and isinstance(t.get("title"), str) and t["title"] and t["title"] != "Untitled"
                and not t.get("episode") and t.get("available") is not False)


# ---- Local controls ------------------------------------------------------------

_lock = threading.RLock()
_skips: dict[tuple[str, str], tuple[float, dict]] = {}


def _path(account: str) -> Path:
    key = hashlib.sha256(account.encode()).hexdigest()[:24] if account else "guest"
    return DATA_DIR / f"recommendations-{key}.json"


def _preferences(account: str) -> dict:
    saved = load_json(_path(account), {})
    data = {}
    for key in ("hide", "more", "ratings"):
        group = saved.get(key) if isinstance(saved, dict) else None
        data[key] = {v: t for v, t in group.items() if isinstance(t, dict) and t.get("videoId") == v} if isinstance(group, dict) else {}
    artists = saved.get("artists") if isinstance(saved, dict) else None
    data["artists"] = {k: {"name": x["name"], "id": x.get("id", "")} for k, x in artists.items()
                       if isinstance(x, dict) and isinstance(x.get("name"), str) and x["name"].strip()
                       and isinstance(x.get("id", ""), str)} if isinstance(artists, dict) else {}
    return data


@lru_cache(maxsize=16_384)
def _artist_name(text: str) -> str:
    # A conservative fallback only. Never remove accents or meaningful
    # punctuation from a name used for a persistent exclusion.
    name = " ".join(unicodedata.normalize("NFKC", text).lower().split())
    return re.sub(" [-–—] topic$", "", name)


def _credits(song: dict):
    if song.get("kind") == "artist":
        yield song.get("title"), song.get("id")
        return
    people = song.get("people") or []
    # An old queue can have a single synthesized credit containing the
    # comma-separated display string. Real credit IDs take priority.
    if people and not (len(people) == 1 and isinstance(people[0], dict) and
                       not people[0].get("id") and ", " in str(people[0].get("name", ""))):
        for person in people:
            if isinstance(person, dict):
                yield person.get("name"), person.get("id")
        return
    for name in song.get("artist_names") or str(song.get("artists") or "").split(", "):
        yield name, ""


@dataclass(frozen=True, slots=True)
class _ArtistIndex:
    ids: frozenset
    names: frozenset
    no_id: frozenset

    @classmethod
    def build(cls, credits, *, known=False):
        ids, identified, anonymous = set(), set(), set()
        for name, artist_id in credits:
            name = _artist_name(name) if isinstance(name, str) else ""
            if isinstance(artist_id, str) and artist_id:
                ids.add(artist_id)
                if name:
                    identified.add(name)
            elif name:
                anonymous.add(name)
        # A legacy row without IDs must not turn two documented namesakes
        # into one artist. A deliberate name-only hide still applies broadly.
        if known:
            anonymous.difference_update(identified)
        return cls(frozenset(ids), frozenset(identified | anonymous), frozenset(anonymous))

    @classmethod
    def hidden(cls, prefs):
        return cls.build((a["name"], a.get("id")) for a in prefs.get("artists", {}).values())

    def matches(self, name, artist_id) -> bool:
        if isinstance(artist_id, str) and artist_id and artist_id in self.ids:
            return True
        return isinstance(name, str) and _artist_name(name) in (self.no_id if artist_id else self.names)

    def __call__(self, song: dict) -> bool:
        if not self.names and not self.ids:
            return False
        for name, artist_id in _credits(song):
            if self.matches(name, artist_id):
                return True
        return False


def feedback() -> dict:
    with _lock:
        saved = _preferences(library.account_key)
    return {name: list(reversed(saved[key].values()))
            for key, name in (("hide", "hidden"), ("more", "more"), ("artists", "hidden_artists"))}


def respond_artist(signal: str, artist: str, artist_id: str, video_id: str = "", *, account: str | None = None) -> dict:
    """Hide a credit locally. A guest credit can be hidden independently of the lead."""
    name, ident = " ".join(artist.split()), artist_id.strip()
    if not name or len(name) > 512 or len(ident) > 256:
        raise AppError("Choose an artist from the song credits.")
    if account is None:
        account = library.account_key
    key = "id:" + ident if ident else "name:" + _artist_name(name)
    with _lock:
        if account != library.account_key:
            raise AppError("Your account changed. Open the song again.")
        saved = _preferences(account)
        group = saved["artists"]
        group.pop(key, None)
        if signal == "hide_artist":
            group[key] = {"name": name, "id": ident}
        save_json(_path(account), saved)
    _invalidate_profile()
    pages.spoil(("get_home", "get_related", "get_playlist_suggestions"))
    return {"video_id": video_id, "signal": signal, "artist": name, "artist_id": ident,
            "hidden": len(saved["hide"]), "hidden_artists": len(group)}


def respond(video_id: str, signal: str, song: dict | None, *, account: str | None = None) -> dict:
    """A skip wears off this session. An explicit request lasts until undone."""
    if account is None:
        account = library.account_key
    with _lock:
        if account != library.account_key:
            raise AppError("Your account changed. Open the song again.")
        saved = _preferences(account)
        song = song or saved["more"].get(video_id) or saved["hide"].get(video_id)
        if signal != "undo" and not (song and song.get("title") and song["title"] != "Untitled"):
            raise AppError("Open the song first so Moresic can remember its name.")
        key = (account, video_id)
        _skips.pop(key, None)
        if signal == "skip":
            _skips[key] = (time.time(), _public(song or {}))
            while len(_skips) > 200:
                _skips.pop(next(iter(_skips)))
        else:
            saved["more"].pop(video_id, None)
            saved["hide"].pop(video_id, None)
            if signal != "undo":
                saved[signal][video_id] = _public(song or {})
            save_json(_path(account), saved)
    if signal != "skip":
        _invalidate_profile()
        pages.spoil(("get_home", "get_related", "get_playlist_suggestions"))
    return {"video_id": video_id, "signal": signal, "hidden": len(saved["hide"])}


def rated(songs: list[dict], value: str, liked_before: list[dict] | None = None) -> None:
    """Radio metadata can report both dislikes and neutral ratings as INDIFFERENT.
    Keep recent direct ratings authoritative while the library refreshes.
    """
    account = library.account_key
    with _lock:
        saved = _preferences(account)
        ratings = saved["ratings"]
        now = time.time()
        for t in songs:
            v = t["videoId"]
            if value == "LIKE":
                _skips.pop((account, v), None)
            ratings.pop(v, None)
            ratings[v] = {**_public(t), "like": value, "at": now}
        saved["ratings"] = dict(list(ratings.items())[-2000:])
        try:
            save_json(_path(account), saved)
        except OSError:
            pass  # YouTube already committed this rating.
        # library.rate correctly invalidates the *full* LM playlist. Retain
        # a bounded, updated sample so the rest of the listener's taste does
        # not disappear from a mix as soon as they rate one track.
        key = pages.key(account, "discovery_likes", {})
        if liked_before is None:
            sample = pages.get(key)
            liked_before = sample[0] if sample and sample[1] < HOUR else []
        changed = {t["videoId"] for t in songs}
        keep = (t for t in liked_before if t.get("videoId") not in changed)
        pages.put(key, "discovery_likes", [_public(t) for t in islice(keep, 300)])
    _invalidate_profile()


def replayed(video_id: str, seconds: int, length: int, account: str) -> None:
    """Coming back to finish a song reverses an accidental early skip."""
    if length > 0 and seconds >= length * 0.8:
        with _lock:
            _skips.pop((account, video_id), None)


# ---- Listening evidence --------------------------------------------------------

_LATIN = re.compile("[À-ɏḀ-ỿ]+")
_BRACKETS = re.compile(r"[(\[【]([^()\[\]【】]+)[)\]】]")
_PARTS = re.compile(r"\s+[-–—|]\s+")
_CREDIT = re.compile(r"^(?:feat(?:uring)?|ft)\b")
_LABEL = re.compile(
    r"(?:(?:official|oficial|original|full|music|audio|video|visuali[sz]er|explicit|videoclipe|"
    r"videoclip|mv|pv|m/v|ost|hd|hq|4k|deluxe|remaster(?:ed)?|remasterizad[ao]|"
    r"公式|公式動画|官方音樂錄影帶|官方完整版mv|뮤직비디오|20\d\d|19\d\d)(?:\s+|$))+"
)
# Recognize editions only in annotations. A word in the title itself, such
# as 'Live' or 'Cover', says very little about the type of recording.
_EDITION = re.compile(
    r"(?P<live>live|ao vivo|en vivo|en directo|unplugged|ライブ|现场版|現場版|라이브)(?:\s+(?:at|from|in|on|em|en|no|na|de|do|da|\d).*| version)?"
    r"|(?P<acoustic>acoustic|acustic[ao]|acoustique|acustic[ao] ao vivo|アコースティック)(?: version)?"
    r"|(?P<remix>(?:.*\s)?(?:remix|mix|edit|mashup))"
    r"|(?P<instrumental>instrumental|instrumental version|off vocal|伴奏)"
    r"|(?P<lyrics>(?:official )?(?:lyric[s]?|letra|paroles|歌詞|歌词|가사)(?: video| oficial)?)"
    r"|(?P<altered>sped up|speed up|slowed|nightcore|8d|bass boosted|slowed down)(?:\s+.*)?"
    r"|(?P<cover>karaoke|cover|カラオケ|翻唱)(?:\s+by\s+.*)?"
    r"|(?P<version>(?:.+ )?(?:version|versao|demo))"
)


def _label(text: str) -> str:
    """Keep kana voicing marks, Indic vowels and other meaningful distinctions."""
    if not text.isascii():
        text = _LATIN.sub(lambda m: fold(m[0]), unicodedata.normalize("NFKC", text))
    return " ".join(text.casefold().split())


@lru_cache(maxsize=32_768)
def _artist(text: str) -> str:
    value = _label(text)
    return re.sub(r"(?:\s*[-–—]\s*topic|\s*vevo)$", "", value) or value


@lru_cache(maxsize=65_536)
def _edition(title: str, lead: str) -> tuple[str, str]:
    """Group alternate uploads without swallowing subtitles of distinct works."""
    text, style = _label(title), ""

    def annotation(value: str) -> bool:
        nonlocal style
        value = value.strip()
        if match := _EDITION.fullmatch(value):
            style = match.lastgroup
            return True
        return bool(_CREDIT.match(value) or (not value.isdigit() and _LABEL.fullmatch(value)))

    text = _BRACKETS.sub(lambda m: "" if annotation(m[1]) else m[0], text)
    parts = _PARTS.split(text.strip())
    if len(parts) > 1 and parts[0] == lead:
        parts.pop(0)
    while len(parts) > 1 and annotation(parts[-1]):
        parts.pop()
    text = " ".join(parts)
    if text.endswith((" lyrics", " lyric video")):
        style = "lyrics"
    text = re.sub(r"\s+(?:feat\.?|ft\.?)\s+.*|\s+(?:official )?(?:music video|audio|lyric video|lyrics?|visuali[sz]er)$", "", text.strip())
    if text.isascii():
        key = " ".join(re.findall(r"\w+", text))
    else:
        key = " ".join("".join(c if c.isalnum() or unicodedata.category(c).startswith("M") else " " for c in text).split())
    return key or _label(title), style


def _recording(title: str, lead: str) -> tuple[str, str]:
    return lead, _edition(title, lead)[0]


def _people(t: dict) -> tuple[str, ...]:
    names = [p["name"] for p in t.get("people") or [] if isinstance(p, dict) and isinstance(p.get("name"), str)]
    return tuple(dict.fromkeys(_artist(n) for n in (names or str(t.get("artists") or "").split(", ")) if n))


def _key(t: dict) -> tuple[str, str]:
    names = _people(t)
    return _recording(t.get("title") or "", names[0]) if names else ("", t["videoId"])


def _number(value) -> float:
    return float(value) if isinstance(value, (int, float)) and 0 < value < 1e12 else 0


def _listens(path: Path, account: str):
    """Only read the tail, even for a listening log spanning many years."""
    try:
        with path.open("rb") as file:
            file.seek(max(0, file.seek(0, 2) - 3_000_000))
            for line in file:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                # Older rows belong to the device. New rows are scoped to the active account.
                if (_music(row) and row.get("account", account) == account
                        and isinstance(row.get("artists") or "", str) and _number(row.get("seconds")) > 0):
                    yield row
    except OSError:
        return


@dataclass(slots=True)
class Song:
    track: dict
    people: tuple = field(init=False)
    key: tuple = field(init=False)
    homes: list[str] = field(default_factory=list)
    liked: bool = False
    boost: bool = False
    saved: str = ""
    history: float = 0
    played: float = 0
    last: float = 0
    plays: int = 0
    weight: float = 0

    def __post_init__(self):
        self.people = _people(self.track)
        self.key = _recording(self.track["title"], self.people[0]) if self.people else ("", self.track["videoId"])


class Profile:
    """One snapshot per account/library/log revision, shared by radio and discovery."""

    def __init__(self, account: str, playlists: list[dict], log: Path, history: list[dict], prefs: dict, now: float,
                 saved: list[dict] | tuple = ()):
        self.account = account
        self.songs: dict[str, Song] = {}
        self.known: dict[tuple, Song] = {}
        self.alternates: dict[tuple, list[Song]] = {}
        self.artists: Counter = Counter()
        self.positive: Counter = Counter()
        self.lists = {p["id"]: p for p in playlists if p.get("id") != "SE"}
        self.hidden = len(prefs["hide"])
        self.artist_hidden = _ArtistIndex.hidden(prefs)
        self.blocked = set(prefs["hide"])
        self.unplayable = set()
        self.blocked_keys = {_key(t) for t in prefs["hide"].values()}
        self.ratings = {v: t["like"] for v, t in prefs["ratings"].items()
                        if "like" in t and now - _number(t.get("at")) < 30 * DAY}

        def get(t: dict) -> Song | None:
            if isinstance(t, dict) and t.get("videoId") and (t.get("available") is False or t.get("episode")):
                self.blocked.add(t["videoId"])
                self.unplayable.add(t["videoId"])
            if not _music(t):
                return None
            v = t["videoId"]
            if self.artist_hidden(t):
                self.blocked.add(v)
                self.unplayable.add(v)
                return None
            rating = self.ratings.get(v, t.get("like"))
            if rating == "DISLIKE":
                self.blocked.add(v)
                self.blocked_keys.add(_key(t))
                return None
            if v not in self.songs:
                self.songs[v] = Song(t if rating == t.get("like") else {**t, "like": rating})
            s = self.songs[v]
            if t.get("explicit") and not s.track.get("explicit"):
                s.track = {**s.track, "explicit": True}
            s.liked |= rating == "LIKE"
            return s

        for playlist, page in self.lists.items():
            for t in page["tracks"]:
                if playlist == "LM" and self.ratings.get(t.get("videoId")) == "INDIFFERENT":
                    continue
                if (s := get(t)) and playlist not in s.homes:
                    s.homes.append(playlist)
                    if playlist == "LM" and t["videoId"] not in self.ratings:
                        s.liked = True
        for i, t in enumerate(history[:200]):
            if s := get(t):
                s.history = max(s.history, 1.1 / (1 + i / 16))
        for v, rating in self.ratings.items():
            if rating != "INDIFFERENT":
                get(prefs["ratings"][v])
        for t in prefs["more"].values():
            if s := get(t):
                s.boost = True
        # Saving a session may include automatic suggestions the listener
        # never chose. Count only explicit bookmarks and Listen later saves,
        # once per song even when there are many bookmarks or both kinds.
        for t in saved[:500]:
            if t.get("savedAs") in ("moment", "later") and (s := get(t)):
                if not s.saved or "moment" in t.get("savedKinds", ()):
                    s.saved = "moment" if "moment" in t.get("savedKinds", ()) else t["savedAs"]
        for row in _listens(log, account):
            v = row["videoId"]
            length = _number(row.get("length"))
            # 'seconds' in the log means time heard, not the length of the recording.
            if v not in self.songs:
                t = {k: row.get(k) for k in ("videoId", "title", "artists", "album", "thumb", "explicit")}
                names = row.get("artist_names")
                artist_ids = row.get("artist_ids")
                people = [{"name": n, "id": artist_ids[i] if isinstance(artist_ids, list) and i < len(artist_ids)
                           and isinstance(artist_ids[i], str) else ""} for i, n in enumerate(names)
                          if isinstance(n, str) and n] if isinstance(names, list) else []
                get({**t, "artists": t["artists"] or "", "people": people, "seconds": int(length),
                     "duration": "", "available": True})
            if s := self.songs.get(v):
                if row.get("explicit") and not s.track.get("explicit"):
                    s.track = {**s.track, "explicit": True}
                length = length or _number(s.track.get("seconds"))
                heard = _number(row["seconds"])
                completion = min(heard / length, 1) if length > 0 else min(heard / 180, 0.85)
                at = min(now, _number(row.get("at")))
                decay = 0.12 + 0.88 * 2 ** ((at - now) / (28 * DAY))
                s.played += decay * (0.12 + 1.6 * completion ** 1.5)
                s.plays += 1
                s.last = max(at, s.last)

        # Bound the influence of a single repeat or a huge imported list.
        self.negative = Counter(key[0] for key in self.blocked_keys if key[0])
        for v, s in self.songs.items():
            if v in self.blocked or s.key in self.blocked_keys:
                continue
            evidence = 1.8 * s.liked + 3.7 * s.boost + min(3.5, 1.6 * math.log1p(s.played)) + s.history
            owned = any(self.lists[p].get("owned") for p in s.homes)
            save_weight = {"moment": 0.38, "later": 0.22}.get(s.saved, 0.0)
            s.weight = evidence + min(1, len(s.homes) * 0.25) + 0.45 * owned + save_weight
            if s.liked and s.track.get("like") != "LIKE":
                s.track = {**s.track, "like": "LIKE"}
            best = self.known.get(s.key)
            if best is not None:
                self.alternates.setdefault(s.key, []).append(best if best.weight < s.weight else s)
            if best is None or best.weight < s.weight:
                self.known[s.key] = s
            for i, name in enumerate(s.people):
                self.artists[name] += (evidence + save_weight + 0.09 * bool(s.homes)) / (1 + i)
                if evidence:
                    self.positive[name] += evidence / (1 + i)
        self.pool = list(self.known.values())
        self.known_artist = _ArtistIndex.build(
            (credit for v, s in self.songs.items() if v not in self.blocked and s.key not in self.blocked_keys
             for credit in _credits(s.track)), known=True)
        for name in self.artists:
            # A discography in one giant imported list is weaker evidence
            # than active listening, a rating or a request for similar songs.
            self.artists[name] = min(self.artists[name], self.positive[name] + 0.75)
        self.favorites = heapq.nlargest(240, self.pool, key=lambda s: s.weight)
        self.recent = heapq.nlargest(4, (s for s in self.pool if s.last), key=lambda s: s.last)
        self.diverse = []
        if len(self.pool) > 1200:
            # Keep small artists represented even when a single artist owns
            # nearly the entire collection. Sample from this list at query time.
            by_lead = {}
            for s in self.pool:
                lead = s.key[0]
                if lead and (lead not in by_lead or by_lead[lead].weight < s.weight):
                    by_lead[lead] = s
            self.diverse = list(by_lead.values())


_profile_lock = threading.Lock()
_snapshot: tuple[tuple, Profile] | None = None


def _invalidate_profile() -> None:
    global _snapshot
    # Filesystems with coarse timestamps may give two rapid edits of the
    # same size identical file stamps. Local controls must be immediate.
    with _profile_lock:
        _snapshot = None


def _stamp(path: Path):
    try:
        info = path.stat()
        return info.st_mtime_ns, info.st_size
    except OSError:
        return None


def profile(log: Path) -> Profile:
    global _snapshot
    account = library.account_key
    cached = pages.get(pages.key(account, "get_history", {}))
    history = list(filter(_music, cached[0].get("tracks", []))) if cached and cached[1] < 7 * DAY else []
    sample = pages.get(pages.key(account, "discovery_likes", {})) if account and not library.is_cached("LM") else None
    likes = sample[0] if sample and sample[1] < HOUR else None
    now = time.time()
    revision = collection.stamp(account)
    # The same set of IDs can arrive with corrected explicit flags, credits
    # or ratings. Ignore volatile upstream tokens when comparing snapshots.
    stamp = (account, library.version, log, _stamp(log), _stamp(_path(account)), revision, int(now // 300),
             tuple(_public(t) for t in history[:200]),
             tuple(_public(t) for t in likes) if likes is not None else None)
    with _profile_lock:
        if not _snapshot or _snapshot[0] != stamp:
            lists = library.cached_playlists()
            if likes is not None and not any(p["id"] == "LM" for p in lists):
                lists.append({"id": "LM", "title": "Liked Music", "tracks": likes})
            saved = collection.saved_tracks(account, queues=False) if revision > 0 else []
            _snapshot = stamp, Profile(account, lists, log, history, _preferences(account), now, saved)
        if account != library.account_key:
            raise AppError("Your account changed. Open the mix again.")
        return _snapshot[1]


# ---- Candidate ranking ---------------------------------------------------------

@dataclass(slots=True)
class Pick:
    song: Song
    score: float
    reason: str
    source: str
    fresh: bool

    def result(self) -> dict:
        return {**_public(self.song.track), "setVideoId": "", "reason": self.reason,
                "fresh": self.fresh, "feedback": "more" if self.song.boost else ""}


class Ranker:
    """Score relevance once. At each position trade off relevance, variety and novelty."""

    def __init__(self, profile: Profile, mode="mix", variation=0, exclude_ids=(), video_id="", playlist=(), clean=False):
        self.p = profile
        self.now = time.time()
        self.mode = mode
        self.clean = clean
        self.variation = variation
        # Same account/day/variation yields a stable order across reloads and Python processes.
        self.rng = random.Random(f"{int(self.now // DAY)}|{variation}|{video_id}|{profile.account}")
        self.blocked = set(profile.blocked)
        self.unplayable = set(profile.unplayable)
        self.blocked_keys = set(profile.blocked_keys)
        self.queue = [s.key[0] for s in reversed(profile.recent) if s.key[0] and self.now - s.last < HOUR]
        self.skipped: Counter = Counter()
        self.candidates: dict[tuple, Pick] = {}
        self.sources: list[str] = []
        self.seeds: list[Song] = []
        self.context: Counter = Counter()
        self.seed_artists: _ArtistIndex | None = None
        self.neighbors: dict[str, str] = {}
        self.homes: set[str] = set()
        self.albums: set[str] = set()
        self.styles: set[str] = set()
        with _lock:
            for (account, v), (at, t) in _skips.items():
                if account == profile.account and self.now - at < 3 * HOUR:
                    self.blocked.add(v)
                    self.blocked_keys.add(_key(t))
                    for name in _people(t):
                        self.skipped[name] += 2 ** ((at - self.now) / 2700)
        self.muted = set(self.blocked_keys)  # Excluded songs may still guide a station. Dismissed songs never do.
        self.blocked.update(exclude_ids)
        ids = list(dict.fromkeys(reversed(exclude_ids[-500:])))[::-1]
        if video_id and video_id not in ids:
            ids.append(video_id)
        with _seen_lock:
            known = {v: seen.get(v) for v in ids}
        for v in ids:
            self.blocked.add(v)
            t = profile.songs[v].track if v in profile.songs else known.get(v)
            if t:
                key = _key(t)
                self.blocked_keys.add(key)
                if key[0] and (not self.queue or self.queue[-1] != key[0]):
                    self.queue.append(key[0])
        self.video_id = video_id
        self.queue = self.queue[-4:]
        for t in playlist:
            if t.get("videoId"):
                self.blocked.add(t["videoId"])
                self.blocked_keys.add(_key(t))
                if not profile.artist_hidden(t):
                    self.context.update(_people(t))

    def use(self, s: Song) -> None:
        self.seeds.append(s)
        self.context.update(s.people)
        self.seed_artists = _ArtistIndex.build(
            (credit for seed in self.seeds for credit in _credits(seed.track)), known=True)
        if style := _edition(s.track["title"], s.key[0])[1]:
            self.styles.add(style)
        # Co-occurrence in smaller playlists connects artists the listener
        # groups together, including songs outside the library by those artists.
        lists = sorted((p for p in s.homes if p != "LM"), key=lambda p: len(self.p.lists[p]["tracks"]))
        for p in lists[:5]:
            songs = self.p.lists[p]["tracks"]
            if p in self.homes or len(songs) > 400:
                continue
            self.homes.add(p)
            for t in songs:
                neighbor = self.p.songs.get(t.get("videoId"))
                if neighbor and neighbor.key[0] and neighbor.key[0] not in s.people and neighbor.key not in self.blocked_keys:
                    self.neighbors.setdefault(neighbor.key[0], p)
        if album := s.track.get("albumId"):
            self.albums.add(album)

    def choose_seeds(self, station=()) -> list[str]:
        if self.video_id:
            s = self.p.songs.get(self.video_id)
            if not s:
                t = next((t for t in station if t.get("videoId") == self.video_id), None) or library.known_track(self.video_id)
                if _music(t):
                    s = Song(t)
            if s and self.p.artist_hidden(s.track):
                return []
            if s:
                self.use(s)
                self.blocked_keys.add(s.key)
                if s.key[0] and s.key[0] not in self.queue:
                    self.queue = self.queue[-3:] + [s.key[0]]
            return [self.video_id]
        # A direct request for more, completed listens and a recent session guide
        # the stations. The second station comes from a different artist.
        sample_pool = self.p.diverse or self.p.pool
        samples = self.rng.sample(sample_pool, min(50, len(sample_pool)))
        pool = {s.key: s for s in self.p.favorites + self.p.recent + samples}

        def strength(s: Song) -> float:
            recent = 1.4 * math.exp((s.last - self.now) / (3 * HOUR)) if s.last else 0
            avoid = self.skipped[s.key[0]] + 0.8 * (s.key in self.blocked_keys)
            return s.weight + recent - avoid + self.rng.random() * (2.2 if self.variation else 1.1)

        for item in sorted(pool.values(), key=strength, reverse=True):
            s = self._version(item)
            if not s or s.key in self.muted:
                continue
            if any(s.key[0] == other.key[0] for other in self.seeds):
                continue
            self.use(s)
            if len(self.seeds) == 2:
                break
        return [s.track["videoId"] for s in self.seeds]

    def _version(self, s: Song) -> Song | None:
        """An unavailable upload should not bury a separate playable recording."""
        if s.track["videoId"] not in self.unplayable and not (self.clean and s.track.get("explicit")):
            return s
        return max((other for other in self.p.alternates.get(s.key, ())
                    if other.track["videoId"] not in self.unplayable and not (self.clean and other.track.get("explicit"))),
                   key=lambda other: other.weight, default=None)

    def _connected(self, s: Song) -> bool:
        if (s.track.get("albumId") in self.albums or s.key[0] in self.neighbors
                or (self.homes and self.homes.intersection(s.homes))):
            return True
        overlap = any(a in self.context for a in s.people)
        if not self.seed_artists:
            return overlap
        # Compare explicit channel IDs when available. Distinct namesakes
        # should not establish a link and a renamed channel still can.
        if not overlap and not (self.seed_artists.ids and s.track.get("people")):
            return False
        return self.seed_artists(s.track)

    def suppress(self, tracks) -> None:
        """Reconcile negative evidence before filtering a catalogue response.

        A playlist can still have the same ID as a playable track while the
        newer station marks it explicit, disliked, unavailable or an episode.
        Only a dislike applies to every version. Different uploads can have
        different availability and explicit flags.
        """
        for t in tracks:
            if not isinstance(t, dict) or not (v := t.get("videoId")):
                continue
            if t.get("available") is False or t.get("episode") or (self.clean and t.get("explicit")) or self.p.artist_hidden(t):
                self.blocked.add(v)
                self.unplayable.add(v)
            if self.p.ratings.get(v, t.get("like")) == "DISLIKE":
                self.blocked.add(v)
                key = _key(t)
                self.blocked_keys.add(key)
                self.muted.add(key)
                if old := self.p.songs.get(v):
                    self.blocked_keys.add(old.key)
                    self.muted.add(old.key)

    def local(self, fitting=False) -> None:
        # A uniform sample keeps large libraries fast and surfaces music outside
        # the most popular artists. Always retain strong evidence and seed neighbors.
        pool = self.p.pool
        fitting = fitting or bool(self.video_id)
        if fitting and not (self.context or self.albums or self.homes):
            return
        if len(pool) > 1200:
            group = [s for s in pool if self._connected(s)]
            sample = self.p.favorites + self.rng.sample(group, min(600 if fitting else 300, len(group)))
            if not fitting:
                sample += self.rng.sample(self.p.diverse, min(240, len(self.p.diverse))) + self.rng.sample(pool, 420)
            pool = {s.key: s for s in sample}.values()
        for item in pool:
            s = self._version(item)
            if s and (not fitting or self._connected(s)):
                self._offer(s, "library", 0, "")

    def add(self, tracks: list[dict], source: str, reason: str = "", weight=1.0) -> None:
        self.suppress(tracks)
        for index, t in enumerate(tracks):
            if not _music(t):
                continue
            v = t["videoId"]
            rating = self.p.ratings.get(v, t.get("like"))
            if v in self.blocked:
                if v not in self.unplayable:
                    self.blocked_keys.add(_key(t))
                continue
            # YouTube's initial ordering is useful but does not outrank feedback.
            bonus = weight * (0.5 + 1.6 / (1 + index / 10))
            if v in self.p.songs:
                s = self.p.songs[v]
                # A historical row often lacks credits, artwork or duration. Fill
                # those gaps from current metadata without touching the snapshot.
                additions = {k: t[k] for k in _FIELDS if t.get(k) and not s.track.get(k)}
                if additions:
                    s = replace(s, track={**s.track, **additions})
            else:
                s = Song(t if rating == t.get("like") else {**t, "like": rating}, liked=rating == "LIKE")
            self._offer(s, source, bonus, reason)

    def _offer(self, s: Song, source: str, bonus: float, reason: str) -> None:
        t, key = s.track, s.key
        if (not _music(t) or t["videoId"] in self.blocked or key in self.blocked_keys or self.p.artist_hidden(t)
                or (self.clean and t.get("explicit")) or self.p.ratings.get(t["videoId"], t.get("like")) == "DISLIKE"):
            return
        # A song mix has a specific intent. Never pad it with unrelated chart
        # hits or favorites, even when the seed station is offline or sparse.
        if self.video_id and source in ("home", "explore") and not self._connected(s):
            return
        lead = key[0]
        # Filling in a missing artist can change the normalized recording
        # key. A previously heard video is still familiar by its exact ID.
        familiar = self.p.known.get(key) or self.p.songs.get(t["videoId"])
        fresh = not (familiar or s.liked or t.get("inLibrary") or t.get("played"))
        affinity = max((self.p.artists[a] / (1 + i) for i, a in enumerate(s.people)), default=0)
        if affinity and not self.p.known_artist(t):
            affinity = 0
        shared = self.homes.intersection(s.homes)
        match = max((self.context[a] / (1 + i) for i, a in enumerate(s.people)), default=0)
        if self.seed_artists:
            match = (match or 1) if self.seed_artists(t) else 0
        score = bonus + min(1.7, math.log1p(affinity) * 0.55)
        score += min(1.3, 0.56 * math.log1p(match)) + 0.65 * bool(shared) + 0.75 * (t.get("albumId") in self.albums)
        if lead in self.neighbors and not shared:
            score += 0.8
        # Hiding one song needn't suppress an entire artist. Repeated dismissals
        # are a stronger signal, tempered by positive listening evidence.
        if self.p.negative[lead] >= 2:
            score -= min(1.7, self.p.negative[lead] / (2 + self.p.positive[lead]))
        score -= min(2.5, 0.95 * self.skipped[lead])
        score += self.rng.random() * (1.2 if self.variation else 0.65)
        if familiar:
            score += min(2.1, familiar.weight * 0.55)
            if familiar.track["videoId"] != t["videoId"]:
                score -= 1.6 if familiar.liked or familiar.boost else 0.6
            if familiar.last:
                age = self.now - familiar.last
                score -= 8 if age < HOUR else 3.2 if age < DAY else 1.3 if age < 3 * DAY else 0
            elif familiar.history > 0.8:
                score -= 1.0
        if self.mode == "discover":
            score += 0.95 * (affinity == 0)
        elif self.mode == "familiar":
            score += 0.45 * s.liked + 0.5 * bool(affinity)
        # Prefer an album recording to a short clip, an upload or a mash-up.
        score -= 0.35 * bool(t.get("video")) + 0.35 * (not lead)
        style = _edition(t["title"], lead)[1]
        if style:
            if style in self.styles and style != "lyrics":
                score += 0.95
            elif not (s.liked or s.boost):
                score -= 1.4 if style in ("lyrics", "cover", "altered") else 0.4
        if (seconds := _number(t.get("seconds"))) and (seconds < 42 or seconds > 900):
            score -= 1.2
        if not reason or source in ("home", "explore"):
            if s.boost:
                reason = "You asked for more like this"
            elif s.plays > 1:
                reason = f"Played {s.plays} times in Moresic"
            elif s.liked:
                reason = "From your liked songs"
            elif s.saved:
                reason = "You bookmarked a moment" if s.saved == "moment" else "Saved to Listen later"
            elif s.homes:
                playlist = next((p for p in s.homes if p in shared), s.homes[0])
                reason = "From " + (self.p.lists[playlist].get("title") or "your library")
            elif s.history or s.plays:
                reason = "From your listening history"
            elif self.video_id and t.get("albumId") in self.albums:
                reason = "From the same album"
            elif lead in self.neighbors:
                reason = "An artist from " + (self.p.lists[self.neighbors[lead]].get("title") or "your playlist")
            elif affinity or match:
                # A guest can be the only known artist on a collaboration.
                # Name the actual connection, even after a channel rename.
                for name, artist_id in _credits(t):
                    if not isinstance(name, str) or not name:
                        continue
                    chosen = self.seed_artists and self.seed_artists.matches(name, artist_id)
                    known = self.p.positive[_artist(name)] and self.p.known_artist.matches(name, artist_id)
                    if chosen or known:
                        reason = "More from " + name
                        break
        old = self.candidates.get(key)
        if not old or old.score < score:
            self.candidates[key] = Pick(s, score, reason or "From YouTube Music", source, fresh)

    def take(self, limit: int) -> list[dict]:
        # Group first so an artist with thousands of songs cannot crowd all
        # others out of a shortlist. Re-evaluate the next position after each pick.
        buckets: dict[tuple, list[Pick]] = defaultdict(list)
        by_id: dict[str, Pick] = {}
        for key, item in self.candidates.items():
            t = item.song.track
            v = t["videoId"]
            if (_music(t) and key not in self.blocked_keys and v not in self.blocked and not self.p.artist_hidden(t)
                    and not (self.clean and t.get("explicit")) and self.p.ratings.get(v, t.get("like")) != "DISLIKE"):
                if v not in by_id or by_id[v].score < item.score:
                    by_id[v] = item
        # The same video can carry different credits on Home and Radio.
        for v, item in by_id.items():
            buckets[(item.song.key[0] or v, item.fresh)].append(item)
        for group in buckets.values():
            group.sort(key=lambda item: item.score)
        artists, albums = Counter(), Counter()
        out, fresh_count = [], 0
        for i in range(limit):
            if not buckets:
                break
            want_fresh = self.mode == "discover" or (self.mode == "mix" and fresh_count < round((i + 1) * 0.56))

            def adjusted(key: tuple) -> float:
                artist, fresh = key
                best = buckets[key][-1]
                album = best.song.track.get("albumId")
                penalty = 1.7 * artists[artist] + (0.65 * albums[album] if album else 0)
                if artist in self.queue:
                    penalty += 6 if artist == self.queue[-1] else 2.8 if artist in self.queue[-3:] else 1.1
                mix = (1.65 if self.mode == "mix" else 6) if fresh == want_fresh else 0
                return best.score + mix - penalty

            key = max(buckets, key=adjusted)
            item = buckets[key].pop()
            if not buckets[key]:
                del buckets[key]
            out.append(item.result())
            if item.source not in self.sources:
                self.sources.append(item.source)
            fresh_count += item.fresh
            artists[key[0]] += 1
            albums[item.song.track.get("albumId")] += 1
            self.queue = self.queue[-3:] + [key[0]]
        remember(out)
        return out


# ---- Catalogue sources ---------------------------------------------------------

# Metadata requests share a small, bounded number of workers across windows.
# Late answers warm the *candidate* cache. They never replace a newer on-screen mix.
_pending: dict[tuple[str, str], threading.Event] = {}
_retry: dict[tuple[str, str], tuple[float, int]] = {}
_catalog_lock = threading.Lock()
_COLD_WAIT, _WARM_WAIT = 4.0, 1.5
_backlog = deque()
_workers = 0


def _catalog(account: str) -> dict:
    saved = pages.get(pages.key(account, "discovery", {}))
    return saved[0] if saved and saved[1] < 7 * DAY else {}


def _store(account: str, seed: str, tracks: list[dict], requested=25) -> None:
    """Cache raw candidates per account, shared with the radio and home actions."""
    if account != library.account_key:
        return
    if seed == "*likes":
        # A small first-launch sample must never appear as the complete LM playlist.
        pages.put(pages.key(account, "discovery_likes", {}), "discovery_likes", [_public(t) for t in tracks])
        return
    if not tracks and seed != "*home":
        return
    with _catalog_lock:
        groups = _catalog(account)
        groups.pop(seed, None)
        groups[seed] = {"at": time.time(), "requested": requested, "tracks": [_public(t) for t in tracks[:100]]}
        pages.put(pages.key(account, "discovery", {}), "discovery", dict(list(groups.items())[-10:]))


def _native(account: str, name: str, args: dict) -> list[dict]:
    cached = pages.get(pages.key(account, name, args))
    if not cached or cached[1] >= 3 * DAY:
        return []
    return [t for row in cached[0].get("shelves", []) for t in row.get("items", []) if t.get("videoId")][:100]


def _fetch(seed: str, requested: int) -> list[dict]:
    account = library.account_key
    if seed == "*likes":
        raw = library.read(lambda yt: yt.get_playlist("LM", limit=25))
        items = (raw.get("tracks") or [])[:25]
    elif seed == "*explore":
        raw = library.read(lambda yt: yt.get_explore(), public=True)
        items = []
        for key in ("trending", "top_songs", "new_videos"):
            section = raw.get(key)
            items.extend((section.get("items") if isinstance(section, dict) else section) or [])
    elif seed == "*home":
        raw = library.read(lambda yt: yt.get_home(limit=5), public=True)
        items = [t for row in raw for t in row.get("contents") or [] if isinstance(t, dict)]
    else:
        raw = library.read(lambda yt: yt.get_watch_playlist(videoId=seed, radio=True, limit=requested), public=True)
        items = raw.get("tracks") or []
    if account != library.account_key:
        return []  # Do not even warm the in-memory track index for a different listener.
    songs = (t for t in items if isinstance(t, dict) and isinstance(t.get("videoId"), str) and t["videoId"])
    found = []
    for t in islice(songs, 100):
        try:
            found.append(track(t))
        except (AttributeError, IndexError, KeyError, TypeError, ValueError, OverflowError):
            # A single broken thumbnail or malformed credit must not discard
            # the other 99 rows, or allow stale copies of this ID through.
            found.append({"videoId": t["videoId"], "available": False, "like": t.get("likeStatus")})
    return found


def _finished(key: tuple[str, str], event: threading.Event, requested=25) -> None:
    with _catalog_lock:
        if _pending.get(key) is event:
            _retry[key] = time.monotonic() + 45, requested
            while len(_retry) > 128:
                _retry.pop(next(iter(_retry)))
            _pending.pop(key)
            event.set()


def _worker() -> None:
    global _workers
    while True:
        with _catalog_lock:
            if not _backlog:
                _workers -= 1
                return
            key, event, requested, expiry = _backlog.popleft()
            account, seed = key
            if time.monotonic() > expiry or library.account_key != account:
                _pending.pop(key, None)
                event.set()
                continue
        try:
            found = _fetch(seed, requested)
            _store(account, seed, found, requested)
        except (AppError, Cancelled, AttributeError, IndexError, KeyError, TypeError, ValueError, OverflowError, OSError):
            # An absent catalogue or a partial response must not take down a local mix.
            pass
        finally:
            _finished(key, event, requested)


def _request(account: str, seed: str, requested=25, urgent=False) -> threading.Event | None:
    global _workers
    key = account, seed
    with _catalog_lock:
        if key in _pending:
            return _pending[key]
        after, previous = _retry.get(key, (0, 0))
        if time.monotonic() < after and previous >= requested:
            return None
        # A four-seed blend can occupy every worker. Leave bounded room for
        # newer requests and move an explicit station ahead of prefetches.
        if len(_backlog) >= 8:
            if not urgent:
                return None
            old, dropped, *_ = _backlog.pop()
            _pending.pop(old, None)
            dropped.set()
        event = _pending[key] = threading.Event()
        enqueue = _backlog.appendleft if urgent else _backlog.append
        enqueue((key, event, requested, time.monotonic() + _COLD_WAIT))
        if _workers < 4:
            _workers += 1
            threading.Thread(target=_worker, name="Moresic discovery", daemon=True).start()
    return event


def _wait(ctx, jobs, warm: bool, deadline: float | None = None) -> None:
    """Cap total latency, allow late arrivals to warm the cache and honor cancellation."""
    if deadline is None:
        deadline = time.monotonic() + (_WARM_WAIT if warm else _COLD_WAIT)
    for job in jobs:
        while job and not job.is_set():
            ctx.check()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            job.wait(min(remaining, 0.1))
    ctx.check()


def _online_account() -> str:
    if not library.account_key:
        # A tool call can arrive before app status. Establish the right cache
        # key before starting workers or persisting any account metadata.
        try:
            library.signed_in()
        except AppError:
            pass
    return library.account_key


def recommendations(ctx, log: Path, mode: str, video_id: str, limit: int, exclude_ids: list,
                    variation: int, local_only: bool, clean: bool) -> dict:
    account = library.account_key if local_only else _online_account()

    def prepare():
        p = profile(log)
        if account != p.account:
            raise AppError("Your account changed. Open the mix again.")
        rank = Ranker(p, mode, variation, exclude_ids, video_id, clean=clean)
        groups = _catalog(account)
        home = (_native(account, "get_home", {"shelves": 12}) or _native(account, "get_home", {})
                or _native(account, "get_home", {"shelves": 8}))
        explore = _native(account, "get_explore", {})
        for row in groups.values():
            if rank.now - row["at"] < 7 * DAY:
                rank.suppress(row["tracks"])
        rank.suppress(home)
        rank.suppress(explore)
        seeds = rank.choose_seeds(groups.get(video_id, {}).get("tracks", ()))
        return p, rank, groups, home, explore, seeds

    def enough_favorites():
        return mode == "familiar" and len(p.pool) >= limit and not (video_id or clean or exclude_ids or rank.skipped)

    p, rank, groups, home, explore, seeds = prepare()
    if not local_only and (not video_id or seeds) and not enough_favorites():
        ctx.check()
        wants = list(seeds) or ([] if explore else ["*explore"])
        if not p.pool and p.account and library.account and "LM" not in p.lists and not video_id:
            wants.append("*likes")
        # The first verified visit can have an empty LM sample and Explore
        # can consist solely of albums. Join the UI's Home load in that case.
        if not seeds and not home and not explore:
            wants.append("*home")
        elif len(seeds) == 1 and mode == "discover" and not (video_id or home or explore):
            wants.append("*explore")
        jobs = [_request(p.account, seed) for seed in wants if rank.now - groups.get(seed, {}).get("at", 0) > HOUR]
        warm = bool(groups.get(video_id)) if video_id else bool(p.pool or groups or home or explore)
        deadline = time.monotonic() + (_WARM_WAIT if warm else _COLD_WAIT)
        if jobs:
            _wait(ctx, jobs, warm, deadline)
            # A verified likes sample or a first listen can arrive alongside
            # Home. Use the same deadline to surface actual neighbors on this
            # visit. Re-read feedback before ranking, even after a timeout.
            empty_start = not seeds
            p, rank, groups, home, explore, seeds = prepare()
            if empty_start and seeds and not enough_favorites() and time.monotonic() < deadline:
                jobs = [_request(account, v) for v in seeds if rank.now - groups.get(v, {}).get("at", 0) > HOUR]
                if jobs:
                    _wait(ctx, jobs, warm, deadline)
                    p, rank, groups, home, explore, seeds = prepare()
    if video_id and not seeds:
        return {"mode": mode, "personalized": bool(p.pool), "hidden": p.hidden, "seeds": [], "sources": [], "tracks": []}
    rank.local()
    for seed, row in groups.items():
        age = rank.now - row["at"]
        if age > 7 * DAY:
            continue
        if seed.startswith("*"):
            if seed == "*home" and not home:
                home = row["tracks"]
            elif seed == "*explore" and not explore:
                explore = row["tracks"]
        elif seed in seeds or (seed in p.songs and seed not in rank.blocked
                               and p.songs[seed].key not in rank.blocked_keys and not video_id):
            first = next((s.track for s in rank.seeds if s.track["videoId"] == seed), None)
            song = first or (p.songs[seed].track if seed in p.songs else {})
            reason = f"Similar to {song['title']}" if song else "From your song radio"
            weight = (1.25 if video_id else 1.0) if seed in seeds else 0.48
            rank.add([t for t in row["tracks"] if t["videoId"] != seed], "radio", reason, weight * (0.8 if age > DAY else 1))
    rank.add(home, "home", "From your YouTube Music home", 0.78)
    rank.add(explore, "explore", "From YouTube Music Explore", 0.65)
    tracks = rank.take(limit)
    if p.account != library.account_key:
        raise AppError("Your account changed. Open the mix again.")
    return {"mode": mode, "personalized": bool(p.pool or video_id), "hidden": p.hidden,
            "seeds": [_public(s.track) for s in rank.seeds], "sources": rank.sources, "tracks": tracks}


def song_radio(ctx, log: Path, video_id: str, mode: str, exclude_ids: list, pool: int, limit: int, clean: bool) -> list[dict]:
    """Reuse an in-flight station across Radio, Autoplay and the personal mix."""
    account = _online_account()
    row = _catalog(account).get(video_id, {})
    if time.time() - row.get("at", 0) > 15 * 60 or row.get("requested", 0) < pool:
        deadline = time.monotonic() + (_WARM_WAIT if row else _COLD_WAIT)
        job = _request(account, video_id, pool, urgent=True)
        _wait(ctx, [job], bool(row), deadline)
        row = _catalog(account).get(video_id, {})
        # A smaller mix request already in progress can satisfy the initial
        # wait while returning only songs the listener has already queued.
        if job and job.is_set() and row and row.get("requested", 0) < pool and time.monotonic() < deadline:
            _wait(ctx, [_request(account, video_id, pool, urgent=True)], True, deadline)
            row = _catalog(account).get(video_id, {})
    if account != library.account_key:
        raise AppError("Your account changed. Start the station again.")
    tracks = row.get("tracks", []) if time.time() - row.get("at", 0) < 7 * DAY else []
    if limit == 1 and not exclude_ids:
        # Opening a pasted link needs precisely the requested ID. Watch
        # playlists may omit that item or return an unrelated song first.
        return [t for t in tracks if t.get("videoId") == video_id and t.get("available") is not False][:1]
    return radio(profile(log), tracks, video_id, mode, exclude_ids, limit, clean)


def radio(p: Profile, tracks: list[dict], video_id: str, mode: str, exclude_ids: list, limit: int, clean: bool) -> list[dict]:
    """Keep the explicitly chosen first song. Autoplay excludes it along with the existing queue."""
    rank = Ranker(p, mode, exclude_ids=exclude_ids, video_id=video_id, clean=clean)
    if video_id:
        rank.choose_seeds(tracks)
    head = []
    if video_id and video_id not in exclude_ids:
        seed = next((t for t in tracks if t.get("videoId") == video_id), None)
        if not seed and rank.seeds:
            seed = rank.seeds[0].track
        if seed and seed.get("available") is not False:
            head.append({**_public(seed), "setVideoId": "", "like": p.ratings.get(video_id, seed.get("like"))})
    rank.add(tracks, "radio", "From your song radio" if video_id else "From this station")
    if video_id and len(rank.candidates) < min(5, limit - len(head)) and rank.context:
        rank.local(fitting=True)
    return head + rank.take(limit - len(head))


def related(p: Profile, rows: list[dict], video_id: str, station: list[dict]) -> list[dict]:
    """Preserve artist, playlist and text cards while deduplicating songs across rows."""
    out = []
    exclude = []
    for row in rows:
        row = {**row, "items": [t for t in row["items"] if not p.artist_hidden(t)]}
        if not row["items"] and not row.get("text"):
            continue
        songs = [t for t in row["items"] if t.get("videoId")]
        if not songs:
            out.append(row)
            continue
        rank = Ranker(p, exclude_ids=exclude, video_id=video_id)
        rank.choose_seeds(station)
        rank.add(songs, "related", "Related on YouTube Music")
        selected = rank.take(min(50, len(songs)))
        exclude.extend(t["videoId"] for t in selected)
        ordered = iter(selected)
        items = [next(ordered, None) if t.get("videoId") else t for t in row["items"]]
        if any(items):
            out.append({**row, "items": [t for t in items if t]})
    if station and not exclude:
        # A related shelf may contain only the seed, hidden or unavailable
        # recordings. Use the station when no useful songs survived ranking.
        rank = Ranker(p, video_id=video_id)
        rank.choose_seeds(station)
        rank.add(station, "radio", "From your song radio")
        if songs := rank.take(50):
            out.insert(0, {"title": "Similar songs", "items": songs})
    return out


def suggestions(p: Profile, playlist: list[dict], suggestions: list[dict], title: str, limit: int) -> list[dict]:
    rank = Ranker(p, playlist=playlist)
    rank.add(suggestions, "playlist", "Suggested for " + title, 1.55)
    if len(rank.candidates) < limit and rank.context:
        rank.local(fitting=True)
    return rank.take(limit)


def home(load: Callable[[], list[dict]]) -> list[dict]:
    """Share the UI's in-flight homepage with discovery, retaining the full card layout."""
    key = _online_account(), "*home"
    event = threading.Event()
    with _catalog_lock:
        _pending.setdefault(key, event)
    try:
        rows = load()
        if key[0] != library.account_key:
            raise AppError("Your account changed. Open Home again.")
        _store(key[0], "*home", [t for row in rows for t in row["items"] if t.get("videoId")])
    finally:
        _finished(key, event)
    saved = _preferences(library.account_key)
    artist_hidden = _ArtistIndex.hidden(saved)
    now = time.time()
    ratings = {v: t for v, t in saved["ratings"].items() if now - _number(t.get("at")) < 30 * DAY}
    muted = {**saved["hide"], **{v: t for v, t in ratings.items() if t.get("like") == "DISLIKE"}}
    muted_keys = {_key(t) for t in muted.values()}

    out = []
    for row in rows:
        items = []
        for t in row["items"]:
            if artist_hidden(t):
                continue
            if v := t.get("videoId"):
                rating = ratings.get(v, t).get("like")
                if v in muted or rating == "DISLIKE" or (muted_keys and _key(t) in muted_keys):
                    continue
                t = {**t, "like": rating, "feedback": "more" if v in saved["more"] else ""}
            items.append(t)
        if items or row.get("text"):
            out.append({**row, "items": items})
    return out
