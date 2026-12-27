"use strict";
/* Home and the daily mix use one set of results. A cached local response can be
   shown while the catalog is warming. A preference change invalidates both. */
const STATIONS = [
  { id:"focus", title:"Focus", shade:"#135459", styles:["Piano","Lo-fi","Ambient"] },
  { id:"energy", title:"Energy", shade:"#963c2f", styles:["Dance","Rock","Pop"] },
  { id:"chill", title:"Chill", shade:"#175887", styles:["Indie","Beats","Acoustic"] },
  { id:"night", title:"Late night", shade:"#362d5c", styles:["R&B","Electronic","Soul"] },
  { id:"jazz", title:"Jazz", shade:"#a45320", styles:["Cool jazz","Bossa nova","Modern"] },
  { id:"unwind", title:"Unwind", shade:"#64734e", styles:["Acoustic","Classical","Nature"] },
];
const mixModes = [
  ["familiar","Favorites","Lean into artists and songs you know.","like"],
  ["mix","Balanced","Blend familiar music with new finds.","radio"],
  ["discover","Discovery","Favor music you haven’t played here.","compass"]
];
const mixMode = () => mixModes.some(([key])=>key===store.get("mixMode")) ? store.get("mixMode") : "mix";
const sessionExclusions = () => player.queue.flatMap(t=>[t.videoId,t.playId].filter(Boolean)).slice(-500);
const skipQueued = () => !!store.get("mixSkipQueue",false);
function onQueueMixChange() {
  document.dispatchEvent(new Event("lineupchange"));
  if(!skipQueued()) return;
  refreshStation();
  const current=sessionExclusions().join(",");
  if(current===mixState.excluded) return;
  mixState.excluded=current;
  mixState.loaded=null;
  drawMix();
  clearTimeout(mixState.reload);
  if(["home","mix"].includes(state.page.name)) mixState.reload=setTimeout(()=>{
    if(["home","mix"].includes(state.page.name) && skipQueued() && !mixState.loaded) loadMix(mixState.seed,true);
  },200);
}
const stationTile = (station,noninteractive=false) => {
  const i=STATIONS.indexOf(station);
  const outer=`<div class="station-tile" style="--x:${i%3*50}%;--y:${i>2?100:0}%;--tone:${station.shade};--i:${i}">`;
  if(noninteractive) return outer+'<div class="print-wrap" aria-hidden="true"><span class="print"></span></div></div>';
  return outer+`
    <a href="${link("station",station.id)}"><span class="print"></span><b>${station.title}</b></a>
    <button type="button" class="station-play" aria-label="Play ${station.title} station" title="Play ${station.title}" data-station="${station.id}">${icon("play")}</button></div>`;
};
const stationRow = (withLink=true) => `<section class="shelf moods-home" aria-labelledby="mood-select">
  <div class="shelf-top"><h2 id="mood-select">Browse by mood</h2>${withLink?`<a class="text-link" href="#/moods">All moods ${icon("fwd")}</a>`:""}</div>
  <div class="stations">${STATIONS.map(station=>stationTile(station)).join("")}</div></section>`;

async function stationSongs(station,index,refresh=false) {
  const prefs=mixState.prefs;
  const args={mood:station.id,style:index,mode:mixMode(),limit:48,clean:!!store.get("mixClean",false),
    exclude_ids:skipQueued()?sessionExclusions():[],variation:refresh?++stationVariation:stationVariation};
  const {tracks=[]}=await act("get_station",args);
  if(prefs!==mixState.prefs) return [];
  return tracks.map(t=>({...t,recommended:true}));
}
let stationJob=0, stationVariation=0;
document.addEventListener("click",async e=>{
  const b=e.target.closest?.("[data-station]"), station=b && STATIONS.find(s=>s.id===b.dataset.station);
  if (!station || b.disabled) return;
  const job=++stationJob, request=++radioRequest;
  b.disabled=true; b.classList.add("spinning"); b.innerHTML=icon("refresh");
  try {
    const tracks=eligibleSequence(await stationSongs(station,0));
    if (job!==stationJob || !b.isConnected || request!==radioRequest) return;
    if (!tracks.length) throw new Error("No playable songs found. Try another style.");
    play(tracks,0,station.title);
  } catch (err) { if (job===stationJob && b.isConnected && request===radioRequest) problem(err); }
  finally { b.disabled=false; b.classList.remove("spinning"); b.innerHTML=icon("play"); }
});

function refreshStation() {
  const list=state.list;
  if (state.page.name!=="station" || !list?.stationPool || !list.host.isConnected) return;
  const fresh=eligibleSequence(list.stationPool);
  if (list.tracks.length!==fresh.length || list.tracks.some((t,i)=>t!==fresh[i])) {
    const chosen=new Set(list.chosen());
    list.tracks=fresh; list.shown=fresh.map((_,i)=>i);
    list.on=new Set(list.shown.filter(i=>chosen.has(fresh[i]))); list.last=-1;
    list.size(); list.draw(true); drawPicked(list);
  }
  $("station-empty").hidden=!!fresh.length;
  for(const id of ["station-start","station-mix","station-other"]) $(id).disabled=!fresh.length;
}
function showStation(id,style) {
  const st=STATIONS.find(s=>s.id===id) || STATIONS[0], index=limitTo(parseInt(style,10)||0,0,st.styles.length-1);
  const title=st.title+" · "+st.styles[index];
  stage.innerHTML=`<div class="page station-page"><header class="edition" style="--tone:${st.shade}">
    ${stationTile(st,true)}
    <div><div class="eyebrow">${icon("radio")} Mood station</div><h1>${st.title}</h1><div id="station-acts" class="row"></div></div>
    </header>${chips(st.styles.map((name,i)=>[String(i),name]),String(index),s=>link("station",st.id,"/"+s))}
    <div id="station-list" aria-live="polite"></div></div>`;
  fill(()=>stationSongs(st,index),tracks=>{
    $("station-acts").innerHTML=`<button class="btn ink" id="station-start">${icon("play")} Play</button><button class="btn line" id="station-mix">${icon("shuffle")} Shuffle</button>
      <button class="icon-btn" id="station-tune" title="Tune recommendations" aria-label="Tune recommendations">${icon("sound")}</button>
      <button class="icon-btn" id="station-refresh" title="Refresh station" aria-label="Refresh station">${icon("refresh")}</button>
      <button class="icon-btn" id="station-other" aria-label="More for this station">${icon("dots")}</button>`;
    $("station-list").innerHTML='<div id="station-hits"></div><div id="station-empty" class="empty" hidden><b>No songs match these settings</b>Refresh, try another style, or adjust recommendations.</div>';
    const list=state.list=new TrackList($("station-hits"),[],{source:title});
    list.stationPool=tracks;
    refreshStation();
    $("station-start").onclick=()=>play(eligibleSequence(tracks),0,title);
    $("station-mix").onclick=()=>playShuffled(eligibleSequence(tracks),title);
    $("station-other").onclick=e=>mixOptions(e.currentTarget,eligibleSequence(tracks),title);
    $("station-tune").onclick=()=>tuneMix();
    $("station-refresh").onclick=()=>{stationVariation++;reload();};
  },{into:$("station-list")});
}

const mixState={seed:"", loaded:null, result:null, serial:0, loading:false, variation:0, prefs:new Map(), pending:new Set(), ratings:new Map(), artists:[]};
function creditsFor(t) {
  const people=(t?.people||[]).filter(p=>p?.name);
  if (people.length && !(people.length===1 && !people[0].id && people[0].name.includes(", "))) return people;
  return (t?.artist_names||String(t?.artists||"").split(", ")).filter(Boolean).map(name=>({name,id:""}));
}
const artistLabel=a=>String(a?.name||"").normalize("NFKC").trim().toLowerCase().replace(/\s+/g," ").replace(/ [-–—] topic$/,"");
const sameArtist=(a,b)=>a.id && b.id ? a.id===b.id : artistLabel(a)===artistLabel(b);
const hiddenCredit=a=>mixState.artists.find(b=>sameArtist(a,b));
const hiddenArtist=t=>mixState.artists.length>0 && (t?.kind==="artist" ? !!hiddenCredit({name:t.title,id:t.id}) : creditsFor(t).some(hiddenCredit));
const eligiblePick=t=>canPlay(t) && !t.episode && !hiddenArtist(t) && (mixState.ratings.get(t.videoId)??t.like)!=="DISLIKE" && mixState.prefs.get(t.videoId)!=="hide" && !(store.get("mixClean",false) && t.explicit);
// A queued item or a preference can change while a request is in flight.
// Reconcile immediately before playback, retaining an explicitly chosen anchor.
function eligibleSequence(tracks,anchor="",avoid=skipQueued()) {
  const seen=new Set(avoid?player.queue.flatMap(t=>[t.videoId,t.playId].filter(Boolean)):[]);
  const chosen=anchor && tracks.find(t=>t?.videoId===anchor && canPlay(t));
  const result=[];
  if (chosen) {result.push(chosen);seen.add(anchor); if(chosen.playId)seen.add(chosen.playId);}
  for (const t of tracks) {
    if (!eligiblePick(t) || seen.has(t.videoId) || (t.playId && seen.has(t.playId))) continue;
    result.push(t); seen.add(t.videoId); if(t.playId)seen.add(t.playId);
  }
  return result;
}
function invalidateMix(radio=true) {
  const interrupted=mixState.loading;
  mixState.loaded=null; mixState.serial++; mixState.loading=false;
  if(radio)invalidateRadio();
  if (interrupted && !mixState.result && ["home","mix"].includes(state.page.name)) loadMix(mixState.seed,true);
}
function forgetMix() {
  clearTimeout(mixState.reload);mixState.excluded="";
  mixState.serial++;
  mixState.loading=false; mixState.loaded=null; mixState.result=null; mixState.variation=0; mixState.seed="";
  mixState.prefs=new Map(); mixState.pending=new Set(); mixState.ratings=new Map(); mixState.artists=[]; mixState.pinned=null; mixState.blend=null;
  invalidateRadio();
  notifyRecommendations("profile");
  const prefs=mixState.prefs, artists=mixState.artists;
  act("get_recommendation_feedback").then(data=>{
    if (prefs!==mixState.prefs) return;
    if (artists===mixState.artists) mixState.artists=data.hidden_artists||[];
    for (const group of ["more","hidden"]) for (const t of data[group]||[]) {
      if (!prefs.has(t.videoId)) prefs.set(t.videoId,group==="more"?"more":"hide");
    }
    if (prefs.size || mixState.artists.length) { drawMix(); refreshStation(); notifyRecommendations("sync"); }
  }).catch(()=>{ /* Local library and search remain usable when preferences are unavailable. */ });
}
function mixOptions(at,tracks,title) {
  openMenu(at,[
    {text:"Play next",icon:"next",run:()=>{enqueue(tracks,"next");toast("Added after this song.");}},
    {text:"Add to queue",icon:"queue",run:()=>{enqueue(tracks);toast("Added to queue.");}},
    {text:"Save on this device",icon:"mark",run:()=>saveSession(tracks,title)},
    {text:"Add to a playlist",icon:"new",run:()=>addDialog(tracks)},
    {text:"Create a playlist",icon:"list",run:()=>newPlaylist(tracks.map(t=>t.videoId),title)},
  ]);
}
function mixTracks() {
  const minutes=store.get("mixMinutes",0);
  let left=minutes*60;
  const tracks=[];
  for (const t of eligibleSequence(mixState.result?.tracks || [])) {
    const length=t.seconds||200;
    if (minutes && length>left) continue;
    tracks.push(t); left-=length;
    if (tracks.length>= (minutes ? 100 : 24)) break;
  }
  return tracks;
}
function mixTitle() { return mixState.seed.includes(",") ? "Song blend" : mixState.seed ? "Song mix" : "Your daily mix"; }
const currentMixKey=tracks=>hash(JSON.stringify([mixState.seed,mixMode(),store.get("mixMinutes",0),store.get("mixClean",false),mixState.variation,tracks.map(t=>t.videoId)]));
const activeMix=tracks=>!!(tracks.length && now()?.mixKey===currentMixKey(tracks));
function playMix(tracks,index=0) {
  const mixKey=currentMixKey(tracks);
  play(tracks.map(t=>({...t,recommended:true,mixKey})),index,mixTitle());
}
function mixSignature(seed) {
  const now=new Date();
  return [seed,now.toDateString(),mixMode(),mixState.variation,store.get("mixClean",false),store.get("mixMinutes",0),skipQueued()?sessionExclusions().join(","):""].join("|");
}
async function loadMix(seed="",refresh=false) {
  if (seed!==mixState.seed) { mixState.seed=seed; mixState.variation=0; mixState.result=null; }
  const key=mixSignature(seed), previous=mixState.loaded;
  if (!refresh && previous?.key===key && Date.now()-previous.at<300000 && (mixState.loading || mixState.result?.tracks.length)) { drawMix(); return; }
  const serial=++mixState.serial;
  mixState.loaded={key,at:Date.now()}; mixState.loading=true;
  const args={mode:mixMode(), clean:store.get("mixClean",false), variation:mixState.variation, limit:store.get("mixMinutes",0) || store.get("mixClean",false) ? 80 : 24};
  const blending=seed.includes(",");
  if (blending) args.video_ids=seed.split(",").slice(0,4);
  else if (seed) args.video_id=seed;
  const action=blending?"get_blend":"get_recommendations";
  if (store.get("mixSkipQueue",false)) args.exclude_ids=sessionExclusions();
  drawMix();
  const update=data=>{
    if (serial!==mixState.serial || !data?.tracks?.length) return;
    mixState.result=data;
    for (const t of data.tracks) if (!mixState.prefs.has(t.videoId) && t.feedback==="more") mixState.prefs.set(t.videoId,"more");
    drawMix();
  };
  // No catalog request is needed to show a cached mix, even in airplane mode.
  const local=act(action,{...args,local_only:true}).catch(()=>null);
  let fresh;
  mixState.error="";
  try {
    const warm=await local;
    if (serial!==mixState.serial) return;
    if (!mixState.result || previous?.key!==key) update(warm);
    fresh=await act(action,args);
  } catch (err) {
    if(serial===mixState.serial && blending)mixState.error=err.message;
  }
  if (serial!==mixState.serial) return;
  mixState.loading=false;
  if (fresh?.tracks?.length) update(fresh);
  else {
    const warm=await local;
    if (serial!==mixState.serial) return;
    if (warm?.tracks?.length || previous?.key!==key) mixState.result=warm;
    drawMix();
  }
}
function refreshMix() {
  if (mixState.loading) return;
  mixState.variation++;
  loadMix(mixState.seed,true);
}
function mixFrom(t) {
  if (!t?.videoId || t.episode) return;
  mixState.pinned=t;
  if (state.page.name==="mix" && state.page.id===t.videoId) refreshMix();
  else go("mix",t.videoId);
}
const recommendationActions = t => {
  if (!t?.videoId || t.episode) return [];
  const signal=mixState.prefs.get(t.videoId) ?? t.feedback, people=creditsFor(t);
  return [
    {text:"Discover songs like this",icon:"compass",run:()=>discoverFrom(t)},
    {text:"Start a mix from this song",icon:"radio",run:()=>mixFrom(t)},
    {text:signal==="more"?"Undo more like this":"More like this",icon:"spark",run:()=>recommendation(t,signal==="more"?"undo":"more")},
    {text:signal==="hide"?"Show in recommendations":"Hide from recommendations",icon:"hide",run:()=>recommendation(t,signal==="hide"?"undo":"hide")},
    people.length?{text:people.length>1?"Choose an artist to hide…":hiddenCredit(people[0])?"Show this artist again":"Hide this artist",icon:"user",run:()=>chooseArtist(t,people)}:null,
    {text:"Manage preferences",icon:"sound",run:feedbackDialog},
  ];
};
function notifyRecommendations(signal,videoId,artist) {
  document.dispatchEvent(new CustomEvent("recommendationchange",{detail:{signal,videoId,artist}}));
}
function pruneRecommendations(remove) {
  const next=player.queue.filter((t,i)=>!(i>player.at && (t.auto || t.recommended) && remove(t)));
  if (next.length!==player.queue.length) {player.queue=next;queueChanged();}
}
async function chooseArtist(t,people) {
  const prefs=mixState.prefs;
  let chosen=people[0];
  if(people.length>1) {
    const answer=await ask({title:"Artist preferences",yes:"",no:"Done",body:`<p class="sub">Hide an artist from suggestions on this device. You can still search for their songs.</p>
      <div class="feedback-list scroll">${people.map((p,i)=>`<div class="feedback-item">${pic(t)}<div><b>${esc(p.name)}</b></div>
      <button type="button" class="btn quiet" data-artist-choice="${i}">${hiddenCredit(p)?"Restore":"Hide"}</button></div>`).join("")}</div>`,
      ready(form){form.onclick=e=>{const b=e.target.closest("[data-artist-choice]");if(b)finish(people[+b.dataset.artistChoice]);};}});
    if (!answer || prefs!==mixState.prefs) return;
    chosen=answer;
  }
  const hidden=hiddenCredit(chosen);
  return artistPreference(hidden||chosen,!hidden,t.videoId);
}
async function artistPreference(artist,hide,videoId="",quiet=false) {
  const pending=mixState.pending, key="artist:"+(artist.id||artistLabel(artist));
  if (!artist?.name || pending.has(key)) return false;
  pending.add(key);
  const signal=hide?"hide_artist":"undo_artist";
  try {
    await act("recommendation_feedback",{signal,artist:artist.name,artist_id:artist.id||"",video_id:videoId,profile:collectionState.profile});
    if(pending!==mixState.pending)return false;
    mixState.artists=mixState.artists.filter(a=>artist.id?a.id!==artist.id:a.id || artistLabel(a)!==artistLabel(artist));
    if (hide)mixState.artists.unshift(artist);
    invalidateMix();
    if(hide)pruneRecommendations(hiddenArtist);
    drawMix();refreshStation();notifyRecommendations(signal,videoId,artist);
    if(!quiet) toast(hide?`${artist.name} hidden from suggestions.`:`${artist.name} can appear in suggestions again.`,"Undo",
      ()=>pending===mixState.pending && artistPreference(artist,!hide,videoId,true));
    return true;
  } catch(err) {problem(err);return false;}
  finally {pending.delete(key);}
}
async function recommendation(t,signal,quiet=false) {
  if (!t?.videoId || mixState.pending.has(t.videoId)) return false;
  const pending=mixState.pending;
  pending.add(t.videoId);
  const preferences=mixState.prefs, previous=preferences.get(t.videoId) ?? t.feedback;
  try {
    await act("recommendation_feedback",{...listeningMetadata(t),signal});
    if (preferences!==mixState.prefs) return false;
    preferences.set(t.videoId,signal==="undo"?"":signal);
    invalidateMix();
    if (signal==="hide") pruneRecommendations(x=>x.videoId===t.videoId);
    drawMix(); refreshStation();
    notifyRecommendations(signal,t.videoId);
    if (!quiet) {
      const undo=()=>preferences===mixState.prefs && recommendation(t,previous==="more"||previous==="hide"?previous:"undo",true);
      toast(signal==="hide"?"Hidden from future recommendations.":signal==="more"?"You’ll get more like this.":"Preference removed.", "Undo", undo);
    }
    return true;
  } catch (e) { problem(e); return false; }
  finally { pending.delete(t.videoId); }
}
async function feedbackDialog() {
  const prefs=mixState.prefs;
  const data=await attempt(()=>act("get_recommendation_feedback",{},"Opening preferences"));
  if (!data || prefs!==mixState.prefs) return;
  const rows=[];
  for(const a of data.hidden_artists||[])rows.push({t:{title:a.name,artists:"Artist",...a},label:"Hidden artists",key:"artist"});
  for (const [key,label] of [["hidden","Hidden songs"],["more","More like these"]]) {
    for (const t of data[key]||[]) rows.push({t,label,key});
  }
  ask({title:"Recommendation preferences",yes:"",no:"Done",body:`<p class="sub">These preferences apply to Moresic on this device. Your YouTube Music ratings stay separate.</p><div class="feedback-list scroll" id="feedback-list"></div>`,ready() {
    const el=$("feedback-list");
    function draw() {
      el.innerHTML=rows.length ? rows.map(({t,label,key},i)=>`${!i||rows[i-1].key!==key?`<h3>${label}</h3>`:""}
        <div class="feedback-item">${pic(t)}<div><b>${esc(t.title)}</b><small>${esc(t.artists)}</small></div>
        <button class="btn quiet" type="button" data-undo="${i}">${key==="more"?"Remove":"Restore"}</button></div>`).join("") : '<div class="empty"><b>No preferences saved</b>Choose More like this or Hide from a song’s menu.</div>';
    }
    el.onclick=async e=>{
      const b=e.target.closest("[data-undo]"); if (!b) return;
      const entry=rows[+b.dataset.undo]; b.disabled=true;
      if(prefs!==mixState.prefs)return finish(null);
      if (await (entry.key==="artist"?artistPreference(entry.t,false,"",true):recommendation(entry.t,"undo",true))) {rows.splice(rows.indexOf(entry),1); draw();}
      else b.disabled=false;
    };
    draw();
  }});
}
async function tuneMix() {
  const selected=mixMode();
  const feed=["discover","explore"].includes(state.page.name), station=state.page.name==="station";
  const answer=await ask({title:feed?"Discovery settings":station?"Tune this station":"Tune your mix",yes:feed||station?"Apply":"Update mix",body:`<div class="mix-form">
  ${feed?'<p>These preferences apply to Discover, radio and mixes on this device.</p>':`<fieldset><legend class="sr">How familiar should the music be?</legend>${mixModes.map(([k,name,note,glyph])=>`<label class="mode-card">${icon(glyph)}<span><b>${name}</b><small>${note}</small></span><input type="radio" name="mode" value="${k}" ${selected===k?"checked":""}></label>`).join("")}</fieldset>`}
  ${feed||station?"":`<label class="opt"><span><b>Mix length</b><small>Uses track lengths when available.</small></span><select name="minutes">${[0,15,30,45,60,90,120].map(n=>`<option value="${n}" ${n===store.get("mixMinutes",0)?"selected":""}>${n?n+" min":"24 songs"}</option>`).join("")}</select></label>`}
  <label class="opt"><span><b>Skip explicit tracks</b><small>Excludes songs marked explicit in mixes and mood stations.</small></span><input class="switch" name="clean" type="checkbox" ${store.get("mixClean",false)?"checked":""}></label>
  <label class="opt"><span><b>Avoid the current queue</b><small>Skip songs already lined up.</small></span><input class="switch" name="skip" type="checkbox" ${store.get("mixSkipQueue",false)?"checked":""}></label>
  </div>`});
  if (!answer) return;
  if(answer.mode)store.set("mixMode",answer.mode);
  store.set("mixClean",!!answer.clean); store.set("mixSkipQueue",!!answer.skip);
  if(answer.minutes!=null)store.set("mixMinutes",+answer.minutes);
  invalidateRadio();
  if (answer.clean) {
    const queue=player.queue.filter((t,i)=>i<=player.at || (!t.auto && !t.recommended) || !t.explicit);
    if(queue.length!==player.queue.length){player.queue=queue;queueChanged();}
  }
  mixState.variation=0; mixState.result=null;
  if (["mix","home"].includes(state.page.name)) loadMix(mixState.seed,true);
  else if (["station","explore","discover"].includes(state.page.name)) reload();
  else toast("Mix preferences updated.");
}


/* The home banner never waits for the network or WebGL. */
function showDiscovery() {
  const h=new Date().getHours(), greeting=h<5?"Good evening":h<12?"Good morning":h<18?"Good afternoon":"Good evening";
  const name=signedIn() && state.status.music.account?.accountName?.trim().split(/\s+/)[0];
  const hello=name && name.length<=19 ? `${greeting}, ${name}` : greeting;
  stage.innerHTML=`<div class="home-page">
    <header class="vista" id="vista">
      <div class="vista-copy">
        <div class="eyebrow">${icon("compass-star")}<span>${esc(hello)}</span></div>
        <h1 id="mix-heading">Your daily <em>mix</em></h1>
        <p id="mix-copy">A fresh selection for your day.</p>
        <div class="vista-actions" id="mix-actions"></div>
      </div>
      <button class="light-choice" id="sunlight" type="button" aria-label="Scene lighting"></button>
    </header>
    ${stationRow()}
    <section class="shelf for-you" id="your-picks">
      <div class="shelf-top"><h2 id="picks-title">Picked for you</h2>
        <button class="icon-btn" data-mix="refresh" aria-label="Refresh picks" title="Refresh picks">${icon("refresh")}</button>
        <a class="text-link" href="#/mix">Full mix ${icon("fwd")}</a>
      </div><div class="picks" id="picks"></div>
    </section>
    <a class="discover-entry" href="#/explore">${icon("compass")}<span><b>Discover songs like your favorites</b><small>Follow a song or find a new artist.</small></span>${icon("fwd")}</a>
    <div id="home-shelves"></div>
  </div>`;
  syncLight();
  $("sunlight").onclick=e=>lightingMenu(e.currentTarget);
  window.temple?.home($("vista"));
  loadHomeShelves();
  loadMix();
}
async function loadHomeShelves() {
  const host=$("home-shelves"), visit=pageNo, hash=state.page.hash;
  const paint=data=>{
    if (!host.isConnected || pageNo!==visit) return;
    const rails=[...host.querySelectorAll(".rail")].map(e=>e.scrollLeft);
    host.innerHTML=shelvesHtml(data.shelves || []);
    host.querySelectorAll(".rail").forEach((el,i)=>el.scrollLeft=rails[i]||0);
    if (scrolls.has(hash) && !stage.scrollTop) stage.scrollTop=scrolls.get(hash);
  };
  try {
    const args={shelves:12}, data=await act("get_home",args);
    paint(data);
    if (aged.has(data) && host.isConnected) {
      const latest=await api("/api/do/get_home",args,{"X-Fresh":"1"}).catch(()=>null);
      if (latest && JSON.stringify(latest.shelves)!==JSON.stringify(data.shelves)) paint(latest);
    }
  } catch {
    if (!host.isConnected) return;
    host.innerHTML=`<div class="inline-note">${icon("radio")}<span>Couldn’t reach YouTube Music.</span><button type="button" class="btn quiet" id="retry-home">Retry</button></div>`;
    $("retry-home").onclick=()=>{host.replaceChildren();loadHomeShelves();loadMix("",true);};
  }
}
function showMix(id) {
  const isSeeded=!!id, blending=id.includes(",");
  const seed=mixState.pinned?.videoId===id ? mixState.pinned : player.queue.find(t=>t.videoId===id);
  const title=blending?"Your song blend":isSeeded && seed?.title ? "Inspired by "+seed.title : isSeeded ? "Song mix" : "Your daily mix";
  stage.innerHTML=`<div class="page mix-page">
    <header class="mix-edition">
      <div class="eyebrow">${icon("compass-star")}${blending?"Blended for you":isSeeded?"Song radio":"Made for you"}</div>
      <h1>${esc(title)}</h1>
      ${blending?'<div class="blend-seeds" id="blend-seeds"></div>':""}
      <p id="mix-copy"></p><div class="vista-actions" id="mix-actions"></div>
    </header>
    <section class="shelf for-you">
      <div class="shelf-top"><h2 id="picks-title">In this mix</h2>
        <button class="icon-btn" data-mix="refresh" aria-label="Refresh mix" title="Refresh mix">${icon("refresh")}</button>
        <button class="text-link" data-mix="feedback">Preferences ${icon("fwd")}</button>
      </div>
      <div class="mix-modes" id="mix-modes" role="group" aria-label="Mix style">${mixModes.map(([k,n,hint])=>`<button class="chip" data-mode="${k}" title="${hint}">${n}</button>`).join("")}
        <button class="chip" data-mix="blend">${icon("spark")} ${blending?"Edit blend":"Blend songs"}</button>
        ${isSeeded?`<a class="chip" href="#/mix">${icon("x")} Daily mix</a>`:now() && !now().episode?`<button class="chip" data-mix="seed">${icon("radio")} From current song</button>`:""}
      </div>
      <div class="picks" id="picks"></div>
    </section>
  </div>`;
  loadMix(id);
}
const mixLive = t=> t?.videoId===now()?.videoId;
function pickRow(t,i,full,active) {
  const live=active && mixLive(t);
  const info=esc(t.title), positive=(mixState.prefs.get(t.videoId)??t.feedback)==="more";
  const mark=t.explicit?'<span class="tag" title="Explicit">E</span>':"";
  return `<article class="pick-row${live?" current":""}" data-pick="${i}" style="--i:${Math.min(i,8)}" draggable="true">
    ${full?`<span class="pick-no">${i+1}</span>`:""}
    <button class="pick-song" type="button" data-mix="play" aria-label="${live&&player.playing?"Pause":"Play"} ${info}">
      <span class="pick-cover">${pic(t)}${icon(live&&player.playing?"pause":"play")}</span>
      <span class="pick-label"><b title="${info}">${mark}${info}</b><small>${esc(t.artists || t.album || "Song")}</small></span>
    </button>
    ${full?`<span class="why">${esc(t.reason||"")}${t.fresh?'<span>New to you</span>':""}</span>`:""}
    <span class="pick-length">${esc(t.duration || (t.seconds?clock(t.seconds):""))}</span>
    <button class="icon-btn favor" data-mix="more" aria-pressed="${positive}" title="${positive?"Undo more like this":"More like this"}" aria-label="More like ${info}">${icon("spark")}</button>
    <button class="icon-btn" data-mix="menu" aria-label="Options for ${info}" title="Options for ${info}">${icon("dots")}</button>
    </article>`;
}
function drawMix() {
  const host=$("picks");
  if (!host || !["home","mix"].includes(state.page.name)) return;
  const full=state.page.name==="mix", {result,loading}=mixState, tracks=mixTracks(), first=tracks[0];
  const busy=loading && !tracks.length, empty=!loading && !tracks.length;
  const labels=[...new Set(tracks.map(t=>t.people?.[0]?.name || t.artists?.split(", ")[0]).filter(Boolean))];
  const duration=tracks.reduce((s,t)=>s+(t.seconds||0),0);
  const copy=labels.length>1 ? "Featuring "+labels.slice(0,2).join(", ")+(labels.length>2?" and more.":".") : first ? "Selected for you from today’s music." : "A fresh selection for your day.";
  if ($("mix-heading")) $("mix-heading").innerHTML=empty?'Find your <em>sound</em>':'Your daily <em>mix</em>';
  $("mix-copy").textContent=empty ? (mixState.error || (result?.tracks?.length?"No songs match these mix settings.":"Choose a mood or search for something you love."))
    : full && tracks.length ? [plural(tracks.length),duration && long(duration),result?.personalized?"Based on your listening":"From YouTube Music"].filter(Boolean).join("  ·  ") : copy;
  if ($("blend-seeds")) {
    const seeds=result?.seeds?.length?result.seeds:mixState.blend?.filter(t=>mixState.seed.split(",").includes(t.videoId))||[];
    $("blend-seeds").innerHTML=seeds.map(t=>`<span>${pic(t)}${esc(t.title)}</span>`).join("");
  }
  const active=activeMix(tracks);
  const playLabel=active?(player.playing?"Pause":"Resume"):"Play mix";
  const html=`${empty?`<a class="btn ink" href="#/search">${icon("search")} Find music</a>`:
    `<button class="btn ink" data-mix="all" ${busy?"disabled":""}>${icon(active&&player.playing?"pause":"play")} ${busy?"Finding songs":playLabel}</button>`}
    <button class="btn line" data-mix="tune">${icon("sound")} Tune mix</button>${full&&tracks.length?`<button class="icon-btn" data-mix="options" aria-label="More mix options" title="More mix options">${icon("dots")}</button>`:""}`;
  const actions=$("mix-actions"), button=document.activeElement?.dataset.mix;
  if (actions.dataset.contents!==html) {
    actions.dataset.contents=html; actions.innerHTML=html;
    if (button==="all" || button==="tune") actions.querySelector('[data-mix="'+button+'"]')?.focus({preventScroll:true});
  }
  const refresh=stage.querySelector('[data-mix="refresh"]');
  refresh.disabled=loading; refresh.classList.toggle("spinning",!!loading);
  stage.querySelectorAll("[data-mode]").forEach(b=>b.setAttribute("aria-pressed",b.dataset.mode===mixMode()));
  if (!full) $("picks-title").textContent=result?.personalized === false ? "Discover today" : "Picked for you";
  const current=document.activeElement?.closest?.("[data-pick]"), op=document.activeElement?.dataset.mix;
  const set=full?tracks:tracks.slice(0,6);
  const content=busy?Array.from({length:6},(_,i)=>`<div class="ghost" style="--i:${i}"></div>`).join(""):
    empty?`<div class="mix-empty"><span>${result?.tracks?.length?"Try another style or a longer mix.":"Play or like a few songs to get more personal picks."}</span>
      <button class="btn quiet" data-mix="refresh-empty">Try again</button>${signedIn()?"":'<a class="btn quiet" href="#/setup">Connect your account</a>'}</div>`:
    set.map((t,i)=>pickRow(t,i,full,active)).join("");
  host.setAttribute("aria-busy",busy);
  if (host._markup!==content) {
    host._markup=content;
    host.innerHTML=content;
    if (current && ["play","more","menu"].includes(op)) {
      const pos=Math.min(+current.dataset.pick,set.length-1);
      host.querySelector(`[data-pick="${pos}"] [data-mix="${op}"]`)?.focus({preventScroll:true});
    }
  }
}
function mixTrackMenu(at,t) {
  const saved=isLater(t.videoId);
  openMenu(at,[
    t.reason?{head:t.reason}:null,
    {text:"Play next",icon:"next",run:()=>{enqueue([t],"next");toast("Playing next.");}},
    {text:saved?"Remove from Listen later":"Listen later",icon:"mark",run:()=>toggleLater(t)},
    {text:"Add to playlist",icon:"new",run:()=>addDialog([t])},"-",
    ...recommendationActions(t),"-",
    {text:"All song actions",icon:"dots",run:()=>trackMenu(at,[t])},
  ]);
}
stage.addEventListener("click",e=>{
  const btn=e.target.closest("[data-mix], #mix-modes [data-mode]");
  if (!btn) return;
  if (btn.dataset.mode) {
    if (btn.dataset.mode===mixMode()) return;
    store.set("mixMode",btn.dataset.mode); invalidateRadio(); mixState.variation=0; mixState.result=null; loadMix(mixState.seed,true);
    return;
  }
  const tracks=mixTracks(), i=+(btn.closest("[data-pick]")?.dataset.pick ?? -1), t=tracks[i];
  switch (btn.dataset.mix) {
    case "all":
      if (activeMix(tracks)) toggle();
      else if (tracks.length) playMix(tracks);
      break;
    case "play": if (t) mixLive(t) && activeMix(tracks)?toggle():playMix(tracks,i); break;
    case "blend": blendDialog(mixState.seed.includes(",")?(mixState.result?.seeds || mixState.blend):[now()]); break;
    case "menu": if(t) mixTrackMenu(btn,t); break;
    case "more": if(t) recommendation(t,btn.getAttribute("aria-pressed")==="true"?"undo":"more"); break;
    case "refresh": case "refresh-empty": refreshMix(); break;
    case "feedback": feedbackDialog(); break;
    case "tune": tuneMix(); break;
    case "options": mixOptions(btn,tracks,mixTitle()); break;
    case "seed": mixFrom(now()); break;
  }
});
stage.addEventListener("contextmenu",e=>{
  const row=e.target.closest("[data-pick]"); if (!row) return;
  const t=mixTracks()[+row.dataset.pick]; if (t) { e.preventDefault();mixTrackMenu({x:e.clientX,y:e.clientY},t); }
});
stage.addEventListener("dragstart",e=>{
  const row=e.target.closest("[data-pick]"); if (!row) return;
  const t=mixTracks()[+row.dataset.pick]; if (t) startDrag(e,[t]);
});

/* Pick influences from the current session or the same local/catalog searches
   as the main search box. Late answers can only update their original dialog. */
async function blendDialog(initial=[],single=false) {
  const prefs=mixState.prefs, selected=new Map(), profile=collectionState.profile;
  const unique=values=>[...new Map(values.filter(eligiblePick).map(t=>[t.videoId,t])).values()];
  for(const t of unique(initial||[]).slice(0,4)) selected.set(t.videoId,t);
  const picks=unique([now(),...player.queue.slice(Math.max(0,player.at),player.at+16),
    ...(mixState.result?.tracks||[]),...collectionState.items.later.slice(0,18).map(r=>r.track),
    ...player.queue.slice(0,player.at).reverse().slice(0,12)]).slice(0,36);
  let timer=0,stamp=0;
  const chosen=await ask({title:single?"Find songs like…":"Blend songs",yes:single?"":"Create mix",body:`<div class="blend-builder">
    <p>${single?"Choose a song to explore its style.":"Choose two to four songs. Your mix will explore what they have in common."}</p>
    <div class="blend-basket" role="group" aria-label="Starting songs" id="blend-basket" ${single?"hidden":""}></div>
    <label class="field">${icon("search")}<input type="search" id="blend-query" autocomplete="off" maxlength="250" aria-label="Search for a starting song" placeholder="${single?"Search for a song or artist":"Find another song"}" autofocus></label>
    <div class="blend-info"><span id="blend-note" role="status"></span><label><input type="checkbox" id="blend-local"> On this device</label></div>
    <div class="blend-options scroll" id="blend-options"></div>
  </div>`,
  ready(form) {
    const input=$("blend-query"), local=$("blend-local"), host=$("blend-options"), basket=$("blend-basket"), note=$("blend-note");
    let results=picks, status="", message="";
    function draw() {
      if (!host.isConnected) return;
      const prior=host.scrollTop;
      const current=document.activeElement?.closest("[data-add-seed]");
      basket.innerHTML=[...selected.values()].map((t,i)=>`<button type="button" data-remove-seed="${i}" title="Remove ${esc(t.title)}" aria-label="Remove ${esc(t.title)}">${pic(t)}<b>${esc(t.title)}</b>${icon("x")}</button>`).join("");
      for(let i=selected.size;i<4;i++) basket.insertAdjacentHTML("beforeend",`<button type="button" class="add-slot" aria-label="Find song ${i+1}">${icon("new")} Song ${i+1}</button>`);
      note.textContent=single?(status||(input.value.trim()?"Results":"Suggestions")):`${selected.size} of 4${status?" · "+status:""}`;
      const missing=message || (input.value ? "No matching songs" : "Search for a song to get started.");
      host.innerHTML=results.length ? results.map((t,i)=>{
        const picked=selected.has(t.videoId);
        return `<button class="blend-row" type="button" data-add-seed="${i}" aria-pressed="${picked}" ${!picked && selected.size===4?"disabled":""}>
          ${pic(t)}<span><b>${esc(t.title)}</b><small>${esc(t.artists||t.album)}</small></span>${icon(single?"fwd":picked?"check":"new")}</button>`;
      }).join(""):`<p class="blend-missing">${esc(missing)}</p>`;
      host.scrollTop=prior;
      if (current) host.querySelector('[data-add-seed="'+current.dataset.addSeed+'"]')?.focus({preventScroll:true});
      if(!single)form.querySelector('[value="yes"]').disabled=selected.size<2;
    }
    function toggle(t) {
      if(single)return finish([t]);
      if(selected.has(t.videoId)) selected.delete(t.videoId);
      else if(selected.size<4)selected.set(t.videoId,t);
      draw();
    }
    function searchSeeds() {
      const query=input.value.trim(), ticket=++stamp;
      clearTimeout(timer); host.scrollTop=0;
      if(!query){results=picks;status="";message="";draw();return;}
      const words=fold(query).split(/\s+/);
      results=picks.filter(t=>words.every(w=>fold(t.title+" "+t.artists).includes(w)));
      status="Searching…";message="Searching…";draw();
      const active=()=>ticket===stamp&&host.isConnected&&prefs===mixState.prefs&&collectionState.profile===profile;
      const have=results;
      timer=setTimeout(()=>{
        if(!active())return;
        let localHits=[],remoteHits=[],left=local.checked?1:2,failed=0;
        const finish=()=>{
          if(!active()) return;
          left--;
          results=unique([...localHits,...remoteHits,...have]).slice(0,36);
          status=left?"Searching…":failed?"Some results unavailable":"";
          message=left?"Searching…":failed?"Couldn’t load every source. Try again or search your device.":"No matches for that search.";
          draw();
        };
        act("search_library",{query,limit:12}).then(r=>localHits=r.tracks||[]).catch(()=>failed++).finally(finish);
        if(!local.checked)act("search_music",{query,type:"songs",limit:24}).then(r=>remoteHits=r.results||[]).catch(()=>failed++).finally(finish);
      },180);
    }
    form.classList.add("blend-form");
    input.oninput=local.onchange=searchSeeds;
    basket.onclick=e=>{
      const b=e.target.closest("button");if(!b)return;
      if(b.hasAttribute("data-remove-seed"))toggle([...selected.values()][+b.dataset.removeSeed]);
      input.focus();input.select();
    };
    input.onkeydown=e=>{
      if(e.isComposing)return;
      if(e.key==="ArrowDown" || e.key==="Enter"){
        e.preventDefault();const first=host.querySelector("button:not(:disabled)");
        if(e.key==="ArrowDown")first?.focus();else if(input.value.trim())first?.click();else if(selected.size>=2)form.requestSubmit();
      }
    };
    host.onclick=e=>{const b=e.target.closest("[data-add-seed]");if(b)toggle(results[+b.dataset.addSeed]);};
    host.onkeydown=e=>{
      if(!["ArrowDown","ArrowUp"].includes(e.key))return;
      const buttons=[...host.querySelectorAll("button:not(:disabled)")];
      const i=buttons.indexOf(document.activeElement)+(e.key==="ArrowDown"?1:-1);
      e.preventDefault();if(i<0) input.focus();else buttons[i]?.focus();
    };
    draw();input.focus();
  },submit() {
    if(prefs!==mixState.prefs || collectionState.profile!==profile)throw new Error("The account changed. Reopen Blend songs.");
    if(selected.size<2)throw new Error("Choose at least two songs.");
    return [...selected.values()];
  }});
  clearTimeout(timer);++stamp;
  if(!chosen?.length||prefs!==mixState.prefs || collectionState.profile!==profile)return;
  if(single)return discoverFrom(chosen[0]);
  mixState.blend=chosen;
  const seed=chosen.map(t=>t.videoId).join(",");
  if(state.page.name==="mix" && state.page.id===seed)loadMix(seed,true);else go("mix",seed);
}
