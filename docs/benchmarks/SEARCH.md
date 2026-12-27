# Search evaluation

These offline checks use fabricated recordings, play counts and provider responses. No account, live catalogue, playback or network access is needed. Run the following from the project root in PowerShell with the project virtual environment installed.

```powershell
$env:PYTHONIOENCODING = 'utf-8'
.\.venv\Scripts\python.exe tests\python\test_search_quality.py --report
.\.venv\Scripts\python.exe tests\python\test_search_robustness.py --benchmark
Push-Location tests
..\.venv\Scripts\python.exe -m unittest test_search test_search_device test_search_quality test_search_robustness test_moresic.Search test_moresic.Playlists.test_repair_keeps_the_position test_moresic.Playlists.test_songs_from_a_kept_queue_are_counted_and_replaced
Pop-Location
```

The targeted suite passed 44 tests. For one shuffled run with per-group diagnostics, use `test_search_robustness.py --report 921738` with the same interpreter.

## Ranking

Top-1 counts the intended recording at position one. MRR@10 averages the reciprocal of its position, with zero for a recording outside the first ten. The shuffled trials treat an official video duplicate as equivalent to its corresponding recording. Catalogue tests measure how the supplied candidates are ordered. They do not measure whether a live provider retrieves the intended recording.

| Corpus | Local top-1 | Local MRR@10 | Catalogue top-1 | Catalogue MRR@10 |
| --- | ---: | ---: | ---: | ---: |
| Fixed relevance cases | 78/78 | 1.00000 | 78/78 | 1.00000 |
| Original five shuffled seeds | 990/990 | 1.00000 | 990/990 | 1.00000 |
| Fifteen additional seeds | 2,968/2,970 | 0.99966 | 2,966/2,970 | 0.99933 |

The fixed cases include artist aliases, short titles, multilingual text, accent and punctuation changes, spoken queries, editions, years and genres. All 14 cross-type featured choices were correct. The search declined to feature a result for all 18 fixed no-answer prompts.

Each shuffled seed creates 18 works with 11 variants or distractors each. The local index contains all 198 rows. The catalogue receives each work's group plus 14 random distractors. The 11 query forms include unclear prefixes, spoken English and Portuguese, spelling changes and requested versions. The additional seeds were first evaluated after designing the recovery rule. They reuse the generator and vocabularies, so these observations are correlated.

## Contextual typo recovery

The six original misses involved a swap and a letter inserted or deleted between the swapped letters. The new fallback requires an exact performer at a query boundary, an entire multiword title in order, compatible editions and at most three edits across the title. A swap with an intervening letter counts as two. Isolated words retain their existing edit threshold. The featured selector now checks the words outside a matching artist or title at a query boundary.

| Sample | Local top-1 before → after | Catalogue top-1 before → after |
| --- | ---: | ---: |
| Original five seeds | 984 → 990 | 984 → 990 |
| Fifteen additional seeds | 2,960 → 2,968 | 2,959 → 2,966 |
| Heavy typos within the additional seeds | 262 → 270 | 263 → 270 |

The remaining misses all ranked the target second. Each query included a surname shared by two performers of the same title. Both satisfy the text, so these labelled misses are retained.

A separate generator makes 96 titles and performer names from random letters. It deliberately forces the overlapping edits and varies word order, connectors and which title word is changed. All 96 intended results ranked first locally, in the supplied catalogue and as featured choices. For 480 related no-answer prompts the local index returned nothing, and the featured selector rejected all 480 unsuitable candidates. These constructed cases isolate the rule. They cannot estimate the frequency of this typo in real searches.

## Local timing

The timing probe indexes 15,062 synthetic tracks with 12,946 distinct terms, then requests up to 12 results. Each run measures a first pass of 49 queries and three repeated passes. Results below use the median of three runs on the development machine.

| Metric | Before | After |
| --- | ---: | ---: |
| Index build | 712.7 ms | 726.3 ms |
| First pass median | 6.52 ms | 6.65 ms |
| First pass p95 | 22.11 ms | 21.95 ms |
| Cached median | 0.04 ms | 0.04 ms |
| Cached p95 | 0.05 ms | 0.06 ms |

Times vary with host load. The slowest observed query after the change took 66.72 ms. These measurements exclude UI rendering and provider latency. Real coverage depends on the metadata supplied for each track, including aliases, dates, genres and edition labels.
