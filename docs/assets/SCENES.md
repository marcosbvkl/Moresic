# Moresic scenes

## Assets

- The Cleveland Museum of Art's CC0 scans supply `apollo.glb` ([Head of Apollo, 2023.108](https://www.clevelandart.org/art/2023.108), 94,564 triangles) and `muse.glb` ([Antonio Canova, Terpsichore Lyran, 1968.212](https://www.clevelandart.org/art/1968.212), 114,472 triangles).
- Poly Haven's CC0 [Marble Bust 01](https://polyhaven.com/a/marble_bust_01), [Marble 01](https://polyhaven.com/a/marble_01) and [Sandstone Blocks 04](https://polyhaven.com/a/sandstone_blocks_04) supply the second DJ portrait and the stone materials. Files live in `static/models` and `static/stone`.
- The architecture, headphone fittings, sea, landscape, boat, garden, lighting, vinyl deck and labels are built in `static/js/scenes/{sanctuary,aegean,garden,temple,turntable}.js` with the bundled Three.js. The WebP posters are renders of these scenes.

## Rendering

Home and Coast reuse one WebGL 2 renderer. The DJ, Temple and Deck each have their own. Gallery sessions release their renderers on exit. Each portrait owns disposable GPU resources while sharing decoded source data. The projected water grid, distant headlands and reflections are designed for these camera angles.

The [garden](../../static/js/scenes/garden.js) uses a fixed seed and five instanced meshes for the trunks, branches, leaves and blooms on both sides of the terrace. Power saver keeps the same plants and replaces each leaf with four triangles. A vertex shader bends the foliage with the wind.

The temple's lowest roof moulding is the only surface facing down at the top of the columns. Keep the marble slab inset so depth rounding cannot expose two competing faces. The water grid extends behind the sky to cover the whole horizon on multisampled displays. The water shader spreads the sun's reflection over the range of surface directions inside each pixel.

High, Auto, Balanced and Power saver target up to 60, 30, 30 and 20 fps respectively. The video façade caps at 24. Power saver loads compact Apollo and Muse meshes with baked vertex colours. Auto can use them on constrained systems or after sustained slow frames. The gallery always uses full scans. Still and reduced motion redraw on changes. Off and unavailable WebGL use posters. Home and Coast have four lighting presets in two crops. The static deck and façade use a generic label. The playback iframe remains separate.

A scene shows its poster until every model and texture has arrived. Each file is requested up to four times over about five seconds. If one is still missing, the poster stays and opening the view starts another attempt.

## Regeneration

Run from the project root. Existing full scans are sufficient for normal regeneration. To decode replacement museum GLBs, stage `apollo-cma.glb` and `terpsichore.glb` in `build/art`, install `@gltf-transform/core@4`, `@gltf-transform/extensions@4` and `draco3dgltf` under `build/qa`, then run `node tools/assets/sculptures.mjs`.

```sh
python -m pip install --target build/qa/geometry meshoptimizer==0.2.30a0 numpy Pillow
python tools/assets/sculpture_lod.py
npm install --prefix build/qa playwright
node build/qa/node_modules/playwright/cli.js install chromium --only-shell
node tools/assets/scene-stills.cjs
node tools/assets/gallery-stills.cjs
```

The Python step welds seams and simplifies Apollo to 13,500 triangles and Muse to 16,500. Poster generation overwrites the corresponding local WebPs. Pass scene names such as `vista sanctuary` to `scene-stills.cjs` for a subset. Browser and driver differences can affect pixels.

## Verification

Run `node tests/ui/now.cjs` for transport state, keyboard navigation, focus, mobile layout and poster selection. Set `MORESIC_TEST_SCENES=1` to check the moving Coast scene and WebGL renderer lifetime. The Coast check takes eight frame samples, checks the ceiling for sudden colour changes and the horizon for gaps, and confirms the water keeps moving. The recovery check drops requests for a model and two textures and requires the live scene to return. Set `MORESIC_TEST_BROWSER` to a Chromium executable to use an installed browser. The fixture intercepts service calls and simulates playback.
