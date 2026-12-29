"use strict";
/* Window layout, keyboard navigation, the command palette and lighting controls. */
const rootEl = document.documentElement;
const limitTo = (v, min, max) => Math.max(min, Math.min(max, v));
const dockMax = () => Math.max(304, Math.min(520, Math.floor(innerWidth * .38), innerWidth - 232 - 340));
const dockSize = () => limitTo(Number(store.get("panelWidth", 0)) || Math.round(innerWidth * .24), 304, dockMax());
const autoRail = dock => (dock && innerWidth - dockSize() < 865) || innerWidth < 970;
const railKey = dock => "rail." + (autoRail(dock) ? "compact" : "wide");
const visiblePanel = () => !document.body.classList.contains("focused") && (small() ? document.body.dataset.view === "dj" : rootEl.dataset.dock === "open");
let wasSmall = small();
let resizeJob = 0;
function syncShell() {
  const phone = small(), split = innerWidth < 1200 ? "compact" : "wide";
  const dock = state.page.name === "gallery" ? state.galleryDock === true : store.get("dock." + split, split === "wide");
  // Leave the stage room, even when both panels have been enlarged on a wider screen.
  const max = Math.max(232, Math.min(420, Math.floor(innerWidth * .36), innerWidth - (dock ? dockSize() : 0) - 340));
  const preferred = Number(store.get("navWidth", 0)) || limitTo(Math.round(innerWidth * .18), 244, 288);
  const width = store.get(railKey(dock), autoRail(dock)) ? 136 : limitTo(preferred, 136, max);
  const rail = !phone && width < 232;
  rootEl.dataset.dock = !phone && !dock ? "closed" : "open";
  rootEl.dataset.rail = rail ? "narrow" : "wide";
  rootEl.style.setProperty("--rail-width", phone ? "0px" : width + "px");
  rootEl.style.setProperty("--dock-width", dockSize() + "px");
  $("nav-resizer").setAttribute("aria-valuemax", max);
  $("nav-resizer").setAttribute("aria-valuenow", width);
  $("resizer").setAttribute("aria-valuemax", dockMax());
  $("resizer").setAttribute("aria-valuenow", dockSize());
  const nav = $("toggle-nav");
  nav.setAttribute("aria-expanded", !rail);
  nav.setAttribute("aria-label", nav.title = (rail ? "Expand" : "Collapse") + " navigation");
  $("toggle-dock").setAttribute("aria-expanded", visiblePanel());
  if (wasSmall !== phone) { wasSmall = phone; setView("stage"); }
  syncTabs();
}
function syncTabs() {
  const view = document.body.dataset.view, page = state.page.name;
  const mobileTab = view !== "stage" ? view : places[page] === "explore" ? "explore" : ["library","saved","stats","tools","sound","settings","playlist"].includes(page) ? "crate" : "home";
  $("tabs").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", (b.dataset.go || b.dataset.to) === mobileTab));
  $("b-queue").setAttribute("aria-pressed", visiblePanel() && panel.name === "queue");
  $("b-lyrics").setAttribute("aria-pressed", visiblePanel() && panel.name === "lyrics");
  const label = { dj: "DJ", queue: "Queue", lyrics: "Lyrics", related: "Related" }[panel.name];
  $("toggle-dock").querySelector("span").textContent = visiblePanel() ? label : "Open " + label;
  $("toggle-dock").setAttribute("aria-expanded", visiblePanel());
  $("toggle-dock").setAttribute("aria-label", visiblePanel() ? "Close side panel" : "Open side panel");
}
function setDock(open) {
  if (small()) return setView(open ? "dj" : "stage");
  if (state.page.name === "gallery") state.galleryDock = open;
  else store.set("dock." + (innerWidth < 1200 ? "compact" : "wide"), open);
  syncShell();
  if (open) requestAnimationFrame(raiseScenes);
  if (!open && dj.contains(document.activeElement)) $("toggle-dock").focus();
}
function togglePanel(name) {
  if (visiblePanel() && panel.name === name) setDock(false);
  else showPanel(name);
}
$("toggle-nav").onclick = () => {
  const expand = rootEl.dataset.rail === "narrow";
  if (expand && store.get("navWidth", 0) < 232) store.set("navWidth", 0);
  store.set(railKey(visiblePanel()), !expand);
  syncShell();
};
$("toggle-dock").onclick = () => setDock(!visiblePanel());
$("b-queue").onclick = () => togglePanel("queue");
$("b-lyrics").onclick = () => togglePanel("lyrics");
$("find-playlist").onclick = () => {
  const f = $("crate-filter");
  f.hidden = !f.hidden;
  $("find-playlist").setAttribute("aria-expanded", !f.hidden);
  if (f.hidden) { $("crate-search").value = ""; drawCrate(); }
  else $("crate-search").focus();
};
$("crate-search").addEventListener("keydown", e => { if (e.key === "Escape") { e.stopPropagation(); $("find-playlist").click(); $("find-playlist").focus(); } });
document.querySelectorAll("#places a").forEach(a => a.title = a.querySelector("span").textContent);
document.querySelector(".skip-link").onclick = e => { e.preventDefault(); setView("stage"); stage.focus(); };
document.addEventListener("click", e => {
  const a = e.target.closest?.('a[href^="#/"]');
  if (a && !e.defaultPrevented && small() && (a.hash === location.hash || (!location.hash && a.hash === "#/home"))) setView("stage");
});
addEventListener("resize", () => { cancelAnimationFrame(resizeJob); resizeJob = requestAnimationFrame(syncShell); });
// The space left by the title bar and sidebars varies independently of the window.
new ResizeObserver(([entry]) => {
  const width = entry.contentRect.width;
  entry.target.placeholder = width < 115 ? "Search" : width < 240 ? "Search music"
    : width < 330 ? "Search songs, artists or albums" : "Search songs, artists, albums or paste a link";
}).observe($("q"));
function bindResizer(grip, key, direction) {
  const value = () => +grip.getAttribute("aria-valuenow");
  const set = n => {
    const width = limitTo(Math.round(n), +grip.getAttribute("aria-valuemin"), +grip.getAttribute("aria-valuemax"));
    if (key === "navWidth") store.set(railKey(visiblePanel()), n === null && autoRail(visiblePanel()));
    store.set(key, n === null ? 0 : width);
    syncShell();
  };
  let start, width;
  grip.ondblclick = () => set(null);
  grip.onpointerdown = e => {
    if (e.button || !e.isPrimary || small()) return;
    start = e.clientX; width = value();
    grip.setPointerCapture(e.pointerId); rootEl.classList.add("sizing");
  };
  grip.onpointermove = e => {
    if (!grip.hasPointerCapture(e.pointerId)) return;
    cancelAnimationFrame(resizeJob);
    resizeJob = requestAnimationFrame(() => set(width + direction * (e.clientX - start)));
  };
  grip.onlostpointercapture = () => rootEl.classList.remove("sizing");
  grip.onkeydown = e => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const step = direction * (e.shiftKey ? 40 : 16);
    const target = { ArrowLeft: value() - step, ArrowRight: value() + step,
      Home: +grip.getAttribute("aria-valuemin"), End: +grip.getAttribute("aria-valuemax"), Enter: null }[e.key];
    if (target === undefined) return;
    e.preventDefault(); e.stopPropagation(); set(target);
  };
}
bindResizer($("nav-resizer"), "navWidth", 1);
bindResizer($("resizer"), "panelWidth", -1);

const LIGHTS = [
  ["clock","Local time",null,"time"], ["dawn","Sunrise",6.5,"dusk"], ["noon","Midday",12,"sun"],
  ["gold","Golden hour",17.5,"dusk"], ["night","Moonlight",22,"moon"]
];
function lightChoice() {
  const chosen = store.get("sky", "theme");
  const key = chosen === "theme" ? (rootEl.dataset.look === "night" ? "night" : "gold") : chosen;
  return LIGHTS.find(l => l[0] === key) || LIGHTS[3];
}
function syncLight() {
  const [key, title, hour, glyph] = lightChoice();
  if (window.templeHour !== hour || rootEl.dataset.light !== key) {
    rootEl.dataset.light = key;
    window.templeHour = hour;
    window.temple?.set({hour});
  }
  $("ambience").innerHTML = icon(rootEl.dataset.look === "night" ? "moon" : "sun");
  if ($("sunlight")) {
    $("sunlight").innerHTML = `${icon(glyph)}<span>${title}</span>${icon("expand")}`;
    $("sunlight").setAttribute("aria-label", "Scene lighting, " + title);
  }
}
function lightingMenu(at) {
  const current = store.get("sky", "theme");
  const choices = [["theme","Match appearance",null,"oracle"], ...LIGHTS];
  openMenu(at, [{head:"Scene lighting"}, ...choices.map(([id, text, , glyph]) => ({
    icon: glyph, text, on: current === id, run() { store.set("sky",id); syncLight(); }
  })), "-", ...sceneryOptions()]);
}
const QUALITY_OPTIONS = [["auto","Auto"],["high","High"],["balanced","Balanced"],["low","Power saver"]];
const SURFACES = [["marble","Marble"],["studio","Studio"]];
function syncSurface() {
  const s=state.settings;
  const surface=s.surface==="studio"?"studio":"marble";
  const bar=["studio","marble"].includes(s.player_style)?s.player_style:surface;
  rootEl.dataset.surface=surface;rootEl.dataset.player=bar;
  store.set("surface",surface);store.set("playerStyle",bar);
  document.querySelectorAll("[data-surface-choice]").forEach(b=>b.setAttribute("aria-pressed",b.dataset.surfaceChoice===surface));
  document.querySelectorAll("#set-look [data-choice]").forEach(x=>{if(s[x.dataset.choice]!=null)x.value=s[x.dataset.choice];});
  updateNowButton();
}
function updateNowButton() {
  const opened=state.page.name==="now",classic=rootEl.dataset.player==="marble";
  const b=$("b-now");
  b.innerHTML=icon(classic || opened ? "expand":"full");
  b.style.transform=opened?"rotate(180deg)":"";
  b.setAttribute("aria-label",opened?"Close now playing":"Now playing");
  b.title=opened ? "Close now playing (N)" : "Now playing (N) · Deck, Temple, Coast, Lyrics and Focus";
}
function playerStyleMenu(at) {
  const names=[["match","Match interface"],["marble","Marble · Greek key"],["studio","Studio · Timeline"]];
  openMenu(at,[{head:"Player bar"},...names.map(([id,text])=>({text,on:(state.settings.player_style||"match")===id,run:()=>change("player_style",id)}))]);
}
const sceneryOptions = () => [
  { head: "3D scenery" },
  ...[["moving","Animated"],["still","Still"],["off","Off"]].map(([id, text]) => ({text, on: state.settings.scenery === id, run: () => change("scenery",id)})),
];
$("ambience").onclick = e => openMenu(e.currentTarget, [
  {head:"Interface"},
  ...SURFACES.map(([key,text])=>({text,icon:key==="marble"?"temple":"panel",on:rootEl.dataset.surface===key,run:()=>change("surface",key)})),
  {text:"Player bar",icon:"disc",run:()=>playerStyleMenu($("ambience"))},
  "-",
  {head:"Appearance"},
  ...[["day","Light","sun"],["night","Dark","moon"],["auto","Follow the clock","time"]].map(([id, text, glyph]) => ({text, icon:glyph, on:state.settings.theme === id, run: () => change("theme",id)})),
  "-", ...sceneryOptions(), "-",
  {text:"Sculpture gallery",icon:"oracle",run:() => go("gallery")},
  {text:"Graphics quality",icon:"sound",run:() => openMenu($("ambience"),[{head:"Graphics quality"},...QUALITY_OPTIONS.map(([id,text])=>({text,on:(state.settings.quality||"auto")===id,run:()=>change("quality",id)}))])},
  {text:"Settings",icon:"gear",run:() => go("settings","look")},
]);
function draftDJ(text = "") {
  showPanel("dj");
  if(!state.status?.openai) {
    (log.querySelector(".ideas button")||$("key-notice").querySelector("a"))?.focus();
    return;
  }
  if (text) { input.value = text; grow(); }
  input.focus();
}

/* "volume 30", "1.5x", "sleep 20" and "2:10" are orders of their own in the quick actions. */
function typedOrder(text) {
  const s = fold(text).trim(), within = (n, a, b) => Number.isFinite(n) && n >= a && n <= b;
  const volume = +(s.match(/^vol(?:ume)?\s+(\d{1,3})\s*%?$/)?.[1] ?? NaN);
  if (within(volume, 0, 100)) return { name: `Set the volume to ${volume}%`, glyph: "vol", fn: () => setVolume(volume) };
  const rate = s.match(/^(?:speed\s+)?(\d*\.?\d+)\s*[x×]$/) || s.match(/^speed\s+(\d*\.?\d+)$/), speed = +(rate?.[1] ?? NaN);
  if (within(speed, .25, 2)) return { name: `Play at ${speed}× speed`, glyph: "time", fn: () => setSpeed(speed) };
  const minutes = +(s.match(/^sleep\s+(?:in\s+)?(\d{1,4})\s*(?:m|min|minutes?)?$/)?.[1] ?? NaN);
  if (within(minutes, 1, 1440)) return { name: `Stop the music in ${plural(minutes, "minute")}`, glyph: "moon", fn: () => { setSleep(minutes); toast(`The music stops in ${plural(minutes, "minute")}.`); } };
  const spot = s.match(/^(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)$/), at = spot ? (+spot[1] || 0) * 3600 + +spot[2] * 60 + +spot[3] : NaN;
  if (now() && player.length && within(at, 0, player.length - 1)) return { name: `Jump to ${clock(at)} in this song`, glyph: "next", fn: () => seek(at) };
  return null;
}

/* Every action can be reached by keyboard. Typing also finds a specific playlist. */
function quickActions() {
  if (dialog.open) return;
  hideSugg(); closeMenu();
  const all = [];
  const add = (name, glyph, fn, key="", hint="") => all.push({name,glyph,fn,key,match:fold(name+" "+hint)});
  add("Search music", "search", () => { $("q").focus(); $("q").select(); }, "Ctrl K");
  add("Open daily mix", "radio", () => go("mix"), "", "recommendations discover");
  add("Blend songs", "spark", () => blendDialog([now()]), "", "mix similar radio recommendations");
  add("Ask the DJ", "oracle", () => draftDJ(), "D");
  add("Show queue", "queue", () => showPanel("queue"), "Q");
  add("View lyrics", "lyrics", () => showPanel("lyrics"));
  if (now()) {
    add("Now playing", "full", () => go("now"), "N");
    for (const [mode, name, glyph] of nowModes) add("Now playing · " + name, glyph, () => openNowMode(mode));
    add(document.body.classList.contains("focused") ? "Exit focus mode" : "Focus mode", "full", () => focusMode(), "Ctrl Shift F");
    add("Bookmark this moment", "mark", () => bookmarkMoment(), "B");
    add("Start radio from this song", "radio", () => playRadio({video_id:now().videoId},now().title));
    add("Mix from this song", "compass", () => go("mix",now().videoId));
    add("Save queue on this device", "down", () => saveSession());
    add("Sleep timer", "moon", () => sleepMenu($("commands")));
  }
  [["Home","home","home"],["Discover music","compass","explore"],["New releases","disc","new"],["Charts","stats","charts"],["Moods and genres","list","moods"],
    ["Library","crate","library","playlists"],["Liked songs","like","library","liked"],["Recently played","time","library","history"],
    ["Listen later","mark","saved"],["Listening stats","stats","stats"],["Acoustics","sound","sound"],["Settings","gear","settings"],
    ["Tools","tools","tools"],["Quick setup","user","setup"]].forEach(([name,glyph,page,id]) => add(name,glyph,()=>go(page,id)));
  add("New playlist","new",()=>newPlaylist());
  add("Switch to "+(rootEl.dataset.surface==="marble"?"Studio":"Marble"), "temple", ()=>change("surface",rootEl.dataset.surface==="marble"?"studio":"marble"),"","style texture surface interface");
  add("Choose player bar","disc",()=>playerStyleMenu($("ambience")),"","marble studio timeline");
  add("Sculpture gallery","oracle",()=>go("gallery"),"","3D museum marble headphones DJ customize");
  add("Switch to " + (lookNow === "day" ? "dark" : "light") + " mode", "moon", () => change("theme",lookNow === "day" ? "night" : "day"), "", "appearance theme");
  add("Keyboard shortcuts","command",showKeys,"?");
  add("Check for updates","refresh",()=>{ go("settings","app"); checkForUpdates(); },"","new version release");
  state.playlists.forEach(p => add(p.title,"disc",()=>go("playlist",p.id),"Playlist"));
  ask({title:"Quick actions",yes:"",no:"",body:`<label class="field">${icon("search")}<span class="sr">Find a command or playlist</span>
    <input type="text" id="command-q" placeholder="Find an action or playlist, or try volume 40" autocomplete="off" autofocus role="combobox" aria-controls="command-list" aria-expanded="true"><kbd>Esc</kbd></label>
    <div class="command-list scroll" id="command-list" role="listbox" aria-label="Actions"></div>`,ready(form) {
    const field=$("command-q"), list=$("command-list");
    let index=0, items=[];
    form.classList.add("palette");
    function draw() {
      const wanted=fold(field.value).trim(), words=wanted.split(/\s+/).filter(Boolean), order=typedOrder(field.value);
      // Names that begin with what was typed come first, then names with a word that does.
      const rank=x=>!wanted || x.match.startsWith(wanted) ? 0 : (" "+x.match).includes(" "+words[0]) ? 1 : 2;
      items=all.filter(x=>words.every(w=>x.match.includes(w))).sort((a,b)=>rank(a)-rank(b)).slice(0,60);
      if (order) items.unshift(order);
      if (field.value.trim()) items.push({name:`Search music for “${field.value.trim()}”`,glyph:"search",fn:()=>searchFor(field.value)});
      index=0;
      list.innerHTML=items.map((x,i)=>`<button role="option" aria-selected="${i===0}" data-cmd="${i}" type="button" id="cmd-${i}" tabindex="-1">${icon(x.glyph)}<span>${esc(x.name)}</span>${x.key?`<kbd>${x.key}</kbd>`:""}</button>`).join("");
      list.scrollTop=0; field.setAttribute("aria-activedescendant","cmd-0");
    }
    const run=i=>{const item=items[i]; if (item) { finish(null); item.fn(); }};
    field.oninput=draw;
    field.onkeydown=e=>{
      if (e.isComposing) return;
      if (e.key==="Enter") { e.preventDefault(); run(index); return; }
      if (!["ArrowDown","ArrowUp","Home","End"].includes(e.key)) return;
      e.preventDefault();
      $("cmd-"+index).setAttribute("aria-selected",false);
      index=e.key==="Home"?0:e.key==="End"?items.length-1:(index+(e.key==="ArrowDown"?1:-1)+items.length)%items.length;
      const current=$("cmd-"+index);
      current.setAttribute("aria-selected",true); current.scrollIntoView({block:"nearest"});
      field.setAttribute("aria-activedescendant",current.id);
    };
    list.onclick=e=>{const b=e.target.closest("[data-cmd]"); if (b) run(+b.dataset.cmd);};
    draw(); field.focus();
  }});
}
$("commands").onclick = quickActions;
