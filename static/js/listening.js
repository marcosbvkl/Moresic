"use strict";

document.addEventListener("recommendationchange",event=>{
  if(event.detail?.signal!=="profile") return;
  if(dialog.open && dialog.querySelector(".history-options")) finish(null);
  if(state.page.name==="stats") reload();
});

/* Listening is a local calendar, so parse day labels in local time rather than UTC. */
const listeningDashboard = (() => {
  const spans = [[7,"7 days"],[30,"30 days"],[365,"1 year"],[0,"All time"]];
  const localDay = iso => new Date(iso+"T12:00:00");
  const day = (iso,format={month:"short",day:"numeric"}) => localDay(iso).toLocaleDateString("en-US",format);
  const dated = iso => day(iso,{month:"short",day:"numeric",year:"numeric"});
  const stamp = seconds => new Date(seconds*1000);
  const timeOf = row => row.seconds ?? (row.minutes||0)*60;
  const hour = (h,short=false) => `${h%12||12}${short?"":" "}${h<12?"AM":"PM"}`;
  const weekdays = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
  const duration = seconds => {
    if (seconds<60) return seconds ? fmt(seconds)+" sec" : "0 min";
    const mins=Math.round(seconds/60), hrs=Math.floor(mins/60);
    return [hrs && fmt(hrs)+" hr",mins%60 && mins%60+" min"].filter(Boolean).join(" ");
  };
  const range = (from,to) => !from||!to ? "" : from===to ? dated(to) :
    (from.slice(0,4)===to.slice(0,4) ? day(from) : dated(from))+" – "+dated(to);

  /* Group long calendars into readable columns. Empty days remain in the sum,
     and the end dates in the tooltip reflect the actual partial weeks/months. */
  function activity(data) {
    const rows=data.series||[], monthly=data.period?.unit==="month";
    const groupByYear=monthly && rows.length>60, weekly=!monthly && rows.length>55;
    const groups=new Map();
    rows.forEach((r,i)=>{
      const key=groupByYear?r.date.slice(0,4):weekly?Math.floor(i/7):r.date;
      if (!groups.has(key)) groups.set(key,{start:r.date,seconds:0,plays:0});
      const group=groups.get(key);
      group.end=r.date; group.seconds+=timeOf(r); group.plays+=r.plays;
    });
    const points=[...groups.values()].map(p=>{
      if (groupByYear) p.label=p.note=p.start.slice(0,4);
      else if (monthly) {
        p.label=day(p.start,{month:"short",year:"2-digit"});
        p.note=day(p.start,{month:"long",year:"numeric"});
      } else {
        p.label=day(p.start);
        p.note=weekly?range(p.start,p.end):day(p.start,{weekday:"short",month:"short",day:"numeric",year:"numeric"});
      }
      return p;
    });
    return {points,unit:groupByYear?"year":monthly?"month":weekly?"week":"day"};
  }

  function scale(max,plays) {
    const step=plays?1:max>7200?3600:max>120?60:1;
    const n=Math.max(1,max/step), power=10**Math.floor(Math.log10(n));
    const peak=[1,1.5,2,2.5,3,4,5,6,8,10].find(x=>x*power>=n)||10;
    return Math.ceil(peak*power)*step;
  }

  /* One native slider is the keyboard and touch surface for the entire chart.
     Its value text and the visible tooltip always refer to the same bucket. */
  function plot(box,points,metric,name,compact=false) {
    const plays=metric==="plays", values=points.map(p=>p[metric]);
    const max=Math.max(...values), ceiling=scale(max,plays);
    const peak=points.reduce((best,p,i)=>values[i]>values[best] ||
      (values[i]===values[best] && (p.plays>points[best].plays || (p.plays===points[best].plays&&!compact)))?i:best,0);
    const label=v=>plays?fmt(v):!v?"0 min":v%3600===0?fmt(v/3600)+" hr":v%60===0?fmt(v/60)+" min":fmt(v)+" sec";
    const n=points.length, ticks=Math.min(n,7);
    const positions=compact&&n===24?[0,6,12,18,23]:Array.from({length:ticks},(_,i)=>Math.round((n-1)*i/Math.max(ticks-1,1)));
    const guide=[1,0.5,0].filter(x=>Number.isInteger(ceiling*x));
    box.innerHTML=`<div class="listen-grid">
      ${!compact?`<div class="listen-y" aria-hidden="true">${guide.map(x=>`<span style="--y:${100*x}%">${label(ceiling*x)}</span>`).join("")}</div>`:""}
      <div class="listen-plot">
        <div class="listen-bars" aria-hidden="true" style="--n:${n}">
          ${points.map((p,i)=>`<span class="listen-slot${i===peak&&max>0?" peak":""}" style="--h:${100*values[i]/ceiling}%;--i:${i}"><i></i></span>`).join("")}
        </div>
        <input type="range" min="1" max="${n}" value="${peak+1}" step="1" aria-label="${esc(name)}">
        <div class="listen-tip" role="tooltip" hidden><strong></strong><span></span></div>
      </div>
      <div class="listen-x" aria-hidden="true">${positions.map(i=>`<span style="left:${(i+.5)/n*100}%">${esc(points[i].label)}</span>`).join("")}</div>
    </div>`;
    const input=box.querySelector("input"), tip=box.querySelector(".listen-tip"), bars=box.querySelectorAll(".listen-slot");
    let active=peak;
    const select=(i,show=true)=>{
      i=Math.min(n-1,Math.max(0,i));
      const p=points[i], detail=plays?plural(p.plays,"play"):duration(p.seconds)+" · "+plural(p.plays,"play");
      bars[active].classList.remove("inspecting");
      active=i;
      input.value=String(i+1);
      input.setAttribute("aria-valuetext",p.note+", "+detail);
      tip.hidden=!show;
      if (!show) return;
      bars[i].classList.add("inspecting");
      tip.firstElementChild.textContent=p.note;
      tip.lastElementChild.textContent=detail;
      tip.style.setProperty("--x",(i+.5)/n*100+"%");
    };
    const hover=e=>{
      const rect=input.getBoundingClientRect();
      if (rect.width) select(Math.floor(n*(e.clientX-rect.left)/rect.width));
    };
    select(peak,false);
    input.onpointermove=hover;
    input.onpointerdown=hover;
    input.onpointerleave=e=>{ if(e.pointerType==="mouse"&&!input.matches(":focus-visible")) select(active,false); };
    input.onfocus=input.oninput=()=>select(Number(input.value)-1);
    input.onblur=()=>select(active,false);
    input.onkeydown=e=>{
      if(e.key==="Escape"){e.preventDefault();select(active,false);}
    };
  }

  function choice(label,options,active) {
    return `<div class="listen-switch" role="group" aria-label="${label}">${options.map(([id,title])=>
      `<button type="button" data-choice="${id}" aria-pressed="${id===active}">${title}</button>`).join("")}</div>`;
  }

  function bind(group,render) {
    group.onclick=e=>{
      const button=e.target.closest("button[data-choice]");
      if (!button || button.getAttribute("aria-pressed")==="true") return;
      group.querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",String(button===b)));
      render(button.dataset.choice);
    };
    render(group.querySelector('[aria-pressed="true"]').dataset.choice);
  }

  function comparison(data,metric,days) {
    if (!days || !data.previous || !data.delta) return "";
    const diff=data.delta[metric], span=days===365?"year":days+" days";
    if (!data.previous.plays) return `No plays in the previous ${span}`;
    if (!diff) return `Same as the previous ${span}`;
    const amount=metric==="plays" ? plural(Math.abs(diff),"play") : duration(Math.abs(diff));
    return `<strong>${diff>0?"+":"−"}${amount}</strong> vs. previous ${span}`;
  }

  function summary(data,days) {
    const {points,unit}=activity(data);
    const mixed=!!data.coverage?.external;
    bind($("listen-overview").querySelector(".listen-switch"),metric=>{
      const plays=metric==="plays";
      $("listen-total").textContent=plays?plural(data.plays,"play"):duration(timeOf(data));
      $("listen-kind").textContent=(plays?"Total plays":mixed?"Moresic time":"Listening time")+(unit==="day"?"":" · By "+unit);
      $("listen-delta").innerHTML=comparison(data,metric,days);
      if (points.length) plot($("listen-activity"),points,metric,(plays?"Plays":"Listening time")+" by "+unit);
      const side=plays && mixed && !data.coverage.measured ? [data.coverage.dated,"Dated plays"] :
        [plays?duration(timeOf(data)):fmt(data.plays),plays?(mixed?"Moresic time":"Time listened"):"Plays"];
      const facts=[side,[data.different_songs,"Songs"],[data.different_artists,"Artists"],[data.active_days,"Active days"]];
      $("listen-facts").innerHTML=facts.filter(([n])=>n!=null).map(([n,label])=>
        `<div><dt>${label}</dt><dd>${typeof n==="number"?fmt(n):n}</dd></div>`).join("");
    });
  }

  function habits(data) {
    const section=$("listen-habits");
    if(!section) return;
    bind(section.querySelector(".listen-switch"),key=>{
      const daily=key==="days";
      const points=(daily?data.weekdays:data.hours).map(row=>({
        ...row, label:daily?weekdays[row.weekday].slice(0,3):hour(row.hour,true),
        note:daily?weekdays[row.weekday]:hour(row.hour)+" – "+hour((row.hour+1)%24)
      }));
      const metric=data.rank_by||"seconds";
      const peak=points.reduce((a,b)=>b[metric]>a[metric] || (b[metric]===a[metric] && b[metric==="plays"?"seconds":"plays"]>a[metric==="plays"?"seconds":"plays"])?b:a);
      $("listen-peak").textContent=peak.note;
      $("listen-peak-title").textContent=daily?"Top weekday":"Peak hour";
      plot($("listen-clock"),points,metric,daily?"Listening by weekday":"Listening by hour",true);
    });
  }

  function artistRanking(artists,plays=false) {
    if(!artists.length) return "";
    const count=plays?row=>row.plays:timeOf, cap=Math.max(1,...artists.map(count));
    return `<section class="listen-artists" aria-labelledby="listen-rank">
      <div class="listen-title"><h2 id="listen-rank">Top artists</h2>
      ${artists.length>5?'<button type="button" id="listen-expand" aria-controls="listen-artists" aria-expanded="false">Show all</button>':""}</div>
      <ol id="listen-artists">${artists.map((artist,i)=>`<li>
        <span aria-hidden="true">${String(i+1).padStart(2,"0")}</span>
        <div><a href="${link("search",artist.name,"/artists")}" title="${esc(artist.name)}">${esc(artist.name)}</a>
          <div class="listen-progress" aria-hidden="true"><i style="width:${100*count(artist)/cap}%"></i></div></div>
        <small>${plays?plural(artist.plays,"play"):duration(timeOf(artist))}</small>
      </li>`).join("")}</ol></section>`;
  }

  function patterns(data) {
    if(!data.hours?.length||!data.weekdays?.length || data.coverage?.dated===0) return "";
    const streak=data.streak;
    const precise=data.coverage?.exact!==0;
    return `<section id="listen-habits" aria-labelledby="listen-pattern">
        <div class="listen-title"><h2 id="listen-pattern">Your rhythm</h2>
        ${choice("Listening pattern",precise?[["hours","Hours"],["days","Days"]]:[["days","Days"]],precise?"hours":"days")}</div>
        <div class="listen-clock" id="listen-clock"></div>
        <dl class="listen-detail">
          <div><dt id="listen-peak-title">Peak hour</dt><dd id="listen-peak"></dd></div>
          ${data.best_day?`<div><dt>Top day</dt><dd>${day(data.best_day.date)} · ${data.rank_by==="plays"?plural(data.best_day.plays,"play"):duration(timeOf(data.best_day))}</dd></div>`:""}
          ${streak?`<div title="Consecutive days in this period ending today or yesterday"><dt>Current streak</dt><dd>${plural(streak.current,"day")}</dd></div>
            <div title="Most consecutive days in this period"><dt>Longest streak</dt><dd>${plural(streak.longest,"day")}</dd></div>`:""}
        </dl>
      </section>`;
  }

  /* Keep the library's play, selection, drag, keyboard and song-menu behavior.
     Only the recent view needs a different secondary column. */
  class ListeningList extends TrackList {
    draw(force) {
      const old=this.range;
      super.draw(force);
      if (this.kind!=="recent" || (!force&&old===this.range)) return;
      this.host.querySelectorAll(".track").forEach(row=>{
        const t=this.tracks[row.dataset.i];
        if (!t.last_at && !t.last_date) return;
        const at=t.last_at?stamp(t.last_at):localDay(t.last_date), column=row.querySelector(".al"), compact=row.querySelector(".d");
        column.textContent=t.last_at?at.toLocaleString("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}):dated(t.last_date);
        compact.textContent=at.toLocaleDateString("en-US",{month:"short",day:"numeric"});
        column.title=compact.title="Last played "+(t.last_at?at.toLocaleString():dated(t.last_date));
      });
    }
  }

  function tracks(data) {
    const section=$("listen-songs");
    if(!section) return;
    const panel=$("listen-rows");
    bind(section.querySelector(".listen-switch"),kind=>{
      const recent=kind==="recent", source=recent?"Recently played":"Your top songs";
      const selected=recent?data.recent:data.tracks;
      if(state.list) {
        const before=state.list;
        const ratings=new Map(before.tracks.map(t=>[t.videoId,t.like]));
        for(const t of selected) if(ratings.has(t.videoId)) t.like=ratings.get(t.videoId);
        const i=lists.indexOf(before);
        if(i>=0) lists.splice(i,1);
        drawPicked(null);
      }
      panel.dataset.kind=kind;
      state.list=new ListeningList(panel,selected,{kind,source});
      $("listen-play").disabled=!selected.some(canPlay);
      $("listen-play").onclick=()=>play(selected,0,source);
      $("top-list").onclick=()=>newPlaylist(selected.map(t=>t.videoId),recent?"Recently played":"My top songs");
    });
  }

  function empty(days,data) {
    const music=data.source==="youtube";
    const canImport=signedIn() && data.sync && data.source!=="local";
    const hint=canImport?"Import songs from your recent YouTube Music history in one batch.":music?"Sign in to YouTube Music to add your listening history." :
      "Play a song in Moresic to see your favorite artists, listening time and daily patterns on this device.";
    return `<section class="listen-empty">
      <div class="listen-disc" aria-hidden="true">${icon("lyre")}</div>
      <div><h2>${days?"No plays in this period":music||canImport?"Your music history":"Your first play starts here"}</h2>
      <p>${hint}</p>
      <div>${canImport?`<button class="btn ink" type="button" id="listen-add-history">${icon("upload")} Import history</button>`:music?'<a class="btn ink" href="#/settings">Sign in</a>':`<a class="btn ink" href="#/search">${icon("search")} Find music</a>`}
        <a class="btn" href="${days?listeningSources.url(0,data.source):"#/mix"}">${days?"See all time":"Try your daily mix"} ${icon("fwd")}</a></div></div>
    </section>`;
  }

  return (data,days)=>{
    const dates=range(data.period?.from,data.period?.to);
    const byPlays=data.rank_by==="plays";
    const artists=artistRanking(data.top_artists||[],byPlays), pulses=patterns(data);
    const measures=byPlays && !data.coverage?.measured ? [["plays","Plays"]] : [["seconds","Time"],["plays","Plays"]];
    stage.innerHTML=`<div class="page listening-page">
      <header class="listen-header">
        <div><h1>Your listening</h1>${dates?`<p>${dates}</p>`:""}</div>
        <nav class="listen-ranges" aria-label="Listening period">${spans.map(([n,text])=>
          `<a href="${listeningSources.url(n,data.source)}" ${n===days?'aria-current="page"':""}>${text}</a>`).join("")}</nav>
      </header>
      ${listeningSources.markup(data,days)}
      ${!data.plays?empty(days,data):`
        <section id="listen-overview" class="listen-overview" aria-label="Listening activity">
          <div class="listen-toolbar"><h2 id="listen-kind">Listening time</h2>
          ${choice("Activity measure",measures,byPlays?"plays":"seconds")}</div>
          <div class="listen-amount" aria-live="polite"><strong id="listen-total"></strong><p id="listen-delta"></p></div>
          <div class="listen-activity" id="listen-activity"></div>
          <dl id="listen-facts" class="listen-facts"></dl>
        </section>
        <div class="listen-panels">${artists}${pulses}</div>
        ${data.tracks?.length?`<section id="listen-songs" class="listen-songs">
          <div class="listen-title"><h2 class="sr">Songs</h2>
            ${choice("Song ranking",data.recent?.length?[["top","Top songs"],["recent","Recently played"]]:[["top","Top songs"]],"top")}
            <div class="listen-actions">
              <button type="button" class="btn flood" id="listen-play" aria-label="Play songs">${icon("play")}<span>Play</span></button>
              <button type="button" class="btn quiet" id="top-list" aria-label="Make a playlist" title="Make a playlist">${icon("new")}<span>Make a playlist</span></button>
            </div>
          </div>
          <div id="listen-rows"></div>
        </section>`:""}
        ${listeningSources.foot(data)}`}
    </div>`;
    listeningSources.bind(data,days);
    if($("listen-add-history")) $("listen-add-history").onclick=()=>$("listen-manage")?.click();
    if(!data.plays) return;
    summary(data,days);
    habits(data);
    tracks(data);
    const toggle=$("listen-expand");
    if(toggle) toggle.onclick=()=>{
      const expanded=toggle.getAttribute("aria-expanded")!=="true";
      toggle.setAttribute("aria-expanded",String(expanded));
      toggle.textContent=expanded?"Show less":"Show all";
      $("listen-artists").classList.toggle("expanded",expanded);
      state.list?.draw(true);
    };
  };
})();
