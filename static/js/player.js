"use strict";
/* The player: a queue, and two YouTube players ("reels") so one song can fade into the next. */

const saved = store.get("player", {});
const player = {
  queue: [], at: -1, playing: false, waiting: false, source: "",
  shuffle: !!saved.shuffle, repeat: ["off","one","all"].includes(saved.repeat) ? saved.repeat : "off",
  volume: Math.max(0,Math.min(100,Number(saved.volume ?? 80))), muted: !!saved.muted, speed: Math.max(.25,Math.min(2,Number(saved.speed)||1)),
  time: 0, length: 0, sleepAt: 0, sleepAfter: false, ready: null,   // the next song, waiting silently in the other reel
  reels: [], front: 0, fade: null, heard: 0, reported: false, tried: [], misses: 0, hiccups: 0, startAt: 0, loaded: "",
  preparing:false, pauseRequested:false, loop:null,
};
const now = () => player.queue[player.at] || null;
let orderNo = 0, loadId = 0, radioRequest = 0;
const queued = t => ({ ...t, q: ++orderNo });
const about = t => ({ video_id: t.videoId, title: t.title, artists: t.artists || "", album: t.album || "", thumb: t.thumb || "" });
function listeningMetadata(t) {
  const people=creditsFor(t);
  return {...about(t),profile:collectionState.profile,explicit:!!t.explicit,episode:!!t.episode,
    artist_names:people.map(a=>a.name),artist_ids:people.map(a=>a.id||"")};
}

/* ---------- YouTube ---------- */
let reelsReady = null;
const pageLoaded = new Promise(r => { if (document.readyState === "complete") r(); else addEventListener("load", r, { once: true }); });
function loadReels() {   // after the page itself, which would otherwise count as loading until YouTube's frames are done
  return reelsReady ||= pageLoaded.then(() => new Promise((resolve, reject) => {
    const build = () => {
      let left = 2;
      ["reel-a", "reel-b"].forEach((id, n) => {
        player.reels[n] = new YT.Player(id, {
          width: "100%", height: "100%",
          playerVars: { origin: location.origin, playsinline: 1, controls: 0, disablekb: 1, rel: 0, iv_load_policy: 3 },
          events: {
            onReady: () => { if (!--left) resolve(); },
            onStateChange: e => { if (!e.target || e.target===player.reels[n]) onReel(n,e.data); },
            onError: e => {
              if (e.target && e.target!==player.reels[n]) return;
              if (n === player.front && player.loaded && !player.pauseRequested && !player.preparing) cannotPlay(e.data);
              else if (player.ready?.n === n) player.ready = null;
            },
          },
        });
      });
    };
    if (window.YT?.Player) return build();
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.onerror = () => { reelsReady = null; s.remove(); reject(new Error("YouTube's player could not be loaded. Check your internet connection, or a blocker that stops youtube.com.")); };
    window.onYouTubeIframeAPIReady = build;
    document.head.append(s);
  }));
}

/* YouTube sometimes stops sending a song. A new player usually gets it going, and is tried once. After that it is better to say so
   than to buffer for ever. */
const stall = { since: 0, rebuilt: 0 };
async function unstick() {
  const at = player.time, t = now();
  stall.since = 0;
  if (stall.rebuilt === t.q) {
    halt(); player.time = at; player.loaded = ""; drawPlayer();
    return toast(signedIn() ? "YouTube stopped sending this song. Try again in a while." : "YouTube stopped sending this song. It does that to connections it does not trust yet. Signing in may help, or try again in a while.", signedIn() ? "Try now" : "Sign in", signedIn() ? toggle : () => go("settings"), true);
  }
  stall.rebuilt = t.q; endFade(); player.ready = null;
  player.reels.forEach(r => { try { r.destroy(); } catch { /* it was never ready */ } });
  player.reels = []; reelsReady = null; setFront(0);
  document.querySelectorAll(".reel").forEach((el, i) => { el.innerHTML = `<div id="reel-${"ab"[i]}"></div>`; });
  await load(at);
}
const reel = () => player.reels[player.front];
const loud = () => player.muted ? 0 : player.volume;
function setFront(n) { player.front = n; document.querySelectorAll(".reel").forEach((el, i) => el.classList.toggle("front", i === n)); }

function onReel(n, code) {
  if (n !== player.front) {
    const r = player.ready;
    if (code === 1 && r?.n === n && !r.held) { r.held = true; player.reels[n].pauseVideo(); player.reels[n].seekTo(0, true); }
    return;
  }
  if (player.preparing || !player.loaded || !now() || player.pauseRequested) {
    if (code===1) reel()?.pauseVideo?.();
    return;
  }
  if (code === 1) {
    player.playing = true; player.waiting = false; player.misses = 0;
    reel().setPlaybackRate(player.speed);
    if (!player.fade) reel().setVolume(loud());
  } else if (code === 2) { if (!player.fade && !player.waiting) player.playing = false; }
  else if (code === 3) player.waiting = player.playing;
  else if (code === 0) { player.playing = false; return songEnded(); }
  drawPlayer();
}

/* Shortly before a song ends the next one is loaded, muted and paused, so it starts without a gap. */
function getReady(t) {
  const n = 1 - player.front;
  player.ready = { q: t.q, n, held: false };
  player.reels[n].mute(); player.reels[n].loadVideoById({ videoId: t.playId || t.videoId, startSeconds: 0 });
}
const upNext = () => player.queue[player.at + 1] || (player.repeat === "all" ? player.queue[0] : null);

let startWatch = 0;
async function load(startAt = 0, fadeMs = 0) {
  const t = now();
  if (!t) return;
  endFade(); clearTimeout(startWatch);
  const generation=++loadId;
  radioRequest++; stall.since=0;
  player.loop=null; player.pauseRequested=false; player.preparing=true;
  startAt=Math.max(0,Math.min(Number(startAt)||0,t.seconds?Math.max(0,t.seconds-.5):Infinity));
  player.time = startAt; player.length = t.seconds || 0; player.heard = 0; player.reported = false; player.tried = [t.videoId]; player.startAt = startAt; player.hiccups = 0;
  player.playing = true; player.waiting = true; player.loaded = t.q;
  songChanged();
  try { await loadReels(); } catch (e) {
    if (generation!==loadId) return;
    player.playing=player.waiting=player.preparing=false; player.loaded=""; drawPlayer(); return problem(e);
  }
  if (generation!==loadId || now()?.q !== t.q || player.pauseRequested) return;
  player.preparing=false; startAt=player.time;
  const ready = player.ready; player.ready = null;
  if (ready?.held && ready.q === t.q && !startAt && !fadeMs) {
    const old = reel(); setFront(ready.n); old.stopVideo();
    if (!player.muted) reel().unMute(); reel().setVolume(loud()); reel().playVideo();
    return topUp();
  }
  if (ready) player.reels[ready.n].stopVideo();
  if (fadeMs) {
    const from = player.front;
    setFront(1 - from);
    reel().setVolume(0);
    player.fade = { from, ms: fadeMs, since: 0 };
  }
  spin(t.playId || t.videoId, startAt);
  topUp();
}
function spin(id, startAt = 0) {
  if (!player.fade) reel().setVolume(loud());
  if (player.muted) reel().mute(); else reel().unMute();
  reel().loadVideoById({ videoId: id, startSeconds: startAt });
  clearTimeout(startWatch);
  startWatch = setTimeout(() => {   // browsers may refuse sound until the page has been clicked
    if (player.waiting && player.playing && [-1, 5].includes(reel().getPlayerState())) { player.playing = player.waiting = false; drawPlayer(); toast("Your browser is waiting for you.", "Press play", toggle); }
  }, 7000);
}
function endFade() {
  if (!player.fade) return;
  player.reels[player.fade.from].stopVideo(); player.fade = null; reel().setVolume(loud());
}

/* Some uploads refuse to play outside YouTube. Look for another version of the same song before skipping it. */
async function cannotPlay(code) {
  const t = now(), request=loadId;
  if (!t) return;
  player.waiting = true; drawPlayer();
  if (code === 153) { player.playing = player.waiting = false; drawPlayer(); return toast("YouTube did not accept this page. Open Moresic at http://localhost instead of an IP address.", null, null, true); }
  if (code === 5 && !player.hiccups++) return spin(t.playId || t.videoId, player.time);   // the player stumbled, the song is fine
  if (player.tried.length < 4) {
    try {
      const { track } = await act("find_playable", { ...about(t), tried: player.tried });
      if (now()?.q !== t.q || request!==loadId || player.pauseRequested) return;
      player.tried.push(track.videoId); t.playId = track.videoId; topUp();
      return spin(track.videoId, player.startAt);
    } catch { /* nothing else to try */ }
    if (now()?.q !== t.q || request!==loadId || player.pauseRequested) return;
  }
  if (++player.misses >= 5) { player.playing = player.waiting = false; drawPlayer(); return toast("Several songs in a row would not play, so I stopped.", null, null, true); }
  toast(`${t.title} cannot be played here, so I skipped it.`, "Open in YouTube Music", () => open(watchLink(t.videoId), "_blank", "noopener"));
  next(true);
}

/* ---------- queue ---------- */
const canPlay = t => !!t?.videoId && t.available !== false;
function play(tracks, index = 0, source = "", startAt = 0) {
  const first = tracks[index], list = tracks.filter(canPlay);
  if (!list.length) return toast("None of these songs can be played.", null, null, true);
  leaveSong(); invalidateRadio();
  let at = Math.max(0, list.indexOf(first));
  player.queue = list.map(queued); player.source = source;
  if (player.shuffle) { const chosen = player.queue.splice(at, 1)[0]; player.queue = [chosen, ...shuffled(player.queue)]; at = 0; }
  player.at = at;
  load(canPlay(first) ? startAt : 0);
}
function playShuffled(tracks, source) { player.shuffle = true; const list = tracks.filter(canPlay); play(list, Math.floor(Math.random() * list.length), source); }
async function playRadio(from, name) {
  const request=++radioRequest, profile=collectionState.profile;
  await attempt(async () => {
    const { tracks } = await act("get_radio", {mode:mixMode(),clean:store.get("mixClean",false),
      exclude_ids:store.get("mixSkipQueue",false)?sessionExclusions().filter(id=>id!==from.video_id):[],...from}, "Tuning a station");
    if (request!==radioRequest || profile!==collectionState.profile) return;
    const fresh=eligibleSequence(tracks,from.video_id);
    if (!fresh.length) throw new Error("No station songs match your current settings.");
    play(fresh.map(t=>({...t,recommended:t.videoId!==from.video_id})), 0, `${name} radio`);
  });
}
/* One song on its own starts a station, like YouTube Music does. */
function playSong(t) { play([t], 0, t.title); }
function enqueue(tracks, where = "end") {
  const list = tracks.filter(canPlay).map(queued);
  if (!list.length) return toast("None of these songs can be played.", null, null, true);
  if (player.at < 0 || !player.queue.length) { player.queue = list; player.at = 0; load(); }
  else {
    let spot = player.at + 1;
    if (where === "end") { const auto = player.queue.findIndex((t, i) => i > player.at && t.auto); spot = auto < 0 ? player.queue.length : auto; }
    player.queue.splice(spot, 0, ...list); queueChanged();
  }
}
function jump(i) { if (player.queue[i]) { leaveSong(); player.at = i; load(); } }
function next(auto = false, signalled = false) {
  if (!player.queue.length) return;
  const current=now();
  if (!auto && !signalled && !current?.episode && !player.waiting && !player.misses &&
    player.heard>=2 && player.heard<Math.min(30,(player.length||60)/2)) {
    act("recommendation_feedback",{...listeningMetadata(current),signal:"skip"}).catch(()=>{});
    mixState.loaded=null;
  }
  if (auto && player.repeat === "one" && player.misses === 0) { leaveSong(); return load(); }
  if (player.at + 1 < player.queue.length) { leaveSong(); player.at++; return load(); }
  if (player.repeat === "all") { leaveSong(); player.at = 0; return load(); }
  if (state.settings.autoplay) {
    const q=now()?.q, generation=loadId;
    return extend(!auto).then(()=>{
      if (now()?.q!==q || generation!==loadId || (auto && player.pauseRequested)) return;
      if (player.at+1<player.queue.length) next(auto,true);
      else halt();
    });
  }
  halt();
}
function previous() {
  if (player.time > 4 || player.at <= 0) return seek(0);
  leaveSong(); player.at--; load();
}
function pausePlayback() {
  ++loadId; ++radioRequest; clearTimeout(startWatch); endFade();
  player.pauseRequested=true; player.playing=player.waiting=false;
  if(player.preparing) { player.preparing=false;player.loaded=""; }
  try { reel()?.pauseVideo?.(); } catch { /* not loaded yet */ }
  drawPlayer();
}
function halt() { leaveSong(); pausePlayback(); }
function stop() {
  halt(); invalidateRadio(); player.queue=[]; player.at=-1; player.loaded=""; player.ready=null;
  player.time=player.length=0; player.loop=null;player.source="";player.sleepAfter=false;
  try { player.reels.forEach(r=>r.stopVideo()); } catch { /* not loaded yet */ }
  songChanged();
}
function removeAt(i) {
  if (!Number.isInteger(i) || !player.queue[i]) return;
  if (i === player.at) { if (player.queue.length === 1) return stop(); leaveSong(); player.queue.splice(i, 1); if (player.at >= player.queue.length) player.at = 0; return load(); }
  player.queue.splice(i, 1); if (i < player.at) player.at--; queueChanged();
}
function moveTo(from, to) {
  if (!player.queue[from] || !Number.isInteger(to) || to<0 || to>=player.queue.length || from===to) return;
  const current = now(), [t] = player.queue.splice(from, 1);
  delete t.auto; player.queue.splice(to, 0, t); player.at = player.queue.indexOf(current); queueChanged();
}
function clearQueue() { invalidateRadio(); player.queue = now() ? [now()] : []; player.at = player.queue.length - 1; queueChanged(); }
function shuffleRest() { const rest = shuffled(player.queue.slice(player.at + 1)); player.queue = [...player.queue.slice(0, player.at + 1), ...rest]; queueChanged(); }

/* Similar songs for when the queue runs out. They show up in Up next as soon as the last song starts. */
const topUp = () => { if (state.settings.autoplay && player.repeat === "off" && player.at >= player.queue.length - 1) extend(); };
let extending = null, recentRadio=null;
function invalidateRadio() {
  extending=null;recentRadio=null;++radioRequest;
}
function extend(manual=false) {
  const seed = [...player.queue].reverse().find(t => !t.episode);
  if (!seed || !state.settings.autoplay) return Promise.resolve();
  const profile=collectionState.profile;
  const mode=mixMode(), clean=store.get("mixClean",false);
  const key=[profile,seed.q,seed.playId||seed.videoId,mode,clean].join("|");
  if (extending?.key===key) return extending.promise;
  if (!manual && recentRadio?.key===key && Date.now()-recentRadio.at<60000) return Promise.resolve();
  const request=extending={key};
  request.promise=(async () => {
    try {
      const { tracks } = await act("get_radio", {video_id:seed.playId||seed.videoId,mode,clean,exclude_ids:sessionExclusions()});
      if (request!==extending || collectionState.profile!==profile || !state.settings.autoplay ||
          !player.queue.includes(seed) || player.repeat!=="off" || mixMode()!==mode || store.get("mixClean",false)!==clean) return;
      const fresh=eligibleSequence(tracks,"",true).map(t=>({...queued(t),auto:true}));
      if (fresh.length) { player.queue.push(...fresh); queueChanged(); }
    } catch { /* An unavailable station should let the queue end normally. */ }
    finally { if (extending===request) { recentRadio={key,at:Date.now()};extending=null; } }
  })();
  return request.promise;
}

/* ---------- controls ---------- */
function toggle() {
  const t = now();
  if (!t) return;
  if (player.playing) return pausePlayback();
  player.pauseRequested=false;
  if (player.loaded !== t.q || !reel()?.getPlayerState) return load(player.time);
  if (reel().getPlayerState() === 0 || (player.length && player.time>=player.length-.3)) return load();
  player.playing = true; reel().playVideo();
  drawPlayer();
}
function seek(s) {
  if (!now() || !Number.isFinite(s)) return;
  endFade();
  player.time = Math.max(0, player.length ? Math.min(s, player.length - 0.5) : s);
  if (player.loaded === now().q && !player.preparing) reel()?.seekTo?.(player.time, true);
  if (player.loop?.end && (player.time<player.loop.start || player.time>player.loop.end)) player.loop=null;
  drawTime(); drawLyricLine(true); remember();
}
const silent = () => player.muted || !player.volume;
let lastLoud = player.volume || 50;   // what unmuting goes back to when the slider was pulled down to nothing
function setVolume(v) { player.volume = Math.round(Math.max(0, Math.min(100, v))); if (player.volume) lastLoud = player.volume; player.muted = false; applySound(); showVolume(); }
function mute(on = !silent()) { player.muted = on; if (!on && !player.volume) player.volume = lastLoud; applySound(); }
/* The keys, the wheel and the DJ change the volume without a hand on the slider, so the new value is shown for a moment. */
let volumeSoon = 0;
function showVolume() {
  const tip = $("vol-tip"), slide = $("volume");
  tip.style.setProperty("--thumb", slide.offsetLeft + 8 + (slide.offsetWidth - 16) * player.volume / 100 + "px");
  tip.textContent = player.volume + "%"; tip.classList.add("on");
  clearTimeout(volumeSoon); volumeSoon = setTimeout(() => tip.classList.remove("on"), 1100);
}
function nudgeVolume(step) {
  setVolume((player.muted ? 0 : player.volume) + step);
  if (!$("volume").offsetWidth) toast(`Volume ${player.volume}%`);
}
function applySound() { try { [reel(), player.fade && player.reels[player.fade.from]].forEach(r => r && (player.muted ? r.mute() : r.unMute())); if (!player.fade) reel().setVolume(loud()); } catch { /* not loaded yet */ } drawPlayer(); }
function setSpeed(v) { player.speed = Math.max(.25, Math.min(2, v)); try { reel().setPlaybackRate(player.speed); } catch { /* not loaded yet */ } drawPlayer(); }
function setRepeat(mode) { player.repeat = mode; drawPlayer(); }
function setShuffle(on) {
  if (on === player.shuffle) return;
  player.shuffle = on;
  const head = player.queue.slice(0, player.at + 1), rest = player.queue.slice(player.at + 1);
  player.queue = [...head, ...(on ? shuffled(rest) : rest.sort((a, b) => a.q - b.q))];
  queueChanged(); drawPlayer();
}
function setSleep(minutes) { player.sleepAt = minutes ? Date.now() + minutes * 60000 : 0; player.sleepAfter = false; drawPlayer(); }
function setSleepAfter(on) { player.sleepAfter = on; player.sleepAt = 0; drawPlayer(); }

async function rate(t, like) {
  const pending=mixState.pending, key="rating:"+t.videoId;
  if (pending.has(key)) return;
  pending.add(key);
  const before = t.like || "INDIFFERENT", want = before === like ? "INDIFFERENT" : like;
  setLike(t.videoId, want, false);
  try {
    await act("rate_songs", { rating: { LIKE: "like", DISLIKE: "dislike", INDIFFERENT: "none" }[want], video_ids: [t.videoId] });
    if (pending===mixState.pending) setLike(t.videoId,want);
  }
  catch (e) { if (pending===mixState.pending) {setLike(t.videoId,before,false);problem(e);} }
  finally { pending.delete(key); }
}
function setLike(ids, like, confirmed=true) {
  const these = new Set([ids].flat()), mark = t => { if (these.has(t?.videoId)) t.like = like; };
  for (const id of these) mixState.ratings.set(id,like);
  player.queue.forEach(mark); for (const t of kept.values()) mark(t);
  lists.forEach(l => { (l.stationPool||l.tracks).forEach(mark); l.draw(true); });
  mixState.result?.tracks.forEach(mark);
  if (confirmed) invalidateMix();
  if(confirmed && like==="DISLIKE") {
    const remaining=player.queue.filter((t,i)=>i<=player.at || (!t.auto && !t.recommended) || !these.has(t.videoId));
    if(remaining.length!==player.queue.length){player.queue=remaining;queueChanged();}
  }
  drawSong(); drawMix(); refreshStation();
  notifyRecommendations(confirmed?"rating":"rating-preview",[...these]);
  if ($("now-like")) updateNowControls();
}

/* ---------- time ---------- */
let lastTick = performance.now(), spoken = "";
setInterval(() => {
  const t = now(), at = performance.now(), dt = Math.min(2, (at - lastTick) / 1000);
  lastTick = at;
  if (player.sleepAt && Date.now()>=player.sleepAt) {
    player.sleepAt=0; halt(); toast("Good night. The sleep timer stopped the music."); return;
  }
  if (!t || !player.playing || player.loaded !== t.q || player.preparing || !reel()?.getCurrentTime) return;
  const running = reel().getPlayerState() === 1;
  if (reel().getPlayerState() === 3 && navigator.onLine) { stall.since ||= at; if (at - stall.since > 9000) return void unstick(); } else stall.since = 0;
  if (running) {
    player.time = reel().getCurrentTime(); player.length = reel().getDuration() || player.length;
    if (player.loop?.end && player.time>=player.loop.end) seek(player.loop.start);
    player.heard += dt;
    if (player.heard >= 30 && !player.reported) { player.reported = true; act("report_play", { video_id: t.playId || t.videoId,profile:collectionState.profile }).catch(() => {}); }
  }
  const f = player.fade;
  if (f) {
    if (running && !f.since) f.since = at;
    if (f.since) {
      const k = Math.min(1, (at - f.since) / f.ms);
      reel().setVolume(loud() * Math.sin(k * Math.PI / 2)); player.reels[f.from].setVolume(loud() * Math.cos(k * Math.PI / 2));
      if (k >= 1) endFade();
    }
  } else if (running && player.length && !player.loop?.end) {
    const left = (player.length - player.time) / player.speed, fade = Number(state.settings.crossfade) || 0;
    if (fade && left <= fade && player.length > fade * 3 && !player.sleepAfter && player.repeat !== "one") {
      const more = player.at + 1 < player.queue.length ? player.at + 1 : player.repeat === "all" ? 0 : -1;
      if (more >= 0) { leaveSong(); player.at = more; return void load(0, Math.max(600, left * 1000)); }
    }
    if (left < 45) topUp();
    if (left < 14 && !fade && !player.sleepAfter && player.repeat !== "one") { const t2 = upNext(); if (t2 && t2.q !== t.q && player.ready?.q !== t2.q) getReady(t2); }
  }
  drawTime(); drawLyricLine();
}, 200);

function songEnded() {
  if (player.loop?.end && !player.sleepAfter) { seek(player.loop.start); player.playing=true;reel().playVideo();return; }
  if (player.sleepAfter) { player.sleepAfter = false; halt(); return toast("Good night. The sleep timer stopped the music."); }
  next(true);
}
/* Called whenever a song stops being the current one, however that happens. */
function listenEvent(t) {
  if (!t || player.heard<Math.min(30,(player.length||60)/2)) return null;
  return {...listeningMetadata(t),seconds:Math.round(player.heard),length:Math.round(player.length)};
}
function leaveSong() {
  const t = now();
  const event=listenEvent(t);
  if (event) { act("log_play",event).catch(()=>{}); mixState.loaded=null; }
  player.heard = 0;
}
addEventListener("pagehide", () => {
  remember(true);
  const event=listenEvent(now());
  if (event && navigator.sendBeacon("/api/do/log_play", new Blob([JSON.stringify(event)], { type: "application/json" }))) player.heard=0;
});

/* ---------- drawing ---------- */
function songChanged() {
  drawSong(); queueChanged(); drawPlayer(); lists.forEach(l => l.draw(true)); markShorts();
  drawHello(); drawGroove(); drawFindNow();
  const t = now();
  document.title = t ? `${t.title}, ${t.artists}` : "Moresic";
  if (state.page.name === "now") showNow();
  if (panel.name === "lyrics") showLyrics(); if (panel.name === "related") showRelated();
  if ("mediaSession" in navigator && typeof MediaMetadata!=="undefined") {
    navigator.mediaSession.metadata=t?new MediaMetadata({ title: t.title, artist: t.artists, album: t.album || "", artwork: t.thumb ? [{ src: sized(t.thumb, 512) }] : [] }):null;
  }
}
function drawSong() {
  const t = now();
  const hint = "Open Now playing (N) · Deck, Temple, Coast, Lyrics and Focus";
  $("p-song").innerHTML = t ? `<a class="p-art" href="#/now" title="${hint}" aria-label="Open Now playing" aria-keyshortcuts="N">${pic(t)}${icon("full")}</a>
    <div class="p-details"><a class="p-open" href="#/now" title="${hint}"><span class="p-cue">Now playing ${icon("expand")}</span><span class="t" title="${esc(t.title)}">${esc(t.title)}</span></a><div class="a">${people(t)}</div></div>
    <div class="rate"><button class="icon-btn" data-rate="LIKE" aria-label="Like" title="Like (L)" aria-pressed="${t.like === "LIKE"}">${icon(t.like === "LIKE" ? "liked" : "like")}</button><button class="icon-btn" data-rate="DISLIKE" aria-label="Dislike" title="Dislike" aria-pressed="${t.like === "DISLIKE"}">${icon("dislike")}</button><button class="icon-btn" id="p-dots" aria-label="More for this song" title="More">${icon("dots")}</button></div>`
    : `<a class="idle" href="#/mix">${missingPic("moresic")}<span><b>Ready to listen?</b><small>Open your daily mix</small></span></a>`;
}
/* The Next button says what it leads to. */
function nameNext() {
  const t = now() && upNext();
  $("b-next").title = `Next${t ? `: ${t.title}${t.artists ? " by " + t.artists : ""}` : ""} (Shift + Right)`;
}
let mixDrawing="";
function drawPlayer() {
  const t = now(), b = $("b-play");
  b.innerHTML = icon(player.playing ? "pause" : "play"); b.setAttribute("aria-label", player.playing ? "Pause" : "Play"); b.disabled = !t;
  b.classList.toggle("wait", player.playing && player.waiting);
  ["b-prev", "b-next"].forEach(id => { $(id).disabled = !t; });
  $("b-shuffle").setAttribute("aria-pressed", player.shuffle);
  $("b-repeat").setAttribute("aria-pressed", player.repeat !== "off"); $("b-repeat").setAttribute("aria-label", `Repeat: ${player.repeat}`); $("b-repeat").innerHTML = icon(player.repeat === "one" ? "repeat1" : "repeat");
  $("b-mute").innerHTML = icon(silent() ? "mute" : "vol"); $("b-mute").setAttribute("aria-label", silent() ? "Unmute" : "Mute"); $("b-mute").title = (silent() ? "Unmute" : "Mute") + " (M)"; $("volume").value = player.muted ? 0 : player.volume;
  $("volume").style.setProperty("--amount",$("volume").value+"%");
  nameNext();
  $("b-speed").textContent = player.speed + "×"; $("b-speed").classList.toggle("changed", player.speed !== 1); $("b-sleep").setAttribute("aria-pressed", !!(player.sleepAt || player.sleepAfter));
  $("b-sleep").title = player.sleepAt ? `Stops in ${Math.max(1, Math.round((player.sleepAt - Date.now()) / 60000))} min` : player.sleepAfter ? "Stops after this song" : "Sleep timer";
  document.body.classList.toggle("playing", player.playing);
  if (!state.chat) $("dj-status").textContent = t && player.playing ? `Playing ${t.title}` : "Ready when you are";
  const mixKey=[t?.q,player.playing,player.source].join("|");
  if(mixDrawing!==mixKey){mixDrawing=mixKey;drawMix();document.dispatchEvent(new Event("playbackchange"));}
  if(state.page.name==="now") updateNowControls();
  drawTime(); placeScreen(); remember(); tellDesktop();
}
let showRemaining=store.get("remaining",false);
function drawTime() {
  const at = player.length ? Math.max(0,Math.min(1,player.time / player.length)) : 0, bar = $("seek");
  bar.style.setProperty("--at", dragging ?? at);
  const t=now(), time=Math.floor(dragging!=null?dragging*player.length:player.time), total=Math.floor(player.length);
  if(state.page.name==="now" && $("front")?.dataset.mode==="deck")
    window.temple?.record?.({progress:dragging??at,playing:player.playing&&!player.waiting});
  const key=[t?.q,time,total,showRemaining,player.loop?.start,player.loop?.end].join("|");
  if (key===spoken) return;
  spoken=key;
  $("clock").textContent=clock(time);
  $("length").textContent=showRemaining&&total?"−"+clock(total-time):clock(total);
  $("length").setAttribute("aria-label",$("length").title=showRemaining?"Show total duration":"Show remaining time");
  $("classic-time").textContent=$("clock").textContent+" / "+$("length").textContent;
  $("classic-time").title=$("length").title;
  bar.setAttribute("aria-disabled",!t || !total);
  bar.tabIndex=t && total?0:-1;
  bar.setAttribute("aria-valuemax",Math.max(total,time));bar.setAttribute("aria-valuenow",time);
  bar.setAttribute("aria-valuetext",total ? `${clock(time)} of ${clock(total)}` : clock(time));
  bar.classList.toggle("loop-set",!!player.loop);
  if(player.loop && total) {
    bar.style.setProperty("--loop-start",player.loop.start/total*100+"%");
    bar.style.setProperty("--loop-width",((player.loop.end||player.loop.start)-player.loop.start)/total*100+"%");
  }
  if($("now-time")) $("now-time").textContent=clock(time)+" / "+clock(total);
  if(time%5===0 && dragging==null) remember();
  tellDesktop();
}
let rememberSoon = 0;
function remember(immediate=false) {
  clearTimeout(rememberSoon);
  const save=()=>{
    const from=Math.max(0,player.at-20), slim=t=>({...packSong(t),auto:!!t.auto,recommended:!!t.recommended,mixKey:t.mixKey,discoverKey:t.discoverKey,like:t.like,playId:t.playId});
    store.set("player", {queue:player.queue.slice(from,from+250).map(slim),at:player.at-from,time:player.time,source:player.source,
      shuffle:player.shuffle,repeat:player.repeat,volume:player.volume,muted:player.muted,speed:player.speed});
  };
  if(immediate===true) save(); else rememberSoon=setTimeout(save,250);
}
function restore() {
  if (Array.isArray(saved.queue) && Number.isInteger(saved.at) && canPlay(saved.queue[saved.at])) {
    const safe=saved.queue.filter(canPlay);
    player.at=safe.indexOf(saved.queue[saved.at]); player.queue=safe.map(queued);
    player.time=Math.max(0,Number(saved.time)||0); player.length=Number(now().seconds)||0; player.source=saved.source||"";
  }
  songChanged();
}

/* The video lives in one fixed box that moves over whichever placeholder is on screen. Moving the iframe itself would restart it. */
function placeScreen() {
  const box = $("screen"), mini = $("mini-screen"), onNow = state.page.name === "now";
  mini.hidden = !(now() && player.loaded && state.settings.show_video !== false && !onNow);
  const spot = [...document.querySelectorAll("[data-screen]")].find(el => !el.hidden && el.offsetWidth && getComputedStyle(el).visibility !== "hidden");
  if (!spot || !now() || !player.loaded) return box.classList.remove("on");
  const r = spot.getBoundingClientRect(), frame = onNow ? stage.getBoundingClientRect() : r;
  box.classList.add("on");
  Object.assign(box.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
  box.style.clipPath = `inset(${Math.max(0, frame.top - r.top)}px 0 ${Math.max(0, r.bottom - frame.bottom)}px 0)`;
}
addEventListener("resize", placeScreen);
stage.addEventListener("scroll", () => { if (state.page.name === "now") placeScreen(); }, { passive: true });

/* ---------- wiring ---------- */
let dragging = null;
{
  const bar = $("seek"), where = e => { const r = bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  const preview=e=>{
    const hover=where(e);
    bar.style.setProperty("--hover",`clamp(29px,${hover*100}%,100% - 29px)`);
    $("seek-tip").textContent=player.length?clock(hover*player.length):"";
    if(dragging!=null){dragging=hover;drawTime();}
  };
  bar.onpointerdown=e=>{ if (!now() || !player.length || e.button!==0) return; bar.setPointerCapture(e.pointerId);dragging=where(e);bar.classList.add("dragging");preview(e); };
  bar.onpointermove=preview;
  bar.onpointerup=e=>{ if(dragging!=null){dragging=null;bar.classList.remove("dragging");seek(where(e)*player.length);} };
  bar.onpointercancel=bar.onlostpointercapture=()=>{if(dragging!=null){dragging=null;bar.classList.remove("dragging");drawTime();}};
  bar.onkeydown=e=>{
    const step={ArrowLeft:-5,ArrowRight:5,ArrowUp:5,ArrowDown:-5,PageDown:-30,PageUp:30,Home:-player.time,End:player.length}[e.key];
    if(step!=null && !e.shiftKey){e.preventDefault();e.stopPropagation();seek(player.time+step);}
  };
}
$("length").onclick=()=>{showRemaining=!showRemaining;store.set("remaining",showRemaining);drawTime();};
$("classic-time").onclick=()=>$("length").click();
$("b-play").onclick = toggle; $("b-next").onclick = () => next(); $("b-prev").onclick = previous;
$("b-shuffle").onclick = () => setShuffle(!player.shuffle);
$("b-repeat").onclick = () => setRepeat({ off: "all", all: "one", one: "off" }[player.repeat]);
$("b-mute").onclick = () => mute(); $("volume").oninput = e => setVolume(+e.target.value);
$("player").addEventListener("wheel", e => { if (e.target.closest(".vol")) { e.preventDefault(); setVolume(player.volume - Math.sign(e.deltaY) * 5); } }, { passive: false });
function speedMenu(at) {
  openMenu(at,[{head:"Playback speed"},...[.25,.5,.75,1,1.25,1.5,1.75,2].map(v=>({text:v===1?"Normal speed":v+"×",on:v===player.speed,run:()=>setSpeed(v)}))]);
}
function sleepMenu(at) {
  openMenu(at,[{head:player.sleepAt?`Stops in ${Math.max(1,Math.ceil((player.sleepAt-Date.now())/60000))} min`:"Sleep timer"},
    ...[5,10,20,30,45,60,90].map(m=>({text:`In ${m} minutes`,run:()=>{setSleep(m);toast(`The music stops in ${m} minutes.`);}})),
    {text:"After this song",on:player.sleepAfter,run:()=>setSleepAfter(!player.sleepAfter)},
    {text:"Custom timer",icon:"time",run:async()=>{
      const value=await ask({title:"Sleep timer",yes:"Set timer",body:'<label class="form">Minutes<input name="minutes" type="number" value="15" min="1" max="1440" required></label>'});
      if(value) {setSleep(+value.minutes); toast(`The music stops in ${value.minutes} min.`);}
    }},
    player.sleepAt || player.sleepAfter ? {text:"Cancel timer",icon:"x",run:()=>setSleep(0)} : null]);
}
function loopMoment() {
  if(!now() || !player.length) return;
  if(!player.loop) {
    if (player.time>player.length-1) return toast("Set the start at least one second before the end.");
    player.loop={start:player.time};
    toast(`Loop starts at ${clock(player.time)}. Choose the end as you listen.`,"Cancel",()=>{player.loop=null;drawTime();});
  } else if(!player.loop.end) {
    if(player.time<player.loop.start+1) return toast("Set the end at least one second after the start.");
    player.loop.end=player.time; seek(player.loop.start);
    toast(`Looping ${clock(player.loop.start)} to ${clock(player.loop.end)}.`,"Stop loop",()=>{player.loop=null;drawTime();});
  } else player.loop=null;
  drawTime();
  if(state.page.name==="now") updateNowControls();
}
const loopTitle=()=>!player.loop?"Set loop start":!player.loop.end?"Set loop end":`Stop loop · ${clock(player.loop.start)}–${clock(player.loop.end)}`;
function playbackMenu(at) {
  const t=now();
  openMenu(at,[
    t && {head:t.title},
    t && {icon:"full",text:"Now playing",run:()=>go("now")},
    t && {icon:"dots",text:"Song options",run:()=>trackMenu(at,[t])},
    {icon:"queue",text:"Queue",run:()=>showPanel("queue")},
    t && {icon:"lyrics",text:"Lyrics",run:()=>showPanel("lyrics")},
    t && {icon:"mark",text:"Bookmark this moment",run:()=>bookmarkMoment()},
    t && {icon:"down",text:"Save queue",run:()=>saveSession()},
    "-",
    {icon:"shuffle",text:"Shuffle",on:player.shuffle,run:()=>setShuffle(!player.shuffle)},
    {icon:player.repeat==="one"?"repeat1":"repeat",text:"Repeat · "+player.repeat,run:()=>$("b-repeat").click()},
    {icon:"time",text:`Speed · ${player.speed}×`,run:()=>speedMenu(at)},
    {icon:"moon",text:$("b-sleep").title,run:()=>sleepMenu(at)},
    t && player.length>0 && {icon:"repeat",text:loopTitle(),run:loopMoment},
    player.loop && !player.loop.end && {icon:"x",text:"Cancel loop",run:()=>{player.loop=null;drawTime();}},
    {icon:silent()?"mute":"vol",text:silent()?"Unmute":"Mute",run:()=>mute()},
    native && {icon:"mini",text:"Small player",run:()=>$("b-mini").click()},
    t && {icon:"panel",text:document.body.classList.contains("focused")?"Exit focus mode":"Focus mode",run:()=>focusMode()},
  ]);
}
$("b-speed").onclick=e=>speedMenu(e.currentTarget);
$("b-sleep").onclick=e=>sleepMenu(e.currentTarget);
$("b-options").onclick=e=>playbackMenu(e.currentTarget);
$("p-song").onclick = e => { const r = e.target.closest("[data-rate]"); if (r) rate(now(), r.dataset.rate); if (e.target.closest("#p-dots")) trackMenu(e.target.closest("button"), [now()]); };
$("b-now").onclick = e => { if (state.page.name === "now") { e.preventDefault(); closeNow(); } };
if ("mediaSession" in navigator) for (const [k,f] of Object.entries({
  play:()=>!player.playing && toggle(),pause:()=>player.playing && toggle(),stop:halt,nexttrack:()=>next(),previoustrack:previous,seekto:d=>seek(d.seekTime),
  seekbackward:d=>seek(player.time-(d.seekOffset||10)),seekforward:d=>seek(player.time+(d.seekOffset||10))
})) { try { navigator.mediaSession.setActionHandler(k,f); } catch { /* not supported here */ } }
