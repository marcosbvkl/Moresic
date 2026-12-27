"""Discovery contract. Everything is synthetic, including the catalogue."""
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import FakeYouTube, connect, song  # noqa: E402
from moresic import actions, for_you as feed, recommendations as rec, youtube  # noqa: E402
from moresic.core import AppError, DATA_DIR  # noqa: E402
from moresic.youtube import library  # noqa: E402


def recording(i, performer=None, **extra):
    return {"title":f"Composition {i}", "artists":performer or f"Band {i}", "videoId":f"song{i}", "seconds":210, **extra}


def recordings(*songs):
    return {"tracks":list(songs),"at":time.time(),"requested":45}


def playlist(*tracks, key="PL0", name="After hours"):
    return {"id":key,"title":name,"tracks":list(tracks),"owned":True}


def ids(result):
    return [t["videoId"] for t in result["tracks"]]


def profile(lists=(), history=(), **preferences):
    prefs = {"hide":{}, "more":{}, "ratings":{}, **preferences}
    return rec.Profile("discovery-tests",list(lists),DATA_DIR/"unwritten.jsonl",list(history),prefs,time.time())


class Feed(unittest.TestCase):
    def setUp(self):
        self.one=recording(1,"Reed",like="LIKE",albumId="A")
        self.two=recording(2,"Brass",like="LIKE")
        self.p=profile([playlist(self.one,self.two,key="LM")])
        self.both=recording(90,"Echo")
        self.groups={"song1":recordings(self.one,recording(33),self.both,recording(91,"Reed")),
                     "song2":recordings(self.two,recording(44),self.both,recording(92,"Brass"))}

    def test_corroboration_and_why(self):
        data=feed.recommend(self.p,self.groups,[recording(52)])
        self.assertEqual(ids(data)[0],"song90")
        self.assertEqual(set(ids(data)),{"song33","song44","song90","song91","song92"})
        self.assertEqual({t["id"] for t in data["tracks"][0]["links"]},{"song1","song2"})
        self.assertTrue(all(t["links"] for t in data["tracks"]))
        self.assertTrue(data["personalized"])
        self.assertFalse(data["partial"])
        self.assertEqual(ids(data),ids(feed.recommend(self.p,self.groups,[])))

    def test_specific_seed_required_and_known_artist(self):
        data=feed.recommend(self.p,self.groups,[recording(5,"Brass"),recording(6,"Reed"),recording(8)],video_id="song1")
        self.assertCountEqual(ids(data),["song33","song90","song91","song6"])
        self.assertEqual([t["title"] for t in data["seeds"]],["Composition 1"])
        self.assertTrue(all({w["id"] for w in t["links"]}=={"song1"} for t in data["tracks"]))

    def test_fooled_by_neither_unrelated_imports_nor_huge_playlists(self):
        longlist=playlist(self.one,*(recording(i) for i in range(150,750)))
        p=profile([longlist,playlist(*[recording(i) for i in range(751,850)],key="Other")])
        data=feed.recommend(p,{},[recording(3),recording(4,albumId="A"),recording(35,"Reed")])
        self.assertEqual([a["videoId"] for a in data["seeds"]],["song1"])
        self.assertCountEqual(ids(data),["song4","song35"])
        self.assertTrue(data["partial"])

    def test_connected_locally_when_offline(self):
        p=profile([playlist(self.one,recording(12),recording(18))])
        discovered=feed.recommend(p,{},[recording(20,"Band 12"),recording(24)])
        self.assertCountEqual(ids(discovered),["song12","song18","song20"])
        self.assertTrue(all("After hours" in t["reason"] for t in discovered["tracks"]))
        self.assertTrue(discovered["partial"])
        self.assertCountEqual(ids(feed.recommend(p,{},[],scope="library")),["song12","song18"])

    def test_separate_new_songs_and_new_artists(self):
        old=recording(12)
        p=profile([playlist(self.one,old)])
        group={"song1":recordings(self.one,old,recording(13,"Reed"),recording(14),
                                   recording(15,artists="Band 15, Reed",people=[{"name":"Band 15"},{"name":"Reed"}]),
                                   recording(16,like="LIKE"),recording(17,inLibrary=True))}
        fresh=feed.recommend(p,group,[],scope="fresh")
        self.assertCountEqual(ids(fresh),["song13","song14","song15"])
        self.assertTrue(all(t["fresh"] for t in fresh["tracks"]))
        artists=feed.recommend(p,group,[],scope="artists")
        self.assertEqual(ids(artists),["song14"])
        self.assertTrue(artists["tracks"][0]["newArtist"])

    def test_suppression_and_metadata_safety(self):
        p=profile([playlist(self.one,recording(8),recording(9),recording(2))],
                  hide={"song4":recording(4)},artists={"e":{"name":"Band 3","id":""}})
        groups={"song1":recordings(self.one,recording(2,like="DISLIKE"),recording(3),recording(4),recording(5,episode=True),
                            recording(6,available=False),recording(7,title="Composition (Karaoke)"),recording(8,explicit=True),
                            recording(10,seconds=18),recording(11,historyToken="private",tokens=["private"]))}
        data=feed.recommend(p,groups,[],exclude_ids=["song9"],clean=True)
        self.assertEqual(ids(data),["song11"])
        self.assertNotIn("private",str(data))
        self.assertFalse(data["tracks"][0]["setVideoId"])
        for v in ("song2","song3","song4","song8"):
            with self.assertRaises(AppError):
                feed.recommend(p,groups,[],video_id=v,clean=True)

    def test_deduplicate_official_video_and_song(self):
        official=recording(999,"Echo",title="Composition 90 (Official Video)",video=True)
        self.groups["song2"]=recordings(self.two,official,official,official)
        data=feed.recommend(self.p,self.groups,[])
        self.assertEqual(len([t for t in data["tracks"] if t["artists"]=="Echo"]),1)
        cross=next(t for t in data["tracks"] if t["artists"]=="Echo")
        self.assertEqual(len(cross["links"]),2)

    def test_cold_start(self):
        data=feed.recommend(profile(),{},[recording(1),recording(2,explicit=True),recording(3)],clean=True)
        self.assertCountEqual(ids(data),["song1","song3"])
        self.assertFalse(data["personalized"])
        self.assertFalse(data["directions"])
        self.assertTrue(all(not t["links"] for t in data["tracks"]))
        self.assertFalse(feed.recommend(profile(),{},[])["tracks"])


class DiscoveryAction(unittest.TestCase):
    def setUp(self):
        self.yt=FakeYouTube()
        self.yt.sapisid=self.id()
        connect(self.yt)
        library.signed_in()
        youtube.seen.clear()
        self.enterContext(patch.object(actions,"PLAYS_FILE",DATA_DIR/f"{self._testMethodName}.jsonl"))

    def discover(self,**args):
        return actions.run("get_discovery",args,actions.Context())[0]

    def test_local_and_warm_account(self):
        raw=[song(i,likeStatus="LIKE",artists=[{"name":f"Band {i}"}]) for i in range(1,6)]
        pid=self.yt.make("Favs",raw)
        library.playlists(refresh=True)
        library.tracks(pid)
        def station(videoId,**kw):
            return {"tracks":[song(202,artists=[{"name":"New!"}]),song(500+int(videoId[-1]))]}
        with patch.object(self.yt,"get_watch_playlist",side_effect=station,create=True) as ask:
            self.assertFalse(ids(self.discover(local_only=True,scope="fresh")))
            self.assertEqual(ask.call_count,0)
            data=self.discover(scope="fresh")
            self.assertIn("video000202",ids(data))
            self.assertEqual(ask.call_count,4)
            self.assertEqual(ids(data),ids(self.discover(scope="fresh")))
            self.assertEqual(ask.call_count,4)

    def test_bad_filters_cancel_and_profile_guard(self):
        for args in ({"video_id":"ABC!"},{"scope":"typo"}):
            with self.assertRaises(AppError):
                self.discover(**args)
        with patch.object(rec,"_online_account",return_value="someone else"),patch.object(rec,"_request") as request:
            with self.assertRaises(AppError):
                self.discover()
            self.assertFalse(request.called)
        ctx=actions.Context()
        with patch.object(ctx,"check",side_effect=AppError("Stopped")),self.assertRaisesRegex(AppError,"Stopped"):
            actions.run("get_discovery",{},ctx)


if __name__=="__main__":
    unittest.main()
