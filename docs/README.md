# Moresic user guide

[Download for Windows x64](https://github.com/marcosbvkl/Moresic/releases/latest) · [Listening history](#listening-history) · [Shortcuts](#shortcuts) · [Data and privacy](#data-and-privacy) · [Build from source](../CONTRIBUTING.md)

## First launch

Run the Windows installer from [Releases](https://github.com/marcosbvkl/Moresic/releases). Install it over an existing copy to keep your profile. If the app asks for Microsoft Edge WebView2, install the runtime and open Moresic again.

You can browse public music straight away. Go to **Settings** and sign in to YouTube Music to see your library, use personal mixes and import previous plays. Playback needs an internet connection. Some tracks may be unavailable in your region or blocked from embedded playback.

## Find music

**Discover** can follow one song, surface unfamiliar artists or stay close to your library. Open **Why this song?** to see which favourites, playlists or stations led to a suggestion. **More like this** and the options to hide a song or artist tune later picks.

**Daily mix** offers Favorites, Balanced and Discovery modes. Pick a length, prefer clean tracks or skip music already in the queue. Blend two to four songs for a more specific direction. Each of the six mood stations has three styles.

**Search** supports filters as well as plain text. Try one of these queries in the search box.

| Query | What it finds |
| --- | --- |
| `artist:"Casa Azul" title:"Céu"` | Songs matching both the artist and title |
| `in:"Road trip" is:unplayed` | Tracks from a playlist with no play recorded on this device |
| `is:bookmark is:later` | Tracks with a bookmark that are also saved for later |

Search for an artist and open **Albums** to see releases credited to that artist first. Albums come before EPs and singles. When more than one format is available, use **All releases** to pick one. Use `title:` or `album:` to look for a specific title.

While the catalog loads, you can play matches from **In your music**. If a search takes more than 2.5 seconds, you can keep waiting or choose **Retry**. A failed update leaves earlier results available.

Playlist import accepts text, links and playlist files. Review uncertain matches before creating a playlist. The history importer below works on plays and leaves your playlists alone.

## Listening history

1. Sign in to the account whose history you want to use.
2. Open **Listening stats → Import history** or **Library → History → Import to stats**. The YouTube Music tab opens automatically.
3. Check the account name and totals. Select **Import all plays** to save the batch. Cancel to leave the saved history unchanged.

![Import summary with counts for songs, previous imports and skipped items](previews/history-import.png)

### Reading the results

- **YouTube Music** shows available account history and imported plays. **Moresic** shows plays recorded on this device. **Combined** pairs overlaps one play at a time.
- **All time** includes songs from groups without a reliable date. These count toward rankings. Days without a time of day stay out of the hourly chart.
- **Listening time** comes from playback measured by Moresic. Importing 100 songs adds no minutes.
- **Estimated** identifies account imports. The [connected history feed](https://ytmusicapi.readthedocs.io/en/stable/reference/library.html#ytmusicapi.YTMusic.get_history) may cover only recent activity. It can identify an audio track without identifying the app that played it. [YouTube and YouTube Music share activity](https://support.google.com/youtubemusic/answer/13407991?hl=en), so a song played on regular YouTube can still appear.

Moresic checks the track type. When that field is missing, it looks for a song classification or an album identifier with artist credits. It skips videos, podcasts, unavailable items and plays explicitly marked as regular YouTube.

### Refreshing or removing an import

Open **Manage history** to check for new plays. Each saved occurrence can match one play from a new scan. Repeated listens are preserved when the feed lists them separately. A date group gives less precision than a timestamp, so matches can be approximate. The dashboard's regular refresh only counts plays with explicit source information.

If a preview expires or the service is offline, use **Reload** to try again. If no history appears, check the selected account and whether watch history is paused.

Choose **Remove from device** under the relevant tab to remove that import for the current profile. This leaves the other import, your local listening log and the account on YouTube intact.

### Optional JSON file

For older entries with explicit source information, export **YouTube and YouTube Music** history as JSON from [Google Takeout](https://takeout.google.com/). Extract `watch-history.json` and use **Import history → JSON file → Import plays**. The maximum file size is 128 MiB.

A file entry needs a YouTube Music activity header, a `music.youtube.com/watch` link, a valid time and a supported English or Portuguese watch label. Reimporting the same file adds no duplicate plays. Moresic stores selected metadata and dates locally and discards the original file contents.

## Personalize playback

Switch between the default marble finish and **Studio**, or change just the player bar. On desktop, drag the inner edge of either sidebar to resize it. You can also focus the divider and use Left or Right, hold Shift for larger steps, or use Home and End for the limits. Double-click the divider or press Enter to restore its default width.

Click the track cover or **Now playing** in the player bar. Choose **Deck**, **Temple**, **Coast** or **Lyrics** and use **Focus** to hide the sidebars. You can also find each view in **Quick actions**. If the sidebar already shows lyrics, opening the main Lyrics view switches the sidebar to **Queue**. You can choose **Related** or reopen sidebar lyrics. Select a synced line to jump to that moment in the song.

Save queues and moments, loop a passage or set a sleep timer. The layout also works in a [narrow window](previews/mobile.png).

### Sculpture gallery

Open the [gallery](previews/gallery.png) from the DJ portrait and preview the sculpture and headphone finish. **Use as my DJ** saves the selection on this device. **Current DJ** confirms the saved portrait.

Focus the sculpture with Tab. Use the arrows to turn and tilt, + and − to zoom, Shift with the arrows to pan while zoomed in, and Home or 0 to reset. Press F to expand, Esc to return, and Space to toggle rotation. Choose **Keys** or press ? in the viewer for the full list.

**Reduce motion** skips the entrance animation, momentum and automatic rotation. The viewer applies this automatically with **Still** scenery or the system reduced-motion preference. **Off** uses images and still lets you preview and select your DJ.

### The terrace at different times of day

On [Home](previews/home.png), open the lighting menu on the daily mix. Try **Sunrise**, **Midday**, **Golden hour** or **Moonlight**, or select **Local time** to follow your clock. Start a track and choose **Now playing → Coast → Focus** to see the terrace across the whole window. The camera pulls back in [portrait layouts](previews/coast-mobile.png).

![Coast under moonlight with village lights across the water](previews/moon.png)

Under **Settings → Appearance**, set **Scene motion** to **Animated** for waves and a breeze in the foliage, **Still** to pause the movement or **Off** to use the bundled images. For lighter animation, set **Graphics quality** to **Power saver**.

## Shortcuts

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

## Data and privacy

The desktop app stores its profile under `%APPDATA%\Moresic`. Source runs use the project folder unless you set `MORESIC_HOME`. Keep sign-in files, browser profiles, databases, exports and `.env` private.

Moresic contacts YouTube Music for account actions, catalogue data and playback. Settings control whether it reports plays to YouTube Music. Search ranking and recommendation scoring run locally. The optional AI DJ uses your own OpenAI API key and sends DJ requests and relevant context to that service.

When [reporting an issue](https://github.com/marcosbvkl/Moresic/issues/new/choose), use fictional track names and remove identifying details from screenshots.

[Back to Moresic](../README.md) · [Architecture](ARCHITECTURE.md) · [Verification](VERIFICATION.md) · [Artwork credits](assets/ARTWORK.md)
