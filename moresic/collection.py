"""Listen later, named queues and time bookmarks. Only display metadata lives here.

The collection is local to the active Moresic account and survives a browser port
change. Queues have a separate payload so the shell never reads every saved song
at startup. Mutations are per-item transactions, safe with two Moresic tabs open.
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
import time
import uuid
from contextlib import contextmanager
from typing import Literal

from pydantic import BaseModel, Field

from .core import DATA_DIR, AppError

FILE = DATA_DIR / "collection.db"


def profile(account: str) -> str:
    return hashlib.sha256(("collection:" + account).encode()).hexdigest()[:24] if account else "guest"


class Artist(BaseModel):
    name: str = Field(max_length=512)
    id: str = Field(default="", max_length=256)


class Song(BaseModel):
    """An allowlist. Never archive API tokens or account-specific playlist handles."""
    videoId: str = Field(min_length=1, max_length=180, pattern=r"^[\w.-]+$")
    title: str = Field(min_length=1, max_length=1000)
    artists: str = Field(default="", max_length=2000)
    album: str = Field(default="", max_length=1000)
    albumId: str = Field(default="", max_length=256)
    thumb: str = Field(default="", max_length=4000)
    duration: str = Field(default="", max_length=50)
    seconds: int = Field(default=0, ge=0, le=864000)
    people: list[Artist] = Field(default_factory=list, max_length=80)
    explicit: bool = False
    episode: bool = False

    def public(self) -> dict:
        data = self.model_dump()
        if not self.thumb.startswith("https://"):
            data["thumb"] = ""
        return data


class Change(BaseModel):
    profile: str
    op: Literal["add", "pin", "bookmark", "save", "rename", "remove"]
    kind: Literal["later", "pin", "moment", "session"] = "later"
    id: str = Field(default="", max_length=220)
    name: str = Field(default="", max_length=180)
    tracks: list[Song] = Field(default_factory=list, max_length=5000)
    cursor: int = Field(default=0, ge=0, le=5000)
    position: int = Field(default=0, ge=0, le=864000)


@contextmanager
def _db():
    database = None
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        database = sqlite3.connect(FILE, timeout=6)
        with database:
            database.execute(
                "CREATE TABLE IF NOT EXISTS item (profile TEXT, kind TEXT, id TEXT, changed INTEGER, "
                "summary TEXT NOT NULL, payload TEXT, PRIMARY KEY (profile, kind, id))"
            )
            database.execute("CREATE TABLE IF NOT EXISTS revision (profile TEXT PRIMARY KEY, value INTEGER NOT NULL)")
            yield database
    except (sqlite3.Error, OSError) as error:
        raise AppError("Could not open your saved music. Check that the Moresic data folder is writable.") from error
    finally:
        if database is not None:
            database.close()


def stamp(account: str) -> int:
    """A per-account cache revision that also advances when the final song is removed."""
    if not FILE.is_file():
        return 0
    try:
        with _db() as db:
            row = db.execute("SELECT value FROM revision WHERE profile=?", (profile(account),)).fetchone()
        return row[0] if row else 0
    except AppError:
        # A damaged or unavailable optional collection should never disable search.
        return -1


def saved_tracks(account: str, *, queues=False) -> list[dict]:
    """Deduplicate private music by most recent save. Never expose playlist handles."""
    if not FILE.is_file():
        return []
    result = {}
    kinds = ("later", "moment", "session") if queues else ("later", "moment")
    try:
        with _db() as db:
            marks = ",".join("?" for _ in kinds)
            for kind, data in db.execute(
                f"SELECT kind,CASE WHEN kind='session' THEN payload ELSE summary END "
                f"FROM item WHERE profile=? AND kind IN ({marks}) ORDER BY changed DESC,rowid DESC",
                (profile(account), *kinds)
            ):
                try:
                    entry = json.loads(data)
                    songs = entry if kind == "session" else [entry["track"]]
                    for t in songs:
                        if not isinstance(t, dict) or not t.get("videoId") or not t.get("title"):
                            continue
                        if t["videoId"] not in result:
                            result[t["videoId"]] = {**t, "savedAs": kind, "savedKinds": [kind]}
                        elif kind not in result[t["videoId"]]["savedKinds"]:
                            result[t["videoId"]]["savedKinds"].append(kind)
                except (KeyError, TypeError, ValueError):
                    continue
    except AppError:
        return []
    return list(result.values())


def read(account: str) -> dict:
    key = profile(account)
    result = {"profile": key, "later": [], "moment": [], "session": [], "pin": []}
    if FILE.is_file():
        with _db() as db:
            for kind, summary in db.execute(
                "SELECT kind, summary FROM item WHERE profile=? ORDER BY changed DESC, rowid DESC", (key,)
            ):
                try:
                    result[kind].append(json.loads(summary))
                except (KeyError, ValueError):
                    continue
    return result


def session(account: str, key: str) -> dict:
    with _db() as db:
        row = db.execute("SELECT summary,payload FROM item WHERE profile=? AND kind='session' AND id=?",
                         (profile(account), key)).fetchone()
    if not row:
        raise AppError("This queue is no longer saved.")
    try:
        return {**json.loads(row[0]), "tracks": json.loads(row[1])}
    except ValueError as error:
        raise AppError("The saved queue could not be read.") from error


def change(account: str, request: Change) -> dict:
    key = profile(account)
    if request.profile != key:
        raise AppError("The active account changed. Reopen Listen later and try again.")
    op, name, ident = request.op, request.name.strip(), request.id
    tracks = request.tracks
    if op in ("add", "save", "bookmark") and not tracks:
        raise AppError("Pick at least one song.")
    if op in ("save", "rename") and not name:
        raise AppError("Enter a name first.")
    if op in ("rename", "remove", "pin") and not ident:
        raise AppError("Pick an item first.")
    changed = int(time.time() * 1000)
    items = []

    with _db() as db:
        db.execute("BEGIN IMMEDIATE")

        def put(kind: str, id_: str, data: dict, payload: str | None = None):
            summary = {"id": id_, "updated": changed, **data}
            db.execute("INSERT OR REPLACE INTO item VALUES (?,?,?,?,?,?)",
                       (key, kind, id_, changed, json.dumps(summary, ensure_ascii=False), payload))
            items.append(summary)

        if op == "save":
            if request.cursor >= len(tracks):
                raise AppError("The selected track is outside this queue.")
            start = tracks[request.cursor]
            put("session", uuid.uuid4().hex, {
                "name": name, "size": len(tracks), "seconds": sum(t.seconds for t in tracks),
                "cursor": request.cursor, "position": request.position, "track": start.public(),
            }, json.dumps([t.public() for t in tracks], ensure_ascii=False))
        elif op == "add":
            # Inserts are reversed so a rowid-descending read keeps the first
            # occurrence of every selected song in the original selection order.
            unique = {}
            for t in tracks:
                unique.setdefault(t.videoId, t)
            for t in reversed(unique.values()):
                put("later", t.videoId, {"track": t.public()})
            items.reverse()
        elif op == "pin":
            put("pin", ident, {})
        elif op == "bookmark":
            t = tracks[0]
            put("moment", uuid.uuid4().hex, {"track": t.public(), "name": name, "position": request.position})
        elif op == "remove":
            db.execute("DELETE FROM item WHERE profile=? AND kind=? AND id=?", (key, request.kind, ident))
        elif op == "rename":
            if request.kind not in ("moment", "session"):
                raise AppError("Only bookmarks and saved queues can be renamed.")
            where = (key, request.kind, ident)
            row = db.execute("SELECT summary FROM item WHERE profile=? AND kind=? AND id=?", where).fetchone()
            if not row:
                raise AppError("This item is no longer saved.")
            summary = {**json.loads(row[0]), "name": name}
            db.execute("UPDATE item SET summary=? WHERE profile=? AND kind=? AND id=?",
                       (json.dumps(summary, ensure_ascii=False), *where))
            items.append(summary)
        if op in ("add", "save", "bookmark") or (op == "remove" and request.kind != "pin"):
            db.execute("INSERT INTO revision VALUES (?,1) ON CONFLICT(profile) DO UPDATE SET value=value+1", (key,))
    return {"items": items}
