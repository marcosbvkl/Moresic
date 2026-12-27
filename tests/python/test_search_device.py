"""Real private collection reads against an isolated database. No provider access."""

import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import HOME  # noqa: E402
from moresic import actions, collection, search  # noqa: E402


def track(key, title, **more):
    return {"videoId": key, "title": title, "artists": "Praia Norte", "album": "Céu", **more}


class SavedSongs(unittest.TestCase):
    def setUp(self):
        workspace = TemporaryDirectory(dir=HOME)
        self.addCleanup(workspace.cleanup)
        self.path = Path(workspace.name)
        self.entries = []
        self.catalog = SimpleNamespace(
            account_key="one", version=0, cached_playlists=lambda: list(self.entries),
            title=lambda key: key, known_playlists=lambda: [], read=Mock(side_effect=AssertionError("network")),
        )
        for target, key, value in [
            (actions, "library", self.catalog), (actions, "_answers", search.Recent()),
            (search, "index", search.Index()), (search, "DATA_DIR", self.path),
            (collection, "FILE", self.path / "test.db"),
        ]:
            p = patch.object(target, key, value)
            p.start()
            self.addCleanup(p.stop)

    def put(self, op, *tracks, **args):
        account = self.catalog.account_key
        command = collection.Change(profile=collection.profile(account), op=op, tracks=list(tracks), **args)
        return collection.change(account, command)["items"]

    def lookup(self, text, limit=8, **args):
        return actions.run("search_library", {"query": text, "limit": limit, **args}, actions.Context())[0]

    def ids(self, text, limit=8):
        return [row["videoId"] for row in self.lookup(text, limit)["tracks"]]

    def test_merged_saved_sources_preserve_metadata_and_support_intersections(self):
        same = track("song", "Café", setVideoId="private", like="LIKE", available=True)
        self.entries = [{"id": f"Coleção {n}", "tracks": [same]} for n in range(5)]
        self.put("add", same, track("other", "Rain"))
        self.put("save", track("other", "Rain"), same, track("only-queue", "Light"), name="Driving")
        self.put("bookmark", same, name="Bridge", position=16)
        self.assertEqual(set(self.ids("is:queue")), {"song", "other", "only-queue"})
        self.assertEqual(self.ids("is:bookmark is:later is:queue"), ["song"])
        self.assertEqual(self.ids('in:"colecao 4" is:liked artist:"Praia Norte"'), ["song"])
        self.assertEqual(self.ids("is:liked is:unplayed -rain"), ["song"])
        self.assertEqual(self.ids("is:liked is:played"), [])
        self.assertEqual(self.ids("cafe"), ["song"])
        hit = self.lookup("is:bookmark")["tracks"][0]
        self.assertEqual(set(hit["savedKinds"]), {"moment", "later", "session"})
        self.assertIsNone(hit["setVideoId"])
        self.assertEqual(hit["like"], "LIKE")
        self.assertEqual(hit["localPlays"], 0)
        self.assertEqual(same["setVideoId"], "private")
        self.catalog.read.assert_not_called()

    def test_display_variants_preserve_saved_ids(self):
        self.put("add", track("a", "Fire"), track("b", "Fire (Official Audio)"), track("c", "Fire (Ao Vivo)"))
        self.assertEqual(self.ids("is:later -live"), ["a", "b"])
        self.assertEqual(self.ids("fire -live"), ["a"])
        self.assertEqual(self.ids("is:later is:played is:unplayed"), [])

    def test_local_operators_never_leak_to_catalogue_or_autocomplete(self):
        self.put("add", track("a", "Quiet Hours"))
        for action in ("search", "search_music", "peek", "suggest"):
            for query in ("is:later", "Quiet is:later", 'in:"Quiet hours"', "is:bookmak"):
                with self.subTest(action=action, query=query):
                    result = actions.run(action, {"query": query}, actions.Context())[0]
                    if query == "is:later":
                        key = {"search": "mine", "search_music": "results", "peek": "songs"}.get(action)
                        if key:
                            self.assertEqual(result[key][0]["videoId"], "a")
        self.assertEqual(search.read('private in:"Friends" is:later').text, "private")
        self.catalog.read.assert_not_called()

    def test_warm_cache_tracks_removals_and_same_song_under_another_profile(self):
        a = track("a", "Quiet Hours")
        self.put("add", a)
        marker = self.put("bookmark", a, position=17)[0]
        session = self.put("save", a, name="Later")[0]
        self.assertEqual(self.ids("quiet"), ["a"])
        docs = search.index._docs
        self.assertEqual(self.ids("quiet"), ["a"])
        self.assertIs(docs, search.index._docs)
        self.put("remove", kind="later", id="a")
        self.assertEqual(self.ids("is:later"), [])
        self.assertEqual(self.ids("is:queue"), ["a"])
        self.put("remove", kind="session", id=session["id"])
        self.assertEqual(self.ids("is:queue"), [])
        self.catalog.account_key = "two"
        self.assertEqual(self.ids("is:bookmark"), [])
        self.put("add", track("a", "Different title"))
        self.assertEqual(self.ids("different"), ["a"])
        self.catalog.account_key = "one"
        self.assertEqual(self.ids("is:later"), [])
        self.assertEqual(self.ids("is:bookmark"), ["a"])
        self.put("remove", kind="moment", id=marker["id"])
        self.assertEqual(self.ids("quiet"), [])

    def test_play_counts_are_local_and_change_while_the_search_is_open(self):
        a, b = track("a", "Hidden Sun"), track("b", "Sky")
        self.entries = [{"id": "Sunset", "tracks": [a, b]}]
        self.assertEqual(self.ids("is:unplayed"), ["a", "b"])
        self.path.joinpath("plays.jsonl").write_text("\n".join([
            json.dumps(dict(row, account=account)) for row, account in [(a, "one"), (a, "one"), (b, "two")]]), encoding="utf8")
        self.assertEqual(self.ids("is:played"), ["a"])
        self.assertEqual(self.lookup("is:played")["tracks"][0]["localPlays"], 2)
        self.assertEqual(self.ids('in:"Sunset" is:unplayed'), ["b"])
        self.entries = []
        self.catalog.version += 1
        self.assertEqual(self.ids("sky"), [])
        self.assertEqual(self.ids("is:played"), ["a"])

    def test_scroll_past_first_200_and_detect_changed_pages(self):
        self.put("save", *(track(str(n), f"Sonata {n}") for n in range(457)), name="Long queue")
        first = self.lookup("is:queue", 200)
        second = self.lookup("is:queue", 200, offset=first["next"])
        end = self.lookup("is:queue", 200, offset=second["next"])
        self.assertEqual([len(p["tracks"]) for p in (first, second, end)], [200, 200, 57])
        self.assertIsNone(end["next"])
        self.assertEqual(first["revision"], end["revision"])
        self.assertEqual([int(t["videoId"]) for page in (first, second, end) for t in page["tracks"]], list(range(457)))
        self.put("add", track("new", "Extra"))
        self.assertNotEqual(self.lookup("is:queue", 200)["revision"], end["revision"])
