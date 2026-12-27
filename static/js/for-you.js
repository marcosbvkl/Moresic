"use strict";
/* Discover shows a single recording up close and the paths to the rest.
   A new seed, account, or filter owns its own responses, even on Back. */
const discoverScopes=[
  ["all","Top matches","Songs connected to your starting points."],
  ["fresh","New songs","No matching recording in your saved music or listening history."],
  ["artists","New artists","No credited artist in your saved music or listening history."],
  ["library","In library","Matches from playlists, likes, bookmarks and Listen later."],
];
let feedView=null, chosenDirection=null;
function discoverFrom(t) {
  if (!t?.videoId || t.episode) return;
  if (!eligiblePick(t)) return toast("This song is hidden or filtered.","Preferences",feedbackDialog);
  chosenDirection=t;
  if (feedView?.live() && feedView.seed===t.videoId) feedView.refresh(true);
  else go("explore",t.videoId);
}
const feedLink=(id="",scope="all")=>link("explore",id,scope==="all"?"":"/"+scope);
const jacket=(t,large=false)=>{
  if (t.thumb) return pic(large?{...t,thumb:sized(t.thumb,432)}:t);
  const i=hash(t.videoId||t.title)%6;
  return `<span class="printed-cover" aria-hidden="true" style="--x:${50*(i%3)}%;--y:${100*Math.floor(i/3)}%"></span>`;
};
const discoveryKey=tracks=>hash(JSON.stringify(tracks.map(t=>t.videoId)));
const seedLabel=t=>t.artists || t.people?.[0]?.name || t.album || "Song";

function showForYou(id="",scope="all") {
  if(!discoverScopes.some(s=>s[0]===scope))scope="all";
  const mine=pageNo,prefs=mixState.prefs;
  const source=chosenDirection?.videoId===id?chosenDirection:null;
  stage.innerHTML=`<div class="page discover-page">
    <div class="discover-top"><h1>Discover</h1>${exploreNav("explore")}</div>
    <div class="directions-wrap">
      <button class="icon-btn" data-find="left" aria-label="Previous starting points" hidden>${icon("back")}</button>
      <div id="directions" class="directions" role="group" aria-label="Find songs like a favorite"></div>
      <button class="icon-btn" data-find="right" aria-label="More starting points" hidden>${icon("fwd")}</button>
    </div>
    <div id="discover-spot"></div>
    <section class="matches" aria-labelledby="matches-head">
      <div class="matches-heading"><h2 id="matches-head">Your matches</h2>
        <div class="match-actions">
          <button class="icon-btn" data-find="refresh" aria-label="Refresh discoveries" title="Refresh discoveries">${icon("refresh")}</button>
          <button class="icon-btn" data-find="tune" aria-label="Discovery settings" title="Discovery settings">${icon("sound")}</button>
          <button class="icon-btn" data-find="options" aria-label="More discovery options" title="More options">${icon("dots")}</button>
        </div>
      </div>
      <nav class="match-tabs" aria-label="Filter discoveries">${discoverScopes.map(([key,label,desc])=>`<a aria-current="${scope===key}" title="${desc}" href="${feedLink(id,key)}">${label}</a>`).join("")}</nav>
      <div role="status" class="feed-status" id="feed-status"></div>
      <div class="match-list" id="match-list"></div>
    </section>
    <div id="discover-outro"></div>
  </div>`;
  const page=stage.querySelector(".discover-page"),spot=$("discover-spot"),host=$("match-list"),seeds=$("directions");
  const status=$("feed-status"), last=$("discover-outro");
  let data=null, variation=0, job=0, error="", waiting=false, late=0, refreshSoon=0;
  let spotlight="", displayed=[], directions=[], deferred=null, touched=false,displayKey="";
  const live=()=>prefs===mixState.prefs && mine===pageNo && page.isConnected;
  const updateFrame=(el,content)=>{
    if(el._content===content)return;
    const left=el.scrollLeft, current=el.contains(document.activeElement)?document.activeElement:null;
    const focus=current?.dataset?.find, video=current?.closest("[data-video]")?.dataset.video;
    el.innerHTML=el._content=content;
    el.scrollLeft=left;
    if(focus){
      const nodes=Array.from(el.querySelectorAll("[data-find]")).filter(b=>b.dataset.find===focus);
      (nodes.find(b=>b.closest("[data-video]")?.dataset.video===video)||nodes[0])?.focus({preventScroll:true});
    }
  };
  const count=n=>String(n).padStart(2,"0");
  const active=t=>now()?.videoId===t.videoId && now()?.discoverKey===displayKey;
  const playIcon=t=>active(t) && player.playing?"pause":"play";
  function edges() {
    if(!live())return;
    page.querySelector('[data-find="left"]').hidden=seeds.scrollLeft<3;
    page.querySelector('[data-find="right"]').hidden=seeds.scrollLeft+seeds.clientWidth>=seeds.scrollWidth-3;
  }
  seeds.onscroll=edges;
  new ResizeObserver((_,observer)=>live()?edges():observer.disconnect()).observe(seeds);
  function drawDirections() {
    const all=[...(source?[source]:[]),...(data?.seeds||[]),...(data?.directions||[])];
    directions=eligibleSequence(all,"",false);
    const common=`<button type="button" class="choose-song" data-find="choose" title="Search for a starting song">${icon("search")} Pick a song</button>`;
    const reset=(directions.length || id)?`<a aria-current="${!id}" href="${feedLink("",scope)}" class="all-styles">${icon("compass-star")} All styles</a>`:
      `<button type="button" data-find="blend">${icon("spark")} Blend songs</button>`;
    const chips=directions.map(t=>`<a class="feed-seed" aria-current="${id===t.videoId}" href="${feedLink(t.videoId,scope)}"
      title="${esc((t.basis||"More like this")+" · "+t.title+" · "+seedLabel(t))}">${jacket(t)}<span>${esc(t.title)}</span></a>`).join("");
    updateFrame(seeds,common+reset+chips);
    edges();
  }
  function banner(t) {
    const index=displayed.indexOf(t), saved=isLater(t.videoId), playing=playIcon(t)==="pause";
    return `<section class="discovery-hero${playing?" spinning-record":""}" aria-label="Featured discovery" data-video="${esc(t.videoId)}">
      <div class="discovery-art" aria-hidden="true"><div class="orbit orbit1"></div><div class="orbit orbit2"></div>
        <div class="feature-sleeve"><div class="vinyl"><i>${icon("lyre")}</i></div><div class="record-cover">${jacket(t,true)}</div></div></div>
      <div class="disc-info"><div class="disc-kicker">${icon("compass-star")} ${data?.personalized?(t.newArtist?"New artist":"In your style"):"Discover today"}</div>
        <h2 title="${esc(t.title)}">${esc(t.title)}</h2>
        <p class="disc-artist" title="${esc(seedLabel(t))}">${esc(seedLabel(t))}</p>
        <button class="match-why" data-find="why" title="Why this song?">${icon("info")}<span>${esc(t.reason||"Why this song?")}</span></button>
        <div class="disc-actions">
          <button class="btn" data-find="play">${icon(playIcon(t))} ${playing?"Pause":active(t)?"Resume":"Play"}</button>
          <button class="icon-btn" data-find="more" aria-pressed="${(mixState.prefs.get(t.videoId)??t.feedback)==="more"}" title="More like this" aria-label="More like this">${icon("spark")}</button>
          <button class="icon-btn" data-find="later" aria-pressed="${saved}" title="${saved?"Remove from Listen later":"Listen later"}" aria-label="Listen later">${icon(saved?"check":"mark")}</button>
          <button class="icon-btn" data-find="menu" aria-label="Options for ${esc(t.title)}" title="Song options">${icon("dots")}</button>
        </div>
      </div>
      ${displayed.length>1?`<div class="spot-step"><button class="icon-btn" data-find="prev" aria-label="Previous discovery">${icon("back")}</button>
        <span>${count(index+1)} / ${count(displayed.length)}</span>
        <button class="icon-btn" data-find="next" aria-label="Next discovery">${icon("fwd")}</button></div>`:""}
    </section>`;
  }
  function match(t,index) {
    const title=esc(t.title), saved=isLater(t.videoId), playing=playIcon(t)==="pause";
    return `<article class="match-row${active(t)?" selected":""}" draggable="true" style="--i:${Math.min(index,6)}" data-video="${esc(t.videoId)}">
      <button type="button" class="match-play" data-find="play" aria-label="${playing?"Pause":"Play"} ${title}">
        <span class="little-sleeve">${jacket(t)}${icon(playIcon(t))}</span>
        <span><b title="${title}">${t.explicit?'<small class="tag">E</small>':""}${title}</b><small>${esc(seedLabel(t))}</small></span>
      </button>
      <button class="match-reason" data-find="why" title="Why this song?" aria-label="Why ${title}? ${esc(t.reason)}">${icon((t.links||[]).length>1?"spark":"info")}<span>${esc(t.reason||"Why this song?")}</span></button>
      <button class="icon-btn" data-find="similar" aria-label="Find songs like ${title}" title="Find similar songs">${icon("compass")}</button>
      <button class="icon-btn" data-find="later" aria-label="Listen later · ${title}" aria-pressed="${saved}" title="${saved?"Remove from Listen later":"Listen later"}">${icon(saved?"check":"mark")}</button>
      <button class="icon-btn" data-find="menu" title="More options" aria-label="Options for ${title}">${icon("dots")}</button>
    </article>`;
  }
  function syncInline() {
    const tracks=new Map(displayed.map(t=>[t.videoId,t]));
    for(const el of page.querySelectorAll("[data-video]")) {
      const t=tracks.get(el.dataset.video);
      if(!t)continue;
      const hero=el.classList.contains("discovery-hero"), current=active(t), playing=current&&player.playing;
      el.classList.toggle(hero?"spinning-record":"selected",hero?playing:current);
      const b=el.querySelector('[data-find="play"]'),label=playing?"Pause":current?"Resume":"Play";
      if(hero) {
        if(b.textContent.trim()!==label)b.innerHTML=icon(playIcon(t))+" "+label;
        el.querySelector('[data-find="more"]').setAttribute("aria-pressed",(mixState.prefs.get(t.videoId)??t.feedback)==="more");
      } else {
        b.setAttribute("aria-label",label+" "+t.title);
        b.querySelector("use")?.setAttribute("href","#i-"+playIcon(t));
      }
      const saved=isLater(t.videoId),later=el.querySelector('[data-find="later"]');
      if(later.getAttribute("aria-pressed")!==String(saved)){
        later.setAttribute("aria-pressed",saved);later.title=saved?"Remove from Listen later":"Listen later";
        later.innerHTML=icon(saved?"check":"mark");
      }
    }
  }
  function paint() {
    if(!live())return;
    displayed=eligibleSequence(data?.tracks||[]);
    displayKey=discoveryKey(displayed);
    const busy=waiting&&!displayed.length;
    drawDirections();
    const focus=displayed.find(t=>t.videoId===spotlight)||displayed[0];
    spotlight=focus?.videoId||"";
    const firstVisit=!id && scope==="all" && !data?.personalized;
    const prompt=`<div class="first-listen"><span aria-hidden="true">${icon("lyre")}</span>
       <h2>${firstVisit?"What do you love?":"Try another starting song"}</h2>
       <p>${firstVisit?"Choose a song and discover music in its style.":"Pick a song or broaden your filters to find more matches."}</p>
       <button class="btn" data-find="choose">${icon("search")} Choose a song</button>
       ${id||scope!=="all"?'<a class="btn" href="#/explore">All matches</a>':""}</div>`;
    updateFrame(spot,focus?banner(focus):busy?'<div class="ghost discovery-ghost"></div>':prompt);
    $("matches-head").textContent=firstVisit?"Explore songs":scope==="library"?"Rediscover":"Your matches";
    const refresh=page.querySelector('[data-find="refresh"]');
    refresh.classList.toggle("spinning",waiting);
    refresh.disabled=waiting;
    const alternatives=displayed.filter(t=>t!==focus);
    host.setAttribute("aria-busy",busy);
    const note=error || (deferred?"More matches are ready.":waiting?"Finding music…":
      !focus?(firstVisit?"":"No songs match these choices."):scope!=="all"?discoverScopes.find(x=>x[0]===scope)[2]:
      data?.partial?"Some song stations are unavailable. Showing the matches found so far.":"");
    updateFrame(status,`<span>${esc(note)}</span>${deferred?'<button class="text-link" data-find="accept">Show matches</button>':
        !waiting && (error||data?.partial||!focus)?'<button class="text-link" data-find="retry">Retry</button>':""}`);
    status.hidden=!note;
    updateFrame(host,busy?Array.from({length:5},()=>'<div class="ghost"></div>').join(""):alternatives.map(match).join(""));
    const footer=`<div class="discover-tools"><button data-find="blend" class="btn line">${icon("spark")} Blend songs</button>
      <button data-find="preferences" class="btn quiet">${icon("sound")} Preferences</button></div>`;
    updateFrame(last,busy?"":footer+stationRow());
    syncInline();
  }
  function showData(next,local=false) {
    if(!next || !live())return;
    if(local && data && !next.tracks?.length)return;
    if(touched && displayed.length && next.tracks?.length && !local &&
       discoveryKey(displayed)!==discoveryKey(eligibleSequence(next.tracks))) {
      deferred=next;
    } else {data=next;deferred=null;}
    paint();
  }
  async function refresh(vary=false) {
    if(!live())return;
    const ticket=++job;
    clearTimeout(late);clearTimeout(refreshSoon);
    if(vary){variation++;spotlight="";}
    touched=false;deferred=null;waiting=true;error="";paint();
    const args={video_id:id,scope,clean:!!store.get("mixClean",false),variation,limit:36,exclude_ids:skipQueued()?sessionExclusions():[]};
    const current=()=>live()&&ticket===job;
    let online=false;
    const warm=act("get_discovery",{...args,local_only:true}).then(next=>{
      if(current()&&!online&&(!data||!displayed.length))showData(next,true);
      return next;
    }).catch(()=>null);
    try{
      const fresh=await act("get_discovery",args);
      if(!current())return;
      online=true;
      if(fresh?.tracks?.length || !fresh?.pending) showData(fresh);
      else await warm;
      if(current() && fresh?.pending) late=setTimeout(async()=>{
        if(!current())return;
        const next=await act("get_discovery",{...args,local_only:true}).catch(()=>null);
        if(current() && next?.tracks?.length)showData(next);
      },2600);
    }catch(err){
      await warm;
      if(current())error=err.message || "Couldn’t reach the catalog.";
    }finally{
      if(current()){
        waiting=false; paint();
        if(!stage.scrollTop && !touched && scrolls.has(state.page.hash))stage.scrollTop=scrolls.get(state.page.hash);
      }
    }
  }
  function playHere(t) {
    if(!t)return;
    if(active(t))return toggle();
    play(displayed.map(song=>({...song,recommended:true,discoverKey:displayKey})),displayed.indexOf(t),"Discover");
  }
  function menuOfResults(at) {
    openMenu(at,[
      displayed.length&&{text:"Play all matches",icon:"play",run:()=>playHere(displayed[0])},
      displayed.length&&{text:"Add matches to queue",icon:"queue",run:()=>enqueue(eligibleSequence(displayed))},
      displayed.length&&{text:"Save matches on this device",icon:"mark",run:()=>saveSession(displayed,"Discover")},
      displayed.length&&{text:"Add to a playlist",icon:"new",run:()=>addDialog(displayed)},"-",
      {text:"Blend songs",icon:"spark",run:()=>blendDialog(directions.slice(0,2))},
      {text:"Recommendation preferences",icon:"sound",run:feedbackDialog}
    ]);
  }
  async function explain(t) {
    const paths=(t.links||[]).map(path=>({...path,track:directions.find(d=>d.videoId===path.id)}));
    const more=(mixState.prefs.get(t.videoId)??t.feedback)==="more";
    const result=await ask({title:"Why this song?",yes:"",no:"Done",body:`<div class="song-proof">
      <div class="proof-track">${jacket(t)}<div><b>${esc(t.title)}</b><small>${esc(seedLabel(t))}</small></div></div>
      <p>${paths.length>1?"This song connects several of your starting points.":paths.length?"This match comes from a song you chose or listened to.":"From YouTube Music. Choose a song or give feedback for more personal recommendations."}</p>
      <div class="proof-links scroll">${paths.map(({track,why},i)=>track?`<button type="button" data-proof="${i}">${jacket(track)}
        <span><b>${esc(why)}</b><small>${esc(seedLabel(track))} · ${esc(track.basis||"Starting song")}</small></span>${icon("fwd")}</button>`:`<p>${esc(why)}</p>`).join("")}</div>
      <div class="row"><button type="button" class="btn line" data-proof="more">${icon("spark")} ${more?"Undo more like this":"More like this"}</button>
      <button type="button" class="btn quiet" data-proof="hide">${icon("hide")} Hide song</button></div></div>`,
      ready(form){form.onclick=e=>{const b=e.target.closest("[data-proof]");if(b)finish(b.dataset.proof);};}});
    if(!live() || result===null)return;
    if(result==="more")return recommendation(t,more?"undo":"more");
    if(result==="hide")return recommendation(t,"hide");
    if(paths[+result]?.track)discoverFrom(paths[+result].track);
  }
  function songOptions(at,t){
    openMenu(at,[
      {text:"Why this song?",icon:"info",run:()=>explain(t)},
      {text:"Find similar songs",icon:"compass",run:()=>discoverFrom(t)},
      {text:"Play next",icon:"next",run:()=>{enqueue([t],"next");toast("Playing next.");}},
      {text:"Add to playlist",icon:"new",run:()=>addDialog([t])},"-",
      ...recommendationActions(t).slice(2),
      "-",{text:"All song actions",icon:"dots",run:()=>trackMenu(at,[t])},
    ]);
  }
  const trackAt=el=>displayed.find(t=>t.videoId===el?.closest?.("[data-video]")?.dataset.video);
  page.onclick=e=>{
    const b=e.target.closest("[data-find]"); if(!b || !live())return;
    const op=b.dataset.find,t=trackAt(b);
    touched=true;
    switch(op) {
      case "left":case "right":seeds.scrollBy({left:(op==="left"?-1:1)*seeds.clientWidth*.75,behavior:calm.matches?"instant":"smooth"});break;
      case "play":playHere(t); break;
      case "more":if(t)recommendation(t,b.getAttribute("aria-pressed")==="true"?"undo":"more");break;
      case "similar":if(t)discoverFrom(t);break;
      case "choose":blendDialog([],true);break;
      case "next":case "prev":{
        const ix=displayed.findIndex(t=>t.videoId===spotlight),n=displayed.length;
        if(!n)break;
        spotlight=displayed[(ix+(op==="prev"?n-1:1))%n].videoId;
        paint();break;
      }
      case "menu":if(t)songOptions(b,t);break;
      case "why":if(t)explain(t);break;
      case "later":if(t)toggleLater(t);break;
      case "options":menuOfResults(b);break;
      case "blend":blendDialog(directions.slice(0,2));break;
      case "preferences":feedbackDialog();break;
      case "tune":tuneMix();break;
      case "refresh":refresh(true);break;
      case "retry":refresh();break;
      case "accept":if(deferred){touched=false;spotlight="";showData(deferred);}break;
    }
  };
  page.oncontextmenu=e=>{const t=trackAt(e.target);if(t){e.preventDefault();songOptions({x:e.clientX,y:e.clientY},t);}};
  page.ondragstart=e=>{const t=trackAt(e.target);if(t)startDrag(e,[t]);};
  function changed(event) {
    if(!live())return;
    if (event.type==="lineupchange" && !skipQueued())return;
    if (event.type==="playbackchange" || event.type==="collectionchange")return syncInline();
    if (event.detail?.signal!=="rating-preview" && data?.seeds?.some(t=>!eligiblePick(t))) {
      data=null;deferred=null;job++;
      if(id) return go("explore");
      return refresh();
    }
    paint();
    if (event.detail?.signal==="rating-preview")return;
    if (!displayed.length || ["more","undo","undo_artist"].includes(event.detail?.signal) || event.type==="lineupchange" ||
         data?.seeds?.some(t=>!eligiblePick(t))) {
      clearTimeout(refreshSoon);
      refreshSoon=setTimeout(()=>refresh(),240);
    }
  }
  feedView={live,seed:id,refresh,changed};
  refresh();
}
for(const event of ["playbackchange","lineupchange","recommendationchange","collectionchange"])
  document.addEventListener(event,e=>{
    if(event==="recommendationchange" && e.detail.signal==="profile") {
      chosenDirection=null;
      if(feedView && ["explore","discover"].includes(state.page.name))state.page.id?go("explore"):reload();
    }
    if(!feedView?.live())feedView=null;
    else feedView.changed(e);
  });
