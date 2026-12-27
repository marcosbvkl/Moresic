"""Read only identifiable YouTube Music plays from a local Takeout watch-history.json."""

from __future__ import annotations

import io
import json
import re
import time
from datetime import datetime
from html import unescape
from typing import Iterator
from urllib.parse import parse_qs

from .core import AppError, fold

_MAX_BYTES = 128 * 1024 * 1024
_CHUNK = 64 * 1024
_SPACE = re.compile(r"[ \n\r\t]*")
_TIME = re.compile(r"(\d{4}-\d\d-\d\d[Tt]\d\d:\d\d:\d\d)(\.\d{1,9})?"
                   r"([Zz]|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)", re.ASCII)
_ID = re.compile(r"[A-Za-z0-9_-]{11}")
_CHANNEL = re.compile(r"/channel/(UC[A-Za-z0-9_-]{1,62})/?")
_URL = re.compile(r"https?://(?P<host>(?:(?:www|m|music)\.)?youtube\.com|youtu\.be)"
                  r"(?P<path>/[^\s?#]*)(?:\?(?P<query>[^\s#]*))?(?:#\S*)?", re.ASCII | re.I)
_VIEW = re.compile(r"^(?:watched|(?:voc[eê] )?(?:assistiu|viu|visualizou))(?:\s*:\s*|\s+)", re.I)
_TOPIC = re.compile(r"\s+[-–—]\s+(?:topic|t[oó]pico|tema)$", re.I)
_GONE = re.compile(r"(?:(?:deleted|private|removed|unavailable) video|video (?:deleted|removed|unavailable|"
                   r"privado|particular|excluido|removido|indisponivel)|a video that (?:has been|was) "
                   r"(?:removed|deleted|made private)|um video que (?:foi (?:removido|excluido)|"
                   r"nao esta mais disponivel))")


def _invalid_number(_: str):
    raise ValueError


def _entries(payload: bytes) -> Iterator[object]:
    """Decode one array entry at a time so a large history doesn't create a second full copy."""
    decoder = json.JSONDecoder(parse_constant=_invalid_number)
    with io.TextIOWrapper(io.BytesIO(payload), encoding="utf-8-sig", newline="") as stream:
        buffer = ""
        pos = 0

        def peek() -> str:
            nonlocal buffer, pos
            while True:
                pos = _SPACE.match(buffer, pos).end()
                if pos < len(buffer):
                    return buffer[pos]
                buffer, pos = stream.read(_CHUNK), 0
                if not buffer:
                    return ""

        if peek() != "[":
            raise ValueError
        pos += 1
        if peek() != "]":
            while True:
                while True:
                    try:
                        record, end = decoder.raw_decode(buffer, pos)
                    except json.JSONDecodeError:
                        if len(buffer) - pos > 1024 * 1024:
                            raise ValueError from None
                        more = stream.read(_CHUNK)
                        if not more:
                            raise ValueError from None
                        buffer, pos = buffer[pos:] + more, 0
                    else:
                        pos = end
                        break
                yield record
                if peek() == "]":
                    break
                if peek() != ",":
                    raise ValueError
                pos += 1
                peek()
        pos += 1
        if peek():
            raise ValueError


def _url(value) -> re.Match | None:
    # Avoid retaining history links in a URL parser's process-wide cache.
    return _URL.fullmatch(value) if isinstance(value, str) and len(value) <= 4096 else None


def music_video_id(item: dict) -> str:
    """Require two affirmative source signals on this exact play.

    Neither a Music link with a YouTube activity header, nor a song watched
    on www.youtube.com, is a verified YouTube Music play. The generic
    products list, channel links, titles and video category cannot prove it.
    """
    url = _url(item.get("titleUrl"))
    header = item.get("header")
    if not isinstance(header, str) or header.strip().casefold() != "youtube music":
        return ""
    if not url or url["host"].lower() != "music.youtube.com" or url["path"] not in ("/watch", "/watch/"):
        return ""
    try:
        values = parse_qs(url["query"] or "", keep_blank_values=True, max_num_fields=64).get("v", [])
    except ValueError:
        return ""
    value = values[0] if len(values) == 1 else ""
    return value if _ID.fullmatch(value) else ""


def _text(value) -> str:
    if not isinstance(value, str) or len(value) > 2048:
        return ""
    return " ".join(unescape(value).split()).encode("utf-8", "ignore").decode().replace("\x00", "")


def _title(value, video: str) -> str:
    text = _text(value)
    action = _VIEW.match(text)
    if not action:
        return ""
    name = text[action.end():]
    if "assistiu" in action[0].casefold():
        name = re.sub(r"^(?:a|à)(?:\s*:\s*|\s+)", "", name)
    if not name or name == video or re.match(r"(?:https?://|www\.)", name, re.I):
        return ""
    if _GONE.fullmatch(fold(name).strip("[]().! ")):
        return ""
    return name


def _credits(value) -> tuple[list[str], list[str]]:
    names, ids = [], []
    if isinstance(value, list):
        for entry in value[:24]:
            if not isinstance(entry, dict):
                continue
            name = _TOPIC.sub("", _text(entry.get("name"))).strip()
            if not name or name in names or len(name) > 256:
                continue
            url = _url(entry.get("url"))
            channel = url and url["host"].lower() != "youtu.be" and _CHANNEL.fullmatch(url["path"])
            names.append(name)
            ids.append(channel[1] if channel else "")
    return names, ids


def _instant(value, now: float) -> float | None:
    if not isinstance(value, str) or not (match := _TIME.fullmatch(value)):
        return None
    try:
        zone = "+00:00" if match[3] in "Zz" else match[3]
        stamp = datetime.fromisoformat(match[1] + zone).timestamp() + float(match[2] or 0)
    except (ValueError, OverflowError, OSError):
        return None
    return stamp if 0 <= stamp <= now else None


def parse_history(payload: bytes) -> dict:
    """Return chronological plays and skipped input count. Takeout has no listening durations."""
    if not isinstance(payload, bytes) or not payload:
        raise AppError("Choose the watch-history.json file from your Google Takeout export.")
    if len(payload) > _MAX_BYTES:
        raise AppError("This history exceeds 128 MiB. Export a shorter date range in Google Takeout.")
    rows, seen = [], set()
    now = time.time()
    skipped = 0
    try:
        for item in _entries(payload):
            skipped += 1
            if not isinstance(item, dict) or not (video := music_video_id(item)):
                continue
            at = _instant(item.get("time"), now)
            if at is None or (video, at) in seen:
                continue
            title = _title(item.get("title"), video)
            if not title:
                continue
            names, ids = _credits(item.get("subtitles"))
            rows.append({"origin": "takeout", "at": at, "videoId": video, "title": title,
                         "artists": ", ".join(names), "artist_names": names, "artist_ids": ids,
                         "thumb": "", "length": 0, "seconds": 0})
            seen.add((video, at))
            skipped -= 1
    except (ValueError, RecursionError):
        raise AppError("Couldn’t read this history. Choose the original UTF-8 watch-history.json "
                       "from Google Takeout, extracted from the archive.") from None
    if not rows:
        raise AppError("No verified YouTube Music plays found in watch-history.json. A dated play must have "
                       "both a YouTube Music label and a music.youtube.com watch link. Regular YouTube is excluded.")
    rows.sort(key=lambda row: row["at"])
    return {"rows": rows, "skipped": skipped}
