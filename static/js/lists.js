"use strict";
/* Song lists, shelves of cards, their menus, selecting and dragging. */

const ROW = 62;
const lists = [];   // every TrackList on the current page
const listTop = () => document.querySelector(".bar")?.offsetHeight || 0;

function mark(text, words, field, track) {
  if (!words.length) return esc(text);
  const query = words.mark ? words : trackFilter.compile(words);
  if (field === "artists" && track?.people?.length) {
    return track.people.map(a => {
      const name = query.mark(a.name, field);
      return a.id ? `<a href="${link(track.episode ? "podcast" : "artist", a.id)}">${name}</a>` : name;
    }).join(", ");
  }
  return query.mark(text, field);
}

/* Only the rows on screen exist in the page, so 5,000 songs scroll like 50. */
class TrackList {
  constructor(host, tracks, { source = "", playlist = null, editable = false, partial = false, kind = "" } = {}) {
    Object.assign(this, { host, tracks, source, playlist, editable, partial, kind, words: [], hits: null, on: new Set(), last: -1, here: -1, range: "" });
    host.className = "tracks"; host.setAttribute("role", "list");
    this.shown = tracks.map((_, i) => i);
    host.onclick = e => this.click(e);
    host.ondblclick = e => { const i = this.rowOf(e); if (i != null && !e.target.closest("button, a")) this.play(i); };
    host.onkeydown = e => this.key(e);
    if (!host.songs) host.addEventListener("focusin", e => { const i = host.songs.rowOf(e); if (i != null) host.songs.settle(i); });
    host.songs = this;
    host.oncontextmenu = e => { const i = this.rowOf(e); if (i != null) { e.preventDefault(); trackMenu({ x: e.clientX, y: e.clientY }, this.on.has(i) ? this.chosen() : [this.tracks[i]], this); } };
    host.ondragstart = e => { const i = this.rowOf(e); if (i == null) return; const many = this.on.has(i) ? this.chosen() : [this.tracks[i]]; startDrag(e, many, { list: this, from: i }); };
    host.ondragover = e => { if (!this.canDrop()) return; e.preventDefault(); const i = this.rowOf(e); host.querySelectorAll(".above").forEach(r => r.classList.remove("above")); host.querySelector(`[data-i="${i}"]`)?.classList.add("above"); };
    host.ondrop = e => { if (!this.canDrop()) return; e.preventDefault(); const to = this.rowOf(e), from = drag.from; endDrag(); if (to != null && to !== from) this.reorder(from, to); };
    lists.push(this); this.size(); this.draw(true);
  }
  canDrop() { return this.editable && !this.partial && this.playlist !== "LM" && drag?.list === this && drag.tracks.length === 1 && this.shown.length === this.tracks.length; }
  rowOf(e) { const r = e.target.closest?.(".track"); return r ? +r.dataset.i : null; }
  chosen() { return [...this.on].sort((a, b) => a - b).map(i => this.tracks[i]); }
  play(i) { play(this.shown.map(k => this.tracks[k]), this.shown.indexOf(i), this.source); }
  size() { this.host.style.height = this.shown.length * ROW + "px"; }
  filter(text, only) {
    this.words = trackFilter.compile(text);
    this.shown = this.words.indices(this.tracks, only);
    if (this.last >= 0 && !this.shown.includes(this.last)) this.last = -1;
    this.size(); this.draw(true);
  }
  click(e) {
    const i = this.rowOf(e);
    if (i == null) return;
    const t = this.tracks[i], b = e.target.closest("[data-do]");
    if (e.target.closest("a")) return;
    if (b) return b.dataset.do === "play" ? (now()?.videoId === t.videoId ? toggle() : this.play(i)) : b.dataset.do === "more" ? trackMenu(b, this.on.has(i) ? this.chosen() : [t], this) : rate(t, b.dataset.do);
    if (e.pointerType === "touch" && !this.on.size) return this.play(i);
    if (e.shiftKey && this.last >= 0) { const a = this.shown.indexOf(this.last), z = this.shown.indexOf(i); for (let k = Math.min(a, z); k <= Math.max(a, z); k++) this.on.add(this.shown[k]); }
    else if (e.ctrlKey || e.metaKey || e.pointerType === "touch") this.on.has(i) ? this.on.delete(i) : this.on.add(i);
    else { const only = this.on.size === 1 && this.on.has(i); lists.forEach(l => { if (l.on.size) { l.on.clear(); l.draw(true); } }); if (!only) this.on.add(i); }
    this.last = i; this.draw(true); drawPicked(this);
  }
  /* One row at a time is a stop for the Tab key. The arrow keys move between rows. */
  settle(i) {
    if (this.here === i) return;
    this.here = i;
    this.host.querySelectorAll(".track").forEach(r => { r.tabIndex = +r.dataset.i === i ? 0 : -1; });
  }
  focusRow(i) {
    const at = this.shown.indexOf(i);
    if (at < 0) return;
    const y = stage.scrollTop + this.top() + at * ROW, bar = $("picked"), under = ROW + 8 + (bar.hidden ? 0 : bar.offsetHeight + 16);   // the bar of selected songs covers the last rows
    if (y < stage.scrollTop + listTop()) stage.scrollTop = y - listTop() - 4; else if (y > stage.scrollTop + stage.clientHeight - under) stage.scrollTop = y - stage.clientHeight + under;
    this.here = i; this.draw(true);
    this.host.querySelector(`[data-i="${i}"]`)?.focus({ preventScroll: true });
  }
  /* Where the keyboard lands first: the row it left, the song that plays, or the top one on screen. */
  enter() {
    const playing = now()?.videoId, top = Math.ceil((listTop() - this.top()) / ROW), seen = i => { const y = this.top() + this.shown.indexOf(i) * ROW; return y >= listTop() - 1 && y < stage.clientHeight - ROW; };
    const live = this.shown.find(i => playing && this.tracks[i].videoId === playing);
    const goal = this.shown.includes(this.here) && seen(this.here) ? this.here : live != null && seen(live) ? live : this.shown[Math.max(0, Math.min(this.shown.length - 1, top))];
    if (goal != null) this.focusRow(goal);
    return goal != null;
  }
  key(e) {
    const i = this.rowOf(e), at = this.shown.indexOf(i), onRow = e.target.classList.contains("track");
    if (i == null || at < 0 || e.altKey) return;
    if (e.key === "Enter" && onRow && canPlay(this.tracks[i])) { e.preventDefault(); e.stopPropagation(); return now()?.videoId === this.tracks[i].videoId ? toggle() : this.play(i); }
    if (e.key === " " && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); this.on.has(i) ? this.on.delete(i) : this.on.add(i); this.last = i; this.draw(true); return drawPicked(this); }
    const page = Math.max(1, Math.floor((stage.clientHeight - listTop()) / ROW) - 1), end = this.shown.length - 1;
    const goal = { ArrowDown: at + 1, ArrowUp: at - 1, PageDown: at + page, PageUp: at - page, Home: 0, End: end }[e.key];
    if (goal == null || e.ctrlKey || e.metaKey) return;
    e.preventDefault(); e.stopPropagation();
    if (goal < 0 && e.key === "ArrowUp" && $("find")) return $("find").focus();
    const to = Math.max(0, Math.min(end, goal));
    if (e.shiftKey && to !== at) {   // the selection grows with the cursor and shrinks when it turns back
      const step = Math.sign(to - at);
      for (let k = at; k !== to; k += step) { const next = this.shown[k + step]; if (this.on.has(this.shown[k]) && this.on.has(next)) this.on.delete(this.shown[k]); else { this.on.add(this.shown[k]); this.on.add(next); } }
      this.last = this.shown[to]; drawPicked(this);
    }
    this.focusRow(this.shown[to]);
  }
  all() { this.shown.forEach(i => this.on.add(i)); this.draw(true); drawPicked(this); }
  clear() { this.on.clear(); this.draw(true); drawPicked(this); }
  top() { return this.host.getBoundingClientRect().top - stage.getBoundingClientRect().top; }
  draw(force) {
    const { host } = this;
    if (!host.isConnected) return;
    const top = -this.top(), a = Math.max(0, Math.floor(top / ROW) - 8), b = Math.min(this.shown.length, Math.ceil((top + stage.clientHeight) / ROW) + 8);
    if (!force && this.range === a + ":" + b) return;
    this.range = a + ":" + b;
    const focus = host.contains(document.activeElement) ? [document.activeElement.closest(".track")?.dataset.i, document.activeElement.dataset.do] : null;
    const playing = now()?.videoId, drawn = this.shown.slice(a, Math.max(a, b)), stop = drawn.includes(this.here) ? this.here : drawn[Math.min(drawn.length - 1, Math.max(0, Math.ceil(top / ROW) - a))];
    host.innerHTML = drawn.map((i, k) => {
      const t = this.tracks[i], name = esc(t.title), off = t.available === false, side = t.date || t.played || t.views || "";
      return `<div tabindex="${i === stop ? 0 : -1}" aria-label="${name}${t.artists ? ", " + esc(t.artists) : ""}${this.on.has(i) ? ", selected" : ""}" class="track${this.hits?.has(i) ? " hit" : ""}${off ? " off" : ""}${this.on.has(i) ? " on" : ""}${playing && t.videoId === playing ? " now" : ""}" role="listitem" draggable="true" aria-setsize="${this.shown.length}" aria-posinset="${a + k + 1}" data-i="${i}" style="top:${(a + k) * ROW}px">
        <span class="no"><span>${i + 1}</span>${canPlay(t) ? `<button data-do="play" aria-label="Play ${name}">${icon("play")}</button>` : ""}</span>${pic(t)}
        <div style="min-width:0"><div class="t" title="${name}">${t.explicit ? '<span class="tag" title="Explicit">E</span>' : ""}${mark(t.title, this.words, "title")}</div><div class="a">${this.words.length ? mark(t.artists, this.words, "artists", t) : people(t)}${off ? " (unavailable)" : t.plays ? `, ${plural(t.plays, "play")}` : ""}</div></div>
        <div class="al">${t.album ? t.albumId ? `<a href="${link("album", t.albumId)}">${mark(t.album, this.words, "album")}</a>` : mark(t.album, this.words, "album") : esc(side)}</div>
        <span class="rate${t.like === "LIKE" || t.like === "DISLIKE" ? " set" : ""}">${t.videoId ? `<button data-do="DISLIKE" aria-label="Dislike ${name}" aria-pressed="${t.like === "DISLIKE"}">${icon("dislike")}</button><button data-do="LIKE" aria-label="Like ${name}" aria-pressed="${t.like === "LIKE"}">${icon(t.like === "LIKE" ? "liked" : "like")}</button>` : ""}</span>
        <span class="d">${esc(t.duration)}</span><button class="icon-btn" data-do="more" aria-label="More for ${name}">${icon("dots")}</button></div>`;
    }).join("");
    if (focus?.[0]) host.querySelector(`[data-i="${focus[0]}"]${focus[1] ? ` [data-do="${focus[1]}"]` : ""}`)?.focus({ preventScroll: true });
  }
  jumpTo(i) {
    const at = this.shown.indexOf(i);
    if (at < 0) return;
    const y = stage.scrollTop + this.top() + at * ROW - stage.clientHeight / 2, far = Math.abs(y - stage.scrollTop) > 4000;
    stage.scrollTo({ top: y, behavior: far || calm.matches ? "auto" : "smooth" });
    setTimeout(() => { this.draw(true); this.host.querySelector(`[data-i="${i}"]`)?.classList.add("ping"); }, far ? 60 : 450);
  }
  async reorder(from, to) {
    const t = this.tracks[from];
    if (!t.setVideoId) return toast("Only playlists you own can be put in a new order.");
    this.tracks.splice(to, 0, this.tracks.splice(from, 1)[0]); this.on.clear(); this.draw(true);
    try { await act("move_song", { playlist_id: this.playlist, set_video_id: t.setVideoId, position: to + 1 }, "Moving it"); }
    catch (e) { this.tracks.splice(from, 0, this.tracks.splice(to, 1)[0]); this.draw(true); problem(e); }
  }
}
stage.addEventListener("scroll", () => { lists.forEach(l => l.draw()); drawGroove(); drawFindNow(); }, { passive: true });

/* ---------- selected songs ---------- */
function drawPicked(list) {
  const el = $("picked"), n = list?.on.size || 0;
  el.hidden = !n;
  if (!n) return;
  const removable = canRemove(list), seconds = list.chosen().reduce((s, t) => s + (t.seconds || 0), 0);
  const seen = el.scrollLeft;
  el.innerHTML = `<button class="icon-btn" data-p="x" aria-label="Clear selection" title="Clear selection (Esc)">${icon("x")}</button><b>${fmt(n)} selected${seconds >= 60 ? `<small>${long(seconds)}</small>` : ""}</b><button class="btn" data-p="play">Play</button>${n>=2?'<button class="btn" data-p="blend">Blend</button>':""}<button class="btn" data-p="next">Play next</button><button class="btn" data-p="queue">Queue</button><button class="btn" data-p="later">Listen later</button><button class="btn" data-p="add">Add to playlist</button><button class="btn" data-p="like">Like</button>${removable ? '<button class="btn" data-p="remove">Remove</button>' : ""}${n < list.shown.length ? '<button class="btn" data-p="all" aria-label="Select all" title="Select all (Ctrl + A)">All</button>' : ""}`;
  el.scrollLeft = seen;
  el.onclick = e => {
    const what = e.target.closest("[data-p]")?.dataset.p, picked = list.chosen();
    if (!what) return;
    if (what === "all") return list.all();
    if (what === "x") return list.clear();
    if (what === "play") play(picked, 0, "Your selection");
    if (what === "next" || what === "queue") { enqueue(picked, what === "next" ? "next" : "end"); toast(`${plural(picked.length)} added to the queue.`); }
    if (what === "add") return addDialog(picked);
    if (what === "blend") return blendDialog(picked);
    if (what === "later") return saveForLater(picked);
    if (what === "like") attempt(() => act("rate_songs", { rating: "like", video_ids: picked.map(t => t.videoId) }, "Liking songs").then(() => setLike(picked.map(t=>t.videoId), "LIKE")), `Liked ${plural(picked.length)}.`);
    if (what === "remove") return removeSongs(picked, list);
    list.clear();
  };
}

/* ---------- menus ---------- */
const canRemove = list => list && ((list.playlist && list.editable) || ["history", "uploads"].includes(list.kind));

function trackMenu(at, tracks, list) {
  const t = tracks[0], one = tracks.length === 1, ids = tracks.map(x => x.videoId).filter(Boolean), album = t.albumId, artist = t.people?.find(p => p.id);
  openMenu(at, [
    one ? (t.reason ? {head:t.reason} : null) : { head: plural(tracks.length) },
    { text: "Play next", icon: "next", run: () => { enqueue(tracks, "next"); toast("Playing next."); } },
    { text: "Add to queue", icon: "queue", run: () => { enqueue(tracks); toast("Added to the queue."); } },
    one && !t.episode ? { text: "Start radio", icon: "radio", run: () => playRadio({ video_id: t.videoId }, t.title) } : null,
    tracks.some(t=>canPlay(t) && !t.episode) ? {text:"Blend songs", icon:"bars", run:()=>blendDialog(tracks)} : null,
    one && !t.episode ? {text:"Recommendations", icon:"spark", run:()=>openMenu(at,recommendationActions(t))} : null,
    {text:one && isLater(t.videoId)?"Remove from Listen later":"Listen later",icon:"mark",run:()=>one?toggleLater(t):saveForLater(tracks)},
    one && t.videoId===now()?.videoId ? {text:"Bookmark this moment",icon:"time",run:()=>bookmarkMoment()} : null,
    "-",
    { text: "Add to playlist", icon: "new", run: () => addDialog(tracks) },
    one ? { text: t.like === "LIKE" ? "Remove like" : "Like", icon: t.like === "LIKE" ? "liked" : "like", run: () => rate(t, "LIKE") } : null,
    one && !t.episode ? { text: t.inLibrary ? "Remove from library" : "Save to library", icon: "crate", run: () => attempt(() => act("save_songs", { saved: !t.inLibrary, video_ids: ids }).then(() => { t.inLibrary = !t.inLibrary; }), t.inLibrary ? "Removed from your library." : "Saved to your library.") } : null,
    one && !t.episode ? { text: t.pinned ? "Unpin from Listen Again" : "Pin to Listen Again", icon: "pin", run: () => attempt(() => act("pin_song", { video_id: t.videoId, pinned: !t.pinned }).then(() => { t.pinned = !t.pinned; }), t.pinned ? "Unpinned." : "Pinned to Listen Again.") } : null,
    one ? "-" : null,
    one && artist ? { text: t.episode ? "Go to podcast" : "Go to artist", icon: "user", run: () => go(t.episode ? "podcast" : "artist", artist.id) } : null,
    one && album ? { text: "Go to album", icon: "disc", run: () => go("album", album) } : null,
    one ? { text: "Details and credits", icon: "info", run: () => details(t) } : null,
    one ? { text: "Which playlists have this?", icon: "search", run: () => go("find", `${t.title} ${t.artists.split(", ")[0]}`) } : null,
    one ? { text: "Copy link", icon: "link", run: () => copy(watchLink(t.videoId)) } : null,
    one ? { text: "Open in YouTube Music", icon: "out", run: () => open(watchLink(t.videoId), "_blank", "noopener") } : null,
    canRemove(list) ? "-" : null,
    canRemove(list) ? { text: list.kind === "history" ? "Remove from history" : list.kind === "uploads" ? "Delete upload" : "Remove from this playlist", icon: "trash", bad: true, run: () => removeSongs(tracks, list) } : null,
  ]);
}

async function removeSongs(tracks, list) {
  const names = tracks.map(t => `${t.title} ${t.artists ? "by " + t.artists : ""}`), n = plural(tracks.length);
  if (list.kind === "history") {
    if (!await sure("Remove from your history?", `${n} will no longer count for your recommendations.`, "Remove", names)) return;
    return attempt(() => act("remove_from_history", { video_ids: tracks.map(t => t.videoId) }, "Updating your history").then(reload), `Removed ${n} from your history.`);
  }
  if (list.kind === "uploads") {
    if (!await sure("Delete for good?", `${n} will be deleted from your uploads. This cannot be undone.`, "Delete for good", names)) return;
    return attempt(() => act("delete_uploads", { video_ids: tracks.map(t => t.videoId) }, "Deleting uploads").then(reload), `Deleted ${n}.`);
  }
  if (tracks.length > 20 && !await sure(`Remove ${n}?`, "You can undo this.", "Remove", names)) return;
  await attempt(async () => {
    const r = await act("remove_from_playlist", { playlist_id: list.playlist, set_video_ids: tracks.map(t => t.setVideoId || t.videoId) }, "Removing");
    list.clear();
    if (r.error) toast(r.error, null, null, true);
    else toast(`Removed ${plural(r.removed)}.`, r.snapshot_id ? "Undo" : null, () => undo(r.snapshot_id));
    await syncLibrary();
  });
}
const undo = id => attempt(async () => { const r = await act("restore_snapshot", { snapshot_id: id }, "Putting it back"); await syncLibrary(); return r; }, r => r.error || (r.added ? `Put ${plural(r.added)} back in ${r.title}.` : `${r.title} is back in its old order.`));

/* "Add to playlist": pick one, or make a new one. */
async function addDialog(tracks) {
  const ids = tracks.map(t => t.videoId).filter(Boolean);
  if (!signedIn()) return toast("Sign in to YouTube Music to use playlists.", "Sign in", () => go("settings"));
  const row = p => `<button type="button" data-id="${esc(p.id)}">${cover(p)}<span>${esc(p.title)}</span><em>${p.count == null ? "" : fmt(p.count)}</em></button>`;
  const pickedId = await ask({
    title: `Add ${tracks.length === 1 ? tracks[0].title : plural(tracks.length)} to a playlist`, yes: "", no: "Cancel",
    body: `<div class="form"><input type="search" placeholder="Find or name a new playlist" aria-label="Find or name a new playlist" autocomplete="off"></div><div class="pick scroll" style="margin-top:12px"></div>`,
    ready: form => {
      const q = form.querySelector("input"), box = form.querySelector(".pick");
      const draw = () => { const w = fold(q.value.trim()); box.innerHTML = `<button type="button" data-new>${art(q.value || "new")}<span>New playlist${q.value.trim() ? `: ${esc(q.value.trim())}` : ""}</span><em></em></button>` + mine().filter(p => fold(p.title).includes(w)).map(row).join(""); };
      q.oninput = draw; draw(); q.focus();
      q.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); (box.querySelectorAll("button")[1] || box.querySelector("button")).click(); } };
      box.onclick = e => { const b = e.target.closest("button"); if (b) finish(b.dataset.id ? { id: b.dataset.id } : { name: q.value.trim() }); };
    },
  });
  if (!pickedId) return;
  if (!pickedId.id) return newPlaylist(ids, pickedId.name);
  await addTo(pickedId.id, ids);
}
async function addTo(id, ids) {
  await attempt(async () => {
    const r = await act("add_to_playlist", { playlist_id: id, video_ids: ids }, "Adding");
    const name = byId(id)?.title || "the playlist";
    if (r.error) toast(r.error, null, null, true);
    else if (r.added) toast(`Added ${plural(r.added)} to ${name}.`, "Open", () => go("playlist", id));
    else toast(`Already in ${name}.`, "Add anyway", () => attempt(() => act("add_to_playlist", { playlist_id: id, video_ids: ids, allow_duplicates: true }).then(syncLibrary), "Added again."));
    await syncLibrary();
  });
}
const PRIVACY = [["PRIVATE", "Private"], ["UNLISTED", "Anyone with the link"], ["PUBLIC", "Public"]];
const privacySelect = now => `<label><span>Who can see it</span><select name="privacy">${PRIVACY.map(([v, t]) => `<option value="${v}"${v === now ? " selected" : ""}>${t}</option>`).join("")}</select></label>`;
async function newPlaylist(ids = [], name = "") {
  if (!signedIn()) return toast("Sign in to YouTube Music to make playlists.", "Sign in", () => go("settings"));
  const r = await ask({
    title: ids.length ? `New playlist with ${plural(ids.length)}` : "New playlist", yes: "Create",
    body: `<div class="form"><label><span>Name</span><input name="title" required maxlength="150" value="${esc(name)}" autocomplete="off"></label><label><span>Description</span><textarea name="description" maxlength="4000"></textarea></label>${privacySelect("PRIVATE")}</div>`,
    submit: v => act("create_playlist", { ...v, ...(ids.length ? { video_ids: ids } : {}) }),
  });
  if (!r) return;
  state.fresh.add(r.playlist_id); await syncLibrary();
  toast(`Created ${r.title}.`, "Open", () => go("playlist", r.playlist_id));
  return r;
}

async function details(t) {
  const load = act("get_song_details", { video_id: t.videoId });
  ask({ title: t.title, yes: "", no: "Close", wide: true, body: `<div id="details"><p class="about">Looking it up.</p></div>` });
  try {
    const d = await load, el = $("details");
    if (!el) return;
    const rows = [["Artist", d.artists], ["Album", d.album], ["Released", d.published], ["Length", d.length_seconds && clock(d.length_seconds)], ["Views", d.views && fmt(d.views)], ...d.credits.map(c => [c.role, c.names.join(", ")])];
    el.innerHTML = `<table class="table">${rows.filter(r => r[1]).map(r => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join("")}</table>${d.description ? `<p class="about" style="margin-top:18px">${esc(d.description)}</p>` : ""}`;
  } catch (e) { if ($("details")) $("details").innerHTML = `<p class="warn">${esc(e.message)}</p>`; }
}

/* ---------- dragging songs onto playlists, inside playlists and in the queue ---------- */
let drag = null;
function startDrag(e, tracks, more = {}) {
  drag = { tracks, ...more };
  e.dataTransfer.effectAllowed = "copyMove"; e.dataTransfer.setData("text/plain", tracks.map(t => watchLink(t.videoId)).join("\n"));
  const ghost = document.createElement("div"); ghost.className = "toast"; ghost.style.cssText = "position:fixed;top:-100px"; ghost.textContent = tracks.length === 1 ? tracks[0].title : plural(tracks.length);
  document.body.append(ghost); e.dataTransfer.setDragImage(ghost, 12, 12); setTimeout(() => ghost.remove());
}
function endDrag() { drag = null; document.querySelectorAll(".above, .drop").forEach(el => el.classList.remove("above", "drop")); }
addEventListener("dragend", endDrag);
{
  const spines = $("spines"), target = e => { const s = e.target.closest?.(".spine"); return drag && s && byId(s.dataset.id)?.owned !== false ? s : null; };
  spines.ondragover = e => { const s = target(e); spines.querySelectorAll(".drop").forEach(x => x !== s && x.classList.remove("drop")); if (s) { e.preventDefault(); s.classList.add("drop"); } };
  spines.ondragleave = e => { if (!spines.contains(e.relatedTarget)) spines.querySelectorAll(".drop").forEach(x => x.classList.remove("drop")); };
  spines.ondrop = e => { const s = target(e); if (!s) return; e.preventDefault(); const ids = drag.tracks.map(t => t.videoId); endDrag(); addTo(s.dataset.id, ids); };
}

/* ---------- shelves and cards ---------- */
const isSong = x => x && "videoId" in x;
function shortRow(t, extra = "") {
  return `<div class="short${now()?.videoId === t.videoId ? " now" : ""}" data-k="${keep(t)}" ${extra}>${pic(t)}<div style="min-width:0"><button class="t" aria-label="Play ${esc(t.title)}">${esc(t.title)}</button><div class="a">${people(t)}</div></div><button class="icon-btn" data-more aria-label="More for ${esc(t.title)}">${icon("dots")}</button></div>`;
}
const markShorts = () => document.querySelectorAll(".short[data-k]").forEach(el => el.classList.toggle("now", kept.get(+el.dataset.k)?.videoId === now()?.videoId));
function card(c, i = 0) {
  if (c.kind === "mood") return `<a class="mood" style="--c:${colour(c.title)};--at:${i}" href="${cardLink(c)}">${esc(c.title)}</a>`;
  const round = c.kind === "artist" || c.kind === "user", playable = c.kind !== "user";
  const description = c.kind === "album" && c.releaseType
    ? `<span class="release-format">${esc(c.releaseType)}</span> ${esc([c.artists, c.year].filter(Boolean).join(" · "))}`
    : esc(c.subtitle);
  return `<article class="sleeve${round ? " round" : ""}" style="--c:${colour(c.id)};--i:${i}" data-k="${keep(c)}"><span class="pic" style="display:block"><a class="sleeve-image" tabindex="-1" href="${cardLink(c)}" aria-label="Open ${esc(c.title)}">${cover(c)}</a>${playable ? `<button class="go-play" data-play aria-label="Play ${esc(c.title)}">${icon("play")}</button>` : ""}<button class="icon-btn more" data-more aria-label="More for ${esc(c.title)}">${icon("dots")}</button></span><a class="sleeve-name" href="${cardLink(c)}"><b>${esc(c.title)}</b><span class="n">${description}</span></a></article>`;
}
/* A song standing between albums and playlists, as in Listen Again. */
const songCard = (t, i) => `<article class="sleeve" style="--c:${colour(t.videoId)};--i:${i}" data-k="${keep(t)}"><span class="pic" style="display:block">${cover({ id: t.videoId, thumb: t.thumb })}<button class="icon-btn more" data-more aria-label="More for ${esc(t.title)}">${icon("dots")}</button></span><button class="sleeve-name" aria-label="Play ${esc(t.title)}"><b>${esc(t.title)}</b><span class="n">${esc(t.artists || "Song")}</span></button></article>`;
function shelf(s, more = "") {
  if (s.text) return `<section class="shelf"><div class="shelf-top"><h2>${esc(s.title)}</h2></div><p class="about">${esc(s.text)}</p></section>`;
  if (!s.items.length) return "";
  const tracks = s.items.filter(isSong), all = tracks.length === s.items.length, moods = s.items.every(x => x.kind === "mood");
  const inner = all ? `<div class="rail quick${tracks.length < 8 ? " few" : ""}" style="--rows:${Math.min(4, tracks.length)}">${tracks.map(t => shortRow(t)).join("")}</div>`
    : `<div class="rail${moods ? " moods" : ""}">${s.items.map((x, i) => isSong(x) ? songCard(x, i) : card(x, i)).join("")}</div>`;
  return `<section class="shelf"><div class="shelf-top"><h2>${esc(s.title)}</h2>${all && tracks.length > 1 ? `<button class="btn quiet" data-all="${keep(tracks)}">Play all</button>` : ""}${more}<button class="icon-btn" data-slide="-1" aria-label="Scroll back">${icon("back")}</button><button class="icon-btn" data-slide="1" aria-label="Scroll on">${icon("fwd")}</button></div>${inner}</section>`;
}
const shelvesHtml = list => list.map(s => shelf(s)).join("");
const grid = items => `<div class="${items.every(x => x.kind === "mood") ? "moods" : "wall"}" style="margin-top:26px">${items.map(card).join("")}</div>`;

async function songsOf(c) {
  const got = c.kind === "album" ? await act("get_album", { album_id: c.id }) : c.kind === "podcast" ? await act("get_podcast", { podcast_id: c.id }) : c.kind === "artist" ? await act("get_artist_releases", { artist_id: c.id, kind: "songs" }) : await act("open_playlist", { playlist_id: c.id });
  return got.tracks || got.items;
}
const playCard = c => attempt(async () => play(await songsOf(c), 0, c.title));
function cardMenu(at, c) {
  const list = c.kind === "album" || c.kind === "playlist" || c.kind === "podcast", own = c.kind === "playlist" && byId(c.id);
  openMenu(at, [
    own ? {text:isPinned(c.id)?"Unpin from sidebar":"Pin in sidebar",icon:"pin",run:()=>pinLocally(c)} : null,
    c.kind !== "user" ? { text: "Play", icon: "play", run: () => playCard(c) } : null,
    c.kind !== "user" ? { text: "Shuffle", icon: "shuffle", run: () => attempt(async () => playShuffled(await songsOf(c), c.title)) } : null,
    c.kind === "artist" || c.kind === "playlist" ? { text: "Start radio", icon: "radio", run: () => playRadio(c.kind === "artist" ? { artist_id: c.id } : { playlist_id: c.id }, c.title) } : null,
    list ? { text: "Play next", icon: "next", run: () => attempt(async () => enqueue(await songsOf(c), "next"), "Playing next.") } : null,
    list ? { text: "Add to queue", icon: "queue", run: () => attempt(async () => enqueue(await songsOf(c)), "Added to the queue.") } : null,
    list ? { text: "Add all to a playlist", icon: "new", run: () => attempt(async () => { await addDialog(await songsOf(c)); }) } : null,
    "-",
    list && !own ? { text: "Save to library", icon: "crate", run: () => attempt(() => act("save_to_library", { id: c.id, saved: true }).then(() => syncLibrary(true)), "Saved to your library.") } : null,
    own ? { text: "Remove from library", icon: "x", run: () => own.owned ? deletePlaylist(c.id) : attempt(() => act("save_to_library", { id: c.id, saved: false }).then(() => syncLibrary()), "Removed from your library.") } : null,
    c.kind === "artist" || c.kind === "user" ? { text: "Follow", icon: "user", run: () => attempt(() => act("follow_artist", { artist_id: c.id, following: true }), `Following ${c.title}.`) } : null,
    { text: "Copy link", icon: "link", run: () => copy(c.kind === "playlist" ? listLink(c.id) : c.playlistId ? listLink(c.playlistId) : `https://music.youtube.com/${c.kind === "artist" || c.kind === "user" ? "channel" : "browse"}/${c.id}`) },
  ]);
}

/* One listener for every card and short row, wherever they are. */
document.addEventListener("click", e => {
  const slide = e.target.closest("[data-slide]");
  if (slide) { const r = slide.closest(".shelf").querySelector(".rail"); return r.scrollBy({ left: r.clientWidth * .85 * slide.dataset.slide, behavior: calm.matches ? "auto" : "smooth" }); }
  const every = e.target.closest("[data-all]");
  if (every) return play(kept.get(+every.dataset.all), 0, every.closest(".shelf").querySelector("h2").textContent);
  const el = e.target.closest("[data-k]"), item = el && kept.get(+el.dataset.k);
  if (!item) return;
  const more = e.target.closest("[data-more]");
  if (more) { e.preventDefault(); return isSong(item) ? trackMenu(more, [item]) : cardMenu(more, item); }
  if (isSong(item)) { if (!e.target.closest("a") && el.dataset.at == null) playSong(item); return; }
  if (e.target.closest("[data-play]")) { e.preventDefault(); playCard(item); }
});
document.addEventListener("contextmenu", e => {
  const el = e.target.closest("[data-k]"), item = el && kept.get(+el.dataset.k);
  if (item) { e.preventDefault(); isSong(item) ? trackMenu({ x: e.clientX, y: e.clientY }, [item]) : cardMenu({ x: e.clientX, y: e.clientY }, item); }
});
document.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.matches?.("[role=button][data-k]")) e.target.click(); });

/* Framed pictures lean toward the pointer, and the light slides across them. */
let leaning = null;
const straighten = () => { leaning?.style.setProperty("--rx", "0deg"); leaning?.style.setProperty("--ry", "0deg"); leaning = null; };
document.addEventListener("pointermove", e => {
  if (calm.matches || e.pointerType === "touch") return;
  const el = e.target.closest?.(".sleeve");
  if (el !== leaning) { straighten(); leaning = el; }
  if (!el) return;
  const r = el.firstElementChild.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = Math.min(1, (e.clientY - r.top) / r.height);
  for (const [k, v] of [["--ry", (x - .5) * 15 + "deg"], ["--rx", (.5 - y) * 15 + "deg"], ["--gx", x * 100 + "%"], ["--gy", y * 100 + "%"]]) el.style.setProperty(k, v);
}, { passive: true });

/* Resting on a link for a moment is a good sign it will be opened. */
const FETCH = { album: ["get_album", "album_id"], artist: ["get_artist", "artist_id"], podcast: ["get_podcast", "podcast_id"], playlist: ["open_playlist", "playlist_id"] };
let resting = "", restSoon = 0;
document.addEventListener("pointerover", e => {
  const href = e.target.closest?.('a[href^="#/"]')?.getAttribute("href") || "";
  if (href === resting) return;
  resting = href; clearTimeout(restSoon);
  const m = href.match(/^#\/(album|artist|podcast|playlist)\/([^/]+)$/);
  if (m && e.pointerType === "mouse") restSoon = setTimeout(() => prefetch(FETCH[m[1]][0], { [FETCH[m[1]][1]]: decodeURIComponent(m[2]) }), 130);
}, { passive: true });
