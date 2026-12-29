"""Offline regressions for the search parser, ranking, caching and endpoint contracts."""

import json
import sys
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import HOME, song  # noqa: E402  Redirect all app storage before importing the actions.
from moresic import actions, search  # noqa: E402
from moresic.core import AppError  # noqa: E402


def tune(key, title, artist="The Coast", **extra):
    return {"videoId": key, "title": title, "artists": artist, "album": "East", "available": True, **extra}


class QueryTests(unittest.TestCase):
    def test_quoted_filters_exclusions_and_smart_quotes(self):
        q = search.read(' “white noise” -live ARTIST:“São Pedro”  album:East title:"The Coast" -"piano version" ')
        self.assertEqual(q.text, "white noise São Pedro East The Coast")
        self.assertEqual(q.without, ["live", "piano version"])
        self.assertEqual(q.exact, ["white noise"])
        self.assertEqual((q.artist, q.album, q.title), ("sao pedro", "east", "the coast"))
        self.assertFalse(q.odd)
        self.assertTrue(search.passes(tune("a", "The Coast · White noise", "São Pedro"), q))
        self.assertFalse(search.passes(tune("a", "The Coast · White Noise (Piano Version)", "São Pedro"), q))

    def test_exact_boundaries_and_artist_album_fields(self):
        self.assertFalse(search.passes(tune("a", "Blue", "River"), search.read('"blue river"')))
        self.assertFalse(search.passes(tune("a", "Blues"), search.read('"blue"')))
        self.assertTrue(search.passes(tune("a", "Olive"), search.read('olive -live')))
        self.assertFalse(search.passes(tune("a", "Corner", "Raymond"), search.read('artist:Ray')))
        self.assertTrue(search.passes(tune("a", "Corner", "Ray Meadows"), search.read('artista:ray álbum:east título:corner')))
        self.assertFalse(search.passes({"kind": "playlist", "title": "Ray", "id": "p"}, search.read('artist:ray')))
        self.assertFalse(search.passes({"kind": "artist", "title": "Ray", "id": "x"}, search.read('album:ray')))
        self.assertTrue(search.passes({"kind": "album", "title": "East", "subtitle": "Album, Ray, 2024"}, search.read('album:east artist:Ray')))

    def test_punctuation_and_unicode(self):
        for given, expected in [("LLØYD", "lloyd"), ("beyonce\u0301", "beyonce"), ("Déjà-Vu", "deja vu"),
                                ("L'été", "lete"), ("¿Qué?", "que"), ("Ősz", "osz"), ("ＡＢＣ", "abc"),
                                ("P!nk", "pink"), ("A$AP", "asap"), ("R.E.M.", "rem"), ("L’ŒIL", "loeil"),
                                ("スカイが", "スカイが"), ("한글", "한글")]:
            with self.subTest(given=given):
                self.assertEqual(search.normal(given), expected)
        self.assertFalse(search.read("-live").words)
        self.assertFalse(search.read("artist:").words)
        self.assertEqual(search.read("re-entry -live").text, "re-entry")
        self.assertFalse(search.read('"partly typed').exact)
        self.assertLessEqual(len(search.read("word " * 5000).text), 300)

    def test_damerau_budget(self):
        cases = [("abcd", "acbd", 1, True), ("abcd", "bacd", 1, True), ("abcdef", "abcdf", 1, True),
                 ("abcdefgh", "bacdefhg", 2, True), ("abcde", "aabbcde", 1, False),
                 ("abcdefgh", "xxyzzfgh", 2, False), ("ab", "ab", 0, True)]
        for a, b, budget, result in cases:
            self.assertEqual(search.near(a, b, budget), result)
            self.assertEqual(search.near(b, a, budget), result)
        self.assertEqual(search.likeness("1989", "1988"), 0.0)


class LocalTests(unittest.TestCase):
    def setUp(self):
        self.folder = HOME / "search-fixtures"
        self.folder.mkdir(exist_ok=True)
        self.file = self.folder / "plays.jsonl"
        self.file.unlink(missing_ok=True)
        self.addCleanup(self.file.unlink, missing_ok=True)
        p = patch.object(search, "DATA_DIR", self.folder)
        p.start()
        self.addCleanup(p.stop)
        self.idx = search.Index()

    def index(self, *songs):
        self.idx.build([{"title": "Day", "tracks": list(songs)}], [])

    def ids(self, text):
        return [t["videoId"] for t in self.idx.find(search.read(text))]

    def test_fast_typo_search_still_works_when_another_word_matches_exactly(self):
        self.index(tune("a", "Silent Current", "Nova"), tune("b", "Silent Cult", "Nvoa"))
        self.assertEqual(self.ids("nvoa cur"), ["a"])
        self.assertEqual(self.ids("nvoa")[0], "b")
        self.assertEqual(self.ids("silnet currnet")[0], "a")

    def test_compound_names_and_languages(self):
        self.index(tune("a", "Long-Summer", "AC/DC"), tune("b", "Café com Leite", "João"), tune("c", "星空の下", "海風"),
                   tune("d", "Corners (Ao Vivo)"), tune("e", "Corners (Acoustic)"), tune("f", "Ten", "Northwind"))
        self.assertEqual(self.ids("acdc longsummer"), ["a"])
        self.assertEqual(self.ids("artist:ACDC"), ["a"])
        self.assertEqual(self.ids("cafe joao"), ["b"])
        self.assertEqual(self.ids("空の"), ["c"])
        self.assertEqual(self.ids("corners live")[0], "d")
        self.assertEqual(self.ids("corners acústico")[0], "e")
        self.assertEqual(self.ids("north wind")[0], "f")

    def test_played_songs_are_recovered_from_local_log_after_restart(self):
        record = {"videoId": "x", "title": "Lantern", "artists": "Peri", "seconds": 111, "at": 555}
        self.file.write_text("\n".join(["null", "broken", "{}", '{"videoId":[]}', json.dumps(record)]), "utf-8")
        self.index(tune("b", "Rain"))
        hit = self.idx.find(search.read("lantern"))[0]
        self.assertEqual(hit["videoId"], "x")
        self.assertEqual(hit["in"], [])
        self.assertNotIn("seconds", hit)  # play time is not track duration
        self.assertNotIn("at", hit)
        self.assertEqual(self.idx.plays["x"], 1)

    def test_play_history_is_scoped_and_never_restores_account_feedback_tokens(self):
        rows = [
            dict(videoId="mine", title="West", account="first", explicit=True),
            dict(videoId="other", title="Over", account="second"),
            dict(videoId="legacy", title="Shared device history"),
        ]
        self.file.write_text("\n".join(map(json.dumps, rows)), encoding="utf-8")
        self.idx.build([], [tune("mine", "West", like="LIKE", historyToken="private", tokens={"secret": "no"})],
                       account="first")
        self.assertEqual(set(self.idx.mine), {"mine", "legacy"})
        found = self.idx.find(search.read("west"))[0]
        self.assertTrue(found["explicit"])
        for key in ("tokens", "historyToken", "like"):
            self.assertNotIn(key, found)
        self.idx.build([], [], account="second")
        self.assertEqual(set(self.idx.mine), {"other", "legacy"})
        self.assertEqual(self.ids("west"), [])

    def test_rebuild_replaces_stale_hits_and_deduplicates(self):
        self.index(tune("a", "Rain"), tune("b", "Rain (Official Audio)"), tune("c", "Rain (Live Video)"))
        self.assertEqual(self.ids("rain"), ["a", "c"])
        self.index(tune("b", "Sun"))
        self.assertEqual(self.ids("rain"), [])
        for i in range(255):
            self.idx.find(search.read(str(1000 + i)))
        self.assertLessEqual(len(self.idx._matches), 192)


class RankingTests(unittest.TestCase):
    def test_discography_uses_credits_and_does_not_override_title_filters(self):
        def release(key, title, artist, kind):
            return {"kind": "album", "id": key, "title": title, "artists": artist, "releaseType": kind}

        cards = [release("other", "Metallica", "Different Band", "Single"),
                 release("tribute", "Metallica", "Metallica Tribute", "Album"),
                 release("s", "One", "Metallica", "Single"),
                 release("ep", "Short release", "Metallica", "EP"),
                 release("a", "Ride the Lightning", "Metallica", "Album"),
                 release("live", "Live", "Metallica", "Album")]
        for text in ("Metallica", "METALLICA", "artist:Metallica", '"Metallica"'):
            with self.subTest(text=text):
                hits = search.rank_cards(search.read(text), cards)
                self.assertEqual([c["id"] for c in hits[:4]], ["a", "live", "ep", "s"])
        for query in ("title:Metallica", "album:Metallica"):
            self.assertEqual([c["id"] for c in search.rank_cards(search.read(query), cards)], ["other", "tribute"])
        self.assertEqual(search.rank_cards(search.read("One artist:Metallica"), cards)[0]["id"], "s")
        found = search.everything(search.read("Metallica -live"), lambda k, _: cards if k == "albums" else
                                  [{**cards[0], "top": True}] if k is None else [], {})
        self.assertEqual([c["id"] for c in found["albums"][:3]], ["a", "ep", "s"])
        self.assertNotIn("live", [c["id"] for c in found["albums"]])
        self.assertEqual(found["top"]["id"], "a")
        # A featured item can omit the format even when the typed search has it.
        sparse = {**cards[2], "releaseType": "Release", "top": True}
        found = search.everything(search.read("Metallica"), lambda k, _: [sparse] if k is None else
                                  [cards[2]] if k == "albums" else [], {})
        self.assertEqual(found["top"]["releaseType"], "Single")

    def test_exact_and_requested_versions_survive_popularity_and_upload_order(self):
        songs = [tune("karaoke", "Seaside", "Karaoke Band", views="1.5B"),
                 tune("remix", "Seaside (Remix)"), tune("acoustic", "Seaside (Acoustic)"),
                 tune("live", "Seaside (Live)"), tune("original", "Seaside")]
        for query, video in [("seaside", "original"), ("seaside live", "live"), ("seaside acoustic", "acoustic"),
                             ("seaside remix", "remix"), ("seaside karaoke", "karaoke")]:
            with self.subTest(query=query):
                self.assertEqual(search.rank_songs(search.read(query), [(1, songs)], {})[0]["videoId"], video)

    def test_unavailable_uploads_dont_beat_playable_duplicates(self):
        q = search.read("west")
        songs = [tune("x", "West", available=False), tune("y", "West (Official Audio)"), tune("y", "West 2")]
        found = search.rank_songs(q, [(1, songs)], {"x": {"in": ["Sunset"], "plays": 6, "like": True}})
        self.assertEqual([t["videoId"] for t in found], ["y"])
        self.assertEqual(found[0]["in"], ["Sunset"])
        self.assertNotIn("in", songs[1])

    def test_filtered_provider_choice_cannot_return_as_top(self):
        q = search.read('artist:"Ocean Duo" -live')
        top = {"kind": "artist", "title": "Ocean Duo Live", "id": "x", "top": True}
        song = tune("track", "Ice", "Ocean Duo")
        found = search.everything(q, lambda kind, _: [top, song] if kind is None else [], {})
        self.assertEqual(found["artists"], [])
        self.assertEqual(found["top"], song)

    def test_playable_video_is_never_hidden_by_an_unavailable_song(self):
        blocked = tune("bad", "Blue", available=False)
        video = tune("good", "Blue", video=True, top=True)
        by_kind = {None: [video], "songs": [blocked], "videos": [video]}
        found = search.everything(search.read("blue"), lambda kind, _: by_kind.get(kind, []), {})
        self.assertEqual(found["top"]["videoId"], "good")
        self.assertEqual([t["videoId"] for t in found["videos"]], ["good"])

    def test_catalog_fallback_and_kind_isolation(self):
        track = tune("good", "Night")
        video = tune("v", "North", video=True)

        def ask(kind, _):
            if kind in ("albums", "featured_playlists"):
                raise AppError("down")
            return {"songs": [video, track], "videos": [track, video]}.get(kind, [])

        found = search.everything(search.read("Night"), ask, {})
        self.assertEqual(found["top"], track)
        self.assertEqual(found["partial"], ["albums", "featured_playlists"])
        self.assertEqual(found["songs"], [track])
        self.assertEqual(found["videos"], [video])

    def test_a_stalled_kind_does_not_hold_a_completed_reply(self):
        started = threading.Event()
        release = threading.Event()

        def stall():
            started.set()
            release.wait(3)
            return ["late"]

        with ThreadPoolExecutor(2) as pool:
            try:
                data, missing, error = search._parallel(pool, {"slow": stall, "fast": lambda: ["here"]}, 1.5, .04)
                self.assertTrue(started.is_set())
                self.assertEqual(data, {"slow": [], "fast": ["here"]})
                self.assertEqual(missing, ["slow"])
                self.assertIsNone(error)
            finally:
                release.set()

    def test_localized_popularity(self):
        for label in ["1.2 million", "1.2M", "1,2 mi", "1,2 milhões", "1.200.000", "1,200,000 plays"]:
            self.assertAlmostEqual(search.crowd(label), search.crowd("1200000"))
        self.assertLessEqual(search.crowd("20B"), 1)
        self.assertEqual(search.crowd(None), 0)

    def test_resolver_needs_both_artist_and_song(self):
        self.assertLess(actions._likeness("The Blue Sea Orchestra - Storm", tune("a", "Sand", "The Blue Sea Orchestra")), 0.69)
        self.assertLess(actions._likeness("The Coast - West", tune("b", "West (Karaoke)")), 0.69)
        self.assertGreater(actions._likeness("The Coast - West", tune("c", "West")), 0.9)

    def test_recent_shares_work_and_does_not_cache_failures(self):
        cache = search.Recent()
        started, release = threading.Event(), threading.Event()
        calls = []

        def load():
            calls.append(True)
            started.set()
            release.wait(1)
            return 10

        with ThreadPoolExecutor(4) as pool:
            jobs = [pool.submit(cache.get, "x", load) for _ in range(4)]
            self.assertTrue(started.wait(1))
            release.set()
            self.assertEqual([j.result(2) for j in jobs], [10] * 4)
        self.assertEqual(len(calls), 1)
        with self.assertRaises(ValueError):
            cache.get("failure", lambda: int("bad"))
        self.assertEqual(cache.get("failure", lambda: 42), 42)
        cache.clear()
        self.assertEqual(cache.get("x", lambda: 12), 12)

    def test_provider_timer_counts_overlapping_waits_once_and_stops_at_response(self):
        timer = search.ProviderTimer()
        with patch.object(search.time, "perf_counter", side_effect=[1, 2, 4, 6, 7]):
            with timer:
                with timer:
                    self.assertEqual(timer.milliseconds(), 1000)  # partial response
            self.assertEqual(timer.milliseconds(), 3000)
            with timer:
                pass
            self.assertEqual(timer.milliseconds(), 4000)


class ActionTests(unittest.TestCase):
    def setUp(self):
        self.requests = []
        self.response = []
        self.catalog = SimpleNamespace(account_key="first", version=1, cached_playlists=lambda: [],
                                       known_playlists=lambda: [], read=lambda fn, public=False: fn(self))
        for obj, key, value in [(actions, "library", self.catalog), (actions, "_answers", search.Recent()),
                                (search, "index", search.Index()), (search, "DATA_DIR", HOME / "search-fake")]:
            p = patch.object(obj, key, value)
            p.start()
            self.addCleanup(p.stop)

    def search(self, query, filter, limit, scope=None):
        self.requests.append((query, filter, scope))
        if isinstance(self.response, Exception):
            raise self.response
        return self.response

    def get_search_suggestions(self, text, detailed_runs):
        return [None, "North", {"text": "north", "fromHistory": True}, {"text": ""}, {"text": "Northbound"}]

    def call(self, action, **args):
        return actions.run(action, args, actions.Context())[0]

    def test_scope_and_type_agree_and_remote_queries_omit_local_filters(self):
        self.response = [None, {}, {**song(9), "title": "North", "resultType": "song"},
                         {**song(2), "title": "North - Live", "resultType": "song"},
                         {**song(3), "title": "North", "resultType": "video"}]
        found = self.call("search_music", query='title:"North" -live', scope="uploads", type="songs")
        self.assertEqual([t["videoId"] for t in found["results"]], ["video000009"])
        self.assertEqual(self.requests, [("North", None, "uploads")])
        self.call("search_music", query="North", type="videos")
        self.assertEqual(self.requests[-1], ("North", "videos", None))
        self.catalog.account_key = "second"
        self.call("search_music", query="North", type="videos")
        self.assertEqual(len(self.requests), 3)
        with self.assertRaises(AppError):
            self.call("search_music", query="-live", type="songs")

    def test_album_metadata_and_filter_match(self):
        self.response = [{"title": "East", "resultType": "album", "browseId": "MPRE123", "artist": "Nova", "year": 2025},
                         {"title": "East", "resultType": "album", "browseId": "MPRE999", "artist": "Not here"}]
        albums = self.call("search_music", query="artist:Nova album:East", type="albums")["results"]
        self.assertEqual([c["id"] for c in albums], ["MPRE123"])
        self.assertIn("Nova", albums[0]["subtitle"])

    def test_album_formats_and_credits_survive_search_peek_and_deduplication(self):
        self.response = [
            dict(title="Céu", artist="Elsewhere", type="Single", resultType="album", browseId="MPRE1"),
            dict(title="Dawn", artist="Céu", resultType="album", browseId="MPRE2"),
            dict(title="Dawn", artist="Céu", type="SINGLE", resultType="album", browseId="MPRE2"),
            dict(title="Blue", artists=[{"name":"Sol"}, {"name":"Céu", "id":"UC1"}], type="Álbum",
                 year=2025, resultType="album", browseId="MPRE3"),
            dict(title="Sky", artists=[{"name":"Céu"}], type="EP", resultType="album", browseId="MPRE4"),
        ]
        with patch.object(actions, "_mine", side_effect=AssertionError("Cards do not need the track index")):
            result = self.call("search_music", query="ceu", type="albums", limit=3)
        self.assertEqual([x["releaseType"] for x in result["results"]], ["Album", "EP", "Single"])
        self.assertEqual(result["results"][0]["people"][1]["name"], "Céu")
        self.assertEqual(result["results"][0]["subtitle"], "Album, Sol, Céu, 2025")
        preview = self.call("peek", query="ceu", type="albums")
        self.assertEqual([x["id"] for x in preview["cards"]], ["MPRE3", "MPRE4", "MPRE2", "MPRE1"])

    def test_preview_deduplicates_suggestions_and_preserves_the_current_category(self):
        self.response = [{**song(1), "resultType": "video"}, {**song(2), "resultType": "song"}]
        preview = self.call("peek", query="north", type="songs")
        self.assertEqual(preview["suggestions"], [{"text": "north", "past": True}, {"text": "Northbound", "past": False}])
        self.assertEqual([t["videoId"] for t in preview["songs"]], ["video000002"])
        self.assertFalse(self.call("peek", query="north -live")["suggestions"])

    def test_catalog_failure_preserves_local_tracks_and_marks_partial(self):
        self.catalog.title = lambda _: "Sunset"
        self.catalog.cached_playlists = lambda: [{"id": "x", "tracks": [tune("local", "North")]}]
        self.response = AppError("Offline")
        result = self.call("search", query="North")
        self.assertEqual(result["partial"], ["catalog"])
        self.assertEqual(result["mine"][0]["videoId"], "local")
        with self.assertRaises(AppError):
            self.call("search", query="NoSuchThing")

    def test_completed_requests_cannot_cross_accounts(self):
        def swapped(fn, public=False):
            self.catalog.account_key = "second"
            return fn(self)

        self.catalog.read = swapped
        self.response = [song(3)]
        with self.assertRaisesRegex(AppError, "switched accounts"):
            self.call("search_music", query="blue", type="songs")
        self.catalog.account_key = "first"
        with self.assertRaisesRegex(AppError, "switched accounts"):
            self.call("suggest", query="blue")

    def test_library_rebuild_and_top_choice_follow_active_account(self):
        self.catalog.title = lambda _: "Collection"
        self.catalog.cached_playlists = lambda: [{"id": "x", "tracks": [tune(self.catalog.account_key, "Daybreak")]}]
        self.response = [dict(song(7), title="Daybreak (Karaoke)", category="Top result", resultType="song")]
        found = self.call("search", query="Daybreak")
        self.assertEqual(found["top"]["videoId"], "first")
        self.catalog.account_key = "second"
        found = self.call("search", query="Daybreak")
        self.assertEqual(found["top"]["videoId"], "second")
        self.assertEqual([s["videoId"] for s in found["mine"]], ["second"])

    def test_provider_genre_year_and_name_variants_are_preserved(self):
        self.response = [
            dict(song(1), title="Side", resultType="song", year=2014, genres=["Rock"]),
            dict(song(2), title="Side", resultType="song", year=1996, genres=["Fado"],
                 artists=[{"name": "Atelier", "aliases": ["Dupla"]}]),
        ]
        found = self.call("search_music", query="Side Fado 1996", type="songs")
        self.assertEqual(found["results"][0]["videoId"], "video000002")
        filtered = self.call("search_music", query="Side artist:Dupla", type="songs")
        self.assertEqual([t["videoId"] for t in filtered["results"]], ["video000002"])
