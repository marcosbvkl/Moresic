"""The Python part of Moresic: YouTube Music, the library, search and the AI DJ, behind a small local web server.

The desktop app (shell/) starts this and is the only one that may talk to it. For work on the interface,
`python app.py` also runs it alone, in the browser, without the sound room and the lasting login.

  moresic/actions.py   everything the app can do, shared by the interface and the DJ
  moresic/youtube.py   YouTube Music, the playlist cache and playlist changes
  moresic/agent.py     the DJ
  moresic/search.py    finding songs, in the library and everywhere
  moresic/cache.py     pages kept on disk so they open at once
  moresic/bridge.py    the way to the desktop app and its living YouTube Music login
  moresic/signin.py    signing in
  static/              the page
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import socket
import sys
import threading
import time
import urllib.request
import webbrowser
from collections import OrderedDict
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

try:
    import uvicorn
    from fastapi import FastAPI, HTTPException, Request
    from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
    from fastapi.staticfiles import StaticFiles
    from pydantic import BaseModel, Field

    from moresic import VERSION, ai, bridge, collection, music_history, search, signin
    from moresic.actions import AUDIO, FORMATS, Context, export, run, upload_path
    from moresic.agent import Agent, Session, answer, sessions
    from moresic.core import DATA_DIR, ROOT, AppError, Cancelled, secret, set_secret, settings
    from moresic.cache import KEEP, pages
    from moresic.youtube import library, remember
except ModuleNotFoundError as missing:
    sys.exit(f"Moresic is missing a part ({missing.name}). Run: pip install -r requirements.txt")

app = FastAPI(title="Moresic", docs_url=None, redoc_url=None, openapi_url=None)


async def read_out(request: Request) -> None:
    """Windows drops an answer that is sent while the other side is still sending, and the reason with it."""
    try:
        async for _ in request.stream():
            pass
    except Exception:  # it went away, or was read already
        pass


@app.middleware("http")
async def local_only(request: Request, call_next):
    """Other websites must not be able to drive this app through the user's browser."""
    if bridge.KEY and bridge.KEY not in (request.headers.get("x-moresic-key"), request.cookies.get("moresic")):
        await read_out(request)
        return JSONResponse({"detail": "Only available inside Moresic."}, status_code=403)
    host = request.headers.get("host", "")
    origin = request.headers.get("origin")
    name = host.rsplit(":", 1)[0]
    if name not in ("127.0.0.1", "localhost") or (origin and urlparse(origin).netloc != host):
        await read_out(request)
        return JSONResponse({"detail": "Only available from this computer."}, status_code=403)
    if name == "127.0.0.1" and request.method == "GET" and request.url.path == "/":
        # YouTube refuses to play most music on pages served from a bare IP address, but accepts localhost.
        return RedirectResponse(f"http://localhost:{host.rsplit(':', 1)[1]}/" if ":" in host else "http://localhost/")
    started = time.perf_counter()
    response = await call_next(request)
    timer = getattr(request.state, "provider_timer", None)
    if timer:
        provider_ms = timer.milliseconds()
        server_ms = (time.perf_counter() - started) * 1000
        response.headers["Server-Timing"] = (f"server;dur={server_ms:.2f}, provider;dur={provider_ms:.2f}, "
                                             f'page;desc="{request.state.page_cache}"')
    response.headers.setdefault("Cache-Control", "no-cache")
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"  # YouTube's player needs to know who embeds it
    response.headers["X-Frame-Options"] = "DENY"
    return response


@app.exception_handler(AppError)
async def app_error(_: Request, e: AppError):
    return JSONResponse({"detail": str(e)}, status_code=400)


@app.exception_handler(Exception)
async def unexpected(_: Request, e: Exception):
    """The details also land in the Moresic window."""
    return JSONResponse({"detail": ai.friendly(e)}, status_code=500)


@app.get("/")
def index():
    return FileResponse(ROOT / "static" / "index.html")


class Assets(StaticFiles):
    """Reads a whole file before the answer begins. Windows can refuse a read for a moment, for example while something
    else checks the files of a fresh install. Halfway through an answer that cuts it short, and the page misses a part."""

    async def get_response(self, path: str, scope: Any) -> Response:
        found = await super().get_response(path, scope)
        if not isinstance(found, FileResponse) or scope["method"] != "GET":
            return found
        body = await asyncio.to_thread(self.read, Path(found.path))
        return Response(body, headers={k: v for k, v in found.headers.items() if k not in ("content-length", "accept-ranges")})

    @staticmethod
    def read(file: Path) -> bytes:
        for pause in (0.05, 0.2, 0.8):
            try:
                return file.read_bytes()
            except OSError:
                time.sleep(pause)
        return file.read_bytes()  # the reason lands in the log


app.mount("/static", Assets(directory=ROOT / "static"), name="static")


@app.get("/api/ping")
def ping():
    return {"app": "moresic", "version": VERSION}


@app.get("/api/status")
def status(check: bool = False):
    music = library.status(force=check)
    renewing = music["state"] == "expired" and signin.window.renew()
    return {
        "music": {**music, "renewing": renewing},
        "profile": collection.profile(library.account_key),
        "openai": bool(secret("OPENAI_API_KEY")),
        "firefox": bool(signin.find_firefox()),
        "google_client": bool(secret("YTMUSIC_CLIENT_ID") and secret("YTMUSIC_CLIENT_SECRET")),
        "settings": settings.all(),
        "desktop": bridge.ON,
        "version": VERSION,
    }


@app.get("/api/collection")
def get_collection():
    return collection.read(library.account_key)


@app.get("/api/collection/{key}")
def get_saved_queue(key: str):
    return collection.session(library.account_key, key)


@app.post("/api/collection")
def change_collection(body: collection.Change):
    return collection.change(library.account_key, body)


class HistoryPreview(BaseModel):
    model_config = {"extra": "forbid"}
    preview: str = Field(pattern="^[a-f0-9]{32}$")


@app.post("/api/listening/preview")
def preview_history(profile: str):
    return JSONResponse(music_history.preview_account(profile), headers={"Cache-Control": "no-store"})


@app.post("/api/listening/cancel")
def cancel_history(profile: str, body: HistoryPreview):
    music_history.cancel_preview(profile, body.preview)
    return {"ok": True}


@app.post("/api/listening/account")
def import_account_history(profile: str, body: HistoryPreview):
    return music_history.import_account(profile, body.preview)


@app.post("/api/listening/import")
async def import_history(request: Request, profile: str):
    """A local JSON file. Never send its raw contents to a provider or store it on disk."""
    limit = 128 * 1024 * 1024
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        await read_out(request)
        raise AppError("Choose watch-history.json from a Google Takeout archive.")
    data = bytearray()
    async for part in request.stream():
        if len(data) + len(part) > limit:
            await read_out(request)
            raise AppError("Choose a watch-history.json file of at most 128 MiB.")
        data.extend(part)
    return await asyncio.to_thread(music_history.import_file, profile, bytes(data))


@app.post("/api/listening/clear")
def clear_imported_history(profile: str, source: str = "takeout"):
    return music_history.clear_archive(profile, source)


# ---- actions ------------------------------------------------------------------

jobs: OrderedDict[str, dict] = OrderedDict()  # progress of long actions, for the page to show
_PROCESS = time.time_ns()


def _ranking_revision() -> list[int]:
    # Library versions restart at zero on launch. Old catalog pages can still
    # paint immediately while the local ranking is refreshed for this session.
    return [_PROCESS, library.version, collection.stamp(library.account_key), *search.play_stamp()]


class PageContext(Context):
    def __init__(self, job: str) -> None:
        self.job = job

    def step(self, label: str, **extra: Any) -> None:
        if self.job:
            jobs[self.job] = {"label": label, "done": extra.get("done"), "total": extra.get("total")}
            while len(jobs) > 50:
                jobs.popitem(last=False)


@app.post("/api/do/{name}")
def do(name: str, request: Request, args: dict[str, Any]):
    job = request.headers.get("x-job", "")[:40]
    keep = KEEP.get(name)
    ctx = PageContext(job)
    if name in ("search", "search_music", "search_library"):
        request.state.provider_timer = ctx.provider_timer = search.ProviderTimer()
        request.state.page_cache = "bypass"
    try:
        # A saved device filter is a live view over a profile. Never copy it
        # into the persisted catalogue pages (including typed search_music).
        if name in ("search","search_music") and isinstance(args.get("query"),str) and search.read(args["query"]).device:
            keep = None
        if not keep:
            return run(name, args, ctx)[0]
        account = library.account_key
        key = pages.key(account, name, args)
        revision = _ranking_revision() if name in ("search", "search_music") else None
        if revision:
            request.state.page_cache = "miss"
            # Pre-format search pages have neither structured credits nor release ranking.
            if name == "search" or args.get("type", "all") in ("all", "albums"):
                key += "|releases-v2"
        kept = None if request.headers.get("x-fresh") else pages.get(key)
        if (revision and kept and args.get("scope") in ("uploads", "library")
                and kept[0].get("_ranking_revision") != revision):
            kept = None  # Don't flash deleted private items from an older session.
        if kept and kept[1] < keep[1]:  # an older copy is shown at once; the page then asks again with X-Fresh
            if account != library.account_key:
                raise AppError("The account changed. Open this page again.")
            answer = dict(kept[0])
            stale = kept[1] > keep[0]
            if revision is not None:
                if answer.pop("_ranking_revision", None) != revision:
                    stale = True
                    local=answer.pop("mine", None) or ()
                    top=answer.get("top") or {}
                    if top.get("videoId") and any(t.get("videoId")==top["videoId"] for t in local):
                        answer["top"]=None
            remember(answer)
            if revision:
                request.state.page_cache = "stale" if stale else "hit"
            return JSONResponse(answer, headers={"X-Stale": "1"} if stale else None)
        out = run(name, args, ctx)[0]
        if account != library.account_key:
            raise AppError("The account changed. Open this page again.")
        # A search can still return useful matches when one of its providers failed.
        # Keep a good saved page intact and let a retry contact the missing provider.
        if not (revision and out.get("partial")):
            pages.put(key, name, {**out, "_ranking_revision": revision} if revision else out)
        return out
    except AppError:
        raise
    except Exception as e:
        raise AppError(ai.friendly(e)) from e
    finally:
        jobs.pop(job, None)


@app.get("/api/job/{job}")
def job_progress(job: str):
    return jobs.get(job) or {}


@app.get("/api/export/{playlist_id}")
def export_file(playlist_id: str, format: str = "csv"):
    if format not in FORMATS:
        raise AppError("Unknown file format.")
    name, media, body = export(playlist_id, format)
    return Response(body, media_type=f"{media}; charset=utf-8", headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})


@app.post("/api/upload")
async def upload(request: Request, name: str):
    """The file is the request body. It is kept only while it is being passed on."""
    clean = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)[-150:].strip(". ")
    if not clean.lower().endswith(AUDIO):
        await read_out(request)
        raise AppError(f"YouTube Music takes {', '.join(a[1:] for a in AUDIO)} files.")
    folder = DATA_DIR / "uploading" / f"{time.time_ns()}"
    folder.mkdir(parents=True)
    path, size = folder / clean, 0
    try:
        with path.open("wb") as f:
            async for part in request.stream():
                size += len(part)
                if size >= 300 * 1024 * 1024:
                    await read_out(request)
                    raise AppError("YouTube Music only takes files under 300 MB.")
                f.write(part)
        await asyncio.to_thread(upload_path, path)
    finally:
        path.unlink(missing_ok=True)
        folder.rmdir()
    return {"uploaded": clean}


# ---- setup --------------------------------------------------------------------


class KeyIn(BaseModel):
    key: str = Field(max_length=400)


@app.post("/api/key")
def save_key(body: KeyIn):
    key = body.key.strip()
    if key:
        try:
            ai.test_key(key)
        except Exception as e:
            raise AppError(ai.friendly(e)) from e
    set_secret("OPENAI_API_KEY", key)
    if key and settings["model"] not in ai.models(refresh=True) and ai.models():
        settings.set("model", ai.models()[0])  # this key cannot use the current choice
    return {"ok": True, "model": settings["model"]}


@app.get("/api/models")
def list_models():
    try:
        return {"models": ai.models(), "current": settings["model"]}
    except Exception as e:
        raise AppError(ai.friendly(e)) from e


class SettingIn(BaseModel):
    name: str
    value: Any


@app.post("/api/settings")
def set_setting(body: SettingIn):
    settings.set(body.name, body.value)
    return settings.all()


@app.post("/api/auth/changed")
def auth_changed():
    """The desktop app says that its login changed."""
    bridge.jar.forget()
    library.reset_connection()
    return library.status(force=True)


class BringIn(BaseModel):
    folder: str = Field(max_length=1000)


@app.post("/api/auth/bring")
def auth_bring(body: BringIn):
    """The desktop app moves in from the folder of an older Moresic, and asks for its login."""
    if not bridge.ON:
        raise AppError("Only the desktop app can do that.")
    return {"state": signin.bring(Path(body.folder))["state"]}


class PasteIn(BaseModel):
    text: str = Field(min_length=10, max_length=300_000)


@app.post("/api/auth/paste")
def auth_paste(body: PasteIn):
    return {"account": signin.accept(*signin.read_paste(body.text))}


@app.post("/api/auth/window")
def auth_window(firefox: bool = False):
    return (signin.firefox if firefox else signin.window).start()


@app.get("/api/auth/window")
def auth_window_status(firefox: bool = False):
    return (signin.firefox if firefox else signin.window).status()


@app.post("/api/auth/window/cancel")
def auth_window_cancel(firefox: bool = False):
    (signin.firefox if firefox else signin.window).cancel()
    return {"ok": True}


class OAuthIn(BaseModel):
    client_id: str = Field(default="", max_length=300)
    client_secret: str = Field(default="", max_length=300)


@app.post("/api/auth/google")
def auth_google(body: OAuthIn):
    return signin.oauth_start(body.client_id, body.client_secret)


@app.post("/api/auth/google/poll")
def auth_google_poll():
    return signin.oauth_poll()


@app.post("/api/auth/signout")
def auth_signout():
    signin.sign_out()
    pages.spoil()
    return {"ok": True}


# ---- the DJ ---------------------------------------------------------------------


class AnswerIn(BaseModel):
    id: str
    value: Any = None


@app.post("/api/answer")
def page_answer(body: AnswerIn):
    """The page answers a confirmation card or a player command."""
    if not answer(body.id, body.value):
        raise HTTPException(410, "This request is no longer waiting for an answer.")
    return {"ok": True}


class ChatIn(BaseModel):
    session_id: str = Field(min_length=8, max_length=64)
    message: str = Field(min_length=1, max_length=20_000)
    screen: dict[str, Any] = {}


@app.post("/api/chat")
async def chat(body: ChatIn):
    """Server-sent events: thinking, token, tool_start, tool_progress, tool_end, confirm, client, library_changed, settings_changed, error, done."""
    session = sessions.setdefault(body.session_id, Session())
    sessions.move_to_end(body.session_id)
    while len(sessions) > 50:
        sessions.popitem(last=False)
    if not session.busy.acquire(blocking=False):
        raise HTTPException(409, "The DJ is still finishing the last request.")

    loop, queue, cancel = asyncio.get_running_loop(), asyncio.Queue(), threading.Event()

    def emit(event: dict) -> None:
        try:
            loop.call_soon_threadsafe(queue.put_nowait, event)
        except RuntimeError:  # the server is shutting down
            cancel.set()

    def work() -> None:
        try:
            screen = body.screen if len(json.dumps(body.screen)) < 4000 else {}
            Agent(session, emit, cancel).run(body.message, screen)
        except Cancelled:
            pass
        except Exception as e:
            emit({"type": "error", "message": ai.friendly(e)})
        finally:
            session.busy.release()
            emit({"type": "done"})

    threading.Thread(target=work, daemon=True).start()

    async def events():
        try:
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), 10)
                except asyncio.TimeoutError:
                    yield ": still here\n\n"
                    continue
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                if event["type"] == "done":
                    return
        finally:
            cancel.set()  # also runs when the browser disconnects

    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-store"})


# ---- starting and stopping ----------------------------------------------------------

server: uvicorn.Server | None = None


@app.post("/api/quit")
def stop_server():
    if server:
        threading.Timer(0.4, lambda: setattr(server, "should_exit", True)).start()
    return {"ok": True}


def running_version(port: int) -> str | int | None:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=1.5) as r:
            data = json.load(r)
            return data["version"] if data.get("app") == "moresic" else None
    except Exception:
        return None


def listen(port: int) -> list[socket.socket] | None:
    """Both local addresses, because browsers try the IPv6 one first for "localhost"."""
    opened: list[socket.socket] = []
    for family, address in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        try:
            s = socket.socket(family, socket.SOCK_STREAM)
            if sys.platform == "win32":
                s.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            else:
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind((address, port))
            opened.append(s)
        except OSError:
            if family == socket.AF_INET:
                return None
    return opened


def read_ahead() -> None:
    """Quietly fetch every playlist once, so search covers the whole library and each one opens at once."""
    time.sleep(6)
    while True:
        try:
            if library.status()["state"] == "ok":
                for p in library.known_playlists():
                    if not library.is_cached(p["id"]):
                        library.tracks(p["id"])
                        time.sleep(1.2)
                if not library.is_cached("LM"):
                    library.tracks("LM")
        except Exception:  # offline, or a playlist that does not open: the next round tries again
            time.sleep(30)
        time.sleep(60)


def desktop_port() -> tuple[int, list[socket.socket]]:
    """The same port as before after a restart, else always the same first choice, because the page's own storage belongs to it."""
    before = int(os.getenv("MORESIC_PORT") or 0)
    for _ in range(20 if before else 0):
        if sockets := listen(before):
            return before, sockets
        time.sleep(0.1)
    for port in range(47820, 47860):
        if sockets := listen(port):
            return port, sockets
    sys.exit("No free port was found.")


def serve() -> None:
    """Run for the desktop app: say the port on stdout, and stop when the app is gone."""
    global server
    port, sockets = desktop_port()
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning", timeout_keep_alive=600))

    def leave() -> None:
        server.should_exit = True  # type: ignore[union-attr]
        time.sleep(1.2)
        os._exit(0)

    def watch() -> None:
        bridge.listen(sys.stdin.buffer)
        leave()

    def watch_app(pid: int) -> None:
        """When the app is ended by force, Windows can keep the pipe open for a long time, so its process is watched too."""
        import ctypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.restype = ctypes.c_void_p
        handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if handle and kernel.WaitForSingleObject(ctypes.c_void_p(handle), 0xFFFFFFFF) == 0:
            leave()

    def announce() -> None:
        while not server.started:  # type: ignore[union-attr]
            time.sleep(0.01)
        print(f"READY {port}", flush=True)

    threading.Thread(target=watch, daemon=True).start()
    parent = os.getenv("MORESIC_PARENT", "")
    if sys.platform == "win32" and parent.isdigit():
        threading.Thread(target=watch_app, args=(int(parent),), daemon=True).start()
    threading.Thread(target=announce, daemon=True).start()
    threading.Thread(target=read_ahead, daemon=True).start()
    server.run(sockets=sockets)


def main() -> None:
    global server
    if bridge.ON:
        return serve()
    first = int(os.getenv("PORT", "8000"))
    show = not os.getenv("MORESIC_NO_BROWSER")
    for port in range(first, first + 20):
        sockets = listen(port)
        if sockets:
            break
        if running_version(port) == VERSION:
            print(f"Moresic is already running at http://localhost:{port}")
            if show:
                webbrowser.open(f"http://localhost:{port}")
            return
    else:
        sys.exit("No free port was found. Close other copies of Moresic and try again.")
    print(f"Moresic is running at http://localhost:{port}\nKeep this window open while you use it. Close it to stop.", flush=True)
    if show:
        threading.Timer(1.0, webbrowser.open, [f"http://localhost:{port}"]).start()
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    server.run(sockets=sockets)


if __name__ == "__main__":
    main()
