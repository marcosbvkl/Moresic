"""python -m unittest discover tests

Runs offline against a pretend account and a pretend OpenAI (tests/python/fake.py).
"""

import json
import random
import re
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import FakeAI, FakeYouTube, connect, song  # noqa: E402  (first: it redirects the app to a scratch folder)

import app  # noqa: E402
from moresic import actions, agent, ai, bridge, cache, signin  # noqa: E402
from moresic import search as finder  # noqa: E402
from moresic.actions import ACTIONS, Context, run  # noqa: E402
from moresic.core import DATA_DIR, ENV_FILE, HOME, ROOT, AppError, Cancelled, Settings, secret, set_secret, settings  # noqa: E402
from moresic.youtube import entry, library, plan_moves, seen, track  # noqa: E402

JS = {p.stem: p.read_text("utf-8") for p in (ROOT / "static" / "js").rglob("*.js")}


def do(name, **args):
    return run(name, args, Context())[0]


class Safety(unittest.TestCase):
    def test_never_uses_the_real_folder(self):
        self.assertNotEqual(HOME, ROOT)


class Account(unittest.TestCase):
    def setUp(self):
        self.yt = FakeYouTube()
        self.a = self.yt.make("Mine", [song(i) for i in range(1, 251)])
        self.b = self.yt.make("Other", [song(i) for i in range(240, 260)])
        self.theirs = self.yt.make("Theirs", [song(i) for i in range(5)], owned=False)
        connect(self.yt)
        actions.AUTO_FILE.unlink(missing_ok=True)

    def cache_is_true(self, key):
        self.assertEqual([t["setVideoId"] for t in library.tracks(key)["tracks"]], [t["setVideoId"] for t in self.yt.lists[key]["tracks"]])


class Playlists(Account):
    def test_add_skips_what_is_there_and_works_in_parts(self):
        out = do("add_to_playlist", playlist_id=self.a, video_ids=[f"video{i:06d}" for i in range(200, 460)])
        self.assertEqual((out["added"], out["already_in_playlist"]), (209, 51))
        self.assertEqual([c[2] for c in self.yt.calls], [100, 100, 9])
        self.cache_is_true(self.a)

    def test_add_reports_a_partial_failure(self):
        do("open_playlist", playlist_id=self.a)
        self.yt.refuse_after = 1
        out = do("add_to_playlist", playlist_id=self.a, video_ids=[f"video{i:06d}" for i in range(300, 500)])
        self.assertEqual(out["added"], 100)
        self.assertIn("100 tracks not added", out["error"])
        self.cache_is_true(self.a)

    def test_remove_then_undo_puts_songs_back_in_place(self):
        before = self.yt.ids(self.a)
        gone = [t["setVideoId"] for t in self.yt.lists[self.a]["tracks"][10:15]]
        out = do("remove_from_playlist", playlist_id=self.a, set_video_ids=gone)
        self.assertEqual(out["removed"], 5)
        self.cache_is_true(self.a)
        do("restore_snapshot", snapshot_id=out["snapshot_id"])
        self.assertEqual(self.yt.ids(self.a), before)
        self.assertEqual(do("restore_snapshot", snapshot_id=out["snapshot_id"])["added"], 0)  # twice changes nothing

    def test_undo_of_removed_repeats(self):
        key = self.yt.make("Twice", [song(1), song(2), song(1), song(3), song(1)])
        extras = do("find_duplicates", playlist_id=key)["tracks"]
        self.assertEqual(len(extras), 2)
        out = do("remove_from_playlist", playlist_id=key, set_video_ids=[t["setVideoId"] for t in extras])
        self.assertEqual(self.yt.ids(key), ["video000001", "video000002", "video000003"])
        self.assertEqual(do("restore_snapshot", snapshot_id=out["snapshot_id"])["added"], 2)
        self.assertEqual(self.yt.ids(key), [f"video{n:06d}" for n in (1, 2, 1, 3, 1)])
        self.assertEqual(len({t["setVideoId"] for t in self.yt.lists[key]["tracks"]}), 5)

    def test_delete_and_bring_back(self):
        songs = self.yt.ids(self.b)
        out = do("delete_playlist", playlist_id=self.b)
        self.assertNotIn(self.b, self.yt.lists)
        self.assertNotIn(self.b, [p["id"] for p in do("list_playlists")["playlists"]])
        back = do("restore_snapshot", snapshot_id=out["snapshot_id"])
        self.assertEqual(self.yt.ids(back["playlist_id"]), songs)

    def test_sort_and_undo(self):
        before = self.yt.ids(self.a)
        do("sort_playlist", playlist_id=self.a, by="shuffle")
        self.assertNotEqual(self.yt.ids(self.a), before)
        self.cache_is_true(self.a)
        snap = next(s for s in do("list_snapshots")["snapshots"] if s["reason"] == "reordered")
        do("restore_snapshot", snapshot_id=snap["id"])
        self.assertEqual(self.yt.ids(self.a), before)

    def test_every_sort_order_keeps_every_song(self):
        for by in actions.ORDERS:
            do("sort_playlist", playlist_id=self.b, by=by)
            self.assertEqual(sorted(self.yt.ids(self.b)), [f"video{i:06d}" for i in range(240, 260)])
            self.cache_is_true(self.b)

    def test_move_one_song(self):
        item = self.yt.lists[self.b]["tracks"][8]
        do("move_song", playlist_id=self.b, set_video_id=item["setVideoId"], position=2)
        self.assertEqual(self.yt.ids(self.b)[1], item["videoId"])
        self.assertEqual(len(self.yt.calls), 1)

    def test_move_between_playlists_keeps_the_source_when_adding_fails(self):
        do("open_playlist", playlist_id=self.a), do("open_playlist", playlist_id=self.b)
        picked = [t["setVideoId"] for t in self.yt.lists[self.a]["tracks"][:3]]
        self.yt.refuse_after = 0
        with self.assertRaises(AppError):
            do("move_to_playlist", from_playlist=self.a, to_playlist=self.b, set_video_ids=picked)
        self.assertEqual(len(self.yt.ids(self.a)), 250)
        self.yt.refuse_after = None
        self.assertEqual(do("move_to_playlist", from_playlist=self.a, to_playlist=self.b, set_video_ids=picked)["moved"], 3)
        self.assertEqual((len(self.yt.ids(self.a)), len(self.yt.ids(self.b))), (247, 23))

    def test_merge_and_compare(self):
        out = do("merge_playlists", playlist_ids=[self.a, self.b], title="Both")
        self.assertEqual(out["added"], 259)
        both = do("compare_playlists", first=self.a, second=self.b)
        self.assertEqual([len(both[k]["tracks"]) for k in ("only_in_first", "only_in_second", "in_both")], [239, 9, 11])

    def test_repair_keeps_the_position(self):
        dead = {**song(50), "isAvailable": False}
        key = self.yt.make("Holes", [song(1), dead, song(2)])
        self.yt.search = lambda *a, **k: [{**song(777), "title": "Song 50", "artists": dead["artists"], "resultType": "song"}]
        self.assertEqual(do("repair_playlist", playlist_id=key)["greyed_out"], 1)
        self.assertEqual(do("repair_playlist", playlist_id=key, apply=True)["swapped"], 1)
        self.assertEqual(self.yt.ids(key), ["video000001", "video000777", "video000002"])

    def test_not_mine(self):
        with self.assertRaisesRegex(AppError, "own"):
            do("remove_from_playlist", playlist_id=self.theirs, set_video_ids=["video000001"])
        with self.assertRaisesRegex(AppError, "own"):
            do("sort_playlist", playlist_id=self.theirs, by="title")

    def test_liked_music(self):
        self.yt.liked = [song(i) for i in range(4)]
        do("remove_from_playlist", playlist_id="LM", set_video_ids=["video000002"])
        self.assertEqual([s["videoId"] for s in self.yt.liked], ["video000000", "video000001", "video000003"])
        do("add_to_playlist", playlist_id="LM", video_ids=["video000009"])
        self.assertEqual(self.yt.liked[0]["videoId"], "video000009")

    def test_backup_can_be_read_again(self):
        out = do("back_up_library")
        saved = json.loads(Path(out["file"]).read_text("utf-8"))
        self.assertEqual([len(p["tracks"]) for p in saved["playlists"]], [250, 20, 5])

    def test_every_file_format(self):
        for form in actions.FORMATS:
            name, _, body = actions.export(self.b, form)
            self.assertIn("Song 245", body)
            self.assertTrue(name.startswith("Other."))

    def test_history(self):
        self.yt.history = [song(1), song(2)]
        do("remove_from_history", video_ids=["video000001"])
        self.assertEqual([s["videoId"] for s in self.yt.history], ["video000002"])

    def test_expired_login_is_not_an_empty_library(self):
        do("list_playlists")
        self.yt.signed_in = False
        with self.assertRaisesRegex(AppError, "expired"):
            do("list_playlists", refresh=True)
        self.assertEqual(len(library.saved_playlists()), 3)  # the saved copy survives
        self.assertEqual(library.status(force=True)["state"], "expired")

    def test_songs_from_a_kept_queue_are_counted_and_replaced(self):
        about = {"video_id": "gone", "title": "Song 9", "artists": "Artist 2", "album": "", "thumb": "http://x/y.jpg"}
        self.assertTrue(do("log_play", seconds=120, **about)["logged"])
        top = do("get_listening_stats", days=0)
        self.assertEqual((top["minutes"], top["tracks"][0]["title"], top["top_artists"][0]["name"]), (2, "Song 9", "Artist 2"))
        self.yt.search = lambda *a, **k: [{**song(9), "resultType": "song"}]
        self.assertEqual(do("find_playable", tried=["gone"], **about)["track"]["videoId"], "video000009")

    def test_copies_from_the_first_version_are_shown_then_replaced(self):
        do("open_playlist", playlist_id=self.b)
        old = {k: v for k, v in library._tracks[self.b].items() if k not in ("owned", "proven")}
        library._tracks[self.b], library._playlists = old, {"fetched_at": 1.0, "items": [{"id": self.b, "title": "Other", "count": 20, "thumb": None}]}
        library.account, self.yt.signed_in = None, False
        self.assertEqual(library.status(force=True)["state"], "expired")
        self.assertEqual(len(do("list_playlists")["playlists"]), 1)  # the saved copy, while the login is dead
        self.assertEqual(len(do("open_playlist", playlist_id=self.b)["tracks"]), 20)
        self.yt.signed_in = True
        library.status(force=True)
        self.assertEqual(len(do("list_playlists")["playlists"]), 3)
        self.assertTrue(do("open_playlist", playlist_id=self.b)["owned"])

    def test_find_everywhere(self):
        self.assertEqual({p["title"] for p in do("find_in_my_playlists", query="song 245")["playlists"]}, {"Mine", "Other"})


class Moves(unittest.TestCase):
    def test_fewest_moves(self):
        rng = random.Random(1)
        for _ in range(300):
            now = [str(i) for i in range(rng.randint(0, 25))]
            want = rng.sample(now, len(now))
            for item, before in plan_moves(now, want):
                now.remove(item)
                now.insert(now.index(before) if before else len(now), item)
            self.assertEqual(now, want)
        self.assertEqual(plan_moves(list("abcdef"), list("bcdefa")), [("a", None)])


class DJ(Account):
    def setUp(self):
        super().setUp()
        for name in ("confirm", "web_search"):
            settings.set(name, True)
        settings.set("memory", [])
        self.session = agent.Session()

    def talk(self, *replies, page=lambda e: None, text="hi", stop_on=None):
        """One message to the DJ. `page` plays the browser: what it returns is the answer to a card or player call."""
        fake, events, cancel = FakeAI(*replies), [], threading.Event()

        def emit(e):
            events.append(e)
            if e["type"] == stop_on:
                cancel.set()
            if e["type"] in ("confirm", "client"):
                reply = page(e)
                threading.Timer(0.01, lambda: agent.answer(e["id"], reply)).start()

        client, ai.client = ai.client, lambda: fake
        try:
            agent.Agent(self.session, emit, cancel).run(text, {"page": {"name": "home"}})
        finally:
            ai.client = client
        self.fake = fake
        return events

    def result(self, n=-1):
        outputs = [i for i in self.session.items if i.get("type") == "function_call_output"]
        return json.loads(outputs[n]["output"])

    def test_answers(self):
        events = self.talk("Hello there")
        self.assertEqual([e["type"] for e in events], ["thinking", "token", "token"])

    def test_removal_waits_for_yes(self):
        ask = [("get_playlist_tracks", {"playlist_id": "Other"})]
        rid = lambda request: [("remove_from_playlist", {"playlist_id": "Other", "selection_id": json.loads(request["input"][-1]["output"])["selection_id_all_tracks"]})]
        cards = []
        self.talk(ask, rid, "Kept them.", page=lambda e: cards.append(e) or False)
        self.assertEqual(len(cards[0]["items"]), 20)
        self.assertEqual((self.result()["removed"], len(self.yt.ids(self.b))), (0, 20))
        self.talk(ask, rid, "Gone.", page=lambda e: True)
        self.assertEqual((self.result()["removed"], self.yt.ids(self.b)), (20, []))

    def test_only_true_counts_as_yes(self):
        self.talk([("delete_playlist", {"playlist_id": "Other"})], "ok", page=lambda e: "yes")
        self.assertIn(self.b, self.yt.lists)

    def test_everything_destructive_asks(self):
        self.yt.history = [song(1)]
        self.yt.liked = [song(i) for i in range(60)]
        for t in (*self.yt.lists[self.a]["tracks"], *self.yt.liked):
            track(t)
        seen["video000003"]["entityId"] = "upload"
        for name, args in {
            "delete_playlist": {"playlist_id": self.a}, "remove_from_playlist": {"playlist_id": self.a, "set_video_ids": [self.yt.lists[self.a]["tracks"][0]["setVideoId"]]},
            "move_to_playlist": {"from_playlist": self.a, "to_playlist": self.b, "set_video_ids": [self.yt.lists[self.a]["tracks"][0]["setVideoId"]]},
            "remove_from_history": {"video_ids": ["video000001"]}, "delete_uploads": {"video_ids": ["video000003"]},
            "edit_playlist": {"playlist_id": self.a, "privacy": "PUBLIC"}, "rate_songs": {"rating": "none", "video_ids": [f"video{i:06d}" for i in range(60)]},
        }.items():
            with self.subTest(name):
                self.yt.calls.clear()
                events = self.talk([(name, args)], "ok", page=lambda e: False)
                self.assertIn("confirm", [e["type"] for e in events], self.result())
                self.assertEqual(self.yt.calls, [])
        seen["video000003"].pop("entityId")

    def test_dj_cannot_switch_off_its_own_brakes(self):
        self.talk([("change_setting", {"name": "confirm", "value": "false"})], "ok")
        self.assertIn("Only the user", self.result()["error"])
        self.assertTrue(settings["confirm"])

    def test_made_up_ids_are_refused(self):
        self.talk([("add_to_playlist", {"playlist_id": self.b, "video_ids": ["aaaaaaaaaaa"]})], "ok")
        self.assertIn("never returned", self.result()["error"])

    def test_bad_arguments_come_back_as_errors(self):
        self.talk([("search_music", "{not json"), ("search_music", {"query": 5}), ("nonsense", {}), ("search_music", {})], "ok")
        self.assertTrue(all("error" in self.result(n) for n in range(4)))

    def test_filter_into_a_new_playlist(self):
        events = self.talk([("filter_songs", {"playlist_id": "Mine", "criteria": "artist 3", "new_playlist_title": "Threes"})], "Done")
        new = self.result()["new_playlist"]
        self.assertEqual(new["added"], sum(1 for i in range(1, 251) if i % 7 == 3))
        self.assertEqual(self.yt.lists[new["id"]]["privacy"], "PRIVATE")
        checked = sum(e["batch"]["last"] - e["batch"]["first"] + 1 for e in events if e.get("batch"))
        self.assertEqual(checked, 250)
        self.assertTrue(any(e["type"] == "library_changed" and e["created"] for e in events))

    def test_selections_flow_between_tools(self):
        pick = lambda r: [("pick_songs", {"selection_id": json.loads(r["input"][-1]["output"])["selection_id_all_tracks"], "max_songs": 5, "max_per_artist": 1})]
        play = lambda r: [("play_music", {"selection_id": json.loads(r["input"][-1]["output"])["tracks_selection_id"]})]
        calls = []
        self.talk([("get_playlist_tracks", {"playlist_id": "Mine"})], pick, play, "Enjoy", page=lambda e: calls.append(e) or {"result": {"title": "x"}})
        self.assertEqual(calls[0]["name"], "play")
        self.assertEqual(len({t["artists"] for t in calls[0]["args"]["tracks"]}), 5)

    def test_long_lists_are_cut_for_the_model_only(self):
        self.talk([("search_playlist", {"playlist_id": "Mine", "query": "song"})], "ok")
        out = self.result()
        self.assertEqual(len(out["tracks"]), 100)
        self.assertEqual(len(self.session.selections[out["tracks_selection_id"]]["tracks"]), 250)

    def test_page_errors_reach_the_model(self):
        self.talk([("control_player", {"button": "next"})], "ok", page=lambda e: {"error": "Nothing is in the player."})
        self.assertEqual(self.result()["error"], "Nothing is in the player.")

    def test_stop_leaves_a_usable_conversation(self):
        with self.assertRaises(Cancelled):
            self.talk([("get_home", {}), ("list_playlists", {})], stop_on="tool_start")
        calls = {i["call_id"] for i in self.session.items if i.get("type") == "function_call"}
        self.assertEqual(calls, {i["call_id"] for i in self.session.items if i.get("type") == "function_call_output"})
        self.talk("Still here")

    def test_auto_playlist_only_judges_new_songs(self):
        self.talk([("create_auto_playlist", {"title": "Auto", "rule": "artist 3", "from_playlists": ["Other"]})], "ok")
        made = self.result()["playlist_id"]
        self.assertEqual(self.result()["added"], 3)
        self.yt.lists[self.b]["tracks"].append({**song(703), "setVideoId": "new"})  # 703 % 7 == 3
        self.talk([("refresh_auto_playlist", {"playlist_id": made})], "ok")
        self.assertEqual((self.result()["looked_at"], self.result()["added"]), (1, 1))

    def test_memory_is_in_the_notes(self):
        self.talk([("remember", {"fact": "No live versions"})], "Noted")
        self.talk("Hello")
        self.assertIn("No live versions", json.dumps(self.fake.requests[0]["input"]))

    def test_history_is_trimmed_in_whole_turns(self):
        for i in range(60):
            self.session.items += [{"role": "developer", "content": "x"}, {"role": "user", "content": "y" * 20_000}, {"type": "message", "role": "assistant", "content": []}]
        self.session.trim()
        self.assertLess(len(json.dumps(self.session.items)), agent.HISTORY_CHARS * 1.6)
        self.assertEqual(self.session.items[0]["role"], "developer")


class SignIn(unittest.TestCase):
    COOKIE = "VISITOR=a; __Secure-3PAPISID=abc/def; LOGIN_INFO=x:y=="

    def test_every_copy_format(self):
        c = self.COOKIE
        for name, text in {
            "curl bash": f"curl 'https://music.youtube.com/youtubei/v1/browse' \\\n  -H 'accept: */*' \\\n  -b '{c}' \\\n  -H 'x-goog-authuser: 1'",
            "older curl": f"curl 'https://x' -H 'Cookie: {c}' -H 'X-Goog-AuthUser: 1'",
            "curl cmd": f'curl ^"https://x^" ^\r\n  -b ^"{c}^" ^\r\n  -H ^"x-goog-authuser: 1^"',
            "powershell": '$session.Cookies.Add((New-Object System.Net.Cookie("VISITOR", "a", "/", ".youtube.com")))\n$session.Cookies.Add((New-Object System.Net.Cookie("__Secure-3PAPISID", "abc/def", "/", ".youtube.com")))\n$session.Cookies.Add((New-Object System.Net.Cookie("LOGIN_INFO", "x:y==", "/", ".youtube.com")))\n"x-goog-authuser"="1"',
            "fetch": f'fetch("https://x", {{"headers": {{"cookie": "{c}", "x-goog-authuser": "1"}}}})',
            "headers": f"accept: */*\ncookie: {c}\nx-goog-authuser: 1",
            "chrome headers": f"accept\n*/*\ncookie\n{c}\nx-goog-authuser\n1",
            "browser.json": json.dumps({"cookie": c, "x-goog-authuser": "1"}),
        }.items():
            with self.subTest(name):
                self.assertEqual(signin.read_paste(text), (c, "1"))
        self.assertEqual(signin.read_paste(c), (c, "0"))
        with self.assertRaises(AppError):
            signin.read_paste("curl 'https://music.youtube.com'")

    def test_the_whole_login_of_a_firefox_profile(self):
        import sqlite3
        import tempfile

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
            self.assertEqual(signin.whole_login(Path(folder)), [])
            db = sqlite3.connect(Path(folder) / "cookies.sqlite")
            db.execute("CREATE TABLE moz_cookies (name, value, host, path, expiry, isSecure, isHttpOnly, originAttributes)")
            soon = int(time.time()) + 1000
            db.executemany("INSERT INTO moz_cookies VALUES (?, 'v', ?, '/', ?, 1, 0, ?)", [
                ("A", ".youtube.com", soon, ""), ("B", "accounts.google.com", soon * 1000, ""), ("OLD", ".google.com", 5, ""),
                ("OTHER", ".notgoogle.com", soon, ""), ("BOX", ".google.com", soon, "^userContextId=1")])
            db.commit(), db.close()
            got = signin.whole_login(Path(folder))
        self.assertEqual([(c["name"], c["domain"]) for c in got], [("A", ".youtube.com"), ("B", "accounts.google.com")])
        self.assertTrue(all(900 < c["max_age"] <= 1000 for c in got))

    def test_signed_out_cookie_is_refused_before_anything_is_saved(self):
        with self.assertRaisesRegex(AppError, "signed-in"):
            signin.accept("VISITOR=a; PREF=b")


class Storage(unittest.TestCase):
    def test_env_keeps_the_other_lines(self):
        ENV_FILE.write_text("\ufeff# mine\nOTHER=1\nOPENAI_API_KEY=old\n", "utf-8")
        set_secret("OPENAI_API_KEY", "sk-new")
        self.assertEqual(ENV_FILE.read_text("utf-8"), "# mine\nOTHER=1\nOPENAI_API_KEY=sk-new\n")
        self.assertEqual(secret("OPENAI_API_KEY"), "sk-new")
        with self.assertRaises(AppError):
            set_secret("OPENAI_API_KEY", "a\nEVIL=1")
        ENV_FILE.unlink()

    def test_settings(self):
        fresh = Settings()
        for name, bad in (("model", "x; y"), ("crossfade", 13), ("effort", "huge"), ("confirm", 1), ("memory", ["x" * 301]), ("nope", 1)):
            with self.subTest(name), self.assertRaises(AppError):
                fresh.set(name, bad)
        self.assertEqual(fresh.set("crossfade", "6"), 6)
        self.assertEqual(Settings()["crossfade"], 6)
        fresh.set("crossfade", 0)

    def test_new_installs_use_luna(self):
        from moresic.core import SETTINGS
        self.assertEqual(SETTINGS["model"][0], "gpt-6-luna")

    def test_damaged_settings_file(self):
        path = DATA_DIR / "settings.json"
        kept = path.read_bytes() if path.exists() else None
        path.parent.mkdir(exist_ok=True)
        path.write_text('{"crossfade": "lots", "autoplay": false}', "utf-8")
        s = Settings()
        self.assertEqual((s["crossfade"], s["autoplay"]), (0, False))
        path.write_bytes(kept) if kept else path.unlink()


def tune(n, title, artists, **extra):
    return {"videoId": f"tune{n:07d}", "title": title, "artists": artists, "album": "", "kind": "song", **extra}


class Search(unittest.TestCase):
    def setUp(self):
        self.index = finder.Index()
        self.index.build([{"title": "Rock", "tracks": [tune(1, "Bohemian Rhapsody", "Queen"), tune(2, "Don't Stop Me Now", "Queen"), tune(3, "Paranoid Android", "Radiohead")]},
                          {"title": "Mix", "tracks": [tune(1, "Bohemian Rhapsody", "Queen"), tune(4, "Déjà Vu", "Beyoncé"), tune(5, "Queen of Hearts", "Juice Newton")]}], [])

    def titles(self, text):
        return [t["title"] for t in self.index.find(finder.read(text))]

    def test_forgives_typos_accents_and_half_typed_words(self):
        for typed, meant in {"bohemain rapsody": "Bohemian Rhapsody", "boh rhap": "Bohemian Rhapsody", "deja vu beyonce": "Déjà Vu", "andriod paranoid": "Paranoid Android"}.items():
            with self.subTest(typed):
                self.assertEqual(self.titles(typed)[:1], [meant])
        self.assertEqual(self.titles("zzzz"), [])

    def test_the_small_search_language(self):
        self.assertEqual(set(self.titles("artist:queen")), {"Bohemian Rhapsody", "Don't Stop Me Now"})
        self.assertEqual(self.titles("queen -bohemian -hearts"), ["Don't Stop Me Now"])
        self.assertEqual(self.titles('"stop me now"'), ["Don't Stop Me Now"])

    def test_says_which_playlists_have_it(self):
        self.assertEqual(self.index.find(finder.read("bohemian"))[0]["in"], ["Rock", "Mix"])

    def test_recordings_come_before_covers_unless_asked_for(self):
        songs = [tune(1, "Hurt (Karaoke Version)", "Sing King"), tune(2, "Hurt", "Johnny Cash"), tune(3, "Hurt (Nightcore)", "Someone")]
        self.assertEqual(finder.rank_songs(finder.read("hurt"), [(1.0, songs)], {})[0]["artists"], "Johnny Cash")
        self.assertEqual(finder.rank_songs(finder.read("hurt karaoke"), [(1.0, songs)], {})[0]["artists"], "Sing King")

    def test_one_failing_kind_does_not_spoil_the_rest(self):
        def ask(kind, limit):
            if kind == "albums":
                raise RuntimeError("no")
            return [tune(1, "Hurt", "Johnny Cash")] if kind in (None, "songs") else []

        self.assertEqual(finder.everything(finder.read("hurt"), ask, {})["top"]["title"], "Hurt")
        with self.assertRaises(RuntimeError):
            finder.everything(finder.read("hurt"), lambda *_: (_ for _ in ()).throw(RuntimeError("no")), {})

    def test_a_stranger_is_not_the_best_answer(self):
        found = {"songs": [tune(1, "Clair de lune", "Claude Debussy")], "artists": [], "albums": [], "playlists": []}
        stranger = {"kind": "artist", "id": "UCx", "title": "Johann Debussy", "subtitle": "Artist", "top": True}
        self.assertEqual(finder.pick_top(finder.read("clair de lune"), found, stranger)["title"], "Clair de lune")
        self.assertEqual(finder.pick_top(finder.read("johann debussy"), {**found, "songs": []}, stranger)["title"], "Johann Debussy")


class KeptPages(unittest.TestCase):
    def test_kept_spoiled_and_repaired(self):
        pages = cache.Pages()
        key = pages.key("me", "get_home", {"a": 1})
        pages.put(key, "get_home", {"shelves": ["é"]})
        self.assertEqual(pages.get(key)[0], {"shelves": ["é"]})
        self.assertLess(pages.get(key)[1], 5)
        self.assertIsNone(pages.get(pages.key("someone else", "get_home", {"a": 1})))
        pages.spoil(("get_library",))
        self.assertIsNotNone(pages.get(key))
        pages.spoil(("get_home",))
        self.assertIsNone(pages.get(key))
        pages.close()
        cache.pages.close()
        for tail in ("-wal", "-shm"):
            (cache.CACHE_DIR / f"pages.db{tail}").unlink(missing_ok=True)
        (cache.CACHE_DIR / "pages.db").write_bytes(b"this is not a database" * 200)
        pages.put(key, "get_home", {"again": True})
        self.assertEqual(pages.get(key)[0], {"again": True})
        pages.close()

    def test_only_real_actions_are_kept(self):
        self.assertEqual({n for n in (*cache.KEEP, *cache.SPOILS) if n not in ACTIONS}, set())


class Answer:
    """What requests' adapter gives back, as far as the bridge looks at it."""

    def __init__(self, status=200, body=b"{}", cookies=()):
        self.status_code, self.content = status, body
        self.raw = type("Raw", (), {"headers": type("Headers", (), {"getlist": staticmethod(lambda _: list(cookies))})})


class LivingLogin(unittest.TestCase):
    def setUp(self):
        self.asked, self.sent, self.replies, self.cookie = [], [], [], "old"
        self.before = bridge.ask, bridge.HTTPAdapter.send
        bridge.jar.forget()

        def ask(name, body=None, timeout=0):
            self.asked.append((name, body))
            if name == "renew":
                self.cookie = "new"
                return {"ok": True}
            return {"cookie": f"__Secure-3PAPISID=abc/def; T={self.cookie}", "authuser": "2", "agent": "Browser/1", "signed_in": True} if name == "headers" else {"ok": True}

        def send(_, request, **__):
            self.sent.append(dict(request.headers))
            return self.replies.pop(0)

        bridge.ask, bridge.HTTPAdapter.send = ask, send

    def tearDown(self):
        bridge.ask, bridge.HTTPAdapter.send = self.before
        bridge.jar.forget()

    def go(self):
        import requests

        r = requests.Request("POST", bridge.MUSIC + "/youtubei/v1/browse", headers=bridge.HEADERS, data=b"{}").prepare()
        return bridge._Living().send(r)

    def test_every_request_carries_the_login_as_it_is_now(self):
        self.replies = [Answer(), Answer()]
        self.go(), self.go()
        lower = {k.lower(): v for k, v in self.sent[0].items()}
        self.assertEqual((lower["cookie"], lower["x-goog-authuser"], lower["user-agent"]), ("__Secure-3PAPISID=abc/def; T=old", "2", "Browser/1"))
        self.assertRegex(lower["authorization"], r"^SAPISIDHASH \d+_[0-9a-f]{40}$")
        self.assertEqual(len([a for a in self.asked if a[0] == "headers"]), 1)  # not asked again within seconds

    def test_a_refused_login_is_renewed_and_the_request_repeated_once(self):
        stale = b'{"serviceTrackingParams":[{"key": "logged_in", "value": "0"}]}'
        self.replies = [Answer(body=stale), Answer(body=b'{"fine": 1}')]
        self.assertEqual(self.go().content, b'{"fine": 1}')
        self.assertIn("T=new", {k.lower(): v for k, v in self.sent[1].items()}["cookie"])
        self.replies = [Answer(401), Answer(401)]
        self.assertEqual(self.go().status_code, 401)  # and not for ever
        self.assertEqual(self.replies, [])

    def test_cookies_that_come_back_are_kept(self):
        self.replies = [Answer(cookies=["SIDCC=x/y=; expires=Mon, 01-Jan-2035 00:00:00 GMT; path=/; domain=.youtube.com; Secure; HttpOnly", "GONE=; Max-Age=0; path=/; domain=.youtube.com"])]
        self.go()
        for _ in range(100):
            kept = next((b["cookies"] for n, b in self.asked if n == "cookies"), None)
            if kept:
                break
            time.sleep(0.01)
        self.assertEqual((kept[0]["name"], kept[0]["value"], kept[0]["domain"], kept[0]["secure"], kept[0]["http_only"]), ("SIDCC", "x/y=", ".youtube.com", True, True))
        self.assertGreater(kept[0]["max_age"], 86400)
        self.assertEqual(kept[1]["max_age"], 0)

    def test_known_signature(self):
        self.assertEqual(bridge.signature("a=b; __Secure-3PAPISID=abc/def", 1700000000), "SAPISIDHASH 1700000000_" + __import__("hashlib").sha1(b"1700000000 abc/def https://music.youtube.com").hexdigest())
        self.assertEqual(bridge.signature("a=b"), "")


class Pipe(unittest.TestCase):
    def test_answers_find_the_one_who_asked(self):
        import io

        real, sys.stdout = sys.stdout, io.StringIO()
        out: dict = {}
        try:
            for name in ("first", "second"):
                threading.Thread(target=lambda n=name: out.__setitem__(n, bridge.ask(n, timeout=5))).start()
            for _ in range(200):
                if sys.stdout.getvalue().count("ASK ") == 2:
                    break
                time.sleep(0.01)
            asked = [json.loads(x[4:]) for x in sys.stdout.getvalue().splitlines()]
        finally:
            sys.stdout = real
        bridge.listen([b"noise\n", *[json.dumps({"id": a["id"], "ok": True, "data": a["name"].upper()}).encode() for a in reversed(asked)]])
        for _ in range(200):
            if len(out) == 2:
                break
            time.sleep(0.01)
        self.assertEqual(out, {"first": "FIRST", "second": "SECOND"})


class Sound(unittest.TestCase):
    def test_presets_and_limits(self):
        out = do("set_sound", preset="bass", hall="temple", hall_mix=60)
        self.assertEqual((out["eq_name"], out["hall"], out["hall_mix"], out["eq"][0]), ("bass", "temple", 60, 6))
        with self.assertRaises(AppError):
            do("set_sound", bands=[99] * 10)
        do("set_sound", preset="flat", hall="none")

    def test_the_page_draws_every_preset_and_building(self):
        for name in (*actions.PRESETS, *ACTIONS["set_sound"].properties["hall"]["enum"]):
            self.assertRegex(JS["desktop"], rf"\b{name}\b")


class Updates(unittest.TestCase):
    """Moresic asks GitHub only when it is told to, and never sends anything about the user."""

    def look(self, answer=None, error=None, status=200):
        reply = requests.Response()
        reply.status_code, reply._content = status, json.dumps(answer).encode()
        with mock.patch.object(actions.requests, "get", side_effect=error, return_value=reply) as get:
            try:
                return do("check_for_updates")
            finally:
                self.assertEqual(get.call_count, 1)
                self.assertEqual(get.call_args.args, (actions.LATEST,))
                self.assertEqual(get.call_args.kwargs["headers"]["User-Agent"], "Moresic")

    def test_a_newer_version_is_found_by_number_not_by_letter(self):
        with mock.patch.object(actions, "VERSION", "5.9.9"):
            out = self.look({"tag_name": "v5.10.0", "html_url": "https://evil.example"})
        self.assertEqual(out, {"installed": "5.9.9", "latest": "5.10.0", "newer": True, "url": f"{actions.RELEASES}/tag/v5.10.0"})

    def test_the_same_or_an_older_version_is_no_news(self):
        for tag in (f"v{actions.VERSION}", "v1.0.0"):
            self.assertFalse(self.look({"tag_name": tag})["newer"], tag)

    def test_no_connection_and_strange_answers_are_explained(self):
        for case in ({"error": requests.ConnectionError("no route")}, {"error": requests.Timeout()}, {"answer": {}, "status": 403}, {"answer": []}, {"answer": {}}, {"answer": {"tag_name": "<b>v9</b>"}}):
            with self.subTest(case), self.assertRaisesRegex(AppError, "GitHub|release page"):
                self.look(**case)

    def test_the_dj_can_look_too_and_starting_the_app_does_not(self):
        self.assertTrue(ACTIONS["check_for_updates"].ui and ACTIONS["check_for_updates"].agent)
        self.assertEqual({p for p, text in JS.items() if 'act("check_for_updates")' in text}, {"settings"})
        self.assertNotIn("check_for_updates", (ROOT / "app.py").read_text("utf-8"))


class Wiring(unittest.TestCase):
    """The halves of the app must agree on names."""

    SHELL = "".join(p.read_text("utf-8") for p in (ROOT / "shell").glob("*.cs"))

    def test_page_and_windows_agree(self):
        offered = set(re.findall(r"(\w+): (?:say|ask|listen)\(", self.SHELL))
        used = {n for text in JS.values() for n in re.findall(r"\bnative\??\.(\w+)", text)}
        self.assertGreater(len(used), 8)
        self.assertEqual(used - offered, set())
        told = set(re.findall(r"(?:say|ask)\(\"(\w+)\"\)", self.SHELL))
        self.assertEqual({n for n in told if f'case "{n}"' not in self.SHELL}, set())
        for name in set(re.findall(r'Command\("(\w+)"', self.SHELL)):
            self.assertRegex(JS["desktop"], rf"\b{name}\b", name)

    def test_python_and_windows_agree(self):
        python = "".join(p.read_text("utf-8") for p in (ROOT / "moresic").glob("*.py"))
        for name in set(re.findall(r'\bask\("(\w+)"', python)):
            self.assertIn(f'case "{name}"', self.SHELL)

    def test_every_file_the_page_names_is_there(self):
        static = ROOT / "static"
        for pattern in ("*.html", "css/*.css", "fonts/*.css", "js/*.js", "js/scenes/*.js"):
            pages = list(static.glob(pattern))
            self.assertTrue(pages, pattern)
            for page in pages:
                text = page.read_text("utf-8")
                for name in set(re.findall(r"/static/([\w./-]+\.\w+)", text)):
                    self.assertTrue((static / name).is_file(), f"{page} names {name}")
                if page.suffix == ".css":
                    for font in re.findall(r"url\(['\"]?([\w./-]+\.woff2)", text):
                        self.assertTrue((page.parent / font).is_file(), f"{page} names {font}")

    def test_every_file_names_the_same_version(self):
        version = actions.VERSION
        for name, pattern in {
            "tools/build.ps1": r'ersion = "([\d.]+)"', "shell/App.cs": r'Assembly\w*Version\("([\d.]+)"\)', "shell/app.manifest": r'<assemblyIdentity version="([\d.]+)"',
            "tests/ui/fixture.cjs": r'version:"([\d.]+)"', "Moresic.bat": r"Moresic-Setup-([\d.]+)\.exe",
        }.items():
            found = re.findall(pattern, (ROOT / name).read_text("utf-8"))
            self.assertTrue(found, name)
            self.assertLessEqual(set(found), {version, version + ".0"}, name)

    def test_every_player_tool_exists_in_the_page(self):
        source = (ROOT / "moresic" / "actions.py").read_text("utf-8")
        wanted = set(re.findall(r'_remote\("(\w+)"', source)) | set(re.findall(r'\.client\("(\w+)"', source))
        have = set(re.findall(r"^  (\w+)(?:\(|:)", JS["remote"].split("const REMOTE")[1], re.M))
        self.assertGreater(len(wanted), 8)
        self.assertEqual(wanted - have, set())

    def test_every_button_calls_a_real_action(self):
        used = {n for text in JS.values() for n in re.findall(r'\bact\("(\w+)"', text)}
        self.assertGreater(len(used), 30)
        self.assertEqual({n for n in used if n not in ACTIONS or not ACTIONS[n].ui}, set())

    def test_every_page_the_dj_can_open_exists(self):
        for page in ACTIONS["open_page"].properties["page"]["enum"]:
            self.assertRegex(JS["pages"], rf"\b{page}\b", page)

    def test_tool_schemas(self):
        for a in ACTIONS.values():
            self.assertLessEqual(set(a.required), set(a.properties), a.name)
            self.assertLess(len(a.description), 1024)

    def test_odd_items_do_not_crash(self):
        for odd in ({}, {"title": None}, {"browseId": None, "artists": None}, {"videoId": "x", "duration": "live"}, {"resultType": "artist", "artist": "X"}, None):
            entry(odd)


class Server(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import uvicorn

        cls.port, sockets = next((p, s) for p in range(8197, 8297) if (s := app.listen(p)))
        cls.server = uvicorn.Server(uvicorn.Config(app.app, log_level="error"))
        cls.thread = threading.Thread(target=cls.server.run, kwargs={"sockets": sockets}, daemon=True)
        cls.thread.start()
        while not cls.server.started:
            time.sleep(0.02)
        connect(FakeYouTube())

    @classmethod
    def tearDownClass(cls):
        cls.server.should_exit = True
        cls.thread.join(10)

    def call(self, path, body=None, host="", **headers):
        data = body if isinstance(body, bytes) or body is None else json.dumps(body).encode()
        r = urllib.request.Request(f"http://localhost:{self.port}{path}", data, {"Host": host or f"localhost:{self.port}", "Content-Type": "application/json", **headers})
        for last in (False, False, True):
            try:
                with urllib.request.urlopen(r, timeout=10) as got:
                    return got.status, got.read(), got.headers
            except urllib.error.HTTPError as e:
                return e.code, e.read(), e.headers
            except ConnectionError:  # Windows drops the answer when a request is refused before its body was read
                if last:
                    raise

    def test_other_websites_are_kept_out(self):
        self.assertEqual(self.call("/api/status", host="evil.example")[0], 403)
        self.assertEqual(self.call("/api/do/list_playlists", {}, Origin="https://evil.example")[0], 403)
        self.assertEqual(self.call("/api/do/list_playlists", {}, Origin=f"http://localhost:{self.port}")[0], 200)

    def test_the_desktop_key(self):
        bridge.KEY = "secret"
        try:
            self.assertEqual(self.call("/api/status")[0], 403)
            self.assertEqual(self.call("/static/js/core.js")[0], 403)
            self.assertEqual(self.call("/api/status", Cookie="moresic=wrong")[0], 403)
            self.assertEqual(self.call("/api/status", Cookie="moresic=secret")[0], 200)
            self.assertEqual(self.call("/api/status", **{"X-Moresic-Key": "secret"})[0], 200)
        finally:
            bridge.KEY = ""

    def test_page_and_status(self):
        code, body, headers = self.call("/")
        self.assertEqual((code, headers["Referrer-Policy"]), (200, "strict-origin-when-cross-origin"))
        self.assertIn(b"Moresic", body)
        status = json.loads(self.call("/api/status?check=true")[1])
        self.assertEqual(status["music"]["state"], "ok")
        self.assertNotIn(b"cookie", self.call("/api/status")[1].lower())

    def test_dj_only_tools_are_not_buttons(self):
        self.assertEqual(self.call("/api/do/upload_song_file", {"path": "C:/x.mp3"})[0], 400)
        self.assertEqual(self.call("/api/do/nope", {})[0], 400)

    def test_upload_takes_audio_only_and_leaves_nothing_behind(self):
        self.assertEqual(self.call("/api/upload?name=virus.exe", b"x")[0], 400)
        sent = []
        real, app.upload_path = app.upload_path, lambda p: sent.append((p.name, p.read_bytes()))
        try:
            self.assertEqual(self.call("/api/upload?name=..%2F..%2Fa%3Ab.mp3", b"sound")[0], 200)
        finally:
            app.upload_path = real
        self.assertEqual(sent[0][1], b"sound")
        self.assertNotRegex(sent[0][0], r"[/\\:]")
        self.assertEqual(list((DATA_DIR / "uploading").iterdir()), [])

    def test_chat_without_a_key_explains_itself(self):
        client, ai.client = ai.client, lambda: (_ for _ in ()).throw(AppError("The DJ needs an OpenAI API key."))
        try:
            body = self.call("/api/chat", {"session_id": "12345678", "message": "hi"})[1].decode()
        finally:
            ai.client = client
        self.assertIn("needs an OpenAI API key", body)
        self.assertIn('"done"', body)


if __name__ == "__main__":
    unittest.main()
