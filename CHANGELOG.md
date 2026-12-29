# Changelog

## [5.2.0](https://github.com/marcosbvkl/Moresic/releases/tag/v5.2.0) · 2026-12-29

### Library and playlists

- Filter playlists by name and sort them from A to Z or by number of songs. The sidebar uses the same order and pinned playlists stay on top.
- Podcasts and uploads group their shelves under tabs. The tabs stay in place while a shelf loads or fails, and a narrow window scrolls to the chosen one.
- **Now playing** in a playlist leads back to the current song when it is out of sight or filtered out.
- The bar for selected songs shows their total length and keeps **Clear selection** in view.
- Fixed the gold column of a playlist staying on the previous song after a track change.

### Keyboard and quick actions

- Song lists follow the arrow keys, Page Up and Page Down, Home and End. Enter plays, Shift with the arrows selects a range, and Ctrl + Space selects one song.
- Quick actions accept typed orders such as `volume 40`, `1.5x`, `sleep 20` and `2:10`. Names that begin with your letters come first.
- + and − change the volume, and the number keys jump to a tenth of the song. Menus find an item by its first letters.
- The shortcut sheet is grouped by task.

### Search, player and gallery

- Albums search prioritizes exact artist credits, labels albums, EPs and singles, and offers a release filter. Device matches remain available during slow searches and retries. [Search timings](docs/ARCHITECTURE.md#search-timings) separate provider waits, local service work, browser overhead and rendering.
- Added a visible Now playing link, labeled view controls and Quick actions for Deck, Temple, Coast, Lyrics and Focus. Opening full-size lyrics switches a duplicate sidebar to Queue and keeps synced line tracking.
- Unmuting after dragging the volume to zero returns to the last audible level. The Next button names the song that follows.
- Added a viewer shortcut guide and reduced motion to the sculpture gallery. Switching scenery preserves an unconfirmed DJ preview.

### Interface

- Both desktop sidebars can be resized by dragging or using the keyboard. Navigation targets and metadata are larger.
- **Settings** has links to its sections and a **Check for updates** button. Moresic contacts GitHub only when you press it or ask the DJ.
- Notes can be dismissed, wait while you point at them, and no longer stack when they repeat.
- Figures sit on the line in every typeface, and menus match the marble and Studio finishes in both color schemes.

### Project and verification

- Added the [PolyForm Noncommercial License 1.0.0](LICENSE.md), which allows use, changes and sharing for noncommercial purposes, and a [notice](NOTICE.md) covering third-party materials.
- [tools/verify.ps1](tools/verify.ps1) runs independent parts side by side and accepts `-Only` to pick browser suites.
- Added a [controls suite](tests/ui/controls.cjs), and a [script](tests/ui/previews.cjs) that redraws the pictures in this repository.

[Compare 5.1.1 and 5.2.0](https://github.com/marcosbvkl/Moresic/compare/v5.1.1...v5.2.0)

## [5.1.1](https://github.com/marcosbvkl/Moresic/releases/tag/v5.1.1) · 2026-12-27

### Home and Coast

- Fixed Home and Coast staying on a still picture until the next start after one model or texture failed to load. Moresic asks for the file again, and opening the view retries a scene that failed.
- The local service reads each interface file completely before it answers. A read that Windows refuses for a moment no longer cuts the file short, and a lasting failure is logged with its real cause.
- Added the missing fourth column on the left side of the temple, matching the right side, and updated the day and night posters.

### Project and verification

- Grouped the 3D modules in [static/js/scenes](static/js/scenes/) and the Python tests in [tests/python](tests/python/), beside the browser tests in [tests/ui](tests/ui/).
- Added checks for interface files that Windows briefly refuses to read, and for scenes that recover after lost requests. `tests/ui/now.cjs` accepts case names to run a part of the suite.

[Compare 5.1.0 and 5.1.1](https://github.com/marcosbvkl/Moresic/compare/v5.1.0...v5.1.1)

## [5.1.0](https://github.com/marcosbvkl/Moresic/releases/tag/v5.1.0) · 2026-12-27

### Home and Coast

- Fixed the flashing underside of the temple roof above the statue and the thin gap between the sky and water. Resizing keeps the previous frame visible until the next one is drawn.
- Softened flashes in the sun's reflection and spaced the gold lyre strings farther apart. The sailboat, waves and fabric keep moving in Animated mode.
- Planted olive trees, cypresses, lavender and trailing bougainvillea along the terrace. Power saver uses simpler leaves.
- Adjusted the framing and the sailboat's path on narrow windows. Updated the day and night posters for both layouts and the Temple backdrop.

### Verification and compatibility

- Added a WebGL regression that samples the ceiling, horizon and moving water over eight frames.
- The local service now reports the full version string `"5.1.0"` instead of the major number `5`, so the launcher can identify older running copies.

[See Coast at golden hour](docs/previews/coast.png) · [Compare 5.0.0 and 5.1.0](https://github.com/marcosbvkl/Moresic/compare/v5.0.0...v5.1.0)

## [5.0.0](https://github.com/marcosbvkl/Moresic/releases/tag/v5.0.0) · 2026-12-27

### Listening history

- Import songs from recent YouTube Music history in one batch. No Google Takeout download or per-song selection is needed.
- Start from **Listening stats → Import history** or **Library → History → Import to stats**. See counts for new plays, distinct songs, previous imports and skipped items before saving.
- Reconcile repeated plays across imports and local playback. Remove account imports or JSON imports separately for the current profile.
- See which counts are estimates. A song played on regular YouTube can appear in shared account history. Only Moresic playback adds measured listening time.
- Keep existing JSON imports when upgrading from 4.0.0. A failed batch rolls back as a unit.

### Project and verification

- Grouped styles in [static/css](static/css/) and optional artwork scripts in [tools/assets](tools/assets/). Moved [benchmarks](docs/benchmarks/) and [artwork notes](docs/assets/) under the documentation.
- Added a [user guide](docs/README.md), [architecture map](docs/ARCHITECTURE.md), [contributor instructions](CONTRIBUTING.md) and a [local test runner](tools/verify.ps1).

[Compare 4.0.0 and 5.0.0](https://github.com/marcosbvkl/Moresic/compare/v4.0.0...v5.0.0)

## [4.0.0](https://github.com/marcosbvkl/Moresic/tree/v4.0.0) · 2026-12-27

The first tagged snapshot included personalized discovery and daily mixes, filtered search, playlist import, a marble player with interactive 3D scenes, and listening statistics with verified YouTube Music JSON imports.
