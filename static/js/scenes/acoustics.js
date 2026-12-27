/* Original cutaway models. The masonry, furniture, stained glass and instruments are all geometry.
   Static parts are batched by material. Only the camera, wavefronts and lights need updates. */
import * as T from "three";

const PI = Math.PI, TAU = 2 * PI, { clamp, lerp } = T.MathUtils;
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const V = (x, y, z) => new T.Vector3(x, y, z);
const rot = (x = 0, y = 0, z = 0) => new T.Quaternion().setFromEuler(new T.Euler(x, y, z));
const vertical = V(0, 1, 0), XZ = rot(-PI / 2);
const paint = (type, color) => ({ type, tint: new T.Color(color) });
const stone = c => paint("stone", c), oak = c => paint("wood", c), metal = c => paint("metal", c);
const cloth = c => paint("cloth", c), matte = c => paint("matte", c), glow = c => paint("glow", c);
const ivory = stone(0xeee1c4), sand = stone(0xd8bd93), shell = stone(0xc5ac8e), umber = stone(0x776253);
const bronze = metal(0xa46b32), brass = metal(0xe3ae57), gold = metal(0xffcf79), lead = metal(0x3a4246);
const jade = stone(0x226067), slate = stone(0x31535a), blue = stone(0x244356);
const walnut = oak(0x73462e), darkwood = oak(0x46291e), honey = oak(0xbd7847);
const ink = matte(0x18272a), coal = matte(0x11191d), cream = matte(0xf6e2bd), black = matte(0x060b0e);
const light = glow(0xffda86), embers = glow(0xf39b36), flame = glow(0xfff6c8), cyan = glow(0x86e4db);
const oxblood = cloth(0x8d3536), velvet = cloth(0x155e63);
const materialCache = new Map();
function randomSequence(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/* A shared tile of timber, woven fabric or veined limestone. UVs are in model units. */
function texture(kind) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const c = canvas.getContext("2d"), random = randomSequence(640);
  if (kind === "shadow" || kind === "halo") {
    const g = c.createRadialGradient(256, 256, 0, 256, 256, 256);
    const stops = kind === "shadow" ? [1, .92, .58, .2, 0] : [1, .32, .11, .028, 0];
    stops.forEach((opacity, i) => g.addColorStop(i / 4, "rgba(255,255,255," + opacity + ")"));
    c.fillStyle = g; c.fillRect(0, 0, 512, 512);
  } else {
    const image = c.createImageData(512, 512);
    const field = (size, x, y) => {
      const hash = (u, v) => {
        const n = Math.imul((u % size) + 73, 81823) ^ Math.imul((v % size) + 29, 214013);
        return (Math.imul(n ^ (n >>> 13), 2654435761) >>> 0) / 4294967296;
      };
      x *= size / 512; y *= size / 512;
      const i = Math.floor(x), j = Math.floor(y);
      const smooth = t => t * t * (3 - 2 * t);
      return lerp(lerp(hash(i,j),hash(i+1,j),smooth(x-i)),
        lerp(hash(i,j+1),hash(i+1,j+1),smooth(x-i)), smooth(y-j));
    };
    for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
      let v = 236 + (random() - .5) * 16;
      if (kind === "wood") {
        const w = y + 28 * field(5, x, y) + 4 * field(18, x, y);
        v += 24 * Math.sin(w * PI / 7) + 8 * Math.sin(w * PI) + 20 * field(13,x,y) - 14;
      } else if (kind === "stone") {
        const clouds = field(4, x, y) + .54 * field(9, x, y) + .25 * field(18, x, y) + .12 * field(42, x, y);
        const vein = 1 - Math.min(1, Math.abs(clouds - .92) * 48);
        v += 14 * (clouds - .86) - vein * 31 - (random() < .016 ? 24 : 0);
      } else v += (x % 4 === 0 || y % 4 === 0 ? -26 : 6);
      const at = (512 * y + x) * 4;
      image.data[at] = image.data[at + 1] = image.data[at + 2] = v;
      image.data[at + 3] = 255;
    }
    c.putImageData(image, 0, 0);
  }
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace; map.wrapS = map.wrapT = T.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}
function material(type) {
  if (materialCache.has(type)) return materialCache.get(type);
  const shared = { vertexColors: true, side: T.DoubleSide };
  let m;
  if (type === "glow") m = new T.MeshBasicMaterial({ ...shared, toneMapped:false });
  else if (type === "shadow") m = new T.MeshBasicMaterial({ ...shared, color:0x150d09,
    map:texture(type), transparent:true, opacity:.52, depthWrite:false });
  else if (type === "halo") m = new T.SpriteMaterial({ map:texture(type), transparent:true, color:0xffb856,
    blending:T.AdditiveBlending, opacity:.52, depthWrite:false, toneMapped:false });
  else {
    const patterned = ["stone", "wood", "cloth"].includes(type);
    const metal = type === "metal";
    m = new T.MeshStandardMaterial({ ...shared, side:T.FrontSide, map:patterned ? texture(type) : null,
      metalness:metal ? .42 : .015, roughness:metal ? .31 : type === "wood" ? .64 : .86 });
  }
  materialCache.set(type, m);
  return m;
}

const unitBox = new T.BoxGeometry(), sphere = new T.SphereGeometry(1, 16, 10), plane = new T.PlaneGeometry();
const cylinders = new Map();
function cylinder(taper, n) {
  const key = n + "/" + taper;
  if (!cylinders.has(key)) cylinders.set(key, new T.CylinderGeometry(taper, 1, 1, n));
  return cylinders.get(key);
}
function softened(w, h, d, bevel) {
  // Project each point onto a small sphere at the nearest point of the inner box.
  const g = new T.BoxGeometry(w, h, d, 3, 3, 3);
  const p = g.attributes.position, n = g.attributes.normal;
  const half = [w / 2, h / 2, d / 2], r = Math.min(bevel, ...half.map(x => x * .8));
  const point = V(), inset = V(), delta = V();
  for (let i = 0; i < p.count; i++) {
    point.fromBufferAttribute(p, i);
    for (let axis = 0; axis < 3; axis++) {
      const v = point.getComponent(axis), max = half[axis] - r;
      inset.setComponent(axis, Math.sign(v) * max);
      if (Math.abs(v) < half[axis] * .75) point.setComponent(axis, Math.sign(v) * max);
    }
    delta.subVectors(point, inset).normalize(); point.copy(inset).addScaledVector(delta, r);
    p.setXYZ(i, point.x, point.y, point.z); n.setXYZ(i, delta.x, delta.y, delta.z);
  }
  return g;
}
function polygon(points, depth) {
  const path = new T.Shape(points.map(([x,y]) => new T.Vector2(x,y)));
  if (!depth) return new T.ShapeGeometry(path);
  return new T.ExtrudeGeometry(path, {depth, bevelEnabled:false, steps:1}).translate(0,0,-depth / 2);
}

class Workshop {
  constructor(seed) {
    this.random = randomSequence(seed);
    this.batches = new Map();
    this.basis = new T.Matrix4();
    this.halos = [];
    this.model = new T.Group();
    this.silhouette = [];
  }
  at(x, y, z, rotation, make) {
    const saved = this.basis;
    const r = typeof rotation === "number" ? rot(0, rotation) : rotation;
    this.basis = saved.clone().multiply(new T.Matrix4().makeRotationFromQuaternion(r).setPosition(x,y,z));
    make();
    this.basis = saved;
  }
  piece(g, surface, x, y, z, a = 1, b = 1, c = 1, q = null) {
    const matrix = new T.Matrix4();
    if (q) matrix.makeRotationFromQuaternion(q);
    matrix.scale(V(a,b,c)).setPosition(x,y,z).premultiply(this.basis);
    const {type, tint} = surface;
    const parts = this.batches.get(type) || [];
    parts.push({g, matrix, tint});
    this.batches.set(type, parts);
  }
  box(m,x,y,z,w,h,d,r=0) {
    if (r) this.piece(softened(w,h,d,r),m,x,y,z);
    else this.piece(unitBox,m,x,y,z,w,h,d);
  }
  ball(m,x,y,z,w,h=w,d=w) { this.piece(sphere,m,x,y,z,w,h,d); }
  cyl(m,x,y,z,r,h,top=r,n=24) { this.piece(cylinder(top/r,n),m,x,y,z,r,h,r); }
  disk(m,x,y,z,r,h,n=28) { this.piece(cylinder(1,n),m,x,y,z,r,h,r,rot(PI/2)); }
  hoop(m,x,y,z,r,t,horizontal=false,n=40) {
    this.piece(new T.TorusGeometry(r,t,6,n),m,x,y,z,1,1,1,horizontal ? XZ : null);
  }
  beam(m, start, end, width, depth=width, round=false) {
    const a = V(...start), b = V(...end), delta = b.clone().sub(a);
    const center = a.lerp(b,.5);
    this.piece(round ? cylinder(1,10) : unitBox,m,center.x,center.y,center.z,width,delta.length(),depth,
      new T.Quaternion().setFromUnitVectors(vertical,delta.normalize()));
  }
  lathe(m,x,y,z,profile,n=24) {
    this.piece(new T.LatheGeometry(profile.map(([r,h]) => new T.Vector2(r,h)),n),m,x,y,z);
  }
  panel(m,x,y,z,points,d) { this.piece(polygon(points,d),m,x,y,z); }
  shadow(x,y,z,w,d) { this.piece(plane, { type:"shadow", tint:new T.Color(0xffffff) }, x,y,z,w,d,1,XZ); }
  halo(x,y,z,r) { this.halos.push([V(x,y,z).applyMatrix4(this.basis),r]); }
  /* Make one indexed mesh per surface, keeping the actual cutaway silhouette for camera framing.
     Project texture coordinates in world space so the stone grain has a consistent physical scale. */
  finish() {
    for (const [type, parts] of this.batches) {
      let count=0, total=0;
      for (const {g} of parts) { count += g.attributes.position.count; total += g.index?.count || g.attributes.position.count; }
      const pos = new Float32Array(count*3), norm = new Float32Array(count*3), uv = new Float32Array(count*2);
      const colors = new Float32Array(count*3), indices = count > 65535 ? new Uint32Array(total) : new Uint16Array(total);
      const point = V(), axis = V(), normal = new T.Matrix3();
      let base=0, face=0;
      const scale = type === "cloth" ? .75 : type === "wood" ? .29 : .35;
      for (const {g,matrix,tint} of parts) {
        const a = g.attributes;
        normal.getNormalMatrix(matrix);
        const shadow = type === "shadow", solid = !shadow && type !== "glow";
        const variation = type === "wood" || type === "stone" ? .94 + this.random()*.12 : 1;
        let x0=Infinity, y0=Infinity, z0=Infinity, x1=-Infinity, y1=-Infinity, z1=-Infinity;
        for (let i=0; i<a.position.count; i++) {
          point.fromBufferAttribute(a.position,i).applyMatrix4(matrix);
          axis.fromBufferAttribute(a.normal,i).applyMatrix3(normal).normalize();
          const o = (base+i)*3, t = (base+i)*2;
          point.toArray(pos,o); axis.toArray(norm,o);
          const x=point.x, y=point.y, z=point.z;
          x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y); z0=Math.min(z0,z); z1=Math.max(z1,z);
          if (shadow) { uv[t]=a.uv.getX(i); uv[t+1]=a.uv.getY(i); }
          else {
            const up=Math.abs(axis.y)>.68, across=Math.abs(axis.x)>Math.abs(axis.z);
            uv[t] = (up || !across ? x : z) * scale;
            uv[t+1] = (up ? z : y) * scale;
          }
          const shade = solid ? variation * (.81 + .19 * clamp((y+.1)*1.8 + axis.y*.65,0,1)) : 1;
          colors[o]=tint.r*shade; colors[o+1]=tint.g*shade; colors[o+2]=tint.b*shade;
        }
        if (!shadow) {
          for (const x of [x0,x1]) for (const y of [y0,y1]) for (const z of [z0,z1]) this.silhouette.push(x,y,z);
        }
        const idx = g.index?.array;
        if (idx) for (let i=0; i<idx.length; i++) indices[face++]=base+idx[i];
        else for (let i=0; i<a.position.count; i++) indices[face++]=base+i;
        base += a.position.count;
      }
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.BufferAttribute(pos,3)); g.setAttribute("normal", new T.BufferAttribute(norm,3));
      g.setAttribute("color", new T.BufferAttribute(colors,3)); g.setAttribute("uv", new T.BufferAttribute(uv,2));
      g.setIndex(new T.BufferAttribute(indices,1)); g.computeBoundingSphere();
      const mesh = new T.Mesh(g,material(type));
      mesh.castShadow = mesh.receiveShadow = type !== "shadow" && type !== "glow";
      this.model.add(mesh);
    }
    for (const [at,r] of this.halos) {
      const glow = new T.Sprite(material("halo")); glow.position.copy(at); glow.scale.set(r,r,1); this.model.add(glow);
    }
    this.model.userData.points = Float32Array.from(this.silhouette);
    this.batches.clear();
    return this.model;
  }
}

/* Shared craftsmanship */
function base(a, w, d, facing=slate) {
  a.shadow(0,-.61,0,w*1.65,d*1.65);
  a.box(ink,0,-.465,0,w-.25,.27,d-.25,.075);
  a.box(brass,0,-.362,0,w+.015,.045,d+.015,.02);
  a.box(facing,0,-.232,0,w,.235,d,.048);
  a.box(bronze,0,-.137,0,w+.03,.036,d+.03,.012);
  a.box(shell,0,-.077,0,w+.07,.119,d+.07,.035);
}
function pavement(a,w,d,n,k,palette, cx=0, cz=0, y=0) {
  const dx=w/n, dz=d/k;
  for (let i=0; i<n; i++) for (let j=0; j<k; j++) {
    const color=palette[(i+j)%palette.length];
    a.box(color,cx-w/2+(i+.5)*dx,y-.025,cz-d/2+(j+.5)*dz,dx-.009,.05,dz-.009);
  }
}
function border(a,m,x,y,z,w,d,t) {
  for (const sign of [-1,1]) {
    a.box(m,x+sign*(w-t)/2,y,z,t,.013,d);
    a.box(m,x,y,z+sign*(d-t)/2,w,.013,t);
  }
}
function rug(a,x,z,w,d,m,y=.012) {
  a.box(m,x,y,z,w,.023,d);
  for (const t of [.1,.18,.43]) border(a,t===.18 ? cream : brass,x,y+.014,z,w-t,d-t,.024);
  const count = Math.floor((d-.5)/.42);
  for (let i=0;i<count;i++) for (const side of [-1,1]) {
    a.at(x+side*(w/2-.15),y+.02,z+(d-.5)*((i+.5)/count-.5),PI/4,()=>a.box(gold,0,0,0,.09,.012,.09));
  }
  for (let i=0; i<32; i++) for (const side of [-1,1]) {
    a.box(cream,x+w*((i+.5)/32-.5),y,z+side*(d+.07)/2,.028,.017,.09);
  }
}
function plant(a,x,y,z,size) {
  a.shadow(x,y+.006,z,size*1.1,size*1.1);
  const r=.23*size, h=.45*size;
  a.cyl(bronze,x,y+h*.5,z,r*.69,h,r,18); a.cyl(ink,x,y+h,z,r*.92,.02);
  a.hoop(gold,x,y+h,z,r,.024,true);
  for (let i=0;i<15;i++) {
    const theta=i*2.4, height=size*(.57+a.random()*.45), spread=size*(.12+a.random()*.29);
    a.at(x,y+h,z,theta,()=>{
      a.beam(matte(0x425a35),[0,0,0],[spread*.6,height*.74,0],.012,.012,true);
      a.at(spread*.74,height*.72,0,rot(0,0,-.3-i*.04),()=>{
        a.ball(i%2 ? matte(0x567244) : matte(0x284f39),0,0,0,.022*size,height*.36,.08*size);
      });
    });
  }
}
function candle(a,x,y,z,h=.3) {
  a.cyl(brass,x,y+.03,z,.09,.06);
  a.cyl(cream,x,y+h/2+.05,z,.05,h);
  a.ball(flame,x,y+h+.14,z,.038,.082,.038);
  a.halo(x,y+h+.14,z,.54);
}
function candelabra(a,x,y,z) {
  a.shadow(x,y+.01,z,.99,.92);
  a.lathe(brass,x,y,z,[[.28,0],[.28,.06],[.22,.12],[.08,.19],[.07,.42],[.13,.55],[.055,.76],[.05,1.19],[.12,1.27],[.12,1.35]],16);
  for (const side of [-1,1]) {
    a.beam(brass,[x,y+.76,z],[x+.21*side,y+.94,z],.028,.028,true);
    a.cyl(brass,x+.21*side,y+1.035,z,.028,.19);
    candle(a,x+.21*side,y+1.13,z,.26);
  }
  candle(a,x,y+1.35,z,.32);
}

/* Studio. The mixing desk is raked towards the chair; the side console has real groups of black keys. */
function monitor(a) {
  a.shadow(0,.01,0,1.36,1.24);
  a.box(ink,0,.085,0,.79,.14,.7,.04); a.cyl(lead,0,.83,0,.092,1.54);
  a.box(lead,0,1.56,0,.86,.09,.67,.025);
  a.box(walnut,0,2.25,0,.93,1.36,.71,.06);
  a.box(coal,0,2.25,.358,.85,1.29,.06,.03);
  for (const [y,r] of [[2.06,.31],[2.61,.135]]) {
    a.disk(ink,0,y,.395,r,.053);
    a.hoop(bronze,0,y,.424,r,.019);
    a.disk(black,0,y,.424,r*.8,.021);
    a.ball(lead,0,y,.437,r*.42,r*.42,.057);
  }
  a.disk(cyan,.31,1.7,.398,.028,.022);
}
function desk(a) {
  const console = matte(0x294046), strip = matte(0x41555b);
  a.shadow(0,.048,0,6.7,3.0);
  for (const side of [-1,1]) {
    a.box(walnut,side*2.19,.67,0,.38,1.25,1.52,.06);
    a.box(ink,side*2.19,.145,0,.45,.2,1.73,.028);
    a.box(brass,side*2.19,.57,.766,.26,.05,.02);
  }
  a.box(darkwood,0,.78,-.58,4.6,.65,.14);
  a.box(walnut,0,1.29,0,5.46,.24,2.05,.07);
  a.box(honey,0,1.32,1.01,5.29,.09,.07,.028);
  a.at(0,1.55,.15,rot(.18),()=>{
    a.box(console,0,0,0,5.1,.17,1.49,.052);
    for (const side of [-1,1]) a.box(honey,side*2.55,0,0,.12,.25,1.52,.034);
    for (let i=0;i<25;i++) {
      const x=(i-12)*.193;
      if (i%5===0) a.box(ink,x-.094,.09,0,.027,.013,1.41);
      a.box(strip,x,.092,.26,.135,.025,.73);
      a.box(black,x,.107,.27,.02,.012,.55);
      a.box(i%5===4 ? embers : cream,x,.129,.13+a.random()*.32,.105,.06,.07);
      for (let j=0;j<3;j++) a.cyl(j===1 ? brass : j===0 ? jade : black,x,.127,-.17-j*.14,.049,.08,.044,8);
      a.box(i%4 ? cyan : light,x,.103,-.6,.084,.027,.072);
    }
  });
  a.box(ink,0,1.81,-.76,4.78,.32,.38,.04);
  for (let i=0;i<23;i++) {
    const x=(i-11)*.19;
    if (i<5||i>17) {
      a.box(light,x,1.83,-.56,.145,.15,.022);
      a.box(ink,x,1.83,-.543,.019,.079,.015);
    }
  }
  a.box(lead,0,2.02,-.88,.26,.73,.18);
  a.box(coal,0,2.69,-.88,3.07,1.41,.15,.064);
  a.box(matte(0x122832),0,2.69,-.794,2.88,1.23,.025);
  for (let i=0;i<4;i++) {
    const y=3.11-i*.27;
    a.box([cyan,light,glow(0xc4807a),glow(0x79aac6)][i],-1.17,y,-.77,.29,.133,.02);
    for (let j=0; j<31; j++) {
      const x=-.87+j*.07;
      a.box(i%2 ? light : cyan,x,y,-.77,.041,.018+a.random()*.19,.02);
    }
  }
  for (let j=0;j<3;j++) {
    const h=.12+a.random()*.81;
    a.box(cyan,1.23+j*.055,2.21+h*.5,-.766,.032,h,.021);
  }
}
function piano(a) {
  a.shadow(0,.008,0,3.9,1.22);
  for (const z of [-.28,.28]) for (const side of [-1,1]) {
    a.beam(lead,[-1.24*side,.06,z],[.98*side,1.28,z],.085,.076);
    a.box(ink,side*1.23,.066,z,.36,.08,.16,.022);
  }
  a.box(ink,0,1.3,0,3.43,.24,.86,.05);
  a.box(walnut,0,1.42,-.22,3.36,.18,.4,.035);
  for (let i=0;i<28;i++) {
    const x=(i-13.5)*.113;
    a.box(cream,x,1.426,.203,.104,.085,.43);
    if (![2,6].includes(i%7)) a.box(black,x+.056,1.501,.102,.063,.092,.25);
  }
  for (let i=0;i<8;i++) a.cyl(i<3 ? brass : lead,-1.43+i*.13,1.54,-.21,.04,.06);
  a.box(cyan,.02,1.521,-.21,.45,.025,.19);
  a.box(ink,1.03,1.53,-.21,.84,.045,.27);
}
function sofa(a) {
  const leather=matte(0xad633c), seam=matte(0x6f3924);
  a.shadow(0,.014,0,5.1,2.5);
  for (const side of [-1,1]) {
    for (const s of [-1,1]) a.cyl(darkwood,1.66*side,.17,.58*s,.095,.34,.07,12);
    a.box(leather,1.82*side,.73,0,.32,1.09,1.62,.14);
  }
  a.box(seam,0,.39,0,3.82,.4,1.62,.12);
  a.box(leather,0,1.03,-.61,3.6,1.38,.45,.17);
  for (let i=-1;i<2;i++) {
    a.box(leather,i*1.08,.76,.18,1.055,.44,1.21,.13);
    a.at(i*1.08,1.27,-.292,rot(-.15),()=>{
      a.box(leather,0,0,0,1.052,.91,.42,.145);
      for (const side of [-1,1]) a.ball(seam,side*.24,.05,.211,.036,.037,.015);
    });
  }
  a.at(-1.18,1.23,.07,rot(-.3,.19,.27),()=>a.box(velvet,0,0,0,.82,.82,.34,.147));
  a.at(1.15,1.22,.14,rot(-.33,-.21,-.3),()=>a.box(cloth(0xd8b580),0,0,0,.77,.73,.39,.17));
}
function chair(a) {
  a.shadow(0,.052,0,2.1,1.9);
  for (let i=0;i<5;i++) a.at(0,0,0,i*TAU/5,()=>{
    a.beam(lead,[0,.31,0],[.67,.19,0],.087);
    a.ball(coal,.67,.139,0,.103,.105,.08);
  });
  a.cyl(brass,0,.5,0,.091,.54);
  a.box(ink,0,.837,0,1.19,.29,1.08,.12);
  a.box(velvet,0,.94,0,1.17,.19,1.05,.082);
  for (const side of [-1,1]) {
    a.beam(lead,[side*.5,.76,0],[side*.64,1.26,.05],.067,.067,true);
    a.box(darkwood,side*.64,1.27,.03,.16,.106,.74,.044);
  }
  a.at(0,1.57,-.53,rot(-.18),()=>{
    a.box(walnut,0,0,0,1.29,1.3,.21,.102);
    a.box(velvet,0,.06,.112,1.21,1.25,.21,.096);
    for (let i=-1;i<2;i++) a.box(bronze,0,.06+i*.14,-.106,.65,.022,.012);
  });
}
function microphone(a) {
  for (let i=0;i<3;i++) a.at(0,0,0,i*TAU/3,()=>a.beam(lead,[0,.36,0],[.46,.058,0],.047));
  a.cyl(brass,0,1.23,0,.035,1.94);
  a.cyl(coal,0,1.97,0,.06,.15);
  a.at(0,2.23,0,rot(-.13,.64,.05),()=>{
    a.box(brass,0,.18,0,.43,.64,.34,.16);
    for (let i=0;i<7;i++) {
      a.box(ink,0,.04+i*.052,.171,.3,.027,.014);
      a.box(ink,0,.04+i*.052,-.171,.3,.027,.014);
    }
    a.box(gold,0,.18,.189,.044,.49,.02);
    for (const sign of [-1,1]) a.box(bronze,.24*sign,.02,0,.04,.41,.074);
    a.box(bronze,0,-.18,0,.51,.05,.074);
  });
}
function studio() {
  const a=new Workshop(143);
  base(a,11.6,8.25,darkwood);
  // Staggered oak floorboards.
  const boards=[oak(0xbd8258),oak(0xa86d46),oak(0xd39761),oak(0xb37d51)];
  for (let i=0;i<20;i++) {
    let x=-5.77;
    while (x<5.75) {
      const length=Math.min(5.77-x,2.02+a.random()*1.48);
      a.box(boards[Math.floor(a.random()*4)],x+length*.5,-.023,(i-9.5)*.409,length-.012,.054,.40);
      x+=length;
    }
  }
  // Full-height rear treatment, cut through the opposite walls just above the skirting.
  a.box(walnut,0,2.27,-3.95,11.6,4.55,.35,.038);
  a.box(walnut,-5.62,2.27,0,.34,4.55,8.22,.038);
  a.box(honey,0,4.55,-3.95,11.69,.11,.46,.033);
  a.box(honey,-5.62,4.55,0,.44,.11,8.26,.033);
  a.box(ink,0,2.25,-3.76,11.4,4.31,.08);
  a.box(ink,-5.435,2.25,0,.08,4.31,8.1);
  for (let i=0;i<68;i++) {
    const x=(i-33.5)*.164;
    a.box(i%4 ? honey : walnut,x,2.34,-3.716,.092,4.08,.12);
  }
  a.box(brass,0,4.37,-3.63,11.4,.08,.16);
  a.box(light,0,4.303,-3.605,11.17,.058,.052);
  for (const x of [-4.2,-2.95,3.87,5.11]) {
    a.box(darkwood,x,2.364,-3.56,1.05,3.18,.27,.047);
    a.box(cloth(0x21373a),x,2.36,-3.408,.95,3.04,.15,.045);
    for (let j=0;j<6;j++) a.box(ink,x+(j-2.5)*.133,2.38,-3.32,.026,2.78,.04);
  }
  // The live-room window has an inset reveal and layered reflected strips.
  a.box(darkwood,.42,2.53,-3.58,5.25,2.69,.24,.06);
  a.box(honey,.42,2.53,-3.441,5.09,2.51,.093);
  a.box(lead,.42,2.53,-3.378,4.97,2.38,.05);
  a.box(metal(0x284853),.42,2.53,-3.345,4.79,2.21,.025);
  for (const x of [-1.02,.42,1.86]) {
    a.box(ink,x,2.53,-3.307,.055,2.21,.051);
    a.box(glow(0xf4bf79),x,3.35,-3.306,.85,.047,.026);
    for (let j=-2;j<=2;j++) a.box(metal(0x497078),x+j*.157,2.88,-3.31,.057,.69,.017);
  }
  a.box(walnut,.42,1.33,-3.37,5.37,.15,.42,.036);
  // Framed records, bass traps and a small diffuser on the return wall.
  a.at(-5.34,0,0,PI/2,()=>{
    for (const side of [-1,1]) {
      a.box(cloth(0x334949),side*2.97,2.33,.085,1.79,3.79,.31,.06);
      for (let i=0;i<10;i++) a.box(i%3 ? darkwood : walnut,side*2.97+(i-4.5)*.16,2.33,.273,.088,3.53,.12);
    }
    for (const [x,color] of [[-1.02,brass],[1.03,bronze]]) {
      a.box(honey,x,2.95,0,1.7,1.82,.17,.032);
      a.box(matte(0x1a3035),x,2.95,.101,1.58,1.7,.06);
      a.disk(color,x,3.12,.159,.565,.045,42);
      for (let i=0;i<5;i++) a.hoop(i%2?gold:bronze,x,3.12,.181,.29+i*.052,.009);
      a.disk(ink,x,3.12,.19,.18,.03); a.disk(light,x,3.12,.21,.025,.019);
      a.box(brass,x,2.354,.144,.62,.147,.043);
    }
  });
  a.box(darkwood,5.66,.17,0,.22,.36,8.21,.035);
  a.box(brass,5.66,.36,0,.24,.033,8.2);
  rug(a,.44,.87,5.34,4.95,velvet);
  a.at(.46,0,-1.4,0,()=>desk(a));
  for (const side of [-1,1]) a.at(.46+side*3.13,0,-2.03,-side*.32,()=>monitor(a));
  a.at(.5,0,.86,PI-.45,()=>chair(a));
  a.at(-4.31,0,.65,PI/2,()=>sofa(a));
  a.at(4.63,0,.44,-PI/2+.17,()=>piano(a));
  a.at(2.71,.02,2.59,-.78,()=>microphone(a));
  plant(a,-4.45,0,-2.56,1.85);
  plant(a,4.95,0,-2.85,1.45);
  // Brass floor lamp with a luminous linen shade.
  a.shadow(-4.22,.014,3.43,1.55,1.3);
  a.cyl(ink,-4.22,.1,3.43,.47,.17);
  a.cyl(brass,-4.22,1.39,3.43,.039,2.68);
  a.cyl(glow(0xf4bb72),-4.22,2.73,3.43,.574,.64,.382,28);
  a.hoop(brass,-4.22,2.41,3.43,.574,.025,true);
  a.hoop(brass,-4.22,3.05,3.43,.382,.019,true);
  a.halo(-4.22,2.69,3.6,2.25);
  // The two rolls on the floor lead from the microphone back to the side console.
  a.hoop(ink,3.77,.046,2.8,.378,.025,true); a.hoop(ink,3.8,.072,2.74,.348,.025,true);
  a.beam(lead,[3.63,.04,2.47],[2.73,.04,2.63],.024,.024,true);
  return a.finish();
}


/* A semicircular arch and a two-centre pointed arch share the same springing and tangent.
   Return points from left impost to crown to right impost so adjacent mouldings line up. */
function arc(r,h,n=10) {
  const c=(h*h-r*r)/(2*r), radius=r+c, angle=Math.acos(c/radius);
  const left=Array.from({length:n+1},(_,i)=>[c-radius*Math.cos(i*angle/n),radius*Math.sin(i*angle/n)]);
  return left.concat(left.slice(0,-1).reverse().map(([x,y])=>[-x,y]));
}
function arch(a,m,x,y,z,r,h,w,d) {
  a.panel(m,x,y,z,[...arc(r+w,h+w),...arc(r,h).reverse()],d);
}
function inset(a,m,x,y,z,r,s,h,d) {
  a.panel(m,x,y,z,[[-r,0],...arc(r,h).map(([u,v])=>[u,s+v]),[r,0]],d);
}
const ruby=glow(0xe65643), garnet=glow(0xa32d45), cobalt=glow(0x23539a), azure=glow(0x41ade6);
const topaz=glow(0xffbd47), opal=glow(0xffedaf), beryl=glow(0x60e1d8), amethyst=glow(0x8e69cf);
const autumn=[garnet,topaz,opal,ruby], evening=[cobalt,azure,beryl,opal];
function rose(a,x,y,z,r,n,palette,stonework=true) {
  a.at(x,y,z,0,()=>{
    if(stonework) {
      a.disk(umber,0,0,-.028,r*1.19,.054,48);
      a.hoop(ivory,0,0,.04,r*1.14,r*.045,false,56);
      a.hoop(sand,0,0,.076,r*1.045,r*.058,false,56);
    }
    a.disk(ink,0,0,.021,r,.042,64);
    for(let i=0;i<n;i++) a.at(0,0,.043,i ? rot(0,0,i*TAU/n) : 0,()=>{
      const w=.57*r*Math.tan(PI/n), t=i%2;
      a.panel(palette[t],0,0,.005,[[0,.095*r],[-w,.45*r],[-.96*w,.68*r],[0,.92*r],[.96*w,.68*r],[w,.45*r]],.008);
      a.panel(palette[2+t],0,0,.013,[[0,.28*r],[-.7*w,.53*r],[0,.74*r],[.7*w,.53*r]],.006);
      a.disk(palette[1-t],0,.525*r,.029,w*.36,.015,10);
      a.at(0,0,0,rot(0,0,PI/n),()=>{
        a.disk(palette[2-t],0,.84*r,.009,w*.64,.012,14);
        a.hoop(brass,0,.84*r,.027,w*.63,.012*r,false,14);
        a.box(gold,0,.4*r,.027,.014*r,.55*r,.014*r);
      });
    });
    a.hoop(brass,0,0,.082,r*.965,r*.017,false,56);
    a.disk(garnet,0,0,.064,r*.246,.03);
    a.hoop(gold,0,0,.093,r*.25,r*.021);
    a.disk(light,0,0,.086,r*.163,.015);
    a.halo(0,0,.16,r*1.16);
  });
}
function lancet(a,x,y,z,r,s,h,palette,trim=.105) {
  a.at(x,y,z,0,()=>{
    inset(a,umber,0,-.042,0,r+trim,s+.042,h+trim,.044);
    inset(a,palette[0],0,0,.035,r,s,h,.015);
    arch(a,ivory,0,s,.06,r,h,trim,.125);
    arch(a,brass,0,s,.062,r-.019,h-.019,.022,.05);
    for(const side of [-1,1]) {
      a.box(sand,side*(r+trim/2),s/2,.064,trim,s,.13);
      a.box(brass,side*(r-.008),s/2,.063,.021,s,.025);
    }
    a.box(ivory,0,0,.085,2*(r+trim+.072),.1,.2,.019);
    const cols=3, rows=Math.max(3,Math.round(s/(r*.93))), w=r*2/cols, dy=s/rows;
    for(let j=0;j<rows;j++) for(let i=0;i<cols;i++) {
      const u=(i-1)*w, v=(j+.5)*dy;
      if(i) a.box(ink,u-w/2,v,.059,.017,dy,.024);
      a.box(ink,u,v+dy/2,.059,w,.022,.024);
      a.panel(palette[1+(j+i)%3],u,v,.052,[[0,-dy*.46],[w*.44,0],[0,dy*.46],[-w*.44,0]],.009);
      if(i===1) a.disk(palette[(2+j)%4],u,v,.07,w*.18,.013,8);
    }
    const apex=r*.35;
    a.disk(palette[1],0,s+r*.39,.053,apex,.012);
    a.hoop(gold,0,s+r*.39,.068,apex,.018);
    a.disk(palette[2],0,s+r*.39,.066,apex*.48,.009);
    for(const side of [-1,1]) a.panel(palette[3],side*.59*r,s,.053,[[-.19*r,.07*r],[.19*r,.07*r],[0,.59*r]],.014);
    if(h>r*1.35) a.panel(palette[2],0,s,.053,[[-.22*r,.87*r],[.22*r,.87*r],[0,h-.13*r]],.014);
  });
}
function masonry(a,x,z,w,h,courses,blocks,colors) {
  const dy=h/courses, dx=w/blocks;
  a.box(umber,x,h/2,z-.16,w,h,.275);
  for(let i=0;i<courses;i++) {
    const shift=(i%2)*.5;
    for(let j=0;j<blocks+shift;j++) {
      const start=Math.max(0,j-shift), end=Math.min(blocks,j+1-shift);
      a.box(colors[Math.floor(a.random()*colors.length)],x+((start+end)/2-blocks/2)*dx,(i+.5)*dy,z-.011,
        (end-start)*dx-.009,dy-.009,.056+a.random()*.026);
    }
  }
}
function cross(a,m,x,y,z,h) {
  a.box(m,x,y+h*.49,z,h*.069,h,.07);
  a.box(m,x,y+h*.68,z,h*.57,h*.069,.069);
  a.disk(gold,x,y+h*.68,z+.037,h*.059,.016);
}
function altar(a,x,y,z,m) {
  a.shadow(x,y+.01,z,3.8,1.49);
  for(const side of [-1,1]) {
    a.box(sand,x+side*.91,y+.52,z,.28,1.02,.8,.042);
    a.box(ivory,x+side*.91,y+.104,z,.41,.19,.93,.025);
  }
  a.box(m,x,y+.58,z,1.64,.83,.68);
  for(let j=-2;j<3;j++) {
    const u=x+.304*j;
    a.box(brass,u,y+.595,z+.357,.248,.683,.04);
    a.box(walnut,u,y+.595,z+.379,.193,.628,.025);
    a.at(u,y+.595,z+.404,rot(0,0,PI/4),()=>a.box(gold,0,0,0,.127,.127,.029));
  }
  a.box(ivory,x,y+1.056,z,2.58,.157,1.09,.032);
  a.box(brass,x,y+.964,z,2.4,.045,.975);
  a.box(m,x,y+1.146,z,.55,.026,1.14);
  a.box(m,x,y+.751,z+.571,.55,.81,.028);
  cross(a,gold,x,y+.53,z+.606,.44);
  for(const side of [-1,1]) candle(a,x+side*1.02,y+1.139,z,.245);
  a.cyl(brass,x,y+1.18,z,.21,.078);
  cross(a,brass,x,y+1.195,z,1.15);
}
function pew(a,x,z,w) {
  a.shadow(x,.016,z,w*1.37,1.42);
  a.box(walnut,x,.46,z-.088,w,.105,.51,.024);
  a.box(darkwood,x,.68,z+.167,w,.439,.085);
  a.box(honey,x,.92,z+.175,w+.052,.075,.123,.021);
  for(const side of [-1,1]) {
    const u=x+side*(w/2-.06);
    a.box(darkwood,u,.06,z,.182,.106,.74,.017);
    a.box(walnut,u,.439,z,.16,.771,.467);
    a.box(honey,u,.827,z-.095,.173,.071,.675,.028);
    a.cyl(walnut,u,.75,z-.361,.074,.15,.069,12);
    a.cyl(brass,u,.822,z-.361,.076,.039,.076,12);
  }
  for(const i of [-1,0,1]) {
    const span=(w-.29)/3, u=x+i*span;
    a.box(walnut,u,.702,z+.214,span-.047,.313,.027);
    a.box(darkwood,u,.704,z+.231,span-.107,.245,.021);
  }
}
function gable(a,x,y,z,rise,run,depth,roof,ridge) {
  const theta=Math.atan2(rise,run), w=Math.hypot(rise,run);
  for(const side of [-1,1]) a.at(x+side*run*.5,y+rise*.5,z,rot(0,0,-side*theta),()=>{
    a.box(ridge,0,0,0,w,.17,depth);
    a.box(roof,0,.101,0,w+.06,.09,depth+.07);
    const n=Math.max(4,Math.round(w/.243));
    for(let i=0;i<n;i++) a.box(roof,w*((i+.5)/n-.5),.163,0,.046,.069,depth+.07);
    a.box(honey,0,0,depth/2+.031,w+.082,.24,.105,.022);
  });
  a.beam(roof,[x,y+rise+.18,z+depth*.56],[x,y+rise+.18,z-depth*.56],.146,.146,true);
}
function bellGable(a,x,y,z) {
  a.at(x,y,z,0,()=>{
    a.box(sand,0,-.188,0,1.494,.514,.74);
    a.box(sand,0,.123,0,1.71,.257,.825,.03);
    a.box(ivory,0,.247,0,1.83,.107,.93,.028);
    for(const sign of [-1,1]) {
      a.box(ivory,sign*.686,.76,0,.268,1.07,.54);
      a.box(sand,sign*.686,1.22,0,.365,.145,.62);
    }
    arch(a,ivory,0,1.26,0,.55,.55,.262,.55);
    a.panel(sand,0,1.6,0,[[-.849,0],[-.533,0],[0,.294],[.533,0],[.849,0],[0,.89]],.503);
    gable(a,0,1.546,0,.792,1.019,.865,stone(0xad4f2c),walnut);
    a.box(walnut,0,1.381,0,1.48,.12,.225);
    a.cyl(bronze,0,1.16,0,.079,.42);
    a.lathe(brass,0,.6,0,[[.42,0],[.42,.069],[.329,.147],[.26,.553],[.206,.632],[0,.673]]);
    a.cyl(ink,0,.599,0,.407,.027);
    a.ball(gold,0,.578,0,.08,.126,.08);
    cross(a,brass,0,2.566,0,.92);
  });
}

/* Romanesque chapel with a small bell gable, tiled roof and exposed timber trusses. */
function chapel() {
  const a=new Workshop(22), terracotta=stone(0xa74826), colors=[sand,ivory,stone(0xe4cda8),stone(0xdbc6a1)];
  base(a,8.52,10.5,walnut);
  pavement(a,8.29,10.26,13,16,[shell,stone(0xe6ceb1)]);
  border(a,umber,0,.004,0,7.86,9.96,.13);
  border(a,brass,0,.014,0,7.71,9.8,.027);
  masonry(a,0,-4.84,8.02,4.8,13,9,colors);
  a.panel(sand,0,4.788,-4.941,[[-4,0],[0,2.73],[4,0]],.31);
  a.at(-3.775,0,-.003,PI/2,()=>{
    masonry(a,0,0,9.87,4.85,13,11,colors);
    a.box(sand,0,.477,.07,9.84,.93,.076);
    a.box(walnut,0,.98,.086,9.87,.108,.161);
    a.box(sand,0,.126,.139,9.92,.237,.28);
    for(let i=-1;i<=1;i++) lancet(a,i*3.171,1.313,.058,.516,1.856,.516,i===0 ? autumn : evening,.133);
    for(const u of [-4.641,-1.59,1.59,4.642]) {
      a.box(ivory,u,2.391,.211,.33,4.75,.37);
      a.box(shell,u,.179,.193,.547,.363,.6,.037);
      a.box(sand,u,3.863,.244,.46,.192,.5);
      a.box(walnut,u,4.579,.301,.45,.55,.553);
      a.beam(walnut,[u,3.76,.344],[u,5.286,.994],.171);
      a.beam(walnut,[u,4.689,.036],[u,5.423,1.116],.193);
    }
    a.box(walnut,0,4.782,0,10.08,.191,.65);
    a.at(0,5.058,.411,rot(-.594),()=>{
      a.box(walnut,0,0,0,10.13,.157,1.744);
      a.box(terracotta,0,.12,0,10.27,.129,1.788);
      for(let i=0;i<45;i++) a.box(terracotta,(i-22)*.226,.211,0,.072,.08,1.819);
    });
  });
  // The retained bay at the back exposes its king post and profiled verge.
  gable(a,0,4.686,-4.717,2.85,4.379,1.144,terracotta,walnut);
  for(const side of [-1,1]) {
    a.beam(walnut,[0,7.496,-4.129],[side*3.965,4.615,-4.129],.188,.232);
    a.beam(honey,[side*2.833,5.385,-4.129],[side*3.781,3.601,-4.129],.167,.175);
  }
  a.box(walnut,0,6.278,-4.129,3.565,.139,.194);
  a.box(honey,0,6.878,-4.129,.169,1.147,.201);
  bellGable(a,0,7.473,-4.772);
  // Apse and a central reredos with an inset roundel.
  for(const side of [-1,1]) {
    const x=side*2.164;
    a.box(sand,x,.367,-4.523,.801,.719,.718,.043);
    a.cyl(ivory,x,1.887,-4.523,.227,2.396,.22);
    a.cyl(brass,x,.774,-4.523,.298,.096);
    a.box(ivory,x,3.02,-4.524,.643,.262,.634,.037);
    lancet(a,side*3.012,1.146,-4.76,.34,1.813,.34,autumn,.092);
    candelabra(a,side*1.962,.356,-2.579);
    a.box(sand,side*2.96,.11,4.879,2.19,.217,.449);
    a.box(ivory,side*2.96,.236,4.879,2.205,.082,.475);
  }
  inset(a,walnut,0,.279,-4.756,2.002,2.853,1.998,.157);
  arch(a,ivory,0,3.123,-4.471,1.965,1.965,.39,.58);
  arch(a,brass,0,3.123,-4.162,2.06,2.06,.047,.038);
  for(let j=-9;j<=9;j++) a.box(honey,j*.201,1.744,-4.672,.069,2.62,.046);
  rose(a,0,3.721,-4.297,1.106,10,[garnet,topaz,beryl,opal]);
  for(let j=0;j<2;j++) {
    a.box(j ? ivory : shell,0,.093+j*.176,-3.384,5.436-j*.32,.179,2.949-j*.32,.038);
    a.box(brass,0,.155+j*.176,-1.907-j*.16,5.36-j*.32,.03,.029);
  }
  altar(a,0,.36,-3.34,oxblood);
  rug(a,0,1.532,1.713,6.748,oxblood);
  for(let i=0;i<5;i++) for(const sign of [-1,1]) pew(a,sign*2.165,-.762+i*1.166,2.196);
  // Retain only the lower courses of the wall in the foreground.
  a.box(sand,3.992,.169,0,.313,.331,9.897);
  a.box(ivory,3.992,.362,0,.396,.089,9.925);
  for(let i=-3;i<=3;i++) a.box(umber,4.151,.176,i*1.385,.017,.337,.019);
  return a.finish();
}

/* The Ionic shafts have a subtle entasis. Each groove is cut into the same continuous
   perimeter, keeping the lighting on the ribs smooth even at grazing angles. */
function flutedShaft() {
  const rings=[[0,.349],[.096,.363],[.32,.359],[.59,.339],[.85,.315],[1,.31]];
  const coords=[], indices=[], segments=100;
  rings.forEach(([h,r],k)=>{
    for(let i=0;i<segments;i++) {
      const phi=TAU*i/segments, radius=r*(1-.087*Math.sin(PI*(i%5)/5));
      coords.push(Math.sin(phi)*radius,h,Math.cos(phi)*radius);
      if(k) {
        const from=(k-1)*segments+i,to=(k-1)*segments+((i+1)%segments);
        indices.push(from,to,from+segments,to,to+segments,from+segments);
      }
    }
  });
  const mesh=new T.BufferGeometry();
  mesh.setAttribute("position",new T.Float32BufferAttribute(coords,3)); mesh.setIndex(indices);
  mesh.computeVertexNormals();
  return mesh;
}
function volute(a,x,y,z,side) {
  a.disk(umber,x,y,z,.224,.623);
  a.disk(sand,x,y,z+.318,.203,.055);
  const points=[];
  for(let i=0;i<=32;i++) {
    const theta=-side*i*.292, r=.208-i*.00587;
    points.push(V(x+Math.sin(theta)*r,y+Math.cos(theta)*r,z+.357));
  }
  a.piece(new T.TubeGeometry(new T.CatmullRomCurve3(points),36,.024,5,false),gold,0,0,0);
}
function column(a,shaft,x,z,h,complete=true) {
  a.at(x,.552,z,0,()=>{
    a.shadow(0,.009,0,2.06,2.03);
    a.box(sand,0,.081,0,1.097,.165,1.062,.051);
    a.lathe(ivory,0,.149,0,[[.515,0],[.542,.036],[.515,.084],[.402,.108],[.394,.2],[.472,.223],[.476,.291],[.373,.317]],32);
    a.cyl(brass,0,.344,0,.421,.055);
    a.piece(shaft,ivory,0,.46,0,1,h-.46,1);
    if(!complete) {
      a.cyl(shell,0,h+.007,0,.317,.053);
      a.hoop(gold,0,h+.044,0,.282,.015,true);
      return;
    }
    a.cyl(brass,0,h-.037,0,.337,.079);
    a.lathe(ivory,0,h,0,[[.322,0],[.389,.038],[.391,.103],[.472,.137],[.495,.262],[.433,.319]],32);
    a.box(sand,0,h+.334,0,.716,.169,.777,.039);
    for(const side of [-1,1]) volute(a,side*.399,h+.263,0,side);
    a.box(ivory,0,h+.528,0,1.172,.143,1.023,.042);
    a.box(brass,0,h+.594,0,1.137,.052,.98);
  });
}
function lyre(a,x,y,z,size) {
  a.at(x,y,z,0,()=>{
    const S=n=>n*size;
    a.ball(bronze,0,S(.22),0,S(.47),S(.217),S(.168));
    a.ball(brass,0,S(.21),S(.06),S(.425),S(.174),S(.157));
    for(const side of [-1,1]) {
      const points=[[.21,.124],[.47,.295],[.48,.58],[.384,.953],[.4,1.276],[.495,1.328]];
      const rail=new T.CatmullRomCurve3(points.map(([x,y])=>V(S(x*side),S(y),0)));
      a.piece(new T.TubeGeometry(rail,24,S(.057),8,false),brass,0,0,0);
      a.ball(gold,S(.494*side),S(1.33),0,S(.082));
    }
    a.box(bronze,0,S(1.17),0,S(.946),S(.086),S(.095));
    for(let j=-3;j<=3;j++) {
      a.box(light,S(j*.082),S(.73),S(.064),S(.009),S(.931),S(.01));
      a.cyl(gold,S(j*.082),S(1.239),0,S(.018),S(.087));
    }
    a.box(bronze,0,S(.26),S(.213),S(.64),S(.061),S(.037));
  });
}
function anthemion(a,x,y,z,size) {
  a.at(x,y,z,0,()=>{
    a.box(sand,0,size*.052,0,size,.121,.314);
    for(let j=-3;j<=3;j++) {
      const h=size*(.76-Math.abs(j)*.073);
      a.at(0,.05,0,rot(0,0,j*.41),()=>{
        a.panel(j%2 ? sand : ivory,0,0,0,[[0,0],[-size*.111,h*.75],[0,h],[size*.111,h*.75]],.11);
        a.box(brass,0,h*.479,.063,.021,h*.681,.019);
      });
    }
    a.disk(brass,0,.092,.071,size*.114,.053);
  });
}
function cornice(a,x,y,z,w,d) {
  a.at(x,y,z,0,()=>{
    a.box(sand,0,.057,0,w-.22,.199,d-.19,.031);
    a.box(ivory,0,.204,0,w-.091,.117,d-.105);
    a.box(brass,0,.276,0,w,.058,d);
    a.box(jade,0,.508,0,w-.144,.429,d-.125);
    const n=Math.round(w/.603);
    for(let i=0;i<n;i++) {
      const u=((i+.5)/n-.5)*(w-.263);
      if(i%2) {
        a.box(sand,u,.503,d*.5-.029,.338,.431,.087);
        for(let j=-1;j<2;j++) a.box(ivory,u+.108*j,.506,d*.5+.035,.069,.376,.063);
      } else {
        a.at(u,.507,d*.5-.026,rot(0,0,PI/4),()=>{
          a.box(brass,0,0,0,.243,.243,.054);
          a.box(jade,0,0,.034,.168,.168,.036);
          a.box(gold,0,0,.064,.105,.105,.024);
        });
      }
    }
    a.box(sand,0,.753,0,w+.045,.071,d+.065);
    for(let i=0;i<n*3;i++) a.box(ivory,((i+.5)/(n*3)-.5)*w,.839,d*.5,.121,.153,.158);
    a.box(ivory,0,.991,0,w+.225,.192,d+.22,.025);
    a.box(brass,0,1.096,0,w+.285,.057,d+.252);
  });
}
function pediment(a) {
  a.at(0,6.789,-3.207,0,()=>{
    const half=5.438,h=1.808;
    a.panel(sand,0,0,0,[[-half,0],[0,h],[half,0]],1.416);
    a.panel(slate,0,.032,.728,[[-5.208,0],[0,1.73],[5.208,0]],.083);
    a.box(ivory,0,.076,.843,10.789,.149,.221);
    for(const sign of [-1,1]) {
      const theta=-sign*Math.atan2(h,half), bevel=Math.hypot(h,half);
      a.at(sign*half*.5,h*.5,0,rot(0,0,theta),()=>{
        a.box(umber,0,.003,.753,bevel,.128,.155);
        a.box(ivory,0,.12,0,bevel+.31,.225,1.943,.039);
        a.box(brass,0,.252,0,bevel+.32,.064,1.97);
        a.box(jade,0,.321,0,bevel+.23,.095,1.74);
        for(let j=0;j<21;j++) {
          const u=bevel*((j+.5)/21-.5);
          a.box(jade,u,.38,0,.037,.085,1.79);
          a.box(cream,u,-.103,.829,.106,.091,.123);
        }
      });
      anthemion(a,sign*5.34,.273,.705,.605);
      a.at(sign*1.559,.139,.82,0,()=>{
        for(let j=0;j<13;j++) {
          const angle=j*.141, u=sign*(1.54*Math.cos(angle)-.135), v=.876*Math.sin(angle)+.055;
          a.at(u,v,0,rot(0,0,-sign*(.9-angle*.65)),()=>{
            a.ball(j%2 ? brass : gold,0,0,0,.047,.139,.045);
          });
        }
      });
    }
    anthemion(a,0,2.113,.48,1.097);
    a.disk(bronze,0,.852,.837,.643,.107,48);
    a.disk(jade,0,.852,.903,.569,.062,48);
    a.hoop(gold,0,.852,.922,.613,.036);
    for(let j=0;j<18;j++) a.at(0,.852,.851,rot(0,0,j*TAU/18),()=>{
      a.box(brass,0,.714,0,.023,.132,.03);
    });
    lyre(a,0,.333,.99,.76);
  });
}
function brazier(a,x,y,z) {
  a.at(x,y,z,0,()=>{
    a.shadow(0,.01,0,1.8,1.8);
    a.cyl(bronze,0,.07,0,.435,.137,.42);
    a.cyl(lead,0,.164,0,.33,.117,.24);
    a.cyl(brass,0,.232,0,.243,.042);
    for(let j=0;j<3;j++) a.at(0,0,0,j*TAU/3,()=>{
      a.beam(bronze,[.3,.107,0],[.095,.81,0],.039,.039,true);
      a.beam(brass,[.095,.787,0],[.339,1.137,0],.035,.035,true);
      a.ball(bronze,.094,.804,0,.082);
    });
    a.lathe(brass,0,1,0,[[.164,0],[.185,.102],[.348,.181],[.472,.376],[.472,.423],[.425,.451]]);
    a.cyl(lead,0,1.384,0,.451,.035);
    a.hoop(bronze,0,1.307,0,.44,.041,true);
    a.hoop(gold,0,1.438,0,.457,.032,true);
    for(let j=0;j<12;j++) {
      const r=.235*Math.sqrt(a.random()), angle=j*2.39;
      const h=(1.4-r*2.9)*(.31+a.random()*.63);
      a.at(Math.sin(angle)*r,1.403,Math.cos(angle)*r,rot(.22*j%1-.5,angle,.21),()=>{
        a.lathe(j%3 ? embers : light,0,0,0,[[.058,0],[.108,h*.23],[.07,h*.59],[0,h]],7);
      });
    }
    a.halo(0,1.74,0,1.971);
    a.halo(0,1.654,.15,1.349);
  });
}
function amphora(a,x,y,z) {
  a.at(x,y,z,0,()=>{
    a.shadow(0,.008,0,1.245,1.25);
    a.lathe(ink,0,0,0,[[.161,0],[.188,.044],[.102,.112],[.124,.213],[.294,.576],[.314,.788],
      [.28,.935],[.137,1.047],[.106,1.261],[.192,1.32],[.192,1.381],[.139,1.393],[.106,1.341]]);
    for(const [v,r] of [[.074,.162],[.508,.267],[.549,.284],[.914,.298],[.945,.286],[1.273,.139],[1.351,.196]])
      a.hoop(brass,0,v,0,r,.014,true,28);
    for(const side of [-1,1]) a.at(side*.217,1.089,0,rot(0,0,-side*.14),()=>{
      a.piece(new T.TorusGeometry(.172,.024,6,18),bronze,0,0,0,.88,1.35,1);
    });
    for(let j=0;j<10;j++) a.at(0,.719,0,j*TAU/10,()=>{
      a.panel(brass,0,0,.315,[[0,-.129],[-.073,0],[0,.138],[.073,0]],.014);
    });
  });
}
function windRose(a,x,y,z,r) {
  a.at(x,y,z,0,()=>{
    a.cyl(jade,0,0,0,r,.013,r,64);
    a.cyl(ivory,0,.007,0,.814*r,.013,.814*r,64);
    for(const s of [.8,.975,1.045]) a.hoop(brass,0,.011,0,r*s,.012,true,64);
    for(let j=0;j<16;j++) {
      a.at(0,.012,0,j*TAU/16,()=>{
        const point=r*(j%2 ? .473 : .756);
        a.at(0,.002,0,XZ,()=>{
          a.panel(j%2 ? shell : jade,0,0,0,[[0,.132*r],[-.064*r,.203*r],[0,point]],.007);
          a.panel(j%2 ? brass : bronze,0,0,0,[[0,.132*r],[.064*r,.203*r],[0,point]],.007);
        });
        for(let k=0;k<2;k++) a.at(0,0,0,k*PI/16,()=>{
          a.at(0,0,.893*r,PI/4,()=>a.box(k ? brass : cream,0,0,0,.078*r,.014,.078*r));
        });
      });
    }
    a.cyl(brass,0,.023,0,r*.18,.011,r*.18);
    a.cyl(jade,0,.029,0,r*.113,.01,r*.113);
  });
}
function banner(a,x,y,z) {
  a.at(x,y,z,0,()=>{
    a.box(brass,0,4.09,0,1.632,.104,.11);
    for(const sign of [-1,1]) a.ball(bronze,sign*.861,4.09,0,.084);
    for(let j=-7;j<=7;j++) {
      const b=j*.085, h=3.62-Math.abs(b)*.82, fold=Math.sin(j*1.136)*.057;
      a.box(Math.abs(j)===6 ? brass : velvet,b,4.134-h*.5,fold,.088,h,.116);
    }
    a.box(brass,0,3.868,.119,1.13,.042,.027);
    a.box(brass,0,3.789,.119,1.13,.027,.027);
    a.hoop(brass,0,2.627,.164,.366,.036);
    for(let i=0;i<8;i++) a.at(0,2.627,.15,rot(0,0,i*TAU/8),()=>{
      a.panel(gold,0,0,0,[[0,.077],[-.059,.14],[0,.31],[.059,.139]],.019);
    });
    a.disk(gold,0,2.627,.153,.084,.023);
  });
}
/* Open-sided peristyle on a three-step crepidoma. The cut through the colonnade exposes
   the sun inlay, the side braziers and the larger gilded lyre in the cella. */
function temple() {
  const a=new Workshop(318), shaft=flutedShaft();
  base(a,11.926,9.522,jade);
  for(let j=0;j<3;j++) {
    const w=11.525-j*.566,d=9.126-j*.594;
    a.box(j===1 ? sand : ivory,0,.069+j*.184,0,w,.194,d,.036);
    a.box(j===2 ? jade : shell,0,.009+j*.184,0,w+.023,.067,d+.023);
  }
  pavement(a,10.287,7.83,12,9,[stone(0xf2e2ca),stone(0xcbba9e)],0,0,.552);
  border(a,jade,0,.559,0,9.732,7.322,.191);
  border(a,brass,0,.569,0,9.482,7.062,.04);
  windRose(a,0,.562,.705,2.238);
  for(let j=-2;j<=2;j++) column(a,shaft,j*2.169,-3.192,4.51);
  for(let j=-1;j<=1;j++) column(a,shaft,-4.338,1.064+j*2.128,4.51);
  for(let j=-1;j<=1;j++) column(a,shaft,4.338,1.064+j*2.128,j===-1?1.315:.83,false);
  for(const side of [-1,1]) {
    banner(a,side*3.246,.552,-3.313);
    amphora(a,side*3.315,.552,-2.401);
    brazier(a,side*2.908,.552,2.418);
  }
  a.cyl(umber,0,.631,-1.846,1.126,.151,1.117,40);
  a.cyl(ivory,0,.756,-1.846,.906,.152,.906,40);
  a.cyl(jade,0,.892,-1.846,.673,.163,.673,40);
  a.cyl(brass,0,.991,-1.846,.697,.053,.697,40);
  lyre(a,0,.969,-1.847,1.796);
  cornice(a,0,5.681,-3.203,10.436,1.476);
  a.at(-4.346,0,.593,PI/2,()=>{
    cornice(a,0,5.681,0,6.373,1.361);
    a.box(jade,0,6.836,0,6.381,.144,1.497);
    for(let j=-10;j<=10;j++) a.box(jade,j*.295,6.927,0,.042,.058,1.442);
  });
  pediment(a);
  return a.finish();
}

/* Gothic tracery and roof ribs. The arc profile is reused at several spans so the
   cut surfaces line up with the clustered shafts beneath the springing. */
const pearl = stone(0xd7cebd), ash = stone(0xb4aa98), basalt = stone(0x626265), steel = metal(0x9ea9ad);
function pinnacle(a,x,y,z,r,h) {
  a.at(x,y,z,0,()=>{
    a.box(ash,0,.083,0,r*1.79,.165,r*1.79,.025);
    a.box(pearl,0,.171,0,r*2.19,.096,r*2.19);
    a.cyl(sand,0,.215+h*.116,0,r*.756,h*.231,r*.73,8);
    for(let i=0;i<4;i++) a.at(0,.27,0,i*PI/2,()=>{
      a.box(ivory,0,h*.11,r*.713,r*1.28,h*.265,r*.166);
      a.panel(blue,0,h*.17,r*.726,[[-r*.62,0],[0,h*.151],[r*.62,0]],.11);
      a.box(brass,0,h*.109,r*.818,.022,h*.173,.021);
    });
    a.cyl(blue,0,.186+h*.619,0,r*.923,h*.829,.021,8);
    for(let j=0;j<4;j++) {
      const width=r*.87*(1-.238*j);
      a.cyl(j===0 ? brass : slate,0,.197+h*(.3+j*.189),0,width,.029,width,8);
    }
    a.ball(gold,0,h+.237,0,.067,.106,.067);
    a.cyl(brass,0,h+.335,0,.022,.19);
  });
}
function navePier(a,x,z,h,r) {
  a.at(x,0,z,0,()=>{
    a.shadow(0,.017,0,r*5.68,r*5.53);
    a.box(ash,0,.143,0,r*2.46,.242,r*2.46,.027);
    a.cyl(pearl,0,.292,0,r*1.264,.138,r*1.156,8);
    a.cyl(sand,0,.411,0,r*1.11,.127,r*1.07,8);
    a.cyl(ash,0,h*.5,0,r*.789,h,r*.789,12);
    for(let j=0;j<8;j++) a.at(0,0,0,j*TAU/8,()=>{
      a.cyl(j%2 ? pearl : ivory,0,h*.5,r*.714,r*.239,h-.548,r*.237,10);
    });
    a.cyl(sand,0,h-.305,0,r*.996,.091,r*1.026,16);
    a.cyl(pearl,0,h-.173,0,r, .224,r*1.42,8);
    a.box(ivory,0,h-.012,0,r*2.471,.154,r*2.471,.028);
    a.box(brass,0,h+.067,0,r*2.381,.039,r*2.381);
  });
}
function organ(a,x,y,z) {
  a.at(x,y,z,0,()=>{
    a.shadow(0,.008,0,2.18,1.54);
    a.box(darkwood,0,.771,0,1.338,1.543,.771);
    a.box(walnut,0,.12,0,1.464,.239,.854,.034);
    a.box(brass,0,1.372,0,1.396,.088,.888);
    a.box(honey,0,1.459,0,1.497,.12,.898,.025);
    for(let j=-1;j<=1;j++) {
      a.box(honey,j*.415,.784,.391,.377,.929,.032);
      a.box(walnut,j*.415,.784,.416,.327,.875,.031);
      a.box(brass,j*.415,.781,.442,.026,.689,.032);
      a.at(j*.415,.818,.459,rot(0,0,PI/4),()=>a.box(gold,0,0,0,.129,.129,.033));
    }
    a.box(darkwood,0,2.553,-.326,1.357,2.219,.104);
    a.panel(walnut,0,3.656,-.329,[[-.677,0],[0,.739],[.677,0]],.135);
    for(let j=-5;j<=5;j++) {
      const u=j*.109, h=2.294-Math.abs(j)*.177+(j%2===0 ? .1 : 0);
      const depth=.131+.226*Math.cos(j*.311);
      a.cyl(bronze,u,1.698,depth,.021,.402,.051,10);
      a.cyl(j%3 ? steel : brass,u,1.84+h*.5,depth,.051,h,.051,12);
      a.cyl(ink,u,1.841+h,depth,.045,.021,.045,12);
      a.box(ink,u,1.946,depth+.051,.067,.076,.022);
      a.box(gold,u,2.012,depth+.061,.081,.034,.024);
    }
    for(const side of [-1,1]) {
      a.box(walnut,side*.627,2.461,.009,.122,2.06,.725);
      a.box(brass,side*.627,2.492,.385,.048,1.967,.029);
      a.beam(honey,[side*.694,3.458,.397],[0,4.396,.397],.125,.13);
      a.beam(gold,[side*.667,3.392,.464],[0,4.278,.464],.036,.044);
      a.cyl(brass,side*.627,3.635,.396,.088,.352,.018,8);
    }
    a.ball(gold,0,4.441,.399,.085,.143,.085);
  });
}
function sideVault(a,x,z,h) {
  a.at(x,0,z,0,()=>{
    a.box(ash,0,h*.5,.012,.516,h,.692);
    for(const side of [-1,1]) a.cyl(pearl,.18*side,h*.5,.398,.093,h,.093,10);
    a.box(ivory,0,h-.683,.125,.631,.193,.946);
    a.box(sand,0,h-.559,.174,.671,.094,.838);
    a.box(pearl,0,h-.087,.161,.659,.184,.938);
    // The first section of the cut diagonal ribs springs inward, over the aisle.
    for(const side of [-1,1]) a.at(0,h-.56,.407,side*.745,()=>{
      a.panel(pearl,0,0,0,[[-.061,0],[.114,.318],[.324,.625],[.568,.839],[.693,.741],[.399,.477],[.207,.19],[.1,-.046]],.136);
    });
  });
}
function cathedral() {
  const a=new Workshop(554), colors=[pearl,ash,stone(0xbfb4a3),stone(0xccc2ac)];
  base(a,10.236,12.616,blue);
  pavement(a,10.106,12.543,16,20,[ivory,slate]);
  border(a,basalt,0,.007,0,9.836,12.231,.158);
  border(a,gold,0,.013,0,9.592,11.988,.042);
  masonry(a,0,-5.956,9.867,10.296,24,11,colors);
  a.panel(ash,0,10.278,-5.993,[[-4.943,0],[0,1.936],[4.943,0]],.347);
  gable(a,0,10.297,-5.765,1.926,5.244,1.421,blue,umber);
  cross(a,brass,0,12.271,-5.728,1.067);
  // A scalloped sanctuary arch against an inset stone reredos.
  inset(a,basalt,0,.232,-5.856,3.346,5.772,4.97,.111);
  arch(a,ash,0,6.003,-5.349,3.293,4.931,.428,.914);
  arch(a,ivory,0,6.003,-4.865,3.327,4.966,.153,.116);
  arch(a,brass,0,6.003,-4.877,3.534,5.171,.047,.086);
  arch(a,pearl,0,6.003,-5.413,3.193,4.831,.114,.421);
  rose(a,0,7.241,-5.402,1.926,16,[azure,amethyst,ruby,opal]);
  for(let j=-1;j<=1;j++) lancet(a,j*.969,1.21,-5.517,.387,2.167,.842,j ? evening : autumn,.073);
  for(const side of [-1,1]) {
    navePier(a,side*3.524,-5.342,6.019,.379);
    organ(a,side*2.379,.529,-4.346);
    candelabra(a,side*1.993,.532,-3.149);
    a.box(ash,side*4.404,5.025,-5.563,.861,10.022,.892);
    a.box(pearl,side*4.404,5.312,-5.073,.668,10.256,.174);
    for(let j=1;j<=3;j++) {
      a.box(sand,side*4.404,j*2.881,-5.539,1.059,.145,1.203);
      a.box(ivory,side*4.404,j*2.881+.124,-5.539,1.093,.11,1.246);
      lancet(a,side*4.404,.738+(j-1)*2.884,-4.962,.227,1.146,.544,evening,.046);
    }
    pinnacle(a,side*4.404,10.434,-5.328,.574,1.988);
    a.box(ash,side*4.277,.224,5.866,1.143,.437,.622,.039);
    a.box(pearl,side*4.277,.481,5.866,1.176,.119,.702,.037);
  }
  for(let i=0;i<3;i++) {
    a.box(i%2 ? sand : pearl,0,.087+i*.177,-4.114,6.83-i*.35,.18,4.111-i*.435,.04);
    a.box(brass,0,.147+i*.177,-2.055-i*.217,6.75-i*.35,.024,.025);
  }
  altar(a,0,.531,-4.184,oxblood);
  a.at(-4.625,0,-.001,PI/2,()=>{
    masonry(a,0,0,11.854,9.156,21,13,colors);
    a.box(pearl,0,.191,.042,11.907,.379,.314);
    for(let i=-1;i<=1;i++) {
      const x=i*3.781;
      arch(a,pearl,x,3.689,.991,1.566,2.292,.29,.641);
      arch(a,sand,x,3.689,1.351,1.584,2.305,.124,.098);
      arch(a,brass,x,3.689,1.406,1.615,2.334,.032,.032);
      lancet(a,x,1.166,.051,.662,2.527,1.316,i ? autumn : evening);
      for(const j of [-1,1]) lancet(a,x+j*.548,6.279,.084,.384,1.319,.763,i ? evening : autumn,.083);
      for(let j=-4;j<=4;j++) {
        const u=x+j*.356;
        inset(a,basalt,u,5.549,.353,.126,.294,.172,.045);
        arch(a,pearl,u,5.843,.421,.129,.178,.038,.088);
        a.box(sand,u-.155,5.699,.443,.063,.339,.128);
      }
    }
    for(let j=-1.5;j<2;j++) {
      const x=j*3.781;
      navePier(a,x,.991,3.692,.364);
      sideVault(a,x,.153,9.071);
      a.box(ash,x,6.568,.818,.453,5.845,.319);
      a.box(ivory,x,6.099,.812,.617,.118,.525);
      a.box(pearl,x,9.459,.814,.627,.115,.527);
      pinnacle(a,x,9.493,.827,.304,.976);
      a.box(bronze,x,2.565,1.496,.035,.485,.276);
      candle(a,x,2.81,1.594,.24);
    }
    a.box(sand,0,5.431,.241,11.943,.181,.537);
    a.box(ash,0,5.797,.191,11.943,.639,.292);
    a.box(ivory,0,6.081,.252,11.943,.131,.547);
    a.box(ash,0,9.06,.09,12.046,.141,.611);
    a.box(blue,0,9.226,.098,12.143,.225,.896);
    a.at(0,9.39,.134,rot(-.329),()=>{
      a.box(blue,0,0,0,12.124,.122,1.27);
      for(let j=-20;j<=20;j++) a.box(slate,j*.297,.082,0,.03,.052,1.268);
    });
  });
  rug(a,0,1.977,1.738,7.987,velvet);
  for(let j=0;j<5;j++) for(const side of [-1,1]) pew(a,side*2.041,-.541+j*1.359,1.957);
  for(let j=0;j<6;j++) a.at(0,.044,-1.273+j*1.285,PI/4,()=>{
    a.box(brass,0,0,0,.398,.009,.398);
    a.box(velvet,0,.013,0,.337,.009,.337);
    a.box(gold,0,.021,0,.109,.009,.109);
  });
  // Short courses of the sectioned arcade keep an uninterrupted view down the aisle.
  for(let i=-1;i<=1;i++) {
    const z=i*3.781+1.747;
    a.cyl(ash,3.862,.173,z,.498,.331,.43,8);
    a.cyl(pearl,3.862,.419,z,.369,.207,.376,12);
    a.cyl(sand,3.862,.541,z,.377,.094,.379,12);
  }
  return a.finish();
}

/* The wave overlay depicts the direct wavefront and two mirror sources, clipped at the floor.
   It is a visual aid, independent of the sound processing and the player. */
const waveVert = `
varying vec2 uvFloor;
void main() {
  uvFloor = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
}`;
const waveFrag = `
varying vec2 uvFloor;
uniform vec2 floorSize;
uniform vec2 source;
uniform float phase, bounce, energy;
float ring(vec2 p, float delay) {
  float dist = length(p);
  float x = fract((dist * .32 - phase + delay) + .5)-.5;
  float feather = max(.004, fwidth(dist)*.24);
  float line = 1.-smoothstep(.001, .007+feather,abs(x));
  float halo = exp(-28.*abs(x))*.19;
  return (line+halo) * smoothstep(.07, .65, dist) * (1.-smoothstep(3.8, 11., dist));
}
void main() {
  vec2 p = (uvFloor-.5)*floorSize;
  vec2 edge = min(uvFloor,1.-uvFloor);
  float fade = smoothstep(0.,.055,min(edge.x,edge.y));
  float direct = ring(p-source,0.);
  float reflection = ring(p-vec2(-floorSize.x-source.x,source.y),.1)
                   + ring(p-vec2(source.x,floorSize.y-source.y),.12);
  vec3 gold = vec3(1.,.72,.29) * direct;
  vec3 teal = vec3(.33,.76,.98) * reflection * bounce;
  gl_FragColor = vec4(gold+teal,fade*energy);
}`;
const rooms = {
  none: {make:studio, yaw:32, tilt:27, w:10.8, d:7.8, y:.055, source:[.44,1.1], lamp:[-3.93,2.35,3.15], duration:1.7},
  chapel: {make:()=>chapel(), yaw:36, tilt:25, w:7.8, d:9.82, y:.066, source:[0,2.3], lamp:[0,2.55,-2.7], duration:1.5},
  temple: {make:()=>temple(), yaw:31, tilt:22, w:9.5, d:7.4, y:.58, source:[0,1.55], lamp:[.6,2.25,-.5], duration:2.9},
  cathedral: {make:()=>cathedral(), yaw:37, tilt:21, w:9.15, d:11.9, y:.075, source:[0,2.9], lamp:[0,3.2,-3.6], duration:5.4},
};
const profiles = {
  high: {min:2, max:2.5, pixels:3500000, shadow:3072, fps:45},
  auto: {min:1.6, max:2, pixels:1900000, shadow:2048, fps:30},
  balanced: {min:1.25, max:1.75, pixels:1200000, shadow:1536, fps:24},
  low: {min:1, max:1, pixels:560000, shadow:768, fps:15},
};
function qualityProfile(name) {
  if (name === "auto" && (matchMedia("(pointer: coarse)").matches || navigator.hardwareConcurrency <= 4)) name = "balanced";
  return profiles[name] || profiles.auto;
}
function fallback(host) {
  delete host.dataset.ready;
  const orbit=host.querySelector("#venue-orbit");
  orbit.setAttribute("role","img"); orbit.removeAttribute("tabindex");
  orbit.removeAttribute("aria-describedby");
  host.querySelector(".venue-tools").hidden = true;
}
class Viewer {
  constructor() {
    const canvas=this.canvas=document.createElement("canvas");
    canvas.setAttribute("aria-hidden","true");
    const context=canvas.getContext("webgl2",{antialias:true,alpha:true,powerPreference:"low-power"});
    if(!context) throw new Error("WebGL 2 unavailable");
    const gl=this.gl=new T.WebGLRenderer({canvas,context,alpha:true});
    gl.toneMapping=T.ACESFilmicToneMapping;
    gl.toneMappingExposure=1.15;
    gl.shadowMap.enabled=true; gl.shadowMap.autoUpdate=false; gl.shadowMap.type=T.PCFShadowMap;
    const scene=this.scene=new T.Scene();
    this.camera=new T.OrthographicCamera(-8,8,8,-8,.1,90);
    const sun=this.sun=new T.DirectionalLight(0xffe0ae,3.35);
    sun.position.set(7,14,8); sun.target.position.set(0,2.4,0);
    sun.castShadow=true;
    Object.assign(sun.shadow.camera,{left:-11,right:11,bottom:-11,top:11,near:.3,far:40});
    sun.shadow.camera.updateProjectionMatrix();
    Object.assign(sun.shadow,{normalBias:.017,bias:-.00016,radius:2.8});
    const rim=new T.DirectionalLight(0xb0d6ff,2.12);
    rim.position.set(-4,8,-8);
    const lamp=this.lamp=new T.PointLight(0xffb360,10,7.5,1.72);
    scene.add(sun,sun.target,rim,new T.HemisphereLight(0xddeaff,0xc09874,1.48),lamp);
    const floor=new T.Mesh(new T.PlaneGeometry(45,45),new T.ShadowMaterial({opacity:.12,depthWrite:false}));
    floor.position.y=-.624; floor.rotation.x=-PI/2; floor.receiveShadow=true; scene.add(floor);
    this.uniforms={floorSize:{value:new T.Vector2()},source:{value:new T.Vector2()},phase:{value:0},bounce:{value:0},energy:{value:.45}};
    const waves=this.waves=new T.Mesh(plane,new T.ShaderMaterial({vertexShader:waveVert,fragmentShader:waveFrag,
      transparent:true, blending:T.AdditiveBlending, depthWrite:false, uniforms:this.uniforms}));
    waves.rotation.x=-PI/2; waves.renderOrder=3; scene.add(waves);
    this.clock=0; this.phase=0; this.last=0; this.frame=0; this.dirty=true;
    this.models=new Map(); this.mix=0; this.level=0; this.beatAt=-1000; this.pulse=0;
    this.sizes=new ResizeObserver(()=>this.resize());
    this.sight=new IntersectionObserver(entries=>{
      if(!this.orbit?.isConnected) return this.detach();
      const last=entries.at(-1);
      if (last.target !== this.orbit) return;
      this.visible=last.isIntersecting;
      this.wake();
    });
    canvas.addEventListener("webglcontextlost",e=>{
      e.preventDefault(); this.lost=true; this.pause();
      if(this.host) fallback(this.host);
    });
    canvas.addEventListener("webglcontextrestored",()=>{
      this.lost=false; this.gl.shadowMap.needsUpdate=true; this.wake();
    });
  }
  get active() {
    return this.visible && this.width && this.height && !this.lost && appVisible && stageExposed &&
      !document.hidden && this.canvas.isConnected && this.orbit?.isConnected;
  }
  get moving() { return this.scenery==="moving" && !motion.matches; }
  setQuality(quality) {
    const profile=qualityProfile(quality);
    if(profile===this.profile) return;
    this.profile=profile;
    const shadow=this.sun.shadow;
    const size=Math.min(profile.shadow,this.gl.capabilities.maxTextureSize);
    shadow.map?.dispose(); shadow.map=null;
    shadow.mapSize.set(size,size); this.gl.shadowMap.needsUpdate=true;
    if(this.orbit) this.resize();
  }
  mount(host,config) {
    const changed = this.host !== host;
    if(changed) {
      this.detach(); this.host=host;
      const orbit=this.orbit=host.querySelector("#venue-orbit");
      orbit.append(this.canvas); this.visible=true;
      this.sizes.observe(orbit); this.sight.observe(orbit);
      this.listen();
    }
    this.setQuality(config.quality);
    this.scenery=config.scenery;
    if(this.selected!==config.venue) {
      this.selected=config.venue; this.room=rooms[config.venue];
      this.reset(); this.phase=.27; this.pulse=0; this.clock=0;
      if(this.moving) { this.yaw-=9; this.tilt+=2; this.zoom=.945; }
      this.gl.shadowMap.needsUpdate=true;
    }
    if(!changed && this.mix !== config.mix) this.pulse=1;
    this.mix=config.mix;
    this.resize(); this.wake();
    if(config.native && !this.channel && "BroadcastChannel" in window) {
      // The desktop's existing eight level readings only. Never open an audio source.
      this.channel=new BroadcastChannel("moresic-light");
      this.channel.onmessage=e=>{
        if (!this.active || !this.moving || !Array.isArray(e.data)) return;
        this.level=clamp(Math.max(...e.data.slice(0,8)),0,1); this.beatAt=performance.now();
      };
    }
  }
  pause() { cancelAnimationFrame(this.frame); this.frame=this.last=0; }
  wake() {
    this.pause(); this.dirty=true;
    if(this.active) this.request();
  }
  detach() {
    this.pause(); this.sizes.disconnect(); this.sight.disconnect();
    this.abort?.abort(); this.channel?.close(); this.channel=null;
    this.canvas.remove(); this.host=this.orbit=this.grab=null; this.visible=false;
  }
  resize() {
    const orbit=this.orbit;
    if(!orbit?.isConnected) return this.detach();
    const w=this.width=orbit.clientWidth, h=this.height=orbit.clientHeight;
    if(!w || !h || this.lost) return;
    const p=this.profile, ratio=Math.min(Math.max(p.min,devicePixelRatio || 1),p.max,Math.sqrt(p.pixels/(w*h)));
    if(this.canvas.width!==Math.floor(w*ratio) || this.canvas.height!==Math.floor(h*ratio)) {
      this.gl.setDrawingBufferSize(w,h,ratio);
    }
    this.invalidate();
  }
  reset() {
    this.yaw=this.targetYaw=this.room.yaw; this.tilt=this.targetTilt=this.room.tilt; this.zoom=this.targetZoom=1;
    this.manual=false;
  }
  change(action) {
    this.manual=true;
    switch(action) {
      case "left": this.targetYaw-=18; break;
      case "right": this.targetYaw+=18; break;
      case "up": this.targetTilt+=6; break;
      case "down": this.targetTilt-=6; break;
      case "in": this.targetZoom*=1.2; break;
      case "out": this.targetZoom/=1.2; break;
      case "reset": this.reset(); break;
      case "toggle": this.waves.visible=!this.waves.visible; this.showWaveState(); break;
      case "pulse": this.waves.visible=true; this.showWaveState(); this.phase=.05; this.pulse=1; break;
    }
    this.limit(); this.describe(); this.invalidate();
  }
  limit() {
    this.targetTilt=clamp(this.targetTilt,9,71);
    this.targetZoom=clamp(this.targetZoom,.64,2.45);
  }
  showWaveState() {
    this.host.querySelector("#venue-waves").setAttribute("aria-pressed",String(this.waves.visible));
  }
  describe() {
    const angle=((Math.round(this.targetYaw)%360)+360)%360;
    this.host.querySelector("#venue-readout").textContent=angle+"° rotation, "+Math.round(this.targetTilt)+"° elevation, "+ Math.round(this.targetZoom*100)+"% zoom.";
  }
  listen() {
    const orbit=this.orbit;
    this.abort=new AbortController();
    const options={signal:this.abort.signal};
    orbit.addEventListener("pointerdown",e=>{
      if(!e.isPrimary || e.button!==0) return;
      orbit.setPointerCapture(e.pointerId);
      this.grab={id:e.pointerId,x:e.clientX,y:e.clientY,yaw:this.yaw,tilt:this.tilt,moved:false};
    },options);
    orbit.addEventListener("pointermove",e=>{
      const g=this.grab;
      if(!g || g.id!==e.pointerId) return;
      const dx=e.clientX-g.x, dy=e.clientY-g.y;
      if(!g.moved && Math.hypot(dx,dy)<4) return;
      g.moved=true; this.manual=true;
      this.targetYaw=g.yaw-dx*230/this.width;
      this.targetTilt=g.tilt+dy*100/this.height;
      this.limit(); this.invalidate();
    },options);
    orbit.addEventListener("pointerup",e=>{
      if(this.grab?.id!==e.pointerId) return;
      if(!this.grab.moved) this.change("pulse");
      this.grab=null; this.describe();
    },options);
    orbit.addEventListener("lostpointercapture",()=>{ this.grab=null; },options);
    orbit.addEventListener("dblclick",()=>this.change("reset"),options);
    orbit.addEventListener("keydown",e=>{
      const action={ArrowLeft:"left",ArrowRight:"right",ArrowUp:"up",ArrowDown:"down",
        "+":"in","=":"in","-":"out",Home:"reset",Enter:"pulse"," ":"toggle"}[e.key];
      if(!action) return;
      e.preventDefault(); e.stopPropagation(); this.change(action);
    },options);
    orbit.addEventListener("wheel",e=>{
      if(!orbit.closest("dialog[open]")) return;
      e.preventDefault();
      this.manual=true; this.targetZoom*=Math.exp(clamp(-e.deltaY*.0016,-.19,.19));
      this.limit(); this.invalidate();
    },{...options,passive:false});
    this.host.querySelectorAll("[data-viewpoint]").forEach(button=>{
      button.addEventListener("click",()=>this.change(button.dataset.viewpoint),options);
    });
    this.host.querySelector("#venue-waves").addEventListener("click",()=>this.change("toggle"),options);
    this.showWaveState();
  }
  swap() {
    let model=this.models.get(this.selected);
    if(!model) {
      model=this.room.make();
      this.models.set(this.selected,model);
    }
    if(this.model===model) return;
    if(this.model) this.scene.remove(this.model);
    this.model=model; this.scene.add(model);
    this.lamp.position.set(...this.room.lamp);
    this.waves.position.y=this.room.y;
    this.waves.scale.set(this.room.w,this.room.d,1);
    this.uniforms.floorSize.value.set(this.room.w,this.room.d);
    this.uniforms.source.value.set(...this.room.source);
    this.gl.shadowMap.needsUpdate=true;
  }
  aim(yaw, tilt) {
    const y=yaw*PI/180, t=tilt*PI/180;
    const cy=Math.cos(y), sy=Math.sin(y), ct=Math.cos(t), st=Math.sin(t);
    const points=this.model.userData.points;
    let l=Infinity,b=Infinity,r=-Infinity,u=-Infinity;
    for(let i=0;i<points.length;i+=3) {
      const x=points[i]*cy-points[i+2]*sy, z=points[i]*sy+points[i+2]*cy;
      const height=points[i+1]*ct-z*st;
      l=Math.min(l,x); r=Math.max(r,x); u=Math.max(u,height); b=Math.min(b,height);
    }
    const camera=this.camera;
    const fit=Math.min(this.width/(r-l),this.height/(u-b))*.91*this.zoom;
    const w=this.width/fit/2,h=this.height/fit/2, cx=(r+l)/2, cy2=(u+b)/2;
    camera.position.set(sy*ct*38,st*38,cy*ct*38); camera.lookAt(0,0,0);
    Object.assign(camera,{left:cx-w,right:cx+w,top:cy2+h,bottom:cy2-h});
    camera.updateProjectionMatrix();
  }
  paint(ms) {
    this.swap();
    const dt=this.last ? Math.min(.08,(ms-this.last)/1000) : 1/30;
    this.last=ms;
    const moving=this.moving;
    if(moving) {
      this.clock+=dt; this.phase=(this.phase+dt*(.28+this.pulse*.54+.11/this.room.duration))%1;
      this.pulse*=Math.exp(-dt*1.6);
    } else this.pulse=0;
    const shift=moving && !this.manual ? Math.sin(this.clock*.32)*2.4 : 0;
    const ease=!moving || this.grab ? 1 : 1-Math.exp(-dt*14);
    this.yaw=lerp(this.yaw,this.targetYaw,ease);
    this.tilt=lerp(this.tilt,this.targetTilt,ease);
    this.zoom=lerp(this.zoom,this.targetZoom,ease);
    this.aim(this.yaw+shift,this.tilt);
    const level=moving && ms-this.beatAt<220 ? this.level : 0;
    this.uniforms.phase.value=this.phase;
    this.uniforms.energy.value=.34+this.pulse*.5+level*.34;
    this.uniforms.bounce.value=this.selected==="none" ? 0 : this.mix*.011;
    this.lamp.intensity=10+level*2+this.pulse*4;
    this.gl.render(this.scene,this.camera); this.dirty=false;
    if(!this.host.dataset.ready) {
      this.host.dataset.ready="true";
      this.orbit.setAttribute("role","group"); this.orbit.tabIndex=0;
      this.orbit.setAttribute("aria-describedby","venue-help");
      this.host.querySelector(".venue-tools").hidden=false;
    }
  }
  invalidate() { this.dirty=true; this.request(); }
  request() {
    if(!this.frame && this.active) this.frame=requestAnimationFrame(ms=>this.tick(ms));
  }
  tick(ms) {
    this.frame=0;
    if(!this.active) return;
    try {
      if(this.dirty || ms-this.last>=1000/this.profile.fps-.75) this.paint(ms);
      if(this.moving && (!this.manual || this.waves.visible || this.pulse>.002 ||
          Math.abs(this.yaw-this.targetYaw)>.015 || Math.abs(this.tilt-this.targetTilt)>.015 ||
          Math.abs(this.zoom-this.targetZoom)>.001)) this.request();
    } catch(e) {
      console.warn("The sound model could not render. Showing its still view.",e);
      fallback(this.host); this.pause();
    }
  }
}

let view=null, appVisible=true, supported=true;
window.acoustics={
  mount(host,config) {
    if(config.scenery==="off" || !supported) {
      view?.detach(); fallback(host); return;
    }
    try { view ||= new Viewer(); view.mount(host,config); }
    catch(e) { supported=false; view?.detach(); fallback(host); }
  },
  set({quality}) { if(quality && view?.orbit) view.setQuality(quality); },
  seen(on) { appVisible=!!on; view?.wake(); }
};
const stageRoot=document.getElementById("stage");
new MutationObserver(()=>{ if(view?.host && !view.host.isConnected) view.detach(); }).observe(stageRoot,{childList:true});
document.addEventListener("visibilitychange",()=>view?.wake());
window.addEventListener("stagevisibility",()=>view?.wake());
motion.addEventListener("change",()=>view?.wake());
window.dispatchEvent(new Event("acoustics-ready"));
