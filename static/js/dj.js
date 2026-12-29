"use strict";
/* The side panel: the DJ conversation, the queue, lyrics and related music. The marble bust above it is in scenes/temple.js. */

const panel = { name: "dj" };
function showPanel(name, reveal = true) {
  if (!["dj", "queue", "lyrics", "related"].includes(name)) return;
  if (reveal && document.body.classList.contains("focused")) focusMode(false);
  panel.name = name;
  if (reveal && !visiblePanel()) setDock(true);
  syncTabs();
  document.querySelectorAll("#ptabs button").forEach(b => { b.setAttribute("aria-selected", b.dataset.panel === name); b.tabIndex = b.dataset.panel === name ? 0 : -1; });
  ["dj", "queue", "lyrics", "related"].forEach(p => { $("p-" + p).hidden = p !== name; });
  if (name === "dj" && visiblePanel()) requestAnimationFrame(raiseScenes);
  if (name === "queue") drawQueue(); if (name === "lyrics") showLyrics(); if (name === "related") showRelated();
}
$("ptabs").onclick = e => { const b = e.target.closest("button"); if (b) showPanel(b.dataset.panel); };
$("ptabs").onkeydown = e => { const all = ["dj", "queue", "lyrics", "related"], step = { ArrowRight: 1, ArrowLeft: 3 }[e.key]; if (step) { e.stopPropagation(); showPanel(all[(all.indexOf(panel.name) + step) % 4]); $("ptabs").querySelector('[aria-selected="true"]').focus(); } };

/* ---------- up next ---------- */
function queueChanged() {
  queuePanel.changed(); nameNext();
  if (panel.name === "queue") drawQueue();
  if (panel.name === "related") refreshRelatedButtons();
  if (state.page.name==="now" && typeof updateNowControls==="function") updateNowControls();
  onQueueMixChange();
  remember();
}
function drawQueue() { queuePanel.draw(); }

const queuePanel = (() => {
  const host = $("p-queue"), size = 50, history = [];
  let page = 0, query = "", matches = [], active = null, editing = false, changing = false;
  const duration = t => {
    if (Number(t.seconds) > 0) return Math.floor(Number(t.seconds));
    return /^\d+(?::[0-5]\d){1,2}$/.test(t.duration) ? t.duration.split(":").reduce((a,n)=>a*60+Number(n),0) : 0;
  };
  function button(action, symbol, label, text="", disabled=false) {
    return `<button data-q="${action}" class="${text ? "q-tool" : "icon-btn"}" aria-label="${label}" title="${label}" ${disabled?"disabled":""}>${icon(symbol)}${text}</button>`;
  }
  function draw() {
    const q = player.queue, current = now();
    const wasFilter = document.activeElement === $("q-filter"), cursor = $("q-filter")?.selectionStart;
    const top = $("q-scroll")?.scrollTop || 0, follow = active !== current;
    active = current;
    if (!q.length) {
      query = ""; page = 0;
      host.innerHTML = `<div class="pane-empty">${icon("queue")}<h2>Your queue is empty</h2>
        <p>Start a song or add a few from a mix.</p><a class="btn flood" href="#/mix">Open your mix</a>
        ${history.length ? button("undo","undo","Undo last queue edit","Undo") : ""}</div>`;
      return;
    }
    let seconds=0, unknown=0;
    const remaining = q.length - player.at - 1;
    for (let i=player.at+1;i<q.length;i++) {
      const value=duration(q[i]);
      if (value) seconds+=value; else unknown++;
    }
    if (follow && !query) page=Math.floor(Math.max(0, player.at) / size);
    const length = seconds ? clock(seconds)+(unknown ? "+" : "") : unknown ? "Unknown length" : "";
    const activeLabel = state.settings.autoplay ? "Stop adding similar songs" : "Continue with similar songs when the queue ends";
    host.innerHTML = `<div class="q-head">
      <div class="q-heading"><div><h2>Up next</h2>
        <p id="q-count" title="${unknown ? plural(unknown)+" with unknown duration" : "After the current song"}">${plural(remaining)}${length ? " · "+length : ""}</p></div>
        <button class="q-radio" data-q="auto" role="switch" aria-checked="${!!state.settings.autoplay}" title="${activeLabel}" ${changing?"disabled":""}>Auto radio<i></i></button>
      </div>
      ${player.source ? `<p class="q-source" title="${esc(player.source)}">${icon("queue")}${esc(player.source)}</p>` : ""}
      <div class="q-tools">
        ${button("save","mark","Save queue on this device","Save")}
        ${button("blend","spark","Blend songs from this queue","Blend")}
        ${button("mix","shuffle","Shuffle upcoming songs","",remaining<2)}
        ${button("undo","undo","Undo last queue edit","",!history.length)}
        ${button("actions","dots","Queue options")}
      </div>
      <label class="q-field">${icon("search")}<input type="search" id="q-filter" value="${esc(query)}" maxlength="300" placeholder="Filter queue" aria-label="Filter queue" aria-controls="q-rows" autocomplete="off" spellcheck="false"></label>
      <div id="q-page"></div>
      <span class="pane-sr" id="q-hint">Use Alt and the up or down arrow to move a song. Delete removes it. Control or Command Z undoes an edit.</span>
      <span class="pane-sr" id="q-alert" role="status"></span>
    </div><div class="scroll" id="q-scroll"><div id="q-rows" role="list" aria-label="Queue"></div></div>`;
    drawRows();
    if (follow && !query) locate(player.at);
    else $("q-scroll").scrollTop=top;
    if (wasFilter) {
      $("q-filter").focus({preventScroll:true});
      if (cursor!=null) $("q-filter").setSelectionRange(cursor,cursor);
    }
  }
  function drawRows() {
    const q = player.queue, filter = trackFilter.compile(query);
    matches = filter.indices(q);
    const total = matches.length, last = Math.max(0,Math.ceil(total / size)-1);
    page = Math.max(0,Math.min(last,page));
    const start = page * size, end = Math.min(total,start+size);
    const count = last ? `${fmt(start+1)}–${fmt(end)} of ${fmt(total)}`
      : query ? plural(total,"result") : `${fmt(player.at+1)} of ${fmt(total)}`;
    $("q-page").innerHTML=`<button data-q="current" title="Find the current song">${icon("bars")}Now playing</button>
      <span role="status">${count}</span>${last ? button("prev","back","Previous queue page","",!page)+button("next","fwd","Next queue page","",page===last) : ""}`;
    $("q-rows").innerHTML=matches.slice(start,end).map((i,n)=>{
      const t=q[i], current = i === player.at, radio = t.auto && i > player.at, secs=duration(t);
      return `<div data-at="${i}" class="short q-song${current ? " now" : ""}" role="listitem" aria-posinset="${start+n+1}" aria-setsize="${total}" draggable="true" ${current?'aria-current="true"':""}>
        <span class="q-number" title="${radio ? "Added by auto radio" : "Drag to reorder"}">${current ? icon("bars") : radio ? icon("radio") : fmt(i+1)}</span>
        ${pic(t)}
        <div class="q-text"><button class="t" title="${esc(t.title)}" aria-describedby="q-hint" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Delete" aria-label="Play ${esc(t.title)}${radio?", added by auto radio":""}">${filter.mark(t.title,"title")}</button>
          <div class="a">${people(t)}</div></div>
        <span class="q-length">${secs?clock(secs):"—"}</span>
        <button class="icon-btn" data-more aria-label="Queue options for ${esc(t.title)}">${icon("dots")}</button>
      </div>`;
    }).join("") || `<div class="pane-empty">${icon("search")}<h2>No matches</h2><button class="btn quiet" data-q="reset">Clear filter</button></div>`;
  }
  function locate(i, focus=false) {
    const box=$("q-scroll");
    if (!box) return;
    const index=matches.indexOf(i);
    if (index<0) return;
    if (Math.floor(index/size)!==page) { page=Math.floor(index/size); drawRows(); }
    const row=box.querySelector(`[data-at="${i}"]`);
    if (!row) return;
    if (focus) row.querySelector("button.t").focus({preventScroll:true});
    const rect=row.getBoundingClientRect(), area=box.getBoundingClientRect();
    if (rect.top<area.top || rect.bottom>area.bottom) box.scrollTop+=rect.top-area.top-(area.height-rect.height)/3;
  }
  function changed() {
    // An undo must never discard songs added elsewhere or a new playback session.
    if (!editing) history.length=0;
  }
  function edit(action, message, focus=null) {
    const q=player.queue, current=now();
    history.push({tracks:q.slice(),auto:new Set(q.filter(t=>t.auto)),current,source:player.source,time:player.time});
    while (history.length>Math.max(1,Math.min(10,Math.floor(30000/q.length)))) history.shift();
    editing=true;
    invalidateRadio();
    try { action(); } finally { editing=false; }
    if ($("q-alert")) $("q-alert").textContent=message;
    if (focus!=null) locate(Math.min(player.queue.length-1,focus),true);
  }
  function undo() {
    const snapshot=history.pop();
    if (!snapshot) return;
    const current=now();
    invalidateRadio();
    const protectedThrough=snapshot.tracks.indexOf(current||snapshot.current);
    player.queue=snapshot.tracks.filter((t,i)=>i<=protectedThrough || (!snapshot.auto.has(t) && !t.recommended) || eligiblePick(t));
    for (const t of player.queue) { if (snapshot.auto.has(t)) t.auto=true; else delete t.auto; }
    player.at=player.queue.indexOf(current);
    player.source=snapshot.source;
    editing=true;
    try {
      if (player.at<0) {
        player.at=Math.max(0,player.queue.indexOf(snapshot.current));
        player.time=snapshot.time;
        player.length=duration(now());
        songChanged();
      } else queueChanged();
    } finally { editing=false; }
    if ($("q-alert")) $("q-alert").textContent="Undid the last queue edit.";
    locate(player.at,true);
  }
  function move(from,to) {
    const song=player.queue[from];
    if (!song || to===from || !player.queue[to]) return;
    edit(()=>moveTo(from,to),`Moved ${song.title} to position ${to+1}.`,to);
  }
  function remove(i) {
    const t=player.queue[i];
    if (t) edit(()=>removeAt(i),`Removed ${t.title}.`,i);
  }
  function trim(kind) {
    const ids=new Set(), q=player.queue;
    const remaining=q.filter((t,i)=>{
      const keys=[t.videoId,t.playId].filter(Boolean), repeated=keys.some(k=>ids.has(k));
      keys.forEach(k=>ids.add(k));
      if (i<=player.at) return true;
      return kind==="unique" ? !repeated : kind==="manual" && !t.auto;
    });
    const count=q.length-remaining.length;
    if (!count) return toast(kind==="unique" ? "No upcoming duplicates." : "Nothing to remove.");
    edit(()=>{player.queue=remaining;queueChanged();},`Removed ${plural(count)}.`);
    toast(`Removed ${plural(count)}.`);
  }
  async function auto() {
    if (changing) return;
    changing=true;
    const next=!state.settings.autoplay, current=now(), profile=collectionState.profile;
    draw();
    try {
      await change("autoplay",next);
      if (state.settings.autoplay!==next) return;
      document.querySelectorAll('[data-set="autoplay"]').forEach(b=>{ b.checked=next; });
      if (profile!==collectionState.profile || current!==now()) return;
      invalidateRadio();
      if (next) topUp();
      else if (player.queue.some((t,i)=>i>player.at && t.auto)) trim("manual");
    } finally {
      changing=false;
      if (panel.name==="queue") { draw(); host.querySelector('[data-q="auto"]')?.focus({preventScroll:true}); }
    }
  }
  function more(button,i) {
    const t=player.queue[i], where=()=>player.queue.indexOf(t);
    const next=()=>move(where(),where()<player.at ? player.at : player.at+1);
    openMenu(button,[
      i!==player.at && i!==player.at+1 && {text:"Play next",icon:"next",run:next},
      i>0 && {text:"Move up",icon:"up",run:()=>move(where(),where()-1)},
      i<player.queue.length-1 && {text:"Move down",icon:"down",run:()=>move(where(),where()+1)},
      i<player.queue.length-1 && {text:"Move to end",icon:"queue",run:()=>move(where(),player.queue.length-1)},
      {text:"Remove from queue",icon:"x",run:()=>remove(where())},
      "-",{text:"More for this song",icon:"dots",run:()=>trackMenu(button,[t])}
    ]);
  }
  const commands={
    save:()=>saveSession(),
    blend:()=>blendDialog(player.queue.slice(player.at,player.at+4)),
    mix:()=>edit(shuffleRest,"Shuffled upcoming songs."),
    actions:b=>openMenu(b,[
      {text:"Save as a playlist",icon:"new",run:()=>newPlaylist([...new Set(player.queue.map(t=>t.videoId))],player.source)},
      {text:"Remove upcoming duplicates",icon:"list",run:()=>trim("unique")},
      {text:"Clear upcoming songs",icon:"x",run:()=>trim("all")},
      player.queue.length>1 && {text:"Keep only the current song",icon:"trash",run:()=>edit(clearQueue,"Cleared the queue.")},
      {text:"Find the current song",icon:"bars",run:()=>commands.current()}
    ]),
    prev:()=>turn(-1),next:()=>turn(1),undo,auto,
    reset:()=>{query="";page=0;draw();$("q-filter")?.focus();},
    current:()=>{query="";page=Math.floor(player.at/size);draw();locate(player.at,true);}
  };
  function turn(direction) {
    page+=direction;
    drawRows();
    $("q-scroll").scrollTop=0;
    const buttons=[...$("q-page").querySelectorAll(".icon-btn:not(:disabled)")];
    buttons.at(direction>0?-1:0)?.focus();
  }
  host.oninput=e=>{
    if(e.target.id!=="q-filter") return;
    query=e.target.value; page=0; drawRows(); $("q-scroll").scrollTop=0;
  };
  host.onclick=e=>{
    const command=e.target.closest("[data-q]"), row=e.target.closest("[data-at]");
    if(command) return commands[command.dataset.q]?.(command);
    if(!row || e.target.closest("a")) return;
    e.stopPropagation();
    const i=+row.dataset.at, b=e.target.closest("[data-more]");
    if (b) more(b,i); else if (i!==player.at) jump(i); else toggle();
  };
  host.oncontextmenu=e=>{
    const row=e.target.closest("[data-at]");
    if(!row || e.target.closest("a")) return;
    e.preventDefault();e.stopPropagation();more(row.querySelector("[data-more]"),+row.dataset.at);
  };
  host.onkeydown=e=>{
    if(e.target.id==="q-filter"){
      if(e.key==="Escape"){e.preventDefault();e.stopPropagation();commands.reset();}
      if(e.key==="Enter" && matches.length){e.preventDefault();locate(matches[0],true);}
      return;
    }
    const row=e.target.closest("[data-at]"), i=+row?.dataset.at;
    if((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="z") {e.preventDefault();return undo();}
    if(e.key==="/" && $("q-filter")){e.preventDefault();return $("q-filter").focus();}
    if(!row || !["ArrowDown","ArrowUp","Home","End","Delete"].includes(e.key)) return;
    e.preventDefault();e.stopPropagation();
    if(e.key==="Delete") return remove(i);
    const step=e.key==="ArrowUp" ? -1 : 1;
    if(e.altKey) return move(i,e.key==="Home"?0:e.key==="End"?player.queue.length-1:i+step);
    const goal=e.key==="Home"?matches[0]:e.key==="End"?matches.at(-1):matches[matches.indexOf(i)+step];
    if(goal!==undefined) locate(goal,true);
  };
  const clearDrop=()=>host.querySelectorAll(".above,.below").forEach(r=>r.classList.remove("above","below"));
  const after=(row,e)=>e.clientY>row.getBoundingClientRect().top+row.offsetHeight/2;
  host.ondragstart=e=>{
    const row=e.target.closest("[data-at]");
    if (!row || e.target.closest("a")) return e.preventDefault();
    startDrag(e,[player.queue[+row.dataset.at]],{queueAt:+row.dataset.at});
  };
  host.ondragover=e=>{
    if(!drag) return;
    e.preventDefault();clearDrop();
    const row=e.target.closest("[data-at]");
    if(row) row.classList.add(after(row,e)?"below":"above");
  };
  host.ondragleave=e=>{if(!host.contains(e.relatedTarget)) clearDrop();};
  host.ondragend=clearDrop;
  host.ondrop=e=>{
    if(!drag) return;
    e.preventDefault();
    const row=e.target.closest("[data-at]"), d=drag;
    const to=row ? +row.dataset.at+Number(after(row,e)) : player.queue.length;
    clearDrop();endDrag();
    if(d.queueAt!=null){
      const from=player.queue.indexOf(d.tracks[0]);
      if (from>=0 && row) move(from,to-(from<to?1:0));
      return;
    }
    if (!row || !now()) return enqueue(d.tracks);
    const fresh=d.tracks.filter(canPlay).map(queued), current=now();
    if(fresh.length) edit(()=>{
      player.queue=[...player.queue.slice(0,to),...fresh,...player.queue.slice(to)];
      player.at=player.queue.indexOf(current);queueChanged();
    },`Added ${plural(fresh.length)}.`,to);
  };
  return {draw,changed,reset(){ history.length=0; query=""; page=0; active=null; }};
})();

/* ---------- lyrics ---------- */
// One lookup per song. The side panel and Now Playing can independently
// follow, browse, focus and seek the same timed lines.
let lyrics = null;
const lyricViews = new WeakMap();
const showLyrics = () => lyricsInto($("p-lyrics"));
function lyricData(d) {
  const timed=[];
  const lines=(Array.isArray(d.timed)?d.timed:[]).filter(l=>l && Number.isFinite(l.t) && l.t>=0).sort((a,b)=>a.t-b.t);
  for (const line of lines) {
    const text=String(line.text||"").trim();
    if (timed.length && timed.at(-1).t===line.t) {
      if (text) timed.at(-1).text=[timed.at(-1).text,text].filter(Boolean).join("\n");
    } else timed.push({t:line.t,text});
  }
  return {timed,text:String(d.text||"").trim(),source:String(d.source||"")};
}
async function lyricsInto(host) {
  if (!host) return;
  const t=now();
  host.classList.add("verse-host");
  if (!t) {
    lyrics=null;lyricViews.delete(host);
    host.innerHTML=`<div class="pane-empty">${icon("lyrics")}<h2>Nothing is playing</h2><p>Start a song to see its lyrics.</p></div>`;
    return;
  }
  const id=t.videoId, fallback=!!state.settings.lyrics_fallback, profile=collectionState.profile;
  if (!lyrics || lyrics.id!==id || lyrics.fallback!==fallback || lyrics.profile!==profile) {
    lyrics={id,fallback,profile,line:-1,request:act("get_lyrics",{video_id:id}).then(lyricData).catch(()=>null)};
  }
  const job=lyrics;
  if(lyricViews.get(host)?.job===job && host.querySelector(".verse-scroll")) return drawLyricLine(true);
  lyricViews.delete(host);
  host.innerHTML=`<p class="pane-loading" role="status">${icon("lyrics")}Finding lyrics…</p>`;
  const data=await job.request;
  if (lyrics!==job || !host.isConnected || now()?.videoId!==id || collectionState.profile!==profile) return;
  job.data=data;
  if (!data || !(data.text || data.timed.length)) {
    host.innerHTML=`<div class="pane-empty">${icon("lyrics")}<h2>${data?"No lyrics for this song":"Couldn’t load lyrics"}</h2>
      <p>${data?"Lyrics aren’t available for this recording.":"Check your connection and try again."}</p>
      ${!data?'<button class="btn quiet">Try again</button>':""}</div>`;
    if (!data) host.querySelector("button").onclick=()=>{
      lyrics=null;
      if(panel.name==="lyrics") showLyrics();
      if($("now-lyrics")) lyricsInto($("now-lyrics"));
    };
    return;
  }
  const timed=!!data.timed.length, large=store.get("largeLyrics",false);
  const source=data.source && (/^source/i.test(data.source) ? data.source : "Lyrics from "+data.source);
  const lines=timed ? data.timed.map((line,i)=>`<button type="button" data-t="${line.t}" tabindex="${i?-1:0}" aria-description="Seek to ${clock(line.t)}${line.text?"":", instrumental"}">
      <span class="verse-time">${clock(line.t)}</span><span dir="auto">${esc(line.text)||"♪"}</span></button>`).join("")
    : data.text.split(/\r?\n/).map(text=>`<p dir="auto">${esc(text)||"&nbsp;"}</p>`).join("");
  host.innerHTML=`<div class="verse-head">
      <div class="verse-title"><strong title="${esc(t.title)}">${esc(t.title)}</strong><small>${timed?"Synced lyrics":"Lyrics"}</small></div>
      <button class="verse-font" aria-label="Larger lyrics" title="Larger lyrics" aria-pressed="${large}">Aa</button>
      ${timed?'<button class="verse-follow" aria-description="Automatic lyric scrolling" aria-pressed="true"></button>':""}
    </div>
    <div class="verse-scroll scroll" role="region" aria-label="Lyrics for ${esc(t.title)}" tabindex="0">
      <div class="words ${timed?"timed":"plain"}">${lines}${source?`<div class="src">${esc(source)}</div>`:""}</div>
    </div>`;
  host.classList.toggle("verse-large",!!large);
  host.querySelector(".verse-font").onclick=()=>{
    const on=!host.classList.contains("verse-large");
    store.set("largeLyrics",on);
    document.querySelectorAll(".verse-host").forEach(el=>{
      el.classList.toggle("verse-large",on);
      el.querySelector(".verse-font")?.setAttribute("aria-pressed",on);
    });
    drawLyricLine(true);
  };
  const box=host.querySelector(".verse-scroll"), follow=host.querySelector(".verse-follow");
  const view={job,box,follow,buttons:[...box.querySelectorAll("[data-t]")],following:true,at:-1,tab:0,target:0,scrollUntil:0};
  lyricViews.set(host,view);
  if (!timed) return;
  const setFollow=on=>{
    view.following=on;
    follow.setAttribute("aria-pressed",on);
    follow.title=on?"Pause automatic scrolling":"Return to the current line";
    follow.innerHTML=icon(on?"bars":"down")+(on?"Following":"Follow");
    if (on) drawLyricLine(true);
    else box.scrollTo({top:box.scrollTop,behavior:"instant"});
  };
  const pause=()=>{if(view.following) setFollow(false);};
  follow.onclick=()=>setFollow(!view.following);
  box.onwheel=e=>{if(e.deltaY)pause();};
  box.addEventListener("touchmove",pause,{passive:true});
  box.onpointerdown=e=>{if(e.target===box) pause();};
  box.onscroll=()=>{
    if(performance.now()>view.scrollUntil && Math.abs(box.scrollTop-view.target)>2) pause();
  };
  box.onclick=e=>{
    const line=e.target.closest("[data-t]");
    if(!line || now()?.videoId!==id || lyrics!==job) return;
    seek(+line.dataset.t);
    setFollow(true);
  };
  box.onkeydown=e=>{
    const i=view.buttons.indexOf(e.target), from=i>=0?i:Math.max(0,view.at);
    if(e.key==="Escape") {
      e.preventDefault();e.stopPropagation();
      setFollow(true);view.buttons[Math.max(0,view.at)]?.focus({preventScroll:true});
      return;
    }
    const next=({ArrowDown:from+1,ArrowUp:from-1,Home:0,End:view.buttons.length-1,PageDown:from+5,PageUp:from-5})[e.key];
    if(next==null) return;
    e.preventDefault();e.stopPropagation();
    pause();
    const dest=Math.max(0,Math.min(next,view.buttons.length-1));
    lyricTab(view,dest);
    view.buttons[dest].focus({preventScroll:true});
    view.buttons[dest].scrollIntoView({block:"nearest",behavior:"instant"});
  };
  setFollow(true);
}
function lyricTab(view,index) {
  if (view.tab===index) return;
  view.buttons[view.tab].tabIndex=-1;
  view.tab=index;
  view.buttons[index].tabIndex=0;
}
function drawLyricLine(force=false) {
  const list=lyrics?.data?.timed;
  if (!list?.length || lyrics.id!==now()?.videoId) return;
  let low=0, high=list.length;
  while(low<high) {
    const middle=(low+high)>>>1;
    if(list[middle].t<=player.time+.12) low=middle+1; else high=middle;
  }
  const at=low-1;
  if (lyrics.line===at && !force) return;
  lyrics.line=at;
  for (const host of document.querySelectorAll(".verse-host")) {
    const view=lyricViews.get(host);
    if(!view || view.job!==lyrics) continue;
    const {box,buttons}=view, current=buttons[at], old=buttons[view.at];
    if(old) {old.classList.remove("sung");old.removeAttribute("aria-current");}
    if(current) {current.classList.add("sung");current.setAttribute("aria-current","true");}
    view.at=at;
    if(!view.following || !box.clientHeight) continue;
    lyricTab(view,Math.max(0,at));
    const offset=current ? box.scrollTop+current.getBoundingClientRect().top-box.getBoundingClientRect().top-box.clientHeight*.32 : 0;
    view.target=Math.max(0,Math.min(offset,box.scrollHeight-box.clientHeight));
    const smooth=!force && !calm.matches;
    view.scrollUntil=smooth ? performance.now()+700 : 0;
    box.scrollTo({top:view.target,behavior:smooth?"smooth":"instant"});
  }
}

/* ---------- related ---------- */
let relatedPanel=null;
document.addEventListener("recommendationchange",event=>{
  if(event.detail?.signal==="profile") {
    relatedPanel=null;lyrics=null;
    queuePanel.reset();
    $("p-related").replaceChildren();
    $("p-related").onclick=null;
    $("p-lyrics").replaceChildren();
    if(panel.name==="queue") drawQueue();
    if(panel.name==="related") showRelated();
    if(panel.name==="lyrics") showLyrics();
    if($("now-lyrics")?.classList.contains("verse-host")) lyricsInto($("now-lyrics"));
    return;
  }
  if(panel.name!=="related" || !relatedPanel?.rows) return;
  if(event.detail?.signal?.startsWith("undo")) showRelated(true);
  else drawRelated(relatedPanel);
});
function refreshRelatedButtons() {
  const rows=relatedPanel?.songs;
  if(!rows) return;
  const queuedIds=new Set(player.queue.flatMap(t=>[t.videoId,t.playId].filter(Boolean)));
  let count=0;
  $("p-related").querySelectorAll("[data-related-index]").forEach(item=>{
    const t=rows[+item.dataset.relatedIndex], b=item.querySelector("[data-add]");
    if(!t || !b) return;
    item.hidden=!eligiblePick(t);
    const added=queuedIds.has(t.videoId);
    b.disabled=added;
    b.title=added?"Already in the queue":"Add to queue";
    b.setAttribute("aria-label",added?t.title+" is in the queue":"Add "+t.title+" to queue");
    b.innerHTML=icon(added?"check":"queue");
    if(!added && !item.hidden) count++;
  });
  const all=$("p-related").querySelector("[data-related=queue]");
  if (all) { all.disabled=!count; all.textContent=count ? "Queue "+fmt(count) : "Queued"; }
}
function drawRelated(job) {
  const host=$("p-related"), t=now();
  if (!t || job!==relatedPanel || t.videoId!==job.id || t.q!==job.q || collectionState.profile!==job.profile) return;
  const ids=new Set([job.id]), songs=[], cards=[];
  for(const shelf of job.rows) {
    const rest=[];
    for(const item of shelf.items||[]) {
      if(!isSong(item)) {
        if(!hiddenArtist(item)) rest.push(item);
        continue;
      }
      if(!eligiblePick(item) || ids.has(item.videoId)) continue;
      ids.add(item.videoId);
      songs.push(item);
    }
    if(shelf.text || rest.length) cards.push({...shelf,items:rest});
  }
  job.songs=songs;
  const rows=songs.map((song,i)=>`<div class="related-row" data-related-index="${i}">
      <div class="short" data-k="${keep(song)}">${pic(song)}
        <div class="q-text"><button class="t" title="${esc(song.title)}" aria-label="Play ${esc(song.title)}">${esc(song.title)}</button>
        <div class="a">${people(song)}</div></div>
        <button class="icon-btn" data-more aria-label="More for ${esc(song.title)}">${icon("dots")}</button>
      </div><button class="icon-btn" data-add></button>
    </div>`).join("");
  const retry=`<button class="btn quiet" data-related="reload">${icon("refresh")}Try again</button>`;
  host.innerHTML=`<div class="related-head">
    <div class="related-from">${pic(t)}<div><small>Inspired by</small><h2 title="${esc(t.title)}">${esc(t.title)}</h2><p>${people(t)}</p></div></div>
    <div class="related-tools">
      <button class="btn flood" data-related="radio">${icon("radio")}Start radio</button>
      <button class="btn quiet" data-related="mix">${icon("spark")}Song mix</button>
    </div>
  </div>
  ${rows ? `<section class="related-songs">
    <div><h3>Similar songs</h3><button data-related="play">Play all</button><button data-related="queue">Queue all</button></div>
    ${rows}
  </section>`:""}
  ${shelvesHtml(cards)}
  ${!rows && !cards.length ? `<div class="pane-empty">${icon("compass")}
    <h2>${job.error?"Couldn’t load related music":"No other matches"}</h2>
    <p>${job.error?esc(job.error):"Start a station or try a different song."}</p>${retry}</div>`:""}`;
  host.onclick=e=>{
    if (relatedPanel!==job || now()?.q!==job.q || collectionState.profile!==job.profile) return;
    const action=e.target.closest("[data-related]")?.dataset.related;
    if(action==="reload") return showRelated(true);
    if(action==="mix") return mixFrom(t);
    if(action==="radio") return playRadio({video_id:t.videoId},t.title);
    const add=e.target.closest("[data-add]");
    if(!add && action!=="queue" && action!=="play") return;
    const source=add ? [songs[+add.closest("[data-related-index]").dataset.relatedIndex]] : songs;
    const allowed=source.filter(eligiblePick).map(t=>add?t:{...t,recommended:true});
    if(action==="play") return play(allowed,0,"Similar to "+t.title);
    const have=new Set(player.queue.flatMap(x=>[x.videoId,x.playId].filter(Boolean)));
    const fresh=allowed.filter(x=>!have.has(x.videoId));
    if(fresh.length) {enqueue(fresh);toast(`Added ${plural(fresh.length)} to the queue.`);}
  };
  refreshRelatedButtons();
}
async function showRelated(refresh=false) {
  const host=$("p-related"), t=now(), profile=collectionState.profile;
  if(!t) {
    relatedPanel=null;host.onclick=null;
    host.innerHTML=`<div class="pane-empty">${icon("compass")}<h2>Nothing is playing</h2><p>Play a song to find related music.</p><a class="btn quiet" href="#/mix">Open your mix</a></div>`;
    return;
  }
  if(!refresh && relatedPanel?.id===t.videoId && relatedPanel.q===t.q && relatedPanel.profile===profile) {
    if(relatedPanel.rows) drawRelated(relatedPanel);
    return;
  }
  const job=relatedPanel={id:t.videoId,q:t.q,profile};
  host.onclick=null;host.scrollTop=0;
  host.innerHTML=`<p class="pane-loading" role="status">${icon("compass")}Finding related music…</p>`;
  const args={video_id:t.videoId}, request=()=>api("/api/do/get_related",args,{"X-Fresh":"1"});
  try {
    const answer=await (refresh?request():act("get_related",args));
    job.rows=answer.shelves||[];drawRelated(job);
    if(relatedPanel===job && aged.has(answer)) {
      const newer=await request();
      if(relatedPanel===job && !host.contains(document.activeElement)) {job.rows=newer.shelves||[];drawRelated(job);}
    }
  } catch(error) {
    if (!job.rows) {job.rows=[];job.error=error.message;drawRelated(job);}
  }
}

/* ---------- conversation ---------- */
const say = (text, mode = "") => { $("dj-status").textContent = text; dj.classList.toggle("busy", !!mode); dj.classList.toggle("scanning", mode === "scan"); };
const rest = () => { say(""); drawPlayer(); };

function drawHello() {
  const old = log.querySelector(".hello");
  if (!old && log.childElementCount) return;
  const p = state.page.name === "playlist" && byId(state.page.id), t = now();
  const ai=!!state.status?.openai, track=t&&!t.episode?t:null;
  const choices=!ai?[
    ["compass",track?`More like ${track.title}`:"Find songs like a favorite","similar"],
    ["spark","Blend a few songs","blend"],["radio","Explore mood stations","moods"],
    ["sound","Tune my recommendations","tune"],
  ] : p?[
    ["compass","Find songs that fit",`Suggest ten songs in the style of “${p.title}” that aren’t already in it.`],
    ["shuffle","Build a new running order",`Suggest a running order for “${p.title}” that builds in energy. Show me the plan first.`],
    ["list","Review repeated songs",`Find repeated songs and alternate versions in “${p.title}”.`],
  ] : track?[
    ["radio",`More like ${track.title}`,`Play more songs like “${track.title}” by ${t.artists||"this artist"}.`],
    ["compass","Find a new artist",`Find a new artist who fits the style of “${track.title}”. Tell me why, then suggest three songs.`],
    ["queue","Build a queue around this song",`Make a 30-minute queue inspired by “${track.title}” by ${t.artists||"this artist"}.`],
  ]:[
    ["compass","Find my next favorite", "Find a few new songs in the style of music I like. Tell me which favorites led to each pick."],
    ["radio","Play a focus mix","Play a calm focus mix with gentle piano and no vocals."],
    ["list","Make a playlist","Make me a playlist for "],
  ];
  const buttons=choices.map(([glyph,label,value])=>`<button type="button" data-${ai?"prompt":"local-dj"}="${esc(value)}" title="${esc(label)}">${icon(glyph)}<span>${esc(label)}</span>${icon("fwd")}</button>`).join("");
  const content=`<div class="hello"><h3>${ai?p?"Work with this playlist":"What do you want to hear?":"Find your sound"}</h3>
    <p>${ai?"Pick a prompt to edit or write your own.":"Start with a song or set the mood."}</p><div class="ideas">${buttons}</div></div>`;
  if(log._hello!==content || !old) {log._hello=content;log.innerHTML=content;}
}

function md(src) {
  const inline = s => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  let out = "", list = "";
  const close = () => { if (list) { out += `</${list}>`; list = ""; } };
  for (const line of src.split("\n")) {
    const m = line.match(/^\s*(?:([-*•])|(\d+)[.)])\s+(.*)/);
    if (m) { const kind = m[1] ? "ul" : "ol"; if (list !== kind) { close(); out += kind === "ol" ? `<ol start="${m[2]}">` : "<ul>"; list = kind; } out += `<li>${inline(m[3])}</li>`; }
    else if (line.trim()) { close(); out += /^#+\s/.test(line) ? `<p><strong>${inline(line.replace(/^#+\s/, ""))}</strong></p>` : `<p>${inline(line)}</p>`; }
  }
  close(); return out;
}
const nearEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 120;
const follow = fn => { const stick = nearEnd(); fn(); if (stick) log.scrollTop = log.scrollHeight; };
function put(cls, html = "") { const el = document.createElement("div"); el.className = cls; el.innerHTML = html; follow(() => log.append(el)); return el; }

/* The mosaic: one small stone per song. They are laid as each batch comes back, and the ones that fit are gold. */
class Sieve {
  constructor(host, scan) {
    this.n = scan.total; this.state = new Uint8Array(this.n); this.at = new Float64Array(this.n); this.done = 0; this.hits = 0;
    host.insertAdjacentHTML("beforeend", `<div class="sieve"><div class="crit">${esc(scan.criteria)}</div><canvas role="img" aria-label="Progress, one stone per song"></canvas><div class="score"><span><b>0</b>found</span><span class="of"></span></div></div>`);
    this.el = host.lastElementChild; this.cv = this.el.querySelector("canvas"); this.paint();
  }
  batch(b) {
    const at = performance.now();
    for (let i = b.first; i <= b.last; i++) if (!this.state[i]) { this.state[i] = b.failed ? 3 : 1; this.at[i] = at + (i - b.first) * 7; this.done++; }
    b.hits.forEach(i => { this.state[i] = 2; }); this.hits += b.hits.length; this.paint();
  }
  paint() {
    if (this.queued) return; this.queued = true;
    requestAnimationFrame(at => {
      this.queued = false;
      const W = this.cv.clientWidth; if (!W) return;
      let s = 14; while (s > 3 && Math.ceil(this.n / Math.floor(W / s)) * s > 210) s -= .5;
      const cols = Math.floor(W / s), H = Math.ceil(this.n / cols) * s, dpr = devicePixelRatio || 1, g = this.cv.getContext("2d");
      this.cv.style.height = H + "px"; this.cv.width = W * dpr; this.cv.height = H * dpr; g.scale(dpr, dpr);
      const css = getComputedStyle(document.documentElement), tone = n => css.getPropertyValue(n).trim(), empty = tone("--slab-3"), laid = tone("--mute"), bad = tone("--bad"), off = (W - cols * s) / 2; let moving = false;
      for (let i = 0; i < this.n; i++) {
        const st = this.state[i], k = calm.matches ? 1 : Math.min(1, Math.max(0, (at - this.at[i]) / 380)), live = st && k > 0;
        if (st && k < 1) moving = true;
        const seed = hash("t" + i), gold = live && st === 2, a = s * (gold ? .84 + .3 * Math.sin(k * Math.PI) : .8);
        g.globalAlpha = live && st === 1 ? .45 + seed % 40 / 100 : 1;
        g.fillStyle = gold ? ["#e9c069", "#c8923a", "#d9aa50"][seed % 3] : live ? st === 3 ? bad : laid : empty;
        g.save(); g.translate(off + (i % cols + .5) * s, (Math.floor(i / cols) + .5) * s); g.rotate((seed % 13 - 6) / 60); g.fillRect(-a / 2, -a / 2, a, a);
        if (gold && s > 6) { g.fillStyle = "rgba(255,246,214,.75)"; g.fillRect(-a / 2, -a / 2, a, 1); }
        g.restore();
      }
      if (moving) this.paint();
    });
    this.el.querySelector("b").textContent = fmt(this.hits); this.el.querySelector(".of").textContent = `${fmt(this.done)} of ${fmt(this.n)} checked`;
  }
}

/* What the DJ is told about the screen with every message. */
function screenNotes() {
  const p = state.page, t = now(), page = { name: p.name };
  if (p.id) page.id = p.id.slice(0, 200);
  const title = $("title")?.textContent || stage.querySelector("h1")?.textContent; if (title) page.title = title.slice(0, 200);
  const picked = state.list?.chosen() || [];
  return { page, ...(picked.length ? { selected_song_ids: picked.slice(0, 100).map(x => x.videoId) } : {}), playing: t ? { id: t.videoId, title: t.title, artists: t.artists, paused: !player.playing } : null, signed_in: signedIn() };
}

async function send(text) {
  if (state.chat || !text.trim()) return;
  showPanel("dj"); log.querySelector(".hello")?.remove();
  put("me", esc(text)); log.scrollTop = log.scrollHeight;
  input.value = ""; grow();
  const abort = new AbortController(), turn = { abort, steps: {}, made: [], text: "", el: null, asks: [], finished: false, changed: false };
  state.chat = turn; busy(true); say("Thinking", "think");
  try {
    let r;
    try { r = await fetch("/api/chat", { method: "POST", signal: abort.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session_id: state.session, message: text, screen: screenNotes() }) }); }
    catch (e) { throw e.name === "AbortError" ? e : new Error("Moresic is not answering. Quit it and open it again."); }
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(typeof d.detail === "string" ? d.detail : "The DJ could not take that message."); }
    const reader = r.body.getReader(), dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      for (let cut; (cut = buf.indexOf("\n\n")) >= 0;) { const part = buf.slice(0, cut); buf = buf.slice(cut + 2); if (part.startsWith("data: ")) onEvent(turn, JSON.parse(part.slice(6))); }
    }
    if (!turn.finished) throw new Error("The connection dropped before the DJ finished. Check what changed before trying again.");
  } catch (e) {
    put("say" + (e.name === "AbortError" ? "" : " oops"), e.name === "AbortError" ? "<p>Stopped. Changes already made in YouTube Music stay there.</p>" : `<p>${esc(e.message)}</p>`);
  } finally {
    Object.values(turn.steps).forEach(s => s.el.classList.contains("live") && endStep(s, false, "Stopped"));
    turn.asks.forEach(a => closeAsk(a));
    if (state.chat === turn) { state.chat = null; busy(false); rest(); }
    if (turn.changed) { await syncLibrary(); turn.made.forEach(showMade); }
  }
}

function onEvent(turn, e) {
  if (state.chat !== turn) return;
  const step = turn.steps[e.id];
  switch (e.type) {
    case "thinking": say("Thinking", "think"); turn.el = null; turn.text = ""; break;
    case "token":
      if (!turn.el) { if (!(turn.text + e.text).trim()) return; turn.el = put("say"); say("Talking", "think"); }
      turn.text += e.text;
      if (!turn.queued) { turn.queued = true; const el = turn.el; requestAnimationFrame(() => { turn.queued = false; follow(() => { el.innerHTML = md(turn.el === el ? turn.text : el.dataset.full || turn.text); }); }); }
      turn.el.dataset.full = turn.text; break;
    case "tool_start": turn.steps[e.id] = { el: put("step live", `<i class="pulse"></i><span class="lab">${esc(e.label)}</span>`) }; say(e.label, "think"); break;
    case "tool_progress":
      if (!step) return;
      step.el.querySelector(".lab").textContent = e.label; say(e.label, e.scan || e.batch ? "scan" : "think");
      if (e.scan) follow(() => { step.sieve = new Sieve(step.el, e.scan); if (e.scan.playlist_id) { state.scan = { playlist: e.scan.playlist_id, hits: new Set() }; state.onlyHits = false; if (scanHere()) applyFilter(); } step.whole = !!e.scan.playlist_id; });
      if (e.batch) { step.sieve?.batch(e.batch); if (step.sieve) say(`Checked ${fmt(step.sieve.done)} of ${plural(step.sieve.n)}`, "scan"); if (step.whole) { e.batch.hits.forEach(i => state.scan?.hits.add(i)); if (scanHere()) { drawChip(); state.list?.draw(true); drawGroove(); } } }
      if (e.total) { if (!step.meter) { step.el.insertAdjacentHTML("beforeend", '<div class="meter"><i></i></div>'); step.meter = step.el.querySelector(".meter i"); } step.meter.style.transform = `scaleX(${e.done / e.total})`; say(`${e.label}, ${fmt(e.done)} of ${fmt(e.total)}`, "think"); }
      break;
    case "tool_end": if (step) endStep(step, e.ok, e.label); break;
    case "confirm": showAsk(turn, e); break;
    case "confirm_expired": turn.asks.forEach(a => closeAsk(a)); break;
    case "client": answerPage(e); break;
    case "library_changed": turn.changed = true; if (e.created) turn.made.push(e.playlist_id); syncLibrary(e.playlist_id && !byId(e.playlist_id) && !e.created); break;
    case "rated": setLike(e.ids, e.like); break;
    case "settings_changed": readStatus().then(() => { if (state.page.name === "settings") reload(); }).catch(() => {}); break;
    case "error": put("say oops", `<p>${esc(e.message)}</p>`); break;
    case "done": turn.finished = true;
  }
}
function endStep(s, ok, label) {
  s.el.className = "step " + (ok ? "ok" : "bad"); s.el.querySelector(".pulse")?.remove(); s.el.querySelector(".meter")?.remove();
  s.el.insertAdjacentHTML("afterbegin", icon(ok ? "check" : "x")); s.el.querySelector(".lab").textContent = label;
}
function showAsk(turn, e) {
  const el = put("ask", `<h3>${esc(e.question)}</h3>${e.items.length ? `<ul class="scroll" tabindex="0" aria-label="What this affects">${e.items.slice(0, 1000).map(t => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}<div class="row" style="margin-top:14px"><button class="btn danger">${esc(e.button)}</button><button class="btn quiet">No, leave it</button></div>`);
  turn.asks.push(el); say("Waiting for your OK", ""); showPanel("dj"); if (small()) setView("dj");
  const [yes, no] = el.querySelectorAll("button");
  const answer = async value => { closeAsk(el, value ? `You agreed: ${e.question}` : `You said no: ${e.question}`); say(value ? "On it" : "Leaving it", "think"); await attempt(() => api("/api/answer", { id: e.id, value })); };
  yes.onclick = () => answer(true); no.onclick = () => answer(false);
  log.scrollTop = log.scrollHeight; no.focus({ preventScroll: true });
}
function closeAsk(el, text = "Not answered, so nothing was changed") { const row = el.querySelector(".row"); if (row) { row.remove(); el.querySelector("h3").textContent = text; } }
function showMade(id) {
  const p = byId(id); if (!p) return;
  const el = put("made", `<div class="pic">${cover(p)}</div><div><b>${esc(p.title)}</b><p class="n">${songs(p.count)}</p><div class="row"><a class="btn ink" href="${link("playlist", id)}">Look inside</a><button class="btn line" aria-label="Play ${esc(p.title)}">${icon("play")}</button></div></div>`);
  el.style.setProperty("--c", colour(id));
  el.querySelector("button").onclick = () => playCard({ ...p, kind: "playlist" });
}

function busy(on) { const b = $("send"); b.innerHTML = icon(on ? "stop" : "up"); b.setAttribute("aria-label", on ? "Stop" : "Send"); syncSend(); window.temple?.set({ thinking: on }); }
const syncSend = () => { $("send").disabled = !state.chat && (!input.value.trim() || !state.status?.openai); };
function grow() { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 150) + "px"; syncSend(); }
input.oninput = grow;
input.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!state.chat && !$("send").disabled) send(input.value); } };
$("form").onsubmit = e => { e.preventDefault(); state.chat ? state.chat.abort.abort() : send(input.value); };
$("new-chat").onclick = () => { state.chat?.abort.abort(); state.chat = null; state.session = crypto.randomUUID(); log.innerHTML = ""; busy(false); rest(); showPanel("dj"); drawHello(); input.focus(); };
log.addEventListener("click", e => {
  const idea=e.target.closest(".ideas button");if(!idea)return;
  if (idea.dataset.prompt) return draftDJ(idea.dataset.prompt);
  switch(idea.dataset.localDj) {
    case "similar": if (now() && eligiblePick(now()))discoverFrom(now());else blendDialog([],true); break;
    case "blend": blendDialog([now()]); break;
    case "moods": go("moods");break;
    case "tune": tuneMix();break;
  }
});
