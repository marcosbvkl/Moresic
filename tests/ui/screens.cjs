const {fixture,launch,root} = require("./fixture.cjs");
const fs=require("node:fs");
const path=require("node:path");

(async()=>{
  const dest=path.join(root,"build","qa",process.env.MORESIC_SCREEN_SET||"screens");
  fs.mkdirSync(dest,{recursive:true});
  const b=await launch();
  try {
    for(const spec of process.argv.slice(2).length?process.argv.slice(2):["1440x900:home:player,still","390x844:home:guest,still","1280x760:home:night,still"]) {
      const [size,route="home",flags=""]=spec.split(":"), [width,height]=size.split("x").map(Number);
      const options=new Set(flags.split(","));
      const conf={width,height,hash:"#/"+route,scenery:options.has("moving")?"moving":options.has("still")?"still":"off"};
      ["motion","guest","empty","player","native","night"].forEach(key=>conf[key]=options.has(key));
      if(options.has("studio")) conf.surface="studio";
      if(options.has("classic")) conf.playerStyle="marble";
      if(options.has("modern")) conf.playerStyle="studio";
      if(options.has("high")) conf.quality="high";
      if(options.has("low")) conf.quality="low";
      if(options.has("offline")) conf.fail=["get_home","get_recommendations","get_explore"];
      const {page,errors,context}=await fixture(b,conf);
      if (options.has("queue")) await page.evaluate(()=>showPanel("queue"));
      if (options.has("dj")) await page.evaluate(()=>showPanel("dj"));
      if (options.has("crate")) await page.evaluate(()=>setView("crate"));
      if (options.has("tune")) await page.evaluate(()=>{tuneMix()});
      if (options.has("menu")) await page.evaluate(()=>quickActions());
      if (options.has("rail")) await page.locator("#toggle-nav").click();
      if (options.has("nodock")) await page.evaluate(()=>setDock(false));
      if (options.has("playing")) await page.evaluate(()=>toggle());
      if (options.has("focus")) await page.evaluate(()=>focusMode(true));
      await page.waitForTimeout(conf.scenery==="off"?380:1150);
      const name=spec.replace(/[^\w-]/g,"-");
      const info=await page.evaluate(()=>[
        ...document.querySelectorAll(".stage,.player,.crate,.dj,.page,.bar,.p-more,#menu,#dialog,.topbar,.play-btn,.panel,.home-page")
      ].filter(x=>x.clientWidth && x.scrollWidth>x.clientWidth+3 && getComputedStyle(x).visibility!=="hidden").map(x=>[x.className,x.clientWidth,x.scrollWidth]));
      console.log(name,"overflows:",info, "errors:",errors);
      await page.screenshot({path:path.join(dest,name+".png")});
      await context.close();
    }
  } finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
