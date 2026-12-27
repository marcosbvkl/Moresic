# Testing recommendations

The two evaluations measure different questions. Can the daily mix recover a listener’s preferences for known artists? Can Discover find relevant recordings by **unfamiliar** artists when the available stations disagree?

## Reproduce locally

Run from the project root in PowerShell with the project dependencies installed. Use a fresh shell with `MORESIC_HOME` unset. The tests import `tests/python/fake.py` first to redirect application data to a temporary directory. They use synthetic metadata and local mock services. Each metrics script prints JSON and runs its regression assertions.

```powershell
.\.venv\Scripts\python.exe tests/python/test_discovery_metrics.py
.\.venv\Scripts\python.exe tests/python/test_for_you_metrics.py
.\.venv\Scripts\python.exe -m unittest discover -s tests/python
```

The browser fixture in `tests/ui/fixture.cjs` gives setup instructions for Playwright. It serves assets from disk, intercepts service requests and substitutes simulated player events. These checks cover interactions, late results, queue exclusions, profile changes, skips and listening history.

```powershell
node tests/ui/discovery.cjs
node tests/ui/for-you.cjs
node tests/ui/listening-playback.cjs
node tests/ui/listening.cjs
node tests/ui/panels.cjs
```

## How to read the measurements

Both ranking experiments fix the clock at Unix time `1785000000` and use deterministic shuffles. Each trial has exactly `k` relevant recordings. Precision at `k` is the number of relevant results in the first `k` positions divided by `k`. Missing positions count as misses. Normalized discounted cumulative gain (nDCG) gives each relevant result at position `r`, starting at 1, a weight of `1 / log2(r + 1)`. Divide the sum by the ideal score for `k` hits. The reported values average all trials.

| Synthetic evaluation | Measure | Baseline | Ranked |
| --- | --- | ---: | ---: |
| Daily mix | Precision at 8 | 0.2500 | 0.8672 |
| Daily mix | nDCG at 8 | 0.2500 | 0.9108 |
| Playlist neighbors | Precision at 8 | 0.0508 | 0.6523 |
| Discover | Precision at 12 | 0.2153 | 0.6771 |
| Discover | nDCG at 12 | 0.2237 | 0.6937 |

These reference readings come from the included fixtures. The tests check quality thresholds so that reasonable changes in order remain possible.

### Daily mix and song radio

`test_discovery_metrics.py` shuffles 32 opaque artist IDs with seed 91 and forms four groups of eight. In each trial one group supplies earlier recordings with 195 of 200 seconds heard, half also liked. A separate playlist pairs the starting song with recordings from the next group. One distinct recording per artist is held out. Eight catalogue shuffles, seeded 311 through 318, each run against all four choices of favored group for 32 paired trials.

The first comparison gives the same candidate list to a profile with no positive history and to the personalized profile. Both have the same exclusions. The playlist comparison uses the personalized profile twice, first without a starting song and then with the playlist’s starting song. Hits in this comparison are the held-out recordings from the neighboring group.

The candidate list places eight lyrics reuploads ahead of the originals and includes hidden, disliked, explicit, unavailable and podcast entries. Across these rankings all 32 eligible works survived in the full output, all eight originals won their comparisons, and no forbidden or duplicate work remained. Catalogue coverage here measures retention of a small supplied set.

Adding local recordings tests the mode controls. In the first 12 positions, previously unknown video IDs averaged 58.33% in Balanced, 100% in Discovery and 0% in Favorites. Unique lead artists averaged 98.09% of the available positions across these modes, with zero adjacent artist repeats. Those results are specific to this pool.

### Discover and unfamiliar artists

`test_for_you_metrics.py` runs 24 trials with seeds 441 through 464. Four liked songs each supply an independently shuffled station. Every trial has 84 unseen artists, each represented by one recording. The evaluator designates 12 as relevant. Of those, four appear in one station, five in two and three in three. Among 72 distractors, two appear in two stations and one in three. The ranker never receives the relevance labels.

The baseline interleaves the valid station rows one position at a time and keeps the first occurrence of each ID. The ranked input also contains repeated rows, clips, a known guest artist, excluded songs and unsuitable recordings. The run requests unfamiliar artists with the clean filter enabled. Every top-12 result passed eligibility, contained an explanation and linked to the station IDs that supplied it. The 100% artist variety in this experiment follows partly from having one recording per unseen artist. The daily mix experiment exercises repeated artists.

The scale probe builds a separate profile with four likes and a 50,000-song import, including 48,000 tracks by one artist. It measures profile construction once and the median ranking time over three variations using the existing profile. The test checks that all four liked directions survive, that the final 36 picks have distinct artists, and that each run makes fewer than 1,300 calls to `Ranker._offer`. The reference run used 180 calls. Scanning the library for connections still costs time proportional to library size. The timings exclude UI and network latency and vary by machine.

## Engine guide

- `moresic/recommendations.py` builds an account-scoped `Profile` from cached playlists, likes, history, the latest 3 MB of local listens, private preferences and deliberate saves. Completion and age affect listening evidence. Listen later and bookmarks have limited weight. Saved queues supply no positive signal. Older plays without an account remain device history.
- `Ranker` reconciles eligibility before scoring and checks it again before returning picks. An unavailable or explicit upload can have a playable alternative. Hiding or disliking a recording also suppresses recognized editions. Hidden artists match every credit by channel ID, with conservative name matching when an ID is absent. Early manual skips expire after three hours in memory and can be reversed by finishing or liking the song.
- Daily mix can use up to two station seeds. `moresic/for_you.py` uses up to four starting songs, or one explicitly chosen song. Personalized Discover requires a connection through a station, credits, an album or playlist evidence. `links` records those connections. With no taste evidence the page can offer public catalogue songs.
- Cached station metadata is shared across views. Every mix reconsiders feedback and queue exclusions. `local_only` permits cached candidates without starting network jobs. Late replies can warm the cache. A partial result can reflect missing or expired station data.

## Limits

These fixtures measure recovery of planted relationships. They do not estimate real listener satisfaction, audio similarity, the completeness of live catalogue metadata or the availability of embedded playback. A fresh result means unfamiliar according to available evidence. Missing history or artist IDs can affect that judgment. The clean filter depends on supplied explicit flags. For changes to ranking, compare both scripts on the same inputs and add a focused counterexample for any failure the aggregate metrics miss.
