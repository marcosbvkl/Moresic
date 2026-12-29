# Moresic 5.2.0 verification

The release was checked on Windows x64 with Python 3.14.6, Node 26.15.0 and headless Chromium 161.0.8219.4. The tests use fictional track metadata and isolated accounts. No personal Google export, paid DJ request or real account mutation was used for these checks. The desktop check below played public songs with the sound off.

| Area | What passed |
| --- | --- |
| Python | 308 tests for search, recommendations, matching, library operations, profiles, listening history, update checks, interface files and related features |
| Browser | 13 suites covering search, playlist imports, discovery, playback state, listening, the library, keyboard control, panels, the app shell, acoustics and 3D views |
| Integration | The real app served the interface, JSON endpoints, cache and SQLite data on loopback. Only the connected music provider and playback were simulated. |
| Layout and accessibility | No findings from the automated overflow and selected axe checks on 21 routes at each of 320 × 700, 375 × 812, 1024 × 650 and 1440 × 900 |
| Windows installer | Upgraded an isolated 5.1.1 installation to 5.2.0. All 162 frontend files matched the source byte for byte, with none left over, and the upgraded service was identical to a fresh installation. |
| Desktop app | The installed files ran in the WebView2 window with an empty profile and muted sound. The window searched the public catalogue, played a song, jumped to its middle, took a typed volume order, skipped to the next song, drew the turntable and checked GitHub for a newer version. The page reported no errors. |

These results do not establish full WCAG conformance, live service availability, or universal ranking accuracy. The [search report](benchmarks/SEARCH.md) and [recommendation report](benchmarks/RECOMMENDATIONS.md) describe the inputs and metrics.

## Keyboard and library controls

The [controls suite](../tests/ui/controls.cjs) is new in 5.2.0. It uses real key presses to move, select and play in a list, and checks that the focused row stays clear of the bar of selected songs. It also covers menus, notes, volume, typed orders in Quick actions, the Library filter and order, and the update check. One case delays the fonts by 900 ms, which used to push the chosen Library tab out of a narrow window.

[Python tests](../tests/python/test_moresic.py) replace GitHub's answer with newer, equal, older, malformed and missing versions. They also confirm that starting the app makes no update request.

## Coast recovery

In 5.1.0, one failed model or texture request left Coast on its still image until Moresic was restarted. The `recovery` case in the [WebGL test](../tests/ui/now.cjs) makes requests fail and requires the live scene to appear afterwards. [Three service tests](../tests/python/test_assets.py) cover a file that is briefly unreadable while it is being served.

| One failed request | 5.1.0 | 5.1.1 |
| --- | --- | --- |
| Statue model | Stayed on the still image | Live after one retry |
| Marble texture | Stayed on the still image | Live after one retry |

## Coast animation

The [WebGL test](../tests/ui/now.cjs) advances the camera through eight frames at 34 ms intervals in an 806 × 308 view. It compares the shaded ceiling above the statue, checks a strip across the horizon and requires movement on the water. The same test reproduced both defects with the 5.0.0 assets. The figures below were recorded for the 5.1.0 release. The 5.2.0 build passed the same limits.

| Measurement on a 0–255 scale | 5.0.0 | 5.1.0 |
| --- | ---: | ---: |
| Largest mean absolute change between consecutive frames in the ceiling sample, across RGBA channels | 43.65 | 0.12 |
| Lowest alpha in the horizon strip, where 255 means fully opaque | 192 | 255 |

These values describe one Chromium run. Drivers and pixel densities can change the precise values. The regression checks for a ceiling change below 8 and a horizon alpha of at least 250. See the [scene notes](assets/SCENES.md) for the rendering changes.

## History regression cases

- The account importer reads the full available history in one request and returns a summary. A synthetic batch with 10,000 plays of 2,500 songs added 10,000 plays, the same import added zero, and a single new replay increased the total to 10,001. The preview response stayed under 200 bytes. A real account may return a much shorter history.
- A synthetic YouTube Music shelf was parsed by the installed `ytmusicapi` library. Tests cover audio tracks, uploads, missing metadata, album credits, videos, podcasts, conflicting sources and unavailable items. Account imports are estimates because the service can omit the app that played a song.
- Automatic refresh and file import still require explicit source evidence. A mixed file with one verified play, one ordinary YouTube play and two conflicting sources added exactly one play. A second import added none.
- A single saved play offsets at most one matching play in another source. Tests cover both orders of account and file import, repeated listens, changing date groups and local matches. Only measured Moresic seconds enter listening time.
- Tests cover cancellation, expired previews, competing tabs, a profile switch during a write, upgrading an older archive, a simulated database failure partway through a batch, retrying offline requests and removing each source independently. A preview saves no plays and excludes titles, IDs and provider action tokens from the browser response.
- Browser checks exercise both import entry points, keyboard dismissal, the no-history and up-to-date states, the single import button, the JSON fallback and the results after reload. The dialog has separate overflow and axe checks at widths of 320, 390 and 1440 pixels.

## Run the browser suite

After the [checkout setup](../CONTRIBUTING.md#run-checks), run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\verify.ps1` for the full matrix. Independent parts run side by side, and `-Only` picks browser suites by name. To run the browser checks individually, use the following commands in a fresh PowerShell session. Set `MORESIC_TEST_BROWSER` to the full path of a Chromium-compatible executable to use that browser.

```powershell
$env:MORESIC_TEST_SCENES = '1'
$suites = 'shell','library','controls','search','discovery','for-you','import','listening','listening-playback','panels','now','acoustics','integration'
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
