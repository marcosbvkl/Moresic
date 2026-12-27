# Moresic 5.0 verification

The release was checked on Windows x64 with Python 3.14.6, Node 26.15.0 and headless Chromium 161.0.8219.4. The tests use fictional track metadata and isolated accounts. No personal Google export, live playback, paid DJ request or real account mutation was used for these checks.

| Area | What passed |
| --- | --- |
| Python | 297 tests for search, recommendations, matching, library operations, profiles, listening history and related features |
| Browser | 12 suites covering search, playlist imports, discovery, playback state, listening, the library, panels, the app shell, acoustics and 3D views |
| Integration | The real app served the interface, JSON endpoints, cache and SQLite data on loopback. Only the connected music provider and playback were simulated. |
| Layout and accessibility | No findings from the automated overflow and selected axe checks on 21 routes at each of 320 × 700, 375 × 812, 1024 × 650 and 1440 × 900 |
| Windows installer | The isolated installation had 161 frontend files identical to the source. The packaged service started with an empty profile and passed checks for access control, assets and history. |

These results do not establish full WCAG conformance, live service availability, or universal ranking accuracy. The [search report](benchmarks/SEARCH.md) and [recommendation report](benchmarks/RECOMMENDATIONS.md) describe the inputs and metrics.

## History regression cases

- The account importer reads the full available history in one request and returns a summary. A synthetic batch with 10,000 plays of 2,500 songs added 10,000 plays, the same import added zero, and a single new replay increased the total to 10,001. The preview response stayed under 200 bytes. A real account may return a much shorter history.
- A synthetic YouTube Music shelf was parsed by the installed `ytmusicapi` library. Tests cover audio tracks, uploads, missing metadata, album credits, videos, podcasts, conflicting sources and unavailable items. Account imports are estimates because the service can omit the app that played a song.
- Automatic refresh and file import still require explicit source evidence. A mixed file with one verified play, one ordinary YouTube play and two conflicting sources added exactly one play. A second import added none.
- A single saved play offsets at most one matching play in another source. Tests cover both orders of account and file import, repeated listens, changing date groups and local matches. Only measured Moresic seconds enter listening time.
- Tests cover cancellation, expired previews, competing tabs, a profile switch during a write, upgrading an older archive, a simulated database failure partway through a batch, retrying offline requests and removing each source independently. A preview saves no plays and excludes titles, IDs and provider action tokens from the browser response.
- Browser checks exercise both import entry points, keyboard dismissal, the no-history and up-to-date states, the single import button, the JSON fallback and the results after reload. The dialog has separate overflow and axe checks at widths of 320, 390 and 1440 pixels.

## Run the browser suite

After the [checkout setup](../CONTRIBUTING.md#run-checks), run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\verify.ps1` for the full matrix. To run the browser checks individually, use the following commands in a fresh PowerShell session. Set `MORESIC_TEST_BROWSER` to the full path of a Chromium-compatible executable to use that browser.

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
