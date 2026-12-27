"use strict";
/* Window layout, keyboard navigation, the command palette and lighting controls. */
const rootEl = document.documentElement;
const limitTo = (v, min, max) => Math.max(min, Math.min(max, v));
const dockSize = () => limitTo(Number(store.get("panelWidth", 0)) || Math.round(innerWidth * .24), 304, Math.min(520, Math.floor(innerWidth * .38)));
const visiblePanel = () => !document.body.classList.contains("focused") && (small() ? document.body.dataset.view === "dj" : rootEl.dataset.dock === "open");
let wasSmall = small();
let resizeJob = 0;
function syncShell() {
  const phone = small(), split = innerWidth < 1200 ? "compact" : "wide";
  const dock = state.page.name === "gallery" ? state.galleryDock === true : store.get("dock." + split, split === "wide");
  const autoRail = (dock && innerWidth - dockSize() < 865) || innerWidth < 970;
  const rail = !phone && store.get("rail." + (autoRail ? "compact" : "wide"), autoRail);
  rootEl.dataset.dock = !phone && !dock ? "closed" : "open";
  rootEl.dataset.rail = rail ? "narrow" : "wide";
  rootEl.style.setProperty("--dock-width", dockSize() + "px");
  $("resizer").setAttribute("aria-valuemax", Math.min(520, Math.floor(innerWidth * .38)));
  $("resizer").setAttribute("aria-valuenow", dockSize());
  const nav = $("toggle-nav");
  nav.setAttribute("aria-expanded", !rail);
  nav.setAttribute("aria-label", nav.title = (rail ? "Expand" : "Collapse") + " navigation");
  $("toggle-dock").setAttribute("aria-expanded", visiblePanel());
  $("q").placeholder = innerWidth < 620 ? "Search music" : "Search songs, artists, albums or paste a link";
  if (wasSmall !== phone) { wasSmall = phone; setView("stage"); }
  syncTabs();
}
function syncTabs() {
  const view = document.body.dataset.view, page = state.page.name;
  const mobileTab = view !== "stage" ? view : places[page] === "explore" ? "explore" : ["library","saved","stats","tools","sound","settings","playlist"].includes(page) ? "crate" : "home";
  $("tabs").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", (b.dataset.go || b.dataset.to) === mobileTab));
  $("b-queue").setAttribute("aria-pressed", visiblePanel() && panel.name === "queue");
  $("b-lyrics").setAttribute("aria-pressed", visiblePanel() && panel.name === "lyrics");
  $("toggle-dock").querySelector("span").textContent = visiblePanel() ? ({ dj: "DJ", queue: "Queue", lyrics: "Lyrics", related: "Related" })[panel.name] : "Open DJ";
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
  const auto = (visiblePanel() && innerWidth - dockSize() < 865) || innerWidth < 970;
  store.set("rail." + (auto ? "compact" : "wide"), rootEl.dataset.rail !== "narrow");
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
document.querySelectorAll("#places a").forEach(a => a.title = a.textContent.trim());
document.querySelector(".skip-link").onclick = e => { e.preventDefault(); setView("stage"); stage.focus(); };
document.addEventListener("click", e => {
  const a = e.target.closest?.('a[href^="#/"]');
  if (a && !e.defaultPrevented && small() && (a.hash === location.hash || (!location.hash && a.hash === "#/home"))) setView("stage");
});
addEventListener("resize", () => { cancelAnimationFrame(resizeJob); resizeJob = requestAnimationFrame(syncShell); });
{
  const grip = $("resizer");
  const set = n => { store.set("panelWidth", n === 0 ? 0 : limitTo(n, 304, +grip.getAttribute("aria-valuemax"))); syncShell(); };
  grip.ondblclick = () => set(0);
  grip.onpointerdown = e => {
    if (e.button || small()) return;
    grip.setPointerCapture(e.pointerId); rootEl.classList.add("sizing");
  };
  grip.onpointermove = e => {
    if (!grip.hasPointerCapture(e.pointerId)) return;
    cancelAnimationFrame(resizeJob);
    resizeJob = requestAnimationFrame(() => set(innerWidth - e.clientX));
  };
  grip.onlostpointercapture = () => rootEl.classList.remove("sizing");
  grip.onkeydown = e => {
    const step = { ArrowLeft: 20, ArrowRight: -20, Home: -2000, End: 2000 }[e.key];
    if (!step && e.key !== "Enter") return;
    e.preventDefault(); e.stopPropagation(); set(step ? dockSize() + step : 0);
  };
}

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
  b.title=(opened?"Close now playing":"Now playing")+" (N)";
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
  state.playlists.forEach(p => add(p.title,"disc",()=>go("playlist",p.id),"Playlist"));
  ask({title:"Quick actions",yes:"",no:"",body:`<label class="field">${icon("search")}<span class="sr">Find a command or playlist</span>
    <input type="text" id="command-q" placeholder="Find an action or playlist" autocomplete="off" autofocus role="combobox" aria-controls="command-list" aria-expanded="true"><kbd>Esc</kbd></label>
    <div class="command-list scroll" id="command-list" role="listbox" aria-label="Actions"></div>`,ready(form) {
    const field=$("command-q"), list=$("command-list");
    let index=0, items=[];
    form.classList.add("palette");
    function draw() {
      const words=fold(field.value).trim().split(/\s+/).filter(Boolean);
      items=all.filter(x=>words.every(w=>x.match.includes(w))).slice(0,60);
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
SHORTCUTS.unshift(["Ctrl + J","Quick actions"], ["Ctrl + K","Search music"]);
SHORTCUTS.push(["B","Bookmark this moment"], ["Shift + B","Save for later"], ["Y","Lyrics"], ["Ctrl + Shift + F","Focus mode"]);
