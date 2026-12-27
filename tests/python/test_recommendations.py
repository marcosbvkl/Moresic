"""Offline tests for recommendation quality, account isolation and the public actions."""

import json
import sys
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import FakeAI, FakeYouTube, connect, song  # noqa: E402  (redirect the app to a scratch folder first)

from moresic import actions, agent, ai, collection, recommendations as discovery, youtube  # noqa: E402
from moresic.actions import Context, run  # noqa: E402
from moresic.cache import DAY, HOUR, pages  # noqa: E402
from moresic.core import AppError, Cancelled, DATA_DIR  # noqa: E402
from moresic.youtube import library, track  # noqa: E402


def do(name, **args):
    return run(name, args, Context())[0]


def item(n, artist=None, **extra):
    return song(n, artists=[{"name": artist or f"Artist {n}", "id": f"UC{artist or n}"}], **extra)


def vid(n):
    return f"video{n:06d}"


def ids(data):
    return [t["videoId"] for t in data["tracks"]]


class Catalogue(FakeYouTube):
    """Only synthetic metadata. No fallback to a real YouTube Music client."""

    def __init__(self):
        super().__init__()
        self.stations, self.home, self.trending, self.related, self.reads = {}, [], [], [], []

    def get_watch_playlist(self, videoId=None, playlistId=None, limit=25, **_):
        self.reads.append(("radio", videoId, limit))
        return {"tracks": self.stations.get(videoId, [])[:limit], "related": "related" if self.related else ""}

    def get_song_related(self, _):
        return self.related

    def get_home(self, limit=5):
        self.reads.append(("home", limit))
        return [{"title": "Home", "contents": self.home}]

    def get_explore(self):
        self.reads.append(("explore",))
        return {"trending": {"items": self.trending}}


class Recommendations(unittest.TestCase):
    def setUp(self):
        self.yt = Catalogue()
        self.yt.sapisid = self.id()
        connect(self.yt)
        library.signed_in()
        self.log = DATA_DIR / f"listens-{self._testMethodName}.jsonl"
        self.enterContext(patch.object(actions, "PLAYS_FILE", self.log))
        youtube.seen.clear()

    def playlist(self, songs, name="In rotation"):
        key = self.yt.make(name, songs)
        library.playlists(refresh=True)
        library.tracks(key)
        return key

    def save(self, op, tracks=(), **kw):
        account = library.account_key
        files = [{**track(t), "albumId": "", "thumb": ""} for t in tracks]
        payload = collection.Change(profile=collection.profile(account), op=op, tracks=files, **kw)
        return collection.change(account, payload)["items"]

    def listen(self, n, artist, age, heard=190, length=200, **extra):
        row = {"at": time.time() - age, "videoId": vid(n), "title": f"Song {n}", "artists": artist,
               "seconds": heard, "length": length, **extra}
        self.log.parent.mkdir(exist_ok=True, parents=True)
        with self.log.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")

    def test_no_profile_cold_start_and_offline_cache(self):
        self.yt.home = [item(1), item(2)]
        self.yt.trending = [item(2), item(3), item(4, isAvailable=False), item(5, videoType="MUSIC_VIDEO_TYPE_PODCAST_EPISODE")]
        self.assertFalse(do("get_recommendations", local_only=True)["tracks"])
        self.assertEqual(self.yt.reads, [])
        result = do("get_recommendations")
        self.assertFalse(result["personalized"])
        self.assertCountEqual(ids(result), [vid(1), vid(2), vid(3)])
        self.assertEqual(len(self.yt.reads), 2)
        self.assertTrue(all(t["fresh"] and t["reason"] for t in result["tracks"]))
        youtube.seen.clear()
        with patch.object(library, "read", side_effect=AssertionError("offline")):
            self.assertEqual(do("get_recommendations", local_only=True), result)
        self.assertTrue(library.known_track(vid(3)))

    def test_signed_out_first_open_needs_no_private_metadata(self):
        library.forget_everything()
        self.yt.trending = [item(1), item(2)]
        with patch.object(library, "signed_in", side_effect=AppError("Guest")), \
             patch.object(self.yt, "get_playlist", side_effect=AssertionError("private playlist")), \
             patch.object(self.yt, "get_history", side_effect=AssertionError("private history")):
            result = do("get_recommendations")
            self.assertCountEqual(ids(result), [vid(1), vid(2)])
            self.assertFalse(result["personalized"])
            self.assertEqual(len(self.yt.reads), 2)
            self.assertFalse(self.yt.calls)

    def test_cold_start_before_app_status_uses_the_right_account(self):
        self.yt.trending = [item(2)]
        account = library.account_key
        connect(self.yt)
        self.assertFalse(library.account_key)
        with patch.object(library, "signed_in", side_effect=AssertionError("local only")):
            self.assertFalse(do("get_recommendations", local_only=True)["tracks"])
        self.assertEqual(ids(do("get_recommendations")), [vid(2)])
        self.assertEqual(library.account_key, account)
        self.assertEqual(ids(do("get_recommendations", local_only=True)), [vid(2)])

    def test_verified_first_launch_samples_likes_without_poisoning_library_cache(self):
        self.yt.liked = [item(i) for i in range(100)]
        library.status()
        with patch.object(self.yt, "get_playlist", wraps=self.yt.get_playlist) as request:
            out = do("get_recommendations", limit=100)
            request.assert_called_once_with("LM", limit=25)
        self.assertTrue(out["personalized"])
        self.assertEqual(len(out["tracks"]), 25)
        self.assertTrue(all(t.get("like") == "LIKE" for t in out["tracks"]))
        self.assertFalse(library.is_cached("LM"))
        self.assertEqual(len(library.tracks("LM")["tracks"]), 100)
        self.assertEqual(len(ids(do("get_recommendations", limit=100, local_only=True))), 100)

    def test_first_like_enables_neighbors_in_the_same_time_budget(self):
        self.yt.liked = [item(1)]
        self.yt.stations[vid(1)] = [item(1), item(2)]
        library.status()
        with patch.object(discovery, "_wait", wraps=discovery._wait) as wait:
            out = do("get_recommendations")
        self.assertCountEqual(ids(out), [vid(1), vid(2)])
        self.assertEqual(self.yt.reads.count(("radio", vid(1), 25)), 1)
        self.assertEqual(wait.call_count, 2)
        self.assertEqual(wait.call_args_list[0].args[-1], wait.call_args_list[1].args[-1])

    def test_new_heard_song_during_home_load_can_start_a_station(self):
        self.yt.home = [item(8)]
        self.yt.stations[vid(1)] = [item(1), item(2)]
        original = self.yt.get_home

        def receiving_history(limit):
            self.listen(1, "First listen", 10)
            return original(limit)

        self.yt.get_home = receiving_history
        out = do("get_recommendations")
        self.assertEqual([s["videoId"] for s in out["seeds"]], [vid(1)])
        self.assertIn(vid(2), ids(out))
        self.assertNotEqual(ids(out)[0], vid(1))

    def test_first_launch_empty_likes_and_card_only_explore_still_uses_home(self):
        self.yt.home = [item(8), item(9)]
        self.yt.trending = [{"title": "A card", "browseId": "UC001"}]
        library.status()
        self.assertCountEqual(ids(do("get_recommendations")), [vid(8), vid(9)])
        self.assertEqual(len(self.yt.reads), 2)

    def test_opening_home_and_discovery_share_one_home_request(self):
        self.yt.home, self.yt.trending = [item(1)], [item(2)]
        entered, release = threading.Event(), threading.Event()
        original = self.yt.get_home

        def waiting_home(limit):
            entered.set()
            release.wait(timeout=3)
            return original(limit)

        def explore():
            release.set()
            return {"trending": self.yt.trending}

        self.yt.get_home, self.yt.get_explore = waiting_home, explore
        with ThreadPoolExecutor(1) as pool:
            opening = pool.submit(do, "get_home", shelves=12)
            self.assertTrue(entered.wait(timeout=3))
            self.assertFalse(ids(do("get_recommendations", local_only=True)))
            mix = do("get_recommendations")
            self.assertTrue(opening.result()["shelves"])
        self.assertCountEqual(ids(mix), [vid(1), vid(2)])
        self.assertEqual(self.yt.reads, [("home", 12)])

    def test_existing_home_and_history_pages_avoid_network(self):
        account = library.account_key
        pages.put(pages.key(account, "get_home", {"shelves": 12}), "get_home",
                  {"shelves": [{"items": [track(item(1)), {"kind": "album"}]}]})
        pages.put(pages.key(account, "get_history", {}), "get_history", {"tracks": [track(item(2))]})
        out = do("get_recommendations", local_only=True)
        self.assertTrue(out["personalized"])
        self.assertCountEqual(ids(out), [vid(1), vid(2)])
        self.assertEqual(out["seeds"][0]["videoId"], vid(2))
        self.assertEqual(self.yt.reads, [])

    def test_incoming_metadata_revises_existing_history_and_sampled_like_ids(self):
        account = library.account_key

        def update(explicit):
            pages.put(pages.key(account, "get_history", {}), "get_history",
                      {"tracks": [track(item(18, "History", isExplicit=explicit))]})
            discovery._store(account, "*likes", [track(item(19, "Liked", isExplicit=explicit))])

        update(False)
        self.assertCountEqual(ids(do("get_recommendations", clean=True, local_only=True)), [vid(18), vid(19)])
        update(True)
        self.assertFalse(ids(do("get_recommendations", clean=True, local_only=True)))
        self.assertFalse(do("get_discovery", clean=True, local_only=True)["seeds"])
        self.assertCountEqual(ids(do("get_recommendations", local_only=True)), [vid(18), vid(19)])
        self.assertFalse(self.yt.reads)

    def test_stable_for_a_day_refresh_changes_results_and_limits_are_bounded(self):
        self.playlist([item(i) for i in range(200)])
        mix = do("get_recommendations", local_only=True)
        self.assertEqual(len(ids(mix)), 24)
        self.assertEqual(do("get_recommendations", local_only=True), mix)
        other = do("get_recommendations", local_only=True, variation=1)
        self.assertGreater(len(set(ids(other)) - set(ids(mix))), 8)
        self.assertEqual(len(ids(do("get_recommendations", local_only=True, limit=1000))), 100)
        self.assertEqual(len(ids(do("get_recommendations", local_only=True, limit=-5))), 1)
        with self.assertRaises(AppError):
            do("get_recommendations", mode="wrong")

    def test_mix_has_both_discoveries_and_favorites(self):
        self.playlist([item(i) for i in range(1, 17)])
        self.yt.stations[vid(1)] = [item(1), *[item(i) for i in range(101, 121)]]
        options = {"video_id": vid(1), "limit": 12}
        mixed = do("get_recommendations", **options)
        discover = do("get_recommendations", mode="discover", **options)
        familiar = do("get_recommendations", mode="familiar", **options)
        self.assertTrue(all(t["fresh"] for t in discover["tracks"]))
        self.assertFalse(any(t["fresh"] for t in familiar["tracks"]))
        self.assertTrue(4 <= sum(t["fresh"] for t in mixed["tracks"]) <= 9)
        self.assertEqual(len(self.yt.reads), 1)
        self.assertNotIn(vid(1), ids(mixed))
        self.assertEqual(len(ids(discover)), 12)
        self.assertEqual(do("get_recommendations", mode="discover", **options), discover)

    def test_new_work_by_artist_in_seed_playlist_ranks_above_unrelated(self):
        self.playlist([item(1), item(2, "Neighbor")], "Hand-picked")
        self.yt.stations[vid(1)] = [item(1), item(3), item(4, "Neighbor")]
        out = do("get_recommendations", video_id=vid(1), exclude_ids=[vid(1)], limit=2)
        self.assertEqual(ids(out)[0], vid(4))
        self.assertIn("Song 1", out["tracks"][0]["reason"])

    def test_seeded_mix_never_fills_with_unrelated_likes_and_hits(self):
        self.playlist([item(1, "Seed"), item(2, "Neighbor")])
        self.yt.liked = [item(20, "Unrelated", album=None)]
        library.tracks("LM")
        self.yt.home = [item(3, "Seed"), item(4, "Neighbor"), item(5, "Hit", album=None)]
        do("get_home")
        self.yt.stations[vid(1)] = [item(1, "Seed"), item(8, "Station")]
        for mode in ("familiar", "mix", "discover"):
            mix = do("get_recommendations", video_id=vid(1), mode=mode)
            self.assertCountEqual(ids(mix), [vid(i) for i in (2, 3, 4, 8)])
        self.assertFalse(ids(do("get_recommendations", video_id="unknown", local_only=True)))

    def test_seeded_mix_uses_channel_identity_before_similar_artist_names(self):
        self.playlist([song(1, artists=[{"name":"Harbor","id":"first"}])])
        self.yt.home = [song(2, artists=[{"name":"Other name","id":"first"}]),
                        song(3, artists=[{"name":"Harbor","id":"second"}])]
        do("get_home")
        self.assertEqual(ids(do("get_recommendations",video_id=vid(1),local_only=True)), [vid(2)])

    def test_guest_credit_explanation_uses_the_matching_artist(self):
        self.playlist([song(1, artists=[{"name":"Harbor","id":"first"}])])
        self.yt.home = [song(2, artists=[{"name":"Harbor","id":"second"},
                                        {"name":"New name","id":"first"}])]
        do("get_home")
        data = do("get_recommendations", video_id=vid(1), local_only=True)
        self.assertEqual(ids(data), [vid(2)])
        self.assertEqual(data["tracks"][0]["reason"], "More from New name")

    def test_duplicate_ids_across_sources_cannot_enter_twice_with_different_credits(self):
        self.yt.home = [item(3, "Original credits")]
        self.yt.trending = [item(3, "Video credits", title="Another title"), item(5)]
        self.assertCountEqual(ids(do("get_recommendations")), [vid(3), vid(5)])

    def test_single_excluded_favorite_can_still_guide_personal_discovery(self):
        self.playlist([item(1)])
        self.yt.stations[vid(1)] = [item(1), item(2)]
        self.assertEqual(ids(do("get_recommendations", exclude_ids=[vid(1)])), [vid(2)])
        do("recommendation_feedback", video_id=vid(1), signal="hide")
        self.assertEqual(ids(do("get_recommendations", local_only=True)), [])

    def test_session_seeds_respond_to_completions_likes_and_artist_feedback(self):
        self.listen(1, "Finished", 4 * DAY, heard=200)
        self.listen(2, "Interrupted", 4 * DAY, heard=31)
        self.yt.liked = [item(3, "Likes")]
        library.tracks("LM")
        before = do("get_recommendations", local_only=True)
        self.assertCountEqual([s["videoId"] for s in before["seeds"]], [vid(1), vid(3)])
        do("recommendation_feedback", video_id=vid(4), title="Song 4", artists="Requested", signal="more")
        after = do("get_recommendations", local_only=True)
        self.assertEqual(after["seeds"][0]["videoId"], vid(4))
        self.assertEqual(next(t for t in after["tracks"] if t["videoId"] == vid(4))["feedback"], "more")
        self.assertEqual(self.yt.calls, [])

    def test_local_listens_suppress_very_recent_repeats_and_keep_duration_separate(self):
        self.listen(1, "One", 2 * DAY, heard=110, length=123)
        self.listen(2, "Two", 2 * HOUR, heard=140)
        do("log_play", video_id=vid(3), title="Song 3", artists="Three", seconds=135, length=144)
        out = do("get_recommendations", local_only=True)
        self.assertEqual(ids(out), [vid(1), vid(2), vid(3)])
        self.assertEqual(out["tracks"][0]["seconds"], 123)
        self.assertEqual(out["tracks"][2]["seconds"], 144)
        self.assertEqual(do("get_listening_stats")["plays"], 3)

    def test_hidden_and_disliked_songs_also_suppress_other_versions(self):
        self.playlist([item(1, "Café", title="Blue"), item(2, "Cafe", title="Blue (Official Audio)"),
                       item(3, "Other", title="Blue"), item(4, "Cafe", title="Blue - 2024 Remaster"),
                       item(5, likeStatus="DISLIKE"), item(6, isAvailable=False)])
        do("recommendation_feedback", video_id=vid(1), signal="hide")
        out = do("get_recommendations", local_only=True)
        self.assertEqual(ids(out), [vid(3)])
        self.assertEqual(out["hidden"], 1)
        self.assertEqual(self.yt.calls, [])
        do("recommendation_feedback", video_id=vid(1), signal="undo")
        self.assertEqual(len(ids(do("get_recommendations", local_only=True))), 2)

    def test_multilingual_editions_match_without_merging_distinct_works(self):
        lead = discovery._artist("Lúz — Topic")
        self.assertEqual(lead, discovery._artist("LuzVEVO"))
        self.assertEqual(lead, "luz")
        key = discovery._recording("Bríllo", lead)
        for title in ("Luz – Brillo (Ao Vivo)", "Brillo - En vivo", "Brillo (Vídeo Oficial)",
                      "Brillo [Acústica]", "【MV】Brillo", "Brillo（カラオケ）",
                      "Brillo [뮤직비디오]", "Brillo - 1999 Remaster", "Brillo (feat. B)"):
            self.assertEqual(discovery._recording(title, lead), key, title)
        for title in ("Brillo - Live and Learn", "Brillo (Cover Me)", "Brillo (1989)", "Brillo Part 2"):
            self.assertNotEqual(discovery._recording(title, lead), key, title)
        for a, b in (("か", "が"), ("发", "友"), ("मन", "मान")):
            self.assertNotEqual(discovery._recording(a, lead), discovery._recording(b, lead))
            self.assertNotEqual(discovery._artist(a), discovery._artist(b))
        self.assertEqual(discovery._edition("Under Cover of Night", lead)[1], "")

    def test_live_seed_prefers_live_recording_when_both_are_available(self):
        self.yt.stations[vid(1)] = [item(1, "Artist", title="Title (Ao Vivo)"), item(2, "Band", title="One"),
                                    item(3, "Band", title="One (En vivo)")]
        self.assertEqual(ids(do("get_radio", video_id=vid(1))), [vid(1), vid(3)])

    def test_huge_artist_import_cannot_push_all_other_artists_out_of_a_mix(self):
        self.playlist([*[item(n, "Discography") for n in range(10_000)],
                       *[item(10_000+n) for n in range(22)]])
        out = do("get_recommendations", local_only=True, limit=12)
        self.assertGreaterEqual(len({t["artists"] for t in out["tracks"]}), 10)
        self.assertLessEqual(discovery.profile(self.log).artists["discography"], 1.0)

    def test_dislike_overrides_ambiguous_watch_metadata_and_can_be_cleared(self):
        self.playlist([item(1), item(2), item(3)])
        self.yt.stations[vid(1)] = [item(1), item(2, likeStatus="INDIFFERENT"), item(3)]
        do("rate_songs", video_ids=[vid(2)], rating="dislike")
        self.assertEqual(ids(do("get_radio", video_id=vid(1))), [vid(1), vid(3)])
        do("rate_songs", video_ids=[vid(2)], rating="none")
        self.assertIn(vid(2), ids(do("get_radio", video_id=vid(1))))

    def test_partial_rating_failure_only_changes_confirmed_songs(self):
        self.playlist([item(1), item(2), item(3)])
        account = library.account_key
        key = pages.key(account, "get_home", {})
        pages.put(key, "get_home", {"shelves": []})
        self.yt.refuse_after = 1
        with self.assertRaises(AppError):
            do("rate_songs", video_ids=[vid(1), vid(2), vid(3)], rating="dislike")
        self.assertIsNone(pages.get(key))
        self.assertCountEqual(ids(do("get_recommendations", local_only=True)), [vid(2), vid(3)])

    def test_native_home_hides_versions_and_preserves_cards(self):
        self.yt.home = [item(1, "AZ", title="Song"), item(2, "AZ", title="Song (feat. B)"),
                        {"title": "Artist", "browseId": "UC001"}]
        account = library.account_key
        key = pages.key(account, "get_home", {})
        pages.put(key, "get_home", do("get_home"))
        do("recommendation_feedback", video_id=vid(1), signal="hide")
        self.assertIsNone(pages.get(key))
        home = do("get_home")["shelves"][0]["items"]
        self.assertEqual([t.get("kind") for t in home], ["artist"])
        do("recommendation_feedback", video_id=vid(1), signal="undo")
        self.assertEqual(len(do("get_home")["shelves"][0]["items"]), 3)

    def test_home_and_mix_reflect_newer_local_ratings_and_feedback(self):
        self.yt.home = [item(1, likeStatus="INDIFFERENT")]
        do("get_home")
        do("rate_songs", video_ids=[vid(1)], rating="like")
        do("recommendation_feedback", video_id=vid(1), signal="more")
        home = do("get_home")["shelves"][0]["items"][0]
        mix = do("get_recommendations", local_only=True)["tracks"][0]
        for t in (home, mix):
            self.assertEqual((t["like"], t["feedback"]), ("LIKE", "more"))
        do("rate_songs", video_ids=[vid(1)], rating="dislike")
        self.assertFalse(do("get_home")["shelves"])
        self.assertFalse(do("get_recommendations", local_only=True)["tracks"])

    def test_rapid_feedback_flips_ignore_coarse_file_timestamps(self):
        self.playlist([item(1)])
        with patch.object(discovery, "_stamp", return_value=(1, 1)):
            for signal in ("more", "hide", "more", "undo"):
                do("recommendation_feedback", video_id=vid(1), signal=signal)
                result = do("get_recommendations", local_only=True)
                self.assertEqual(result["hidden"], int(signal == "hide"))
                if signal == "hide":
                    self.assertFalse(result["tracks"])
                else:
                    self.assertEqual(result["tracks"][0]["feedback"], "more" if signal == "more" else "")

    def test_liked_music_playlist_edits_keep_other_preferences_and_refresh_hearts(self):
        self.yt.liked = [item(1), item(2)]
        library.tracks("LM")
        track(item(3))
        do("add_to_playlist", playlist_id="LM", video_ids=[vid(3)])
        self.assertFalse(library.is_cached("LM"))
        self.assertCountEqual(ids(do("get_recommendations", local_only=True)), [vid(1), vid(2), vid(3)])
        do("remove_from_playlist", playlist_id="LM", set_video_ids=[vid(3)])
        out = do("get_recommendations", local_only=True)
        self.assertCountEqual(ids(out), [vid(1), vid(2)])
        self.assertTrue(all(t["like"] == "LIKE" for t in out["tracks"]))
        self.assertEqual(discovery.profile(self.log).ratings[vid(3)], "INDIFFERENT")

    def test_clean_filters_explicit_metadata_before_ranking_radio_and_local_mix(self):
        self.yt.stations[vid(1)] = [item(1, isExplicit=True), item(2, isExplicit=True), item(3)]
        radio = do("get_radio", video_id=vid(1), clean=True)
        self.assertEqual(ids(radio), [vid(1), vid(3)])  # first song explicitly chosen
        self.assertEqual(ids(do("get_radio", video_id=vid(1), exclude_ids=[vid(1)], clean=True)), [vid(3)])
        do("log_play", video_id=vid(4), title="Song 4", artists="Band 4", seconds=120, explicit=True)
        do("recommendation_feedback", video_id=vid(5), title="Song 5", artists="Band 5", signal="more", explicit=True)
        mix = do("get_recommendations", video_id=vid(1), clean=True, local_only=True)
        self.assertEqual(ids(mix), [vid(3)])
        self.assertCountEqual(ids(do("get_recommendations", video_id=vid(1), local_only=True)), [vid(2), vid(3)])
        self.assertCountEqual(ids(do("get_recommendations", local_only=True)), [vid(4), vid(5)])
        self.assertFalse(ids(do("get_recommendations", local_only=True, clean=True)))

    def test_feedback_is_reversible_private_and_contains_no_playlist_or_account_tokens(self):
        self.playlist([item(1, feedbackTokens={"add": "not for saving"})])
        do("recommendation_feedback", video_id=vid(1), signal="more")
        data = do("get_recommendation_feedback")
        self.assertEqual(data["more"][0]["videoId"], vid(1))
        self.assertNotIn("setVideoId", data["more"][0])
        self.assertNotIn("tokens", data["more"][0])
        do("recommendation_feedback", video_id=vid(1), signal="hide")
        youtube.seen.clear()
        data = do("get_recommendation_feedback")
        self.assertEqual(len(data["hidden"]), 1)
        self.assertFalse(data["more"])
        do("log_play", video_id=vid(1), seconds=135)
        library._load_cache("another-test-account")
        self.assertEqual(do("get_recommendation_feedback"), {"hidden": [], "more": [], "hidden_artists": []})
        self.assertFalse(do("get_recommendations", local_only=True)["tracks"])

    def test_listen_later_and_bookmarks_are_weak_signals_and_never_invent_plays(self):
        self.assertFalse(ids(do("get_recommendations", local_only=True)))
        self.save("save", [item(i) for i in range(11, 30)], kind="session", name="Automatic picks")
        self.assertFalse(ids(do("get_recommendations", local_only=True)))
        self.save("add", [item(1), item(2), item(3, isExplicit=True)])
        out = do("get_recommendations", local_only=True, clean=True)
        self.assertCountEqual(ids(out), [vid(1), vid(2)])
        self.assertTrue(all(t["reason"] == "Saved to Listen later" for t in out["tracks"]))
        later = discovery.profile(self.log).songs[vid(1)].weight
        first = self.save("bookmark", [item(1)], kind="moment", name="First")[0]
        bookmarked = discovery.profile(self.log).songs[vid(1)].weight
        second = self.save("bookmark", [item(1)], kind="moment", name="Second")[0]
        p = discovery.profile(self.log)
        self.assertTrue(0 < later < bookmarked < 1)
        self.assertEqual(p.songs[vid(1)].weight, bookmarked)
        self.assertFalse(p.songs[vid(1)].plays or p.songs[vid(1)].liked)
        self.assertFalse(do("get_listening_stats")["plays"])
        self.assertFalse(self.yt.calls)
        self.assertFalse(self.yt.reads)
        do("recommendation_feedback", signal="hide", video_id=vid(1))
        self.assertCountEqual(ids(do("get_recommendations", local_only=True)), [vid(2), vid(3)])
        do("recommendation_feedback", signal="undo", video_id=vid(1))
        for entry in (first, second):
            self.save("remove", kind="moment", id=entry["id"])
        self.assertEqual(discovery.profile(self.log).songs[vid(1)].weight, later)
        for n in (1, 2, 3):
            self.save("remove", kind="later", id=vid(n))
        self.assertFalse(ids(do("get_recommendations", local_only=True)))

    def test_passive_saves_cannot_overwhelm_direct_signals_and_are_private(self):
        self.save("add", [item(i, "Saved discography") for i in range(100)])
        self.save("bookmark", [item(101, "Guest")], kind="moment")
        do("recommendation_feedback", video_id=vid(209), title="Requested", artists="My choice", signal="more")
        p = discovery.profile(self.log)
        self.assertLess(p.artists["saved discography"], p.artists["my choice"])
        self.assertEqual(do("get_recommendations", local_only=True)["seeds"][0]["videoId"], vid(209))
        library._load_cache("alternate-test-account")
        self.assertFalse(ids(do("get_recommendations", local_only=True)))

    def test_artist_controls_are_reversible_account_local_and_respect_every_credit(self):
        muted = {"name": "Lúz", "id": "UC-muted"}
        renamed = {"name": "Different Name", "id": "UC-muted"}
        other = {"name": "Lúz", "id": "UC-homonym"}
        self.yt.home = [
            song(1, artists=[muted]), song(2, artists=[{"name":"Lead", "id":"UC-main"}, renamed]),
            song(3, artists=[other]), song(4, artists=[{"name":"Lúz — Topic"}]),
            song(5, artists=[{"name":"Luz"}]), item(6),
            {"title":"Lúz", "browseId":"UC-muted"}, {"title":"Lúz", "browseId":"UC-homonym"},
        ]
        self.playlist(self.yt.home[:6])
        self.yt.stations[vid(6)] = self.yt.home[:6]
        self.yt.related = [{"title":"Related", "contents":self.yt.home}]
        do("log_play", video_id=vid(3), seconds=120, length=180)
        do("recommendation_feedback", signal="more", video_id=vid(2))
        do("get_home")
        response = do("recommendation_feedback", signal="hide_artist", artist="Lúz", artist_id="UC-muted")
        self.assertEqual(response["hidden_artists"], 1)
        self.assertEqual(do("get_recommendation_feedback")["hidden_artists"], [muted])
        self.assertCountEqual(ids(do("get_recommendations", local_only=True)), [vid(3),vid(5),vid(6)])
        self.assertCountEqual(ids(do("get_radio",video_id=vid(6),exclude_ids=[vid(6)])), [vid(3),vid(5)])
        home = do("get_home")["shelves"][0]["items"]
        self.assertCountEqual([t.get("videoId") or t.get("id") for t in home], [vid(3),vid(5),vid(6),"UC-homonym"])
        related = do("get_related",video_id=vid(6))["shelves"][0]["items"]
        self.assertCountEqual([t.get("videoId") or t.get("id") for t in related], [vid(3),vid(5),"UC-homonym"])
        self.assertEqual(self.yt.calls, [])
        do("recommendation_feedback", signal="undo_artist", artist="Lúz", artist_id="UC-muted")
        self.assertCountEqual(ids(do("get_recommendations",local_only=True)), [vid(i) for i in range(1,7)])
        do("recommendation_feedback",signal="hide_artist",artist="  LÚZ   –  topic ")
        self.assertTrue(discovery.profile(self.log).artist_hidden(track(self.yt.home[2])))
        library._load_cache("other-private-account")
        self.assertFalse(do("get_recommendation_feedback")["hidden_artists"])
        self.assertFalse(discovery.profile(self.log).artist_hidden(track(self.yt.home[2])))

    def test_artist_name_fallback_requires_a_whole_conservative_credit(self):
        with self.assertRaises(AppError):
            do("recommendation_feedback", signal="hide_artist", artist=" ")
        with self.assertRaises(AppError):
            do("recommendation_feedback", signal="hide")
        do("recommendation_feedback",signal="hide_artist",artist="Band Ａ")
        hidden = discovery.profile(self.log).artist_hidden
        self.assertTrue(hidden({"artists":"Lead, Band A"}))
        self.assertTrue(hidden({"people":[{"id":"UC123","name":"Band A"}]}))
        self.assertFalse(hidden({"artists":"Band A & Friends"}))
        self.assertFalse(hidden({"artists":"Band Á"}))
        self.assertFalse(hidden({"artists":"Band A."}))
        do("recommendation_feedback",signal="undo_artist",artist="band a")
        self.assertFalse(do("get_recommendation_feedback")["hidden_artists"])

    def test_stale_profile_cannot_tune_or_record_a_new_listener(self):
        stale = collection.profile("old-profile")
        for name, args in [
            ("recommendation_feedback", {"signal":"hide_artist", "artist":"Guest"}),
            ("recommendation_feedback", {"signal":"more", "video_id":vid(9), "title":"Not mine"}),
            ("recommendation_feedback", {"signal":"skip", "video_id":vid(9), "title":"Not mine"}),
            ("log_play", {"video_id":vid(9), "title":"Not mine", "seconds":80}),
            ("report_play", {"video_id":vid(9)}),
        ]:
            with self.subTest(action=name,args=args), self.assertRaisesRegex(AppError, "account changed"):
                do(name, profile=stale, **args)
        self.assertFalse(self.log.exists())
        self.assertFalse(do("get_recommendation_feedback")["hidden_artists"])
        self.assertFalse(do("get_recommendation_feedback")["more"])
        self.assertNotIn((library.account_key, vid(9)), discovery._skips)
        self.assertFalse(self.yt.calls)

    def test_restored_feedback_keeps_credits_and_excludes_episodes(self):
        args = {"artist_names":["Headliner", "Guest"], "artist_ids":["one", "two"],
                "profile":collection.profile(library.account_key)}
        do("recommendation_feedback", signal="more", video_id=vid(1), title="Together", **args)
        do("recommendation_feedback", signal="more", video_id=vid(2), title="Episode", episode=True, **args)
        self.assertEqual(ids(do("get_recommendations", local_only=True)), [vid(1)])
        data = do("get_recommendation_feedback")["more"][-1]
        self.assertEqual(data["people"], [{"name":"Headliner", "id":"one"}, {"name":"Guest", "id":"two"}])
        do("recommendation_feedback", signal="hide_artist", artist="New name", artist_id="two", profile=args["profile"])
        self.assertFalse(ids(do("get_recommendations", local_only=True)))
        with self.assertRaises(AppError):
            do("recommendation_feedback", signal="more", video_id=vid(3), title="Bad credits",
               artist_names=["Name"], artist_ids=["a", "b"])

    def test_switch_during_youtube_history_lookup_never_commits(self):
        old = collection.profile(library.account_key)
        def changed(_):
            library._load_cache("new-profile")
            return {"videoId":vid(1)}
        with patch.object(actions, "settings", {"youtube_history":True}), \
                patch.object(self.yt,"get_song",return_value={"videoId":vid(2)},create=True) as lookup, \
                patch.object(self.yt,"add_history_item",create=True) as report:
            self.assertTrue(do("report_play", video_id=vid(2), profile=old)["reported"])
            report.assert_called_once_with({"videoId":vid(2)})
            report.reset_mock()
            lookup.side_effect = changed
            self.assertFalse(do("report_play", video_id=vid(1), profile=old)["reported"])
            report.assert_not_called()

    def test_skips_are_temporary_and_distinct_from_YT_ratings_and_private_settings(self):
        self.playlist([item(i) for i in range(3)])
        do("recommendation_feedback", video_id=vid(1), signal="skip")
        self.assertNotIn(vid(1), ids(do("get_recommendations", local_only=True)))
        self.assertEqual(do("get_recommendation_feedback"), {"hidden": [], "more": [], "hidden_artists": []})
        with patch.object(discovery.time, "time", return_value=time.time() + 4 * HOUR):
            self.assertIn(vid(1), ids(do("get_recommendations", local_only=True)))
        self.assertEqual(self.yt.calls, [])

    def test_accidental_skip_never_blocks_an_artist_and_a_like_reverses_it(self):
        self.playlist([item(i, "One band") for i in range(1, 6)])
        for n in (1, 2, 3):
            do("recommendation_feedback", video_id=vid(n), signal="skip")
        self.assertCountEqual(ids(do("get_recommendations", local_only=True)), [vid(4), vid(5)])
        do("rate_songs", rating="like", video_ids=[vid(2)])
        self.assertCountEqual(ids(do("get_recommendations", local_only=True)), [vid(2), vid(4), vid(5)])
        self.assertEqual(do("get_recommendation_feedback"), {"hidden": [], "more": [], "hidden_artists": []})

    def test_finishing_a_skipped_song_clears_only_the_transient_signal(self):
        self.playlist([item(1), item(2)])
        do("recommendation_feedback", video_id=vid(1), signal="skip")
        do("recommendation_feedback", video_id=vid(2), signal="hide")
        for n in (1, 2):
            do("log_play", video_id=vid(n), seconds=195, length=200)
        self.assertEqual(ids(do("get_recommendations", local_only=True)), [vid(1)])

    def test_timeout_keeps_local_results_and_late_metadata_honors_feedback(self):
        self.playlist([item(1), item(2)])
        entered, release = threading.Event(), threading.Event()

        def delayed(**_):
            entered.set()
            release.wait(timeout=3)
            return {"tracks": [item(1), item(3), item(4)]}

        self.yt.get_watch_playlist = delayed
        with patch.object(discovery, "_COLD_WAIT", 0.03):
            try:
                out = do("get_radio", video_id=vid(1), exclude_ids=[vid(1)])
                self.assertTrue(entered.wait(timeout=1))
                self.assertEqual(ids(out), [vid(2)])
                pending = discovery._pending[library.account_key, vid(1)]
                do("recommendation_feedback", video_id=vid(3), title="Song 3", artists="Artist 3", signal="hide")
            finally:
                release.set()
            self.assertTrue(pending.wait(timeout=2))
        later = do("get_recommendations", video_id=vid(1), local_only=True)
        self.assertCountEqual(ids(later), [vid(2), vid(4)])
        self.assertEqual(ids(out), [vid(2)])

    def test_wait_checks_dj_cancellation_while_service_is_slow(self):
        class CancelledJob(Context):
            def check(self):
                raise Cancelled

        with self.assertRaises(Cancelled):
            discovery._wait(CancelledJob(), [threading.Event()], False)

    def test_cancelled_metadata_workers_leave_capacity_for_the_next_station(self):
        with patch.object(discovery, "_fetch", side_effect=Cancelled):
            for n in range(1,5):
                self.assertFalse(ids(do("get_radio", video_id=vid(n), exclude_ids=[vid(n)])))
        self.yt.stations[vid(5)] = [item(5), item(6)]
        self.assertEqual(ids(do("get_radio", video_id=vid(5), exclude_ids=[vid(5)])), [vid(6)])

    def test_malformed_station_row_does_not_erase_other_matches(self):
        self.yt.stations[vid(1)] = [item(1),item(2),item(3,thumbnails=[None]),item(4)]
        out = do("get_radio", video_id=vid(1), exclude_ids=[vid(1)])
        self.assertTrue({vid(2),vid(4)}.issubset(ids(out)))

    def test_pending_station_respects_feedback_received_during_fetch(self):
        self.playlist([item(1)])
        reached, release = threading.Event(), threading.Event()

        def station(**kwargs):
            reached.set()
            release.wait(timeout=2)
            return {"tracks": [item(1), item(2), item(3)]}

        self.yt.get_watch_playlist = station
        with ThreadPoolExecutor(1) as pool:
            request = pool.submit(do, "get_recommendations", video_id=vid(1))
            self.assertTrue(reached.wait(timeout=2))
            do("recommendation_feedback", video_id=vid(2), title="Song 2", artists="Artist 2", signal="hide")
            release.set()
            self.assertEqual(ids(request.result()), [vid(3)])
        self.assertEqual(ids(do("get_recommendations", video_id=vid(1), local_only=True)), [vid(3)])

    def test_pending_station_is_discarded_after_switching_accounts(self):
        entered, release = threading.Event(), threading.Event()
        account = library.account_key

        def delayed(**_):
            entered.set()
            release.wait(timeout=3)
            return {"tracks": [item(1), item(2)]}

        self.yt.get_watch_playlist = delayed
        with ThreadPoolExecutor(1) as pool:
            request = pool.submit(do, "get_recommendations", video_id=vid(1))
            self.assertTrue(entered.wait(timeout=2))
            library._load_cache("unrelated-account")
            release.set()
            with self.assertRaisesRegex(AppError, "account changed"):
                request.result()
        self.assertFalse(discovery._catalog(account))
        self.assertFalse(discovery._catalog(library.account_key))
        self.assertFalse(library.known_track(vid(2)))

    def test_radio_excludes_queue_and_versions_and_spaces_artists(self):
        self.yt.stations[vid(1)] = [item(1, "Seed"), item(2, "Seed", title="Song 1 (Live)"),
                                    *[item(i, "Crowded") for i in range(3, 13)], *[item(i) for i in range(13, 24)]]
        self.assertEqual(ids(do("get_radio", video_id=vid(1), limit=1)), [vid(1)])
        self.assertEqual(ids(do("get_radio", video_id=vid(1)))[0], vid(1))
        out = do("get_radio", video_id=vid(1), exclude_ids=[vid(1), vid(3), vid(4)], limit=10)
        self.assertFalse(set(ids(out)).intersection(vid(i) for i in range(1, 5)))
        self.assertEqual(len(ids(out)), 10)
        artists = [t["artists"] for t in out["tracks"]]
        self.assertNotEqual(artists[0], "Crowded")
        self.assertGreaterEqual(len(set(artists)), 9)

    def test_a_pasted_link_never_plays_the_wrong_first_result(self):
        self.yt.stations[vid(1)] = [item(2), item(1), item(3)]
        self.yt.stations[vid(4)] = [item(5), item(6)]
        self.yt.stations[vid(7)] = [item(7, isAvailable=False), item(8)]
        self.assertEqual(ids(do("get_radio", video_id=vid(1), limit=1)), [vid(1)])
        self.assertFalse(ids(do("get_radio", video_id=vid(4), limit=1)))
        self.assertFalse(ids(do("get_radio", video_id=vid(7), limit=1)))

    def test_autoplay_finds_late_station_songs_after_skipping_most_of_the_queue(self):
        self.yt.stations[vid(1)] = [item(i, isExplicit=i % 7 == 0) for i in range(1, 101)]
        exclusions = [vid(99), *[vid(i) for i in range(600, 1200)], *[vid(i) for i in range(1, 76)]]
        out = do("get_radio", video_id=vid(1), exclude_ids=exclusions, clean=True)
        self.assertCountEqual(ids(out), [vid(i) for i in range(76, 101) if i % 7 and i != 99])
        self.assertEqual(self.yt.reads, [("radio", vid(1), 100)])

    def test_negative_metadata_overrides_stale_playlist_but_keeps_playable_clean_uploads(self):
        self.playlist([item(i) for i in range(1, 11)])
        self.yt.stations[vid(1)] = [
            item(1), item(7, isExplicit=True), item(8, "Other credit", likeStatus="DISLIKE"),
            item(9, isAvailable=False), item(10, videoType="MUSIC_VIDEO_TYPE_PODCAST_EPISODE"),
            item(17, "Artist 7", title="Song 7"), item(18, "Artist 8", title="Song 8 (Live)"),
            item(19, "Artist 9", title="Song 9 (Official Audio)"),
        ]
        options = {"video_id": vid(1), "clean": True, "exclude_ids": [vid(1)]}
        radio = do("get_radio", **options)
        mix = do("get_recommendations", local_only=True, **options)
        for result in (radio, mix):
            self.assertFalse({vid(i) for i in (7, 8, 9, 10, 18)}.intersection(ids(result)))
            self.assertTrue({vid(17), vid(19)}.issubset(ids(result)))
        self.assertIn(vid(7), ids(do("get_recommendations", local_only=True, video_id=vid(1))))

    def test_explicit_favorite_keeps_an_alternate_clean_local_recording_available(self):
        self.playlist([item(1, "Band", title="Title", isExplicit=True, likeStatus="LIKE"),
                       item(2, "Band", title="Title")])
        mix = do("get_recommendations", local_only=True, clean=True)
        self.assertEqual(ids(mix), [vid(2)])
        self.assertEqual([t["videoId"] for t in mix["seeds"]], [vid(2)])
        self.assertEqual(ids(do("get_recommendations", local_only=True)), [vid(1)])

    def test_new_radio_waits_for_busy_blend_instead_of_being_dropped(self):
        entered, release = threading.Barrier(5), threading.Event()
        count, peak = 0, 0
        mutex = threading.Lock()

        def station(videoId, **_):
            nonlocal count, peak
            with mutex:
                count += 1
                peak = max(peak, count)
            try:
                if videoId != vid(5):
                    entered.wait(timeout=3)
                    release.wait(timeout=3)
                return {"tracks": [item(int(videoId[-1])), item(8)]}
            finally:
                with mutex:
                    count -= 1

        self.yt.get_watch_playlist = station
        jobs = [discovery._request(library.account_key, vid(i)) for i in range(1, 5)]
        entered.wait(timeout=3)
        with ThreadPoolExecutor(1) as pool:
            request = pool.submit(do, "get_radio", video_id=vid(5), exclude_ids=[vid(5)])
            try:
                end = time.monotonic() + 1
                while (library.account_key, vid(5)) not in discovery._pending and time.monotonic() < end:
                    time.sleep(0.01)
                self.assertFalse(request.done())
            finally:
                release.set()
            self.assertEqual(ids(request.result()), [vid(8)])
        self.assertTrue(all(job.wait(timeout=1) for job in jobs))
        self.assertEqual(peak, 4)

    def test_radio_can_extend_an_inflight_smaller_mix_lookup(self):
        started, release = threading.Event(), threading.Event()
        limits = []

        def station(videoId, limit, **_):
            limits.append(limit)
            started.set()
            release.wait(timeout=2)
            return {"tracks": [item(i) for i in range(1,limit+1)]}

        self.yt.get_watch_playlist = station
        with ThreadPoolExecutor(1) as pool:
            mix = pool.submit(do, "get_recommendations", video_id=vid(1))
            self.assertTrue(started.wait(timeout=2))
            request = discovery._request

            def join(*args, **kwargs):
                event = request(*args, **kwargs)
                release.set()
                return event

            with patch.object(discovery, "_request", side_effect=join):
                radio = do("get_radio", video_id=vid(1), exclude_ids=[vid(i) for i in range(1,26)])
            self.assertTrue(ids(mix.result()))
        self.assertEqual(limits, [25, 75])
        self.assertCountEqual(ids(radio), [vid(i) for i in range(26,76)])

    def test_radio_metadata_can_resume_offline_without_reusing_the_seed(self):
        self.yt.stations[vid(1)] = [item(1), item(2), item(3, "Artist 1", title="Song 1 (live)")]
        do("get_radio", video_id=vid(1))
        youtube.seen.clear()
        resumed = do("get_recommendations", video_id=vid(1), local_only=True)
        self.assertEqual(ids(resumed), [vid(2)])
        self.assertEqual(resumed["seeds"][0]["title"], "Song 1")
        with patch.object(library, "read", side_effect=AppError("Offline")):
            self.assertEqual(ids(do("get_radio", video_id=vid(1), exclude_ids=[vid(1)])), [vid(2)])
        self.assertEqual(len(self.yt.reads), 1)

    def test_dj_radio_uses_same_feedback_as_player(self):
        self.yt.stations[vid(1)] = [item(1), item(2), item(3)]
        track(item(2))
        do("recommendation_feedback", video_id=vid(2), signal="hide")
        songs, _ = actions._gather(Context(), video_ids=[vid(1)], radio=True)
        self.assertEqual([s["videoId"] for s in songs], [vid(1), vid(3)])

    def test_dj_can_inspect_a_mix_and_stats_but_cannot_record_private_signals(self):
        self.playlist([item(1), item(2), item(3)])
        self.listen(1, "Artist 1", DAY)
        log_before = self.log.read_bytes()
        events, session = [], agent.Session()

        def use_selection(request):
            first = json.loads(request["input"][-1]["output"])
            return [("pick_songs", {"selection_id": first["tracks_selection_id"], "max_songs": 2}),
                    ("get_listening_stats", {"days": 365}),
                    ("recommendation_feedback", {"signal": "hide", "video_id": vid(1)}),
                    ("log_play", {"video_id": vid(2), "seconds": 70})]

        fake = FakeAI([("get_recommendations", {"mode": "mix", "local_only": True})], use_selection, "Ready.")
        with patch.object(ai, "client", return_value=fake):
            dj = agent.Agent(session, events.append, threading.Event())
            names = {tool["name"] for tool in dj.tools() if "name" in tool}
            self.assertTrue({"get_radio", "get_listening_stats", "get_recommendations"} <= names)
            self.assertFalse({"log_play", "recommendation_feedback", "get_recommendation_feedback"} & names)
            dj.run("Review my mix", {"page": {"name": "home"}})
        mix, selection, stats, denied, unlogged = [json.loads(r["output"]) for r in session.items if r.get("type") == "function_call_output"]
        self.assertFalse(mix["tracks"][0]["fresh"])
        self.assertTrue(mix["tracks"][0]["reason"])
        self.assertEqual(len(selection["tracks"]), 2)
        self.assertTrue(stats["recent"][0]["last_at"])
        self.assertEqual(stats["tracks"][0]["seconds_listened"], 190)
        self.assertEqual(len(stats["series"]), 31)
        self.assertTrue(stats["series_note"])
        self.assertTrue(denied["error"] and unlogged["error"])
        self.assertFalse(any(e["type"] in ("client", "confirm") for e in events))
        self.assertEqual(self.yt.calls, [])
        self.assertEqual(self.log.read_bytes(), log_before)
        self.assertEqual(do("get_recommendation_feedback"), {"hidden": [], "more": [], "hidden_artists": []})

    def test_playlist_suggestions_exclude_items_already_present(self):
        key = self.playlist([song(900), song(901), song(4)])
        self.playlist([song(908), song(909)])
        out = do("get_playlist_suggestions", playlist_id=key, limit=8)
        self.assertFalse(set(ids(out)).intersection(self.yt.ids(key)))
        self.assertTrue(out["tracks"])
        self.assertTrue(all(not t.get("setVideoId") for t in out["tracks"]))

    def test_accepting_suggestions_invalidates_cached_rows(self):
        key = self.playlist([item(1)])
        cache_key = pages.key(library.account_key, "get_playlist_suggestions", {"playlist_id": key})
        result = do("get_playlist_suggestions", playlist_id=key)
        pages.put(cache_key, "get_playlist_suggestions", result)
        chosen = ids(result)[0]
        do("add_to_playlist", playlist_id=key, video_ids=[chosen])
        self.assertIsNone(pages.get(cache_key))
        self.assertNotIn(chosen, ids(do("get_playlist_suggestions", playlist_id=key)))

    def test_cancelled_playlist_edits_spoil_suggestions_for_committed_changes(self):
        class StopAfterOne(Context):
            def step(self, label, **extra):
                if extra.get("done"):
                    raise Cancelled

        key = self.playlist([item(1)])
        cache_key = pages.key(library.account_key, "get_playlist_suggestions", {"playlist_id": key})
        pages.put(cache_key, "get_playlist_suggestions", do("get_playlist_suggestions", playlist_id=key))
        with self.assertRaises(Cancelled):
            run("add_to_playlist", {"playlist_id": key, "video_ids": [vid(900)]}, StopAfterOne())
        self.assertIn(vid(900), self.yt.ids(key))
        self.assertIsNone(pages.get(cache_key))
        self.assertNotIn(vid(900), ids(do("get_playlist_suggestions", playlist_id=key)))

    def test_offline_playlist_fallback_only_matches_its_artists(self):
        key = self.playlist([item(1, "Relevant")])
        self.playlist([item(2, "Relevant"), item(3, "Unrelated")])
        with patch.object(library, "read", side_effect=AppError("Offline")):
            self.assertEqual(ids(do("get_playlist_suggestions", playlist_id=key)), [vid(2)])

    def test_related_keeps_cards_and_falls_back_to_station(self):
        self.yt.stations[vid(1)] = [item(1), item(2)]
        self.yt.related = [{"title": "Artists", "contents": [{"title": "Artist", "browseId": "UC001"}]}]
        out = do("get_related", video_id=vid(1))
        self.assertEqual(out["shelves"][0]["items"][0]["videoId"], vid(2))
        self.assertEqual(out["shelves"][1]["items"][0]["kind"], "artist")

    def test_related_falls_back_after_the_last_related_song_is_filtered_out(self):
        self.yt.stations[vid(1)] = [item(1), item(2)]
        self.yt.related = [{"title": "Similar songs", "contents": [item(1), item(4, isAvailable=False)]},
                           {"title": "Artists", "contents": [{"title": "Artist", "browseId": "UC001"}]}]
        rows = do("get_related", video_id=vid(1))["shelves"]
        self.assertEqual(rows[0]["items"][0]["videoId"], vid(2))
        self.assertEqual(rows[1]["items"][0]["kind"], "artist")

    def test_bad_log_lines_and_offline_catalogue_keep_local_music(self):
        self.listen(1, "One", DAY)
        with self.log.open("ab") as f:
            f.write(b"[\nnot json\nnull\n0\n{}\n\xff\xfe\n")
        with patch.object(library, "read", side_effect=AppError("Network unavailable")):
            self.assertEqual(ids(do("get_recommendations")), [vid(1)])

    def test_overlapping_refreshes_share_metadata_requests(self):
        self.playlist([item(1)])
        self.yt.stations[vid(1)] = [item(1), item(2)]
        ready = threading.Barrier(6)

        def ask(_):
            ready.wait(timeout=3)
            return do("get_recommendations", video_id=vid(1))

        with ThreadPoolExecutor(6) as pool:
            results = list(pool.map(ask, range(6)))
        self.assertEqual(len(self.yt.reads), 1)
        self.assertTrue(all(ids(out) == [vid(2)] for out in results))
