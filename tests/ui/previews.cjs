/*
 * Draws the pictures in docs/previews with a fictional account.
 *   node tests/ui/previews.cjs              all of them
 *   node tests/ui/previews.cjs home deck    only these
 * MORESIC_PREVIEWS names another folder, to look at them before they replace the old ones.
 */
const {fixture,launch,songs,playlists,root}=require("./fixture.cjs");
const {stats}=require("./listening.cjs");
const fs=require("node:fs"), path=require("node:path");
const dest=path.resolve(root,process.env.MORESIC_PREVIEWS||"docs/previews");
const names=["Paper Lanterns","Slow Tide","Marble Halls","Northern Line","Saffron","Tall Grass","Two Harbors","Violeta","Low Sun","Cinder","Open Water","Halcyon","Lantern Street","Blue Tiles","September Coat","Glasshouse","After the Rain","Small Hours","Cedar","Paloma"];

/* The mood artwork doubles as cover art. No picture of a real record is used. */
async function dress(browser) {
  const page=await browser.newPage(), sheet="data:image/png;base64,"+fs.readFileSync(path.join(root,"static","stone","stations.png")).toString("base64");
  const covers=await page.evaluate(async src=>{
    const img=new Image();img.src=src;await img.decode();
    const w=img.width/3,h=img.height/2,c=document.createElement("canvas");c.width=c.height=320;
    return Array.from({length:6},(_,i)=>{c.getContext("2d").drawImage(img,i%3*w,Math.floor(i/3)*h,w,h,0,0,320,320);return c.toDataURL("image/jpeg",.9);});
  },sheet);
  await page.close();
  songs.forEach((t,i)=>{
    t.thumb=covers[(i*5+4+Math.floor(i/6))%6];
    if(i>=12)t.title=names[i-12];
    if(i){t.seconds=151+i*37%140;t.duration=Math.floor(t.seconds/60)+":"+String(t.seconds%60).padStart(2,"0");}
  });
}
const history=(name,args)=>{
  if(name==="preview")return {preview:"b".repeat(32),plays:623,songs:387,duplicates:0,skipped:32,undated:0};
  if(name==="open_playlist"){const p=playlists.find(p=>p.id===args.playlist_id)||playlists[0];return {title:p.title,playlist_id:p.id,owned:true,privacy:"PRIVATE",tracks:songs.slice(0,28).map((t,i)=>({...t,setVideoId:"row"+i})),artists:[],summary:{},fetched_at:Date.now()/1000};}
  if(name!=="get_listening_stats")return;
  const d=stats(args.days);d.seconds=52*180;d.minutes=156;
  return {...d,source:"all",rank_by:"plays",coverage:{local:52,external:d.plays-52,exact:d.plays,dated:d.plays,measured:52,overlap:3},sync:{remote:0,state:"ready",observed:1798306000,unverified:0,account:9,archive:0,matched:0}};
};
const coast=async page=>{await page.locator('[data-now-mode="coast"]').click();await page.locator("#now-focus").click();await page.locator("#front .scene.ready").waitFor({timeout:55000});};
const previews={
  coast:[1600,900,"now",{scenery:"still",quality:"high"},coast],
  moon:[1550,900,"now",{scenery:"still",quality:"high",night:true},coast],
  "coast-mobile":[390,844,"now",{scenery:"still",quality:"high"},coast],
  home:[1440,900,"home",{scenery:"still",quality:"high"},async page=>{await page.locator("#vista .scene.ready").waitFor({timeout:55000});await page.locator("#niche .scene.ready").waitFor({timeout:55000});}],
  mobile:[390,844,"home",{scenery:"still",quality:"high",night:true},page=>page.locator("#vista .scene.ready").waitFor({timeout:55000})],
  deck:[1440,900,"now",{scenery:"still",quality:"high",night:true},async page=>{await page.locator('[data-now-mode="deck"]').click();await page.locator("#front .scene.ready").waitFor({timeout:55000});}],
  gallery:[1440,900,"gallery",{scenery:"still",quality:"high"},page=>page.locator(".gallery.rendered").waitFor({timeout:55000})],
  discover:[1440,900,"explore",{},page=>page.locator(".discovery-hero").waitFor()],
  listening:[1440,900,"stats/30",{},page=>page.locator("#listen-activity input").waitFor()],
  "history-import":[1440,900,"stats/30",{},async page=>{await page.locator("#listen-manage").click();await page.locator(".history-summary").waitFor();}],
  library:[1440,900,"library/playlists",{night:true},page=>page.locator("#shelf-wall .sleeve").first().waitFor()],
  playlist:[1440,900,"playlist/PL0",{},async page=>{await page.locator(".track").first().waitFor();await page.evaluate(()=>{state.list.focusRow(1);});for(let i=0;i<2;i++)await page.keyboard.press("Shift+ArrowDown");}],
  "quick-actions":[1440,900,"home",{surface:"studio"},async page=>{await page.keyboard.press("Control+j");await page.locator("#command-q").pressSequentially("volume 40");}],
};
(async()=>{
  const wanted=process.argv.slice(2);
  for(const name of wanted)if(!previews[name])throw new Error("There is no preview called "+name+". Choose from "+Object.keys(previews).join(", ")+".");
  fs.mkdirSync(dest,{recursive:true});
  const browser=await launch();
  try {
    await dress(browser);
    for(const [name,[width,height,hash,config,ready]] of Object.entries(previews)) {
      if(wanted.length&&!wanted.includes(name))continue;
      const {page,errors,context}=await fixture(browser,{width,height,hash:"#/"+hash,player:true,override:history,...config});
      await ready(page);
      await page.mouse.move(1,1);   // nothing is lit up by the pointer
      await page.waitForFunction(()=>[...document.images].every(i=>i.complete||!i.checkVisibility()||i.getBoundingClientRect().top>innerHeight),null,{timeout:2500}).catch(()=>{});   // pictures further along a shelf load later
      await page.waitForTimeout(config.scenery?1400:500);
      await page.screenshot({path:path.join(dest,name+".png")});
      await context.close();
      if(errors.length)throw new Error(name+": "+errors.join("\n"));
      console.log("Drew",name);
    }
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
