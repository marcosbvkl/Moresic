/* Audit rendered application routes using the same bundled browser setup as fixture.cjs.
   node tests/ui/audit.cjs 1440x900 home explore mix now ...
   Set MORESIC_AUDIT_STRICT=1 to make any reported issue fail the command. */
const path=require("node:path");
const {launch,fixture,root}=require("./fixture.cjs");
(async()=>{
  const size=process.argv[2]||"1440x900";
  const [width,height]=size.split("x").map(Number), night=!!process.env.MORESIC_AUDIT_NIGHT;
  const browser=await launch();
  const checks=process.argv.slice(3);
  if(!checks.length)checks.push(
    "home","explore","new","moods","station/focus","charts","mix","search/test",
    "library/playlists","library/history","playlist/PL0","album/a","artist/a",
    "now","saved","stats","sound","gallery","tools","settings","setup"
  );
  let issues=0;
  try{
    const {page,errors}=await fixture(browser,{width,height,night,player:true,guest:!!process.env.MORESIC_AUDIT_GUEST});
    await page.addScriptTag({path:path.join(root,"build","qa","node_modules","axe-core","axe.min.js")});
    for(const check of checks){
      await page.evaluate(route=>{document.body.dataset.view="stage";location.hash="#/"+route;},check);
      await page.waitForFunction(route=>state.page.hash==="#/"+route&&stage.children.length>0,check);
      await page.waitForLoadState("networkidle");
      const result=await page.evaluate(async()=>{
        const analyze=await axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21aa"]}});
        const issues=analyze.violations.map(v=>[v.id,v.nodes.length,v.nodes.slice(0,2).map(n=>[n.target,n.failureSummary?.replace("Fix any of the following:\n  ","")?.slice(0,190)])]);
        const clipping=[...document.querySelectorAll("html,body,.topbar,.player,.stage,.page,.discover-top,.home-page,.edition,.mix-edition,.gallery-info,.gallery-bar,.matches-heading,.sheet,.dialog[open],.panel:not([hidden]),.form,.tile,.hero,.card,.match-row,.track,.short,.log,.deck,.ptabs,.hello,.shelf-top")].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2 && !["auto","scroll"].includes(getComputedStyle(n).overflowX)).map(n=>[n.className,n.id,n.clientWidth,n.scrollWidth]);
        if(stage.scrollWidth>stage.clientWidth+2)clipping.push(["stage",stage.clientWidth,stage.scrollWidth]);
        return {issues,clipping:clipping.slice(0,5)};
      });
      if(result.issues.length||result.clipping.length||errors.length){
        ++issues;
        console.log(check,JSON.stringify([result.issues,result.clipping,errors.splice(0)]));
      }
    }
    console.log(size,night?"dark":"light",checks.length+" routes,",issues+" with findings");
    if(issues && process.env.MORESIC_AUDIT_STRICT)process.exitCode=1;
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
