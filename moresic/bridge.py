"""The way to the desktop app (shell/), whose browser profile holds the living YouTube Music login.

Questions go out as lines on stdout ("ASK {json}"), answers come back as lines on stdin. When Moresic runs without the
desktop app (tests, or plain `python app.py`), `ON` is false and nothing here is used.
"""

from __future__ import annotations

import hashlib
import itertools
import json
import os
import re
import sys
import threading
import time
from functools import partial
from http.cookies import CookieError, SimpleCookie
from queue import Empty, Queue
from typing import Any

import requests
from requests.adapters import HTTPAdapter

from .core import AppError

ON = bool(os.getenv("MORESIC_DESKTOP"))
KEY = os.getenv("MORESIC_KEY", "")
MUSIC = "https://music.youtube.com"

# Enough for ytmusicapi to believe in a browser login. The real one is put in for every request.
HEADERS = {"cookie": "__Secure-3PAPISID=desktop", "x-goog-authuser": "0", "x-origin": MUSIC, "origin": MUSIC,
           "authorization": "SAPISIDHASH 0_0", "content-type": "application/json"}
SIGNED_OUT = re.compile(rb'"logged_in",\s*"value":\s*"0"')

_numbers, _waiting, _out = itertools.count(1), {}, threading.Lock()


def ask(name: str, body: Any = None, timeout: float = 45) -> Any:
    n, box = next(_numbers), Queue(1)
    _waiting[n] = box
    try:
        with _out:
            sys.stdout.write("ASK " + json.dumps({"id": n, "name": name, "body": body or {}}) + "\n")
            sys.stdout.flush()
        got = box.get(timeout=timeout)
    except (Empty, OSError, ValueError) as e:
        raise AppError("Moresic's window did not answer. Restart Moresic.") from e
    finally:
        _waiting.pop(n, None)
    if not got.get("ok"):
        raise AppError(got.get("detail") or "Moresic's window did not answer.")
    return got.get("data")


def listen(lines) -> None:
    """Hands every answer to whoever waits for it, until the desktop app closes the pipe."""
    for line in lines:
        try:
            got = json.loads(line)
            box = _waiting.get(got["id"])
        except (ValueError, KeyError, TypeError):
            continue
        if box:
            box.put(got)


# ---- requests with the login as it is right now ----------------------------------


class Jar:
    """The cookies, read again from the browser profile every few seconds."""

    def __init__(self, seconds: float = 20) -> None:
        self.seconds, self._lock, self._at, self._now = seconds, threading.Lock(), 0.0, {}

    def get(self, fresh: bool = False) -> dict:
        with self._lock:
            if fresh or time.monotonic() - self._at > self.seconds or not self._now:
                self._now, self._at = ask("headers"), time.monotonic()
            return self._now

    def forget(self) -> None:
        with self._lock:
            self._now = {}


jar = Jar()


def signature(cookie: str, now: int | None = None) -> str:
    """The proof YouTube's own page sends along with the cookies."""
    m = re.search(r"(?:^|;\s*)__Secure-3PAPISID=([^;]+)", cookie) or re.search(r"(?:^|;\s*)SAPISID=([^;]+)", cookie)
    at = int(time.time()) if now is None else now
    return f"SAPISIDHASH {at}_{hashlib.sha1(f'{at} {m[1]} {MUSIC}'.encode()).hexdigest()}" if m else ""


def read_set_cookies(lines: list[str]) -> list[dict]:
    found = []
    for line in lines:
        try:
            for c in SimpleCookie(line).values():
                age = c["max-age"]
                if not str(age).lstrip("-").isdigit():
                    age = _seconds_until(c["expires"]) if c["expires"] else -1
                found.append({"name": c.key, "value": c.coded_value, "domain": c["domain"] or "music.youtube.com", "path": c["path"] or "/",
                              "secure": bool(c["secure"]), "http_only": bool(c["httponly"]), "max_age": max(0, int(age)) if int(age) != -1 else -1})
        except CookieError:
            continue
    return found


def _seconds_until(date: str) -> int:
    from email.utils import parsedate_to_datetime

    try:
        return max(0, int(parsedate_to_datetime(date.replace("-", " ")).timestamp() - time.time()))
    except (ValueError, TypeError):
        return -1


class _Living(HTTPAdapter):
    def send(self, request, **options):  # type: ignore[override]
        answer = self._once(request, options, jar.get())
        # YouTube answers a stale login as if nobody were signed in. Nothing was done then, so asking again is safe.
        if self._refused(answer) and jar.get(fresh=True).get("signed_in") and ask("renew", timeout=60).get("ok"):
            answer = self._once(request, options, jar.get(fresh=True))
        return answer

    def _once(self, request, options, login: dict):
        request.headers.update({"cookie": login.get("cookie", ""), "x-goog-authuser": login.get("authuser", "0"), "origin": MUSIC, "x-origin": MUSIC})
        if login.get("agent"):
            request.headers["user-agent"] = login["agent"]
        proof = signature(login.get("cookie", ""))
        request.headers.pop("authorization", None)
        if proof:
            request.headers["authorization"] = proof
        answer = super().send(request, **options)
        new = read_set_cookies(answer.raw.headers.getlist("set-cookie")) if hasattr(answer.raw.headers, "getlist") else []
        if new:
            threading.Thread(target=self._keep, args=(new,), daemon=True).start()
        return answer

    @staticmethod
    def _refused(answer) -> bool:
        return answer.status_code == 401 or bool(SIGNED_OUT.search(answer.content[:6000]))

    @staticmethod
    def _keep(new: list[dict]) -> None:
        try:
            ask("cookies", {"cookies": new})
            jar.forget()
        except AppError:
            pass


def session() -> requests.Session:
    s = requests.Session()
    s.mount(MUSIC + "/", _Living(pool_connections=2, pool_maxsize=24))
    s.request = partial(s.request, timeout=30)  # type: ignore[method-assign]
    return s
