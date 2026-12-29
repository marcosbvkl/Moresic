/* Synthetic player events. The fixture intercepts requests and blocks third-party traffic. */
const assert=require("node:assert/strict");
const {fixture,launch,songs}=require("./fixture.cjs");
const hero=page=>page.locator('.discovery-hero [data-find="play"]');
const playing=(page,id)=>page.waitForFunction(id=>now()?.videoId===id && player.playing && !player.waiting,id);
const bodyFor=(requests,name)=>requests.filter(r=>r.name===name).map(r=>r.args);
/* A beacon leaves after the page already counts as idle. Wait for the last one, then a little longer for any that should not come. */
async function arrived(page,requests,name,count) {
  for(let i=0;i<250 && bodyFor(requests,name).length<count;i++) await page.waitForTimeout(20);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(150);
}

async function lateStation(browser) {
  let release;
  const late=new Promise(done=>{release=done;});
  const {page,context,errors}=await fixture(browser,{hash:"#/explore",guest:true,override(name,args) {
    if(name==="get_discovery") return args.local_only ? {tracks:[songs[0]],seeds:[],directions:[]} : late;
  }});
  try {
    await hero(page).click();
    await playing(page,songs[0].videoId);
    const seed={...songs[5],basis:"From your recent listening"};
    release({tracks:[songs[2],songs[3]],seeds:[seed],directions:[seed],personalized:true});
    await page.locator('[data-find="accept"]').click();
    assert.equal(await page.locator(".discovery-hero").getAttribute("data-video"),songs[2].videoId);
    assert.deepEqual(await page.evaluate(()=>player.queue.map(t=>t.videoId)),[songs[0].videoId]);
    await hero(page).click();
    await playing(page,songs[2].videoId);
    assert.deepEqual(await page.evaluate(()=>player.queue.map(t=>t.videoId)),[songs[2].videoId,songs[3].videoId]);
    assert.deepEqual(errors,[]);
  } finally {release({tracks:[]});await context.close();}
}

async function listening(browser) {
  const {page,context,requests,errors}=await fixture(browser,{hash:"#/explore",profile:"listener"});
  const people=[{name:"Earth, Sea & Sun",id:"one"},{name:"Guest",id:"two"}];
  const tracks=songs.slice(0,8).map((t,i)=>({...t,episode:[2,4].includes(i),explicit:i===3,people}));
  try {
    await page.evaluate(rows=>play(rows),tracks);
    await playing(page,tracks[0].videoId);
    async function advance(i,seconds,automatic=false) {
      await page.evaluate(([seconds,automatic])=>{player.heard=seconds;next(automatic);},[seconds,automatic]);
      await playing(page,tracks[i+1].videoId);
    }
    await advance(0,.6);     // Loading or accidental double-click.
    await advance(1,8,true); // Automatic transition.
    await advance(2,10);     // A podcast episode.
    await advance(3,7);      // An actual early manual skip.
    await advance(4,75);     // Logged as an episode.
    await Promise.all([
      page.waitForRequest(r=>r.url().endsWith("/report_play")),
      page.evaluate(()=>{player.heard=33;})
    ]);
    await advance(5,160);
    await page.evaluate(()=>{
      player.heard=45;
      dispatchEvent(new Event("pagehide"));
      dispatchEvent(new Event("pagehide"));
    });
    await arrived(page,requests,"log_play",3);
    const feedback=bodyFor(requests,"recommendation_feedback");
    assert.deepEqual(feedback.map(t=>[t.video_id,t.signal,t.explicit]),[[tracks[3].videoId,"skip",true]]);
    const log=bodyFor(requests,"log_play");
    assert.deepEqual(log.map(t=>[t.video_id,t.seconds,t.episode]),[
      [tracks[4].videoId,75,true],[tracks[5].videoId,160,false],[tracks[6].videoId,45,false]
    ]);
    for(const t of [...log,...feedback]) {
      assert.equal(t.profile,"listener");
      assert.deepEqual(t.artist_names,people.map(p=>p.name));
      assert.deepEqual(t.artist_ids,people.map(p=>p.id));
    }
    assert.deepEqual(bodyFor(requests,"report_play"),[{video_id:tracks[5].videoId,profile:"listener"}]);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}

async function accountChange(browser) {
  let release;
  const late=new Promise(done=>{release=done;});
  const {page,context,requests,errors}=await fixture(browser,{hash:"#/explore",profile:"first",override(name,args) {
    if(name==="recommendation_feedback" && args.signal==="more") return late;
  }});
  try {
    await hero(page).click();
    await page.waitForFunction(()=>player.playing && !player.waiting);
    const [sent]=await Promise.all([
      page.waitForRequest(r=>r.url().endsWith("/recommendation_feedback")),
      page.evaluate(()=>{window.inFlight=window.inFlight||recommendation(now(),"more",true);})
    ]);
    assert.equal(sent.postDataJSON().profile,"first");
    const reset=await page.evaluate(()=>{
      player.heard=91;player.reported=true;
      state.status.profile="second";
      syncCollection();
      const after=[player.heard,player.reported,collectionState.profile];
      next();
      return after;
    });
    assert.deepEqual(reset,[0,false,"second"]);
    release({signal:"more"});
    assert.equal(await page.evaluate(()=>window.inFlight),false);
    await page.waitForFunction(()=>player.at===1&&!player.waiting);
    assert.equal(await page.evaluate(()=>mixState.prefs.size),0);
    await page.evaluate(()=>{player.heard=8;next();});
    await arrived(page,requests,"recommendation_feedback",2);
    assert.deepEqual(bodyFor(requests,"log_play"),[]);
    assert.deepEqual(bodyFor(requests,"recommendation_feedback").map(t=>[t.profile,t.signal]),
                     [["first","more"],["second","skip"]]);
    assert.deepEqual(errors,[]);
  } finally {release({});await context.close();}
}

(async()=>{
  const browser=await launch();
  try {
    for (const test of [lateStation,listening,accountChange]) {
      await test(browser);
      console.log("Passed",test.name);
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
