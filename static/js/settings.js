"use strict";
/* Setup, settings and tools. Nothing here needs a file or a terminal. */

async function readStatus(check = false) {
  state.status = await api("/api/status" + (check ? "?check=true" : ""));
  state.settings = state.status.settings;
  drawStatus(); settingsApply(); drawHello();
  syncCollection();
  return state.status;
}
function drawStatus() {
  const m = state.status.music, b = $("banner"), who = m.account?.accountName;
  const label = m.state === "ok" ? who || "Signed in" : m.renewing ? "Renewing your sign-in" : m.state === "offline" ? "Offline" : "Sign in";
  const initials = m.state === "ok" && who ? who.trim().split(/\s+/).slice(0,2).map(s=>Array.from(s)[0]).join("").toLocaleUpperCase() : "";
  $("account").innerHTML = `<span class="avatar" aria-hidden="true">${initials ? esc(initials) : icon("user")}</span><span>${esc(label)}</span>`;
  $("account").title = label;
  $("key-notice").hidden = state.status.openai;
  $("p-dj").querySelector(".composer").hidden=!state.status.openai;
  $("new-chat").hidden=!state.status.openai;
  const need = m.state === "expired" && !m.renewing;
  b.hidden = !(need || m.state === "offline");
  b.innerHTML = need ? `<span>${esc(m.problem || "Your YouTube Music sign-in has expired.")} Playing and searching still work.</span><a class="btn flood" href="#/settings">Sign in again</a>` : `<span>${esc(m.problem)}</span><button class="btn quiet" onclick="start()">Try again</button>`;
  syncSend(); drawModels(); placeScreen();
  if (m.renewing) watchRenewal();
}
let renewalWatched = false;
async function watchRenewal() {
  if (renewalWatched) return;
  renewalWatched = true;
  for (let i = 0; i < 30; i++) {
    await wait(2000);
    const w = await api("/api/auth/window").catch(() => null);
    if (w && w.state !== "renewing") { await readStatus(true).catch(() => {}); if (signedIn()) { toast("Your sign-in was renewed."); await loadPlaylists(); reload(); } break; }
  }
  renewalWatched = false;
}
async function change(name, value) { await attempt(async () => { state.settings = await api("/api/settings", { name, value }); state.status.settings = state.settings; placeScreen(); drawModels(); settingsApply(); }); }

/* ---------- YouTube Music account ---------- */
function accountPanel(host, onDone) {
  const m = state.status.music;
  if (m.state === "ok") {
    host.innerHTML = `<div class="card who-card">${m.account?.accountPhotoUrl ? `<img src="${esc(m.account.accountPhotoUrl)}" alt="" referrerpolicy="no-referrer">` : icon("user")}<div><b>${esc(m.account?.accountName || "Signed in")}</b><p style="color:var(--mute)">${esc(m.account?.channelHandle || "YouTube Music is connected.")}</p></div><button class="btn quiet" id="switch">Use another account</button><button class="btn quiet" id="out">Sign out</button></div><div id="ways"></div>`;
    host.querySelector("#switch").onclick = () => ways(host.querySelector("#ways"), onDone);
    host.querySelector("#out").onclick = async () => { if (await sure("Sign out?", "Your playlists stay in YouTube Music. Moresic forgets your sign-in and its copy of your library.", "Sign out")) attempt(async () => { await api("/api/auth/signout", {}); state.playlists = []; await readStatus(); drawCrate(); reload(); }, "Signed out."); };
    return;
  }
  host.innerHTML = `${m.problem ? `<p class="warn">${esc(m.problem)}</p>` : ""}<div></div>`;
  ways(host.lastElementChild, onDone);
}
function ways(host, onDone) {
  const own = state.status.desktop, fox = state.status.firefox, foxText = "Moresic opens Firefox, you sign in to Google there as usual, and the window closes by itself. It uses its own empty Firefox profile, so your everyday browser is not touched.";
  const go = (id, style) => `<div class="row"><button class="btn ${style}" id="${id}-go">Sign in</button><span id="${id}-msg" role="status"></span></div>`;
  host.innerHTML = `
    ${own ? `<div class="card"><h3>Sign in with Google</h3><p>A window opens with Google's own sign-in page. Once you are in, Moresic keeps the session alive by itself, the way a browser does.</p>${go("w", "flood")}</div>` : ""}
    ${fox ? own ? `<details class="card"><summary>Google refused that window? Use Firefox</summary><p>${foxText}</p>${go("f", "quiet")}</details>` : `<div class="card"><h3>Sign in with a Firefox window</h3><p>${foxText}</p>${go("f", "flood")}</div>` : ""}
    ${own ? `<details class="card"><summary>Bring everything from an older Moresic</summary><p>Choose its folder. Your sign-in, OpenAI key, settings, listening history and undo history are copied. The old folder stays as it is.</p><div class="row"><button class="btn quiet" id="b-go">Choose the folder</button><span id="b-msg" role="status"></span></div></details>` : ""}
    <details class="card"${own || fox ? "" : " open"}><summary>Copy it from a browser where you are signed in</summary>
      <ol class="steps"><li>Open <a href="https://music.youtube.com" target="_blank" rel="noopener">music.youtube.com</a>, press F12 and choose Network.</li><li>Type <code>browse</code> in the filter box, then click Library on the page.</li><li>Right-click a <code>browse</code> line, choose Copy, then Copy as cURL.</li><li>Paste it here.</li></ol>
      <form class="form" id="p-form"><label><span>What you copied</span><textarea name="text" required spellcheck="false" autocomplete="off" style="font:13px/1.5 ui-monospace,Consolas,monospace"></textarea></label><div class="row" style="margin-top:0"><button class="btn quiet">Connect</button><span id="p-msg" role="status">It works like a password and stays on this computer.</span></div></form></details>
    <details class="card"><summary>Use your own Google OAuth client</summary><p>For people who already have a Google Cloud client of the type "TVs and Limited Input devices". YouTube Music often rejects these sign-ins, and uploads do not work with them, so prefer the ways above.</p>
      <form class="form" id="g-form"><label><span>Client ID</span><input name="client_id" autocomplete="off" ${state.status.google_client ? 'placeholder="Saved. Leave empty to keep it."' : "required"}></label><label><span>Client secret</span><input name="client_secret" type="password" autocomplete="off" ${state.status.google_client ? 'placeholder="Saved. Leave empty to keep it."' : "required"}></label><div class="row" style="margin-top:0"><button class="btn quiet">Get a code</button><span id="g-msg" role="status"></span></div></form><div id="g-code"></div></details>`;
  const done = async () => { toast("Connected to YouTube Music."); await readStatus(true); await loadPlaylists(); onDone(); };
  const say = (id, text, bad) => { const el = host.querySelector("#" + id); if (el) { el.textContent = text; el.className = bad ? "warn" : ""; } };
  const follow = (id, which) => { if (host.querySelector(`#${id}-go`)) host.querySelector(`#${id}-go`).onclick = async e => {
    const b = e.currentTarget;
    if (b.dataset.on) { await api("/api/auth/window/cancel" + which, {}).catch(() => {}); return; }
    try {
      let s = await api("/api/auth/window" + which, {});
      b.dataset.on = "1"; b.textContent = "Cancel";
      while (s.state === "waiting" && b.isConnected) { say(id + "-msg", s.message); await wait(1200); s = await api("/api/auth/window" + which); }
      if (s.state === "done") return done();
      say(id + "-msg", s.message, true);
    } catch (err) { say(id + "-msg", err.message, true); }
    delete b.dataset.on; b.textContent = "Try again";
  }; };
  follow("w", ""); follow("f", "?firefox=true");
  if (own) host.querySelector("#b-go").onclick = async e => {
    const b = e.currentTarget; b.disabled = true; say("b-msg", "");
    try {
      const got = await native.bring();
      if (got) { modelList = null; const s = await readStatus(true); toast(got.length ? `Brought over ${got.join(", ")}.` : "There was nothing to bring over."); await loadPlaylists(); if (s.music.state === "ok" || s.openai) return onDone(); }
    } catch (err) { say("b-msg", err.message.replace(/^.*Error: /, ""), true); }
    b.disabled = false;
  };
  host.querySelector("#p-form").onsubmit = async e => {
    e.preventDefault(); const b = e.target.querySelector("button"); b.disabled = true; say("p-msg", "Checking with YouTube Music");
    try { await api("/api/auth/paste", { text: e.target.text.value }); await done(); } catch (err) { say("p-msg", err.message, true); b.disabled = false; }
  };
  host.querySelector("#g-form").onsubmit = async e => {
    e.preventDefault(); const b = e.target.querySelector("button"); b.disabled = true; say("g-msg", "Asking Google");
    try {
      const g = await api("/api/auth/google", Object.fromEntries(new FormData(e.target)));
      host.querySelector("#g-code").innerHTML = `<p style="margin:16px 0 10px">Open <a href="${esc(g.url)}" target="_blank" rel="noopener">${esc(g.url)}</a> and enter this code:</p><span class="big-key">${esc(g.code)}</span>`;
      say("g-msg", "Waiting for you to enter the code.");
      while (b.isConnected) { await wait(g.interval * 1000); const s = await api("/api/auth/google/poll", {}); if (s.state === "done") return done(); }
    } catch (err) { say("g-msg", err.message, true); b.disabled = false; }
  };
}

/* ---------- OpenAI ---------- */
function keyPanel(host, onDone) {
  const has = state.status.openai;
  host.innerHTML = `<div class="card"><h3>OpenAI API key</h3><p>${has ? "A key is saved. The DJ is ready." : 'The DJ runs on your own OpenAI account. <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">Make a key</a>, then paste it here. OpenAI bills you for what the DJ uses.'}</p>
    <form class="form"><label><span>${has ? "Replace the key" : "Your key"}</span><input name="key" type="password" autocomplete="off" required placeholder="sk-"></label><div class="row" style="margin-top:0"><button class="btn ${has ? "quiet" : "flood"}">Save key</button>${has ? '<button type="button" class="btn quiet" id="k-no">Remove key</button>' : ""}<span id="k-msg" role="status">Stored on this computer only.</span></div></form></div>`;
  const msg = host.querySelector("#k-msg");
  host.querySelector("form").onsubmit = async e => {
    e.preventDefault(); msg.className = ""; msg.textContent = "Checking with OpenAI";
    try { await api("/api/key", { key: e.target.key.value }); toast("The DJ is ready."); modelList = null; await readStatus(); onDone(); } catch (err) { msg.className = "warn"; msg.textContent = err.message; }
  };
  if (has) host.querySelector("#k-no").onclick = async () => { if (await sure("Remove the key?", "The DJ stops working until you add one again.", "Remove it")) attempt(async () => { await api("/api/key", { key: "" }); modelList = null; await readStatus(); onDone(); }, "Key removed."); };
}
let modelList = null, modelsLoading = false;
const EFFORT = [["auto", "Usual thinking"], ["none", "No thinking"], ["low", "Think a little"], ["medium", "Think more"], ["high", "Think hard"], ["xhigh", "Think very hard"], ["max", "Think the hardest"]];
async function drawModels() {
  if (state.status?.openai && !modelList && !modelsLoading) {
    modelsLoading = true;
    try { modelList = (await api("/api/models")).models; } catch { /* offline: show only the current one */ } finally { modelsLoading = false; }
  }
  const current = state.settings.model, names = [...new Set([...(modelList || []), current])].filter(Boolean);
  const nice = m => m.replace(/^gpt-/, "GPT-").replace(/-([a-z])/g, (_, c) => " " + c.toUpperCase());
  document.querySelectorAll("#model, .model-too").forEach(s => { s.innerHTML = names.map(m => `<option value="${esc(m)}"${m === current ? " selected" : ""}>${esc(nice(m))}</option>`).join(""); s.disabled = !state.status?.openai; });
  document.querySelectorAll("#effort, .effort-too").forEach(s => { s.innerHTML = EFFORT.map(([v, t]) => `<option value="${v}"${v === state.settings.effort ? " selected" : ""}>${t}</option>`).join(""); s.disabled = !state.status?.openai; });
}
$("model").onchange = e => change("model", e.target.value);
$("effort").onchange = e => change("effort", e.target.value);

/* ---------- first start ---------- */
function showSetup() {
  const s = state.status;
  if (!s) return;
  const music = s.music.state === "ok", ready = music && s.openai;
  stage.innerHTML = `<div class="page settings"><h1>${ready ? "You are all set" : "Two things to plug in"}</h1><p class="sub">Everything runs on this computer. You can skip either step and come back to it in Settings.</p>
    <section><h2>1. YouTube Music</h2><p>${music ? "Connected." : "For your playlists, likes and recommendations. Searching and playing work without it."}</p><div id="s-music"></div></section>
    <section><h2>2. The AI DJ</h2><p>${s.openai ? "Ready." : "For asking in your own words: finding music, building playlists, running the player."}</p><div id="s-key"></div></section>
    <div class="row" style="margin-top:36px"><button class="btn flood" id="s-done">${ready ? "Start listening" : "Skip for now"}</button></div></div>`;
  accountPanel($("s-music"), showSetup); keyPanel($("s-key"), showSetup);
  $("s-done").onclick = async () => { await change("welcomed", true); go("home"); };
}

/* ---------- settings ---------- */
const choiceRow = (name, title, text, options) => `<label class="opt"><span><b>${title}</b><small>${text}</small></span><select data-choice="${name}">${options.map(([v, t]) => `<option value="${v}"${v === state.settings[name] ? " selected" : ""}>${t}</option>`).join("")}</select></label>`;
const toggleRow = (name, title, text) => `<label class="opt"><span><b>${title}</b><small>${text}</small></span><input class="switch" type="checkbox" data-set="${name}"${state.settings[name] ? " checked" : ""}></label>`;
const SETTING_PARTS = [["look", "Appearance"], ["music", "YouTube Music"], ["dj", "AI DJ"], ["play", "Playing"], ["taste", "Recommendations"], ["app", "Moresic"]];
/* Looks at the project's public release page. It says what is there and leaves the installing to you. */
async function checkForUpdates() {
  const say = text => { if ($("update-msg")) $("update-msg").textContent = text; }, busy = on => { if ($("update")) $("update").disabled = on; };
  await wait(0);   // the quick actions open the page in the same breath
  busy(true); say("Asking GitHub.");
  try {
    const r = await act("check_for_updates");
    say(r.newer ? `Version ${r.latest} is ready to download. Your profile stays as it is when you install it.` : `You have the latest version.`);
    if (r.newer && $("update-acts")) $("update-acts").innerHTML = `<a class="btn flood" href="${esc(r.url)}" target="_blank" rel="noopener">See version ${esc(r.latest)} ${icon("out")}</a>`;
  } catch (e) { say(e.message); }
  finally { busy(false); }
}
function showSettings(section) {
  const s = state.settings;
  if (!state.status) return;
  stage.innerHTML = `<div class="page settings"><h1>Settings</h1>
    <nav class="chips" id="set-nav" aria-label="Settings sections">${SETTING_PARTS.map(([id, text]) => `<a class="chip" href="#/settings/${id}">${text}</a>`).join("")}</nav>
    <section id="set-look"><h2>Appearance</h2>
      <div class="style-picks" role="group" aria-label="Interface finish">
        ${SURFACES.map(([key,text])=>`<button data-surface-choice="${key}" aria-pressed="${key===rootEl.dataset.surface}"><span class="style-demo"><i></i>${icon("prev")}${icon("play")}${icon("next")}</span><span>${text}${icon("check")}</span></button>`).join("")}
      </div>
      ${choiceRow("player_style", "Player bar", "Match the selected finish or keep a favorite player in both styles.", [["match","Match interface"],["marble","Marble · Greek key"],["studio","Studio · Timeline"]])}
      ${choiceRow("theme", "Color scheme", "Light or dark, with Carrara and black marble in the Marble finish.", [["day", "Light"], ["night", "Dark"], ["auto", "Follow the clock"]])}
      ${choiceRow("scenery", "Scene motion", "Use still scenes or switch off 3D to save power.", [["moving", "Animated"], ["still", "Still"], ["off", "Off"]])}
      ${choiceRow("quality", "Graphics quality", "Auto adjusts 3D detail for your device.", QUALITY_OPTIONS)}
      <a href="#/gallery" class="opt gallery-link"><span><b>Sculpture gallery</b><small>Explore the collection in 3D and design your DJ.</small></span>${icon("fwd")}</a></section>
    <section id="set-music"><h2>YouTube Music</h2><div id="s-music"></div></section>
    <section id="set-dj"><h2>AI DJ</h2><div id="s-key"></div>
      <div class="form" style="margin-top:20px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))"><label><span>Model</span><select class="model-too"></select></label><label><span>Thinking</span><select class="effort-too"></select></label></div>
      ${toggleRow("confirm", "Ask before deleting", "The DJ shows you what it is about to delete, remove or make public, and waits for your OK.")}
      ${toggleRow("web_search", "Search the web", "For news, tour dates and questions about music. OpenAI bills web searches separately.")}
      <div style="margin-top:16px"><b>What the DJ remembers about you</b><ul class="facts-list" id="facts-list"></ul><form class="form" id="fact-form" style="margin-top:10px"><div class="row" style="margin:0"><input name="fact" maxlength="300" placeholder="Add something, for example: no live versions" aria-label="Something the DJ should remember" style="flex:1 1 260px;width:auto" required><button class="btn quiet">Add</button></div></form></div></section>
    <section id="set-play"><h2>Playing</h2>
      ${toggleRow("autoplay", "Keep the music going", "When the queue ends, similar songs follow.")}
      <label class="opt"><span><b>Crossfade: <output id="xf">${s.crossfade ? s.crossfade + " seconds" : "off"}</output></b><small>The end of one song fades into the next.</small></span><input type="range" min="0" max="12" value="${s.crossfade}" id="crossfade" aria-label="Crossfade seconds"></label>
      ${toggleRow("show_video", "Show the video while browsing", "A small picture in the left column. The Now playing page always shows it.")}
      ${toggleRow("youtube_history", "Add plays to my YouTube Music history", "So your recommendations keep learning from what you hear here.")}
      ${toggleRow("lyrics_fallback", "Look for lyrics on LRCLIB too", "Used when YouTube Music has no timed lyrics. Sends the song's title, artist and length to lrclib.net, nothing about you.")}</section>
    <section id="set-taste"><h2>Tune your recommendations</h2><p>Pick artists you like and YouTube Music suggests more like them.</p><div class="row"><button class="btn quiet" id="taste">Choose artists</button></div></section>
    <section id="set-app"><h2>Moresic</h2>${native ? toggleRow("close_to_tray", "Keep playing when the window is closed", "Moresic waits by the clock. Right-click it there to quit.") + toggleRow("start_with_windows", "Start with Windows", "It starts quietly by the clock.") + toggleRow("notify", "Announce songs", "A silent Windows notification when a new song starts and Moresic is in the background.") : ""}
      <div class="opt" id="about-app"><span><b>Version ${esc(state.status.version || "")}</b><small id="update-msg" role="status">Moresic asks GitHub for a newer version only when you press the button.</small></span><span id="update-acts"><button class="btn quiet" id="update">Check for updates</button></span></div>
      <div class="row"><button class="btn quiet" id="keys">Keyboard shortcuts</button><a class="btn quiet" href="#/sound">Acoustics</a><a class="btn quiet" href="#/tools">Backups and tools</a>${native ? '<button class="btn quiet" id="folder">Open the data folder</button>' : ""}<button class="btn quiet" id="quit">Quit Moresic</button></div></section></div>`;
  accountPanel($("s-music"), reload); keyPanel($("s-key"), reload); drawModels(); drawFacts();
  stage.querySelectorAll("[data-set]").forEach(i => { i.onchange = () => change(i.dataset.set, i.checked); });
  stage.querySelectorAll("[data-choice]").forEach(i => { i.onchange = () => change(i.dataset.choice, i.value); });
  stage.querySelectorAll("[data-surface-choice]").forEach(b=>{b.onclick=()=>change("surface",b.dataset.surfaceChoice);});
  if (native) $("folder").onclick = () => native.folder();
  stage.querySelector(".model-too").onchange = e => change("model", e.target.value); stage.querySelector(".effort-too").onchange = e => change("effort", e.target.value);
  $("crossfade").oninput = e => { $("xf").textContent = +e.target.value ? e.target.value + " seconds" : "off"; };
  $("crossfade").onchange = e => change("crossfade", +e.target.value);
  $("fact-form").onsubmit = async e => { e.preventDefault(); await change("memory", [...state.settings.memory, e.target.fact.value.trim()]); drawFacts(); e.target.reset(); };
  $("taste").onclick = tasteDialog; $("keys").onclick = showKeys; $("update").onclick = checkForUpdates;
  $("set-nav").onclick = e => { const a = e.target.closest("a"); if (!a) return; e.preventDefault(); $("set-" + a.hash.split("/").pop())?.scrollIntoView({ behavior: calm.matches ? "auto" : "smooth" }); };
  $("quit").onclick = async () => {
    if (native) return native.quit();
    stop(); await api("/api/quit", {}).catch(() => {}); document.body.innerHTML = '<div class="page"><h1>Moresic has stopped</h1><p class="sub">You can close this tab.</p></div>';
  };
  if (section) $("set-" + section)?.scrollIntoView();
}
function drawFacts() {
  const el = $("facts-list");
  if (!el) return;
  el.innerHTML = state.settings.memory.map((m, i) => `<li><span>${esc(m)}</span><button class="icon-btn" data-i="${i}" aria-label="Forget: ${esc(m)}">${icon("x")}</button></li>`).join("") || '<li><span style="color:var(--mute)">Nothing yet. Tell the DJ what you like and it takes notes here.</span></li>';
  el.onclick = async e => { const b = e.target.closest("[data-i]"); if (b) { await change("memory", state.settings.memory.filter((_, i) => i !== +b.dataset.i)); drawFacts(); } };
}
const tasteDialog = () => attempt(async () => {
  const { artists } = await act("get_taste_choices", {}, "Getting artists"), picked = new Set();
  const r = await ask({ title: "Artists you like", yes: "Save", wide: true, body: `<div class="form"><input type="search" id="t-q" placeholder="Find an artist" aria-label="Find an artist"></div><div class="chips scroll" id="t-list" style="max-height:340px"></div>`,
    ready: () => { const draw = () => { const q = fold($("t-q").value); $("t-list").innerHTML = artists.filter(a => fold(a).includes(q)).slice(0, 150).map(a => `<button type="button" class="chip" aria-pressed="${picked.has(a)}">${esc(a)}</button>`).join(""); }; $("t-q").oninput = draw; $("t-list").onclick = e => { const b = e.target.closest("button"); if (b) { const a = b.textContent; picked.has(a) ? picked.delete(a) : picked.add(a); b.setAttribute("aria-pressed", picked.has(a)); } }; draw(); },
    submit: () => { if (!picked.size) throw new Error("Pick at least one artist."); return act("set_taste", { artists: [...picked] }); } });
  if (r) toast("Your recommendations were tuned.");
});
/* Commas separate keys that do the related things named after them. A plus joins keys pressed together. */
const SHORTCUTS = [
  ["Player", [["Space", "Play or pause"], ["Shift + →, Shift + ←", "Next, previous"], ["→, ←", "Forward, back 10 seconds"], ["0 – 9", "Jump to that tenth of the song"], ["+, −", "Volume up, down"], ["M", "Mute"], ["S", "Shuffle"], ["R", "Repeat"], ["L", "Like this song"], ["B", "Bookmark this moment"], ["Shift + B", "Save for later"]]],
  ["Getting around", [["Ctrl + J", "Quick actions"], ["Ctrl + K", "Search music"], ["N", "Now playing"], ["Q", "Queue"], ["Y", "Lyrics"], ["D", "Write to the DJ"], ["Ctrl + Shift + F", "Focus mode"], ["Alt + ←, Alt + →", "Back, forward"], ["?", "This list"]]],
  ["Song lists", [["↑, ↓", "Move through the songs"], ["Enter", "Play"], ["Shift + ↑, Shift + ↓", "Select as you go"], ["Ctrl + Space", "Select one more"], ["Ctrl + A", "Select them all"], ["F", "Search this playlist"], ["Delete", "Remove the selected songs"], ["Esc", "Clear the selection"]]],
];
const keyCaps = keys => keys.split(", ").map(k => `<span>${k.split(" + ").map(x => `<kbd>${esc(x)}</kbd>`).join("")}</span>`).join("");
const showKeys = () => ask({ title: "Keyboard shortcuts", yes: "", no: "Close", wide: true, body: `<div class="keys">${SHORTCUTS.map(([title, rows]) => `<section><h3>${title}</h3><dl>${rows.map(([k, t]) => `<div><dt>${esc(t)}</dt><dd>${keyCaps(k)}</dd></div>`).join("")}</dl></section>`).join("")}</div>` });

/* ---------- tools ---------- */
const TOOLS = [
  ["chat", "Build a playlist with the DJ", "Describe a mood, a moment or a style.", () => state.status?.openai ? draftDJ("Make me a playlist for ") : blendDialog([])],
  ["oracle", "Find a song from a description", "A line you half remember, a film scene, a mood.", () => go("search", "", "/describe")],
  ["upload", "Import a list", "Paste songs or open a file, for example a playlist exported from another service.", () => importDialog()],
  ["crate", "Auto playlists", "Playlists that keep collecting songs that fit a description.", () => autoDialog()],
  ["disc", "Merge playlists", "Several into one, without repeats.", () => mergeDialog()],
  ["queue", "Compare playlists", "See what they share and what is missing.", () => needLibrary() && comparePlaylists(state.playlists[0]?.id)],
  ["search", "Find a song in your playlists", "Looks through all of them at once.", async () => { if (!needLibrary()) return; const r = await ask({ title: "Find in your playlists", yes: "Find", body: '<div class="form"><label><span>Title, artist or album</span><input name="q" required autocomplete="off"></label></div>' }); if (r) go("find", r.q); }],
  ["x", "Remove repeated songs", "Also finds different uploads of the same song.", () => pickThen("Which playlist?", cleanDuplicates)],
  ["tools", "Fix greyed-out songs", "Swaps dead songs for versions that play.", () => pickThen("Which playlist?", repair)],
  ["down", "Download a playlist", "As a spreadsheet, list or player file.", () => needLibrary() && exportDialog()],
  ["crate", "Back up your library", "Every playlist and song, saved on this computer.", () => attempt(() => act("back_up_library", {}, "Backing up"), r => `Saved ${plural(r.playlists, "playlist")} to ${r.file}`)],
  ["refresh", "Undo and restore", "Bring back removed songs and deleted playlists.", () => snapshotsDialog()],
  ["upload", "Upload your own music", "mp3, m4a, wma, flac and ogg files.", () => needLibrary() && uploadSongs()],
];
const needLibrary = () => { if (signedIn()) return true; toast("Sign in to YouTube Music for this.", "Sign in", () => go("settings")); return false; };
function showTools() {
  stage.innerHTML = `<div class="page"><h1>Tools</h1><p class="sub">The DJ can do all of these too. Just ask.</p><div class="tiles">${TOOLS.map(([i, t, d], n) => `<button class="tile" data-tool="${n}">${icon(i)}<b>${t}</b><span>${d}</span></button>`).join("")}</div></div>`;
  stage.querySelector(".tiles").onclick = e => { const b = e.target.closest("[data-tool]"); if (b) TOOLS[b.dataset.tool][3](); };
}
async function pickThen(title, run) { if (!needLibrary()) return; const v = await ask({ title, yes: "Go", body: `<div class="form">${playlistSelect("id", "Playlist")}</div>` }); if (v) run(v.id); }
async function mergeDialog() {
  if (!needLibrary()) return;
  const ids = await ask({ title: "Merge playlists", yes: "Next", body: `<div class="pick scroll">${state.playlists.map(p => `<label class="opt" style="padding:8px"><span>${esc(p.title)}</span><input class="switch" type="checkbox" value="${esc(p.id)}"></label>`).join("")}</div>`,
    submit: () => { const on = [...dialog.querySelectorAll(":checked")].map(i => i.value); if (on.length < 2) throw new Error("Pick at least two."); return on; } });
  if (ids) copyPlaylists(ids, "Merged");
}

/* Lists in, from text, csv or a Moresic backup. */
function parseList(text, name = "") { return playlistImport.parse(text, name); }
async function importDialog() {
  if (needLibrary()) await attempt(() => playlistImport.open());
}

const autoDialog = () => attempt(async () => {
  if (!needLibrary()) return;
  const { auto_playlists: all } = await act("list_auto_playlists");
  const pick = await ask({ title: "Auto playlists", yes: "New auto playlist", no: "Close", wide: true, body: all.length ? `<div class="pick scroll">${all.map(a => `<div class="opt" style="padding:10px 8px;cursor:default"><span><b>${esc(a.title)}</b><small>${esc(a.rule)}, from ${esc(a.from.join(", "))}. Refreshed ${ago(a.last_run)}.</small></span><span><button type="button" class="btn quiet" data-run="${esc(a.id)}">Refresh</button> <button type="button" class="btn quiet" data-stop="${esc(a.id)}">Stop</button></span></div>`).join("")}</div>` : "<p>Give a description and the playlists to watch. Songs that fit are added, and new ones follow whenever you refresh.</p>",
    ready: form => { form.addEventListener("click", e => { const r = e.target.dataset.run, s = e.target.dataset.stop; if (r) finish({ run: r }); if (s) finish({ stop: s }); }); }, submit: () => ({ make: true }) });
  if (pick?.run) { const r = await act("refresh_auto_playlist", { playlist_id: pick.run }, "Looking for new songs"); await syncLibrary(); toast(`Added ${plural(r.added)} to ${r.title}.`); }
  if (pick?.stop) { await act("stop_auto_playlist", { playlist_id: pick.stop }); toast("It is a normal playlist now."); }
  if (pick?.make) {
    const r = await ask({ title: "New auto playlist", yes: "Create", body: `<div class="form"><label><span>Name</span><input name="title" required maxlength="150"></label><label><span>Songs that are</span><input name="rule" required maxlength="300" placeholder="calm, acoustic, good for reading"></label>${playlistSelect("from", "Taken from")}</div>` });
    if (r) { const n = await act("create_auto_playlist", { title: r.title, rule: r.rule, from_playlists: [r.from] }, "Sorting songs"); await syncLibrary(); toast(`Added ${plural(n.added)} to ${n.title}.`, "Open", () => go("playlist", n.playlist_id)); }
  }
});
const snapshotsDialog = () => attempt(async () => {
  const { snapshots } = await act("list_snapshots");
  const id = await ask({ title: "Undo and restore", yes: "", no: "Close", wide: true, body: snapshots.length ? `<div class="pick scroll">${snapshots.map(s => `<button type="button" data-s="${esc(s.id)}">${art(s.playlist_id)}<span>${esc(s.title)}, ${esc(s.reason)}</span><em>${plural(s.songs)}, ${ago(s.at)}</em></button>`).join("")}</div>` : "<p>Nothing to restore. Moresic takes a copy of a playlist before it removes songs or deletes it.</p>",
    ready: form => { form.addEventListener("click", e => { const b = e.target.closest("[data-s]"); if (b) finish(b.dataset.s); }); } });
  if (typeof id === "string") undo(id);
});
