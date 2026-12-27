/* node tests/ui/import.cjs. Every request, including confirmed creations, terminates in fixture.cjs. */
const assert = require("node:assert/strict");
const {launch, fixture, songs} = require("./fixture.cjs");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const id = n => songs[n].videoId;
const link = n => "https://music.youtube.com/watch?v=" + id(n);
const create = requests => requests.filter(r=>r.name==="create_playlist").map(r=>r.args);
const yes = page => page.locator("#dialog [value=yes]");
const no = page => page.locator("#dialog [data-no]");

async function start(browser, options={}) {
  return fixture(browser, {
    hash:"#/tools", ...options, override:async (name,args)=>{
      if (name==="match_songs") {
        if (args.songs.some(s=>s.includes("Delay"))) await delay(440);
        const matches=args.songs.map(s=>s.startsWith("Alpha") ?
          {videoId:id(0),options:[]} : {videoId:null,options:s.startsWith("East") ? songs.slice(1,4) : []});
        return {matches,tracks:matches.filter(m=>m.videoId).map(()=>songs[0]),
          not_found:args.songs.filter((_,i)=>!matches[i].videoId)};
      }
      if (name==="search_music") return {results:songs.slice(4,8)};
      if (name==="create_playlist") {
        return {playlist_id:"preview-only", title:args.title, added:args.video_ids.length};
      }
    },
  });
}
async function open(page) {
  await page.evaluate(()=>{ importDialog(); });
  await page.locator("#dialog .imp-start").waitFor();
}

async function parser(page) {
  const parse=(source,name="")=>page.evaluate(([value,label])=>parseList(value,label),[source,name]);
  const csv = '\ufeffTrack Name,Artist Name(s),Video ID,Track URI,Duration (ms)\r\n' +
    '"Alpha, Beta","Green;Blue",'+id(1)+',spotify:track:123,120000\r\n' +
    '"Two\nLines","Ana ""Rei"", Lu",,spotify:track:456,184000\r\n' +
    '"Alpha, Beta",Green,'+id(1)+',,120000';
  const [p] = await parse(csv,"Collected");
  assert.equal(p.title,"Collected");
  assert.deepEqual(p.ids,[id(1),id(1)]);
  assert.deepEqual(p.lines,['Ana "Rei", Lu - Two Lines (3:04)']);
  assert.deepEqual(p.rows.map(r=>r.source),[id(1),"",id(1)]);
  assert.equal(p.rows[0].label,"Green;Blue - Alpha, Beta");
  const [pt] = await parse('sep=;\nNome da faixa;Nome do artista;ID do vídeo;Link\n"Flor; noite";João;;\nArco;Céu;;'+link(2));
  assert.deepEqual(pt.lines,["João - Flor; noite"]);
  assert.deepEqual(pt.ids,[id(2)]);
  const [album] = await parse('Track Name,Artist Name(s),Album Name,Track URI,Duration (ms)\nLive,Mara - Sol,Céu,spotify:track:123,192000');
  assert.deepEqual(album.lines,['artist:"Mara - Sol" title:"Live" album:"Céu" (3:12)']);
  const [plain] = await parse("My First, Song\nHummingbird\nwill.i.am - Mr.Brightside\nabcdEFGhIJK");
  assert.deepEqual(plain.lines,["My First, Song","Hummingbird","will.i.am - Mr.Brightside"]);
  assert.deepEqual(plain.ids,["abcdEFGhIJK"]);
  assert.deepEqual((await parse("Video ID\nabcdefghijk"))[0].ids,["abcdefghijk"]);
  const tsv = await parse("Playlist Name\tTrack Name\tArtist Name(s)\tVideo ID\nOne\tMar\tCasa Azul\t\nTwo\tSand\tHills\t"+id(4));
  assert.deepEqual(tsv.map(p=>p.title),["One","Two"]);
  assert.deepEqual(tsv[0].lines,["Casa Azul - Mar"]);
  assert.deepEqual(tsv[1].ids,[id(4)]);
  const [takeout]=await parse("Video ID,Time Added\n"+id(5)+",2026");
  assert.deepEqual(takeout.ids,[id(5)]);
  const [mix]=await parse(["1. Author - Song",link(5)+"&list=PL0", "youtu.be/"+id(6)+"?t=45",
    "https://youtube.com/shorts/"+id(7), "https://www.youtube.com/playlist?list=PL999",
    "https://unrelated.invalid/watch?v="+id(8), "https://youtube.com.evil.invalid/watch?v="+id(9),
    "https://music.youtube.com/playlist?list=PL1&v="+id(10),"https://youtube.com/watch?v=bad",
    "spotify:track:1234","javascript:alert(1)",id(5),"2) Author - Song"].join("\n"));
  assert.deepEqual(mix.ids,[id(5),id(6),id(7),id(5)]);
  assert.deepEqual(mix.lines,["Author - Song","Author - Song"]);
  assert.equal(mix.ignored,7);
  const [m3u]=await parse(["#EXTM3U","#PLAYLIST:Evening","#EXTINF:195,Title, artist",link(2),
    "#EXTINF:193,Unusable","C:\\Music\\track.mp3","#EXTINF:180,Another",link(2),
    "#EXTINF:-1,Outside","https://outside.invalid/list.m3u8"].join("\n"));
  assert.equal(m3u.title,"Evening");
  assert.deepEqual(m3u.ids,[id(2),id(2)]);
  assert.deepEqual(m3u.lines,[]);
  assert.equal(m3u.ignored,2);
  assert.equal(m3u.rows[0].label,"Title, artist");
  const backup = await parse(JSON.stringify({playlists:[
    {title:"One",tracks:[{videoId:id(0)}, {artists:[{name:"Paula"}],title:"Calor"}, {videoId:id(0)}]},
    {title:"Two",tracks:[{artist:"Sol",title:"Rain"}]},
  ]}));
  assert.deepEqual(backup[0].ids,[id(0),id(0)]);
  assert.deepEqual(backup[0].lines,["Paula - Calor"]);
  assert.deepEqual(backup[1].lines,["Sol - Rain"]);
  await assert.rejects(()=>parse("Track Name,Artist Name(s)\n\"Broken,Artist"),/unfinished/);
  await assert.rejects(()=>parse('{"playlists":'),/damaged/);
}

async function mixed(browser) {
  const {page,context,requests,errors}=await start(browser);
  try {
    page.setDefaultTimeout(10000);
    await parser(page);
    await open(page);
    const source = [link(1),"Alpha - Certain","East - Maybe",link(1),"East - Maybe",
      "Missing - <img src=x onerror=window.bad=true>","Never - Heard","https://example.invalid/"+id(5)].join("\n");
    await page.locator(".imp-paste textarea").fill(source);
    await yes(page).click();
    await page.locator("#import-totals").waitFor();
    assert.equal(requests.find(r=>r.name==="match_songs").args.songs.length,4);
    assert.equal(await yes(page).isDisabled(),true);
    assert.equal(await page.locator("#dialog .imp-item img").count(),0);
    assert.deepEqual(create(requests),[]);
    await page.locator("#import-repeat").check();
    await page.locator(".imp-choice").nth(1).click();
    assert.equal(await page.locator(".imp-item.pending").count(),2);
    assert.equal(await page.evaluate(()=>window.bad),undefined);
    const search=page.locator("#import-query");
    await search.fill("https://example.invalid/watch?v="+id(3));
    await search.press("Enter");
    assert.ok(!requests.some(r=>r.name==="search_music"));
    await search.fill("Author Storm");
    await search.press("Enter");
    await page.locator(".imp-choice").first().click();
    assert.equal(requests.find(r=>r.name==="search_music").args.query,"Author Storm");
    await page.locator("#import-skip-all").click();
    assert.equal(await yes(page).isEnabled(),true);
    await page.locator("#import-skip-all").click();
    assert.equal(await yes(page).isDisabled(),true);
    await page.locator("[data-skip]").first().click();
    await yes(page).click();
    await page.locator("#import-back").waitFor();
    assert.deepEqual(create(requests),[]);
    assert.match(await page.locator(".imp-confirm").innerText(), /6 songs/);
    await page.locator("#import-back").click();
    await page.locator("#import-rows").waitFor();
    await yes(page).click();
    await page.locator('[name="title0"]').fill("Reviewed");
    await page.locator('[name="description"]').fill("Mock confirmation");
    assert.deepEqual(create(requests),[]);
    await yes(page).click();
    await page.getByText("Created Reviewed.",{exact:false}).first().waitFor();
    assert.equal(create(requests).length,1);
    assert.deepEqual(create(requests)[0],{
      title:"Reviewed", video_ids:[id(1),id(0),id(2),id(1),id(2),id(4)],
      allow_duplicates:true,privacy:"PRIVATE",profile:"tester",description:"Mock confirmation",
    });
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}

async function multiple(browser) {
  const {page,context,requests,errors}=await start(browser,{width:350,height:720,night:true});
  try {
    page.setDefaultTimeout(9000);
    await open(page);
    const data = {playlists:[
      {title:"A & B",tracks:Array.from({length:15},(_,i)=>({videoId:id(i)}))},
      {title:"Another",description:"A saved list",tracks:[{videoId:id(4)},{title:"Cloud",artist:"Alpha"}]},
    ]};
    await page.locator("#import-source").setInputFiles({
      name:"Backup.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(data))
    });
    await page.waitForFunction(()=>document.querySelector("#i-name")?.textContent==="Backup.json");
    await yes(page).click();
    await page.locator("#import-next").click();
    await page.locator('[data-row="12"] [data-skip]').click();
    await page.locator("#import-group").selectOption("1");
    assert.equal(await page.locator(".imp-item").count(),2);
    for(const w of [320,350,760,1050]) {
      await page.setViewportSize({width:w,height:720});
      assert.ok(await page.locator("#dialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"overflow at "+w);
    }
    await yes(page).click();
    await page.locator("#import-back").waitFor();
    assert.deepEqual(create(requests),[]);
    await page.locator('[name="title1"]').fill("Second list");
    await yes(page).click();
    await page.getByText("Created 2 playlists.",{exact:false}).first().waitFor();
    const output=create(requests);
    assert.equal(output.length,2);
    assert.deepEqual(output[0].video_ids,data.playlists[0].tracks.filter((_,i)=>i!==12).map(t=>t.videoId));
    assert.equal(output[1].title,"Second list");
    assert.equal(output[1].description,"A saved list");
    assert.deepEqual(output[1].video_ids,[id(4),id(0)]);
    assert.ok(output.every(x=>x.privacy==="PRIVATE"&&x.profile==="tester"));
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}

async function cancelled(browser) {
  const {page,context,requests,errors}=await start(browser);
  try {
    await open(page);
    await page.locator(".imp-paste textarea").fill("Delay - Unresolved");
    await yes(page).click();
    await page.locator(".imp-matching").waitFor();
    await no(page).click();
    await open(page);
    await delay(640);
    assert.ok(await page.locator(".imp-start").isVisible());
    await page.locator(".imp-paste textarea").fill(link(4));
    await yes(page).click();
    await page.locator("#import-rows").waitFor();
    await yes(page).click();
    await page.locator("#import-back").waitFor();
    await page.evaluate(()=>state.status.profile="someone-else");
    await yes(page).click();
    await page.getByText(/Your account changed/).first().waitFor();
    assert.deepEqual(create(requests),[]);
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}

async function interrupted(browser) {
  const {page,context,requests,errors}=await fixture(browser,{
    hash:"#/tools",fail:["match_songs"],override:(name,args)=>{
      if (name==="create_playlist") return {
        playlist_id:"fake-"+args.title,title:args.title,added:args.title==="Second" ? 1 : args.video_ids.length,
      };
    },
  });
  try {
    page.setDefaultTimeout(9000);
    await open(page);
    const data = {playlists:[
      {title:"First",tracks:[{videoId:id(1)},{title:"Unknown",artist:"A"}]},
      {title:"Second",tracks:[{videoId:id(2)},{videoId:id(3)}]},
      {title:"Third",tracks:[{videoId:id(4)}]},
    ]};
    await page.locator(".imp-paste textarea").fill(JSON.stringify(data));
    await yes(page).click();
    await page.getByText(/Couldn’t check 1 name/).first().waitFor();
    assert.equal(await yes(page).isDisabled(),true);
    assert.deepEqual(create(requests),[]);
    await page.locator("#import-skip-all").click();
    await yes(page).click();
    await page.locator("#import-back").waitFor();
    await yes(page).click();
    await page.getByText(/Import interrupted/).first().waitFor();
    assert.match(await page.locator("#dialog").innerText(),/Only 1 of 2 songs/);
    assert.deepEqual(create(requests).map(p=>p.title),["First","Second"]);
    assert.deepEqual(create(requests)[0].video_ids,[id(1)]);
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}

(async()=>{
  const browser=await launch();
  try {
    await mixed(browser);
    await multiple(browser);
    await cancelled(browser);
    await interrupted(browser);
    console.log("Import interactions passed.");
  }
  finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
