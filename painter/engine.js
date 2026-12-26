/**
 * 油画笔触引擎（WebGL2）
 *
 * 每一笔是一条带笔毛纹理的曲线带，写进两张贴图：颜色、颜料厚度。
 *  - 湿画法：笔毛会沿运笔方向拖起画布上还没干的颜色（采样上一帧的画布）
 *  - 干笔：颜料随运笔耗尽，只挂在亚麻布的凸起上
 *  - 厚涂：厚度贴图算出法线，再用一盏画室侧光照亮
 *
 * 引擎里有两张画布：live 是给人看的（带动画），shadow 是给画师“看”的（立即画完），
 * 规划器每画完一层就读回 shadow，照着真实画面决定下一层补哪里。
 */
(function(){
"use strict";

const FLOATS = 24;            // 每笔的参数个数
const SEG = 14;               // 曲线带分段数
const MAX_INST = 2048;
const BRUSH = { wash:0, flat:1, round:2, knife:3, glaze:4, blend:5, scumble:6, line:7 };

const NOISE = `
float hash(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
float weave(vec2 p){
  vec2 q=p/uWeave; q+=.35*vec2(noise(q*.35),noise(q*.35+7.));
  float a=sin(q.x*3.14159),b=sin(q.y*3.14159);
  float over=step(0.,sin(q.x*1.570796+1.570796*floor(q.y)));
  return mix(abs(a),abs(b),over)*(.75+.25*noise(q*1.7)); }
`;

const VS_STROKE = `#version 300 es
precision highp float;
layout(location=0) in vec4 aA; layout(location=1) in vec4 aB; layout(location=2) in vec4 aCol;
layout(location=3) in vec4 aPar; layout(location=4) in vec4 aT; layout(location=5) in vec4 aCol2;
uniform vec2 uRes;
out vec2 vUV; out vec2 vDir; out vec2 vPos;
flat out vec4 fCol; flat out vec4 fPar; flat out vec4 fT; flat out vec4 fCol2;
// 过四个点的三次曲线（u = 0, 1/3, 2/3, 1）
vec2 P(float u){ float a=u,b=u-1./3.,c=u-2./3.,d=u-1.;
  return aA.xy*(-4.5*b*c*d)+aA.zw*(13.5*a*c*d)+aB.xy*(-13.5*a*b*d)+aB.zw*(4.5*a*b*c); }
void main(){
  int k=gl_VertexID/2; float side=float(gl_VertexID%2)*2.-1.;
  float jag=min(.25,aPar.x*.9/max(aT.z,1.));                 // 生长中的笔触，前沿按笔毛参差
  float u=mix(aT.x>0.?max(0.,aT.x-jag):0.,aT.y,float(k)/${SEG}.);
  vec2 p=P(u), d=P(min(u+.02,1.))-P(max(u-.02,0.));
  float L=length(d); d=L>1e-4?d/L:vec2(1,0);
  float w=aPar.x; int b=int(aPar.w+.5);
  if(b==2) w*=mix(.55,1.,smoothstep(0.,.22,u))*mix(1.,.45,smoothstep(.72,1.,u));
  else if(b==7) w*=.55+.75*sin(3.14159*clamp(u*.92+.04,0.,1.));
  else w*=.9+.1*sin(u*5.+aPar.y*9.);
  vec2 q=p+vec2(-d.y,d.x)*side*w*1.18;
  vUV=vec2(u,side*1.18); vDir=d; vPos=q;
  fCol=aCol; fPar=aPar; fT=aT; fCol2=aCol2;
  gl_Position=vec4(q/uRes*2.-1.,0,1);
}`;

const FS_STROKE = `#version 300 es
precision highp float;
uniform vec2 uRes; uniform float uWeave; uniform sampler2D uSnap;
in vec2 vUV; in vec2 vDir; in vec2 vPos;
flat in vec4 fCol; flat in vec4 fPar; flat in vec4 fT; flat in vec4 fCol2;
layout(location=0) out vec4 oC; layout(location=1) out vec4 oH;
${NOISE}
void main(){
  float u=vUV.x, v=vUV.y, w=fPar.x, seed=fPar.y*91.7, load=fPar.z, len=fT.z, pick=fT.w, dry=fCol2.a;
  int b=int(fPar.w+.5);
  float s=u*len;
  float ue=u+min(.25,w*.9/max(len,1.))*noise(vec2(v*clamp(w*.62,2.2,34.)*.8+seed*2.3,4.7));
  if((fT.x>0.&&ue<=fT.x)||(fT.y<1.&&ue>fT.y)) discard;
  float nb=clamp(w*.62,2.2,34.);
  float n1=noise(vec2(v*nb+seed,s*.010+seed*.37));
  float n2=noise(vec2(v*nb*2.7+seed*1.9,s*.045));
  float br=n1*.64+n2*.36;                                   // 笔毛
  float soft = b==0?.75 : b==4?.85 : b==5?.9 : b==2?.38 : b==3?.05 : b==7?.5 : .13;
  float ragged = (b==1||b==6)?.26 : b==3?.07 : b==0?.2 : .1;
  float ev=abs(v)+(noise(vec2(s*.05+seed,v>0.?3.:9.))-.5)*ragged+(br-.5)*ragged;
  float A=1.-smoothstep(1.-soft,1.02,ev);
  // 笔触两端
  float d0=s, d1=len-s, cap=w*(b==1||b==3||b==6?.34:.85);
  float e0=clamp((d0-(br-.5)*w*.35)/cap,0.,1.), e1=clamp((d1-(1.-br)*w*(b==1||b==6?.85:.25))/cap,0.,1.);
  if(b==1||b==3||b==6){ A*=smoothstep(0.,.35,e0)*smoothstep(0.,.55,e1); }
  else { float r0=1.-e0,r1=1.-e1; A*=smoothstep(0.,.3,1.-r0*r0-v*v*r0*.8)*smoothstep(0.,.45,1.-r1*r1-v*v*r1*.6); }
  // 颜料耗尽 → 干笔挂在布纹上
  float wv=weave(vPos);
  float dr=dry*mix(.35,1.,smoothstep(.15,1.,u));
  float gap=smoothstep(dr-.16,dr+.16,br*.62+wv*.38+.04);
  if(b!=4&&b!=5&&b!=0) A*=gap;
  if(b==0) A*=.72+.28*wv;
  // 颜色：笔头两侧颜料没完全调匀 + 沿途渐变 + 每根笔毛的细微差异
  float tone=smoothstep(.25,.75,noise(vec2(v*2.3+seed*3.1,s*.004+seed)));
  vec3 c=mix(fCol.rgb,fCol2.rgb,clamp(u*.75+tone*.35-.05,0.,1.));
  float var = b==5||b==4||b==0?.0: b==2?.035: b==7?.05:.075;
  c+= (br-.5)*var*(.6+c);
  // 湿画法：拖起底下的颜色
  if(pick>0.){
    vec2 back=vPos-vDir*w*(.8+1.6*br);
    vec3 un=texture(uSnap,back/uRes).rgb;
    if(b==5){ vec2 nrm=vec2(-vDir.y,vDir.x)*w*.55; un=(un*2.+texture(uSnap,(vPos+nrm)/uRes).rgb+texture(uSnap,(vPos-nrm)/uRes).rgb+texture(uSnap,(vPos+vDir*w)/uRes).rgb)/5.; c=un; }
    else c=mix(c,un,pick*(.25+.75*br)*mix(.55,1.,u));
  }
  float a=clamp(A*fCol.a,0.,1.);
  if(a<.004) discard;
  oC=vec4(clamp(c,0.,1.)*a,a);
  // 颜料厚度：笔毛沟槽 + 两侧被挤出的棱
  float ridge=smoothstep(.62,.9,abs(v))*(1.-smoothstep(.92,1.08,abs(v)));
  float h = b==3 ? load*(.62+.18*br+.75*ridge+.35*smoothstep(.75,1.,u))
          : load*(.22+.95*br*br+.42*ridge+.25*smoothstep(.8,1.,u));
  float ha = b==4||b==5 ? a*.25 : a*(b==0?.35:.86);
  if(b==5) h=load;
  oH=vec4(h*ha,0.,0.,ha);
}`;

const VS_QUAD = `#version 300 es
void main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.-1.,0,1); }`;

const FS_LIT = `#version 300 es
precision highp float;
uniform sampler2D uC,uH; uniform vec2 uRes; uniform float uWeave,uRelief,uVarnish; uniform vec3 uL;
out vec4 o;
${NOISE}
float H(vec2 p){ float h=texture(uH,p/uRes).r; return h*3.2+weave(p)*.42*(1.-.8*smoothstep(0.,.75,h)); }
void main(){
  vec2 p=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y);
  vec3 c=texture(uC,p/uRes).rgb;
  float e=max(.75,uWeave*.4);
  float hx=H(p+vec2(e,0))-H(p-vec2(e,0)), hy=H(p+vec2(0,e))-H(p-vec2(0,e));
  vec3 n=normalize(vec3(-hx,-hy,2.6/max(uRelief,.001)));
  vec3 L=normalize(uL);
  float dif=dot(n,L)/L.z;
  float hc=texture(uH,p/uRes).r;
  float ao=clamp(1.+(hc-(texture(uH,(p+vec2(3.*e,0))/uRes).r+texture(uH,(p-vec2(3.*e,0))/uRes).r+texture(uH,(p+vec2(0,3.*e))/uRes).r+texture(uH,(p-vec2(0,3.*e))/uRes).r)*.25)*.35*uRelief,.86,1.08);
  vec3 lit=c*mix(1.,clamp(dif,.35,1.6),.62)*ao;
  vec3 hv=normalize(L+vec3(0,0,1));
  float sp=pow(max(dot(n,hv),0.),46.)-pow(hv.z,46.);
  lit+=max(sp,0.)*uVarnish*(.35+.65*dot(c,vec3(.33)));
  o=vec4(clamp(lit,0.,1.),1);
}`;

const FS_COPY = `#version 300 es
precision highp float; uniform sampler2D uC; uniform vec2 uOut; uniform vec2 uStep; out vec4 o;
void main(){ vec2 q=gl_FragCoord.xy/uOut; vec3 s=vec3(0);
  for(int j=0;j<3;j++)for(int i=0;i<3;i++) s+=texture(uC,q+(vec2(i,j)-1.)*uStep/3.).rgb;
  o=vec4(s/9.,1); }`;

function program(gl, vs, fs){
  const p = gl.createProgram();
  for(const [t,src] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){
    const s = gl.createShader(t); gl.shaderSource(s,src); gl.compileShader(s);
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p,s);
  }
  gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  for(let i=0,n=gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);i<n;i++){
    const a = gl.getActiveUniform(p,i); u[a.name] = gl.getUniformLocation(p,a.name);
  }
  return { p, u };
}

class OilEngine{
  constructor(canvas){
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext("webgl2",{ alpha:false, antialias:false, powerPreference:"high-performance" });
    if(!gl) throw new Error("这个浏览器不支持 WebGL2，请用新版 Chrome 或 Edge。");
    if(!gl.getExtension("EXT_color_buffer_float")) gl.getExtension("EXT_color_buffer_half_float");
    this.pStroke = program(gl,VS_STROKE,FS_STROKE);
    this.pLit    = program(gl,VS_QUAD,FS_LIT);
    this.pCopy   = program(gl,VS_QUAD,FS_COPY);
    this.vaoQuad = gl.createVertexArray();
    this.vao = gl.createVertexArray();
    this.vbo = gl.createBuffer();
    this.inst = new Float32Array(MAX_INST*FLOATS);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER,this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER,this.inst.byteLength,gl.DYNAMIC_DRAW);
    for(let i=0;i<6;i++){
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i,4,gl.FLOAT,false,FLOATS*4,i*16);
      gl.vertexAttribDivisor(i,1);
    }
    gl.bindVertexArray(null);
    this.light = [-0.55,-0.75,0.95];
    this.relief = 1; this.varnish = .22;
    this.dirty = false;
  }

  _tex(w,h,int,fmt,type,filter){
    const gl=this.gl, t=gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,t);
    gl.texImage2D(gl.TEXTURE_2D,0,int,w,h,0,fmt,type,null);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,filter);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    return t;
  }
  _fbo(...tex){
    const gl=this.gl, f=gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER,f);
    tex.forEach((t,i)=>gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+i,gl.TEXTURE_2D,t,0));
    gl.drawBuffers(tex.map((_,i)=>gl.COLOR_ATTACHMENT0+i));
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw new Error("显卡不支持所需的画布格式");
    return f;
  }
  _surface(){
    const gl=this.gl,{W,H}=this;
    const color=this._tex(W,H,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,gl.LINEAR);
    const height=this._tex(W,H,gl.RGBA16F,gl.RGBA,gl.HALF_FLOAT,gl.LINEAR);
    const snap=this._tex(W,H,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,gl.LINEAR);
    return { tex:[color,height,snap], color, height, snap, fbo:this._fbo(color,height), snapFbo:this._fbo(snap) };
  }
  _free(s){ if(!s) return; const gl=this.gl; s.tex.forEach(t=>gl.deleteTexture(t)); gl.deleteFramebuffer(s.fbo); gl.deleteFramebuffer(s.snapFbo); }

  /** W×H 是画布像素；outW×outH 是读回给规划器的尺寸 */
  resize(W,H,outW,outH){
    const gl=this.gl;
    this._free(this.live); this._free(this.shadow);
    if(this.out){ gl.deleteTexture(this.out.t); gl.deleteFramebuffer(this.out.f); }
    this.W=W; this.H=H; this.canvas.width=W; this.canvas.height=H;
    this.weave = Math.max(W,H)/720;
    this.live=this._surface(); this.shadow=this._surface();
    const t=this._tex(outW,outH,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,gl.LINEAR);
    this.out={ t, f:this._fbo(t), w:outW, h:outH };
    this.clear("live"); this.clear("shadow"); this.render();
  }
  clear(which, rgb=[.925,.9,.85]){
    const gl=this.gl, s=this[which];
    gl.bindFramebuffer(gl.FRAMEBUFFER,s.fbo);
    gl.clearBufferfv(gl.COLOR,0,[...rgb,1]);
    gl.clearBufferfv(gl.COLOR,1,[0,0,0,1]);
    this.dirty=true;
  }
  _snap(s){
    const gl=this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER,s.fbo); gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,s.snapFbo);
    gl.blitFramebuffer(0,0,this.W,this.H,0,0,this.W,this.H,gl.COLOR_BUFFER_BIT,gl.NEAREST);
  }
  _draw(s,n){
    const gl=this.gl,{p,u}=this.pStroke;
    this._snap(s);
    gl.bindFramebuffer(gl.FRAMEBUFFER,s.fbo);
    gl.viewport(0,0,this.W,this.H);
    gl.useProgram(p);
    gl.uniform2f(u.uRes,this.W,this.H); gl.uniform1f(u.uWeave,this.weave);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D,s.snap); gl.uniform1i(u.uSnap,0);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER,this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER,0,this.inst,0,n*FLOATS);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,(SEG+1)*2,n);
    gl.bindVertexArray(null); gl.disable(gl.BLEND);
  }
  /** 整批立即画到影子画布（给规划器看的那张） */
  paintShadow(data){
    const total=data.length/FLOATS;
    for(let i=0;i<total;){
      const n=Math.min(total-i,160);
      this.inst.set(data.subarray(i*FLOATS,(i+n)*FLOATS));
      this._draw(this.shadow,n); i+=n;
    }
  }
  /** 动画用：segs = [{data, i, t0, t1}]，按顺序画出每一笔的 t0→t1 段 */
  paintLive(segs){
    let n=0;
    for(const g of segs){
      const o=n*FLOATS;
      this.inst.set(g.data.subarray(g.i*FLOATS,(g.i+1)*FLOATS),o);
      this.inst[o+16]=g.t0; this.inst[o+17]=g.t1;
      if(++n===MAX_INST){ this._draw(this.live,n); n=0; }
    }
    if(n) this._draw(this.live,n);
    this.dirty=true;
  }
  /** 读回一张画布的颜色（不含光照），返回 outW×outH 的 RGBA，左上角为原点 */
  read(which="shadow"){
    const gl=this.gl,o=this.out,{p,u}=this.pCopy;
    gl.bindFramebuffer(gl.FRAMEBUFFER,o.f); gl.viewport(0,0,o.w,o.h);
    gl.useProgram(p); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D,this[which].color);
    gl.uniform1i(u.uC,0); gl.uniform2f(u.uOut,o.w,o.h); gl.uniform2f(u.uStep,1/o.w,1/o.h);
    gl.bindVertexArray(this.vaoQuad); gl.drawArrays(gl.TRIANGLES,0,3);
    const px=new Uint8ClampedArray(o.w*o.h*4);
    gl.readPixels(0,0,o.w,o.h,gl.RGBA,gl.UNSIGNED_BYTE,px);
    return px;
  }
  /** 打光合成到屏幕 */
  render(which="live"){
    const gl=this.gl,s=this[which],{p,u}=this.pLit;
    gl.bindFramebuffer(gl.FRAMEBUFFER,null); gl.viewport(0,0,this.W,this.H);
    gl.useProgram(p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D,s.color); gl.uniform1i(u.uC,0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D,s.height); gl.uniform1i(u.uH,1);
    gl.uniform2f(u.uRes,this.W,this.H); gl.uniform1f(u.uWeave,this.weave);
    gl.uniform1f(u.uRelief,this.relief); gl.uniform1f(u.uVarnish,this.varnish);
    gl.uniform3fv(u.uL,this.light);
    gl.bindVertexArray(this.vaoQuad); gl.drawArrays(gl.TRIANGLES,0,3);
    gl.bindVertexArray(null); gl.activeTexture(gl.TEXTURE0);
    this.dirty=false;
  }
  toBlob(type="image/png",q){ this.render(); return new Promise(r=>this.canvas.toBlob(r,type,q)); }
  toDataURL(type="image/png",q){ this.render(); return this.canvas.toDataURL(type,q); }
}

window.OilEngine = OilEngine;
window.OilBrush = BRUSH;
window.OilStrokeFloats = FLOATS;
})();
