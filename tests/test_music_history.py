"""End-to-end origin rules using a local account, synthetic history, and a fresh archive."""
import json
import sqlite3
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import FakeYouTube, connect, song  # noqa: E402
from moresic import actions, cache, collection, music_history as history, youtube  # noqa: E402
from moresic.core import AppError  # noqa: E402


def activity(n=1, *, header="YouTube Music", host="music.youtube.com", minutes=0):
    return {"header": header, "title": "Watched Canopy",
            "titleUrl": f"https://{host}/watch?v=video{n:06d}",
            "time": (datetime(2024, 7, 5, 10, 15, tzinfo=timezone.utc) + timedelta(minutes=minutes)).isoformat(),
            "subtitles": [{"name": "Orchid - Topic", "url": "https://www.youtube.com/channel/UCabc"}]}


def payload(*items):
    return json.dumps(items).encode()


class MusicHistory(unittest.TestCase):
    def setUp(self):
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(history, "FILE", self.temp / "history.db"))
        self.enterContext(patch.object(history, "_previews", {}))
        self.enterContext(patch.object(cache, "CACHE_DIR", self.temp))
        self.enterContext(patch.object(actions, "PLAYS_FILE", self.temp / "listens.jsonl"))
        self.pages = cache.Pages()
        self.addCleanup(self.pages.close)
        self.enterContext(patch.object(history, "pages", self.pages))
        self.yt = FakeYouTube()
        connect(self.yt)
        youtube.library.signed_in()
        self.account = youtube.library.account_key
        self.key = collection.profile(self.account)
        youtube.seen.clear()

    def stats(self, **args):
        return actions.run("get_listening_stats", {"days": 0, **args}, actions.Context())[0]

    def test_real_history_parser_with_an_offline_shelf(self):
        # Run the installed ytmusicapi parser on a fictional Music response.
        # It supplies no Takeout fields, album, thumbnail or artist ID here.
        def column(text, **extra):
            return {"musicResponsiveListItemFlexColumnRenderer": {"text": {"runs": [{"text": text, **extra}]}}}
        watch = {"watchEndpoint": {"videoId": "video000023", "watchEndpointMusicSupportedConfigs":
                 {"watchEndpointMusicConfig": {"musicVideoType": "MUSIC_VIDEO_TYPE_ATV"}}}}
        feedback = {"menuServiceItemRenderer": {"icon": {"iconType": "REMOVE_FROM_HISTORY"},
                    "serviceEndpoint": {"feedbackEndpoint": {"feedbackToken": "private-action"}}}}
        item = {"musicResponsiveListItemRenderer": {
            "flexColumns": [column("Broad Sea", navigationEndpoint=watch), column("Juniper")],
            "fixedColumns": [{"musicResponsiveListItemFixedColumnRenderer": {"text": {"runs": [{"text": "3:10"}]}}}],
            "overlay": {"musicItemThumbnailOverlayRenderer": {"content": {
                "musicPlayButtonRenderer": {"playNavigationEndpoint": watch}}}},
            "menu": {"menuRenderer": {"items": [{"menuNavigationItemRenderer": {"navigationEndpoint": watch}}, feedback]}}}}
        section = {"musicShelfRenderer": {"title": {"runs": [{"text": "Yesterday"}]}, "contents": [item]}}
        tab = {"tabRenderer": {"content": {"sectionListRenderer": {"contents": [section]}}}}
        response = {"contents": {"singleColumnBrowseResultsRenderer": {"tabs": [tab]}}}
        client = SimpleNamespace(_check_auth=lambda: None, _send_request=lambda *args: response)
        parsed = youtube.YTMusic.get_history(client)
        self.assertEqual(parsed[0]["feedbackToken"], "private-action")
        with patch.object(self.yt, "get_history", return_value=parsed):
            self.assertEqual(self.stats()["plays"], 0)
            batch = history.preview_account(self.key)
            self.assertEqual((batch["plays"], batch["songs"], batch["skipped"]), (1, 1, 0))
            history.import_account(self.key, batch["preview"])
        plays = self.stats()["tracks"]
        self.assertEqual((len(plays), plays[0]["seconds"], plays[0]["seconds_listened"]), (1, 190, 0))
        self.assertEqual(plays[0]["last_date"], (date.today() - timedelta(days=1)).isoformat())
        self.assertEqual((plays[0]["artists"], plays[0]["title"]), ("Juniper", "Broad Sea"))
        self.assertNotIn(b"private-action", history.FILE.read_bytes())

    def test_bulk_import_filters_sources_without_an_export_or_second_read(self):
        self.yt.history = [song(2, videoType="MUSIC_VIDEO_TYPE_ATV", album=None, artists=[{"name": "Céu, Luz", "id": None}],
                                feedbackTokens={"add": "private"}, listenAgainFeedbackTokens={"pin": "private"}),
                           song(3, title="Excluded", videoType="MUSIC_VIDEO_TYPE_OMV"), song(4, header="YouTube"),
                           song(5, **activity(5, host="www.youtube.com")), song(6, **activity(7))]
        with patch.object(self.yt, "get_history", wraps=self.yt.get_history) as fetch:
            batch = history.preview_account(self.key)
            self.assertEqual((batch["plays"], batch["songs"], batch["skipped"]), (1, 1, 4))
            self.assertNotIn("Song 2", json.dumps(batch))
            self.assertNotIn("private", json.dumps(batch))
            self.assertNotIn("tok-", json.dumps(batch))
            self.assertFalse(history.FILE.exists())
            self.assertFalse(youtube.seen)
            self.assertEqual(self.stats(cached_only=True)["plays"], 0)
            self.assertEqual(history.import_account(self.key, batch["preview"]), {"added": 1})
            self.assertEqual(fetch.call_count, 1)
        self.assertFalse(history._previews)
        self.assertIsNone(self.pages.get(self.pages.key(self.account, "get_history", {})))
        self.assertIsNone(self.pages.get(self.pages.key(self.account, "listening_history", {})))
        self.yt.history.clear()
        with patch.object(history, "_loaded", None):
            stats = self.stats(source="youtube", days=7)
        self.assertEqual((stats["plays"], stats["seconds"], stats["coverage"]["account"]), (1, 0, 1))
        self.assertEqual(stats["sync"]["account"], 1)
        self.assertEqual(stats["sync"]["archive"], 0)
        self.assertEqual(stats["top_artists"][0]["name"], "Céu, Luz")
        self.assertEqual(stats["tracks"][0]["last_origin"], "account")
        self.assertEqual(stats["tracks"][0]["last_date"], date.today().isoformat())
        self.assertIsNone(stats["peak_hour"])
        self.assertEqual(self.stats(source="local")["plays"], 0)
        for word in ("private", "tok-", "Excluded", "feedbackToken", "historyToken", "titleUrl"):
            self.assertNotIn(word.encode(), history.FILE.read_bytes())
        self.assertEqual(self.yt.calls, [])

    def test_typed_tracks_and_album_fallback_exclude_other_content(self):
        self.yt.history = [
            song(1, videoType="MUSIC_VIDEO_TYPE_ATV", album=None),
            song(2, videoType="MUSIC_VIDEO_TYPE_PRIVATELY_OWNED_TRACK"),
            song(3, resultType="song", album=None), song(4),
            song(5, album=None), song(6, artists=[]), song(7, album={"id": "VLplaylist"}),
            song(8, resultType="episode"), song(9, podcast={"name": "Talk"}),
            song(10, videoType="MUSIC_VIDEO_TYPE_UGC", resultType="song"),
            song(11, videoType="MUSIC_VIDEO_TYPE_OMV"), song(12, videoType="UNRECOGNIZED"),
            song(13, videoType="MUSIC_VIDEO_TYPE_PODCAST_EPISODE"), song(14, browseId="MPEDepisode"),
        ]
        batch = history.preview_account(self.key)
        self.assertEqual((batch["plays"], batch["songs"], batch["skipped"]), (4, 4, 10))
        history.import_account(self.key, batch["preview"])
        self.assertEqual({x["videoId"] for x in self.stats()["tracks"]}, {song(n)["videoId"] for n in range(1, 5)})

    def test_large_history_has_a_constant_size_summary_and_preserves_replays(self):
        songs = [song(i, videoType="MUSIC_VIDEO_TYPE_ATV") for i in range(2500)]
        self.yt.history = songs * 4
        batch = history.preview_account(self.key)
        self.assertEqual((batch["plays"], batch["songs"]), (10000, 2500))
        self.assertLess(len(json.dumps(batch)), 200)
        self.assertEqual(history.import_account(self.key, batch["preview"]), {"added": 10000})
        same = history.preview_account(self.key)
        self.assertEqual((same["plays"], same["duplicates"], same["preview"]), (0, 10000, ""))
        self.yt.history.insert(0, songs[0])
        repeat = history.preview_account(self.key)
        self.assertEqual((repeat["plays"], repeat["duplicates"]), (1, 10000))
        history.import_account(self.key, repeat["preview"])
        stats = self.stats(source="youtube")
        self.assertEqual((stats["plays"], stats["different_songs"], stats["seconds"]), (10001, 2500, 0))
        self.assertEqual(stats["tracks"][0]["plays"], 5)

    def test_account_repeat_imports_pin_days_preserve_replays_and_match_local_once(self):
        self.yt.history = [song(1), song(1)]
        batch = history.preview_account(self.key)
        self.assertEqual(history.import_account(self.key, batch["preview"])["added"], 2)
        local = {"account": self.account, "videoId": "video000001", "title": "Song 1",
                 "artists": "Artist 1", "seconds": 82, "at": datetime.now().timestamp()-0.01}
        actions.PLAYS_FILE.write_text(json.dumps(local)+"\n", encoding="utf8")
        stats = self.stats()
        self.assertEqual((stats["plays"], stats["seconds"], stats["coverage"]["overlap"]), (2, 82, 1))
        self.assertEqual(self.stats(source="youtube")["plays"], 2)
        self.yt.history = [song(1), song(2), *self.yt.history]
        next_batch = history.preview_account(self.key)
        self.assertEqual(next_batch["duplicates"], 2)
        self.assertEqual(next_batch["plays"], 2)
        self.assertEqual(history.import_account(self.key, next_batch["preview"])["added"], 2)
        self.assertEqual(history.preview_account(self.key), {"preview": "", "duplicates": 4, "skipped": 0,
                                                             "plays": 0, "songs": 0, "undated": 0})
        self.assertEqual(self.stats()["tracks"][0]["plays"], 3)
        self.assertEqual(history.clear_archive(self.key, "account"), {"removed": 4})
        self.assertEqual(self.stats()["plays"], 1)
        self.assertEqual(self.stats(source="youtube")["plays"], 0)

    def test_account_aging_groups_and_missing_dates_do_not_invent_timestamps(self):
        rows = [song(1, played="Ontem"), song(2, played="Last week"), song(3, played="Earlier"), song(4)]
        self.enterContext(patch.object(self.yt, "get_history", return_value=rows))
        batch = history.preview_account(self.key)
        self.assertEqual(batch["undated"], 3)
        history.import_account(self.key, batch["preview"])
        report = self.stats()
        self.assertEqual(report["coverage"]["undated"], 3)
        self.assertEqual(report["active_days"], 1)
        self.assertIsNone(report["peak_hour"])
        self.assertEqual(self.stats(days=7)["plays"], 1)
        rows[0]["played"] = "Yesterday"
        self.assertEqual(history.preview_account(self.key)["duplicates"], 4)
        rows[0]["played"] = "Last week" if date.today().weekday() == 0 else "This week"
        self.assertEqual(history.preview_account(self.key)["duplicates"], 4)
        rows.append(song(1, played="Today"))
        self.assertEqual(history.preview_account(self.key)["plays"], 1)
        self.assertEqual(history._new_plays(
            [dict(videoId="v", bounds=("2024-03-01", "2024-03-31"))],
            [dict(videoId="v", bounds=["2024-03-01", "2024-03-10"])]), [])

    def test_direct_and_file_imports_reconcile_and_are_independently_removable(self):
        event = activity()
        label = datetime.fromisoformat(event["time"]).astimezone().date().isoformat()
        rows = [song(1, played=label), song(1, played=label), song(3, played=label)]
        self.enterContext(patch.object(self.yt, "get_history", return_value=rows))
        batch = history.preview_account(self.key)
        history.import_account(self.key, batch["preview"])
        history.import_file(self.key, payload(event, activity(2)))
        combined = self.stats()
        self.assertEqual((combined["plays"], combined["sync"]["matched"]), (4, 1))
        self.assertEqual((combined["coverage"]["day_only"], combined["coverage"]["exact"]), (2, 2))
        self.assertEqual(history.preview_account(self.key)["duplicates"], 3)
        self.assertEqual(history.clear_archive(self.key, "account")["removed"], 3)
        self.assertEqual(self.stats()["plays"], 2)
        batch = history.preview_account(self.key)
        # The account copy is independent of the file. Matching it at both
        # preview and display would lose one of the two same-day replays.
        self.assertEqual((batch["plays"], batch["duplicates"]), (3, 0))
        history.import_account(self.key, batch["preview"])
        self.assertEqual(self.stats()["plays"], 4)
        self.assertEqual(history.clear_archive(self.key)["removed"], 2)
        self.assertEqual(self.stats()["plays"], 3)
        self.assertEqual(self.stats()["sync"]["account"], 3)
        with self.assertRaises(AppError):
            history.clear_archive(self.key, "other")

    def test_upgrade_preserves_older_file_import_and_rolls_back_partial_batches(self):
        history.import_file(self.key, payload(activity(1)))
        # A 4.0 profile has only the plays and archive tables.
        db = sqlite3.connect(history.FILE)
        self.addCleanup(db.close)
        db.execute("DROP TABLE account_plays")
        self.yt.history = [song(2), song(3)]
        token = history.preview_account(self.key)["preview"]
        self.assertEqual(self.stats()["sync"]["archive"], 1)
        db.execute("""CREATE TRIGGER stop_second_play BEFORE INSERT ON account_plays
                      WHEN (SELECT count(*) FROM account_plays) > 0
                      BEGIN SELECT RAISE(ABORT, 'simulated failed write'); END""")
        with self.assertRaises(AppError):
            history.import_account(self.key, token)
        self.assertEqual(db.execute("SELECT count(*) FROM account_plays").fetchone(), (0,))
        self.assertEqual(self.stats()["plays"], 1)
        db.execute("DROP TRIGGER stop_second_play")
        self.assertEqual(history.import_account(self.key, token), {"added": 2})
        self.assertEqual(self.stats()["plays"], 3)
        history.clear_archive(self.key, "account")
        self.assertEqual(self.stats()["tracks"][0]["videoId"], "video000001")

    def test_verified_feed_and_saved_account_do_not_double_count(self):
        self.yt.history = [song(1, **activity(1)), song(2)]
        self.assertEqual(self.stats()["plays"], 1)
        batch = history.preview_account(self.key)
        history.import_account(self.key, batch["preview"])
        self.assertEqual(self.stats()["plays"], 2)
        self.assertEqual(self.stats()["sync"]["matched"], 1)
        self.yt.history = []
        self.assertEqual(self.stats(refresh=True)["plays"], 2)
        self.assertEqual(self.stats()["sync"]["matched"], 0)

    def test_empty_invalid_offline_and_cancelled_previews_leave_no_history(self):
        self.assertEqual(history.preview_account(self.key)["plays"], 0)
        bad = [None, {}, song(1, videoId="bad"), song(2, title=None), song(3, isAvailable=False),
               song(4, artists=[{"name": 5}]), song(5, title=" "), song(6, titleUrl="https://youtu.be/video000006")]
        with patch.object(self.yt, "get_history", return_value=bad):
            self.assertEqual(history.preview_account(self.key), {"preview": "", "plays": 0, "skipped": len(bad),
                                                               "duplicates": 0, "undated": 0, "songs": 0})
        with patch.object(self.yt, "get_history", return_value=None), self.assertRaises(AppError):
            history.preview_account(self.key)
        with patch.object(youtube.library, "read", side_effect=AppError("Offline")), self.assertRaisesRegex(AppError, "Offline"):
            history.preview_account(self.key)
        self.yt.history = [song(1)]
        batch = history.preview_account(self.key)
        history.cancel_preview(self.key, batch["preview"])
        with self.assertRaisesRegex(AppError, "expired"):
            history.import_account(self.key, batch["preview"])
        self.assertFalse(history.FILE.exists())

    def test_stale_previews_and_two_tabs_cannot_replay_a_batch(self):
        self.yt.history = [song(2)]
        a, b = (history.preview_account(self.key)["preview"] for _ in range(2))
        with patch.object(history.time, "monotonic", return_value=history._previews[a].expires):
            with self.assertRaisesRegex(AppError, "expired"):
                history.import_account(self.key, a)
        history.import_account(self.key, b)
        with self.assertRaisesRegex(AppError, "expired"):
            history.import_account(self.key, b)
        with self.assertRaisesRegex(AppError, "changed"):
            history.import_account(self.key, a)
        self.assertEqual(self.stats()["plays"], 1)

    def test_account_preview_is_bound_to_profile_at_fetch_and_commit(self):
        self.yt.history = [song(2)]
        preview = history.preview_account(self.key)["preview"]
        for other in ("", "another"):
            with patch.object(youtube.library, "_cache_key", other):
                with self.assertRaises(AppError):
                    history.preview_account(self.key)
                with self.assertRaises(AppError):
                    history.import_account(self.key, preview)
                with self.assertRaises(AppError):
                    history.import_account(collection.profile(other), preview)
        def switch():
            youtube.library._cache_key = "another"
            return [song(2)]
        with patch.object(youtube.library, "_cache_key", self.account), patch.object(self.yt, "get_history", switch):
            with self.assertRaisesRegex(AppError, "account changed"):
                history.preview_account(self.key)
        changed = history._changed
        def switch_at_write(db, profile):
            changed(db, profile)
            switch()
        with patch.object(youtube.library, "_cache_key", self.account), patch.object(history, "_changed", switch_at_write):
            with self.assertRaisesRegex(AppError, "account changed"):
                history.import_account(self.key, preview)
        self.assertEqual(self.stats()["plays"], 0)
        history.import_account(self.key, preview)
        with patch.object(youtube.library, "_cache_key", "another"):
            self.assertEqual(self.stats()["plays"], 0)
        self.assertEqual(self.stats()["plays"], 1)

    def test_mixed_sources_on_same_song_only_use_music_even_with_music_category(self):
        self.yt.history = [song(1, **activity(host="www.youtube.com")),
                           song(1, **activity(header="YouTube")), song(1, **activity(2)), song(1)]
        out = self.stats()
        self.assertEqual(out["plays"], 0)
        self.assertEqual(out["sync"]["unverified"], 4)
        self.assertFalse(youtube.seen)
        self.assertIsNone(self.pages.get(self.pages.key(self.account, "get_history", {})))
        kept = self.pages.get(self.pages.key(self.account, "listening_history", {}))[0]
        self.assertEqual(kept["tracks"], [])
        self.assertNotIn("video000001", json.dumps(kept))
        added = history.import_file(self.key, payload(activity(), activity(header="YouTube", minutes=1),
                                                     activity(host="www.youtube.com", minutes=2)))
        self.assertEqual(added, {"added": 1, "duplicates": 0, "skipped": 2})
        out = self.stats()
        self.assertEqual((out["plays"], out["coverage"]["external"], out["seconds"]), (1, 1, 0))
        self.assertEqual(out["tracks"][0]["title"], "Canopy")
        self.assertEqual(out["tracks"][0]["artists"], "Orchid")
        self.assertEqual(out["top_artists"][0]["name"], "Orchid")

    def test_refresh_pins_dates_to_fetch_day_and_caches_derived_values(self):
        self.yt.history = [song(3, **activity(3)), song(8)]
        with patch.object(self.yt, "get_history", wraps=self.yt.get_history) as fetch:
            self.assertEqual(self.stats(cached_only=True)["sync"]["state"], "pending")
            self.assertEqual(self.stats(source="local")["plays"], 0)
            self.assertEqual(fetch.call_count, 0)
            out = self.stats()
            self.assertEqual(out["sync"]["remote"], 1)
            self.assertEqual(out["coverage"]["day_only"], 1)
            self.assertIsNone(out["peak_hour"])
            self.assertEqual(out["recent"][0]["last_date"], date.today().isoformat())
            self.assertEqual(out["tracks"][0]["videoId"], "video000003")
            self.assertNotIn("historyToken", out["tracks"][0])
            self.assertEqual(self.stats(source="youtube")["plays"], 1)
            self.assertEqual(fetch.call_count, 1)
            self.yt.history.clear()
            self.assertEqual(self.stats(refresh=True)["plays"], 0)
            self.assertEqual(fetch.call_count, 2)

    def test_archive_reimport_is_idempotent_and_overlap_preserves_real_replays(self):
        items = [activity(), activity(minutes=3), activity(minutes=7), activity(2, minutes=9)]
        file = payload(*items)
        self.assertEqual(history.import_file(self.key, file)["added"], 4)
        self.assertEqual(history.import_file(self.key, file)["duplicates"], 4)
        self.assertEqual(self.stats()["plays"], 4)
        at = int(datetime.fromisoformat(items[0]["time"]).timestamp())
        local = {"account": self.account, "videoId": "video000001", "title": "Canopy",
                 "artists": "Orchid", "seconds": 82, "at": at + 82}
        actions.PLAYS_FILE.write_text(json.dumps(local)+"\n", encoding="utf8")
        merged = self.stats()
        self.assertEqual((merged["plays"], merged["seconds"], merged["coverage"]["overlap"]), (4, 82, 1))
        self.assertEqual(self.stats(source="youtube")["plays"], 4)
        self.assertEqual(self.stats(source="local")["plays"], 1)
        self.assertEqual(history.clear_archive(self.key)["removed"], 4)
        self.assertEqual(self.stats()["plays"], 1)
        self.assertEqual(self.stats(source="youtube")["plays"], 0)
        self.assertEqual(self.yt.calls, [])

    def test_guest_other_profile_and_in_flight_switch_are_isolated(self):
        history.import_file(self.key, payload(activity()))
        for account in ("", "another"):
            with self.subTest(account=account), patch.object(youtube.library, "_cache_key", account):
                self.assertEqual(self.stats()["plays"], 0)
                with self.assertRaises(AppError):
                    history.import_file(self.key, payload(activity()))
                with self.assertRaises(AppError):
                    history.clear_archive(self.key)
                with self.assertRaises(AppError):
                    self.stats(profile=self.key)
        def switch():
            youtube.library._cache_key = "another"
            return [song(2, **activity(2))]
        with patch.object(youtube.library, "_cache_key", self.account), patch.object(self.yt, "get_history", switch):
            with self.assertRaisesRegex(AppError, "account changed"):
                self.stats(refresh=True)
        self.assertEqual(self.stats()["plays"], 1)

    def test_failed_read_preserves_verified_plays_and_reports_stale_state(self):
        self.yt.history = [song(6, **activity(6))]
        self.assertEqual(self.stats()["plays"], 1)
        with patch.object(youtube.library, "read", side_effect=AppError("No connection")):
            out = self.stats(refresh=True)
            self.assertEqual(out["sync"]["state"], "stale")
            self.assertEqual(out["plays"], 1)
            self.pages.spoil()
            history.import_file(self.key, payload(activity(1)))
            out = self.stats()
            self.assertEqual(out["sync"]["state"], "unavailable")
            self.assertEqual(out["coverage"]["takeout"], 1)

    def test_date_labels_and_mixed_precision_reconciliation(self):
        today = date(2024, 3, 1)
        for label in ("Yesterday", "Ontem", "29 de fevereiro de 2024", "Feb 29, 2024", "2024-02-29"):
            self.assertEqual(history._date(label, today), date(2024, 2, 29))
        for label in ("Yesterday evening", "Last week", "Earlier", "29/12/23", "2024-02-30", "2027-02-18"):
            self.assertIsNone(history._date(label,today))
        archive = [dict(videoId="v", at=datetime(2024, 2, day, 10, 30).timestamp()) for day in (25, 27, 28)]
        day = {"videoId": "v", "date": "2024-02-28"}
        week = {"videoId": "v", "bounds": history._window("This week", today)}
        # Protect all exact date matches before spending less precise ones.
        self.assertEqual(history._combine([week, day, week], archive), [*archive, week])
        self.assertEqual(history._combine([day, day], archive), [*archive, day])
        self.assertEqual(history._combine([{"videoId":"v"}], archive), [*archive, {"videoId":"v"}])


if __name__ == "__main__":
    unittest.main()
