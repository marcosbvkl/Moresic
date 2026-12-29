<p align="center">
  <img src="shell/icons/icon.png" width="84" height="84" alt="">
</p>
<h1 align="center">Moresic</h1>
<p align="center">A YouTube Music player for Windows, carved in marble.<br>Personal mixes, listening stats, an optional AI DJ and a 3D turntable.</p>

<p align="center">
  <strong><a href="https://github.com/marcosbvkl/Moresic/releases/download/v5.2.0/Moresic-Setup-5.2.0.exe">Download 5.2.0 for Windows x64</a></strong>
  · <a href="https://github.com/marcosbvkl/Moresic/releases/tag/v5.2.0">Release notes</a>
  · <a href="docs/README.md">User guide</a>
  · <a href="CONTRIBUTING.md">Build and contribute</a>
</p>

![Coast in focus mode at golden hour, with a sailboat and a flowering terrace beside the temple](docs/previews/coast.png)

## New in 5.2.0

- **A Library you can work in.** Filter your playlists, sort them by name or size, and see the same order in the sidebar. Podcasts and uploads have tabs of their own.
- **Song lists without the mouse.** Move with the arrow keys, play with Enter, select with Shift, and jump back to the song that is playing.
- **Quick actions take orders.** Press Ctrl + J and type `volume 40`, `1.5x`, `sleep 20` or `2:10`.
- **Know when there is a new version.** Go to **Settings → Moresic → Check for updates**. Moresic asks GitHub only when you do.

This release also brings artist-first album search and resizable sidebars. The [changelog](CHANGELOG.md#520--2026-12-29) has the full list.

## Start listening

1. Run [Moresic-Setup-5.2.0.exe](https://github.com/marcosbvkl/Moresic/releases/download/v5.2.0/Moresic-Setup-5.2.0.exe). The installer is unsigned, so compare its [SHA-256 checksum](https://github.com/marcosbvkl/Moresic/releases/download/v5.2.0/SHA256SUMS.txt) if Windows asks. Upgrading keeps your profile.
2. Open **Settings** to connect YouTube Music, or browse the public catalogue while signed out.
3. Start a **Daily mix**, search for a song, or open **Discover** to try a new artist.

Playback needs an internet connection and depends on the region and embedding permissions for each track. The AI DJ is optional and uses your own OpenAI API key.

## A look around

| Library | Playlists |
| --- | --- |
| [![Playlists as carved cameos, with a filter and an order menu](docs/previews/library.png)](docs/previews/library.png) | [![Three songs selected in a playlist, with the actions for them below](docs/previews/playlist.png)](docs/previews/playlist.png) |
| Filter and sort your playlists, or step into podcasts, uploads and history. | Select songs to queue, blend, save or move them. Each column shows the length of a song. |
| **Discover** | **Listening stats** |
| [![Recommendations with an explanation for each choice](docs/previews/discover.png)](docs/previews/discover.png) | [![Listening trends and artist rankings](docs/previews/listening.png)](docs/previews/listening.png) |
| Follow a song into a new station and see why each track was picked. | Compare plays from Moresic and YouTube Music by day, artist or song. |
| **Now playing** | **Sculpture gallery** |
| [![The turntable in night mode](docs/previews/deck.png)](docs/previews/deck.png) | [![Sculpture and lighting options](docs/previews/gallery.png)](docs/previews/gallery.png) |
| Switch between the deck, a coastal view, a temple and lyrics. | Choose the DJ portrait, headphones and lighting. |

More pictures: [Home](docs/previews/home.png) · [Moonlight](docs/previews/moon.png) · [Quick actions in the Studio finish](docs/previews/quick-actions.png) · [Narrow window](docs/previews/mobile.png)

## Project guide

| Looking for | Start here |
| --- | --- |
| Search filters, history, shortcuts and data storage | [User guide](docs/README.md) |
| Running the source, testing or packaging Windows builds | [Contributing](CONTRIBUTING.md) |
| Code layout and how the player works | [Architecture](docs/ARCHITECTURE.md) |
| Release checks and evaluation results | [Verification](docs/VERIFICATION.md) · [Search](docs/benchmarks/SEARCH.md) · [Recommendations](docs/benchmarks/RECOMMENDATIONS.md) |
| Models, fonts, artwork and rendering | [Credits](docs/assets/ARTWORK.md) · [Scenes](docs/assets/SCENES.md) |
| Reporting a bug or proposing a feature | [Open an issue](https://github.com/marcosbvkl/Moresic/issues/new/choose) |

Screenshots use a fictional account, invented songs and artwork from the app. Moresic is an independent project. The repository contains no songs or personal listening records.

## License

You may use, change and share Moresic for any noncommercial purpose under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Commercial use is not permitted. Include the license and the [required notice](NOTICE.md) when you share it. Bundled third-party materials keep [their own terms](NOTICE.md).
