/* node tests/ui/panels.cjs. All player events, lyrics and metadata are synthetic. */
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {fixture,launch,root,songs}=require("./fixture.cjs");
const artifacts=path.join(root,"build","qa","panels");
const display=(page,name)=>page.evaluate(name=>showPanel(name),name);

async function inspect(page,name,shot=name) {
  const el=page.locator("#p-"+name);
  const overflow=await el.evaluate(host=>[host,...host.querySelectorAll(".q-tools,.q-head,.q-song,.verse-head,.verse-scroll,.related-tools,.related-row")]
    .filter(node=>node.clientWidth && node.scrollWidth>node.clientWidth+2).map(n=>[n.className,n.scrollWidth,n.clientWidth]));
  assert.deepEqual(overflow,[]);
  if (process.env.MORESIC_PANELS_ARTIFACTS) {
    fs.mkdirSync(artifacts,{recursive:true});
    await el.screenshot({path:path.join(artifacts,shot+".png")});
  }
  if (!await page.evaluate(()=>!!window.axe)) await page.addScriptTag({path:path.join(root,"build","qa","node_modules","axe-core","axe.min.js")});
  const issues=await page.evaluate(async name=>{
    const result=await axe.run("#p-"+name,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa"]}});
    return result.violations.map(v=>[v.id,v.nodes.slice(0,3).map(n=>[n.target,n.failureSummary])]);
  },name);
  assert.deepEqual(issues,[]);
}

async function queue(browser) {
  const {page,context,errors,settings}=await fixture(browser,{player:true});
  const find=s=>page.locator(s), click=name=>find(`#p-queue [data-q="${name}"]`).click();
  const ids=()=>page.evaluate(()=>player.queue.map(t=>t.videoId));
  try {
    await display(page,"queue");
    await inspect(page,"queue");
    const initial=await ids();
    assert.equal(await find("#q-count").textContent(),"7 songs · 23:20");
    await click("save");
    await find("#dialog input[name=name]").waitFor();
    assert.match(await find("#dialog").innerText(),/including your place/);
    await find("#dialog [data-no]").click();
    await click("blend");
    await find("#blend-basket button").first().waitFor();
    assert.equal(await find("#blend-basket button").count(),4);
    await find("#dialog [data-no]").click();
    await click("auto");
    await page.waitForSelector('[data-q="auto"][aria-checked=true]');
    assert.equal(settings.autoplay,true);
    await page.evaluate(()=>{player.queue.at(-1).auto=true;queueChanged();});
    await click("auto");
    await page.waitForSelector('[data-q="auto"][aria-checked=false]');
    assert.equal(settings.autoplay,false);
    assert.equal((await ids()).length,7);
    await click("undo");
    assert.deepEqual(await ids(),initial);
    await page.evaluate(()=>{
      const original=onQueueMixChange;
      window.mixChangeCount=0;
      onQueueMixChange=()=>{++window.mixChangeCount;original();};
    });
    await find('[data-at="2"] button.t').press("Alt+ArrowUp");
    assert.equal(await page.evaluate(()=>window.mixChangeCount),1);
    assert.equal((await ids())[1],initial[2]);
    await page.keyboard.press("Delete");
    assert.equal((await ids()).length,7);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    assert.deepEqual(await ids(),initial);
    const row=n=>find(`#q-rows [data-at="${n}"]`);
    await row(2).dragTo(row(4),{targetPosition:{x:18,y:48}});
    assert.equal((await ids())[4],initial[2]);
    await click("undo");
    assert.deepEqual(await ids(),initial);
    await page.evaluate(()=>{player.queue.push(queued(now()),queued(player.queue[3]));queueChanged();});
    await click("actions");
    await page.getByRole("menuitem",{name:"Remove upcoming duplicates"}).click();
    assert.deepEqual(await ids(),initial);
    await click("undo");
    assert.equal((await ids()).length,10);
    await page.evaluate(()=>{
      const base=player.queue[0];
      player.queue=Array.from({length:1207},(_,i)=>queued({...base,title:"Title "+i,videoId:"test"+i,
        ...(i===1199?{title:"Maré Alta",artists:"Café Azul"}:{}),...(i===1206?{duration:"",seconds:0}:{})}));
      player.at=810;queueChanged();
    });
    assert.equal(await find("#q-rows .q-song").count(),50);
    assert.equal(await find("#q-rows .now").getAttribute("data-at"),"810");
    assert.match(await find("#q-count").textContent(),/396 songs · 21:56:40\+/);
    await click("next");
    assert.equal(await find("#q-rows .q-song").first().getAttribute("data-at"),"850");
    await find("#q-filter").fill("artist:cafe mare");
    assert.equal(await find("#q-rows .q-song").count(),1);
    assert.equal(await find("#q-rows button.t").textContent(),"Maré Alta");
    await find("#q-filter").press("Escape");
    await click("current");
    await page.keyboard.press("End");
    assert.equal(await page.evaluate(()=>document.activeElement.closest("[data-at]").dataset.at),"1206");
    await click("actions");
    await page.getByRole("menuitem",{name:"Clear upcoming songs"}).click();
    assert.equal((await ids()).length,811);
    await click("undo");
    assert.equal((await ids()).length,1207);
    await page.evaluate(()=>enqueue([player.queue[0]]));
    assert.equal(await find('[data-q="undo"]').isDisabled(),true);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}

async function lyrics(browser) {
  let release;
  const late=new Promise(done=>{release=done;});
  const {page,context,errors,requests}=await fixture(browser,{player:true,override:async(name,args)=>{
    if(name!=="get_lyrics") return;
    if(args.video_id===songs[0].videoId) {await late;return {timed:[],text:"Stale reply"};}
    if(args.video_id===songs[2].videoId) return {timed:[],text:"Plain example\n<test>",source:"Mock source"};
    if(args.video_id===songs[3].videoId) return {timed:[],text:""};
    return {timed:Array.from({length:80},(_,i)=>({t:i*2,text:"Synthetic line "+(i+1)})),source:"Mock source"};
  }});
  try {
    await display(page,"lyrics");
    await page.locator("#p-lyrics .pane-loading").waitFor();
    await page.evaluate(()=>{player.at=1;player.time=60;songChanged();});
    await page.locator("#p-lyrics [data-t='60'].sung").waitFor();
    release();
    await page.evaluate(()=>go("now"));
    await page.locator('[data-now-mode="lyrics"]').click();
    await page.locator("#now-lyrics [data-t='60'].sung").waitFor();
    await page.locator("#p-queue").waitFor();
    assert.equal(await page.locator("#tab-queue").getAttribute("aria-selected"),"true");
    assert.ok(await page.locator("#p-lyrics").isHidden());
    // The listener can still opt into both views with independent scroll positions.
    await page.locator("#tab-lyrics").click();
    assert.equal(requests.filter(r=>r.name==="get_lyrics").length,2);
    assert.doesNotMatch(await page.locator("#p-lyrics").innerText(),/Stale reply/);
    await inspect(page,"lyrics");
    const dock=page.locator("#p-lyrics .verse-scroll"), follow=page.locator("#p-lyrics .verse-follow");
    assert.ok(await dock.evaluate(el=>el.scrollTop)>0);
    await dock.dispatchEvent("wheel",{deltaY:-80});
    await dock.evaluate(el=>el.scrollTop=10);
    await page.evaluate(()=>seek(120));
    assert.equal(await dock.evaluate(el=>el.scrollTop),10);
    assert.equal(await follow.getAttribute("aria-pressed"),"false");
    assert.equal(await page.locator("#now-lyrics [aria-current]").getAttribute("data-t"),"120");
    assert.equal(await page.locator("#now-lyrics .verse-follow").getAttribute("aria-pressed"),"true");
    await follow.click();
    assert.ok(await dock.evaluate(el=>el.scrollTop)>1000);
    await page.locator("#p-lyrics [data-t='120']").press("ArrowDown");
    assert.equal(await follow.getAttribute("aria-pressed"),"false");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(()=>player.time),122);
    assert.equal(await follow.getAttribute("aria-pressed"),"true");
    await page.locator("#p-lyrics [data-t='110']").click();
    assert.equal(await page.evaluate(()=>player.time),110);
    assert.equal(await page.evaluate(()=>player.playing),false);
    await page.locator("#p-lyrics .verse-font").click();
    assert.equal(await page.locator("#now-lyrics .verse-font").getAttribute("aria-pressed"),"true");
    await page.evaluate(()=>{player.at=2;songChanged();});
    await page.locator("#p-lyrics .words.plain").waitFor();
    assert.match(await page.locator("#p-lyrics").innerText(),/<test>/);
    assert.equal(await page.locator("#p-lyrics .verse-follow").count(),0);
    await page.evaluate(()=>{player.at=3;songChanged();});
    await page.locator("#p-lyrics .pane-empty").waitFor();
    assert.deepEqual(errors,[]);
  } finally {release();await context.close();}
}

async function related(browser) {
  let release;
  const late=new Promise(done=>{release=done;});
  const {page,context,errors}=await fixture(browser,{player:true,override:async(name,args)=>{
    if(name!=="get_related") return;
    if(args.video_id===songs[0].videoId) {await late;return {shelves:[{title:"Old",items:[songs[28]]}]};}
    return {shelves:[{title:"Songs",items:[songs[1],songs[4],songs[8],songs[8],songs[9],songs[10],{...songs[11],like:"DISLIKE"}]},
      {title:"Artists",items:[{title:"Mock artist",kind:"artist",id:"artist1"}]}]};
  }});
  try {
    await display(page,"related");
    await page.locator("#p-related .pane-loading").waitFor();
    await page.evaluate(()=>{player.at=1;songChanged();});
    await page.locator("#p-related .related-row").first().waitFor();
    release();
    assert.equal(await page.locator("#p-related .related-row").count(),4);
    await inspect(page,"related");
    await page.locator("#p-related [data-add]:enabled").first().click();
    await page.locator("#p-related [data-related=queue]").click();
    assert.equal(await page.evaluate(()=>player.queue.length),11);
    assert.equal(await page.locator("#p-related [data-related=queue]").isDisabled(),true);
    assert.equal(await page.locator("#p-related h2").first().textContent(),songs[1].title);
    await page.evaluate(artist=>{
      mixState.artists=[artist];notifyRecommendations("hide_artist","",artist);
    },songs[9].people[0]);
    assert.equal(await page.locator("#p-related .related-row").count(),3);
    assert.deepEqual(errors,[]);
  } finally {release();await context.close();}
}

async function switching(browser) {
  let answer, release, relatedCalls=0, settingsCall=false;
  const first=new Promise(done=>{answer=done;}), saved=new Promise(done=>{release=done;});
  const {page,context,errors}=await fixture(browser,{player:true,autoplay:true,override:async(name,args,settings)=>{
    if(name==="settings" && args.name==="autoplay") {
      settingsCall=true;
      await saved;
      settings.autoplay=args.value;
      return settings;
    }
    if(name!=="get_related") return;
    if(++relatedCalls===1) {
      await first;
      return {shelves:[{title:"Old",items:[songs[18]]}]};
    }
    return {shelves:[{title:"New",items:[songs[22]]}]};
  }});
  try {
    await display(page,"related");
    await page.locator("#p-related .pane-loading").waitFor();
    await page.evaluate(()=>{collectionState.profile="different";forgetMix();});
    await page.locator("#p-related .related-row").waitFor();
    answer();
    await page.waitForLoadState("networkidle");
    assert.equal(await page.locator("#p-related .related-row button.t").innerText(),songs[22].title);
    await display(page,"queue");
    await page.locator("#p-queue [data-q=auto]").click();
    await page.evaluate(()=>{
      // A different queue arrives while the previous queue's setting is in flight.
      player.queue=player.queue.slice(3,6).map(queued);player.at=0;player.queue.at(-1).auto=true;songChanged();
    });
    release();
    await page.locator("#p-queue [data-q=auto][aria-checked=false]").waitFor();
    assert.ok(settingsCall);
    assert.equal(await page.evaluate(()=>player.queue.length),3);
    assert.deepEqual(errors,[]);
  } finally {answer();release();await context.close();}
}

async function mobile(browser) {
  const {page,context,errors}=await fixture(browser,{player:true,night:true,width:320,height:640});
  try {
    for(const name of ["queue","lyrics","related"]) {
      await display(page,name);
      await page.locator(`#p-${name} .pane-loading`).waitFor({state:"detached"});
      await inspect(page,name,name+"-mobile");
    }
    await page.evaluate(()=>{stop();showPanel("queue");});
    await page.locator("#p-queue .pane-empty").waitFor();
    await inspect(page,"queue","empty");
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}

(async()=>{
  const browser=await launch();
  try {
    for(const test of [queue,lyrics,related,switching,mobile]) {await test(browser);console.log(test.name+" passed");}
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
