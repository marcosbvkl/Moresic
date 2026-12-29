"""Everything the app can do, once.

Each function decorated with @action is both a button in the interface (POST /api/do/<name>) and a tool the DJ can
call. Adding one here gives it to both. `ctx` is how an action reports progress, asks for permission or reaches the
player; the interface gets the quiet Context below and the DJ gets a version that talks to the chat.
"""

from __future__ import annotations

import csv
import io
import json
import random
import re
import threading
import time
from collections import Counter, OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import requests
from ytmusicapi.models.content.enums import PlaylistSortOrder, PlaylistVoteEditOptions

from . import VERSION, ai, bridge, collection, matching, search as finder
from . import for_you, listening, music_history, recommendations as discovery, stations
from .cache import SPOILS, pages
from .core import DATA_DIR, SETTINGS, AppError, fold, load_json, save_json, settings
from .youtube import entries, entry, library, shelves, thumb, track


class Context:
    """What an action may do besides returning data. This is the quiet version the interface uses."""

    agent = False
    provider_timer: finder.ProviderTimer | None = None

    def check(self) -> None:
        """Raises Cancelled when the user pressed stop."""

    def step(self, label: str, **extra: Any) -> None:
        self.check()

    def changed(self, playlist_id: str = "", created: bool = False) -> None:
        """A playlist changed, so whoever shows it should look again."""

    def rated(self, ids: list[str], like: str) -> None:
        """Songs were liked or disliked, so the hearts on screen should follow."""

    def confirm(self, question: str, items: list[str] | None = None, button: str = "Continue", always: bool = False) -> bool:
        return True  # the interface asks before it calls

    def client(self, name: str, **args: Any) -> Any:
        raise AppError("That needs the Moresic page to be open.")

    def ai(self) -> Any:
        return ai.client()

    def selection(self, selection_id: str) -> dict:
        raise AppError("Selections only exist in a DJ conversation.")

    def tracks_from(self, selection_id: str = "", video_ids: list[str] | None = None) -> list[dict]:
        if selection_id:
            return self.selection(selection_id)["tracks"]
        out, unknown = [], []
        for v in dict.fromkeys(video_ids or []):
            known = library.known_track(v)
            if not known and self.agent:
                unknown.append(v)
            else:
                out.append(known or track({"videoId": v}))
        if unknown:  # the model made them up
            raise AppError(f"{len(unknown)} video ids were never returned by a tool, so nothing was done. Search first.")
        if not out:
            raise AppError("No songs were given.")
        return out


@dataclass
class Action:
    name: str
    run: Callable[..., tuple[dict, str]]
    description: str
    properties: dict[str, dict]
    required: list[str]
    agent: bool
    ui: bool


ACTIONS: OrderedDict[str, Action] = OrderedDict()


def action(description: str, required: str = "", /, agent: bool = True, ui: bool = True, **properties: dict):
    def register(fn: Callable) -> Callable:
        ACTIONS[fn.__name__] = Action(fn.__name__, fn, description, properties, required.split(), agent, ui)
        return fn

    return register


def _s(description: str = "", *choices: str) -> dict:
    out: dict[str, Any] = {"type": "string"}
    if description:
        out["description"] = description
    if choices:
        out["enum"] = list(choices)
    return out


def _i(description: str) -> dict:
    return {"type": "integer", "description": description}


def _b(description: str) -> dict:
    return {"type": "boolean", "description": description}


def _l(description: str, kind: str = "string") -> dict:
    return {"type": "array", "items": {"type": kind}, "description": description}


SELECTION = _s("A selection_id from another tool. Best for more than a few songs")
VIDEOS = _l("Song ids returned by other tools")
PLAYLIST = _s("Playlist id, link, or exact title from the library")
ORDER = _s("Sort order", "a_to_z", "z_to_a", "recently_added")

_TYPES = {"string": str, "integer": int, "boolean": bool, "array": list, "number": (int, float), "object": dict}


def run(name: str, args: Any, ctx: Context) -> tuple[dict, str]:
    """Check the arguments and run one action."""
    act = ACTIONS.get(name)
    if not act or not (act.agent if ctx.agent else act.ui):
        raise AppError(f"There is no action called {name}.")
    if not isinstance(args, dict):
        raise AppError("The arguments must be an object.")
    args = {k: v for k, v in args.items() if v is not None}
    for key, value in args.items():
        spec = act.properties.get(key)
        if not spec:
            raise AppError(f"{name} has no option called {key}. It takes: {', '.join(act.properties) or 'nothing'}.")
        kind = _TYPES[spec["type"]]
        if spec["type"] == "integer" and isinstance(value, float) and value.is_integer():
            args[key] = value = int(value)
        if not isinstance(value, kind) or (spec["type"] in ("integer", "number") and isinstance(value, bool)):
            raise AppError(f"{key} must be a {spec['type']}.")
        if spec.get("enum") and value not in spec["enum"]:
            raise AppError(f"{key} must be one of: {', '.join(spec['enum'])}.")
        if spec["type"] == "array" and not all(isinstance(x, _TYPES[spec["items"]["type"]]) for x in value):
            raise AppError(f"{key} must be a list of {spec['items']['type']}s.")
    missing = [r for r in act.required if args.get(r) in (None, "")]
    if missing:
        raise AppError(f"{name} also needs: {', '.join(missing)}.")
    try:
        return act.run(ctx, **args)
    finally:
        # A batch may have committed several changes before cancellation.
        if name in SPOILS:
            pages.spoil(SPOILS[name])


def _n(count: int, one: str = "song") -> str:
    return f"{count:,} {one}{'' if count == 1 else 's'}"


# --------------------------------------------------------------------------
# Finding music
# --------------------------------------------------------------------------

KINDS = ("all", "songs", "videos", "albums", "artists", "playlists", "community_playlists", "featured_playlists",
         "podcasts", "episodes", "profiles")


@action("Search YouTube Music, the user's library or uploads. Filters include artist:, album:, title:, quoted phrases and -exclusions.", "query", query=_s(),
        type=_s("What to look for, default all", *KINDS), scope=_s("Where, default catalog", "catalog", "library", "uploads"),
        limit=_i("How many results, default 20"))
def search_music(ctx, query, type="all", scope="catalog", limit=20):
    ctx.step(f"Searching for {query}")
    q = finder.read(query)
    if q.device:
        local = search_library(ctx, query, limit=200)[0]
        rows = [t for t in local["tracks"] if type == "all" or finder.media_kind(t) == type]
        results = rows[:max(1, min(limit, 100))]
        return {"query": query, "results": results, "device": True}, f"Found {_n(len(results))} on this device"
    if not q.words:
        raise AppError("Enter a title, artist, album or other search term.")
    count = max(1, min(limit, 100))
    if scope == "library" and type in ("community_playlists", "featured_playlists"):
        raise AppError("Choose Playlists to search saved playlists, or use the catalogue for this filter.")
    kind = None if type == "all" or scope == "uploads" else type
    # Leave room for explicit exclusions, alternate uploads and unusable rows.
    size = min(100, max(20, count * 2 if q.constrained or scope == "uploads" else count))
    account = library.account_key
    raw = _ask_catalog(q.text, kind, size, scope, timer=ctx.provider_timer)
    results = finder.rank_results(q, raw, type, _mine() if type in ("all", "songs", "videos", "episodes") else {})[:count]
    _same_account(account)
    return {"query": query, "results": results}, f'Found {len(results)} results for "{query}"'


def _same_account(account: str) -> None:
    if library.account_key != account:
        raise AppError("You switched accounts. Search again to use the current account.")


def _mine() -> dict[str, dict]:
    """This immutable-by-convention mapping is replaced atomically with the postings."""
    _fresh_index()
    return finder.index.mine


def _fresh_index(wait: bool = False) -> None:
    from . import collection

    ix = finder.index
    account = library.account_key
    stamp = (account, library.version, finder.play_stamp(), collection.stamp(account))
    if ix.stamp == stamp:
        return
    # Only a play-count change may refresh asynchronously in a short preview. An account
    # change, playlist removal or deleted bookmark must take effect immediately.
    wait = wait or not ix.songs or not ix.stamp or ix.stamp[:2] != stamp[:2] or ix.stamp[3:] != stamp[3:]
    if not ix.rebuild.acquire(blocking=wait):
        return

    def build() -> None:
        try:
            if ix.stamp == stamp:
                return
            playlists = [{**p, "title": library.title(p["id"])} for p in library.cached_playlists()]
            saved = collection.saved_tracks(account, queues=True)
            ix.build(playlists, youtube_seen().values(), account=account, saved=saved)
            ix.stamp = stamp
        finally:
            ix.rebuild.release()

    if wait:
        build()
    else:
        threading.Thread(target=build, daemon=True).start()


def youtube_seen() -> dict[str, dict]:
    from .youtube import _seen_lock, seen

    with _seen_lock:
        return dict(seen)


@action('Search songs on this device, including saved queues, Listen later, bookmarks, cached playlists and recorded plays. '
        'Use in:"playlist name" and is:later, is:bookmark, is:queue, is:liked, is:played or is:unplayed. '
        'Combine with artist:, album:, title:, -word, -"negative phrases" and "exact words".',
        "query", query=_s(), limit=_i("Default 30, up to 200 per page"), offset=_i("Skip this many ranked tracks"))
def search_library(ctx, query, limit=30, offset=0):
    account = library.account_key
    q = finder.read(query)
    _fresh_index(wait=q.device or offset > 0 or limit > 12)
    size, offset = max(1, min(limit, 200)), max(0, offset)
    revision = finder.index.revision
    songs = finder.index.find(q, size + 1, offset)
    following = offset + size if len(songs) > size else None
    songs = songs[:size]
    matches = []
    if not q.device and not offset:
        lists = [{**p, "kind": "playlist", "subtitle": _n(p["count"]) if p.get("count") is not None else "Playlist"}
                 for p in library.known_playlists()]
        matches = finder.rank_cards(q, lists, local=True)[:max(1, min(limit, 40))]
    _same_account(account)
    return {"query": query, "tracks": songs, "playlists": matches, "next": following,
            "revision": revision}, f"Found {_n(len(songs))} in the library"


_answers = finder.Recent()


def _ask_catalog(text: str, kind: str | None, limit: int, scope: str = "catalog", *,
                 timer: finder.ProviderTimer | None = None) -> list[dict]:
    account = library.account_key

    def load() -> list[dict]:
        options = {} if scope == "catalog" else {"scope": scope}
        with timer or nullcontext():
            raw = library.read(lambda yt: yt.search(text, filter=kind, limit=limit, **options), public=scope == "catalog")
        _same_account(account)
        artist, out = None, []
        for item in raw or []:
            if not isinstance(item, dict):
                continue
            top = item.get("category") == "Top result"
            result = item.get("resultType")
            if top and result == "artist":
                artist = item.get("artists") or item.get("artist")
            elif artist and not item.get("category") and not item.get("artists"):
                item = {**item, "artists": artist}
            if result == "album" or kind == "albums":
                item = {**item, "year": str(item.get("year") or ""), "artists": item.get("artists") or item.get("artist")}
            try:
                found = entry(item)
            except (KeyError, TypeError, ValueError, AttributeError):
                continue  # a malformed thumbnail or one incomplete card should not lose a whole category
            if not found:
                continue
            if found.get("videoId"):
                if result in ("song", "video", "episode") or kind in ("songs", "videos", "episodes"):
                    media = result or (kind or "").rstrip("s")
                    found = {**found, "video": media == "video", "episode": media == "episode"}
            # Keep optional release details when present. Most song hits lack them.
            for key in ("year", "genre", "genres", "artistAliases", "artist_aliases"):
                value = item.get(key)
                if isinstance(value, (str, int, list)) and value:
                    found[key] = value
            if isinstance(item.get("artists"), list):
                aliases = [name for person in item["artists"] if isinstance(person, dict)
                           and isinstance(person.get("aliases"), list) for name in person["aliases"] if isinstance(name, str)]
                if aliases:
                    found["artist_aliases"] = aliases
            out.append({**found, "top": True} if top and not out else found)
        return out

    key = (account, scope, library.version, text.casefold(), kind, limit)
    answer = _answers.get(key, load, timer)
    _same_account(account)
    return answer


@action('Search everything at once, including matches on this device. Supports artist:, album:, title:, -word and "exact words".', "query", query=_s())
def search(ctx, query):
    ctx.step(f"Searching for {query}")
    q = finder.read(query)
    if q.device:
        tracks = search_library(ctx, query, limit=200)[0]["tracks"]
        empty = {kind: [] for kind in ("songs", "artists", "albums", "playlists", "videos", "podcasts", "episodes", "profiles")}
        return {"query": query, **empty, "mine": tracks, "top": None, "device": True}, "Showing songs on this device"
    if not q.words:
        raise AppError("Enter a title, artist, album or other search term.")
    account = library.account_key
    mine = _mine()

    def lookup(kind, limit):
        _same_account(account)
        return _ask_catalog(q.text, kind, limit, timer=ctx.provider_timer)

    try:
        out = finder.everything(q, lookup, mine)
    except AppError:
        _same_account(account)
        tracks = finder.index.find(q, 12)
        if not tracks:
            raise
        empty = {kind: [] for kind in ("songs", "artists", "albums", "playlists", "videos", "podcasts", "episodes", "profiles")}
        return {"query": query, **empty, "top": None, "mine": tracks, "partial": ["catalog"]}, "Showing matches on this device"
    out["mine"] = finder.index.find(q, 12)
    if out["mine"]:
        out["top"] = finder.pick_top(q, out, out["top"])
    _same_account(account)
    return {"query": query, **out}, f'Searched for "{query}"'


@action("What to show while someone is still typing.", "query", agent=False, query=_s(), type=_s("Search category", *KINDS))
def peek(ctx, query, type="all"):
    q = finder.read(query)
    if q.device:
        local = search_library(ctx, query, limit=8)[0]
        return {"suggestions": [], "songs": local["tracks"], "cards": []}, ""
    if not q.words:
        return {"suggestions": [], "songs": [], "cards": []}, ""
    account = library.account_key

    def complete():
        _same_account(account)
        return [] if q.constrained else suggest(ctx, q.text)[0]["suggestions"]

    def lookup():
        _same_account(account)
        return _ask_catalog(q.text, None if type == "all" else type, 20)

    # A completion would silently discard an artist, phrase or exclusion. Keep those searches literal.
    words, found = finder.preview(complete, lookup)
    results = finder.rank_results(q, found, type, _mine())
    _same_account(account)
    songs = [item for item in results if item.get("videoId")][:6]
    cards = [item for item in results if not item.get("videoId")][:5]
    return {"suggestions": words[:6], "songs": songs, "cards": cards}, ""


@action("Find a song from a description: a half remembered line, a film scene, a mood. Uses the AI model.", "description", agent=False,
        description=_s(), count=_i("Default 12"))
def search_by_description(ctx, description, count=12):
    ctx.step("Thinking about it")
    names = finder.describe(ai.respond, ctx.ai(), settings["model"], description, max(1, min(count, 30)))
    if not names:
        raise AppError("Nothing came to mind for that. Try describing it differently.")
    found, _ = match_songs(ctx, names)
    return found, f"Found {_n(len(found['tracks']))}"


@action("Search box suggestions, including past searches.", "query", agent=False, query=_s())
def suggest(ctx, query):
    if finder.read(query).device:
        return {"suggestions": []}, ""
    account = library.account_key
    found = library.read(lambda yt: yt.get_search_suggestions(query, detailed_runs=True), public=True)
    _same_account(account)
    suggestions = {}
    for s in found or []:
        text = s.get("text") if isinstance(s, dict) else s
        if not isinstance(text, str) or not text.strip():
            continue
        key = finder.normal(text)
        past = isinstance(s, dict) and bool(s.get("fromHistory"))
        if key and (key not in suggestions or past):
            suggestions[key] = {"text": text, "past": past}
    return {"suggestions": list(suggestions.values())}, "Suggestions"


@action("Remove one past search from the YouTube Music search history.", "text", text=_s("The exact past search"))
def forget_search(ctx, text):
    def remove(yt):
        found = yt.get_search_suggestions(text, detailed_runs=True)
        at = [i for i, s in enumerate(found) if s.get("fromHistory") and s["text"].casefold() == text.casefold()]
        return bool(at) and yt.remove_search_suggestions(found, at)

    if not library.write(remove):
        raise AppError("That search is not in your history any more.")
    return {"removed": text}, f'Forgot the search "{text}"'


@action("The personal YouTube Music home page: listen again, mixes, recommendations.", shelves=_i("How many rows, default 8"))
def get_home(ctx, shelves=8):
    ctx.step("Opening your home page")
    limit = max(1, min(shelves, 25))
    rows = discovery.home(lambda: _shelves(library.read(lambda yt: yt.get_home(limit=limit), public=True)))
    return {"shelves": rows}, "Read the home page"


_shelves = shelves


@action("What is new: new releases, trending, new videos, top episodes, moods and genres.")
def get_explore(ctx):
    ctx.step("Looking at what is new")
    raw = library.read(lambda yt: yt.get_explore(), public=True)
    rows = []
    for key, title in (("new_releases", "New albums and singles"), ("trending", "Trending"), ("top_songs", "Top songs"),
                       ("new_videos", "New music videos"), ("top_episodes", "Popular episodes"), ("moods_and_genres", "Moods and genres")):
        section = raw.get(key)
        items = entries(section.get("items") if isinstance(section, dict) else section)
        if items:
            rows.append({"title": title, "items": items})
    return {"shelves": rows}, "Read what is new"


@action("Charts for a country: top videos playlists and top artists.", country=_s("Two letter code, ZZ for the whole world (default)"))
def get_charts(ctx, country="ZZ"):
    ctx.step("Reading the charts")
    raw = library.read(lambda yt: yt.get_charts(country.upper()), public=True)
    rows = []
    for key, value in raw.items():
        items = entries(value.get("items") if isinstance(value, dict) else value if isinstance(value, list) else [])
        if key != "countries" and items:
            rows.append({"title": {"videos": "Top music videos", "artists": "Top artists"}.get(key, key.replace("_", " ").capitalize()), "items": items})
    return {"country": country.upper(), "countries": raw.get("countries", {}).get("options") or [], "shelves": rows}, "Read the charts"


@action("Every mood and genre page, for example Chill, Focus, Jazz.")
def get_moods(ctx):
    raw = library.read(lambda yt: yt.get_mood_categories(), public=True)
    return {"shelves": [{"title": t, "items": entries(items)} for t, items in raw.items()]}, "Read moods and genres"


@action("Playlists, songs and albums for one mood or genre.", "mood", mood=_s("Its name, or an id from get_moods"))
def get_mood(ctx, mood):
    raw = library.read(lambda yt: yt.get_mood_categories(), public=True)
    names = {fold(c["title"]): c for items in raw.values() for c in items}
    found = names.get(fold(mood)) or next((c for c in names.values() if c["params"] == mood), None)
    if not found:
        raise AppError(f"No mood called {mood}. There are: {', '.join(c['title'] for c in names.values())}.")
    rows = _shelves(library.read(lambda yt: yt.get_moods_genres(found["params"]), public=True))
    return {"title": found["title"], "shelves": rows}, f"Opened {found['title']}"


SECTIONS = {"songs": "Top songs", "albums": "Albums", "singles": "Singles and EPs", "videos": "Videos", "shows": "Shows",
            "playlists": "Playlists", "podcasts": "Podcasts", "episodes": "Episodes", "related": "Fans might also like"}


def _artist(artist_id: str) -> dict:
    def load(yt):
        problem = None
        for fetch in (yt.get_artist, yt.get_user, yt.get_channel):  # some ids are plain users or podcast channels
            try:
                return fetch(artist_id)
            except (KeyError, IndexError, TypeError) as e:
                problem = problem or e
        raise problem

    if artist_id.startswith("FEmusic_library_privately_owned_artist"):
        songs = library.read(lambda yt: yt.get_library_upload_artist(artist_id, limit=500))
        return {"name": (songs[0].get("artists") or [{}])[0].get("name") if songs else "Uploads", "songs": {"results": songs}}
    return library.read(load, public=True)


@action("An artist, user or podcast channel: bio, listeners, top songs, albums, singles, videos, similar artists.", "artist_id",
        artist_id=_s("Artist id from a search or a song"))
def get_artist(ctx, artist_id):
    ctx.step("Opening the artist")
    raw = _artist(artist_id)
    rows = []
    for key, title in SECTIONS.items():
        section = raw.get(key)
        items = entries(section.get("results")) if isinstance(section, dict) else []
        if items:
            more = bool(section.get("params")) or (key == "songs" and bool(section.get("browseId")))
            rows.append({"title": title, "key": key, "items": items, "more": more})
    name = raw.get("name") or raw.get("title") or "Artist"
    return {
        "id": artist_id, "title": name, "description": raw.get("description") or "", "thumb": thumb(raw.get("thumbnails"), 900),
        "subscribers": raw.get("subscribers"), "listeners": raw.get("monthlyListeners"), "following": bool(raw.get("subscribed")),
        "channelId": raw.get("channelId") or artist_id, "radioId": raw.get("radioId"), "shelves": rows,
    }, f"Opened {name}"


@action("The complete list of an artist's albums, singles, songs or videos.", "artist_id kind", artist_id=_s("Artist id"),
        kind=_s("", "songs", "albums", "singles", "videos", "shows", "playlists"),
        order=_s("For albums and singles", "Recency", "Popularity", "Alphabetical order"))
def get_artist_releases(ctx, artist_id, kind, order=None):
    raw = _artist(artist_id)
    section = raw.get(kind) if isinstance(raw.get(kind), dict) else {}
    ctx.step(f"Listing {kind} by {raw.get('name') or 'this artist'}")
    browse, params, items = section.get("browseId"), section.get("params"), section.get("results") or []
    if browse and str(browse).startswith("VL"):
        items = library.tracks(browse)["tracks"]
    elif browse and params and kind in ("albums", "singles", "shows"):
        items = entries(library.read(lambda yt: yt.get_artist_albums(browse, params, limit=None, order=order), public=True))
    elif params and kind in ("playlists", "videos"):
        fetch = "get_user_playlists" if kind == "playlists" else "get_user_videos"
        items = entries(library.read(lambda yt: getattr(yt, fetch)(artist_id, params), public=True))
    else:
        items = entries(items)
    return {"title": f"{SECTIONS.get(kind, kind)} by {raw.get('name') or 'this artist'}", "items": items}, f"Listed {len(items)} {kind}"


@action("An album or single with all its tracks.", "album_id", album_id=_s("Album id from a search, artist or song"))
def get_album(ctx, album_id):
    ctx.step("Opening the album")

    def load(yt):
        real = yt.get_album_browse_id(album_id) if album_id.startswith("OLAK") else album_id
        if not real:
            raise AppError("YouTube Music could not find that album.")
        if real.startswith("FEmusic_library_privately_owned"):
            return yt.get_library_upload_album(real)
        return yt.get_album(real)

    raw = library.read(load, public=True)
    art = thumb(raw.get("thumbnails"), 500)
    people = [{"name": a["name"], "id": a.get("id")} for a in raw.get("artists") or [] if a.get("name")]
    songs = [track(t, thumb=thumb(raw.get("thumbnails"), 60), album=raw.get("title"), albumId=album_id) for t in raw.get("tracks") or []]
    rows = [{"title": "Other versions", "items": entries(raw.get("other_versions"))},
            {"title": "You might also like", "items": entries(raw.get("related_recommendations"))}]
    return {
        "id": album_id, "title": raw.get("title"), "type": raw.get("type") or "Album", "year": raw.get("year"), "thumb": art,
        "people": people, "artists": ", ".join(p["name"] for p in people), "description": raw.get("description") or "",
        "playlistId": raw.get("audioPlaylistId"), "saved": raw.get("likeStatus") == "LIKE", "duration": raw.get("duration"),
        "tracks": songs, "shelves": [r for r in rows if r["items"]],
    }, f"Opened {raw.get('title')}"


@action("A podcast with its episodes.", "podcast_id", podcast_id=_s("Podcast id"))
def get_podcast(ctx, podcast_id):
    ctx.step("Opening the podcast")
    raw = library.read(lambda yt: yt.get_podcast(podcast_id, limit=300), public=True)
    show = {"id": podcast_id, "name": raw.get("title")}
    author = raw.get("author") or {}
    return {
        "id": podcast_id, "title": raw.get("title"), "author": author.get("name"), "authorId": author.get("id"),
        "description": raw.get("description") or "", "thumb": thumb(raw.get("thumbnails"), 500), "saved": bool(raw.get("saved")),
        "playlistId": podcast_id.removeprefix("MPSP"), "tracks": [track({**e, "podcast": show}) for e in raw.get("episodes") or []],
    }, f"Opened {raw.get('title')}"


@action("Details of a song or episode: views, release date, description and who wrote, performed and produced it.", "video_id",
        video_id=_s("Song id"))
def get_song_details(ctx, video_id):
    ctx.step("Looking up the details")
    known = library.known_track(video_id) or {}

    def load(yt):
        return yt.get_song(video_id)

    raw = library.read(load, public=True)
    about, page = raw.get("videoDetails") or {}, (raw.get("microformat") or {}).get("microformatDataRenderer") or {}
    credits: list[dict] = []
    try:
        found = library.read(lambda yt: yt.get_song_credits(known.get("creditsId") or f"MPTC{video_id}"), public=True)
        sections = [v for k, v in found.items() if k != "other_sections"] + (found.get("other_sections") or [])
        credits = [{"role": s["localized_title"], "names": s["data"]} for s in sections if isinstance(s, dict) and s.get("data")]
    except AppError:
        pass
    description = page.get("description") or ""
    if known.get("episode"):
        try:
            description = library.read(lambda yt: yt.get_episode(f"MPED{video_id}"), public=True).get("description") or description
        except AppError:
            pass
    return {
        "video_id": video_id, "title": known.get("title") or about.get("title"), "artists": known.get("artists") or about.get("author"),
        "album": known.get("album"), "views": int(about.get("viewCount") or 0), "published": (page.get("publishDate") or "")[:10],
        "length_seconds": int(about.get("lengthSeconds") or 0), "description": str(description), "credits": credits,
    }, f"Looked up {known.get('title') or about.get('title')}"


@action("Songs, artists and playlists related to a song.", "video_id", video_id=_s("Song id"))
def get_related(ctx, video_id):
    ctx.step("Finding related music")
    account = discovery._online_account()
    watch = library.read(lambda yt: yt.get_watch_playlist(video_id), public=True)
    rows = []
    if watch.get("related"):
        try:
            rows = _shelves(library.read(lambda yt: yt.get_song_related(watch["related"]), public=True))
        except AppError:
            if not watch.get("tracks"):
                raise
    if account != library.account_key:
        raise AppError("Your account changed. Open related music again.")
    station = [track(t) for t in watch.get("tracks") or [] if t.get("videoId")]
    rows = discovery.related(discovery.profile(PLAYS_FILE), rows, video_id, station)
    return {"shelves": rows}, "Found related music"


_lyrics: OrderedDict[str, dict] = OrderedDict()


def _lrclib(t: dict) -> dict | None:
    """Community lyrics. Only the title, artist and length are sent."""
    ask = {"track_name": t["title"], "artist_name": t["artists"].split(", ")[0]}
    headers = {"User-Agent": "music-player/1.0"}
    try:
        r = requests.get("https://lrclib.net/api/get", params={**ask, "duration": t.get("seconds") or None}, headers=headers, timeout=8)
        found = r.json() if r.ok else None
        if not found:
            r = requests.get("https://lrclib.net/api/search", params=ask, headers=headers, timeout=8)
            near = [x for x in (r.json() if r.ok else []) if not t.get("seconds") or abs((x.get("duration") or 0) - t["seconds"]) < 8]
            found = next((x for x in near if x.get("syncedLyrics")), near[0] if near else None)
    except (requests.RequestException, ValueError):
        return None
    if not found:
        return None
    timed = [{"t": int(m[1]) * 60 + float(m[2]), "text": m[3].strip()}
             for m in re.finditer(r"^\[(\d+):(\d+(?:\.\d+)?)\](.*)$", found.get("syncedLyrics") or "", re.M)]
    if not timed and not found.get("plainLyrics"):
        return None
    return {"timed": timed, "text": found.get("plainLyrics") or "", "source": "LRCLIB"}


@action("Lyrics of a song, with timings when there are any.", "video_id", video_id=_s("Song id"))
def get_lyrics(ctx, video_id):
    ctx.step("Finding the lyrics")
    if video_id in _lyrics:
        return _lyrics[video_id], "Found the lyrics"
    t = library.known_track(video_id) or {}
    out = {"timed": [], "text": "", "source": ""}
    try:
        watch = library.read(lambda yt: yt.get_watch_playlist(video_id), public=True)
        if not t and watch["tracks"]:
            t = track(watch["tracks"][0])
        if watch.get("lyrics"):
            found = library.mobile(lambda yt: yt.get_lyrics(watch["lyrics"], timestamps=True))
            if found and found["hasTimestamps"]:
                lines = [{"t": line.start_time / 1000, "text": line.text} for line in found["lyrics"]]
                out = {"timed": lines, "text": "\n".join(x["text"] for x in lines), "source": found.get("source") or ""}
            elif found:
                out = {"timed": [], "text": found["lyrics"], "source": found.get("source") or ""}
    except Exception:  # lyrics are a nicety: fall through to the other source
        pass
    if not out["timed"] and settings["lyrics_fallback"] and t.get("title") and not t.get("episode"):
        other = _lrclib(t)
        if other and (other["timed"] or not out["text"]):
            out = other
    _lyrics[video_id] = out
    while len(_lyrics) > 300:
        _lyrics.popitem(last=False)
    return out, "Found the lyrics" if out["text"] else "There are no lyrics for this one"


def _radio(video_id: str = "", playlist_id: str = "", artist_id: str = "", limit: int = 50, shuffle: bool = False) -> list[dict]:
    if artist_id:
        playlist_id = _artist(artist_id).get("radioId") or ""
        if not playlist_id:
            raise AppError("This artist has no radio.")
    elif playlist_id and not playlist_id.startswith("RD"):
        playlist_id = f"RDAMPL{playlist_id}"
    raw = library.read(lambda yt: yt.get_watch_playlist(videoId=video_id or None, playlistId=playlist_id or None, limit=limit,
                                                       radio=bool(video_id), shuffle=shuffle and not video_id), public=True)
    return [track(t) for t in raw["tracks"]][: max(limit, 1)]


MIX_MODE = _s("Balance favorites and new music (mix), lean into familiar songs or discover new ones", "mix", "familiar", "discover")
EXCLUDE_IDS = _l("Queue ids, oldest first. The latest 500 are also checked for alternate versions.")
MIX_CLEAN = _b("Skip songs marked explicit in automatic picks")
STATION_OPTIONS = dict(mode=MIX_MODE, exclude_ids=EXCLUDE_IDS, clean=MIX_CLEAN, limit=_i("Default 36, up to 100"),
                       variation=_i("Use another number for a fresh set"), local_only=_b("Only use cached metadata"))


@action("Build a mood station using two complementary searches plus the listener's taste and relevant playlists.",
        "mood", mood=_s("Mood", *stations.STYLES),
        style=_i("Zero-based style. " + ". ".join(k + ": " + ", ".join(s.label for s in v) for k, v in stations.STYLES.items())),
        **STATION_OPTIONS)
def get_station(ctx, mood, style=0, mode="mix", variation=0, exclude_ids=(), clean=False, local_only=False, limit=36):
    ctx.step("Tuning the station")
    data = stations.mood_station(ctx, PLAYS_FILE, _ask_catalog, mood, style, mode, variation, exclude_ids,
                                 clean, local_only, max(1, min(100, limit)))
    return data, f"Chose {_n(len(data['tracks']))} for {data['title']}"


@action("Create one mix inspired by two to four different songs. Favor music connecting several of them and omit the starters.",
        "video_ids", video_ids=VIDEOS, **STATION_OPTIONS)
def get_blend(ctx, video_ids, mode="mix", variation=0, exclude_ids=(), clean=False, local_only=False, limit=36):
    if ctx.agent and any(not library.known_track(v) for v in video_ids):
        raise AppError("Search for the starting songs first. Use the track IDs returned by that search.")
    ctx.step("Blending the starting songs")
    data = stations.blend(ctx, PLAYS_FILE, video_ids, mode, variation, exclude_ids, clean, local_only, max(1, min(100, limit)))
    return data, f"Blended {_n(len(data['tracks']))} from the starting songs"


@action("Find songs in the style of the listener’s favorites. Show the musical connections behind each pick. "
        "Optionally use just one starting song, or request unfamiliar songs, new artists or the listener's library.",
        video_id=_s("Optional starting song id"),scope=_s("Discovery filter",*for_you.SCOPES),
        variation=_i("Use another number to explore different directions"),exclude_ids=EXCLUDE_IDS,clean=MIX_CLEAN,
        local_only=_b("Only search available music metadata on this device"),limit=_i("Default 36, up to 72"))
def get_discovery(ctx,video_id="",scope="all",variation=0,exclude_ids=(),clean=False,local_only=False,limit=36):
    if ctx.agent and video_id and not library.known_track(video_id):
        raise AppError("Use a starting song returned by search or the library.")
    ctx.step("Looking for songs in your style")
    data=for_you.discover(ctx,PLAYS_FILE,video_id,scope,variation,exclude_ids,clean,local_only,max(1,min(72,limit)))
    return data, f"Found {_n(len(data['tracks']))} for discovery"


@action("Build a personal mix from listening, likes, playlists and similar songs. Optionally start from one specific song.",
        video_id=_s("Song id for a session mix"), mode=MIX_MODE, exclude_ids=EXCLUDE_IDS, limit=_i("Default 24, up to 100"),
        variation=_i("Use another number for a fresh set"), local_only=_b("Use only the library and cached results"), clean=MIX_CLEAN)
def get_recommendations(ctx, video_id="", mode="mix", exclude_ids=(), limit=24, variation=0, local_only=False, clean=False):
    ctx.step("Choosing songs for you")
    result = discovery.recommendations(ctx, PLAYS_FILE, mode, video_id, max(1, min(limit, 100)), exclude_ids, variation, local_only, clean)
    return result, f"Chose {_n(len(result['tracks']))} for you"


@action("An endless-style station of similar songs, from a song, an artist or a playlist. Returns the songs without playing them.",
        video_id=_s("Start from this song"), artist_id=_s("Or from this artist"), playlist_id=_s("Or from this playlist"),
        limit=_i("How many songs, default 50"), mode=MIX_MODE, exclude_ids=EXCLUDE_IDS, clean=MIX_CLEAN)
def get_radio(ctx, video_id="", artist_id="", playlist_id="", limit=50, mode="mix", exclude_ids=(), clean=False):
    if not (video_id or artist_id or playlist_id):
        raise AppError("Give a song, an artist or a playlist to start from.")
    ctx.step("Tuning a station")
    limit = max(1, min(limit, 100))
    direct = video_id and limit == 1 and not exclude_ids  # opening a link, not an autoplay suggestion
    pool = 100 if len(exclude_ids) > 25 else min(100, max(25, limit + (25 if exclude_ids else 0)))
    if direct or (video_id and not (artist_id or playlist_id)):
        songs = discovery.song_radio(ctx, PLAYS_FILE, video_id, mode, exclude_ids, pool, limit, clean)
    else:
        songs = _radio(video_id, library.resolve(playlist_id) if playlist_id else "", artist_id, pool)
        songs = discovery.radio(discovery.profile(PLAYS_FILE), songs, video_id, mode, exclude_ids, limit, clean)
    return {"tracks": songs}, f"Tuned a station of {_n(len(songs))}"


def _likeness(wanted: str, t: dict) -> float:
    return matching.likeness(matching.parse(wanted),t)


def _resolve_recording(request: matching.Request, avoid=(), local=False) -> tuple[dict | None, list[dict]]:
    """Keep uncertain alternatives for review. Never substitute one silently."""
    found = []
    if local and request.artist:
        found = finder.index.find(finder.read(request.query), 8)
        ranked = matching.rank(request,found,avoid)
        if ranked and ranked[0][0] >= .98 and (hit := matching.confident(request,ranked)):
            return hit, []
    for kind in ("songs", "videos"):
        found.extend(_try(lambda: _ask_catalog(request.query,kind,12)) or [])
        ranked = matching.rank(request,found,avoid)
        hit = matching.confident(request,ranked)
        if hit and (ranked[0][0] >= .98 or kind == "videos"):
            return hit, []
    return None, [discovery._public(t) for _,t in ranked[:4]]


def _match(wanted: str, avoid=(), original: dict | None = None) -> dict | None:
    return _resolve_recording(matching.parse(wanted, original),avoid)[0]


@action("Find many songs at once by name. Use it to turn songs you thought of, or a pasted list, into real tracks. "
        "Returns a selection of what was found and the names that were not.", "songs",
        songs=_l('Up to 200 lines like "Artist - Title"'))
def match_songs(ctx, songs):
    names = [s.strip()[:200] for s in songs if s.strip()][:200]
    if not names:
        raise AppError("The list is empty.")
    _fresh_index(wait=True)
    account = library.account_key
    rows = [matching.parse(name) for name in names]
    requests = list(dict.fromkeys(rows))  # resolve a repeat only once, then restore its position
    found = {}
    with ThreadPoolExecutor(min(6, len(requests))) as pool:
        for i, value in enumerate(pool.map(lambda r: _resolve_recording(r, local=True), requests)):
            if library.account_key != account:
                raise AppError("Account changed while matching. Open the list again.")
            found[requests[i]] = value
            ctx.step("Finding the songs", done=i + 1, total=len(requests))
    hits = [found[row][0] for row in rows if found[row][0]]
    missing = [name for name, row in zip(names, rows) if not found[row][0]]
    response = {"tracks": hits, "not_found": missing}
    if not ctx.agent:
        response["matches"] = [{"videoId": (found[row][0] or {}).get("videoId"), "options": found[row][1]} for row in rows]
    return response, f"Found {len(hits)} of {_n(len(names))}"


def _try(fn: Callable[[], Any]) -> Any:
    try:
        return fn()
    except AppError:
        return None


# The page names the song itself in the next one and in log_play: a queue kept from last time is new to this process.
ABOUT_SONG = {k: _s() for k in ("title", "artists", "album", "thumb")}
SIGNAL_METADATA = dict(profile=_s("Current device profile"), explicit=_b("Marked explicit"), episode=_b("Podcast episode"),
                       artist_names=_l("Credited artist names"), artist_ids=_l("Matching channel IDs, empty if unknown"),
                       **ABOUT_SONG)


def _named(video_id: str, about: dict) -> dict | None:
    return library.known_track(video_id) or (track({"videoId": video_id, **about}, thumb=about.get("thumb")) if about.get("title") else None)


def _listener(profile: str) -> str:
    account = library.account_key
    if profile and profile != collection.profile(account):
        raise AppError("Your account changed. Open the song again.")
    return account


def _signal_song(video_id: str, *, artist_names=(), artist_ids=(), episode=False, explicit=False, **about):
    """Recover real credits from a restored queue when the song index is empty."""
    if ((artist_ids and len(artist_ids) != len(artist_names)) or len(artist_names) > 80
            or any(len(name) > 512 for name in artist_names) or any(len(i) > 256 for i in artist_ids)):
        raise AppError("Use the credits shown on the song.")
    people = [{"name": name, "id": artist_ids[i] if artist_ids else ""} for i, name in enumerate(artist_names) if name]
    if people:
        about["artists"] = people
    if episode:
        about["videoType"] = "MUSIC_VIDEO_TYPE_PODCAST_EPISODE"
    t = _named(video_id, {**about, "isExplicit": explicit})
    if not t:
        return None
    existing = t.get("people") or []
    if people and not any(p.get("id") for p in existing):
        t = {**t, "people": people, "artists": ", ".join(p["name"] for p in people)}
    return {**t, "episode": bool(episode or t.get("episode")), "explicit": bool(explicit or t.get("explicit"))}


@action("Tune Moresic recommendations on this device. Does not change YouTube Music.", "signal",
        agent=False, video_id=_s(), signal=_s("", "more", "hide", "undo", "skip", "hide_artist", "undo_artist"),
        artist=_s("Credited artist name"), artist_id=_s("Artist channel id if known"), **SIGNAL_METADATA)
def recommendation_feedback(ctx, signal, video_id="", artist="", artist_id="", profile="", **about):
    account = _listener(profile)
    if signal in ("hide_artist", "undo_artist"):
        return discovery.respond_artist(signal, artist, artist_id, video_id, account=account), "Updated artist preferences"
    if not video_id:
        raise AppError("Choose a song to update recommendations.")
    song = _signal_song(video_id, **about) if signal != "undo" else None
    return discovery.respond(video_id, signal, song, account=account), "Updated recommendations"


@action("Songs hidden from recommendations and songs you requested more of.", agent=False)
def get_recommendation_feedback(ctx):
    return discovery.feedback(), "Read recommendation preferences"


@action("Another version of a song that cannot be played here.", "video_id", agent=False, video_id=_s(), tried=_l("Ids already tried"), **ABOUT_SONG)
def find_playable(ctx, video_id, tried=(), **about):
    t = _named(video_id, about)
    if not t or not t.get("title"):
        raise AppError("Nothing is known about this song.")
    hit = _match(t["title"], {video_id, *tried}, original=t)
    if not hit:
        raise AppError("No other version was found.")
    return {"track": hit}, "Found another version"


# --------------------------------------------------------------------------
# The user's library
# --------------------------------------------------------------------------


@action("Every playlist in the library: id, title, number of songs, and whether the user owns it.", refresh=_b("Ask YouTube Music again"))
def list_playlists(ctx, refresh=False):
    ctx.step("Reading your library")
    data = library.playlists(refresh)
    return {"playlists": data["items"], "fetched_at": data["fetched_at"]}, f"Read {_n(len(data['items']), 'playlist')}"


SECTION_CALLS = {
    "songs": "get_library_songs", "albums": "get_library_albums", "artists": "get_library_artists",
    "subscriptions": "get_library_subscriptions", "podcasts": "get_library_podcasts", "channels": "get_library_channels",
    "uploads": "get_library_upload_songs", "upload_albums": "get_library_upload_albums", "upload_artists": "get_library_upload_artists",
}


@action("One part of the library: saved songs, albums, artists, followed artists, podcasts, channels or uploads.", "section",
        section=_s("", *SECTION_CALLS), order=ORDER, limit=_i("Most items to read, default 200"))
def get_library(ctx, section, order=None, limit=200):
    ctx.step("Reading your library")
    raw = library.read(lambda yt: getattr(yt, SECTION_CALLS[section])(limit=max(1, min(limit, 5000)), order=order))
    items = entries(raw)
    if not items and library.status(force=True)["state"] != "ok":
        raise AppError("Your YouTube Music sign-in has expired. Sign in again in Settings.")
    return {"section": section, "items": items}, f"Read {len(items)} {section.replace('_', ' ')}"


@action("What was played recently on this YouTube Music account, newest first.")
def get_history(ctx):
    ctx.step("Reading your history")
    return music_history.read_page(library.account_key), "Read your history"


@action("Take songs out of the YouTube Music play history.", selection_id=SELECTION, video_ids=VIDEOS)
def remove_from_history(ctx, selection_id="", video_ids=None):
    songs = ctx.tracks_from(selection_id, video_ids)
    ids = {t["videoId"] for t in songs}
    tokens = [t["feedbackToken"] for t in library.read(lambda yt: yt.get_history()) if t.get("videoId") in ids and t.get("feedbackToken")]
    if not tokens:
        raise AppError("Those songs are not in your history any more.")
    if not ctx.confirm(f"Remove {_n(len(songs))} from your play history?", _lines(songs), "Remove"):
        return {"removed": 0, "note": "The user said no."}, "Kept your history"
    library.write(lambda yt: yt.remove_history_items(tokens))
    return {"removed": len(tokens)}, f"Removed {_n(len(songs))} from your history"


def _lines(songs: list[dict]) -> list[str]:
    return [f"{t['title']} - {t['artists']}" if t.get("artists") else t["title"] for t in songs]


@action("Like, dislike, or clear the rating of songs. Liked songs go to Liked Music.", "rating",
        rating=_s("", "like", "dislike", "none"), selection_id=SELECTION, video_ids=VIDEOS)
def rate_songs(ctx, rating, selection_id="", video_ids=None):
    songs = ctx.tracks_from(selection_id, video_ids)
    word = {"like": "Liked", "dislike": "Disliked", "none": "Cleared the rating of"}[rating]
    if len(songs) > 50 and not ctx.confirm(f"{word.replace('ed', 'e', 1) if rating != 'none' else 'Clear the rating of'} {_n(len(songs))}?", _lines(songs), "Yes"):
        return {"rated": 0, "note": "The user said no."}, "Left the ratings alone"
    done = _rate(ctx, songs, {"like": "LIKE", "dislike": "DISLIKE", "none": "INDIFFERENT"}[rating])
    return {"rated": done, "rating": rating}, f"{word} {_n(done)}"


def _rate(ctx, songs: list[dict], value: str) -> int:
    """Editing Liked Music and pressing the rating buttons are the same operation."""
    songs = list({t["videoId"]: t for t in songs if t.get("videoId")}.values())
    ids = [t["videoId"] for t in songs]
    liked_before = next((p["tracks"] for p in library.cached_playlists() if p["id"] == "LM"), None)
    done = 0

    def progress(completed, total):
        nonlocal done
        done = completed
        ctx.step("Rating songs", done=done, total=total)

    try:
        done = library.rate(ids, value, progress)
    finally:
        # YouTube commits each rating separately. A refusal or cancellation
        # halfway through a batch still changes the earlier, confirmed songs.
        if done:
            discovery.rated(songs[:done], value, liked_before)
            pages.spoil(SPOILS["rate_songs"])
            ctx.rated(ids[:done], value)
            ctx.changed("LM")
    return done


def _tokens(t: dict, key: str) -> dict:
    """Feedback tokens belong to an account and expire, so read them fresh."""
    fresh = library.read(lambda yt: yt.get_watch_playlist(t["videoId"], limit=1))["tracks"]
    return (track(fresh[0]) if fresh else {}).get(key) or {}


@action("Save songs to the library, or take them out. This is separate from liking them.", "saved",
        saved=_b("true to save, false to remove"), selection_id=SELECTION, video_ids=VIDEOS)
def save_songs(ctx, saved, selection_id="", video_ids=None):
    songs = ctx.tracks_from(selection_id, video_ids)
    tokens = []
    for i, t in enumerate(songs):
        ctx.step("Updating your library", done=i, total=len(songs))
        token = _tokens(t, "tokens").get("add" if saved else "remove")
        if token:
            tokens.append(token)
    if not tokens:
        raise AppError("YouTube Music does not allow that for these songs. Music videos cannot be saved to the library, only liked.")
    library.write(lambda yt: yt.edit_song_library_status(tokens))
    return {"changed": len(tokens), "skipped": len(songs) - len(tokens)}, f"{'Saved' if saved else 'Removed'} {_n(len(tokens))}"


@action("Pin a song to Listen Again on the home page, or unpin it.", "video_id pinned", video_id=_s("Song id"), pinned=_b("true to pin"))
def pin_song(ctx, video_id, pinned):
    token = _tokens({"videoId": video_id}, "pinTokens").get("pin" if pinned else "unpin")
    if not token:
        raise AppError("YouTube Music does not allow pinning this song.")
    library.write(lambda yt: yt.edit_song_library_status([token]))
    return {"pinned": pinned}, "Pinned it" if pinned else "Unpinned it"


@action("Save an album, someone else's playlist or a podcast to the library, or take it out.", "id saved",
        id=_s("Album, playlist or podcast id"), saved=_b("true to save, false to remove"))
def save_to_library(ctx, id, saved):
    target = id.removeprefix("MPSP").removeprefix("VL")
    if id.startswith("MPRE"):
        target = library.read(lambda yt: yt.get_album(id), public=True).get("audioPlaylistId")
    if not target:
        raise AppError("YouTube Music does not allow saving this.")
    library.save_card(target, saved)
    ctx.changed(target)
    return {"saved": saved}, "Saved to your library" if saved else "Taken out of your library"


@action("Follow (subscribe to) an artist or channel, or stop following.", "artist_id following", artist_id=_s("Artist id"), following=_b("true to follow"))
def follow_artist(ctx, artist_id, following):
    library.write(lambda yt: yt.subscribe_artist(artist_id) if following else yt.unsubscribe_artists([artist_id]))
    return {"following": following}, "Following" if following else "Stopped following"


@action("Artists YouTube Music offers for tuning recommendations.")
def get_taste_choices(ctx):
    return {"artists": list(library.read(lambda yt: yt.get_tasteprofile()))}, "Read the artist choices"


@action("Tell YouTube Music which artists the user likes, to improve recommendations.", "artists", artists=_l("Names from get_taste_choices"))
def set_taste(ctx, artists):
    offered = library.read(lambda yt: yt.get_tasteprofile())
    good = [a for a in artists if a in offered]
    if not good:
        raise AppError("None of those artists are among the choices.")
    library.write(lambda yt: yt.set_tasteprofile(good, offered))
    return {"tuned_to": good}, f"Tuned recommendations to {_n(len(good), 'artist')}"


@action("Which of the user's playlists contain a song or artist. Searches every playlist, not only open ones.", "query", query=_s("Title, artist or album words"))
def find_in_my_playlists(ctx, query):
    words = fold(query).split()
    if not words:
        raise AppError("The search text is empty.")
    items, hits = library.playlists()["items"], []
    for i, p in enumerate(items):
        ctx.step("Looking through your playlists", done=i, total=len(items))
        data = _try(lambda p=p: library.tracks(p["id"]))
        found = [t for t in (data or {}).get("tracks", []) if all(w in fold(f"{t['title']} {t['artists']} {t['album']}") for w in words)]
        if found:
            hits.append({"playlist_id": p["id"], "title": p["title"], "tracks": found})
    return {"playlists": hits}, f"Found it in {_n(len(hits), 'playlist')}"


# --------------------------------------------------------------------------
# Playlists
# --------------------------------------------------------------------------


def _open(ctx, ref: str) -> tuple[str, str, list[dict]]:
    playlist_id = library.resolve(ref)
    title = library.title(playlist_id)
    if not library.is_cached(playlist_id):
        ctx.step(f"Fetching {title}")
    data = library.tracks(playlist_id)
    return playlist_id, library.title(playlist_id), data["tracks"]


@action("A whole playlist for the screen.", "playlist_id", agent=False, playlist_id=PLAYLIST, refresh=_b(""))
def open_playlist(ctx, playlist_id, refresh=False):
    playlist_id = library.resolve(playlist_id)
    data = library.tracks(playlist_id, refresh)
    saved = library.in_library(playlist_id)
    return {**data, "title": library.title(playlist_id), "in_library": saved}, "Opened"


@action("Read a playlist. Returns 100 songs per call, plus totals and top artists for all of it, and a selection_id covering every song.",
        "playlist_id", ui=False, playlist_id=PLAYLIST, offset=_i("First song to return, default 0"))
def get_playlist_tracks(ctx, playlist_id, offset=0):
    playlist_id, title, tracks = _open(ctx, playlist_id)
    data = library.tracks(playlist_id)
    artists = Counter(a for t in tracks for a in t["artists"].split(", ") if a)
    everything = ctx.select(tracks, playlist_id)
    offset = max(0, offset)
    return {
        "playlist_id": playlist_id, "title": title, "description": data.get("description"), "privacy": data.get("privacy"),
        "owned": data.get("owned"), "total_tracks": len(tracks), "total_minutes": sum(t["seconds"] for t in tracks) // 60,
        "unavailable": sum(1 for t in tracks if not t["available"]), "top_artists": artists.most_common(15),
        "selection_id_all_tracks": everything, "offset": offset, "tracks": tracks[offset : offset + 100],
    }, f"Read {title}, {_n(len(tracks))}"


@action("Text match on title, artist or album inside one playlist. Not for genre, mood, era or language.", "playlist_id query",
        playlist_id=PLAYLIST, query=_s())
def search_playlist(ctx, playlist_id, query):
    playlist_id, title, tracks = _open(ctx, playlist_id)
    words = fold(query).split()
    hits = [t for t in tracks if words and all(w in fold(f"{t['title']} {t['artists']} {t['album']}") for w in words)]
    return {"playlist_id": playlist_id, "tracks": hits}, f'Found {_n(len(hits))} for "{query}" in {title}'


def _add(ctx, playlist_id: str, songs: list[dict], duplicates: bool = False) -> dict:
    if playlist_id == "LM":
        return {"added": _rate(ctx, songs, "LIKE"), "already_in_playlist": 0}
    title = library.title(playlist_id)
    try:
        return library.add(playlist_id, [t["videoId"] for t in songs], lambda a, b: ctx.step(f"Adding to {title}", done=a, total=b), duplicates)
    finally:
        ctx.changed(playlist_id)


def _remove(ctx, playlist_id: str, title: str, songs: list[dict]) -> dict:
    if playlist_id == "LM":
        return {"removed": _rate(ctx, songs, "INDIFFERENT")}
    try:
        return library.remove(playlist_id, songs, lambda a, b: ctx.step(f"Removing from {title}", done=a, total=b))
    finally:
        ctx.changed(playlist_id)


@action("Make a new playlist, empty or with songs. Private unless the user asks otherwise.", "title", title=_s(), description=_s(),
        privacy=_s("Default PRIVATE", "PRIVATE", "UNLISTED", "PUBLIC"), selection_id=SELECTION, video_ids=VIDEOS,
        allow_duplicates=_b("Keep intentional repeats, e.g. when restoring a playlist"),
        profile=_s("Optional device profile guard for imports. Omit in conversation."))
def create_playlist(ctx, title, description="", privacy="PRIVATE", selection_id="", video_ids=None,
                    allow_duplicates=False, profile=""):
    def check_account():
        if profile and profile != collection.profile(library.account_key):
            raise AppError("Your account changed. Reopen the import before creating a playlist.")
    check_account()
    songs = ctx.tracks_from(selection_id, video_ids) if selection_id or video_ids else []
    if allow_duplicates and video_ids and not selection_id:
        resolved = {t["videoId"]:t for t in songs}
        songs = [resolved[v] for v in video_ids]
    if privacy == "PUBLIC" and not ctx.confirm(f"Make {title} public? Anyone will be able to find it.", button="Make it public"):
        privacy = "PRIVATE"
    ctx.step(f"Creating {title}")
    check_account()
    playlist_id = library.create(title, description, privacy)
    ctx.changed(playlist_id, created=True)
    out = {"playlist_id": playlist_id, "title": library.title(playlist_id), "privacy": privacy}
    if songs:
        check_account()
        out.update(_add(ctx, playlist_id, songs,duplicates=allow_duplicates))
    return out, f"Created {out['title']}" + (f" with {_n(out.get('added', 0))}" if songs else "")


SORTS = {"manual": "MANUAL", "newest_first": "NEWEST_FIRST", "oldest_first": "NEWEST_LAST", "most_voted": "TOP_VOTED",
         "title": "TITLE", "artist": "ARTIST", "album": "ALBUM"}
VOTES = {"off": "OFF", "everyone": "EVERYONE_CAN_VOTE", "collaborators": "COLLABORATORS_ONLY"}


@action("Change a playlist the user owns: title, description, privacy, collaboration, voting, where new songs go, or its display order.",
        "playlist_id", playlist_id=PLAYLIST, title=_s(), description=_s(), privacy=_s("", "PRIVATE", "UNLISTED", "PUBLIC"),
        collaboration=_b("Let people with the link add songs"), new_songs_on_top=_b(""), voting=_s("", *VOTES), display_order=_s("", *SORTS))
def edit_playlist(ctx, playlist_id, title=None, description=None, privacy=None, collaboration=None, new_songs_on_top=None, voting=None, display_order=None):
    playlist_id = library.resolve(playlist_id)
    name = library.title(playlist_id)
    if privacy == "PUBLIC" and not ctx.confirm(f"Make {name} public? Anyone will be able to find it.", button="Make it public"):
        return {"changed": False, "note": "The user said no."}, f"Left {name} as it was"
    if collaboration and not ctx.confirm(f"Let anyone with the link add songs to {name}?", button="Share it"):
        return {"changed": False, "note": "The user said no."}, f"Left {name} as it was"
    changes = {
        "title": title, "description": description if description is None or description.strip() else " ", "privacyStatus": privacy,
        "collaboration": collaboration, "addToTop": new_songs_on_top,
        "voteOption": PlaylistVoteEditOptions(VOTES[voting]) if voting else None,
        "sortOrder": PlaylistSortOrder(SORTS[display_order]) if display_order else None,
    }
    changes = {k: v for k, v in changes.items() if v is not None}
    if not changes:
        raise AppError("Nothing to change was given.")
    ctx.step(f"Updating {name}")
    result = library.edit(playlist_id, **changes)
    ctx.changed(playlist_id)
    out = {"changed": True, "playlist_id": playlist_id, "title": library.title(playlist_id)}
    if isinstance(result, dict) and result.get("joinCollaborationToken"):
        out["invite_link"] = f"https://music.youtube.com/playlist?list={playlist_id}&jct={result['joinCollaborationToken']}"
    return out, f"Updated {out['title']}"


@action("Delete a playlist the user owns. A snapshot is kept, so restore_snapshot can bring it back.", "playlist_id", playlist_id=PLAYLIST)
def delete_playlist(ctx, playlist_id):
    playlist_id, title, tracks = _open(ctx, playlist_id)
    if playlist_id in ("LM", "SE"):
        raise AppError("YouTube Music makes this playlist itself, so it cannot be deleted.")
    if not ctx.confirm(f"Delete {title} and its {_n(len(tracks))}?", _lines(tracks), "Delete it"):
        return {"deleted": False, "note": "The user said no."}, f"Kept {title}"
    ctx.step(f"Deleting {title}")
    key = library.delete(playlist_id)
    ctx.changed(playlist_id)
    return {"deleted": True, "title": title, "snapshot_id": key}, f"Deleted {title}"


@action("Add songs to a playlist. Songs already there are skipped.", "playlist_id", playlist_id=PLAYLIST, selection_id=SELECTION,
        video_ids=VIDEOS, allow_duplicates=_b("Add songs even if they are already there"))
def add_to_playlist(ctx, playlist_id, selection_id="", video_ids=None, allow_duplicates=False):
    playlist_id = library.resolve(playlist_id)
    out = _add(ctx, playlist_id, ctx.tracks_from(selection_id, video_ids), allow_duplicates)
    label = f"Added {_n(out['added'])} to {library.title(playlist_id)}"
    if out.get("already_in_playlist"):
        label += f", {out['already_in_playlist']:,} already there"
    return out, out.get("error") or label


def _doomed(ctx, playlist_id: str, tracks: list[dict], selection_id: str, set_video_ids: list[str] | None) -> list[dict]:
    if selection_id:
        chosen = ctx.selection(selection_id)
        if chosen["playlist_id"] == playlist_id:
            wanted = {t.get("setVideoId") for t in chosen["tracks"]}
            found = [t for t in tracks if t["setVideoId"] and t["setVideoId"] in wanted]
        else:  # songs picked somewhere else: take the same songs out of this playlist
            wanted = {t["videoId"] for t in chosen["tracks"]}
            found = [t for t in tracks if t["videoId"] and t["videoId"] in wanted]
    else:
        found = [t for t in tracks if (t["setVideoId"] or t["videoId"]) in set(set_video_ids or [])]
    if not found:
        raise AppError("None of those songs are in this playlist any more.")
    if playlist_id != "LM" and not any(t["setVideoId"] for t in found):
        raise AppError("This playlist cannot be edited here. You may not own it.")
    return found


@action("Take songs out of a playlist. The app asks the user to confirm, so do not ask first.", "playlist_id", playlist_id=PLAYLIST,
        selection_id=SELECTION, set_video_ids=_l("set_id values of songs in this playlist"))
def remove_from_playlist(ctx, playlist_id, selection_id="", set_video_ids=None):
    playlist_id, title, tracks = _open(ctx, playlist_id)
    doomed = _doomed(ctx, playlist_id, tracks, selection_id, set_video_ids)
    if not ctx.confirm(f"Remove {_n(len(doomed))} from {title}?", _lines(doomed), f"Remove {_n(len(doomed))}"):
        return {"removed": 0, "note": "The user chose to keep the songs."}, "Kept everything as it was"
    out = _remove(ctx, playlist_id, title, doomed)
    return out, out.get("error") or f"Removed {_n(out['removed'])} from {title}"


@action("Move songs from one playlist to another. They are only removed from the first once they are safely in the second.",
        "from_playlist to_playlist", from_playlist=PLAYLIST, to_playlist=PLAYLIST, selection_id=SELECTION, set_video_ids=_l("set_id values"))
def move_to_playlist(ctx, from_playlist, to_playlist, selection_id="", set_video_ids=None):
    source, title, tracks = _open(ctx, from_playlist)
    target = library.resolve(to_playlist)
    if source == target:
        raise AppError("Those are the same playlist.")
    songs = _doomed(ctx, source, tracks, selection_id, set_video_ids)
    if not ctx.confirm(f"Move {_n(len(songs))} from {title} to {library.title(target)}?", _lines(songs), "Move them"):
        return {"moved": 0, "note": "The user said no."}, "Kept everything as it was"
    added = _add(ctx, target, songs)
    if added.get("error"):
        return {"moved": 0, **added, "note": "Nothing was removed from the first playlist."}, added["error"]
    out = _remove(ctx, source, title, songs)
    return {"moved": out["removed"], **added, **out}, out.get("error") or f"Moved {_n(out['removed'])} to {library.title(target)}"


@action("Move one song to another place in its playlist.", "playlist_id set_video_id position", playlist_id=PLAYLIST,
        set_video_id=_s("The song's set_id"), position=_i("New position, 1 is the top"))
def move_song(ctx, playlist_id, set_video_id, position):
    playlist_id, title, tracks = _open(ctx, playlist_id)
    order = [t["setVideoId"] for t in tracks]
    if set_video_id not in order:
        raise AppError("That song is not in this playlist any more.")
    order.remove(set_video_id)
    order.insert(max(0, min(position - 1, len(order))), set_video_id)
    library.reorder(playlist_id, order, lambda a, b: None)
    ctx.changed(playlist_id)
    return {"moved": True}, f"Moved it to number {position}"


ORDERS = ("title", "artist", "album", "shortest", "longest", "shuffle", "reverse", "spread_artists")


def _sorted(tracks: list[dict], by: str) -> list[dict]:
    if by == "shuffle":
        return random.sample(tracks, len(tracks))
    if by == "reverse":
        return tracks[::-1]
    if by in ("shortest", "longest"):
        return sorted(tracks, key=lambda t: t["seconds"], reverse=by == "longest")
    if by == "spread_artists":  # never the same artist twice in a row while there is a choice
        piles: dict[str, list[dict]] = {}
        for t in tracks:
            piles.setdefault(t["artists"].split(", ")[0], []).append(t)
        out: list[dict] = []
        last = None
        while piles:
            name = max((n for n in piles if n != last), key=lambda n: len(piles[n]), default=last)
            out.append(piles[name].pop(0))
            last = name
            if not piles[name]:
                del piles[name]
        return out
    keys = {"title": ("title",), "artist": ("artists", "album"), "album": ("album",)}[by]
    return sorted(tracks, key=lambda t: [fold(t.get(k) or "\uffff") for k in keys])


@action("Put the songs of a playlist the user owns in a new permanent order.", "playlist_id by", playlist_id=PLAYLIST, by=_s("", *ORDERS))
def sort_playlist(ctx, playlist_id, by):
    playlist_id, title, tracks = _open(ctx, playlist_id)
    if not tracks or not all(t["setVideoId"] for t in tracks):
        raise AppError("Only playlists you own can be put in a new order.")
    try:
        moves = library.reorder(playlist_id, [t["setVideoId"] for t in _sorted(tracks, by)],
                                lambda a, b: ctx.step(f"Sorting {title}", done=a, total=b))
    finally:
        ctx.changed(playlist_id)
    return {"sorted_by": by, "songs_moved": moves}, f"Sorted {title}"


@action("Copy one or several playlists, albums included, into a new private playlist. Repeated songs are kept once.", "playlist_ids title",
        playlist_ids=_l("Playlists to copy or merge"), title=_s("Name of the new playlist"))
def merge_playlists(ctx, playlist_ids, title):
    songs: dict[str, dict] = {}
    names = []
    for ref in playlist_ids:
        _, name, tracks = _open(ctx, ref)
        names.append(name)
        songs.update({t["videoId"]: t for t in tracks if t["videoId"] and t["videoId"] not in songs})
    if not songs:
        raise AppError("There are no songs in there.")
    ctx.step(f"Creating {title}")
    new_id = library.create(title, f"From {', '.join(names)}"[:900])
    ctx.changed(new_id, created=True)
    out = {"playlist_id": new_id, "title": library.title(new_id), **_add(ctx, new_id, list(songs.values()))}
    return out, out.get("error") or f"Created {out['title']} with {_n(out['added'])}"


_same_song = finder.same_song


@action("Find repeated songs in a playlist, also when the copies are different uploads. Returns the extra copies, ready to remove.", "playlist_id",
        playlist_id=PLAYLIST)
def find_duplicates(ctx, playlist_id):
    playlist_id, title, tracks = _open(ctx, playlist_id)
    first: dict[str, dict] = {}
    extras = []
    for t in tracks:
        keys = [k for k in (t["videoId"], _same_song(t)) if k]
        if any(k in first for k in keys):
            extras.append(t)
        else:
            first.update({k: t for k in keys})
    return {"playlist_id": playlist_id, "tracks": extras}, f"{_n(len(extras), 'repeated song')} in {title}"


@action("Compare two playlists: what only one of them has, and what both have.", "first second", first=PLAYLIST, second=PLAYLIST)
def compare_playlists(ctx, first, second):
    (a, a_title, a_tracks), (b, b_title, b_tracks) = _open(ctx, first), _open(ctx, second)
    a_ids, b_ids = {t["videoId"] for t in a_tracks}, {t["videoId"] for t in b_tracks}
    return {
        "only_in_first": {"playlist_id": a, "title": a_title, "tracks": [t for t in a_tracks if t["videoId"] not in b_ids]},
        "only_in_second": {"playlist_id": b, "title": b_title, "tracks": [t for t in b_tracks if t["videoId"] not in a_ids]},
        "in_both": {"playlist_id": a, "title": a_title, "tracks": [t for t in a_tracks if t["videoId"] in b_ids]},
    }, f"Compared {a_title} and {b_title}"


@action("Find greyed-out songs in a playlist and other versions that still play. With apply, swap them.", "playlist_id", playlist_id=PLAYLIST,
        apply=_b("Add the new versions and remove the dead ones"))
def repair_playlist(ctx, playlist_id, apply=False):
    playlist_id, title, tracks = _open(ctx, playlist_id)
    dead = [t for t in tracks if not t["available"]]
    swaps, stuck = [], []
    for i, t in enumerate(dead):
        ctx.step("Looking for versions that play", done=i, total=len(dead))
        hit = _try(lambda t=t: _match(t["title"], {t["videoId"]}, original=t))
        (swaps.append((t, hit)) if hit else stuck.append(t))
    out = {"playlist_id": playlist_id, "greyed_out": len(dead), "replaceable": [f"{a['title']} -> {b['title']} by {b['artists']}" for a, b in swaps],
           "no_replacement": _lines(stuck), "swapped": 0}
    label = f"{_n(len(dead), 'greyed-out song')} in {title}"
    if apply and swaps:
        old = [a for a, _ in swaps if a["setVideoId"]]
        if not ctx.confirm(f"Swap {_n(len(swaps))} in {title} for versions that play?", out["replaceable"], "Swap them"):
            return {**out, "note": "The user said no."}, "Kept everything as it was"
        added = _add(ctx, playlist_id, [b for _, b in swaps])
        if not added.get("error") and old:
            library.remove(playlist_id, old, lambda a, b: ctx.step(f"Tidying {title}", done=a, total=b))
            better = {a["videoId"]: b["videoId"] for a, b in swaps}
            _try(lambda: library.arrange(playlist_id, [better.get(t["videoId"], t["videoId"]) for t in tracks]))
            ctx.changed(playlist_id)
            out["swapped"] = len(old)
            label = f"Swapped {_n(len(old))} in {title}"
    return out, label


@action("Songs YouTube Music suggests for a playlist the user owns.", "playlist_id", playlist_id=PLAYLIST, limit=_i("Default 20"))
def get_playlist_suggestions(ctx, playlist_id, limit=20):
    account = discovery._online_account()
    playlist_id = library.resolve(playlist_id)
    ctx.step(f"Asking for songs that fit {library.title(playlist_id)}")
    limit = max(1, min(limit, 60))
    cached = next((p for p in library.cached_playlists() if p["id"] == playlist_id), None)
    try:
        raw = library.read(lambda yt: yt.get_playlist(playlist_id, limit=1 if cached else 100, suggestions_limit=limit))
    except AppError:
        if not cached:
            raise
        raw = {}
    if account != library.account_key:
        raise AppError("Your account changed. Open the playlist again.")
    playlist = cached["tracks"] if cached else [track(t) for t in raw.get("tracks") or []]
    candidates = [track(t, setVideoId="") for t in raw.get("suggestions") or []]
    songs = discovery.suggestions(discovery.profile(PLAYS_FILE), playlist, candidates, raw.get("title") or library.title(playlist_id), limit)
    return {"tracks": songs}, "Found suggestions"


@action("Join someone's collaborative playlist from its invite link.", "invite_link", invite_link=_s())
def join_playlist(ctx, invite_link):
    who, token = re.search(r"[?&]list=([\w-]+)", invite_link), re.search(r"[?&]jct=([\w-]+)", invite_link)
    if not who or not token:
        raise AppError("That is not an invite link. It has both list= and jct= in it.")
    library.write(lambda yt: yt.join_collaborative_playlist(who.group(1), token.group(1)))
    library.playlists(refresh=True)
    ctx.changed(who.group(1))
    return {"playlist_id": who.group(1)}, "Joined the playlist"


# --------------------------------------------------------------------------
# Working with sets of songs
# --------------------------------------------------------------------------


@action("Judge EVERY song in a playlist or selection against a genre, mood, era, language or any description, however many there are. "
        "Give new_playlist_title to put the matches in a new private playlist in the same step.", "criteria", ui=False,
        playlist_id=PLAYLIST, selection_id=SELECTION, criteria=_s("What counts as a match, for example 'metal of any subgenre'"),
        new_playlist_title=_s("Only when the user wants a new playlist"), new_playlist_description=_s())
def filter_songs(ctx, criteria, playlist_id="", selection_id="", new_playlist_title="", new_playlist_description=""):
    if playlist_id:
        playlist_id, title, tracks = _open(ctx, playlist_id)
    else:
        chosen = ctx.selection(selection_id) if selection_id else None
        if not chosen:
            raise AppError("Give a playlist_id or a selection_id.")
        playlist_id, title, tracks = chosen["playlist_id"] or "", "your selection", chosen["tracks"]
    if not tracks:
        raise AppError(f"{title} is empty.")
    whole = not selection_id
    ctx.step(f"Sorting {title}", scan={"playlist_id": playlist_id if whole else "", "total": len(tracks), "criteria": criteria})
    matched, failed = ai.filter_in_batches(
        ctx.ai(), criteria, tracks,
        lambda first, last, hits, bad: ctx.step(f"Sorting {title}", batch={"first": first, "last": last, "hits": hits, "failed": bad}),
        ctx.check,
    )
    hits = [tracks[i] for i in matched]
    out: dict[str, Any] = {"playlist_id": playlist_id, "checked": len(tracks) - len(failed), "matches": len(hits), "tracks": hits}
    if failed:
        out["warning"] = f"{len(failed)} songs could not be checked because of AI service errors. Tell the user."
    label = f"{len(hits):,} of {_n(len(tracks))} match" + (f", {len(failed):,} not checked" if failed else "")
    if new_playlist_title and hits:
        ctx.step(f"Creating {new_playlist_title}")
        new_id = library.create(new_playlist_title, new_playlist_description or f"{criteria}, from {title}")
        ctx.changed(new_id, created=True)
        out["new_playlist"] = {"id": new_id, "title": library.title(new_id), **_add(ctx, new_id, hits)}
        label += f", {out['new_playlist']['added']:,} added to {library.title(new_id)}"
    elif new_playlist_title:
        out["note"] = "Nothing matched, so no playlist was created."
    return out, label


@action("Read more of a selection, 100 songs at a time.", "selection_id", ui=False, selection_id=SELECTION, offset=_i("First song, default 0"))
def read_selection(ctx, selection_id, offset=0):
    chosen = ctx.selection(selection_id)
    offset = max(0, offset)
    return {"playlist_id": chosen["playlist_id"], "total": len(chosen["tracks"]), "offset": offset,
            "tracks": chosen["tracks"][offset : offset + 100]}, f"Read {_n(len(chosen['tracks']))}"


@action("Combine selections: all songs (union), only shared ones (intersect), or the first minus the rest (subtract).", "selection_ids how", ui=False,
        selection_ids=_l("Two or more selection ids"), how=_s("", "union", "intersect", "subtract"))
def combine_selections(ctx, selection_ids, how):
    chosen = [ctx.selection(s) for s in selection_ids]
    if len(chosen) < 2:
        raise AppError("Give at least two selections.")
    ids = [{t["videoId"] for t in c["tracks"]} for c in chosen]
    if how == "union":
        songs = list({t["videoId"]: t for c in chosen for t in c["tracks"]}.values())
    else:
        keep = set.intersection(*ids) if how == "intersect" else ids[0] - set.union(*ids[1:])
        songs = [t for t in chosen[0]["tracks"] if t["videoId"] in keep]
    same = {c["playlist_id"] for c in chosen}
    return {"playlist_id": chosen[0]["playlist_id"] if how != "union" or len(same) == 1 else None, "tracks": songs}, f"{_n(len(songs))} left"


@action("Narrow, order or cut a selection by facts, not taste: length, artist, number of songs, total time.", "selection_id", ui=False,
        selection_id=SELECTION, order=_s("", *ORDERS), max_songs=_i(""), max_total_minutes=_i(""), max_per_artist=_i(""),
        min_seconds=_i("Shortest song allowed"), max_seconds=_i("Longest song allowed"), artist=_s("Only this artist"),
        without_artist=_s("Leave out this artist"), only_available=_b("Leave out greyed-out songs"), no_explicit=_b("Leave out explicit songs"))
def pick_songs(ctx, selection_id, order=None, max_songs=None, max_total_minutes=None, max_per_artist=None, min_seconds=0, max_seconds=None,
               artist="", without_artist="", only_available=False, no_explicit=False):
    chosen = ctx.selection(selection_id)
    songs = _sorted(chosen["tracks"], order) if order else list(chosen["tracks"])
    per: Counter = Counter()
    out, total = [], 0
    for t in songs:
        name = fold(t["artists"])
        lead = fold(t["artists"].split(", ")[0])
        if t["seconds"] < min_seconds or (max_seconds and t["seconds"] > max_seconds):
            continue
        if (artist and fold(artist) not in name) or (without_artist and fold(without_artist) in name):
            continue
        if (only_available and not t["available"]) or (no_explicit and t.get("explicit")) or (max_per_artist and per[lead] >= max_per_artist):
            continue
        if max_total_minutes and total + t["seconds"] > max_total_minutes * 60:
            continue
        per[lead] += 1
        total += t["seconds"]
        out.append(t)
        if max_songs and len(out) >= max_songs:
            break
    return {"playlist_id": chosen["playlist_id"], "total_minutes": total // 60, "tracks": out}, f"Picked {_n(len(out))}"


# --------------------------------------------------------------------------
# Auto playlists: a description that keeps collecting
# --------------------------------------------------------------------------

AUTO_FILE = DATA_DIR / "auto.json"
_auto_lock = threading.Lock()


@action("Make a playlist that keeps itself filled: songs from the chosen playlists that fit a description are added now, and new ones every time it is refreshed.",
        "title rule", title=_s(), rule=_s("Description a song must fit"), from_playlists=_l("Playlists to watch. Leave out for Liked Music"))
def create_auto_playlist(ctx, title, rule, from_playlists=None):
    sources = [library.resolve(p) for p in from_playlists or ["LM"]]
    playlist_id = library.create(title, f"Auto playlist: {rule}"[:900])
    ctx.changed(playlist_id, created=True)
    item = {"id": playlist_id, "title": library.title(playlist_id), "rule": rule, "sources": sources, "checked": [], "last_run": 0}
    with _auto_lock:
        save_json(AUTO_FILE, [*load_json(AUTO_FILE, []), item])
    return refresh_auto_playlist(ctx, playlist_id)


@action("Every auto playlist with its rule.")
def list_auto_playlists(ctx):
    items = [{"id": a["id"], "title": a["title"], "rule": a["rule"], "last_run": a["last_run"],
              "from": [library.title(s) for s in a["sources"]]} for a in load_json(AUTO_FILE, [])]
    return {"auto_playlists": items}, f"{_n(len(items), 'auto playlist')}"


@action("Look for new songs for an auto playlist.", "playlist_id", playlist_id=_s("Id of the auto playlist"))
def refresh_auto_playlist(ctx, playlist_id):
    item = next((a for a in load_json(AUTO_FILE, []) if a["id"] == playlist_id or fold(a["title"]) == fold(playlist_id)), None)
    if not item:
        raise AppError("That is not an auto playlist.")
    checked, fresh = set(item["checked"]), {}
    for source in item["sources"]:
        ctx.step(f"Reading {library.title(source)}")
        stale = library.is_cached(source) and item["last_run"]
        for t in library.tracks(source, refresh=bool(stale))["tracks"]:
            if t["videoId"] and t["videoId"] not in checked:
                fresh[t["videoId"]] = t
    songs, added = list(fresh.values()), 0
    if songs:
        ctx.step(f"Sorting for {item['title']}", scan={"playlist_id": "", "total": len(songs), "criteria": item["rule"]})
        matched, failed = ai.filter_in_batches(
            ctx.ai(), item["rule"], songs,
            lambda first, last, hits, bad: ctx.step(f"Sorting for {item['title']}", batch={"first": first, "last": last, "hits": hits, "failed": bad}),
            ctx.check)
        if matched:
            out = _add(ctx, item["id"], [songs[i] for i in matched])
            added = out["added"]
            if out.get("error"):
                raise AppError(out["error"])
        bad = set(failed)
        checked |= {t["videoId"] for i, t in enumerate(songs) if i not in bad}
    with _auto_lock:
        items = load_json(AUTO_FILE, [])
        for a in items:
            if a["id"] == item["id"]:
                a.update(checked=sorted(checked), last_run=time.time())
        save_json(AUTO_FILE, items)
    return {"playlist_id": item["id"], "title": item["title"], "looked_at": len(songs), "added": added}, f"Added {_n(added)} to {item['title']}"


@action("Stop an auto playlist from collecting. The playlist itself stays.", "playlist_id", playlist_id=_s("Id of the auto playlist"))
def stop_auto_playlist(ctx, playlist_id):
    with _auto_lock:
        items = load_json(AUTO_FILE, [])
        rest = [a for a in items if a["id"] != playlist_id]
        if len(rest) == len(items):
            raise AppError("That is not an auto playlist.")
        save_json(AUTO_FILE, rest)
    return {"stopped": True}, "It is a normal playlist now"


# --------------------------------------------------------------------------
# Safety net, backup, files
# --------------------------------------------------------------------------


@action("Snapshots taken before songs were removed or playlists deleted, newest first.")
def list_snapshots(ctx):
    items = [{k: s[k] for k in ("id", "at", "reason", "playlist_id", "title")} | {"songs": len(s["tracks"])} for s in library.snapshots()]
    return {"snapshots": items}, f"{_n(len(items), 'snapshot')}"


@action("Undo a removal, a big reordering or a deletion: put songs back where they were, or make the deleted playlist again.", "snapshot_id", snapshot_id=_s())
def restore_snapshot(ctx, snapshot_id):
    snap = next((s for s in library.snapshots() if s["id"] == snapshot_id), None)
    if not snap:
        raise AppError("That snapshot is gone.")
    target = snap["playlist_id"]
    if snap["reason"] == "deleted" or not library.in_library(target):
        ctx.step(f"Making {snap['title']} again")
        privacy = snap["privacy"] if snap["privacy"] in ("PRIVATE", "UNLISTED") else "PRIVATE"
        target = library.create(snap["title"], snap["description"], privacy)
        ctx.changed(target, created=True)
    before = [t["videoId"] for t in snap["tracks"] if t["videoId"]]
    have = Counter(t["videoId"] for t in library.tracks(target, refresh=True)["tracks"])
    missing = []
    for v in before:  # counted, because a playlist may hold the same song twice
        if have[v]:
            have[v] -= 1
        else:
            missing.append({"videoId": v})
    out = _add(ctx, target, missing, duplicates=True) if missing else {"added": 0}
    if not out.get("error"):
        moved = snap["reason"] == "reordered"
        _try(lambda: library.arrange(target, before, lambda a, b: ctx.step("Putting the songs in order", done=a, total=b), None if moved else 60))
        ctx.changed(target)
    label = f"Put {_n(out['added'])} back in {snap['title']}" if out["added"] else f"Put {snap['title']} back in its old order"
    return {"playlist_id": target, "title": snap["title"], **out}, out.get("error") or label


@action("Save every playlist with its songs to a file on this computer.")
def back_up_library(ctx):
    items, saved, skipped = library.playlists()["items"], [], []
    for i, p in enumerate(items):
        ctx.step(f"Saving {p['title']}", done=i, total=len(items))
        data = _try(lambda p=p: library.tracks(p["id"]))
        if data:
            saved.append({"id": p["id"], "title": p["title"], "description": data.get("description") or "",
                          "tracks": [{k: t.get(k) for k in ("videoId", "title", "artists", "album", "duration")} for t in data["tracks"]]})
        else:
            skipped.append(p["title"])
    path = DATA_DIR / "backups" / f"library-{time.strftime('%Y-%m-%d-%H%M%S')}.json"
    save_json(path, {"app": "moresic", "saved_at": time.time(), "playlists": saved})
    return {"file": str(path), "playlists": len(saved), "songs": sum(len(p["tracks"]) for p in saved), "skipped": skipped}, f"Backed up {_n(len(saved), 'playlist')}"


FORMATS = ("csv", "json", "txt", "m3u")


def export(playlist_id: str, form: str) -> tuple[str, str, str]:
    """(file name, media type, content)"""
    playlist_id = library.resolve(playlist_id)
    tracks, title = library.tracks(playlist_id)["tracks"], library.title(playlist_id)
    link = "https://music.youtube.com/watch?v="
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", title).strip()[:80] or "playlist"
    if form == "json":
        keep = ("videoId", "title", "artists", "album", "duration")
        body = json.dumps({"app": "moresic", "playlists": [{"title": title, "tracks": [{k: t.get(k) for k in keep} for t in tracks]}]}, ensure_ascii=False, indent=1)
        return f"{name}.json", "application/json", body
    if form == "txt":
        return f"{name}.txt", "text/plain", "\n".join(f"{t['artists']} - {t['title']}" for t in tracks)
    if form == "m3u":
        rows = [f"#EXTINF:{t['seconds'] or -1},{t['artists']} - {t['title']}\n{link}{t['videoId']}" for t in tracks if t["videoId"]]
        return f"{name}.m3u8", "audio/x-mpegurl", "#EXTM3U\n" + "\n".join(rows)
    out = io.StringIO()
    sheet = csv.writer(out, lineterminator="\n")
    sheet.writerow(["Title", "Artist", "Album", "Duration", "Video ID", "Link"])
    sheet.writerows([t["title"], t["artists"], t["album"], t["duration"], t["videoId"], f"{link}{t['videoId']}" if t["videoId"] else ""] for t in tracks)
    return f"{name}.csv", "text/csv", "\ufeff" + out.getvalue()  # the mark makes Excel read accents correctly


@action("Download a playlist as a file for the user: csv, json, txt or m3u.", "playlist_id", ui=False, playlist_id=PLAYLIST, format=_s("Default csv", *FORMATS))
def export_playlist(ctx, playlist_id, format="csv"):
    playlist_id = library.resolve(playlist_id)
    ctx.client("download", url=f"/api/export/{playlist_id}?format={format}")
    return {"downloaded": True}, f"Downloaded {library.title(playlist_id)}"


AUDIO = (".mp3", ".m4a", ".wma", ".flac", ".ogg")


def upload_path(path: Path) -> None:
    if path.suffix.lower() not in AUDIO:
        raise AppError(f"YouTube Music takes {', '.join(a[1:] for a in AUDIO)} files.")
    if library.method == "oauth":
        raise AppError("Uploading needs the browser sign-in. Sign in again in Settings.")
    if bridge.ON:  # large files go to Google directly, with the login as it is right now
        from ytmusicapi import YTMusic

        login = bridge.jar.get(fresh=True)
        result = YTMusic({**bridge.HEADERS, "cookie": login["cookie"], "x-goog-authuser": login["authuser"], "user-agent": login["agent"], "X-Goog-Visitor-Id": ""}).upload_song(str(path))
    else:
        result = library.write(lambda yt: yt.upload_song(str(path)))
    if "SUCCEEDED" not in str(getattr(result, "value", result)):
        raise AppError(f"YouTube Music did not accept {path.name}.")


@action("Upload one audio file from this computer to the user's YouTube Music uploads. The app always asks the user first.", "path", ui=False,
        path=_s("Full path of an mp3, m4a, wma, flac or ogg file"))
def upload_song_file(ctx, path):
    file = Path(path)
    if file.suffix.lower() not in AUDIO or not file.is_file():
        raise AppError("There is no audio file at that path.")
    if not ctx.confirm("Upload this file to YouTube Music?", [str(file)], "Upload it", always=True):
        return {"uploaded": False, "note": "The user said no."}, "Did not upload it"
    ctx.step(f"Uploading {file.name}")
    upload_path(file)
    return {"uploaded": True, "note": "It can take a few minutes to show up."}, f"Uploaded {file.name}"


@action("Delete songs the user uploaded. This cannot be undone.", selection_id=SELECTION, video_ids=VIDEOS)
def delete_uploads(ctx, selection_id="", video_ids=None):
    songs = [t for t in ctx.tracks_from(selection_id, video_ids) if t.get("entityId")]
    if not songs:
        raise AppError("None of those songs are your uploads.")
    if not ctx.confirm(f"Delete {_n(len(songs), 'uploaded song')} for good?", _lines(songs), "Delete for good"):
        return {"deleted": 0, "note": "The user said no."}, "Kept your uploads"
    for i, t in enumerate(songs):
        ctx.step("Deleting uploads", done=i, total=len(songs))
        library.write(lambda yt, t=t: yt.delete_upload_entity(t["entityId"]))
    return {"deleted": len(songs)}, f"Deleted {_n(len(songs), 'upload')}"


# --------------------------------------------------------------------------
# Listening log
# --------------------------------------------------------------------------

PLAYS_FILE = DATA_DIR / "plays.jsonl"
_plays_lock = threading.Lock()


@action("Note that a song was played.", "video_id seconds", agent=False, video_id=_s(), seconds=_i("How long it played"),
        length=_i("Full duration in seconds, when known"), **SIGNAL_METADATA)
def log_play(ctx, video_id, seconds, length=0, profile="", **about):
    account = _listener(profile)
    t = _signal_song(video_id, **about)
    if not t:
        return {"logged": False}, ""
    row = {"at": int(time.time()), "seconds": max(0, min(seconds, 36_000)), **{k: t.get(k) for k in ("videoId", "title", "artists", "album", "thumb")}}
    row.update(account=account, length=max(0, min(length or t.get("seconds") or 0, 36_000)),
               episode=t["episode"], explicit=t["explicit"])
    people = t.get("people") or []
    if about.get("artist_names") or len(people) > 1 or any(p.get("id") for p in people):
        row["artist_names"] = [p["name"] for p in people if p.get("name")]
        row["artist_ids"] = [p.get("id") or "" for p in people if p.get("name")]
    with _plays_lock:
        if account != library.account_key:
            raise AppError("Your account changed. Open the song again.")
        PLAYS_FILE.parent.mkdir(parents=True, exist_ok=True)
        with PLAYS_FILE.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    discovery.replayed(video_id, row["seconds"], row["length"], row["account"])
    return {"logged": True}, ""


@action("Add a song to the YouTube Music play history, as its own player would.", "video_id", agent=False,
        video_id=_s(), profile=_s("Current device profile"))
def report_play(ctx, video_id, profile=""):
    _listener(profile)
    if not settings["youtube_history"] or library.status()["state"] != "ok":
        return {"reported": False}, ""
    account = _listener(profile)

    def report(yt):
        if account != library.account_key:
            return False
        song = yt.get_song(video_id)
        if account != library.account_key:
            return False
        yt.add_history_item(song)
        return True

    return {"reported": library.write(report)}, ""


@action("Listening across Moresic and available YouTube Music history. Only Moresic measures listening time. "
        "Undated plays count toward all-time rankings only. Includes trends, streaks, top songs and artists.",
        days=_i("Local calendar days including today. Default 30, 0 for everything"),
        source=_s("Where to count plays. YouTube includes estimated account plays and verified file imports.", "all", "youtube", "local"),
        refresh=_b("Refresh YouTube Music history"), cached_only=_b("Skip the online check"),
        profile=_s("Current device profile, if known"))
def get_listening_stats(ctx, days=30, source="all", refresh=False, cached_only=False, profile=""):
    account = _listener(profile)
    if days < 0:
        raise AppError("Use a positive number of days, or zero for all time.")
    history, info = music_history.snapshot(account, refresh=refresh, cached_only=cached_only, local_only=source=="local")
    result = listening.statistics(PLAYS_FILE, days, time.time(), history=history, source=source)
    if account != library.account_key:
        raise AppError("Your account changed. Open your listening history again.")
    result["sync"] = info
    return result, f"Read your listening, {_n(result['plays'], 'play')}"


# --------------------------------------------------------------------------
# App
# --------------------------------------------------------------------------


@action("The signed-in YouTube Music account, and whether the sign-in still works.")
def get_account(ctx):
    return library.status(force=True), "Checked your account"


@action("Every app setting, its value and what it does.")
def get_settings(ctx):
    values = settings.all()
    return {"settings": [{"name": n, "value": values[n], "about": spec[2], "you_can_change_it": spec[3]} for n, spec in SETTINGS.items() if n != "welcomed"]}, "Read the settings"


@action("Change one app setting.", "name value", name=_s("Setting name"), value=_s("New value as text, for example true, 6 or gpt-6-luna"))
def change_setting(ctx, name, value):
    if ctx.agent and not SETTINGS.get(name, (0, 0, "", True))[3]:
        raise AppError("Only the user can change that, in Settings.")
    if name == "model" and value not in ai.models():
        raise AppError(f"That model is not available. Choose one of: {', '.join(ai.models())}.")
    settings.set(name, value)
    ctx.changed("*settings*")
    return {"name": name, "value": settings[name]}, f"Changed {name.replace('_', ' ')} to {settings[name]}"


# The ten bands: 31, 62, 125, 250, 500 Hz, 1, 2, 4, 8 and 16 kHz
PRESETS = {
    "flat": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], "bass": [6, 5.5, 4, 2, 0, 0, 0, 0, 0, 0], "voice": [-3, -2, -1, 1, 3, 4, 3.5, 2, 0, -1],
    "bright": [0, 0, 0, 0, 0, 1, 2.5, 4, 5, 5], "warm": [3, 3, 2.5, 2, 1, 0, -1, -1.5, -2, -2.5], "rock": [4, 3, 1, -1, -1.5, 0, 2, 3, 3.5, 3.5],
    "electronic": [5, 4.5, 2, 0, -2, 0, 1, 2.5, 4, 4.5], "classical": [2, 1.5, 0, 0, 0, 0, -0.5, 1, 2, 3], "late_night": [-4, -3, 0, 1.5, 2, 2, 1.5, 0, -2, -4],
    "small_speakers": [-6, -2, 4, 4.5, 2, 0, 1, 2, 2, 1],
}


@action("The equaliser, the building the music sounds in, and whether loudness is evened out.")
def get_sound(ctx):
    return {k: settings[k] for k in ("eq", "eq_name", "hall", "hall_mix", "even")} | {"presets": PRESETS}, "Looked at the sound"


@action("Shape the sound. Pick an equaliser preset or give ten bands, put the music in a building, or even out loudness. Works in the desktop app.",
        preset=_s("Equaliser preset", *PRESETS), bands=_l("Ten numbers from -12 to 12 dB, for 31, 62, 125, 250, 500, 1000, 2000, 4000, 8000 and 16000 Hz", "number"),
        hall=_s("Echo of a building", "none", "chapel", "temple", "cathedral"), hall_mix=_i("How much of it is heard, 0 to 100"), even=_b("Even out loud and quiet songs"))
def set_sound(ctx, preset=None, bands=None, hall=None, hall_mix=None, even=None):
    if preset:
        bands = PRESETS[preset]
    if bands is not None:
        settings.set("eq", list(bands))
        settings.set("eq_name", preset or "custom")
    for name, value in (("hall", hall), ("hall_mix", hall_mix), ("even", even)):
        if value is not None:
            settings.set(name, value)
    ctx.changed("*settings*")
    return {k: settings[k] for k in ("eq", "eq_name", "hall", "hall_mix", "even")}, "Shaped the sound"


@action("Remember something lasting about the user's taste or wishes, for every later conversation.", "fact", ui=False, fact=_s("One short sentence"))
def remember(ctx, fact):
    fact = " ".join(fact.split())[:300]
    settings.set("memory", [m for m in settings["memory"] if fold(m) != fold(fact)][-59:] + [fact])
    ctx.changed("*settings*")
    return {"remembered": fact}, f"Noted: {fact}"


@action("Forget something you remembered.", "fact", ui=False, fact=_s("The exact remembered sentence"))
def forget(ctx, fact):
    rest = [m for m in settings["memory"] if fold(m) != fold(fact)]
    if len(rest) == len(settings["memory"]):
        raise AppError("You had not remembered that.")
    settings.set("memory", rest)
    ctx.changed("*settings*")
    return {"forgotten": fact}, "Forgot it"


# --------------------------------------------------------------------------
# The player and the screen. These run in the page; static/js/remote.js has the other half.
# --------------------------------------------------------------------------


def _gather(ctx, selection_id="", video_ids=None, playlist_id="", album_id="", artist_id="", podcast_id="", radio=False) -> tuple[list[dict], str]:
    """Songs from whichever source was named, and a name for it."""
    if radio:
        first = ctx.tracks_from(selection_id, video_ids)[0] if selection_id or video_ids else None
        station, _ = get_radio(ctx, video_id=first["videoId"] if first else "", playlist_id=playlist_id, artist_id=artist_id)
        return station["tracks"], f"{first['title']} radio" if first else "Radio"
    if selection_id or video_ids:
        songs = ctx.tracks_from(selection_id, video_ids)
        return songs, songs[0]["title"] if len(songs) == 1 else "DJ picks"
    if playlist_id:
        _, title, songs = _open(ctx, playlist_id)
        return songs, title
    if album_id:
        found, _ = get_album(ctx, album_id)
        return found["tracks"], found["title"]
    if podcast_id:
        found, _ = get_podcast(ctx, podcast_id)
        return found["tracks"], found["title"]
    if artist_id:
        found, _ = get_artist_releases(ctx, artist_id, "songs")
        return found["items"], found["title"]
    raise AppError("Say what to play: songs, a selection, a playlist, an album, an artist or a podcast.")


SOURCES = dict(selection_id=SELECTION, video_ids=VIDEOS, playlist_id=PLAYLIST, album_id=_s("Album id"), artist_id=_s("Artist id, plays their top songs"),
               podcast_id=_s("Podcast id"), radio=_b("Play similar songs instead, starting from the song, artist or playlist given"))


@action("Play something now, replacing the queue. Give exactly one source.", ui=False, **SOURCES, shuffle=_b(""), start_at=_i("Which song first, 1 is the top"))
def play_music(ctx, shuffle=False, start_at=1, **source):
    songs, title = _gather(ctx, **source)
    songs = [t for t in songs if t["videoId"] and t["available"]]
    if not songs:
        raise AppError("None of those songs can be played.")
    ctx.step(f"Playing {title}")
    now = ctx.client("play", tracks=songs, source=title, shuffle=shuffle, index=max(0, min(start_at - 1, len(songs) - 1)))
    return {"playing": now, "songs_in_queue": len(songs)}, f"Playing {title}"


@action("Add something to the queue without interrupting the music. Give exactly one source.", ui=False, **SOURCES, where=_s("Default end", "next", "end"))
def queue_music(ctx, where="end", **source):
    songs, title = _gather(ctx, **source)
    songs = [t for t in songs if t["videoId"] and t["available"]]
    if not songs:
        raise AppError("None of those songs can be played.")
    ctx.client("enqueue", tracks=songs, where=where)
    return {"queued": len(songs), "where": where}, f"Queued {_n(len(songs))}"


def _remote(name: str, description: str, label: str, required: str = "", /, **properties: dict) -> None:
    """A tool whose whole work happens in the page."""

    def go(ctx, **args):
        return {"result": ctx.client(name, **args)}, label

    go.__name__ = name
    action(description, required, ui=False, **properties)(go)


_remote("get_player", "What is playing, the position, volume, speed, modes and what comes next.", "Looked at the player")
_remote("control_player", "Press a button on the player.", "Used the player", "button",
        button=_s("", "play", "pause", "next", "previous", "restart", "stop", "mute", "unmute"))
_remote("seek_player", "Jump inside the current song.", "Moved through the song", seconds=_i("To this second of the song"),
        skip=_i("Or this many seconds forward, negative for back"))
_remote("set_player", "Change how the player behaves. Give only what should change.", "Changed the player", volume=_i("0 to 100"),
        speed={"type": "number", "description": "0.25 to 2"}, shuffle=_b(""), repeat=_s("", "off", "all", "one"),
        sleep_minutes=_i("Stop the music after this many minutes, 0 cancels"), sleep_after_song=_b("Stop when this song ends"))
_remote("edit_queue", "Change the queue. Positions are the numbers get_player shows.", "Changed the queue", "change",
        change=_s("", "remove", "move", "play", "clear", "shuffle"), position=_i("Which song"), to=_i("New position, for move"))
_remote("open_page", "Show a page of the app to the user.", "Opened a page", "page",
        page=_s("", "home", "explore", "charts", "moods", "mood", "search", "library", "playlist", "album", "artist", "podcast", "history", "stats", "tools",
                "sound", "settings", "now"),
        id=_s("Id for playlist, album, artist, podcast or mood, a library section, or the text for search"))
_remote("show_panel", "Switch the side panel.", "Switched the panel", "panel", panel=_s("", "dj", "queue", "lyrics", "related"))


RELEASES = "https://github.com/marcosbvkl/Moresic/releases"
LATEST = "https://api.github.com/repos/marcosbvkl/Moresic/releases/latest"


def _version(text: str) -> tuple[int, ...]:
    """1.2.3 as numbers, so 5.10 comes after 5.9. Anything else counts as nothing."""
    found = re.fullmatch(r"v?(\d+(?:\.\d+){0,3})", str(text or "").strip())
    return tuple(int(n) for n in found[1].split(".")) if found else ()


@action("Look on the project's public release page for a newer version of Moresic. Nothing is downloaded or installed.")
def check_for_updates(ctx):
    ctx.step("Looking for a newer version")
    try:
        r = requests.get(LATEST, headers={"User-Agent": "Moresic", "Accept": "application/vnd.github+json"}, timeout=10)
        r.raise_for_status()
        latest = _version(r.json().get("tag_name"))
    except (requests.RequestException, ValueError, AttributeError):
        raise AppError("GitHub could not be reached. Try again in a while.") from None
    if not latest:
        raise AppError("The release page gave an answer Moresic does not understand.")
    newer, name = latest > _version(VERSION), ".".join(map(str, latest))
    return ({"installed": VERSION, "latest": name, "newer": newer, "url": f"{RELEASES}/tag/v{name}"},
            f"Version {name} is out" if newer else "Moresic is up to date")


@action("Save what is in the player queue as a new private playlist.", "title", ui=False, title=_s())
def save_queue_as_playlist(ctx, title):
    ids = ctx.client("queue_ids")
    if not ids:
        raise AppError("The queue is empty.")
    return create_playlist(ctx, title, video_ids=ids)
