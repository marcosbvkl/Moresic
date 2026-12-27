"""Calendar, ranking and incremental indexing tests for local listening history."""

import json
import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import FakeYouTube, connect, song  # noqa: E402

from moresic import actions, listening, youtube  # noqa: E402
from moresic.actions import Context, run  # noqa: E402
from moresic.core import AppError, DATA_DIR  # noqa: E402
from moresic.youtube import library, track  # noqa: E402

NOW = datetime(2024, 3, 1, 23, 55)


class Listening(unittest.TestCase):
    def setUp(self):
        self.yt = FakeYouTube()
        connect(self.yt)
        library.signed_in()
        youtube.seen.clear()
        self.path = DATA_DIR / f"{self._testMethodName}.jsonl"
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.enterContext(patch.object(actions, "PLAYS_FILE", self.path))
        self.enterContext(patch.object(actions.time, "time", return_value=NOW.timestamp()))

    def log(self, n, age=0, hour=10, seconds=120, **extra):
        when = NOW.replace(hour=hour, minute=0) - timedelta(days=age)
        row = {"at": int(when.timestamp()), "videoId": f"song-{n}", "title": f"Song {n}", "artists": f"Band {n}",
               "seconds": seconds, **extra}
        with self.path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")
        return row

    @staticmethod
    def stats(days=30):
        return run("get_listening_stats", {"days": days}, Context())[0]

    def test_empty_history_keeps_all_series_aligned(self):
        for days in (7, 30, 365, 0):
            out = self.stats(days)
            self.assertEqual(len(out["series"]), days or 1)
            self.assertEqual(len(out["hours"]), 24)
            self.assertEqual(len(out["weekdays"]), 7)
            self.assertFalse(out["recent"] or out["tracks"] or out["top_artists"])
            self.assertIsNone(out["best_day"])
            self.assertIsNone(out["peak_hour"])
            self.assertEqual(out["streak"], {"current": 0, "longest": 0})
        with self.assertRaises(AppError):
            self.stats(-2)

    def test_period_boundaries_leap_day_streaks_and_deltas(self):
        # Today, yesterday and the day before (including leap day).
        self.log(1, age=0, hour=0, seconds=120)
        self.log(1, age=1, hour=17, seconds=300)
        self.log(2, age=2, hour=17, seconds=240)
        self.log(3, age=6, hour=0, seconds=60)
        self.log(4, age=7, hour=23, seconds=180)
        self.log(5, age=13, hour=0, seconds=60)
        self.log(6, age=14, hour=23)
        out = self.stats(7)
        self.assertEqual(out["period"], {"from": "2024-02-24", "to": "2024-03-01", "unit": "day"})
        self.assertEqual([p["plays"] for p in out["series"]], [1, 0, 0, 0, 1, 1, 1])
        self.assertEqual(out["series"][-2]["date"], "2024-02-29")
        self.assertEqual(out["previous"], {"plays": 2, "seconds": 240, "minutes": 4, "different_songs": 2})
        self.assertEqual(out["delta"], {"plays": 2, "seconds": 480, "minutes": 8, "different_songs": 1})
        self.assertEqual(out["streak"], {"current": 3, "longest": 3})
        self.assertEqual(out["active_days"], 4)
        self.assertEqual(out["peak_hour"], {"hour": 17, "plays": 2, "seconds": 540, "minutes": 9})
        self.assertEqual(out["weekdays"][4]["plays"], 1)  # Friday
        self.assertEqual(out["best_day"]["date"], "2024-02-29")
        self.assertEqual([p["seconds"] for p in out["top_days"]], [300, 240, 120, 60])
        self.assertEqual(sum(d["seconds"] for d in out["series"]), out["seconds"])
        self.assertEqual(sum(h["seconds"] for h in out["hours"]), out["seconds"])
        self.assertEqual(sum(w["seconds"] for w in out["weekdays"]), out["seconds"])

    def test_streak_can_end_yesterday_and_expires_after_a_gap(self):
        for age in (1, 2, 5, 6, 7, 8):
            self.log(age, age=age)
        self.assertEqual(self.stats(7)["streak"], {"current": 2, "longest": 2})
        self.assertEqual(self.stats(30)["streak"], {"current": 2, "longest": 4})
        tomorrow = (NOW + timedelta(days=1)).timestamp()
        out = listening.statistics(self.path, 30, tomorrow)
        self.assertEqual(out["streak"], {"current": 0, "longest": 4})

    def test_all_time_uses_contiguous_months_and_includes_oldest_entry(self):
        self.log(1, age=400)
        self.log(2, age=1)
        first = self.stats(365)
        self.assertEqual(first["plays"], 1)
        self.assertEqual(first["previous"]["plays"], 1)
        out = self.stats(0)
        self.assertEqual(out["period"], {"from": "2023-01-26", "to": "2024-03-01", "unit": "month"})
        self.assertEqual(out["series"][0]["date"], "2023-01-01")
        self.assertEqual(out["series"][-1]["date"], "2024-03-01")
        self.assertEqual(len(out["series"]), 15)
        self.assertEqual([p["plays"] for p in out["series"]], [1] + [0] * 12 + [1, 0])
        self.assertIsNone(out["previous"])
        self.assertIsNone(out["delta"])

    def test_recent_unique_sorted_by_timestamp_and_lifetime_duration(self):
        latest = self.log(1, hour=20, seconds=70, title="Latest title", length=300)
        self.log(2, hour=19, seconds=270, artists="Guest, Band 1")
        self.log(1, hour=18, seconds=43)
        self.log(3, age=1, artists="Guest, Guest")
        out = self.stats()
        self.assertEqual([t["videoId"] for t in out["recent"]], ["song-1", "song-2", "song-3"])
        t = out["tracks"][0]
        self.assertEqual(t["last_at"], latest["at"])
        self.assertEqual((t["title"], t["plays"], t["seconds_listened"], t["seconds"]), ("Latest title", 2, 113, 300))
        self.assertEqual(out["different_artists"], 2)
        self.assertEqual(out["top_artists"][0], {"name": "Guest", "plays": 2, "seconds": 390, "minutes": 6})
        self.assertEqual(out["top_artists"][1]["plays"], 3)

    def test_log_preserves_artist_credits_duration_and_account_scope(self):
        t = track(song(7, artists=[{"name": "Earth, Sea & Sun", "id": "UC1"}, {"name": "Guest", "id": "UC2"}]))
        run("log_play", {"video_id": t["videoId"], "length": 150, "seconds": 120}, Context())
        self.log(1)  # legacy row without account
        self.log(2, account="other")
        out = self.stats(7)
        self.assertEqual(out["plays"], 2)
        self.assertEqual({a["name"] for a in out["top_artists"]}, {"Earth, Sea & Sun", "Guest", "Band 1"})
        library._load_cache("other")
        self.assertEqual({t["videoId"] for t in self.stats(7)["tracks"]}, {"song-1", "song-2"})
        library.forget_everything()
        self.assertEqual([t["videoId"] for t in self.stats(7)["tracks"]], ["song-1"])

    def test_incremental_scan_and_safe_replacement(self):
        for i in range(60):
            self.log(i, age=i)
        with patch.object(listening.Index, "ingest", autospec=True, side_effect=listening.Index.ingest) as ingest:
            self.assertEqual([self.stats(d)["plays"] for d in (7, 30, 365, 0)], [7, 30, 60, 60])
            self.assertEqual(ingest.call_count, 60)
            self.log(20)
            self.assertEqual(self.stats(7)["plays"], 8)
            self.assertEqual(ingest.call_count, 61)
            self.path.write_bytes(b"")
            self.log(99)
            self.assertEqual(self.stats(0)["plays"], 1)
        self.assertEqual(self.stats(14)["tracks"][0]["videoId"], "song-99")

    def test_future_entries_become_visible_at_their_timestamp(self):
        self.log(1, at=NOW.timestamp() + 120)
        self.assertEqual(self.stats(7)["plays"], 0)
        self.assertEqual(listening.statistics(self.path, 7, NOW.timestamp() + 121)["plays"], 1)

    def test_old_queue_uses_logged_duration_without_confusing_listening_time(self):
        run("log_play", {"video_id": "old", "title": "Kept", "artists": "Duo", "explicit": True,
                         "length": 202, "seconds": 103}, Context())
        t = self.stats()["tracks"][0]
        self.assertEqual((t["seconds"], t["seconds_listened"], t["explicit"]), (202, 103, True))

    def test_restored_queue_credits_and_episode_survive_another_restart(self):
        args = {"video_id":"old", "title":"A conversation", "episode":True, "length":360, "seconds":275,
                "artist_names":["Earth, Sea & Sun","Guest"], "artist_ids":["UC1","UC2"],
                "profile":actions.collection.profile(library.account_key)}
        run("log_play", args, Context())
        youtube.seen.clear()
        out = self.stats()
        self.assertEqual({a["name"] for a in out["top_artists"]}, {"Earth, Sea & Sun", "Guest"})
        t = out["recent"][0]
        self.assertTrue(t["episode"])
        self.assertEqual(t["people"], [{"name":"Earth, Sea & Sun","id":"UC1"}, {"name":"Guest","id":"UC2"}])
        self.assertFalse(run("get_recommendations", {"local_only":True}, Context())[0]["tracks"])

    def test_limits_malformed_rows_and_unfinished_writes(self):
        for i in range(70):
            self.log(i, age=i)
        with self.path.open("ab") as f:
            f.write(b'["x"]\n\xff\xfe\n{}\n{"at":5,"videoId":"bad","seconds":"abc"}\n{"videoId":')
        out = self.stats(0)
        self.assertEqual((out["plays"], out["different_songs"]), (70, 70))
        self.assertEqual((len(out["tracks"]), len(out["recent"]), len(out["top_artists"])), (50, 30, 30))
        with self.path.open("ab") as f:
            f.write(b'"last","at":1700000000,"seconds":90}\n')
        self.assertEqual(self.stats(0)["plays"], 71)
