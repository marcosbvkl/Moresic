/* node tests/ui/search.cjs · fake data, no account, media or external requests. */
const assert = require("node:assert/strict");
const {launch, fixture, songs, playlists} = require("./fixture.cjs");

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function desktop(browser) {
  const malicious = '<img src=x onerror="window.bad=true"> & <b>north</b>';
  const {context, page, requests, errors} = await fixture(browser, {
    hash: "#/search",
    override: async (name, args) => {
      if (name === "search" && args.query === "slow") {
        await delay(470);
        return {top: {...songs[0], title: "Old result"}, songs: [], mine: []};
      }
      if (name === "search_library" && args.query === "half") {
        await delay(440);
        return {tracks: [{...songs[0], title: "Obsolete suggestion"}], playlists: []};
      }
      if (name === "search" && args.query === malicious) return {top: {...songs[0], title: malicious}, songs: [], mine: []};
      if (name === "get_radio") return {tracks:[{...songs[0], videoId:"different00"}]};
      if (name === "search_music" && args.type === "albums") {
        return {results: playlists.map(p => ({...p, kind: "album"}))};
      }
      if (name === "search_by_description") return {tracks: songs.slice(0, 5)};
    },
  });
  try {
    const q = page.locator("#q");
    const tab = name => page.locator('.search-scope[href$="/' + name + '"]');
    const shown = selector => page.locator(selector).first().waitFor({state:"visible"});
    const hidden = selector => page.locator(selector).first().waitFor({state:"hidden"});

    // Examples are editable. IME composition and stale network responses cannot select old rows.
    await shown("#search-now");
    await page.locator("[data-example='0']").click();
    assert.equal(await q.inputValue(), 'artist:"Casa Azul"');
    assert.equal(await q.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), "Casa Azul");
    await q.press("Escape");
    assert.equal(await q.getAttribute("aria-expanded"), "false");
    const firstRequest = page.waitForRequest(r => r.url().endsWith("/search_library") && r.postDataJSON().query === "half");
    await q.fill("half");
    await firstRequest;
    await q.fill("finished");
    await shown("#sg-0");
    await q.press("ArrowDown");
    assert.equal(await q.getAttribute("aria-activedescendant"), "sg-0");
    await page.waitForTimeout(520);
    assert.ok(!(await page.locator("#sugg").innerText()).includes("Obsolete suggestion"));
    assert.equal(await q.getAttribute("aria-activedescendant"), "sg-0");
    await q.press("ArrowUp");
    await q.press("ArrowRight");
    assert.equal(await q.inputValue(), "Arches");
    await q.press("Escape");
    await q.dispatchEvent("compositionstart");
    await q.fill("振動");
    await hidden("#sugg");
    await q.dispatchEvent("compositionend");
    await shown("#sugg");
    await q.press("Escape");
    await q.fill("slow");
    await q.press("Enter");
    await shown(".search-scopes");
    await q.fill(malicious);
    await q.press("Enter");
    await shown(".search-title");
    await page.waitForTimeout(560);
    assert.equal(await page.locator(".search-title").textContent(), malicious);
    assert.equal(await page.locator("#title").textContent(), malicious);
    assert.equal(await page.evaluate(() => window.bad), undefined);
    assert.equal(await page.locator(".search-title img").count(), 0);

    // Scope navigation, accessible builder, removable chips and local sorting/filtering.
    await tab("songs").click();
    await shown("#search-sort");
    await page.locator("#search-filters").click();
    await page.locator(".search-form [name='terms']").fill("rain");
    await page.locator(".search-form [name='artist']").fill("Casa Azul");
    await page.locator(".search-form [name='exclude']").fill("live, piano version");
    await page.locator(".search-form button[type=submit]").click();
    await shown("[data-filter]");
    assert.equal(await q.inputValue(), 'rain artist:"Casa Azul" -live -"piano version"');
    assert.equal(await page.locator("[data-filter]").count(), 3);
    await page.locator("[data-filter]").last().click();
    await page.waitForFunction(() => document.querySelectorAll("[data-filter]").length === 2);
    assert.equal(await q.inputValue(), 'rain artist:"Casa Azul" -live');
    assert.ok(page.url().endsWith("/songs"));
    await page.locator("#search-sort").selectOption("titleDesc");
    assert.match(await page.locator("#hits .track .t").first().textContent(), /^Where the Light Falls/);
    await page.locator("#search-within").fill("Casa Azul");
    assert.equal(await page.locator("#search-tally").textContent(), "4 of 32 songs");
    await page.locator("#search-duration").selectOption("long");
    await shown("#filter-empty");
    assert.equal(await page.locator("#all").isDisabled(), true);
    await page.locator("#filter-empty [data-clear]").click();
    assert.equal(await page.locator("#search-tally").textContent(), "32 songs");
    await page.locator("#search-liked").check();
    assert.equal(await page.locator("#search-tally").textContent(), "8 of 32 songs");
    await tab("albums").click();
    await shown("#search-groups .sleeve");
    await page.locator("#search-sort").selectOption("title");
    assert.equal(await page.locator("#search-groups .sleeve b").first().textContent(), "A long way home");

    // Local searches and history entries keep their scope. Removing a local entry never edits the account.
    await tab("library").click();
    // Albums also has a filter box. Wait for the new route to own the input.
    await shown('.search-scope[aria-current="page"][href$="/library"]');
    await shown("#search-within");
    const start = requests.length;
    await q.fill("local-only");
    await shown("#sg-0");
    await page.waitForTimeout(320);
    await q.press("Enter");
    await page.waitForURL("**/#/search/local-only/library");
    await shown("#search-within");
    assert.deepEqual(requests.slice(start).filter(x => x.name === "peek" || x.name === "search"), []);
    await page.locator("#search-pin").click();
    assert.equal(await page.locator("#search-pin").getAttribute("aria-pressed"), "true");
    await page.locator(".search-kicker").click();
    await shown("#search-history");
    assert.equal(await page.locator('#search-history a[href$="/local-only/library"]').count(), 2);
    await page.keyboard.press("Control+k");
    await shown("#sg-0");
    await q.press("ArrowDown");
    await q.press("Shift+Delete");
    await q.press("Escape");
    assert.equal(await page.locator('#search-history a[href$="/local-only/library"]').count(), 1);
    await page.locator("#search-history [data-clear]").click();
    assert.equal(await page.locator("#search-history [data-remove=recent]").count(), 0);
    await page.locator("#toasts").getByRole("button", {name:"Undo"}).first().click();
    assert.ok(await page.locator("#search-history [data-remove=recent]").count());
    await page.locator("#remember-searches").uncheck();
    await q.fill("private");
    await q.press("Enter");
    await shown(".top-hit");
    await page.locator(".search-kicker").click();
    await shown("#search-history");
    assert.ok(!(await page.locator("#search-history").innerText()).includes("private"));
    assert.ok(requests.every(r => r.name !== "forget_search"));

    await q.fill("https://example.invalid/?v=test0000001");
    await hidden("#sugg");
    await q.press("Enter");
    assert.ok(!requests.some(r => r.name === "get_radio" || r.args.query?.includes("example.invalid")));
    await q.fill("https://youtu.be/test0000001");
    await q.press("Enter");
    await page.getByText("No playable song was found for that link.", {exact:true}).waitFor();
    assert.equal(requests.find(r => r.name === "get_radio").args.video_id, "test0000001");
    await q.fill("https://music.youtube.com/playlist?list=PL0");
    await q.press("Enter");
    await page.waitForURL("**/#/playlist/PL0");
    await page.evaluate(() => { location.hash = "#/search//describe"; });
    await page.locator("#oracle input").fill("Quiet music by the sea");
    await page.locator("#oracle input").press("Enter");
    await shown("#search-tally");
    assert.equal(await page.locator("#search-tally").textContent(), "5 songs");
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function switchAccount(browser) {
  const {context, page, requests, errors} = await fixture(browser, {
    hash:"#/search",
    override:async (name, args) => {
      if (name === "peek" && args.query === "waiting") {
        await delay(450);
        return {songs:[{...songs[0], title:"Previous profile song"}]};
      }
    }
  });
  try {
    const q = page.locator("#q");
    const profile = value => page.evaluate(value => { state.status.profile = value; }, value);
    await page.locator("#search-history").waitFor();
    await profile("first-test-profile");
    await q.fill("precious");
    await q.press("Enter");
    await page.locator("#search-pin").click();
    await page.locator(".search-kicker").click();
    await page.locator("#search-history a").first().waitFor();
    await q.fill("waiting");
    await page.waitForTimeout(310);
    await profile("second-test-profile");
    await page.waitForTimeout(570);
    assert.ok(!await page.locator("#sugg").isVisible());
    assert.ok(!(await page.locator("#sugg").innerText()).includes("Previous profile song"));
    await page.evaluate(() => showSearch("", "all"));
    assert.equal(await page.locator("#search-history a").count(), 0);
    await profile("first-test-profile");
    await page.evaluate(() => showSearch("", "all"));
    assert.equal(await page.locator("#search-history a").count(), 2);
    assert.ok(requests.some(r => r.name === "peek" && r.args.query === "waiting"));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function savedSources(browser) {
  let removed = false;
  const saved = songs.slice(0, 3).map((song,i) => ({...song, title:"Song "+i, localPlays:3+i}));
  const {context, page, requests, errors} = await fixture(browser, {
    hash:"#/search",
    override: (name,args) => {
      if (name === "search_library") {
        const tracks = removed ? [] : args.offset ? saved.slice(2) : saved.slice(0, 2);
        const next = args.offset || removed ? null : 2;
        return {query:args.query, tracks, playlists:[], next, revision:Number(removed)};
      }
    },
  });
  try {
    const q = page.locator("#q");
    await page.locator("[data-local-search=later]").waitFor();
    const start = requests.length;
    await q.fill('in:"Road trip" is:later');
    await page.locator("#sg-0").waitFor();
    await page.waitForTimeout(300);
    await q.press("Escape");
    await page.locator("[data-local-search=later]").click();
    await page.locator(".device-note").waitFor();
    assert.equal(await q.inputValue(), "is:later");
    await page.locator("#local-more").click();
    await page.waitForFunction(() => document.querySelector("#search-tally")?.textContent==="3 songs");
    assert.equal(await page.locator("#local-more").count(), 0);
    await page.locator("#search-sort").selectOption("played");
    assert.equal(await page.locator("#hits .track .t").first().textContent(), "Song 2");
    await page.locator("#search-filters").click();
    await page.locator('.device-filter [name="playlist"]').fill("Road trip");
    await page.locator('.device-filter [value="unplayed"]').check();
    await page.locator('.search-form button[type="submit"]').click();
    await page.waitForFunction(()=>document.querySelectorAll("[data-filter]").length===3);
    assert.equal(await q.inputValue(), 'in:"Road trip" is:later is:unplayed');
    assert.ok(page.url().endsWith("/library"));
    assert.equal(await page.locator("#search-category").count(), 0);
    await page.locator("[data-filter]").last().click();
    await page.waitForFunction(()=>document.querySelectorAll("[data-filter]").length===2);
    assert.equal(await q.inputValue(), 'in:"Road trip" is:later');
    await page.locator("#search-pin").click();
    removed = true;
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent("collectionchange",{detail:{op:"remove",kind:"later"}})));
    await page.locator(".search-empty").first().waitFor();
    assert.match(await page.locator(".search-empty").first().innerText(), /No matches on this device/);
    assert.ok(!requests.slice(start).some(r=>["search","search_music","peek","suggest","search_by_description"].includes(r.name)));
    for(const width of [320, 390, 720, 1024]) {
      await page.setViewportSize({width,height:690});
      assert.ok(await page.locator("#stage").evaluate(el=>el.scrollWidth <= el.clientWidth+1), "Saved search overflow at "+width);
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function mobileOffline(browser) {
  const {context, page, errors} = await fixture(browser, {hash:"#/search/water/all", night:true, width:390, height:760, fail:["search", "peek"]});
  try {
    await page.locator(".search-notice [data-retry]").waitFor();
    assert.match(await page.locator(".search-notice").innerText(), /device/);
    assert.equal(await page.locator("#search-results .short").count(), 4);
    await page.locator(".search-notice [data-retry]").click();
    await page.locator(".search-notice").waitFor();
    const q = page.locator("#q");
    for (const width of [320, 390, 630, 920, 1270]) {
      await page.setViewportSize({width, height:710});
      await q.fill("water " + width);
      await page.locator("#sg-0").waitFor();
      const box = await page.locator("#sugg").boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= 710, JSON.stringify(box));
      await q.press("Escape");
      assert.ok(await page.locator("#stage").evaluate(el => el.scrollWidth <= el.clientWidth + 1), "overflow at " + width);
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function independentResults(browser) {
  let release, version=1;
  const pending = new Promise(resolve => { release = resolve; });
  const {context, page, requests, errors} = await fixture(browser, {
    hash:"#/search/Orion/all", override:async (name) => {
      if (name === "search") return {top:songs[0],songs:[songs[0]]};
      if (name === "search_library") {
        await pending;
        return {tracks:[songs[0], {...songs[1], title:"Device result " + version}], playlists:[]};
      }
    },
  });
  try {
    await page.locator(".top-hit").waitFor();
    assert.equal(await page.locator("#search-results").getAttribute("aria-busy"), "false");
    release();
    const shelf=page.locator(".search-device-shelf");
    await shelf.getByText("Device result 1").waitFor();
    assert.equal(await shelf.locator(".short").count(),1,"Do not duplicate the featured song");
    version++;
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent("collectionchange",{detail:{kind:"later"}})));
    await shelf.getByText("Device result 2").waitFor();
    assert.equal(requests.filter(r => r.name === "search").length,1);
    version++;
    await page.evaluate(()=>{state.status.profile="second-profile";});
    await page.locator('.search-scope[href$="/albums"]').click();
    await page.locator("#search-local").getByText("Device result 3").waitFor();
    assert.equal(requests.filter(r => r.name === "search_library").length,3,"Device matches stay with their profile");
    assert.deepEqual(errors,[]);
  } finally { release(); await context.close(); }
}

async function albumLoading(browser) {
  const {context, page, errors, requests} = await fixture(browser, {hash:"#/search/Orion/all", width:1024, height:650});
  let attempts = 0, release, finish;
  const slow = new Promise(resolve => { release = resolve; });
  const retry = new Promise(resolve => { finish = resolve; });
  try {
    const album = {id:"MPRE1", title:"Night", kind:"album", releaseType:"Album", artists:"Orion", year:"2025"};
    const single = {...album, id:"MPRE2", title:"Morning", releaseType:"Single"};
    await page.route("**/api/do/search_music", async route => {
      attempts++;
      if (attempts === 1) {
        await slow;
        return route.fulfill({json:{results:[{...single, title:"Obsolete"}]}});
      }
      if (attempts === 2) return route.fulfill({status:503, json:{detail:"Provider temporarily unavailable."}});
      if (attempts === 3) {
        await retry;
        return route.fulfill({json:{results:[album, single]}});
      }
      if (attempts === 4) return route.fulfill({headers:{"X-Stale":"1"}, json:{results:[album, single]}});
      return route.fulfill({status:500, json:{detail:"Refresh failed."}});
    });
    await page.locator('.search-scope[href$="/albums"]').click();
    const local = page.locator("#search-local .short").first(), state = page.locator("#search-progress");
    await local.waitFor();
    assert.match(await state.innerText(), /Searching albums/);
    assert.equal(await page.locator("#search-results").getAttribute("aria-busy"), "true");
    await state.getByText(/taking longer/).waitFor();
    assert.ok(await local.isVisible());
    await state.getByRole("button", {name:"Retry"}).press("Enter");
    await state.getByText(/Couldn’t load albums.*Provider temporarily/).waitFor();
    assert.ok(await state.evaluate(el=>el===document.activeElement));
    assert.ok(await local.isVisible());
    assert.equal(await page.locator("#search-results").getAttribute("aria-busy"), "false");
    await state.getByRole("button", {name:"Retry"}).click();
    assert.ok(await local.isVisible());
    finish();
    await page.locator("#search-format").waitFor();
    release();
    await page.locator("#search-format").selectOption("Single");
    assert.deepEqual(await page.locator("#search-groups .sleeve b").allTextContents(), ["Morning"]);
    assert.equal(await page.locator("#search-tally").textContent(), "1 of 2 results");
    await page.locator(".search-list-filters [data-clear]").click();
    assert.deepEqual(await page.locator("#search-groups .sleeve b").allTextContents(), ["Night","Morning"]);
    assert.ok(await page.locator("#search-groups .sleeve .n").first().evaluate(el=>
      el.getBoundingClientRect().bottom <= $("stage").getBoundingClientRect().bottom));
    assert.equal(await state.innerText(), "");
    assert.equal(requests.filter(r => r.name === "search_library").length, 1, "Tab changes and retries must reuse local matches");
    await page.setViewportSize({width:925,height:630});
    await page.evaluate(()=>setDock(true));
    await page.locator("#nav-resizer").press("End");
    await page.waitForFunction(()=>{
      const link=document.querySelector(".search-scope[aria-current]"), strip=link.parentElement.getBoundingClientRect();
      const box=link.getBoundingClientRect();
      return box.left>=strip.left-1 && box.right<=strip.right+1;
    });
    await page.evaluate(()=>reload());
    await state.getByText(/Refresh failed.*Keeping earlier/).waitFor();
    assert.equal(await page.locator("#search-groups .sleeve").count(), 2);
    assert.equal(attempts, 5);
    assert.deepEqual(errors, []);
  } finally { release(); finish(); await context.close(); }
}

async function playlistFiltering(browser) {
  const tracks = Array.from({length: 5000}, (_, i) => ({...songs[i % songs.length], title: "Section " + i, videoId:"item" + i}));
  const titles = ["Café au lait", "Café au lait (Live)", "Southern Wind", "A <b>résumé</b>", "星空の下"];
  titles.forEach((title, i) => {
    const artists = i < 3 ? "Beyoncé" : "Someone else";
    Object.assign(tracks[i], {title, artists, people:[{id:"example", name:artists}], album:"East Bay"});
  });
  const {context, page, requests, errors} = await fixture(browser, {
    hash: "#/playlist/PL0",
    override: name => name === "open_playlist" ? {
      title:"Local", playlist_id:"PL0", tracks, fetched_at:Date.now()/1000, owned:false,
    } : undefined,
  });
  try {
    const field = page.locator("#find");
    await page.waitForFunction(() => document.querySelector("#find")?.getAttribute("aria-describedby"));
    const start = requests.length;
    await page.keyboard.press("f");
    assert.ok(await field.evaluate(el => el === document.activeElement));
    const visible = () => page.evaluate(() => state.list.shown);
    await field.fill('artist:"Beyonce" album:"East Bay" "cafe au" -live');
    assert.deepEqual(await visible(), [0]);
    assert.equal(await page.locator("#tracks .t mark").textContent(), "Café au");
    assert.equal(await page.locator("#tracks .a a mark").textContent(), "Beyoncé");
    assert.equal(await page.locator("#tracks .al mark").textContent(), "East Bay");
    await field.fill("souhtern wind");
    assert.deepEqual(await visible(), [2]);
    assert.equal(await page.locator("#tracks .t mark").first().textContent(), "Southern");
    await field.fill("resume");
    assert.deepEqual(await visible(), [3]);
    assert.equal(await page.locator("#tracks .t b").count(), 0);
    assert.equal(await page.locator("#tracks .t mark").textContent(), "résumé");
    await field.fill("空の");
    assert.deepEqual(await visible(), [4]);
    await field.fill("cafe");
    await page.evaluate(() => { state.scan = { playlist: state.page.id, hits:new Set([1,2]) }; applyFilter(); });
    await page.locator("#only").click();
    assert.deepEqual(await visible(), [1]);
    await field.fill("title:southern");
    assert.deepEqual(await visible(), [2]);
    await field.press("Escape");
    assert.deepEqual(await visible(), [1,2]);
    await page.locator("#unmark").click();
    assert.equal((await visible()).length, 5000);
    assert.deepEqual(requests.slice(start).filter(r => ["search","peek","search_music","search_library"].includes(r.name)), []);
    const probe = await page.evaluate(() => {
      const tests = ["cafe", "sec", "section", "title:section artist:orion", "section -wind", "album:vinyl", "souhtern"];
      const begin = performance.now();
      for (const input of tests) trackFilter.compile(input).indices(state.data.tracks);
      return {ms: (performance.now() - begin) / tests.length,
        mixed: trackFilter.compile("cafe").mark("Cafe\u0301"),
        joined: trackFilter.compile("acdc").matches({artists:"AC/DC"}),
        excluded: trackFilter.compile('east -"late summer"').matches({title:"East · Late Summer"}),
        ligature: trackFilter.compile("strasse").mark("Straße")};
    });
    assert.equal(probe.mixed, "<mark>Cafe\u0301</mark>");
    assert.equal(probe.joined, true);
    assert.equal(probe.excluded, false);
    assert.equal(probe.ligature, "<mark>Straße</mark>");
    assert.deepEqual(errors, []);
    console.log("5,000 cached tracks, mean filter time", probe.ms.toFixed(1), "ms");
  } finally { await context.close(); }
}

(async () => {
  const browser = await launch();
  try { await desktop(browser); await switchAccount(browser); await savedSources(browser); await mobileOffline(browser); await independentResults(browser); await albumLoading(browser); await playlistFiltering(browser); console.log("Search interactions passed."); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
