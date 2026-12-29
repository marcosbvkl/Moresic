/* The keyboard, menus, notes, quick actions, volume and the Library shelves. Playback and the network are pretend. */
const {launch,fixture,songs,playlists}=require("./fixture.cjs");
const assert=require("node:assert/strict");
async function scenario(browser,config,test) {
  const app=await fixture(browser,{player:true,...config});
  try {await test(app);assert.deepEqual(app.errors,[]);}
  finally {await app.context.close();}
}
const focused=page=>page.evaluate(()=>+(document.activeElement.closest?.(".track")?.dataset.i ?? -1));
const chosen=page=>page.evaluate(()=>[...state.list.on].sort((a,b)=>a-b));

/* A list of songs works without a mouse. */
async function rows(browser) {
  await scenario(browser,{hash:"#/playlist/PL0"},async({page})=>{
    await page.locator(".track").first().waitFor();
    assert.equal(await page.locator('.track[tabindex="0"]').count(),1,"one stop for the Tab key");
    await page.keyboard.press("ArrowDown");
    assert.equal(await focused(page),0);
    for (const [key,row] of [["ArrowDown",1],["ArrowDown",2],["ArrowUp",1],["End",31],["Home",0]]) {
      await page.keyboard.press(key);assert.equal(await focused(page),row,key);
    }
    await page.keyboard.press("PageDown");
    const far=await focused(page);assert.ok(far>3,"a page down moves several rows");
    assert.ok(await page.evaluate(()=>{const r=document.activeElement.getBoundingClientRect(),s=stage.getBoundingClientRect();return r.top>=s.top+listTop()-1&&r.bottom<=s.bottom+1;}),"the row is in sight");
    await page.keyboard.press("PageUp");
    assert.equal(await page.locator('.track[tabindex="0"]').count(),1);

    await page.keyboard.press("Home");
    for (let i=0;i<3;i++) await page.keyboard.press("Shift+ArrowDown");
    assert.deepEqual(await chosen(page),[0,1,2,3]);
    assert.ok(await page.evaluate(()=>document.activeElement.getBoundingClientRect().bottom<=$("picked").getBoundingClientRect().top),"the bar of selected songs does not cover the row in focus");
    assert.ok(await page.evaluate(()=>$("picked").scrollWidth<=$("picked").clientWidth),"every button of the bar is in sight");
    await page.keyboard.press("Shift+ArrowUp");
    assert.deepEqual(await chosen(page),[0,1,2],"turning back shrinks the selection");
    assert.match(await page.locator("#picked b").innerText(),/^3 selected\s*10 min$/);
    assert.match(await page.locator('.track[data-i="1"]').getAttribute("aria-label"),/^Vento Norte, Casa Azul, selected$/);
    await page.keyboard.press("ArrowDown");await page.keyboard.press("ArrowDown");await page.keyboard.press("Control+Space");
    assert.deepEqual(await chosen(page),[0,1,2,4]);
    await page.locator('#picked [data-p="all"]').click();
    assert.equal((await chosen(page)).length,32);
    assert.equal(await page.locator('#picked [data-p="all"]').count(),0,"nothing is left to select");
    await page.locator('#picked [data-p="x"]').click();
    assert.equal(await page.locator("#picked").isHidden(),true);

    await page.evaluate(()=>state.list.focusRow(5));
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(()=>[now().videoId,player.source]),[songs[5].videoId,"Sunset drive"]);
    await page.waitForFunction(()=>player.playing&&!player.waiting);
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(()=>player.playing),false,"Enter on the song that plays stops it");

    await page.keyboard.press("Home");await page.keyboard.press("ArrowUp");
    assert.equal(await page.evaluate(()=>document.activeElement.id),"find","up from the first row leads to the search");
    await page.keyboard.type("tokyo");await page.keyboard.press("ArrowDown");
    assert.equal(await focused(page),11);
  });
}

/* A long list has a way back to the song that plays. */
async function finding(browser) {
  await scenario(browser,{hash:"#/playlist/PL0"},async({page})=>{
    await page.locator(".track").first().waitFor();
    const back=page.locator("#find-now");
    assert.equal(await back.isHidden(),true,"the song is in sight");
    await page.keyboard.press("ArrowDown");await page.keyboard.press("End");
    await back.waitFor();await back.click();
    await page.locator('.track.now[data-i="0"]').waitFor();
    await back.waitFor({state:"hidden"});
    await page.locator("#find").fill("tokyo");
    await back.waitFor();await back.click();
    assert.equal(await page.locator("#find").inputValue(),"");
    await page.locator('.track.now[data-i="0"]').waitFor();
  });
}

/* The Library: filter, order, shelves inside shelves. */
async function shelves(browser) {
  await scenario(browser,{hash:"#/library/playlists"},async({page,requests})=>{
    const names=()=>page.locator("#shelf-wall .sleeve-name b").allInnerTexts();
    assert.equal(await page.locator("#shelf-count").innerText(),"8 playlists · 420 songs");
    await page.locator("#shelf-find").fill("cafe");
    assert.deepEqual(await names(),["Café Aurora"]);
    assert.equal(await page.locator("#shelf-count").innerText(),"1 of 8 playlists");
    await page.locator("#shelf-find").fill("zzz");
    assert.match(await page.locator("#shelf-wall").innerText(),/No playlist has that name/);
    await page.locator("#shelf-find").press("Escape");
    assert.equal((await names()).length,8);
    await page.locator("#shelf-order").selectOption("title");
    const byName=playlists.map(p=>p.title).sort((a,b)=>a.localeCompare(b));
    assert.deepEqual(await names(),byName);
    assert.deepEqual(await page.locator("#spines .name").allInnerTexts(),byName,"the sidebar follows");
    await page.locator("#shelf-order").selectOption("most");
    assert.equal((await names())[0],"Café Aurora");
    await page.evaluate(()=>pinLocally({id:"PL0"}));
    await page.waitForFunction(()=>document.querySelector("#shelf-wall .sleeve-name b")?.textContent==="Sunset drive");
    await page.reload();await page.locator("#shelf-wall .sleeve").first().waitFor();
    assert.equal(await page.locator("#shelf-order").inputValue(),"most","the order is kept");
    await page.locator("#shelf-find").fill("vinyl");await page.locator("#shelf-find").press("Enter");
    await page.waitForFunction(()=>location.hash==="#/playlist/PL3");

    await page.evaluate(()=>go("library","upload_albums"));
    await page.locator(".inner-shelves").waitFor();
    assert.equal(await page.locator('.chips [aria-current="true"]').innerText(),"Uploads");
    assert.equal(await page.locator('.inner-shelves [aria-current="true"]').innerText(),"Albums");
    assert.equal(requests.findLast(r=>r.name==="get_library").args.section,"upload_albums");
    await page.evaluate(()=>go("library","history"));
    await page.locator('.chips [aria-current="true"]',{hasText:"History"}).waitFor();
    assert.equal(await page.locator(".inner-shelves").count(),0);
  });
  await scenario(browser,{width:390,height:844,hash:"#/library/history"},async({page})=>{
    await page.locator(".track").first().waitFor();
    const seen=()=>page.evaluate(()=>{const a=document.querySelector('.chips [aria-current="true"]').getBoundingClientRect();return a.left>=0&&a.right<=innerWidth;});
    assert.ok(await seen(),"the chosen shelf is in sight on a phone");
    // The page is drawn before its fonts arrive on a slow start.
    await page.route("**/*.woff2",async route=>{await new Promise(r=>setTimeout(r,900));await route.fallback();});
    await page.reload();await page.locator(".track").first().waitFor();
    await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(100);
    assert.ok(await seen(),"it stays in sight when the fonts come late");
  });
  await scenario(browser,{hash:"#/library/albums",fail:["get_library"]},async({page})=>{
    await page.locator("#again").waitFor();
    assert.equal(await page.locator(".chips a").count(),9,"the shelves stay when one of them fails");
  });
}

/* Notes at the bottom of the window. */
async function notes(browser) {
  await scenario(browser,{},async({page})=>{
    await page.evaluate(()=>{toast("Playing next.");toast("Playing next.");});
    assert.equal(await page.locator(".toast").count(),1,"the same words are not stacked");
    await page.locator(".toast").getByRole("button",{name:"Dismiss"}).click();
    assert.equal(await page.locator(".toast").count(),0);
    await page.evaluate(()=>{window.undone=0;toast("Removed 2 songs.","Undo",()=>{undone++;});});
    await page.locator(".toast").getByRole("button",{name:"Undo"}).click();
    assert.deepEqual(await page.evaluate(()=>[undone,document.querySelectorAll(".toast").length]),[1,0]);
    await page.evaluate(()=>{for(let i=0;i<7;i++)toast("Note "+i);});
    assert.deepEqual(await page.locator(".toast > span").allInnerTexts(),["Note 3","Note 4","Note 5","Note 6"]);
    // Read at your own speed: resting on a note stops its clock.
    await page.evaluate(()=>document.querySelectorAll(".toast").forEach(t=>t.remove()));
    await page.clock.install();
    await page.evaluate(()=>toast("Stay."));
    await page.locator(".toast").hover();
    await page.clock.runFor(20000);
    assert.equal(await page.locator(".toast").count(),1);
    await page.mouse.move(5,5);
    await page.clock.runFor(6000);
    assert.equal(await page.locator(".toast").count(),0);
  });
}

/* Letters find an item in a menu. */
async function menus(browser) {
  await scenario(browser,{},async({page})=>{
    await page.locator("#p-dots").click();
    const at=()=>page.evaluate(()=>document.activeElement.textContent.trim());
    assert.equal(await at(),"Play next");
    await page.keyboard.press("End");assert.equal(await at(),"Open in YouTube Music");
    await page.keyboard.press("Home");assert.equal(await at(),"Play next");
    await page.keyboard.type("go");assert.equal(await at(),"Go to artist");
    await page.waitForTimeout(750);
    await page.keyboard.press("c");assert.equal(await at(),"Copy link");
    await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(()=>[menu.hidden,document.activeElement.id]),[true,"p-dots"]);
  });
}

/* Volume and places in the song from the keyboard, and typed orders in the quick actions. */
async function orders(browser) {
  await scenario(browser,{},async({page})=>{
    const sound=()=>page.evaluate(()=>[player.volume,player.muted]);
    await page.evaluate(()=>setVolume(50));
    await page.keyboard.press("+");await page.keyboard.press("Control+ArrowUp");
    assert.deepEqual(await sound(),[60,false]);
    assert.equal(await page.locator("#vol-tip").innerText(),"60%");
    await page.keyboard.press("-");await page.keyboard.press("m");
    assert.deepEqual(await sound(),[55,true]);
    await page.keyboard.press("m");
    await page.evaluate(()=>{setVolume(0);});
    assert.equal(await page.locator("#b-mute").getAttribute("aria-label"),"Unmute");
    await page.locator("#b-mute").click();
    assert.deepEqual(await sound(),[55,false],"the last loud volume comes back");
    await page.evaluate(()=>document.activeElement.blur());
    await page.keyboard.press("5");
    assert.equal(await page.evaluate(()=>player.time),100);
    await page.keyboard.press("0");
    assert.equal(await page.evaluate(()=>player.time),0);
    assert.match(await page.locator("#b-next").getAttribute("title"),/^Next: Vento Norte by Casa Azul/);

    const type=async(text,name)=>{
      await page.keyboard.press("Control+j");await page.locator("#command-q").fill(text);
      assert.equal(await page.locator("#cmd-0 span").innerText(),name);
      await page.keyboard.press("Enter");await page.locator("#dialog").waitFor({state:"hidden"});
    };
    await type("volume 30","Set the volume to 30%");assert.deepEqual(await sound(),[30,false]);
    await type("1.5x","Play at 1.5× speed");assert.equal(await page.evaluate(()=>player.speed),1.5);
    assert.equal(await page.locator("#b-speed").innerText(),"1.5×");
    await type("2:10","Jump to 2:10 in this song");assert.equal(await page.evaluate(()=>player.time),130);
    await type("sleep 20","Stop the music in 20 minutes");assert.ok(await page.evaluate(()=>player.sleepAt>Date.now()));
    for (const nonsense of ["volume 400","9:99","speed 0"]) assert.equal(await page.evaluate(t=>typedOrder(t),nonsense),null,nonsense);
    await page.keyboard.press("Control+j");await page.locator("#command-q").fill("set");
    assert.equal(await page.locator("#cmd-0 span").innerText(),"Settings","names that begin with the letters come first");
  });
}

/* Settings: the sheet of keys and the look for a newer version. */
async function about(browser) {
  let answer={installed:"5.1.1",latest:"5.1.1",newer:false,url:""};
  await scenario(browser,{hash:"#/settings",override:name=>name==="check_for_updates"?answer:undefined},async({page,requests})=>{
    const asked=()=>requests.filter(r=>r.name==="check_for_updates").length;
    assert.equal(asked(),0,"nothing is asked without a click");
    await page.locator("#update").click();
    await page.getByText("You have the latest version.").waitFor();
    answer={...answer,latest:"9.1.0",newer:true,url:"https://github.com/marcosbvkl/Moresic/releases/tag/v9.1.0"};
    await page.locator("#update").click();
    const link=page.locator("#update-acts a");await link.waitFor();
    assert.equal(await link.getAttribute("href"),answer.url);
    assert.equal(asked(),2);
    await page.locator('#set-nav a[href$="/app"]').click();
    assert.ok(await page.evaluate(()=>document.getElementById("set-app").getBoundingClientRect().top<innerHeight));
    await page.locator("#keys").click();
    assert.equal(await page.locator(".keys section").count(),3);
    await page.keyboard.press("Escape");
    await page.evaluate(()=>{go("home");quickActions();});
    await page.locator("#command-q").fill("updates");await page.keyboard.press("Enter");
    await page.waitForFunction(()=>location.hash==="#/settings/app");
    await page.locator("#update-acts a").waitFor();
    assert.equal(asked(),3);
  });
  await scenario(browser,{hash:"#/settings/app",fail:["check_for_updates"]},async({page})=>{
    await page.locator("#update").click();
    await page.getByText("The connection is offline.").waitFor();
    assert.equal(await page.locator("#update").isEnabled(),true);
  });
}
(async()=>{
  const browser=await launch();
  try {
    for(const test of [rows,finding,shelves,notes,menus,orders,about]) {
      if(process.argv.length===2 || process.argv.includes(test.name)){await test(browser);console.log("Passed",test.name);}
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
