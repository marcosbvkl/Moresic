/* Exercise the actual app over HTTP. No real streaming service, audio or account. */
const {launch,fixture,root}=require("./fixture.cjs");
const {spawn}=require("node:child_process");
const path=require("node:path");
const {once}=require("node:events");
const {createInterface}=require("node:readline");
const assert=require("node:assert/strict");

async function main(){
  const py=process.env.MORESIC_TEST_PYTHON||path.join(root,".venv",process.platform==="win32"?"Scripts/python.exe":"bin/python");
  const server=spawn(py,["tests/offline_server.py"],{cwd:root,stdio:["pipe","pipe","inherit"],windowsHide:true});
  const lines=createInterface({input:server.stdout});
  const exited=once(server,"exit");
  let browser;
  try{
    const port=Number(await Promise.race([once(lines,"line").then(([line])=>line),exited.then(()=>0)]));
    assert.ok(port>1024 && port<65536,"Test server did not start.");
    browser=await launch();
    const {page,errors,requests}=await fixture(browser,{loopbackPort:port});
    page.on("response",r=>{if(r.status()>=400)errors.push(r.status()+" "+new URL(r.url()).pathname);});
    page.setDefaultTimeout(12000);
    const button=name=>page.locator('[data-find="'+name+'"]');
    const action=(name,args={})=>page.evaluate(([a,v])=>act(a,v),[name,args]);
    await page.waitForFunction(()=>state.status?.music?.state==="ok" && mixState.result?.tracks.length&&!mixState.loading);
    assert.ok((await page.locator("#picks .pick-row").count())>=4,"Home did not receive personalized results.");
    const hits=await action("search",{query:"Céu de Vidro Casa Azul"});
    assert.equal(hits.top?.videoId,"video000002");
    const typed=await action("search_music",{query:"artist:Casa title:Vidro",type:"songs"});
    assert.equal(typed.results[0]?.videoId,"video000002");
    await page.locator("#q").fill("Blue Canopy");
    await page.locator("#q").press("Enter");
    await page.waitForFunction(()=>state.page.name==="search" && stage.innerText.includes("Orchid Letters"));
    await page.locator("#places [data-page=explore]").click();
    await page.waitForFunction(()=>!!document.querySelector(".discovery-hero")&&!document.querySelector("[data-find=refresh]").disabled);
    const first=await page.locator(".discovery-hero").getAttribute("data-video");
    assert.equal(first,"video000005","Top match should have evidence from multiple song stations.");
    await page.locator(".discovery-hero [data-find=why]").click();
    assert.ok(await page.locator(".proof-links button").count()>=2);
    await page.locator("#dialog [data-no]").click();
    await page.locator(".discovery-hero [data-find=later]").click();
    await page.waitForFunction(()=>isLater("video000005"));
    let later=await action("search_library",{query:"is:later"});
    assert.equal(later.tracks[0].title,"Moon Station");
    const artist=await action("get_discovery",{scope:"artists",clean:true,exclude_ids:["video000111"]});
    assert.ok(artist.tracks.length>=8);
    assert.ok(artist.tracks.every(t=>t.fresh && t.newArtist && !t.explicit && t.videoId!=="video000111" && t.links.length));
    await page.locator(".discovery-hero [data-find=play]").click();
    await page.waitForFunction(()=>player.playing && !player.waiting);
    await page.evaluate(()=>{pausePlayback();seek(49);});
    await page.keyboard.press("b");
    await page.locator("#dialog input[name=name]").fill("Return here");
    await page.locator("#dialog [value=yes]").click();
    await page.locator("#dialog").waitFor({state:"hidden"});
    const marks=await action("search_library",{query:"is:bookmark is:later"});
    assert.equal(marks.tracks[0].videoId,first);
    const change=await page.evaluate(async()=>{
      const t=now(),artist=creditsFor(t)[0];
      await recommendation(t,"more",true);
      const data=await act("get_recommendation_feedback");
      await artistPreference(artist,true,t.videoId,true);
      const cut=await act("get_discovery",{local_only:true});
      await artistPreference(artist,false,t.videoId,true);
      return {more:data.more.map(t=>t.videoId),hidden:cut.tracks.map(t=>t.videoId)};
    });
    assert.deepEqual(change.more,[first]);
    assert.ok(!change.hidden.includes(first));
    const result=await action("match_songs",{songs:["Orchid Letters - Blue Canopy","Casa Azul - Céu de Vidro","Orchid Letters - Blue Canopy"]});
    assert.deepEqual(result.matches.map(m=>m.videoId),["video000001","video000002","video000001"]);
    const profile=await page.evaluate(()=>state.status.profile);
    const made=await action("create_playlist",{title:"Offline confirmation",profile,allow_duplicates:true,video_ids:result.matches.map(m=>m.videoId)});
    assert.equal(made.added,3);
    const list=await action("open_playlist",{playlist_id:made.playlist_id});
    assert.deepEqual(list.tracks.map(t=>t.videoId),result.matches.map(m=>m.videoId));
    const blend=await action("get_blend",{video_ids:["video000002","video000003"],clean:true});
    assert.ok(blend.tracks.length>5 && blend.tracks.every(t=>!t.explicit&&t.videoId!=="video000002"&&t.videoId!=="video000003"));
    const mood=await action("get_station",{mood:"focus",style:0,clean:true});
    assert.ok(mood.tracks.length);
    const logged=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/do/log_play");
    await page.evaluate(()=>{player.heard=60;leaveSong();});
    const response=await logged;
    assert.ok(response.ok(),await response.text());
    const stats=await action("get_listening_stats",{days:30});
    assert.equal(stats.plays,1);
    assert.equal(stats.sync.unverified,2);
    assert.equal(stats.coverage.external,0);
    const record=(header,host,at)=>({header,title:"Watched Céu de Vidro",
      titleUrl:`https://${host}/watch?v=video000002`,time:at,products:["YouTube"],
      subtitles:[{name:"Casa Azul - Topic",url:"https://www.youtube.com/channel/UCstyle2"}]});
    const sample=[
      record("YouTube","www.youtube.com","2024-03-20T12:00:00Z"),
      record("YouTube","music.youtube.com","2024-03-21T12:00:00Z"),
      record("YouTube Music","www.youtube.com","2024-03-22T12:00:00Z"),
      record("YouTube Music","music.youtube.com","2024-03-23T12:00:00Z"),
    ];
    const importSample=async()=>{
      await page.locator("#listen-manage").click();
      await page.locator('#dialog input[type=file]').setInputFiles({name:"watch-history.json",mimeType:"application/json",
        buffer:Buffer.from(JSON.stringify(sample))});
      const finished=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/listening/import");
      await page.locator('#dialog [value=yes]').click();
      const body=await (await finished).json();
      await page.locator("#dialog").waitFor({state:"hidden"});
      return body;
    };
    await page.evaluate(()=>go("stats","0","/youtube"));
    await page.locator("#listen-add-history").waitFor();
    assert.deepEqual(await importSample(),{added:1,duplicates:0,skipped:3});
    await page.locator("#listen-total").waitFor();
    assert.equal(await page.locator("#listen-total").textContent(),"1 play");
    assert.equal(await page.locator('#listen-overview [data-choice=seconds]').count(),0);
    assert.deepEqual(await importSample(),{added:0,duplicates:1,skipped:3});
    await page.locator('#listen-total').waitFor();
    await page.locator('.listen-sources a[href="#/stats/0"]').click();
    await page.waitForFunction(()=>document.querySelector("#listen-total")?.textContent==="2 plays");
    await page.locator('#listen-overview [data-choice=seconds]').click();
    assert.equal(await page.locator("#listen-total").textContent(),"1 min");
    const only=await action("get_listening_stats",{days:0,source:"youtube"});
    assert.equal(only.plays,1);
    assert.equal(only.peak_hour.plays,1);
    assert.equal(only.tracks[0].last_at,new Date(sample[3].time).getTime()/1000);
    assert.equal(only.tracks[0].videoId,"video000002");
    assert.equal(only.seconds,0);
    await page.reload();
    await page.locator("#listen-manage").waitFor();
    await page.locator("#listen-manage").click();
    await page.locator("#history-remove").click();
    await page.locator('#dialog [value=yes]').click();
    await page.waitForFunction(()=>document.querySelector("#listen-total")?.textContent==="1 min");
    assert.equal((await action("get_listening_stats",{days:0,source:"youtube"})).plays,0);
    assert.equal((await action("get_listening_stats",{days:0,source:"local"})).plays,1);
    await page.reload();
    await page.waitForFunction(()=>state.status && !!collectionState.items.moment.length);
    later=await action("search_library",{query:"is:later"});
    assert.equal(later.tracks[0].videoId,first);
    assert.deepEqual(errors,[]);
    console.log("Offline UI → FastAPI integration passed,",requests.length,"requests,",new Set(requests.map(r=>r.name)).size,"endpoints.");
  }finally{
    if(browser)await browser.close();
    lines.close();
    if(server.exitCode===null)server.stdin.end("\n");
    const [code]=await exited;
    if(code!==0)throw new Error("Test server exited with "+code);
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
