"""Offline recommendation regression benchmark. Run 'python tests/python/test_discovery_metrics.py'.

Four artificial music scenes each have eight artists. In every trial we hold
out a new recording per artist, train on distinct earlier recordings, and
present the same shuffled catalogue to personalized and cold-start rankers.
Artist names are opaque to the engine. This measures recovery of planted
preferences and playlist links, not real-world relevance or audio similarity.
"""

import json
import math
import random
import statistics
import sys
import tempfile
import unittest
from collections import defaultdict
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fake  # noqa: E402,F401  (redirect any application files before first import)

from moresic import recommendations as rec  # noqa: E402

NOW = 1_785_000_000
SIZE = 8


def song(artist, recording, **extra):
    index = artist*100 + recording
    return {"videoId": f"v{index}", "title": f"Work {index}", "artists": f"Band {artist}",
            "albumId": f"album{index}", "seconds": 200, "available": True, **extra}


def precision(tracks, relevant):
    return sum(t["videoId"] in relevant for t in tracks[:SIZE]) / SIZE


def ndcg(tracks, relevant):
    weights = [1 / math.log2(i+2) for i in range(SIZE)]
    return sum(w for t, w in zip(tracks, weights) if t["videoId"] in relevant) / sum(weights)


def evaluate():
    observations = defaultdict(list)
    artists = list(range(4 * SIZE))
    random.Random(91).shuffle(artists)
    scenes = [artists[i:i+SIZE] for i in range(0, len(artists), SIZE)]
    with tempfile.TemporaryDirectory() as tmp, patch.object(rec.time, "time", return_value=NOW), \
            patch.object(rec, "remember", lambda _: None):
        log = Path(tmp) / "synthetic.jsonl"
        for trial in range(32):
            favored, neighbors = scenes[trial % 4], scenes[(trial+1) % 4]
            seed = song(90, 1)
            earlier = [song(a, 1, like="LIKE" if i % 2 == 0 else "INDIFFERENT") for i, a in enumerate(favored)]
            shared = [seed, *[song(a, 1) for a in neighbors]]
            playlists = [{"id": "P", "title": "Favorites", "owned": True, "tracks": earlier},
                         {"id": "Q", "title": "Session", "owned": True, "tracks": shared}]
            log.write_text("".join(json.dumps({**t, "at": NOW-(i+4)*rec.DAY, "seconds": 195, "length": 200})+"\n"
                                   for i, t in enumerate(earlier)), encoding="utf-8")
            hidden, disliked = song(favored[0], 12), song(favored[1], 14)
            prefs = {"hide": {hidden["videoId"]: hidden}, "more": {},
                     "ratings": {disliked["videoId"]: {**disliked, "like": "DISLIKE", "at": NOW}}}
            warm = rec.Profile("offline", playlists, log, [], prefs, NOW)
            cold = rec.Profile("offline", [], Path(tmp)/"missing", [], prefs, NOW)
            held = [song(a, 2) for a in artists]
            favorites = {song(a, 2)["videoId"] for a in favored}
            session = {song(a, 2)["videoId"] for a in neighbors}
            clean = {t["videoId"] for t in held}
            # Every group of four listeners sees the same source ordering.
            rng = random.Random(311+trial//4)
            rng.shuffle(held)
            positions = rng.sample(held, 8)
            # Some lyric uploads arrive much earlier than the corresponding original.
            edits = [{**t, "video": True, "videoId": "alt"+t["videoId"], "title": t["title"]+" (Lyrics)"}
                     for t in positions]
            forbidden = [hidden, {**disliked, "like": "INDIFFERENT"},
                         {**disliked, "title": disliked["title"]+" (Live)", "videoId": "disliked-alt"},
                         song(50, 4, episode=True), song(51, 6, available=False), song(52, 2, explicit=True)]
            candidates = [*edits, *forbidden[:2], *held, *forbidden[2:]]

            def rank(profile, mode="mix", seeded=False, local=False):
                r = rec.Ranker(profile, mode, video_id=seed["videoId"] if seeded else "", clean=True)
                if seeded:
                    r.choose_seeds()
                if local:
                    r.local()
                r.add(candidates, "radio")
                return r.take(100)

            neutral, personal = rank(cold), rank(warm)
            station = rank(warm, seeded=True)
            for name, order in (("cold", neutral), ("personal", personal)):
                observations[name+"_precision8"].append(precision(order, favorites))
                observations[name+"_ndcg8"].append(ndcg(order, favorites))
            observations["unseeded_neighbors8"].append(precision(personal, session))
            observations["seeded_neighbors8"].append(precision(station, session))
            for mode in ("mix", "discover", "familiar"):
                order = rank(warm, mode, local=True)
                known_ids = set(warm.songs)
                observations[mode+"_fresh12"].append(sum(t["videoId"] not in known_ids for t in order[:12])/12)
                observations["artist_variety12"].append(len({t["artists"] for t in order[:12]})/12)
                observations["adjacent_repeats12"].append(sum(a["artists"] == b["artists"] for a,b in zip(order[:11],order[1:12])))
            blocked = {f["videoId"] for f in forbidden}
            titles = {t["title"] for t in held}
            for order in (neutral, personal, station):
                returned = {t["title"].removesuffix(" (Lyrics)") for t in order}
                observations["catalogue_coverage"].append(len(returned & titles)/len(clean))
                observations["duplicate_works"].append(len(order)-len(returned))
                observations["forbidden"].append(sum(t["videoId"] in blocked for t in order))
                ids = {t["videoId"] for t in order}
                observations["original_wins"].append(sum(t["videoId"] in ids for t in positions)/len(positions))
    return {metric: statistics.mean(samples) for metric, samples in observations.items()}


class RankingEvaluation(unittest.TestCase):
    def test_held_out_music(self):
        scores = evaluate()
        self.assertGreater(scores["personal_precision8"] - scores["cold_precision8"], 0.35)
        self.assertGreater(scores["personal_ndcg8"] - scores["cold_ndcg8"], 0.35)
        self.assertGreater(scores["seeded_neighbors8"] - scores["unseeded_neighbors8"], 0.20)
        self.assertGreater(scores["discover_fresh12"], 0.85)
        self.assertLess(scores["familiar_fresh12"], 0.15)
        self.assertTrue(0.25 < scores["mix_fresh12"] < 0.80)
        self.assertGreater(scores["artist_variety12"], 0.8)
        self.assertEqual(scores["adjacent_repeats12"], 0)
        self.assertGreater(scores["original_wins"], 0.95)
        self.assertEqual(scores["catalogue_coverage"], 1)
        self.assertEqual(scores["duplicate_works"], 0)
        self.assertEqual(scores["forbidden"], 0)


if __name__ == "__main__":
    print(json.dumps({k: round(v, 4) for k,v in evaluate().items()}, indent=2))
    unittest.main()
