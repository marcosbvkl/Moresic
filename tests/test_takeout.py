"""Offline, fabricated Google Takeout watch history. No real exports or accounts."""

import json
import sys
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import HOME  # noqa: E402, F401
from moresic.core import AppError  # noqa: E402
from moresic.takeout import parse_history  # noqa: E402


def item(n=1, **changes):
    video = f"video{n:06d}"
    return {"header": "YouTube Music", "title": "Watched Rain &amp; Wind",
            "titleUrl": "https://music.youtube.com/watch?list=PLexample&v=" + video,
            "subtitles": [{"name": "Julia, Luz - Topic", "url": "https://www.youtube.com/channel/UC123"}],
            "time": "2023-08-20T15:28:15.123456Z", "products": ["YouTube"],
            "irrelevant": "private metadata", **changes}


def encode(data):
    return json.dumps(data, ensure_ascii=False).encode("utf-8")


class Takeout(unittest.TestCase):
    def test_exported_shape_and_data_minimization(self):
        result = parse_history(b"\xef\xbb\xbf" + encode([item()]))
        self.assertEqual(result["skipped"], 0)
        self.assertEqual(result["rows"], [{
            "origin": "takeout", "videoId": "video000001", "title": "Rain & Wind",
            "at": datetime.fromisoformat("2023-08-20T15:28:15.123456+00:00").timestamp(),
            "artists": "Julia, Luz", "artist_names": ["Julia, Luz"], "artist_ids": ["UC123"],
            "thumb": "", "length": 0, "seconds": 0,
        }])

    def test_portuguese_and_unknown_channel(self):
        names = [{"name": "Céu - Tópico", "url": "https://music.youtube.com/channel/UC456"},
                 {"name": "Rio", "url": "https://example.invalid/channel/UC999"},
                 {}, {"name": "Rio - Topic"}, None]
        result = parse_history(encode([
            item(1, title="Assistiu a Canção da Manhã", subtitles=names),
            item(2, title="Você assistiu: Pôr do Sol", subtitles=None),
            item(3, title="Assistiu A Minha Casa", subtitles=[]),
            item(4, title="Assistiu à Chuva", subtitles="not a list"),
        ]))
        rows = result["rows"]
        self.assertEqual([r["title"] for r in rows], ["Canção da Manhã", "Pôr do Sol", "A Minha Casa", "Chuva"])
        self.assertEqual(rows[0]["artist_names"], ["Céu", "Rio"])
        self.assertEqual(rows[0]["artist_ids"], ["UC456", ""])
        self.assertEqual(rows[1]["artists"], "")

    def test_only_explicit_youtube_music(self):
        result = parse_history(encode([
            item(1, header="YouTube", title="Watched YouTube Music"),
            item(2, header="YouTube Music Premium"),
            item(3, header=None),
            item(4, header="YouTube", titleUrl="https://www.youtube.com/watch?v=video000004&origin=music.youtube.com"),
            item(5, header="YouTube", titleUrl="https://music.youtube.com/watch?v=video000005"),
            item(6, titleUrl="https://youtu.be/video000006"),
            item(7, header=None, titleUrl="https://music.youtube.com/watch?v=video000007"),
            item(8, titleUrl="https://www.youtube.com/watch?v=video000008"),
            item(9, titleUrl="https://m.youtube.com/watch?v=video000009"),
            item(10, titleUrl="https://youtube.com/watch?v=video000010"),
            item(11, header="YouTube", title="Watched An Artist - Official Music Video",
                 products=["YouTube Music"], titleUrl="https://www.youtube.com/watch?v=video000011"),
            item(12),
        ]))
        self.assertEqual(result["skipped"], 11)
        self.assertEqual([r["videoId"] for r in result["rows"]], ["video000012"])

    def test_same_song_on_ordinary_youtube_never_counts_even_for_topic_and_music_categories(self):
        plays = [item()]
        for header in ("YouTube", "YouTube Music", "", None):
            for host in ("www.youtube.com", "m.youtube.com", "youtube.com", "youtu.be"):
                plays.append(item(header=header, time="2023-09-10T03:35:27Z",
                                  titleUrl=f"https://{host}/watch?v=video000001",
                                  category="Music", videoType="MUSIC_VIDEO_TYPE_ATV", products=["YouTube Music"]))
        result=parse_history(encode(plays))
        self.assertEqual(len(result["rows"]), 1)
        self.assertEqual(result["skipped"], 16)

    def test_inappropriate_or_ambiguous_links(self):
        links = [None, 42, "https://music.youtube.com.evil.invalid/watch?v=video000001",
                 "https://music.youtube.com@example.invalid/watch?v=video000001",
                 "https://example.invalid@music.youtube.com/watch?v=video000001",
                 "https://music.youtube.com/playlist?list=PLx&v=video000001",
                 "https://www.youtube.com/watch?v=video000001&v=video000002",
                 "https://music.youtube.com/watch?v=short", "https://youtube.com/watch?v=not-okay$01",
                 "https://[invalid/watch?v=video000001", "ftp://youtube.com/watch?v=video000001"]
        result = parse_history(encode([item(titleUrl=url) for url in links] + [item(9)]))
        self.assertEqual(result["skipped"], len(links))
        self.assertEqual([r["videoId"] for r in result["rows"]], ["video000009"])

    def test_unavailable_and_non_watch_actions(self):
        bad = ["Watched [Deleted video]", "Watched Private video", "Assistiu a Vídeo excluído",
               "Assistiu a um vídeo que foi removido", "Watched a video that has been removed",
               "Watched https://www.youtube.com/watch?v=video000001", "Watched video000001",
               "Watched  ", "Searched for Weather", "Liked this", "", None, 34]
        result = parse_history(encode([item(title=title) for title in bad] + [item(8)]))
        self.assertEqual(result["skipped"], len(bad))
        self.assertEqual(result["rows"][0]["videoId"], "video000008")

    def test_deduplication_uses_video_and_exact_instant(self):
        result = parse_history(encode([
            item(), item(), item(time="2023-08-20T12:28:15.123456-03:00"),
            item(2), item(time="2023-08-20T15:28:15.123455Z"),
        ]))
        self.assertEqual(result["skipped"], 2)
        rows = result["rows"]
        self.assertEqual([r["videoId"] for r in rows], ["video000001", "video000001", "video000002"])
        self.assertLess(rows[0]["at"], rows[1]["at"])
        self.assertEqual(rows[1]["at"], rows[2]["at"])

    def test_no_guessing_dates(self):
        invalid = [None, 17, "now", "2023-10-20", "2023-01-01T00:00:00",
                   "2023-02-29T00:00:00Z", "2023-01-01T00:00:00+01:89",
                   "1965-01-01T00:00:00Z", "2999-01-01T00:00:00Z"]
        result = parse_history(encode([item(time=t) for t in invalid] + [item(3), None, [], 42]))
        self.assertEqual(result["skipped"], len(invalid)+3)
        self.assertEqual(len(result["rows"]), 1)

    def test_distinct_sub_microsecond_plays(self):
        data = [item(time=f"2023-08-20T15:28:15.{part}Z") for part in ("123456001", "123456900", "123456900")]
        result = parse_history(encode(data))
        self.assertEqual(result["skipped"], 1)
        self.assertLess(result["rows"][0]["at"], result["rows"][1]["at"])

    def test_invalid_or_nonmatching_archive(self):
        for payload in (b"", b"\xff\xff", b"PK\x03\x04", b"{}", b"[", b"<html>", b"[[]]",
                        encode([item()])[:-1], encode([item()])[:-1] + b",]", encode([item()]) + b"junk",
                        encode([item()])[:-1] + b",NaN]"):
            with self.subTest(payload=payload[:8]), self.assertRaisesRegex(AppError, "watch-history.json"):
                parse_history(payload)
        for data in ([], [item(header="YouTube")], [item(title="Watched [Private video]")]):
            with self.assertRaisesRegex(AppError, "YouTube Music"):
                parse_history(encode(data))
        with patch("moresic.takeout._MAX_BYTES", 16), self.assertRaisesRegex(AppError, "MiB"):
            parse_history(encode([item()]))

    def test_chunk_boundaries_and_order(self):
        payload = encode([item(i, title="Watched Céu do Sul 🎵") for i in range(600)])
        with patch("moresic.takeout._CHUNK", 127):
            result = parse_history(payload)
        self.assertEqual(len(result["rows"]), 600)
        self.assertEqual(result["rows"][-1]["videoId"], "video000599")
        self.assertEqual(result["rows"][-1]["title"], "Céu do Sul 🎵")


if __name__ == "__main__":
    unittest.main()
