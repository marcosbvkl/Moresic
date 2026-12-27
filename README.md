<p align="center">
  <img src="shell/icons/icon.png" width="84" height="84" alt="">
</p>
<h1 align="center">Moresic</h1>
<p align="center">A YouTube Music player for Windows with personal mixes, listening stats and a 3D turntable.</p>

<p align="center">
  <strong><a href="https://github.com/marcosbvkl/Moresic/releases/download/v5.1.0/Moresic-Setup-5.1.0.exe">Download 5.1.0 for Windows x64</a></strong>
  · <a href="https://github.com/marcosbvkl/Moresic/releases/tag/v5.1.0">Release notes</a>
  · <a href="docs/README.md">User guide</a>
  · <a href="CONTRIBUTING.md">Build and contribute</a>
</p>

![Coast in focus mode at golden hour, with a sailboat and a flowering terrace beside the temple](docs/previews/coast.png)

## New in 5.1.0

Open **Now playing → Coast** to see the new garden. Olive trees and cypresses frame the marble steps, lavender grows between the planters and bougainvillea trails down to the sea. The same garden appears behind your [daily mix](docs/previews/home.png).

The ceiling above the statue stays steady as the camera moves. The sea meets the sky without a gap, and sunlight shimmers more softly on the waves. Try **Moonlight** from the lighting menu on Home to see the terrace by firelight.

[Moonlight preview](docs/previews/moon.png) · [Narrow window](docs/previews/coast-mobile.png) · [Changelog](CHANGELOG.md) · [SHA-256 checksums](https://github.com/marcosbvkl/Moresic/releases/download/v5.1.0/SHA256SUMS.txt)

## Start listening

1. Run [Moresic-Setup-5.1.0.exe](https://github.com/marcosbvkl/Moresic/releases/download/v5.1.0/Moresic-Setup-5.1.0.exe). The unsigned installer keeps your existing Moresic profile when you upgrade.
2. Open **Settings** to connect YouTube Music, or browse the public catalogue while signed out.
3. Start a **Daily mix**, search for a song, or open **Discover** to try a new artist.

Playback needs an internet connection and depends on the region and embedding permissions for each track. The AI DJ is optional and uses your own OpenAI API key.

To [import recent listening history](docs/README.md#listening-history), go to **Listening stats → Import history → Import all plays**. Counts are estimates because YouTube and YouTube Music share activity. Only Moresic measures listening time.

## Explore the player

| Discover | Listening stats |
| --- | --- |
| [![Recommendations with an explanation for each choice](docs/previews/discover.png)](docs/previews/discover.png) | [![Listening trends and artist rankings](docs/previews/listening.png)](docs/previews/listening.png) |
| Follow a song into a new station and see why each track was picked. | Compare plays from Moresic and YouTube Music by day, artist or song. |
| **Now playing** | **Sculpture gallery** |
| [![The turntable in night mode](docs/previews/deck.png)](docs/previews/deck.png) | [![Sculpture and lighting options](docs/previews/gallery.png)](docs/previews/gallery.png) |
| Switch between the deck, a coastal view, a temple and lyrics. | Choose the DJ portrait, headphones and lighting. |

## Project guide

| Looking for | Start here |
| --- | --- |
| Search filters, history, shortcuts and data storage | [User guide](docs/README.md) |
| Running the source, testing or packaging Windows builds | [Contributing](CONTRIBUTING.md) |
| Code layout and how the player works | [Architecture](docs/ARCHITECTURE.md) |
| Release checks and evaluation results | [Verification](docs/VERIFICATION.md) · [Search](docs/benchmarks/SEARCH.md) · [Recommendations](docs/benchmarks/RECOMMENDATIONS.md) |
| Models, fonts, artwork and rendering | [Credits](docs/assets/ARTWORK.md) · [Scenes](docs/assets/SCENES.md) |
| Reporting a bug or proposing a feature | [Open an issue](https://github.com/marcosbvkl/Moresic/issues/new/choose) |

Screenshots use a fictional account. Moresic is an independent project. The repository contains no songs or personal listening records.
