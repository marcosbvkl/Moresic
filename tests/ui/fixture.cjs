/*
 * A fully isolated browser. Static assets come from disk, every service call is intercepted.
 * Run from the project root after 'npm install --prefix build/qa playwright @axe-core/playwright'
 * and 'node build/qa/node_modules/playwright/cli.js install chromium --only-shell'.
 */
const path = require("node:path");
const fs = require("node:fs");
const {chromium} = require("../../build/qa/node_modules/playwright");
const root = path.resolve(__dirname, "../..");
const library = ["Sunset drive", "The blue hour", "Piano studies", "Jazz on vinyl", "A long way home", "Midnight club", "Workday", "Café Aurora"];
const titles = ["All That Remains", "Vento Norte", "Once in a While", "Arches", "Where the Light Falls", "Morning Swim", "Violet Hills", "Interlude", "Far Away", "My Quiet Place", "English Garden", "Little Tokyo"];
const artists = ["Aster Waves", "Casa Azul", "Juniper", "K. Laurent", "The Quartet", "Uma", "Lana Oak", "Orion"];
const songs = Array.from({length:32}, (_, i)=>({
  title: titles[i%titles.length] + (i >= 12 ? " " + (Math.floor(i/12) + 1) : ""),
  artists:artists[i%artists.length],people:[{name:artists[i%artists.length], id:"artist"+i}], album:library[i%library.length], albumId:"album"+i, videoId:"test"+String(i).padStart(7,"0"),
  like: i % 4 === 3 ? "LIKE" : "INDIFFERENT", duration:"3:20", seconds:200, available:true, thumb:"",
  reason:["From a favorite artist","Similar to Arches","From Sunset drive"][i%3], fresh:i%2===0
}));
const playlists = library.map((title,i)=>({title,id:"PL"+i,count:28+i*7,owned:true,kind:"playlist",subtitle:(28+i*7)+" songs"}));
const shelves = [{title:"Listen again",items:playlists},{title:"Quick picks",items:songs.slice(0,12)},{title:"Artists you might like",items: artists.map((title,i)=>({id:"artist"+i,kind:"artist",title,subtitle:"Artist"}))}];
function data(name, args, config, settings, feedback) {
  if (name==="status") return {settings,profile:config.guest?"guest":config.profile||"tester", music:config.guest ? {state:"none"}:{state:"ok",account:{accountName:"Alex Smith", channelHandle:"@alex"}},openai:!config.guest,desktop:!!config.native,version:"5.1.0"};
  if (name==="get_station" || name==="get_blend") {
    const list = songs.filter(t=>!feedback.hidden.includes(t.videoId) && !args.exclude_ids?.includes(t.videoId) && !args.video_ids?.includes(t.videoId));
    return {tracks:config.empty?[]:list,seeds:songs.filter(t=>args.video_ids?.includes(t.videoId)),mode:args.mode,personalized:true,sources:["radio"]};
  }
  if(name==="get_discovery") {
    const priors=songs.slice(2,9).map((s,i)=>({...s,basis:i%2?"You liked this song":"From your playlists"}));
    const starters=args.video_id?songs.filter(t=>t.videoId===args.video_id):config.guest?[]:priors.slice(0,4);
    const pool=songs.filter(t=>!starters.some(s=>s.videoId===t.videoId)&&!feedback.hidden.includes(t.videoId)
      &&!args.exclude_ids?.includes(t.videoId)).map((t,i)=>{
      const a=starters[i%starters.length],b=starters.length>1&&i%3===0?starters[(i+1)%starters.length]:null;
      return {...t,reason:b?"Fits "+a.title+" and "+b.title:a?"Similar to "+a.title:"From YouTube Music",
        links:[a,b].filter(Boolean).map(s=>({id:s.videoId,via:"radio",why:"Similar to "+s.title})),newArtist:i%4===0};
    }).filter(t=>args.scope==="fresh"?t.fresh:args.scope==="artists"?t.newArtist:args.scope==="library"?!t.fresh:true);
    if(args.variation&&pool.length)pool.push(...pool.splice(0,args.variation%pool.length));
    return {tracks:config.empty?[]:pool,seeds:starters,directions:config.guest?[]:priors,scope:args.scope,personalized:!!starters.length};
  }
  if (name==="models") return {models:["gpt-6-luna","gpt-6.3-astra"]};
  if (name==="settings") { settings[args.name]=args.value; return settings; }
  if (name==="list_playlists") return {playlists,fetched_at:Date.now()/1000};
  if (name==="get_recommendations") {
    const list = songs.filter(t=>!feedback.hidden.includes(t.videoId) && !args.exclude_ids?.includes(t.videoId));
    if (args.mode==="discover") list.reverse();
    if (args.mode==="familiar") list.sort((a,b)=>Number(a.fresh)-Number(b.fresh));
    if (args.variation && list.length) list.push(...list.splice(0,args.variation%list.length));
    return {tracks:config.empty?[]:list.slice(0,args.limit||24).map(t=>({...t,feedback:feedback.more.includes(t.videoId)?"more":""})), mode:args.mode, personalized:!config.guest, seeds:songs.slice(0,3),hidden:feedback.hidden.length,sources:["library"]};
  }
  if (name==="recommendation_feedback") {
    if (["hide_artist","undo_artist"].includes(args.signal)) {
      feedback.artists=(feedback.artists||[]).filter(a=>args.artist_id?a.id!==args.artist_id:a.name!==args.artist);
      if(args.signal==="hide_artist")feedback.artists.push({id:args.artist_id,name:args.artist});
      return {signal:args.signal,artist:args.artist,artist_id:args.artist_id};
    }
    if (args.signal!=="skip") {
      for (const key of ["hidden","more"]) feedback[key]=feedback[key].filter(id=>id!==args.video_id);
      if (args.signal==="hide") feedback.hidden.push(args.video_id);
      if (args.signal==="more") feedback.more.push(args.video_id);
    }
    return {signal:args.signal,hidden:feedback.hidden.length,video_id:args.video_id};
  }
  if (name==="get_recommendation_feedback") return {hidden_artists:feedback.artists||[],...Object.fromEntries(["more","hidden"].map(k=>[k,songs.filter(t=>feedback[k].includes(t.videoId))]))};
  if (name==="get_home" || name==="get_explore" || name==="get_related") return {shelves:config.empty?[]:shelves};
  if (name==="get_moods") return {shelves:[{title:"For you", items:library.map(title=>({kind:"mood",title,id:title}))}]};
  if (name==="get_mood") return {title:args.mood,shelves};
  if (name==="get_charts") return {country:"ZZ",countries:["ZZ","BR","CA","AU"],shelves};
  if (name==="get_library") return {items:songs};
  if (name==="get_lyrics") return {text:"", timed:Array.from({length:10},(_,i)=>({t:i*8,text:"Example line "+(i+1)})),source:"Test source"};
  if (name==="get_history") return {tracks:songs};
  if (name==="get_artist") return {title:artists[0],id:args.artist_id,shelves,description:"An independent artist.",listeners:1024,following:false};
  if (name==="get_album" || name==="get_podcast") return {title:library[0],type:"Album",year:"2025", description:"A recording made on the coast.", tracks:songs,people:songs[0].people,shelves};
  if (name==="get_radio") return {tracks:songs.slice(5,13)};
  if (name==="get_sound") return {presets:{flat:Array(10).fill(0),warm:[2,2,2,1,1,0,0,0,-1,-2]}};
  if (name==="search_music") return {query:args.query, results:songs};
  if (name==="search_library") return {query:args.query,tracks:songs.slice(0,4),playlists:playlists.slice(0,2)};
  if (name==="search") return {query:args.query,top:songs[0],songs,artists:shelves[2].items,albums:[],playlists,videos:[],podcasts:[],episodes:[],mine:songs.slice(0,2)};
  if (name==="peek") return {suggestions:[{text:"Arches"}],cards:playlists.slice(0,2),songs:songs.slice(0,6)};
  if (name==="get_listening_stats") return {plays:42,minutes:124,days:30,different_songs:26,tracks:songs,top_artists:artists.map((name,i)=>({name,minutes:25-i*2}))};
  if (name==="open_playlist") return {title:library[0],playlist_id:args.playlist_id,tracks:songs,artists:[],minutes:96,summary:{},fetched_at:Date.now()/1000};
  if (name==="get_song_details") return {...songs[0],credits:[],length_seconds:200};
  return {};
}
async function launch(extra={}) {
  const executablePath=process.env.MORESIC_TEST_BROWSER;
  return chromium.launch({headless:true, ...(executablePath ? {executablePath} : {}), args:["--enable-unsafe-swiftshader", "--disable-background-networking", "--mute-audio"],...extra});
}
async function fixture(browser, config={}) {
  const origin="http://localhost:"+(Number(config.loopbackPort)||27564);
  const context=await browser.newContext({viewport:{width:config.width||1440,height:config.height||900},reducedMotion:config.motion?"no-preference":"reduce", locale:"en-US", colorScheme:config.night?"dark":"light"});
  const errors=[], requests=[], feedback={hidden:[],more:[]};
  let itemNo=0;
  const collection={profile:config.guest?"guest":config.profile||"tester",later:[],moment:[],pin:[],session:[],...config.collection};
  const payloads=new Map();
  const settings={theme:config.night?"night":"day",scenery:config.scenery||"off",welcomed:!config.guest,confirm:true,autoplay:!!config.autoplay,crossfade:0,model:"gpt-6-luna",effort:"auto",hall:"none",eq:Array(10).fill(0),eq_name:"flat",hall_mix:40,memory:[],show_video:true};
  Object.assign(settings,{surface:config.surface||"marble",player_style:config.playerStyle||"match",quality:config.quality||"auto"},config.settings||{});
  const page=await context.newPage();
  page.setDefaultTimeout(6500);
  page.on("pageerror",e=>errors.push(e.stack || e.message));
  page.on("console",m=>{ if(m.type()==="error" && !m.text().includes("Failed to load resource")) errors.push(m.text()); });
  await page.addInitScript(({native,player,songs})=>{
    // Only fake player events. No audio, video, account or third-party requests.
    window.YT={Player:class {
      constructor(id,options){ this.events=options.events; this.state=-1; this.at=0; queueMicrotask(()=>this.events.onReady()); }
      emit(code){ this.state=code; queueMicrotask(()=>this.events.onStateChange({data:code})); }
      loadVideoById(d){ this.at=d.startSeconds; this.emit(1); }
      playVideo(){this.emit(1);} pauseVideo(){this.emit(2);} stopVideo(){this.state=-1;}
      seekTo(s){this.at=s;} getCurrentTime(){return this.at;} getDuration(){return 200;}
      getPlayerState(){return this.state;} setPlaybackRate(){} setVolume(){} mute(){} unMute(){} destroy(){}
    }};
    if (native) window.desktop=new Proxy({},{get:()=>()=>{}});
    if (player && !localStorage.getItem("moresic.player")) localStorage.setItem("moresic.player",JSON.stringify({queue:songs.slice(0,8),at:0,time:88,source:"Sunday mix"}));
  },{native:!!config.native,player:!!config.player,songs});
  await page.route("**/*", async route=>{
    const r=route.request(), url=new URL(r.url()), p=url.pathname;
    if(url.origin!==origin) return route.abort("blockedbyclient");
    if(config.loopbackPort){
      if(p.startsWith("/api/"))requests.push({name:p.split("/").at(-1),args:p==="/api/listening/import"?{}:r.postDataJSON()||{}});
      return route.continue();
    }
    if (p==="/" || p.startsWith("/static/")) {
      const dir=path.join(config.root||root,"static");
      const file=p==="/"?path.join(dir,"index.html"):path.resolve(dir,p.slice(8));
      if (!file.startsWith(dir+path.sep) || !fs.existsSync(file)) return route.fulfill({status:404});
      return route.fulfill({path:file});
    }
    if (p.startsWith("/api/")) {
      const name=p.split("/").at(-1), args=r.postDataJSON()||{};
      requests.push({name,args});
      if(config.fail?.includes(name)) return route.fulfill({status:400,json:{detail:"The connection is offline."}});
      if (config.override) {
        const out=await config.override(name,args,settings);
        if (out!==undefined) return route.fulfill({json:out});
      }
      if(p.startsWith("/api/collection/")) {
        const summary=collection.session.find(row=>row.id===name);
        return summary?route.fulfill({json:{...summary,tracks:payloads.get(name)}}):
          route.fulfill({status:400,json:{detail:"This queue is no longer saved."}});
      }
      if(p==="/api/collection") {
        if(r.method()==="GET")return route.fulfill({json:collection});
        const {kind,op,id,name:title,tracks=[],position=0,cursor=0}=args;
        if(args.profile!==collection.profile)return route.fulfill({status:400,json:{detail:"Account changed."}});
        const updated=Date.now(), rows=collection[kind], items=[];
        if(op==="remove") {collection[kind]=rows.filter(x=>x.id!==id);payloads.delete(id);}
        else if(op==="rename") {const row=rows.find(x=>x.id===id);row.name=title;items.push(row);}
        else {
          if(op==="add")for(const track of tracks) {
            if(!items.some(r=>r.id===track.videoId))items.push({updated,id:track.videoId,track});
          }
          if(op==="save" || op==="bookmark") {
            const key="item"+(++itemNo);
            items.push({updated,id:key,track:tracks[cursor],position,cursor,name:title,size:tracks.length,seconds:tracks.reduce((s,t)=>s+t.seconds,0)});
            if(op==="save")payloads.set(key,tracks);
          }
          if(op==="pin")items.push({updated,id});
          collection[kind]=[...items,...rows.filter(r=>!items.some(x=>x.id===r.id))];
        }
        return route.fulfill({json:{items}});
      }
      return route.fulfill({json:data(name,args,config,settings,feedback)});
    }
    return route.fulfill({status:404});
  });
  await page.goto(origin+"/"+(config.hash||""), {waitUntil:"load"});
  await page.locator("#doors").waitFor({state:"detached",timeout:18000});
  await page.evaluate(()=>document.fonts.ready);
  return {page, context, errors, requests, settings, feedback, collection};
}
module.exports={launch,fixture,songs,playlists,shelves,root};
