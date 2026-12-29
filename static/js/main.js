"use strict";
/* Keyboard, small-screen tabs, and starting up. */

function setView(view) {
  document.body.dataset.view = view;
  syncTabs();
  requestAnimationFrame(refit);
}
const refit = () => { fitTitle(); lists.forEach(l => l.draw(true)); drawGroove(); if (state.page.name === "now") raiseFront(); else placeScreen(); };
$("tabs").onclick = e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.to === "dj") { showPanel("dj"); return; }
  if (b.dataset.go) {
    if (state.page.name === b.dataset.go && document.body.dataset.view === "stage") stage.scrollTo({top:0,behavior:calm.matches ? "auto" : "smooth"});
    else go(b.dataset.go);
  }
  setView(b.dataset.to);
};
$("go-back").onclick = () => history.back(); $("go-fwd").onclick = () => history.forward();
$("crate-search").oninput = drawCrate;
$("new-playlist").onclick = () => newPlaylist();
$("refresh").onclick = async () => { if (!signedIn()) return go("settings"); await loadPlaylists(true); if (state.page.name === "playlist") loadPlaylist(state.page.id, false, true); };

/* ---------- keyboard ---------- */
document.addEventListener("keydown", e => {
  const el = document.activeElement, typing = /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName) && el.type !== "range" && el.type !== "checkbox";
  if (e.defaultPrevented || e.isComposing || dialog.open) return;
  if (e.ctrlKey || e.metaKey) {
    if (e.key.toLowerCase() === "j") { e.preventDefault(); return quickActions(); }
    if (e.key.toLowerCase() === "k") { e.preventDefault(); $("q").focus(); return $("q").select(); }
    if (e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); return focusMode(); }
  }
  if (e.key === "Escape" && document.body.classList.contains("focused") && !typing) { focusMode(false); return; }
  if (e.key === "Escape") { if (el === $("find")) { el.value = ""; applyFilter(); el.blur(); } else if (!dialog.open) state.list?.clear(); return; }
  if (typing || dialog.open || !menu.hidden) return;
  if ((e.ctrlKey || e.metaKey) && e.key === "a" && state.list) { e.preventDefault(); return state.list.all(); }
  if ((e.ctrlKey || e.metaKey) && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); return nudgeVolume(e.key === "ArrowUp" ? 5 : -5); }
  if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); return e.key === "ArrowLeft" ? history.back() : history.forward(); }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const onButton = el?.matches?.("button, a, summary, input, [role='button'], [role='slider']");
  const keys = {
    " ": () => !onButton && toggle(), "/": () => { $("q").focus(); $("q").select(); }, f: () => $("find")?.focus(), d: () => draftDJ(),
    m: () => mute(), l: () => now() && rate(now(), "LIKE"), s: () => setShuffle(!player.shuffle), r: () => $("b-repeat").click(), n: () => $("b-now").click(), q: () => togglePanel("queue"), y: () => togglePanel("lyrics"), "?": showKeys,
    b: () => now() && (e.shiftKey ? toggleLater(now()) : bookmarkMoment()),
    "+": () => nudgeVolume(5), "=": () => nudgeVolume(5), "-": () => nudgeVolume(-5),
    Delete: () => canRemove(state.list) && state.list.on.size && removeSongs(state.list.chosen(), state.list),
    ArrowRight: () => e.shiftKey ? next() : el?.type !== "range" && seek(player.time + 10), ArrowLeft: () => e.shiftKey ? previous() : el?.type !== "range" && seek(player.time - 10),
  };
  // With nothing else in focus, the arrows go into the list of songs on the page.
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && (el === document.body || el === stage)) { if (state.list?.enter()) e.preventDefault(); return; }
  if (/^\d$/.test(e.key) && el?.type !== "range") { if (now() && player.length) { e.preventDefault(); seek(player.length * e.key / 10); } return; }
  const run = keys[e.key] || keys[e.key.toLowerCase()];
  if (!run || (e.key === " " && onButton) || (e.key.startsWith("Arrow") && el?.type === "range")) return;
  e.preventDefault(); run();
});
new ResizeObserver(refit).observe(stage);
document.fonts?.ready.then(() => { fitTitle(); showChosen(); });   // the real letters are wider than the ones shown before them
addEventListener("hashchange", route);

/* ---------- start ---------- */
const openDoors = () => { const d = $("doors"); if (d && !d.classList.contains("open")) { d.classList.add("open"); setTimeout(() => d.remove(), calm.matches ? 50 : 1500); } };
async function start() {
  try { await readStatus(); }
  catch (e) { openDoors(); stage.innerHTML = `<div class="page"><div class="empty"><b>Moresic is not answering</b>${esc(e.message)}<br><button class="btn quiet" onclick="start()">Try again</button></div></div>`; return; }
  // Browsing works immediately. Account and DJ setup are available from the library and Settings.
  syncShell(); syncLight();
  route(); setTimeout(openDoors, 150);
  if (hasLibrary()) {
    await loadPlaylists(); drawHello();
    if (state.page.name === "library") reload();
    if (signedIn() && Date.now() / 1000 - state.fetchedAt > 600) loadPlaylists(true, true);   // changes made on the phone or elsewhere
  }
  loadReels().catch(() => {});   // so the first song starts at once
}
syncShell(); syncLight(); restore(); busy(false); setView("stage"); showPanel("dj", false); drawHello(); start();
