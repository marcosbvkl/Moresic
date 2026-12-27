"""Offline Discover probes. Run python tests/python/test_for_you_metrics.py for the measurements.

The held-out genre is hidden from the ranker. Several unrelated songs also
receive multiple votes and some true matches appear only once. This measures
ranking under controlled noise. It cannot predict an individual's enjoyment.
"""

from __future__ import annotations

import json
import math
import random
import statistics
import sys
import threading
import time
import unittest
from collections import defaultdict
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fake  # noqa: E402, F401  (redirect all application storage first)

from moresic import actions, for_you as feed, recommendations as rec, youtube  # noqa: E402
from moresic.core import DATA_DIR  # noqa: E402

NOW = 1_785_000_000
K = 12


def song(i, artist=None, **extra):
    return {"videoId": f"t{i}", "title": f"Piece {i}", "artists": artist or f"Band {i}",
            "seconds": 216, "available": True, **extra}


def group(*rows):
    return {"tracks": list(rows), "at": NOW-120, "requested": 45}


def profile(*liked, imported=(), **preferences):
    lists = [{"id": "LM", "title": "Likes", "tracks": list(liked)}]
    if imported:
        lists.append({"id": "many", "title": "Imported", "owned": False, "tracks": imported})
    prefs = {"hide": {}, "ratings": {}, "more": {}, **preferences}
    return rec.Profile("feed-qa", lists, DATA_DIR/"unused-discover-log", [], prefs, NOW)


def ids(data):
    return [t["videoId"] for t in data["tracks"]]


def benchmark():
    readings = defaultdict(list)
    weights = [1 / math.log2(i+2) for i in range(K)]
    for trial in range(24):
        rng = random.Random(441+trial)
        # Every holdout and distractor is by a previously unseen artist.
        pool = list(range(100, 184))
        rng.shuffle(pool)
        relevant, distractors = pool[:K], pool[K:]
        truth = {song(i)["videoId"] for i in relevant}
        familiar = [song(i) for i in range(4)]
        p = profile(*familiar, hide={"t20": song(20)})
        groups, raw = {}, []
        stations = [[] for _ in familiar]
        # The hidden genre is associated with four artists the listener
        # already likes, but their noisy stations disagree about membership.
        for n, work in enumerate(relevant):
            for i in rng.sample(range(4), 1 if n<4 else 2 if n<9 else 3):
                stations[i].append(work)
        for n, work in enumerate(distractors):
            for i in rng.sample(range(4), 3 if n==0 else 2 if n<3 else 1):
                stations[i].append(work)
        for i, anchor in enumerate(familiar):
            valid = [song(n) for n in stations[i]]
            rng.shuffle(valid)
            # A duplicated one-station candidate, an irrelevant collaboration,
            # clips, unavailable items and ignored feedback test admission.
            single = song(next(work for work in stations[i] if work in distractors[3:]))
            raw.append(valid.copy())
            valid[valid.index(single):valid.index(single)] = [single,single]
            interference = [anchor, song(12, seconds=8), song(13, episode=True),
                            song(14, explicit=True), song(15, available=False), song(16, like="DISLIKE"),
                            song(17, title="Dance (Karaoke)"), song(18), song(20),
                            song(21, people=[{"name":"Unheard"}, {"name":anchor["artists"]}])]
            groups[anchor["videoId"]] = group(*interference, *valid)
        # Give the unranked baseline the same eligibility and duplicate filters.
        merged = list(dict.fromkeys(songs[i]["videoId"] for i in range(max(map(len,raw))) for songs in raw if i<len(songs)))
        result = feed.recommend(p, groups, [song(500)], clean=True, exclude_ids=["t18"], scope="artists", limit=K)
        ranked = ids(result)
        for label, output in (("source", merged), ("discover", ranked)):
            readings[label+"_precision12"].append(sum(v in truth for v in output[:K])/K)
            readings[label+"_ndcg12"].append(sum(w for v,w in zip(output, weights) if v in truth)/sum(weights))
        rows = result["tracks"]
        readings["unfamiliar12"].append(sum(not p.known_artist(x) and x["newArtist"] and x["fresh"] for x in rows)/K)
        readings["artist_variety12"].append(len({x["artists"] for x in rows})/K)
        readings["unrelated_or_ineligible"].append(len(set(ranked)-set(merged)))
        readings["unexplained_or_wrong_evidence"].append(sum(
            not x["reason"] or {e["id"] for e in x["links"]} != {
                key for key,g in groups.items() if any(t["videoId"]==x["videoId"] for t in g["tracks"])
            } for x in rows))
    return {metric:round(statistics.mean(samples),4) for metric,samples in readings.items()}


def large_profile():
    """Instrument actual candidate scoring, with no hardware-specific pass threshold."""
    bulk = [song(i+2000, "Large import" if i<48_000 else f"Archive {i}") for i in range(50_000)]
    seeds = [song(i) for i in range(4)]
    groups = {s["videoId"]:group(s, *(song(100+i*50+j) for j in range(44))) for i,s in enumerate(seeds)}
    started = time.perf_counter()
    p = profile(*seeds, imported=bulk)
    profile_ms = round((time.perf_counter()-started)*1000,1)
    calls, durations = [], []
    offer = rec.Ranker._offer

    def count(*args,**kwargs):
        calls[-1] += 1
        return offer(*args,**kwargs)

    with patch.object(rec.Ranker,"_offer",count):
        for variation in range(3):
            calls.append(0)
            start = time.perf_counter()
            result = feed.recommend(p, groups, [], scope="artists", variation=variation, limit=36)
            durations.append((time.perf_counter()-start)*1000)
    return {"profile_ms":profile_ms, "warm_median_ms":round(statistics.median(durations),1),
            "max_offers":max(calls), "directions":len(result["directions"]), "results":len(ids(result)),
            "unique_artists":len({x["artists"] for x in result["tracks"]}),
            "unexpected_seeds":len({s["videoId"] for s in result["seeds"]} ^ set(groups))}


class DiscoverQuality(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(rec.time,"time",return_value=NOW))
        self.enterContext(patch.object(rec,"remember",lambda _: None))
        self.one = song(1, "Marina", people=[{"name":"Marina","id":"UC-one"}])
        self.p = profile(self.one)

    def test_unfamiliar_artists_with_noisy_evidence(self):
        result = benchmark()
        for suffix in ("precision12","ndcg12"):
            self.assertGreater(result["discover_"+suffix]-result["source_"+suffix],.35,result)
        self.assertEqual(result["unrelated_or_ineligible"],0)
        self.assertEqual(result["unexplained_or_wrong_evidence"],0)
        self.assertEqual(result["unfamiliar12"],1)
        self.assertEqual(result["artist_variety12"],1)

    def test_large_import_stays_bounded_and_preserves_independent_preferences(self):
        result = large_profile()
        self.assertLess(result["max_offers"],1300)
        self.assertEqual(result["unexpected_seeds"],0)
        self.assertEqual(result["results"],36)
        self.assertEqual(result["unique_artists"],36)

    def test_cold_sparse_and_expired_metadata(self):
        native = [song(3),song(4),song(5,explicit=True),song(6,seconds=2)]
        cold = feed.recommend(profile(),{},native,clean=True,scope="artists")
        self.assertCountEqual(ids(cold),["t3","t4"])
        self.assertFalse(cold["personalized"])
        self.assertTrue(all(not t["links"] for t in cold["tracks"]))
        expired = {"t1":{**group(song(9)),"at":NOW-8*rec.DAY}}
        sparse = feed.recommend(self.p, expired, [*native,song(7,"Marina")])
        self.assertTrue(sparse["partial"])
        self.assertEqual(ids(sparse),["t7"])
        self.assertTrue(sparse["tracks"][0]["links"])
        self.assertFalse(ids(feed.recommend(self.p,expired,native,scope="library")))

    def test_same_channel_renamed_and_namesakes_are_not_confused(self):
        renamed = song(2, "Renamed", people=[{"name":"Renamed","id":"UC-one"}])
        namesake = song(3, "Marina", people=[{"name":"Marina","id":"UC-two"}])
        collaboration = song(4, people=[{"name":"New"}, {"name":"Another name","id":"UC-one"}])
        self.assertTrue(self.p.known_artist(renamed))
        self.assertTrue(self.p.known_artist(collaboration))
        self.assertTrue(self.p.known_artist(song(5,"Marina – Topic")))
        self.assertFalse(self.p.known_artist(namesake))
        data = feed.recommend(self.p, {"t1":group(renamed,namesake,collaboration)}, [], scope="artists")
        self.assertEqual(ids(data),["t3"])

    def test_latest_native_explicit_flag_also_suppresses_the_starting_song(self):
        native = [{**self.one,"explicit":True},song(5)]
        result = feed.recommend(self.p,{},native,clean=True)
        self.assertFalse(result["seeds"])
        self.assertFalse(result["directions"])
        self.assertNotIn("t1",ids(result))

    def test_native_only_credits_work_for_personal_and_selected_starting_songs(self):
        renamed = song(2, "Renamed", people=[{"name":"Renamed","id":"UC-one"}])
        namesake = song(3, "Marina", people=[{"name":"Marina","id":"UC-two"}])
        for video_id in ("", "t1"):
            with self.subTest(video_id=video_id):
                result = feed.recommend(self.p, {}, [renamed,namesake], video_id=video_id)
                self.assertEqual(ids(result), ["t2"])
                row = result["tracks"][0]
                self.assertFalse(row["newArtist"])
                self.assertEqual([link["id"] for link in row["links"]], ["t1"])

    def test_clean_alternate_can_seed_a_station(self):
        p = profile({**self.one,"explicit":True}, {**self.one,"videoId":"t2"})
        result = feed.recommend(p, {}, [], clean=True)
        self.assertEqual([seed["videoId"] for seed in result["seeds"]], ["t2"])
        self.assertEqual([seed["videoId"] for seed in result["directions"]], ["t2"])

    def test_artist_credits_arriving_late_do_not_make_a_heard_id_fresh(self):
        history = [{**song(2), "artists":""}]
        p = rec.Profile("sparse", [{"id":"LM","tracks":[self.one]}], DATA_DIR/"unused-sparse-log",
                        history, {"hide":{}, "more":{}, "ratings":{}}, NOW)
        groups = {"t1":group(song(2),song(3))}
        for scope in ("fresh","artists"):
            self.assertEqual(ids(feed.recommend(p, groups, [], scope=scope)), ["t3"])

    def test_refresh_rotates_through_equally_liked_artists(self):
        p = profile(*(song(i) for i in range(1000)))
        def seeds(variation):
            data = feed.recommend(p, {}, [], variation=variation)
            return [seed["videoId"] for seed in data["seeds"]]
        first = seeds(0)
        self.assertEqual(first, seeds(0))
        self.assertEqual(len(first), feed.MAX_SEEDS)
        # Explicit refreshes can draw from outside an arbitrary top-30 cutoff.
        self.assertGreaterEqual(len({v for n in range(25) for v in seeds(n)}),50)

    def test_album_audio_wins_against_a_lyric_reupload_in_one_station(self):
        video = song(2, "Sea", title="North (Lyrics)",video=True)
        studio = song(3, "Sea", title="North")
        groups = {"t1":group(video,video,studio)}
        self.assertEqual(ids(feed.recommend(self.p,groups,[])),["t3"])

    def test_words_in_titles_are_not_inherently_version_labels(self):
        songs = [song(4,title="Under Cover of Night"),song(5,title="In the Loop"),song(6,title="Final Lesson"),
                 song(7,title="Hills (Karaoke)"),song(8,title="North (Bass Boosted)")]
        self.assertCountEqual(ids(feed.recommend(self.p,{"t1":group(*songs)},[])),["t4","t5","t6"])

    def test_version_preferences_do_not_leak_across_different_seeds(self):
        p = profile(self.one,song(2,title="A different direction (Karaoke)"))
        groups = {"t1":group(song(3,title="First (Karaoke)"),song(4)),"t2":group(song(5))}
        self.assertNotIn("t3",ids(feed.recommend(p,groups,[])))


class FirstVisit(unittest.TestCase):
    def setUp(self):
        self.yt = fake.FakeYouTube()
        self.yt.sapisid = self.id()
        fake.connect(self.yt)
        youtube.library.status()
        youtube.seen.clear()
        self.account = youtube.library.account_key
        self.enterContext(patch.object(actions, "PLAYS_FILE", DATA_DIR/(self._testMethodName+".jsonl")))

    def discover(self, **args):
        return actions.run("get_discovery", args, actions.Context())[0]

    def test_existing_home_without_eligible_songs_still_checks_explore(self):
        rec._store(self.account, "*home", [song(1, inLibrary=True)])
        self.yt.get_explore = lambda: {"trending": [fake.song(4),fake.song(5)]}
        self.assertEqual(ids(self.discover(local_only=True, scope="artists")), [])
        data = self.discover(scope="artists")
        self.assertCountEqual(ids(data), ["video000004","video000005"])
        self.assertFalse(data["personalized"])

    def test_likes_arriving_after_the_first_wait_still_start_a_station(self):
        # Simulate one late answer, with no wall-clock sleeps. The first wait
        # for the likes sample times out. It arrives alongside the Home page.
        jobs = {}
        def request(account, seed, *args, **kw):
            self.assertEqual(account, self.account)
            return jobs.setdefault(seed, threading.Event())

        def wait(ctx, events, warm, deadline=None):
            if set(jobs)=={"*likes"}:
                return
            for seed,event in jobs.items():
                if event.is_set():
                    continue
                rows = {"*likes":[song(1)], "*home":[song(8)],
                        "*explore":[song(9)], "t1":[song(1),song(2)]}
                rec._store(self.account, seed, rows.get(seed, []), requested=45)
                event.set()

        with patch.object(rec,"_request",side_effect=request), patch.object(rec,"_wait",side_effect=wait):
            data = self.discover()
        self.assertEqual(ids(data), ["t2"])
        self.assertTrue(data["personalized"])
        self.assertFalse(data["pending"])
        self.assertFalse(data["partial"])
        self.assertEqual([s["videoId"] for s in data["seeds"]], ["t1"])

    def test_a_first_listen_arriving_during_home_load_also_gets_its_neighbors(self):
        youtube.library.tracks("LM")  # An empty library, no pending sample.
        def home(limit):
            actions.run("log_play", {"video_id":"t1","title":"Piece 1","artists":"Artist 1",
                                     "length":210,"seconds":180}, actions.Context())
            return [{"contents":[fake.song(8, artists=[{"name":"Unrelated"}])]}]
        self.yt.get_home = home
        self.yt.get_explore = lambda: {}
        self.yt.get_watch_playlist = lambda **kw: {"tracks":[fake.song(2)]}
        data = self.discover()
        self.assertEqual(ids(data), ["video000002"])
        self.assertEqual([seed["videoId"] for seed in data["seeds"]], ["t1"])


if __name__=="__main__":
    with patch.object(rec.time,"time",return_value=NOW), patch.object(rec,"remember",lambda _:None):
        print(json.dumps({"noisy_stations":benchmark(),"large_profile":large_profile()},indent=2))
    unittest.main()
