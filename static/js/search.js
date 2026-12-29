"use strict";
/* Shared by the header combobox, search results and the search tools page. */
const { hideSugg, searchFor, showSearch } = (() => {
  const q = $("q"), finder = $("finder"), sugg = $("sugg");
  const categories = [
    ["all", "Everything"], ["library", "In your music"], ["songs", "Songs"], ["artists", "Artists"],
    ["albums", "Albums"], ["playlists", "Playlists"], ["videos", "Videos"], ["community_playlists", "Community playlists"],
    ["featured_playlists", "Editors’ playlists"], ["podcasts", "Podcasts"], ["episodes", "Episodes"],
    ["profiles", "Profiles"], ["uploads", "Uploads"], ["describe", "Describe it with AI"],
  ];
  const names = Object.fromEntries(categories);
  const cardNames = { artist: "Artist", album: "Album", user: "Profile", playlist: "Playlist", podcast: "Podcast" };
  const localFlags = {
    later: "Listen later", bookmark: "Bookmarked", queue: "In a saved queue",
    liked: "Liked", played: "Played here", unplayed: "Unplayed here",
  };
  const parseQuery = text => trackFilter.parse(text, true);
  const deviceOnly = text => {
    if (!/(?:^|\s)(?:in|is):/i.test(text)) return false;
    const p = parseQuery(text);
    return !!(p.playlist || p.states.length || /(?:^|\s)(?:in|is):\s*$/i.test(text));
  };
  function current(text = "") {
    if (deviceOnly(text)) return "library";
    if (state.page.name !== "search" || state.page.extra === "describe") return "all";
    if (deviceOnly(state.page.id)) return "library";
    return Object.hasOwn(names, state.page.extra) ? state.page.extra : "all";
  }
  const destination = (text, kind) => text ? link("search", text, "/" + kind) : "#/search" + (kind === "describe" ? "//describe" : "");
  const profile = () => state.status?.profile || "guest";
  function storageKey(key) {
    // Preserve legacy device history for the first profile using it. A switch starts a private list.
    const owner = store.get("searchOwner", "");
    if (!owner && state.status) { store.set("searchOwner", profile()); return key; }
    return owner === profile() ? key : key + "." + profile();
  }
  const stored = key => { const values = store.get(storageKey(key), []); return Array.isArray(values) ? values : []; };
  const persist = (key, rows) => store.set(storageKey(key), rows);
  const valid = p => p && typeof p.text === "string" && p.text.trim() && Object.hasOwn(names, p.kind) && p.kind !== "describe";
  // Read the original array of strings too. Preserve private scopes when reopening a recent search.
  const historyList = () => stored("searches").map(s => typeof s === "string" ? { text: s, kind: "all" } : s).filter(valid).slice(0, 12);
  const pins = () => stored("pinnedSearches").filter(valid);
  const same = (a, b) => fold(a.trim()) === fold(b.trim());
  const pinned = (text, kind) => pins().some(p => p.kind === kind && same(p.text, text));

  function noteSearch(text, kind = current(text)) {
    if (!store.get("rememberSearches", true)) return;
    persist("searches", [{ text, kind }, ...historyList().filter(s => !same(s.text, text) || s.kind !== kind)].slice(0, 12));
  }
  function saveSearch(text, kind) {
    const values = pins();
    if (pinned(text, kind)) {
      persist("pinnedSearches", values.filter(p => p.kind !== kind || !same(p.text, text)));
    } else {
      persist("pinnedSearches", [{ text, kind }, ...values]);
    }
    updatePin();
  }
  function updatePin() {
    const button = $("search-pin");
    if (!button) return;
    const on = pinned(state.page.id, current());
    button.setAttribute("aria-pressed", String(on));
    button.title = on ? "Remove from saved searches" : "Save this search on this device";
    button.innerHTML = icon("pin") + (on ? "Saved" : "Save");
  }

  /* A pasted URL is local navigation, never a text suggestion or a history entry. */
  function pasted(text) {
    if (!/^(?:https?:\/\/|(?:www\.|music\.|m\.)?(?:youtube\.com|youtu\.be)\/)/i.test(text)) return null;
    try {
      const url = new URL(/^https?:/i.test(text) ? text : "https://" + text);
      if (!/^(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be)$/.test(url.hostname)) return {};
      const [, part, id] = url.pathname.split("/");
      const video = url.hostname.endsWith("youtu.be") ? part : ["shorts", "embed", "live"].includes(part) ? id : url.searchParams.get("v");
      const list = url.searchParams.get("list");
      if (/^[\w-]{11}$/.test(video || "")) return { video };
      if (/^[\w-]+$/.test(list || "")) return { page: "playlist", id: list };
      if ((part === "channel" || part === "browse") && /^[\w-]+$/.test(id || "")) {
        if (id.startsWith("VL")) return { page: "playlist", id: id.slice(2) };
        return { page: id.startsWith("MPRE") ? "album" : id.startsWith("MPSP") ? "podcast" : "artist", id };
      }
    } catch { /* keep malformed URLs out of search history */ }
    return {};
  }
  function searchFor(text, kind = current(text)) {
    text = text.trim().slice(0, 300);
    hideSugg();
    if (!text) { go("search"); return; }
    const from = pasted(text);
    if (from) {
      if (!from.video && !from.page) { toast("Paste a YouTube Music song, album, playlist or artist link."); return; }
      q.value = ""; q.blur();
      if (from.page) return go(from.page, from.id);
      const account = profile();
      return attempt(async () => {
        const { tracks } = await act("get_radio", { video_id: from.video, limit: 1 }, "Opening the link");
        if (profile() !== account) return;
        const exact = tracks?.find(t => t.videoId === from.video && canPlay(t));
        if (!exact) throw new Error("No playable song was found for that link.");
        play([exact], 0, exact.title);
      });
    }
    if (deviceOnly(text)) kind = "library";
    noteSearch(text, kind); q.value = text; q.blur();
    const path = destination(text, kind);
    if (path === location.hash) reload(); else location.hash = path;
  }

  /* ---------- suggestions ---------- */
  const typing = { no: 0, local: 0, remote: 0, own: null, all: null, text: "", items: [], at: -1, composing: false, waiting: 0 };
  q.maxLength = 300;
  q.enterKeyHint = "search";
  q.setAttribute("aria-autocomplete", "list");
  q.setAttribute("aria-controls", "sugg-options");
  q.setAttribute("aria-describedby", "sugg-keys");
  sugg.setAttribute("role", "region");
  sugg.setAttribute("aria-label", "Search suggestions");
  sugg.innerHTML = '<div id="sugg-options" class="scroll" role="listbox" aria-label="Suggestions"></div><div class="sugg-foot"></div>';
  finder.insertAdjacentHTML("beforeend", '<span id="sugg-keys" class="sr">Use the arrow keys to choose, Enter to open, Shift and Enter to play next, Shift and Delete to remove a saved or recent search.</span><span id="sugg-count" role="status" class="sr"></span>');
  const options = $("sugg-options"), footer = sugg.querySelector(".sugg-foot");
  function hideSugg() {
    clearTimeout(typing.local); clearTimeout(typing.remote);
    typing.no++; typing.at = -1; typing.waiting = 0;
    sugg.hidden = true;
    q.setAttribute("aria-expanded", "false"); q.removeAttribute("aria-activedescendant");
    $("sugg-count").textContent = "";
  }
  function fitSugg() {
    if (sugg.hidden) return;
    const rect = finder.getBoundingClientRect(), view = window.visualViewport;
    const width = Math.min((view?.width || innerWidth) - 24, Math.max(rect.width, 720));
    const left = Math.max(12, Math.min(rect.left, innerWidth - width - 12));
    sugg.style.width = width + "px"; sugg.style.left = left - rect.left + "px";
    sugg.style.maxHeight = Math.max(126, Math.min(638, (view?.height || innerHeight) + (view?.offsetTop || 0) - rect.bottom - 26)) + "px";
  }
  window.addEventListener("resize", fitSugg);
  window.visualViewport?.addEventListener("resize", fitSugg);
  new ResizeObserver(fitSugg).observe(finder);

  function suggestionGroups() {
    const text = typing.text, scope = current(text), own = typing.own, all = typing.all;
    const filter = trackFilter.compile(deviceOnly(text) ? plainTerms(parseQuery(text)) : text);
    const groups = [[], []], have = new Set();
    const add = (col, label, rows) => {
      const items = rows.filter(r => !have.has(r.key) && have.add(r.key));
      if (items.length) groups[col].push([label, items]);
    };
    const song = t => ({
      key: "song:" + t.videoId, song: t,
      html: `${cover({ id: t.videoId, thumb: t.thumb }, 96)}<span>${filter.mark(t.title, "title")}<small>${filter.mark(t.artists, "artists")}${t.available === false ? " · Unavailable" : ""}</small></span>${t.in?.length ? `<em class="home-of" title="${esc(t.in.join(", "))}">${esc(t.in[0])}</em>` : ""}`,
    });
    const thing = c => ({
      key: c.kind + ":" + c.id, card: c, round: c.kind === "artist" || c.kind === "user",
      html: `${cover(c, 96)}<span>${filter.mark(c.title)}<small>${esc(c.subtitle || cardNames[c.kind])}</small></span>`,
    });
    const line = (value, source = "", kind = scope) => ({
      key: "query:" + kind + ":" + fold(value), text: value, source, kind,
      html: `${icon(source === "pin" ? "pin" : source ? "refresh" : "search")}<span>${filter.mark(value)}${source === "pin" || (source === "recent" && kind !== "all") ? `<small>${esc(names[kind])}</small>` : ""}</span>
        ${source ? `<span aria-hidden="true" class="sugg-remove" data-forget title="${source === "pin" ? "Unsave this search" : source === "remote" ? "Remove from YouTube Music history" : "Remove from recent searches"}">${icon("x")}</span>` : ""}`,
    });
    const fitsText = s => !text || fold(s).includes(fold(text));
    const inScope = p => fitsText(p.text) && (scope === "all" || scope === p.kind);
    const saved = pins().filter(inScope), recent = historyList().filter(inScope);
    if (!text) {
      add(0, "Saved searches", saved.slice(0, 6).map(p => line(p.text, "pin", p.kind)));
      add(saved.length ? 1 : 0, "Recent searches", recent.slice(0, 6).map(s => line(s.text, "recent", s.kind)));
      if (!saved.length && !recent.length) {
        add(0, "Narrow your search", examples.slice(0, 3).map(([value, label]) => ({
          key: value, template: value, html: `${icon("search")}<span>${esc(label)}<small>${esc(value)}</small></span>`,
        })));
      }
      return groups;
    }
    const local = own?.tracks || [];
    add(0, "In your music", local.slice(0, all?.songs?.length ? 3 : 6).map(song));
    add(0, scope === "all" ? "Songs and videos" : names[scope], (all?.songs || []).map(song));
    add(1, "Your playlists", (own?.playlists || []).slice(0, 3).map(thing));
    add(1, scope === "all" ? "Artists, albums and playlists" : names[scope], (all?.cards || []).map(thing));
    add(1, "Saved", saved.slice(0, 2).map(p => line(p.text, "pin", p.kind)));
    add(1, "Recent", recent.slice(0, 2).map(s => line(s.text, "recent", s.kind)));
    add(1, "Suggestions", (all?.suggestions || []).map(s => line(s.text, s.past ? "remote" : "")));
    return groups;
  }
  function choose(n) {
    typing.at = n;
    for (const el of options.querySelectorAll("[role=option]")) el.setAttribute("aria-selected", String(+el.dataset.n === n));
    const el = n >= 0 && $("sg-" + n);
    if (el) {
      q.setAttribute("aria-activedescendant", el.id);
      el.scrollIntoView({ block: "nearest" });
    } else q.removeAttribute("aria-activedescendant");
    const row = typing.items[n], hint = $("sugg-hint");
    if (hint) hint.textContent = row?.song ? "Shift + Enter to play next" : row?.source ? "Shift + Delete to remove" : row?.text ? "Right arrow to fill" : "↑ ↓ to choose";
  }
  function drawSugg() {
    if (document.activeElement !== q && !sugg.contains(document.activeElement)) return;
    const before = typing.items[typing.at]?.key, columns = suggestionGroups();
    const focus = document.activeElement?.dataset?.suggAction;
    typing.items = [];
    const group = ([title, rows]) => `<div role="group" aria-label="${esc(title)}"><h3 aria-hidden="true">${esc(title)}</h3>${rows.map(r => {
      const n = typing.items.push(r) - 1;
      return `<div role="option" id="sg-${n}" data-n="${n}" class="${r.round ? "is-round" : ""}" aria-selected="false">${r.html}</div>`;
    }).join("")}</div>`;
    const active = columns.filter(c => c.length);
    options.classList.toggle("sugg-in", active.length > 1);
    options.innerHTML = active.map(c => `<div role="presentation">${c.map(group).join("")}</div>`).join("");
    options.hidden = !active.length;
    const pending = typing.waiting > 0;
    const status = pending ? "Searching…" : typing.items.length ? "" : current(typing.text) === "uploads" ? "Press Enter to search your uploads." : "Press Enter for full results.";
    $("sugg-count").textContent = pending ? "" : typing.items.length ? plural(typing.items.length, "suggestion") : status;
    footer.innerHTML = `<button type="button" data-sugg-action="tools">${icon("tools")}Search tools</button>
      <span class="sugg-state${pending ? " pending" : ""}">${status}</span><span id="sugg-hint" ${status ? "hidden" : ""}></span>
      ${typing.text ? `<button type="submit" data-sugg-action="search">${icon("search")}${current(typing.text) === "all" ? "Search" : esc(names[current(typing.text)])}</button>` :
        `<button type="button" data-sugg-action="describe">${icon("oracle")}Describe it</button>`}`;
    sugg.hidden = false; q.setAttribute("aria-expanded", "true"); fitSugg();
    if (focus) footer.querySelector(`[data-sugg-action="${focus}"]`)?.focus({ preventScroll: true });
    choose(before ? typing.items.findIndex(r => r.key === before) : -1);
  }
  function refreshSuggestions() {
    if (typing.composing) return;
    const text = q.value.trim(), scope = current(text), no = ++typing.no, account = profile();
    clearTimeout(typing.local); clearTimeout(typing.remote);
    Object.assign(typing, { text, account, at: -1, own: null, all: null, waiting: 0 });
    options.scrollTop = 0;
    if (pasted(text)) return hideSugg();
    if (text && scope !== "uploads") {
      const get = (key, action, args) => {
        typing.waiting++;
        return async () => {
          if (typing.no !== no) return;
          if (profile() !== account) return hideSugg();
          try {
            const data = await act(action, args);
            if (typing.no === no && profile() === account) typing[key] = data;
          } catch { /* Enter still works if a suggestion source is unavailable */ }
          finally {
            if (typing.no === no) {
              if (profile() !== account) hideSugg();
              else { typing.waiting--; drawSugg(); }
            }
          }
        };
      };
      if (scope === "all" || scope === "library") typing.local = setTimeout(get("own", "search_library", { query: text, limit: 8 }), 40);
      if (scope !== "library") typing.remote = setTimeout(get("all", "peek", { query: text, type: scope }), 230);
    }
    drawSugg();
  }
  function fillTemplate(value) {
    q.value = value; q.focus(); refreshSuggestions();
    const quoted = value.match(/"([^"]+)"/);
    if (quoted) q.setSelectionRange(quoted.index + 1, quoted.index + 1 + quoted[1].length);
    else q.select();
  }
  function openRow(row, later) {
    if (typing.account !== profile()) return hideSugg();
    if (row.template) return fillTemplate(row.template);
    if (row.text) return searchFor(row.text, row.kind);
    if (typing.text) noteSearch(typing.text);
    hideSugg(); q.blur();
    if (row.card) { location.hash = cardLink(row.card); return; }
    if (!canPlay(row.song)) return toast("This track is unavailable.");
    if (later) { enqueue([row.song], "next"); toast(`${row.song.title} plays next.`); }
    else playSong(row.song);
  }
  async function removeSuggestion(row) {
    if (typing.account !== profile()) return hideSugg();
    if (row.source === "remote") {
      const no = pageNo;
      hideSugg();
      if (await sure("Remove from YouTube Music?", row.text, "Remove")) {
        await attempt(() => act("forget_search", { text: row.text }), "Removed from YouTube Music history.");
      }
      if (no === pageNo) { q.focus(); refreshSuggestions(); }
      return;
    }
    if (row.source === "pin") saveSearch(row.text, row.kind);
    if (row.source === "recent") persist("searches", historyList().filter(s => !same(s.text, row.text) || s.kind !== row.kind));
    if (state.page.name === "search" && !state.page.id && !state.page.extra) drawHistory();
    drawSugg();
  }
  q.addEventListener("compositionstart", () => { typing.composing = true; hideSugg(); });
  q.addEventListener("compositionend", () => { typing.composing = false; refreshSuggestions(); });
  q.oninput = refreshSuggestions;
  q.onfocus = () => { if (!q.value.trim() || state.page.name !== "search") refreshSuggestions(); };
  q.onclick = () => { if (sugg.hidden) refreshSuggestions(); };
  finder.addEventListener("focusout", () => setTimeout(() => { if (!finder.contains(document.activeElement)) hideSugg(); }, 0));
  document.addEventListener("pointerdown", e => { if (!sugg.hidden && !finder.contains(e.target)) hideSugg(); }, true);
  q.onkeydown = e => {
    if (typing.composing || e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      if (!sugg.hidden) hideSugg(); else q.blur();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (sugg.hidden) refreshSuggestions();
      const n = typing.items.length, d = e.key === "ArrowDown" ? 1 : -1;
      if (n && !sugg.hidden) choose(typing.at < 0 ? (d > 0 ? 0 : n - 1) : (typing.at + d + n) % n);
      return;
    }
    const row = !sugg.hidden && typing.items[typing.at];
    if (!row) return;
    if (e.key === "Enter") { e.preventDefault(); openRow(row, e.shiftKey); }
    if (e.key === "Delete" && e.shiftKey && row.source) { e.preventDefault(); removeSuggestion(row); }
    if (e.key === "ArrowRight" && row.text && q.selectionStart === q.value.length) {
      e.preventDefault(); q.value = row.text; refreshSuggestions();
    }
  };
  options.onpointerdown = e => { if (e.target.closest("[role=option]")) e.preventDefault(); };
  options.onclick = e => {
    const el = e.target.closest("[data-n]"), row = el && typing.items[el.dataset.n];
    if (!row) return;
    if (e.target.closest("[data-forget]")) return removeSuggestion(row);
    openRow(row, e.shiftKey);
  };
  footer.onclick = e => {
    const action = e.target.closest("button")?.dataset.suggAction;
    if (action === "search" || !action) return;
    hideSugg(); q.blur();
    if (action === "describe") location.hash = destination("", "describe");
    else if (location.hash === "#/search") { stage.scrollTop = 0; stage.focus(); }
    else go("search");
  };
  footer.onkeydown = e => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); q.focus(); hideSugg(); }
  };
  finder.onsubmit = e => { e.preventDefault(); if (!typing.composing) searchFor(q.value); };

  /* ---------- saved queries and the filter builder ---------- */
  const examples = [
    ['artist:"Casa Azul"', "Songs by an artist"], ['album:"Midnight Club"', "Tracks from an album"],
    ['title:"Northern Lights"', "Words in a title"], ['"late summer"', "Keep words together"],
    ['rain -live -remix', "Leave out versions"], ['rain -"piano version"', "Exclude a whole phrase"],
    ['in:"Road trip" is:unplayed', "Unplayed in a cached playlist"], ['is:bookmark is:later', "Bookmarked and saved for later"],
  ];
  function drawHistory() {
    const host = $("search-history");
    if (!host) return;
    const saved = pins(), recent = historyList(), remember = store.get("rememberSearches", true), account = profile();
    const section = (title, rows, pin) => `<section><header class="search-line"><h2>${title}</h2>${!pin && rows.length ? '<button class="search-text" data-clear>Clear</button>' : ""}</header>
      ${rows.length ? rows.map((entry, i) => {
        const { text, kind } = entry;
        return `<div class="search-memory"><a href="${destination(text, kind)}">${icon(pin ? "pin" : "refresh")}<span>${esc(text)}</span>${kind !== "all" ? `<small>${esc(names[kind])}</small>` : ""}</a>
          <button type="button" class="icon-btn" data-remove="${pin ? "pin" : "recent"}" data-index="${i}" aria-label="${pin ? "Unsave" : "Forget"} ${esc(text)}">${icon("x")}</button></div>`;
      }).join("") : `<p>${pin ? "Save a search from its results to keep it here." : remember ? "Recent searches will appear here." : "Recent searches are paused."}</p>`}</section>`;
    host.innerHTML = `<div class="search-columns">${section("Saved searches", saved, true)}${section("Recent searches", recent, false)}</div>
      <label class="search-check"><input type="checkbox" id="remember-searches" ${remember ? "checked" : ""}>Keep recent searches on this device</label>`;
    host.onclick = e => {
      if (profile() !== account) return drawHistory();
      if (e.target.closest("[data-clear]")) {
        persist("searches", []); drawHistory();
        toast("Recent searches cleared.", "Undo", () => {
          if (profile() !== account) return;
          const now = historyList();
          persist("searches", [...now, ...recent.filter(s => !now.some(x => x.kind === s.kind && same(s.text, x.text)))].slice(0, 12));
          drawHistory();
        });
        return;
      }
      const button = e.target.closest("[data-remove]");
      if (!button) return;
      const i = +button.dataset.index, pin = button.dataset.remove === "pin";
      if (pin) saveSearch(saved[i].text, saved[i].kind);
      else persist("searches", recent.filter((_, n) => n !== i));
      drawHistory();
      const rest = host.querySelectorAll(`[data-remove="${pin ? "pin" : "recent"}"]`);
      (rest[Math.min(i, rest.length - 1)] || $("remember-searches")).focus({ preventScroll: true });
    };
    $("remember-searches").onchange = e => {
      store.set("rememberSearches", e.target.checked); drawHistory();
      $("remember-searches").focus({ preventScroll: true });
    };
  }
  function showTools() {
    stage.innerHTML = `<div class="page search-page search-start">
      <header class="search-heading"><h1>Search</h1><a class="btn quiet" href="#/search//describe">${icon("oracle")}Describe it</a></header>
      <p class="sub">Search by song, artist or album. You can also paste a YouTube Music link.</p>
      <div class="search-start-actions"><button class="btn flood" id="search-now">${icon("search")}Start typing</button>${filterButton(0)}</div>
      <div id="search-builder" hidden></div>
      <section class="device-start" aria-labelledby="device-music">
        <header class="search-line"><h2 id="device-music">On this device</h2></header>
        <p>Search your saves and cached playlists. Play counts come from listening in Moresic.</p>
        <div class="device-links">${Object.entries(localFlags).map(([key, label]) =>
          `<a class="chip" href="${destination("is:" + key, "library")}" data-local-search="${key}">${label}</a>`).join("")}</div>
      </section>
      <div id="search-history"></div>
      <section class="search-examples"><header class="search-line"><h2>Search filters</h2></header>
        <p>Choose an example to edit it in the search bar. You can combine filters in one search.</p>
        <div class="search-columns">${examples.map(([value, label], i) => `<button data-example="${i}"><span>${esc(label)}</span><code>${esc(value)}</code>${icon("fwd")}</button>`).join("")}</div>
      </section></div>`;
    $("search-now").onclick = () => q.focus();
    stage.querySelectorAll("[data-local-search]").forEach(link => {
      link.onclick = () => noteSearch("is:" + link.dataset.localSearch, "library");
    });
    stage.querySelectorAll("[data-example]").forEach(b => { b.onclick = () => fillTemplate(examples[b.dataset.example][0]); });
    drawHistory(); setupFilters(parseQuery(""));
  }
  const plainTerms = parts => parts.terms.join(" ");
  const quote = value => `"${value.replace(/"/g, "").trim()}"`;
  function expression(parts) {
    return [plainTerms(parts), ...["artist", "album", "title"].filter(k => parts[k]).map(k => k + ":" + quote(parts[k])),
      parts.playlist ? "in:" + quote(parts.playlist) : "", ...(parts.states || []).map(key => "is:" + key),
      ...parts.exclude.filter(Boolean).map(value => "-" + (/\s/.test(value) ? quote(value) : value))].filter(Boolean).join(" ");
  }
  const filterButton = n => `<button class="btn quiet" id="search-filters" aria-controls="search-builder" aria-expanded="false">${icon("tools")}Filters${n ? ` <span>${n}</span>` : ""}</button>`;
  function setupFilters(parts) {
    const builder = $("search-builder"), button = $("search-filters");
    const fields = [
      ["terms", "Search terms", plainTerms(parts), "Words or quoted phrases"],
      ["artist", "Artist", parts.artist, "Artist or group"],
      ["album", "Album", parts.album, "Album name"],
      ["title", "Title", parts.title, "Words in a title"],
      ["exclude", "Exclude", parts.exclude.join(", "), "live, remix, piano version"],
    ];
    builder.innerHTML = `<form class="search-form" autocomplete="off">
      ${fields.map(([name, label, value, placeholder]) => `<label>${label}<span class="field"><input type="text" maxlength="300" name="${name}" placeholder="${placeholder}" value="${esc(value)}"></span></label>`).join("")}
      <details class="device-filter"${parts.playlist || parts.states.length ? " open" : ""}>
        <summary>On this device</summary>
        <p>Each selected condition must match. Choose one to search only songs saved or played here.</p>
        <label>Cached playlist<span class="field"><input name="playlist" maxlength="240" placeholder="Playlist name" value="${esc(parts.playlist)}"></span></label>
        <div>${Object.entries(localFlags).map(([key, label]) => `<label class="search-check"><input type="checkbox" name="local" value="${key}" ${parts.states.includes(key) ? "checked" : ""}>${label}</label>`).join("")}</div>
      </details>
      <div class="row"><button type="submit" class="btn flood">${icon("search")}Search</button><button type="button" class="search-text" data-reset>Clear filters</button></div>
      <p role="alert" class="warn" hidden></p></form>`;
    const form = builder.querySelector("form"), terms = form.elements.terms;
    function toggle(open) {
      builder.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      if (open) terms.focus(); else button.focus({ preventScroll: true });
    }
    button.onclick = () => toggle(builder.hidden);
    form.onkeydown = e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); toggle(false); }
    };
    form.querySelector("[data-reset]").onclick = () => {
      for (const k of ["artist", "album", "title", "exclude", "playlist"]) form.elements[k].value = "";
      for (const box of form.querySelectorAll('input[name="local"]')) box.checked = false;
      form.querySelector(".warn").hidden = true; terms.focus();
    };
    form.onsubmit = e => {
      e.preventDefault();
      const data = new FormData(form), values = Object.fromEntries(data), states = data.getAll("local");
      if (states.includes("played") && states.includes("unplayed")) {
        const msg = form.querySelector(".warn");
        msg.hidden = false; msg.textContent = "Choose either Played here or Unplayed here.";
        form.querySelector('[value="played"]').focus(); return;
      }
      const text = expression({ terms: [values.terms.trim()], artist: values.artist.trim(), album: values.album.trim(),
        title: values.title.trim(), playlist: values.playlist.trim(), states, exclude: values.exclude.split(",").map(v => v.trim()) });
      if (!text || text.length > 300 || (!states.length && ![values.terms, values.artist, values.album, values.title, values.playlist].some(v => v.trim()))) {
        const msg = form.querySelector(".warn");
        msg.hidden = false; msg.textContent = text.length > 300 ? "Use up to 300 characters including filters." : "Enter a search term, artist, album or title.";
        terms.focus(); return;
      }
      searchFor(text);
    };
  }
  function heading(query, kind) {
    const parts = parseQuery(query), active = [];
    for (const [key, label] of [["artist", "Artist"], ["album", "Album"], ["title", "Title"]]) {
      if (parts[key]) active.push([label + " · " + parts[key], { ...parts, [key]: "" }]);
    }
    parts.exclude.forEach((x, i) => active.push(["Exclude · " + x, { ...parts, exclude: parts.exclude.filter((_, n) => n !== i) }]));
    if (parts.playlist) active.push(["In · " + parts.playlist, { ...parts, playlist: "" }]);
    parts.states.forEach((flag, i) => active.push([Object.hasOwn(localFlags, flag) ? localFlags[flag] : "is:" + flag,
      { ...parts, states: parts.states.filter((_, j) => i !== j) }]));
    const title = plainTerms(parts) || parts.title || parts.album || parts.artist || parts.playlist ||
      (Object.hasOwn(localFlags, parts.states[0]) ? localFlags[parts.states[0]] : query);
    const visible = categories.filter(([id]) => id !== "uploads" || signedIn() || kind === id);
    const common = visible.slice(0, 7), more = !common.some(([id]) => id === kind);
    stage.innerHTML = `<div class="page search-page">
      <header class="search-heading">
        <div><a class="search-kicker" href="#/search">Search</a><h1 id="title">${esc(title)}</h1></div>
        <div class="search-actions">${filterButton(active.length)}<button class="btn quiet" id="search-pin"></button></div>
      </header>
      ${active.length ? `<div class="search-filters">${active.map(([label], i) => `<button data-filter="${i}" aria-label="Remove ${esc(label)}">${esc(label)}${icon("x")}</button>`).join("")}</div>` : ""}
      <div id="search-builder" hidden></div>
      <nav class="search-scopes" aria-label="Search categories">
        <div>${common.map(([id, label]) => `<a class="search-scope" href="${destination(query, id)}" ${kind === id ? 'aria-current="page"' : ""}>${esc(label)}</a>`).join("")}</div>
        <select id="search-category" aria-label="All search categories" class="${more ? "active" : ""}">
          <option disabled value="" ${more ? "" : "selected"}>More</option>
          ${visible.map(([id, label]) => `<option value="${id}" ${more && id === kind ? "selected" : ""}>${esc(label)}</option>`).join("")}
        </select>
      </nav>
      <div id="search-progress" role="status" aria-atomic="true" tabindex="-1"></div>
      <div id="search-local"></div>
      <div id="search-results"></div></div>`;
    setupFilters(parts); updatePin();
    $("search-pin").onclick = () => saveSearch(query, kind);
    if (deviceOnly(query)) {
      const scopes = stage.querySelector(".search-scopes");
      scopes.outerHTML = `<p class="device-note">${icon("info")}Only songs saved, cached or played on this device. Play counts come from Moresic.</p>`;
    } else {
      $("search-category").onchange = e => { location.hash = destination(query, e.target.value); };
    }
    stage.querySelectorAll("[data-filter]").forEach(b => { b.onclick = () => searchFor(expression(active[b.dataset.filter][1])); });
    const scope = stage.querySelector('.search-scope[aria-current="page"]');
    if (scope) {
      const strip = scope.parentElement;
      // Either sidebar can change the available space without a window resize.
      new ResizeObserver((_, observer) => {
        if (!strip.isConnected) return observer.disconnect();
        if (scope.offsetLeft < strip.scrollLeft || scope.offsetLeft + scope.offsetWidth > strip.scrollLeft + strip.clientWidth - 16)
          strip.scrollLeft = scope.offsetLeft - (strip.clientWidth - scope.offsetWidth) / 2;
      }).observe(strip);
    }
  }

  /* ---------- results ---------- */
  const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const seeAll = (query, kind) => `<a class="search-more" href="${destination(query, kind)}" aria-label="See all ${esc(names[kind].toLowerCase())}">See all${icon("fwd")}</a>`;
  function bestHit(item) {
    const song = isSong(item), id = song ? item.videoId : item.id, round = ["artist", "user"].includes(item.kind);
    const type = song ? item.episode ? "Episode" : item.video ? "Video" : "Song" : item.releaseType || cardNames[item.kind];
    const title = song ? `<button class="search-title" aria-label="Play ${esc(item.title)}" ${canPlay(item) ? "" : "disabled"}>${esc(item.title)}</button>` :
      `<a class="search-title" href="${cardLink(item)}">${esc(item.title)}</a>`;
    return `<article class="best${round ? " round" : ""}" style="--c:${colour(id)}" data-k="${keep(item)}">
      <div class="search-art">${cover({ id, thumb: item.thumb }, 380)}</div>
      <div class="search-top-info"><span>Top result · ${esc(type)}</span><h2>${title}</h2>
        <p>${song ? people(item) : esc(item.releaseType ? [item.artists, item.year].filter(Boolean).join(" · ") : item.subtitle)}${item.available === false ? " · Unavailable" : ""}</p>
        <div class="row">${item.kind !== "user" && (!song || canPlay(item)) ? `<button class="btn flood" data-play>${icon("play")}Play</button>` : ""}
          <button class="icon-btn" data-more aria-label="More for ${esc(item.title)}">${icon("dots")}</button>
        </div>
      </div></article>`;
  }
  function empty(query) {
    if (deviceOnly(query)) {
      const parts = parseQuery(query);
      const message = parts.states.some(key => !Object.hasOwn(localFlags, key))
        ? "Use is:later, is:bookmark, is:queue, is:liked, is:played or is:unplayed."
        : parts.playlist ? "Check the playlist name and open it once to cache the songs." : "Try removing a filter or saving a song first.";
      return `<div class="empty search-empty"><b>No matches on this device</b>${message}<div class="row"><button class="btn quiet" data-edit>Edit search</button></div></div>`;
    }
    return `<div class="empty search-empty"><b>No matches</b>
      Try fewer words, remove a filter or describe what you remember.
      <div class="row">
        <button class="btn quiet" data-edit>Edit search</button>
        <a href="${destination(query, "describe")}" class="btn quiet">${icon("oracle")}Describe it with AI</a>
      </div></div>`;
  }
  function notice(message) {
    const signIn = /sign in|sign-in|expired/i.test(message) ? '<a class="search-text" href="#/settings">Sign in</a>' : "";
    return `<div class="search-notice">${icon("info")}<span>${esc(message)}</span>${signIn}<button data-retry class="search-text">Retry</button></div>`;
  }
  function renderList(host, items, kind, source, prefs = {}, paging = null) {
    const tracks = items.filter(isSong), cards = items.filter(x => !isSong(x));
    const noun = kind === "episodes" ? "episode" : kind === "videos" ? "video" : "song";
    const options = [["", "Relevance"], ["title", "Title A–Z"], ["titleDesc", "Title Z–A"]];
    if (tracks.length) options.push(["artist", "Artist A–Z"], ["album", "Album A–Z"]);
    if (tracks.some(t => Number.isInteger(t.localPlays))) options.push(["played", "Most played here"], ["fewest", "Least played here"]);
    const timed = tracks.some(t => t.seconds > 0);
    const formats = kind === "albums" ? [...new Set(cards.map(c => c.releaseType).filter(Boolean))] : [];
    if (timed) options.push(["short", "Shortest first"], ["long", "Longest first"]);
    const checkboxes = [
      ["liked", "Liked only", t => t.like === "LIKE"],
      ["clean", "Hide explicit", t => !t.explicit],
      ["playable", "Playable only", canPlay],
    ].filter(([, , test]) => tracks.some(test) && tracks.some(t => !test(t)));
    const fields = items.length > 1;
    host.innerHTML = `<div class="search-list${kind === "albums" ? " search-releases" : ""}">
      <div class="search-list-top">
        ${tracks.length ? `<button class="btn flood" id="all">${icon("play")}Play</button><button class="btn quiet" id="mix">${icon("shuffle")}Shuffle</button>` : ""}
        <span role="status" aria-live="polite" id="search-tally"></span>
        ${paging?.next ? '<button class="search-text" id="local-more" aria-controls="hits">Load more</button>' : ""}
        ${fields ? `<select id="search-sort" aria-label="Sort results">${options.map(([key, text]) => `<option value="${key}">${text}</option>`).join("")}</select>` : ""}
      </div>
      ${fields ? `<div class="search-list-filters">
        <label class="field">${icon("search")}<input type="search" id="search-within" aria-label="Filter these results" placeholder="${formats.length > 1 ? "Filter results" : "Filter these results"}" autocomplete="off"></label>
        ${formats.length > 1 ? `<select id="search-format" aria-label="Release type"><option value="">All releases</option>${formats.map(f => `<option value="${esc(f)}">${esc(f)}</option>`).join("")}</select>` : ""}
        ${timed ? `<select aria-label="Duration" id="search-duration"><option value="">Any length</option><option value="short">Under 3 min</option><option value="mid">3–5 min</option><option value="long">Over 5 min</option></select>` : ""}
        ${checkboxes.map(([key, label]) => `<label class="search-check"><input type="checkbox" id="search-${key}">${label}</label>`).join("")}
        <button class="search-text" data-clear hidden>Reset</button>
      </div>` : ""}
      <div id="search-groups"></div><div id="hits"></div>
      <div class="empty search-empty" id="filter-empty" hidden><b>No results match these filters</b><button class="btn quiet" data-clear>Reset filters</button></div></div>`;
    const sort = $("search-sort"), term = $("search-within"), duration = $("search-duration");
    const input = { sort, term, duration, format: $("search-format"), ...Object.fromEntries(checkboxes.map(([key]) => [key, $("search-" + key)])) };
    if (!formats.includes(prefs.format)) delete prefs.format;
    let list = null, playable = [];
    const durationMatch = t => {
      switch (prefs.duration) {
        case "short": return t.seconds > 0 && t.seconds < 180;
        case "mid": return t.seconds >= 180 && t.seconds <= 300;
        case "long": return t.seconds > 300;
        default: return true;
      }
    };
    const sorted = list => {
      const key = prefs.sort;
      if (!key) return list;
      const text = t => key === "artist" ? t.artists : key === "album" ? t.album : t.title;
      return list.sort((a, b) => {
        if (key === "played" || key === "fewest") return ((a.localPlays || 0) - (b.localPlays || 0)) * (key === "fewest" ? 1 : -1);
        if (key === "short" || key === "long") {
          if (!a.seconds || !b.seconds) return Number(!!b.seconds) - Number(!!a.seconds);
          return (a.seconds - b.seconds) * (key === "short" ? 1 : -1);
        }
        if (!text(a) || !text(b)) return Number(!!text(b)) - Number(!!text(a));
        return byName.compare(text(a), text(b)) * (key === "titleDesc" ? -1 : 1);
      });
    };
    function draw() {
      const selected = new Set(list?.chosen().map(t => t.videoId));
      if (list) {
        const i = lists.indexOf(list); if (i >= 0) lists.splice(i, 1);
        state.list = list = null; drawPicked(null);
      }
      const filter = trackFilter.compile(prefs.term);
      const matches = item => filter.matches(item);
      const onlyTracks = prefs.duration || checkboxes.some(([k]) => prefs[k]);
      const visible = sorted(tracks.filter(t => matches(t) && durationMatch(t) && checkboxes.every(([k, , test]) => !prefs[k] || test(t))));
      const groups = onlyTracks ? [] : sorted(cards.filter(c => (!prefs.format || c.releaseType === prefs.format) && matches(c)));
      const total = visible.length + groups.length;
      playable = visible.filter(canPlay);
      if (tracks.length) { $("all").disabled = !playable.length; $("mix").disabled = playable.length < 2; }
      $("filter-empty").hidden = total > 0;
      const tally = plural(total, cards.length ? "result" : noun);
      $("search-tally").textContent = total < items.length ? `${fmt(total)} of ${plural(items.length, cards.length ? "result" : noun)}` : tally;
      if (fields) host.querySelector(".search-list-filters [data-clear]").hidden = !Object.values(prefs).some(Boolean);
      $("search-groups").innerHTML = groups.length ? grid(groups) : "";
      const hits = $("hits"); hits.replaceChildren(); hits.hidden = !visible.length;
      if (visible.length) {
        list = state.list = new TrackList(hits, visible, { source, kind: kind === "uploads" ? "uploads" : "" });
        visible.forEach((t, i) => { if (selected.has(t.videoId)) list.on.add(i); });
        if (list.on.size) { list.draw(true); drawPicked(list); }
      }
    }
    function sync() {
      for (const [key, el] of Object.entries(input)) {
        if (!el) continue;
        if (el.type === "checkbox") el.checked = !!prefs[key]; else el.value = prefs[key] || "";
      }
      draw();
    }
    for (const [key, el] of Object.entries(input)) {
      if (el) el.oninput = () => { prefs[key] = el.type === "checkbox" ? el.checked : el.value; draw(); };
    }
    host.querySelectorAll("[data-clear]").forEach(b => { b.onclick = () => {
      for (const key of Object.keys(prefs)) delete prefs[key];
      sync(); term?.focus({ preventScroll: true });
    }; });
    if (tracks.length) {
      $("all").onclick = () => play(playable, 0, source);
      $("mix").onclick = () => playShuffled(playable, source);
    }
    const more = host.querySelector("#local-more");
    if (more) {
      const no = pageNo, account = profile();
      let offset = paging.next;
      more.onclick = async () => {
        more.disabled = true; more.textContent = "Loading…";
        try {
          const page = await act("search_library", { query: paging.query, limit: 200, offset });
          if (no !== pageNo || account !== profile() || !more.isConnected) return;
          if (paging.revision !== page.revision) {
            toast("Your music changed. The search has been refreshed.");
            return reload();
          }
          tracks.push(...page.tracks); items.push(...page.tracks);
          draw();
          if (page.next > offset) offset = page.next;
          else {
            more.remove();
            (sort || term)?.focus({ preventScroll: true });
          }
        } catch (e) {
          if (no === pageNo && account === profile()) toast(e.message || "Couldn’t load more songs.");
        } finally { more.disabled = false; more.textContent = "Load more"; }
      };
    }
    sync();
  }

  function localSection(query, tracks, playlists = []) {
    return shelf({ title: "In your music", items: tracks.slice(0, 8) }, seeAll(query, "library")) +
      shelf({ title: "Your playlists", items: playlists.slice(0, 5) }, seeAll(query, "library"));
  }
  function drawAll(host, data, query, local, prefs) {
    const first = data.top;
    const other = item => isSong(item) ? item.videoId !== first?.videoId : item.kind !== first?.kind || item.id !== first?.id;
    const tracks = (data.songs || []).filter(other), beside = first ? tracks.slice(0, 3) : [];
    const featured = new Set([first?.videoId, ...beside.map(t => t.videoId)]);
    const mine = (local?.tracks || data.mine || []).filter(t => !featured.has(t.videoId)).slice(0, 8);
    const own = (local?.playlists || []).filter(other).slice(0, 5);
    const rest = tracks.slice(beside.length).filter(t => !mine.some(x => t.videoId === x.videoId));
    const preview = first ? `<div class="top-hit${beside.length ? "" : " solo"}">${bestHit(first)}
      ${beside.length ? `<div class="search-side"><header class="search-line"><h2>Songs</h2>${seeAll(query, "songs")}</header>${beside.map(t => shortRow(t)).join("")}</div>` : ""}</div>` : "";
    const shelves = ["artists", "albums", "playlists", "videos", "podcasts", "episodes", "profiles"].map(kind => {
      const items = (data[kind] || []).filter(other).filter(item => kind !== "playlists" || !own.some(p => p.id === item.id));
      return shelf({ title: names[kind], items: items.slice(0, 12) }, seeAll(query, kind));
    }).join("");
    const ownShelf = localSection(query, mine, own);
    const any = preview || shelves || ownShelf || rest.length;
    host.innerHTML = preview + '<div class="search-device-shelf">' + ownShelf + "</div>" + shelves +
      (rest.length ? `<section class="shelf"><header class="search-line"><h2>${first ? "More songs" : "Songs"}</h2>${seeAll(query, "songs")}</header><div id="search-rest"></div></section>` : "") +
      (any || data.partial?.length ? "" : empty(query));
    if (rest.length) renderList($("search-rest"), rest, "songs", `Search · ${query}`, prefs);
    // A late device response or collection write should not replace the other results.
    host.updateDeviceShelf = updated => {
      const shelf = host.querySelector(".search-device-shelf");
      const elsewhere = new Set([...featured, ...rest.map(t => t.videoId)]);
      shelf.innerHTML = localSection(query, (updated.tracks || []).filter(t => !elsewhere.has(t.videoId)), (updated.playlists || []).filter(other));
      if (shelf.childElementCount) host.querySelector(":scope > .search-empty")?.remove();
    };
  }
  let localRevision = 0, localTimer;
  document.addEventListener("collectionchange", e => {
    if (e.detail?.kind === "pin") return;
    localRevision++;
    clearTimeout(localTimer);
    const no = pageNo, account = profile();
    localTimer = setTimeout(() => {
      if (no !== pageNo || account !== profile()) return;
      if (!sugg.hidden && current(typing.text) === "library") refreshSuggestions();
      if (state.page.name !== "search" || !state.page.id) return;
      if (current() === "library") reload();
      else $("search-results")?.refreshDeviceShelf?.().catch(() => {});
    }, 75);
  });
  // Keep timings local to DevTools. Never put a query, result or profile in the trace.
  function measure(phase, start, detail) {
    const name = "moresic.search." + phase;
    if (performance.getEntriesByName(name, "measure").length >= 100) performance.clearMeasures(name);
    performance.measure(name, { start, detail });
  }
  function measureRender(start, detail, active) {
    measure("render", start, detail);
    // Include scheduling and layout in a separate estimate through the next frame.
    if (!document.hidden) requestAnimationFrame(() => setTimeout(() => {
      if (active() && !document.hidden) measure("frame", start, detail);
    }, 0));
  }
  async function request(name, args, category, fresh = false, controller = new AbortController()) {
    const start = performance.now(), detail = { category, fresh };
    const timeout = setTimeout(() => controller.abort(new Error("The request timed out.")), 15000);
    try {
      const data = await api("/api/do/" + name, args, fresh ? { "X-Fresh": "1" } : {}, {
        signal: controller.signal,
        onResponse(response) {
          const headersMs = performance.now() - start;
          detail.headersMs = headersMs;
          const timing = response.headers.get("Server-Timing") || "";
          const server = /server;dur=([\d.]+)/.exec(timing), provider = /provider;dur=([\d.]+)/.exec(timing);
          detail.status = response.status;
          detail.serverMs = server ? +server[1] : null;
          detail.providerMs = provider ? +provider[1] : null;
          detail.cache = /page;desc="(\w+)"/.exec(timing)?.[1];
          // Time to response headers minus service work estimates browser/loopback overhead.
          detail.networkMs = server ? Math.max(0, headersMs - detail.serverMs) : null;
        },
      });
      const items = name === "search_library" ? data?.tracks : name === "search" ? data?.songs : data?.results;
      if (!Array.isArray(items)) throw new Error("The response was incomplete. Please try again.");
      return data;
    } finally {
      clearTimeout(timeout);
      detail.aborted = controller.signal.aborted;
      measure("request", start, detail);
    }
  }

  function showSearch(query, kind) {
    if (kind === "describe") { q.value = ""; return showDescribe(query); }
    q.value = query;
    if (!query.trim()) return showTools();
    if (deviceOnly(query)) kind = "library";
    if (!Object.hasOwn(names, kind)) kind = "all";
    const carry = $("search-results")?.devicePreview;
    heading(query, kind);
    const no = pageNo, account = profile(), prefs = {};
    const host = $("search-results"), preview = $("search-local"), progress = $("search-progress");
    const active = () => no === pageNo && account === profile() && host.isConnected;
    const uploads = kind === "uploads", library = kind === "library";
    const label = kind === "all" ? "the catalog" : library ? "your music" : names[kind].toLowerCase();
    const action = library ? "search_library" : kind === "all" ? "search" : "search_music";
    const args = library ? { query, limit: 200 } : kind === "all" ? { query }
      : { query, type: uploads ? "all" : kind, scope: uploads ? "uploads" : "catalog", limit: 80 };
    let local, previous, pending;
    async function loadLocal(reuse) {
      const revision = localRevision;
      // Share only the previous tab's request for this exact search and profile.
      const reply = reuse?.query === query && reuse.account === account && reuse.revision === revision && reuse.kind !== kind
        ? reuse.reply : request("search_library", { query, limit: 12 }, "library").catch(() => null);
      host.devicePreview = { query, account, revision, kind, reply };
      const data = await reply;
      if (!active() || revision !== localRevision) return;
      if (!data) { host.devicePreview = null; return; }
      local = data;
      if (preview.hidden) return;
      const start = performance.now();
      if (host.updateDeviceShelf) host.updateDeviceShelf(data);
      else preview.innerHTML = localSection(query, data.tracks, data.playlists);
      measureRender(start, { category: "library", preview: true }, active);
    }
    // Keep device matches usable while the provider is slow, on errors and through retries.
    if (!library && !uploads) {
      host.refreshDeviceShelf = loadLocal;
      loadLocal(carry);
    }
    function draw(data) {
      if (kind === "all") {
        preview.replaceChildren();
        drawAll(host, data, query, local, prefs);
      } else {
        const items = library ? [...(data.tracks || []), ...(data.playlists || [])] : data.results || [];
        if (items.length) renderList(host, items, kind, `Search · ${query}`, prefs, library ? data : null);
        else host.innerHTML = empty(query);
        if (kind === "albums") host.after(preview);
        else preview.hidden = true;
      }
    }
    async function load(fresh = false) {
      pending?.abort();
      const controller = pending = new AbortController();
      const current = () => active() && pending === controller;
      host.setAttribute("aria-busy", "true");
      progress.innerHTML = `<div class="search-notice">${icon("search")}<span>${previous ? "Updating" : "Searching"} ${esc(label)}…</span></div>`;
      const slow = setTimeout(() => {
        if (current()) progress.innerHTML = notice(`Still waiting for ${label}. This is taking longer than usual.`);
      }, 2500);
      let data;
      try {
        data = await request(action, args, kind, fresh, controller);
      } catch (e) {
        if (!current()) return;
        if (kind === "all" && !previous) {
          data = { partial: ["catalog"], error: e.message };
        } else {
          progress.innerHTML = notice(`Couldn’t load ${label}. ${e.message}${previous ? " Keeping earlier results." : ""}`);
          return;
        }
      } finally {
        clearTimeout(slow);
        if (current()) host.setAttribute("aria-busy", "false");
      }
      if (!current()) return;
      progress.replaceChildren();
      if (data.partial?.length) {
        if (previous && !previous.partial?.length) {
          progress.innerHTML = notice("Couldn’t refresh all categories. Keeping earlier results.");
          return;
        }
        progress.innerHTML = notice(data.partial.includes("catalog")
          ? `The catalog is unavailable. ${data.error || ""} Only matches on this device can be shown.` : "Some search categories couldn’t load.");
      }
      if (previous && (state.list?.on.size || JSON.stringify(data) === JSON.stringify(previous))) return;
      const start = performance.now();
      paintPage(draw, data, !!previous);
      measureRender(start, { category: kind, fresh }, current);
      previous = data;
      if (aged.has(data) && !fresh) load(true);
    }
    host.parentElement.addEventListener("click", e => {
      if (e.target.closest("[data-retry]")) {
        if (!e.detail) progress.focus({ preventScroll: true });
        load(true);
      }
      if (e.target.closest("[data-edit]")) { q.focus(); q.select(); }
    });
    load();
  }

  /* A description is sent to the configured model once. Back navigation reuses the answer. */
  const described = new Map();
  function showDescribe(text) {
    const no = pageNo, account = profile(), key = account + "\n" + text;
    stage.innerHTML = `<div class="page search-page"><a class="search-kicker" href="#/search">Search</a><h1>Describe it</h1>
      <p class="sub">Tell the DJ what you remember about the sound, a line or a scene. The AI suggests recordings to look up.</p>
      <form class="oracle" id="oracle"><label class="field">${icon("oracle")}<span class="sr">Description</span><input name="text" maxlength="500" value="${esc(text)}" placeholder="A whistled tune at the end of a western" autocomplete="off" required></label><button class="btn flood">Find it</button></form><div id="told"></div></div>`;
    $("oracle").onsubmit = e => {
      e.preventDefault();
      const t = e.target.elements.text.value.trim();
      if (t) { described.delete(account + "\n" + t); if (t === text) reload(); else go("search", t, "/describe"); }
    };
    const box = $("told");
    if (!state.status?.openai) {
      box.innerHTML = '<div class="empty search-empty"><b>Set up the AI first</b>Add your OpenAI key to search by description.<br><a class="btn quiet" href="#/settings/dj">Add a key</a></div>';
      return;
    }
    if (!text) return $("oracle").elements.text.focus();
    box.innerHTML = '<p role="status" class="sugg-state pending">Finding recordings…</p>'; window.temple?.set({ thinking: true });
    if (!described.has(key)) {
      described.set(key, act("search_by_description", { description: text }));
      if (described.size > 30) described.delete(described.keys().next().value);
    }
    described.get(key).then(d => {
      if (no !== pageNo || profile() !== account) return;
      if (d.tracks.length) renderList(box, d.tracks, "songs", text);
      else box.innerHTML = '<div class="empty search-empty"><b>No recordings found</b>Try adding a detail or describing the sound differently.</div>';
    }).catch(e => {
      described.delete(key);
      if (no === pageNo && profile() === account) box.innerHTML = `<div class="empty search-empty"><b>Couldn’t search by description</b>${esc(e.message)}</div>`;
    }).finally(() => { if (!state.chat) window.temple?.set({ thinking: false }); });
  }

  return { hideSugg, searchFor, showSearch };
})();
