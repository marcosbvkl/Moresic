"use strict";
/* Shared helpers: talking to the server, toasts, cover art, menus and dialogs. Every script shares one scope. */

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
const icon = n => `<svg class="ico" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const fmt = n => Number(n || 0).toLocaleString();
const plural = (n, one = "song") => `${fmt(n)} ${one}${n === 1 ? "" : "s"}`;
const songs = n => n == null ? "Not opened yet" : plural(n);
const fold = s => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const clock = s => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s % 60).padStart(2, "0"); };
const long = sec => { const m = Math.round(sec / 60); return m >= 60 ? `${fmt(Math.floor(m / 60))} hr ${m % 60} min` : `${m} min`; };
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const small = () => innerWidth <= 900;
const native = window.desktop || null;   // the desktop app; missing when the page runs in a browser
const wait = ms => new Promise(r => setTimeout(r, ms));
const stage = $("stage"), log = $("log"), dj = $("dj"), input = $("input");
// The phone tabs share one grid cell. A covered stage still intersects the viewport.
let stageExposed = getComputedStyle(stage).visibility === "visible";
function watchStage() {
  const shown = getComputedStyle(stage).visibility === "visible";
  if (shown === stageExposed) return;
  stageExposed = shown;
  window.dispatchEvent(new Event("stagevisibility"));
}
new MutationObserver(watchStage).observe(document.body,{attributes:true,attributeFilter:["data-view","class"]});
addEventListener("resize",watchStage,{passive:true});
const shuffled = list => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem("moresic." + key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem("moresic." + key, JSON.stringify(value)); } catch { /* storage is full or off */ } },
};

const state = {
  status: null, settings: {}, playlists: [], fetchedAt: 0, page: { name: "" }, chat: null, scan: null,
  fresh: new Set(), session: crypto.randomUUID(), loadingLibrary: false,
};
const signedIn = () => state.status?.music.state === "ok";
const hasLibrary = () => signedIn() || ["expired", "offline"].includes(state.status?.music.state);   // the saved copy still opens
const byId = id => state.playlists.find(p => p.id === id);
const mine = () => state.playlists.filter(p => p.owned !== false && !["SE", "RDPN"].includes(p.id));

/* ---------- server ---------- */
const aged = new WeakSet();   // answers that came from an older copy on disk
async function api(path, body, headers = {}, {signal, onResponse} = {}) {
  let r;
  try { r = await fetch(path, body === undefined ? { headers, signal } : { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal }); }
  catch { signal?.throwIfAborted(); throw new Error("Moresic is not answering. Quit it and open it again."); }
  onResponse?.(r);
  const data = await r.json().catch(() => ({}));
  signal?.throwIfAborted();
  if (!r.ok) throw new Error(typeof data.detail === "string" ? data.detail : `Request failed (${r.status}).`);
  if (r.headers.get("X-Stale")) aged.add(data);
  return data;
}

/* What the pointer rests on is fetched before the click. */
const ahead = new Map();
let wantFresh = false;   // set for a moment by fill() to skip the copy on disk
function prefetch(name, args) {
  const key = name + JSON.stringify(args);
  if (ahead.has(key) && Date.now() - ahead.get(key).at < 60000) return;
  const answer = api("/api/do/" + name, args); answer.catch(() => ahead.delete(key));
  ahead.set(key, { answer, at: Date.now() }); if (ahead.size > 30) ahead.delete(ahead.keys().next().value);
}

/* Run one of the app's actions. Give `busy` a text and a progress toast shows while it runs. */
async function act(name, args = {}, busy = "") {
  if (!busy) {
    if (wantFresh) return api("/api/do/" + name, args, { "X-Fresh": "1" });
    const key = name + JSON.stringify(args), early = ahead.get(key);
    if (early) { ahead.delete(key); if (Date.now() - early.at < 60000) return early.answer; }
    return api("/api/do/" + name, args);
  }
  const job = crypto.randomUUID(), t = progress(busy);
  let open = true;
  (async () => { while (open) { await wait(600); if (!open) break; const p = await api("/api/job/" + job).catch(() => null); if (open && p?.label) t.set(p.label, p.done, p.total); } })();
  try { return await api("/api/do/" + name, args, { "X-Job": job }); }
  finally { open = false; t.close(); }
}
/* The same, for buttons: failures become a toast and the result is undefined. */
async function attempt(fn, done) {
  try { const r = await fn(); if (done) toast(typeof done === "function" ? done(r) : done); return r ?? true; }
  catch (e) { problem(e); }
}

/* ---------- toasts ---------- */
/* A note waits while the pointer or the keyboard is on it. Saying the same thing again replaces the first one. */
function toast(text, action, run, bad) {
  const box = $("toasts"), el = document.createElement("div"), said = text + "|" + (action || "");
  el.className = "toast" + (bad ? " bad" : ""); el.dataset.said = said;
  el.innerHTML = `<span></span>${action ? "<button></button>" : ""}<button class="toast-x" aria-label="Dismiss">${icon("x")}</button>`;
  el.firstChild.textContent = text;
  if (action) { el.children[1].textContent = action; el.children[1].onclick = () => { dismiss(el); run(); }; }
  el.lastChild.onclick = () => dismiss(el);
  [...box.children].forEach(old => { if (old.dataset.said === said) old.remove(); });
  box.append(el);
  while (box.childElementCount > 4) box.firstChild.remove();
  let left = action ? 12000 : bad ? 9000 : 5000, since = 0, timer = 0;
  const countDown = () => { clearTimeout(timer); since = Date.now(); timer = setTimeout(() => dismiss(el), left); };
  const hold = () => { clearTimeout(timer); if (since) left = Math.max(2500, left - (Date.now() - since)); since = 0; };
  const release = () => { if (!el.matches(":hover, :focus-within")) countDown(); };
  el.onpointerenter = hold; el.addEventListener("focusin", hold);
  el.onpointerleave = release; el.addEventListener("focusout", () => setTimeout(release));
  countDown();
}
function dismiss(el) {
  if (!el.isConnected || el.inert) return;
  if (calm.matches) return el.remove();
  el.inert = true; el.classList.add("leaving");
  setTimeout(() => el.remove(), 200);
}
const problem = e => { const m = e?.message || String(e); return /sign in|sign-in|expired/i.test(m) ? toast(m, "Settings", () => go("settings"), true) : toast(m, null, null, true); };
function progress(text) {
  const el = document.createElement("div");
  el.className = "toast"; el.innerHTML = `<span></span><div class="bar-line" hidden><i></i></div>`; el.firstChild.textContent = text;
  const show = setTimeout(() => $("toasts").append(el), 350);
  return {
    set(label, done, total) { el.firstChild.textContent = total ? `${label}, ${fmt(done)} of ${fmt(total)}` : label; el.lastChild.hidden = !total; if (total) el.querySelector("i").style.setProperty("--at", done / total); },
    close() { clearTimeout(show); el.remove(); },
  };
}

/* ---------- colour and cover art ---------- */
/* Eight stones Rome was built from: porfido, lapis, verde antico, giallo antico, rosso antico, cipollino, pavonazzetto, africano. */
const COLOURS = ["#6f2f3c", "#2c4a7e", "#2f5c4b", "#95672a", "#8a3f30", "#53705f", "#685273", "#54443f"];
const hash = s => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); h ^= h >>> 15; return h >>> 0; };
const colour = id => COLOURS[hash(id) % COLOURS.length];
/* Playlists without a picture get a cameo: a pale relief on coloured stone. The name decides which stone and which figure. */
function art(id) {
  const h = hash(id + "art"), n = 6 + (h >>> 4) % 6, top = (h >>> 9) % 3 ? "#f1e7d2" : "#dcb463";
  const range = (count, f) => Array.from({ length: count }, (_, i) => f(i)).join("");
  const leaf = (x, y, a, l = 8, w = 2.9) => `<ellipse cx="${x}" cy="${y}" rx="${l}" ry="${w}" transform="rotate(${a} ${x} ${y})"/>`;
  const wreath = range(22, i => { const s = i % 2 ? 1 : -1, k = Math.floor(i / 4) / 5.5, a = Math.PI / 2 + s * (.2 + k * 2.6), out = i % 4 < 2 ? 1 : -1, r = 27 + out * 2.6; return leaf(+(50 + Math.cos(a) * r).toFixed(1), +(50 + Math.sin(a) * r).toFixed(1), Math.round(a * 57.3 + s * (90 - out * 26)), 6, 2.3); });
  const figures = [
    `${wreath}<path d="M50 38l3.200 8.600 9.200.4-7.200 5.700 2.500 8.800L50 56.400l-7.700 5.100 2.500-8.800-7.200-5.700 9.200-.4z"/>`,
    `<path d="M33 24c-9 11-2 20 3 29 3 6 4 11 3 18h22c-1-7 0-12 3-18 5-9 12-18 3-29l-3 2c5 9-1 16-6 25-2 4-3 9-3 13H45c0-4-1-9-3-13-5-9-11-16-6-25z"/><path d="M34 31h32v3H34zM36 73h28v5H36z"/><path d="M44 34h1.500v32H44zM49.200 34h1.600v32h-1.600zM54.500 34H56v32h-1.500z"/>`,
    `<path d="M42 22h16v4h-3v7c9 4 13 11 12 19-1 9-7 14-12 19v3h5v4H40v-4h5v-3c-5-5-11-10-12-19-1-8 3-15 12-19v-7h-3z"/><path d="M43 28c-9 0-13 6-12 14l3 1c0-7 3-11 9-12zM57 28c9 0 13 6 12 14l-3 1c0-7-3-11-9-12z"/>`,
    `<path d="M30 25c-6 0-8 9-2 10 4 1 6-4 3-6h38c-3 2-1 7 3 6 6-1 4-10-2-10zM36 37h28v3H36zM38 41h4v32h-4zM44 41h3.500v32H44zM49.500 41H53v32h-3.500zM55 41h3v32h-3zM60 41h2.500v32H60zM34 74h32v5H34z"/>`,
    `${range(n, i => leaf(50, 32, 90).replace("rotate(90 50 32)", `rotate(${i * 360 / n} 50 50) rotate(90 50 32)`).replace('rx="8" ry="2.9"', `rx="12" ry="${(34 / n).toFixed(1)}"`))}<circle cx="50" cy="50" r="7"/>`,
    `${range(16, i => `<path d="M50 20l${i % 2 ? 2.4 : 3.6} ${i % 2 ? 14 : 18}h-${i % 2 ? 4.8 : 7.2}z" transform="rotate(${i * 22.5} 50 50)"/>`)}<circle cx="50" cy="50" r="11"/>`,
  ];
  const ring = '<path fill-rule="evenodd" d="M50 9a41 41 0 1 0 0 82a41 41 0 1 0 0-82zM50 11.200a38.800 38.800 0 1 1 0 77.600a38.800 38.800 0 1 1 0-77.600z"/>', body = figures[(h >>> 2) % 6] + ring;
  return `<svg class="cover cameo" style="--c:${colour(id)}" viewBox="0 0 100 100" aria-hidden="true"><g fill="#000" opacity=".5" transform="translate(1.200 1.400)">${body}</g><g fill="#fff" opacity=".75" transform="translate(-.7 -.7)">${body}</g><g fill="${top}">${body}</g></svg>`;
}
/* Google resizes its pictures on request, so a small song picture can also fill a large sleeve. */
const sized = (url, n) => url.replace(/=w\d+-h\d+/, `=w${n}-h${n}`);
const cover = (p, n = 320) => p.thumb ? `<img class="cover" src="${esc(sized(p.thumb, n))}" alt="" loading="lazy" referrerpolicy="no-referrer" data-art="${esc(p.id)}">` : art(p.id);
const missingPic = id => `<span class="noimg" style="--disc:${colour(id)}" aria-hidden="true"></span>`;
const pic = t => t.thumb ? `<img src="${esc(t.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-song="${esc(t.videoId || t.title)}">` : missingPic(t.videoId || t.title);
document.addEventListener("error", e => {
  const t = e.target;
  if (t.tagName !== "IMG") return;
  if (t.dataset.art) t.outerHTML = art(t.dataset.art); else t.outerHTML = missingPic(t.dataset.song);
}, true);

/* ---------- moving around ---------- */
const link = (name, id = "", extra = "") => `#/${name}${id || extra ? "/" + encodeURIComponent(id) : ""}${extra}`;
const go = (name, id, extra) => {
  const dest = link(name, id, extra);
  if (location.hash === dest) { if (small()) setView("stage"); return; }
  location.hash = dest;
};
const pageOf = { album: "album", playlist: "playlist", artist: "artist", user: "artist", podcast: "podcast", mood: "mood" };
const cardLink = c => link(pageOf[c.kind], c.id);
const people = t => (t.people?.length ? t.people : t.artists ? [{ name: t.artists }] : []).map(a => a.id ? `<a href="${link(t.episode ? "podcast" : "artist", a.id)}">${esc(a.name)}</a>` : esc(a.name)).join(", ");
const watchLink = id => `https://music.youtube.com/watch?v=${encodeURIComponent(id)}`;
const listLink = id => `https://music.youtube.com/playlist?list=${encodeURIComponent(id)}`;
async function copy(text, what = "Link copied.") { try { await navigator.clipboard.writeText(text); toast(what); } catch { ask({ title: "Copy this", body: `<div class="form"><input readonly value="${esc(text)}"></div>`, yes: "Done", no: "" }); } }

/* Things drawn on the page point back at their data through a number. */
const kept = new Map();
let keptNo = 0;
const keep = item => { kept.set(++keptNo, item); if (kept.size > 12000) kept.delete(kept.keys().next().value); return keptNo; };

/* ---------- menu ---------- */
const menu = $("menu");
let menuFrom = null;
function openMenu(at, items) {
  menu.innerHTML = items.filter(Boolean).map((i, n) => i === "-" ? "<hr>" : i.head ? `<p class="head">${esc(i.head)}</p>`
    : `<button role="${"on" in i ? "menuitemradio" : "menuitem"}" ${"on" in i ? `aria-checked="${!!i.on}"` : ""} data-n="${n}" class="${i.bad ? "bad" : ""}">${i.icon ? icon(i.icon) : ""}<span>${esc(i.text)}</span></button>`).join("");
  const real = items.filter(Boolean);
  menu.hidden = false; menu.scrollTop = 0; menuFrom = document.activeElement;
  const r = at.getBoundingClientRect ? at.getBoundingClientRect() : { left: at.x, right: at.x, top: at.y, bottom: at.y };
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + "px";
  menu.style.top = (r.bottom + h + 8 > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + "px";
  menu.onclick = e => { const b = e.target.closest("button"); if (!b) return; closeMenu(); real[b.dataset.n].run(); };
  menu.querySelector('[aria-checked="true"], button')?.focus({ preventScroll: true });
}
function closeMenu() { if (!menu.hidden) { menu.hidden = true; menuFrom?.isConnected && menuFrom.focus({ preventScroll: true }); } }
addEventListener("pointerdown", e => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(); }, true);
let spelled = "", spelledAt = 0;
menu.addEventListener("keydown", e => {
  const all = [...menu.querySelectorAll("button")], i = all.indexOf(document.activeElement), n = all.length;
  const goal = { ArrowDown: (i + 1) % n, ArrowUp: (i + n - 1) % n, Home: 0, End: n - 1 }[e.key];
  if (goal != null) { e.preventDefault(); all[goal].focus(); }
  else if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.altKey && !e.metaKey) {   // letters find an item by its name
    e.preventDefault();
    spelled = Date.now() - spelledAt < 700 ? spelled + fold(e.key) : fold(e.key); spelledAt = Date.now();
    const from = spelled.length > 1 ? i : i + 1;
    [...all.slice(from), ...all.slice(0, from)].find(b => fold(b.textContent.trim()).startsWith(spelled))?.focus();
  }
  if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeMenu(); }
  e.stopPropagation();
});

/* ---------- dialogs ---------- */
const dialog = $("dialog");
let settle = null;
function finish(value) { if (dialog.open) dialog.close(); const s = settle; settle = null; s?.(value); }
dialog.addEventListener("close", () => { if (!dialog.open) finish(null); });   // the event comes late: another dialog may be open by then
dialog.addEventListener("pointerdown", e => { if (e.target === dialog) finish(null); });

/* Shows a dialog and resolves to its form values, true, or null when dismissed. `ready` may wire up its content. */
function ask({ title, body = "", yes = "OK", no = "Cancel", bad = false, wide = false, ready, submit }) {
  if (settle) finish(null);
  dialog.className = "dialog" + (wide ? " wide" : "");
  dialog.setAttribute("aria-label", title);
  dialog.innerHTML = `<form method="dialog"><h2>${esc(title)}</h2>${body}<p class="err warn" role="alert"></p><div class="row">${yes ? `<button class="btn ${bad ? "danger" : "flood"}" value="yes">${esc(yes)}</button>` : ""}${no ? `<button type="button" class="btn quiet" data-no>${esc(no)}</button>` : ""}</div></form>`;
  const form = dialog.querySelector("form");
  form.onsubmit = async e => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(form)), button = form.querySelector('[value="yes"]');
    if (!submit) return finish(Object.keys(values).length ? values : true);
    if (button) button.disabled = true;
    try {
      const result = await submit(values);
      // A slow response must never close a newer dialog.
      if (form.isConnected && dialog.open) finish(result ?? true);
    }
    catch (err) { const el = form.querySelector(".err"); if (el) el.textContent = err.message; if (button) button.disabled = false; }
  };
  form.querySelector("[data-no]")?.addEventListener("click", () => finish(null));
  dialog.showModal();
  ready?.(form);
  return new Promise(r => { settle = r; });
}
const sure = (title, text, yes, items = []) => ask({ title, yes, bad: true, body: `<p>${esc(text)}</p>${items.length ? `<ul class="ask scroll" style="max-height:200px;margin-top:14px">${items.slice(0, 300).map(i => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}` });
