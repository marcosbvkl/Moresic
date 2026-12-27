"""Shared pieces: paths, errors, small JSON files, secrets and settings."""

from __future__ import annotations

import json
import os
import re
import threading
from pathlib import Path
from typing import Any

from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parent.parent
HOME = Path(os.getenv("MORESIC_HOME") or ROOT)  # tests point this at a scratch folder
CACHE_DIR = HOME / ".cache"  # safe to delete
DATA_DIR = HOME / "data"  # settings, listening log, snapshots
ENV_FILE = HOME / ".env"
OAUTH_FILE = HOME / "oauth.json"
BROWSER_FILE = HOME / "browser.json"


class AppError(Exception):
    """An error whose message is safe and useful to show to the user."""


class Cancelled(Exception):
    """The user pressed stop or closed the page."""


def chunks(items: list, size: int) -> list[list]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def fold(text: str) -> str:
    """Lower case, no accents, single spaces: for comparing names."""
    import unicodedata

    plain = "".join(c for c in unicodedata.normalize("NFKD", text or "") if not unicodedata.combining(c))
    return " ".join(plain.casefold().split())


# ---- files ----------------------------------------------------------------


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), "utf-8")
    tmp.replace(path)


def load_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return default


# ---- secrets, kept in .env ------------------------------------------------

_env_lock = threading.Lock()


def secret(name: str) -> str:
    # utf-8-sig: Windows PowerShell likes to write a BOM into .env files.
    values = dotenv_values(ENV_FILE, encoding="utf-8-sig") if ENV_FILE.exists() else {}
    return (values.get(name) or os.getenv(name) or "").strip()


def set_secret(name: str, value: str) -> None:
    """Write one line of .env and leave every other line exactly as it was."""
    value = value.strip()
    if re.search(r"[\s'\"\\#$]", value):
        raise AppError("That value contains characters a key never has. Copy it again.")
    with _env_lock:
        lines = ENV_FILE.read_text("utf-8-sig").splitlines() if ENV_FILE.exists() else []
        lines = [line for line in lines if not re.match(rf"\s*(export\s+)?{re.escape(name)}\s*=", line)]
        if value:
            lines.append(f"{name}={value}")
        ENV_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = ENV_FILE.with_name(".env.tmp")
        tmp.write_text("\n".join(lines) + "\n", "utf-8")
        tmp.replace(ENV_FILE)


# ---- settings --------------------------------------------------------------

EFFORTS = ["auto", "none", "low", "medium", "high", "xhigh", "max"]

# name: (default, check, description, may the DJ change it?)
SETTINGS: dict[str, tuple[Any, Any, str, bool]] = {
    "model": ("gpt-6-luna", lambda v: bool(re.fullmatch(r"[A-Za-z0-9._:-]{2,80}", v)), "OpenAI model the DJ runs on", True),
    "effort": ("auto", lambda v: v in EFFORTS, "How long the model thinks: " + ", ".join(EFFORTS), True),
    "confirm": (True, None, "Ask before the DJ deletes, removes or publishes something", False),
    "web_search": (True, None, "Let the DJ search the web", False),
    "lyrics_fallback": (True, None, "Look on LRCLIB when YouTube Music has no timed lyrics", True),
    "youtube_history": (True, None, "Add songs played here to the YouTube Music history", True),
    "autoplay": (True, None, "Keep playing similar songs when the queue ends", True),
    "crossfade": (0, lambda v: 0 <= v <= 12, "Crossfade between songs, 0 to 12 seconds", True),
    "show_video": (True, None, "Show the small video while browsing", True),
    "theme": ("day", lambda v: v in ("day", "night", "auto"), "Look of the app: day (white marble), night (black marble) or auto (follows the clock)", True),
    "scenery": ("moving", lambda v: v in ("moving", "still", "off"), "The 3D temple and sculpture: moving, still or off", True),
    "quality": ("auto", lambda v: v in ("auto", "high", "balanced", "low"), "Detail and rendering resolution for 3D scenes", False),
    "surface": ("marble", lambda v: v in ("marble", "studio"), "Interface finish, classic marble or flat studio", False),
    "player_style": ("match", lambda v: v in ("match", "marble", "studio"), "Player bar with a gold meander or linear timeline", False),
    "eq": ([0] * 10, lambda v: len(v) == 10 and all(isinstance(x, (int, float)) and not isinstance(x, bool) and -12 <= x <= 12 for x in v), "Equaliser, ten bands from 31 Hz to 16 kHz in dB", False),
    "eq_name": ("flat", lambda v: bool(re.fullmatch(r"[a-z_]{2,20}", v)), "Name of the equaliser preset", False),
    "hall": ("none", lambda v: v in ("none", "chapel", "temple", "cathedral"), "The building the music sounds in: none, chapel, temple or cathedral", True),
    "hall_mix": (40, lambda v: 0 <= v <= 100, "How much of that building is heard, 0 to 100", True),
    "even": (False, None, "Even out loud and quiet songs", True),
    "close_to_tray": (True, None, "Closing the window keeps the music playing", False),
    "start_with_windows": (False, None, "Start Moresic with Windows", False),
    "notify": (False, None, "Show a notification when the song changes", True),
    "login": ("", lambda v: v in ("", "browser", "oauth"), "Which saved login to try first", False),
    "welcomed": (False, None, "Setup was finished or skipped", False),
    "memory": ([], lambda v: len(v) <= 60 and all(isinstance(x, str) and len(x) <= 300 for x in v), "What the DJ remembers", False),
}


class Settings:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        saved = load_json(DATA_DIR / "settings.json", {})
        self._values = {name: spec[0] for name, spec in SETTINGS.items()}
        for name, value in saved.items() if isinstance(saved, dict) else ():
            try:
                self._values[name] = self._checked(name, value)
            except AppError:
                continue

    @staticmethod
    def _checked(name: str, value: Any) -> Any:
        if name not in SETTINGS:
            raise AppError(f'There is no setting called "{name}".')
        default, check, _, _ = SETTINGS[name]
        if isinstance(default, bool) and isinstance(value, str) and value.lower() in ("true", "false", "on", "off"):
            value = value.lower() in ("true", "on")
        if isinstance(default, int) and not isinstance(default, bool) and not isinstance(value, bool):
            try:
                value = int(float(value))
            except (TypeError, ValueError):
                raise AppError(f"{name} must be a number.") from None
        if type(value) is not type(default) or (check and not check(value)):
            raise AppError(f"That is not a valid value for {name}. {SETTINGS[name][2]}.")
        return value

    def __getitem__(self, name: str) -> Any:
        return self._values[name]

    def all(self) -> dict:
        return dict(self._values)

    def set(self, name: str, value: Any) -> Any:
        value = self._checked(name, value)
        with self._lock:
            self._values[name] = value
            save_json(DATA_DIR / "settings.json", self._values)
        return value


settings = Settings()
