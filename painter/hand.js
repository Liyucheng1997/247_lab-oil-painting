/**
 * 画家的手：握着画笔的右手 + 前臂衣袖 + 三支油画笔。
 *
 * 手的网格在 hand-data.js，由 tools/bake-hand.mjs 用有符号距离场“捏”出来。
 *
 * 局部坐标（单位厘米）：笔尖在原点，+z 朝向观众（离开画布），x 右，y 上。
 */
(function(){
"use strict";

function handData(){
  const d=window.PainterHandData, un=(t,A)=>{ const q=atob(t),u=new Uint8Array(q.length); for(let i=0;i<q.length;i++) u[i]=q.charCodeAt(i); return new A(u.buffer); };
  const pos=un(d.pos,Int16Array), P=new Float32Array(pos.length); for(let i=0;i<P.length;i++) P[i]=pos[i]/32767*d.scale;
  return { ...d, P, N:un(d.nor,Int8Array), C:un(d.col,Uint8Array), I:un(d.idx,Uint16Array) };
}

/* ---------- 皮肤：毛孔 + 掠射角透红，近似次表面散射 ---------- */
function skinMaterial(T,wrist,arm){
  const m=new T.MeshPhysicalMaterial({ vertexColors:true, roughness:.56, sheen:.35, sheenRoughness:.5, sheenColor:new T.Color("#ff9a7a"), clearcoat:.08, clearcoatRoughness:.5 });
  m.onBeforeCompile=s=>{ s.uniforms.uWrist={ value:wrist }; s.uniforms.uArm={ value:arm }; s.vertexShader=s.vertexShader.replace("#include <common>","#include <common>\nvarying vec3 vObj;").replace("#include <begin_vertex>","#include <begin_vertex>\nvObj=position;");
    s.fragmentShader=s.fragmentShader.replace("#include <common>",`#include <common>
varying vec3 vObj; uniform vec3 uWrist,uArm;
float h3(vec3 p){ p=fract(p*.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float n3(vec3 p){ vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }`)
      .replace("void main() {","void main() {\nif(dot(vObj-uWrist,uArm)>2.6) discard;   // 袖口里面的不画，手腕弯得再大也不会戳出来")
      .replace("#include <normal_fragment_maps>",`#include <normal_fragment_maps>
{ vec3 q=vObj*9.; float a=n3(q)+.6*n3(q*2.3), e=.35; vec3 g=vec3(n3(q+vec3(e,0,0))+.6*n3((q+vec3(e,0,0))*2.3),n3(q+vec3(0,e,0))+.6*n3((q+vec3(0,e,0))*2.3),n3(q+vec3(0,0,e))+.6*n3((q+vec3(0,0,e))*2.3))-a; normal=normalize(normal-(viewMatrix*vec4(g,0.)).xyz*.10); }`)
      .replace("#include <opaque_fragment>",`{ float fr=pow(1.-clamp(dot(normal,normalize(vViewPosition)),0.,1.),2.4); outgoingLight+=diffuseColor.rgb*vec3(.5,.14,.08)*fr*.4; }
#include <opaque_fragment>`); };
  return m;
}
function nailGeometry(T,q){
  const W=q.k==="thumb"?1.0:.92, Lb=q.r*1.15, Lf=q.r*.92, nu=16,nv=18, P=[],I=[], R=q.r+.035;
  for(let j=0;j<=nv;j++) for(let i=0;i<=nu;i++){ const u=i/nu*2-1, v=j/nv*2-1, round=v>0?Math.sqrt(1-Math.pow(v,3.2)*.75):Math.sqrt(1-Math.pow(-v,4)*.55), a=u*W*round, l=v>0?v*Lf*.86:v*Lb, bend=-Math.pow(Math.max(0,v),2)*.13-Math.pow(Math.abs(v)>.9?1:0,2)*.02-(Math.abs(u)>.94?.03:0), c=Math.cos(a)*R+bend, s=Math.sin(a)*R;
    for(let k=0;k<3;k++) P.push(q.c[k]+q.ax[k]*l+q.u[k]*c+q.s[k]*s); }
  for(let j=0;j<nv;j++) for(let i=0;i<nu;i++){ const a=j*(nu+1)+i,c=a+1,d=a+nu+1; I.push(a,c,d,c,d+1,d); }
  const g=new T.BufferGeometry(); g.setAttribute("position",new T.Float32BufferAttribute(P,3)); g.setIndex(I); g.computeVertexNormals(); return g;
}

/* ---------- 画笔：沿 +y，笔尖在原点；厘米 ---------- */
function lathe(T,pts,seg=36,n=60){ return new T.LatheGeometry(new T.SplineCurve(pts.map(p=>new T.Vector2(p[0],p[1]))).getPoints(n),seg); }
function bristleTexture(T){ const c=document.createElement("canvas"); c.width=256;c.height=256; const x=c.getContext("2d"); x.fillStyle="#808080"; x.fillRect(0,0,256,256); for(let i=0;i<900;i++){ const g=70+Math.random()*150|0; x.strokeStyle=`rgba(${g},${g},${g},.55)`; x.lineWidth=.6+Math.random()*1.6; const a=Math.random()*256; x.beginPath(); x.moveTo(a,0); x.bezierCurveTo(a+Math.random()*8-4,80,a+Math.random()*8-4,170,a+Math.random()*10-5,256); x.stroke(); } const t=new T.CanvasTexture(c); t.wrapS=t.wrapT=T.RepeatWrapping; t.repeat.set(2,1); return t; }
const BRUSHES={ wide:{ w:2.5, flat:.2, hair:3.3, col:"#3a2a1c", r:.5 }, large:{ w:1.15, flat:.36, hair:2.7, col:"#1f4a36", r:.44 }, medium:{ w:.72, flat:.5, hair:2.2, col:"#7a241c", r:.4 }, small:{ w:.26, flat:1, hair:1.7, col:"#20242c", r:.34 } };
let bt=null;
function makeBrush(T,kind){
  const s=BRUSHES[kind], g=new T.Group(), L=26, H=s.hair, fl=3.4; bt||=bristleTexture(T);
  const lacquer=new T.MeshPhysicalMaterial({ color:s.col, roughness:.32, clearcoat:1, clearcoatRoughness:.12 }), wood=new T.MeshStandardMaterial({ color:"#b98a55", roughness:.6 });
  const metal=new T.MeshPhysicalMaterial({ color:"#d9d4c6", metalness:1, roughness:.24 }), r=s.r;
  const y0=H+fl, handle=new T.Mesh(lathe(T,[[r*.8,y0-.4],[r*.86,y0+.1],[r*1.08,y0+3],[r*1.12,y0+5],[r*.8,y0+10],[r*.55,y0+16],[r*.46,L-1.2]],36,90),lacquer);
  const end=new T.Mesh(lathe(T,[[r*.46,L-1.2],[r*.47,L-.5],[r*.36,L-.12],[.001,L]],28,20),wood), band=new T.Mesh(new T.CylinderGeometry(r*.5,r*.49,.22,30),new T.MeshStandardMaterial({ color:"#c9a24a", metalness:1, roughness:.3 })); band.position.y=L-1.35;
  // 金属箍：上圆下扁，带两道压痕
  const fg=new T.CylinderGeometry(1,1,fl,48,40,true), fp=fg.attributes.position; for(let i=0;i<fp.count;i++){ const y=fp.getY(i)/fl+.5, t=1-Math.min(1,Math.max(0,y/.75)), k=t*t*(3-2*t), dent=(Math.exp(-Math.pow((y-.62)/.02,2))+Math.exp(-Math.pow((y-.7)/.02,2))+Math.exp(-Math.pow((y-.93)/.018,2)))*.035, rx=(r*.92)*(1-k)+s.w*k-dent, rz=(r*.92)*(1-k)+s.w*s.flat*k-dent; fp.setXYZ(i,fp.getX(i)*rx,y*fl+H-.12,fp.getZ(i)*rz); } fg.computeVertexNormals();
  const ferrule=new T.Mesh(fg,metal);
  // 笔毛：越靠笔尖越收，末端参差；靠笔尖一截是颜料色
  const hg=new T.CylinderGeometry(1,1,H,64,36,false), hp=hg.attributes.position, col=new Float32Array(hp.count*3); 
  for(let i=0;i<hp.count;i++){ const y=Math.max(0,hp.getY(i)/H+.5), a=Math.atan2(hp.getZ(i),hp.getX(i)), rad=Math.hypot(hp.getX(i),hp.getZ(i)), belly=1+.13*Math.sin(Math.min(1,y*1.25)*Math.PI), tip=kind==="small"?Math.pow(Math.min(1,y*1.15),.62):(.8+.2*Math.min(1,y*3)), fr=.035*Math.sin(a*23)+.03*Math.sin(a*41+1), rx=s.w*.95*belly*tip*(1+fr*(1-y)), rz=s.w*s.flat*.95*belly*(kind==="small"?tip:Math.min(1,.28+y*1.6))*(1+fr*(1-y)); hp.setXYZ(i,Math.cos(a)*rx*rad,y*H+(1-y)*(y<.06?(.12*Math.sin(a*17)+.09*Math.sin(a*31))*rad:0),Math.sin(a)*rz*rad); }
  hg.computeVertexNormals(); hg.setAttribute("color",new T.BufferAttribute(col,3));
  const hair=new T.Mesh(hg,new T.MeshPhysicalMaterial({ vertexColors:true, roughness:.5, bumpMap:bt, bumpScale:1.6, clearcoat:.35, clearcoatRoughness:.25 }));
  for(const m of [handle,end,band,ferrule,hair]){ m.castShadow=true; m.receiveShadow=true; g.add(m); }
  const tc=new T.Color(), dry=new T.Color("#c9a877"), root=new T.Color("#8d6b41");
  g.userData.setPaint=(cr,cg,cb)=>{ tc.setRGB(cr,cg,cb,T.SRGBColorSpace); for(let i=0;i<hp.count;i++){ const y=hp.getY(i)/H, n=.09*Math.sin(hp.getX(i)*31)+.07*Math.sin(hp.getZ(i)*43+1), k=Math.min(1,Math.max(0,(.66+n-y)/.16)); for(let c=0;c<3;c++){ const ch="rgb"[c], d=dry[ch]*(1-y*.5)+root[ch]*y*.5; col[i*3+c]=d+(tc[ch]-d)*k; } } hg.attributes.color.needsUpdate=true; };
  g.userData.setPaint(.8,.65,.45); g.userData.kind=kind; g.userData.width=s.w; return g;
}

/* ---------- 衣袖：亚麻衬衫，袖口一道边，往上堆出褶子 ---------- */
function makeSleeve(T,length=95){
  const seg=72,rows=190,P=[],I=[],U=[], hash=(i,j)=>{ const v=Math.sin(i*127.1+j*311.7)*43758.5; return v-Math.floor(v); };
  const vn=(x,y)=>{ const i=Math.floor(x),j=Math.floor(y),f=x-i,g=y-j,u=f*f*(3-2*f),v=g*g*(3-2*g), q=k=>((k%9)+9)%9; return (hash(q(i),j)*(1-u)+hash(q(i+1),j)*u)*(1-v)+(hash(q(i),j+1)*(1-u)+hash(q(i+1),j+1)*u)*v; };
  for(let j=0;j<=rows;j++){ const t=j/rows, y=t*t*length*.55+t*length*.45; for(let i=0;i<=seg;i++){ const a=i/seg*Math.PI*2, cuff=y<4.6, seam=Math.exp(-Math.pow((y-.35)/.16,2))+Math.exp(-Math.pow((y-4.5)/.2,2))+Math.exp(-Math.pow((y-4.05)/.12,2));
      let q=cuff?2.95+.07*Math.sin(a*3+y)+.03*Math.sin(a*7-y*2):3.05+Math.min(1,(y-4.6)/5)*1.05+y*.03; if(!cuff){ const f=Math.min(1,(y-4.6)/2.5), s=y*.17+Math.sin(a+.6)*.9, near=.45+.75*Math.exp(-Math.pow((y-8)/6,2))+.5*Math.exp(-Math.pow((y-30)/9,2));       // 袖口和肘弯处堆褶
        q+=f*near*(.85*(vn(a/6.2832*9*.5,s)-.5)+.62*Math.pow(1-Math.abs(vn(a/6.2832*9,s*2.1+4)*2-1),2.2)-.2+.12*(vn(a/6.2832*9,s*5+9)-.5)); } q-=seam*.07; if(j===0) q-=.12;
      const lip=j===0?.0:0; P.push(Math.cos(a)*q,y+lip,Math.sin(a)*q); U.push(i/seg*7,y/4); } }
  for(let j=0;j<rows;j++) for(let i=0;i<seg;i++){ const a=j*(seg+1)+i,c=a+1,d=a+seg+1; I.push(a,d,c,c,d,d+1); }
  const g=new T.BufferGeometry(); g.setAttribute("position",new T.Float32BufferAttribute(P,3)); g.setAttribute("uv",new T.Float32BufferAttribute(U,2)); g.setIndex(I); g.computeVertexNormals();
  const c=document.createElement("canvas"); c.width=c.height=128; const x=c.getContext("2d"); x.fillStyle="#8a8a8a"; x.fillRect(0,0,128,128); for(let i=0;i<128;i+=4){ x.fillStyle=`rgba(255,255,255,${.12+Math.random()*.2})`; x.fillRect(i,0,2,128); x.fillStyle=`rgba(0,0,0,${.1+Math.random()*.2})`; x.fillRect(0,i,128,2); }
  const t=new T.CanvasTexture(c); t.wrapS=t.wrapT=T.RepeatWrapping; t.repeat.set(1.3,1.1);
  const m=new T.Mesh(g,new T.MeshPhysicalMaterial({ color:"#4d6079", roughness:.92, bumpMap:t, bumpScale:.7, sheen:.5, sheenColor:new T.Color("#9fb2cc"), sheenRoughness:.7, side:T.DoubleSide })); m.castShadow=m.receiveShadow=true;
  return m;
}

/** 组装。返回 { root, wristJoint, sleeve, brushes, use(kind), paint(r,g,b) }，笔尖在 root 原点 */
function create(T){
  const d=handData(), root=new T.Group(), g=new T.BufferGeometry();
  g.setAttribute("position",new T.BufferAttribute(d.P,3)); g.setAttribute("normal",new T.BufferAttribute(d.N,3,true)); g.setAttribute("color",new T.BufferAttribute(d.C,3,true)); g.setIndex(new T.BufferAttribute(d.I,1));
  const wrist=new T.Vector3(...d.wrist), arm=new T.Vector3(...d.arm), skin=new T.Mesh(g,skinMaterial(T,wrist,arm)); skin.castShadow=skin.receiveShadow=true; root.add(skin);
  const nm=new T.MeshPhysicalMaterial({ color:"#e3b3a0", roughness:.34, clearcoat:.55, clearcoatRoughness:.25, side:T.DoubleSide }); for(const q of d.nails){ const m=new T.Mesh(nailGeometry(T,q),nm); m.receiveShadow=true; root.add(m); }
  const axis=new T.Vector3(...d.b), q=new T.Quaternion().setFromUnitVectors(new T.Vector3(0,1,0),axis), brushes={}; for(const k in BRUSHES){ const b=makeBrush(T,k); b.quaternion.copy(q); b.rotateY(.5); b.visible=false; root.add(b); brushes[k]=b; }
  const sleeve=makeSleeve(T);
  const out={ root, skin, sleeve, brushes, wrist, arm, axis, kind:null, use(k){ if(out.kind===k) return; for(const n in brushes) brushes[n].visible=n===k; out.kind=k; }, paint(r,g2,b2){ brushes[out.kind]?.userData.setPaint(r,g2,b2); } };
  out.use("medium"); return out;
}
window.PainterHand={ create, makeBrush };
})();
