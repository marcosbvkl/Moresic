"use strict";
/* Private, device-only saves. The profile guard also covers a sign-in change
   while a menu is open or a previous request is coming back. */
const emptyCollection = () => ({later:[],session:[],moment:[],pin:[]});
const collectionState={items:emptyCollection(), profile:null, revision:0, ready:null, error:""};
const isLater = id => collectionState.items.later.some(x=>x.id===id);
const isPinned = id => collectionState.items.pin.some(x=>x.id===id);
function packSong(t) {
  return {
    videoId:t.videoId,title:t.title||"Untitled",artists:t.artists||"",album:t.album||"",albumId:t.albumId||"",
    thumb:t.thumb||"",duration:t.duration||"",seconds:Math.max(0,Math.round(t.seconds||0)),explicit:!!t.explicit,episode:!!t.episode,
    people:(t.people||[]).filter(a=>a?.name).map(a=>({name:a.name,id:a.id||""}))
  };
}
function collectionBadge() {
  const n=collectionState.items.later.length;
  $("saved-count").textContent=n?(n>999?"999+":fmt(n)):"";
  const b=$("now-later");
  if (b) b.setAttribute("aria-pressed",isLater(now()?.videoId));
}
function syncCollection(force=false) {
  const profile=state.status?.profile || "guest";
  if (!force && collectionState.profile===profile && collectionState.ready) return collectionState.ready;
  if (collectionState.profile!==profile) {
    if(collectionState.profile!==null) {
      player.heard=0;player.reported=false;
      ahead.clear();
    }
    collectionState.items=emptyCollection(); collectionState.profile=profile;
    collectionBadge(); forgetMix();
  }
  const revision=++collectionState.revision;
  collectionState.ready=api("/api/collection").then(values=>{
    if (collectionState.revision!==revision || (values.profile && values.profile!==profile)) return;
    collectionState.error="";
    collectionState.items={...emptyCollection(), ...values}; collectionBadge(); drawCrate();
  }).catch(e=>{ if (collectionState.revision===revision) { collectionState.error=e.message; collectionState.ready=null; } });
  return collectionState.ready;
}
async function changeCollection(op,kind,params={}) {
  const profile=collectionState.profile;
  if (!profile) throw new Error("Wait for the library to finish opening.");
  await syncCollection();
  if (profile!==collectionState.profile) throw new Error("Account changed. Open Listen later again.");
  if (collectionState.error) throw new Error(collectionState.error);
  const data=await api("/api/collection",{profile,op,kind,...params});
  if (profile!==collectionState.profile) throw new Error("Account changed. Open Listen later again.");
  const items=collectionState.items;
  if (op==="remove") items[kind]=items[kind].filter(x=>x.id!==params.id);
  else if (op==="rename") items[kind]=items[kind].map(x=>x.id===params.id?data.items[0]:x);
  else {
    const added=new Set(data.items.map(x=>x.id));
    items[kind]=[...data.items,...items[kind].filter(x=>!added.has(x.id))];
  }
  collectionBadge();
  if (kind==="pin") { drawCrate(); if (state.page.name==="library" && $("shelf-wall")) reload(); }
  if (op!=="rename" && (kind==="later" || kind==="moment")) invalidateMix(false);
  if (kind!=="pin") document.dispatchEvent(new CustomEvent("collectionchange",{detail:{op,kind}}));
  if (state.page.name==="saved") {
    const top=stage.scrollTop;
    drawPage(); requestAnimationFrame(()=>{stage.scrollTop=top;lists.forEach(l=>l.draw(true));});
  }
  return data.items;
}
async function toggleLater(t) {
  if (!canPlay(t)) return;
  const remove=isLater(t.videoId);
  const changed=await attempt(()=>changeCollection(remove?"remove":"add","later",remove?{id:t.videoId}:{tracks:[packSong(t)]}));
  if (changed) {
    const profile=collectionState.profile;
    toast(remove?"Removed from Listen later.":"Saved to Listen later.",remove?"Undo":"View",()=>{
      if (profile!==collectionState.profile) return;
      if (remove) attempt(()=>changeCollection("add","later",{tracks:[packSong(t)]})); else go("saved");
    });
  }
}
async function saveForLater(tracks) {
  const wanted=tracks.filter(canPlay).map(packSong);
  if (!wanted.length) return toast("No playable songs in the selection.");
  if (wanted.length>5000) return toast("Save up to 5,000 songs at a time.");
  const savedTracks=await attempt(()=>changeCollection("add","later",{tracks:wanted}));
  if (savedTracks) toast(`${plural(savedTracks.length)} saved to Listen later.`,"View",()=>go("saved"));
}
function pinLocally(p) {
  const pin=!isPinned(p.id);
  return attempt(()=>changeCollection(pin?"pin":"remove","pin",{id:p.id}),pin?"Pinned in the sidebar.":"Unpinned from the sidebar.");
}
async function bookmarkMoment() {
  const t=now(); if (!t) return;
  const position=Math.floor(player.time);
  const answer=await ask({title:`Bookmark at ${clock(position)}`,yes:"Save bookmark",
    body:`<p>${esc(t.title)} · ${esc(t.artists)}</p><div class="form" style="margin-top:16px"><label><span>Note (optional)</span><input name="name" maxlength="180" placeholder="A moment to come back to" autocomplete="off"></label></div>`,
    submit:({name})=>changeCollection("bookmark","moment",{name,position,tracks:[packSong(t)]})});
  if (answer) toast(`Saved at ${clock(position)}.`,"View",()=>go("saved","moments"));
}
async function saveSession(tracks=player.queue,name=player.source) {
  const live=tracks===player.queue, index=live?player.at:0, position=live?Math.floor(player.time):0;
  if (!tracks.length) return toast("The queue is empty.");
  if (tracks.length>5000) return toast("Save up to 5,000 songs in a queue.");
  const packed=tracks.map(packSong);
  const title=(name||"Queue · "+new Date().toLocaleDateString()).slice(0,180);
  const answer=await ask({title:"Save on this device",yes:"Save queue",
    body:`<p>${plural(tracks.length)}${live?`, including your place in ${esc(tracks[index].title)}.`:"."} You can reopen this queue from Listen later.</p><div class="form" style="margin-top:16px"><label><span>Name</span><input name="name" maxlength="180" value="${esc(title)}" autocomplete="off" required></label></div>`,
    ready:f=>f.elements.name.select(),
    submit:({name})=>changeCollection("save","session",{name,tracks:packed,cursor:index,position})});
  if (answer) toast("Queue saved.","View",()=>go("saved","queues"));
}
function loadSession(id) { return api("/api/collection/"+encodeURIComponent(id)); }
async function useSession(item,method) {
  const profile=collectionState.profile;
  const full=await attempt(()=>loadSession(item.id));
  if (!full || profile!==collectionState.profile) return;
  if (method==="queue") { enqueue(full.tracks); toast("Added to queue."); return; }
  if (method==="playlist") return newPlaylist(full.tracks.map(t=>t.videoId),full.name);
  // A restored queue is in the order that the listener saved, even if Shuffle was on.
  player.shuffle=false;
  play(full.tracks,method==="start"?0:full.cursor,full.name,method==="start"?0:full.position);
}
async function renameSaved(kind,item) {
  await ask({title:kind==="moment"?"Edit note":"Rename queue",yes:"Save",
    body:`<div class="form"><label><span>${kind==="moment"?"Note":"Name"}</span><input name="name" maxlength="180" value="${esc(item.name)}" autocomplete="off" required></label></div>`,
    submit:({name})=>changeCollection("rename",kind,{id:item.id,name})});
}
async function removeSaved(kind,item) {
  if (!await sure(kind==="moment"?"Delete bookmark?":"Delete saved queue?",`Remove “${item.name||item.track.title}” from this device? The current queue stays as it is.`,"Delete")) return;
  await attempt(()=>changeCollection("remove",kind,{id:item.id}),"Removed from this device.");
}
function savedMenu(anchor,item,kind) {
  const moment=kind==="moment";
  openMenu(anchor,[
    moment ? {text:"Play from the start",icon:"play",run:()=>playSong(item.track)} : {text:"Play from the start",icon:"play",run:()=>useSession(item,"start")},
    {text:"Add to queue",icon:"queue",run:()=>moment?enqueue([item.track]):useSession(item,"queue")},
    !moment && {text:"Save as YouTube Music playlist",icon:"new",run:()=>useSession(item,"playlist")},
    {text:moment?"Edit note":"Rename queue",icon:"edit",run:()=>renameSaved(kind,item)},
    "-",{text:moment?"Delete bookmark":"Delete saved queue",icon:"trash",bad:true,run:()=>removeSaved(kind,item)}
  ]);
}
async function showSaved(section="") {
  const at=pageNo;
  const kind=section==="moments"?"moment":section==="queues"?"session":"later";
  const sections=[["","Songs"],["moments","Bookmarks"],["queues","Saved queues"]];
  stage.innerHTML=`<div class="page saved-page"><h1>Listen later</h1><p class="sub">Songs, bookmarks and queues saved on this device. Playback needs a connection.</p>
    ${chips(sections,section,s=>link("saved",s))}<div id="saved-body"></div></div>`;
  await syncCollection();
  if (at!==pageNo) return;
  const items=collectionState.items[kind], body=$("saved-body");
  if (collectionState.error) {
    body.innerHTML=`<div class="empty"><b>Couldn’t open your saved music</b>${esc(collectionState.error)}<br><button class="btn quiet" id="saved-retry">Try again</button></div>`;
    $("saved-retry").onclick=()=>reload();
    return;
  }
  if (!items.length) {
    const copy={
      later:["mark","Save a song for later","Open a song’s menu and choose Listen later."],
      moment:["time","Come back to a moment","Press B during a song to save a timestamp and a note."],
      session:["queue","Keep your place","Save the current queue to reopen it where you left off."]
    }[kind];
    body.innerHTML=`<div class="empty saved-empty">${icon(copy[0])}<b>${copy[1]}</b><p>${copy[2]}</p>${now() && kind!=="later"?`<button class="btn flood" id="save-here">${kind==="moment"?"Bookmark now":"Save queue"}</button>`:'<a href="#/home" class="btn quiet">Browse music</a>'}</div>`;
    if ($("save-here")) $("save-here").onclick=()=>kind==="moment"?bookmarkMoment():saveSession();
    return;
  }
  if (kind==="later") {
    const tracks=items.map(x=>x.track);
    body.innerHTML=`<div class="saved-tools row"><button class="btn flood" id="later-play">${icon("play")} Play</button><button class="btn quiet" id="later-shuffle">${icon("shuffle")} Shuffle</button>
      <label class="field">${icon("search")}<input type="search" id="later-filter" placeholder="Filter saved songs" aria-label="Filter saved songs"></label><small class="tally" id="later-count"></small></div><div id="saved-tracks"></div>`;
    const list=state.list=new TrackList($("saved-tracks"),tracks,{source:"Listen later",kind:"later"});
    const visible=()=>list.shown.map(i=>tracks[i]);
    $("later-play").onclick=()=>play(visible(),0,"Listen later");
    $("later-shuffle").onclick=()=>playShuffled(visible(),"Listen later");
    const count=()=>{ $("later-count").textContent=plural(list.shown.length); $("later-play").disabled=$("later-shuffle").disabled=!list.shown.length; };
    $("later-filter").oninput=e=>{ list.filter(e.target.value); count(); };
    count();
  } else {
    const moment=kind==="moment";
    const rows=items.map((item,i)=>{
      const t=item.track, position=clock(item.position);
      const label=moment?(item.name||t.title):item.name, detail=moment?`${item.name?t.title+" · ":""}${t.artists||"Song"} · ${position}`:`${plural(item.size)} · ${t.title} · ${position}`;
      return `<article class="memory-row" data-memory="${i}"><button class="resume-saved" title="Resume ${esc(label)} at ${position}">${pic(t)}<span><b>${esc(label)}</b><small>${esc(detail)}</small></span>${icon("play")}</button>
        <button class="icon-btn" data-actions aria-label="Options for ${esc(label)}">${icon("dots")}</button></article>`;
    }).join("");
    body.innerHTML=`<div class="saved-tools row"><span>${plural(items.length,moment?"bookmark":"queue")}</span>${now()?`<button class="btn quiet" id="save-here">${icon("new")} ${moment?"Bookmark now":"Save queue"}</button>`:""}</div><div class="memory-list">${rows}</div>`;
    if ($("save-here")) $("save-here").onclick=()=>moment?bookmarkMoment():saveSession();
    body.onclick=e=>{
      const row=e.target.closest("[data-memory]"); if (!row) return;
      const item=items[+row.dataset.memory], b=e.target.closest("[data-actions]");
      if (b) return savedMenu(b,item,kind);
      if (moment) play([item.track],0,"Bookmarks",item.position); else useSession(item,"resume");
    };
  }
  if (scrolls.has(state.page.hash)) { stage.scrollTop=scrolls.get(state.page.hash); state.list?.draw(true); }
}
