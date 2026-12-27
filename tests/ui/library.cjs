/* Device-only saves and the real UI with playback, network and disk writes intercepted. */
const {launch,fixture,songs}=require("./fixture.cjs");
const assert=require("node:assert/strict");
const dialogOK="#dialog [value=yes]";
async function scenario(browser,config,test) {
  const app=await fixture(browser,{player:true,...config});
  try {await test(app);assert.deepEqual(app.errors,[]);}
  finally {await app.context.close();}
}
async function queues(browser) {
  await scenario(browser,{hash:"#/saved/queues"},async({page,collection})=>{
    await page.locator("#save-here").click();
    await page.locator("#dialog input[name=name]").fill("Late train");
    await page.locator(dialogOK).click();
    await page.locator(".resume-saved").waitFor();
    assert.equal(collection.session[0].name,"Late train");
    assert.equal(collection.session[0].size,8);
    assert.equal(collection.session[0].position,88);
    await page.evaluate(()=>{clearQueue();setShuffle(true);seek(12);});
    await page.locator(".resume-saved").click();
    await page.waitForFunction(()=>player.playing && !player.waiting && player.queue.length===8);
    assert.deepEqual(await page.evaluate(()=>[player.time,player.at,player.shuffle,player.queue.map(t=>t.videoId)]),[88,0,false,songs.slice(0,8).map(t=>t.videoId)]);
    await page.locator("[data-actions]").click();
    await page.locator("#menu button").filter({hasText:"Rename queue"}).click();
    await page.locator("#dialog input[name=name]").fill("First light");
    await page.locator(dialogOK).click();
    await page.getByText("First light",{exact:true}).first().waitFor();
    await page.locator("[data-actions]").click();
    await page.locator("#menu button").filter({hasText:"Delete saved queue"}).click();
    await page.locator(dialogOK).click();
    await page.locator(".saved-empty").waitFor();
    assert.equal(collection.session.length,0);
    assert.equal(await page.evaluate(()=>player.queue.length),8);
  });
}
async function moments(browser) {
  await scenario(browser,{width:375,height:812},async({page,collection})=>{
    await page.keyboard.press("b");
    await page.locator("#dialog input[name=name]").fill("First refrain");
    await page.locator(dialogOK).click();
    await page.locator("#dialog").waitFor({state:"hidden"});
    await page.evaluate(()=>{seek(11);go("saved","moments");});
    await page.locator(".resume-saved").click();
    await page.waitForFunction(()=>player.playing&&!player.waiting);
    assert.equal(collection.moment[0].position,88);
    assert.deepEqual(await page.evaluate(()=>[now().videoId,player.time,player.queue.length]),[songs[0].videoId,88,1]);
    await page.keyboard.press("Shift+b");
    await page.waitForFunction(()=>isLater(now().videoId));
    assert.equal(collection.later.length,1);
    await page.evaluate(()=>go("saved"));
    await page.locator("#later-filter").fill("nonsense");
    assert.equal(await page.locator("#later-play").isDisabled(),true);
    await page.locator("#later-filter").fill('artist:Aster');
    assert.equal(await page.locator("#later-play").isDisabled(),false);
    await page.locator("#later-play").click();
    assert.equal(await page.evaluate(()=>player.source),"Listen later");
    await page.keyboard.press("Shift+b");
    await page.locator(".saved-empty").waitFor();
    assert.equal(collection.later.length,0);
  });
}
async function multi(browser) {
  await scenario(browser,{},async({page,collection})=>{
    await page.evaluate(async()=>{await saveForLater([player.queue[3],player.queue[0],player.queue[3]]);go("saved");});
    await page.locator("#saved-tracks").waitFor();
    assert.deepEqual(collection.later.map(r=>r.id),[songs[3].videoId,songs[0].videoId]);
    await page.locator("#later-play").click();
    assert.deepEqual(await page.evaluate(()=>player.queue.map(t=>t.videoId)),[songs[3].videoId,songs[0].videoId]);
    await page.evaluate(async()=>{await pinLocally({id:"PL3"});});
    assert.equal(collection.pin[0].id,"PL3");
    await page.evaluate(async()=>{await pinLocally({id:"PL3"});});
    assert.equal(collection.pin.length,0);
    await page.reload();
    await page.locator("#saved-tracks").waitFor();
    assert.deepEqual(await page.evaluate(()=>state.list.tracks.map(t=>t.videoId)),[songs[3].videoId,songs[0].videoId]);
  });
}
async function playback(browser) {
  await scenario(browser,{},async({page})=>{
    const query=selector=>page.locator(selector);
    await query("#seek").press("ArrowLeft");
    assert.equal(await page.evaluate(()=>player.time),83);
    await page.evaluate(()=>{loopMoment();seek(90);loopMoment();});
    assert.deepEqual(await page.evaluate(()=>[player.loop,player.time]),[{start:83,end:90},83]);
    await query("#b-play").click();
    await page.waitForFunction(()=>player.playing && !player.waiting);
    await page.evaluate(()=>{loopMoment();seek(97);loopMoment();reel().at=105;});
    await page.waitForFunction(()=>player.loop?.end===97 && player.time===83);
    await page.evaluate(()=>seek(145));
    assert.equal(await page.evaluate(()=>player.loop),null);
    await page.evaluate(()=>{setSpeed(1.25);setSleepAfter(true);});
    await page.evaluate(()=>songEnded());
    assert.deepEqual(await page.evaluate(()=>[player.playing,player.at,player.speed]),[false,0,1.25]);
    await page.evaluate(()=>remember(true));
    await page.reload();
    await query("#doors").waitFor({state:"detached"});
    assert.equal(await page.evaluate(()=>player.speed),1.25);
  });
}
(async()=>{
  const browser=await launch();
  try {
    for(const test of [queues,moments,multi,playback]) {
      if(process.argv.length===2 || process.argv.includes(test.name)){await test(browser);console.log("Passed",test.name);}
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
