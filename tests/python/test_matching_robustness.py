"""Offline recording identity checks for pastes, playlist repairs and playback fallbacks."""

import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fake  # noqa: E402,F401  Isolate app storage before importing the actions.
from moresic import actions, matching, search  # noqa: E402
from moresic.core import AppError  # noqa: E402


def song(title, artist="The Vale", key="candidate", **fields):
    return {"videoId": key, "title": title, "artists": artist, "available": True, **fields}


def choose(line, candidate):
    request = matching.parse(line)
    return matching.confident(request, matching.rank(request, [candidate]))


class RecordingIdentity(unittest.TestCase):
    def test_edition_after_guest_credit_is_still_a_different_recording(self):
        for edition in ("Karaoke", "Remix", "Ao vivo", "Live", "Instrumental", "Nightcore", "Radio Edit"):
            with self.subTest(edition=edition):
                variant = song(f"Paper Stars (feat. Lea) [{edition}]")
                self.assertIsNone(choose("The Vale - Paper Stars", variant))
                self.assertIsNone(choose("The Vale - Paper Stars feat. Lea", variant))

    def test_substantive_words_must_survive_in_both_directions(self):
        for title in ("Radio Edit", "Extended Mix", "Reprise", "Piano Solo"):
            base = "Over the Glass Bridge"
            edition = f"{base} ({title})"
            with self.subTest(edition=title):
                self.assertIsNone(choose("The Vale - " + edition, song(base)))
                self.assertIsNone(choose("The Vale - " + base, song(edition)))
                self.assertIsNotNone(choose("The Vale - " + edition, song(edition)))
        self.assertIsNone(choose("The Vale Strings - A Blue Morning", song("A Blue Morning")))
        self.assertIsNone(choose("The Vale - A Blue Morning Sunrise", song("A Blue Morning")))

    def test_feature_credits_require_identity(self):
        cases = [
            ("The Vale - West Road feat. West", song("West Road")),
            ("The Vale - Bridge (ft. Li)", song("Bridge", "The Vale, Lima")),
            ("The Vale - Bridge (featuring Lee)", song("Bridge", "The Vale, Leeway")),
            ("The Vale - Bridge (feat. Lea & Ana)", song("Bridge (feat. Lea)")),
            ("The Vale - Bridge (feat. Lea)", song("Bridge", "The Vale, Lua")),
        ]
        for line, candidate in cases:
            with self.subTest(line=line):
                self.assertIsNone(choose(line, candidate))

    def test_feature_credits_can_move_between_fields(self):
        cases = [
            ("The Vale feat. Lea - Paper Stars", song("Paper Stars (feat. Lea)")),
            ("The Vale ft. Lea - Paper Stars", song("Paper Stars", "The Vale, Lea")),
            ("The Vale - Paper Stars feat. Lea", song("Paper Stars", people=[{"name": "The Vale"}, {"name": "Lea"}])),
            ("The Vale - Paper Stars (ft. Lea) [Live]", song("Paper Stars (Live)", "The Vale, Lea")),
            ("The Vale - Paper Stars (feat. Lea & Ana)", song("Paper Stars", "The Vale, Lea, Ana")),
        ]
        for line, candidate in cases:
            with self.subTest(line=line):
                self.assertIsNotNone(choose(line, candidate))

    def test_cover_channel_cannot_impersonate_artist_in_video_title(self):
        line = "The Vale - Paper Stars"
        for uploader in ("Piano Covers", "Cover Studio", "Tribute Band", "Karaoke Channel"):
            with self.subTest(uploader=uploader):
                self.assertIsNone(choose(line, song(line + " (Official Video)", uploader, video=True)))
        self.assertIsNotNone(choose(line, song(line + " (Official Video)", "TheValeVEVO", video=True)))

    def test_localized_distinctions_and_equivalents(self):
        for requested, supplied in (("Live", "En directo"), ("Live", "Versão ao vivo"),
                                    ("Acoustic", "Versão acústica"), ("Instrumental", "Sem voz")):
            with self.subTest(edition=supplied):
                candidate = song(f"Paper Stars ({supplied})")
                self.assertIsNotNone(choose(f"The Vale - Paper Stars ({requested})", candidate))
                self.assertIsNone(choose("The Vale - Paper Stars", candidate))

    def test_multilingual_paste_and_official_annotations(self):
        cases = [
            ("• Névoa — Noite Clara [3:15]", "Noite Clara (Clipe Oficial)", "Nevoa"),
            ("3) Névoa — Noite Clara", "Noite Clara (Remasterizado 2021)", "Névoa"),
            ('artista:"Névoa" título:"Noite Clara"', "Noite Clara [Áudio Oficial]", "Névoa"),
            ("L’été por Chœur", "L'ete", "Choeur"),
            ("佐藤 — 朝焼け", "朝焼け【公式MV】", "佐藤"),
            ("佐藤 — 朝焼け", "朝焼け (Official MV)", "佐藤"),
            ("晨星 — 星海", "星海【官方音樂錄影帶】", "晨星"),
            ("달빛 - 새벽", "새벽 (공식 뮤직비디오)", "달빛"),
            ("نجوم — ليل القمر", "ليل القمر", "نجوم"),
            ("सागर - सुबह", "सुबह", "सागर"),
            ("06. The Vale\tPaper Stars", "Paper Stars", "The Vale"),
        ]
        for line, title, artist in cases:
            with self.subTest(line=line, title=title):
                self.assertIsNotNone(choose(line, song(title, artist, seconds=195)))


class ResolutionActions(unittest.TestCase):
    def resolve(self, line, audio, video):
        def catalogue(text, kind, limit):
            return audio if kind == "songs" else video

        with patch.object(actions, "_ask_catalog", side_effect=catalogue):
            return actions._resolve_recording(matching.parse(line))

    def test_exact_video_beats_a_nearby_audio_title_or_artist(self):
        exact = song("Paper Stars", key="video", video=True)
        for near in (song("Paper Star"), song("Paper Stars", "The Vales")):
            with self.subTest(near=near):
                hit, _ = self.resolve("The Vale - Paper Stars", [near], [exact])
                self.assertEqual(hit, exact)

    def test_declared_album_breaks_a_tie_between_editions(self):
        request = 'artist:"The Vale" title:"Paper Stars" album:"Dusk"'
        other = song("Paper Stars", album="Morning")
        exact = song("Paper Stars", key="video", video=True, album="Dusk")
        hit, _ = self.resolve(request, [other], [exact])
        self.assertEqual(hit, exact)

    def test_known_guest_on_a_failed_playback_survives_replacement(self):
        def recording(key, guest):
            return song("Paper Stars", f"The Vale, {guest}", key,
                        people=[{"name": "The Vale", "id": "uc1"}, {"name": guest, "id": "uc-" + guest}],
                        seconds=201, explicit=False)

        original = recording("old", "Lea")
        wrong = recording("other", "Ada")
        right = recording("right", "Lea")
        candidates = [original, wrong, {**right, "videoId": "tried"}, {**right, "videoId": "adult", "explicit": True}, right]
        with patch.object(actions, "_ask_catalog", return_value=candidates):
            result = actions._match(original["title"], {"old", "tried"}, original=original)
        self.assertEqual(result, right)

    def test_ambiguous_alternatives_are_safe_to_display(self):
        options = [song("Paper Stars", f"Band {i}", f"v{i}", setVideoId="private", tokens={"add": "private"})
                   for i in range(6)]
        hit, review = self.resolve("Paper Stars",
                                   [{**options[0], "available": False, "videoId": "gone"}, *options], options)
        self.assertIsNone(hit)
        self.assertEqual(len(review), 4)
        self.assertEqual(len({t["videoId"] for t in review}), 4)
        self.assertTrue(all(t["available"] and "tokens" not in t and "setVideoId" not in t for t in review))

    def test_mixed_batch_preserves_input_alignment_when_one_source_fails(self):
        local = song("Brisa", "Névoa", "local")
        official = song("Meadow", key="official", video=True)
        ambiguous = [song("Autumn", "The Vale", "a"), song("Autumn", "Sol", "b")]
        index = search.Index()
        index.build([{"id": "fixture", "title": "Saved", "tracks": [local]}], [])

        def catalogue(text, kind, limit):
            if "Meadow" in text:
                if kind == "songs":
                    raise AppError("Synthetic source unavailable")
                return [official]
            if "Autumn" in text:
                return ambiguous
            return []

        lines = ["Névoa - Brisa", "Autumn", "", "The Vale - Meadow", "    ", "No such song", "The Vale - Meadow"]
        with patch.object(actions, "_fresh_index"), patch.object(search, "index", index), \
                patch.object(actions, "_ask_catalog", side_effect=catalogue) as ask:
            data, _ = actions.match_songs(actions.Context(), lines)
        self.assertEqual([t["videoId"] for t in data["tracks"]], ["local", "official", "official"])
        self.assertEqual([row["videoId"] for row in data["matches"]], ["local", None, "official", None, "official"])
        self.assertEqual(data["not_found"], ["Autumn", "No such song"])
        self.assertEqual({t["videoId"] for t in data["matches"][1]["options"]}, {"a", "b"})
        self.assertEqual(data["matches"][3]["options"], [])
        self.assertEqual(sum("Meadow" in call.args[0] and call.args[1] == "videos" for call in ask.call_args_list), 1)


if __name__ == "__main__":
    unittest.main()
