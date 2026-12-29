"use strict";
/* The library column and every page on the stage. The address (#/album/...) decides what is shown. */

/* ---------- library column ---------- */
/* One order for the sidebar and the Library page. Pinned playlists always come first. */
const PLAYLIST_ORDERS = [["", "YouTube Music order"], ["title", "A to Z"], ["most", "Most songs"], ["fewest", "Fewest songs"]];
function playlistsLike(text = "") {
  const q = fold(text.trim()), pins = new Map(collectionState.items.pin.map((p, i) => [p.id, i])), names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const by = { title: (a, b) => names.compare(a.title, b.title), most: (a, b) => (b.count ?? -1) - (a.count ?? -1), fewest: (a, b) => (a.count ?? Infinity) - (b.count ?? Infinity) }[store.get("playlistOrder", "")];
  const list = state.playlists.filter(p => !q || fold(p.title).includes(q));
  if (by) list.sort(by);
  const place = p => pins.get(p.id) ?? pins.size;
  return pins.size ? list.sort((a, b) => place(a) - place(b)) : list;
}
function drawCrate() {
  const q = $("crate-search").value.trim(), list = playlistsLike(q), open = state.page.name === "playlist" ? state.page.id : null;
  const pins = new Set(collectionState.items.pin.map(p => p.id));
  $("spines").innerHTML = list.map(p => `
    <a class="spine${state.fresh.has(p.id) ? " fresh" : ""}" style="--c:${colour(p.id)};text-decoration:none" href="${link("playlist", p.id)}" data-id="${esc(p.id)}" title="${esc(p.title)}" aria-label="${esc(p.title)}, ${songs(p.count)}" ${p.id === open ? 'aria-current="true"' : ""}>
      <span class="pic">${cover(p, 96)}${pins.has(p.id)?'<span class="spine-pin">'+icon("pin")+'</span>':""}</span><span class="name">${esc(p.title)}</span><span class="num">${p.count == null ? "" : fmt(p.count)}</span>
    </a>`).join("") || `<p class="crate-note">${q ? "No playlist has that name." : state.loadingLibrary ? "Fetching your playlists." : signedIn() ? "No playlists yet. Make one with the plus, or ask the DJ." : 'Your playlists appear here once you <a href="#/settings">sign in</a>.'}</p>`;
  state.fresh.clear();
}
$("spines").oncontextmenu = e => { const s = e.target.closest(".spine"); if (s) { e.preventDefault(); const p = byId(s.dataset.id); cardMenu({ x: e.clientX, y: e.clientY }, { ...p, kind: "playlist" }); } };

async function loadPlaylists(refresh = false, quiet = false) {
  if (!hasLibrary()) { state.playlists = []; drawCrate(); return; }
  const btn = $("refresh"), before = new Set(state.playlists.map(p => p.id));
  state.loadingLibrary = true; btn.classList.add("spinning"); btn.disabled = true; drawCrate();
  try {
    const data = await act("list_playlists", refresh ? { refresh: true } : {});
    state.playlists = data.playlists; state.fetchedAt = data.fetched_at;
    if (before.size) data.playlists.forEach(p => before.has(p.id) || state.fresh.add(p.id));
    if (refresh && !quiet) toast(`Library is up to date, ${plural(data.playlists.length, "playlist")}.`);
  } catch (e) { if (!quiet && signedIn()) problem(e); }
  finally { state.loadingLibrary = false; btn.classList.remove("spinning"); btn.disabled = false; drawCrate(); }
}

/* After a change: bring the column and the open page up to date. */
let syncing = null, syncHard = false;
function syncLibrary(refresh = false) {
  syncHard ||= refresh === true;
  return syncing ||= (async () => {
    ahead.clear(); await wait(120); syncing = null;   // later changes start a new sync
    const hard = syncHard; syncHard = false;
    await loadPlaylists(hard, true);
    if (state.page.name === "playlist") await loadPlaylist(state.page.id, false, true);
    if (state.page.name === "library" && state.page.id === "playlists") drawPage();
  })();
}

/* ---------- addresses ---------- */
const PAGES = { home: showHome, explore: showExplore, charts: showCharts, moods: showMoods, mood: showMood, search: (text, kind) => showSearch(text, kind), find: showFind, library: showLibrary, playlist: showPlaylist, album: showAlbum, artist: showArtist, releases: showReleases, podcast: showPodcast, stats: showStats, now: showNow,
  mix: id => showMix(id), station: (id, style) => showStation(id, style), saved: id => showSaved(id),
  gallery: id => showGallery(id), new: showReleasesPage, discover: (id,scope) => showForYou(id,scope),
  tools: () => showTools(), settings: id => showSettings(id), setup: () => showSetup(), sound: () => showSound() };   // these live in files that load later
const places = { explore: "explore", discover:"explore", new:"explore", charts: "explore", moods: "explore", mood: "explore", station: "explore", library: "library", playlist: "library", stats: "stats", tools: "tools", home: "home", sound: "sound", mix: "mix", saved: "saved" };
const scrolls = new Map();
let pageNo = 0;

function route() {
  const [name, ...rest] = (location.hash.replace(/^#\/?/, "") || "home").split("/");
  const parts = rest.map(p => { try { return decodeURIComponent(p); } catch { return p; } });
  if (state.page.hash != null) scrolls.set(state.page.hash, stage.scrollTop);
  state.page = { name: Object.hasOwn(PAGES, name) ? name : "home", id: parts[0] || "", extra: parts[1] || "", hash: location.hash };
  document.body.dataset.page = state.page.name;
  if (state.page.name !== "gallery") state.galleryDock = false;
  if (state.page.name !== "library") playlistFind = "";
  if (state.page.name !== "now") document.body.classList.remove("focused");
  syncShell();
  document.querySelectorAll("#places a").forEach(a => places[state.page.name] === a.dataset.page ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  if (small() && document.body.dataset.view !== "stage") setView("stage");
  closeMenu(); drawCrate(); drawPage(true);
}
function drawPage(moved = false) {
  if (galleryView) { galleryView.dispose(); galleryView = null; }
  lists.length = 0; drawPicked(null); hideSugg(); stage.classList.remove("still");
  state.list = null;
  const id = state.page.id, tinted = ["playlist", "album", "artist", "podcast"].includes(state.page.name);
  if (tinted) document.body.style.setProperty("--flood", colour(id)); else document.body.style.removeProperty("--flood");
  pageNo++;
  if (moved) stage.scrollTop = 0;   // first, because a page may scroll to one of its parts
  PAGES[state.page.name](id, state.page.extra);
  showChosen(); updateNowButton();
  placeScreen(); drawHello();
}
const reload = () => drawPage();
/* Rows of tabs scroll sideways on a narrow screen. Bring the chosen one into sight without moving the page. */
function showChosen() {
  stage.querySelectorAll(".chips, .match-tabs").forEach(row => {
    const on = row.querySelector('[aria-current="true"], [aria-current="page"]');
    if (!on || row.scrollWidth <= row.clientWidth) return;
    const a = on.getBoundingClientRect(), b = row.getBoundingClientRect();
    row.scrollLeft += a.left + a.width / 2 - b.left - b.width / 2;
  });
}

function paintPage(draw, data, refresh = false) {
  if (!refresh) {
    draw(data); showChosen();
    const hash = state.page.hash;
    if (scrolls.has(hash) && stage.scrollTop === 0) { stage.scrollTop = scrolls.get(hash); lists.forEach(l => l.draw(true)); }
    return;
  }
  const y = stage.scrollTop, rails = [...stage.querySelectorAll(".rail")].map(r => r.scrollLeft);
  lists.length = 0; stage.classList.add("still"); draw(data); showChosen();   // quietly: no entrance, same place
  stage.scrollTop = y; stage.querySelectorAll(".rail").forEach((r, i) => { r.scrollLeft = rails[i] || 0; }); lists.forEach(l => l.draw(true));
}

/* Fetch, then draw, unless the user has moved on. Remembers where each page was scrolled to. An answer from an older copy is
   drawn at once and replaced when the new one differs. `into` fills only a part of the stage. `head` is the finished top of
   the page, shown from the start so its tabs stay where they are while the rest arrives. */
async function fill(load, draw, { wait: text = "", head = "", into = null } = {}) {
  const mineNo = pageNo, ghosts = `<div class="ghosts">${Array.from({ length: 7 }, (_, i) => `<div class="ghost" style="--i:${i};margin:18px 0"></div>`).join("")}</div>`;
  if (into) into.innerHTML = ghosts; else stage.innerHTML = `<div class="page">${head || (text ? `<h1>${esc(text)}</h1>` : "")}${ghosts}</div>`;
  try {
    const data = await load();
    if (mineNo !== pageNo) return;
    const before = aged.has(data) && JSON.stringify(data);
    paintPage(draw, data);
    if (!before) return;
    wantFresh = true; let again; try { again = load(); } finally { wantFresh = false; }
    const newer = await again.catch(() => null);
    if (!newer || mineNo !== pageNo || state.list?.on.size || JSON.stringify(newer) === before) return;
    paintPage(draw, newer, true);
  } catch (e) {
    if (mineNo !== pageNo) return;
    const login = /sign in|sign-in|expired/i.test(e.message);
    (into || stage).innerHTML = `<div class="page">${into ? "" : head}<div class="empty"><b>${login ? "This needs your account" : "This page did not open"}</b>${esc(e.message)}<br>${login ? '<a class="btn flood" href="#/settings">Sign in</a>' : '<button class="btn quiet" id="again">Try again</button>'}</div></div>`;
    if ($("again")) $("again").onclick = reload;
  }
}
const chips = (items, current, to) => `<nav class="chips">${items.map(([id, text]) => `<a class="chip" href="${to(id)}" aria-current="${id === current}">${esc(text)}</a>`).join("")}</nav>`;

/* ---------- home and explore ---------- */
function showHome() { showDiscovery(); }
const exploreNav = on => chips([["explore", "For you"], ["new", "New releases"], ["charts", "Charts"], ["moods", "Moods"]], on, id => link(id));
const exploreHead = (title, on) => `<div class="discover-top"><h1>${title}</h1>${exploreNav(on)}</div>`;
function showExplore(id,scope) {showForYou(id,scope);}
function showReleasesPage() {
  const head = exploreHead("New releases", "new");
  fill(() => act("get_explore"), d => { stage.innerHTML = `<div class="page">${head}${shelvesHtml(d.shelves)}</div>`; }, { head });
}
function showMoods() {
  const head = exploreHead("Moods", "moods");
  fill(() => act("get_moods"), d => { stage.innerHTML = `<div class="page">${head}${d.shelves.map(s => `<section class="shelf"><div class="shelf-top"><h2>${esc(s.title)}</h2></div>${grid(s.items)}</section>`).join("")}</div>`; }, { head });
}
function showMood(id) {
  fill(() => act("get_mood", { mood: id }), d => { stage.innerHTML = `<div class="page"><h1>${esc(d.title)}</h1>${shelvesHtml(d.shelves)}</div>`; });
}
const regions = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["en"], { type: "region" }) : null;
const countryName = c => { if (c === "ZZ") return "The whole world"; try { return regions?.of(c) || c; } catch { return c; } };
function showCharts(id) {
  const country = id || store.get("country", "ZZ"), head = exploreHead("Charts", "charts");
  fill(() => act("get_charts", { country }), d => {
    const options = [...new Set(["ZZ", ...d.countries])].sort((a, b) => a === "ZZ" ? -1 : b === "ZZ" ? 1 : countryName(a).localeCompare(countryName(b)));
    stage.innerHTML = `<div class="page">${head}<div class="row" style="margin-top:20px"><label class="sr" for="country">Country</label><select id="country">${options.map(c => `<option value="${esc(c)}"${c === d.country ? " selected" : ""}>${esc(countryName(c))}</option>`).join("")}</select></div>${shelvesHtml(d.shelves)}</div>`;
    $("country").onchange = e => { store.set("country", e.target.value); go("charts", e.target.value); };
  }, { head });
}

function showFind(query) {
  fill(() => act("find_in_my_playlists", { query }, "Looking through your playlists"), d => {
    stage.innerHTML = `<div class="page"><h1>In your playlists</h1><p class="sub">${d.playlists.length ? `${esc(query)} is in ${plural(d.playlists.length, "playlist")}.` : `None of your playlists have ${esc(query)}.`}</p>${d.playlists.map((p, i) => `<section class="shelf"><div class="shelf-top"><h2>${esc(p.title)}</h2><a class="btn quiet" href="${link("playlist", p.playlist_id)}">Open</a></div><div id="found-${i}"></div></section>`).join("")}</div>`;
    d.playlists.forEach((p, i) => new TrackList($("found-" + i), p.tracks, { source: p.title, playlist: p.playlist_id, editable: byId(p.playlist_id)?.owned !== false, partial: true }));
  }, { wait: "In your playlists" });
}

/* ---------- library ---------- */
const SHELVES = [["playlists", "Playlists"], ["liked", "Liked"], ["songs", "Songs"], ["albums", "Albums"], ["artists", "Artists"], ["subscriptions", "Following"], ["podcasts", "Podcasts"], ["uploads", "Uploads"], ["history", "History"]];
/* Podcasts and uploads have shelves of their own, one step down. */
const INNER_SHELVES = { podcasts: [["podcasts", "Shows"], ["episodes", "Saved episodes"], ["new_episodes", "New episodes"], ["channels", "Channels"]], uploads: [["uploads", "Songs"], ["upload_albums", "Albums"], ["upload_artists", "Artists"]] };
const LISTS = { liked: "LM", episodes: "SE", new_episodes: "RDPN" };
function libraryHead(section) {
  const to = id => link("library", id), [group, inner] = Object.entries(INNER_SHELVES).find(([, parts]) => parts.some(p => p[0] === section)) || [section];
  return `<h1>Library</h1>${chips(SHELVES, group, to)}${inner ? `<nav class="match-tabs inner-shelves" aria-label="${group === "podcasts" ? "Podcasts" : "Uploads"}">${inner.map(([id, text]) => `<a href="${to(id)}" aria-current="${id === section}">${text}</a>`).join("")}</nav>` : ""}`;
}
let playlistFind = "";
function showPlaylistShelf(head) {
  const all = state.playlists, known = all.reduce((n, p) => n + (p.count || 0), 0), order = store.get("playlistOrder", ""), many = all.length > 5;
  stage.innerHTML = `<div class="page library-page">${head}
    <div class="row shelf-tools"><button class="btn flood" id="make">${icon("new")} New playlist</button><button class="btn quiet" id="join">${icon("link")} Join with a link</button>
      ${many ? `<label class="field">${icon("search")}<span class="sr">Filter playlists</span><input id="shelf-find" type="search" placeholder="Filter playlists" value="${esc(playlistFind)}" autocomplete="off" spellcheck="false"></label>
      <label class="sr" for="shelf-order">Playlist order</label><select id="shelf-order">${PLAYLIST_ORDERS.map(([v, t]) => `<option value="${v}"${v === order ? " selected" : ""}>${t}</option>`).join("")}</select>` : ""}</div>
    ${all.length ? `<p class="shelf-count" id="shelf-count" role="status"></p><div id="shelf-wall"></div>` : `<div class="empty"><b>${state.loadingLibrary ? "Fetching your playlists" : signedIn() ? "No playlists yet" : "Sign in to see your playlists"}</b>${state.loadingLibrary ? "" : signedIn() ? "Make one, or ask the DJ to make one for you." : '<a class="btn quiet" href="#/settings">Sign in</a>'}</div>`}</div>`;
  $("make").onclick = () => newPlaylist(); $("join").onclick = joinPlaylist;
  if (!all.length) return;
  const draw = () => {
    const some = playlistsLike(many ? playlistFind : "");
    $("shelf-count").textContent = some.length === all.length ? `${plural(all.length, "playlist")}${all.every(p => p.count != null) ? ` · ${plural(known)}` : ""}` : `${fmt(some.length)} of ${plural(all.length, "playlist")}`;
    $("shelf-wall").innerHTML = some.length ? grid(some.map(p => ({ ...p, kind: "playlist", subtitle: songs(p.count) }))) : `<div class="empty"><b>No playlist has that name</b>Try fewer letters, or press Escape to clear.</div>`;
  };
  draw();
  if (!many) return;
  $("shelf-find").oninput = e => { playlistFind = e.target.value; stage.classList.add("still"); draw(); };
  $("shelf-find").onkeydown = e => {
    if (e.key === "Escape" && playlistFind) { e.stopPropagation(); e.preventDefault(); e.target.value = playlistFind = ""; draw(); }
    if (e.key === "Enter") stage.querySelector("#shelf-wall .sleeve-name")?.click();
  };
  $("shelf-order").onchange = e => { store.set("playlistOrder", e.target.value); draw(); drawCrate(); };
}
function showLibrary(section, order) {
  if (![...SHELVES, ...Object.values(INNER_SHELVES).flat()].some(s => s[0] === section)) section = "playlists";
  const title = section === "history" ? "Recently played" : [...SHELVES, ...Object.values(INNER_SHELVES).flat()].find(s => s[0] === section)[1], top = libraryHead(section);
  if (section === "playlists") return showPlaylistShelf(top);
  const get = section === "history" ? () => act("get_history") : LISTS[section] ? () => act("open_playlist", { playlist_id: LISTS[section], refresh: true }) : () => act("get_library", { section, limit: 2000, ...(order ? { order } : {}) });
  fill(get, d => {
    const items = d.tracks || d.items, tracks = items.filter(isSong), sortable = !d.tracks;
    stage.innerHTML = `<div class="page library-page">${top}<div class="row shelf-tools">${tracks.length ? `<button class="btn flood" id="all">${icon("play")} Play</button><button class="btn quiet" id="mix">${icon("shuffle")} Shuffle</button>` : ""}${section.startsWith("upload") ? `<button class="btn quiet" id="up">${icon("upload")} Upload songs</button>` : ""}
      ${sortable ? `<label class="sr" for="order">Order</label><select id="order"><option value="">Usual order</option>${[["recently_added", "Newest first"], ["a_to_z", "A to Z"], ["z_to_a", "Z to A"]].map(o => `<option value="${o[0]}"${o[0] === order ? " selected" : ""}>${o[1]}</option>`).join("")}</select>` : ""}<span class="tally">${items.length ? (tracks.length ? plural(items.length) : fmt(items.length)) : ""}</span></div>
      ${items.length ? tracks.length ? '<div id="hits" style="margin-top:20px"></div>' : grid(items) : `<div class="empty"><b>Nothing here yet</b>${section.startsWith("upload") ? "Upload mp3, m4a, wma, flac or ogg files and they show up here after a few minutes." : "What you save in YouTube Music or here shows up in this list."}</div>`}</div>`;
    if (tracks.length) {
      state.list = new TrackList($("hits"), tracks, { source: title, kind: section === "uploads" ? "uploads" : section === "history" ? "history" : "", playlist: section === "liked" ? "LM" : null, editable: section === "liked" });
      $("all").onclick = () => play(tracks, 0, title); $("mix").onclick = () => playShuffled(tracks, title);
    }
    if (section === "history" && signedIn()) {
      stage.querySelector(".tally").insertAdjacentHTML("beforebegin", `<button type="button" class="btn quiet" id="library-import-history">${icon("stats")} Import to stats</button>`);
      $("library-import-history").onclick = listeningSources.fromLibrary;
    }
    if ($("order")) $("order").onchange = e => go("library", section, "/" + e.target.value);
    if ($("up")) $("up").onclick = uploadSongs;
  }, { head: top });
}
const joinPlaylist = async () => { const r = await ask({ title: "Join a shared playlist", yes: "Join", body: `<div class="form"><label><span>Invite link</span><input name="invite_link" type="url" required autocomplete="off"></label></div>`, submit: v => act("join_playlist", v) }); if (r) { await syncLibrary(); go("playlist", r.playlist_id); } };
const uploadSongs = () => {
  const f = $("files"); f.accept = ".mp3,.m4a,.wma,.flac,.ogg"; f.value = "";
  f.onchange = async () => {
    const files = [...f.files], t = progress("Uploading"); let good = 0;
    for (const [i, file] of files.entries()) {
      t.set(`Uploading ${file.name}`, i, files.length);
      try {
        // Checked here because the browser hides the reason when a file is refused halfway.
        if (!f.accept.split(",").some(x => file.name.toLowerCase().endsWith(x))) throw new Error("YouTube Music takes mp3, m4a, wma, flac and ogg files.");
        if (file.size >= 300 * 1024 * 1024) throw new Error("YouTube Music only takes files under 300 MB.");
        const r = await fetch("/api/upload?name=" + encodeURIComponent(file.name), { method: "POST", body: file }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || "The upload failed."); good++;
      }
      catch (e) { toast(`${file.name}: ${e.message}`, null, null, true); }
    }
    t.close(); if (good) toast(`Uploaded ${plural(good, "file")}. YouTube Music needs a few minutes to list them.`);
  };
  f.click();
};

/* ---------- one playlist ---------- */
function showPlaylist(id) {
  const p = byId(id) || { id, title: "Opening", thumb: null, count: null };
  state.data = null; state.onlyHits = false;
  stage.innerHTML = `
    <header class="hero">
      <div class="hero-in"><div class="pic" id="hero-pic">${cover(p, 544)}</div>
        <div><h1 id="title">${esc(p.title)}</h1><div id="desc"></div><div class="facts" id="facts"><span>${p.count == null ? "Opening" : songs(p.count)}</span></div>
          <div class="acts"><button class="btn ink" id="play-all">${icon("play")} Play</button><button class="btn line" id="play-mix">${icon("shuffle")} Shuffle</button><button class="btn line" id="play-radio">${icon("radio")} Radio</button><span id="own-acts" style="display:contents"></span>
          <button class="icon-btn" id="list-dots" aria-label="More for this playlist" title="More">${icon("dots")}</button></div></div></div>
      <div class="groove" id="groove" aria-hidden="true"><canvas></canvas><div class="tip" id="tip"></div></div></header>
    <div class="bar"><label class="field">${icon("search")}<span class="sr">Search this playlist</span><input id="find" type="search" placeholder="Search title, artist or album" autocomplete="off"><kbd aria-hidden="true">F</kbd></label>
      <span id="chip"></span><span class="tally" id="tally" role="status"></span><button class="btn quiet" id="find-now" hidden>${icon("bars")} Now playing</button></div>
    <div id="tracks"></div><div id="below"></div><div class="under" id="under"></div>`;
  fitTitle();
  $("find").oninput = () => { applyFilter(); const y = stage.scrollTop + $("tracks").getBoundingClientRect().top - stage.getBoundingClientRect().top - listTop(); if (stage.scrollTop > y) stage.scrollTop = y; };
  $("find").onkeydown = e => { if (e.key === "ArrowDown" || e.key === "Enter") { const first = state.list?.shown[0]; if (first != null) { e.preventDefault(); state.list.focusRow(first); } } };
  $("find-now").onclick = () => { const i = songHere(); if (i < 0) return; if (!state.list.shown.includes(i)) { $("find").value = ""; state.onlyHits = false; applyFilter(); } state.list.jumpTo(i); };
  $("play-all").onclick = () => state.data && play(state.data.tracks, 0, state.data.title);
  $("play-mix").onclick = () => state.data && playShuffled(state.data.tracks, state.data.title);
  $("play-radio").onclick = () => playRadio({ playlist_id: id }, state.data?.title || p.title);
  $("list-dots").onclick = e => playlistMenu(e.currentTarget, id);
  bindGroove(); loadPlaylist(id);
}
async function loadPlaylist(id, refresh = false, quiet = false) {
  const mineNo = pageNo;
  if (!quiet && !state.data) {
    $("below").innerHTML = `<p class="empty" id="slow" hidden>Large playlists can take half a minute the first time. After that they open instantly.</p>` + Array.from({ length: 9 }, (_, i) => `<div class="ghost" style="--i:${i}"></div>`).join("");
    setTimeout(() => { if (mineNo === pageNo && $("slow")) $("slow").hidden = false; }, 2500);
  }
  try {
    const data = await act("open_playlist", { playlist_id: id, ...(refresh ? { refresh: true } : {}) });
    if (mineNo !== pageNo) return;
    const changed = !state.data || state.data.fetched_at !== data.fetched_at || state.data.tracks.length !== data.tracks.length;
    if (state.scan && changed && state.data) state.scan = null;   // row numbers moved
    const first = !state.data;
    state.data = data;
    const p = byId(id), editable = (data.owned || p?.owned) && data.tracks.every(t => t.setVideoId) || id === "LM";
    if (p && p.count !== data.tracks.length) { p.count = data.tracks.length; drawCrate(); }
    if ($("title").textContent !== data.title) { $("title").textContent = data.title; fitTitle(); }
    if (!p?.thumb && (data.thumb || data.tracks[0]?.thumb)) { const img = $("hero-pic").lastElementChild; img.outerHTML = cover({ id, thumb: data.thumb || data.tracks[0].thumb }, 544); }
    $("desc").innerHTML = data.description?.trim() ? `<p class="about clip">${esc(data.description)}</p>` : "";
    const facts = [data.author && !data.owned && `By ${data.author}`, songs(data.tracks.length), long(data.tracks.reduce((n, t) => n + t.seconds, 0)), data.privacy && data.owned && PRIVACY.find(x => x[0] === data.privacy)?.[1], data.collaborative && "Shared", `Updated ${ago(data.fetched_at)}`];
    $("facts").innerHTML = facts.filter(Boolean).map(f => `<span>${esc(f)}</span>`).join("");
    $("own-acts").innerHTML = data.owned ? `<button class="btn line" id="edit">${icon("edit")} Edit</button>` : !data.in_library && id !== "LM" ? `<button class="btn line" id="save">${icon("new")} Save</button>` : "";
    if ($("edit")) $("edit").onclick = () => editPlaylist(id);
    if ($("save")) $("save").onclick = () => attempt(() => act("save_to_library", { id, saved: true }).then(() => syncLibrary(true)), "Saved to your library.");
    lists.length = 0;
    state.list = new TrackList($("tracks"), data.tracks, { source: data.title, playlist: id, editable: !!editable });
    if (changed) grooveIn = performance.now();
    applyFilter();
    if (first && scrolls.has(state.page.hash)) { stage.scrollTop = scrolls.get(state.page.hash); state.list.draw(true); }
    if (first && data.owned) act("get_playlist_suggestions", { playlist_id: id, limit: 12 }).then(s => { if (mineNo === pageNo && $("under")) $("under").innerHTML = shelf({ title: "Songs that would fit", items: s.tracks }); }).catch(() => {});
  } catch (e) {
    if (mineNo !== pageNo) return;
    if (state.data) return problem(e);
    $("below").innerHTML = `<div class="empty"><b>This playlist did not open</b>${esc(e.message)}<br><button class="btn quiet" id="retry">Try again</button></div>`; $("retry").onclick = () => loadPlaylist(id);
  }
}
function ago(t) {
  const m = Math.round((Date.now() / 1000 - t) / 60);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : `${Math.round(m / 1440)} days ago`;
}
const scanHere = () => state.scan && state.page.name === "playlist" && state.scan.playlist === state.page.id ? state.scan : null;
function applyFilter() {
  const find = $("find"), tally = $("tally");
  if (!state.data || !state.list || !find) return;
  if (!$("playlist-find-help")) {
    const hint = 'Try artist:"Casa Azul", album:"Midnight Club", "exact words" or -live. Press Escape to clear.';
    find.title = hint; find.maxLength = 300;
    find.setAttribute("aria-keyshortcuts", "F");
    find.setAttribute("aria-describedby", "playlist-find-help");
    find.parentElement.insertAdjacentHTML("afterend", `<span class="sr" id="playlist-find-help">${esc(hint)}</span>`);
    tally.setAttribute("role", "status"); tally.setAttribute("aria-atomic", "true");
  }
  const scan = scanHere(), all = state.data.tracks;
  if (!scan) state.onlyHits = false;
  state.list.hits = scan?.hits || null;
  state.list.filter(find.value, state.onlyHits ? scan.hits : null);
  const n = state.list.shown.length;
  tally.textContent = state.list.words.length || state.onlyHits ? `${fmt(n)} of ${fmt(all.length)}` : "";
  $("below").innerHTML = n ? "" : `<div class="empty"><b>${all.length ? "Nothing matches" : "Nothing in here yet"}</b>${all.length ? "Try fewer words or press Escape to clear your search." : "Search for songs above, or ask the DJ to fill it."}</div>`;
  drawChip(); drawGroove(); drawFindNow();
}
/* A way back to the song that plays, for when it is somewhere else in a long playlist. */
const songHere = () => { const id = now()?.videoId; return id && state.data ? state.data.tracks.findIndex(t => t.videoId === id) : -1; };
function drawFindNow() {
  const b = $("find-now"), list = state.list;
  if (!b || !list) return;
  const i = songHere(), at = i < 0 ? -1 : list.shown.indexOf(i), y = list.top() + at * ROW;
  b.hidden = i < 0 || at >= 0 && y > listTop() - ROW / 2 && y < stage.clientHeight - ROW / 2;
}
function drawChip() {
  const el = $("chip"), scan = scanHere();
  if (!el) return;
  if (!scan) return el.innerHTML = "";
  if (!el.firstChild) {
    el.innerHTML = `<span class="match-chip"><button id="only"></button><button id="unmark" aria-label="Clear DJ matches">${icon("x")}</button></span>`;
    $("only").onclick = () => { state.onlyHits = !state.onlyHits; applyFilter(); };
    $("unmark").onclick = () => { state.scan = null; applyFilter(); };
  }
  $("only").textContent = `${fmt(scan.hits.size)} DJ ${scan.hits.size === 1 ? "match" : "matches"}`; $("only").setAttribute("aria-pressed", state.onlyHits); $("only").title = "Show only these songs";
}

/* ---------- what can be done to a playlist ---------- */
function playlistMenu(at, id) {
  const d = state.data, own = d?.owned;
  if (!d) return;
  const sorts = [["title", "Title"], ["artist", "Artist"], ["album", "Album"], ["shortest", "Shortest first"], ["longest", "Longest first"], ["reverse", "Reverse"], ["shuffle", "Random order"], ["spread_artists", "Spread artists out"]];
  openMenu(at, [
    { text: "Play next", icon: "next", run: () => { enqueue(d.tracks, "next"); toast("Playing next."); } },
    { text: "Add to queue", icon: "queue", run: () => { enqueue(d.tracks); toast("Added to the queue."); } },
    { text: "Add all to another playlist", icon: "new", run: () => addDialog(d.tracks) },
    { text: "Copy to a new playlist", icon: "disc", run: () => copyPlaylists([id], `${d.title} copy`) },
    "-",
    own ? { text: "Change the order", icon: "shuffle", run: () => openMenu(at, [{ head: "Put songs in this order for good" }, ...sorts.map(([by, text]) => ({ text, run: () => attempt(async () => { const r = await act("sort_playlist", { playlist_id: id, by }, "Sorting"); await syncLibrary(); return r; }, r => r.songs_moved ? `Sorted. ${plural(r.songs_moved)} moved.` : "It was already in that order.") }))]) } : null,
    own ? { text: "Find repeated songs", icon: "search", run: () => cleanDuplicates(id) } : null,
    own ? { text: "Fix greyed-out songs", icon: "tools", run: () => repair(id) } : null,
    { text: "Compare with another", icon: "queue", run: () => comparePlaylists(id) },
    { text: "Download as a file", icon: "down", run: () => exportDialog(id) },
    own ? { text: "Invite people to add songs", icon: "user", run: () => share(id) } : null,
    "-",
    { text: "Refresh", icon: "refresh", run: () => attempt(() => loadPlaylist(id, true), "Up to date.") },
    { text: "Copy link", icon: "link", run: () => copy(listLink(id)) },
    { text: "Open in YouTube Music", icon: "out", run: () => open(listLink(id), "_blank", "noopener") },
    own && id !== "LM" ? { text: "Delete playlist", icon: "trash", bad: true, run: () => deletePlaylist(id) } : d.in_library && !own && id !== "LM" ? { text: "Remove from library", icon: "x", bad: true, run: () => attempt(() => act("save_to_library", { id, saved: false }).then(() => syncLibrary()), "Removed from your library.") } : null,
  ]);
}
async function editPlaylist(id) {
  const d = state.data;
  const r = await ask({
    title: "Edit playlist", yes: "Save",
    body: `<div class="form"><label><span>Name</span><input name="title" required maxlength="150" value="${esc(d.title)}"></label><label><span>Description</span><textarea name="description" maxlength="4000">${esc(d.description)}</textarea></label>${privacySelect(d.privacy)}
      <label><span>New songs go</span><select name="top"><option value="">Leave as it is</option><option value="0">To the end</option><option value="1">To the top</option></select></label>
      <label><span>Voting on songs</span><select name="voting"><option value="">Leave as it is</option><option value="off">Off</option><option value="everyone">Everyone</option><option value="collaborators">People who can add songs</option></select></label></div>`,
    submit: v => {
      const change = { playlist_id: id };
      if (v.title !== d.title) change.title = v.title; if (v.description !== (d.description || "")) change.description = v.description; if (v.privacy !== d.privacy) change.privacy = v.privacy;
      if (v.top) change.new_songs_on_top = v.top === "1"; if (v.voting) change.voting = v.voting;
      return Object.keys(change).length > 1 ? act("edit_playlist", change) : true;
    },
  });
  if (r) { await syncLibrary(); toast("Saved."); }
}
async function deletePlaylist(id) {
  const name = byId(id)?.title || state.data?.title || "this playlist";
  if (!await sure(`Delete ${name}?`, "It disappears from YouTube Music everywhere. Moresic keeps a copy, so you can bring it back.", "Delete it")) return;
  await attempt(async () => { const r = await act("delete_playlist", { playlist_id: id }, "Deleting"); if (state.page.id === id) go("library", "playlists"); await syncLibrary(); toast(`Deleted ${name}.`, "Undo", () => undo(r.snapshot_id)); });
}
const share = id => attempt(async () => {
  if (!await sure("Invite people?", "Anyone with the link can add songs. If the playlist is private, change that first so they can open it.", "Make a link")) return;
  const r = await act("edit_playlist", { playlist_id: id, collaboration: true });
  if (r.invite_link) copy(r.invite_link, "Invite link copied."); else toast("YouTube Music did not return a link.", null, null, true);
});
async function copyPlaylists(ids, title) {
  const r = await ask({ title: ids.length > 1 ? "Merge into a new playlist" : "Copy playlist", yes: "Create", body: `<div class="form"><label><span>Name</span><input name="title" required maxlength="150" value="${esc(title)}"></label></div>` });
  if (r) attempt(async () => { const n = await act("merge_playlists", { playlist_ids: ids, title: r.title }, "Copying songs"); await syncLibrary(); go("playlist", n.playlist_id); return n; }, n => n.error || `Created ${n.title} with ${plural(n.added)}.`);
}
const cleanDuplicates = id => attempt(async () => {
  const r = await act("find_duplicates", { playlist_id: id }, "Looking for repeats");
  if (!r.tracks.length) return toast("No repeated songs.");
  if (!await sure(`${plural(r.tracks.length, "repeated song")}`, "Remove the extra copies and keep the first of each?", "Remove extras", r.tracks.map(t => `${t.title} by ${t.artists}`))) return;
  const d = await act("remove_from_playlist", { playlist_id: id, set_video_ids: r.tracks.map(t => t.setVideoId || t.videoId) }, "Removing");
  await syncLibrary(); toast(d.error || `Removed ${plural(d.removed)}.`, d.snapshot_id && "Undo", () => undo(d.snapshot_id));
});
const repair = id => attempt(async () => {
  const r = await act("repair_playlist", { playlist_id: id }, "Looking for greyed-out songs");
  if (!r.greyed_out) return toast("Every song in here still plays.");
  if (!r.replaceable.length) return toast(`${plural(r.greyed_out, "greyed-out song")}, but no other versions were found.`);
  if (!await ask({ title: `${fmt(r.replaceable.length)} of ${plural(r.greyed_out, "greyed-out song")} can be replaced`, yes: "Swap them", body: `<p>The new versions take the places of the old ones.</p><ul class="ask scroll" style="max-height:240px;margin-top:14px">${r.replaceable.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` })) return;
  const d = await act("repair_playlist", { playlist_id: id, apply: true }, "Swapping songs"); await syncLibrary(); toast(`Swapped ${plural(d.swapped)}.`);
});
const playlistSelect = (name, label, chosen) => `<label><span>${label}</span><select name="${name}">${state.playlists.map(p => `<option value="${esc(p.id)}"${p.id === chosen ? " selected" : ""}>${esc(p.title)}</option>`).join("")}</select></label>`;
async function comparePlaylists(id) {
  const v = await ask({ title: "Compare playlists", yes: "Compare", body: `<div class="form">${playlistSelect("first", "This one", id)}${playlistSelect("second", "With this one", state.playlists.find(p => p.id !== id)?.id)}</div>` });
  if (!v) return;
  if (v.first === v.second) return toast("Pick two different playlists.");
  await attempt(async () => {
    const r = await act("compare_playlists", v, "Comparing");
    go("tools"); await wait(60); pageNo++; lists.length = 0;
    const parts = [["only_in_first", `Only in ${r.only_in_first.title}`], ["only_in_second", `Only in ${r.only_in_second.title}`], ["in_both", "In both"]];
    stage.innerHTML = `<div class="page"><h1>Comparison</h1>${parts.map(([k, t]) => `<section class="shelf"><div class="shelf-top"><h2>${esc(t)}, ${fmt(r[k].tracks.length)}</h2>${r[k].tracks.length ? `<button class="btn quiet" data-put="${k}">Add to a playlist</button>` : ""}</div><div id="c-${k}"></div></section>`).join("")}</div>`;
    parts.forEach(([k, t]) => { if (r[k].tracks.length) new TrackList($("c-" + k), r[k].tracks, { source: t }); });
    stage.querySelectorAll("[data-put]").forEach(b => { b.onclick = () => addDialog(r[b.dataset.put].tracks); });
  });
}
async function exportDialog(id) {
  const v = await ask({ title: "Download playlist", yes: "Download", body: `<div class="form">${id ? "" : playlistSelect("id", "Playlist")}<label><span>File type</span><select name="format"><option value="csv">Spreadsheet (csv)</option><option value="txt">Plain list (txt)</option><option value="json">Moresic backup (json)</option><option value="m3u">Player playlist (m3u8)</option></select></label></div>` });
  if (v) download(`/api/export/${encodeURIComponent(id || v.id)}?format=${v.format}`);
}
function download(url) { const a = document.createElement("a"); a.href = url; a.download = ""; document.body.append(a); a.click(); a.remove(); }

/* ---------- albums, artists, podcasts ---------- */
function hero({ id, title, thumb, about, facts, acts, round }) {
  return `<header class="hero plain${round ? " round" : ""}"><div class="hero-in"><div class="pic">${cover({ id, thumb }, 544)}</div><div><h1 id="title">${esc(title)}</h1><div class="facts">${facts.filter(Boolean).map(f => `<span>${f}</span>`).join("")}</div>${about ? `<p class="about clip" id="about">${esc(about)}</p>` : ""}<div class="acts">${acts}</div></div></div></header>`;
}
function dressHero() { fitTitle(); if ($("about")) { $("about").style.cursor = "pointer"; $("about").onclick = () => $("about").classList.toggle("clip"); } }
function showAlbum(id) {
  fill(() => act("get_album", { album_id: id }), d => {
    stage.innerHTML = hero({ id, title: d.title, thumb: d.thumb, about: d.description, facts: [`<span class="who">${people(d)}</span>`, esc(d.type), esc(d.year), plural(d.tracks.length), esc(d.duration || "")],
      acts: `<button class="btn ink" id="play-all">${icon("play")} Play</button><button class="btn line" id="play-mix">${icon("shuffle")} Shuffle</button><button class="btn line" id="save"></button><button class="icon-btn" id="dots" aria-label="More for this album">${icon("dots")}</button>` })
      + `<div id="tracks"></div><div class="under">${shelvesHtml(d.shelves)}</div>`;
    dressHero(); state.list = new TrackList($("tracks"), d.tracks, { source: d.title });
    $("play-all").onclick = () => play(d.tracks, 0, d.title); $("play-mix").onclick = () => playShuffled(d.tracks, d.title);
    saveButton($("save"), d, () => act("save_to_library", { id, saved: !d.saved }));
    $("dots").onclick = e => cardMenu(e.currentTarget, { ...d, kind: "album", id });
  });
}
function saveButton(b, d, run, texts = ["Save", "Saved"]) {
  const draw = () => { b.innerHTML = `${icon(d.saved ? "check" : "new")} ${texts[+!!d.saved]}`; b.setAttribute("aria-pressed", !!d.saved); };
  draw(); b.onclick = () => attempt(async () => { await run(); d.saved = !d.saved; draw(); });
}
function showArtist(id) {
  fill(() => act("get_artist", { artist_id: id }), d => {
    stage.innerHTML = hero({ id, title: d.title, thumb: d.thumb, about: d.description, round: true, facts: [d.listeners && `${esc(d.listeners)} monthly listeners`, d.subscribers && `${esc(d.subscribers)} subscribers`],
      acts: `<button class="btn ink" id="play-all">${icon("play")} Play</button>${d.radioId ? `<button class="btn line" id="play-radio">${icon("radio")} Radio</button>` : ""}<button class="btn line" id="save"></button><button class="icon-btn" id="dots" aria-label="More for this artist">${icon("dots")}</button>` })
      + `<div class="under">${d.shelves.map(s => shelf(s, s.more ? `<a class="btn quiet" href="${link("releases", id, "/" + s.key)}">See all</a>` : "")).join("")}</div>`;
    dressHero();
    $("play-all").onclick = () => attempt(async () => { const r = await act("get_artist_releases", { artist_id: id, kind: "songs" }, "Getting the songs"); play(r.items.filter(isSong), 0, d.title); });
    if ($("play-radio")) $("play-radio").onclick = () => playRadio({ artist_id: id }, d.title);
    d.saved = d.following; saveButton($("save"), d, () => act("follow_artist", { artist_id: d.channelId, following: !d.saved }), ["Follow", "Following"]);
    $("dots").onclick = e => cardMenu(e.currentTarget, { kind: "artist", id, title: d.title });
  });
}
function showReleases(id, kind) {
  fill(() => act("get_artist_releases", { artist_id: id, kind }), d => {
    const tracks = d.items.filter(isSong);
    stage.innerHTML = `<div class="page"><h1>${esc(d.title)}</h1><div class="row" style="margin-top:20px"><a class="btn quiet" href="${link("artist", id)}">Back to the artist</a>${tracks.length ? `<button class="btn flood" id="all">${icon("play")} Play</button>` : ""}</div>${tracks.length ? '<div id="hits" style="margin-top:20px"></div>' : grid(d.items)}</div>`;
    if (tracks.length) { state.list = new TrackList($("hits"), tracks, { source: d.title }); $("all").onclick = () => play(tracks, 0, d.title); }
  });
}
function showPodcast(id) {
  fill(() => act("get_podcast", { podcast_id: id }), d => {
    stage.innerHTML = hero({ id, title: d.title, thumb: d.thumb, about: d.description, facts: [d.author && `<span class="who">${d.authorId ? `<a href="${link("artist", d.authorId)}">${esc(d.author)}</a>` : esc(d.author)}</span>`, plural(d.tracks.length, "episode")],
      acts: `<button class="btn ink" id="play-all">${icon("play")} Play latest</button><button class="btn line" id="save"></button>` }) + `<div id="tracks"></div>`;
    dressHero(); state.list = new TrackList($("tracks"), d.tracks, { source: d.title });
    $("play-all").onclick = () => play(d.tracks, 0, d.title);
    saveButton($("save"), d, () => act("save_to_library", { id, saved: !d.saved }));
  });
}

/* ---------- now playing ---------- */
function showNow() { renderNowPlaying(); }
function raiseFront() { refreshNowScene(); }

/* ---------- your listening ---------- */
function showStats(id, origin) {
  const days = ["7", "30", "365", "0"].includes(id) ? Number(id) : 30;
  const source = ["youtube","local"].includes(origin) ? origin : "all";
  const resume = document.activeElement?.matches(".listen-sources a:focus-visible") ? ".listen-sources" :
    document.activeElement?.matches(".listen-ranges a:focus-visible") ? ".listen-ranges" : "";
  const profile = state.status?.profile;
  fill(async () => {
    const data=await act("get_listening_stats",{days,source,profile,cached_only:!wantFresh});
    if(source!=="local" && data.sync?.state==="pending") aged.add(data);
    return data;
  }, data => {
    if(profile!==state.status?.profile) return;
    listeningDashboard(data, days);
    if (resume) stage.querySelector(resume+" [aria-current]")?.focus({preventScroll:true});
  }, { wait: "Your listening" });
}

/* ---------- drawing details: title size, colonnade ---------- */
/* Long inscriptions are cut smaller, so they stay within two lines. */
function fitTitle() {
  const h = $("title");
  if (!h || !h.clientWidth) return;
  h.style.fontSize = "";
  let size = parseFloat(getComputedStyle(h).fontSize);
  while (size > 20 && (h.scrollHeight > size * 2.5 || h.scrollWidth > h.clientWidth + 1)) { size *= .93; h.style.fontSize = size + "px"; }
}
/* The colonnade: every song is one column, as tall as it is long. What the DJ found, and what plays, is gilded. */
function column(g, x, w, base, h, tone) {
  const cap = w >= 7 ? 3 : w >= 4 ? 2 : 0, over = w >= 7 ? 1.5 : .8;
  g.fillStyle = tone[0]; g.fillRect(x, base - h, w, h);
  g.fillStyle = tone[1]; g.fillRect(x + w * .58, base - h, w * .42, h);
  if (w >= 8) { g.fillStyle = "rgba(0,0,0,.2)"; g.fillRect(x + w * .24, base - h, 1, h); g.fillRect(x + w * .5, base - h, 1, h); }
  if (cap && h > 9) { g.fillStyle = tone[0]; g.fillRect(x - over, base - h, w + over * 2, cap); g.fillRect(x - over, base - cap, w + over * 2, cap); g.fillStyle = "rgba(0,0,0,.3)"; g.fillRect(x, base - h + cap, w, 1); }
}
let grooveIn = 0, grooveQueued = false, hoverX = null;
function drawGroove() { if (!grooveQueued && $("groove")) { grooveQueued = true; requestAnimationFrame(paintGroove); } }
function paintGroove(at) {
  grooveQueued = false;
  const cv = document.querySelector("#groove canvas"), list = state.list;
  if (!cv || !state.data || !list || !cv.clientWidth) return;
  const W = cv.clientWidth, H = cv.clientHeight, dpr = devicePixelRatio || 1;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const T = state.data.tracks, n = T.length;
  if (!n) return;
  const scan = scanHere(), shown = new Uint8Array(n), playing = now()?.videoId;
  list.shown.forEach(i => { shown[i] = 1; });
  const slot = Math.max(W / n, 3), cols = Math.min(n, Math.floor(W / slot)), wide = Math.min(slot * .68, 15), ivory = ["#f3ead9", "rgba(70,48,28,.42)"], gold = ["#f1cb78", "rgba(122,74,14,.62)"];
  const age = calm.matches ? 1e9 : at - grooveIn, top = -list.top(), view = [top / ROW, (top + stage.clientHeight) / ROW];
  // On long playlists a bar stands for several songs: average length, and the share of them that matched.
  const bars = Array.from({ length: cols }, (_, c) => {
    const a = Math.floor(c * n / cols), b = Math.max(a + 1, Math.floor((c + 1) * n / cols));
    let len = 0, on = false, hits = 0, live = false;
    for (let i = a; i < b; i++) { len += Math.min(T[i].seconds || 150, 900); on = on || shown[i]; if (scan && scan.hits.has(i)) hits++; if (playing && T[i].videoId === playing) live = true; }
    return { len: len / (b - a), on, share: hits / (b - a), live };
  });
  const lo = Math.min(...bars.map(b => b.len)), hi = Math.max(...bars.map(b => b.len));
  for (let c = 0; c < cols; c++) {
    const { len, on, share, live } = bars[c], k = Math.min(1, Math.max(0, (age - c / cols * 500) / 450)), grow = 1 - (1 - k) ** 3;
    const x = c * slot, near = hoverX == null ? 0 : Math.max(0, 1 - Math.abs(hoverX - x) / 34);
    const h = (14 + (hi > lo ? (len - lo) / (hi - lo) : .6) * (H - 32)) * grow + near * 10;
    g.globalAlpha = (on ? 1 : .22) * (scan ? .5 : 1); column(g, x + (slot - wide) / 2, wide, H - 7, h, ivory);
    if (share || live) { g.globalAlpha = on ? 1 : .22; column(g, x + (slot - wide) / 2, wide, H - 7, h * (live ? 1 : share), gold); }
  }
  g.globalAlpha = .35; g.fillStyle = "#000"; g.fillRect(0, H - 7, W, 3); g.globalAlpha = 1; g.fillStyle = "#f1cb78";   // the step they stand on, and the part of the list on screen
  const m = list.shown.length;
  if (m) { const x0 = Math.max(0, view[0]) / m * W, x1 = Math.min(m, Math.max(0, view[1])) / m * W; g.fillRect(x0, H - 3, Math.max(6, x1 - x0), 3); }
  if (age < 1000) drawGroove();
}
function bindGroove() {
  const el = $("groove"), tip = $("tip");
  const at = e => { const r = el.getBoundingClientRect(), x = e.clientX - r.left, n = state.data.tracks.length, slot = Math.max(r.width / n, 3), cols = Math.min(n, Math.floor(r.width / slot)), c = Math.floor(x / slot); return { x, w: r.width, i: c < 0 || c >= cols ? -1 : Math.floor(c * n / cols) }; };
  el.onpointermove = e => {
    if (!state.data?.tracks.length) return;
    const p = at(e); hoverX = p.x; drawGroove();
    if (p.i < 0) return tip.classList.remove("on");
    const t = state.data.tracks[p.i];
    tip.innerHTML = `<b>${esc(t.title)}</b><span>${esc(t.artists)}</span>`; tip.classList.add("on");
    tip.style.transform = `translateX(${Math.max(0, Math.min(p.x - tip.offsetWidth / 2, p.w - tip.offsetWidth))}px)`;
  };
  el.onpointerleave = () => { hoverX = null; tip.classList.remove("on"); drawGroove(); };
  el.onclick = e => {
    if (!state.data?.tracks.length) return;
    const p = at(e);
    if (p.i < 0) return;
    if (!state.list.shown.includes(p.i)) { $("find").value = ""; state.onlyHits = false; applyFilter(); }
    state.list.jumpTo(p.i);
  };
}
