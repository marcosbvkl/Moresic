// Regenerate the local WebP stills from the same camera as the interactive
// gallery. In the test fixture all media and external requests are disabled.
const fs = require("node:fs");
const path = require("node:path");
const {launch,fixture,root} = require("../../tests/ui/fixture.cjs");

(async()=>{
  const browser=await launch();
  try {
    const {page,errors}=await fixture(browser,{guest:true,scenery:"off",hash:"#/gallery"});
    await page.evaluate(async()=>{
      const base=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(type,options) {
        return base.call(this,type,type==="webgl2"?{...options,preserveDrawingBuffer:true}:options);
      };
      const {createExhibit}=await import("/static/js/scenes/exhibit.js");
      const box=document.createElement("div");
      Object.assign(box.style,{position:"fixed",inset:"0 auto auto 0",height:"680px",width:"680px",zIndex:10000});
      document.body.append(box);
      document.documentElement.dataset.quality="auto";
      window.capture=createExhibit(box,{onSpin:()=>{},onRestore:()=>{},onLost:()=>{}});
      window.capture.illuminate("studio",-38);
      window.stillCanvas=box.firstElementChild;
    });
    for(const model of ["apollo","bust","muse"]) for (const finish of (model==="muse"?["stone"]:["stone","gold","silver","bronze"])) {
      const id=model==="muse"?"muse":model+"-"+finish;
      const data=await page.evaluate(async({model,finish})=>{
        await window.capture.portrait({model,headphones:finish!=="stone",finish},true);
        for(let i=0;i<5;++i)await new Promise(requestAnimationFrame);
        const url=window.stillCanvas.toDataURL("image/webp",.93);
        if(!url.startsWith("data:image/webp")) throw new Error("WebP encoder unavailable");
        return url.split(",")[1];
      },{model,finish});
      const bytes=Buffer.from(data,"base64");
      if(bytes.length<5000) throw new Error("Empty screenshot for "+id);
      fs.writeFileSync(path.join(root,"static/stone/gallery-"+id+".webp"),bytes);
      console.log(id,bytes.length);
    }
    if(errors.length)throw new Error(errors.join("\n"));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
