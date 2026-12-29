"use strict";
/* The modes own the stage. Playback stays in the shared footer, and only the
   screen placeholder moves. The active iframe never leaves the player. */
const nowModes = [
  ["deck", "Deck", "disc"], ["temple", "Temple", "temple"],
  ["coast", "Coast", "dusk"], ["lyrics", "Lyrics", "lyrics"]
];
let nowMode = store.get("nowMode", "deck");
if (!nowModes.some(([mode]) => nowMode === mode)) nowMode = "deck";
let beforeNow = "#/home";
addEventListener("hashchange", e => {
  const previous = new URL(e.oldURL).hash;
  if (previous.startsWith("#/") && !/^#\/now(?:\/|$)/.test(previous)) beforeNow = previous;
});

function closeNow() {
  document.body.classList.remove("focused");
  location.hash = beforeNow;
}

function openNowMode(mode) {
  if (small()) setView("stage");
  if (state.page.name === "now") return setNowMode(mode);
  nowMode = mode;
  store.set("nowMode", mode);
  go("now");
}

function focusMode(on = !document.body.classList.contains("focused")) {
  if (on && !now()) return toast("Choose a track to enter focus mode.");
  if (on && state.page.name !== "now") go("now");
  if (on && small()) setView("stage");
  document.body.classList.toggle("focused", on);
  syncTabs();
  updateNowControls();
  requestAnimationFrame(() => {
    refreshNowScene();
    if (!on) raiseScenes();
  });
}

function mountNow() {
  stage.innerHTML = `<section id="now-page" aria-label="Now playing">
    <header class="now-bar">
      <button id="now-close" title="Close Now playing (N)" aria-label="Close Now playing">${icon("back")}<span>Now playing</span></button>
      <div class="now-choices" role="tablist" aria-label="Now playing view">
        ${nowModes.map(([mode, name, glyph]) =>
          `<button role="tab" id="now-tab-${mode}" data-now-mode="${mode}" aria-controls="now-visual" aria-label="${name}" title="${name}">${icon(glyph)}<span>${name}</span></button>`
        ).join("")}
      </div>
      <button id="now-focus" aria-keyshortcuts="Control+Shift+F"></button>
    </header>
    <div id="now-visual" role="tabpanel" tabindex="0"></div>
    <footer class="now-caption">
      <div id="now-track" aria-live="polite" aria-atomic="true"></div>
      <div class="now-actions" role="group" aria-label="Track actions">
        <button class="icon-btn" id="now-like" aria-label="Like" title="Like (L)"></button>
        <button class="icon-btn" id="now-later" aria-label="Listen later" title="Listen later (Shift + B)">${icon("mark")}</button>
        <button class="icon-btn" id="now-add" aria-label="Add to playlist" title="Add to playlist">${icon("new")}</button>
        <button class="icon-btn" id="now-menu" aria-label="More options" aria-haspopup="menu" title="More options">${icon("dots")}</button>
      </div>
      <div class="now-context">
        <button id="now-source" title="Show queue">${icon("queue")}<span></span></button>
        <span id="now-time"></span>
      </div>
    </footer>
  </section>`;
  $("now-close").onclick = closeNow;
  $("now-focus").onclick = () => focusMode();
  $("now-like").onclick = () => rate(now(), "LIKE");
  $("now-later").onclick = () => toggleLater(now());
  $("now-add").onclick = () => addDialog([now()]);
  $("now-menu").onclick = e => trackMenu(e.currentTarget, [now()]);
  $("now-source").onclick = () => showPanel("queue");
  // Timed lyric cursors normally use Escape to resume following. When the
  // surrounding app is hidden, the first Escape must restore its controls.
  $("now-visual").addEventListener("keydown", e => {
    if (e.key !== "Escape" || !document.body.classList.contains("focused") || dialog.open || !menu.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    focusMode(false);
  }, true);

  const choices = $("now-page").querySelector(".now-choices");
  choices.onclick = e => {
    const tab = e.target.closest("[data-now-mode]");
    if (tab) setNowMode(tab.dataset.nowMode);
  };
  choices.onkeydown = e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const n = nowModes.length, at = nowModes.findIndex(([m]) => m === nowMode);
    const index = ({Home:0, End:n-1, ArrowLeft:(at+n-1)%n, ArrowRight:(at+1)%n})[e.key];
    if (index == null) return;
    e.preventDefault();
    setNowMode(nowModes[index][0]);
    $("now-tab-" + nowMode).focus({preventScroll:true});
  };
}

function renderNowPlaying() {
  const t = now();
  if (!t) {
    if (document.body.classList.contains("focused")) focusMode(false);
    stage.innerHTML = `<div class="page"><div class="empty">${icon("disc")}<b>Nothing is playing</b>
      Pick a song or ask the DJ for music.<br><a class="btn quiet" href="#/home">Go home</a></div></div>`;
    placeScreen();
    return;
  }
  if (!$("now-page")) mountNow();
  const album = t.albumId ? `<a href="${link("album", t.albumId)}">${esc(t.album)}</a>` : esc(t.album);
  $("now-track").innerHTML = `<div class="now-cover">${pic(t)}</div>
    <div class="now-copy"><h1 id="now-title" title="${esc(t.title)}">${esc(t.title)}</h1>
      <p>${[people(t), t.album && album].filter(Boolean).join('<span aria-hidden="true"> · </span>')}</p></div>`;
  updateNowControls();
  setNowMode(nowMode);
}

function updateNowControls() {
  const t = now(), like = $("now-like");
  if (!like || !t) return;
  const focused = document.body.classList.contains("focused"), focus = $("now-focus");
  if (focus.getAttribute("aria-pressed") !== String(focused)) {
    const label = focused ? "Exit focus" : "Focus";
    focus.setAttribute("aria-pressed", focused);
    focus.setAttribute("aria-label", label + " mode");
    focus.title = label + " mode" + (focused ? " (Esc)" : " (Ctrl + Shift + F)");
    focus.innerHTML = `${icon(focused ? "x" : "full")}<span>${label}</span>`;
  }
  const liked = t.like === "LIKE";
  if (like.getAttribute("aria-pressed") !== String(liked)) {
    like.setAttribute("aria-pressed", liked);
    like.innerHTML = icon(liked ? "liked" : "like");
  }
  $("now-later").setAttribute("aria-pressed", isLater(t.videoId));
  $("now-source").querySelector("span").textContent = `${player.source || "Queue"} · ${player.at + 1} of ${player.queue.length}`;
  $("now-time").textContent = clock(player.time) + " / " + clock(player.length);
  if ($("now-poster")) $("now-poster").hidden = !!player.loaded;
}

function setNowMode(mode) {
  const view = $("now-visual"), t = now();
  if (!view || !t || !nowModes.some(([m]) => m === mode)) return;
  if (mode !== nowMode) store.set("nowMode", mode);
  nowMode = mode;
  if (view.dataset.mode !== mode) {
    // Only on entry. An explicit choice to follow both views survives a track change.
    if (mode === "lyrics" && panel.name === "lyrics") showPanel("queue", false);
    for (const tab of $("now-page").querySelectorAll("[data-now-mode]")) {
      const active = tab.dataset.nowMode === mode;
      tab.setAttribute("aria-selected", active);
      tab.tabIndex = active ? 0 : -1;
    }
    view.dataset.mode = mode;
    view.setAttribute("aria-labelledby", "now-tab-" + mode);
    view.innerHTML = mode === "lyrics" ? '<div id="now-lyrics"></div>' :
      `<div id="front" data-mode="${mode}">${mode === "temple" ? '<div id="now-screen" data-screen></div>' : ""}</div>`;
  }
  if (mode === "lyrics") lyricsInto($("now-lyrics"));
  if (mode === "temple") {
    const screen = $("now-screen");
    if (screen.dataset.track !== t.videoId) {
      screen.dataset.track = t.videoId;
      screen.innerHTML = `<button id="now-poster" aria-label="Play" title="Play">${pic(t)}${icon("play")}</button>`;
      $("now-poster").onclick = () => toggle();
    }
    $("now-poster").hidden = !!player.loaded;
  }
  refreshNowScene();
}

function refreshNowScene() {
  const view = $("now-visual"), t = now();
  if (!view || !t) return;
  const host = $("front");
  if (nowMode === "deck") {
    window.temple?.turntable(host, {
      id:t.videoId, title:t.title, artist:t.artists,
      progress:player.length ? player.time / player.length : 0,
      playing:player.playing && !player.waiting
    });
  } else if (nowMode === "coast") {
    window.temple?.home(host, {centered:true});
  } else if (nowMode === "temple") {
    // Match the projection of the fixed video aperture in theatre.webp.
    // Letterbox the whole building on wide screens to preserve that ratio.
    const h = Math.min(view.clientHeight, innerHeight * .74);
    host.style.width = Math.min(view.clientWidth, h * 7.23 / 4.51) + "px";
    host.style.height = host.clientWidth * 4.51 / 7.23 + "px";
    const aperture = window.temple?.front(host, t.title) ||
      {left:.209195, top:.356521, width:.58161, height:.524148};
    for (const [key, value] of Object.entries(aperture)) $("now-screen").style[key] = value * 100 + "%";
  } else {
    drawLyricLine(true);
  }
  placeScreen();
}
