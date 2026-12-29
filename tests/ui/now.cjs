/* Run with node tests/ui/now.cjs. All playback events are from fixture.cjs.
 * There are no network calls to a music service or browser media streams.
 */
const assert=require("node:assert/strict");
const {launch,fixture,songs}=require("./fixture.cjs");

async function scenario(browser,config,test) {
  const app=await fixture(browser,{hash:"#/now",player:true,scenery:"off",...config});
  try {
    await test(app);
    assert.deepEqual(app.errors,[]);
  } finally {
    await app.context.close();
  }
}

const tab=(page,mode)=>page.locator('[data-now-mode="'+mode+'"]');
const focusState=(page,state)=>page.waitForFunction(s=>document.body.classList.contains("focused")===s,state);
async function checkLayout(page) {
  const problems=await page.evaluate(()=>{
    const stage=$("stage").getBoundingClientRect();
    const faults=[];
    for(const el of document.querySelectorAll("#now-page button:not([hidden]),#now-track,#now-time")) {
      const box=el.getBoundingClientRect();
      if (box.width && (box.left<stage.left-1 || box.right>stage.right+1))
        faults.push(el.id || el.className);
    }
    if($("stage").scrollWidth > $("stage").clientWidth+1) faults.push("overflow");
    if(!$("player").offsetHeight) faults.push("player");
    return faults;
  });
  assert.deepEqual(problems,[]);
}

async function discovery(browser) {
  await scenario(browser,{hash:"#/library",width:1024,height:650},async({page})=>{
    const cover=page.locator(".p-art"), cue=page.locator(".p-cue");
    const time=await page.evaluate(()=>player.time);
    for (const width of [1024,320]) {
      await page.setViewportSize({width,height:650});
      await cue.waitFor();
      assert.equal((await cue.innerText()).trim(),"Now playing");
      assert.ok(await page.locator(".p-art > .ico").isVisible());
      assert.match(await cover.getAttribute("title"),/Deck, Temple, Coast, Lyrics and Focus/);
      await cover.press("Enter");
      await page.locator("#now-page").waitFor();
      await checkLayout(page);
      const labels=page.locator("[data-now-mode] span,#now-focus span");
      assert.deepEqual(await labels.allInnerTexts(),["Deck","Temple","Coast","Lyrics","Focus"]);
      assert.ok(await labels.evaluateAll(nodes=>nodes.every(el=>el.offsetWidth && el.offsetHeight)));
      await page.locator("#now-close").click();
      await page.waitForFunction(()=>state.page.name==="library");
    }
    await page.keyboard.press("Control+j");
    const input=page.locator("#command-q");
    await input.fill("coast");
    await input.press("Enter");
    await page.locator('#front[data-mode="coast"]').waitFor();
    await page.keyboard.press("Control+j");
    await input.fill("focus mode");
    await input.press("Enter");
    await focusState(page,true);
    assert.equal(await page.evaluate(()=>player.time),time);
  });
}

async function modes(browser) {
  await scenario(browser,{},async({page,requests})=>{
    assert.equal(await tab(page,"deck").getAttribute("aria-selected"),"true");
    assert.equal(await page.locator("#now-title").textContent(),songs[0].title);
    assert.match(await page.locator("#now-time").textContent(),/1:28.*3:20/);
    assert.equal(requests.filter(r=>r.name==="get_lyrics").length,0);
    // Record the public scene API while using the real transport callbacks.
    await page.evaluate(()=>{
      window.deckEvents=[];
      const api=window.temple;
      window.temple={
        ...api,
        turntable(host,data){ window.deckEvents.push(data);return api?.turntable(host,data); },
        record(data){ window.deckEvents.push(data);api?.record(data); }
      };
      raiseFront();
    });
    await page.locator("#b-play").click();
    await page.waitForFunction(()=>window.deckEvents.at(-1).playing);
    await page.evaluate(()=>seek(40));
    assert.equal(await page.evaluate(()=>window.deckEvents.at(-1).progress),.2);
    await page.locator("#b-play").click();
    await page.waitForFunction(()=>!window.deckEvents.at(-1).playing);
    await page.locator("#b-next").click();
    await page.waitForFunction(id=>window.deckEvents.some(e=>e.id===id),songs[1].videoId);
    assert.equal(await page.locator("#now-title").textContent(),songs[1].title);
    await tab(page,"deck").press("ArrowRight");
    await page.locator("#screen.on").waitFor();
    const frame=await page.locator("#screen").boundingBox();
    assert.ok(Math.abs(frame.width/frame.height-16/9)<.01);
    await tab(page,"temple").press("ArrowRight");
    assert.equal(await page.locator("#screen.on").count(),0);
    assert.equal(await page.locator("#front").getAttribute("data-mode"),"coast");
    await tab(page,"coast").press("End");
    await page.locator("#now-lyrics .words.timed").waitFor();
    const line=page.locator("#now-lyrics [data-t='24']");
    await line.click();
    await page.waitForFunction(()=>player.time===24);
    assert.equal(await line.getAttribute("aria-current"),"true");
    assert.equal(requests.filter(r=>r.name==="get_lyrics").length,1);
    await tab(page,"lyrics").press("Home");
    assert.equal(await page.locator("#now-lyrics").count(),0);
    assert.equal(await page.evaluate(()=>window.deckEvents.at(-1).progress),.12);
    assert.equal(await page.locator("[data-now-mode][tabindex='0']").count(),1);
    assert.equal(await page.locator("[data-now-mode]:focus").getAttribute("data-now-mode"),"deck");
  });
}

async function focus(browser) {
  await scenario(browser,{hash:"#/library",native:true},async({page})=>{
    await page.keyboard.press("Control+Shift+f");
    await focusState(page,true);
    await page.locator("#now-page").waitFor();
    await checkLayout(page);
    assert.equal(await page.locator(".topbar").isVisible(),false);
    assert.equal(await page.locator("#player").isVisible(),true);
    await tab(page,"lyrics").click();
    await page.locator("#now-lyrics [data-t='8']").press("Escape");
    await focusState(page,false);
    await page.locator("#now-focus").click();
    await focusState(page,true);
    await page.keyboard.press("q");
    await focusState(page,false);
    await page.locator("#p-queue").waitFor();
    await page.locator("#now-close").click();
    await page.waitForFunction(()=>state.page.name==="library");
    await page.locator("#b-now").click();
    await page.locator("#now-lyrics").waitFor();
    await page.locator("#b-now").click();
    await page.waitForFunction(()=>state.page.name==="library");
  });
}

async function phone(browser) {
  await scenario(browser,{width:360,height:760,night:true},async({page,collection})=>{
    for(const mode of ["deck","temple","coast","lyrics"]) {
      await tab(page,mode).click();
      await checkLayout(page);
    }
    await page.locator("#now-later").click();
    await page.waitForFunction(()=>$("now-later").getAttribute("aria-pressed")==="true");
    assert.equal(collection.later[0].id,songs[0].videoId);
    await page.locator("#now-like").click();
    await page.waitForFunction(()=>$("now-like").getAttribute("aria-pressed")==="true");
    await page.locator("#now-menu").click();
    await page.locator("#menu").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#now-focus").click();
    await focusState(page,true);
    await page.setViewportSize({width:320,height:580});
    await checkLayout(page);
    await page.locator("#now-source").click();
    await focusState(page,false);
    await page.locator("#p-queue").waitFor();
  });
}

async function empty(browser) {
  await scenario(browser,{player:false},async({page})=>{
    await page.locator("#stage .empty").waitFor();
    await page.keyboard.press("Control+Shift+f");
    await focusState(page,false);
    assert.equal(await page.locator("#front").count(),0);
  });
}

async function posters(browser) {
  await scenario(browser,{hash:"#/home"},async({page})=>{
    for(const width of [1440,375]) {
      await page.setViewportSize({width,height:840});
      await page.evaluate(()=>go("home"));
      await page.locator("#vista").waitFor();
      for(const kind of ["vista","sanctuary"]) {
        if(kind==="sanctuary") {
          await page.evaluate(()=>go("now"));
          await tab(page,"coast").click();
        }
        for(const choice of ["dawn","noon","gold","night","theme","clock"]) {
          const [phase,url]=await page.evaluate(choice=>{
            store.set("sky",choice);
            syncLight();
            const host=$("vista") || $("front");
            const css=host.id==="vista" ? getComputedStyle(host) : getComputedStyle(host,"::before");
            return [document.documentElement.dataset.skyPhase,css.backgroundImage];
          },choice);
          if(choice!=="clock") assert.equal(phase,choice==="theme"?"gold":choice);
          const name=kind+(width<500?"-mobile":"")+(phase==="gold"?"":"-"+phase)+".webp";
          assert.ok(url.includes("/static/stone/"+name),url);
        }
      }
    }
  });
}

// Check the shaded ceiling above the Muse, away from the moving banners.
// Two slabs used to share this face and alternate as the camera drifted.
async function coast(browser) {
  await scenario(browser,{hash:"#/gallery",motion:true,guest:true},async({page})=>{
    await page.evaluate(()=>{
      const host=document.createElement("div");
      host.id="coast-test";
      host.style.cssText="position:fixed;top:0;left:0;width:806px;height:308px";
      document.body.append(host);
      window.temple.set({hour:15.6,quality:"balanced",scenery:"still"});
      window.temple.home(host,{centered:true});
    });
    const canvas=page.locator("#coast-test canvas.ready");
    await canvas.waitFor({timeout:40000});
    const {jump,water,alpha}=await canvas.evaluate(async canvas=>{
      const gl=canvas.getContext("webgl2"), pending=[];
      const read=(x,y,w,h)=>{
        const pixels=new Uint8Array(w*h*4);
        gl.readPixels(x,canvas.height-y-h,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        return pixels;
      };
      const change=(a,b)=>a.reduce((sum,v,j)=>sum+Math.abs(v-b[j]),0)/a.length;
      // Step at a fixed cadence and sample before the compositor clears WebGL.
      await new Promise(requestAnimationFrame);
      const raf=window.requestAnimationFrame;
      window.requestAnimationFrame=draw=>pending.push(draw);
      let jump=0, water=0, alpha=255, previous;
      try {
        window.temple.set({scenery:"moving"});
        for(let i=0;i<8;i++) {
          pending.splice(0).forEach(draw=>draw(1000+i*34));
          const ceiling=read(495,95,25,8), sea=read(253,195,24,12);
          // The sky meets the sea at 53.3% of this view's height.
          const horizon=read(0,161,canvas.width,6);
          for(let j=3;j<horizon.length;j+=4)alpha=Math.min(alpha,horizon[j]);
          if(previous) {
            jump=Math.max(jump,change(ceiling,previous.ceiling));
            water+=change(sea,previous.sea);
          }
          previous={ceiling,sea};
        }
      } finally {window.requestAnimationFrame=raf;}
      return {jump,water,alpha};
    });
    assert.ok(water>1,"The water must move between samples");
    assert.ok(jump<8,"Ceiling brightness jumped by "+jump);
    assert.ok(alpha>=250,"Transparent seam at the horizon: "+alpha);
  });
}

// One lost request used to leave the still poster in place until a restart.
// A longer interruption shows the poster, and opening Coast again recovers.
async function recovery(browser) {
  await scenario(browser,{hash:"#/library",guest:true,player:false},async({page})=>{
    const asked={};
    let offline=true;
    await page.route(/\/(muse-lite\.glb|marble-nor\.jpg|sandstone-diff\.jpg)$/,route=>{
      const name=route.request().url().split("/").at(-1);
      asked[name]=(asked[name]||0)+1;
      const lost=name==="sandstone-diff.jpg" ? offline : asked[name]===1;
      return lost ? route.abort("connectionreset") : route.fallback();
    });
    await page.evaluate(()=>{
      const host=document.createElement("div");
      host.id="coast-test";
      host.style.cssText="position:fixed;top:0;left:0;width:560px;height:220px";
      document.body.append(host);
      window.temple.set({hour:15.6,quality:"low",scenery:"still"});
      window.temple.home(host,{centered:true});
    });
    await page.locator("#coast-test[data-fallback]").waitFor({state:"attached",timeout:40000});
    assert.deepEqual(asked,{"muse-lite.glb":2,"marble-nor.jpg":2,"sandstone-diff.jpg":4});
    offline=false;
    await page.evaluate(()=>window.temple.home($("coast-test"),{centered:true}));
    await page.locator("#coast-test:not([data-fallback]) canvas.ready").waitFor({timeout:40000});
    assert.deepEqual(asked,{"muse-lite.glb":2,"marble-nor.jpg":2,"sandstone-diff.jpg":5});
  });
}

// Optional real WebGL regression. Releasing the GPU context alone can leave a
// gallery renderer referenced by the disposal listeners on shared geometries.
async function renderers(browser) {
  await scenario(browser,{hash:"#/home",quality:"low"},async({page,context})=>{
    page.setDefaultTimeout(40000);
    const cdp=await context.newCDPSession(page);
    await page.evaluate(()=>{
      const original=HTMLCanvasElement.prototype.getContext, seen=new WeakSet();
      window.contextRefs=[];
      HTMLCanvasElement.prototype.getContext=function(type,options){
        const gl=original.call(this,type,options);
        if(type==="webgl2" && gl && !seen.has(gl)) {
          seen.add(gl);
          contextRefs.push(new WeakRef(gl));
        }
        return gl;
      };
      state.settings.scenery="still";
      settingsApply();
    });
    await page.locator("#vista canvas.ready").waitFor();
    await page.locator("#niche canvas.ready").waitFor();
    for(let i=0;i<4;i++) {
      await page.evaluate(()=>go("now"));
      for(const mode of ["deck","temple","coast","lyrics"]) {
        await tab(page,mode).click();
        await page.locator(mode==="lyrics"?"#now-lyrics .verse-scroll":"#front canvas.ready").waitFor();
      }
      await page.evaluate(()=>go("gallery"));
      await page.locator("#gallery.rendered canvas").waitFor();
      await page.evaluate(()=>go("home"));
      await page.locator("#vista canvas.ready").waitFor();
    }
    await cdp.send("HeapProfiler.collectGarbage");
    await page.evaluate(()=>new Promise(requestAnimationFrame));
    await cdp.send("HeapProfiler.collectGarbage");
    const stats=await page.evaluate(()=>{
      const live=contextRefs.map(ref=>ref.deref()).filter(Boolean);
      return [contextRefs.length,live.length,live.filter(gl=>!gl.isContextLost()).length];
    });
    assert.deepEqual(stats,[8,4,4]);

    // Changing the light invalidates every scene. Only the visible phone
    // panel should draw, even though their layout rectangles all overlap.
    await page.setViewportSize({width:390,height:840});
    const drawn=await page.evaluate(async()=>{
      const gl=WebGL2RenderingContext.prototype, draw=gl.drawElements;
      const ids=new Set(), frames=[];
      gl.drawElements=function(...args){
        ids.add(this.canvas.parentElement?.id);
        return draw.call(this,...args);
      };
      const settle=async()=>{
        for(let j=0;j<4;j++)await new Promise(requestAnimationFrame);
      };
      for(const view of ["stage","dj","crate","stage"]) {
        setView(view);
        await settle();
        ids.clear();
        window.temple.set({hour:10+frames.length});
        await settle();
        frames.push([...ids]);
      }
      return frames;
    });
    assert.deepEqual(drawn,[["vista"],["niche"],[],["vista"]]);
  });
}

(async()=>{
  const browser=await launch();
  try {
    const cases=[discovery,modes,focus,phone,empty,posters];
    if(process.env.MORESIC_TEST_SCENES==="1")cases.push(coast,recovery,renderers);
    // Name cases on the command line to run a part of the suite.
    const names=process.argv.slice(2);
    for(const name of names)assert.ok(cases.some(run=>run.name===name),"Unknown case "+name);
    for(const run of cases) {
      if(names.length && !names.includes(run.name))continue;
      await run(browser);console.log(run.name+" passed");
    }
  } finally {
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
