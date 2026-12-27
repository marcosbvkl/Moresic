/* Run with the isolated tests/ui browser. No audio or real account calls.
   Pass --posters to export the original 3D models for users who disable WebGL. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {launch, fixture} = require("./fixture.cjs");
const venues = ["none", "chapel", "temple", "cathedral"];
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const ready = page => page.locator("#venue-model[data-ready]").waitFor({timeout:30000});

async function posters(browser) {
  const {page, context, errors} = await fixture(browser, {hash:"#/search", scenery:"still", quality:"high"});
  try {
    await page.addStyleTag({content:"#venue-orbit {width:640px!important; height:458px!important;}"});
    await page.evaluate(() => {
      const old = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(kind, opts) {
        return old.call(this, kind, kind === "webgl2" ? {...opts, preserveDrawingBuffer:true} : opts);
      };
      location.hash="#/sound";
    });
    await ready(page);
    for(const id of venues) {
      await page.evaluate(id => { state.settings.hall=id; updateVenue(); }, id);
      await frames(page);
      await ready(page);
      const url = await page.locator("#venue-orbit canvas").evaluate(canvas => canvas.toDataURL("image/webp", .96));
      assert.ok(url.startsWith("data:image/webp;base64,") && url.length > 22000);
      fs.writeFileSync(path.resolve(__dirname, "../../static/stone/venue-"+id+".webp"), Buffer.from(url.split(",")[1],"base64"));
    }
    assert.deepEqual(errors, []);
    console.log("Exported transparent WebP models.");
  } finally { await context.close(); }
}

async function controls(browser) {
  const {page, context, errors, requests} = await fixture(browser, {hash:"#/sound", scenery:"still", quality:"low"});
  try {
    await ready(page);
    const orbit = page.locator("#venue-orbit"), mix = page.locator("#mix-hall"), expand = page.locator("#venue-expand");
    await page.evaluate(() => { window.firstCanvas = document.querySelector("#venue-orbit canvas"); });
    assert.ok(await mix.isDisabled());
    assert.match(await page.locator(".sound-heading").innerText(), /desktop app/);
    for(const [i, id] of venues.entries()) {
      await page.locator('[data-hall="'+id+'"]').click();
      await frames(page);
      assert.equal(await page.locator("#venue-model").getAttribute("data-venue"), id);
      assert.equal(await page.locator("#venue-tail").innerText(), ["0.0 s", "1.5 s", "2.9 s", "5.4 s"][i]);
      assert.ok(await page.evaluate(() => window.firstCanvas === document.querySelector("#venue-orbit canvas")));
      assert.equal(await page.locator(".hall[aria-pressed=true]").count(), 1);
    }
    await orbit.focus();
    await orbit.press("ArrowRight"); await orbit.press("ArrowUp"); await orbit.press("=");
    assert.match(await page.locator("#venue-readout").textContent(), /55° rotation, 27° elevation, 120%/);
    await orbit.press("Space");
    assert.equal(await page.locator("#venue-waves").getAttribute("aria-pressed"), "false");
    await orbit.press("Enter");
    assert.equal(await page.locator("#venue-waves").getAttribute("aria-pressed"), "true");
    await orbit.press("Home");
    await expand.click();
    await page.locator("#venue-dialog[open]").waitFor();
    assert.ok(await orbit.evaluate(el => document.activeElement===el));
    const box = await orbit.boundingBox();
    await page.mouse.move(box.x + box.width*.45, box.y + box.height*.55);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width*.65, box.y + box.height*.42);
    await page.mouse.up();
    assert.doesNotMatch(await page.locator("#venue-readout").textContent(), /^37° rotation, 21°/);
    await page.locator('[data-viewpoint="reset"]').click();
    await page.locator('[data-viewpoint="in"]').click();
    assert.match(await page.locator("#venue-readout").textContent(), /120%/);
    await page.keyboard.press("Escape");
    await page.locator("#venue-place #venue-model").waitFor();
    assert.ok(await expand.evaluate(el => document.activeElement===el));
    await page.locator('[data-p="warm"]').click();
    await mix.press("End");
    assert.equal(await page.locator("#mix-value").textContent(), "100%");
    await page.waitForTimeout(510);
    const sent = () => requests.filter(r => r.name==="set_sound").at(-1)?.args;
    assert.equal(sent().preset, "warm");
    assert.equal(sent().hall, "cathedral");
    assert.equal(sent().hall_mix, 100);
    const band = page.locator('[data-b="4"]');
    const before = await page.locator("#gain-line").getAttribute("d");
    await band.press("End");
    assert.notEqual(await page.locator("#gain-line").getAttribute("d"), before);
    assert.equal(await band.getAttribute("aria-valuetext"), "+12 decibels");
    await band.press("0");
    assert.equal(await band.inputValue(), "0");
    await page.locator("#even").check();
    await page.waitForTimeout(510);
    assert.equal(sent().bands[4], 0); assert.equal(sent().even, true);
    await page.locator("#eq-flat").click();
    assert.ok(await page.locator("#eq-flat").isDisabled());
    await page.evaluate(() => { location.hash="#/search"; });
    await page.locator("#search-history").waitFor();
    assert.ok(await page.evaluate(() => !firstCanvas.isConnected));
    await page.evaluate(() => { location.hash="#/sound"; });
    await ready(page);
    assert.ok(await page.evaluate(() => firstCanvas.isConnected));
    await page.evaluate(() => { state.settings.scenery="off"; updateVenue(); });
    assert.ok(await page.locator(".venue-tools").isHidden());
    assert.equal(await page.locator("#venue-orbit canvas").count(), 0);
    await page.evaluate(() => { state.settings.scenery="still"; state.settings.quality="high"; updateVenue(); });
    await ready(page);
    assert.ok(await page.evaluate(() => firstCanvas.width >= firstCanvas.clientWidth*1.9));
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function fallback(browser) {
  const {page, context, errors} = await fixture(browser, {
    hash:"#/sound", width:390, height:780, night:true, scenery:"off", settings:{hall:"cathedral"},
  });
  try {
    await page.locator(".sound-page").waitFor();
    for(const w of [320, 390, 600, 720, 900, 1280]) {
      await page.setViewportSize({width:w,height:740});
      for(const selector of ["#stage", ".sound-page", "#eq"]) {
        assert.ok(await page.locator(selector).evaluate(el => el.scrollWidth<=el.clientWidth+1), selector+" overflows at "+w);
      }
    }
    for(const id of venues) {
      await page.locator('[data-hall="'+id+'"]').click();
      const dim = await page.locator("#venue-still").evaluate(async el => {
        const image=new Image();
        image.src=el.style.backgroundImage.slice(5,-2); await image.decode();
        return [image.naturalWidth,image.naturalHeight];
      });
      assert.ok(dim[0]>=1000 && dim[1]>=700);
    }
    await page.setViewportSize({width:320,height:680});
    await page.locator("#venue-expand").click();
    await page.locator("#venue-dialog[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#venue-place #venue-model").waitFor();
    await page.evaluate(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(kind, opts) { return kind==="webgl2" ? null : original.call(this,kind,opts); };
      state.settings.scenery="moving"; updateVenue();
    });
    await frames(page);
    assert.ok(await page.locator(".venue-tools").isHidden());
    assert.equal(await page.locator("#venue-orbit").getAttribute("role"), "img");
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

async function motion(browser) {
  const {page, context, errors} = await fixture(browser, {
    hash:"#/sound", width:800, height:690, scenery:"moving", quality:"low", motion:true,
  });
  try {
    await ready(page);
    await page.evaluate(() => {
      const gl=document.querySelector("#venue-orbit canvas").getContext("webgl2");
      const draw=gl.drawElements.bind(gl);
      window.draws=0;
      gl.drawElements=(...args)=>{ window.draws++; return draw(...args); };
    });
    const count=()=>page.evaluate(()=>window.draws);
    await page.waitForFunction(()=>window.draws>0);
    await page.evaluate(()=>window.acoustics.seen(false));
    const hidden=await count();
    await page.waitForTimeout(210);
    assert.equal(await count(),hidden);
    await page.evaluate(()=>window.acoustics.seen(true));
    await page.waitForFunction(value=>window.draws>value,hidden);
    await page.emulateMedia({reducedMotion:"reduce"});
    await frames(page); await page.waitForTimeout(175);
    const still=await count();
    await page.waitForTimeout(215);
    assert.equal(await count(),still);
    const loss = await page.evaluate(() => {
      const gl=document.querySelector("#venue-orbit canvas").getContext("webgl2");
      const extension=window.loss=gl.getExtension("WEBGL_lose_context");
      extension?.loseContext();
      return !!extension;
    });
    if(loss) {
      await page.locator("#venue-model:not([data-ready])").waitFor();
      assert.ok(await page.locator(".venue-tools").isHidden());
      await page.waitForTimeout(160);
      await page.evaluate(()=>window.loss.restoreContext());
      await ready(page);
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

(async()=>{
  const browser=await launch();
  try {
    if(process.argv.includes("--posters")) await posters(browser);
    await controls(browser); await fallback(browser); await motion(browser);
    console.log("Acoustics checks passed.");
  } finally { await browser.close(); }
})().catch(error=>{ console.error(error); process.exitCode=1; });
