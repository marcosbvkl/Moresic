/* Marble and metalwork shared by the two temples and the portrait. All sizes
   are in model space. Repeated carvings, including the flutes, are instanced. */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { seed } from "./aegean.js";

const TAU = Math.PI * 2;
const point = (x,y,z) => new THREE.Vector3(x,y,z);
const turned = (points, seg = 28) => new THREE.LatheGeometry(points.map(p => new THREE.Vector2(...p)), seg);
const curve = (points, r, seg = 24) => new THREE.TubeGeometry(
  new THREE.CatmullRomCurve3(points.map(p => point(...p))), seg, r, 6, false);
const box = new THREE.BoxGeometry();
const pearl = new THREE.SphereGeometry(1,8,5);
const disk = new THREE.CylinderGeometry(1,1,1,28);
const hoop = new THREE.TorusGeometry(1,.035,6,36);
const stamp = new THREE.Object3D();

class Carver {
  constructor(host) { this.host = host; this.parts = new Map(); }
  add(geo, mat, x,y,z, w=1,h=w,d=w, rx=0,ry=0,rz=0) {
    let batch = this.parts.get(mat);
    if (!batch) this.parts.set(mat, batch = new Map());
    let places = batch.get(geo);
    if (!places) batch.set(geo, places = []);
    stamp.position.set(x,y,z);
    stamp.scale.set(w,h,d);
    stamp.rotation.set(rx,ry,rz);
    stamp.updateMatrix();
    places.push(stamp.matrix.clone());
  }
  finish() {
    for (const [mat,batch] of this.parts) for (const [geo,places] of batch) {
      const surface=geo===box && mat.userData.masonry ? ashlar(mat) : mat;
      const mesh = new THREE.InstancedMesh(geo,surface,places.length);
      places.forEach((m,i) => mesh.setMatrixAt(i,m));
      mesh.receiveShadow = mesh.castShadow = true;
      this.host.add(mesh);
    }
    this.parts.clear();
  }
}

function painted(width,height,draw) {
  const c = document.createElement("canvas");
  c.width = width; c.height = height;
  draw(c.getContext("2d"));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// Poly Haven marble_01 and sandstone_blocks_04. ARM stores occlusion and
// roughness in the red and green channels of a single linear texture.
const stones=new Map();
function quarry(name) {
  if(!stones.has(name)) {
    const loader=new THREE.TextureLoader(),loaded=[];
    function tile(suffix) {
      let t;
      loaded.push(new Promise((resolve,reject)=>{
        t=loader.load("/static/stone/"+name+"-"+suffix+".jpg",resolve,undefined,reject);
      }));
      if(suffix==="diff")t.colorSpace=THREE.SRGBColorSpace;
      t.wrapS=t.wrapT=THREE.RepeatWrapping;
      t.anisotropy=4;
      return t;
    }
    const map=tile("diff"),normalMap=tile("nor"),arm=tile("arm");
    stones.set(name,{maps:{map,normalMap,aoMap:arm,roughnessMap:arm},ready:Promise.all(loaded)});
  }
  return stones.get(name);
}
function stone(color,roughness=.76,kind="marble") {
  const mat=new THREE.MeshStandardMaterial({...quarry(kind).maps,color,roughness,aoMapIntensity:.77});
  const marble=kind==="marble";
  mat.color.multiply(marble ? new THREE.Color(1.88,2.19,2.94) : new THREE.Color(1.36,1.61,2.08));
  mat.normalScale.setScalar(marble?.6:.75);
  mat.userData.masonry=true;
  return mat;
}

// Derive the texture coordinates in metres from the instance transform so
// a long landing and the narrow ashlar below it have the same grain.
function ashlar(material) {
  const m=material.clone();
  m.onBeforeCompile=s=>{
    s.vertexShader=s.vertexShader.replace("#include <uv_vertex>",`
      #include <uv_vertex>
      vec3 stonePoint=(instanceMatrix*vec4(position,1.)).xyz;
      vec2 mapping=abs(normal.y)>.5?stonePoint.xz:
        abs(normal.x)>.5?stonePoint.zy:stonePoint.xy;
      vMapUv=vAoMapUv=vNormalMapUv=vRoughnessMapUv=mapping*.257;
    `);
  };
  return m;
}
export function gilding() {
  return new THREE.MeshStandardMaterial({ color:0xffca69, metalness:.54, roughness:.31,
    emissive:0xb57116,emissiveIntensity:.2 });
}

// Cleveland Museum of Art's Head of Apollo and Canova's Terpsichore Lyran,
// plus Poly Haven's marble_bust_01. Immutable scan data is shared by the
// gallery and the smaller portraits.
const scans = new Map();
const sources = {apollo:"apollo.glb",muse:"muse.glb",bust:"bust.gltf"};
export function sculpture(model="bust",compact=false) {
  if (!Object.hasOwn(sources,model)) model="bust";
  const file=compact && model!=="bust" ? model+"-lite.glb" : sources[model];
  if (!scans.has(file)) scans.set(file,new GLTFLoader().loadAsync("/static/models/"+file).then(({scene}) => {
    const bounds = new THREE.Box3().setFromObject(scene);
    const scale = 1/bounds.getSize(point()).y;
    scene.scale.setScalar(scale);
    scene.position.copy(bounds.getCenter(point())).multiplyScalar(-scale);
    scene.traverse(m => {
      if (!m.isMesh) return;
      m.castShadow = m.receiveShadow = true;
      const mat = m.material;
      mat.side = THREE.FrontSide;
      mat.roughness = .87;
      mat.normalScale?.setScalar(.86);
      mat.aoMapIntensity=.68;
      if(mat.map)mat.map.anisotropy=4;
      // Keep the texture, wear and dappled colour in the cuts. Softening
      // the old yellow cast lets reflected sky light reach the cool marble.
      mat.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", `
          #include <color_fragment>
          float lum = dot(diffuseColor.rgb, vec3(.3,.59,.11));
          vec3 stone = mix(vec3(.15,.14,.13),vec3(.98,.975,.96),pow(min(1.,lum*1.49),.6));
          diffuseColor.rgb = mix(diffuseColor.rgb,stone,.77);`)
          .replace("#include <roughnessmap_fragment>",
            "#include <roughnessmap_fragment>\nroughnessFactor=clamp(roughnessFactor,.48,.87);");
      };
    });
    return scene;
  }).catch(error=>{scans.delete(file);throw error;}));
  return scans.get(file).then(m=>m.clone());
}

// The shaft tapers and swells (entasis). Duplicate vertices at each arris so
// the normals break cleanly at the meeting of two hollow flutes.
function shaft() {
  const slices = 20, sides = 5, rows = 4;
  const pos = [], uv = [], index = [];
  for (let j=0;j<slices;j++) for (let y=0;y<=rows;y++) {
    const k = y/rows, r = 1 - .165*k + .035*Math.sin(Math.PI*k);
    for (let a=0;a<=sides;a++) {
      const f = a/sides, angle = (j+f)/slices * TAU;
      const cut = r * (1 - .066*Math.sin(Math.PI*f));
      const i = pos.length/3;
      pos.push(Math.cos(angle)*cut,k,Math.sin(angle)*cut);
      uv.push((j+f)/slices,k*1.5);
      if (a<sides && y<rows) {
        const t = i+sides+1;
        index.push(i,t,i+1, t,t+1,i+1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute("uv",new THREE.Float32BufferAttribute(uv,2));
  g.setIndex(index); g.computeVertexNormals();
  return g;
}
const flutes = shaft();
const base = turned([[1.27,0],[1.29,.07],[1.23,.16],[1.08,.2],[1.035,.31],[1.07,.42],[1.16,.46],[1.2,.55],[1.14,.64],[.98,.66],[0,.66]]);
const crown = turned([[.79,0],[.95,.09],[.92,.18],[.83,.19],[.89,.29],[1.01,.37],[1.21,.49],[1.31,.67],[1.3,.77],[0,.77]]);
const scroll = curve(Array.from({length:29},(_,i) => {
  const a = i*.34, r = .37-i*.011;
  return [Math.cos(a)*r,Math.sin(a)*r,0];
}),.059,25);

function columns(work, mats, places, bottom, top, r) {
  const {white, gold, trim} = mats;
  const eggs=new THREE.MeshStandardMaterial({color:0xf2e2c7,roughness:.64});
  for (const [x,z] of places) {
    work.add(box,white,x,bottom+.12*r,z,r*2.72,r*.24,r*2.72);
    work.add(base,white,x,bottom+.235*r,z,r);
    work.add(disk,gold,x,bottom+.56*r,z,1.082*r,.067*r,1.082*r);
    work.add(flutes,white,x,bottom+.88*r,z,r,top-bottom-r*2.06,r);
    work.add(disk,gold,x,top-1.145*r,z,.859*r,.1*r,.859*r);
    work.add(crown,white,x,top-1.1*r,z,r);
    work.add(box,trim,x,top-.35*r,z,2.72*r,.103*r,2.72*r);
    work.add(box,white,x,top-.17*r,z,2.85*r,.34*r,2.85*r);
    // The carved eggs run around the bell, below the paired volutes.
    for(let i=0;i<18;i++) {
      const a=TAU*i/18;
      work.add(pearl,eggs,x+Math.sin(a)*r*1.081,top-.717*r,z+Math.cos(a)*r*1.081,
        r*.157,r*.213,r*.119,.053,a);
    }
    for (const side of [-1,1]) {
      work.add(disk,white,x+side*.99*r,top-.6*r,z,.377*r,2.59*r,.377*r,Math.PI/2);
      work.add(scroll,trim,x+side*.99*r,top-.6*r,z+1.31*r,r,r,r,0,0,side===1?0:Math.PI);
    }
  }
}

function keyPattern(repeats) {
  const t = painted(128,128,g => {
    g.fillStyle = "#153245"; g.fillRect(0,0,128,128);
    g.strokeStyle = "#e1b965"; g.lineWidth=11;
    g.beginPath(); g.moveTo(-4,102); g.lineTo(16,102); g.lineTo(16,25);
    g.lineTo(85,25); g.lineTo(85,77); g.lineTo(59,77); g.lineTo(59,50);
    g.lineTo(42,50); g.lineTo(42,102); g.lineTo(132,102); g.stroke();
    g.fillStyle = "#e1b965"; g.fillRect(107,20,11,62);
  });
  t.wrapS = THREE.RepeatWrapping; t.repeat.x = repeats;
  return new THREE.MeshStandardMaterial({map:t,roughness:.63,emissiveMap:t,emissive:0xffffff,emissiveIntensity:.14});
}

function lyre(work, gold, y, z, s) {
  for (const side of [-1,1]) {
    const arm = curve([[0,-.47,0],[side*.32,-.33,0],[side*.38,.03,0],[side*.28,.38,0],[side*.38,.52,0]],.059);
    work.add(arm,gold,0,y,z,s);
    work.add(pearl,gold,side*.39*s,y+.53*s,z,.078*s);
  }
  work.add(box,gold,0,y+.29*s,z,s*.79,.075*s,s*.06);
  for (let i=-3;i<=3;i++) work.add(box,gold,i*.061*s,y-.052*s,z,.018*s,.67*s,.016*s);
}

function leafRelief() {
  const g=new THREE.PlaneGeometry(2,2,8,4);
  const v=g.attributes.position;
  for(let i=0;i<v.count;i++) {
    const x=v.getX(i), y=v.getY(i), t=(x+1)*.5;
    const breadth=(.038+Math.sin(Math.PI*t))*(1+.12*Math.sin(t*24));
    v.setXYZ(i,x,breadth*y*.34+x*x*.12,
      (.185-.128*Math.abs(y)+.057*Math.cos(5*y))*breadth+.092*x*x);
  }
  g.computeVertexNormals();
  return g;
}
const acanthus=leafRelief();

function pediment(group,work,mats,half,y,z,depth,high) {
  const {gold,white,trim,blue} = mats;
  const triangle = new THREE.Shape();
  triangle.moveTo(-half,0); triangle.lineTo(half,0); triangle.lineTo(0,high); triangle.closePath();
  const roof = new THREE.Mesh(new THREE.ExtrudeGeometry(triangle,{depth,bevelEnabled:false}),blue);
  roof.position.set(0,y,z-depth);
  roof.castShadow = roof.receiveShadow = true;
  group.add(roof);
  const dist = Math.hypot(half,high), angle = Math.atan2(high,half);
  const t = high*.103;
  work.add(box,white,0,y,z-depth*.5,half*2+.11,t,depth+.34);
  work.add(box,gold,0,y+t*.57,z+.10,half*2,t*.38,.084);
  for (const side of [-1,1]) {
    const x = side*half*.5, b = -side*angle;
    work.add(box,trim,x,y+high*.5,z-depth*.5,dist+.13,t*1.1,depth+.42,0,0,b);
    work.add(box,white,x,y+high*.5+t*.56,z-depth*.5,dist+.19,t*.94,depth+.44,0,0,b);
    work.add(box,gold,x,y+high*.5-t*.67,z+.132,dist,t*.41,.09,0,0,b);
    // Two curved olive sprays, with separate carved veins and stems.
    const stem=curve(Array.from({length:9},(_,i)=>{
      const q=i/8;
      return [side*half*(.103+.591*q),high*(.176+.31*(1-q)**2),0];
    }),high*.014,16);
    work.add(stem,gold,0,y,z+.049);
    for (let i=0;i<12;i++) {
      const q = i/12;
      for(const sign of [-1,1]) {
        const xx = side*half*(.135+.539*q);
        const yy=y+high*(.174+.297*(1-q)**2+.055*sign*(1-q*.48));
        const size=high*(.119-.049*q);
        work.add(acanthus,gold,xx,yy,z+.065,size,size,size,0,0,
          (side<0?Math.PI:0)+side*(-.21+sign*.59));
      }
    }
  }
  work.add(hoop,gold,0,y+high*.47,z+.034,high*.34);
  lyre(work,gold,y+high*.47,z+.082,high*.46);
  // Palmettes on the ridge and lower corners.
  for(const side of [-1,0,1]) {
    const x = side*half, bottom = y+(side===0?high:0)+t*.83, s = high*(side===0?.26:.18);
    work.add(box,white,x,bottom,z,.92*s,.26*s,.95*s);
    for(let i=-3;i<=3;i++) {
      const a = i*.34;
      work.add(pearl,gold,x+s*.54*Math.sin(a),bottom+s*.55*Math.cos(a),z,s*.12,s*.48,s*.11,0,0,-a);
    }
  }
}

function inscription(group,width,y,z,h) {
  const paper = painted(2480,128,()=>{});
  const material = new THREE.MeshBasicMaterial({map:paper,transparent:true,depthWrite:false,toneMapped:false});
  const text = new THREE.Mesh(new THREE.PlaneGeometry(width,h), material);
  text.position.set(0,y,z);
  group.add(text);
  let last = "";
  return (value,force=false) => {
    if (!force && last===value) return;
    last = value;
    const g = paper.image.getContext("2d");
    g.clearRect(0,0,2480,128);
    g.textAlign = "center"; g.textBaseline = "middle";
    let size=93;
    g.letterSpacing="4px";
    const say = String(value || "").toUpperCase();
    do { g.font = `600 ${size}px Cinzel, serif`; size-=2; }
    while (g.measureText(say).width > 2320 && size>30);
    g.fillStyle = "rgba(255,244,208,.85)"; g.fillText(say,1242,71,2370);
    g.fillStyle = "#54391d"; g.fillText(say,1240,68,2370);
    paper.needsUpdate = true;
  };
}

function standard(group,x,y,width,height) {
  const cloth = painted(256,640,g => {
    g.fillStyle="#0f5173"; g.fillRect(0,0,256,640);
    g.strokeStyle="#e9bd6e"; g.lineWidth=9; g.strokeRect(9,-12,238,632);
    g.lineWidth=3; g.strokeRect(21,-12,214,615);
    g.strokeStyle="#ffd887"; g.lineWidth=8;
    g.beginPath(); g.arc(128,273,76,0,TAU); g.stroke();
    for(let i=0;i<24;i++) {
      g.save(); g.translate(128,273); g.rotate(TAU*i/24);
      g.beginPath(); g.moveTo(0,62); g.lineTo(0,50-(i%2)*10); g.stroke(); g.restore();
    }
    g.beginPath(); g.arc(128,273,23,0,TAU); g.stroke();
    g.fillStyle="#e9bd6e";
    for(let i=0;i<8;i++) {
      g.save(); g.translate(44+24*i,576); g.rotate(Math.PI/4);
      g.fillRect(-7,-7,14,14); g.restore();
    }
  });
  const geo = new THREE.PlaneGeometry(width,height,20,12);
  const mat = new THREE.MeshStandardMaterial({map:cloth,side:THREE.DoubleSide,roughness:.89,
    emissive:0xffffff,emissiveMap:cloth,emissiveIntensity:.12});
  const flag = new THREE.Mesh(geo,mat);
  flag.position.set(x,y-height*.5,.085);
  flag.receiveShadow = true;
  group.add(flag);
  const {position,uv} = geo.attributes;
  return t => {
    for(let i=0;i<position.count;i++) {
      const u = uv.getX(i), v = 1-uv.getY(i), wave = t*1.6+x*.32-v*3.7;
      const fold = Math.sin(u*18+v*.71+Math.cos(wave)*.42);
      position.setXYZ(i,(u-.5)*width-.13*v*v*(.62+Math.sin(wave)),
        (.5-v)*height+v*(.17*Math.abs(u-.5)+fold*.033),
        .077*fold+.09*v*Math.sin(wave+u*3.7)+.088*v);
    }
    position.needsUpdate=true; geo.computeVertexNormals();
  };
}

// Individual sprays form the irregular, narrow crowns of Mediterranean
// cypresses. The same crown is scaled and turned for the whole grove.
function cypresses(work) {
  const rand = seed(77);
  const pos=[],rgb=[],norm=[];
  const mat = new THREE.MeshStandardMaterial({vertexColors:true,roughness:1,side:THREE.DoubleSide});
  const green = new THREE.Color(0x596539), shadow = new THREE.Color(0x1c3a2f);
  for(let i=0;i<900;i++) {
    const f=rand(), a=rand()*TAU, w=.061*Math.sqrt(1-f)*(.9+.23*Math.sin(f*4));
    const ca=Math.cos(a),sa=Math.sin(a), r=w*(.42+rand()*.61);
    const x=r*ca, z=r*sa, y=f*.91, half=.008+rand()*.012;
    const h=.047+rand()*.068;
    const tint=shadow.clone().lerp(green,rand()*.81+f*.14);
    pos.push(x-sa*half,y,z+ca*half, x+sa*half,y,z-ca*half, x+ca*.012,y+h,z+sa*.012);
    for(let j=0;j<3;j++) {
      const light=j===2?1.44:.73;
      rgb.push(tint.r*light,tint.g*light,tint.b*light);
      norm.push(ca,.39,sa);
    }
  }
  const leaves = new THREE.BufferGeometry();
  for(const [key,values] of [["position",pos],["normal",norm],["color",rgb]])
    leaves.setAttribute(key,new THREE.Float32BufferAttribute(values,3));
  const bark = new THREE.MeshStandardMaterial({color:0x574127,roughness:1});
  for (const [x,z,h] of [[-4.42,-.06,3.46],[-4.83,-.59,2.69],[-4.48,-1.05,4.45],[-4.49,-2.37,3.33],[4.54,-1.86,4.23],[4.87,-3.18,3.28]]) {
    work.add(disk,bark,x,h*.24-.25,z,.069,h*.49,.069);
    work.add(leaves,mat,x,-.04,z,h*1.23,h,h*1.23,0,rand()*TAU);
  }
}

// Trailing bougainvillea among the evergreen leaves. Each leaf has four
// sloping facets, so it catches and loses light as the camera moves.
function garden(group) {
  const rand=seed(13095),pos=[],colors=[],indices=[];
  const green=[0x4a642b,0x415728,0x283d26,0x78813d,0x637843];
  const violet=[0xc33462,0xf25383,0xb12758,0x8e194e,0xe73971];
  function leaf(origin,yaw,slope,size,tint,wide) {
    const dir=point(Math.cos(yaw),slope,Math.sin(yaw)).normalize().multiplyScalar(size);
    const cross=point(-Math.sin(yaw),0,Math.cos(yaw)).multiplyScalar(size*wide);
    const center=origin.clone().addScaledVector(dir,.55);
    const edge=center.clone().add(point(0,-size*.15,0));
    const vertices=[origin,edge.clone().add(cross),center,edge.sub(cross),origin.clone().add(dir)];
    const start=pos.length/3;
    const c=new THREE.Color(tint);
    for(let j=0;j<5;j++) {
      const k=[.59,.81,1.18,.83,1.21][j];
      pos.push(...vertices[j].toArray());colors.push(c.r*k,c.g*k,c.b*k);
    }
    for(const i of [0,1,2,2,1,4,0,2,3,2,4,3])indices.push(i+start);
  }
  const beds=[[-5.16,.25,.46,1.24,.82,74],[-5.05,1.77,.46,.89,.63,62],
    [4.98,-1.13,.59,2.74,1.15,163],[4.98,1.97,.56,1.14,.67,81],
    [-5.44,3.69,.34,.62,.41,51],[-5.32,2.96,.39,.59,.44,46],
    [-5.65,4.22,.19,.27,.25,21],[5.32,3.42,.41,.77,.5,54]];
  for(const [x,z,spread,length,h,n] of beds) for(let j=0;j<n;j++) {
    const a=rand()*TAU, d=rand();
    const top=point(x+spread*Math.cos(a)*d,-.19+h*(1-.37*d)*(.38+rand()*.72),z+length*Math.sin(a)*d);
    const axis=rand()*TAU;
    for(let i=0;i<9;i++) {
      const o=top.clone();
      o.y-=i*.043; o.x+=i*.021*Math.sin(axis); o.z+=i*.017*Math.cos(axis);
      leaf(o,axis+i*2.47,.17+rand(),.097+rand()*.128,green[Math.floor(rand()*5)],.33);
    }
    if(rand()>.38)continue;
    for(let i=0;i<5;i++) leaf(top,axis+i*1.257,.39+rand(),.083+rand()*.053,
      violet[Math.floor(rand()*5)],.49);
    leaf(top,axis,2,.038,0xffefd1,.32);
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
  geo.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));
  geo.setIndex(indices);geo.computeVertexNormals();
  const greenMat=new THREE.MeshStandardMaterial({vertexColors:true,side:THREE.DoubleSide,roughness:.83});
  const wind={value:0};
  greenMat.onBeforeCompile=shader=>{
    shader.uniforms.breeze=wind;
    shader.vertexShader="uniform float breeze;\n"+shader.vertexShader.replace("#include <begin_vertex>",`
      #include <begin_vertex>
      transformed.x += max(0.,position.y+.18)*sin(position.z*3.2+breeze)*.041;
    `);
  };
  const leaves=new THREE.Mesh(geo,greenMat);
  leaves.castShadow=leaves.receiveShadow=true;
  group.add(leaves);
  return t=>{wind.value=t*1.36;};
}

// Stagger the masonry courses at the waterline. The dark base of each
// boulder is wet and its ochre top catches the grazing sunlight.
function breakwater(work,trim,white) {
  const rand=seed(37171);
  const seawall=stone(0xa29c88,.88,"sandstone");
  const earth=new THREE.MeshStandardMaterial({color:0x3d3425,roughness:1});
  for(const sign of [-1,1]) {
    work.add(box,trim,sign*5.273,-.176,-.086,.899,.214,8.51);
    work.add(box,white,sign*5.273,-.057,-.086,.958,.098,8.57);
    work.add(box,earth,sign*5.273,-.014,-.086,.734,.04,8.353);
  }
  work.add(box,seawall,0,-1.362,-1.61,11.224,1.38,11.129);
  work.add(box,trim,0,-.827,-1.59,11.47,.123,11.374);
  for(let j=0;j<3;j++) {
    const step=11.32/(9+j%2), y=-1.066-.379*j;
    for(let i=0;i<9+j%2;i++) {
      const q=-5.66+(i+.5)*step;
      work.add(box,j===0?trim:seawall,q,y,4.015+rand()*.023,step-.017,.359,.245);
      work.add(box,j===0?trim:seawall,5.583+rand()*.018,y,q-1.59,.245,.359,step-.015);
    }
  }
  const rock=stone(0xada799,.96,"sandstone");
  rock.vertexColors=true;
  const stones=[];
  for(let i=0;i<3;i++) {
    const shape=new THREE.IcosahedronGeometry(1,2);
    const p=shape.attributes.position, color=[];
    for(let j=0;j<p.count;j++) {
      const x=p.getX(j),y=p.getY(j),z=p.getZ(j);
      const r=.91+.167*Math.sin(6*x+5*y+3*z+i*2.3);
      p.setXYZ(j,r*x,Math.max(-.366,Math.min(.68,r*y+.134*z)),r*z);
      const k=.205+.795*THREE.MathUtils.clamp(y+.21,0,1);
      color.push(k*.69,k*.83,k);
    }
    shape.computeVertexNormals();
    const normals=shape.attributes.normal;
    const n=point(),smooth=point();
    for(let j=0;j<p.count;j++) {
      n.fromBufferAttribute(normals,j);
      smooth.fromBufferAttribute(p,j).normalize();
      n.lerp(smooth,.54).normalize();
      normals.setXYZ(j,n.x,n.y,n.z);
    }
    shape.setAttribute("color",new THREE.Float32BufferAttribute(color,3));
    stones.push(shape);
  }
  for(let i=0;i<94;i++) {
    const f=i/94, x=f<.5?f*22.42-5.63:5.74, z=f<.5?4.134:4.134-(f-.5)*22.1;
    const size=.19+.53*rand();
    work.add(stones[i%3],rock,x+rand()*.47-.12,-1.978+.153*rand(),z+rand()*.48,
      size,size*(.52+rand()*.72),size*.81,0,rand()*TAU);
  }
}

// A tapering, twisting sheet inside each bronze tripod, surrounded by a
// warmer soft glow. The base of the flame stays fixed to the basin.
function braziers(group,work,mats) {
  const {gold,trim,white} = mats;
  const bronze = new THREE.MeshStandardMaterial({color:0x905a27,roughness:.46,metalness:.55});
  const dish = turned([[.06,0],[.21,.025],[.34,.11],[.38,.2],[.38,.23],[.31,.23],[.15,.11],[0,.11]]);
  const stem = turned([[.18,0],[.18,.06],[.09,.16],[.073,.44],[.12,.48],[.13,.53]]);
  const halo = painted(128,128,g=>{
    const grad = g.createRadialGradient(64,64,0,64,64,64);
    grad.addColorStop(0,"#fff7c3"); grad.addColorStop(.16,"#ff9c36c9");
    grad.addColorStop(.43,"#ff7f2355"); grad.addColorStop(1,"#e2580000");
    g.fillStyle=grad; g.fillRect(0,0,128,128);
  });
  const light = new THREE.SpriteMaterial({map:halo,blending:THREE.AdditiveBlending,depthWrite:false,toneMapped:false});
  const rand=seed(7533);
  const turbulence=new THREE.DataTexture(Uint8Array.from({length:4096},()=>rand()*256),64,64,THREE.RedFormat);
  turbulence.wrapS=turbulence.wrapT=THREE.RepeatWrapping;
  turbulence.magFilter=turbulence.minFilter=THREE.LinearFilter;
  turbulence.needsUpdate=true;
  const fire = new THREE.ShaderMaterial({
    uniforms:{time:{value:0},pulse:{value:0},noiseMap:{value:turbulence}},
    transparent:true,depthWrite:false,side:THREE.DoubleSide,toneMapped:false,
    vertexShader:`
      varying vec2 p;
      varying float seed;
      uniform float time,pulse;
      void main(){
        p=uv; seed=modelMatrix[3].x;
        vec3 q=position;
        q.x+=.076*p.y*p.y*sin(time*3.1-p.y*4.+modelMatrix[3].x);
        q.y+=pulse*.064*p.y;
        q.z+=.065*cos(p.x*4.7+time*1.91)*p.y;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(q,1.);
      }`,
    fragmentShader:`
      varying vec2 p;
      varying float seed;
      uniform float time;
      uniform sampler2D noiseMap;
      void main(){
        float y=p.y, x=(p.x-.5)*2.+.16*y;
        vec2 q=vec2(p.x*6.4+seed,p.y*3.1-time*3.3)/64.;
        float heat=texture2D(noiseMap,q).r*.64+texture2D(noiseMap,q*2.34).r*.36;
        float f=.76-y-abs(x+.113*sin(15.*y-time*6.1)*y)*.87+(heat-.5)*.83;
        vec3 c=mix(vec3(1.,.31,.037),vec3(1.,.88,.29),smoothstep(-.18,.21,f));
        c=mix(c,vec3(1.,1.,.87),smoothstep(.13,.57,f));
        gl_FragColor=vec4(c,smoothstep(-.16,.25,f)*(1.-smoothstep(.57,.96,y)));
      }`
  });
  const flameGeo=new THREE.PlaneGeometry(.613,.633,9,9);
  const leg=curve([[.244,0,0],[.198,.061,0],[.137,.167,0],[.163,.383,0],[.281,.59,0]],.022,16);
  const glows = [];
  for(const s of [-1,1]) {
    const x=3.34*s, z=1.69;
    work.add(box,trim,x,.33,z,.61,.93,.61);
    work.add(box,white,x,.36,z,.64,.62,.64);
    work.add(box,white,x,.085,z,.75,.148,.75);
    work.add(box,trim,x,.185,z,.689,.065,.689);
    work.add(hoop,gold,x,.44,z+.324,.129);
    for(let i=0;i<8;i++) {
      const a = i*Math.PI/4;
      work.add(pearl,gold,x+.068*Math.cos(a),.44+.068*Math.sin(a),z+.326,.049,.02,.017,0,0,a);
    }
    work.add(box,white,x,.765,z,.76,.14,.76);
    work.add(box,gold,x,.675,z,.66,.042,.66);
    work.add(stem,bronze,x,.83,z);
    for(let i=0;i<3;i++) {
      const a=TAU*i/3;
      work.add(leg,gold,x,.845,z,1,1,1,0,a);
      work.add(pearl,bronze,x+.244*Math.cos(a),.861,z-.244*Math.sin(a),.053,.032,.053);
    }
    work.add(dish,bronze,x,1.33,z);
    work.add(disk,gold,x,1.52,z,.385,.036,.385);
    const sprite = new THREE.Sprite(light);
    sprite.position.set(x,1.72,z);
    group.add(sprite); glows.push(sprite);
    const flame=new THREE.Mesh(flameGeo,fire);
    flame.position.set(x,1.842,z); flame.rotation.y=.534;
    group.add(flame);
  }
  return (t,f) => {
    fire.uniforms.time.value=t;fire.uniforms.pulse.value=f;
    for (const sprite of glows) sprite.scale.setScalar(1.25+.16*Math.sin(t*6.7)+f*.94);
  };
}

// Short-range occlusion under the colonnade and the stair nosings, plus the
// broad highlights of polished stone. Baking this into one small overlay keeps
// the moving scene free of a second reflection or shadow pass.
function paving(group,places,width,depth,z,y,step,count,run,front) {
  const extension=(count-.5)*run;
  const w=width+step,d=depth+run;
  const shade=painted(512,384,g=>{
    g.translate(256,192); g.scale(512/w,384/d);
    function pool(x,z,r,l,opaque) {
      g.save(); g.translate(x,z); g.scale(r,l);
      const grad=g.createRadialGradient(0,0,0,0,0,1);
      grad.addColorStop(0,opaque); grad.addColorStop(1,"#30211600");
      g.fillStyle=grad; g.fillRect(-1,-1,2,2); g.restore();
    }
    const size=front?.53:1.17;
    for(const [x,p] of places) pool(x,p-z,size,size,"#302221c9");
    if(!front) pool(0,-z,1.95,1.93,"#302221cd");
  });
  const overlay = (map,size,length,x,h,q)=>{
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(size,length),
      new THREE.MeshBasicMaterial({map,transparent:true,depthWrite:false,toneMapped:false}));
    plane.rotation.x=-Math.PI*.5; plane.position.set(x,h+.003,q); group.add(plane);
  };
  overlay(shade,w,d,0,y,z);
  const nosing=painted(512,64,g=>{
    const gradient=g.createLinearGradient(0,0,0,64);
    gradient.addColorStop(0,"#37231394"); gradient.addColorStop(.31,"#4b362138");
    gradient.addColorStop(.77,"#543b1d04"); gradient.addColorStop(1,"#fff6d629");
    g.fillStyle=gradient; g.fillRect(0,0,512,64);
    if(front) return;
    const reflection=g.createLinearGradient(0,0,512,0);
    for(let i=0;i<4;i++) {
      const at=places[i][0]/(width+.86)+.5;
      reflection.addColorStop(at-.086,"#ddad6900");
      reflection.addColorStop(at-.043,"#ffdfac22");
      reflection.addColorStop(at,"#fff9d632");
      reflection.addColorStop(at+.039,"#6748391e");
      reflection.addColorStop(at+.082,"#67483900");
    }
    g.fillStyle=reflection; g.fillRect(0,0,512,64);
    for(let i=0;i<2;i++) {
      const x=(i===0?.126:.874)*512;
      const radial=g.createRadialGradient(x,32,4,x,32,61);
      radial.addColorStop(0,"#38281995");radial.addColorStop(1,"#38281900");
      g.fillStyle=radial; g.fillRect(x-64,0,128,64);
    }
  });
  for(let i=1;i<count;i++)
    overlay(nosing,width+step*(i*2-1),run,0,y-step*i,z+depth*.5+run*i);
  if(!front) overlay(nosing,width+step*count,run*1.3,0,-.258,z+depth*.5+extension+run*.65);
}

export function temple(group,front,compact=false) {
  const mats = {white:stone(0xfffcf6),trim:stone(0xccbba7,.84,"sandstone"),
    blue:stone(0x17455b),gold:gilding()};
  const {white,trim,blue,gold} = mats;
  const materials=Promise.all([quarry("marble").ready,quarry("sandstone").ready]);
  const r = front?.165:.343, inner = front?2.431:1.47, outer=front?2.963:3.27;
  const half = outer+r*1.61, depth=front?.82:6.9;
  const bottom=front?0:.62, top=front?2.69:4.86;
  const work = new Carver(group);
  const places = [-outer,-inner,inner,outer].map(x=>[x,0]);
  if(!front) {
    for(const z of [-1.96,-3.92,-5.88]) places.push([outer,z]);
    // Leave the centre of the distant colonnade open behind the figure.
    places.push([-outer,-1.77],[-outer,-3.11]);
  }
  columns(work,mats,places,bottom,top,r);
  const z = front?.32:.562;
  const middle = z-depth*.5;
  const high = front?.338:.39;
  const dentil = front?.082:.152;
  const faceY = top+high+dentil;
  const step = front?.103:.178, count = front?3:5;
  for(let i=0;i<count;i++) {
    const wide=half*2+step*(1+2*i), d=depth+(1+2*i)*step*(front?1:2.15);
    const y = bottom-(i+.5)*step;
    work.add(box,i===0?white:trim,0,y,middle,wide,step,d);
    work.add(box,white,0,y+step*.19,middle,wide+.05,step*.49,d+.036);
  }
  paving(group,places,half*2,depth,middle,bottom,step,count,step*(front?1:2.15),front);
  work.add(box,white,0,top+high*.5,middle,half*2,high,depth);
  work.add(box,trim,0,top+r*.082,middle,half*2+.07,r*.164,depth+.06);
  work.add(box,white,0,top+high,middle,half*2+.06,.05,depth+.08);
  work.add(box,gold,0,top+high*.93,z+.042,half*2,.019,.038);
  const n=front?54:40;
  for(let i=0;i<n;i++) work.add(box,white,half*(2*(i+.5)/n-1),faceY-dentil*.5,z-.02,half/n,dentil,.24);
  work.add(box,trim,0,faceY-dentil*.5,middle,half*2,dentil,depth-.08);
  pediment(group,work,mats,half+.072,faceY,z+.069,depth+.14,front?.71:1.03);
  if(front) {
    // The rectangular projection used by the video is entirely planar.
    work.add(box,blue,0,top*.5,-.39,half*2-.04,top,.21);
    for(const s of [-1,1]) {
      work.add(box,gold,s*2.228,1.325,-.177,.028,2.53,.044);
      work.add(box,gold,0,1.325+s*1.257,-.177,4.46,.024,.044);
    }
    work.add(box,keyPattern(42),0,-.154,.581,half*2+.21,.096,.038);
    work.finish();
    return {ready:materials,gold,title:inscription(group,half*2-.21,top+high*.47,z+.028,.314)};
  }

  work.add(box,keyPattern(28),0,top+high*.51,z+.022,half*2,.265,.025);
  for (const s of [-1,1]) {
    work.add(box,keyPattern(25),s*(half+.009),top+high*.51,middle,depth,.265,.025,0,s*Math.PI*.5);
    for (let i=0;i<36;i++) work.add(box,white,s*half,faceY-dentil*.5,z-depth*i/36,.18,dentil,.105);
  }
  // Extend the lower terrace beyond the portico, with ashlar joints.
  work.add(box,trim,0,-.57,-1.68,11.58,.58,11.93);
  for(let i=0;i<8;i++) for(let j=0;j<8;j++)
    work.add(box,white,(i-3.5)*1.46,-.321,3.58-j*1.49,1.449,.123,1.479);
  breakwater(work,trim,white);
  work.add(box,trim,0,bottom+.074,0,1.89,.148,1.49);
  work.add(box,gold,0,bottom+.149,0,1.77,.042,1.395);
  work.add(box,white,0,bottom+.221,0,1.813,.106,1.437);
  const muse = new THREE.Group();
  const statueHeight=3.535;
  muse.scale.setScalar(statueHeight);
  muse.position.set(.018,bottom+.274+statueHeight*.5,0);
  muse.rotation.y=.737;
  group.add(muse);
  let version=0;
  function detail(lite) {
    const tag=++version;
    return sculpture("muse",lite).then(model=>{
      if(tag===version) { muse.clear(); muse.add(model); }
    });
  }
  const figure=detail(compact);
  const cloth = [-1,1].map(s=>standard(group,s*(outer+inner)/2,top,1.071,3.16));
  cypresses(work);
  const leaves=garden(group);
  const fires = braziers(group,work,mats);
  work.finish();
  const landing=[point(-6.09,-2.185,4.79),point(6.21,-2.185,4.82),point(6.21,-2.185,-7.23)]
    .map(p=>group.localToWorld(p));
  return {ready:Promise.all([materials,figure]),gold,landing,detail,
    move(t,f) {fires(t,f);leaves(t);cloth.forEach(drape=>drape(t));}};
}

// Surface sweeps use a closed cross-section, including the seam at the back.
// Their profiles are small enough to generate on a finish change.
function sweep(rings,count,vertex) {
  const geometry = new THREE.BufferGeometry(), positions=[], triangles=[];
  for(let i=0;i<=rings;i++)for(let j=0;j<count;j++){
    const v=vertex(i,j*TAU/count);
    positions.push(v.x,v.y,v.z);
    if(i===rings)continue;
    const a=i*count+j,b=i*count+(j+1)%count;
    triangles.push(a,b,a+count,b,b+count,a+count);
  }
  geometry.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));
  geometry.setIndex(triangles);
  geometry.computeVertexNormals();
  return geometry;
}

// Measurements from the normalized scans. Both heads turn and lean slightly,
// and the intact ear sits farther out on the left side of the marble bust.
// Each cup is described by the position of the backing plate, its inclination,
// and the slope and depth of the cheek beneath the compressed leather.
const fittings={
  apollo:{
    origin:[0,-.064,-.015],angles:[-.084,.043,.02],scale:2.04,
    left:[.202,.31,.139,.4],right:[.205,.32,.145,.37],
    crown:[[-.227,.151],[-.194,.213],[-.144,.251],[-.084,.271],
      [-.029,.277],[.035,.28],[.09,.272],[.146,.248],[.197,.207],[.226,.151]]
  },
  bust:{
    origin:[-.036,.2,.015],angles:[-.16,-.219,-.058],scale:1,
    left:[.199,.216,.136,.295],right:[.183,.235,.12,.32],
    crown:[[-.225,.155],[-.194,.225],[-.142,.272],[-.09,.294],
      [-.035,.307],[.026,.304],[.085,.285],[.138,.257],[.182,.217],[.207,.152]]
  }
};

function earpad([plate,tilt,cheek,slope]) {
  // Local Z points outward from the ear. The padding meets a tilted seat
  // on the cheek at one end and a planar backing plate at the other.
  const sin=Math.sin(tilt),cos=Math.cos(tilt);
  const bands=[[.041,1],[.068,1],[.082,.976],[.088,.908],[.092,.815],[.094,.69],
    [.0947,.56],[.0945,.42],[.094,.28],[.093,.16],[.091,.066],[.086,0],
    [.076,-.016],[.048,0],[.044,.15],[.042,.5],[.041,1]];
  return sweep(bands.length-1,144,(i,a)=>{
    const [radius,depth]=bands[i];
    const ripple=.00059*Math.cos(43*a+Math.sin(a*17)*.58+depth*.97)+.00028*Math.cos(29*a-depth*1.7);
    const r=radius+ripple*Math.sin(depth*Math.PI);
    const y=r*Math.sin(a);
    const inside=(cheek-plate+y*(slope*cos-sin))/(cos+slope*sin);
    return point(r*Math.cos(a),y,inside*depth+.001);
  });
}

function mountHeadphones(portrait,model,finish) {
  const set=new THREE.Group(), fit=fittings[model];
  set.name="headphones";
  set.position.set(...fit.origin);
  set.rotation.set(...fit.angles,"YXZ");
  set.scale.setScalar(fit.scale);
  portrait.add(set);
  const work = new Carver(set), gold = gilding();
  if(finish==="silver") {
    gold.color.set(0xd8e1e5); gold.emissive.set(0x647380);
  } else if(finish==="bronze") {
    gold.color.set(0xd88351); gold.emissive.set(0x893913);
  }
  gold.name="fittings";
  gold.metalness=.68;
  const leather = new THREE.MeshStandardMaterial({color:0x201f21,roughness:.54});
  const enamel = new THREE.MeshStandardMaterial({color:0x12566b,roughness:.26,metalness:.31});
  const seam = new THREE.MeshStandardMaterial({color:0x725136,roughness:.76});
  const shell = turned([[.001,-.003],[.086,-.003],[.092,0],[.094,.004],
    [.094,.016],[.091,.026],[.086,.033],[.076,.04],[.001,.04]],72);
  const ends=[];
  for (const side of [-1,1]) {
    const cup = new THREE.Group(), profile=side<0?fit.left:fit.right;
    const [plate,tilt]=profile;
    cup.position.x=side*plate;
    cup.rotation.set(tilt,Math.PI*.5*side,0,"YXZ");
    set.add(cup);
    ends.push(point(0,.108,.009).applyQuaternion(cup.quaternion).add(cup.position));
    const etch = new Carver(cup);
    etch.add(earpad(profile),leather,0,0,0);
    etch.add(hoop,seam,0,0,-.011,.092);
    etch.add(shell,enamel,0,0,0,1,1,1,Math.PI*.5);
    etch.add(hoop,gold,0,0,.004,.092);
    etch.add(hoop,gold,0,0,.023,.091);
    etch.add(hoop,gold,0,0,.039,.077);
    etch.add(disk,leather,0,0,.04,.076,.006,.076,Math.PI*.5);
    etch.add(hoop,seam,0,0,.042,.062);
    for(let i=0;i<48;i++) {
      const a=TAU*i/48;
      etch.add(pearl,gold,Math.cos(a)*.07,Math.sin(a)*.07,.043,.0022);
    }
    lyre(etch,gold,0,.046,.087);
    // A cuff joins the spring to the tilting socket. The transverse spindle
    // overlaps both cheeks of the yoke and sits inside the metal collar.
    etch.add(box,gold,0,.099,.009,.055,.038,.022);
    etch.add(box,leather,0,.101,.021,.046,.028,.006);
    etch.add(disk,gold,0,.102,.026,.009,.008,.009,Math.PI*.5);
    etch.add(box,seam,0,.102,.03,.011,.0016,.0014);
    etch.finish();
  }
  const arch=new THREE.CatmullRomCurve3([ends[0],...fit.crown.map(([x,y])=>point(x,y,0)),ends[1]]);
  const spine=Array.from({length:89},(_,i)=>{
    const t=i/88,center=arch.getPointAt(t),v=arch.getTangentAt(t);
    const normal=point(-v.y,v.x,0);
    const width=.021+.018*Math.min(1,Math.sin(t*Math.PI)*2.36);
    return {center,normal,width};
  });
  const band=sweep(spine.length-1,28,(i,a)=>{
    const {center,normal,width}=spine[i];
    const soft=v=>Math.sign(v)*Math.pow(Math.abs(v),.64);
    const p=center.clone().addScaledVector(normal,.016*soft(Math.cos(a)));
    p.z=width*soft(Math.sin(a));
    return p;
  });
  work.add(band,leather,0,0,0);
  for(const side of [-1,1]) {
    const ribbon=spine.map(({center,normal,width})=>{
      const p=center.clone().addScaledVector(normal,.009);
      p.z=side*(width-.002); return p;
    });
    work.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ribbon),88,.0038,10,false),gold,0,0,0);
    const piping=spine.map(({center,normal,width})=>{
      const p=center.clone().addScaledVector(normal,.015);
      p.z=side*width*.62; return p;
    });
    work.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(piping),88,.0014,6,false),seam,0,0,0);
  }
  work.finish();
}

export async function createPortrait({model="apollo",headphones=true,finish="gold",compact=false}={}) {
  const group=new THREE.Group(),kind=Object.hasOwn(sources,model)?model:"apollo";
  const head=await sculpture(kind,compact);
  // Each WebGL renderer registers disposal listeners on geometry, material
  // and texture objects. Keep those handles local to a single portrait so a
  // cached scan cannot retain the gallery renderer and its detached DOM.
  // Immutable vertex arrays and decoded texture images are still shared.
  const textures=new Map();
  head.traverse(part=>{
    if(!part.isMesh)return;
    const geometry=part.geometry,material=part.material;
    part.geometry=new THREE.BufferGeometry().setIndex(geometry.index);
    for(const [key,value] of Object.entries(geometry.attributes))part.geometry.setAttribute(key,value);
    part.material=material.clone();
    part.material.onBeforeCompile=material.onBeforeCompile;
    for(const [key,value] of Object.entries(material)) {
      if(!value?.isTexture)continue;
      if(!textures.has(value))textures.set(value,value.clone());
      part.material[key]=textures.get(value);
    }
  });
  head.name="sculpture";
  group.add(head);
  if(headphones && kind!=="muse") {
    mountHeadphones(group,kind,finish);
    const local=new Map();
    group.getObjectByName("headphones").traverse(part=>{
      const g=part.geometry;
      if(![box,pearl,disk,hoop].includes(g))return;
      if(!local.has(g))local.set(g,g.clone());
      part.geometry=local.get(g);
    });
  }
  group.userData.model=kind;
  return group;
}

export function disposePortrait(group) {
  if(!group)return;
  group.removeFromParent();
  const resources=new Set();
  group.traverse(part=>{
    if(!part.isMesh)return;
    if(part.isInstancedMesh)part.dispose();
    resources.add(part.geometry);
    resources.add(part.material);
    for(const value of Object.values(part.material))if(value?.isTexture)resources.add(value);
  });
  resources.forEach(value=>value.dispose());
  group.clear();
}

// A ring of small gilded ticks echoes the level meter around the portrait.
export function halo(scene) {
  const dial = new THREE.Group();
  const metal = new THREE.MeshBasicMaterial({color:0xfad58b,transparent:true,opacity:.67,
    depthWrite:false,toneMapped:false});
  const n=72, bars = new THREE.InstancedMesh(box,metal,n);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(.437,.0032,6,100),metal);
  dial.add(bars,rim); scene.add(dial);
  return (camera,t,beat,busy,night,center,scale) => {
    dial.quaternion.copy(camera.quaternion);
    dial.scale.setScalar(scale);
    dial.position.set(0,0,-.52*scale).applyQuaternion(camera.quaternion).add(center);
    metal.opacity = .56 + .15*night + busy*.14;
    for(let i=0;i<n;i++) {
      const a = TAU*i/n, phase = a*5+t*1.63;
      const pulse = (.5+.5*Math.sin(phase)) * (.6+.4*Math.cos(i*2.73+t*2.29));
      const length = (i%3===0?.049:.016) + .069 * pulse * (.19 + .8*beat + busy*.65);
      const r = .45+length*.5;
      stamp.position.set(r*Math.cos(a),r*Math.sin(a),0);
      stamp.rotation.set(0,0,a); stamp.scale.set(length,.0064,.004); stamp.updateMatrix();
      bars.setMatrixAt(i,stamp.matrix);
    }
    bars.instanceMatrix.needsUpdate=true;
  };
}
