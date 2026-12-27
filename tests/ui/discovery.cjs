/* node tests/ui/discovery.cjs
 * The fixture serves local files and fake player events. Hold individual metadata
 * responses until the browser has received a newer user action.
 */
const assert = require("node:assert/strict");
const {fixture, launch, songs} = require("./fixture.cjs");
const ids = (...indices) => indices.map(i=>songs[i].videoId);
const queue = page => page.evaluate(()=>player.queue.map(t=>t.videoId));
const mix = page => page.evaluate(()=>mixTracks().map(t=>t.videoId));
const ready = page => page.waitForFunction(()=>!mixState.loading && !!mixState.result);
const playing = (page,id) => page.waitForFunction(id=>now()?.videoId===id && player.playing && !player.waiting,id);

// Match a single request. Never rely on a fixed network delay for race tests.
async function scenario(browser, config, test) {
  const pending = new Set();
  const app = await fixture(browser,{hash:"#/home", ...config, override(name,args,settings) {
    for (const gate of pending) {
      if (!gate.started && gate.name===name && gate.matches(args)) {
        gate.started=true;
        return gate.response;
      }
    }
    return config.override?.(name,args,settings);
  }});
  const {page,context,errors}=app;
  async function hold(name, trigger, matches=()=>true) {
    const gate={name,matches};
    gate.response=new Promise(resolve=>{gate.release=resolve});
    pending.add(gate);
    const [request]=await Promise.all([
      page.waitForRequest(r=>r.url().endsWith("/api/do/"+name) && matches(r.postDataJSON())),
      trigger()
    ]);
    return async data=>{
      const response=page.waitForResponse(r=>r.request()===request);
      gate.release(data);
      await (await response).finished();
      pending.delete(gate);
    };
  }
  try {
    await ready(page);
    await test({...app,hold});
    assert.deepEqual(errors,[]);
  } finally {
    for (const gate of pending) gate.release({tracks:[]});
    await context.close();
  }
}

async function tune(page,...keys) {
  await page.locator('[data-mix="tune"]').click();
  for (const name of keys) await page.locator('#dialog input[name="'+name+'"]').check();
  await page.locator('#dialog [value="yes"]').click();
  await ready(page);
}

async function pruning(browser) {
  const explicit={...songs[1],explicit:true}, handPicked={...songs[8],explicit:true};
  const changed=[songs[5],songs[0],songs[2]];
  await scenario(browser,{hash:"#/mix",override(name,args) {
    if (name==="get_recommendations") {
      const tracks=args.mode==="discover"?changed:[songs[0],explicit,songs[2]];
      return {tracks:tracks.filter(t=>!args.clean || !t.explicit),mode:args.mode};
    }
  }},async({page,requests})=>{
    const start=page.locator('[data-mix="all"]');
    await start.click();
    await playing(page,songs[0].videoId);
    await page.evaluate(t=>enqueue([t]),handPicked);
    assert.deepEqual(await queue(page),ids(0,1,2,8));

    // Clean applies to future suggestions and preserves intentional additions.
    await tune(page,"clean");
    assert.equal(requests.filter(r=>r.name==="get_recommendations").at(-1).args.clean,true);
    assert.deepEqual(await mix(page),ids(0,2));
    assert.deepEqual(await queue(page),ids(0,2,8));

    // The first song also appears in the new list. Pressing Play must start
    // the new set even when the previous set still contains that song.
    await page.locator('[data-mode="discover"]').click();
    await ready(page);
    assert.deepEqual(await mix(page),ids(5,0,2));
    // Every row starts the new mix, including the song in both lists.
    const controls=await page.locator('[data-pick] [data-mix="play"]').evaluateAll(buttons=>{
      const tracks=mixTracks();
      return buttons.map((button,i)=>({
        action:button.getAttribute("aria-label").replace(tracks[i].title,""),
        glyph:button.querySelector("use")?.getAttribute("href")
      }));
    });
    assert.deepEqual(controls[1],controls[0]);
    await start.click();
    await playing(page,songs[5].videoId);
    assert.deepEqual(await queue(page),ids(5,0,2));
    await page.evaluate(async ([hidden,disliked])=>{
      await recommendation(hidden,"hide",true);
      await rate(disliked,"DISLIKE");
    },[songs[0],songs[2]]);
    assert.deepEqual(await queue(page),ids(5));
    assert.deepEqual(await mix(page),ids(5));
  });
}

async function queueAndStation(browser) {
  // A stale catalogue response can still include tracks dismissed while it was loading.
  const stale=[{...songs[1],explicit:true},{...songs[2],like:"DISLIKE"},{...songs[3],episode:true},
    songs[4],songs[5],{...songs[6],available:false},songs[7],songs[8]];
  await scenario(browser,{width:390,height:844,override(name) {
    if (name==="get_station") return {tracks:stale};
  }},async({page,requests})=>{
    await page.evaluate(t=>playSong(t),songs[5]);
    await playing(page,songs[5].videoId);
    await tune(page,"clean","skip");
    const refresh=page.waitForRequest(r=>r.url().endsWith("/get_recommendations") &&
      !r.postDataJSON().local_only && r.postDataJSON().exclude_ids?.includes(songs[8].videoId));
    await page.evaluate(t=>enqueue([t]),songs[8]);
    await refresh;
    await ready(page);
    assert.ok(!(await mix(page)).some(id=>ids(5,8).includes(id)));
    await page.evaluate(t=>recommendation(t,"hide",true),songs[4]);
    await page.locator('[data-station="focus"]').click();
    await playing(page,songs[7].videoId);
    const {args}=requests.find(r=>r.name==="get_station");
    assert.equal(args.mood,"focus");
    assert.equal(args.clean,true);
    assert.deepEqual(args.exclude_ids,ids(5,8));
    assert.deepEqual(await queue(page),ids(7));
  });
}

async function playbackPriority(browser) {
  await scenario(browser,{},async({page,hold})=>{
    const focus=page.locator('[data-station="focus"]'), chill=page.locator('[data-station="chill"]');
    const station=()=>hold("get_station",()=>focus.click());
    const radio=()=>hold("get_radio",()=>page.evaluate(id=>{
      window.pendingRadio=playRadio({video_id:id},"Test");
    },songs[20].videoId));
    const finishRadio=async release=>{
      await release({tracks:songs.slice(20,22)});
      await page.evaluate(()=>window.pendingRadio);
    };
    const finishFocus=async release=>{
      await release({tracks:songs.slice(11,13)});
      await page.locator('[data-station="focus"]:enabled').waitFor();
    };

    await page.evaluate(t=>playSong(t),songs[0]);
    await playing(page,songs[0].videoId);
    const paused=await station();
    await page.locator("#b-play").click();
    await finishFocus(paused);
    assert.equal(await page.evaluate(()=>player.playing),false);
    assert.deepEqual(await queue(page),ids(0));

    const olderStation=await station(), newerRadio=await radio();
    await finishFocus(olderStation);
    await finishRadio(newerRadio);
    await playing(page,songs[20].videoId);
    assert.deepEqual(await queue(page),ids(20,21));

    const olderRadio=await radio(), newerStation=await station();
    await finishRadio(olderRadio);
    await finishFocus(newerStation);
    await playing(page,songs[11].videoId);
    assert.deepEqual(await queue(page),ids(11,12));

    const late=await station(), latest=await hold("get_station",()=>chill.click());
    await latest({tracks:songs.slice(15,17)});
    await playing(page,songs[15].videoId);
    await finishFocus(late);
    assert.deepEqual(await queue(page),ids(15,16));
  });
}

async function stationPages(browser) {
  const moods=["focus","energy","chill","night","jazz","unwind"];
  const index=(mood,style)=>moods.indexOf(mood)*3+style;
  await scenario(browser,{override(name,args) {
    if (name==="get_station") return {tracks:[songs[index(args.mood,args.style)]]};
  }},async({page,hold})=>{
    const visit=(mood,style)=>page.evaluate(([id,i])=>go("station",id,"/"+i),[mood,style]);
    const late=await hold("get_station",()=>visit("focus",0));
    for (const mood of moods) {
      for (let style=0;style<3;style++) {
        const i=index(mood,style);
        if (!i) continue;
        await visit(mood,style);
        await page.waitForFunction(id=>state.list?.tracks[0]?.videoId===id,songs[i].videoId);
        if (i===1) await late({tracks:[songs[0]]});
        assert.equal(await page.evaluate(()=>state.list.tracks[0].videoId),songs[i].videoId);
      }
    }
    await page.locator("#station-start").click();
    await playing(page,songs[17].videoId);
    assert.deepEqual(await queue(page),ids(17));
  });
}

async function stationFeedback(browser) {
  await scenario(browser,{override(name) {
    if (name==="get_station") return {tracks:songs.slice(0,4)};
  }},async({page})=>{
    await page.evaluate(()=>go("station","focus"));
    await page.locator("#station-start").waitFor();
    await page.evaluate(async ([hidden,disliked])=>{
      await recommendation(hidden,"hide",true);
      await rate(disliked,"DISLIKE");
    },[songs[1],songs[2]]);
    await page.locator("#station-start").click();
    await playing(page,songs[0].videoId);
    assert.deepEqual(await queue(page),ids(0,3));
    assert.deepEqual(await page.evaluate(()=>state.list.tracks.map(t=>t.videoId)),ids(0,3));
  });
}

async function ratingRollback(browser) {
  await scenario(browser,{fail:["rate_songs"]},async({page})=>{
    await page.locator('[data-mix="all"]').click();
    await playing(page,songs[0].videoId);
    const original=await queue(page);
    await page.evaluate(()=>rate(player.queue[2],"DISLIKE"));
    assert.deepEqual(await queue(page),original);
    assert.deepEqual(await mix(page),original);
    assert.equal(await page.evaluate(()=>player.queue[2].like),songs[2].like);
  });
}

async function staleRadio(browser) {
  await scenario(browser,{},async({page,hold})=>{
    await page.evaluate(t=>playSong(t),songs[0]);
    await playing(page,songs[0].videoId);
    await tune(page,"clean","skip");
    const release=await hold("get_radio",()=>page.evaluate(id=>{
      window.pendingRadio=playRadio({video_id:id},"Test");
    },songs[1].videoId));
    await page.evaluate(t=>enqueue([t]),songs[2]);
    // The explicitly chosen song is kept. Eligibility for the rest can
    // change between starting the radio request and receiving its reply.
    await release({tracks:[{...songs[1],explicit:true},songs[2],songs[3],{...songs[4],explicit:true},
      {...songs[5],like:"DISLIKE"},{...songs[6],episode:true},{...songs[7],available:false}]});
    await page.evaluate(()=>window.pendingRadio);
    assert.deepEqual(await queue(page),ids(1,3));
    await playing(page,songs[1].videoId);
  });
}

async function mixPriority(browser) {
  await scenario(browser,{hash:"#/mix"},async({page,hold,requests})=>{
    const delayed=await hold("get_recommendations",()=>page.locator('[data-mode="familiar"]').click(),
      args=>!args.local_only && args.mode==="familiar");
    await page.locator('[data-mode="discover"]').click();
    await ready(page);
    const selected=await mix(page);
    assert.equal(selected[0],songs.at(-1).videoId);
    await delayed({tracks:[songs[1]]});

    const seeds=ids(1,2,3,4);
    const blend=await hold("get_blend",()=>page.evaluate(ids=>go("mix",ids.join(",")),seeds),args=>!args.local_only);
    assert.deepEqual(requests.filter(r=>r.name==="get_blend").at(-1).args.video_ids,seeds);
    await page.evaluate(()=>go("mix"));
    await page.waitForFunction(()=>mixState.seed==="" && !mixState.loading && !!mixState.result);
    await blend({tracks:songs.slice(6,10),seeds:songs.slice(1,5)});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.deepEqual(await mix(page),selected);
    assert.equal(await page.evaluate(()=>mixMode()),"discover");
  });
}

async function blendPicker(browser) {
  await scenario(browser,{hash:"#/mix",width:390,height:844,override(name,args) {
    if (name==="search_library") return {tracks:args.query==="device"?[songs[27]]:[]};
    if (name==="search_music") return {results:[{...songs[24],explicit:true},songs[25],songs[25]]};
  }},async({page,hold,requests})=>{
    await tune(page,"clean");
    await page.locator('[data-mix="blend"]').click();
    const input=page.locator("#blend-query"), submit=page.locator('#dialog [value="yes"]');
    const rows=page.locator("[data-add-seed]"), added=page.locator("[data-remove-seed]");
    assert.ok(await submit.isDisabled());
    const outdated=await hold("search_music",()=>input.fill("previous"));
    await input.fill("latest");
    await rows.filter({hasText:songs[25].title}).waitFor();
    await outdated({results:[songs[26]]});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await rows.count(),1);
    assert.ok((await rows.first().innerText()).includes(songs[25].title));
    await input.press("Enter");
    assert.equal(await added.count(),1);
    assert.ok(await submit.isDisabled());

    await page.locator("#blend-local").check();
    await input.fill("device");
    await rows.filter({hasText:songs[27].title}).click();
    assert.ok(!requests.some(r=>r.name==="search_music" && r.args.query==="device"));
    assert.ok(await submit.isEnabled());
    await input.clear();
    await rows.nth(0).click();
    await rows.nth(1).click();
    assert.equal(await added.count(),4);
    assert.ok(await rows.nth(2).isDisabled());
    await added.nth(1).click();
    await rows.nth(2).click();

    const fresh=await hold("get_blend",()=>submit.click(),args=>!args.local_only);
    const calls=requests.filter(r=>r.name==="get_blend");
    const starters=ids(25,0,1,2);
    for (const {args} of calls) {
      assert.deepEqual(args.video_ids,starters);
      assert.equal(args.clean,true);
    }
    assert.ok(calls.some(r=>r.args.local_only));
    assert.ok((await mix(page)).every(id=>!starters.includes(id)));
    await fresh({tracks:[songs[20],songs[21]],seeds:[songs[25],...songs.slice(0,3)]});
    await ready(page);
    assert.deepEqual(await mix(page),ids(20,21));
    await page.locator('[data-mix="all"]').click();
    await playing(page,songs[20].videoId);
    assert.deepEqual(await queue(page),ids(20,21));
  });
}

async function autoplay(browser) {
  await scenario(browser,{autoplay:true},async({page,hold})=>{
    await tune(page,"clean");
    await page.evaluate(t=>recommendation(t,"hide",true),songs[4]);
    const begin=i=>hold("get_radio",()=>page.evaluate(t=>playSong(t),songs[i]));
    const first=await begin(5);
    await first({tracks:[songs[5],{...songs[1],explicit:true},{...songs[2],like:"DISLIKE"},
      {...songs[3],episode:true},songs[4],{...songs[6],available:false},songs[7],songs[7]]});
    await page.waitForFunction(()=>player.queue.length>1);
    assert.deepEqual(await queue(page),ids(5,7));
    const previous=await begin(8), current=await begin(9);
    await previous({tracks:[songs[10]]});
    await current({tracks:[songs[11]]});
    await page.waitForFunction(id=>player.queue.some(t=>t.videoId===id),songs[11].videoId);
    assert.deepEqual(await queue(page),ids(9,11));
  });
}

(async()=>{
  const browser=await launch();
  try {
    for (const test of [pruning,queueAndStation,playbackPriority,stationPages,stationFeedback,
      ratingRollback,staleRadio,mixPriority,blendPicker,autoplay]) {
      await test(browser);
      console.log("Passed",test.name);
    }
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
