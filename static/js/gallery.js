"use strict";
/* The chosen headphones and statue are local to this browser. The gallery has
   its own short-lived renderer, and loads the scans only when it is visited. */
const PORTRAITS = {
  apollo: {title:"Head of Apollo", short:"Apollo", era:"Roman Imperial · 1–200 CE", material:"Marble",
    caption:"Trace the grooves in Apollo’s curls. The band of rough stone at the crown may once have held a separate wreath.",
    source:"The Cleveland Museum of Art", accession:"2023.108"},
  bust: {title:"Marble bust",short:"The bust",era:"Poly Haven collection",material:"Marble",
    caption:"The original face of Moresic. Turn the light to the side to catch the carved hair, the subtle turn of the head and the worn edges of the shoulders.",
    source:"Poly Haven", accession:"Marble Bust 01"},
  muse: {title:"Terpsichore Lyran", short:"Terpsichore", era:"Antonio Canova · 1816",material:"Marble",
    caption:"Canova’s muse of lyric poetry rests against a short column. Follow the strings of her lyre down to the inscription below.",
    source:"The Cleveland Museum of Art", accession:"1968.212"}
};
const finishes = {gold:"Gold",silver:"Silver",bronze:"Bronze"};
function portraitOptions() {
  const p = store.get("portrait", {});
  return {model:p.model === "bust" ? "bust" : "apollo", headphones:p.headphones !== false,
    finish:Object.hasOwn(finishes,p.finish) ? p.finish : "gold"};
}
const galleryLights = {studio:"Studio",sunset:"Sunset",nocturne:"Moonlight"};
const galleryKeys = [
  ["← / →", "Turn the sculpture"], ["↑ / ↓", "Tilt the sculpture"],
  ["+ / −", "Zoom in or out"], ["Shift + arrows", "Pan while zoomed in"],
  ["Home or 0", "Reset the view"], ["Space", "Toggle rotation when motion is enabled"],
  ["F", "Expand or restore the viewer"], ["Esc", "Leave expanded view"], ["?", "Show these shortcuts"]
];
let galleryView = null;
function showGallery(id, initial = portraitOptions()) {
  const opts = {...initial,model:Object.hasOwn(PORTRAITS,id) ? id : initial.model};
  const light = store.get("museumLight", "studio");
  opts.light = Object.hasOwn(galleryLights,light) ? light : "studio";
  const live = state.settings.scenery !== "off";
  const objects = Object.keys(PORTRAITS);
  const tools = [["out","Zoom out","minus"],["in","Zoom in","new"],["reset","Reset view","undo"],["spin","Auto rotate","refresh"],["expand","Expand sculpture","full"]];
  stage.innerHTML = `<div class="gallery" id="gallery" data-light="${opts.light}">
    <div class="gallery-bar">
      <span>${icon("lyre")} Sculpture gallery</span>
      <div class="gallery-steps">
        <button class="icon-btn" id="art-prev" aria-label="Previous sculpture">${icon("back")}</button>
        <span id="art-index"></span>
        <button class="icon-btn" id="art-next" aria-label="Next sculpture">${icon("fwd")}</button>
      </div>
      <button class="icon-btn" id="gallery-close" title="Close gallery" aria-label="Close gallery">${icon("x")}</button>
    </div>
    <div class="gallery-work">
      <div class="gallery-figure" id="exhibit" aria-label="Sculpture viewer">
        <div class="gallery-rings" aria-hidden="true"></div>
        <div class="still-art" aria-hidden="true"></div>
        <div class="exhibit-object" id="exhibit-object" role="group" aria-label="Interactive sculpture" aria-describedby="art-instructions" tabindex="-1"></div>
        <span class="sr" id="art-instructions">Use arrow keys to turn and tilt, plus and minus to zoom, Home to reset. Press question mark for all viewer shortcuts.</span>
        <span class="sr" id="art-position" role="status"></span>
        <span class="exhibit-hint" id="art-hint" role="status">${live ? "Opening sculpture…" : "3D is off"}</span>
        <div class="gallery-controls" id="art-controls" role="group" aria-label="Viewer controls" hidden>
          ${tools.map(([id,label,glyph])=>`<button class="icon-btn" data-cam="${id}" aria-label="${label}" title="${label}" ${["spin","expand"].includes(id)?'aria-pressed="false"':""}>${icon(glyph)}</button>`).join("")}
          <button data-cam="keys" aria-label="Viewer keyboard shortcuts" title="Viewer keyboard shortcuts (?)">${icon("command")}Keys</button>
        </div>
      </div>
      <article class="gallery-info">
        <div class="gallery-label" id="art-label" aria-live="polite"></div>
        <div class="sculpture-picks" aria-label="Sculpture" role="group">${objects.map(k=>`<button data-object="${k}"><span></span>${PORTRAITS[k].short}</button>`).join("")}</div>
        <div class="gallery-material">
          <div id="art-hardware">
            <label class="gallery-setting">${icon("headphones")} Headphones <input type="checkbox" id="art-phones" class="switch"></label>
            <div class="gallery-finishes" id="art-finishes" role="group" aria-label="Headphone finish">${Object.entries(finishes).map(([k,name])=>`<button data-metal="${k}"><i></i>${name}</button>`).join("")}</div>
            <button class="btn" id="art-use"></button>
          </div>
          <a class="btn" id="art-sanctuary" href="#/home" hidden>${icon("temple")} Visit the temple</a>
        </div>
        <div class="gallery-light" id="art-lighting" hidden>
          <label class="gallery-setting">Reduce motion <span id="art-motion-source"></span><input type="checkbox" id="art-reduce" class="switch" aria-describedby="art-motion-note"></label>
          <p id="art-motion-note">Skip the entrance animation, momentum and auto-rotation.</p>
          <label class="gallery-setting" for="art-angle">${icon("sun")} Light angle <output id="art-degrees" for="art-angle">−38°</output></label>
          <input id="art-angle" type="range" min="-140" max="140" value="-38" aria-label="Light angle in degrees">
          <div class="light-picks" role="group" aria-label="Lighting">${Object.entries(galleryLights).map(([k,name])=>`<button data-illuminate="${k}">${name}</button>`).join("")}</div>
        </div>
        <div class="still-note" id="art-unavailable" hidden></div>
        <div id="art-credit"></div>
      </article>
    </div>
  </div>`;

  const host = $("gallery"), object = $("exhibit-object"), hint=$("art-hint");
  let renderer, cancel = false, selected = 0;
  const motion = $("art-reduce"), spin = host.querySelector('[data-cam="spin"]');
  function syncMotion() {
    const source = calm.matches ? "System setting" : state.settings.scenery === "still" ? "Still scenery" : "";
    $("art-motion-source").textContent = source;
    motion.disabled = !!source;
    motion.checked = !!source || store.get("galleryReduceMotion", false) === true;
    host.dataset.reduced = motion.checked;
    spin.disabled = motion.checked;
    spin.title = motion.checked ? "Rotation is off with reduced motion" : "Auto rotate (Space)";
    renderer?.reduceMotion(motion.checked);
  }
  motion.onchange = () => { store.set("galleryReduceMotion", motion.checked); syncMotion(); };
  syncMotion();
  calm.addEventListener("change", syncMotion);
  const setActive = (field,key)=>host.querySelectorAll("["+field+"]").forEach(b=>b.setAttribute("aria-pressed",b.getAttribute(field)===key));
  function highlight() {
    const saved = portraitOptions(), same = opts.model===saved.model && opts.headphones===saved.headphones && (!opts.headphones || opts.finish===saved.finish);
    $("art-use").innerHTML = same ? icon("check")+" Current DJ" : icon("spark")+" Use as my DJ";
    $("art-use").disabled = same;
    $("art-phones").checked=opts.headphones;
    $("art-finishes").hidden=!opts.headphones;
    setActive("data-metal",opts.finish);
    setActive("data-illuminate",opts.light);
    setActive("data-object",opts.model);
    host.dataset.object=opts.model;
    host.dataset.headphones=opts.headphones;
    host.dataset.light=opts.light;
    host.dataset.finish=opts.finish;
    const key=opts.model==="muse" ? "muse" : opts.model+"-"+(opts.headphones ? opts.finish : "stone");
    host.style.setProperty("--still-sculpture",`url("/static/stone/gallery-${key}.webp")`);
  }
  function describe() {
    const current=PORTRAITS[opts.model], muse=opts.model==="muse";
    $("art-index").textContent=`0${objects.indexOf(opts.model)+1} / 03`;
    $("art-label").innerHTML=`<p class="art-era">${current.era}</p><h1>${current.title}</h1><p>${current.caption}</p>`;
    $("art-credit").textContent=`${current.material} · ${current.source} · ${current.accession}`;
    $("art-hardware").hidden=muse;
    $("art-sanctuary").hidden=!muse;
    highlight();
  }
  function expand(yes) {
    host.classList.toggle("expanded",yes);
    const b=host.querySelector('[data-cam="expand"]');
    b.setAttribute("aria-pressed",yes);
    b.title=yes?"Exit expanded view":"Expand sculpture";
    b.setAttribute("aria-label",b.title);
    if (yes) { object.focus({preventScroll:true}); stage.scrollTop=0; }
    renderer?.resize();
  }
  function showViewerKeys() {
    ask({title:"Viewer keyboard shortcuts", yes:"", no:"Close",
      body:`<p>Focus the sculpture to use these keys.</p><table class="table">${galleryKeys.map(([key, action]) =>
        `<tr><td>${esc(key)}</td><td>${esc(action)}</td></tr>`).join("")}</table>`});
  }
  object.addEventListener("keydown", e => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const key = e.key.toLowerCase();
    if (key !== "f" && key !== "?") return;
    e.preventDefault(); e.stopPropagation();
    if (e.repeat) return;
    if (key === "f") expand(!host.classList.contains("expanded"));
    else showViewerKeys();
  });
  const keydown=e=>{
    if (e.key==="Escape" && host.classList.contains("expanded") && !dialog.open && menu.hidden) {
      e.preventDefault(); expand(false);
    }
  };
  const resize=()=>renderer?.resize();
  const seen = on=>renderer?.seen(on);
  galleryView={
    seen,
    syncScenery() {
      if (live === (state.settings.scenery !== "off")) return syncMotion();
      // Off releases the WebGL context. Keep the in-progress portrait local to this visit.
      this.dispose();
      showGallery(opts.model, opts);
    },
    dispose(){
      cancel=true;
      calm.removeEventListener("change",syncMotion);
      removeEventListener("scenequality",resize);
      document.removeEventListener("keydown",keydown);
      renderer?.dispose();
    }
  };
  addEventListener("scenequality",resize);
  document.addEventListener("keydown",keydown);
  function fallback() {
    host.classList.add("static-art");
    object.tabIndex=-1;
    $("art-controls").hidden=$("art-lighting").hidden=true;
    $("art-unavailable").hidden=false;
    hint.textContent="Still view";
    $("art-unavailable").innerHTML=live?"The 3D viewer needs WebGL 2. You can still choose a portrait and finish.":
      '3D is turned off. <button type="button" class="text-link" id="art-enable">Enable interactive 3D</button>';
    if ($("art-enable")) $("art-enable").onclick=()=>change("scenery","still");
  }
  async function refresh(reset) {
    if (!renderer) return;
    const ticket=++selected;
    hint.textContent="Opening sculpture…";
    try {
      await renderer.portrait({...opts},reset);
      if (ticket!==selected || cancel) return;
      host.classList.remove("static-art");
      host.classList.add("rendered");
      hint.textContent=matchMedia("(pointer:coarse)").matches?"Drag to turn · Pinch to zoom":"Drag or use arrows to turn · + / − to zoom";
      $("art-controls").hidden=$("art-lighting").hidden=false;
      $("art-unavailable").hidden=true;
      object.tabIndex=0;
    } catch { if (!cancel && ticket===selected) fallback(); }
  }
  function pick(key) {
    if (!Object.hasOwn(PORTRAITS,key) || opts.model===key) return;
    opts.model=key; describe(); refresh(true);
  }
  $("art-prev").onclick=()=>pick(objects[(objects.indexOf(opts.model)+objects.length-1)%objects.length]);
  $("art-next").onclick=()=>pick(objects[(objects.indexOf(opts.model)+1)%objects.length]);
  $("gallery-close").onclick=()=>host.classList.contains("expanded")?expand(false):go("home");
  $("art-phones").onchange=e=>{ opts.headphones=e.target.checked; highlight(); refresh(false); };
  $("art-angle").oninput=e=>{
    $("art-degrees").textContent=e.target.value+"°";
    renderer?.illuminate(opts.light,+e.target.value);
  };
  $("art-use").onclick=()=>{
    if (opts.model==="muse") return;
    const {model,headphones,finish}=opts;
    store.set("portrait",{model,headphones,finish});
    window.temple?.set({portrait:portraitOptions()});
    setPortraitPoster(); highlight();
    toast("Your DJ has a new look.","View",()=>showPanel("dj"));
  };
  host.onclick=e=>{
    const b=e.target.closest("button"); if(!b) return;
    const {metal,illuminate,cam,object}=b.dataset;
    if (object) pick(object);
    if (metal) { opts.finish=metal; highlight(); refresh(false); }
    if (illuminate) {
      opts.light=illuminate; store.set("museumLight",illuminate);
      highlight(); renderer?.illuminate(illuminate,+$("art-angle").value);
    }
    if (cam==="expand") expand(!host.classList.contains("expanded"));
    else if (cam==="keys") showViewerKeys();
    else if (cam) renderer?.cameraAction(cam);
  };
  describe();
  if (!live) { fallback(); return; }
  import("./scenes/exhibit.js").then(({createExhibit})=>{
    if(cancel) return;
    renderer=createExhibit(object,{
      reduced:motion.checked,
      onSpin:on=>spin.setAttribute("aria-pressed",on),
      onPosition:text=>$("art-position").textContent=text,
      onLost:()=>{ if(!cancel) fallback(); },
      onRestore:()=>refresh(false),
    });
    renderer.illuminate(opts.light,+$("art-angle").value);
    refresh(true);
  }).catch(()=>{if (!cancel) fallback();});
}
function setPortraitPoster() {
  const p=portraitOptions();
  const key=p.model+"-"+(p.headphones ? p.finish : "stone");
  const custom=p.model!=="apollo" || !p.headphones || p.finish!=="gold";
  $("niche").style.setProperty("--dj-still",custom?`url("/static/stone/gallery-${key}.webp")`:"url(/static/stone/dj.webp)");
}
setPortraitPoster();
