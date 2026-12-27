"""End-to-end origin rules using a local account, synthetic history, and a fresh archive."""
import json
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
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
