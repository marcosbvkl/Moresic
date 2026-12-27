# Changelog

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
