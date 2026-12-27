/* A planted terrace in temple coordinates. Each leaf shape is drawn as one
   batch for both beds. Fixed seeds keep the same garden across quality changes,
   the moving scene and the offline posters. */
import * as THREE from "three";
import { seed } from "./aegean.js";

const tau=Math.PI*2;
const point=(x,y,z)=>new THREE.Vector3(x,y,z);
const offset=(o,x,y,z)=>point(o.x+x,o.y+y,o.z+z);
const radial=(o,a,r,h)=>offset(o,r*Math.cos(a),h,r*Math.sin(a));

// Cross sections along the midrib. A folded blade has a dark root, a ridge
// and lighter tips. Bracts cup upwards and the outer edges curl back.
function blade(rows) {
  const xyz=[],rgb=[],faces=[];
  for(const [length,width,rise,fold] of rows) {
    const i=xyz.length/3;
    for(const s of [-1,0,1]) {
      xyz.push(s*width,rise+Math.abs(s)*fold,length);
      const k=(.49+.72*length)*(s===0?1.17:.95);
      rgb.push(k,k,k);
    }
    if(i) faces.push(i-3,i,i-2, i,i+1,i-2, i-2,i+1,i-1, i+1,i+2,i-1);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute("position",new THREE.Float32BufferAttribute(xyz,3));
  g.setAttribute("color",new THREE.Float32BufferAttribute(rgb,3));
  g.setIndex(faces);
  g.computeVertexNormals();
  return g;
}

export function garden(group,compact) {
  const rand=seed(13095);
  const pick=palette=>palette[Math.floor(rand()*palette.length)];
  const breeze={value:0};
  const foliage=new THREE.MeshStandardMaterial({
    vertexColors:true,roughness:.91,side:THREE.DoubleSide
  });
  foliage.onBeforeCompile=shader=>{
    shader.uniforms.breeze=breeze;
    // Displace in bed space so close twigs move together regardless of
    // individual leaf orientation. Roots and branches stay anchored.
    shader.vertexShader="uniform float breeze;\n"+shader.vertexShader.replace(
      "#include <project_vertex>",`
        vec4 gardenPoint=instanceMatrix*vec4(transformed,1.);
        float phase=breeze+gardenPoint.z*1.84+gardenPoint.x;
        float flex=clamp(gardenPoint.y+.23,0.,1.)*(.62+.38*position.z);
        gardenPoint.xz+=vec2(.022*sin(phase)+.007*sin(2.3*phase),.011*cos(phase))*flex;
        vec4 mvPosition=modelViewMatrix*gardenPoint;
        gl_Position=projectionMatrix*mvPosition;`);
    shader.fragmentShader=shader.fragmentShader.replace("#include <color_fragment>",`
      #include <color_fragment>
      totalEmissiveRadiance+=diffuseColor.rgb*.105;
    `);
  };
  const bark=new THREE.MeshStandardMaterial({roughness:1});
  const batches=[],detail=[];
  function batch(geometry,material=foliage) {
    const poses=[],colors=[],stamp=new THREE.Object3D();
    batches.push(()=>{
      const mesh=new THREE.InstancedMesh(geometry,material,poses.length);
      // Retain the plant silhouettes on slower devices. Each blade becomes
      // a single folded diamond, sharing all its vertices and instances.
      if(material===foliage) {
        const lite=new THREE.BufferGeometry();
        for(const [name,attr] of Object.entries(geometry.attributes))lite.setAttribute(name,attr);
        const tip=geometry.attributes.position.count-2;
        lite.setIndex([1,3,4, 1,4,5, 3,tip,4, 4,tip,5]);
        detail.push(low=>{mesh.geometry=low?lite:geometry;});
      }
      for(let i=0;i<poses.length;i++) {
        mesh.setMatrixAt(i,poses[i]);
        mesh.setColorAt(i,colors[i]);
      }
      mesh.castShadow=mesh.receiveShadow=true;
      group.add(mesh);
    });
    return (o,rotation,w,h,d,tint,k=1)=>{
      stamp.position.copy(o);
      stamp.quaternion.copy(rotation);
      stamp.scale.set(w,h,d);
      stamp.updateMatrix();
      poses.push(stamp.matrix.clone());
      colors.push(new THREE.Color(tint).multiplyScalar(k));
    };
  }
  const wood=batch(new THREE.CylinderGeometry(.72,1,1,6,1,true),bark);
  const up=point(0,1,0),rotation=new THREE.Quaternion(),angles=new THREE.Euler();
  function stem(from,to,r,tint=0x61442d) {
    const axis=to.clone().sub(from),length=axis.length();
    rotation.setFromUnitVectors(up,axis.normalize());
    wood(from.clone().lerp(to,.5),rotation,r,length+r*.72,r,tint);
  }
  function spray(rows) {
    const place=batch(blade(rows));
    return (o,a,pitch,s,w,tint,light=1)=>{
      rotation.setFromEuler(angles.set(-pitch,Math.PI*.5-a,(rand()-.5)*1.28,"YXZ"));
      place(o,rotation,s*w,s,s,tint,light);
    };
  }
  const leaf=spray([[0,.018,0,0],[.32,.31,.10,-.07],[.63,.27,.136,-.11],[1,.008,-.04,0]]);
  const lance=spray([[0,.008,0,0],[.54,.128,.078,-.047],[1,.004,.015,0]]);
  const petal=spray([[0,.015,0,0],[.46,.39,.06,.13],[.82,.35,.21,.062],[1,.01,.27,0]]);
  const scale=spray([[0,.08,0,0],[.44,.27,.03,-.102],[1,.009,.09,0]]);
  const olives=[0x577146,0x879552,0x909e66,0x486636,0xa1ac7c];
  const greens=[0x426325,0x537525,0x294b22,0x789338,0x305525];
  const roses=[0xe31860,0xff4880,0xb01765,0xee3566,0xff6185];
  const ivory=[0xffdfab,0xfff9e8,0xffedcf];

  // Slender cypress crowns with a bent leader and small fans of new growth.
  function cypress(x,z,h,r) {
    const base=point(x,-.18,z),lean=(rand()-.5)*.21;
    stem(base,offset(base,lean,h*.84,0),r*.28);
    for(let i=0;i<620;i++) {
      const t=rand(),a=i*2.4+.4*rand();
      const spread=r*(.96+.13*Math.sin(25*t+a*3))*Math.pow(1-t,.48);
      const rise=h*(.08+t*.86),tip=offset(base,lean*t*t,rise,0);
      const o=radial(tip,a,spread*rand()*.82,0);
      const s=h*(.047+.095*rand())*(1-.61*t);
      scale(o,a,1.18+.34*rand(),s,.46+rand()*.4,
        pick([0x304b2c,0x3b5427,0x425f37,0x586937,0x223d2c]),.73+t*.55);
    }
  }
  cypress(-4.54,-1.51,4.68,.31);
  cypress(-4.83,-.73,3.76,.29);
  cypress(-4.47,-2.46,3.56,.3);
  cypress(4.73,-1.89,4.55,.36);
  cypress(5.04,-3.45,3.83,.32);
  cypress(5.31,-2.83,3.06,.27);

  // Twisted olive trunks fork into low, irregular, silver-green fans.
  function branch(from,to,r,a) {
    let last=from;
    for(let j=1;j<=5;j++) {
      const t=j/5;
      const joint=radial(from.clone().lerp(to,t),a+t*4.4,Math.sin(t*Math.PI)*r*1.23,0);
      stem(last,joint,r*(1.1-.5*t),j%2?0x61543f:0x594936);
      last=joint;
    }
  }
  function olive(x,z,s,side) {
    const foot=point(x,-.05,z);
    const crook=offset(foot,-side*.135*s,.74*s,.087);
    const fork=offset(foot,side*.105*s,1.16*s,-.03);
    branch(foot,crook,.157*s,side);
    branch(crook,fork,.121*s,-side);
    for(let b=0;b<7;b++) {
      const a=b*2.4+side,r=(b===0?.07:.42+.31*rand())*s;
      const elbow=radial(b%3===1?crook:fork,a,r*.67,(.35+rand()*.38)*s);
      const crown=radial(fork,a,r,(1.37-r*.98+rand()*.57)*s);
      branch(b%3===1?crook:fork,elbow,.067*s,a);
      branch(elbow,crown,.039*s,a+2);
      for(let j=0;j<10;j++) {
        const tip=radial(crown,j*2.4,rand()*.62*s,(rand()-.49)*.73*s);
        stem(crown,tip,.013*s);
        for(let i=0;i<23;i++) {
          const root=radial(tip,rand()*tau,.18*rand()*s,(rand()-.5)*.33*s);
          lance(root,i*2.4,rand()*1.95-.76,(.129+rand()*.124)*s,.93,pick(olives),
            .65+(root.y-crown.y)*.77+rand()*.49);
        }
      }
    }
  }
  olive(-5.32,1.18,.89,-1);
  olive(5.21,-.58,1.04,1);

  // Three papery bracts surround each tiny cream flower. Repeat the
  // arrangement in clusters, sharing a colour family along each cane.
  function flowers(o,palette,s) {
    const a=rand()*tau;
    for(let k=0;k<3;k++) {
      const root=radial(o,a+k*tau/3,.063*s,rand()*.071*s);
      for(let j=0;j<3;j++)
        petal(root,a+k+j*tau/3,rand()*.98-.32,(.093+.058*rand())*s,1,pick(palette));
      petal(root,a+k,1.17,.086*s,.63,0xffedb4);
    }
  }
  function vine(o,a,length,drop,palette) {
    let last=o;
    for(let i=1;i<=7;i++) {
      const t=i/7;
      const p=radial(o,a+.23*Math.sin(i*.86),length*t,.11*Math.sin(t*3.14)-drop*t*t);
      stem(last,p,.009,0x53612d);
      leaf(p,a+i*2.4,.81*rand()-.28,.13+rand()*.12,1,pick(greens));
      if(i===5 || i===7) flowers(p,palette,.69+.32*rand());
      last=p;
    }
  }
  function lavender(o) {
    for(let j=0;j<9;j++) {
      const a=j*2.4,h=.33+rand()*.34;
      const top=radial(o,a,.14+rand()*.17,h);
      stem(o,top,.006,0x64804c);
      for(let i=0;i<5;i++) {
        lance(o.clone().lerp(top,i*.1),a+i*2.4,.46+rand(),.135,.75,0x91a879);
        const bud=o.clone().lerp(top,.75+i*.062);
        petal(bud,a+i*2.4,1.1,.072-i*.006,1.08,i>2?0xd0b5ff:0x8656c7);
      }
    }
  }
  for(const sign of [-1,1]) {
    for(let i=0;i<28;i++) {
      const z=4.02-i*.292, x=sign*(5.24+.08*Math.cos(i));
      const palette=(i+(sign===1?2:0))%10<2?ivory:roses;
      const height=.24+.24*rand()+.13*Math.sin(i*1.34)+.31*Math.exp(-((z-(sign<0?1.18:-.58))**2)*2);
      for(let j=0;j<11;j++) {
        const a=j*2.4,spread=.32*rand();
        const root=radial(point(x,0,z),a,spread,0);
        const end=radial(root,a,.14,height*(.58+.66*rand()));
        stem(root,end,.014,0x47502b);
        for(let k=0;k<7;k++) {
          const pos=root.clone().lerp(end,k/7);
          leaf(pos,a+k*2.4,rand()*.96-.32,.12+rand()*.13,1,pick(greens),.48+.105*k);
        }
        if(j<4 && i%5!==2)flowers(end,palette,.79+.51*rand());
      }
      if(i%5===2)lavender(point(x,.19,z));
      if(i%3===0)vine(point(sign*5.54,.19,z),sign<0?Math.PI:0,.44,.46+.61*rand(),palette);
    }
    for(let j=0;j<8;j++)
      vine(point(sign*(4.93+.096*j),.21,4.03),Math.PI*.5+.29*(rand()-.5),.54+rand()*.19,.42+rand()*.84,roses);
  }
  for(const finish of batches)finish();
  const setDetail=low=>detail.forEach(change=>change(low));
  setDetail(compact);
  return {setDetail,move(t){breeze.value=t*1.18;}};
}
