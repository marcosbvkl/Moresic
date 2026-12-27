"""Signing in to YouTube Music without touching a file or a terminal.

1. A Firefox window. Moresic opens Firefox with a separate, empty profile that only Moresic uses, the user signs in on
   Google's own page, and the YouTube cookies of that profile become the login. The everyday Firefox profile is never
   opened. Keeping the profile also lets an expired session be renewed without asking.
2. Pasting a request copied from the browser's developer tools, in any of the formats browsers offer.
3. Google's device code flow, for people with their own OAuth client.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import quote

from ytmusicapi import OAuthCredentials, YTMusic
from ytmusicapi.auth.oauth import RefreshingToken
from ytmusicapi.helpers import initialize_headers

from . import bridge
from .core import BROWSER_FILE, DATA_DIR, OAUTH_FILE, AppError, save_json, secret, set_secret, settings
from .youtube import library

PROFILE = DATA_DIR / "firefox-signin"
HOME_PAGE = "https://music.youtube.com/"
SIGN_IN_PAGE = "https://accounts.google.com/ServiceLogin?service=youtube&continue=" + quote(
    "https://www.youtube.com/signin?action_handle_signin=true&app=desktop&next=" + quote(HOME_PAGE, safe=""), safe=""
)
NEEDED = "__Secure-3PAPISID"
PREFS = {
    "browser.shell.checkDefaultBrowser": False,
    "browser.aboutwelcome.enabled": False,
    "browser.preonboarding.enabled": False,
    "termsofuse.bypassNotification": True,
    "datareporting.policy.dataSubmissionPolicyBypassNotification": True,
    "datareporting.policy.dataSubmissionEnabled": False,
    "browser.startup.homepage_override.mstone": "ignore",
    "browser.sessionstore.resume_from_crash": False,
    "storage.sqlite.exclusiveLock.enabled": False,  # lets us read the cookie file while the window is open
}


# ---- turning cookies into a login -------------------------------------------


def accept(cookie: str, authuser: str = "0", jar: list[dict] | None = None) -> dict:
    """Save a cookie as the login, but only once YouTube Music has confirmed whose account it is. `jar` is the whole login
    with Google, if it is known. With it the desktop app can renew the login by itself."""
    if f"{NEEDED}=" not in cookie:
        raise AppError("That does not contain a signed-in YouTube Music session. Make sure you are signed in, then copy it again.")
    headers = {
        **initialize_headers(), "cookie": cookie, "x-goog-authuser": authuser, "x-origin": "https://music.youtube.com",
        "authorization": "SAPISIDHASH 0_0",  # ytmusicapi recomputes this for every request
    }
    try:
        account = YTMusic(json.dumps(headers)).get_account_info()
    except KeyError as e:
        raise AppError("YouTube Music did not recognise that session. Sign in again and retry.") from e
    if bridge.ON:  # the desktop app takes the login over and keeps it fresh from here on
        if not bridge.ask("import", {"cookie": cookie, "authuser": authuser, "cookies": jar}).get("ok"):
            raise AppError("That sign-in could not be taken over. Use the sign-in window instead.")
    else:
        save_json(BROWSER_FILE, headers)
    settings.set("login", "browser")
    settings.set("welcomed", True)
    library.reset_connection()
    return account


def read_paste(text: str) -> tuple[str, str]:
    """Find the cookie and account number in anything a browser's "Copy" menu produces."""
    text = text.replace("\r\n", "\n").strip()
    jar = re.findall(r'System\.Net\.Cookie\("([^"]+)",\s*"([^"]*)"', text)  # Copy as PowerShell
    if '^"' in text:  # Copy as cURL (cmd)
        text = re.sub(r"\^(.)", r"\1", text, flags=re.S)
    cookie = "; ".join(f"{k}={v}" for k, v in jar)
    for pattern in (
        r"""(?:\s-b|--cookie)\s+\$?(?P<q>['"])(?P<c>.+?)(?P=q)""",  # newer cURL
        r"""-H\s+\$?(?P<q>['"])cookie:\s*(?P<c>.+?)(?P=q)""",  # older cURL
        r"""["']cookie["']\s*:\s*(?P<q>["'])(?P<c>.+?)(?P=q)""",  # Copy as fetch (Node.js), or browser.json itself
        r"""^\s*cookie\s*:?[ \t]*(?:\n\s*)?(?P<c>[^\n]*=[^\n]*)$""",  # request headers
        r"""^(?P<c>[\w-]+=[^\n]*;[^\n]*)$""",  # just the cookie
    ):
        found = None if cookie else re.search(pattern, text, re.I | re.M)
        if found:
            cookie = found["c"].strip()
    user = re.search(r"""x-goog-authuser["'\s:=]+(\d+)""", text, re.I)
    if not cookie:
        raise AppError("There is no cookie in that text. Copy a request to music.youtube.com while signed in, using Copy as cURL.")
    return cookie, user.group(1) if user else "0"


# ---- the Firefox window --------------------------------------------------------


def find_firefox() -> str | None:
    places = [shutil.which("firefox")]
    if sys.platform == "win32":
        import winreg

        for root in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            try:
                places.append(winreg.QueryValue(root, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\firefox.exe"))
            except OSError:
                pass
        places += [str(Path(os.getenv(v, "")) / "Mozilla Firefox" / "firefox.exe") for v in ("ProgramFiles", "ProgramFiles(x86)") if os.getenv(v)]
        places.append(str(Path(os.getenv("LOCALAPPDATA", "")) / "Mozilla Firefox" / "firefox.exe"))
    elif sys.platform == "darwin":
        places.append("/Applications/Firefox.app/Contents/MacOS/firefox")
    return next((p for p in places if p and Path(p).is_file()), None)


def read_cookies(profile: Path) -> str:
    """The YouTube cookies of our own Firefox profile, as one header."""
    path = profile / "cookies.sqlite"
    if not path.exists():
        return ""
    try:
        db = sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=2)
        try:
            rows = db.execute(
                "SELECT name, value FROM moz_cookies WHERE host IN ('.youtube.com', 'music.youtube.com', '.music.youtube.com') "
                "AND originAttributes = '' ORDER BY length(path) DESC, creationTime"
            ).fetchall()
        finally:
            db.close()
    except sqlite3.Error:  # still being written
        return ""
    return "; ".join(f"{name}={value}" for name, value in dict(rows).items())


def whole_login(profile: Path) -> list[dict]:
    """Every Google and YouTube cookie of a Firefox profile. Reads a copy, because Firefox may have the file open."""
    if not (profile / "cookies.sqlite").exists():
        return []
    with tempfile.TemporaryDirectory(prefix="moresic-", ignore_cleanup_errors=True) as folder:
        try:
            for name in ("cookies.sqlite", "cookies.sqlite-wal"):
                if (profile / name).exists():
                    shutil.copyfile(profile / name, Path(folder) / name)
            db = sqlite3.connect(Path(folder) / "cookies.sqlite")
            try:
                rows = db.execute("SELECT name, value, host, path, expiry, isSecure, isHttpOnly FROM moz_cookies WHERE originAttributes = ''").fetchall()
            finally:
                db.close()
        except (sqlite3.Error, OSError):
            return []
    out = []
    for name, value, host, path, expiry, secure, http_only in rows:
        if re.search(r"(^|\.)(google|youtube)\.com$", host):
            left = int((expiry / 1000 if expiry > 1e11 else expiry) - time.time())  # newer Firefox counts milliseconds
            if left > 0:
                out.append({"name": name, "value": value, "domain": host, "path": path, "secure": bool(secure), "http_only": bool(http_only), "max_age": left})
    return out


def bring(folder: Path) -> dict:
    """Take over the login of an older Moresic. It may be hours old, so it is renewed and checked after moving in."""
    jar = whole_login(folder / "data" / "firefox-signin")
    if not any(c["name"] == NEEDED for c in jar):
        return {"state": "none"}
    if not bridge.ask("import", {"cookies": jar, "authuser": "0"}).get("ok"):
        return {"state": "none"}
    settings.set("login", "browser")
    settings.set("welcomed", True)
    library.reset_connection()
    return library.status(force=True)


def _launch(page: str, headless: bool = False) -> subprocess.Popen:
    firefox = find_firefox()
    if not firefox:
        raise AppError("Firefox is not installed on this computer. Use the copy and paste way below instead.")
    PROFILE.mkdir(parents=True, exist_ok=True)
    (PROFILE / "user.js").write_text("".join(f"user_pref({json.dumps(k)}, {json.dumps(v)});\n" for k, v in PREFS.items()), "utf-8")
    command = [firefox, "-no-remote", "-wait-for-browser", "-profile", str(PROFILE)]
    return subprocess.Popen([*command, *(["-headless"] if headless else []), page], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _close(process: subprocess.Popen) -> None:
    """Close only the Firefox we started. Politely first, so it can write its cookies down."""
    if process.poll() is not None:
        return
    if sys.platform == "win32":
        for force in ([], ["/F"]):
            subprocess.run(["taskkill", "/PID", str(process.pid), "/T", *force], capture_output=True, check=False)
            try:
                process.wait(6)
                return
            except subprocess.TimeoutExpired:
                continue
    else:
        process.terminate()
        try:
            process.wait(6)
        except subprocess.TimeoutExpired:
            process.kill()


class Window:
    """One sign-in at a time, followed by the page through `status`."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self.state, self.message, self.account = "idle", "", None
        self._renewed_at = 0.0

    def status(self) -> dict:
        return {"state": self.state, "message": self.message, "account": self.account}

    def _set(self, state: str, message: str = "") -> None:
        self.state, self.message = state, message

    def start(self) -> dict:
        with self._lock:
            if self.state in ("waiting", "renewing"):
                return self.status()
            shutil.rmtree(PROFILE, ignore_errors=True)  # always a clean window, so another account can be chosen
            process = _launch(SIGN_IN_PAGE)
            self._stop.clear()
            self.account = None
            self._set("waiting", "Sign in to Google in the Firefox window that just opened.")
            threading.Thread(target=self._watch, args=(process,), daemon=True).start()
            return self.status()

    def cancel(self) -> None:
        self._stop.set()

    def _try_cookies(self, last: str) -> str:
        cookie = read_cookies(PROFILE)
        if cookie != last and f"{NEEDED}=" in cookie and "LOGIN_INFO=" in cookie:
            self.account = accept(cookie, jar=whole_login(PROFILE))
        return cookie

    def _watch(self, process: subprocess.Popen) -> None:
        deadline, last = time.time() + 900, ""
        try:
            while not self._stop.wait(1.5) and time.time() < deadline:
                closed = process.poll() is not None
                try:
                    last = self._try_cookies(last)
                except AppError as e:  # half way through signing in: look again when the cookies change
                    self.message = str(e)
                    last = read_cookies(PROFILE)
                if self.account:
                    return self._set("done", "Signed in.")
                if closed:
                    return self._set("closed", "The window was closed before signing in finished.")
            self._set("closed", "Sign-in was cancelled." if self._stop.is_set() else "Nobody signed in, so I stopped waiting.")
        except Exception as e:
            self._set("closed", f"Signing in failed: {str(e)[:200] or type(e).__name__}")
        finally:
            _close(process)

    def renew(self) -> bool:
        """Let our Firefox profile refresh an expired session in the background. Returns whether it started."""
        with self._lock:
            if self.state in ("waiting", "renewing") or time.time() - self._renewed_at < 1800:
                return self.state == "renewing"
            if not (PROFILE / "cookies.sqlite").exists() or settings["login"] != "browser" or not find_firefox():
                return False
            self._renewed_at = time.time()
            self.account = None
            self._set("renewing", "Renewing your sign-in.")
            threading.Thread(target=self._renew, daemon=True).start()
            return True

    def _renew(self) -> None:
        process = None
        try:
            before = read_cookies(PROFILE)
            process = _launch(HOME_PAGE, headless=True)
            for _ in range(20):
                time.sleep(1.5)
                try:
                    before = self._try_cookies(before)
                except AppError:
                    before = read_cookies(PROFILE)
                if self.account:
                    return self._set("done", "Your sign-in was renewed.")
            self._set("closed", "Your sign-in has expired. Sign in again.")
        except Exception:
            self._set("closed", "Your sign-in has expired. Sign in again.")
        finally:
            if process:
                _close(process)


class DesktopWindow:
    """The sign-in window of the desktop app. It belongs to the browser profile that keeps the login alive."""

    def __init__(self) -> None:
        self._asked = False

    def start(self) -> dict:
        bridge.ask("signin")
        self._asked = True
        return {"state": "waiting", "message": "Sign in to Google in the window that just opened.", "account": None}

    def status(self) -> dict:
        now = bridge.ask("state")
        if now["signing_in"]:
            return {"state": "waiting", "message": "Sign in to Google in the window that just opened.", "account": None}
        if self._asked and now["signed_in"]:
            library.reset_connection()
            status = library.status(force=True)
            if status["state"] == "ok":
                self._asked = False
                settings.set("login", "browser")
                settings.set("welcomed", True)
                return {"state": "done", "message": "Signed in.", "account": status["account"]}
            return {"state": "closed", "message": status["problem"] or "YouTube Music did not accept that sign-in. Try again.", "account": None}
        return {"state": "closed", "message": "The window was closed before signing in finished." if self._asked else "", "account": None}

    def cancel(self) -> None:
        bridge.ask("cancel")

    def renew(self) -> bool:
        return False  # it renews by itself


firefox = Window()
window = DesktopWindow() if bridge.ON else firefox


# ---- Google device code -----------------------------------------------------------

_pending: dict = {}


def oauth_start(client_id: str, client_secret: str) -> dict:
    client_id, client_secret = client_id.strip() or secret("YTMUSIC_CLIENT_ID"), client_secret.strip() or secret("YTMUSIC_CLIENT_SECRET")
    if not (client_id and client_secret):
        raise AppError("Fill in both the client ID and the client secret.")
    credentials = OAuthCredentials(client_id, client_secret)
    try:
        code = credentials.get_code()
    except Exception as e:
        raise AppError(f"Google did not accept that client. {str(e)[:200]}") from e
    if "device_code" not in code:
        raise AppError(f"Google did not accept that client: {code.get('error_description') or code.get('error') or 'unknown reason'}.")
    set_secret("YTMUSIC_CLIENT_ID", client_id)
    set_secret("YTMUSIC_CLIENT_SECRET", client_secret)
    _pending.update(credentials=credentials, device_code=code["device_code"])
    return {"url": code["verification_url"], "code": code["user_code"], "interval": code.get("interval", 5)}


def oauth_poll() -> dict:
    if not _pending:
        raise AppError("Start the Google sign-in first.")
    raw = _pending["credentials"].token_from_code(_pending["device_code"])
    if raw.get("error") in ("authorization_pending", "slow_down"):
        return {"state": "waiting"}
    if "access_token" not in raw:
        _pending.clear()
        raise AppError(f"Google said no: {raw.get('error_description') or raw.get('error') or 'unknown reason'}. Start again.")
    token = RefreshingToken(
        credentials=_pending["credentials"], access_token=raw["access_token"], refresh_token=raw["refresh_token"],
        scope=raw["scope"], token_type=raw["token_type"], expires_in=raw["expires_in"],
    )
    token.update(raw)
    token.local_cache = OAUTH_FILE
    _pending.clear()
    settings.set("login", "oauth")
    settings.set("welcomed", True)
    library.reset_connection()
    status = library.status(force=True)
    if status["state"] != "ok":
        raise AppError(f"Google signed you in, but YouTube Music does not accept it. Use the Firefox window instead. {status['problem']}")
    return {"state": "done", "account": status["account"]}


def sign_out() -> None:
    firefox.cancel()
    if bridge.ON:
        bridge.ask("signout")
    (DATA_DIR / "account.json").unlink(missing_ok=True)
    for path in (BROWSER_FILE, OAUTH_FILE):
        path.unlink(missing_ok=True)
    shutil.rmtree(PROFILE, ignore_errors=True)
    settings.set("login", "")
    library.reset_connection()
    library.forget_everything()
