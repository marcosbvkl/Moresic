// Render the scene posters entirely from local assets. The fixture blocks
// third-party requests, substitutes player events and never starts playback.
const fs = require("node:fs");
const path = require("node:path");
const {fixture,launch,root} = require("../../tests/ui/fixture.cjs");

const jobs=[];
const times=[["dawn",6.5],["noon",12],["gold",17.5],["night",22]];
for(const [kind,w,h] of [["vista",1400,465],["vista",640,540],["sanctuary",1216,758],["sanctuary",630,765]]) {
  for(const [phase,hour] of times) {
    const name=kind+(w<700?"-mobile":"")+(phase==="gold"?"":"-"+phase);
    jobs.push({name,kind,w,h,hour,quality:"high"});
  }
}
jobs.push(
  {kind:"theatre",w:1200,h:750,hour:17},
  {kind:"turntable",w:1112,h:695,hour:9},
  {kind:"dj",w:260,h:260,hour:17.5}
);

(async()=>{
  const requested=new Set(process.argv.slice(2));
  for(const k of requested)if(!jobs.some(job=>job.kind===k))throw new Error("Unknown scene "+k);
  const browser=await launch();
  try {
    const {context,page,errors}=await fixture(browser,{
      guest:true,hash:"#/gallery",scenery:"off",width:1700,height:1500
    });
    await page.waitForFunction(()=>!!window.temple);
    await page.evaluate(()=>{
      const original=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(kind,options){
        return original.call(this,kind,kind==="webgl2"?{...options,preserveDrawingBuffer:true}:options);
      };
    });
    const output=new Map();
    for(const job of jobs) {
      if(requested.size && !requested.has(job.kind))continue;
      const name=job.name||job.kind;
      await page.evaluate(({kind,w,h,hour,quality})=>{
        document.getElementById("stills")?.remove();
        const host=document.createElement("div");
        host.id="stills";
        Object.assign(host.style,{
          position:"fixed",inset:"0 auto auto 0",zIndex:10000,width:w+"px",height:h+"px"
        });
        document.body.append(host);
        window.temple.set({
          look:hour===22?"night":"day",scenery:"still",hour,quality:quality||"auto",
          portrait:{model:"apollo",headphones:true,finish:"gold"}
        });
        if(kind==="dj")window.temple.bust(host);
        else if(kind==="turntable")window.temple.turntable(host,{
          id:"",title:"Stereo",artist:"",progress:hour/24,playing:false
        });
        else if(kind==="theatre")window.temple.front(host,"Moresic");
        else window.temple.home(host,{centered:kind==="sanctuary"});
      },job);
      await page.locator("#stills > canvas.ready").waitFor({timeout:45000});
      const url=await page.locator("#stills canvas").evaluate(async (gl,landscape)=>{
        await document.fonts.ready;
        for(let i=0;i<4;i++)await new Promise(requestAnimationFrame);
        return gl.toDataURL("image/webp",landscape?.925:.97);
      },!!job.name);
      if(!url.startsWith("data:image/webp"))throw new Error("WebP encoder unavailable");
      const bytes=Buffer.from(url.split(",")[1],"base64");
      if(bytes.length<5000)throw new Error("Empty render for "+name);
      output.set(name,bytes);
    }
    await context.close();
    if(errors.length)throw new Error(errors.join("\n"));
    for(const [name,bytes] of output){
      fs.writeFileSync(path.join(root,"static","stone",name+".webp"),bytes);
      console.log(name,bytes.length);
    }
  } finally {
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
