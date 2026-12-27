/* Active shell + isolated preferences, queues and metadata. No media requests. */
const assert=require("node:assert/strict");
const path=require("node:path");
const {launch,fixture,songs,root}=require("./fixture.cjs");
const first=page=>page.locator(".discovery-hero");
const title=page=>page.locator(".discovery-hero h2").textContent();
const ready=page=>page.locator('.match-list[aria-busy="false"]').waitFor({state:"attached"});
async function check(browser,options,fn) {
  const app=await fixture(browser,{hash:"#/explore",...options});
  try {
    await ready(app.page);
    await fn(app);
    assert.deepEqual(app.errors,[]);
  } finally {await app.context.close();}
}
async function axe(page,selector) {
  if(!await page.evaluate(()=>!!window.axe))await page.addScriptTag({path:path.join(root,"build","qa","node_modules","axe-core","axe.min.js")});
  const issues=await page.evaluate(async selector=>{
    const out=await window.axe.run(selector,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21aa"]}});
    return out.violations.map(row=>[row.id,row.nodes.slice(0,4).map(n=>[n.target,n.failureSummary])]);
  },selector);
  assert.deepEqual(issues,[]);
}
async function navigation(browser) {
  await check(browser,{player:true},async({page,requests})=>{
    assert.equal(await title(page),songs[0].title);
    await axe(page,".discover-page");
    await page.locator('[data-find="next"]').click();
    assert.equal(await title(page),songs[1].title);
    await page.locator('[data-find="prev"]').click();
    await first(page).locator('[data-find="play"]').click();
    await page.waitForFunction(()=>player.playing && !player.waiting);
    const q=await page.evaluate(()=>player.queue.map(t=>t.videoId));
    assert.equal(q.length,new Set(q).size);
    assert.equal(q[0],songs[0].videoId);
    await first(page).locator('[data-find="play"]').click();
    assert.equal(await page.evaluate(()=>player.playing),false);
    await first(page).locator('[data-find="later"]').click();
    await page.locator('.disc-actions [data-find="later"][aria-pressed=true]').waitFor();
    await first(page).locator('[data-find="why"]').click();
    assert.equal(await page.locator("#dialog .proof-links button").count(),2);
    await axe(page,"#dialog");
    await page.locator("#dialog [data-proof='0']").click();
    await page.waitForURL("**/explore/"+songs[2].videoId);
    await ready(page);
    await page.locator('.match-tabs a[href$="/artists"]').click();
    await page.waitForFunction(()=>state.page.extra==="artists" && !!document.querySelector(".match-row"));
    await ready(page);
    assert.equal(await page.locator(".match-row").count(),7);
    assert.ok(requests.some(r=>r.name==="get_discovery"&&r.args.video_id===songs[2].videoId&&r.args.scope==="artists"));
    await page.locator('[data-find="tune"]').click();
    await page.locator("#dialog [name=clean]").check();
    await Promise.all([page.waitForRequest(r=>r.url().endsWith("get_discovery")&&r.postDataJSON().clean),
                       page.locator("#dialog button[value=yes]").click()]);
    assert.ok(requests.some(r=>r.name==="get_discovery"&&r.args.clean));
    await page.locator(".discover-top a[href='#/new']").click();
    await page.waitForFunction(()=>state.page.name==="new");
    assert.ok(requests.some(r=>r.name==="get_explore"));
  });
}
async function feedback(browser) {
  await check(browser,{},async({page,feedback})=>{
    await first(page).locator('[data-find="more"]').click();
    await page.locator('.disc-actions [data-find="more"][aria-pressed=true]').waitFor();
    assert.deepEqual(feedback.more,[songs[0].videoId]);
    await first(page).locator('[data-find="menu"]').click();
    await page.locator("#menu button").filter({hasText:"Hide this artist"}).click();
    await page.waitForFunction(()=>mixState.artists.length===1);
    assert.notEqual(await title(page),songs[0].title);
    assert.equal(await page.evaluate(()=>hiddenArtist({people:[{name:"Aster Waves",id:"different"}]})),false);
    assert.equal(await page.evaluate(()=>hiddenArtist({people:[{name:"New name",id:"artist0"}]})),true);
    assert.equal(await page.evaluate(()=>hiddenArtist({artists:"ASTER  waves – Topic"})),true);
    await page.locator(".discover-tools [data-find=preferences]").click();
    await page.locator(".feedback-item button").first().click();
    await page.waitForFunction(()=>mixState.artists.length===0);
    await page.locator("#dialog [data-no]").click();
    await first(page).locator("[data-find=why]").click();
    const id=await first(page).getAttribute("data-video");
    await page.locator("#dialog [data-proof=hide]").click();
    await page.waitForFunction(id=>!Array.from(document.querySelectorAll(".discover-page [data-video]")).some(n=>n.dataset.video===id),id);
    assert.deepEqual(feedback.hidden,[id]);
  });
}
async function stale(browser) {
  let release;
  const late=new Promise(resolve=>release=resolve);
  await check(browser,{override:(name,args)=>{
    if(name!=="get_discovery")return;
    if(args.scope==="all"&&!args.local_only)return late;
    if(args.scope==="fresh")return {tracks:[songs[12],songs[13]],seeds:[],personalized:true};
  }},async({page})=>{
    await page.locator('.match-tabs a[href$="/fresh"]').click();
    await page.waitForFunction(title=>document.querySelector(".discovery-hero h2")?.textContent===title,songs[12].title);
    release({tracks:[songs[25]],seeds:[]});
    await page.waitForLoadState("networkidle");
    assert.equal(await title(page),songs[12].title);
  });
  let complete;
  const lateMatch=new Promise(resolve=>complete=resolve);
  await check(browser,{override:(name,args)=>{
    if(name==="get_discovery"&&!args.local_only)return lateMatch;
  }},async({page})=>{
    await page.locator('[data-find="next"]').click();
    const focused=await title(page);
    complete({tracks:[songs[20],songs[25]],directions:[]});
    await page.locator('[data-find="accept"]').waitFor();
    assert.equal(await title(page),focused);
    await page.locator('[data-find="accept"]').click();
    assert.equal(await title(page),songs[20].title);
  });
}
async function small(browser) {
  await check(browser,{width:320,height:650,night:true,guest:true},async({page,requests})=>{
    await first(page).waitFor();
    await axe(page,".discover-page");
    await page.locator(".choose-song").click();
    await page.locator("#blend-local").check();
    await page.locator("#blend-query").fill("Aster Waves");
    await page.locator("#blend-options [data-add-seed]").first().click();
    await page.waitForFunction(()=>!!state.page.id);
    assert.ok(!requests.some(r=>r.name==="search_music"));
    await ready(page);
    const overflow=await page.evaluate(()=>Array.from(document.querySelectorAll(".discover-page,.disc-actions,.discovery-hero,.match-row,.match-tabs")).filter(t=>t.scrollWidth>t.clientWidth+1).map(t=>t.className));
    assert.deepEqual(overflow,[]);
  });
  await check(browser,{width:390,height:844,guest:true,empty:true},async({page})=>{
    await page.locator(".first-listen button").click();
    await page.locator("#dialog #blend-query").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".first-listen button").waitFor();
  });
}
async function longLabels(browser) {
  const long={...songs[0],title:"風を探して　A very long song title ".repeat(6),artists:"Árvore ".repeat(24)};
  await check(browser,{override:(name,args)=>name==="get_discovery"?{tracks:[long,songs[1]],directions:[songs[4]],personalized:true}:undefined},async({page})=>{
    for(const width of [320,360,390,480,600,760,915,1090,1410,1650]){
      await page.setViewportSize({width,height:840});
      const overlap=await page.evaluate(()=>{
        const box=s=>document.querySelector(s).getBoundingClientRect();
        const act=box(".disc-actions"),art=box(".record-cover"),steps=box(".spot-step"),title=box(".disc-info h2"), hero=box(".discovery-hero");
        return {buttons:act.right>steps.left && act.bottom>steps.top,art:title.right>art.left+1,clipped:act.bottom>hero.bottom};
      });
      assert.deepEqual(overlap,{buttons:false,art:false,clipped:false},"Collision at "+width+"px, "+JSON.stringify(overlap));
    }
  });
}
(async()=>{
  const browser=await launch();
  try{
    for(const test of [navigation,feedback,stale,small,longLabels]) {
      if(process.argv.length===2 || process.argv.slice(2).includes(test.name)){await test(browser);console.log("Passed",test.name);}
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
