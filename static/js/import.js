"use strict";
/* Playlist imports are kept in source order from the first parse to the final confirmation.
   One recording request can be shared between rows, but each decision stays independent. */
const playlistImport = (() => {
  const text = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  const validId = id => typeof id === "string" && /^[\w-]{11}$/.test(id);
  const videoHosts = /^(?:(?:www|music|m)\.)?(?:youtube\.com|youtu\.be)$/i;
  const external = /(?:[a-z][a-z0-9+.-]*:\/\/|(?:spotify|mailto|file|data|javascript):|\.[\p{L}]{2,}(?:\/|\?)|\.(?:com|org|net|info|io|invalid|test|xyz|br|be|co|uk)$|^www\.|^(?:[a-z]:[\\/]|\/|\\)|\.(?:aac|mp3|m4a|wav|ogg|flac|opus|mp4|webm)$)/iu;

  function video(value, explicit = false) {
    const s = text(value);
    // Bare eleven-letter titles are common. Accept a plain word as an ID only in a video column or link.
    if (validId(s) && (explicit || /[-_\d]|[a-z][A-Z]/.test(s))) return s;
    if (!/^(?:https?:\/\/)?(?:(?:www|music|m)\.)?(?:youtube\.com|youtu\.be)\//i.test(s)) return "";
    try {
      const url = new URL(/^https?:/i.test(s) ? s : "https://" + s);
      if (!videoHosts.test(url.hostname) || url.username || url.password || url.port) return "";
      const parts = url.pathname.split("/").filter(Boolean);
      const id = url.hostname.endsWith("youtu.be") && parts.length === 1 ? parts[0] :
        parts.length === 1 && parts[0] === "watch" ? url.searchParams.get("v") :
        parts.length === 2 && ["shorts","embed","live"].includes(parts[0]) ? parts[1] : "";
      return validId(id) ? id : "";
    } catch { return ""; }
  }

  function duration(value, ms) {
    const s = text(value);
    if (/^\d{1,2}:[0-5]\d$/.test(s)) return s;
    const seconds = Math.round(Number(ms) / 1000);
    return seconds > 0 && seconds < 6000 ? Math.floor(seconds/60) + ":" + String(seconds%60).padStart(2,"0") : "";
  }
  function track({id, url, artist, title, album, time} = {}) {
    const source = video(id, true) || video(url, true) || (external.test(text(title)) ? video(title) : "");
    title = text(title); artist = text(artist); album = text(album);
    if (external.test(title)) title = "";
    if (external.test(artist)) artist = "";
    if (!source && !title) return null;
    const label = title ? (artist ? artist + " - " : "") + title : source;
    const lead = artist.split(/\s*;\s*/)[0];
    let query = lead ? lead + " - " + title : title;
    // Preserve album intent and avoid splitting artists whose name contains a separator.
    if (lead && (album || /\s[-–—]\s/.test(lead) || /^(?:live|remix|cover|instrumental)$/i.test(title))) {
      const quote = s => '"' + s.replace(/["“”]/g, "") + '"';
      query = "artist:" + quote(lead) + " title:" + quote(title);
      const withAlbum = query + " album:" + quote(album);
      if (album && !external.test(album) && withAlbum.length + (time ? time.length+3 : 0) <= 200) query = withAlbum;
    }
    if (time) query += " (" + time + ")";
    return {label, query: source ? "" : query, source, time:time || ""};
  }
  function fromLine(value, annotation = "", explicit = false) {
    const line = text(value).replace(/^(?:\d{1,4}[.)]\s+|[-•]\s+)/, "");
    if (!line) return null;
    const id = video(line, explicit);
    if (id) return track({id, title:annotation});
    if (external.test(line)) return null;
    return track({title:line});
  }
  function list(title, description = "") {
    return {title:text(title) || "Imported", description:text(description), rows:[], ignored:0};
  }
  function append(playlist, row) {
    if (row) playlist.rows.push(row);
    else playlist.ignored++;
  }
  function fromBackup(raw, name) {
    const data = Array.isArray(raw) && !raw.some(x => Array.isArray(x?.tracks)) ? [{title:name,tracks:raw}]
      : Array.isArray(raw) ? raw : raw?.playlists ?? [raw];
    if (!Array.isArray(data)) throw new Error("This backup has no playlist data.");
    return data.map(item => {
      const p = list(item?.title || name, item?.description);
      for (const t of Array.isArray(item?.tracks) ? item.tracks : []) {
        if (typeof t === "string") { append(p,fromLine(t)); continue; }
        const artists = t?.artists || t?.artist || t?.people;
        const artist = Array.isArray(artists)
          ? artists.map(a => text(a?.name || a)).filter(Boolean).join("; ")
          : text(artists?.name || artists);
        append(p,track({id:t?.videoId || t?.video_id, url:t?.url || t?.link, artist,
          title:t?.title || t?.name, album:t?.album?.name || t?.album, time:duration(t?.duration, t?.duration_ms)}));
      }
      return p;
    });
  }

  /* RFC-style escaped quotes and quoted newlines. Delimiter detection uses the header
     before scanning the entire source, so commas inside a song title stay intact. */
  function records(source, delimiter, headerOnly = false) {
    const rows = [];
    let row = [], field = "", quoted = false;
    for (let i=0; i<source.length; i++) {
      const c = source[i];
      if (quoted) {
        if (c === '"' && source[i+1] === '"') { field += '"'; i++; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"' && !field.trim()) {
        quoted = true; field = "";
      } else if (c === delimiter) {
        row.push(text(field)); field = "";
      } else if (c === "\n") {
        row.push(text(field));
        if (row.some(Boolean)) rows.push(row);
        if (headerOnly && rows.length) return rows[0];
        field = ""; row = [];
      } else field += c;
    }
    if (quoted && !headerOnly) throw new Error("A quoted CSV field is unfinished. Check the source before importing.");
    row.push(text(field));
    if (headerOnly) return row;
    if (row.some(Boolean)) rows.push(row);
    return rows;
  }
  const headings = {
    title:["track name","track title","song name","song title","title","video title","track","song","name",
      "titulo da faixa","titulo da musica","titulo do video","titulo","nome da faixa","nome da musica","musica","faixa","cancao","nome"],
    artist:["artist name s","artist name","artist names","track artist","artists","artist","performer","artista s",
      "artista","artistas","nome do artista","nome dos artistas","artista da faixa","interprete","autor","album artist"],
    id:["video id","videoid","youtube id","youtube video id","id do video","id de video","id video"],
    url:["link","url","video url","video link","track url","track link","youtube url","youtube link","link do video","url do video","track uri"],
    album:["album name","album title","album","nome do album","titulo do album"],
    playlist:["playlist name","playlist title","playlist","nome da playlist","lista de reproducao"],
    duration:["duration","duration mm ss","length","duracao","tempo"],
    ms:["duration ms","track duration ms","duration milliseconds","duracao ms"],
  };
  function columns(header) {
    const fields = header.map(v => fold(v).replace(/[^a-z0-9]+/g," ").trim());
    const cols = {};
    for (const [k, options] of Object.entries(headings)) {
      cols[k] = options.map(v => fields.indexOf(v)).find(i => i >= 0) ?? -1;
    }
    return cols;
  }
  function fromTable(source, name) {
    const directive = /^sep=([,;\t])\n/i.exec(source);
    if (directive) source = source.slice(directive[0].length);
    for (const separator of directive ? [directive[1]] : [",",";","\t"]) {
      const head = records(source,separator,true);
      const col = columns(head);
      const known = Object.values(col).filter(i => i >= 0).length;
      if (col.id < 0 && col.url < 0 && (known < 2 || col.title < 0)) continue;
      const playlists = new Map();
      for (const r of records(source,separator).slice(1)) {
        const title = r[col.playlist] || name;
        if (!playlists.has(title)) playlists.set(title,list(title));
        const row = track({id:r[col.id], url:r[col.url], title:r[col.title], artist:r[col.artist], album:r[col.album],
          time:duration(r[col.duration], r[col.ms])});
        append(playlists.get(title),row);
      }
      return [...playlists.values()];
    }
    return null;
  }
  function fromText(source, name) {
    const p = list(name), m3u = /^#(?:EXTM3U|EXTINF:)/im.test(source);
    let caption = "";
    for (const raw of source.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      if (m3u && line.startsWith("#")) {
        if (/^#EXTINF:/i.test(line)) caption = line.includes(",") ? line.slice(line.indexOf(",")+1) : "";
        if (/^#PLAYLIST:/i.test(line)) p.title = text(line.slice(10)) || p.title;
        continue;
      }
      if (m3u && !video(line,true)) p.ignored++;
      else if (!m3u && line.includes("\t")) {
        const [artist,title] = line.split("\t");
        append(p, track({artist,title}));
      } else append(p,fromLine(line, caption, m3u));
      caption = "";
    }
    return [p];
  }
  function parse(value, name = "") {
    const source = String(value || "").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").trim();
    if (!source) return [];
    let playlists;
    if (/^(?:\{|\[\s*[\[{"\]])/.test(source)) {
      let json;
      try { json = JSON.parse(source); } catch { throw new Error("This JSON backup is incomplete or damaged."); }
      playlists = fromBackup(json,name);
    } else {
      playlists = /^#(?:EXTM3U|EXTINF:)/im.test(source) ? fromText(source,name) : fromTable(source,name) || fromText(source,name);
    }
    for (const p of playlists) {
      // Retain the original parseList fields for callers inspecting the import preview.
      p.ids = p.rows.filter(r => r.source).map(r => r.source);
      p.lines = p.rows.filter(r => !r.source).map(r => r.query);
    }
    return playlists;
  }

  const active = form => dialog.open && dialog.contains(form);
  const current = () => state.status?.profile || "guest";
  function check(account) {
    if (!signedIn() || current() !== account) throw new Error("Your account changed. Open Import a list again.");
  }
  function totals(job) {
    const count = {all:job.rows.length, ready:0, pending:0, skipped:0, lists:0, repeats:0};
    for (const p of job.lists) {
      const unique = new Set();
      for (const row of p.rows) {
        count[row.status]++;
        if (row.status === "ready") {
          if (unique.has(row.id)) count.repeats++;
          unique.add(row.id);
        }
      }
      if (unique.size) count.lists++;
    }
    return count;
  }
  function prepare(lists) {
    const rows = [], requests = new Map();
    let ignored = 0;
    lists.forEach((p, playlist) => {
      ignored += p.ignored;
      p.rows.forEach((row, i) => {
        Object.assign(row, {playlist, position:i+1, key:rows.length,
          id:row.source, status:row.source ? "ready" : "pending", options:[]});
        rows.push(row);
        if (row.source) return;
        if (!requests.has(row.query)) requests.set(row.query, []);
        requests.get(row.query).push(row);
      });
    });
    return {lists, rows, requests, ignored, failed:0};
  }
  async function fileText(file) {
    const data = new Uint8Array(await file.arrayBuffer());
    const encoding = data[0]===255 && data[1]===254 ? "utf-16le" : data[0]===254 && data[1]===255 ? "utf-16be" : "utf-8";
    try { return new TextDecoder(encoding, {fatal:true}).decode(data); }
    catch { return new TextDecoder("windows-1252").decode(data); }
  }
  function inputDialog(account, draft) {
    let parsed, timer, pending = false;
    function read() {
      if (pending) throw new Error("Wait for the file to finish opening.");
      if (!draft.value.trim()) throw new Error("Paste some songs or open a file.");
      parsed ||= parse(draft.value, draft.name);
      if (!parsed.some(p => p.rows.length)) throw new Error("No songs found. Use names, individual YouTube video links or an exported playlist.");
      return parsed;
    }
    return ask({
      title:"Import a list", yes:"Review songs", wide:true,
      body:`<div class="imp imp-start">
        <p>Paste one song per line or open an exported playlist. Names without video IDs are matched on YouTube Music.</p>
        <div class="imp-drop">
          <input hidden type="file" id="import-source" accept=".csv,.tsv,.txt,.json,.m3u,.m3u8">
          <button class="btn quiet" type="button" id="i-file">${icon("upload")} Open a file</button>
          <span id="i-name">${esc(draft.filename || "CSV, TSV, text, M3U or a Moresic backup")}</span>
        </div>
        <label class="imp-paste">Artist and title, or a YouTube video link
          <textarea name="text" rows="7" spellcheck="false" placeholder="Artist - Song title&#10;https://music.youtube.com/watch?v=…"></textarea>
        </label>
        <p role="status" id="import-preview">Order and repeated songs are preserved.</p>
      </div>`,
      ready:form => {
        const box = form.querySelector(".imp-start"), errors = form.querySelector(".err");
        const textarea = form.elements.text, picker = $("import-source"), submit = form.querySelector('[value=yes]');
        textarea.value = draft.value;
        const preview = $("import-preview");
        function refresh() {
          if (!active(form)) return;
          try {
            const lists = read(), found = lists.reduce((n,p)=>n+p.rows.length,0);
            const direct = lists.reduce((n,p)=>n+p.ids.length,0);
            const ignored = lists.reduce((n,p)=>n+p.ignored,0);
            preview.textContent = plural(found) + " · " + plural(lists.filter(p=>p.rows.length).length,"playlist") +
              " · " + fmt(direct) + " with IDs · " + fmt(found-direct) + " to match" + (ignored ? " · " + fmt(ignored) + " ignored" : "");
          } catch (e) { preview.textContent = draft.value.trim() ? e.message : "Order and repeated songs are preserved."; }
        }
        async function load(file) {
          if (!file || pending) return;
          pending = submit.disabled = true; errors.textContent = "";
          clearTimeout(timer);
          textarea.readOnly = true;
          try {
            const value = await fileText(file);
            if (!active(form)) return;
            check(account);
            parsed = null;
            draft.value = textarea.value = value;
            draft.name = file.name.replace(/\.[^.]+$/, "");
            draft.filename = $("i-name").textContent = file.name;
          } catch (e) { errors.textContent=e.message || "That file could not be opened."; }
          finally { pending = submit.disabled = textarea.readOnly = false; refresh(); }
        }
        $("i-file").onclick = () => { picker.value=""; picker.click(); };
        picker.onchange = () => load(picker.files[0]);
        box.ondragover = event => { event.preventDefault(); box.classList.add("dropping"); };
        box.ondragleave = () => box.classList.remove("dropping");
        box.ondrop = event => {
          event.preventDefault(); box.classList.remove("dropping");
          load(event.dataTransfer.files[0]);
        };
        textarea.oninput = () => {
          draft.value = textarea.value; parsed = null; errors.textContent="";
          clearTimeout(timer); timer = setTimeout(refresh,160);
        };
        if (draft.value) refresh();
        textarea.focus();
      },
      submit:values => {
        clearTimeout(timer); check(account);
        if (draft.value !== values.text) { draft.value=values.text; parsed=null; }
        return prepare(read());
      },
    });
  }

  function playable(rows) {
    const seen = new Set();
    return (Array.isArray(rows) ? rows : []).filter(t => t && validId(t.videoId) && t.available !== false &&
      !seen.has(t.videoId) && seen.add(t.videoId));
  }
  async function resolve(job, account) {
    if (!job.requests.size) return true;
    const names = [...job.requests.keys()];
    return ask({
      title:"Finding recordings", yes:"", no:"Cancel",
      body:`<div class="imp imp-matching"><p id="import-progress" role="status">Looking for ${plural(names.length)}…</p>
        <progress max="${names.length}" value="0" aria-labelledby="import-progress"></progress>
        <p>Repeated names are matched once. You’ll review uncertain choices before anything is created.</p></div>`,
      ready:form => queueMicrotask(async () => {
        const progress = form.querySelector("progress"), label = form.querySelector("#import-progress");
        try {
          for (let i=0; i<names.length; i+=12) {
            if (!active(form)) return;
            check(account);
            const batch = names.slice(i,i+12);
            let result;
            try { result=await act("match_songs",{songs:batch}); }
            catch { result = {}; }
            if (!active(form)) return;
            check(account);
            const hits = new Map(playable(result?.tracks).map(t=>[t.videoId,t]));
            const rows = result?.matches;
            if (!Array.isArray(rows) || rows.length !== batch.length) job.failed += batch.length;
            else rows.forEach((answer,j) => {
              const query=batch[j], matched=answer?.videoId;
              const chosen = hits.get(matched);
              for (const row of job.requests.get(query)) {
                row.options=playable([chosen, ...(Array.isArray(answer?.options) ? answer.options : [])]);
                if (validId(matched) && query.length <= 200 && !result.tracks?.some(t=>t.videoId===matched && t.available===false)) {
                  row.id=matched; row.choice=chosen; row.status="ready";
                }
              }
            });
            progress.value=i+batch.length;
            label.textContent="Checked " + fmt(progress.value) + " of " + plural(names.length) + ".";
          }
          if (active(form)) finish(true);
        } catch (e) { if (active(form)) { finish(null); toast(e.message,null,null,true); } }
      }),
    });
  }

  const detail = t => [t.artists, t.album, t.duration || (t.seconds ? clock(t.seconds) : ""),
    t.explicit ? "Explicit" : ""].filter(Boolean).join(" · ");
  const labelOf = t => [t.artists, t.title].filter(Boolean).join(" – ") || t.videoId;
  const pageSize = 12;
  function review(job, account) {
    const initial = totals(job);
    let mode = initial.pending ? "pending" : "all", which = "", page = 0, generation = 0, skippedBatch = [];
    const pending = () => job.rows.filter(row => row.status === "pending");
    let expanded = pending()[0]?.key ?? -1;
    return ask({
      title:"Review your import", yes:"Continue", wide:true,
      body:`<section class="imp imp-review">
        <div class="imp-counts" id="import-totals" role="status"></div>
        ${job.ignored ? `<p class="imp-notice">Ignored ${plural(job.ignored,"unsupported row")}. Use artist and title or a link to an individual YouTube video.</p>` : ""}
        ${job.failed ? `<p class="imp-notice">Couldn’t check ${plural(job.failed,"name")}. Search those rows individually or skip them.</p>` : ""}
        <div class="imp-toolbar">
          <select aria-label="Show import rows" id="import-mode"></select>
          ${job.lists.length>1 ? `<select aria-label="Inspect a playlist" id="import-group"><option value="">All playlists</option>${job.lists.map((p,i) => `<option value="${i}">${esc(p.title)} · ${fmt(p.rows.length)}</option>`).join("")}</select>` : ""}
          <button class="search-text" type="button" id="import-skip-all">Skip unresolved</button>
        </div>
        <div class="imp-rows scroll" id="import-rows"></div>
        <div class="imp-pager" hidden><button class="btn quiet" type="button" id="import-prev">Previous</button><span id="import-number"></span>
          <button class="btn quiet" type="button" id="import-next">Next page</button></div>
        <p class="imp-foot"><button class="search-text" type="button" id="import-edit">Edit source</button>
          <span id="import-note"></span></p>
      </section>`,
      ready:form => {
        const content = $("import-rows"), errors = form.querySelector(".err"), select = $("import-mode");
        const submit = form.querySelector("[value=yes]"), skip = $("import-skip-all");
        const checked = () => {
          try { check(account); return active(form); }
          catch (e) { errors.textContent=e.message; submit.disabled=true; return false; }
        };
        const changing = row => {
          const duplicates = row.query && job.requests.get(row.query);
          const options = row.options.map((t, i) => `<button type="button" class="imp-choice" data-choose="${i}"
            aria-pressed="${t.videoId===row.id}">
            <span><b>${esc(t.title || t.videoId)}</b><small>${esc(detail(t))}</small></span>
            <strong>${t.videoId===row.id ? "Selected" : "Choose"}</strong></button>`).join("");
          return `<div id="import-options" class="imp-options">
            ${options ? `<div class="imp-options-list">${options}</div>` : ""}
            <div class="imp-refine">
              <label class="field">${icon("search")}<input type="search" id="import-query" aria-label="Search for a different recording" autocomplete="off" maxlength="300" value="${esc(row.refine ?? (row.query || (row.label===row.source ? "" : row.label)))}" placeholder="Artist and title, or video link"></label>
              <button type="button" data-find class="btn quiet">Search</button>
            </div>
            <p class="imp-feedback" role="status">${esc(row.message || (options ? "Choose a recording or try a more specific search." : "Enter a title and artist to look for another recording."))}</p>
            ${duplicates?.length>1 ? `<label class="imp-repeat"><input type="checkbox" id="import-repeat"> Use this choice for all ${fmt(duplicates.length)} identical entries</label>` : ""}
          </div>`;
        };
        const markup = row => {
          const on = expanded===row.key;
          const status = row.status==="skipped" ? "Skipped" : row.status==="pending" ? "Needs review" :
            row.choice ? labelOf(row.choice) : row.source ? "Video ID · " + row.id : "Matched";
          return `<div class="imp-item ${row.status}" data-row="${row.key}">
            <div class="imp-item-head"><span class="imp-index">${row.position}</span>
              <button class="imp-label" type="button" data-inspect aria-expanded="${on}">
                ${job.lists.length>1 ? `<em>${esc(job.lists[row.playlist].title)}</em>` : ""}
                <b>${esc(row.label)}</b><small>${esc(status)}</small>
              </button>
              <button type="button" class="search-text" data-inspect aria-expanded="${on}">${on ? "Close" : row.status==="pending" ? "Review" : "Change"}</button>
              <button type="button" class="search-text" data-skip>${row.status==="skipped" ? "Restore" : "Skip"}</button>
            </div>${on ? changing(row) : ""}
          </div>`;
        };
        function filtered() {
          return job.rows.filter(row => (!which || row.playlist===Number(which)) && (mode==="all" || row.status===mode));
        }
        function draw(focus = false) {
          generation++;
          const count = totals(job);
          $("import-totals").innerHTML = [
            [count.ready,"Ready"], [count.pending,"To review"], [count.skipped,"Skipped"], [count.repeats,"Repeats"],
          ].map(([n,label])=>`<span><b>${fmt(n)}</b>${label}</span>`).join("");
          submit.disabled = !!count.pending || !count.ready;
          $("import-note").textContent = count.pending ? "Choose or skip every unresolved entry." :
            !count.ready ? "Restore or choose at least one song." : plural(count.lists,"playlist") + " to create. Review the details next.";
          skip.hidden = !count.pending && !skippedBatch.length;
          skip.textContent = skippedBatch.length ? "Undo skip" : "Skip " + fmt(count.pending) + " unresolved";
          const labels = {all:"All songs", pending:"Needs review", ready:"Ready", skipped:"Skipped"};
          select.innerHTML = Object.keys(labels).map(k=>`<option value="${k}">${labels[k]} · ${fmt(count[k])}</option>`).join("");
          if (!count[mode]) mode="all";
          select.value=mode;
          const candidates = filtered();
          const pages = Math.max(1, Math.ceil(candidates.length/pageSize));
          page=Math.max(0, Math.min(page,pages-1));
          const visible = candidates.slice(page*pageSize,(page+1)*pageSize);
          if (mode==="pending" && expanded!==null && !visible.some(r=>r.key===expanded)) expanded=visible[0]?.key ?? -1;
          content.innerHTML=visible.map(markup).join("") || '<p class="imp-empty">No entries match these filters.</p>';
          form.querySelector(".imp-pager").hidden=pages===1;
          $("import-number").textContent = fmt(page+1) + " of " + fmt(pages);
          $("import-prev").disabled = !page; $("import-next").disabled = page>=pages-1;
          if (focus) {
            const target=content.querySelector('[aria-expanded="true"]') || (count.pending ? select : submit);
            target.focus({preventScroll:true});
            if (target.closest(".imp-item")) target.closest(".imp-item").scrollIntoView({block:"nearest"});
          }
        }
        async function find(row, button) {
          const input=$("import-query"), status=content.querySelector(".imp-feedback");
          const value=row.refine=input.value.trim(), request=++generation;
          if (!value) { status.textContent="Enter an artist and title."; input.focus(); return; }
          const id=video(value);
          if (external.test(value) && !id) { status.textContent="Use an individual YouTube video link."; input.focus(); return; }
          button.disabled=true; status.textContent="Looking for recordings…";
          try {
            const result=id ? [{videoId:id,title:"YouTube video",artists:id}] :
              (await act("search_music",{query:value,type:"songs",limit:8})).results;
            if (!active(form) || request!==generation || !checked() || input.value.trim()!==value) return;
            const options=playable(result);
            if (!options.length) { status.textContent="No recordings found. Try a different spelling."; return; }
            row.options=options;
            row.message="Choose a recording to use it in this playlist.";
            draw();
            content.querySelector("[data-choose]")?.focus();
          } catch (e) {
            if (active(form) && request===generation) status.textContent=e.message || "Search failed. Try again.";
          } finally { button.disabled=false; }
        }
        content.oninput = e => {
          if (e.target.id!=="import-query") return;
          const row=job.rows[expanded]; row.refine=e.target.value;
          content.querySelector(".imp-feedback").textContent="Press Enter to search.";
        };
        content.onkeydown = e => {
          if (e.target.id==="import-query" && e.key==="Enter" && !e.isComposing) {
            e.preventDefault(); e.stopPropagation(); content.querySelector("[data-find]").click();
          }
        };
        content.onclick = e => {
          const button=e.target.closest("button"), node=button?.closest("[data-row]");
          if (!node || !checked()) return;
          const row=job.rows[+node.dataset.row];
          if (button.hasAttribute("data-find")) return find(row,button);
          if (button.hasAttribute("data-inspect")) {
            expanded=expanded===row.key ? null : row.key;
            draw();
            const current=content.querySelector('[data-row="'+row.key+'"]');
            (current?.querySelector("[data-choose], #import-query") || current?.querySelector(".imp-label"))?.focus();
            return;
          }
          if (button.hasAttribute("data-skip")) {
            row.status=row.status!=="skipped" ? "skipped" : row.id ? "ready" : "pending";
          } else if (button.hasAttribute("data-choose")) {
            const choice=row.options[+button.dataset.choose];
            const update=$("import-repeat")?.checked ? job.requests.get(row.query) : [row];
            for(const entry of update) {
              entry.choice=choice; entry.id=choice.videoId; entry.status="ready";
              entry.options=playable([choice,...entry.options]);
            }
          }
          expanded=-1; skippedBatch=[]; draw(true);
        };
        select.onchange = () => { mode=select.value; page=0; expanded=-1; draw(); content.scrollTop=0; };
        if ($("import-group")) $("import-group").onchange=e=>{ which=e.target.value; page=0; expanded=-1; draw(); content.scrollTop=0; };
        $("import-prev").onclick=()=>{ page--; expanded=-1; draw(true); content.scrollTop=0; };
        $("import-next").onclick=()=>{ page++; expanded=-1; draw(true); content.scrollTop=0; };
        $("import-edit").onclick=()=>finish("edit");
        skip.onclick=()=>{
          if (skippedBatch.length) {
            for (const row of skippedBatch) row.status="pending";
            skippedBatch=[]; mode="pending";
          } else {
            skippedBatch=pending();
            for (const row of skippedBatch) row.status="skipped";
            mode="all";
          }
          expanded=-1; which=""; if ($("import-group")) $("import-group").value="";
          page=0; draw(true);
        };
        draw();
      },
      submit:() => {
        check(account);
        const count=totals(job);
        if (!count.ready || count.pending) throw new Error("Choose or skip unresolved entries first.");
        return "confirm";
      },
    });
  }

  async function confirm(job, account) {
    const count=totals(job);
    const selected=job.lists.map(p => ({
      ...p, ids:p.rows.filter(row=>row.status==="ready").map(row=>row.id),
    })).filter(p=>p.ids.length);
    const single = selected.length===1;
    const skipped = count.skipped + job.ignored;
    return ask({
      title:single ? "Create this playlist?" : "Create these playlists?",
      yes:single ? "Create playlist" : "Create " + plural(selected.length,"playlist"),
      wide:!single,
      body:`<div class="imp imp-confirm">
        <p><b>${plural(count.ready)}</b> in ${plural(selected.length,"playlist")}. ${fmt(count.repeats)} repeated entries kept. ${fmt(skipped)} skipped or unsupported.</p>
        <div class="form scroll">
          ${selected.map((p,i)=>`<label><span>${single ? "Name" : "Playlist " + (i+1)} · ${plural(p.ids.length)}</span>
            <input name="title${i}" value="${esc(p.title.slice(0,150))}" required maxlength="150" autocomplete="off"></label>`).join("")}
          ${single ? `<label><span>Description</span><textarea name="description" maxlength="4000">${esc(selected[0].description.slice(0,4000))}</textarea></label>
            ${privacySelect("PRIVATE")}` : '<p>Each playlist will be private.</p>'}
        </div>
        <p class="imp-foot"><button class="search-text" type="button" id="import-back">Back to review</button><span>YouTube Music</span></p>
      </div>`,
      ready:form => { form.querySelector("#import-back").onclick=()=>finish("back"); },
      submit:values => {
        check(account);
        return selected.map((p,i)=>{
          const title=values["title"+i].trim();
          if (!title) throw new Error("Give each playlist a name.");
          p.title=title;
          const data={title, video_ids:p.ids, privacy:single ? values.privacy : "PRIVATE", profile:account};
          if (new Set(p.ids).size<p.ids.length) data.allow_duplicates=true;
          if (single || p.description) data.description=single ? values.description : p.description.slice(0,4000);
          return data;
        });
      },
    });
  }
  async function create(plan,account) {
    const created=[];
    let problem="", failed="";
    for (const data of plan) {
      try {
        check(account);
        const result=await act("create_playlist", data, "Creating " + data.title);
        check(account);
        if (!result?.playlist_id) throw new Error("YouTube Music did not return a playlist.");
        created.push(result); state.fresh.add(result.playlist_id);
        if (result.error || (Number.isInteger(result.added) && result.added!==data.video_ids.length)) {
          failed=data.title;
          problem=result.error || "Only " + fmt(result.added) + " of " + plural(data.video_ids.length) + " were added.";
          break;
        }
      } catch (e) {
        failed=data.title; problem=e.message || "The playlist could not be created."; break;
      }
    }
    check(account);
    if (created.length) await syncLibrary();
    check(account);
    if (problem) {
      await ask({title:"Import interrupted", yes:"", no:"Close", body:`<div class="imp">
        <p>${fmt(created.length)} of ${plural(plan.length,"playlist")} created. Stopped at ${esc(failed)}.</p>
        <p>${esc(problem)}</p><p>Check your library before trying again. Some songs may already be there.</p>
      </div>`});
      return;
    }
    const first = created[0];
    const message = created.length===1 ? "Created " + first.title + "." : "Created " + plural(created.length,"playlist") + ".";
    toast(message, created.length===1 ? "Open" : "Library", () => {
      if (account===current()) created.length===1 ? go("playlist",first.playlist_id) : go("library");
    });
  }
  async function open() {
    const account=current(), draft={value:"", name:"", filename:""};
    while (true) {
      check(account);
      const job=await inputDialog(account,draft);
      if (!job || !await resolve(job,account)) return;
      while (true) {
        check(account);
        const next=await review(job,account);
        if (!next) return;
        if (next==="edit") break;
        check(account);
        const plan=await confirm(job,account);
        if (!plan) return;
        if (plan!=="back") return create(plan,account);
      }
    }
  }
  return {parse, open};
})();
