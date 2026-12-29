/* The gallery uses a long lens, three-point lighting and rectangular light
   cards reflected in the metal. It only draws on change unless Spin is on. */
import * as THREE from "three";
import {createPortrait, disposePortrait} from "./sanctuary.js";

const TAU=Math.PI*2, clamp=THREE.MathUtils.clamp;
const defaults={apollo:-.32,bust:-.18,muse:.38};
const lightKits={
  studio: [0xffeed9, 0xaed9fa, 0xffdeac, 0xe8f5ff, 0x926f58, 1.03],
  sunset: [0xffc981, 0x9dd7ff, 0xff9245, 0xffe0cf, 0xaf4831, 1.02],
  nocturne:[0xa4caff,0x8baaf5,0xffca88,0xbabffc,0x674845, .94]
};

function studioReflections(renderer) {
  const booth=new THREE.Scene();
  booth.background=new THREE.Color(0x192931);
  const screen=new THREE.PlaneGeometry(1,1);
  const mat=(color,power)=>new THREE.MeshBasicMaterial({color:new THREE.Color(color).multiplyScalar(power)});
  const windowLight=mat(0xffedd7,5), fill=mat(0xb6dcff,2.4), edge=mat(0xffdfb0,4), black=mat(0x05080c,1);
  function card(x,y,z,w,h,material) {
    const surface=new THREE.Mesh(screen,material);
    surface.scale.set(w,h,1);surface.position.set(x,y,z);surface.lookAt(0,0,0);booth.add(surface);
  }
  card(-3,2,1.9,2.8,4,windowLight);
  card(2,1.2,3,.8,4,fill);
  card(2.8,1.2,2.6,.2,4,fill);
  card(1,.5,-3,4,3,edge);
  card(0,3,0,3,1.4,windowLight);
  card(0,-2,1,5,2,black);
  const env=new THREE.PMREMGenerator(renderer);
  try { return env.fromScene(booth,.03,.1,15,{size:128}); }
  finally { env.dispose(); screen.dispose(); for(const m of [windowLight,fill,edge,black])m.dispose(); }
}

export function createExhibit(host,{reduced=matchMedia("(prefers-reduced-motion: reduce)").matches,onSpin,onPosition,onLost,onRestore}) {
  const canvas=document.createElement("canvas");
  canvas.setAttribute("aria-hidden","true");
  const context=canvas.getContext("webgl2",{alpha:true,antialias:true,powerPreference:"high-performance"});
  if(!context) throw new Error("WebGL 2 unavailable");
  const renderer=new THREE.WebGLRenderer({canvas,alpha:true,context,antialias:true});
  renderer.toneMapping=THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate=false;
  const scene=new THREE.Scene();
  const lens=new THREE.PerspectiveCamera(24,1,.03,30);
  const mount=new THREE.Group();
  const studio=()=>studioReflections(renderer);
  let env=studio();
  scene.environment=env.texture;
  scene.environmentIntensity=.36;
  const soft=new THREE.HemisphereLight(0xeeeedd,0x90816d,.88);
  const key=new THREE.DirectionalLight(0xffecd1,2.45);
  const bounce=new THREE.DirectionalLight(0xb5d4ff,.58);
  const rim=new THREE.DirectionalLight(0xffdeaf,2.85);
  bounce.position.set(3,.1,2);
  rim.position.set(1.45,1.58,-2.5);
  key.castShadow=true;
  Object.assign(key.shadow.camera,{left:-.93,right:.93,top:.93,bottom:-.93,near:.1,far:7});
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.normalBias=.0024;
  key.shadow.bias=-.00009;
  key.shadow.radius=3;
  scene.add(mount,key,bounce,rim,soft);
  host.append(canvas);

  let model=null,name,version=0,disposed=false,area=0,spin=false,visible=false,seen=true,lost=false;
  let width=1,height=1,animation=0,last=0,quality="auto",interval=17;
  let yaw=0,pitch=0,z=1,terminal=0,targetX=0,targetY=0;
  let a=0,b=0,zoom=1,x=0,y=0,baseWidth=1,baseHeight=1;
  const portraitCenter=new THREE.Vector3(),sizes=new THREE.Vector3();
  const isActive=()=>!disposed && !lost && visible && seen && stageExposed && !document.hidden && area>0 && model;
  function request() {
    if(!animation && isActive()) animation=requestAnimationFrame(frame);
  }
  function invalidate() {
    renderer.shadowMap.needsUpdate=true; last=0;request();
  }
  function resize(){
    width=host.clientWidth; height=host.clientHeight; area=width*height;
    if(!area) return;
    quality=document.documentElement.dataset.quality||"auto";
    if(quality==="auto" && (navigator.hardwareConcurrency<=4 || matchMedia("(pointer:coarse)").matches)) quality="balanced";
    const [min,max,budget,shadow,fps]=({
      low:[1,1,730000,768,24],balanced:[1.15,1.6,1350000,1280,30],auto:[1.5,2,2500000,2048,45],high:[2,3,4400000,3072,60]
    })[quality]||[1,2,1800000,1536,30];
    interval=1000/fps;
    const dpr=Math.min(clamp(devicePixelRatio,min,max),Math.sqrt(budget/area));
    renderer.setPixelRatio(dpr);renderer.setSize(width,height,false);
    if(key.shadow.mapSize.width!==shadow){
      key.shadow.mapSize.set(shadow,shadow);key.shadow.map?.dispose();key.shadow.map=null;
    }
    lens.aspect=width/height; lens.updateProjectionMatrix();invalidate();
  }
  const observer=new ResizeObserver(resize);
  observer.observe(host);
  const intersection=new IntersectionObserver(entries=>{visible=entries[entries.length-1].isIntersecting; if(visible) invalidate();});
  intersection.observe(host);
  function illuminate(light,angle) {
    const [main,fill,glow,sky,earth,exposure]=lightKits[light]||lightKits.studio;
    renderer.toneMappingExposure=exposure;
    key.color.setHex(main);bounce.color.setHex(fill);rim.color.setHex(glow);
    soft.color.setHex(sky);soft.groundColor.setHex(earth);
    const azimuth=angle*Math.PI/180;
    key.position.set(Math.sin(azimuth)*2.7,1.68,Math.cos(azimuth)*2.7);
    bounce.position.set(-Math.sin(azimuth)*3,0.2,2.24);
    rim.position.set(-Math.sin(azimuth)*2,1.5,-2.6);
    invalidate();
  }
  function setSpin(on) {
    terminal=0;
    spin=on && !reduced;onSpin(spin);request();
  }
  function reduceMotion(on) {
    reduced=on;
    if(on) setSpin(false);
    invalidate();
  }
  function center(resetZoom=true) {
    yaw=defaults[name]||0;
    pitch=name==="muse"?.015:-.03;
    targetX=targetY=terminal=0;
    if(resetZoom) z=1;
    setSpin(false);
  }
  function pan(dx,dy) {
    const travel=Math.min(.52,Math.max(0,1-1/z)*.65);
    targetX=clamp(targetX+dx,-travel,travel);
    targetY=clamp(targetY+dy,-travel,travel);
  }
  function magnify(next,u=0,v=0) {
    const was=z;
    z=clamp(next,.8,3.7);
    const h=Math.max(baseHeight,baseWidth/lens.aspect);
    pan((1/was-1/z)*u*h*lens.aspect, (1/was-1/z)*v*h);
    request();
  }
  function frame(ms) {
    animation=0;if(!isActive()) return;
    const dt=last?Math.min(.055,(ms-last)/1000):1/60;
    if(last && ms-last<interval-.9){request();return;}
    last=ms;
    const damping=reduced?1:1-Math.exp(-13.5*dt);
    if(spin) yaw+=dt*.34;
    else if(!pointers.size && Math.abs(terminal)>.003){
      yaw+=terminal*dt;terminal*=Math.exp(-6*dt);
    }
    const changed=Math.abs(yaw-a)+Math.abs(pitch-b)>.00001;
    const smooth=(value,goal)=>Math.abs(value-goal)<.00008?goal:THREE.MathUtils.lerp(value,goal,damping);
    a=smooth(a,yaw);b=smooth(b,pitch);zoom=smooth(zoom,z);
    x=smooth(x,targetX);y=smooth(y,targetY);
    mount.rotation.set(b,a,0,"XYZ");
    const h=Math.max(baseHeight,baseWidth/lens.aspect);
    lens.position.set(0,0,h/(2*Math.tan(lens.fov*Math.PI/360)));
    // Zoom the lens rather than moving through the object's surface.
    lens.zoom=zoom;
    lens.setViewOffset(width,height,width*x*zoom/(h*lens.aspect),-height*y*zoom/h,width,height);
    if(changed) renderer.shadowMap.needsUpdate=true;
    renderer.render(scene,lens);
    if(spin || Math.abs(terminal)>.003 || a!==yaw || b!==pitch || zoom!==z || x!==targetX || y!==targetY) request();
  }
  async function portrait(options,reset=true) {
    const ticket=++version;
    const next=await createPortrait(options);
    if(disposed || ticket!==version) {disposePortrait(next);return;}
    if(model) { mount.remove(model); disposePortrait(model); }
    model=next; name=options.model;
    const box=new THREE.Box3().setFromObject(next);
    box.getSize(sizes);box.getCenter(portraitCenter);
    model.position.sub(portraitCenter);
    baseHeight=sizes.y*(name==="apollo"?1.52:1.4);
    baseWidth=Math.max(sizes.x,sizes.z*.96)*1.22;
    mount.add(next);
    if(reset){
      center();
      a=yaw+(reduced?0:.7);b=pitch;zoom=reduced?1:.87;x=y=0;
    }
    resize();invalidate();
  }
  function cameraAction(id) {
    if(id==="reset") center();
    if(id==="in" || id==="out") magnify(z*(id==="in"?1.32:1/1.32));
    if(id==="spin") setSpin(!spin);
    request();
  }
  const pointers=new Map();
  const pinch=()=>{
    const [p,q]=[...pointers.values()];
    return {distance:Math.hypot(p.x-q.x,p.y-q.y),x:(p.x+q.x)*.5,y:(p.y+q.y)*.5};
  };
  host.onpointerdown=e=>{
    if(e.button>0 || pointers.size>1)return;
    host.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,t:e.timeStamp});
    host.classList.add("turning");setSpin(false);terminal=0;
  };
  host.onpointermove=e=>{
    const prev=pointers.get(e.pointerId);if(!prev)return;
    const old=pointers.size===2?pinch():null;
    const current={x:e.clientX,y:e.clientY,t:e.timeStamp};
    pointers.set(e.pointerId,current);
    const dx=current.x-prev.x,dy=current.y-prev.y;
    const length=Math.max(180,Math.min(width,height));
    const size=Math.max(baseHeight,baseWidth/lens.aspect)/height/z;
    if(old) {
      const next=pinch();
      magnify(z*next.distance/Math.max(1,old.distance));
      pan((old.x-next.x)*size,(next.y-old.y)*size);
    } else if(e.shiftKey) {
      pan(-dx*size,dy*size);
    } else {
      const turn=dx/length*TAU/Math.sqrt(z);
      yaw+=turn;
      pitch=clamp(pitch+dy/length*3/Math.sqrt(z),-1.35,1.35);
      terminal=reduced?0:clamp(turn*1000/Math.max(10,current.t-prev.t),-3.3,3.3);
    }
    request();
  };
  host.onlostpointercapture=e=>{
    const prev=pointers.get(e.pointerId);
    if(prev && e.timeStamp-prev.t>65) terminal=0;
    pointers.delete(e.pointerId); if(!pointers.size)host.classList.remove("turning");
    request();
  };
  host.ondblclick=()=>center();
  const wheel=e=>{
    if(e.ctrlKey || e.metaKey) return;
    const r=host.getBoundingClientRect();
    e.preventDefault();
    magnify(z*Math.exp(-clamp(e.deltaY*(e.deltaMode===1?16:1),-120,120)*.0025),
      (e.clientX-r.left)/width-.5,.5-(e.clientY-r.top)/height);
  };
  host.addEventListener("wheel",wheel,{passive:false});
  host.onkeydown=e=>{
    if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;
    const dx=(e.key==="ArrowRight")-(e.key==="ArrowLeft"),dy=(e.key==="ArrowDown")-(e.key==="ArrowUp");
    if(dx || dy) {
      setSpin(false);terminal=0;
      if(e.shiftKey)pan(dx*.05,-dy*.05);
      else {yaw+=dx*Math.PI/10;pitch=clamp(pitch+dy*.18,-1.35,1.35);}
    } else if(["Home","0"].includes(e.key)) center();
    else if(["+","=","-","_"].includes(e.key))cameraAction(e.key==="-"||e.key==="_"?"out":"in");
    else if(e.key===" ") { if(!e.repeat) setSpin(!spin); }
    else return;
    e.preventDefault();e.stopPropagation();
    const degrees=angle=>Math.round(angle*360/TAU);
    const turn=THREE.MathUtils.euclideanModulo(degrees(yaw-defaults[name]),360);
    onPosition?.(e.key===" " ? reduced ? "Rotation disabled by reduced motion" : spin ? "Rotating" : "Rotation stopped"
      : `Turn ${turn}°, tilt ${degrees(pitch)}°, zoom ${Math.round(z*100)}%.`);
    request();
  };
  const onVisibility=()=>{if(!document.hidden) invalidate();};
  document.addEventListener("visibilitychange",onVisibility);
  window.addEventListener("stagevisibility",onVisibility);
  canvas.addEventListener("webglcontextlost",e=>{if(!disposed){e.preventDefault();lost=true;onLost();}});
  canvas.addEventListener("webglcontextrestored",()=>{
    if(disposed)return;
    lost=false;env.dispose();env=studio();scene.environment=env.texture;onRestore();
  });
  return {
    portrait,illuminate,cameraAction,resize,reduceMotion,seen(on){seen=on;if(on)invalidate();},
    dispose(){
      disposed=true;version++;cancelAnimationFrame(animation);
      observer.disconnect();intersection.disconnect();document.removeEventListener("visibilitychange",onVisibility);
      window.removeEventListener("stagevisibility",onVisibility);
      host.removeEventListener("wheel",wheel);
      if(model)disposePortrait(model);
      key.shadow.dispose();env.dispose();renderer.dispose();renderer.forceContextLoss();canvas.remove();
    }
  };
}
