# Contributing to Moresic

[User guide](docs/README.md) · [Architecture](docs/ARCHITECTURE.md) · [Verification](docs/VERIFICATION.md) · [Release history](CHANGELOG.md)

## Report a problem

Use [the issue forms](https://github.com/marcosbvkl/Moresic/issues/new/choose). Include your Moresic version, whether you used the desktop or browser version, and the shortest sequence of steps that reproduces the problem. Example tracks and fictional account data are enough.

GitHub issues are public. Remove names, email addresses, tokens and personal library details from screenshots. Keep cookies, browser profiles, Google exports, API keys, databases and raw logs out of issues and commits.

## Run from source

Use Python 3.11 or newer. From a Windows checkout, open **Moresic Source.bat** to set up the virtual environment and start the browser version. **Moresic.bat** opens an installed copy first.

For a manual setup, run these commands in PowerShell from the repository root.

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

The browser version omits the native audio room, taskbar controls and embedded desktop login. Source runs store local data in the project folder unless you set `MORESIC_HOME`. The optional AI DJ uses an API key provided through Settings. You can develop and test the rest of the app without one.

## Run checks

The tests use fictional accounts and simulated playback. Install [Node.js](https://nodejs.org/) for the browser suites. The Python suite only needs the virtual environment above.

```powershell
npm.cmd install --prefix build/qa playwright "@axe-core/playwright"
node build/qa/node_modules/playwright/cli.js install chromium --only-shell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\verify.ps1
```

The script runs independent parts side by side and picks a number that suits the free memory and processor. For a quicker check, append `-Suite python`, `-Suite browser`, `-Suite audit` or a list of browser suites such as `-Only controls,search`. Use `-Jobs 1` to run one part at a time. The script runs from the repository root and temporarily clears `MORESIC_HOME` so fixtures can choose a disposable profile. When running individual test files directly, use a fresh terminal with that variable unset.

See [verification](docs/VERIFICATION.md) for individual browser commands, rendering requirements and the release test matrix.

### Redraw the pictures

`node tests/ui/previews.cjs` draws the images in [docs/previews](docs/previews/) with a fictional account and artwork from the app. Add names such as `home deck` to draw only those.

## Build the desktop app

On Windows x64 with Python installed, run the following from the repository root.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\build.ps1
```

The build downloads compiler, WebView2 and NSIS tools into `build/tools` as needed. PyInstaller packages the Python service and the files in `static/`. The output is `dist/Moresic-Setup-5.2.0.exe`. The build script also accepts `-Only brain`, `-Only shell` and `-Only setup` for individual stages. Build both the service and shell before running the installer stage.

Three.js, fonts, models and posters are already bundled. See [artwork credits](docs/assets/ARTWORK.md) and [scene generation](docs/assets/SCENES.md) when changing those assets.

## Send a change

- Keep each pull request focused and describe what changes for the listener.
- Extend the relevant [Python](tests/python/) or [browser](tests/ui/) checks. Include results and, for visible changes, a screenshot using fictional data.
- Check keyboard navigation, a narrow window and both themes when changing the interface.
- Update the [guide](docs/README.md) and [changelog](CHANGELOG.md) for user-facing changes. Keep generated installers and private files out of Git.
