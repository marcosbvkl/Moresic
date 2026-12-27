"""Exercise local saves and the real HTTP endpoints against isolated metadata."""
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
from fake import FakeYouTube, connect, song  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from pydantic import ValidationError  # noqa: E402

import app as server  # noqa: E402
from moresic import actions, bridge, collection as db, youtube  # noqa: E402
from moresic.core import AppError  # noqa: E402
from moresic.youtube import library  # noqa: E402


def track(i, **values):
    return {"videoId":f"video{i:06d}","title":f"Favorite {i}","seconds":185,"artists":"Beco",
            "people":[{"name":"Beco","id":"channel", "feedbackTokens":["secret"]}],"explicit":False,**values}


class LocalCollection(unittest.TestCase):
    def setUp(self):
        tmp=self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(db,"FILE",Path(tmp)/"saved.db"))
        self.account="user-a"

    def write(self,op,kind="later",**params):
        return db.change(self.account,db.Change(profile=db.profile(self.account),op=op,kind=kind,**params))["items"]

    def test_multiple_collection_order_with_repeated_tracks(self):
        self.assertEqual(db.stamp(self.account),0)
        self.assertEqual(db.saved_tracks(self.account),[])
        rows=self.write("add",tracks=[track(1),track(4),track(1,title="Repeat"),track(6)])
        self.assertEqual([r["id"] for r in rows],["video000001","video000004","video000006"])
        self.assertEqual(db.read(self.account)["later"],rows)
        self.assertEqual(rows[0]["track"]["title"],"Favorite 1")
        self.write("bookmark","moment",tracks=[track(1)],name="Conversa",position=95)
        self.write("save","session",tracks=[track(9),track(1)],name="Saved mix")
        songs=db.saved_tracks(self.account)
        self.assertEqual([s["videoId"] for s in songs],["video000001","video000004","video000006"])
        self.assertEqual(songs[0]["savedKinds"],["moment","later"])
        all_saves=db.saved_tracks(self.account,queues=True)
        self.assertEqual(len(all_saves),4)
        self.assertEqual(all_saves[1]["savedKinds"],["session","moment","later"])
        mark=db.read(self.account)["moment"][0]
        self.write("remove","moment",id=mark["id"])
        self.assertEqual(db.saved_tracks(self.account)[0]["savedKinds"],["later"])

    def test_no_playlist_or_account_handles_retained(self):
        invalid=track(1,setVideoId="secret",tokens={"secret":"secret"},pinTokens=["secret"],
                      thumb="file:///private",artistTokens="secret",playId="alternate")
        for op,kind in [("add","later"),("save","session"),("bookmark","moment")]:
            self.write(op,kind,tracks=[invalid],name="Música")
        raw=db.FILE.read_bytes()
        self.assertNotIn(b"secret",raw)
        self.assertNotIn(b"private",raw)
        summary=db.read(self.account)
        self.assertNotIn("alternate",str(summary))
        self.assertNotIn("tracks",summary["session"][0])
        self.assertIn("Música",str(summary))

    def test_reopen_rename_and_delete(self):
        queue=self.write("save","session",name=" Trip  ",tracks=[track(1),track(2),track(1)],cursor=2,position=49)[0]
        self.assertEqual(queue["name"],"Trip")
        self.assertEqual(queue["size"],3)
        self.assertEqual(queue["seconds"],555)
        start=db.stamp(self.account)
        self.write("rename","session",name="Le matin",id=queue["id"])
        data=db.session(self.account,queue["id"])
        self.assertEqual((data["cursor"],data["position"],data["name"]),(2,49,"Le matin"))
        self.assertEqual(data["tracks"][1]["videoId"],"video000002")
        self.assertEqual(data["tracks"][0],data["tracks"][2])
        self.write("remove","session",id=queue["id"])
        with self.assertRaises(AppError):db.session(self.account,queue["id"])
        self.assertGreater(db.stamp(self.account),start)
        self.assertFalse(db.read(self.account)["session"])

    def test_profile_isolation_and_stale_change(self):
        queue=self.write("save","session",name="Test",tracks=[track(1)])[0]
        self.write("pin","pin",id="123")
        self.assertEqual(len(db.read(self.account)["pin"]),1)
        for other in ("", "user-b"):
            self.assertEqual(db.stamp(other),0)
            self.assertFalse(db.read(other)["pin"])
            self.assertFalse(db.saved_tracks(other,queues=True))
            with self.assertRaises(AppError):db.session(other,queue["id"])
            with self.assertRaises(AppError):db.change(other,db.Change(profile=db.profile(self.account),op="remove",id="123",kind="pin"))
        self.assertEqual(db.profile(""),"guest")
        self.assertNotIn(self.account,db.profile(self.account))

    def test_input_validation_and_atomicity(self):
        with self.assertRaises(ValidationError):db.Song(**track(2,videoId="../x?"))
        with self.assertRaises(ValidationError):db.Song(**track(3,seconds=-7))
        with self.assertRaises(AppError):self.write("save","session",name="x",cursor=1,tracks=[track(1)])
        with self.assertRaises(AppError):self.write("rename","moment",id="none",name="Note")
        with self.assertRaises(AppError):self.write("save","session",name="   ",tracks=[track(1)])
        with self.assertRaises(AppError):self.write("bookmark","moment")
        self.assertEqual(db.stamp(self.account),0)

    def test_two_windows_writing_while_searching(self):
        def save(i):
            self.write("add",tracks=[track(i)])
            return len(db.saved_tracks(self.account))
        with ThreadPoolExecutor(6) as pool:
            sizes=list(pool.map(save,range(24)))
        self.assertGreaterEqual(min(sizes),1)
        self.assertEqual(len(db.read(self.account)["later"]),24)
        self.assertEqual(db.stamp(self.account),24)


class Api(unittest.TestCase):
    def setUp(self):
        tmp=self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(db,"FILE",Path(tmp)/"saved.db"))
        self.enterContext(patch.object(bridge,"KEY",""))
        self.fake=FakeYouTube()
        self.fake.sapisid=self.id()
        connect(self.fake)
        library.signed_in()
        youtube.seen.clear()
        self.client=self.enterContext(TestClient(server.app,base_url="http://localhost:27564"))
        self.key=db.profile(library.account_key)

    def test_profiled_mutations_over_http(self):
        payload={"profile":self.key,"op":"save","kind":"session","name":"Sonhos","tracks":[track(1),track(2)]}
        self.assertEqual(self.client.get("/api/ping").json(), {"app": "moresic", "version": server.VERSION})
        self.assertEqual(self.client.get("/api/status").json()["version"], server.VERSION)
        row=self.client.post("/api/collection",json=payload).json()["items"][0]
        fetched=self.client.get("/api/collection").json()
        self.assertEqual(fetched["profile"],self.key)
        self.assertEqual(fetched["session"],[row])
        self.assertEqual(self.client.get("/api/collection/"+row["id"]).json()["tracks"][1]["title"],"Favorite 2")
        self.assertEqual(self.client.post("/api/collection",json={**payload,"profile":"wrong"}).status_code,400)
        self.assertEqual(self.client.post("/api/collection",json=payload,headers={"Origin":"https://outside.test"}).status_code,403)
        self.assertEqual(self.client.post("/api/collection",json={**payload,"cursor":-1}).status_code,422)

    def test_stale_search_never_flashes_deleted_result(self):
        local=track(27)
        remote=track(26)
        args={"query":"Favorite"}
        first={"query":"Favorite","songs":[remote],"mine":[local],"top":local}
        with patch.object(server,"run",return_value=(first,"")) as request:
            url="/api/do/search"
            self.assertEqual(self.client.post(url,json=args).json(),first)
            warm=self.client.post(url,json=args)
            self.assertEqual(warm.json(),first)
            self.assertNotIn("X-Stale",warm.headers)
            self.assertEqual(request.call_count,1)
            self.client.post("/api/collection",json={"profile":self.key,"op":"remove","id":local["videoId"]})
            stale=self.client.post(url,json=args)
            self.assertEqual(stale.headers.get("X-Stale"),"1")
            self.assertEqual(stale.json()["songs"],[remote])
            self.assertNotIn(local["videoId"],stale.text)
            self.assertNotIn("_ranking_revision",stale.text)
            request.return_value=({"partial":["songs"],"songs":[],"mine":[]},"")
            self.client.post(url,json=args,headers={"X-Fresh":"1"})
            self.assertEqual(self.client.post(url,json=args).json()["songs"],[remote])

    def test_device_queries_do_not_persist_private_hits(self):
        for name in ("search","search_music"):
            with patch.object(server,"run",side_effect=[({"device":True,"results":[track(91)]},""),
                                                        ({"device":True,"results":[]},"")]) as request:
                args={"query":"is:later"}
                self.assertTrue(self.client.post("/api/do/"+name,json=args).json()["results"])
                self.assertFalse(self.client.post("/api/do/"+name,json=args).json()["results"])
                self.assertEqual(request.call_count,2)

    def test_playlist_import_keeps_repeats_only_on_request(self):
        songs=[youtube.track(song(i)) for i in [1,3,1]]
        inputs={"title":"Selected songs","profile":self.key,"video_ids":[s["videoId"] for s in songs]}
        rejected=self.client.post("/api/do/create_playlist",json={**inputs,"profile":"previous"})
        self.assertEqual(rejected.status_code,400)
        self.assertFalse(self.fake.lists)
        for keep,expected in [(True,3),(False,2)]:
            data=actions.run("create_playlist",{**inputs,"allow_duplicates":keep},actions.Context())[0]
            self.assertEqual(data["added"],expected)
            saved=library.tracks(data["playlist_id"])["tracks"]
            self.assertEqual([s["videoId"] for s in saved],inputs["video_ids"][:expected])


if __name__=="__main__":
    unittest.main()
