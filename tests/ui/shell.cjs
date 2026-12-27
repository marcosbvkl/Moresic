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
    await page.locator("#art-use").click();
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
    await viewer.press("ArrowRight");
    await viewer.press("+");
    await viewer.press("Home");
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
(async()=>{
  const browser=await launch();
  try{
    for(const f of [home,dj,posters,gallery]) {
      if(process.argv.length===2||process.argv.includes(f.name)){await f(browser);console.log("Passed",f.name);}
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
