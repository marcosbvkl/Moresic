"use strict";

/* History sources share the date range and link to the same dashboard.
   The selected file is posted only to the local Moresic server. */
const listeningSources = (() => {
  const filters=[["all","Combined"],["youtube","YouTube Music"],["local","Moresic"]];
  const url=(days,source)=>link("stats",String(days),source && source!=="all"?"/"+source:"");
  const stamp=at=>new Date(at*1000).toLocaleString("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  const rows=(count,label)=>`<div><dt>${label}</dt><dd>${fmt(count)}</dd></div>`;

  function markup(data,days) {
    const c=data.coverage, info=data.sync, source=data.source||"all";
    if(!info || !c) return "";
    const local=source==="local", signed=signedIn();
    const pending=info.state==="pending" && !local, failed=["unavailable","stale"].includes(info.state);
    const detail=[];
    if(source!=="youtube") detail.push(fmt(c.local)+" in Moresic");
    if(!local && (signed||c.external)) detail.push(fmt(c.external)+" from YouTube Music");
    if(c.overlap) detail.push(plural(c.overlap,"overlap")+" counted once");
    let notice="";
    if(!signed) notice=' <a href="#/settings">Sign in for YouTube Music history</a>';
    else if(!local && failed) notice=info.state==="stale"?" Showing saved history. Refresh to retry.":" Couldn’t reach YouTube Music. Refresh to retry.";
    else if(!local && pending) notice=" Checking YouTube Music…";
    else if(!local && info.unverified) notice=info.archive?" Unverified activity excluded.":" Import your Takeout history to include verified plays.";
    if(info.archive_error) notice+=" Couldn’t read your imported history.";
    if(c.undated_total) {
      const extra=plural(c.undated_total,"play")+" without a date";
      notice+=days?` <a href="${url(0,source)}">${extra} in All time</a>`:` ${extra} included in rankings only.`;
    }
    return `<section class="listen-origin" aria-label="History sources">
      <div class="listen-controls">
        <nav class="listen-sources" aria-label="Listening source">${filters.map(([id,title])=>
          `<a href="${url(days,id)}" ${id===source?'aria-current="page"':""}>${title}</a>`).join("")}</nav>
        ${signed?`<div class="listen-tools">
          <button type="button" id="listen-manage" class="btn quiet">${icon("upload")}<span>${info.archive?"Manage":"Import"} history</span></button>
          ${!local?`<button type="button" id="listen-sync" class="icon-btn" aria-label="Refresh YouTube Music history" title="Refresh YouTube Music history${info.observed?" · Last checked "+esc(stamp(info.observed)):""}" ${pending?'disabled aria-busy="true"':""}>${icon("refresh")}</button>`:""}
        </div>`:""}
      </div>
      <p role="status" id="listen-status">${detail.join(" · ")}.${notice}</p>
    </section>`;
  }

  function foot(data) {
    const c=data.coverage, info=data.sync;
    if(!c || !info) return "";
    if(data.source==="local") return '<p class="listen-foot">Plays and listening time recorded in Moresic on this device.</p>';
    const notes=[];
    if(c.external) notes.push("YouTube Music reports plays without minutes listened.");
    if(c.measured) notes.push("Listening time covers Moresic plays on this device.");
    if(c.day_only) notes.push(plural(c.day_only,"play")+" with a day only "+(c.day_only===1?"is":"are")+" left out of the hourly chart.");
    if(info.observed) notes.push("YouTube Music last checked "+stamp(info.observed)+".");
    return `<p class="listen-foot">${esc(notes.join(" "))}</p>`;
  }

  async function manage(data) {
    const info=data.sync, profile=state.status?.profile;
    const same=()=>profile && profile===state.status?.profile;
    const result=await ask({
      title:"YouTube Music history",
      body:`<div class="history-options">
        <p>Each play needs a YouTube Music label and a <b>music.youtube.com</b> watch link. Regular YouTube is excluded, even for the same song.</p>
        <dl>${rows(info.remote,"Verified recent")}${rows(info.archive,"Imported")}${rows(info.unverified,"Unverified · skipped")}</dl>
        <ol><li>In <a href="https://takeout.google.com/" target="_blank" rel="noopener noreferrer">Google Takeout</a>, export <b>YouTube and YouTube Music</b> history as JSON.</li>
        <li>Extract <b>watch-history.json</b> for this account.</li></ol>
        <label class="history-file">Watch history<input type="file" name="archive" accept=".json,application/json" required></label>
        <p>Moresic saves song details and dates on this device. Repeat imports skip duplicates.</p>
        ${info.archive?`<button type="button" class="text-link" id="history-remove">Remove imported history from this device</button>`:""}
      </div>`,
      yes:"Import plays",
      ready:form=>{
        const remove=form.querySelector("#history-remove");
        if(remove) remove.onclick=()=>finish({clear:true});
      },
      submit:async({archive})=>{
        if(!archive?.size || !/\.json$/i.test(archive.name)) throw new Error("Choose the extracted watch-history.json file.");
        if(archive.size>128*1024*1024) throw new Error("Choose a JSON file of at most 128 MiB.");
        if(!same()) throw new Error("The account changed. Open Listening stats again.");
        const response=await fetch("/api/listening/import?profile="+encodeURIComponent(profile),
          {method:"POST",body:archive,headers:{"Content-Type":"application/json"}});
        const out=await response.json().catch(()=>({}));
        if(!response.ok) throw new Error(out.detail||"The history could not be imported.");
        return out;
      }
    });
    if(!result || !same()) return;
    if(result.clear) {
      if(!await sure("Remove imported history?","This removes only imported Google Takeout entries for the current profile. Your Moresic plays and YouTube Music account stay intact.","Remove") || !same()) return;
      try {
        const response=await api("/api/listening/clear?profile="+encodeURIComponent(profile),{});
        if(!same()) return;
        toast("Removed "+plural(response.removed,"imported play")+".");
      } catch(e) {problem(e);return;}
    } else {
      const extra=[result.duplicates && fmt(result.duplicates)+" already here",result.skipped && fmt(result.skipped)+" skipped"].filter(Boolean);
      toast("Added "+plural(result.added,"play")+(extra.length?" · "+extra.join(" · "):"")+".");
    }
    if(state.page.name==="stats") {
      if(!result.clear && result.added && (data.days || data.source==="local")) go("stats","0",data.source==="youtube"?"/youtube":"");
      else reload();
    }
  }

  function bind(data,days) {
    const sync=$("listen-sync"), manageButton=$("listen-manage");
    if(manageButton) manageButton.onclick=()=>manage(data);
    if(!sync) return;
    sync.onclick=async()=>{
      sync.disabled=true;
      sync.setAttribute("aria-busy","true");
      const profile=state.status?.profile, current=pageNo;
      try {
        const fresh=await act("get_listening_stats",{days,source:data.source,profile,refresh:true});
        if(current!==pageNo || profile!==state.status?.profile) return;
        const restore=sync.matches(":focus-visible");
        lists.length=0; drawPicked(null);state.list=null;
        listeningDashboard(fresh,days);
        if(restore) $("listen-sync")?.focus({preventScroll:true});
        if(fresh.sync?.state==="ready") toast("YouTube Music history refreshed.");
      } catch(e) {if(current===pageNo) problem(e);}
      finally {sync.disabled=false;sync.removeAttribute("aria-busy");}
    };
  }
  return {url,markup,foot,bind};
})();
