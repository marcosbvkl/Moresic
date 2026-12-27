"""Metadata-only tests. No real searches, histories or players are used."""
import sys
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import FakeYouTube, connect, song  # noqa: E402
from moresic import actions, recommendations as rec, stations, youtube  # noqa: E402
from moresic.actions import Context, run  # noqa: E402
from moresic.core import AppError, DATA_DIR  # noqa: E402
from moresic.youtube import library, track  # noqa: E402


def call(name, **kwargs):
    return run(name,kwargs,Context())[0]


def item(n,artist="",**opts):
    return song(n, artists=[dict(name=artist or f"Artist {n}",id=f"a{n}")],
                album={"name":f"Record {n}","id":f"record{n}"},**opts)


def vid(n):
    return f"video{n:06d}"


def ids(result):
    return [t["videoId"] for t in result["tracks"]]


class Stations(unittest.TestCase):
    def setUp(self):
        self.yt = FakeYouTube()
        self.yt.sapisid = self.id()
        connect(self.yt)
        library.signed_in()
        youtube.seen.clear()
        self.log=DATA_DIR/f"stations-{self._testMethodName}.jsonl"
        self.enterContext(patch.object(actions,"PLAYS_FILE",self.log))
        self.ask = self.enterContext(patch.object(actions,"_ask_catalog",return_value=[]))
        self.yt.get_watch_playlist = lambda **kw: {"tracks":[]}

    def playlist(self, name, songs):
        pid=self.yt.make(name,songs)
        library.playlists(refresh=True)
        library.tracks(pid)
        return pid

    def test_all_styles_and_invalid_options(self):
        self.assertEqual(len(stations.STYLES),6)
        queries=set()
        for key,styles in stations.STYLES.items():
            self.assertEqual(len(styles),3)
            for i,style in enumerate(styles):
                data=call("get_station", mood=key,style=i,local_only=True)
                self.assertIn(style.label,data["title"])
                queries.update((style.primary,style.alternate))
        self.assertEqual(len(queries),36)
        self.assertFalse(self.ask.called)
        for args in [{"mood":"unknown"},{"mood":"chill","style":-1},{"mood":"chill","style":3}]:
            with self.assertRaises(AppError):
                call("get_station",**args)

    def test_catalog_fusion_and_offline_fast_path(self):
        q=stations.STYLES["focus"][0]
        a=track(item(1))
        b=track(item(2))
        common=track(item(3))
        self.ask.side_effect=lambda text,*args: [a,a,common] if text==q.primary else [b,common]
        data=call("get_station",mood="focus")
        self.assertCountEqual(ids(data),[vid(i) for i in [1,2,3]])
        self.assertEqual(ids(data)[0],vid(3))
        self.assertIn("Piano",data["tracks"][0]["reason"])
        self.assertFalse(data["partial"])
        # New exclusions apply to the same cached candidates.
        self.assertNotIn(vid(3),ids(call("get_station",mood="focus",exclude_ids=[vid(3)])))
        call("recommendation_feedback",video_id=vid(1),signal="hide",title=a["title"],artists=a["artists"])
        self.assertNotIn(vid(1),ids(call("get_station",mood="focus",local_only=True)))
        self.assertEqual(self.ask.call_count,2)

    def test_local_style_and_portuguese(self):
        self.playlist("Estudar • Piano e piano solo", [item(1),item(2)])
        self.playlist("Jazz do Brasil",[item(3),item(4)])
        self.playlist("Violão acústico", [item(5),item(6)])
        self.assertCountEqual(ids(call("get_station",mood="focus",style=0,local_only=True)),[vid(1),vid(2)])
        self.assertCountEqual(ids(call("get_station",mood="jazz",local_only=True)),[vid(3),vid(4)])
        self.assertCountEqual(ids(call("get_station",mood="chill",style=2,local_only=True)),[vid(5),vid(6)])
        self.assertEqual(ids(call("get_station",mood="energy",style=2,local_only=True)),[])
        self.assertFalse(self.ask.called)

    def test_noise_and_partial_result(self):
        items = [item(1),item(2,title="How to play piano"),item(3,duration_seconds=6254),item(4,duration_seconds=12),
                 item(5,title="The road (Karaoke)"),item(6,videoType="MUSIC_VIDEO_TYPE_PODCAST_EPISODE")]
        self.ask.side_effect = lambda text,*a: [track(t) for t in items] if text.startswith("minimal") else []
        data = call("get_station",mood="focus")
        self.assertTrue(data["partial"])
        self.assertEqual(ids(data),[vid(1)])

    def test_new_warnings_override_stale_local_copies(self):
        self.playlist("Study piano",[item(i) for i in (1,2,7,8,9,10)])
        songs = [item(7,isExplicit=True),item(8,likeStatus="DISLIKE"),item(9,isAvailable=False),
                 item(10,videoType="MUSIC_VIDEO_TYPE_PODCAST_EPISODE"),item(11)]
        self.ask.return_value = [track(t) for t in songs]
        data=call("get_station",mood="focus",clean=True)
        self.assertCountEqual(ids(data),[vid(1),vid(2),vid(11)])
        self.yt.get_watch_playlist = lambda **kw: {"tracks":songs}
        blend=call("get_blend",video_ids=[vid(1),vid(2)],clean=True)
        self.assertEqual(ids(blend),[vid(11)])

    def test_concurrent_style_changes_coalesce_and_queue(self):
        gate=threading.Event()
        waiting=threading.Event()
        lock=threading.Lock()
        running=peak=0
        def slow(text,*_):
            nonlocal running,peak
            with lock:
                running+=1
                peak=max(peak,running)
                if running==4: waiting.set()
            gate.wait(1)
            with lock: running-=1
            return [track(item(1))]
        self.ask.side_effect=slow
        with ThreadPoolExecutor(4) as pool:
            calls=[pool.submit(call,"get_station",mood=m) for m in ("chill","energy")]
            self.assertTrue(waiting.wait(2))
            calls.extend(pool.submit(call,"get_station",mood="night") for _ in range(2))
            try:
                time.sleep(.025)
            finally:
                gate.set()
            for job in calls:
                self.assertEqual(ids(job.result(timeout=3)),[vid(1)])
        self.assertEqual(peak,4)
        self.assertEqual(self.ask.call_count,6)

    def test_blend_connects_seeds_and_balances_first_page(self):
        groups = {
            vid(1):[item(1),item(100)]+[item(i) for i in range(20,45)],
            vid(2):[item(2),item(100)]+[item(i) for i in range(51,57)],
        }
        self.yt.get_watch_playlist = lambda videoId,**kw: {"tracks":groups[videoId]}
        options = dict(video_ids=[vid(1),vid(2)],limit=12,exclude_ids=[vid(52)])
        blend = call("get_blend",**options)
        songs=ids(blend)
        self.assertEqual(len(songs),12)
        self.assertEqual(songs[0],vid(100))
        self.assertIn("Connects",blend["tracks"][0]["reason"])
        self.assertTrue(any(vid(i) in songs[:5] for i in range(20,45)))
        self.assertTrue(any(vid(i) in songs[:5] for i in range(51,57)))
        self.assertEqual(len(songs),len(set(songs)))
        self.assertFalse(set(songs)&{vid(1),vid(2),vid(52)})
        self.assertEqual(ids(call("get_blend",local_only=True,**options)),songs)

    def test_blend_uses_only_connected_material_offline(self):
        self.playlist("A single trip",[item(1),item(3)])
        self.playlist("Jazz club",[item(2),item(4)])
        self.playlist("Unrelated collection",[item(5),item(6)])
        chosen=call("get_blend",video_ids=[vid(1),vid(2)],local_only=True)
        self.assertCountEqual(ids(chosen),[vid(3),vid(4)])
        for invalid in ([vid(1)],[vid(1),vid(1)],["abc*","x"],[vid(i) for i in range(5)]):
            with self.assertRaises(AppError):
                call("get_blend", video_ids=invalid, local_only=True)

    def test_blend_requires_two_distinct_playable_influences(self):
        groups = {
            vid(1):[item(1,"Band",title="A Blue Night"),item(100)],
            vid(2):[item(2,"Band",title="A Blue Night (Official Video)"),item(101)],
            vid(3):[item(3,isExplicit=True),item(102)],
            vid(4):[item(4),item(103)],
        }
        self.yt.get_watch_playlist = lambda videoId,**kw: {"tracks":groups[videoId]}
        for other in (2,3):
            with self.assertRaisesRegex(AppError,"two different recordings"):
                call("get_blend",video_ids=[vid(1),vid(other)],clean=True)
        result=call("get_blend",video_ids=[vid(1),vid(2),vid(4)])
        self.assertTrue(result["partial"])
        self.assertCountEqual([t["videoId"] for t in result["seeds"]],[vid(1),vid(4)])
        self.assertNotIn(vid(101),ids(result))

    def test_profile_guard_and_cancel(self):
        def change(*_):
            return [track(item(33))]
        self.ask.side_effect=change
        with patch.object(stations,"_verify",side_effect=AppError("Account changed")):
            with self.assertRaisesRegex(AppError,"Account changed"):
                call("get_station",mood="unwind")
        with patch.object(rec,"_online_account",return_value="previous"):
            with self.assertRaises(AppError):
                call("get_blend",video_ids=[vid(77),vid(99)])


if __name__=="__main__":
    unittest.main()
