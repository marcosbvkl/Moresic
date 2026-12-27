"use strict";
/* Everything around the page: day and night, the 3D parts, the sound room, the tray, the small player and Windows' media keys. */

const byClock = () => { const h = new Date().getHours(); return h >= 7 && h < 19 ? "day" : "night"; };
let lookNow = "", sceneryNow = "", qualityNow = "", optionsNow = "", soundNow = "";

/* Called whenever settings arrived or changed, also when the DJ changed them. */
function settingsApply() {
  const s = state.settings, look = s.theme === "auto" ? byClock() : s.theme || "day", scenery = s.scenery || "moving";
  syncSurface();
  if (look !== lookNow) { lookNow = look; document.documentElement.dataset.look = look; store.set("look", look); native?.look(look); window.temple?.set({ look }); }
  syncLight();
  if ((s.quality || "auto") !== qualityNow) {
    qualityNow = s.quality || "auto";
    document.documentElement.dataset.quality = qualityNow;
    window.temple?.set({ quality: qualityNow });
    window.acoustics?.set?.({ quality: qualityNow });
    window.dispatchEvent(new Event("scenequality"));
  }
  if (scenery !== sceneryNow) {
    const before = sceneryNow; sceneryNow = scenery; document.documentElement.dataset.scenery = scenery; window.temple?.set({ scenery });
    if (before) { raiseScenes(); if (state.page.name === "now") raiseFront(); }
    if (before && state.page.name === "gallery") drawPage();
  }
  const o = { close_to_tray: s.close_to_tray, start_with_windows: s.start_with_windows, notify: s.notify };
  if (JSON.stringify(o) !== optionsNow) { optionsNow = JSON.stringify(o); native?.options(o); }
  shapeSoon(0);
  if (state.page.name === "sound" && !tuning) drawSound();
}
setInterval(() => { if (state.settings.theme === "auto") settingsApply(); }, 60000);

function raiseScenes() {
  if (!window.temple) return;
  if (visiblePanel() && panel.name === "dj") window.temple.bust($("niche"));
  if (state.page.name === "home" && $("vista")) window.temple.home($("vista"));
}
addEventListener("temple", () => {
  window.temple.set({ look: lookNow || "day", scenery: sceneryNow || "moving", hour: window.templeHour,
    quality: qualityNow || "auto", portrait: portraitOptions() });
  raiseScenes();
  if (state.page.name === "now") raiseFront();
});

/* ---------- sound ---------- */
const FLAT = Array(10).fill(0);
let shaping = 0, tuning = false, lent = null;
/* The songs play inside YouTube's frames, out of reach of this page. But it may listen to itself: from then on Windows no
   longer plays its sound, and lend.js passes it on to the sound room, which shapes it and plays it. */
async function lend() {
  if (lent) return true;
  const stream = await navigator.mediaDevices.getDisplayMedia({ preferCurrentTab: true, selfBrowserSurface: "include", video: { frameRate: 1 }, audio: { suppressLocalAudioPlayback: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  stream.getVideoTracks().forEach(t => t.stop());
  const [track] = stream.getAudioTracks();
  if (!track) throw new Error("No sound arrived.");
  const ctx = new AudioContext({ latencyHint: "interactive", sampleRate: 48000 });
  lent = { track, ctx, worker: new Worker("/static/js/lend.js") };
  await ctx.audioWorklet.addModule("/static/js/lend.js");
  const node = new AudioWorkletNode(ctx, "lend", { channelCount: 2, channelCountMode: "explicit" }), way = new MessageChannel();
  lent.worker.postMessage(way.port1, [way.port1]); node.port.postMessage(way.port2, [way.port2]);
  ctx.createMediaStreamSource(new MediaStream([track])).connect(node).connect(ctx.destination);   // it puts out silence, but must lead somewhere to run
  await ctx.resume();
  return true;
}
function hush() { if (!lent) return; lent.track.stop(); lent.ctx.close(); lent.worker.terminate(); lent = null; }
/* The sound only takes the way through the sound room when something is changed about it. */
function wantedSound() {
  const s = state.settings, eq = s.eq || FLAT;
  return { on: eq.some(x => x) || (s.hall || "none") !== "none" || !!s.even, eq, hall: s.hall || "none", hall_mix: s.hall_mix ?? 40, even: !!s.even };
}
function shapeSoon(ms = 50) {
  if (!native) return;
  clearTimeout(shaping);
  shaping = setTimeout(async () => {
    const want = wantedSound(), key = JSON.stringify(want);
    if (key === soundNow || (!want.on && !soundNow)) return;
    soundNow = key;
    const got = await native.shape(want);
    if (want.on && !got.on) { soundNow = ""; toast(`The sound could not be shaped, so it plays as it is. ${got.error || ""}`, null, null, true); }
  }, ms);
}
let savingSound = 0;
function saveSound(change, name) {
  Object.assign(state.settings, change); if (name) state.settings.eq_name = name;
  tuning = true; shapeSoon(); clearTimeout(savingSound);
  savingSound = setTimeout(async () => {
    const s = state.settings;
    await attempt(() => act("set_sound", s.eq_name !== "custom" && name ? { preset: s.eq_name, hall: s.hall, hall_mix: s.hall_mix, even: s.even } : { bands: s.eq, hall: s.hall, hall_mix: s.hall_mix, even: s.even }));
    tuning = false;
  }, 400);
}

/* The decay times and first arrivals are the parameters used by room.html. */
const BUILDINGS = [
  { id: "none", name: "Studio", tail: 0, delay: 0, text: "A direct signal with no added reverb. The space belongs to the recording.",
    art: "M3 19h26M6 18V6h20v12M9 9v6m3-5v4m4-6v8m4-6v4m3-5v6M3 22h26" },
  { id: "chapel", name: "Chapel", tail: 1.5, delay: 12, text: "Warm, close reflections add a little depth to a voice or a small ensemble.",
    art: "M3 22h26M7 22V12l9-7 9 7v10M4 14l12-9 12 9M13 22v-5a3 3 0 0 1 6 0v5M16 5V1M14 3h4" },
  { id: "temple", name: "Temple", tail: 2.9, delay: 26, text: "Clear reflections and a longer tail give the music a sense of open space.",
    art: "M2 9l14-7 14 7zM5 12h22M7 12v7m6-7v7m6-7v7m6-7v7M5 19h22M2 22h28" },
  { id: "cathedral", name: "Cathedral", tail: 5.4, delay: 45, text: "A long, soft echo lets chords overlap and swell into the next phrase.",
    art: "M2 22h28M4 22V9l3-8 3 8v13M22 22V9l3-8 3 8v13M10 12l6-5 6 5M14 22v-4a2 2 0 0 1 4 0v4M4 9h6m12 0h6M16 11v1" },
];
const PRESET_NAMES = { flat: "As recorded", bass: "More bass", voice: "Voices", bright: "Bright", warm: "Warm", rock: "Rock", electronic: "Electronic", classical: "Classical", late_night: "Late night", small_speakers: "Small speakers" };
const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const spaceIcon = path => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
const expandSpace = spaceIcon("M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5");
const showWaves = spaceIcon("M2 11v2m4-6v10m4-14v18m4-14v10m4-8v6m4-4v2");
const db = value => (value > 0 ? "+" : "") + value;
let presets = null;
async function showSound() {
  if (!presets) {
    const no = pageNo;
    try { presets = (await act("get_sound")).presets; }
    catch (e) {
      if (no !== pageNo) return;
      stage.innerHTML = `<div class="page"><div class="empty"><b>Couldn’t load sound settings</b>${esc(e.message)}<br><button class="btn quiet" id="sound-retry">Retry</button></div></div>`;
      $("sound-retry").onclick = showSound;
      return;
    }
    if (no !== pageNo) return;
  }
  drawSound();
}

/* Plot the gain selected for each band. Horizontal tangents at extrema keep the graph inside ±12 dB. */
function drawEqualiser() {
  const eq = state.settings.eq || FLAT, preset = state.settings.eq_name || "flat";
  const points = eq.map((gain, i) => [50 + i * 100, 120 - gain * 10]);
  const path = "M" + points[0].join(" ") + points.slice(1).map(([x, y], i) =>
    `C${x - 60} ${points[i][1]},${x - 40} ${y},${x} ${y}`).join("");
  $("gain-line").setAttribute("d", path);
  $("gain-fill").setAttribute("d", path + "V120H50Z");
  $("eq-preset").textContent = PRESET_NAMES[preset] || "Custom";
  $("eq-flat").disabled = !eq.some(Boolean);
  $("presets").querySelectorAll("[data-p]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.p === preset)));
  $("eq").querySelectorAll("input").forEach((el, i) => {
    const value = eq[i] ?? 0;
    el.value = value;
    el.setAttribute("aria-valuetext", db(value) + " decibels");
    el.previousElementSibling.textContent = db(value);
    el.parentElement.classList.toggle("altered", value !== 0);
  });
}

function updateVenue() {
  const s = state.settings, venue = BUILDINGS.find(b => b.id === s.hall) || BUILDINGS[0];
  const studio = venue.id === "none", mix = s.hall_mix ?? 40;
  $("venue-name").textContent = venue.name; $("venue-text").textContent = venue.text;
  $("venue-tail").textContent = venue.tail.toFixed(1) + " s";
  $("venue-delay").textContent = venue.delay + " ms";
  $("venue-stats").hidden = studio;
  $("studio-readout").hidden = !studio;
  $("halls").querySelectorAll("[data-hall]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.hall === venue.id)));
  const slider = $("mix-hall");
  slider.disabled = studio; slider.value = mix;
  slider.style.setProperty("--mix", (studio ? 0 : mix) + "%");
  slider.setAttribute("aria-valuetext", mix + " percent");
  $("mix-value").textContent = studio ? "Off" : mix + "%";
  $("mix-row").classList.toggle("direct", studio);

  const model = $("venue-model"), art = $("venue-still");
  const label = venue.name + " architectural cutaway";
  if (model.dataset.venue !== venue.id) {
    model.dataset.venue = venue.id;
    art.style.backgroundImage = `url("/static/stone/venue-${venue.id}.webp")`;
    $("venue-dialog").setAttribute("aria-label", label);
    $("venue-orbit").setAttribute("aria-label", label);
  }
  window.acoustics?.mount(model, { venue: venue.id, mix, quality: s.quality || "auto",
    scenery: s.scenery || "moving", native: !!native });
}
addEventListener("acoustics-ready", () => { if ($("venue-model")) updateVenue(); });

function drawSound() {
  if (!presets || state.page.name !== "sound") return;
  if ($("venue-model")) {
    updateVenue(); drawEqualiser(); $("even").checked = !!state.settings.even;
    return;
  }
  const y = stage.scrollTop;
  const control = (name, action, glyph) => `<button class="venue-tool" type="button" data-viewpoint="${action}" aria-label="${name}" title="${name}">${glyph === "minus" ? "−" : icon(glyph)}</button>`;
  stage.innerHTML = `<div class="page sound-page">
    <header class="sound-heading"><h1>Acoustics</h1>
      ${native ? "" : `<p>${icon("info")}Changes are saved here and heard in the desktop app.</p>`}</header>
    <section aria-labelledby="venue-name">
      <div class="venue-card">
        <div class="venue-copy"><span class="sound-kicker">Listening space</span>
          <h2 id="venue-name"></h2><p id="venue-text"></p>
          <dl id="venue-stats"><div><dt>Reverb tail</dt><dd id="venue-tail"></dd></div>
            <div><dt>Pre-delay</dt><dd id="venue-delay"></dd></div></dl>
          <div id="studio-readout" aria-hidden="true">${Array.from({ length: 43 }, (_, i) => `<i style="--level:${4 + Math.round(36 * Math.abs(Math.cos(i * .31) * Math.sin(i * 2.2) * Math.sin(i * .073))) }px"></i>`).join("")}</div>
        </div>
        <div id="venue-place">
          <div id="venue-model">
            <div id="venue-orbit" role="img"><span id="venue-still" aria-hidden="true"></span></div>
            <div class="venue-actions">
              <button class="venue-tool" id="venue-expand" aria-label="Expand model" title="Expand model" aria-haspopup="dialog">${expandSpace}</button>
            </div>
            <div class="venue-tools" hidden>
              <button class="venue-tool" type="button" id="venue-waves" aria-pressed="true" aria-label="Show sound waves" title="Show sound waves">${showWaves}</button>
              <div>${control("Rotate left", "left", "back")}${control("Reset view", "reset", "refresh")}${control("Rotate right", "right", "fwd")}</div>
              <div class="venue-zoom">${control("Zoom out", "out", "minus")}${control("Zoom in", "in", "new")}</div>
            </div>
            <span id="venue-help" class="sr">Drag or use arrow keys to rotate and tilt. Use plus and minus to zoom, Home to reset, Space to show or hide waves and Enter for a visual pulse.</span>
            <span class="venue-guide" aria-hidden="true">Drag to turn · Scroll to zoom · Click to pulse</span>
            <div id="venue-readout" class="sr" role="status"></div>
          </div>
        </div>
      </div>
      <dialog id="venue-dialog"></dialog>
      <div class="halls" id="halls" role="group" aria-label="Listening space">${BUILDINGS.map(({id, name, art}) =>
        `<button class="hall" data-hall="${id}" aria-pressed="false"><svg viewBox="0 0 32 24" aria-hidden="true"><path d="${art}"/></svg><b>${name}</b></button>`).join("")}</div>
      <label class="mix-row" id="mix-row"><span>Room mix</span><input type="range" id="mix-hall" aria-label="Room mix" min="0" max="100" step="1"><output for="mix-hall" id="mix-value"></output></label>
    </section>
    <section class="sound-eq" aria-labelledby="eq-title">
      <header><h2 id="eq-title">Equaliser</h2><span id="eq-preset"></span><button class="btn quiet" id="eq-flat">${icon("refresh")}Reset bands</button></header>
      <div class="chips" role="group" aria-label="Equaliser presets" id="presets">${Object.keys(presets).map(p =>
        `<button type="button" class="chip" data-p="${esc(p)}">${esc(PRESET_NAMES[p] || p)}</button>`).join("")}</div>
      <div class="eq-panel">
        <div class="eq-scale" aria-hidden="true"><span>+12</span><span>0 dB</span><span>−12</span></div>
        <div id="eq" class="eq" role="group" aria-label="Equaliser band levels" aria-describedby="eq-help">
          <svg viewBox="0 0 1000 240" preserveAspectRatio="none" aria-hidden="true">
            <defs><linearGradient id="eq-gradient" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="240"><stop stop-color="currentColor" stop-opacity=".29"/><stop offset=".5" stop-color="currentColor" stop-opacity=".065"/><stop offset="1" stop-color="currentColor" stop-opacity=".24"/></linearGradient></defs>
            <path d="M0 0H1000M0 60H1000M0 120H1000M0 180H1000M0 240H1000" class="eq-grid" vector-effect="non-scaling-stroke"/>
            <path id="gain-fill" fill="url(#eq-gradient)"/><path id="gain-line" vector-effect="non-scaling-stroke"/>
          </svg>
          ${BANDS.map((hz, i) => `<label><output aria-hidden="true"></output><input type="range" min="-12" max="12" step="0.5" data-b="${i}" aria-label="${hz} hertz" aria-orientation="vertical" aria-keyshortcuts="0" title="${hz} Hz · Double-click or press 0 to reset"><span>${hz >= 1000 ? (hz / 1000) + "k" : hz}</span></label>`).join("")}
        </div>
      </div>
      <p id="eq-help">Adjust each band in decibels. Double-click a slider or press 0 to reset it.</p>
    </section>
    <label class="opt sound-level"><span><b>Even out loudness</b><small>Keep quiet and loud tracks closer in volume.</small></span><input class="switch" type="checkbox" id="even"${state.settings.even ? " checked" : ""}></label>
  </div>`;
  stage.scrollTop = y;

  const remember = change => saveSound(change, Object.hasOwn(presets, state.settings.eq_name) ? state.settings.eq_name : undefined);
  $("halls").onclick = e => {
    const id = e.target.closest("[data-hall]")?.dataset.hall;
    if (id && id !== state.settings.hall) { remember({ hall: id }); updateVenue(); }
  };
  $("mix-hall").oninput = e => { remember({ hall_mix: +e.target.value }); updateVenue(); };
  const apply = id => { if (presets[id]) { saveSound({ eq: [...presets[id]] }, id); drawEqualiser(); } };
  $("presets").onclick = e => apply(e.target.closest("[data-p]")?.dataset.p);
  $("eq-flat").onclick = () => apply("flat");
  $("eq").oninput = e => {
    if (!e.target.matches("[data-b]")) return;
    const eq = [...(state.settings.eq || FLAT)];
    eq[+e.target.dataset.b] = +e.target.value;
    saveSound({ eq, eq_name: "custom" }); drawEqualiser();
  };
  const zero = e => {
    if (!e.target.matches("[data-b]")) return;
    e.preventDefault(); e.target.value = 0;
    e.target.dispatchEvent(new Event("input", { bubbles: true }));
  };
  $("eq").ondblclick = zero;
  $("eq").onkeydown = e => { if (e.key === "0") zero(e); };
  $("even").onchange = e => remember({ even: e.target.checked });

  const dialog = $("venue-dialog"), model = $("venue-model"), expand = $("venue-expand");
  expand.onclick = () => {
    if (dialog.open) return dialog.close();
    dialog.append(model); dialog.showModal();
    expand.title = "Close expanded model"; expand.setAttribute("aria-label", expand.title);
    expand.innerHTML = icon("x"); expand.removeAttribute("aria-haspopup");
    if (model.dataset.ready) $("venue-orbit").focus({ preventScroll: true }); else expand.focus();
  };
  dialog.addEventListener("keydown", e => e.stopPropagation());
  dialog.addEventListener("close", () => {
    if (!dialog.isConnected) return;
    $("venue-place").append(model); expand.innerHTML = expandSpace; expand.setAttribute("aria-haspopup", "dialog");
    expand.title = "Expand model"; expand.setAttribute("aria-label", expand.title);
    expand.focus({ preventScroll: true });
  });
  updateVenue(); drawEqualiser();
}

/* ---------- tray, taskbar, small player, media keys ---------- */
let toldLast = "";
function tellDesktop() {
  if (!native) return;
  const t = now(), tell = { title: t?.title || "", artists: t?.artists || "", thumb: t?.thumb || "", playing: player.playing, like: t?.like === "LIKE", at: Math.floor(player.time), length: Math.round(player.length) }, key = JSON.stringify(tell);
  if (key !== toldLast) { toldLast = key; native.playing(tell); }
  hum();
}
/* Windows shows and controls whatever plays in the page itself, but the song plays inside YouTube's frame, which knows neither
   the queue nor "next". Ten seconds of silence, looped here, make the media keys and the volume flyout belong to Moresic. */
let silence = null;
function hum() {
  if (!silence) {
    const n = 80000, b = new DataView(new ArrayBuffer(44 + n)), s = (at, text) => [...text].forEach((c, i) => b.setUint8(at + i, c.charCodeAt(0)));
    s(0, "RIFF"); b.setUint32(4, 36 + n, true); s(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 8000, true); b.setUint32(28, 8000, true); b.setUint16(32, 1, true); b.setUint16(34, 8, true); s(36, "data"); b.setUint32(40, n, true);
    for (let i = 0; i < n; i++) b.setUint8(44 + i, 128);
    silence = new Audio(URL.createObjectURL(new Blob([b], { type: "audio/wav" }))); silence.loop = true;
  }
  if (player.playing === silence.paused) player.playing ? silence.play().catch(() => {}) : silence.pause();
  if (navigator.mediaSession.metadata) navigator.mediaSession.playbackState = player.playing ? "playing" : "paused";
}
if (native) {
  const run = {
    toggle, next: () => next(), previous, like: () => now() && rate(now(), "LIKE"), seek: s => seek(s), volume: v => setVolume(v),
    leaving() { leaveSong(); },
    async account() {   // the desktop noticed that the login changed
      const was = state.status?.music.state; await readStatus().catch(() => {});
      if (state.status?.music.state !== was) { await loadPlaylists(false, true); if (["home", "library", "settings"].includes(state.page.name)) reload(); }
    },
  };
  native.onCommand((name, value) => run[name]?.(value));
  new BroadcastChannel("moresic-light").onmessage = e => window.temple?.levels(e.data);
  native.onSeen(on => {
    window.temple?.seen(on);
    window.acoustics?.seen(on);
    galleryView?.seen(on);
  });
  native.onFrame(({ maximized }) => document.documentElement.classList.toggle("maximized", maximized));
  document.documentElement.classList.add("framed");
  $("frame").hidden = $("frame-top").hidden = false;
  $("frame").onclick = e => { const b = e.target.closest("[data-w]"); if (b) native.window(b.dataset.w); };
  $("frame-top").onpointerdown = e => { if (e.button === 0) native.window("top"); };
  $("b-mini").hidden = false; $("b-mini").onclick = () => native.command("mini");
}
