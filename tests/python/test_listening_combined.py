"""Independent device and provider histories. Every row here is synthetic."""

from __future__ import annotations

import json
import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import FakeYouTube, connect  # noqa: E402

from moresic import listening, youtube  # noqa: E402
from moresic.core import AppError, DATA_DIR  # noqa: E402
from moresic.youtube import library  # noqa: E402


NOW = datetime(2024, 3, 1, 23, 55)


def instant(day=0, hour=12, minute=0):
    return int((NOW.replace(hour=hour, minute=minute) - timedelta(days=day)).timestamp())


def date_of(day=0):
    return (NOW.date() - timedelta(days=day)).isoformat()


def song(n, **extra):
    return {"videoId": f"v{n}", "title": f"Title {n}", "artists": f"Artist {n}", "length": 200,
            "origin": "youtube", **extra}


class CombinedListening(unittest.TestCase):
    def setUp(self):
        self.yt = FakeYouTube()
        self.yt.sapisid = self.id()
        connect(self.yt)
        library.signed_in()
        youtube.seen.clear()
        self.path = DATA_DIR / f"{self._testMethodName}.jsonl"
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.rows = []

    def local(self, n, at, seconds=150, **extra):
        row = song(n, at=at, seconds=seconds, **extra)
        del row["origin"]
        with self.path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")

    def stats(self, days=0, source="all", revision="a", now=NOW):
        return listening.statistics(self.path, days, now.timestamp(), source=source,
                                    history={"rows":self.rows, "revision":revision})

    def test_same_video_day_counts_deduplicate_one_for_one_across_sources(self):
        self.local(1, instant(0, 10, 3), 180)
        self.local(1, instant(0, 10, 35), 120)
        self.rows = [song(1, date=date_of()), song(1, at=instant(0, 10, 0), origin="takeout"),
                     song(1, at=instant(0, 10, 8), origin="takeout"), song(1, label="Earlier")]
        data = self.stats()
        self.assertEqual((data["plays"],data["seconds"],data["different_songs"]), (4,300,1))
        self.assertEqual(data["coverage"], {"local":2, "takeout":1, "youtube":1, "overlap":2,
            "exact":3, "external":2, "day_only":0, "undated":1, "dated":3, "undated_total":1,
            "measured":2, "unmeasured":2})
        self.assertEqual((data["tracks"][0]["measured_plays"],data["tracks"][0]["seconds_listened"]), (2,300))
        self.assertEqual(data["tracks"][0]["last_origin"],"local")
        self.assertEqual(data["tracks"][0]["last_at"],instant(0,10,35))
        self.assertEqual(data["best_day"]["plays"],3)
        self.assertEqual(data["peak_hour"]["hour"],10)
        self.assertEqual(data["peak_hour"]["plays"],3)
        for source, expected in (("local",(2,300)), ("youtube",(4,0)), ("all",(4,300))):
            view = self.stats(source=source)
            self.assertEqual(view["source"],source)
            self.assertEqual((view["plays"],view["seconds"]),expected)
            self.assertEqual(view["coverage"]["overlap"],2 if source=="all" else 0)

    def test_exact_timestamp_precedes_day_only_matching_and_preserves_repeats(self):
        self.local(1,instant(0,9),60)
        self.rows = [song(1,date=date_of()), song(1,date=date_of()),
                     song(1,at=instant(0,9)-30,origin="takeout"),
                     song(1,at=instant(0,9)+46,origin="takeout")]
        for revision in ("a","b"):
            report = self.stats(revision=revision)
            self.assertEqual(report["coverage"]["overlap"],1)
            self.assertEqual(report["coverage"]["day_only"],2)
            self.assertEqual(report["coverage"]["takeout"],1)
            self.assertEqual(report["plays"],4)
            self.rows.reverse()

    def test_close_replays_match_each_interval_once_in_either_input_order(self):
        self.local(1,instant(0,16,3),180)
        self.local(1,instant(0,16,2),120)
        self.rows = [song(1,at=instant(0,16,3),origin="takeout"),
                     song(1,at=instant(0,16,1),origin="takeout"),
                     song(1,at=instant(0,18),origin="takeout")]
        self.assertEqual(self.stats()["coverage"]["overlap"],2)
        self.assertEqual(self.stats()["plays"],3)
        self.assertEqual(self.stats()["recent"][0]["last_at"],instant(0,18))

    def test_no_matching_across_dates_or_different_ids(self):
        self.local(1,instant(0,0,1),180)
        self.rows = [song(1,at=instant(1,23,59),origin="takeout"),song(2,at=instant(0,0,1),title="Title 1")]
        self.assertEqual(self.stats()["coverage"]["overlap"],0)
        self.assertEqual(self.stats()["plays"],3)

    def test_day_only_entries_use_local_calendar_without_an_imagined_hour(self):
        self.rows = [song(1,date=date_of(1)),song(1,date=date_of(3)),song(2,date=date_of(1))]
        view = self.stats(7)
        self.assertEqual(view["rank_by"],"plays")
        self.assertEqual(view["series"][-2], {"date":"2024-02-29","plays":2,"seconds":0,"minutes":0})
        self.assertEqual(view["weekdays"][3]["plays"],2)
        self.assertFalse(sum(h["plays"] for h in view["hours"]))
        self.assertIsNone(view["peak_hour"])
        self.assertEqual(view["best_day"]["date"],"2024-02-29")
        self.assertEqual(view["active_days"],2)
        self.assertEqual(view["streak"],{"current":1,"longest":1})
        self.assertEqual(view["tracks"][0]["last_date"],date_of(1))
        self.assertIsNone(view["tracks"][0]["last_at"])

    def test_undated_plays_never_enter_calendar_recent_or_previous(self):
        self.rows = [song(1,label="Last week"),song(1,label="Earlier"),song(2,label="Previously")]
        result = self.stats()
        self.assertEqual(result["plays"],3)
        self.assertEqual(result["series"],[])
        self.assertEqual(result["period"],{"from":None,"to":None,"unit":"day"})
        self.assertEqual(result["coverage"]["undated"],3)
        self.assertEqual(result["tracks"][0]["last_label"],"Last week")
        self.assertIsNone(result["tracks"][0]["last_at"])
        self.assertIsNone(result["tracks"][0]["last_date"])
        self.assertEqual(result["recent"],[])
        self.assertEqual(result["active_days"],0)
        self.assertIsNone(result["best_day"])
        self.assertIsNone(result["peak_hour"])
        for days in (7,30,365):
            limited = self.stats(days)
            self.assertEqual((limited["plays"],limited["previous"]["plays"]),(0,0))
            self.assertEqual(limited["coverage"]["undated"],0)
            self.assertEqual(limited["coverage"]["undated_total"],3)
            self.assertFalse(limited["top_artists"])

    def test_provider_intervals_can_only_use_residual_local_dates(self):
        self.local(1,instant(2))
        self.local(1,instant(5))
        week = (date_of(6),date_of(1))
        self.rows = [song(1,bounds=week,label="Last week"),song(1,bounds=week,label="Last week"),
                     song(1,date=date_of(2)),song(1,bounds=(date_of(12),date_of(8))),
                     song(1,label="Older"),song(2,bounds=week)]
        combined = self.stats()
        self.assertEqual(combined["coverage"]["overlap"],2)
        self.assertEqual(combined["coverage"]["undated"],4)
        self.assertEqual(combined["plays"],6)
        limited = self.stats(7)
        self.assertEqual(limited["coverage"]["overlap"],1)
        self.assertEqual(limited["coverage"]["undated"],0)
        self.assertEqual(limited["plays"],2)
        self.assertEqual(self.stats(source="youtube")["coverage"]["undated"],5)
        self.assertEqual(self.stats(7,source="youtube")["plays"],1)

    def test_overlapping_provider_intervals_match_one_local_play_each(self):
        self.local(1,instant(3))
        self.local(1,instant(5))
        self.rows = [song(1,bounds=[date_of(5),date_of(1)]),song(1,bounds=[date_of(5),date_of(4)]),
                     song(1,bounds=["bad","date"]),song(1,bounds=[date_of(2),date_of(7)])]
        self.assertEqual(self.stats()["coverage"]["overlap"],2)
        self.assertEqual(self.stats()["coverage"]["undated"],2)

    def test_provider_length_cannot_become_listening_time_or_count_twice(self):
        self.rows = [song(1,at=instant(0,8),length=600,seconds=600,origin="takeout"),
                     song(1,date=date_of(1),length=600,seconds=500),song(2,label="Older",seconds=400)]
        view = self.stats(source="youtube")
        self.assertEqual(view["coverage"]["measured"],0)
        self.assertEqual(view["seconds"],0)
        self.assertEqual(view["minutes"],0)
        self.assertEqual(view["tracks"][0]["seconds"],600)
        self.assertEqual(view["tracks"][0]["seconds_listened"],0)
        self.assertEqual(view["top_artists"][0]["measured_plays"],0)
        for group in ("hours","weekdays","series","top_artists","top_days"):
            self.assertFalse(sum(row["seconds"] for row in view[group]))

    def test_sparse_takeout_rows_keep_local_display_data_without_changing_dates_or_durations(self):
        self.local(1,instant(3),90,artist_names=["Artist 1"],artist_ids=["UC1"],length=310,
                   thumb="example",explicit=True)
        self.rows = [song(1,origin="takeout",at=instant(1),length=0,title="Updated")]
        merged = self.stats()["tracks"][0]
        self.assertEqual((merged["last_origin"],merged["last_at"]), ("takeout",instant(1)))
        self.assertEqual((merged["plays"], merged["seconds_listened"], merged["seconds"]), (2,90,310))
        self.assertEqual(merged["people"], [{"name":"Artist 1","id":"UC1"}])
        self.assertEqual(merged["thumb"],"example")
        self.assertTrue(merged["explicit"])
        self.assertEqual(merged["title"],"Updated")
        external = self.stats(source="youtube")["tracks"][0]
        self.assertEqual((external["seconds_listened"],external["seconds"]),(0,0))
        self.assertEqual(self.stats(source="local")["tracks"][0]["title"],"Title 1")

    def test_mixed_views_rank_by_plays_but_keep_measured_artist_time(self):
        self.local(1,instant(3,7),350,artists="Local")
        self.rows = [song(2,at=instant(1,22),origin="takeout",artist_names=["Guest", "Guest"]),
                     song(2,at=instant(1,22,20),origin="takeout",artist_names=["Guest"]),
                     song(2,date=date_of(),artist_names=["Guest"],artist_ids=["UC1"],label="Today")]
        view = self.stats(7)
        self.assertEqual((view["peak_hour"]["hour"],view["best_day"]["date"]),(22,date_of(1)))
        self.assertEqual(view["top_artists"][0],{"name":"Guest","plays":3,"seconds":0,"minutes":0,"measured_plays":0})
        self.assertEqual(view["top_artists"][1]["seconds"],350)
        latest = view["recent"][0]
        self.assertEqual(latest["videoId"],"v2")
        self.assertEqual(latest["last_date"],date_of())
        self.assertIsNone(latest["last_at"])
        self.assertEqual(latest["last_origin"],"youtube")
        self.assertEqual(latest["people"],[{"name":"Guest","id":"UC1"}])
        self.assertEqual(self.stats(source="local")["rank_by"],"seconds")

    def test_previous_period_deduplication_and_month_buckets(self):
        self.local(1,instant(7),75)
        self.rows = [song(1,date=date_of(7)),song(2,date=date_of(13)),song(3,date=date_of(6)),
                     song(4,at=instant(400),origin="takeout"),song(5,label="No date")]
        view = self.stats(7)
        self.assertEqual(view["previous"], {"plays":2,"seconds":75,"minutes":1,"different_songs":2})
        self.assertEqual(view["delta"], {"plays":-1,"seconds":-75,"minutes":-1,"different_songs":-1})
        self.assertEqual(view["coverage"]["overlap"],0)
        view = self.stats()
        self.assertEqual(view["period"]["unit"],"month")
        self.assertEqual((view["coverage"]["dated"],view["coverage"]["undated"]),(4,1))
        self.assertEqual(sum(d["plays"] for d in view["series"]),4)
        self.assertEqual(sum(d["seconds"] for d in view["series"]),75)
        self.assertEqual(view["tracks"][0]["last_date"],date_of(7))

    def test_profile_revision_local_append_replacement_and_errors(self):
        self.local(1,instant(),100,account=library.account_key)
        self.local(2,instant(),200,account="other")
        self.local(3,instant(),30)  # unscoped legacy device row
        self.rows = [song(4,date=date_of()), song(5,date=date_of(), account="other")]
        self.assertEqual(self.stats()["plays"],3)
        self.local(4,instant(0,16),40)
        self.assertEqual(self.stats()["coverage"]["overlap"],1)
        self.rows[0] = song(6,date=date_of())
        self.assertEqual(self.stats(revision="b")["plays"],4)
        library._load_cache("other")
        self.rows = [song(7,date=date_of()),song(8,date=date_of())]
        self.assertEqual({t["videoId"] for t in self.stats(revision="b")["tracks"]},{"v2","v3","v4","v7","v8"})
        self.path.write_bytes(b"")
        self.assertEqual(self.stats(revision="b")["plays"],2)
        with self.assertRaises(AppError):
            self.stats(source="unknown")
        with self.assertRaises(AppError):
            listening.statistics(self.path,0,NOW.timestamp(),history={"account":"someone","rows":[]})

    def test_source_changes_reuse_provider_revision_without_mutating_it(self):
        class Counted(list):
            scans = 0
            def __iter__(self):
                self.scans += 1
                return super().__iter__()
        self.rows = Counted(song(i % 200,date=date_of(i%370)) for i in range(5000))
        before = dict(self.rows[0])
        self.local(1234,instant())
        for source in ("all","local","youtube","all"):
            for days in (0,7,30,365):
                self.stats(days,source)
        self.assertEqual(self.rows.scans,1)
        self.assertEqual(self.rows[0],before)
        self.assertEqual(self.stats()["plays"],5001)
        self.assertEqual(self.stats(source="youtube")["plays"],5000)
        self.local(1235,instant())
        self.assertEqual(self.stats()["plays"],5002)
        self.assertEqual(self.rows.scans,1)

    def test_malformed_and_future_events_and_midnight_invalidation(self):
        self.rows = [None, {},song(2,date="not a date"),song(3,at=float("nan")),song(4,origin="other"),
                     song(5,at=NOW.timestamp()+60,origin="takeout"), song(6,date=date_of(-1))]
        self.assertEqual(self.stats()["plays"],0)
        self.assertEqual(self.stats(now=NOW+timedelta(seconds=60))["plays"],1)
        self.assertEqual(self.stats(now=NOW+timedelta(days=1))["plays"],2)

    def test_default_local_contract_and_account_switch_in_flight(self):
        self.local(1,instant())
        legacy = listening.statistics(self.path,7,NOW.timestamp())
        self.assertNotIn("coverage",legacy)
        self.assertNotIn("last_date",legacy["tracks"][0])
        self.assertEqual(legacy["top_artists"],[{"name":"Artist 1","seconds":150,"minutes":2,"plays":1}])
        self.assertEqual(listening.statistics(self.path,7,NOW.timestamp(),source="youtube")["plays"],0)
        self.rows=[song(2,date=date_of())]
        with patch.object(listening.Window,"report",side_effect=lambda *args:library._load_cache("new-account")):
            with self.assertRaisesRegex(AppError,"account changed"):
                self.stats()
