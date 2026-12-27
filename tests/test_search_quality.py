"""Deterministic ranking challenges. All catalogue rows and play counts here are fabricated.

Run python test_search_quality.py --report from tests to include a 15,000-track timing probe.
The results measure this fixed test corpus only. Network latency and provider recall are absent.
"""
from __future__ import annotations

import random
import statistics
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake import HOME  # noqa: E402  No access to the real library, account or play log.
from moresic import search  # noqa: E402


def song(key, title, artist="Sol Norte", **fields):
    return dict(videoId=key, title=title, artists=artist, **fields)


def card(key, title, kind="artist", subtitle="Artist", **fields):
    return dict(id=key, title=title, kind=kind, subtitle=subtitle, **fields)


# Popularity and catalogue order deliberately favour some incorrect results.
TRACKS = [
    song("karaoke", "Pôr do Sol (Karaokê)", "Sol Norte", views="3.5B"),
    song("wrong", "Pôr do Sol", "Casa do Mar", views="3.5B"),
    song("remix", "Pôr do Sol (Maré Remix)", views="1B"),
    song("cover", "Pôr do Sol - Acoustic Cover", "Sol Norte Covers", views="900M"),
    song("night", "Pôr do Sol (Nightcore)", views="400M"),
    song("ao", "Pôr do Sol (Ao Vivo em Recife)", album="Festival", views="7.1M"),
    song("ac", "Pôr do Sol - Acústico", album="Rádio", views="600k"),
    song("instr", "Pôr do Sol (Instrumental)"),
    song("slow", "Pôr do Sol (Slowed + Reverb)"),
    song("studio", "Pôr do Sol [Official Audio]", album="Praia", views="17M"),
    song("new", "Carry Me Away", "Reef", views="900M"),
    song("off", "Carry Me", "Reef", available=False, views="500M"),
    song("official", "Reef – Carry Me (Official Music Video) [4K]", "ReefVEVO", video=True),
    song("shorter", "Us Against the World", "Moonlight", views="2B"),
    song("us", "US", "Kai"),
    song("prefix", "Anomaly", "Sem Fim", views="3B"),
    song("a", "A", "Oito"),
    song("art", "Alteridade", "A"),
    song("fly", "Fly By Night", "Blue Skies"),
    song("voo", "Voo", "Lua Nova"),
    song("tiny", "Voto", "Lua Nova"),
    song("liveA", "Live Forever", "Northern Coast"),
    song("liveB", "Live Forever (Ao Vivo)", "Northern Coast", views="3.6B"),
    song("studioA", "Volta", "Júlia & Caio"),
    song("studioB", "Volta (Radio Edit)", "Júlia & Caio", views="500M"),
    song("studioC", "Volta (Piano Version)", "Júlia & Caio", views="1.5B"),
    song("released", "Velvet Rain (Remastered 2022)", "Ruby", album="Mirrors", year=1993),
    song("reissue", "Velvet Rain", "Ruby", album="Revival", year=2023, views="100M"),
    song("oldv", "High Tide", "Evening", year=1999),
    song("newv", "High Tide", "Evening", year=2021, views="900M"),
    song("old", "Saudade da Cidade", "João Verde", year=1987, genre="Bossa Nova"),
    song("newer", "Saudade da Cidade", "João Azul", date="2019-08-29", genres=["Samba", "MPB"], views="500M"),
    song("accent", "Coração de Aço", "Júlio & Marina", album="Canções de Verão"),
    song("collab", "Deixa Chover (feat. Nalu)", "Céu de Abril, Nalu"),
    song("alias", "Saffron", "Purple Sunset", artistAliases=["PS Collective", "P.S."]),
    song("alias2", "Saudação", "北の海 (Northern Sea)", album="Atlantis"),
    song("dotted", "Co-Op", "A.C. Duo"),
    song("punct", "L'été d'Anna", "MØ & Lœl"),
    song("slash", "Two-Face", "AC/DC"),
    song("styled", "Don't Stop", "P!nk"),
    song("arabic", "الطَّريق", "وائل"),
    song("han", "青空の下", "緑"),
    song("hangul", "별빛", "서쪽"),
    song("cyr", "Свет ночи", "Берег"),
    song("hindi", "नदी का गीत", "वर्षा"),
    song("typo", "Silent Current", "Aurora Lane", album="Northern Sea"),
    song("typo2", "Silent Curtain", "Aurora Slate", views="2B"),
    song("spaced", "StarLight", "Northwind"),
    song("noSpace", "North Wind", "Starlight Five"),
    song("space", "Deep Sea", "Afterglow"),
    song("split", "Deepsea Diver", "Afterglow", views="2.8B"),
    song("noisy", "Until the Fall (Official Lyric Video) [HD]", "The June Band"),
    song("noisy2", "Until the Fallen", "The June Band", views="1B"),
    song("fake", "Silent Current", "Aurora Lane Karaoke", views="1B"),
    song("special", "Echo", "Nova"),
    song("special2", "Echo (En Vivo)", "Nova", views="8B"),
    song("special3", "Echo (Unplugged)", "Nova", views="500M"),
    song("special4", "Echo (Sped Up)", "Nova"),
    song("special5", "Echo (Slowed + Reverb)", "Nova"),
    song("special6", "Echo (Backing Track)", "Nova", views="2B"),
    song("date", "1999", "Circles", views="100M"),
    song("late", "19999", "Circles", views="1B"),
]


QUERIES = {
    "artist and title": {
        "por do sol sol norte": "studio", "Sol Norte — Pôr do Sol": "studio",
        "Pôr do Sol by Sol Norte": "studio", "Pôr do Sol de Sol Norte": "studio",
        "deixa chover por ceu de abril": "collab", "deixa chover nalu": "collab",
        "fly by night": "fly", "saffron ps collective": "alias", "saffron P.S.": "alias",
        "northern sea saudacao": "alias2", "saffron artist:\"PS Collective\"": "alias",
        "Northern Coast live forever": "liveA", "live forever": "liveA",
        "northern coast live forever ao vivo": "liveB",
    },
    "language and punctuation": {
        "coracao de aco": "accent", "Coração de Aço júlio e marina": "accent",
        "artista:\"Júlio & Marina\" álbum:\"Canções de Verão\"": "accent",
        "deixa chover céu de abril": "collab", "AC duo co-op": "dotted",
        "lete d’anna": "punct", "mo and loel": "punct", "ACDC twoface": "slash",
        "p!nk dont stop": "styled", "pink don't stop": "styled",
        "الطريق": "arabic", "空の下": "han", "서쪽 별빛": "hangul", "свет ночи": "cyr",
        "नदी का गीत": "hindi", "北の海": "alias2",
    },
    "typos and boundaries": {
        "silnet currnet": "typo", "silnt current": "typo", "sielnt aurora lane": "typo",
        "slient currnet aurora lnae": "typo", "aurora slate silent": "typo2",
        "corracao de aco": "accent", "saudade cidade joao vered": "old",
        "north wind": "noSpace", "northwind starlight": "spaced", "deepsea": "space",
        "US": "us", "A": "a", "voo": "voo", "kai us": "us",
        "1999": "date", "carry me reef": "official", "until the fall": "noisy",
    },
    "recording intent": {
        "sol norte por do sol live": "ao", "sol norte por do sol ao vivo": "ao",
        "por do sol acoustic": "ac", "por do sol acustico": "ac", "por do sol remix": "remix",
        "por do sol mare remix": "remix", "por do sol instrumental": "instr",
        "por do sol karaoke": "karaoke", "por do sol cover": "cover", "por do sol slowed": "slow",
        "por do sol nightcore": "night", "sol norte por do sol -live": "studio",
        "volta": "studioA", "volta radio edit": "studioB", "volta piano version": "studioC",
        "echo": "special", "echo live": "special2", "echo ao vivo": "special2",
        "echo acústico": "special3", "echo nightcore": "special4",
        "echo slowed": "special5", "echo instrumental": "special6",
    },
    "year and genre": {
        "1999 High Tide": "oldv", "2021 High Tide": "newv",
        "saudade da cidade 1987": "old", "saudade da cidade 2019": "newer",
        "saudade da cidade bossa nova": "old", "saudade da cidade samba": "newer",
        "MPB João": "newer", "Velvet Rain 1993": "released", "Velvet Rain 2023": "reissue",
    },
}
CARDS = [
    card("impersonator", "Sol Norte Covers", subtitle="500 subscribers"),
    card("sun", "Sol Norte", subtitle="1,7 mi subscribers"),
    card("c1", "Silent Current", "playlist", "Hits from the sea"),
    card("unrelated", "Unrelated", "album", "Album, Sol Norte, 2023", artists="Sol Norte"),
    card("artist", "Aurora Lane", subtitle="9M subscribers"),
    card("artist2", "Aurora Slate", subtitle="3M subscribers"),
    card("record", "Canções de Verão", "album", "Album, Júlio & Marina, 2020", artists="Júlio & Marina"),
    card("record2", "Canções de Verão", "album", "Album, The Bay, 1989", artists="The Bay"),
    card("type", "ECHO", subtitle="49 subscribers"),
    card("type2", "Norte Sol", subtitle="1.2B subscribers"),
    card("genre", "Quiet Samba", "playlist", "Marco, 25 tracks"),
]
CROSS_TYPE = {
    "Sol Norte": "sun", "aurora lane": "artist", "artist:\"Aurora Lane\"": "artist",
    "artist:\"Sol Norte\"": "sun", "aurora slate": "artist2",
    "silent current": "typo", "echo": "special", "Sol Norte Pôr do Sol": "studio",
    "Canções de Verão": "record", "album:\"Canções de Verão\" artist:\"The Bay\"": "record2",
    "Canções de Verão 1989": "record2", "Quiet Samba": "genre",
    "Pôr do Sol remix": "remix", "AURROA LANE": "artist",
}


def local_index(tracks):
    idx = search.Index()
    with patch.object(search, "DATA_DIR", HOME / "quality-no-storage"):
        idx.build([{"title": "Collection", "tracks": tracks}], [])
    return idx


def measure():
    idx = local_index(TRACKS)
    cases = {"local": [], "catalogue": [], "top card": []}
    for group in QUERIES.values():
        for text, expected in group.items():
            q = search.read(text)
            for name, rows in (("local", idx.find(q, 10)), ("catalogue", search.rank_songs(q, [(1, TRACKS)], {})[:10])):
                ids = [t["videoId"] for t in rows]
                rank = ids.index(expected) + 1 if expected in ids else None
                cases[name].append((text, expected, ids[:1], rank))
    for text, expected in CROSS_TYPE.items():
        q = search.read(text)
        # The provider's featured card can be popular, wrong or of the wrong type.
        found = search.everything(q, lambda kind, n: [{**CARDS[0], "top": True}, *CARDS[1:], *TRACKS] if kind is None else [], {})
        row = found["top"] or {}
        key = row.get("id") or row.get("videoId")
        cases["top card"].append((text, expected, [key], 1 if expected == key else None))
    return cases


def report():
    for name, rows in measure().items():
        hits = sum(rank == 1 for *_, rank in rows)
        rr = sum(1 / rank if rank else 0 for *_, rank in rows) / len(rows)
        print(f"{name:12} {hits}/{len(rows)} top-1, {rr:.3f} MRR@{1 if name == 'top card' else 10}")
        for text, expected, actual, rank in rows:
            if rank != 1:
                print(f"  {text} -> {actual} expected {expected}, rank {rank}")


def latency(n=15_000):
    rng = random.Random(9220)
    syllables = "al mu ta re sor be ti ra tan cin le ne li wo me har san day my nu ja nar ga ca ro la".split()
    vocabulary = ["".join(rng.choices(syllables, k=rng.randint(2, 5))) for _ in range(n)]
    rows = [song(str(i), " ".join(rng.choices(vocabulary, k=3)), vocabulary[i % 954],
                 year=1984+i % 40, album="Album " + str(i % 1700)) for i in range(n)]
    start = time.perf_counter()
    cpu = time.process_time()
    idx = local_index(rows + TRACKS)
    build = (time.perf_counter() - start) * 1000
    cpu_build = (time.process_time() - cpu) * 1000
    queries = ["a", "al", "aur", "sol", "album", "album 101", "langley", "silnet currnet", "volta",
               "por do sol live", "mpb", "1999", "1989", "artist:\"Sol Norte\"", "work missing",
               "coraçao", "silent current", "acdc", "quiet", "northern sea", "volta -live"]
    queries.extend(vocabulary[i] for i in rng.sample(range(n), 18))
    queries.extend(f"{vocabulary[i][:5]} {vocabulary[i+7]}" for i in rng.sample(range(n - 7), 10))
    print(f"{len(rows) + len(TRACKS):,} tracks, {len(idx.words):,} unique terms, {build:.1f} ms build ({cpu_build:.1f} CPU ms)")
    for round_no, repeats in (("cold", 1), ("warm", 3)):
        times = []
        for _ in range(repeats):
            for text in queries:
                start = time.perf_counter()
                idx.find(search.read(text), 12)
                times.append(((time.perf_counter() - start) * 1000, text))
        samples = [t for t, _ in times]
        print(f"{round_no}: median {statistics.median(samples):.2f} ms, "
              f"p95 {statistics.quantiles(samples, n=20)[18]:.2f} ms, worst {max(times)}")


class RankingCorpus(unittest.TestCase):
    def test_search_quality(self):
        for name, rows in measure().items():
            for text, expected, actual, rank in rows:
                with self.subTest(name=name, text=text, expected=expected):
                    self.assertEqual(rank, 1, actual)


if __name__ == "__main__":
    if "--report" in sys.argv:
        report()
        latency()
    else:
        unittest.main()
