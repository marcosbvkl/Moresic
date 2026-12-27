/* The sea and distant headlands share the same horizon, including when the
   camera is shifted sideways to leave space for the cover text. */
import * as THREE from "three";

const clamp = THREE.MathUtils.clamp;
const skies = [
  // Hour | sky, horizon, glow, water, sun, skylight | key, fill, elevation, night
  [0,    0x060d23,0x526589,0xa8ceff,0x032334,0xa8cbff,0x9ab1e8, 1.45,.75,.27,1],
  [5,    0x182749,0xbb8291,0xf8978e,0x12374f,0xe5c4db,0xa7c0ea, 1.7,.82,.11,.62],
  [6.5,  0x4d79a2,0xffab89,0xffb978,0x08516b,0xffbc8b,0xb9ccdf, 3.9,1.32,.094,0],
  [9,    0x2d77ad,0xd6e9e9,0xffe9bd,0x006081,0xffe8bd,0xc9e1ff, 4,1.55,.3,0],
  [12,   0x18629e,0xc3e3eb,0xfff5d8,0x005c79,0xfff0d3,0xc6dbf8, 4.1,1.7,.36,0],
  [15,   0x357eae,0xffe2be,0xffd596,0x005976,0xffdfab,0xbfd8ee, 4,1.6,.274,0],
  [17.5, 0x50799f,0xffb971,0xffac54,0x004863,0xffbf77,0xbacde8, 4.68,1.55,.135,0],
  [19,   0x414d80,0xff8267,0xff9e4e,0x0a354e,0xffae69,0xb9bad8, 4.2,1.2,.07,.04],
  [20.5, 0x1a2548,0xaa6c84,0xffb482,0x102e45,0xf6b6a8,0x98a7df, 2.2,.87,.11,.68],
  [22,   0x08142e,0x536c91,0xb9dcff,0x052538,0xa4c8ff,0x99b6ef, 1.5,.8,.24,1],
  [24,   0x060d23,0x526589,0xa8ceff,0x032334,0xa8cbff,0x9ab1e8, 1.45,.75,.27,1]
];

export function daylight(hour) {
  const h = ((hour % 24) + 24) % 24;
  const i = Math.max(1, skies.findIndex(row => row[0] >= h));
  const a = skies[i - 1], b = skies[i], f = (h - a[0]) / (b[0] - a[0]);
  const value = j => THREE.MathUtils.lerp(a[j], b[j], f);
  const color = j => new THREE.Color(a[j]).lerp(new THREE.Color(b[j]), f);
  // The sky shader grades its colours in display space. The stone uses linear light.
  const sky = j => color(j).convertLinearToSRGB();
  return { top: sky(1), low: sky(2), glow: sky(3), sea: sky(4), sun: color(5),
    shade: color(6), power: value(7), fill: value(8), elevation: value(9), night: value(10) };
}

export function seed(value) {
  return () => ((value = Math.imul(value, 1664525) + 1013904223 | 0) >>> 0) / 4294967296;
}

// The five octaves of cloud density and the three coast profiles do not
// change with the clock. Bake them once instead of resampling every octave
// for each sky pixel, particularly important for software WebGL.
function weather() {
  const rand = seed(2502), random = new Uint8Array(256*256*4);
  for(let i=0;i<random.length;i++) random[i]=rand()*256;
  const value = (x,y,mask) => random[((y&mask)*256+(x&mask))*4];
  function sample(x,y,m=255) {
    const i=Math.floor(x), j=Math.floor(y), u=x-i, v=y-j;
    return (value(i,j,m)*(1-u)+value(i+1,j,m)*u)*(1-v) +
      (value(i,j+1,m)*(1-u)+value(i+1,j+1,m)*u)*v;
  }
  const vapour = new Uint8Array(512*512);
  for(let i=0;i<vapour.length;i++) {
    const x=(i%512)/32, y=(i>>9)/32;
    vapour[i]=sample(x,y,15)*.51+sample(x*2+13,y*2+13,31)*.25+
      sample(x*4+9,y*4+9,63)*.135+sample(x*8+3,y*8+3,127)*.07+
      sample(x*16+1,y*16+1)*.035;
  }
  const relief = new Uint8Array(4096*4);
  for(let i=0;i<4096;i++) for(let k=1;k<=3;k++) {
    const x=(i/512-4)*2.7+k*7.22, y=k*34.3;
    relief[i*4+k-1]=sample(x,y)*.51+sample(x*3.8+73,y*3.8+73)*.25+
      sample(x*11.7,y*11.7)*.135+sample(x*36.8,y*36.8)*.07+
      sample(x*115,y*115)*.035;
  }
  function texture(data,w,h,format=THREE.RGBAFormat) {
    const t=new THREE.DataTexture(data,w,h,format);
    t.wrapS=t.wrapT=THREE.RepeatWrapping;
    t.magFilter=THREE.LinearFilter;
    t.minFilter=THREE.LinearMipmapLinearFilter;
    t.generateMipmaps=t.needsUpdate=true;
    return {value:t};
  }
  return {noiseMap:texture(random,256,256),cloudMap:texture(vapour,512,512,THREE.RedFormat),
    hillMap:texture(relief,4096,1)};
}

// A periodic spectrum of crossed ripples. The four channels contain two
// independent slope fields, so shorter waves can travel at different speeds.
// Mip filtering integrates distant ripples across a pixel before shading.
function rippleMap() {
  const n=128, data=new Uint8Array(n*n*4), field=new Float32Array(data.length);
  const cosine=Float32Array.from({length:n},(_,i)=>Math.cos(i*2*Math.PI/n));
  const rand=seed(345);
  for(let bank=0;bank<4;bank+=2) {
    for(let w=0;w<24;w++) {
      const angle=(rand()+rand()-1)*1.16+bank*.193;
      const frequency=3+19*Math.pow(w/23,1.8), phase=Math.floor(n*rand());
      const kx=Math.round(Math.sin(angle)*frequency), kz=Math.round(Math.cos(angle)*frequency);
      const a=(.58+rand()*.7)*.061/frequency;
      for(let z=0;z<n;z++)for(let x=0;x<n;x++) {
        const slope=a*cosine[(kx*x+kz*z+phase)&(n-1)], j=4*(z*n+x)+bank;
        field[j]+=slope*kx; field[j+1]+=slope*kz;
      }
    }
  }
  for(let i=0;i<data.length;i++)data[i]=clamp((field[i]+.5)*255,0,255);
  const map=new THREE.DataTexture(data,n,n);
  map.wrapS=map.wrapT=THREE.RepeatWrapping;
  map.magFilter=THREE.LinearFilter;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.anisotropy=4;
  map.generateMipmaps=map.needsUpdate=true;
  return {value:map};
}

const uniforms = `
uniform sampler2D noiseMap, cloudMap, hillMap;
uniform vec3 top, low, glow, sea;
uniform vec2 quay[3], vessel;
uniform float sunX, elevation, aspect, horizon, time, night, sailSize;
float grain(vec2 q) { return texture2D(noiseMap, (q + .5) / 256.).x; }
float field(vec2 q) { return texture2D(cloudMap,q/16.).r; }
`;

// Project an evenly spaced grid onto the sea plane. One unit is the height
// of the eye over the water. Displace the surface in all three dimensions,
// tapering the geometry into the distance where the pixel shader takes over.
const tide = `
uniform float sunX, aspect, horizon, time;
varying vec2 ocean;
varying vec3 slope;
void swell(vec2 axis, float k, float height, float phase, float fade, inout vec3 delta) {
  float a=dot(ocean,axis)*k+time*sqrt(k*.97)+phase;
  float h=height*fade;
  float dx=h*cos(a);
  delta+=vec3(-axis.x*dx*.54,h*sin(a),-axis.y*dx*.54);
  slope.xy+=axis*k*dx;
  slope.z+=h*sin(a);
}
void main() {
  // Extend the last row behind the sky. MSAA tests coverage at subpixel
  // positions while the sky discards fragments at pixel centres.
  float dip=(1.-uv.y)*(horizon+.054)-.008;
  float side=(uv.x*1.04-.02-sunX)*aspect;
  float z=1./max(.001,dip*.58);
  ocean=vec2(side*.58,1.)*z;
  slope=vec3(0.);
  vec3 delta=vec3(0.);
  float visible=smoothstep(.073,.278,dip);
  swell(vec2(-.248,.969),  6.6,.0056, 1.4,visible,delta);
  swell(vec2( .382,.924),  8.8,.0053, 4.6,visible,delta);
  swell(vec2( .059,.998), 12.1,.0038, 2.5,visible,delta);
  swell(vec2(-.529,.849), 17.9,.0022,  .9,visible,delta);
  swell(vec2( .662,.749), 23.5,.0017, 3.8,visible,delta);
  vec3 world=vec3(ocean.x,-dip*.58*z,ocean.y)+delta;
  vec2 ndc=vec2(sunX,horizon)+world.xy/(world.z*.58*vec2(aspect,1.));
  gl_Position=vec4(ndc*2.-1.,.998,1.)*world.z;
}`;

const water = uniforms + `
uniform sampler2D ripples;
varying vec2 ocean;
varying vec3 slope;
float edgeDistance(vec2 p,vec2 a,vec2 b) {
  vec2 d=b-a;
  return length(p-a-d*clamp(dot(p-a,d)/max(.00001,dot(d,d)),0.,1.));
}
void main() {
  vec3 eye=vec3(ocean.x,slope.z-1.,ocean.y);
  vec2 p=eye.xy/(eye.z*.58);
  float depth=max(.0001,-p.y);
  float chop=smoothstep(.005,.14,depth);
  float noon=smoothstep(.12,.34,elevation)*(1.-night);
  // A wind ripple becomes sub-pixel near the horizon. Soften perspective
  // there to keep a band of low-amplitude, visible glints at a distance.
  vec2 st=vec2(p.x,1.35)/(depth+.088);
  vec2 ripple=texture2D(ripples,st*.247+time*vec2(-.019,.042)).rg-.5;
  st+=ripple*.076;
  vec2 small=texture2D(ripples,st*.72+time*vec2(.027,.052)).ba-.5;
  vec2 capillary=texture2D(ripples,st*1.72+time*vec2(-.041,.081)).rg-.5;
  vec2 wind=texture2D(noiseMap,vec2(p.x*39.,depth*193.+time*.87)/256.).gb-.5;
  vec2 grad=slope.xy+ripple*.284+small*(.16+.116*chop)+capillary*.166*chop+wind*.036;
  float w=grad.y;
  vec3 N=normalize(vec3(-grad.x,1.,-grad.y));
  vec3 ray=normalize(eye);
  vec3 R=reflect(ray,N);
  float angle=max(.015,-dot(N,ray));
  float fresnel=.02+.98*pow(1.-angle,4.7);

  // Underwater colour falls from turquoise over sunlit sand to cobalt.
  // Refract the visible seabed according to the local normal.
  vec2 seabed=st*.76+grad*.31;
  float shoal=field(seabed*.69+field(seabed*.41)*1.92);
  float shallows=chop*smoothstep(.28,.77,shoal)*smoothstep(.14,.41,depth);
  vec3 deep=sea*vec3(.34,.85,1.08);
  vec3 turquoise=sea*vec3(.55,1.61,1.24)+vec3(.008,.092,.071)*(1.-night);
  vec3 below=mix(deep,turquoise,shallows);
  float crest=smoothstep(-.09,.139,-w+slope.z*4.1);
  below*=.72+.45*crest;
  below+=vec3(.007,.121,.078)*chop*crest*(1.-night*.84);
  float lace=field(seabed*6.+time*.088)+field(seabed*10.-time*.051);
  below+=turquoise*.38*shallows*exp(-abs(lace-.87)*16.);

  // Reflect the horizon and sky in each facet. Reflections of the shaded
  // slopes appear on the far side of the bay under the headlands.
  float edge=max(.0,R.y);
  float headland=smoothstep(.16,.9,abs(R.x)*2.);
  float slopeMask=headland*(1.-smoothstep(.015,.1,edge));
  vec3 upper=mix(top,vec3(.048,.269,.397),.47*(1.-night));
  vec3 reflected=mix(mix(low,upper,.57),upper,smoothstep(.015,.25,edge));
  reflected=mix(reflected,sea*.68,.84*slopeMask);
  vec3 base=mix(below,reflected,.66*fresnel);
  base+=upper*chop*(.037+.46*smoothstep(.037,.183,-w));
  base=mix(base,deep*.85,smoothstep(.018,.11,-R.y)*.72);
  base+=sea*vec3(.05,.34,.18)*slope.z*16.*chop;

  // Broad light scatters below a much narrower mirrored disc. As the sun
  // climbs, the brightest facets shift naturally toward the viewer.
  vec3 light=normalize(vec3(0.,elevation*.58,1.));
  vec2 dist=R.xy-light.xy;
  // Integrate the sun disc over a pixel's range of reflected directions.
  // Narrow highlights spread across neighbouring facets instead of popping
  // on and off as a wave crest travels through a single pixel.
  float rough=.033+.024*depth;
  vec2 footprint=min(fwidth(dist),vec2(.22));
  vec2 variance=vec2(rough*rough)+.19*footprint*footprint;
  float glitter=exp(-dot(dist,dist/variance))*rough*rough*inversesqrt(variance.x*variance.y);
  float line=abs(R.x);
  float halo=exp(-line*9.8-abs(dist.y)*4.4);
  float band=exp(-line*21.1-abs(dist.y)*9.1);
  float trail=exp(-line/(.037+depth*.25));
  float foam=smoothstep(.072,.172,w+small.x*.144+capillary.y*.185);
  vec3 warm=mix(glow,vec3(1.,.98,.91),.37);
  float sunlight=(1.-night*.57)*(1.-noon*.14);
  float sparkle=.33+.67*smoothstep(.003,.097,depth);
  base=mix(base,glow,halo*.57*sunlight);
  base+=warm*(glitter*1.64+band*.47+halo*.32)*sunlight*sparkle;
  base+=warm*foam*(trail*1.85+.032)*sunlight;
  base+=glow*exp(-line*7.2-abs(R.y)*6.1)*.16*sunlight;

  // The shore, the boat and their reflections remain registered to the
  // projected waterline through every camera movement and aspect change.
  if(p.x>quay[0].x-.31 && p.y<-.14) {
    float shore=min(edgeDistance(p,quay[0],quay[1]),edgeDistance(p,quay[1],quay[2]));
    float surf=shore+.071*w+.005*sin(time*1.91+p.y*47.+p.x*21.);
    float wash=field(st*2.17+vec2(.11,.25)*time)+small.x*.26+capillary.y*.27;
    float foam=smoothstep(.31,.55,wash)*exp(-max(0.,surf)*31.);
    foam*=.63+.39*sin(surf*172.-time*2.39+ripple.y*2.);
    base=mix(base,sea*.39,exp(-shore*8.)*.85);
    base+=warm*smoothstep(.03,.135,w)*exp(-shore*17.)*.63;
    base+=mix(vec3(.79,.96,.99),glow,.14)*foam*(1.12-night*.66);
  }
  if(depth<.24) {
    float head=smoothstep(.43,.83,abs(p.x+.017));
    float cape=1.-smoothstep(.081,.156,abs(p.x+.392+.046*grad.x));
    float edge=mix(.026,.062,head);
    float damp=exp(-max(0.,depth-edge)*22.)*(1.-smoothstep(.19,.24,depth));
    float patterns=ripple.x+wind.x*.29+small.x;
    float landShadow=max(head,cape);
    float drift=clamp(.65+.61*patterns+grad.y,.24,1.);
    base=mix(base,sea*.51,landShadow*drift*damp);
    float towns=cape+head*smoothstep(.26,.78,field(vec2(p.x*16.,3.)));
    float lights=smoothstep(.026,.39,patterns);
    vec3 harbour=mix(warm,vec3(1.,.61,.23),night);
    base+=harbour*lights*damp*towns*(.106+.64*night);
  }
  vec2 q=(p-vessel)/sailSize;
  if(abs(q.x)<.19 && q.y<.023 && q.y>-.125) {
    float shadow=length(vec2(q.x,q.y*8.67));
    float taper=max(0.,1.+q.y*9.);
    float feather=.027*grad.x+.042*small.x+.09*ripple.x;
    float sail=1.-smoothstep(.016*taper,.032*taper+.008,abs(q.x+feather));
    vec3 reflectedSail=mix(vec3(.95,.88,.73),top,.9*night);
    base=mix(base,reflectedSail,taper*sail*.61*step(q.y,.0));
    base=mix(base,sea*.19,(1.-smoothstep(.016,.069,shadow))*.89);
    float aft=.039-q.x;
    float debris=abs(wind.x*.36+small.y+ripple.x);
    float wakeLine=abs(abs(q.y+feather*.093)-.086*aft);
    float wash=(.23+smoothstep(.05,.241,debris))*exp(-wakeLine*322.);
    float wake=wash*(1.-smoothstep(.058,.225,aft))*step(-.002,aft);
    base+=mix(vec3(.87,.96,1.),low,.23)*wake*(1.-night*.57);
  }
  vec3 haze=mix(top,low,.57)+glow*exp(-abs(p.x)*5.)*.39;
  base=mix(base,haze,.93*exp(-depth*47.)*(1.-.51*headland));
  gl_FragColor=vec4(base,1.);
}`;

const skyShader = uniforms + `
varying vec2 at;
vec3 sky(vec2 p) {
  float y=p.y,d=distance(p, vec2(0., elevation));
  float sunset=(1.-smoothstep(.09,.31,elevation))*(1.-night);
  float scatter=exp(-d*3.63);
  vec3 tint=mix(low,vec3(1.,.489,.272),sunset*.27);
  vec3 upper=mix(top,vec3(.126,.31,.54),sunset*.41);
  vec3 zenith=mix(upper,upper*vec3(.84,.825,1.),smoothstep(.25,.59,y));
  vec3 c=mix(tint,zenith,smoothstep(-.11,.57,y));
  c=mix(c,glow,scatter*(.36+sunset*.44));

  // Sky perspective compresses the clouds toward the horizon. Distinct
  // altitudes drift at different speeds, with warm rims facing the sun.
  vec2 q=vec2(p.x*2.27-time*.0097,y*7.4)/(y+.46);
  vec2 twist=vec2(field(q*.58),field(q*.69+4.))-.5;
  q+=twist*1.46;
  vec2 sunward=vec2(-p.x*.56,elevation-y+.001)/max(.02,d);
  float n=field(q);
  float v=field(q*2.81+2.7);
  float fibrils=field(q*6.48+time*.005);
  float fine=field(q*18.75);
  float density=n*.57+v*.24+fibrils*.126+fine*.064;
  float face=field(q+sunward*.13)*.58+field(q*2.81+2.7+sunward*.163)*.24;
  float thick=smoothstep(.435,.687,density);
  float pile=smoothstep(.47,.59,density);
  float shade=smoothstep(.39,.56,face);
  float fluff=smoothstep(.389,.61,density);
  vec3 sunwardColor=mix(vec3(1.),glow,.54*sunset);
  vec3 shadeColor=mix(upper,low,.32);
  vec3 vapor=mix(sunwardColor,shadeColor,.78*shade+.19*thick);
  vapor+=glow*(.42*fluff*(1.-shade)+.08)*sunset;
  float mass=(.25*thick+.54*pile+.15*fluff)*smoothstep(.008,.18,y);
  c=mix(c,vapor,mass*(1.-.91*night));
  float wisp=field(vec2(p.x*.98-time*.006,12.*y+.3*twist.y)+3.4);
  c=mix(c,sunwardColor,smoothstep(.512,.77,wisp)*.38*(1.-night)*smoothstep(.045,.28,y));

  c+=glow*scatter*(.21+.15*sunset)*(1.-night*.41);
  vec3 halo=mix(glow,vec3(1.,.97,.8),.32);
  c+=halo*(.26*exp(-d*8.)+.49*exp(-d*24.))*(1.-night*.57);
  c=mix(c,vec3(1.,.93,.75),.48*exp(-d*6.)*(1.-night));
  float radius=mix(.032,.029,night);
  float blur=max(.0017,.85*fwidth(d));
  float disc=1.-smoothstep(radius-blur,radius+blur,d);
  vec3 moon=vec3(.93,.967,1.)*(.83+field(p*70.)*.28);
  c=mix(c,mix(vec3(1.18,1.14,1.),moon,night),disc);
  if(night>.0) {
    vec2 g=p*112.;
    vec3 star=textureLod(noiseMap,(floor(g)+.5)/256.,0.).rgb;
    float sparkle=1.-smoothstep(.012,.24,length(fract(g)-.26-star.yz*.48));
    c+=smoothstep(.975,1.,star.x)*night*sparkle*(.62+.17*sin(time+star.y*732.))
      *smoothstep(.03,.2,y)*smoothstep(.04,.16,d);
  }
  return c;
}
vec3 cliff(vec3 tint, vec2 p, float height, float waterline, float k) {
  float x=p.x, above=p.y+waterline;
  float f=clamp(above/max(height,.001),.0,1.);
  float warp=field(vec2(x*18.,above*28.)+k*1.17);
  float roll=x+sign(x)*above*.27+.041*(warp-.53);
  float n=field(vec2(roll*9.,above*11.)+k*3.);
  vec2 stratum=vec2(roll*38.+n*1.67,above*49.+k*13.);
  float rock=field(stratum);
  float grass=field(stratum*4.72);
  float face=field(vec2(roll*69.+n*4.,above*52.));
  float ridge=smoothstep(.26,.75,.49*face+.31*n+.2*rock);
  float mist=exp(-abs(x)*2.5);
  float light=(.02+.91*ridge)*smoothstep(.298,.871,n*.43+rock*.33+grass*.24);
  float crag=smoothstep(.48,.68,face*.54+rock*.27+n*.19);
  float peak=smoothstep(.78,.99,f);
  float strand=1.-smoothstep(.0,.017,above);
  vec3 soil=mix(tint,vec3(.24,.215,.198)*(1.-.75*night),crag*.32);
  vec3 land=soil*(.67+rock*.4+grass*.21)+glow*light*(.31+mist*.21)*(1.-night*.74);
  vec3 air=mix(low,top,.48);
  float mistBank=(.17+.18*grass)*(1.-smoothstep(.0,.097,above));
  land=mix(land,air,mistBank*(1.0-.21*strand)+mist*.29+.071);
  land+=low*(.039+.078*light)*peak;
  land*=.89+.11*smoothstep(.001,.009,above);
  float mistDepth=1.-smoothstep(1.,3.,k);
  land=mix(land,mix(low,glow,.28),mistDepth*(.26+mist*.31));
  return land;
}
vec3 coast(vec3 c, vec2 p, float mountain, float k, float extent, float edge, float foot, vec3 tint) {
  float x=p.x;
  float mask=smoothstep(edge,edge+.24+.11*k,abs(x+k*.018));
  float h=extent*max(0.,mountain-.16)*mask;
  float waterline=foot*mask+.002*sin(k*13.+p.x*14.);
  float above=p.y+waterline;
  float cover=smoothstep(-.0015,.0015,h-above)*smoothstep(-.001,.001,above)*smoothstep(.001,.004,h);
  if(cover>0.) {
    vec3 land=cliff(tint,p,h,waterline,k);
    c=c.x<0. ? land : mix(c,land,cover);
  }
  return c;
}
vec3 cape(vec3 c,vec2 p) {
  float x=p.x;
  float f=abs(x+.392)*6.86;
  if(f>1. || p.y<-.04 || p.y>.044) return c;
  float n=field(vec2(32.*x,4.1));
  float bluff=1.-smoothstep(.079,1.,f);
  float h=sqrt(bluff)*(.042+n*.022)+.007*field(vec2(182.*x,6.1));
  float edge=.027+.004*n+.002*sin(58.*x);
  float above=p.y+edge;
  if(above>0. && above<h) {
    vec3 trees=mix(sea*.42,vec3(.178,.237,.159),.49*(1.-night));
    vec3 rock=cliff(trees,p,h,edge,4.);
    float strata=field(vec2(134.*x+above*24.,above*31.));
    float bare=smoothstep(.51,.79,strata+.31*(1.-smoothstep(.004,.026,above)));
    rock+=vec3(.221,.142,.068)*bare*(1.-night*.82);
    return rock;
  }
  return c;
}
void main() {
  vec2 p = vec2((at.x - sunX)*aspect, at.y - horizon);
  vec3 rgb;
  if (p.y >= 0.) rgb = sky(p); else rgb = vec3(-1.);
  if (p.y<.32 && p.y>-.08) {
    vec3 distant = mix(top,low,.51);
    vec3 hillColor = mix(top,sea,.38);
    vec3 terrain = texture2D(hillMap, vec2(.5+p.x*.125,.5)).rgb;
    rgb = coast(rgb,p,terrain.r,1.,.17,.035,.004,distant*.84);
    rgb = coast(rgb,p,terrain.g,2.,.238,.23,.023,hillColor*.72);
    rgb = coast(rgb,p,terrain.b,3.,.386,.54,.062,sea*.51);
    rgb = cape(rgb,p);
  }
  if(rgb.x<-.5) discard;
  rgb += (grain(floor(gl_FragCoord.xy))-.5) * .011;
  gl_FragColor = vec4(rgb,1.);
}`;
// Whitewashed villages are made of individual terraces, painted shutters,
// separate roof planes and cypress trees. Build the distant buildings into
// one mesh, with lights independent of the colour of the limewash.
function villages(uniforms) {
  const random=seed(15421), positions=[], colours=[], faces=[];
  const relief=uniforms.hillMap.value.image.data;
  function paint(vertices,r,g,b,light=0) {
    const i=positions.length/3;
    for(const [x,y] of vertices) {
      positions.push(x,y,0);
      colours.push(r,g,b,light);
    }
    for(let j=1;j<vertices.length-1;j++) faces.push(i,i+j,i+j+1);
  }
  function block(x,y,w,h,r,g,b,light=0) {
    paint([[x,y],[x+w,y],[x+w,y+h],[x,y+h]],r,g,b,light);
  }
  function cypress(x,y,h) {
    const w=h*(.088+random()*.065),c=.066+random()*.05;
    paint([[x,y],[x-w,y+h*.26],[x-w*.66,y+h*.81],[x,y+h],
      [x+w*.63,y+h*.77],[x+w,y+h*.24]],c,c+.067,c+.039);
  }
  function house(x,y,w,h,tower) {
    const tint=random(), a=.52+random()*.45,side=w*(.12+random()*.31);
    const z=side*.29, line=x+w-side;
    // Dusk and night windows, including a small reflected glow on each wall.
    const lamp=random()<.53?random():0;
    block(x-w*.25,y-h*.12,w*1.27,h*.22,.12,.18,.21);
    block(x,y,w-side,h,a,a*(.87+tint*.11),a*(.67+tint*.36),lamp*.34);
    paint([[line,y],[x+w,y+z],[x+w,y+z+h],[line,y+h]],a*.56,a*.66,a*.74);
    paint([[x,y+h],[line,y+h],[x+w,y+h+z],[x+side,y+h+z]],.98,.9,.74,lamp*.1);
    if(w>.004) block(x+w*.17,y+h*.27,w*.19,h*.32,.13,.27,.34,lamp*1.86);
    if(tower) {
      const center=x+w*.5,cap=y+h+z;
      const blue=[[x,cap],[x+w*.077,cap+w*.29],[x+w*.26,cap+w*.5],
        [center,cap+w*.56],[x+w*.74,cap+w*.5],[x+w*.93,cap+w*.29],[x+w,cap]];
      paint(blue,.069,.285,.44);
      block(x+w*.31,y+h*.72,w*.28,h*.186,.137,.188,.206,.85);
      block(center-.00053,cap+w*.47,.00106,w*.51,.71,.56,.29);
    }
  }
  // The ridges are sampled from the same profile as the terrain shader.
  // Only the small church and trees on the promontory break the skyline.
  const hills=[];
  for(const sign of [-1,1]) {
    for(const [center,radius,n] of [[.819,.107,71],[.936,.037,27],[1.174,.16,126],[1.43,.076,53],[1.77,.178,66],[2.48,.34,128]]) {
      const district=center+.06*(random()-.5),level=.12+random()*.28;
      for(let i=0;i<n;i++) {
        const p=random()+random()-1,x=sign*(district+radius*p);
        const mask=THREE.MathUtils.smoothstep(Math.abs(x+.054),.54,1.11);
        const top=.386*(relief[4*(Math.floor(2048+x*512)&4095)+2]/255-.16)*mask;
        const shore=.062*mask+.002*Math.sin(39+x*14);
        const h=.0028+random()*.0056,w=h*(.7+random()*1.6);
        const y=.003+Math.abs(random()+random()-.8)*(.028+level*.086)*(1.-p*p);
        if(y+h*1.6<top) hills.push({x,y:y-shore,w,h,tree:random()<.16});
      }
    }
  }
  hills.sort((a,b)=>b.y-a.y);
  for(const {x,y,w,h,tree} of hills) {
    if(tree)cypress(x,y,h*1.8);
    else house(x,y,w,h,false);
  }
  // A chapel and olive grove on the isolated cape.
  for(let i=0;i<18;i++) {
    const x=-.466+.176*random();
    const f=(x+.382)*8.64;
    const y=-.005+.021*(1.-f*f);
    cypress(x,y,.007+random()*.022);
  }
  house(-.362,.011,.034,.017,false);
  house(-.342,.012,.016,.027,true);
  house(-.383,.007,.028,.014,false);
  for(let i=0;i<38;i++) {
    const x=-.509+.218*random(),f=(x+.392)*8.1;
    const y=-.017+.016*random()*(1.-f*f);
    if(Math.abs(f)>.81 || random()<.39)cypress(x,y,.015+random()*.015);
    else house(x,y,.009+.011*random(),.004+.01*random(),false);
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute("tone",new THREE.Float32BufferAttribute(colours,4));
  geometry.setIndex(faces);
  const material=new THREE.ShaderMaterial({
    uniforms, toneMapped:false,depthTest:false,depthWrite:false,side:THREE.DoubleSide,
    vertexShader:`uniform float sunX, horizon, aspect, night;
      uniform vec3 low, top, glow;
      attribute vec4 tone;
      varying vec3 rgb;
      void main(){
        vec2 screen=vec2(sunX+position.x/aspect,horizon+position.y);
        gl_Position=vec4(screen*2.-1.,.993,1.);
        vec3 c=tone.rgb*mix(vec3(1.),glow,.21);
        float haze=.16+.25*exp(-abs(position.x)*3.);
        rgb=mix(c*(.96-.795*night),mix(top,low,.42),haze);
        rgb+=tone.a*vec3(1.,.642,.25)*night*1.25;
      }`,
    fragmentShader:"varying vec3 rgb; void main(){gl_FragColor=vec4(rgb,1.);}"
  });
  const mesh=new THREE.Mesh(geometry,material);
  mesh.frustumCulled=false;
  mesh.renderOrder=-999;
  return mesh;
}
// A lateen-rigged boat. Projecting it from the same horizon as the sea keeps
// its scale and the distance to its wake stable across different aspect ratios.
function sailboat() {
  const boat = new THREE.Group();
  const sail = new THREE.MeshBasicMaterial({color: 0xfff2cf, vertexColors:true,side:THREE.DoubleSide,toneMapped:false});
  const timber = new THREE.MeshBasicMaterial({color: 0x473d37, side: THREE.DoubleSide, toneMapped:false});
  const pennant = new THREE.MeshBasicMaterial({color:0x9b4626,side:THREE.DoubleSide,toneMapped:false});
  function shape(mat, xy, z) {
    const s = new THREE.Shape(xy.map(p => new THREE.Vector2(...p)));
    const m = new THREE.Mesh(new THREE.ShapeGeometry(s), mat);
    m.position.z = z;
    boat.add(m);
    return m;
  }
  for(const s of [-1,1]) {
    const canvas=new THREE.PlaneGeometry(1,1,8,12),v=canvas.attributes.position,colors=[];
    for(let i=0;i<v.count;i++) {
      const u=canvas.attributes.uv.getX(i),w=canvas.attributes.uv.getY(i);
      const bow=Math.sin(Math.PI*u)*(1-w);
      const x=s*((1-w)*(s<0?.339:.281)*u+.028)+Math.sin(w*Math.PI)*.024;
      v.setXYZ(i,x-.023,w*(s<0?.723:.64)+.181+.015*u-.034*bow,.014+.128*bow);
      const tint=(s<0?.79:.65)+.31*bow-.26*u+.088*Math.sin(w*Math.PI*12.);
      colors.push(tint,tint*.942,tint*.823);
    }
    canvas.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));
    boat.add(new THREE.Mesh(canvas,sail));
  }
  shape(timber,[[-.04,.09],[-.04,1],[-.023,1],[-.023,.09]],0);
  shape(timber,[[-.39,.152],[-.39,.169],[.045,.151],[.045,.135]],.05);
  shape(timber,[[-.45,.135],[-.39,.04],[-.28,.001],[.25,.001],[.39,.063],[.47,.14],[.2,.10],[-.23,.10]],.06);
  const flag=shape(pennant,[[0,.04],[-.174,0],[0,-.039]],.012);
  flag.position.set(-.038,.96,.012);
  shape(pennant,[[-.403,.082],[.397,.082],[.359,.054],[-.38,.054]],.064);
  shape(timber,[[-.45,.125],[-.029,.932],[-.026,.91],[-.442,.126]],.017);
  shape(timber,[[.46,.13],[-.031,.932],[-.033,.91],[.452,.132]],.015);
  const trim=new THREE.MeshBasicMaterial({color:0xb88951,side:THREE.DoubleSide,toneMapped:false});
  shape(trim,[[-.448,.14],[-.192,.119],[.216,.119],[.464,.143],[.436,.124],[.213,.096],[-.192,.096],[-.43,.121]],.067);
  shape(timber,[[-.16,.106],[-.134,.161],[.036,.161],[.107,.102]],.029);
  shape(trim,[[-.131,.128],[-.122,.151],[.028,.151],[.057,.128]],.072);
  boat.userData={sail,flag,trim};
  return boat;
}

function gulls() {
  const flock = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({color:0x34404f,side:THREE.DoubleSide});
  for(let i=0;i<7;i++) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(24),3));
    g.setIndex([0,1,2, 2,1,3, 2,3,4, 4,3,5, 4,5,6, 6,5,7]);
    const bird = new THREE.Mesh(g,mat);
    bird.frustumCulled = false;
    flock.add(bird);
  }
  return flock;
}

export function aegean(scene) {
  const u = {...weather(), ripples:rippleMap(), horizon:{value:.47}, time:{value:0}, aspect:{value:1},
    sunX:{value:.52},quay:{value:Array.from({length:3},()=>new THREE.Vector2())},
    vessel:{value:new THREE.Vector2()},sailSize:{value:1}};
  const corner = new THREE.Vector3();
  for (const key of ["top","low","glow","sea","elevation","night"]) u[key] = {value:null};
  const paint = new THREE.ShaderMaterial({
    uniforms:u, depthTest:false, depthWrite:false, toneMapped:false,
    vertexShader:"varying vec2 at; void main(){ at=vec2(uv.x,.355+uv.y*.645); gl_Position=vec4(at*2.-1.,.999,1.); }",
    fragmentShader:skyShader
  });
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(2,2),paint);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  const surface=new THREE.Mesh(new THREE.PlaneGeometry(1,1,156,80),new THREE.ShaderMaterial({
    uniforms:u,depthWrite:false,depthTest:false,toneMapped:false,side:THREE.DoubleSide,
    vertexShader:tide,fragmentShader:water
  }));
  surface.frustumCulled=false;
  surface.renderOrder=-1001;
  const sail = sailboat(), birds = gulls();
  scene.add(sky,surface,villages(u),sail,birds);
  let sunX = .52;
  return {
    light(l) {
      for (const key of ["top","low","glow","sea","elevation","night"]) u[key].value = l[key];
      sail.userData.sail.color.set(0xffedd0).lerp(new THREE.Color(0x7d95bb),l.night);
      sail.userData.trim.color.set(0xb88951).lerp(new THREE.Color(0xffcb73),l.night);
    },
    move(camera, t, offset, mx, my, landing, centered) {
      u.aspect.value = camera.aspect;
      u.time.value = t;
      const small = clamp((2.35-camera.aspect)/1.25,0,1);
      const portrait=centered ? 1-THREE.MathUtils.smoothstep(camera.aspect,.67,1.05) : 0;
      sunX = u.sunX.value = (centered ? .329-small*.067-portrait*.098 : .534-small*.065) - .006*mx;
      // A narrow Home card places the caption low, across the image.
      // Move the whole horizon (including the wake) above the greeting
      // and leave headroom for the midday sun.
      const lift=centered ? 0 : THREE.MathUtils.smoothstep(2.28-camera.aspect,0,.78);
      const horizon=u.horizon.value=.467+my*.005+lift*Math.min(.137,.448-u.elevation.value);
      camera.updateMatrixWorld();
      for(let i=0;i<landing.length;i++) {
        corner.copy(landing[i]).project(camera);
        u.quay.value[i].set(((corner.x+1)*.5-sunX)*camera.aspect, (corner.y+1)*.5-horizon);
      }
      const z = -22, height = (camera.position.z-z) * 2 * Math.tan(camera.fov*Math.PI/360);
      const dx = camera.position.x + (sunX-offset) * camera.aspect * height;
      const dy = camera.position.y + (horizon-.5) * height;
      const size=u.sailSize.value=clamp(camera.aspect*(.84-.12*portrait),.34,1);
      const lane=centered?THREE.MathUtils.smoothstep(camera.aspect,1.17,1.98):1;
      const travel=Math.sin(t*.048);
      const channel=clamp(.17*camera.aspect-.059,.049,.139)*(1+.14*travel);
      const sx=THREE.MathUtils.lerp((channel-sunX)*camera.aspect,-.14+travel*.105,lane);
      const sy=(-.103-Math.sin(t*1.4)*.002)*size;
      u.vessel.value.set(sx,sy);
      sail.position.set(dx+height*sx,dy+height*sy,z);
      sail.scale.setScalar(height * .094 * size);
      sail.rotation.z=-.018+.032*Math.sin(t*1.4);
      sail.userData.flag.rotation.y=.51*Math.sin(t*3.37);
      sail.userData.flag.rotation.z=.11*Math.cos(t*4.12);
      for (let i=0;i<birds.children.length;i++) {
        const b = birds.children[i], r = i*1.61;
        const a = Math.sin(t*.125);
        const s = (.010 + (i%3)*.004)*height;
        b.scale.setScalar(s);
        b.position.set(dx+height*(a*.17 + (i-3)*.065 - .116 + .011*Math.sin(t*.44+r)),
          dy+height*(.286 + .031*Math.cos(t*.38+r) - Math.abs(i-3)*.026),z);
        b.rotation.z = .22 * Math.sin(t*.76 + i);
        const wing = Math.sin(t*4.7 + 2*i) * Math.max(0,Math.sin(t*1.9+r)) * .38;
        const v = b.geometry.attributes.position;
        v.setXYZ(4,0,.0,.26); v.setXYZ(3,0,-.16,-.19);
        for(const sign of [-1,1]) {
          v.setXYZ(4+sign*2,sign*.46,.28+wing*.4,0);
          v.setXYZ(3+sign*2,sign*.49,.12+wing*.4,-.16);
          v.setXYZ(sign===1?7:0,sign,.19+wing,-.18);
        }
        v.needsUpdate = true;
      }
    }
  };
}
