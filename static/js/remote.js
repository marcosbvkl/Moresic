"use strict";
/* The DJ's hands on this page. Each name is a player or screen tool in moresic/actions.py. */

const place = t => ({ title: t.title, artists: t.artists, id: t.videoId });
function describePlayer() {
  const t = now();
  return {
    playing: t ? { ...place(t), album: t.album, liked: t.like === "LIKE", paused: !player.playing, position_seconds: Math.round(player.time), length_seconds: Math.round(player.length) } : null,
    queue_position: player.at + 1, queue_length: player.queue.length, from: player.source,
    coming_up: player.queue.slice(player.at + 1, player.at + 31).map((x, i) => ({ position: player.at + 2 + i, ...place(x), ...(x.auto ? { added_by_autoplay: true } : {}) })),
    volume: player.volume, muted: player.muted, speed: player.speed, shuffle: player.shuffle, repeat: player.repeat,
    sleep_minutes_left: player.sleepAt ? Math.round((player.sleepAt - Date.now()) / 60000) : null, sleep_after_song: player.sleepAfter,
  };
}
const need = () => { if (!now()) throw new Error("Nothing is in the player."); };
const spot = n => { const i = n - 1; if (!Number.isInteger(i) || !player.queue[i]) throw new Error(`There is no song at position ${n}. The queue has ${player.queue.length}.`); return i; };

const REMOTE = {
  play({ tracks, source, shuffle, index }) { if (shuffle) playShuffled(tracks, source); else { if (tracks.length > 1) setShuffle(false); play(tracks, index, source); } return place(now()); },
  enqueue({ tracks, where }) { enqueue(tracks, where); return player.queue.length; },
  queue_ids: () => [...new Set(player.queue.map(t => t.videoId))],
  download({ url }) { if (!url.startsWith("/api/export/")) throw new Error("Not a download."); download(url); return true; },
  get_player: describePlayer,
  control_player({ button }) {
    if (!["mute", "unmute"].includes(button)) need();
    ({ play: () => player.playing || toggle(), pause: () => player.playing && toggle(), next: () => next(), previous: () => { player.time = 0; previous(); }, restart: () => seek(0), stop, mute: () => mute(true), unmute: () => mute(false) })[button]();
    return describePlayer().playing;
  },
  seek_player({ seconds, skip }) { need(); if (seconds == null && skip == null) throw new Error("Say where to go."); seek(seconds ?? player.time + skip); return { position_seconds: Math.round(player.time) }; },
  set_player(o) {
    if (o.volume != null) setVolume(o.volume); if (o.speed != null) setSpeed(o.speed); if (o.shuffle != null) setShuffle(o.shuffle); if (o.repeat) setRepeat(o.repeat);
    if (o.sleep_minutes != null) setSleep(o.sleep_minutes); if (o.sleep_after_song != null) setSleepAfter(o.sleep_after_song);
    const { volume, speed, shuffle, repeat, sleep_minutes_left, sleep_after_song } = describePlayer();
    return { volume, speed, shuffle, repeat, sleep_minutes_left, sleep_after_song };
  },
  edit_queue({ change, position, to }) {
    need();
    if (change === "clear") clearQueue(); if (change === "shuffle") shuffleRest(); if (change === "remove") removeAt(spot(position)); if (change === "play") jump(spot(position)); if (change === "move") moveTo(spot(position), spot(to));
    const d = describePlayer(); return { queue_length: d.queue_length, playing: d.playing, coming_up: d.coming_up.slice(0, 10) };
  },
  open_page({ page, id }) {
    if (["playlist", "album", "artist", "podcast", "mood", "search"].includes(page) && !id) throw new Error(`Opening ${page} needs an id.`);
    if (page === "history") go("library", "history"); else go(page, id);
    if (small()) setView("stage");
    return { opened: page };
  },
  show_panel({ panel: name }) { showPanel(name); return { showing: name }; },
};
async function answerPage(e) {
  let value;
  try { value = { result: await REMOTE[e.name](e.args) ?? true }; } catch (err) { value = { error: err.message }; }
  await api("/api/answer", { id: e.id, value }).catch(() => {});
}
