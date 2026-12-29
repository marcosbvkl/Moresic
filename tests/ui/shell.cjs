const assert=require("node:assert/strict");
const {launch,fixture,songs}=require("./fixture.cjs");
async function scenario(browser,options,test){
  const app=await fixture(browser,{player:true,...options});
  try{await test(app);assert.deepEqual(app.errors,[]);}
  finally {await app.context.close();}
}
async function home(browser) {
  await scenario(browser,{scenery:"off"},async({page,requests})=>{
    await page.locator(".shelf .sleeve").first().waitFor({state:"attached"});
    const root=page.locator("html");
    assert.equal(await root.getAttribute("data-player"),"marble");
    assert.equal(await root.getAttribute("data-surface"),"marble");
    await page.locator("#classic-time").waitFor();
    assert.match(await page.locator("#player").evaluate(el=>getComputedStyle(el).backgroundImage),/carrara/);
    for(const width of [320,390,540,723,899,900,901,968,1100,1280,1440,1776,2400]) {
      await page.setViewportSize({width,height:width<420?724:850});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      const issues=await page.evaluate(()=>{
        const answer=[];
        for(const selector of ['#mix-actions button','#sunlight','.station-tile>a','#b-play','#b-next','#b-prev']){
          for(const el of document.querySelectorAll(selector)){
            const box=el.getBoundingClientRect(), x=box.left+box.width/2,y=box.top+box.height/2;
            if(!box.width || !box.height){answer.push([selector,"hidden"]);continue;}
            if(el.closest(".station-tile")&&y>document.getElementById("stage").getBoundingClientRect().bottom)continue;
            const target=document.elementFromPoint(x,y);
            if(!el.contains(target))answer.push([selector,"covered",target?.outerHTML.slice(0,64)]);
          }
        }
        for(const tile of document.querySelectorAll("#home-shelves .sleeve")){
          if(tile.getBoundingClientRect().top<$("home-shelves").getBoundingClientRect().top-5)answer.push(["sleeve out of bounds"]);
        }
        return answer;
      });
      assert.deepEqual(issues,[],"Home at "+width+": "+JSON.stringify(issues));
    }
    await page.locator("#ambience").click();
    await page.locator("#menu button").filter({hasText:"Studio"}).first().click();
    await page.waitForFunction(()=>rootEl.dataset.surface==="studio");
    assert.equal(await root.getAttribute("data-player"),"studio");
    await page.locator("#ambience").click();
    await page.locator("#menu button").filter({hasText:"Player bar"}).click();
    await page.locator("#menu button").filter({hasText:"Greek key"}).click();
    await page.waitForFunction(()=>rootEl.dataset.player==="marble");
    assert.equal(await root.getAttribute("data-surface"),"studio");
    await page.keyboard.press("Control+j");
    await page.locator("#command-q").fill("Sculpture");
    await page.locator("#command-q").press("Enter");
    await page.locator("#gallery").waitFor();
    await page.locator("#gallery-close").click();
    await page.locator("#vista").waitFor();
    assert.ok(requests.some(r=>r.name==="settings"&&r.args.name==="player_style"));
  });
}
async function sidebar(browser) {
  await scenario(browser,{width:1440,height:850,hash:"#/library/playlists"},async({page})=>{
    const left=page.locator("#nav-resizer"),right=page.locator("#resizer");
    const width=grip=>grip.evaluate(el=>+el.getAttribute("aria-valuenow"));
    const initial=await width(left), time=await page.evaluate(()=>player.time);
    await left.press("ArrowRight");
    assert.equal(await width(left),initial+16);
    await right.press("ArrowLeft");
    assert.equal(await width(right),Math.round(1440*.24)+16);
    assert.equal(await page.evaluate(()=>player.time),time,"Resizing should not seek");
    const box=await left.boundingBox();
    await page.mouse.move(box.x+5,box.y+80);
    await page.mouse.down();
    await page.mouse.move(box.x+75,box.y+80,{steps:4});
    await page.mouse.up();
    await page.waitForFunction(w=>+$("nav-resizer").getAttribute("aria-valuenow")===w,initial+86);
    await page.reload();
    await page.waitForFunction(()=>!!state.status);
    assert.equal(await width(left),initial+86);
    await page.locator("#toggle-nav").click();
    assert.equal(await page.locator("html").getAttribute("data-rail"),"narrow");
    assert.ok(await page.locator("#toggle-nav").evaluate(el=>getComputedStyle(el).opacity==="1"));
    const labels=()=>page.locator("#places a").evaluateAll(links=>links.map(a=>a.innerText.trim()));
    assert.deepEqual(await labels(),["Home","Discover","Daily mix","Library","Listen later","Stats","Acoustics","Tools"]);
    await page.locator("#toggle-nav").click();
    assert.equal(await width(left),initial+86);
    await left.press("Enter");
    await right.dblclick();
    assert.equal(await width(left),initial);
    assert.equal(await width(right),Math.round(1440*.24));
    await left.press("End");
    await right.press("End");
    await page.setViewportSize({width:901,height:650});
    await page.evaluate(()=>setDock(true));
    await page.waitForFunction(()=>+$("nav-resizer").getAttribute("aria-valuemax")===232);
    await left.press("End");
    assert.ok(await page.locator("#stage").evaluate(el=>el.clientWidth>=320));
    await left.press("Home");
    assert.equal(await width(left),136);
    await page.setViewportSize({width:390,height:780});
    await page.locator("#tabs [data-to=crate]").click();
    assert.ok(await left.isHidden() && await right.isHidden());
    assert.equal((await labels())[5],"Listening stats");
  });
}
async function dj(browser) {
  await scenario(browser,{},async({page,requests})=>{
    await page.locator(".ideas button").first().click();
    assert.match(await page.locator("#input").inputValue(),new RegExp(songs[0].title));
    assert.equal(await page.evaluate(()=>document.activeElement===input),true);
    assert.ok(!requests.some(r=>r.name==="chat"));
  });
  await scenario(browser,{player:false,guest:true,width:390,height:844},async({page,requests})=>{
    await page.locator("#tabs [data-to=dj]").click();
    assert.ok(await page.locator("#input").isHidden());
    await page.locator("[data-local-dj=similar]").click();
    await page.locator("#blend-query").fill("Aster");
    await page.locator("#blend-options [data-add-seed]").first().click();
    await page.waitForFunction(()=>state.page.name==="explore"&&document.body.dataset.view==="stage");
    assert.ok(!requests.some(r=>r.name==="chat"));
  });
}
async function posters(browser) {
  await scenario(browser,{scenery:"off",width:375,height:812},async({page})=>{
    for(const [phase,label,path] of [["dawn","Sunrise","-dawn"],["noon","Midday","-noon"],["night","Moonlight","-night"],["gold","Golden hour",""]]) {
      await page.locator("#sunlight").click();
      await page.locator("#menu button").filter({hasText:label}).click();
      await page.waitForFunction(phase=>document.documentElement.dataset.skyPhase===phase,phase);
      const poster=await page.locator("#vista").evaluate(el=>getComputedStyle(el).backgroundImage);
      assert.ok(poster.includes("vista-mobile"+path+".webp"),poster);
    }
    await page.evaluate(()=>go("gallery"));
    await page.locator(".gallery.static-art").waitFor();
    await page.locator("[data-object=bust]").click();
    await page.locator("[data-metal=silver]").click();
    assert.equal(await page.evaluate(()=>portraitOptions().model),"apollo");
    assert.match(await page.locator("#art-use").innerText(),/Use as my DJ/);
    await page.locator("#art-use").click();
    assert.match(await page.locator("#art-use").innerText(),/Current DJ/);
    assert.ok(await page.locator("#art-use").isDisabled());
    assert.equal(await page.locator("#exhibit-object canvas").count(),0);
    assert.equal(await page.evaluate(()=>portraitOptions().finish),"silver");
    await page.locator("[data-object=muse]").click();
    assert.ok(await page.locator("#art-use").isHidden());
    await page.reload();
    await page.waitForFunction(()=>document.querySelector("#gallery")?.dataset.object==="bust");
    assert.match(await page.locator("#niche").evaluate(el=>el.style.getPropertyValue("--dj-still")),/gallery-bust-silver/);
  });
}
async function gallery(browser) {
  await scenario(browser,{hash:"#/gallery",scenery:"still"},async({page})=>{
    await page.locator(".gallery.rendered").waitFor({timeout:17000});
    const viewer=page.locator("#exhibit-object");
    const time=await page.evaluate(()=>player.time);
    assert.ok(await page.locator("#art-reduce").isChecked());
    assert.ok(await page.locator("[data-cam=spin]").isDisabled());
    await viewer.press("Space");
    assert.equal(await page.locator("[data-cam=spin]").getAttribute("aria-pressed"),"false");
    await viewer.press("ArrowRight");
    assert.match(await page.locator("#art-position").textContent(),/Turn 18°/);
    await viewer.press("+");
    assert.match(await page.locator("#art-position").textContent(),/zoom 132%/);
    await viewer.press("Shift+ArrowLeft");
    await viewer.press("Home");
    assert.match(await page.locator("#art-position").textContent(),/Turn 0°.*zoom 100%/);
    assert.equal(await page.evaluate(()=>player.time),time);
    assert.equal(await page.evaluate(()=>player.playing),false);
    await viewer.press("?");
    await page.getByRole("dialog",{name:"Viewer keyboard shortcuts"}).waitFor();
    await page.keyboard.press("Escape");
    await viewer.press("f");
    assert.ok(await page.locator(".gallery-info").isHidden());
    await page.keyboard.press("Escape");
    await page.locator("[data-cam=expand]").click();
    assert.ok(await page.locator(".gallery-info").isHidden());
    await page.keyboard.press("Escape");
    await page.locator(".gallery-info").waitFor();
    await page.locator("[data-illuminate=nocturne]").click();
    await page.locator("#art-angle").press("Home");
    assert.equal(await page.locator("#art-degrees").textContent(),"-140°");
    for(const key of ["muse","bust","apollo","bust"]){
      await page.locator('[data-object="'+key+'"]').click();
      await page.waitForFunction(key=>$("gallery").dataset.object===key && !document.querySelector("#art-hint").textContent.includes("Opening"),key);
      assert.equal(await viewer.locator("canvas").count(),1);
    }
    await page.locator("#art-phones").uncheck();
    await page.locator("#art-use").click();
    assert.equal(await page.evaluate(()=>portraitOptions().headphones),false);
    await page.locator("#gallery-close").click();
    await page.waitForFunction(()=>!galleryView&&!!$("vista"));
  });
}
async function reducedMotion(browser) {
  await scenario(browser,{hash:"#/gallery",scenery:"moving",motion:true,quality:"low"},async({page})=>{
    await page.locator(".gallery.rendered").waitFor({timeout:25000});
    const viewer=page.locator("#exhibit-object"), spin=page.locator("[data-cam=spin]"), reduce=page.locator("#art-reduce");
    await page.locator("[data-metal=silver]").click();
    await viewer.press("Space");
    assert.equal(await spin.getAttribute("aria-pressed"),"true");
    await page.emulateMedia({reducedMotion:"reduce"});
    await page.waitForFunction(()=>$("art-reduce").disabled);
    assert.equal(await spin.getAttribute("aria-pressed"),"false");
    assert.ok(await spin.isDisabled());
    await page.emulateMedia({reducedMotion:"no-preference"});
    await spin.click();
    assert.equal(await spin.getAttribute("aria-pressed"),"true");
    await reduce.check();
    assert.ok(await spin.isDisabled());
    assert.equal(await spin.getAttribute("aria-pressed"),"false");
    assert.equal(await page.locator("#gallery").getAttribute("data-finish"),"silver");
    assert.equal(await page.evaluate(()=>portraitOptions().finish),"gold");
    await page.reload();
    await page.locator(".gallery.rendered").waitFor({timeout:25000});
    assert.ok(await reduce.isChecked());
    await reduce.uncheck();
    await page.locator("[data-metal=bronze]").click();
    await page.evaluate(()=>change("scenery","still"));
    assert.ok(await reduce.isChecked() && await spin.isDisabled());
    assert.equal(await page.locator("#gallery").getAttribute("data-finish"),"bronze");
    await page.evaluate(()=>change("scenery","off"));
    await page.locator(".gallery.static-art").waitFor();
    assert.ok(await page.locator("#art-controls").isHidden());
    assert.equal(await viewer.locator("canvas").count(),0);
    assert.equal(await page.locator("#gallery").getAttribute("data-finish"),"bronze");
    await page.locator("#art-enable").click();
    await page.locator(".gallery.rendered").waitFor({timeout:25000});
    assert.equal(await page.locator("#gallery").getAttribute("data-finish"),"bronze");
    assert.equal(await page.evaluate(()=>portraitOptions().finish),"gold");
    await page.locator("#art-use").click();
    assert.match(await page.locator("#art-use").innerText(),/Current DJ/);
    assert.equal(await page.evaluate(()=>portraitOptions().finish),"bronze");
  });
}
(async()=>{
  const browser=await launch();
  try{
    for(const f of [home,sidebar,dj,posters,gallery,reducedMotion]) {
      if(process.argv.length===2||process.argv.includes(f.name)){await f(browser);console.log("Passed",f.name);}
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
