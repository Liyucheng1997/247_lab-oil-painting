/**
 * 画师的“手”：在 Web Worker 里决定每一笔落在哪、多大、什么颜色。
 *
 * AI 只负责看和判断（分区、笔势、虚实、焦点、修改意见），这里把判断变成上万笔：
 *  - 笔触顺着形体走：原图的结构张量 + AI 画的笔势线合成方向场
 *  - 画一层、看一眼、再补：每层开始前拿到真实画布的读回图，只在“还不对”的地方落笔
 *  - 每一笔都先试算，能让画面更接近目标才落下
 *  - 大笔到小笔，焦点处精细、次要处概括
 *
 * 整个 worker 写在一个函数里，用 Blob 启动，这样直接双击 index.html（file://）也能跑。
 */
(function(){
"use strict";

function workerMain(){
  const F = 24;
  const B = { wash:0, flat:1, round:2, knife:3, glaze:4, blend:5, scumble:6, line:7 };
  let W=0,H=0,N=0,K=1;
  let ref, tgt, S;                         // 平面存储 [R,G,B] 三个 Float32Array，0..255
  let lum, c2, s2, wS, D;                  // 亮度、方向场（倍角）、方向可信度、精细度
  let regions=[], focal=[], pal=null, style, meta={};
  let visited, vid=0, foot, footN=0;
  let blurCache=new Map(), out=[], seedRnd=7;

  const clamp=(v,a,b)=>v<a?a:v>b?b:v, lerp=(a,b,t)=>a+(b-a)*t;
  const ss=(a,b,x)=>{ x=clamp((x-a)/(b-a),0,1); return x*x*(3-2*x); };
  function rnd(){ seedRnd=(seedRnd+0x6D2B79F5)|0; let t=Math.imul(seedRnd^seedRnd>>>15,1|seedRnd); t=t+Math.imul(t^t>>>7,61|t)^t; return((t^t>>>14)>>>0)/4294967296; }
  const hex=h=>{ const m=/^#?([0-9a-f]{6})$/i.exec(h||""); if(!m) return null; const v=parseInt(m[1],16); return [v>>16,v>>8&255,v&255]; };
  const L=(r,g,b)=>.299*r+.587*g+.114*b;

  /* ---------- 模糊：三次方框逼近高斯 ---------- */
  function box(src,dst,w,h,r,tmp){
    const n=2*r+1;
    for(let y=0;y<h;y++){ const o=y*w; let s=src[o]*(r+1); for(let i=1;i<=r;i++) s+=src[o+Math.min(i,w-1)];
      for(let x=0;x<w;x++){ tmp[o+x]=s/n; s+=src[o+Math.min(x+r+1,w-1)]-src[o+Math.max(x-r,0)]; } }
    for(let x=0;x<w;x++){ let s=tmp[x]*(r+1); for(let i=1;i<=r;i++) s+=tmp[x+Math.min(i,h-1)*w];
      for(let y=0;y<h;y++){ dst[x+y*w]=s/n; s+=tmp[x+Math.min(y+r+1,h-1)*w]-tmp[x+Math.max(y-r,0)*w]; } }
  }
  function blur(a,sigma,w=W,h=H){
    const r=Math.max(1,Math.round(sigma*.95)), t=new Float32Array(a.length), d=new Float32Array(a.length);
    box(a,d,w,h,r,t); box(d,d,w,h,r,t); if(sigma>2) box(d,d,w,h,r,t);
    return d;
  }
  function blurred(planes,key,sigma){
    if(sigma<.7) return planes;
    const k=key+sigma.toFixed(1); let v=blurCache.get(k);
    if(!v){ v=planes.map(p=>blur(p,sigma)); blurCache.set(k,v); }
    return v;
  }

  /* ---------- 看画：亮度、方向、细节 ---------- */
  const STYLES={
    auto:     { len:[4,10], impasto:.55, jitter:5,  snap:.3,  pick:.3,  rmin:1,   thr:1,    broken:0,  brush:null },
    rembrandt:{ len:[4,9],  impasto:.8,  jitter:5,  snap:.45, pick:.38, rmin:1.1, thr:1.05, broken:0,  brush:null, grade:{contrast:.18,value:-.06,warm:.15} },
    vermeer:  { len:[4,9],  impasto:.3,  jitter:3,  snap:.25, pick:.42, rmin:.9,  thr:.9,   broken:0,  brush:"round", grade:{warm:-.08,sat:.06} },
    monet:    { len:[1.8,4],impasto:.8,  jitter:13, snap:.2,  pick:.12, rmin:1.3, thr:.8,   broken:14, brush:"flat", grade:{value:.14,sat:.25,contrast:-.08} },
    vangogh:  { len:[5,13], impasto:1.15,jitter:12, snap:.35, pick:.1,  rmin:1.35, thr:.8,   broken:15, brush:"flat", outline:[26,34,58], grade:{sat:.38,value:.08,contrast:.06} },
    sargent:  { len:[5,12], impasto:.6,  jitter:5,  snap:.35, pick:.24, rmin:1.7, thr:1.15, broken:0,  brush:"flat" },
  };

  function init(m){
    W=m.w; H=m.h; N=W*H; K=m.k; seedRnd=m.seed||7;
    const px=m.px; ref=[0,1,2].map(()=>new Float32Array(N));
    for(let i=0;i<N;i++){ ref[0][i]=px[i*4]; ref[1][i]=px[i*4+1]; ref[2][i]=px[i*4+2]; }
    tgt=ref.map(p=>p.slice()); S=ref.map(()=>new Float32Array(N).fill(230));
    lum=new Float32Array(N); for(let i=0;i<N;i++) lum[i]=L(ref[0][i],ref[1][i],ref[2][i]);
    visited=new Int32Array(N); foot=new Int32Array(N); vid=0;
    regions=[]; focal=[]; pal=null; meta={}; blurCache.clear();
    style={...(STYLES[m.style]||STYLES.auto)}; style.name=m.style; style.quality=m.quality||"standard";
    // 结构张量（三通道一起算，颜色边界也认得出来）
    const xx=new Float32Array(N),yy=new Float32Array(N),xy=new Float32Array(N),mag=new Float32Array(N);
    for(const ch of ref){ const g=blur(ch,1.2);
      for(let y=1;y<H-1;y++) for(let x=1;x<W-1;x++){ const i=y*W+x;
        const gx=(g[i+1]-g[i-1])*2+g[i+1-W]-g[i-1-W]+g[i+1+W]-g[i-1+W], gy=(g[i+W]-g[i-W])*2+g[i+W-1]-g[i-W-1]+g[i+W+1]-g[i-W+1];
        xx[i]+=gx*gx; yy[i]+=gy*gy; xy[i]+=gx*gy; mag[i]+=Math.sqrt(gx*gx+gy*gy)/3; } }
    const A=[3.2,13].map(s=>[blur(xx,s),blur(yy,s),blur(xy,s)]);
    c2=new Float32Array(N); s2=new Float32Array(N); wS=new Float32Array(N);
    for(let i=0;i<N;i++){
      const a=A[0][0][i]+A[1][0][i], b=A[0][1][i]+A[1][1][i], c=A[0][2][i]+A[1][2][i];
      const dx=b-a, dy=-2*c, m2=Math.sqrt(dx*dx+dy*dy)+1e-3, tr=a+b+1e-3;
      c2[i]=dx/m2; s2[i]=dy/m2; wS[i]=clamp((m2/tr)*ss(160,5200,tr)*1.2,0,1);
    }
    // 没有 AI 时的精细度：局部细节 × 居中程度
    const det=blur(mag,W/60); let mx=0; for(let i=0;i<N;i+=7) if(det[i]>mx) mx=det[i];
    D=new Float32Array(N);
    for(let y=0;y<H;y++) for(let x=0;x<W;x++){ const i=y*W+x, dx=(x/W-.5)*1.7, dy=(y/H-.46)*1.7;
      D[i]=clamp(.22+.75*Math.pow(det[i]/mx,.7)*(1.05-.5*(dx*dx+dy*dy)),0,1); }
    let r=0,g=0,b=0; for(let i=0;i<N;i+=5){ r+=ref[0][i]; g+=ref[1][i]; b+=ref[2][i]; }
    const n=N/5, l=L(r/n,g/n,b/n), t=clamp(l/150,.45,1.05);
    return { ground:[r/n*.35+150*t*.65, g/n*.35+112*t*.65, b/n*.35+74*t*.65] };
  }

  /* ---------- 调色：只用有限的几管颜料调出来的颜色 ---------- */
  function buildPalette(list){
    const p=(list||[]).map(q=>hex(q.hex||q.c||q)).filter(Boolean); if(p.length<3){ pal=null; return; }
    p.push([244,240,228],[34,29,26]); const t=[];
    const add=(a,b,k)=>{ const c=[0,1,2].map(i=>{ const g=Math.pow(a[i]/255,.7)*(1-k)+Math.pow(b[i]/255,.7)*k; return Math.pow(g,1/.7)*255; }); t.push([c[0]-c[1], c[2]-c[1]*.5-c[0]*.5]); };
    for(let i=0;i<p.length;i++) for(let j=i;j<p.length;j++){ if(i===j) add(p[i],p[i],0); else for(const k of [.2,.4,.6,.8]) add(p[i],p[j],k); }
    pal=t;
  }
  // 只把色相往调色盘靠，明度不动 —— 素描关系不能因为颜料少就乱
  function snap(c,k){
    if(!pal||k<=0) return c;
    const u=c[0]-c[1], v=c[2]-c[1]*.5-c[0]*.5; let bu=u,bv=v,bd=1e9;
    for(const q of pal){ const d=(q[0]-u)*(q[0]-u)+(q[1]-v)*(q[1]-v); if(d<bd){ bd=d; bu=q[0]; bv=q[1]; } }
    const f=k*Math.exp(-bd/1800), nu=lerp(u,bu,f), nv=lerp(v,bv,f), l=L(c[0],c[1],c[2]);
    // r-g=nu, b-g/2-r/2=nv → 由亮度解回 rgb
    const g=l-.299*nu-.114*(nv+nu*.5), r=g+nu, b=nv+g+nu*.5;
    return [r,g,b];
  }

  /* ---------- 分区 ---------- */
  function polyMask(polys,w,h,sx,sy){
    const m=new Float32Array(w*h);
    for(const poly of polys){ const n=poly.length; if(n<3) continue;
      for(let y=0;y<h;y++){ const Y=(y+.5)*sy, xs=[];
        for(let i=0,j=n-1;i<n;j=i++){ const a=poly[i],b=poly[j]; if((a[1]>Y)!==(b[1]>Y)) xs.push((b[0]-a[0])*(Y-a[1])/(b[1]-a[1])+a[0]); }
        xs.sort((a,b)=>a-b);
        for(let k=0;k+1<xs.length;k+=2) for(let x=Math.max(0,Math.ceil(xs[k]/sx-.5)),e=Math.min(w-1,Math.floor(xs[k+1]/sx-.5));x<=e;x++) m[y*w+x]=1; } }
    return m;
  }
  // AI 圈的轮廓是粗的；用导向滤波把边界吸附到画里真实的边缘上
  let half=null;
  function refine(mask,w,h){
    if(!half){ half=new Float32Array(w*h); const g=blur(lum,1.5);
      for(let y=0;y<h;y++) for(let x=0;x<w;x++) half[y*w+x]=g[Math.min(H-1,y*2)*W+Math.min(W-1,x*2)]/255; }
    const I=half, r=Math.round(w/32), n=w*h, t=new Float32Array(n), bx=a=>{ const d=new Float32Array(n); box(a,d,w,h,r,t); return d; };
    const mI=bx(I), mp=bx(mask), Ip=new Float32Array(n), II=new Float32Array(n);
    for(let i=0;i<n;i++){ Ip[i]=I[i]*mask[i]; II[i]=I[i]*I[i]; }
    const mIp=bx(Ip), mII=bx(II), a=new Float32Array(n), b=new Float32Array(n);
    for(let i=0;i<n;i++){ a[i]=(mIp[i]-mI[i]*mp[i])/(mII[i]-mI[i]*mI[i]+.0006); b[i]=mp[i]-a[i]*mI[i]; }
    const ma=bx(a), mb=bx(b), q=new Float32Array(n);
    // 离轮廓远的地方仍以 AI 的判断为准
    for(let i=0;i<n;i++){ const g=ma[i]*I[i]+mb[i], sure=Math.abs(mp[i]-.5)*2; q[i]=lerp(g,mask[i],ss(.55,.95,sure)); }
    return q;
  }
  function gradePixel(i,g,k){
    let r=tgt[0][i],gg=tgt[1][i],b=tgt[2][i]; const l=L(r,gg,b);
    let nl=128+(l-128)*(1+(g.contrast||0)*k)+(g.value||0)*60*k; const f=nl/Math.max(l,4), s=1+(g.sat||0)*k;
    const warm=(g.warm||0)*k*22;
    r=nl+(r*f-nl)*s+warm; gg=nl+(gg*f-nl)*s+warm*.18; b=nl+(b*f-nl)*s-warm;
    tgt[0][i]=clamp(r,0,255); tgt[1][i]=clamp(gg,0,255); tgt[2][i]=clamp(b,0,255);
  }
  function setMeta(m){
    meta=m||{}; buildPalette(meta.palette);
    if(style.name==="auto"){ if(isFinite(meta.impasto)) style.impasto=lerp(.25,1.1,clamp(+meta.impasto,0,1)); if(isFinite(meta.boldness)){ const b=clamp(+meta.boldness,0,1); style.thr=lerp(.85,1.2,b); style.rmin=lerp(.9,1.6,b); } }
    const g=meta.grade||style.grade||{}, lim=style.name==="auto"?.12:.28, cl=v=>clamp(+v||0,-lim,lim);
    const gr={contrast:cl(g.contrast),value:cl(g.value),sat:cl(g.sat),warm:cl(g.warm)*1.1};
    if(gr.contrast||gr.value||gr.sat||gr.warm) for(let i=0;i<N;i++) gradePixel(i,gr,1);
    blurCache.clear();
  }
  function addRegion(r){
    const w=W>>1,h=H>>1;
    const polys=(r.poly&&r.poly[0]&&Array.isArray(r.poly[0][0])?r.poly:[r.poly||[]]).map(p=>p.filter(q=>q&&isFinite(q[0])&&isFinite(q[1])));
    const m=refine(polyMask(polys,w,h,2,2),w,h);
    const flow=[]; const fl=r.flow&&r.flow[0]&&Array.isArray(r.flow[0][0])?r.flow:(r.flow?[r.flow]:[]);
    for(const line of fl) for(let i=1;i<line.length;i++){ const [x0,y0]=line[i-1],[x1,y1]=line[i],d=Math.hypot(x1-x0,y1-y0); if(!(d>1)) continue;
      const n=Math.max(1,Math.round(d/(W/14))), a=2*Math.atan2(y1-y0,x1-x0); for(let k=0;k<n;k++){ const t=(k+.5)/n; flow.push([x0+(x1-x0)*t,y0+(y1-y0)*t,Math.cos(a),Math.sin(a)]); } }
    const reg={ i:regions.length, name:r.name||"", m, flow, brush:r.brush, detail:clamp(isFinite(r.detail)?+r.detail:.5,0,1), edge:r.edge||"firm", load:clamp(isFinite(r.load)?+r.load:.5,0,1), size:clamp(isFinite(r.size)?+r.size:1,.5,2) };
    const lim=style.name==="auto"?.15:.24, cl=v=>clamp(+v||0,-lim,lim), a=r.adjust||{}, g={value:cl(a.value),sat:cl(a.sat),warm:cl(a.warm)};
    if(g.value||g.sat||g.warm){ for(let y=0;y<H;y++) for(let x=0;x<W;x++){ const k=clamp(m[Math.min(h-1,y>>1)*w+Math.min(w-1,x>>1)],0,1); if(k>.02) gradePixel(y*W+x,g,k); } blurCache.clear(); }
    regions.push(reg); return reg;
  }
  let label=null;
  function finalizeRegions(){
    const w=W>>1,h=H>>1; label=new Uint8Array(N);
    for(let y=0;y<H;y++) for(let x=0;x<W;x++){ const j=Math.min(h-1,y>>1)*w+Math.min(w-1,x>>1); let k=0; for(let r=regions.length-1;r>=0;r--) if(regions[r].m[j]>.5){ k=r+1; break; } label[y*W+x]=k; }
    if(regions.length){ const d=new Float32Array(N); for(let i=0;i<N;i++){ const r=regions[label[i]-1]; d[i]=r?r.detail:.35; } D=blur(d,W/150); }
    for(const f of focal) bumpDetail(f,f.k??1);
  }
  const ell=(e,x,y)=>{ const u=(x-e[0])/Math.max(4,e[2]), v=(y-e[1])/Math.max(4,e[3]); return 1-ss(.7,1.25,Math.sqrt(u*u+v*v)); };
  function eachEll(e,fn){ const x0=Math.max(0,e[0]-e[2]*1.3|0),x1=Math.min(W-1,e[0]+e[2]*1.3|0),y0=Math.max(0,e[1]-e[3]*1.3|0),y1=Math.min(H-1,e[1]+e[3]*1.3|0);
    for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++){ const k=ell(e,x,y); if(k>0) fn(y*W+x,k,x,y); } }
  function bumpDetail(f,k){ eachEll(f.e,(i,q)=>{ D[i]=Math.max(D[i],q*(.62+.38*k)); }); }

  /* ---------- 方向场 ---------- */
  function dirAt(x,y,reg,o){
    const i=(y|0)*W+(x|0); let w=wS[i], c=c2[i]*w, s=s2[i]*w;
    if(reg&&reg.flow.length){ let fc=0,fs=0,fw=0; const e=W*W*.0016; for(const q of reg.flow){ const dx=q[0]-x,dy=q[1]-y,g=1/(dx*dx+dy*dy+e); fc+=q[2]*g; fs+=q[3]*g; fw+=g; }
      const k=(1-w*.8)*.9/fw; c+=fc*k; s+=fs*k; }
    else { const k=(1-w)*.55; c+=c2[i]*k; s+=s2[i]*k; c+=-.17*(1-w)*.4; s+=-.98*(1-w)*.4; }
    o[0]=.5*Math.atan2(s,c); return o;
  }

  /* ---------- 一笔 ---------- */
  const tmpA=[0], fwd=new Float32Array(256), back=new Float32Array(256), pt=new Float32Array(8);
  function traceHalf(x,y,ang,R,T,c,maxL,tol,buf,maskFn,reg){
    let n=0,len=0,a=ang; const st=Math.max(1.2,R*.85);
    while(len<maxL&&n<120){
      const nx=x+Math.cos(a)*st, ny=y+Math.sin(a)*st;
      if(nx<0||ny<0||nx>=W||ny>=H) break; const i=(ny|0)*W+(nx|0);
      const dr=T[0][i]-c[0],dg=T[1][i]-c[1],db=T[2][i]-c[2];
      if(len>R*.8&&(dr*dr+dg*dg+db*db>tol*tol||(maskFn&&!maskFn(i,nx,ny)))) break;
      x=nx;y=ny;len+=st; buf[n*2]=x; buf[n*2+1]=y; n++;
      dirAt(x,y,reg,tmpA); let d=tmpA[0]-a; d-=Math.PI*Math.round(d/Math.PI); if(Math.abs(d)>1.15) break; a+=d*.6;
    }
    return n;
  }
  function trace(x,y,R,T,maxL,tol,maskFn,reg){
    const i0=(y|0)*W+(x|0), c=[T[0][i0],T[1][i0],T[2][i0]]; dirAt(x,y,reg,tmpA);
    let a=tmpA[0]+(rnd()-.5)*(style.name==="monet"?.7:.22); if(rnd()<.5) a+=Math.PI;
    const nb=traceHalf(x,y,a+Math.PI,R,T,c,maxL*.45,tol,back,maskFn,reg), nf=traceHalf(x,y,a,R,T,c,maxL*.55,tol,fwd,maskFn,reg);
    const n=nb+nf+1, gx=k=>k<nb?back[(nb-1-k)*2]:k===nb?x:fwd[(k-nb-1)*2], gy=k=>k<nb?back[(nb-1-k)*2+1]:k===nb?y:fwd[(k-nb-1)*2+1];
    if(n<3){ const l=R*1.5; for(let k=0;k<4;k++){ const t=(k/3-.5)*2*l; pt[k*2]=x+Math.cos(a)*t; pt[k*2+1]=y+Math.sin(a)*t; } return l*2; }
    for(let k=0;k<4;k++){ const f=k/3*(n-1),j=Math.min(n-2,f|0),t=f-j; pt[k*2]=lerp(gx(j),gx(j+1),t); pt[k*2+1]=lerp(gy(j),gy(j+1),t); }
    // 两端各探出半个笔宽，笔触互相搭接
    const ext=(x,y)=>Math.min(x,y,W-x,H-y)<R*1.6?1.9*R:.45*R; let e=ext(pt[0],pt[1]),dx=pt[0]-pt[2],dy=pt[1]-pt[3],d=Math.hypot(dx,dy)||1; pt[0]+=dx/d*e; pt[1]+=dy/d*e; e=ext(pt[6],pt[7]); dx=pt[6]-pt[4];dy=pt[7]-pt[5];d=Math.hypot(dx,dy)||1; pt[6]+=dx/d*e; pt[7]+=dy/d*e;
    return Math.hypot(pt[2]-pt[0],pt[3]-pt[1])+Math.hypot(pt[4]-pt[2],pt[5]-pt[3])+Math.hypot(pt[6]-pt[4],pt[7]-pt[5]);
  }
  const cu=(k,u)=>{ const a=u,b=u-1/3,c=u-2/3,d=u-1; return pt[k]*(-4.5*b*c*d)+pt[k+2]*(13.5*a*c*d)+pt[k+4]*(-13.5*a*b*d)+pt[k+6]*(4.5*a*b*c); };
  function footprint(R,len){
    vid++; footN=0; const n=Math.max(2,Math.ceil(len/(R*.7))), r=R*.9, r2=r*r; let mid=0;
    for(let k=0;k<=n;k++){ const cx=cu(0,k/n),cy=cu(1,k/n); if(k===(n>>1)+1) mid=footN;
      for(let y=Math.max(0,Math.ceil(cy-r)),ye=Math.min(H-1,cy+r);y<=ye;y++){ const dy=y-cy,hw=Math.sqrt(Math.max(0,r2-dy*dy)),o=y*W;
        for(let x=Math.max(0,Math.ceil(cx-hw)),xe=Math.min(W-1,cx+hw);x<=xe;x++){ const i=o+x; if(visited[i]!==vid){ visited[i]=vid; foot[footN++]=i; } } } }
    return mid||footN>>1;
  }
  function mean(T,a,b){ let r=0,g=0,bb=0; const st=Math.max(1,(b-a)/240|0); let n=0; for(let k=a;k<b;k+=st){ const i=foot[k]; r+=T[0][i]; g+=T[1][i]; bb+=T[2][i]; n++; } return n?[r/n,g/n,bb/n]:[0,0,0]; }
  const e2=(r,g,b)=>r*r*.9+g*g*1.5+b*b*.6;
  function push(o){
    out.push(pt[0]*K,pt[1]*K,pt[2]*K,pt[3]*K,pt[4]*K,pt[5]*K,pt[6]*K,pt[7]*K,
      clamp(o.c[0]/255,0,1),clamp(o.c[1]/255,0,1),clamp(o.c[2]/255,0,1),o.a, Math.max(.7,o.R*K),rnd(),o.load,o.b, 0,1,o.len*K,o.pick||0,
      clamp(o.c1[0]/255,0,1),clamp(o.c1[1]/255,0,1),clamp(o.c1[2]/255,0,1),o.dry||0);
  }
  function take(){ const a=new Float32Array(out); out=[]; return a; }

  /* ---------- 一层：在“还不对”的地方落笔 ---------- */
  function layer(o){
    const {R,T,Tk,thr,alpha=.9,maxN=1e9,reg=null,maskFn=null,loadK=1,brush=null,dry=.22,gate=true,tol=46,gain=.12,snapK=style.snap}=o;
    const TB=blurred(T,Tk,R*.55), g=Math.max(2,R*(o.grid||1.05)), seeds=[], st=Math.max(1,g/5|0), tile=Math.max(R*7,W/9);
    for(let cy=0;cy<H;cy+=g) for(let cx=0;cx<W;cx+=g){
      let bx=-1,by=0,be=0,sum=0,n=0;
      for(let y=cy|0,ye=Math.min(H,cy+g);y<ye;y+=st) for(let x=cx|0,xe=Math.min(W,cx+g);x<xe;x+=st){ const i=y*W+x;
        if(maskFn&&!maskFn(i,x,y)) continue; if(gate&&R<(.95+9.5*Math.pow(1-D[i],1.7))*style.rmin*.92) continue;
        const e=e2(TB[0][i]-S[0][i],TB[1][i]-S[1][i],TB[2][i]-S[2][i]); sum+=e; n++; if(e>be){ be=e; bx=x; by=y; } }
      if(bx<0) continue; const rim=cx<g||cy<g||cx+g*1.5>W||cy+g*1.5>H, t=thr*style.thr*(gate?1.45-.75*D[by*W+bx]:1)*(rim?.7:1); if(sum/n<t*t&&be<t*t*5) continue;
      const lr=label&&!reg?label[by*W+bx]:0, ty=cy/tile|0, tx=(cx/tile)|0;
      seeds.push([bx,by,lr*1e6+(ty*100+(ty&1?99-tx:tx))*100+(TB[0][by*W+bx]+TB[1][by*W+bx])/6+rnd()*30,t]);
    }
    seeds.sort((a,b)=>a[2]-b[2]); let made=0;
    for(const [x,y,,t] of seeds){ if(made>=maxN) break; const i=y*W+x;
      if(e2(TB[0][i]-S[0][i],TB[1][i]-S[1][i],TB[2][i]-S[2][i])<t*t*.45) continue;
      const rg=reg||(label&&label[i]?regions[label[i]-1]:null), r=R*(rg?lerp(1,rg.size,R>5?1:.3):1)*(.82+rnd()*.36);
      const len=trace(x,y,r,TB,r*lerp(style.len[0],style.len[1],rnd())*(R<3?1.25:1),tol,maskFn,rg), mid=footprint(r,len); if(!footN) continue;
      let c=mean(T,0,mid), c1=mean(T,mid,footN);
      if(snapK>0){ c=snap(c,snapK); c1=snap(c1,snapK); }
      const j=style.jitter*clamp(R/12,.25,1); if(j>0){ const q=(rnd()-.5)*j*1.3; for(let k=0;k<3;k++){ const w=q+(rnd()-.5)*j; c[k]+=w; c1[k]+=w; } }
      if(style.broken&&R<16){ const q=(rnd()-.5)*2*style.broken,l=L(...c); c=[c[0]+q,c[1]-q*.15,c[2]-q]; c1=[c1[0]+q*.6,c1[1],c1[2]-q*.6]; const f=l-L(...c); c=c.map(v=>v+f); }
      // 试算：这一笔有没有让画面更对
      let d=0; const sp=Math.max(1,footN/500|0); let n=0;
      for(let k=0;k<footN;k+=sp){ const p=foot[k],q=k<mid?c:c1; const a0=T[0][p]-S[0][p],a1=T[1][p]-S[1][p],a2=T[2][p]-S[2][p]; d+=e2(a0,a1,a2)-e2(a0*(1-alpha)+(T[0][p]-q[0])*alpha,a1*(1-alpha)+(T[1][p]-q[1])*alpha,a2*(1-alpha)+(T[2][p]-q[2])*alpha); n++; }
      if(d/n<t*t*gain) continue;
      for(let k=0;k<footN;k++){ const p=foot[k],q=k<mid?c:c1; S[0][p]+=(q[0]-S[0][p])*alpha; S[1][p]+=(q[1]-S[1][p])*alpha; S[2][p]+=(q[2]-S[2][p])*alpha; }
      const lv=L(...c)/255, tech=brush||(R<3?"round":style.brush&&R<20?style.brush:(rg&&rg.brush)||(R>9?"flat":rnd()<.5?"flat":"round"));
      const b=B[tech==="sfumato"?"round":tech==="fan"?"flat":tech]??B.flat;
      push({ c,c1,a:alpha,R:r,b,len, load:style.impasto*loadK*(.12+.95*Math.pow(lv,1.6))*(rg?.35+1.1*rg.load:.8)*clamp(r/U(11),.22,1), pick:style.pick*(tech==="sfumato"?1.6:1)*(R<4?.4:1), dry:tech==="scumble"?.42:tech==="fan"?.36:R<4?.06:dry });
      made++;
    }
    return made;
  }

  /* ---------- 各个阶段 ---------- */
  function ground(c){
    const R=Math.max(W,H)/9, n=Math.ceil(H/(R*.8))+1;
    for(let p=0;p<2;p++) for(let k=0;k<n;k++){ const y=k*R*.8-(p?R*.4:0), rev=(k+p)&1, j=()=> (rnd()-.5)*R*.5;
      const xs=[-R*.6,W*.32,W*.68,W+R*.6]; if(rev) xs.reverse(); for(let q=0;q<4;q++){ pt[q*2]=xs[q]; pt[q*2+1]=y+j(); }
      const v=(rnd()-.5)*9, cc=c.map(a=>a+v); push({c:cc,c1:cc.map(a=>a-6),a:p?.5:.97,R,b:p?B.flat:B.wash,len:W+R,load:.12,pick:.15,dry:p?.45:0}); }
    for(let k=0;k<3;k++) S[k].fill(c[k]); return take();
  }
  // 起形：沿边缘脊线勾线，长而强的先画
  function contours(sig,maxN,minLen,sub){
    const g=blur(lum,sig), mg=new Float32Array(N), gx=new Float32Array(N), gy=new Float32Array(N); let mx=0;
    for(let y=1;y<H-1;y++) for(let x=1;x<W-1;x++){ const i=y*W+x; gx[i]=g[i+1]-g[i-1]; gy[i]=g[i+W]-g[i-W]; mg[i]=Math.hypot(gx[i],gy[i]); if(mg[i]>mx) mx=mg[i]; }
    const hi=[]; const ed=new Uint8Array(N), lo=mx*.05;
    for(let y=2;y<H-2;y++) for(let x=2;x<W-2;x++){ const i=y*W+x,m=mg[i]; if(m<lo) continue; const ux=gx[i]/m,uy=gy[i]/m, a=mg[Math.round(y+uy)*W+Math.round(x+ux)], b=mg[Math.round(y-uy)*W+Math.round(x-ux)]; if(m>=a&&m>=b){ ed[i]=1; if(m>mx*.13) hi.push(i); } }
    hi.sort((a,b)=>mg[b]-mg[a]); const lines=[];
    const walk=(i,sg)=>{ const o=[]; let x=i%W,y=i/W|0,px=-gy[i]*sg,py=gx[i]*sg; for(let n=0;n<900;n++){ let b=-1,bs=.1; const pl=Math.hypot(px,py)||1; for(let dy=-2;dy<=2;dy++) for(let dx=-2;dx<=2;dx++){ if(!dx&&!dy) continue; const q=(y+dy)*W+x+dx; if(x+dx<2||y+dy<2||x+dx>=W-2||y+dy>=H-2||!ed[q]) continue; const s=(dx*px+dy*py)/(Math.hypot(dx,dy)*pl)-.12*Math.hypot(dx,dy)+mg[q]/mx*.3; if(s>bs){ bs=s; b=q; } } if(b<0) break; const nx=b%W,ny=b/W|0; px=px/pl*.6+(nx-x)*.4; py=py/pl*.6+(ny-y)*.4; x=nx;y=ny; for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) ed[(y+dy)*W+x+dx]=0; o.push([x,y]); } return o; };
    for(const i of hi){ if(!ed[i]) continue; ed[i]=0; const a=walk(i,1),b=walk(i,-1).reverse(), ln=[...b,[i%W,i/W|0],...a]; if(ln.length*1.3<minLen) continue; let s=0; for(const q of ln) s+=mg[q[1]*W+q[0]]; s/=ln.length; lines.push([ln,s/mx,Math.pow(s,.6)*Math.sqrt(ln.length)*(sub?1:(.5+D[i]))]); }
    lines.sort((a,b)=>b[2]-a[2]); const rest=lines.slice(0,maxN), out=[]; let x=W*.5,y=H*.2;       // 就近接着画下一条，手不用满画布乱跳
    while(rest.length){ let bi=0,bd=1e9,rv=false; rest.forEach((l,k)=>{ const p=l[0][0],q=l[0][l[0].length-1], a=Math.hypot(p[0]-x,p[1]-y), b=Math.hypot(q[0]-x,q[1]-y), d=Math.min(a,b)-l[2]*.5; if(d<bd){ bd=d; bi=k; rv=b<a; } }); const l=rest.splice(bi,1)[0]; if(rv) l[0].reverse(); const e=l[0][l[0].length-1]; x=e[0]; y=e[1]; out.push(l); }
    return out;
  }
  function drawLines(lines,col,R,al,seg){
    for(const [ln,s] of lines) for(let k=0;k<ln.length-8;k+=seg*.92|0){ const e=Math.min(ln.length-1,k+seg); let len=0; const w=(rnd()-.5)*1.4;
      for(let q=0;q<4;q++){ const p=ln[Math.round(lerp(k,e,q/3))]; pt[q*2]=p[0]+w; pt[q*2+1]=p[1]+w; if(q) len+=Math.hypot(pt[q*2]-pt[q*2-2],pt[q*2+1]-pt[q*2-1]); }
      const v=(rnd()-.5)*14, c=col.map(a=>a+v); push({c,c1:c,a:al*(.5+.5*Math.min(1,s*3)),R:R*(.75+rnd()*.5),b:B.line,len,load:.08,dry:.3}); }
  }
  function drawing(){ drawLines(contours(2.2,170,34),[62,40,26],W/560,.85,62); drawLines(contours(4.5,40,120,true),[74,46,28],W/330,.5,120); return take(); }
  function grisaille(gc){
    const T=[0,1,2].map(()=>new Float32Array(N)), a=[52,34,24], b=gc, c=[222,204,174], g=blur(lum,1.5);
    for(let i=0;i<N;i++){ const v=g[i]/255; for(let k=0;k<3;k++) T[k][i]=v<.5?lerp(a[k],b[k],ss(.05,.5,v)):lerp(b[k],c[k],ss(.5,.95,v)); }
    blurCache.clear(); const s0=style.jitter,b0=style.broken; style.jitter=4; style.broken=0;
    const parts=[]; for(const R of [W/34,W/70]){ layer({R,T,Tk:"g",thr:R>W/50?20:17,alpha:.72,gate:false,snapK:0,brush:"flat",dry:.4,loadK:.3,tol:60}); parts.push(take()); }
    style.jitter=s0; style.broken=b0; blurCache.clear(); return parts;
  }
  const U=v=>v*Math.max(W,H)/1200;                         // 尺寸按 1200 长边标定
  function blockRegion(r){
    const w=W>>1,h=H>>1,m=r.m, f=(i,x,y)=>m[Math.min(h-1,y>>1)*w+Math.min(w-1,x>>1)]>.42;
    layer({R:U(38),T:tgt,Tk:"t",thr:15,reg:r,maskFn:f,gate:false,loadK:.55,brush:r.brush==="round"||r.brush==="sfumato"?"flat":null,dry:.3,tol:50});
    layer({R:U(21),T:tgt,Tk:"t",thr:16,reg:r,maskFn:f,gate:false,loadK:.65,dry:.26,tol:46}); return take();
  }
  function wholeBlock(){ if(!regions.length) layer({R:U(38),T:tgt,Tk:"t",thr:15,gate:false,loadK:.55,brush:"flat",dry:.3,tol:50}); layer({R:U(21),T:tgt,Tk:"t",thr:17,gate:false,loadK:.65,dry:.25,tol:46}); return take(); }
  function sfumato(){
    const TB=blurred(tgt,"t",U(4)), R0=U(8), g=R0*1.5;
    for(let y=g;y<H-g;y+=g) for(let x=g;x<W-g;x+=g){ const px=(x+(rnd()-.5)*g)|0,py=(y+(rnd()-.5)*g)|0,i=py*W+px,r=label&&label[i]?regions[label[i]-1]:null;
      const soft=r?(r.brush==="sfumato"?1:r.edge==="lost"?.9:r.edge==="soft"?.6:0):(style.name==="vermeer"?.5:0); if(!soft||rnd()>soft) continue;
      const d=Math.abs(TB[0][i]-TB[0][Math.min(N-1,i+(R0|0))])+Math.abs(TB[0][i]-TB[0][Math.min(N-1,i+(R0|0)*W)]); if(d<3||d>70) continue;
      const len=trace(px,py,R0*.8,TB,R0*6,60,null,r); push({c:[128,128,128],c1:[128,128,128],a:.5*soft,R:R0*(.7+rnd()*.5),b:B.blend,len,load:.05,pick:1}); }
    return take();
  }
  function fineLayer(R,thr,maskFn,loadK){ layer({R:U(R),T:tgt,Tk:"t",thr,maskFn,loadK:loadK||1,alpha:R<3?.94:.9,dry:R<8?.12:.2,tol:R<4?30:40,grid:R<2.5?1.3:1.1,snapK:style.snap*(R>8?.8:R>3?.4:.12),gain:R<3?.16:.12,gate:!maskFn}); return take(); }
  function highlights(maxN,maskFn,boost=1){
    const l=new Float32Array(N); for(let i=0;i<N;i++) l[i]=L(tgt[0][i],tgt[1][i],tgt[2][i]);
    const a=blur(l,U(2)), b=blur(l,U(12)), c=[], r=Math.max(3,U(6)|0);
    for(let y=r;y<H-r;y+=2) for(let x=r;x<W-r;x+=2){ const i=y*W+x, d=a[i]-b[i]; if(d<20||a[i]<140||(maskFn&&!maskFn(i,x,y))) continue; let ok=true; for(let q=-r;q<=r&&ok;q+=2) for(let p=-r;p<=r;p+=2) if(a[i+p+q*W]>a[i]){ ok=false; break; } if(ok) c.push([x,y,d*(.25+D[i])*Math.pow(a[i]/255,2)]); }
    c.sort((p,q)=>q[2]-p[2]); c.length=Math.min(c.length,maxN); c.sort((p,q)=>((p[1]/(H/5)|0)-(q[1]/(H/5)|0))||(((p[1]/(H/5)|0)&1)?q[0]-p[0]:p[0]-q[0])); let n=0;
    for(const [x,y,s] of c){ if(n>=maxN) break; const i=y*W+x, R=U(clamp(1.5+s*.05,1.6,style.name==="vangogh"||style.name==="monet"?6:4.2)), len=trace(x,y,R,tgt,R*(2+rnd()*4),34,null,label&&label[i]?regions[label[i]-1]:null); footprint(R,len); const q=mean(tgt,0,footN).map(v=>v*1.02+3);
      push({c:q,c1:q,a:.9,R,b:B.round,len,load:Math.min(.65,.2+style.impasto*.5)*boost,dry:.08,pick:.2}); n++; }
    return take();
  }
  // AI 亲手点的几笔：位置吸附到附近真正的亮点 / 暗点，颜色一半听 AI、一半听画面
  function accents(list){
    for(const s of list){ const p=(s.p||[]).filter(q=>q&&isFinite(q[0])&&isFinite(q[1])); if(!p.length) continue; const c=hex(s.c)||[240,235,220], light=L(...c)>120, r=U(8)|0;
      let mx=0,my=0; for(const q of p){ mx+=q[0]; my+=q[1]; } mx/=p.length; my/=p.length; let bv=-1e9,bx=mx,by=my;
      for(let y=Math.max(0,my-r|0);y<=Math.min(H-1,my+r);y++) for(let x=Math.max(0,mx-r|0);x<=Math.min(W-1,mx+r);x++){ const v=(light?1:-1)*lum[y*W+x]-Math.hypot(x-mx,y-my)*1.5; if(v>bv){ bv=v; bx=x; by=y; } }
      const ox=(bx-mx),oy=(by-my), R=U(clamp((+s.w||5)/2.4,1,5)); let len=0;
      for(let k=0;k<4;k++){ const f=k/3*(p.length-1),j=Math.min(Math.max(0,p.length-2),f|0),t=f-j,q0=p[j],q1=p[Math.min(p.length-1,j+1)]; pt[k*2]=clamp(lerp(q0[0],q1[0],t)+ox,0,W-1); pt[k*2+1]=clamp(lerp(q0[1],q1[1],t)+oy,0,H-1); if(k) len+=Math.hypot(pt[k*2]-pt[k*2-2],pt[k*2+1]-pt[k*2-1]); }
      if(len<R*2){ const a=dirAt(clamp(bx,0,W-1),clamp(by,0,H-1),null,tmpA)[0]; for(let k=0;k<4;k++){ const t=(k/3-.5)*R*3; pt[k*2]=bx+Math.cos(a)*t; pt[k*2+1]=by+Math.sin(a)*t; } len=R*3; }
      if(len>R*8){ const f=R*8/len, mx2=(pt[0]+pt[6])/2, my2=(pt[1]+pt[7])/2; for(let k=0;k<4;k++){ pt[k*2]=lerp(mx2,pt[k*2],f); pt[k*2+1]=lerp(my2,pt[k*2+1],f); } len=R*8; }
      footprint(R,len); if(!footN) continue; const m=mean(tgt,0,footN), dl=L(...c)-L(...m); if(Math.abs(dl)>105) continue;
      const q=m.map((v,k)=>v+(c[k]-v)*Math.min(.34,26/Math.max(1,Math.abs(dl))));          // 比周围最多亮 / 暗一档，免得变成贴上去的点
      push({c:q,c1:q,a:.92,R,b:B.round,len,load:light?Math.min(.6,.25+style.impasto*.5)*clamp(R*5/len,.3,1):.12,dry:.12,pick:.25}); }
    return take();
  }
  function glaze(){ const c=hex(meta.glaze); if(!c) return take(); const R=W/8; for(let k=0;k<7;k++){ const y=H*(k+.5)/7; pt[0]=-R;pt[1]=y;pt[2]=W*.33;pt[3]=y+(rnd()-.5)*R;pt[4]=W*.66;pt[5]=y+(rnd()-.5)*R;pt[6]=W+R;pt[7]=y; push({c,c1:c,a:.045,R,b:B.glaze,len:W+2*R,load:.1}); } return take(); }
  function fix(f){
    const e=f.e.map(Number), k=clamp(isFinite(f.k)?+f.k:.5,.1,1), m=(i,x,y)=>ell(e,x,y)>.35, G={ darken:{value:-.32*k}, lighten:{value:.32*k}, warm:{warm:.55*k}, cool:{warm:-.55*k}, saturate:{sat:.3*k}, mute:{sat:-.3*k} }[f.op];
    if(G){ eachEll(e,(i,q)=>gradePixel(i,G,q)); blurCache.clear(); layer({R:U(9),T:tgt,Tk:"t",thr:9,maskFn:m,gate:false,tol:36}); layer({R:U(4),T:tgt,Tk:"t",thr:10,maskFn:m,gate:false,tol:30}); return take(); }
    if(f.op==="soften"){ const TB=blurred(tgt,"t",U(4)), R=U(7); for(let n=0,c=clamp(e[2]*e[3]*3.14/(R*R*7),4,140);n<c;n++){ const a=rnd()*6.283,r=Math.sqrt(rnd())*.95,x=e[0]+Math.cos(a)*e[2]*r,y=e[1]+Math.sin(a)*e[3]*r; if(x<1||y<1||x>=W-1||y>=H-1) continue; const len=trace(x|0,y|0,R,TB,R*5,60,null,null); push({c:[128,128,128],c1:[128,128,128],a:.45*k+.15,R:R*(.7+rnd()*.5),b:B.blend,len,load:.05,pick:1}); } return take(); }
    if(f.op==="simplify"){ layer({R:U(13),T:blurred(tgt,"t",U(8)),Tk:"smp",thr:7,maskFn:m,gate:false,tol:50}); blurCache.clear(); return take(); }
    if(f.op==="thicken") return highlights(Math.round(10+22*k),m,1.35);
    bumpDetail({e},1); for(const R of [5,2.6,1.5]) layer({R:U(R),T:tgt,Tk:"t",thr:R>3?9:8,maskFn:m,gate:false,tol:28,grid:1.15,snapK:.1,dry:.08}); return take();
  }

  const CMD={
    init:m=>init(m), ground:m=>({data:ground(m.c)}), drawing:()=>({data:drawing()}), grisaille:m=>({parts:grisaille(m.c)}),
    meta:m=>{ setMeta(m.meta); return {}; },
    region:m=>{ const r=addRegion(m.region); return {data:blockRegion(r)}; },
    finalize:m=>{ if(!meta.palette&&style.grade) setMeta({}); focal=m.focal||[]; finalizeRegions(); return {}; },
    wholeBlock:()=>({data:wholeBlock()}), sfumato:()=>({data:sfumato()}),
    fine:m=>({data:fineLayer(m.R,m.thr)}), highlights:m=>({data:highlights(m.n)}), accents:m=>({data:accents(m.list)}), glaze:()=>({data:glaze()}),
    outline:()=>{ if(style.outline){ const cut=[];                      // 只勾外形；走到五官这类精细处就断开
        for(const l of contours(5,34,110,true)){ if(l[1]<.24) continue; let run=[]; for(const p of [...l[0],null]){ if(p&&D[p[1]*W+p[0]]<.56) run.push(p); else { if(run.length>70) cut.push([run,l[1]]); run=[]; } } }
        drawLines(cut,style.outline,W/360,.62,46); } return {data:take()}; },
    fix:m=>({data:fix(m.fix)}),
    error:()=>{ let e=0; for(let i=0;i<N;i+=3) e+=Math.sqrt(e2(tgt[0][i]-S[0][i],tgt[1][i]-S[1][i],tgt[2][i]-S[2][i])/3); return {err:e/(N/3)}; },
  };
  self.onmessage=ev=>{ const m=ev.data; try{
      if(m.S&&S) for(let i=0,p=m.S;i<N;i++){ S[0][i]=p[i*4]; S[1][i]=p[i*4+1]; S[2][i]=p[i*4+2]; }
      if(m.cmd==="init") half=label=null;
      const t=performance.now(), r=CMD[m.cmd](m)||{}; r.id=m.id; r.ms=performance.now()-t;
      self.postMessage(r,[...(r.data?[r.data.buffer]:[]),...(r.parts||[]).map(p=>p.buffer)]);
    }catch(e){ self.postMessage({id:m.id,error:e.stack||String(e)}); } };
}

class OilPlanner{
  constructor(){
    const url=URL.createObjectURL(new Blob([`(${workerMain})()`],{type:"text/javascript"}));
    this.w=new Worker(url); URL.revokeObjectURL(url); this.id=0; this.wait=new Map();
    this.w.onmessage=e=>{ const q=this.wait.get(e.data.id); if(!q) return; this.wait.delete(e.data.id); e.data.error?q[1](new Error(e.data.error)):q[0](e.data); };
    this.w.onerror=e=>{ for(const q of this.wait.values()) q[1](new Error(e.message)); this.wait.clear(); };
  }
  call(cmd,args={},transfer=[]){ const id=++this.id; return new Promise((a,b)=>{ this.wait.set(id,[a,b]); this.w.postMessage({cmd,id,...args},transfer); }); }
  close(){ this.w.terminate(); for(const q of this.wait.values()) q[1](new DOMException("stopped","AbortError")); this.wait.clear(); }
}
window.OilPlanner=OilPlanner;
})();
