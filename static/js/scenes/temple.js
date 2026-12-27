/* The app keeps at most one renderer for each scene. Moving a canvas between
   pages reuses both its GPU resources and its camera, including in still mode. */
import * as THREE from "three";
import { aegean, daylight, seed } from "./aegean.js";
import { temple, createPortrait, disposePortrait, halo } from "./sanctuary.js";
import { turntable, studio } from "./turntable.js";

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const touch = matchMedia("(pointer: coarse)");
const clamp = THREE.MathUtils.clamp;
const views = new Map();
const pointer = { x:0, y:0, active:false };
let scenery = "moving", look = "day", seen = true, thinking = false;
let quality = "auto";
let portraitOptions={model:"apollo",headphones:true,finish:"gold"};
const profiles = {
  high:     {min:2, max:2.5, pixels:3500000, shadow:3072, fps:60},
  auto:     {min:1.35, max:2, pixels:1800000, shadow:2048, fps:30},
  balanced: {min:1, max:1.5, pixels:1100000, shadow:1280, fps:30},
  low:      {min:.9, max:1, pixels:560000, shadow:768, fps:20}
};
function profile() {
  return quality==="auto" && (touch.matches || navigator.hardwareConcurrency<=4)
    ? profiles.balanced : profiles[quality];
}
function useLightModels() {
  return quality==="low" || quality==="auto" &&
    (navigator.hardwareConcurrency<=4 || navigator.connection?.saveData===true);
}
let level = 0, levelAt = 0, frame = 0;

function hour() {
  const now = new Date();
  return Number.isFinite(window.templeHour) ? window.templeHour : now.getHours()+now.getMinutes()/60;
}
function skyMode() {
  const h=((hour()%24)+24)%24, dark=daylight(h).night>.51;
  const root=document.documentElement;
  root.dataset.sky=dark?"dark":"light";
  root.dataset.skyPhase=dark?"night":h<8.5?"dawn":h<15.5?"noon":"gold";
}
const moving = () => scenery==="moving" && !calm.matches;
const active = () => seen && scenery!=="off" && !document.hidden;
const ease = (start,end,speed,dt) => THREE.MathUtils.lerp(start,end,1-Math.exp(-speed*dt));

function requestPaint() {
  if (!frame && active()) frame = requestAnimationFrame(tick);
}
function tick(ms) {
  frame = 0;
  if (!active()) return;
  const motion = moving();
  let more = false;
  for (const view of views.values()) {
    if (!view.on || !view.ready) continue;
    const elapsed = ms-view.last;
    const animate=motion && (!view.continuous || view.continuous());
    if (view.dirty || (animate && elapsed>=view.interval-.8)) view.paint(ms,motion);
    if (animate) more = true;
  }
  if (more) requestPaint();
}

class Picture {
  constructor(kind) {
    this.kind = kind;
    this.compact=useLightModels();
    const canvas = this.canvas = document.createElement("canvas");
    canvas.className = "scene";
    canvas.setAttribute("aria-hidden","true");
    const context = canvas.getContext("webgl2",{alpha:true,antialias:true,powerPreference:"low-power"});
    if (!context) throw new Error("WebGL 2 unavailable");
    const gl = this.gl = new THREE.WebGLRenderer({canvas,context,alpha:true});
    gl.toneMapping = THREE.ACESFilmicToneMapping;
    gl.shadowMap.enabled = true;
    gl.shadowMap.type = THREE.PCFShadowMap;
    gl.shadowMap.autoUpdate = false;
    gl.shadowMap.needsUpdate = true;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(36,1,.08,110);
    this.last = this.time = this.beat = this.mx = this.my = 0;
    this.dirty = true;
    this.ready = kind!=="bust";
    this.sizes = new ResizeObserver(()=>this.fit());
    this.sight = new IntersectionObserver(entries=>{
      if (!canvas.isConnected) return this.detach();
      this.visible = entries[entries.length-1].isIntersecting;
      this.last = 0;
      if (this.visible) requestPaint();
    });
    canvas.addEventListener("webglcontextlost",e=>{
      e.preventDefault(); this.lost = true; this.fallback(true);
      // GPU storage died with the lost context. New shadow targets must
      // belong to the restored context, including after a quality switch.
      this.scene.traverse(node=>{
        if (node.isLight && node.shadow) {
          node.shadow.map=null; node.shadow.mapPass=null;
        }
      });
    });
    canvas.addEventListener("webglcontextrestored",()=>{
      this.lost=false; this.ratio=null;
      this.fit(); this.fallback(false); this.invalidate(true);
    });
  }
  get on() {
    return this.visible && this.exposed && this.width && this.height && !this.lost && !this.failed && this.canvas.isConnected;
  }
  checkPanel() {
    const host=this.canvas.parentElement;
    const exposed=host?.isConnected && getComputedStyle(host).visibility==="visible";
    if(this.exposed===exposed)return;
    this.exposed=exposed;
    this.last=0;
    if(exposed)this.invalidate();
  }
  invalidate(shadows=false) {
    if (shadows) this.gl.shadowMap.needsUpdate = true;
    this.dirty = true; requestPaint();
  }
  prepare(load) {
    // Kept so that opening a view again can recover a scene that failed.
    this.attempt=()=>{
      this.ready=this.failed=false;
      load().then(()=>{
        this.ready=true; this.invalidate(true);
      }).catch(error=>{
        console.warn("Could not load the scene",error);
        this.failed=true; this.fallback(true);
      });
    };
    this.attempt();
  }
  configure() {
    const settings=profile();
    this.scale=1; this.slow=0; this.ratio=null;
    this.interval=1000/(this.kind==="front"?Math.min(settings.fps,24):settings.fps);
    const size = this.kind==="bust" ? Math.max(512,settings.shadow/2) : settings.shadow;
    this.scene.traverse(node=>{
      if (!node.isLight || !node.castShadow || node.shadow.mapSize.x===size) return;
      node.shadow.map?.dispose();
      node.shadow.map=null;
      node.shadow.mapSize.set(size,size);
    });
    this.setCompact(useLightModels());
    if(this.canvas.isConnected) this.fit();
    this.invalidate(true);
  }
  setCompact(compact) {
    if(this.compact===compact)return;
    this.compact=compact;
    this.detailChanged?.(compact);
  }
  conceal() {
    // A renderer can move between the wide Home card and the taller Coast
    // view. Keep the current poster in place until the new camera has drawn.
    this.canvas.style.visibility="hidden";
    this.canvas.classList.remove("ready");
  }
  fallback(on) {
    if (on || scenery==="off") this.conceal();
    this.canvas.parentElement?.toggleAttribute("data-fallback",!!on);
    this.canvas.style.display = on || scenery==="off" ? "none" : "";
  }
  detach() {
    this.conceal();
    this.sizes.disconnect(); this.sight.disconnect();
    this.visible=false; this.canvas.remove();
  }
  hang(host) {
    if (this.canvas.parentNode!==host) {
      this.detach();
      host.prepend(this.canvas);
      this.sizes.observe(host); this.sight.observe(host);
      this.visible=true; this.last=0;
    }
    if (this.failed) this.attempt();
    this.fallback(this.lost||this.failed);
    this.fit(); this.invalidate();
  }
  fit() {
    const host = this.canvas.parentElement;
    if (!host?.isConnected) return this.detach();
    this.checkPanel();
    const w = host.clientWidth, h = host.clientHeight;
    const same = this.width===w && this.height===h;
    this.width=w; this.height=h;
    if (!w || !h || this.lost) return;
    const settings=profile();
    const maxPixels=this.kind==="bust"?Math.min(580000,settings.pixels):settings.pixels;
    const minimum=this.kind==="bust"?Math.min(2,settings.max):settings.min;
    const ratio=Math.min(Math.max(minimum,devicePixelRatio||1),settings.max,Math.sqrt(maxPixels/(w*h)))*this.scale;
    if (same && ratio===this.ratio) return;
    this.ratio = ratio;
    // Resizing a canvas clears its last frame immediately. Keep the old
    // image visible until paint can replace it in the same animation frame.
    this.resizePending = true;
    this.camera.aspect=w/h;
    this.frame?.(w,h);
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }
  relight(instant=false) {
    const h = hour();
    if (!instant && this.lightHour===h && this.look===look) return;
    this.lightHour=h; this.look=look;
    const next = daylight(h);
    if (instant || !this.light || !this.on || !moving()) {
      this.fade=null; this.light=next; this.apply(next);
    } else {
      this.fade={from:this.light,to:next,progress:0};
      this.light=daylight(h);
    }
    this.invalidate();
  }
  transition(dt,motion) {
    const f = this.fade;
    f.progress = motion ? Math.min(1,f.progress+dt*1.15) : 1;
    const blend = f.progress*f.progress*(3-2*f.progress);
    for (const [key,value] of Object.entries(f.to)) {
      if (value.isColor) this.light[key].lerpColors(f.from[key],value,blend);
      else this.light[key]=THREE.MathUtils.lerp(f.from[key],value,blend);
    }
    this.apply(this.light);
    if (f.progress===1) this.fade=null;
  }
  paint(ms,motion) {
    const elapsed = this.last ? ms-this.last : 0, dt = Math.min(.1,elapsed/1000);
    this.last=ms;
    if (this.fade) this.transition(dt,motion);
    if (motion) {
      this.time+=dt;
      this.mx=ease(this.mx,pointer.x,3.4,dt);
      this.my=ease(this.my,pointer.y,3.4,dt);
      this.beat=ease(this.beat,ms-levelAt<380?level:0,11,dt);
      // Sustained slow frames on integrated GPUs can be eased by reducing
      // the drawing buffer. Never resize in response to a single missed frame.
      if (quality==="auto" && elapsed>0 && !this.dirty) {
        this.slow = elapsed>82 ? this.slow+1 : Math.max(0,this.slow-2);
        if (this.slow>12 && this.interval<65) {
          this.scale*=.86;
          this.setCompact(true);
          this.slow=0; this.interval=1000/(this.interval>45?15:20); this.fit();
        }
      }
    } else this.mx=this.my=this.beat=0;
    if (this.resizePending) {
      this.gl.setDrawingBufferSize(this.width,this.height,this.ratio);
      this.resizePending=false;
    }
    this.move(motion?this.time:0,motion,dt);
    this.gl.render(this.scene,this.camera);
    if (this.ready && !this.canvas.classList.contains("ready")) {
      this.canvas.style.visibility="";
      this.canvas.classList.add("ready");
    }
    this.dirty=false;
  }
}

function sunlight(view,extent,target,position) {
  const {scene} = view;
  scene.environment=studio();
  scene.environmentIntensity=view.kind==="bust"?.49:.265;
  const key = new THREE.DirectionalLight();
  const sky = new THREE.HemisphereLight();
  const rim = new THREE.DirectionalLight(0x9fcdff,.57);
  rim.position.set(4,3,-6);
  key.position.set(...position); key.target.position.set(...target);
  key.castShadow=true;
  const size = view.kind==="bust"?768:touch.matches?1024:1536;
  key.shadow.mapSize.set(size,size);
  Object.assign(key.shadow.camera,{left:-extent,right:extent,top:extent,bottom:-extent,near:.1,far:extent*5+6});
  key.shadow.bias=-.00042;
  key.shadow.normalBias=extent*.0029;
  key.shadow.radius=3;
  scene.add(key,key.target,sky,rim);
  return {key,sky,rim};
}

function motes(scene) {
  const rand = seed(135), n=72;
  const initial = Array.from({length:n},()=>[rand()*8.3-4.15,rand()*4.3,rand()*3.9+1]);
  const g = new THREE.BufferGeometry();
  const pos = new THREE.BufferAttribute(new Float32Array(n*3),3);
  g.setAttribute("position",pos);
  const mat = new THREE.PointsMaterial({color:0xffe8a4,size:.031,transparent:true,
    opacity:.6,depthWrite:false,blending:THREE.AdditiveBlending});
  scene.add(new THREE.Points(g,mat));
  return (t,night) => {
    mat.opacity=.44+.22*night;
    initial.forEach(([x,y,z],i)=>pos.setXYZ(i,x+Math.sin(t*.38+i)*.39,
      (y+t*.059*(1+i%3))%4.3,z+.36*Math.cos(t*.37+i)));
    pos.needsUpdate=true;
  };
}

function vista(p) {
  const {scene,camera}=p;
  // The closest masonry is over six units away. Reserve depth precision
  // for the thin steps, gold inlays and distant rigging in this scene.
  camera.near=2;
  camera.far=56;
  const sea=aegean(scene);
  const shrine=new THREE.Group();
  shrine.rotation.y=-.53;
  scene.add(shrine);
  const building=temple(shrine,false,p.compact);
  p.prepare(()=>building.load(p.compact));
  p.detailChanged=lite=>building.detail(lite).then(()=>p.invalidate(true)).catch(()=>{});
  const {key,sky,rim}=sunlight(p,8.7,[.65,2,-1.5],[-10,8.7,3.8]);
  rim.position.set(5.36,2.16,-3.89);
  rim.color.set(0x84ceff);
  const lamp = new THREE.PointLight(0xffb965,1,8,1.59);
  const bounce = new THREE.PointLight(0xffcd83,1,9,1.8);
  lamp.position.set(-2.6,2.07,2); bounce.position.set(2.88,1.96,2.29);
  shrine.add(lamp,bounce);
  const dust=motes(scene);
  p.apply=l=>{
    sea.light(l);
    key.color.copy(l.sun); key.intensity=l.power*1.05;
    sky.color.copy(l.shade);
    sky.groundColor.copy(l.sun).lerp(new THREE.Color(0x6e6e86),.46);
    sky.intensity=l.fill*.78;
    rim.intensity=1.01+l.night*.47;
    building.gold.emissiveIntensity=.24+l.night*.25;
    p.gl.toneMappingExposure=.95+l.night*.18;
  };
  p.frame=(w,h)=>{
    const narrow=clamp((2.22-w/h)/1.18,0,1);
    if(p.centered) {
      // Pull back on taller panels to keep the olive crowns clear of the
      // frame. Leave a strip of open sea on the sunward side of the steps.
      const small=clamp((2.17-w/h)/1.55,0,1);
      p.offset=.627-.063*small;
      p.distance=13.77+small*small*13.8+2.2*THREE.MathUtils.smoothstep(small,.81,1);
    } else {
      p.offset=.799+.064*narrow;
      p.distance=13.75+narrow*3;
    }
    camera.setViewOffset(w,h,(.5-p.offset)*w,0,w,h);
  };
  p.move=t=>{
    const swing=.114*Math.sin(t*.162);
    camera.position.set(p.mx*.41+swing,3.05-p.my*.21+.059*Math.sin(t*.213),p.distance+.127*Math.sin(t*.132));
    sea.move(camera,t,p.offset,p.mx,p.my,building.landing,p.centered);
    const fire=.85+p.light.night*6.65+p.beat*2.12;
    lamp.intensity=fire*(1+.047*Math.sin(t*5.7));
    bounce.intensity=fire*(1+.049*Math.cos(t*4.1));
    building.move(t,p.beat+p.light.night);
    dust(t,p.light.night);
  };
}

function facade(p) {
  const {scene,camera}=p;
  const building=temple(scene,true);
  p.prepare(building.load);
  const {key,sky,rim}=sunlight(p,4.08,[0,1.95,0],[-3.6,6.56,6.5]);
  const lamp = new THREE.PointLight(0xffbf62,1,5.7,1.55);
  lamp.position.set(0,1.6,1.65); scene.add(lamp);
  p.apply=l=>{
    const night = look==="night";
    key.color.copy(l.sun).lerp(new THREE.Color(0xffedcf),.54);
    key.intensity=night?2.84:3.78;
    sky.color.copy(l.shade); sky.groundColor.set(0x94806e);
    sky.intensity=night?1.11:1.59; rim.intensity=.38;
  };
  p.move=t=>{
    lamp.intensity=(look==="night"?1.25:.55)+p.beat*2.69+.095*Math.sin(t*1.41);
    building.gold.emissiveIntensity=.27+.057*Math.sin(t*1.17)+p.beat*.86;
  };
  const bottom=-.37,top=4.14,width=7.23;
  const center=(bottom+top)/2;
  p.shape=w=>w*(top-bottom)/width;
  camera.fov=14;
  p.frame=()=>{
    const d=Math.max(top-bottom,width/camera.aspect)/(2*Math.tan(camera.fov*Math.PI/360));
    camera.position.set(0,center,d+.69);
    camera.updateMatrixWorld();
  };
  p.opening=()=>{
    const a=new THREE.Vector3(-2.2,1.325+1.2375,-.162).project(camera);
    const b=new THREE.Vector3(2.2,1.325-1.2375,-.162).project(camera);
    return {left:(a.x+1)*.5,top:(1-a.y)*.5,width:(b.x-a.x)*.5,height:(a.y-b.y)*.5};
  };
  p.title=(text,force=false)=>{ building.title(text,force); p.invalidate(); };
  document.fonts.load("600 40px Cinzel").then(()=>p.title(p.track,true)).catch(()=>{});
}

function portrait(p) {
  const {scene,camera}=p;
  const {key,sky,rim}=sunlight(p,.75,[0,.07,0],[-1.68,1.49,1.4]);
  const fire=new THREE.PointLight(0xffaf52,0,2.8,1.52);
  fire.position.set(.52,-.055,.67); scene.add(fire);
  const dial=halo(scene), center=new THREE.Vector3(), haloCenter=new THREE.Vector3();
  let sequence=0, head, gold, isApollo=false;
  p.changePortrait=async (options,resizeOnly=false)=>{
    const render=++sequence;
    if(!resizeOnly || !head) {
      p.ready=false;
      p.conceal();
    }
    if(scenery==="off") { p.pendingPortrait=true; return; }
    p.pendingPortrait=false;
    try {
      const model=await createPortrait({...options,compact:p.compact});
      if(render!==sequence) return disposePortrait(model);
      disposePortrait(head);
      head=model; scene.add(model);
      isApollo=model.userData.model==="apollo";
      gold=null;
      model.traverse(m=>{if(m.material?.name==="fittings") gold=m.material;});
      if(isApollo) center.set(0,.018,0);
      else center.set(-.034,.027,0);
      haloCenter.copy(center);
      if(!isApollo)haloCenter.y+=.085;
      p.failed=false; p.fallback(false);
      p.ready=true; p.invalidate(true);
    } catch {
      if(render!==sequence || (resizeOnly && head && p.ready))return;
      p.failed=true; p.fallback(true);
    }
  };
  p.attempt=()=>{ p.failed=false; p.changePortrait(portraitOptions); };
  p.attempt();
  p.detailChanged=()=>p.changePortrait(portraitOptions,true);
  p.apply=l=>{
    const night=look==="night";
    key.color.copy(l.sun).lerp(new THREE.Color(0xffefdb),.67);
    key.intensity=night?2.78:3.45;
    sky.color.set(night?0xa2bcf7:0xe7efff); sky.groundColor.set(0x9e8a71);
    sky.intensity=night?.75:1.16;
    rim.color.set(night?0x95cdf9:0xffe8b4); rim.intensity=night?2.6:1.45;
  };
  camera.fov=22;
  let yaw=0,nod=0,busy=0;
  p.move=(t,on,dt)=>{
    const faceX=p.on && pointer.active ? (pointer.x+1)*.5-p.canvas.getBoundingClientRect().left/innerWidth-p.width*.5/innerWidth : 0;
    yaw = on?ease(yaw,clamp(-faceX*.49,-.22,.43),3,dt):0;
    nod = on?ease(nod,-p.my*.13+p.beat*.049,5.8,dt):0;
    busy = on?ease(busy,thinking?1:0,4.2,dt):Number(thinking);
    const angle=yaw+(isApollo?.322:.09)+.064*Math.sin(t*.68)+busy*.116*Math.sin(t*1.72);
    const d=isApollo?3.55*Math.max(1,.98/camera.aspect):2.96*Math.max(1,.77/camera.aspect);
    camera.position.set(center.x+Math.sin(angle)*d,center.y+.059+nod*d,d*Math.cos(angle));
    camera.lookAt(center);
    if (gold)gold.emissiveIntensity=.23+p.beat*.66+busy*.34;
    fire.intensity=.14+p.beat*.57+busy*(.55+.31*Math.sin(t*3.2));
    dial(camera,t,p.beat,busy,look==="night"?1:0,haloCenter,isApollo?1.47:1);
  };
}

function get(kind,host,build) {
  if (!host || scenery==="off") return null;
  if (views.has(kind)) return views.get(kind);
  let p;
  try {
    p=new Picture(kind); build(p); p.configure(); p.relight(true);
    views.set(kind,p);
    return p;
  } catch (error) {
    p?.gl.dispose();
    host.setAttribute("data-fallback","");
    if (error.message!=="WebGL 2 unavailable") console.warn("Could not display the sculpture",error);
    return null;
  }
}

function refresh() {
  skyMode();
  for(const p of views.values()) {
    p.last=0;
    if (p.pendingPortrait && scenery!=="off") p.changePortrait(portraitOptions);
    p.fallback(p.lost||p.failed);
    p.relight();
    p.invalidate();
  }
}
window.temple = {
  home(host,options={}) {
    skyMode();
    const p=get("home",host,vista);
    if (p) {
      if(p.centered!==!!options.centered) {
        p.centered=!!options.centered; p.ratio=null;
      }
      p.relight(); p.hang(host);
    }
  },
  front(host,title) {
    if (!host?.clientWidth) return null;
    const p=get("front",host,facade);
    if (!p) return null;
    host.style.height=Math.min(p.shape(host.clientWidth),innerHeight*.74)+"px";
    p.hang(host); p.relight(); p.track=title; p.title(title);
    return p.opening();
  },
  bust(host) {
    const p=get("bust",host,portrait);
    if (p) p.hang(host);
  },
  turntable(host,data={}) {
    const p=get("turntable",host,turntable);
    if(!p) { host?.setAttribute("data-fallback",""); return false; }
    p.relight(); p.hang(host); p.record(data); return true;
  },
  record(data) { if(data) views.get("turntable")?.record(data); },
  set(o) {
    if (o.look) look=o.look;
    if(o.portrait && typeof o.portrait==="object" &&
       Object.keys(portraitOptions).some(k=>k in o.portrait && portraitOptions[k]!==o.portrait[k])) {
      portraitOptions={...portraitOptions,...o.portrait};
      views.get("bust")?.changePortrait(portraitOptions);
    }
    if (Object.hasOwn(profiles,o.quality) && quality!==o.quality) {
      quality=o.quality; for(const p of views.values()) p.configure();
    }
    if (o.scenery) {
      scenery=o.scenery;
      document.documentElement.dataset.scenery=scenery;
    }
    if ("hour" in o) window.templeHour=Number.isFinite(o.hour)?o.hour:null;
    if (o.thinking!=null) thinking=!!o.thinking;
    if (o.look || o.scenery || "hour" in o) refresh();
    else if (o.thinking!=null) views.get("bust")?.invalidate();
  },
  levels(values) {
    level=clamp(((values?.[0]||0)+(values?.[1]||0))*.5,0,1);
    levelAt=performance.now();
  },
  seen(on) { seen=!!on; if (seen) refresh(); }
};

addEventListener("pointermove",e=>{
  if (!moving() || e.pointerType==="touch") return;
  pointer.x=e.clientX/innerWidth*2-1;
  pointer.y=e.clientY/innerHeight*2-1;
  pointer.active=true;
},{passive:true});
document.addEventListener("pointerleave",()=>{pointer.x=pointer.y=0; pointer.active=false;});
document.addEventListener("visibilitychange",()=>{if(!document.hidden) refresh();});
// On phones the three panels occupy the same grid cell. IntersectionObserver
// still reports hidden panels as intersecting, so also check their visibility
// on tab switches and responsive layout changes, outside the render loop.
const panelVisibility=()=>{for(const p of views.values()) p.checkPanel();};
const panelChanges=new MutationObserver(panelVisibility);
panelChanges.observe(document.body,{attributes:true,attributeFilter:["data-view","class"]});
panelChanges.observe(document.documentElement,{attributes:true,attributeFilter:["data-dock"]});
addEventListener("resize",panelVisibility,{passive:true});
calm.addEventListener("change",refresh);
setInterval(()=>{
  if (Number.isFinite(window.templeHour)) return;
  skyMode();
  if (active()) for(const p of views.values()) {
    p.relight();
    if(p.on) p.invalidate();
  }
},120000);
skyMode();
dispatchEvent(new Event("temple"));
