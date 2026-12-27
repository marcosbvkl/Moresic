# Moresic 4.0 verification

The release was checked on Windows x64 with Python 3.14.6, Node 26.15.0 and headless Microsoft Edge. The tests use fictional track metadata and isolated accounts. No personal Google export, live playback, paid DJ request or real account mutation was used for these checks.

| Area | What passed |
| --- | --- |
| Python | 285 tests for search, recommendations, matching, library operations, profiles, listening history and related features |
| Browser | 12 suites covering search, playlist imports, discovery, playback state, listening, the library, panels, the app shell, acoustics and 3D views |
| Integration | The real app served the interface, JSON endpoints, cache and SQLite data on loopback. Only the connected music provider and playback were simulated. |
| Layout and accessibility | No findings from the automated overflow and selected axe checks on 20 routes at each of 320 × 700, 375 × 812, 1024 × 650 and 1440 × 900 |
| Windows installer | The isolated installation had 161 frontend files identical to the source. The packaged service started with an empty profile and passed checks for access control, assets and history. |

These results do not establish full WCAG conformance, live service availability, or universal ranking accuracy. The [search report](../tests/SEARCH.md) and [recommendation report](../tests/RECOMMENDATIONS.md) describe the inputs and metrics.

## History regression cases

- A regular YouTube play of the same track never qualifies by title, artist, channel, album, video category or recording ID. The activity header and watch URL have to agree.
- A mixed file with one verified play, one ordinary YouTube play and two conflicting sources added exactly one play. A second import added none.
- A single archive play can cancel at most one overlapping local play in Combined. Genuine replays remain separate. Only measured Moresic seconds enter listening time.
- Switching profiles, removing a local import, a stale remote snapshot, invalid JSON, date groupings and sparse song metadata are covered separately.

## Run the browser suite

After the [checkout setup](../README.md#verify-a-checkout), run in PowerShell. Set `MORESIC_TEST_BROWSER` to the full path of a Chromium-compatible executable to use that browser.

```powershell
$env:MORESIC_TEST_SCENES = '1'
$suites = 'shell','library','search','discovery','for-you','import','listening','listening-playback','panels','now','acoustics','integration'
foreach ($suite in $suites) {
    node "tests/ui/$suite.cjs"
    if ($LASTEXITCODE) { throw "$suite failed" }
}
$env:MORESIC_AUDIT_STRICT = '1'
node tests/ui/audit.cjs 1440x900
$env:MORESIC_AUDIT_GUEST = '1'
node tests/ui/audit.cjs 320x700
Remove-Item Env:\MORESIC_AUDIT_GUEST
$env:MORESIC_AUDIT_NIGHT = '1'
node tests/ui/audit.cjs 375x812
node tests/ui/audit.cjs 1024x650
```

The integration fixture runs its own HTTP server in a temporary data folder, intercepts browser requests, blocks external provider access and uses silent play, pause and seek events. The WebGL lifetime test requires WebGL 2 support.
