/**
 * 把画家的手叠在画布上：一层透明的 three.js 画面，笔尖始终对准正在画的那一笔。
 *  - 手跟着“领头”的那一笔走，到位以后这一笔才往前长，所以颜料真的是从笔尖出来的
 *  - 笔与笔之间抬手，换区域去蘸颜料，换阶段换笔
 *  - 前臂连着画面右下方的手肘，手移到哪边，手腕就往哪边转
 */
(function(){
"use strict";
const HERE=document.currentScript.src.replace(/[^/]*$/,"");
let loading=null;
const three=()=>window.THREE3D?Promise.resolve(window.THREE3D):new Promise(r=>addEventListener("three-ready",()=>r(window.THREE3D),{once:true}));
const script=src=>new Promise((ok,no)=>{ const s=document.createElement("script"); s.src=src; s.onload=ok; s.onerror=()=>no(new Error("手的模型没有载入")); document.head.append(s); });
/** 手的网格 1.2 MB，用到时才载入；3D 画室也从这里取 */
window.loadPainterHand=()=>loading||(loading=Promise.all([three(),window.PainterHandData||script(HERE+"hand-data.js")]).then(([t])=>t).catch(e=>{ loading=null; throw e; }));

const clamp=(v,a,b)=>v<a?a:v>b?b:v;
class HandView{
  constructor(stage,frame){ this.stage=stage; this.frame=frame; this.on=false; this.ready_=false; this.enabled=true; this.speed=1; }
  async load(){
    if(this.ready_||this.pending) return this.pending; this.pending=(async()=>{
      const X=await window.loadPainterHand(), T=this.T=X.THREE, cv=this.cv=document.createElement("canvas"); cv.id="ptHand"; this.stage.append(cv);
      const r=this.r=new T.WebGLRenderer({ canvas:cv, alpha:true, antialias:true }); r.shadowMap.enabled=true; r.shadowMap.type=T.PCFSoftShadowMap; r.toneMapping=T.NeutralToneMapping; r.toneMappingExposure=.92;
      const s=this.s=new T.Scene(), pm=new T.PMREMGenerator(r); s.environment=pm.fromScene(new X.RoomEnvironment(),.04).texture; s.environmentIntensity=.32; pm.dispose();
      s.add(new T.HemisphereLight("#eef1fb","#7a6250",.62));
      const k=this.key=new T.DirectionalLight("#fff0da",2.5); k.castShadow=true; k.shadow.mapSize.set(3072,3072); k.shadow.radius=5; k.shadow.bias=-.0008; k.shadow.normalBias=.06; Object.assign(k.shadow.camera,{ left:-52,right:52,top:52,bottom:-52,near:10,far:230 }); s.add(k,k.target);
      const rim=new T.DirectionalLight("#cddcff",.5); rim.position.set(60,20,25); s.add(rim);
      const wall=new T.Mesh(new T.PlaneGeometry(600,600),new T.ShadowMaterial({ opacity:.34, color:"#1a0f08" })); wall.receiveShadow=true; s.add(wall);
      const h=this.h=window.PainterHand.create(T); h.skin.material.color.set("#ead8cd"); s.add(h.root,h.sleeve);
      this.cam=new T.PerspectiveCamera(20,1,10,900); this.p=new T.Vector3(60,-50,14); this.v=new T.Vector3(); this.goal=new T.Vector3(60,-50,14); this.roll=0; this.lean=new T.Vector2();
      this.tmp={ a:new T.Vector3(),b:new T.Vector3(),e:new T.Vector3(),q:new T.Quaternion(),up:new T.Vector3(0,1,0),z:new T.Vector3(0,0,1) };
      this.ready_=true; this.resize(); r.compile(s,this.cam);
    })(); return this.pending;
  }
  get active(){ return this.on&&this.ready_&&this.enabled; }
  resize(){
    if(!this.ready_) return; const S=this.stage.getBoundingClientRect(), F=this.frame.getBoundingClientRect(); if(!S.width||!F.width) return;
    if(this.w!==S.width||this.hh!==S.height){ this.w=S.width; this.hh=S.height; this.r.setPixelRatio(Math.min(2,devicePixelRatio||1)); this.r.setSize(S.width,S.height,false); this.cam.aspect=S.width/S.height; }
    const ppc=this.ppc=Math.sqrt(F.width*F.height)/54; this.fx=F.left-S.left; this.fy=F.top-S.top; this.fw=F.width; this.fh=F.height;     // 每厘米多少像素
    this.cam.position.set(0,0,S.height/ppc/2/Math.tan(this.cam.fov*Math.PI/360)); this.cam.updateProjectionMatrix();
  }
  /** 画布归一化坐标（0..1，左上为原点）→ 世界厘米 */
  world(u,v,out){ return out.set((this.fx+u*this.fw-this.w/2)/this.ppc,-(this.fy+v*this.fh-this.hh/2)/this.ppc,0); }
  start(){ this.on=true; this.act=null; this.lead=null; this.idle=0; if(this.ready_){ this.resize(); this.rest(this.goal); this.p.copy(this.goal).add(this.tmp.a.set(25,-25,10)); this.v.set(0,0,0); this.cv.style.opacity=1; } }
  stop(){ this.on=false; if(this.cv) this.cv.style.opacity=0; }
  rest(o){ return this.world(1.04,.86,o).setZ(9); }
  /** 去蘸颜料；kind 变了就顺便换笔 */
  dip(kind){ if(!this.active) return; if(this.h.kind===kind&&this.act) return; this.act={ t:0, kind, dur:this.h.kind===kind?.42:.62, done:false }; this.lead=null; }
  get busy(){ return this.active&&!!this.act; }
  kindFor(cm){ return cm>2.2?"wide":cm>.8?"large":cm>.3?"medium":"small"; }
  /** 领头的一笔是否可以往前长 */
  arrived(){ return !this.active||(this.lead&&this.near); }
  follow(u,v,rgb){ this.lead=[u,v]; if(rgb){ const d=this.last?Math.abs(rgb[0]-this.last[0])+Math.abs(rgb[1]-this.last[1])+Math.abs(rgb[2]-this.last[2]):9; if(d>.05){ this.h.paint(...rgb); this.last=rgb; } } }
  update(dt){
    if(!this.active) return; this.resize(); if(!this.w) return; const {a,b,e,q,up,z}=this.tmp, sp=this.speed; dt=Math.min(.05,dt);
    let stiff=26*Math.sqrt(sp);
    if(this.act){ const A=this.act; A.t+=dt*sp/A.dur; this.world(.5,.5,b); this.rest(a); this.goal.lerpVectors(this.p,a,.0).copy(a).lerp(this.p.clone().setZ(9),.35); if(A.t>.5&&!A.done){ A.done=true; this.h.use(A.kind); this.last=null; } if(A.t>=1) this.act=null; stiff=13*Math.sqrt(sp); this.near=false; }
    else if(this.lead){ this.world(this.lead[0],this.lead[1],a); const d=Math.hypot(a.x-this.p.x,a.y-this.p.y); this.near=d<1.1; a.z=clamp((d-.5)*.3,0,3.2); this.goal.copy(a); this.idle=0; }
    else { this.idle+=dt; this.near=false; if(this.idle>.35){ this.rest(this.goal); this.goal.y+=.5*Math.sin(performance.now()/900); stiff=6; } }
    // 临界阻尼弹簧
    const w=stiff, f=1+2*dt*w, hh=dt*w*w, hhh=dt*hh, det=1/(f+hhh); for(const c of ["x","y","z"]){ const x=this.p[c], vv=this.v[c]; this.p[c]=(f*x+dt*vv+hhh*this.goal[c])*det; this.v[c]=(vv+hh*(this.goal[c]-x))*det; }
    const H=this.h, W2=this.w/this.ppc/2, H2=this.hh/this.ppc/2;
    // 手肘在画面右下外侧：手整体朝它转一点，余下的弯在手腕上
    e.set(W2+30,-H2-46,34); a.copy(H.wrist).add(this.p); b.copy(e).sub(a).normalize(); const n0=Math.atan2(H.arm.y,H.arm.x), n1=Math.atan2(b.y,b.x); let turn=n1-n0; turn-=2*Math.PI*Math.round(turn/(2*Math.PI));
    const drag=clamp(this.v.x*.0016,-.10,.10); this.roll+=(clamp(turn*.72,-.75,.75)+drag-this.roll)*Math.min(1,dt*12);
    this.lean.x+=(clamp(this.v.y*.0011,-.07,.07)-this.lean.x)*Math.min(1,dt*10); 
    H.root.position.copy(this.p); H.root.rotation.set(this.lean.x,0,this.roll,"ZYX"); H.root.updateMatrixWorld();
    a.copy(H.wrist).applyMatrix4(H.root.matrixWorld); b.copy(e).sub(a).normalize(); H.sleeve.position.copy(a).addScaledVector(b,1.7); q.setFromUnitVectors(up,b); H.sleeve.quaternion.copy(q);
    this.key.position.set(this.p.x+18-46,this.p.y-22+62,84); this.key.target.position.set(this.p.x+18,this.p.y-22,0); void z;
    this.r.render(this.s,this.cam);
  }
}
window.HandView=HandView;
})();
