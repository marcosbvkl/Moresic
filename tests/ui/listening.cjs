/* node tests/ui/listening.cjs. The browser has synthetic history and no external access. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {fixture, launch, songs, root} = require("./fixture.cjs");
const dest = path.join(root,"build","qa","listening");

function stats(days=30) {
  const monthly=!days;
  const series=Array.from({length:days||18},(_,i)=>{
    const date=monthly?new Date(Date.UTC(2025,6+i,1)):new Date(Date.UTC(2026,11,28-days+i));
    const plays=(i%8===1?0:3+(i*7)%15)*(monthly?20:1);
    return {date:date.toISOString().slice(0,10),plays,seconds:plays*180};
  });
  const plays=series.reduce((a,p)=>a+p.plays,0), seconds=plays*180, minutes=plays*3;
  const tracks=songs.map((t,i)=>({...t,plays:Math.max(1,20-i),last_at:1798306000-i*3600}));
  const distribution=(n,key)=>Array.from({length:n},(_,i)=>({[key]:i,plays:4+i%5,seconds:190+(i*27)%51*35}));
  return {days,series,plays,seconds,minutes,different_songs:tracks.length,different_artists:12,
    active_days:series.filter(p=>p.plays>0).length,streak:{current:2,longest:7},
    period:{from:series[0].date,to:"2026-12-27",unit:monthly?"month":"day"},
    previous:days?{plays:plays-18,seconds:seconds-3240}:null,delta:days?{plays:18,seconds:3240}:null,
    best_day:series.reduce((a,b)=>a.seconds>b.seconds?a:b),
    hours:distribution(24,"hour"),weekdays:distribution(7,"weekday"),
    tracks,recent:tracks.slice(5,20),
    top_artists:tracks.slice(0,8).map((t,i)=>({name:t.artists,seconds:(14-i)*350,plays:14-i}))};
}

const override=(name,args)=>name==="get_listening_stats"?stats(args.days):undefined;

async function screenshot(page,name) {
  if (!process.env.MORESIC_LISTENING_ARTIFACTS) return;
  fs.mkdirSync(dest,{recursive:true});
  await page.screenshot({path:path.join(dest,name+".png")});
}

async function fits(page) {
  const overflow=await page.evaluate(()=>Array.from(document.querySelectorAll(
    "#stage,.listening-page,.listen-header,.listen-ranges,.listen-panels,.listen-overview,.listen-title,.listen-clock,.listen-songs"
  )).filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.clientWidth,el.scrollWidth]));
  assert.deepEqual(overflow,[]);
}

async function accessible(page,selector=".listening-page") {
  await page.addScriptTag({path:path.join(root,"build","qa","node_modules","axe-core","axe.min.js")});
  const issues=await page.evaluate(async selector=>{
    const result=await axe.run(selector,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21aa"]}});
    return result.violations.map(v=>[v.id,v.nodes.slice(0,4).map(n=>[n.target,n.failureSummary])]);
  },selector);
  assert.deepEqual(issues,[]);
}

async function dashboard(browser) {
  const {page,context,requests,errors}=await fixture(browser,{hash:"#/stats",override});
  try {
    const get=selector=>page.locator(selector);
    await get("#listen-activity input").waitFor();
    assert.equal(await get("#listen-activity .listen-slot").count(),30);
    assert.equal(await get("#listen-artists li:visible").count(),5);
    assert.equal(await get(".listen-ranges [aria-current]").textContent(),"30 days");
    assert.match(await get("#listen-delta").textContent(),/54 min/);
    await fits(page);
    await screenshot(page,"desktop");
    await accessible(page);
    const slider=get("#listen-activity input"), tooltip=get("#listen-activity .listen-tip");
    await slider.focus();
    await slider.press("Home");
    assert.match(await slider.getAttribute("aria-valuetext"),/Nov 28/);
    await slider.press("ArrowRight");
    assert.match(await tooltip.innerText(),/0 plays/);
    await slider.press("End");
    assert.match(await slider.getAttribute("aria-valuetext"),/Dec 27/);
    await slider.press("Escape");
    assert.equal(await tooltip.isVisible(),false);
    await slider.hover({position:{x:2,y:10}});
    assert.match(await tooltip.innerText(),/Nov 28/);
    await get('[data-choice="plays"]').click();
    assert.match(await get("#listen-total").innerText(),/plays/);
    assert.match(await get("#listen-delta").innerText(),/18 plays/);
    await get('[data-choice="days"]').click();
    assert.equal(await get("#listen-clock .listen-slot").count(),7);
    await get("#listen-expand").click();
    assert.equal(await get("#listen-artists li:visible").count(),8);
    await get("#listen-expand").click();
    await get('[data-choice="recent"]').click();
    await get("#listen-rows .track").first().waitFor();
    assert.equal(await get("#listen-rows .track .t").first().innerText(),songs[5].title);
    assert.match(await get("#listen-rows .track .al").first().getAttribute("title"),/Last played/);
    await fits(page);
    await screenshot(page,"songs");
    await get('[data-choice="top"]').click();
    assert.equal(await get("#listen-rows .track .t").first().innerText(),songs[0].title);
    assert.equal(await page.evaluate(()=>lists.length),1);
    for (const [days,columns] of [[7,7],[365,53],[0,18]]) {
      await get('.listen-ranges a[href="#/stats/'+days+'"]').click();
      await get('.listen-ranges [aria-current][href="#/stats/'+days+'"]').waitFor();
      assert.equal(await get("#listen-activity .listen-slot").count(),columns);
      assert.equal(requests.filter(x=>x.name==="get_listening_stats").at(-1).args.days,days);
      await fits(page);
    }
    assert.equal(await get("#listen-delta").textContent(),"");
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}

async function narrow(browser) {
  const {page,context,errors}=await fixture(browser,{
    hash:"#/stats/365",width:390,height:844,night:true,
    override:(name,args)=>{
      const d=override(name,args);
      if (d) d.top_artists[2].name='<b>Test</b> & '+"a".repeat(90);
      return d;
    }
  });
  try {
    await page.locator("#listen-activity input").waitFor();
    assert.equal(await page.locator("#listen-artists b").count(),0);
    await fits(page);
    await screenshot(page,"mobile");
    await accessible(page);
    await page.locator('[data-choice="recent"]').click();
    await page.locator("#listen-rows .track").first().scrollIntoViewIfNeeded();
    assert.match(await page.locator("#listen-rows .track .d").first().innerText(),/Dec/);
    await fits(page);
    await screenshot(page,"mobile-songs");
    await page.setViewportSize({width:320,height:685});
    await fits(page);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}

async function empty(browser) {
  const {page,context,errors}=await fixture(browser,{hash:"#/stats/0",override:name=>name==="get_listening_stats"?{plays:0}:undefined});
  try {
    await page.locator(".listen-empty").waitFor();
    assert.equal(await page.locator(".listen-activity").count(),0);
    await fits(page);
    await screenshot(page,"empty");
    await accessible(page);
    await page.locator('.listen-empty a[href="#/search"]').click();
    assert.ok(page.url().endsWith("#/search"));
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}

async function bulkImportStates(browser) {
  const fail=["preview"];
  let result={preview:"",plays:0,songs:0,duplicates:0,skipped:0,undated:0};
  const {page,context,errors,requests}=await fixture(browser,{hash:"#/stats/30",fail,override:(name,args)=>{
    if(name==="preview") return result;
    if(name!=="get_listening_stats") return;
    const data=stats(args.days);
    return {...data,source:"all",coverage:{local:data.plays,external:0,measured:data.plays},
      sync:{state:"ready",unverified:84,account:0,archive:0}};
  }});
  try {
    const get=selector=>page.locator(selector);
    const save=get('#dialog [value=yes]'), retry=get("#history-reload"), dialog=get("#dialog");
    await get("#listen-manage").click();
    await get("#history-result").getByText(/offline/).waitFor();
    assert.ok(await save.isDisabled());
    await get('#dialog [data-source=takeout]').click();
    assert.ok(await get('#dialog input[type=file]').isEnabled());
    await get('#dialog [data-source=account]').click();
    fail.pop();
    await retry.click();
    await get("#history-result").getByText(/returned no history/).waitFor();
    assert.ok(await save.isDisabled());
    result.skipped=84;
    await retry.click();
    await get("#history-result").getByText(/No eligible songs/).waitFor();
    assert.ok(await save.isDisabled());
    result={...result,preview:"b".repeat(32),plays:623,songs:387,skipped:32};
    await retry.click();
    await get(".history-summary").getByText("623 new plays").waitFor();
    assert.ok(await save.isEnabled());
    await screenshot(page,"import-first");
    fail.push("account");
    await save.click();
    await get("#dialog .err").getByText(/offline/).waitFor();
    assert.ok(await retry.isEnabled());
    assert.ok(await save.isEnabled());
    assert.deepEqual(requests.filter(r=>r.name==="account").map(r=>r.args),[{preview:result.preview}]);
    const cancelled=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/listening/cancel");
    await page.evaluate(()=>{
      state.status.profile="another";
      document.dispatchEvent(new CustomEvent("recommendationchange",{detail:{signal:"profile"}}));
    });
    await dialog.waitFor({state:"hidden"});
    assert.equal((await cancelled).request().postDataJSON().preview,result.preview);
    assert.equal(await get(".history-options").count(),0);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}

async function externalHistory(browser) {
  const {page,context,errors,requests}=await fixture(browser,{hash:"#/stats/30",player:true,override:(name,args)=>{
    if(name==="preview") return {preview:"a".repeat(32),plays:12458,songs:3650,undated:236,duplicates:9,skipped:100};
    if(name!=="get_listening_stats") return;
    const data=stats(args.days), source=args.source||"all";
    const local=source==="local"?data.plays:source==="youtube"?0:52;
    const external=data.plays-local;
    data.seconds=local*180;
    data.minutes=local*3;
    if(source==="youtube") {
      data.recent=[{...data.tracks[0],last_at:null,last_date:"2026-12-27"}];
      for(const p of data.series) p.seconds=0;
    }
    return {...data,source,rank_by:external?"plays":"seconds",
      coverage:{local,external,exact:data.plays,dated:data.plays,measured:local,overlap:source==="all"?3:0},
      sync:{remote:0,state:"ready",observed:1798306000,unverified:72,account:9,archive:874,matched:0}};
  }});
  try {
    const get=selector=>page.locator(selector);
    await get("#listen-manage").waitFor();
    assert.match(await get("#listen-total").textContent(),/plays/);
    assert.match(await get("#listen-status").textContent(),/52 in Moresic/);
    assert.equal(await get(".listen-sources [aria-current]").textContent(),"Combined");
    await fits(page);
    await screenshot(page,"combined");
    await accessible(page);
    await get("#listen-sync").click();
    await page.waitForFunction(()=>!document.querySelector("#listen-sync")?.disabled);
    assert.ok(requests.some(x=>x.name==="get_listening_stats" && x.args.refresh));
    await get('.listen-sources a[href="#/stats/30/youtube"]').click();
    await get('.listen-sources [aria-current][href$="/youtube"]').waitFor();
    assert.equal(await get('#listen-overview [data-choice=seconds]').count(),0);
    assert.match(await get("#listen-artists li small").first().textContent(),/plays/);
    await get('[data-choice="recent"]').click();
    assert.equal(await get("#listen-rows .track .al").first().textContent(),"Dec 27, 2026");
    await get('.listen-ranges a[href="#/stats/7/youtube"]').click();
    await get('.listen-ranges [aria-current][href="#/stats/7/youtube"]').waitFor();
    for(const [width,height] of [[1440,900],[390,812],[320,700]]) {
      await page.setViewportSize({width,height});
      if(width===320) await page.evaluate(()=>document.documentElement.dataset.look="night");
      await fits(page);
      await accessible(page);
      await screenshot(page,"history-"+width);
      await get("#listen-manage").click();
      const dialog=get("#dialog");
      await get(".history-summary").waitFor();
      assert.match(await dialog.innerText(),/regular YouTube/);
      assert.equal(await get(".history-summary strong").textContent(),"12,458 new plays");
      assert.deepEqual(await get(".history-summary dd").allTextContents(),["3,650","9","100"]);
      assert.match(await get("#history-result").textContent(),/236 plays without an exact date/);
      assert.equal(await get("#dialog input[type=checkbox]").count(),0);
      assert.equal(await get('#dialog [value=yes]').innerText(),"Import all plays");
      assert.ok(await get('#dialog [value=yes]').isEnabled());
      assert.equal(await get("#history-file").isVisible(),false);
      assert.ok(await dialog.evaluate(n=>n.clientWidth+1>=n.scrollWidth && n.clientHeight>0));
      assert.ok(await dialog.evaluate(n=>n.querySelector('[value=yes]').getBoundingClientRect().bottom<=n.getBoundingClientRect().bottom),
        "Import button must be visible at "+width);
      await accessible(page,"#dialog");
      await screenshot(page,"import-"+width);
      await get('#dialog [data-source=takeout]').click();
      assert.match(await dialog.innerText(),/music\.youtube\.com/);
      assert.ok(await get('#dialog input[type=file]').isEnabled());
      await accessible(page,"#dialog");
      await screenshot(page,"file-"+width);
      await get('#dialog [data-source=account]').click();
      assert.equal(await get(".history-summary strong").textContent(),"12,458 new plays");
      assert.ok(await get('#dialog input[type=file]').isDisabled());
      await page.keyboard.press("Escape");
      await dialog.waitFor({state:"hidden"});
    }
    assert.equal(requests.filter(x=>x.name==="account").length,0);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}

module.exports={stats};
if (require.main===module) (async()=>{
  const browser=await launch();
  try {
    await dashboard(browser);
    await narrow(browser);
    await empty(browser);
    await bulkImportStates(browser);
    await externalHistory(browser);
    console.log("Listening dashboard passed. Tested history, keyboard, touch sizes, night mode and empty state.");
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
