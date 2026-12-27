"""Automatic choices have a higher threshold than suggestions in the search box."""
import itertools
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fake  # noqa: E402,F401  isolated MORESIC_HOME
from moresic import actions, matching, search  # noqa: E402


def song(name, artist="The Orchard", key="chosen", **kwargs):
    return dict(videoId=key, title=name, artists=artist, available=True, **kwargs)


def choose(raw, items, original=None, avoid=()):
    q = matching.parse(raw, original)
    return matching.confident(q, matching.rank(q, items, avoid))


class MatchTests(unittest.TestCase):
    def test_short_and_numbered_titles(self):
        for word, near in [("Go","Going"),("I","Ice"),("Song 5","Song 50"),("Parte 2","Parte 12"),
                           ("Prelude No. 3","Prelude No. 4"),("Water","Watershed"),("Song 01","Song 1")]:
            with self.subTest(title=word):
                self.assertIsNone(choose("The Orchard - " + word,[song(near)]))
                self.assertIsNotNone(choose("The Orchard - " + word,[song(word)]))

    def test_versions_and_uploads(self):
        for wrong in ["Cover", "Ao vivo", "Remix", "Karaoke", "Acoustic", "Sped Up", "8D", "Instrumental",
                      "Binaural remix", "Extended version", "Live at the Hall", "Slowed + Reverb"]:
            self.assertIsNone(choose("The Orchard - Valley", [song(f"Valley ({wrong})")]),wrong)
        for tag in ["(2022 Remaster)", "(Official Audio)", "[Official Music Video]", " - Remastered 1997",
                    " (Official Lyric Video)", " (Videoclipe oficial)"]:
            self.assertIsNotNone(choose("The Orchard - Valley",[song("Valley "+tag)]),tag)
        self.assertIsNotNone(choose("The Orchard - Valley (live)",[song("Valley - Ao Vivo")]))
        self.assertIsNotNone(choose("The Orchard - Valley (acoustic)",[song("Valley (Acústico)")]))
        self.assertIsNone(choose("The Orchard - Valley (live)", [song("Valley")]))
        self.assertIsNone(choose("The Orchard - Valley", [song("The Orchard - Valley", "Karaoke Channel",video=True)]))
        self.assertIsNotNone(choose("The Orchard - Valley", [song("The Orchard - Valley (Official Video)", "TheOrchardVEVO",video=True)]))
        self.assertIsNotNone(choose("Live - Tomorrow", [song("Tomorrow","Live")]))

    def test_movement_numbers_and_joiners_inside_titles(self):
        for title in ("Day By Day","Stand By Me","A Casa por um Fio"):
            self.assertIsNotNone(choose(title,[song(title)]))
        for first,second in [("Op. 9: II. Allegro","Op. 9: I. Allegro"),("Nocturnes II","Nocturnes III")]:
            self.assertIsNone(choose("",[song(second)],song(first)))

    def test_localized_and_swapped(self):
        cases=[
            ("1. Miragem - O Amanhã", "O Amanha", "Mirágem"),
            ("O Amanhã — Miragem", "O Amanha", "Miragem"),
            ("O Amanhã por Miragem", "O Amanha", "Miragem"),
            ("O Amanha by Miragem", "O Amanha", "Miragem"),
            ("  Miragem – O Amanhã [3:21]  ", "O Amanha", "Miragem"),
            ('artista:Miragem título:"O Amanhã"', "O Amanhã", "Miragem"),
            ("音楽家 - 明日の森","明日の森","音楽家"),
            ("V.O.X. - Coastline", "Coastline","Vox"),
            ("Miragem - Cartogrpahy", "Cartography", "Miragem"),
            ("The Ochard - Valley", "Valley", "The Orchard"),
            ("The Orchard - Haze", "Haze (feat. Mika)", "The Orchard, Mika"),
            ("The Orchard - Haze feat. Mika", "Haze", "The Orchard, Mika"),
            ("Coastline The Orchard", "Coastline","The Orchard"),
            ("The Orchard Moonlight", "Moonlight","The Orchard"),
            ("South - The Sea", "The Sea", "South - Topic"),
        ]
        for raw,title,artist in cases:
            with self.subTest(raw=raw):
                self.assertIsNotNone(choose(raw,[song(title,artist)]))

    def test_skip_ambiguous_weak_and_unplayable(self):
        self.assertIsNone(choose("Haze",[song("Haze"),song("Haze","Mika","2")]))
        self.assertIsNone(choose("The Orchard - Haze",[song("Haze","Mika")]))
        self.assertIsNone(choose("The Orchard - Haze feat. West",[song("Haze","The Orchard, South")]))
        self.assertIsNone(choose("The Orchard - Haze",[song("Haze",episode=True)]))
        self.assertIsNone(choose("The Orchard - Haze",[{**song("Haze"),"available":False}]))
        self.assertIsNone(choose("The Orchard - Haze",[song("Haze")],avoid=["chosen"]))
        self.assertIsNone(choose("The Orchard - A Garden in the City",[song("A Garden in the City of Lights")]))
        self.assertIsNone(choose("The Orchard - Song Part Three",[song("Song Part Five")]))

    def test_reference_for_failed_playback(self):
        original=song("On and On",key="original",seconds=208,people=[dict(name="The Orchard",id="uc1")],explicit=False)
        right=song("On and On (Remastered)",seconds=207,people=[dict(name="The Orchard",id="uc1")])
        self.assertEqual(choose("",[right],original),right)
        self.assertIsNone(choose("",[song("On and On",seconds=130)],original))
        self.assertIsNone(choose("",[song("On and On",seconds=208,explicit=True)],original))
        self.assertIsNone(choose("",[song("On and On",seconds=208,people=[dict(name="The Orchard",id="uc8")])],original))

    def test_robust_to_source_order(self):
        options=[song("Borealis","The Orchard","right"),
                 song("Borealis (Instrumental)","The Orchard","mix"),
                 song("Borealis","Wrong Artist","other"),
                 song("Borealis","The Orchard","video",video=True),
                 song("Borealis in the Mountains","The Orchard","long")]
        for order in itertools.permutations(options):
            self.assertEqual(choose("The Orchard - Borealis",order)["videoId"],"right")

    def test_batch_local_remote_review_and_positions(self):
        local=song("Distance",key="local")
        other=song("North", key="remote")
        first=song("Shortwave",key="a")
        second=song("Shortwave",artist="Another artist",key="b")
        lookup=search.Index()
        lookup.build([{"id":"a","title":"Saved","tracks":[local]}],[])
        def ask(text,kind,limit):
            if kind=="videos": return []
            if text=="The Orchard North": return [other]
            if text=="Shortwave": return [first,second]
            return []
        lines=["The Orchard - Distance","Shortwave","The Orchard - North","The Orchard - Distance","Nowhere"]
        with patch.object(actions,"_ask_catalog",side_effect=ask) as remote, patch.object(actions,"_fresh_index"),patch.object(search,"index",lookup):
            response=actions.match_songs(actions.Context(),lines)[0]
        self.assertEqual([t["videoId"] for t in response["tracks"]], ["local","remote","local"])
        self.assertEqual([m["videoId"] for m in response["matches"]], ["local",None,"remote","local",None])
        self.assertEqual(response["not_found"],["Shortwave","Nowhere"])
        self.assertEqual([t["videoId"] for t in response["matches"][1]["options"]], ["a","b"])
        self.assertFalse(any("Distance" in call.args[0] for call in remote.call_args_list))


if __name__ == "__main__":
    unittest.main()
