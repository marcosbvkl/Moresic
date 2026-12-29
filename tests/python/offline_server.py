"""Loopback-only app fixture for tests/ui/integration.cjs.

It runs the regular HTML and JSON routes, local caches, SQLite saves, ranking,
settings and mutation code. Only the music provider is replaced. The browser
also supplies a silent player stub with no external requests.
"""
import asyncio
import os
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path

import uvicorn


def outbound_guard(event, args):
    if event=="socket.connect":
        address=args[1]
        if not isinstance(address,tuple) or address[0] not in ("127.0.0.1","::1"):
            raise RuntimeError("The isolated test server has no external network access.")


def main():
    sys.addaudithook(outbound_guard)
    with tempfile.TemporaryDirectory(prefix="moresic-e2e-") as scratch:
        os.environ["MORESIC_HOME"]=scratch
        os.environ.pop("MORESIC_KEY",None)
        os.environ.pop("OPENAI_API_KEY",None)
        sys.path.insert(0,str(Path(__file__).resolve().parent))
        from fake import FakeYouTube,connect,song
        import app as server
        from moresic import bridge
        from moresic.cache import pages
        from moresic.youtube import library

        # Only made-up metadata in this process. Do not start account renewal,
        # uploader, microphone, scrobbling, desktop or other external services.
        bridge.KEY=""
        server.secret=lambda name:""
        server.signin.find_firefox=lambda:None
        artists=["Orchid Letters","Casa Azul","Canto Norte","West Pool"]
        known=["Blue Canopy","Céu de Vidro","Depois da Chuva","April Again"]

        def make(n,**values):
            name=known[n-1] if n<=4 else ("Moon Station" if n==5 else f"Canopy Study {n}")
            person=artists[n-1] if n<=4 else f"Unheard Act {n}"
            return song(n,title=name,artists=[{"name":person,"id":f"UCstyle{n}"}],
                        album={"name": f"Single {n}", "id": f"MPREb_single_{n}"},
                        resultType="song",videoType="MUSIC_VIDEO_TYPE_ATV",**values)

        class Provider(FakeYouTube):
            def get_home(self,limit=12,**kwargs):
                return [{"title":"Songs for the evening","contents":[make(i) for i in range(5,16)]}]
            def get_explore(self):
                return {"trending":{"items":[make(i) for i in range(25,32)]}}
            def get_watch_playlist(self,videoId=None,limit=25,**opts):
                n=int(videoId.removeprefix("video"))
                # Only Moon Station occurs in more than one radio.
                return {"tracks":[make(n),make(5),make(n+50,isExplicit=True),
                                  *(make(i) for i in range(n*20+100,n*20+114))][:limit]}
            def get_search_suggestions(self,query,**opts):
                return ["Blue Canopy","Canopy Study"]
            def search(self,query,filter=None,limit=25,**opts):
                if query=="Casa Azul" and filter=="albums":
                    time.sleep(.075)  # identifiable provider latency in the browser trace
                    return [
                        dict(title="Casa Azul",artist="West Pool",type="Single",resultType="album",browseId="MPREone"),
                        dict(title="Spring",artist="Casa Azul",type="Single",resultType="album",browseId="MPREtwo"),
                        dict(title="Letters",artist="Casa Azul",type="Album",resultType="album",browseId="MPREthree"),
                    ]
                if filter in (None,"songs"):
                    return [make(1),make(2),make(5),*[make(i) for i in range(60,90)]][:limit]
                return []

        service=Provider()
        service.liked=[make(i) for i in range(1,5)]
        # A music video in a shared history shelf does not prove it was
        # played via YouTube Music. It must not advance the dashboard.
        service.history = [make(2), make(5, header="YouTube", titleUrl="https://music.youtube.com/watch?v=video000005")]
        saved=service.make("Golden Hour Piano",[make(i) for i in (1,2,39,40)])
        connect(service)
        library.signed_in()
        library.playlists(refresh=True)
        library.tracks("LM")
        library.tracks(saved)
        with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as incoming:
            incoming.bind(("127.0.0.1",0))
            # Queue early browser connections before advertising this port.
            incoming.listen(128)
            config=uvicorn.Config(server.app,log_level="warning",access_log=False,ws="none",timeout_graceful_shutdown=5)
            session=uvicorn.Server(config)
            def shutdown():
                sys.stdin.readline()
                session.should_exit=True
            threading.Thread(target=shutdown,daemon=True).start()
            print(incoming.getsockname()[1],flush=True)
            try:
                # Closing a browser with requests in flight on Windows can
                # leave a Proactor transport waiting on a reset socket.
                if sys.platform == "win32":
                    with asyncio.Runner(loop_factory=asyncio.SelectorEventLoop) as runner:
                        runner.run(session.serve(sockets=[incoming]))
                else:
                    session.run(sockets=[incoming])
            finally:
                # Windows cannot release the scratch directory while the page
                # cache is open. Its normal atexit handler runs too late here.
                pages.close()


if __name__=="__main__":
    main()
