"use strict";

/* The account importer scans on the local server and returns totals only.
   The optional file also stays on this device. */
const listeningSources = (() => {
  const filters=[["all","Combined"],["youtube","YouTube Music"],["local","Moresic"]];
  const url=(days,source)=>link("stats",String(days),source && source!=="all"?"/"+source:"");
  const stamp=at=>new Date(at*1000).toLocaleString("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});

  function markup(data,days) {
    const c=data.coverage, info=data.sync, source=data.source||"all";
    if(!info || !c) return "";
    const local=source==="local", signed=signedIn();
    const pending=info.state==="pending" && !local, failed=["unavailable","stale"].includes(info.state);
    const detail=[];
    if(source!=="youtube") detail.push(fmt(c.local)+" in Moresic");
    if(!local && (signed||c.external)) detail.push(fmt(c.external)+" from YouTube Music"+(c.account?" ("+fmt(c.account)+" estimated)":""));
    if(c.overlap) detail.push(plural(c.overlap,"overlap")+" counted once");
    let notice="";
    if(!signed) notice=' <a href="#/settings">Sign in for YouTube Music history</a>';
    else if(!local && failed) notice=info.state==="stale"?" Showing saved history. Refresh to retry.":" Couldn’t reach YouTube Music. Refresh to retry.";
    else if(!local && pending) notice=" Checking YouTube Music…";
    else if(!local && info.unverified && !info.account && !info.archive) notice=" Import history to add earlier songs from your account.";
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
          <button type="button" id="listen-manage" class="btn quiet">${icon("upload")}<span>${info.archive||info.account?"Manage":"Import"} history</span></button>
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
    if(c.account) notes.push("Estimated plays come from shared account history and can include songs played on regular YouTube.");
    if(c.external) notes.push("YouTube Music reports plays without minutes listened.");
    if(c.measured) notes.push("Listening time covers Moresic plays on this device.");
    if(c.day_only) notes.push(plural(c.day_only,"play")+" with a day only "+(c.day_only===1?"is":"are")+" left out of the hourly chart.");
    if(info.observed) notes.push("YouTube Music last checked "+stamp(info.observed)+".");
    return `<p class="listen-foot">${esc(notes.join(" "))}</p>`;
  }

  function batchSummary({plays,songs,duplicates,skipped,undated}) {
    const stat=(value,label)=>`<div><dt>${label}</dt><dd>${fmt(value)}</dd></div>`;
    const note=plays ? (undated ? plural(undated,"play")+" without an exact date will count in All time only." : "") :
      duplicates ? "You’re up to date. No new plays to import." :
      skipped ? "No eligible songs were found in the available history." :
      "YouTube Music returned no history. Check your account and whether watch history is paused.";
    return `<div class="history-summary">
      <strong>${plural(plays,"new play")}</strong>
      <dl>${stat(songs,"Different songs")}${stat(duplicates,"Already saved")}${stat(skipped,"Skipped")}</dl>
    </div>${note?`<p>${esc(note)}</p>`:""}`;
  }

  function removal(source,count) {
    if(!count) return "";
    return `<div class="history-saved"><span>${plural(count,"play")} saved</span>
      <button type="button" data-remove="${source}" id="${source==="account"?"history-remove-account":"history-remove"}">Remove from device</button></div>`;
  }

  async function importFile(archive,path) {
    if(!archive?.size || !/\.json$/i.test(archive.name)) throw new Error("Choose the extracted watch-history.json file.");
    if(archive.size>128*1024*1024) throw new Error("Choose a JSON file of at most 128 MiB.");
    const response=await fetch(path,{method:"POST",body:archive,headers:{"Content-Type":"application/json"}});
    const out=await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(out.detail||"The history could not be imported.");
    return out;
  }

  async function manage(data) {
    const info=data.sync||{}, profile=state.status?.profile, account=state.status?.music.account;
    const same=()=>profile && profile===state.status?.profile && signedIn();
    const path=name=>"/api/listening/"+name+"?profile="+encodeURIComponent(profile);
    const discard=token=>{if(token) api(path("cancel"),{preview:token}).catch(()=>{});};
    let mode="account", preview="", form, saving=false;
    const current=()=>dialog.open && form?.isConnected && same();
    function update() {
      const yes=form.querySelector('[value="yes"]');
      yes.disabled=saving || (mode==="account" && !preview);
      yes.textContent=saving?"Importing…":mode==="account"?"Import all plays":"Import plays";
    }
    async function load() {
      const status=form.querySelector("#history-result");
      const refresh=form.querySelector("#history-reload");
      discard(preview); preview=""; update();
      form.querySelector(".err").textContent="";
      refresh.disabled=true; refresh.setAttribute("aria-busy","true");
      status.textContent="Finding songs in your YouTube Music history…";
      try {
        const response=await api(path("preview"),{});
        if(!current()) {discard(response.preview); return;}
        if(!Number.isInteger(response.plays)) throw new Error("Couldn’t load history.");
        preview=response.preview;
        status.innerHTML=batchSummary(response);
        update();
      } catch(e) {
        if(current()) status.textContent=e.message+" Use Reload to try again.";
      } finally {
        refresh.disabled=false; refresh.removeAttribute("aria-busy");
      }
    }
    const result=await ask({
      title:info.account||info.archive?"Manage listening history":"Import listening history",
      body:`<div class="history-options">
        <div class="listen-switch" role="group" aria-label="Import from">
          <button type="button" data-source="account" aria-pressed="true" aria-controls="history-account">YouTube Music</button>
          <button type="button" data-source="takeout" aria-pressed="false" aria-controls="history-file">JSON file</button>
        </div>
        <div id="history-account">
          <div class="history-who"><strong>${esc(account?.accountName || account?.channelHandle || "Connected account")}</strong>
          <button type="button" id="history-reload">${icon("refresh")} Reload</button></div>
          <div id="history-result" role="status"></div>
          <p>Moresic checks your recent history for songs and skips videos and podcasts. Counts are estimates because songs played on regular YouTube can also appear here.</p>
          ${removal("account",info.account)}
        </div>
        <div id="history-file" hidden>
          <ol><li>In <a href="https://takeout.google.com/" target="_blank" rel="noopener noreferrer">Google Takeout</a>, export <b>YouTube and YouTube Music</b> history as JSON.</li>
          <li>Extract <b>watch-history.json</b> for this account.</li></ol>
          <label class="history-file">Watch history · up to 128 MiB<input type="file" name="archive" accept=".json,application/json" disabled></label>
          <p>Each play needs a YouTube Music label and a <b>music.youtube.com</b> watch link. Regular YouTube is excluded.</p>
          ${removal("takeout",info.archive)}
        </div>
        <p class="history-note">Saved on this device. Only plays in Moresic add listening time.</p>
      </div>`,
      yes:"Import plays",
      ready:host=>{
        form=host;
        const file=form.elements.archive;
        for(const button of form.querySelectorAll("[data-source]")) button.onclick=()=>{
          mode=button.dataset.source;
          for(const option of form.querySelectorAll("[data-source]")) option.setAttribute("aria-pressed",String(option===button));
          form.querySelector("#history-account").hidden=mode!=="account";
          form.querySelector("#history-file").hidden=file.disabled=mode!=="takeout";
          file.required=!file.disabled;
          form.querySelector(".err").textContent="";
          update();
        };
        for(const button of form.querySelectorAll("[data-remove]")) button.onclick=()=>finish({clear:button.dataset.remove});
        form.querySelector("#history-reload").onclick=load;
        load();
      },
      submit:async({archive})=>{
        if(!same()) throw new Error("The account changed. Open Listening stats again.");
        if(mode==="account" && !preview) throw new Error("Reload to check for new plays.");
        saving=true; update();
        const controls=[...form.querySelectorAll("button:enabled,input:enabled")];
        controls.forEach(el=>el.disabled=true);
        try {
          if(mode==="takeout") return await importFile(archive,path("import"));
          const added=await api(path("account"),{preview});
          preview="";
          return added;
        } finally {
          saving=false;
          controls.forEach(el=>el.disabled=false);
          update();
        }
      }
    });
    discard(preview);
    if(form?.isConnected) form.remove();
    if(!result || !same()) return;
    if(result.clear) {
      const source=result.clear==="account"?"your connected account":"JSON files";
      if(!await sure("Remove imported history?",`Remove plays imported from ${source} for this profile? Your YouTube Music account, Moresic plays and other imports stay intact.`,"Remove") || !same()) return;
      try {
        const response=await api(path("clear")+"&source="+result.clear,{});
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
    } else if(result.added && state.page.name==="library" && state.page.id==="history") go("stats","0","/youtube");
  }

  async function fromLibrary() {
    const profile=state.status?.profile, current=pageNo;
    const data=await attempt(()=>act("get_listening_stats",{source:"youtube",days:0,profile,cached_only:true}));
    if(data && profile===state.status?.profile && current===pageNo && !dialog.open) manage(data);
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
  return {url,markup,foot,bind,fromLibrary};
})();
