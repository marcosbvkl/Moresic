# Moresic

A Windows music player for YouTube Music, with personalized discovery, an interactive turntable and a marble player bar. The app combines a WebView2 desktop shell, a local Python service and a Three.js interface.

![Moresic at golden hour, showing a seaside temple, six listening moods and the marble player](docs/previews/home.png)

## Start listening

For a Windows x64 installer, run `Moresic-Setup-5.0.0.exe` if supplied separately, or [build it from source](#build-the-windows-app). Open **Settings** to sign in to YouTube Music. Public browsing works without signing in. Playback requires an internet connection and depends on availability, region and embedding permissions.

To try the interface from this folder, install Python 3.11 or newer and open **Moresic Source.bat**. It sets up a virtual environment on first run. The browser version has no native audio room, taskbar controls or embedded desktop login. **Moresic.bat** opens an existing installed copy first.

### Find a song

- **Discover** starts with songs you've chosen. Follow one song, explore new artists or switch to music in your library. Open **Why this song?** to see which favorites, playlists or song radios led to a pick. Use **More like this** or hide a song or artist to tune future picks.
- **Daily mix** offers Favorites, Balanced and Discovery modes. Pick the length, prefer clean tracks or skip music already in your queue. Blend two to four songs for a more specific mix. Six mood stations each have three styles.
- **Search** matches song, artist and album names together. Try `artist:"Casa Azul" title:"Céu"`, `in:"Road trip" is:unplayed` or `is:bookmark is:later`. Device filters search local data. Catalogue results depend on which candidates the service returns.
- **Playlist import** accepts text, links and playlist files. Review uncertain matches before creating a playlist. Listening history has its own importer described below.

![Discover with a personalized song, matching reasons and filters for unfamiliar artists](docs/previews/discover.png)

### Include previous YouTube Music plays

1. Sign in to YouTube Music in **Settings**.
2. Open **Listening stats → Import history** or **Library → History → Import to stats**. Moresic scans the available history and shows how many plays are new, already saved or skipped.
3. Choose **Import all plays** to save the batch on this device. No Google Takeout download or song selection is required.

[Preview the import](docs/previews/history-import.png) · [View the listening dashboard](docs/previews/listening.png)

**What the numbers mean.** The connected account provides [recent history](https://ytmusicapi.readthedocs.io/en/stable/reference/library.html#ytmusicapi.YTMusic.get_history). The available range varies and may cover only part of your listening. Moresic identifies audio tracks from the content type or, when it is missing, song or album credits. It skips videos, podcasts, unavailable items and entries explicitly marked as regular YouTube. [YouTube and YouTube Music share activity](https://support.google.com/youtubemusic/answer/13407991?hl=en), so even a song in this list may have played on regular YouTube. The dashboard labels account imports as **estimated**.

**Adding more plays.** Open **Manage history** to scan again. Moresic compares each play with saved occurrences of that song and preserves repeats. A day or broad date group is less precise than an exact time, so some matches are approximate. **Combined** reconciles overlaps with local plays individually. Plays without an exact date count only in **All time** rankings. Only playback in Moresic adds listening time.

**Optional JSON import.** For older plays with explicit source information, choose **JSON file** in the same dialog. Use an extracted `watch-history.json` file up to 128 MiB from [Google Takeout](https://takeout.google.com/) for the same account. The file importer requires a YouTube Music activity header, a `music.youtube.com/watch` link, a valid timestamp and a supported English or Portuguese watch label. Automatic refresh also requires explicit source information. Only the bulk account import adds estimates.

**Manage history → Remove from device** clears the selected import for the current profile. Account imports and JSON imports can be removed separately. Your YouTube account and local Moresic listening log stay intact.

### Make it yours

The original marble finish, Greek-key progress bar and gold controls are the defaults. Choose **Studio** or switch just the player bar. Open the [sculpture gallery](docs/previews/gallery.png) through the DJ portrait to change the sculpture, headphones and lighting. Choose moving scenes, stills or posters. The interface also follows the reduced-motion preference.

**Now playing** has Deck, Temple, Coast and Lyrics views. Save queues and moments, loop a passage or set a sleep timer. The layout adapts to [narrow screens](docs/previews/mobile.png).

![Now playing with the turntable in night mode](docs/previews/deck.png)

| Keys | Action |
| --- | --- |
| Ctrl + K or / | Search |
| Ctrl + J | Quick actions |
| Space | Play or pause |
| Shift + Left / Right | Previous or next |
| B / Shift + B | Bookmark a moment or save for later |
| N / Q / Y | Now playing, queue or lyrics |
| Ctrl + Shift + F | Toggle focus mode |
| ? | All keyboard shortcuts |

## Data and connected services

Desktop data lives under `%APPDATA%\Moresic`. Source runs use the project folder unless `MORESIC_HOME` is set. Keep the sign-in, browser profile, local databases, Google exports and `.env` private. The repository excludes these files.

Moresic contacts YouTube Music for account actions, catalogue data and playback. Settings control whether Moresic reports plays to YouTube Music. The optional AI DJ uses an OpenAI API key supplied in Settings. DJ requests and the relevant context for requested actions are sent to that service. Core search and recommendation scoring run locally without an AI key. The repo includes no songs or personal listening data.

## Build the Windows app

Use PowerShell on Windows x64 with Python installed. The build downloads its compiler, WebView2 tooling and installer tools as needed. Frontend assets are already bundled.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\build.ps1
```

The installer appears under `dist`. See [scene generation](tools/SCENES.md) and [artwork provenance](tools/ARTWORK.md) for optional asset workflows.

## Verify a checkout

These commands use synthetic accounts and a simulated player. Start from the repository root. Tests use a temporary data directory, so leave `MORESIC_HOME` unset.

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m unittest discover -s tests -b

npm install --prefix build/qa playwright @axe-core/playwright
node build/qa/node_modules/playwright/cli.js install chromium --only-shell
node tests/ui/integration.cjs
node tests/ui/listening.cjs
node tests/ui/audit.cjs 1440x900
```

[Verification notes](docs/VERIFICATION.md) cover the offline test matrix. The [search benchmarks](tests/SEARCH.md) and [recommendation benchmarks](tests/RECOMMENDATIONS.md) document the evaluation datasets and remaining limitations. Screenshots use a fictional account.
