"""Stress the ranking with independent title pairs, shuffled distractors and no-answer cases."""

from __future__ import annotations

import random
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_search_quality import card, local_index, search, song  # noqa: E402


def trial(seed: int, count=18):
    """Each work has a nearly spelled title, a different artist with the same title and noisy uploads."""
    rng = random.Random(seed)
    left = "Gentle Tinted Southern Marble Silent Walking Fading Winter Broken Summers Sunday Raining Violet Crystal Vintage Narrow Harbor Velvet".split()
    right = "Prairie Skies Branches April Meadow Mountain Copper Island River Window Windowpanes Woods Sunset Ocean Hills Valley Market Boulevard".split()
    first = "Cecília Martim José Aurora Micaela Nicolas Juliana Pamela Michelle Aitana Luca Victor Leonor Bernardo Simão Ricardo Raquel Gabriela".split()
    last = "Ribeiro Costa Torres Miranda Correia Rocha Bellini Oliveira Machado Moreira Martins Nunes Lima Campos Figueiredo Pereira Martins Gonçalves".split()
    for names in (left, right, first, last):
        rng.shuffle(names)

    def typo(s, edits=1):
        for _ in range(edits):
            j = rng.randint(1, len(s)-2)
            s = rng.choice([s[:j] + s[j+1] + s[j] + s[j+2:], s[:j] + s[j+1:],
                            s[:j] + "x" + s[j:], s[:j] + "y" + s[j+1:]])
        return s

    catalogue = []
    cases = []
    for i in range(min(count, len(left))):
        work = f"{left[i]} {right[i]}"
        artist = f"{first[i]} {last[i]}"
        title = f"{work} [Official Audio]" if i % 2 == 0 else work
        key = str(i)
        year = 1980 + i
        rows = [song(key, title, artist, year=year, views=str(rng.randrange(1000, 50000))),
                song("duplicate" + key, f"{work} (Official Video)", artist, video=True, year=year),
                song("name" + key, work, artist + " Tribute", views="1.1B"),
                song("other" + key, work, first[i-1] + " " + last[i-1], year=year+30, views="600M"),
                song("near" + key, f"{left[i]} {right[i-1]}", artist, views="40M"),
                song("recital" + key, work + " (Ao Vivo)", artist, views="20M"),
                song("dance" + key, work + " (Club Mix)", artist, views="120M"),
                song("piano" + key, work + " (Piano Version)", artist, views="15M"),
                song("sing" + key, work + " (Karaoke)", artist, views="4.3B"),
                song("trim" + key, work + " Again", artist, views="1.8B"),
                song("blocked" + key, title, artist, available=False, views="5.5B")]
        rng.shuffle(rows)
        catalogue.extend(rows)
        cases += [
            ("performer first", artist + " " + work, key),
            ("spoken", work + " by " + artist, key),
            ("Portuguese", work + " por " + artist, key),
            ("prefix", f"{left[i][:4]} {right[i][:4]} {last[i]}", key),
            ("two typos", f"{typo(left[i])} {typo(right[i])} {last[i]}", key),
            ("heavy typo", f"{typo(left[i],2)} {typo(right[i])} {artist}", key),
            ("year", f"{work} {year}", key),
            ("quoted", f'"{work}" artist:"{artist}" -live', key),
            ("alias live", f"{work} live {last[i]}", "recital"+key),
            ("alias remix", f"{work} remix {last[i]}", "dance"+key),
            ("alias instrumental", f"{work} instrumental {last[i]}", "piano"+key),
        ]
    rng.shuffle(catalogue)
    idx = local_index(catalogue)
    for group, query, expected in cases:
        q = search.read(query)
        key = "".join(i for i in expected if i.isdigit())
        sample = [t for t in catalogue if "".join(i for i in t["videoId"] if i.isdigit()) == key]
        sample.extend(rng.sample([t for t in catalogue if t not in sample], 14))
        rng.shuffle(sample)
        for source, found in (("local", idx.find(q, 10)), ("remote", search.rank_songs(q, [(1, sample)], {})[:10])):
            labels = [t["videoId"].removeprefix("duplicate") for t in found]
            yield source, group, query, expected, labels[0] if labels else "-", labels.index(expected)+1 if expected in labels else None


NEGATIVES = [
    ("Zzxxyy", song("s", "A Brand New Day", views="4B")),
    ("Southern Wind by Northwood", song("s", "Southern Wind", "Different Duo", views="1B")),
    ("Under a Paper Tree by Rain", song("s", "Echo", "Rain")),
    ("Morro Azul (Instrumental)", song("s", "Morro Azul (Live)", "Sea", views="7M")),
    ("Sailing", song("s", "Sailing (Karaoke)", views="4.8B")),
    ("Sailing", song("s", "Sailing (Remix)")),
    ("Sailing", song("s", "Sailing", available=False)),
    ("Blue", song("s", "Blue (Cover)", "Wind", views="8B")),
    ("Fever by Lane", card("c", "Lane", subtitle="50M subscribers")),
    ("Saffron", card("c", "Number One", subtitle="1B subscribers")),
    ("ZX", card("c", "ZXCV", subtitle="50M subscribers")),
    ("1991", song("s", "19912", views="700M")),
    ("1991 Sunset", song("s", "Sunset", year=2023)),
    ("Nocturne 25", song("s", "Nocturne 26")),
    ("Winter Garden", song("s", "Winters Crypt", views="4M")),
    ("artist:Ocean", card("c", "Oceanic", subtitle="30M subscribers")),
    ('"Short Moon"', song("s", "Short Moons")),
    ("Moon -live", song("s", "Moon (Ao Vivo)")),
]


def refused():
    for text, item in NEGATIVES:
        entry = {**item, "top": True}
        found = search.everything(search.read(text), lambda k, n: [entry] if k is None else [], {})
        yield text, found["top"] is None


def report(seed):
    rows = list(trial(seed))
    for source in ("local", "remote"):
        selected = [r for r in rows if r[0] == source]
        wins = sum(r[-1] == 1 for r in selected)
        mrr = sum(1/r[-1] if r[-1] else 0 for r in selected)/len(selected)
        print(f"{seed} {source}: {wins}/{len(selected)} top-1 MRR@10 {mrr:.3f}")
        for group in dict.fromkeys(r[1] for r in selected):
            misses = [r for r in selected if r[1] == group and r[-1] != 1]
            if misses:
                print(f"  {len(misses)} {group} misses, first {misses[0][2:]}")
    wrong = [text for text, ok in refused() if not ok]
    print(f"Abstained on {len(NEGATIVES)-len(wrong)}/{len(NEGATIVES)} no-answer prompts. Missed {wrong}")


def crossed_trials(seed=80917, count=96):
    """Fresh labels with a swap and a letter inserted/deleted inside the swapped pair."""
    rng = random.Random(seed)
    letters = "abcdefghijklmnopqrstuvwxyz"

    def word():
        return "".join(rng.sample(letters, rng.randint(6, 10)))

    rows, cases = [], []
    for i in range(count):
        words = [word(), word()]
        title, first, last, other = " ".join(words), word(), word(), word()
        artist = f"{first} {last}"
        target = song(str(i), title, artist)
        # A longer work by the same artist and a different performer share the title.
        items = [target, song("long" + str(i), title + " Again", artist, views="800M"),
                 song("alt" + str(i), title, f"{word()} {word()}", views="1B"),
                 song("dub" + str(i), title + " (Live)", artist, views="500M")]
        rng.shuffle(items)
        rows.extend(items)
        side = rng.randrange(2)
        v = words[side]
        k = rng.randrange(len(v) - 2)
        if i % 2:
            extra = rng.choice([c for c in letters if c not in v])
            words[side] = v[:k] + v[k+1] + extra + v[k] + v[k+2:]
        else:
            words[side] = v[:k] + v[k+2] + v[k] + v[k+3:]
        if rng.random() < .7:
            w = words[1-side]
            j = rng.randrange(len(w) - 1)
            words[1-side] = w[:j] + w[j+1] + w[j] + w[j+2:]
        typed = " ".join(words)
        query = rng.choice([f"{typed} {artist}", f"{artist} {typed}",
                            f"{typed} by {artist}", f"{typed} por {artist}"])
        negatives = [typed, f"{other} {artist}", f"{artist} {title.split()[0]} {other}",
                     f"{title} {first} {other}", f"{typed} 2005 {artist}"]
        cases.append((target, items, query, negatives))

    idx = local_index(rows)
    for target, items, text, negatives in cases:
        q = search.read(text)
        local = idx.find(q, 1)
        ranked = search.rank_songs(q, [(1, items)], {})
        yield "local", text, bool(local and local[0]["videoId"] == target["videoId"])
        yield "catalogue", text, bool(ranked and ranked[0] == target)
        yield "featured", text, search.pick_top(q, {"songs": ranked}, items[0]) == target
        for bad in negatives:
            q = search.read(bad)
            yield "empty local", bad, not idx.find(q, 1)
            yield "unfeatured", bad, search.pick_top(q, {"songs": [target]}, target) is None


def benchmark():
    prior = [314159, 271828, 9281, 12749, 90751]
    additional = [921738, 942611, 692440, 205044, 105386, 340902, 920514, 729798,
                  726774, 834368, 756953, 677434, 893062, 703120, 1067192]
    for collection, seeds in (("Original", prior), ("Additional", additional)):
        rows = [row for seed in seeds for row in trial(seed)]
        for source in ("local", "remote"):
            group = [row for row in rows if row[0] == source]
            wins = sum(r[-1] == 1 for r in group)
            mrr = sum(1/r[-1] if r[-1] else 0 for r in group) / len(group)
            hard = [row for row in group if row[1] == "heavy typo"]
            print(f"{collection} {source}: {wins}/{len(group)} top-1, MRR@10 {mrr:.5f}, "
                  f"{sum(r[-1] == 1 for r in hard)}/{len(hard)} heavy typos")
            for row in group:
                if row[-1] != 1:
                    print(f"  miss: {row[2:]}")
    generated = list(crossed_trials())
    for category in dict.fromkeys(item[0] for item in generated):
        values = [ok for name, _, ok in generated if name == category]
        print(f"Generated {category}: {sum(values)}/{len(values)}")
    print(f"No-answer prompts: {sum(ok for _, ok in refused())}/{len(NEGATIVES)} correctly unfeatured")


class IndependentQueries(unittest.TestCase):
    def test_contextual_typo_recovery_and_rejections(self):
        for category, text, ok in crossed_trials(count=24):
            with self.subTest(category=category, text=text):
                self.assertTrue(ok)

    def test_plain_words_keep_their_strict_edit_threshold(self):
        # A swap with an intervening inserted letter needs exact artist and title context.
        self.assertFalse(search.near("abcdef", "acxbdef", 2))
        self.assertFalse(search.likeness("acxbdef", "abcdef"))
        item = song("a", "ABCDEF Wave", "Luna Verde")
        idx = local_index([item])
        self.assertEqual(idx.find(search.read("acxbdef wave")), [])
        self.assertEqual(idx.find(search.read("acxbdef wave luna")), [])
        self.assertEqual(idx.find(search.read("acxbdef wave luna verde"))[0]["videoId"], "a")
        self.assertEqual(idx.find(search.read('"acxbdef wave" Luna Verde')), [])
        self.assertEqual(idx.find(search.read("acxbdef wave Luna Verde -wave")), [])
        self.assertEqual(idx.find(search.read("acxbdef wave Luna Verde remix")), [])

    def test_permuted_results(self):
        rows = list(trial(4242, count=10))
        for source in ("local", "remote"):
            found = [r for r in rows if r[0] == source]
            self.assertGreaterEqual(sum(r[-1] == 1 for r in found)/len(found), .87)
            self.assertGreaterEqual(sum(1/r[-1] if r[-1] else 0 for r in found)/len(found), .90)

    def test_no_false_top_choice(self):
        for text, ok in refused():
            with self.subTest(text=text):
                self.assertTrue(ok)


if __name__ == "__main__":
    if "--benchmark" in sys.argv:
        benchmark()
    elif "--report" in sys.argv:
        report(int(sys.argv[-1]) if sys.argv[-1].isdigit() else 4242)
    else:
        unittest.main()
