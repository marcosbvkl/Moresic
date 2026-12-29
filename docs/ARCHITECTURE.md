# How Moresic works

[User guide](README.md) · [Build and test](../CONTRIBUTING.md) · [Release checks](VERIFICATION.md)

## From the desktop to the player

The Windows shell starts a Python service on the loopback interface. When the service reports its port, WebView2 opens the player. Running `app.py` directly serves the same interface in a browser without the Windows shell.

```mermaid
flowchart LR
    Desktop["Windows shell"] -->|hosts| Player["WebView2 player"]
    Player -->|local HTTP| API["FastAPI service"]
    Desktop <-->|desktop bridge| API
    API <-->|catalogue and library| YTM["YouTube Music"]
    API <-->|settings and stats| Profile["Local profile"]
    API <-->|optional DJ| AI["OpenAI"]
    Player -->|embedded playback| Video["YouTube player"]
```

[Brain.cs](../shell/Brain.cs) starts the service. [bridge.py](../moresic/bridge.py) exchanges requests and responses with the shell over standard input and output. [app.py](../app.py) serves the static files and HTTP endpoints. The desktop session uses a local key to restrict access to the service.

## Where to make a change

| Area | Files |
| --- | --- |
| Desktop windows, sign-in and taskbar | [App.cs](../shell/App.cs), [Windows.cs](../shell/Windows.cs), [Login.cs](../shell/Login.cs), [Taskbar.cs](../shell/Taskbar.cs) |
| Main and secondary views | [index.html](../static/index.html), [mini.html](../static/mini.html), [room.html](../static/room.html), [styles](../static/css/), [scripts](../static/js/) |
| Navigation, keyboard and playback | [pages.js](../static/js/pages.js), [lists.js](../static/js/lists.js), [main.js](../static/js/main.js), [player.js](../static/js/player.js) |
| Quick actions, notes, menus and settings | [studio.js](../static/js/studio.js), [core.js](../static/js/core.js), [settings.js](../static/js/settings.js) |
| Actions and provider access | [actions.py](../moresic/actions.py), [youtube.py](../moresic/youtube.py), [cache.py](../moresic/cache.py) |
| Search and playlist matching | [search.py](../moresic/search.py), [matching.py](../moresic/matching.py) |
| Recommendations and stations | [recommendations.py](../moresic/recommendations.py), [for_you.py](../moresic/for_you.py), [stations.py](../moresic/stations.py) |
| Settings and saved items | [core.py](../moresic/core.py), [collection.py](../moresic/collection.py) |
| Optional AI DJ | [dj.js](../static/js/dj.js), [agent.py](../moresic/agent.py), [ai.py](../moresic/ai.py) |
| 3D scenes and asset generation | [Scene modules](../static/js/scenes/), [scene guide](assets/SCENES.md), [asset tools](../tools/assets/), [artwork credits](assets/ARTWORK.md) |
| Packaging | [Windows build](../tools/build.ps1), [NSIS installer](../tools/setup.nsi) |
| Tests | [Python](../tests/python/), [browser](../tests/ui/), [offline server](../tests/python/offline_server.py), [test runner](../tools/verify.ps1) |

## Following a history import

1. [history.js](../static/js/history.js) requests a preview for the active profile. Both **Listening stats** and **Library → History** open this dialog.
2. [music_history.py](../moresic/music_history.py) reads the connected history, identifies songs and matches previous occurrences. The browser receives counts and a short-lived preview ID. The song list stays in memory on the local service.
3. On confirmation, the service checks the profile and saved revision again. It writes the complete batch in one SQLite transaction. Cancellation drops the preview. [takeout.py](../moresic/takeout.py) handles the separate JSON path.
4. [listening.py](../moresic/listening.py) reconciles the two imports with provider history and the local listening log. [listening.js](../static/js/listening.js) shows play counts, rankings and measured listening time.

Start with [history tests](../tests/python/test_music_history.py), [dashboard checks](../tests/ui/listening.cjs) or the [end-to-end browser test](../tests/ui/integration.cjs) when changing this path.

## Evaluating search and discovery

The [search report](benchmarks/SEARCH.md) describes ranking and typo-tolerance tests. The [recommendations report](benchmarks/RECOMMENDATIONS.md) covers daily mixes and discovering unfamiliar artists. Both use synthetic music catalogues and explain how to reproduce the measurements.

### Search timings

Run `node tests/ui/integration.cjs` with the project environment ready to compare a simulated 75 ms provider call with a cached repeat. For a search in the browser, inspect the response's `Server-Timing` header or run this in the developer console.

```js
console.table(performance.getEntriesByType("measure")
  .filter(entry => entry.name.startsWith("moresic.search."))
  .map(({name, startTime, duration, detail}) => ({name, startTime, duration, ...detail})))
```

All durations are milliseconds. The local measures record the category, cache and request state without the search text, results or profile.

| Measure | Interpretation |
| --- | --- |
| `moresic.search.request` | Fetch through JSON decoding. `headersMs` ends when the browser receives the response headers. |
| `serverMs` | Time inside the local service through response headers, including provider time. `cache` reports a page hit, miss, stale result or bypass. |
| `providerMs` | Wall time waiting for the music provider, including shared in-flight calls. Concurrent waits count once. |
| `networkMs` | Estimated browser and loopback overhead through headers, calculated as `headersMs - serverMs` with a floor of zero. It includes browser scheduling. |
| `moresic.search.render` | Synchronous work to build results and update the DOM. |
| `moresic.search.frame` | Estimated time from the same render start through a task after the next animation frame. Includes scheduling and layout. Actual screen presentation may differ. |

Compare these intervals individually because some overlap. A slow search offers a retry after 2.5 seconds and the client times out each request after 15 seconds.
