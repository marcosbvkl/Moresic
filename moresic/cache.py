"""Answers worth keeping: pages open at once from the copy on disk and are brought up to date behind the scenes."""

from __future__ import annotations

import atexit
import json
import sqlite3
import threading
import time
import zlib
from typing import Any

from .core import CACHE_DIR

MINUTE, HOUR, DAY = 60, 3600, 86400
# action: (seconds it counts as new, seconds it may still be shown while a new one is fetched)
KEEP = {
    "get_home": (10 * MINUTE, 3 * DAY),
    "get_explore": (HOUR, 7 * DAY),
    "get_charts": (HOUR, 7 * DAY),
    "get_moods": (DAY, 60 * DAY),
    "get_mood": (6 * HOUR, 30 * DAY),
    "get_artist": (HOUR, 30 * DAY),
    "get_artist_releases": (HOUR, 30 * DAY),
    "get_album": (HOUR, 60 * DAY),
    "get_podcast": (15 * MINUTE, 7 * DAY),
    "get_related": (6 * HOUR, 30 * DAY),
    "get_song_details": (DAY, 60 * DAY),
    "get_library": (2 * MINUTE, 30 * DAY),
    "get_history": (20, 7 * DAY),
    "search": (HOUR, 2 * DAY),
    "search_music": (HOUR, 2 * DAY),
    "get_playlist_suggestions": (HOUR, 7 * DAY),
}
# Changes that make kept pages wrong, and which ones.
SPOILS = {
    "follow_artist": ("get_artist", "get_library"), "save_songs": ("get_library",), "save_to_library": ("get_library", "get_album", "get_podcast"),
    "pin_song": ("get_home",), "set_taste": ("get_home", "get_related", "get_playlist_suggestions", "discovery"),
    "remove_from_history": ("get_history", "listening_history", "get_home", "discovery"), "delete_uploads": ("get_library",),
    # The discovery_likes sample is updated with the confirmed rating prefix.
    "rate_songs": ("get_library", "get_history", "get_home", "get_related", "get_playlist_suggestions"),
    # Playlist suggestions have already been checked against the old membership.
    **{name: ("get_playlist_suggestions",) for name in (
        "add_to_playlist", "remove_from_playlist", "move_to_playlist", "edit_playlist", "delete_playlist",
        "restore_snapshot", "repair_playlist", "refresh_auto_playlist",
    )},
}


class Pages:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._db: sqlite3.Connection | None = None
        self._busy: set[str] = set()

    def _open(self) -> sqlite3.Connection:
        if not self._db:
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            path = CACHE_DIR / "pages.db"
            for attempt in (1, 2):
                try:
                    self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
                    self._db.executescript("PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF;"
                                           "CREATE TABLE IF NOT EXISTS page (key TEXT PRIMARY KEY, name TEXT, at REAL, body BLOB)")
                    self._db.execute("DELETE FROM page WHERE at < ?", (time.time() - 60 * DAY,))
                    break
                except sqlite3.DatabaseError:  # damaged: it only holds copies, so start over
                    if self._db:
                        self._db.close()
                    self._db = None
                    if attempt == 2:
                        raise
                    path.unlink(missing_ok=True)
        return self._db  # type: ignore[return-value]

    @staticmethod
    def key(account: str, name: str, args: dict) -> str:
        return f"{account}|{name}|{json.dumps(args, sort_keys=True, ensure_ascii=False)}"

    def get(self, key: str) -> tuple[Any, float] | None:
        """(answer, age in seconds)"""
        try:
            with self._lock:
                row = self._open().execute("SELECT body, at FROM page WHERE key = ?", (key,)).fetchone()
            return (json.loads(zlib.decompress(row[0])), max(0.0, time.time() - row[1])) if row else None
        except (sqlite3.Error, OSError, ValueError, zlib.error):
            return None

    def put(self, key: str, name: str, answer: Any) -> None:
        try:
            body = zlib.compress(json.dumps(answer, ensure_ascii=False).encode(), 3)
            with self._lock:
                self._open().execute("REPLACE INTO page VALUES (?, ?, ?, ?)", (key, name, time.time(), body))
        except (sqlite3.Error, OSError):
            pass

    def spoil(self, names: tuple[str, ...] | None = None) -> None:
        """Forget these kinds of pages, or all of them."""
        try:
            with self._lock:
                if names is None:
                    self._open().execute("DELETE FROM page")
                else:
                    self._open().execute(f"DELETE FROM page WHERE name IN ({','.join('?' * len(names))})", names)
        except (sqlite3.Error, OSError):
            pass

    def close(self) -> None:
        with self._lock:
            if self._db:
                self._db.close()
                self._db = None


pages = Pages()
atexit.register(pages.close)
