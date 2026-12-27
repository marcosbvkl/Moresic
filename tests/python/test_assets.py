"""The page's own files arrive whole, or not at all."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
import fake  # noqa: E402,F401  (selects a scratch profile)
from fastapi.testclient import TestClient  # noqa: E402

import app as server  # noqa: E402
from moresic import bridge  # noqa: E402

URL="/static/models/muse-lite.glb"
FILE=server.ROOT/"static"/"models"/"muse-lite.glb"


class AssetTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(bridge,"KEY",""))
        self.sleep=self.enterContext(patch.object(server.time,"sleep"))
        self.client=TestClient(server.app,base_url="http://localhost:27564",raise_server_exceptions=False)
        self.whole=FILE.read_bytes()

    def refuse(self, times):
        real, self.reads = Path.read_bytes, 0

        def read(path):
            if path.name==FILE.name:
                self.reads+=1
                if self.reads<=times:
                    raise PermissionError(13,"Permission denied")
            return real(path)
        self.enterContext(patch.object(Path,"read_bytes",read))

    def test_a_moment_without_access_is_waited_out(self):
        self.refuse(2)
        got=self.client.get(URL)
        self.assertEqual((got.status_code,self.reads),(200,3))
        self.assertEqual(got.content,self.whole)
        self.assertEqual(got.headers["content-length"],str(len(self.whole)))

    def test_an_unreadable_file_is_an_error_and_not_a_short_answer(self):
        self.refuse(99)
        got=self.client.get(URL)
        self.assertEqual((got.status_code,self.reads),(500,4))
        self.assertIn("detail",got.json())

    def test_types_and_revalidation_stay_as_they_were(self):
        script=self.client.get("/static/js/scenes/temple.js")
        self.assertIn("javascript",script.headers["content-type"])
        self.assertEqual(script.headers["cache-control"],"no-cache")
        again=self.client.get("/static/js/scenes/temple.js",headers={"If-None-Match":script.headers["etag"]})
        self.assertEqual((again.status_code,again.content),(304,b""))
        head=self.client.head(URL)
        self.assertEqual((head.status_code,head.headers["content-length"]),(200,str(len(self.whole))))
        self.assertEqual(self.client.get("/static/nothing.js").status_code,404)
        self.assertEqual(self.client.get("/static/..%2fapp.py").status_code,404)


if __name__=="__main__":
    unittest.main()
