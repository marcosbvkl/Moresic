"""A pretend YouTube Music account and a pretend OpenAI, so tests never touch anything real.

Import this before anything from `moresic`: it points the app at a scratch folder.

`python tests/python/fake.py` starts the whole app on http://localhost:8123 with the pretend account, for trying the
interface by hand. Search, home and playback are the real, signed-out YouTube Music there.
"""

from __future__ import annotations

import atexit
import itertools
import json
import os
import random
import shutil
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace as NS

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
if not os.environ.get("MORESIC_HOME"):
    os.environ["MORESIC_HOME"] = tempfile.mkdtemp(prefix="moresic-test-")
    atexit.register(shutil.rmtree, os.environ["MORESIC_HOME"], ignore_errors=True)
HOME = Path(os.environ["MORESIC_HOME"])

from moresic import youtube  # noqa: E402
from moresic.core import BROWSER_FILE  # noqa: E402

OK = "STATUS_SUCCEEDED"


def song(n: int, **extra) -> dict:
    return {"videoId": f"video{n:06d}", "title": f"Song {n}", "artists": [{"name": f"Artist {n % 7}", "id": f"UC{n % 7}"}],
            "album": {"name": f"Album {n % 5}", "id": f"MPREb_{n % 5}"}, "duration": f"{2 + n % 4}:{n % 60:02d}",
            "duration_seconds": (2 + n % 4) * 60 + n % 60, "thumbnails": [], "isAvailable": True, "isExplicit": False, "likeStatus": "INDIFFERENT", **extra}


class FakeYouTube:
    """Behaves like ytmusicapi for the calls that read or change an account. Anything else goes to `other`, if given."""

    sapisid = "pretend"

    def __init__(self, other=None) -> None:
        self.other, self.lists, self.calls, self.liked, self.history = other, {}, [], [], []
        self.numbers, self.list_numbers, self.refuse_after, self.signed_in = itertools.count(1), itertools.count(1), None, True

    def __getattr__(self, name):
        other = self.__dict__.get("other")
        if other is None:
            raise AttributeError(name)
        return getattr(other, name)

    def make(self, title: str, songs: list[dict], owned: bool = True) -> str:
        key = f"PLpretend{next(self.list_numbers)}"
        self.lists[key] = {"title": title, "description": "", "privacy": "PRIVATE", "owned": owned,
                           "tracks": [{**s, "setVideoId": f"SET{next(self.numbers)}" if owned else None} for s in songs]}
        return key

    def ids(self, key: str) -> list[str]:
        return [t["videoId"] for t in self.lists[key]["tracks"]]

    def _write(self, name: str, *what) -> None:
        self.calls.append((name, *what))
        if self.refuse_after is not None:
            if self.refuse_after <= 0:
                raise Exception("Server returned HTTP 400: Bad Request.\nPrecondition check failed.")
            self.refuse_after -= 1

    # reads
    def get_account_info(self):
        if not self.signed_in:
            raise KeyError("activeAccountHeaderRenderer")
        return {"accountName": "Test Listener", "channelHandle": "@pretend", "accountPhotoUrl": None}

    def get_library_playlists(self, limit=None):
        return [{"playlistId": k, "title": p["title"], "count": len(p["tracks"]), "thumbnails": [], "owned": p["owned"]}
                for k, p in self.lists.items()] if self.signed_in else []

    def get_playlist(self, key, limit=None, suggestions_limit=0):
        if key == "LM":
            return {"title": "Liked Music", "owned": False, "tracks": [{**s, "likeStatus": "LIKE"} for s in self.liked]}
        if key not in self.lists:
            if self.other:
                return self.other.get_playlist(key, limit=limit)
            raise Exception("Server returned HTTP 404: Not Found.")
        p = self.lists[key]
        return {**p, "tracks": [dict(t) for t in p["tracks"]], "suggestions": [song(900 + i) for i in range(suggestions_limit)]}

    def get_history(self):
        return [{**s, "played": "Today", "feedbackToken": f"tok-{s['videoId']}"} for s in self.history]

    def get_library_songs(self, limit=None, order=None):
        return self.liked[:limit]

    def _nothing(self, limit=None, order=None):
        return []

    get_library_albums = get_library_artists = get_library_subscriptions = get_library_podcasts = get_library_channels = _nothing
    get_library_upload_songs = get_library_upload_albums = get_library_upload_artists = _nothing

    # changes
    def create_playlist(self, title, description, privacy_status="PRIVATE", **_):
        self._write("create", title)
        key = self.make(title, [])
        self.lists = {key: self.lists.pop(key), **self.lists}
        self.lists[key].update(description=description, privacy=privacy_status)
        return key

    def edit_playlist(self, key, moveItem=None, title=None, description=None, privacyStatus=None, **_):
        self._write("edit", key)
        p = self.lists[key]
        if moveItem:
            item, before = moveItem if isinstance(moveItem, tuple) else (moveItem, None)
            moved = next(t for t in p["tracks"] if t["setVideoId"] == item)
            p["tracks"].remove(moved)
            at = next(i for i, t in enumerate(p["tracks"]) if t["setVideoId"] == before) if before else len(p["tracks"])
            p["tracks"].insert(at, moved)
        p.update({k: v for k, v in (("title", title), ("description", description), ("privacy", privacyStatus)) if v})
        return OK

    def delete_playlist(self, key):
        self._write("delete", key)
        del self.lists[key]
        return {"command": {"handlePlaylistDeletionCommand": {"playlistId": key}}}

    def add_playlist_items(self, key, videos, duplicates=False, **_):
        self._write("add", key, len(videos))
        added = []
        for v in videos:
            number = int(v[5:]) if v.startswith("video") else 0
            known = youtube.seen.get(v) or {}
            base = song(number) if number else {**song(1), "videoId": v, "title": known.get("title", v), "thumbnails": [{"url": known["thumb"], "width": 60}] if known.get("thumb") else [],
                                                "artists": known.get("people") or [], "album": {"name": known.get("album", ""), "id": known.get("albumId")}, "duration": known.get("duration", ""), "duration_seconds": known.get("seconds", 0)}
            added.append({**base, "setVideoId": f"SET{next(self.numbers)}"})
        self.lists[key]["tracks"] += added
        return {"status": OK, "playlistEditResults": [{"videoId": t["videoId"], "setVideoId": t["setVideoId"]} for t in added]}

    def remove_playlist_items(self, key, tracks):
        self._write("remove", key, len(tracks))
        gone = {t["setVideoId"] for t in tracks}
        self.lists[key]["tracks"] = [t for t in self.lists[key]["tracks"] if t["setVideoId"] not in gone]
        return OK

    def rate_song(self, video, rating):
        self._write("rate", video, rating.value)
        self.liked = [s for s in self.liked if s["videoId"] != video]
        if rating.value == "LIKE":
            self.liked.insert(0, {**song(int(video[5:]) if video.startswith("video") else 1), "videoId": video})

    def rate_playlist(self, key, rating):
        self._write("rate_playlist", key, rating.value)

    def remove_history_items(self, tokens):
        self._write("history", *tokens)
        self.history = [s for s in self.history if f"tok-{s['videoId']}" not in tokens]

    def add_history_item(self, _):
        self._write("add_history")


def connect(fake: FakeYouTube) -> None:
    """Make the app believe it is signed in to the pretend account, with nothing cached."""
    BROWSER_FILE.parent.mkdir(parents=True, exist_ok=True)
    BROWSER_FILE.write_text("{}", "utf-8")
    youtube.library.forget_everything()
    youtube.library.reset_connection()
    youtube.library._open = lambda method: fake  # type: ignore[method-assign]
    youtube.library._guest = fake  # type: ignore[assignment]


class FakeAI:
    """Plays back scripted model replies. A reply is text, or a list of (tool name, arguments)."""

    def __init__(self, *replies) -> None:
        self.replies, self.requests, self.responses = list(replies), [], self
        self.numbers = itertools.count(1)

    def create(self, **request):
        self.requests.append(json.loads(json.dumps(request, default=str)))
        if not request.get("stream"):  # sorting songs: everything by Artist 3 matches
            lines = request["input"].split("Tracks:\n")[1].splitlines()
            return NS(status="completed", output_text=json.dumps({"matches": [i for i, x in enumerate(lines) if "Artist 3" in x]}))
        reply = self.replies.pop(0)
        if callable(reply):
            reply = reply(self.requests[-1])
        events = []
        if isinstance(reply, str):
            events += [NS(type="response.output_text.delta", delta=w) for w in reply.split(" ")]
            items = [{"type": "message", "id": f"msg_{next(self.numbers)}", "role": "assistant", "content": [{"type": "output_text", "text": reply}]}]
        else:
            items = [{"type": "function_call", "id": f"fc_{n}", "call_id": f"call_{n}", "name": name, "arguments": args if isinstance(args, str) else json.dumps(args)}
                     for (name, args), n in zip(reply, self.numbers)]
        output = [NS(type=i["type"], model_dump=lambda exclude_none=True, i=i: dict(i)) for i in items]
        events.append(NS(type="response.completed", response=NS(status="completed", output=output, error=None)))

        class Stream(list):
            def close(self):
                pass

        return Stream(events)


def demo() -> None:
    """The app with a pretend library made of real songs."""
    from ytmusicapi import YTMusic

    import app

    real = YTMusic()
    fake = FakeYouTube(real)
    random.seed(4)
    pools = {"Trip-hop nights": "Massive Attack Portishead Tricky", "Sunday kitchen": "Nina Simone Bill Withers", "Heavy": "Mastodon Metallica Gojira",
             "Running": "Daft Punk Justice", "Everything I ever saved": "", "Rain": "Bon Iver", "Tomorrow": "Little Simz"}
    every: list[dict] = []
    for title, query in pools.items():
        songs = [s for q in ([query] if query else []) for s in real.search(q, filter="songs", limit=40)] if query else random.sample(every, len(every)) * 6
        every += songs if query else []
        fake.make(title, songs)
    fake.make("Someone else's list", every[:12], owned=False)
    fake.liked, fake.history = every[:30], every[5:25]
    connect(fake)
    app.main()


if __name__ == "__main__":
    os.environ.setdefault("PORT", "8123")
    demo()
