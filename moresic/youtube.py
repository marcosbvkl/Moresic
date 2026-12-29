"""Everything that talks to YouTube Music: logins, catalogue shapes, and the playlist library with its cache."""

from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from collections import OrderedDict
from typing import Any, Callable

from requests.structures import CaseInsensitiveDict
from ytmusicapi import LikeStatus, OAuthCredentials, YTMusic
from ytmusicapi.helpers import initialize_headers

from . import bridge
from .core import (
    BROWSER_FILE,
    CACHE_DIR,
    DATA_DIR,
    OAUTH_FILE,
    AppError,
    Cancelled,
    chunks,
    load_json,
    save_json,
    secret,
    settings,
)

WRITE_CHUNK = 100  # tracks per YouTube Music edit
KEEP_SNAPSHOTS = 60
SNAPSHOT_KEYS = ("videoId", "setVideoId", "title", "artists", "album", "duration", "seconds", "thumb")
Progress = Callable[[int, int], None]

# --------------------------------------------------------------------------
# One shape for every song and one for everything else
# --------------------------------------------------------------------------

seen: OrderedDict[str, dict] = OrderedDict()  # every song this app has shown since it started
_seen_lock = threading.Lock()


def thumb(thumbnails: Any, want: int = 220) -> str | None:
    """Smallest thumbnail at least `want` px wide, else the largest there is."""
    if isinstance(thumbnails, dict):
        thumbnails = thumbnails.get("thumbnails")
    thumbs = sorted((t for t in thumbnails or [] if t.get("url")), key=lambda t: t.get("width") or 0)
    if not thumbs:
        return None
    return next((t["url"] for t in thumbs if (t.get("width") or 0) >= want), thumbs[-1]["url"])


def _seconds(text: Any) -> int:
    parts = str(text or "").split(":")
    if not all(p.strip().isdigit() for p in parts):
        return 0
    total = 0
    for p in parts:
        total = total * 60 + int(p)
    return total


def _people(value: Any) -> list[dict]:
    if isinstance(value, str):
        return [{"name": value, "id": None}]
    if isinstance(value, dict):
        value = [value]
    return [{"name": a["name"], "id": a.get("id")} for a in value or [] if isinstance(a, dict) and a.get("name")]


def remember(answer: Any) -> None:
    """Songs inside a kept answer count as seen too."""
    if isinstance(answer, dict):
        if answer.get("videoId") and answer.get("title") and "people" in answer:
            with _seen_lock:
                if answer["videoId"] not in seen:
                    seen[answer["videoId"]] = answer
            return
        answer = list(answer.values())
    if isinstance(answer, list):
        for x in answer:
            if isinstance(x, (dict, list)):
                remember(x)


def format_track(t: dict, **extra: Any) -> dict:
    """Normalize a song, video or episode without adding it to the catalogue."""
    album = t.get("album")
    show = t.get("podcast") if isinstance(t.get("podcast"), dict) else None
    people = _people(t.get("artists")) or _people(show)
    video_type = str(t.get("videoType") or "").replace("MUSIC_VIDEO_TYPE_", "")
    out = {
        "videoId": t.get("videoId"),
        "setVideoId": t.get("setVideoId"),
        "title": t.get("title") or "Untitled",
        "artists": ", ".join(a["name"] for a in people),
        "people": people,
        "album": (album.get("name") if isinstance(album, dict) else album) or "",
        "albumId": album.get("id") if isinstance(album, dict) else None,
        "duration": t.get("duration") or t.get("length") or "",
        "seconds": t.get("duration_seconds") or _seconds(t.get("duration") or t.get("length")),
        "thumb": thumb(t.get("thumbnails") or t.get("thumbnail"), 60),
        "available": t.get("isAvailable") is not False,
        "explicit": bool(t.get("isExplicit")),
        "like": t.get("likeStatus"),
        "video": video_type in ("OMV", "UGC", "OFFICIAL_SOURCE_MUSIC"),
        "episode": bool(show) or video_type == "PODCAST_EPISODE",
    }
    if show:
        out["showId"] = show.get("id")
    if str(t.get("browseId") or "").startswith("MPED"):
        out["episodeId"] = t["browseId"]
    for ours, theirs in (("views", "views"), ("date", "date"), ("played", "played"), ("entityId", "entityId"),
                         ("creditsId", "creditsBrowseId"), ("tokens", "feedbackTokens"), ("inLibrary", "inLibrary"),
                         ("historyToken", "feedbackToken"), ("pinTokens", "listenAgainFeedbackTokens"),
                         ("pinned", "pinnedToListenAgain")):
        if t.get(theirs):
            out[ours] = t[theirs]
    out.update({k: v for k, v in extra.items() if v is not None})
    return out


def track(t: dict, **extra: Any) -> dict:
    """Normalize a track and remember it for other views."""
    out = format_track(t, **extra)
    if out["videoId"]:
        with _seen_lock:
            before = seen.pop(out["videoId"], {})
            seen[out["videoId"]] = {**before, **{k: v for k, v in out.items() if v or k not in before}}
            while len(seen) > 20_000:
                seen.popitem(last=False)
    return out


def entry(i: dict) -> dict | None:
    """Turn any item of a shelf or a search into a track or a card."""
    if not isinstance(i, dict):
        return None
    result, browse = i.get("resultType") or "", str(i.get("browseId") or "")
    if i.get("videoId") and result not in ("album", "artist", "playlist", "podcast", "profile"):
        return track(i)
    people = _people(i.get("artists"))
    names = ", ".join(a["name"] for a in people)
    title = i.get("title") or i.get("artist") or i.get("name") or names or "Untitled"
    card = {"title": title, "thumb": thumb(i.get("thumbnails"))}
    if result == "profile":
        return {**card, "kind": "user", "id": browse, "subtitle": i.get("name") or "Profile"}
    if result == "artist" or browse.startswith(("UC", "MPLAUC", "FEmusic_library_privately_owned_artist")):
        browse = browse or (people[0]["id"] if people else "") or ""
        fans = i.get("subscribers")
        rank = f"No. {i['rank']}" if i.get("rank") else None
        return {**card, "kind": "artist", "id": browse.removeprefix("MPLA"), "subtitle": rank or (f"{fans} subscribers" if fans else "Artist")}
    if browse.startswith("MPSP") or result == "podcast":
        channel = i.get("channel") or i.get("author") or {}
        return {**card, "kind": "podcast", "id": browse, "subtitle": (channel.get("name") if isinstance(channel, dict) else channel) or "Podcast"}
    if browse.startswith(("MPRE", "FEmusic_library_privately_owned_release")) or result == "album":
        # The provider routes albums, EPs and singles to the same detail page.
        # Keep the actual format and individual credits separate from display text.
        label = str(i.get("type") or "").strip()
        release = {"album": "Album", "álbum": "Album", "single": "Single", "ep": "EP"}.get(label.casefold(), label or "Release")
        year = str(i.get("year") or "")
        return {**card, "kind": "album", "id": browse, "playlistId": i.get("audioPlaylistId") or i.get("playlistId"),
                "releaseType": release, "artists": names, "people": people, "year": year,
                "subtitle": ", ".join(filter(None, (release, names, year))), "explicit": bool(i.get("isExplicit"))}
    playlist = i.get("playlistId") or i.get("podcastId") or browse.removeprefix("VL")
    if playlist:
        author = i.get("author")
        author = author if isinstance(author, str) else ", ".join(a["name"] for a in _people(author))
        count = f"{i.get('count') or i.get('itemCount')} tracks" if i.get("count") or i.get("itemCount") else ""
        return {**card, "kind": "playlist", "id": playlist.removeprefix("VL"),
                "subtitle": i.get("description") or ", ".join(b for b in (author, count) if b) or "Playlist"}
    if i.get("params"):
        return {"kind": "mood", "id": i["params"], "title": title, "subtitle": "", "thumb": None}
    return None


def entries(items: Any) -> list[dict]:
    return [e for e in map(entry, items or []) if e]


def shelves(sections: Any) -> list[dict]:
    out = []
    for s in sections or []:
        items, contents = [], s.get("contents")
        if isinstance(contents, str):
            out.append({"title": s.get("title") or "About", "text": contents, "items": []})
            continue
        items = entries(contents)
        if items:
            out.append({"title": s.get("title") or "More to hear", "items": items})
    return out


# --------------------------------------------------------------------------
# Library
# --------------------------------------------------------------------------


def explain(e: Exception) -> AppError:
    """Turn whatever went wrong into one sentence the user can act on."""
    text = str(e)
    if isinstance(e, AppError):
        return e
    if re.search(r"HTTP (401|403)", text):
        return AppError(f"YouTube Music refused that. Your sign-in may have expired, or this is not yours to change. ({text.strip()[:160]})")
    if "HTTP 400" in text:
        return AppError(f"YouTube Music did not accept that request. ({text.strip()[:200]})")
    if "HTTP 404" in text:
        return AppError("YouTube Music could not find that.")
    if "provide authentication" in text:
        return AppError("Sign in to YouTube Music first. Open Settings to do that.")
    if isinstance(e, (KeyError, IndexError, TypeError, AttributeError)):
        return AppError("YouTube Music sent a page this app could not read. It may need you to sign in, or not exist any more.")
    if type(e).__name__ in ("ConnectionError", "ConnectTimeout", "ReadTimeout", "SSLError"):
        return AppError("Could not reach YouTube Music. Check your internet connection.")
    return AppError(f"YouTube Music request failed: {text[:240] or type(e).__name__}")


class Library:
    def __init__(self) -> None:
        self._yt: YTMusic | None = None
        self._guest: YTMusic | None = None
        self._mobile: YTMusic | None = None
        self.method: str | None = None
        self.account: dict | None = None
        self.problem = ""
        self._checked = 0.0
        self._connect_lock = threading.RLock()
        self._write_lock = threading.RLock()
        self._cache_lock = threading.RLock()
        self._mobile_lock = threading.Lock()
        self._fetch_locks: dict[str, threading.Lock] = {}
        self._cache_key = ""
        self._playlists: dict | None = None  # {"fetched_at", "items"}
        self._tracks: dict[str, dict] = {}  # library playlists, also on disk
        self._visited: OrderedDict[str, dict] = OrderedDict()  # other people's playlists, memory only
        self._desktop: dict | None = None  # what the desktop app says about its login
        self.version = 0  # goes up whenever the cached songs change

    # ---- connection ------------------------------------------------------

    def _open(self, method: str) -> YTMusic:
        if method == "browser" and bridge.ON:
            # Signed in, YouTube Music knows the visitor from the account. The empty id saves loading its whole page first.
            return YTMusic({**bridge.HEADERS, "X-Goog-Visitor-Id": ""}, requests_session=bridge.session())
        if method == "browser":
            return YTMusic(str(BROWSER_FILE))
        client_id, client_secret = secret("YTMUSIC_CLIENT_ID"), secret("YTMUSIC_CLIENT_SECRET")
        if not (client_id and client_secret):
            raise AppError("The Google sign-in also needs its client ID and secret. Add them in Settings.")
        return YTMusic(str(OAUTH_FILE), oauth_credentials=OAuthCredentials(client_id, client_secret))

    def _logins(self) -> list[str]:
        found = [m for m, path in (("oauth", OAUTH_FILE), ("browser", BROWSER_FILE)) if path.exists() and not (bridge.ON and m == "browser")]
        if bridge.ON:
            self._desktop = self._desktop or bridge.ask("state")
            if self._desktop.get("signed_in"):
                found.append("browser")
        return sorted(found, key=lambda m: m != settings["login"])

    def _use(self, method: str, yt: YTMusic) -> None:
        self._yt, self.method = yt, method
        raw = load_json(OAUTH_FILE if method == "oauth" else BROWSER_FILE, {})
        # The refresh token / SAPISID identify the account and stay the same between runs.
        ident = raw.get("refresh_token") or getattr(yt, "sapisid", "")
        key = hashlib.sha256(f"{method}:{ident}".encode()).hexdigest()[:24]
        self._load_cache((self._desktop or {}).get("account") or key if bridge.ON and method == "browser" else key)

    def signed_in(self) -> YTMusic:
        """The client for the user's own account."""
        with self._connect_lock:
            if self._yt:
                return self._yt
            problem: Exception | None = None
            for method in self._logins():
                try:
                    self._use(method, self._open(method))
                    return self._yt  # type: ignore[return-value]
                except Exception as e:  # try the next login before giving up
                    problem = problem or e
            if problem:
                raise AppError(f"Your YouTube Music sign-in could not be used. {explain(problem)}")
            raise AppError("Sign in to YouTube Music first. Open Settings to do that.")

    def guest(self) -> YTMusic:
        with self._connect_lock:
            if not self._guest:
                yt, file = YTMusic(), CACHE_DIR / "visitor.json"
                known = load_json(file, {})
                if time.time() - known.get("at", 0) < 7 * 86400:  # asking for a visitor id means loading the whole site
                    yt.base_headers = CaseInsensitiveDict({**initialize_headers(), "X-Goog-Visitor-Id": known["id"]})
                elif yt.base_headers.get("X-Goog-Visitor-Id"):
                    save_json(file, {"id": yt.base_headers["X-Goog-Visitor-Id"], "at": time.time()})
                self._guest = yt
            return self._guest

    def status(self, force: bool = False) -> dict:
        """Is the login really accepted? A file that parses is not proof, so ask YouTube Music for the account."""
        with self._connect_lock:
            state = "none"
            if self._logins():
                # The desktop app renews its login by itself, so there is no reason to keep asking.
                fresh = time.time() - self._checked < (6 * 3600 if bridge.ON else 600)
                if bridge.ON and not self.account and not force:
                    self._recall()
                    fresh = fresh or bool(self.account)
                if self.account and fresh and not force:
                    state = "ok"
                else:
                    self.account, self.problem = None, ""
                    try:
                        self.account = self.signed_in().get_account_info()
                        self._checked, state = time.time(), "ok"
                        if bridge.ON:
                            save_json(DATA_DIR / "account.json", {"key": self._cache_key, "account": self.account})
                    except KeyError:
                        state, self.problem = "expired", "Your YouTube Music sign-in has expired."
                    except Exception as e:
                        self.problem = str(explain(e))
                        state = "offline" if "reach YouTube" in self.problem else "expired"
            return {"state": state, "method": self.method, "account": self.account, "problem": self.problem}

    def _recall(self) -> None:
        """Who was signed in last time, so the window can open without waiting for an answer from YouTube Music."""
        saved = load_json(DATA_DIR / "account.json", {})
        try:
            self.signed_in()
        except AppError:
            return
        if saved.get("key") == self._cache_key and saved.get("account"):
            self.account, self._checked = saved["account"], time.time()

    @property
    def account_key(self) -> str:
        return self._cache_key

    def reset_connection(self) -> None:
        with self._connect_lock:
            self._desktop = None
            self._yt, self.method, self.account, self._checked = None, None, None, 0.0

    def read(self, fn: Callable[[YTMusic], Any], public: bool = False) -> Any:
        """Run a read. Public pages also work signed out; a rejected login falls back to the other saved one."""
        try:
            yt = self.signed_in()
        except AppError:
            if not public:
                raise
            yt = self.guest()
        try:
            return fn(yt)
        except Cancelled:
            raise
        except Exception as first:
            if yt is self._guest:
                raise explain(first) from first
            other = [m for m in self._logins() if m != self.method]
            if other:
                try:
                    client = self._open(other[0])
                    result = fn(client)
                except Exception:
                    if not public:
                        raise explain(first) from first
                else:
                    with self._connect_lock:
                        self._use(other[0], client)
                    return result
            if public:
                try:
                    return fn(self.guest())
                except Exception:
                    pass
            raise explain(first) from first

    def write(self, fn: Callable[[YTMusic], Any]) -> Any:
        """Run a change. Never retried automatically: a retry could apply twice."""
        yt = self.signed_in()
        with self._write_lock:
            try:
                return fn(yt)
            except Exception as e:
                raise explain(e) from e

    def mobile(self, fn: Callable[[YTMusic], Any]) -> Any:
        """Timed lyrics need ytmusicapi's mobile mode, which is not thread safe, so it gets its own client."""
        with self._mobile_lock:
            self._mobile = self._mobile or YTMusic()
            return fn(self._mobile)

    # ---- cache files -----------------------------------------------------

    @staticmethod
    def _tracks_file(playlist_id: str):
        return CACHE_DIR / f"tracks-{re.sub(r'[^A-Za-z0-9_-]', '_', playlist_id)}.json"

    def _load_cache(self, key: str) -> None:
        with self._cache_lock:
            if key == self._cache_key:
                return
            self._cache_key, self._playlists, self._tracks = key, None, {}
            self.version += 1
            saved = load_json(CACHE_DIR / "library.json", {})
            if saved.get("account") == key:
                self._playlists = saved["playlists"]
                for path in CACHE_DIR.glob("tracks-*.json"):
                    data = load_json(path, None)
                    if isinstance(data, dict) and data.get("id"):
                        self._tracks[data["id"]] = data
            else:  # a different account: its tracks must not leak into this one
                for path in CACHE_DIR.glob("tracks-*.json"):
                    path.unlink(missing_ok=True)

    def forget_everything(self) -> None:
        """Signing out: drop the cached copy of the library."""
        with self._cache_lock:
            self._cache_key, self._playlists, self._tracks = "", None, {}
            self.version += 1
            self._visited.clear()
            for path in [*CACHE_DIR.glob("tracks-*.json"), CACHE_DIR / "library.json"]:
                path.unlink(missing_ok=True)

    def _store_playlists(self, items: list[dict], fetched_at: float | None = None) -> None:
        proven = bool(self.account) if fetched_at is None else bool((self._playlists or {}).get("proven"))
        self._playlists = {"fetched_at": time.time() if fetched_at is None else fetched_at, "items": items, "proven": proven}
        save_json(CACHE_DIR / "library.json", {"account": self._cache_key, "playlists": self._playlists})

    def _store_tracks(self, playlist_id: str, data: dict) -> None:
        self._tracks[playlist_id] = data
        self.version += 1
        save_json(self._tracks_file(playlist_id), data)
        if self._playlists:
            for p in self._playlists["items"]:
                if p["id"] == playlist_id:
                    p["count"] = len(data["tracks"])
                    p["thumb"] = p["thumb"] or next((t["thumb"] for t in data["tracks"] if t["thumb"]), None)
            self._store_playlists(self._playlists["items"], self._playlists["fetched_at"])

    def forget_tracks(self, playlist_id: str) -> None:
        with self._cache_lock:
            self.version += 1
            self._visited.pop(playlist_id, None)
            self._tracks.pop(playlist_id, None)
            self._tracks_file(playlist_id).unlink(missing_ok=True)

    def _fetch_lock(self, key: str) -> threading.Lock:
        with self._cache_lock:
            return self._fetch_locks.setdefault(key, threading.Lock())

    # ---- reads -----------------------------------------------------------

    def _outdated(self, saved: dict) -> bool:
        """Copies made while the login did not work (or by the first Moresic) do not know what the user may edit."""
        return bool(self.account) and not saved.get("proven")

    def playlists(self, refresh: bool = False) -> dict:
        self.signed_in()
        with self._fetch_lock("*library*"):
            if self._playlists and self._playlists["fetched_at"] and not refresh and not self._outdated(self._playlists):
                return self._playlists
            raw = self.read(lambda yt: yt.get_library_playlists(limit=None))
            items = []
            for p in raw:
                digits = re.sub(r"\D", "", str(p.get("count") or ""))
                items.append({
                    "id": p["playlistId"],
                    "title": p.get("title") or "Untitled playlist",
                    "count": int(digits) if digits else None,
                    "thumb": thumb(p.get("thumbnails")),
                    "owned": bool(p.get("owned")),
                })
            with self._cache_lock:
                old = {p["id"]: p for p in (self._playlists or {}).get("items", [])}
                if not items and self.status(force=True)["state"] != "ok":
                    raise AppError(f"{self.problem or 'Your sign-in has expired.'} Sign in again in Settings."
                                   + (" Still showing the saved copy." if old else ""))
                for p in items:
                    before = old.get(p["id"])
                    if p["count"] is None:
                        p["count"] = before["count"] if before else None
                    elif before and before["count"] != p["count"]:
                        self.forget_tracks(p["id"])  # it changed outside this app
                self._store_playlists(items)
                return self._playlists  # type: ignore[return-value]

    def saved_playlists(self) -> list[dict]:
        """The library as far as it is known, without raising when signed out."""
        try:
            return self.playlists()["items"]
        except AppError:
            return (self._playlists or {}).get("items", [])

    def known_playlists(self) -> list[dict]:
        """The library as it is remembered. Never waits for the network."""
        with self._cache_lock:
            return list((self._playlists or {}).get("items", []))

    def in_library(self, playlist_id: str) -> bool:
        return any(p["id"] == playlist_id for p in (self._playlists or {}).get("items", []))

    def _fetch(self, playlist_id: str) -> dict:
        def load(yt: YTMusic) -> dict:
            if re.match(r"RD(AMVM|AMPL|EM|AO|AT)", playlist_id):  # radios are endless queues, not playlists
                return {"tracks": yt.get_watch_playlist(playlistId=playlist_id, limit=50)["tracks"], "title": "Radio"}
            if playlist_id == "RDPN":
                return yt.get_episodes_playlist()
            return yt.get_playlist(playlist_id, limit=None)

        raw = self.read(load, public=playlist_id not in ("LM", "SE", "RDPN"))
        author = raw.get("author")
        return {
            "id": playlist_id,
            "title": raw.get("title") or self.title(playlist_id),
            "description": raw.get("description") or "",
            "privacy": raw.get("privacy") or "",
            "owned": bool(raw.get("owned")),
            "collaborative": bool(raw.get("collaborators")),
            "author": ", ".join(a["name"] for a in _people(author)),
            "thumb": thumb(raw.get("thumbnails"), 500),
            "fetched_at": time.time(),
            "proven": bool(self.account),
            "tracks": [track(t) for t in raw.get("tracks") or raw.get("episodes") or []],
        }

    def tracks(self, playlist_id: str, refresh: bool = False) -> dict:
        playlist_id = playlist_id.removeprefix("VL")
        with self._fetch_lock(playlist_id):
            cached = self._tracks.get(playlist_id) or self._visited.get(playlist_id)
            if cached and not refresh and not self._outdated(cached) and (playlist_id in self._tracks or time.time() - cached["fetched_at"] < 1800):
                return cached
            data = self._fetch(playlist_id)
            with self._cache_lock:
                if self.in_library(playlist_id) or playlist_id in ("LM", "SE") or data["owned"]:
                    self._store_tracks(playlist_id, data)
                else:
                    self._visited[playlist_id] = data
                    while len(self._visited) > 40:
                        self._visited.popitem(last=False)
            return data

    def is_cached(self, playlist_id: str) -> bool:
        return playlist_id in self._tracks or playlist_id in self._visited

    def cached_playlists(self) -> list[dict]:
        with self._cache_lock:
            return list(self._tracks.values())

    def title(self, playlist_id: str) -> str:
        for p in (self._playlists or {}).get("items", []):
            if p["id"] == playlist_id:
                return p["title"]
        known = self._tracks.get(playlist_id) or self._visited.get(playlist_id) or {}
        return known.get("title") or {"LM": "Liked Music", "SE": "Episodes for Later"}.get(playlist_id) or "Playlist"

    def resolve(self, ref: str) -> str:
        """Accept a playlist id, a link, or the exact title of a library playlist."""
        ref = (ref or "").strip()
        link = re.search(r"[?&]list=([A-Za-z0-9_-]+)", ref)
        ref = (link.group(1) if link else ref).removeprefix("VL")
        items = self.saved_playlists()
        if any(p["id"] == ref for p in items) or self.is_cached(ref):
            return ref
        named = [p["id"] for p in items if p["title"].casefold() == ref.casefold()]
        if len(named) == 1:
            return named[0]
        if len(named) > 1:
            raise AppError(f'Several playlists are called "{ref}". Use one of these ids: {", ".join(named)}')
        if re.fullmatch(r"(PL|RD|OLAK5uy_|LM$|SE$|UU|FL)[A-Za-z0-9_-]*", ref):
            return ref
        raise AppError(f'No playlist called "{ref}" in the library. Call list_playlists for valid ids.')

    def known_track(self, video_id: str) -> dict | None:
        with _seen_lock:
            if video_id in seen:
                return seen[video_id]
        with self._cache_lock:
            for data in self._tracks.values():
                for t in data["tracks"]:
                    if t["videoId"] == video_id:
                        return t
        return None

    # ---- snapshots: what a playlist looked like before something was taken out of it ----

    def snapshot(self, playlist_id: str, reason: str) -> str:
        data = self.tracks(playlist_id)
        key = f"{int(time.time() * 1000)}-{re.sub(r'[^A-Za-z0-9_-]', '', playlist_id)[:40]}"
        folder = DATA_DIR / "snapshots"
        save_json(folder / f"{key}.json", {
            "id": key, "at": time.time(), "reason": reason, "playlist_id": playlist_id, "title": self.title(playlist_id),
            "description": data.get("description") or "", "privacy": data.get("privacy") or "PRIVATE",
            "tracks": [{k: t.get(k) for k in SNAPSHOT_KEYS} for t in data["tracks"]],
        })
        for old in sorted(folder.glob("*.json"))[:-KEEP_SNAPSHOTS]:
            old.unlink(missing_ok=True)
        return key

    @staticmethod
    def snapshots() -> list[dict]:
        found = [load_json(p, None) for p in sorted((DATA_DIR / "snapshots").glob("*.json"), reverse=True)]
        return [s for s in found if s]

    # ---- playlist changes ------------------------------------------------

    @staticmethod
    def _ok(response: Any, message: str) -> None:
        status = response.get("status") if isinstance(response, dict) else response
        if "SUCCEEDED" not in str(getattr(status, "value", status)):
            raise AppError(message)

    def create(self, title: str, description: str = "", privacy: str = "PRIVATE") -> str:
        title = re.sub(r"[<>]", "", title).strip()[:150] or "New playlist"
        self.playlists()
        with self._write_lock:
            result = self.write(lambda yt: yt.create_playlist(title, description or "", privacy_status=privacy))
            if not isinstance(result, str):
                raise AppError("YouTube Music did not create the playlist.")
            with self._cache_lock:
                items = [{"id": result, "title": title, "count": 0, "thumb": None, "owned": True}]
                self._store_playlists(items + self._playlists["items"], self._playlists["fetched_at"])  # type: ignore[index]
                self._store_tracks(result, {
                    "id": result, "title": title, "description": description or "", "privacy": privacy, "owned": True,
                    "collaborative": False, "author": "", "thumb": None, "fetched_at": time.time(), "proven": True, "tracks": [],
                })
            return result

    def edit(self, playlist_id: str, **changes: Any) -> Any:
        """Change title, description, privacyStatus, collaboration, addToTop, sortOrder or voteOption."""
        if changes.get("title"):
            changes["title"] = re.sub(r"[<>]", "", changes["title"]).strip()[:150]
        with self._write_lock:
            result = self.write(lambda yt: yt.edit_playlist(playlist_id, **changes))
            self._ok(result, "YouTube Music refused that change. You can only edit playlists you made.")
            with self._cache_lock:
                for p in (self._playlists or {}).get("items", []):
                    if p["id"] == playlist_id and changes.get("title"):
                        p["title"] = changes["title"]
                if self._playlists:
                    self._store_playlists(self._playlists["items"], self._playlists["fetched_at"])
                data = self._tracks.get(playlist_id)
                if changes.get("sortOrder"):
                    self.forget_tracks(playlist_id)
                elif data:
                    renamed = {ours: changes[theirs] for ours, theirs in
                               (("title", "title"), ("description", "description"), ("privacy", "privacyStatus")) if changes.get(theirs)}
                    self._store_tracks(playlist_id, {**data, **renamed})
            return result

    def delete(self, playlist_id: str) -> str:
        with self._write_lock:
            key = self.snapshot(playlist_id, "deleted")
            result = self.write(lambda yt: yt.delete_playlist(playlist_id))
            if not isinstance(result, dict) or result.get("status"):  # success answers with a page command, not a status
                self._ok(result, "YouTube Music refused to delete this playlist. You can only delete playlists you made.")
            self._drop(playlist_id)
            return key

    def _drop(self, playlist_id: str) -> None:
        with self._cache_lock:
            self.forget_tracks(playlist_id)
            if self._playlists:
                rest = [p for p in self._playlists["items"] if p["id"] != playlist_id]
                self._store_playlists(rest, self._playlists["fetched_at"])

    def save_card(self, playlist_id: str, saved: bool) -> None:
        """Add someone else's playlist, album or podcast to the library, or take it out."""
        self.write(lambda yt: yt.rate_playlist(playlist_id, LikeStatus.LIKE if saved else LikeStatus.INDIFFERENT))
        if saved:
            with self._cache_lock:
                if self._playlists:
                    self._playlists["fetched_at"] = 0  # the next look at the library refetches it
        else:
            self._drop(playlist_id)

    def rate(self, video_ids: list[str], rating: str, progress: Progress = lambda a, b: None) -> int:
        """LIKE, DISLIKE or INDIFFERENT. One request per song, so it stops at the first refusal."""
        done = 0
        with self._write_lock:
            try:
                for v in dict.fromkeys(video_ids):
                    progress(done, len(video_ids))
                    self.write(lambda yt, v=v: yt.rate_song(v, LikeStatus(rating)))
                    done += 1
                    with _seen_lock:
                        if v in seen:
                            seen[v]["like"] = rating
            finally:
                if done:
                    self.forget_tracks("LM")
        return done

    def add(self, playlist_id: str, video_ids: list[str], progress: Progress, duplicates: bool = False) -> dict:
        wanted = [v for v in video_ids if v]
        if not duplicates or playlist_id == "LM":
            wanted = list(dict.fromkeys(wanted))
        if playlist_id == "LM":
            return {"added": self.rate(wanted, "LIKE", progress), "already_in_playlist": 0}
        with self._write_lock:
            present = set() if duplicates else {t["videoId"] for t in self.tracks(playlist_id)["tracks"]}
            todo = [v for v in wanted if v not in present]
            result: dict[str, Any] = {"added": 0, "already_in_playlist": len(wanted) - len(todo)}
            new_tracks, complete = [], True
            try:
                for part in chunks(todo, WRITE_CHUNK):
                    progress(result["added"], len(todo))
                    # duplicates=True only disables YouTube's all-or-nothing duplicate check;
                    # real duplicates were already removed above.
                    response = self.write(lambda yt, part=part: yt.add_playlist_items(playlist_id, part, duplicates=True))
                    self._ok(response, "YouTube Music refused to add these tracks. You may not own this playlist.")
                    result["added"] += len(part)
                    set_ids: dict[str, list[str]] = {}
                    for r in response.get("playlistEditResults") or []:
                        if r and r.get("videoId") and r.get("setVideoId"):
                            set_ids.setdefault(r["videoId"], []).append(r["setVideoId"])
                    for v in part:
                        known = self.known_track(v)
                        if known and set_ids.get(v):
                            new_tracks.append({**known, "setVideoId": set_ids[v].pop(0)})
                        else:
                            complete = False
                progress(result["added"], len(todo))
            except Exception as e:
                complete = False
                if isinstance(e, Cancelled):
                    raise
                message = str(explain(e))
                if not result["added"]:
                    raise AppError(message) from e
                result["error"] = f"Stopped early, {len(todo) - result['added']} tracks not added. {message}"
            finally:
                if result["added"] or not complete:
                    self._apply_edit(playlist_id, complete, lambda tracks: tracks + new_tracks)
            return result

    def remove(self, playlist_id: str, tracks: list[dict], progress: Progress) -> dict:
        if playlist_id == "LM":
            return {"removed": self.rate([t["videoId"] for t in tracks], "INDIFFERENT", progress)}
        with self._write_lock:
            gone: set[str] = set()
            result: dict[str, Any] = {"removed": 0, "snapshot_id": self.snapshot(playlist_id, f"{len(tracks)} removed")}
            complete = True
            try:
                for part in chunks(tracks, WRITE_CHUNK):
                    progress(len(gone), len(tracks))
                    status = self.write(lambda yt, part=part: yt.remove_playlist_items(playlist_id, part))
                    self._ok(status, "YouTube Music refused to remove these tracks.")
                    gone |= {t["setVideoId"] for t in part}
                progress(len(gone), len(tracks))
            except Exception as e:
                complete = False
                if isinstance(e, Cancelled):
                    raise
                message = str(explain(e))
                if not gone:
                    raise AppError(message) from e
                result["error"] = f"Stopped early, {len(tracks) - len(gone)} tracks not removed. {message}"
            finally:
                result["removed"] = len(gone)
                self._apply_edit(playlist_id, complete, lambda ts: [t for t in ts if t["setVideoId"] not in gone])
            return result

    def reorder(self, playlist_id: str, order: list[str], progress: Progress) -> int:
        """Put a playlist in the given order of setVideoIds, moving as few tracks as possible."""
        with self._write_lock:
            tracks = self.tracks(playlist_id)["tracks"]
            current = [t["setVideoId"] for t in tracks]
            if not all(current) or sorted(current) != sorted(order) or len(set(current)) != len(current):
                self.forget_tracks(playlist_id)
                raise AppError("This playlist changed meanwhile. Open it again and retry.")
            moves = plan_moves(current, order)
            if len(moves) > 50:
                self.snapshot(playlist_id, "reordered")
            done, complete = 0, False
            try:
                for item, before in moves:
                    progress(done, len(moves))
                    move = (item, before) if before else item
                    status = self.write(lambda yt, move=move: yt.edit_playlist(playlist_id, moveItem=move))
                    self._ok(status, "YouTube Music refused to reorder this playlist.")
                    done += 1
                complete = True
            finally:
                by_id = {t["setVideoId"]: t for t in tracks}
                self._apply_edit(playlist_id, complete, lambda _: [by_id[s] for s in order])
            return done

    def arrange(self, playlist_id: str, videos: list[str], progress: Progress = lambda a, b: None, most: int | None = 60) -> None:
        """Put songs back in a remembered order of video ids; others go to the end. Skipped when it takes over `most` moves."""
        places: dict[str, list[int]] = {}
        for i, v in enumerate(videos):
            places.setdefault(v, []).append(i)
        current, ranked = [], []
        for n, t in enumerate(self.tracks(playlist_id)["tracks"]):
            spots = places.get(t["videoId"])
            current.append(t["setVideoId"])
            ranked.append((spots.pop(0) if spots else len(videos) + n, t["setVideoId"]))
        if playlist_id == "LM" or not all(current):
            return
        order = [s for _, s in sorted(ranked)]
        if most is None or len(plan_moves(current, order)) <= most:
            self.reorder(playlist_id, order, progress)

    def _apply_edit(self, playlist_id: str, complete: bool, edit: Callable[[list], list]) -> None:
        """Mirror an edit into the cache, or drop the cache when the outcome is uncertain."""
        with self._cache_lock:
            data = self._tracks.get(playlist_id)
            if complete and data:
                self._store_tracks(playlist_id, {**data, "tracks": edit(data["tracks"])})
            else:
                self.forget_tracks(playlist_id)


def plan_moves(current: list[str], order: list[str]) -> list[tuple[str, str | None]]:
    """Fewest "move X before Y" steps from one order to another. Y is None for "to the end".

    Tracks on the longest increasing run already stand in the right order and stay put. The rest are placed from
    the last to the first, so the neighbour each one is placed before is always already in position.
    """
    from bisect import bisect_left

    rank = {s: i for i, s in enumerate(order)}
    tails: list[int] = []
    tail_at: list[int] = []
    back: list[int] = []
    seq = [rank[s] for s in current]
    for i, value in enumerate(seq):
        k = bisect_left(tails, value)
        back.append(tail_at[k - 1] if k else -1)
        if k == len(tails):
            tails.append(value)
            tail_at.append(i)
        else:
            tails[k], tail_at[k] = value, i
    keep, i = set(), tail_at[-1] if tail_at else -1
    while i >= 0:
        keep.add(seq[i])
        i = back[i]
    return [(order[k], order[k + 1] if k + 1 < len(order) else None) for k in range(len(order) - 1, -1, -1) if k not in keep]


library = Library()
