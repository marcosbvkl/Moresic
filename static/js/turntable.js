/* A solid, belt-drive deck. The arm moves round a fixed bearing, so its
   stylus traces the recorded radius instead of sliding across the surface. */
import * as THREE from "three";
import { seed } from "./aegean.js";

const TAU = Math.PI*2;
const half = Math.PI/2;
const recordX = -1.5, pivotX = 3.19, pivotZ = -1.73, armLength = 4.23;
const clamp = x => THREE.MathUtils.clamp(x,0,1);
const vec = (x,y,z) => new THREE.Vector3(x,y,z);
const cylinder = new THREE.CylinderGeometry(1,1,1,48);
const large = new THREE.CylinderGeometry(1,1,1,160);
const cube = new THREE.BoxGeometry();
const metal = (color,roughness=.25,metalness=.87) =>
  new THREE.MeshStandardMaterial({color,roughness,metalness});

function mesh(parent,geo,mat,x,y,z) {
  const m=new THREE.Mesh(geo,mat);
  m.position.set(x,y,z);
  m.receiveShadow=m.castShadow=true;
  parent.add(m);
  return m;
}

function round(parent,mat,x,y,z,r,h) {
  const m=mesh(parent,r>1?large:cylinder,mat,x,y,z);
  m.scale.set(r,h,r);
  return m;
}

function block(parent,mat,x,y,z,w,h,d) {
  const m=mesh(parent,cube,mat,x,y,z);
  m.scale.set(w,h,d);
  return m;
}

function trim(parent,mat,x,y,z,r,width) {
  const m=mesh(parent,new THREE.TorusGeometry(r,width,8,r>1?144:48),mat,x,y,z);
  m.rotation.x=half;
  return m;
}

// Machined bevels catch the two soft-box highlights on the deck's edge.
function slab(parent,mat,x,y,z,w,h,d,r,b) {
  const a=w/2-b, c=d/2-b;
  const outline=new THREE.Shape();
  outline.moveTo(-a+r,-c); outline.lineTo(a-r,-c);
  outline.quadraticCurveTo(a,-c,a,-c+r); outline.lineTo(a,c-r);
  outline.quadraticCurveTo(a,c,a-r,c); outline.lineTo(-a+r,c);
  outline.quadraticCurveTo(-a,c,-a,c-r); outline.lineTo(-a,-c+r);
  outline.quadraticCurveTo(-a,-c,-a+r,-c);
  const geo=new THREE.ExtrudeGeometry(outline,{depth:h-2*b,bevelSize:b,
    bevelThickness:b,bevelSegments:3,curveSegments:9});
  geo.rotateX(-half); geo.center();
  const p=geo.attributes.position,uv=geo.attributes.uv,n=geo.attributes.normal;
  for(let i=0;i<p.count;i++) {
    const top=Math.abs(n.getY(i))>.7;
    uv.setXY(i,(Math.abs(n.getX(i))>.8?p.getZ(i)/d:p.getX(i)/w)+.5,
      (top?p.getZ(i)/d:p.getY(i)/h)+.5);
  }
  return mesh(parent,geo,mat,x,y,z);
}

function texture(w,h,draw) {
  const c=document.createElement("canvas");
  c.width=w; c.height=h;
  draw(c.getContext("2d"));
  const t=new THREE.CanvasTexture(c);
  t.colorSpace=THREE.SRGBColorSpace;
  t.anisotropy=4;
  return t;
}

function decal(parent,map,x,y,z,w,d) {
  const m=mesh(parent,new THREE.PlaneGeometry(w,d),
    new THREE.MeshBasicMaterial({map,transparent:true,toneMapped:false,depthWrite:false}),x,y,z);
  m.rotation.x=-half;
  m.castShadow=m.receiveShadow=false;
  return m;
}

// A small studio panorama supplies real moving reflections on the fittings.
let lighting;
export function studio() {
  if(lighting)return lighting;
  const env=texture(512,256,g=>{
    const sky=g.createLinearGradient(0,0,0,256);
    for(const [stop,color] of [[0,"#b5c2c8"],[.34,"#4a5c69"],[.48,"#0d1418"],
      [.54,"#897c65"],[.75,"#35302e"],[1,"#121618"]]) sky.addColorStop(stop,color);
    g.fillStyle=sky; g.fillRect(0,0,512,256);
    for (const [x,w,color] of [[39,69,"#ffefd3"],[141,11,"#f2f6ff"],[226,95,"#ffffff"],
      [343,17,"#e0ebff"],[408,31,"#f6d29b"]]) {
      g.fillStyle=color; g.fillRect(x,37,w,83);
    }
  });
  env.mapping=THREE.EquirectangularReflectionMapping;
  lighting=env;
  return env;
}

function walnut() {
  const rand=seed(2026);
  const map=texture(1024,128,g=>{
    g.fillStyle="#794327"; g.fillRect(0,0,1024,128);
    for(let i=0;i<670;i++) {
      const y=rand()*144-9;
      g.strokeStyle=rand()>.5?"#3b190e":"#d18548";
      g.globalAlpha=.05+rand()*.35; g.lineWidth=.26+rand()*1.29;
      g.beginPath(); g.moveTo(0,y);
      for(let x=0;x<=1024;x+=16)
        g.lineTo(x,y+2.7*Math.sin(x*.015+y*.14)+4.1*Math.cos(x*.018-y*.066)+rand());
      g.stroke();
    }
  });
  return new THREE.MeshStandardMaterial({map,roughness:.43});
}

function lacquer() {
  const rand=seed(318);
  const map=texture(768,512,g=>{
    const grain=g.createImageData(768,512);
    for(let i=0;i<grain.data.length;i+=4) {
      const v=223+rand()*31;
      grain.data[i]=grain.data[i+1]=grain.data[i+2]=v;
      grain.data[i+3]=255;
    }
    g.putImageData(grain,0,0);
  });
  const mat=metal(0x10383e,.31,.34);
  mat.map=mat.bumpMap=map; mat.bumpScale=.004;
  return mat;
}

// Recesses, contact shadows and the tiny screen-printed legends are at the
// same physical scale as the milled aluminium parts above them.
function silkscreen(scene,m) {
  const map=texture(1536,1050,g=>{
    g.translate(768,525);g.scale(1536/10.38,1050/7.1);
    function recess(x,z,w,d,r) {
      g.save(); g.fillStyle="#081218c9"; g.shadowColor="#000a10d9";
      g.shadowBlur=16;g.shadowOffsetY=3;
      g.beginPath();g.roundRect(x-w/2,z-d/2,w,d,r);g.fill();g.restore();
    }
    recess(recordX,0,6.67,6.67,3.33);
    recess(pivotX,pivotZ,1.58,1.58,.79);
    recess(4.39,2.567,1.09,1.09,.545);
    recess(4.49,.196,.53,2.767,.103);
    recess(2.486,2.567,2.177,1.235,.111);
    recess(4.526,-2.796,.39,.39,.194);
    g.fillStyle="#e0c187";g.textAlign="center";g.textBaseline="middle";
    g.font="600 0.116px Georgia";
    for(const [text,x,z] of [["P I T C H",4.49,1.745],["+ 8",3.838,-.978],["0",3.863,.196],
      ["− 8",3.838,1.382],["33",3.862,1.978],["45",4.926,1.978],["P O W E R",4.526,-2.451]]) g.fillText(text,x,z);
    g.lineWidth=.008;g.strokeStyle="#d9b678ba";
    g.beginPath();g.arc(4.39,2.567,.645,-2.35,-.78);g.stroke();
    g.beginPath();g.roundRect(-5.078,-3.435,10.156,6.87,.237);g.stroke();
  });
  decal(scene,map,0,.288,0,10.38,7.1);
  for(const x of [-4.849,4.849]) for(const z of [-3.191,3.191]) {
    round(scene,m.black,x,.299,z,.079,.027);
    round(scene,m.gold,x,.321,z,.058,.023);
    block(scene,m.black,x,.334,z,.081,.006,.016).rotation.y=x*z*.16;
  }
}

function lettering(g,text,y,size,color="#edcf8c",limit=710) {
  g.textAlign="center"; g.textBaseline="middle";
  g.fillStyle=color; g.font=`600 ${size}px Cinzel, Georgia, serif`;
  g.fillText(text,512,y,limit);
}

function printLabel(map,data) {
  const g=map.image.getContext("2d");
  const inks=["#114c55","#91462e","#273957","#813b50","#394a36","#6b4429"];
  const title=String(data.title||"Moresic");
  let hash=0;
  for(const c of String(data.id||title)) hash=(31*hash+c.charCodeAt(0))>>>0;
  g.fillStyle=data.id?inks[hash%inks.length]:inks[0];
  g.fillRect(0,0,1024,1024);
  const shade=g.createRadialGradient(316,224,66,490,497,637);
  shade.addColorStop(0,"#ffefd32e"); shade.addColorStop(1,"#0006137e");
  g.fillStyle=shade; g.fillRect(0,0,1024,1024);
  const gold="#f6dca0";
  g.strokeStyle=gold;
  for(const [r,w] of [[482,6],[466,2],[425,2],[115,4],[105,1]]) {
    g.lineWidth=w; g.beginPath(); g.arc(512,512,r,0,TAU); g.stroke();
  }
  g.save(); g.translate(512,512);
  for(let i=0;i<140;i++) {
    g.rotate(TAU/140); g.fillStyle=gold;
    g.fillRect(-1,438,2,i%5===0?21:10);
  }
  // The lyre from the pediment, stamped in gold above the spindle.
  g.translate(0,-313); g.scale(.75,.75); g.lineWidth=13;
  for (const side of [-1,1]) {
    g.beginPath();g.moveTo(0,74);
    g.bezierCurveTo(side*140,68,side*30,-51,side*85,-75);g.stroke();
  }
  g.fillRect(-77,-42,154,9);
  for(let i=-2;i<=2;i++)g.fillRect(i*18-2,-35,4,97);
  g.restore();
  lettering(g,"M O R E S I C",340,86);
  g.font="600 68px Cinzel, serif";g.fillStyle=gold;g.fillText("A",253,517);
  g.font="600 48px Georgia, serif";g.fillText("33 ⅓",781,517);
  const artist=String(data.artist||"").toUpperCase();
  lettering(g,title.toUpperCase(),artist?694:718,84,"#fff4df",668);
  if(artist)lettering(g,artist,787,51,gold,530);
  map.needsUpdate=true;
}

// Groove density is filtered by the pixel footprint. The anisotropic bands
// of light stay fixed in the room while the label and physical record spin.
function vinyl(surface) {
  const mat=metal(0x10161c,.73,.51);
  mat.envMapIntensity=.16;
  mat.onBeforeCompile=shader=>{
    shader.vertexShader="varying vec2 discUV; varying vec2 radial;\n"+shader.vertexShader
      .replace("#include <begin_vertex>",`
        #include <begin_vertex>
        discUV=uv*2.-1.;
        radial=(mat3(modelMatrix)*position).xz;`);
    shader.fragmentShader="varying vec2 discUV; varying vec2 radial;\n"+shader.fragmentShader
      .replace("#include <map_fragment>",`
        float r=length(discUV);
        vec2 v=normalize(radial+vec2(.0001));
        float light=abs(dot(v,vec2(.63,.7766)));
        float side=abs(dot(v,vec2(.85,-.5268)));
        float glint=.84*pow(light,41.)+.46*pow(light,8.);
        float blue=pow(side,20.);
        float cut=6.283185*161.*r;
        float phase=atan(discUV.y,discUV.x);
        float detail=1.-smoothstep(.002,.008,fwidth(r));
        float lines=.48+.31*sin(cut+phase)*detail+.21*sin(cut*.49);
        float gap=smoothstep(.19,.39,abs(fract((r-.014)*8.3)-.5));
        float edge=smoothstep(.932,.953,r);
        float audio=smoothstep(.39,.42,r)*(1.-edge);
        float textureLine=audio*(.48+.52*lines)*(.8+.2*gap)+(1.-audio)*.50;
        textureLine+=.12*sin(phase*2.+r*5.)*audio;
        float groove=1.-smoothstep(.0,.047,abs(fract((r-.04)*8.88)-.44));
        vec3 tint=vec3(.005,.006,.008)+vec3(.24,.26,.29)*glint*textureLine;
        tint+=vec3(.034,.052,.066)*blue*textureLine;
        tint*=1.-.72*groove*audio;
        tint*=1.-.49*smoothstep(.944,.948,r)+.37*smoothstep(.97,.98,r);
        tint+=vec3(.039)*smoothstep(.989,.994,r);
        diffuseColor.rgb=tint;`);
  };
  const face=mesh(surface,new THREE.CircleGeometry(3.065,160),mat,0,.624,0);
  face.rotation.x=-half; face.castShadow=false;
}

function platter(scene,m) {
  const {black,gold,silver}=m;
  round(scene,black,recordX,.316,0,3.331,.073);
  trim(scene,gold,recordX,.334,0,3.318,.018);
  const spindle=new THREE.Group();
  spindle.position.x=recordX; scene.add(spindle);
  round(spindle,silver,0,.423,0,3.256,.151);
  trim(spindle,black,0,.416,0,3.258,.018);
  round(spindle,black,0,.522,0,3.249,.062);
  trim(spindle,silver,0,.551,0,3.227,.022);
  const marks=new THREE.InstancedMesh(cube,metal(0xa4a9ac,.36,.91),180);
  const o=new THREE.Object3D();
  for(let i=0;i<marks.count;i++) {
    const a=TAU*i/marks.count;
    o.position.set(3.144*Math.sin(a),.551,3.144*Math.cos(a));
    o.scale.set(.039,.015,i%5===0?.119:.074);
    o.rotation.y=a; o.updateMatrix(); marks.setMatrixAt(i,o.matrix);
  }
  spindle.add(marks);
  round(spindle,black,0,.573,0,3.071,.09);
  vinyl(spindle);
  const label=texture(1024,1024,()=>{});
  const paper=new THREE.MeshStandardMaterial({map:label,roughness:.84,emissiveMap:label,emissive:0xffffff,emissiveIntensity:.15});
  const center=mesh(spindle,new THREE.CircleGeometry(1.044,96),paper,0,.63,0);
  center.rotation.x=-half; center.castShadow=false;
  trim(spindle,black,0,.621,0,1.075,.015);
  round(scene,gold,recordX,.654,0,.154,.046);
  round(scene,silver,recordX,.717,0,.073,.112);
  mesh(scene,new THREE.SphereGeometry(.073,20,10),silver,recordX,.771,0).scale.y=.56;
  return {label,spindle};
}

function pickup(scene,m) {
  const {black,gold,silver,enamel}=m;
  round(scene,black,pivotX,.347,pivotZ,.787,.158);
  round(scene,silver,pivotX,.449,pivotZ,.704,.122);
  round(scene,black,pivotX,.522,pivotZ,.625,.112);
  trim(scene,gold,pivotX,.57,pivotZ,.57,.028);
  round(scene,gold,pivotX,.717,pivotZ,.439,.329);
  round(scene,black,pivotX,.873,pivotZ,.452,.097);
  // Damped lift, cue lever and the separate arm rest.
  round(scene,black,3.13,.483,-.698,.227,.373);
  round(scene,gold,3.13,.687,-.698,.19,.073);
  round(scene,silver,3.13,.787,-.698,.093,.138);
  block(scene,black,2.822,.845,-.748,.868,.09,.143).rotation.y=-.375;
  block(scene,silver,3.428,.731,-.636,.704,.061,.051).rotation.y=-.34;
  round(scene,black,3.785,.781,-.513,.071,.197);
  round(scene,black,3.051,.542,.427,.146,.508);
  round(scene,silver,3.051,.872,.427,.09,.231);
  block(scene,black,3.051,1,.427,.396,.117,.208);
  for(const side of [-1,1]) block(scene,black,3.051+side*.159,1.1,.427,.065,.213,.204);
  const arm=new THREE.Group();
  arm.position.set(pivotX,0,pivotZ);
  scene.add(arm);
  // Counterweight and calibration rings.
  const axial=(mat,z,r,length)=>{
    const c=round(arm,mat,0,1.136,z,r,length);
    c.rotation.x=half; return c;
  };
  axial(silver,-.584,.108,1.66);
  axial(black,-.874,.314,.813);
  axial(silver,-1.007,.338,.447);
  for(const z of [-1.256,-.772,-.637]) axial(gold,z,.337,.048);
  for(let i=0;i<6;i++) axial(black,-1.19+i*.069,.341,.014);
  round(arm,silver,0,1.032,0,.372,.345);
  round(arm,black,0,1.267,0,.308,.154);
  round(arm,gold,0,1.353,0,.217,.063);
  round(arm,black,0,1.393,0,.171,.037);
  block(arm,gold,0,1.415,0,.183,.018,.019);
  for(const s of [-1,1]) {
    round(arm,black,s*.359,1.134,0,.218,.189).rotation.z=half;
    round(arm,gold,s*.466,1.134,0,.162,.035).rotation.z=half;
  }
  const path=new THREE.CatmullRomCurve3([vec(0,1.142,.08),vec(0,1.127,1.28),
    vec(-.209,1.091,2.27),vec(-.12,1.039,3.24),vec(-.067,1.006,3.635)]);
  const tube=new THREE.TubeGeometry(path,48,.075,16,false);
  mesh(arm,tube,silver,0,0,0);
  axial(gold,.445,.121,.176);
  const head=new THREE.Group();
  head.position.set(0,0,armLength); head.rotation.y=.14; arm.add(head);
  for(const [z,r,d,mat] of [[-.67,.098,.067,gold],[-.531,.127,.234,black],[-.421,.129,.049,gold]]) {
    round(head,mat,0,1.015,z,r,d).rotation.x=half;
  }
  slab(head,enamel,0,.996,-.083,.427,.172,.708,.088,.028);
  slab(head,gold,0,.927,-.083,.436,.045,.719,.088,.014);
  block(head,black,0,.837,-.034,.311,.166,.404);
  block(head,m.red,0,.745,.016,.231,.06,.223);
  mesh(head,new THREE.ConeGeometry(.027,.093,10),silver,0,.674,.032).rotation.z=Math.PI;
  for(const s of [-1,1]) {
    round(head,silver,s*.114,1.089,-.207,.044,.022);
    block(head,black,s*.114,1.102,-.207,.063,.009,.012).rotation.y=.59*s;
  }
  block(head,gold,0,1.088,.083,.188,.015,.029);
  block(head,silver,.294,1.069,-.051,.303,.039,.065).rotation.z=.16;
  block(head,black,.522,1.124,-.051,.209,.049,.107).rotation.z=.28;
  for(const s of [-1,1]) {
    const wire=new THREE.CatmullRomCurve3([vec(s*.036,.99,-.483),vec(s*.13,.883,-.34),
      vec(s*.104,.797,-.25),vec(s*.086,.811,-.2)]);
    mesh(head,new THREE.TubeGeometry(wire,12,.012,5,false),s>0?m.red:m.black,0,0,0);
  }
  return arm;
}

function faceplate(scene,m) {
  const {black,gold,silver}=m;
  const signature=texture(1024,256,g=>{
    lettering(g,"M O R E S I C",75,133,"#efd391",972);
    lettering(g,"S T E R E O   •   3 3   ⅓",199,53,"#efd391");
  });
  decal(scene,signature,1.705,.292,-2.92,2.14,.537);
  // Precision speed adjuster with an etched scale and a brass slider.
  slab(scene,black,4.49,.298,.196,.478,.064,2.697,.08,.018);
  block(scene,silver,4.49,.333,.196,.054,.011,2.43);
  const scale=texture(96,512,g=>{
    g.fillStyle="#e4d2b6";
    for(let i=0;i<25;i++)g.fillRect(i%6?54:13,i*21,39,3);
    g.fillRect(13,251,83,4);
  });
  decal(scene,scale,4.051,.298,.196,.282,2.365);
  slab(scene,gold,4.49,.396,.196,.595,.168,.216,.05,.024);
  block(scene,black,4.49,.485,.196,.442,.009,.033);
  // Bright enamel lamp and knurled selector.
  round(scene,black,4.39,.333,2.567,.535,.128);
  round(scene,silver,4.39,.451,2.567,.44,.232);
  trim(scene,gold,4.39,.577,2.567,.405,.035);
  round(scene,black,4.39,.588,2.567,.372,.026);
  block(scene,gold,4.39,.61,2.343,.042,.014,.199);
  for(let i=0;i<2;i++)round(scene,i?gold:black,4.526,.354+i*.066,-2.796,i?.148:.19,.106);
  const lamp=new THREE.MeshStandardMaterial({color:0xf8d890,emissive:0xffaf37});
  round(scene,lamp,4.526,.482,-2.796,.099,.044);
  const x=2.486,z=2.567;
  slab(scene,black,x,.321,z,2.14,.11,1.194,.101,.025);
  slab(scene,gold,x,.38,z,2.017,.041,1.066,.072,.011);
  const meter=texture(768,384,g=>{
    const grad=g.createLinearGradient(0,0,0,384);
    grad.addColorStop(0,"#966f3a");grad.addColorStop(.19,"#ffe6b1");grad.addColorStop(1,"#dcb778");
    g.fillStyle=grad;g.fillRect(0,0,768,384);g.translate(384,371);
    for(let i=0;i<=42;i++) {
      g.save();g.rotate((i/42-.5)*2);
      g.fillStyle=i>31?"#9d331f":"#231a13";
      g.fillRect(-3,-333,6,i%6===0?55:28);g.restore();
    }
    g.font="bold 54px Georgia";g.textAlign="center";g.fillStyle="#422e1d";g.fillText("VU",0,-163);
    g.font="bold 32px Georgia";g.fillText("−20     −10       −5         0        +3",0,-88);
    g.setTransform(1,0,0,1,0,0);
    const glare=g.createLinearGradient(120,0,665,246);
    glare.addColorStop(0,"#fff4");glare.addColorStop(.44,"#fff1");
    glare.addColorStop(.45,"#fff0");glare.addColorStop(1,"#fbd8b017");
    g.fillStyle=glare;g.fillRect(0,0,768,384);
    g.shadowColor="#35180fc7";g.shadowBlur=36;g.lineWidth=22;g.strokeStyle="#553f29";g.strokeRect(-5,-6,778,396);
  });
  decal(scene,meter,x,.408,z,1.928,.954);
  const needle=new THREE.Group();
  needle.position.set(x,.419,z+.413);scene.add(needle);
  block(needle,m.red,0,0,-.381,.021,.019,.798).castShadow=false;
  round(needle,black,0,.022,0,.059,.034).castShadow=false;
  return {lamp,needle};
}

export function turntable(p) {
  const {scene,camera}=p;
  const m={gold:metal(0xe9b969),silver:metal(0xd5d7d9,.21,.93),black:metal(0x171c21,.46,.41),
    enamel:lacquer(),red:metal(0xa42e20,.44,.18)};
  scene.environment=studio();
  const shadow=texture(1024,768,g=>{
    g.shadowColor="#160e08ab";g.shadowBlur=42;g.shadowOffsetY=18;
    g.fillStyle="#19160ce0";g.beginPath();g.roundRect(81,82,862,589,41);g.fill();
  });
  decal(scene,shadow,0,-.641,0,12.46,9.37);
  for(const x of [-4.44,4.44])for(const z of [-2.96,2.96]) {
    round(scene,m.black,x,-.497,z,.427,.276);
    trim(scene,m.gold,x,-.448,z,.414,.025);
  }
  slab(scene,m.black,0,-.348,0,10.35,.178,7.066,.384,.048);
  slab(scene,m.gold,0,-.249,0,10.543,.094,7.222,.369,.031);
  slab(scene,walnut(),0,-.014,0,10.61,.434,7.318,.361,.064);
  slab(scene,m.gold,0,.194,0,10.46,.072,7.173,.322,.021);
  slab(scene,m.enamel,0,.237,0,10.382,.094,7.098,.312,.038);
  silkscreen(scene,m);
  const {label,spindle}=platter(scene,m),arm=pickup(scene,m),{lamp,needle}=faceplate(scene,m);
  const key=new THREE.DirectionalLight(0xffedd2,3.1);
  key.position.set(-3.67,8.4,-3.54);key.castShadow=true;
  key.shadow.mapSize.set(1024,1024);
  key.shadow.normalBias=.012;key.shadow.bias=-.00027;key.shadow.radius=3;
  Object.assign(key.shadow.camera,{left:-6.4,right:6.4,top:6.4,bottom:-6.4,near:.4,far:21});
  const bounce=new THREE.HemisphereLight(0xe9f2ff,0xe8c5aa,1.18);
  const front=new THREE.DirectionalLight(0xffd39f,1.3);
  front.position.set(5.4,2.37,4.96);
  scene.add(key,bounce,front);
  p.apply=()=>{
    const night=p.look==="night";
    key.intensity=night?2.21:3.16; bounce.intensity=night?.76:1.21;
    front.intensity=night?1.08:1.35;
    scene.environmentIntensity=night?.86:1.07;
    p.gl.toneMappingExposure=night?.94:1;
  };
  camera.fov=18;
  camera.position.set(-2.21,19.43,17.1);
  camera.lookAt(0,.183,0); camera.updateMatrixWorld();
  p.frame=(w,h)=>{
    camera.clearViewOffset(); camera.zoom=1; camera.updateProjectionMatrix();
    // Fit the projected footprint, including the raised arm counterweight.
    const b=new THREE.Box3();
    for(const x of [-5.32,5.32]) for(const z of [-3.66,3.66]) for(const y of [-.58,.32])
      b.expandByPoint(vec(x,y,z).project(camera));
    b.expandByPoint(vec(4.3,1.55,-3.09).project(camera));
    const size=b.getSize(vec()),center=b.getCenter(vec());
    camera.zoom=Math.min(1.891/size.x,1.82/size.y);
    camera.setViewOffset(w,h,center.x*w*camera.zoom*.5,-center.y*h*camera.zoom*.5,w,h);
  };
  const d=Math.hypot(recordX-pivotX,pivotZ);
  const toCenter=Math.atan2(recordX-pivotX,-pivotZ);
  const state={id:"",title:"",artist:"",progress:0,playing:false};
  let angle=null,target=0,shadowAngle=null,printed=false;
  function write() {printLabel(label,state);printed=true;}
  p.record=data=>{
    const changed=!printed || ["id","title","artist"].some(k=>k in data && state[k]!==data[k]);
    const playChanged="playing" in data && !!data.playing!==state.playing;
    if(playChanged)p.last=0;
    if(changed) {
      for(const k of ["id","title","artist"])if(k in data)state[k]=data[k];
      spindle.rotation.y=0;write();
    }
    if("playing" in data)state.playing=!!data.playing;
    const progress=Number.isFinite(data.progress)?clamp(data.progress):state.progress;
    if (!changed && !playChanged && progress===state.progress)return;
    state.progress=progress;
    const r=THREE.MathUtils.lerp(2.907,1.295,progress);
    target=toCenter+Math.acos((d*d+armLength*armLength-r*r)/(2*d*armLength));
    if(changed || angle===null)angle=target;
    p.invalidate();
  };
  document.fonts.load("600 48px Cinzel").then(()=>{write();p.invalidate();}).catch(()=>{});
  p.continuous=()=>state.playing || Math.abs(target-angle)>.0001;
  p.move=(_,motion,dt)=>{
    if(motion && state.playing)spindle.rotation.y=(spindle.rotation.y-dt*TAU*5/9)%TAU;
    const slewing=motion && Math.abs(target-angle)>.0001;
    angle=slewing ? THREE.MathUtils.lerp(angle,target,1-Math.exp(-dt*9)):target;
    arm.rotation.y=angle;
    if(shadowAngle===null || Math.abs(shadowAngle-angle)>.008) {
      p.gl.shadowMap.needsUpdate=true;shadowAngle=angle;
    }
    lamp.emissiveIntensity=state.playing?2.17:.14;
    needle.rotation.y=.88-(state.playing&&motion?p.beat*1.69:0);
  };
}
