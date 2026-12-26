// 捏手：用有符号距离场生成 painter/hand-data.js。改了姿势或肤色后运行：node tools/bake-hand.mjs
// 骨骼是一组渐变粗细的胶囊体，平滑融合成掌、指、虎口，再压出褶皱和手背的筋，最后网格化并烘焙遮蔽和肤色。
import { writeFileSync } from "node:fs";

function buildHand(){
  // ---------- 向量 ----------
  const add=(a,b,s=1)=>[a[0]+b[0]*s,a[1]+b[1]*s,a[2]+b[2]*s], sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]], dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const len=a=>Math.sqrt(dot(a,a)), nrm=a=>{ const l=len(a)||1; return [a[0]/l,a[1]/l,a[2]/l]; }, cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const mix=(a,b,t)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t], clamp=(v,a,b)=>v<a?a:v>b?b:v, ss=(a,b,x)=>{ x=clamp((x-a)/(b-a),0,1); return x*x*(3-2*x); };
  // ---------- 姿势：以笔杆为轴 b，r 指向屏幕右上，n 指向观众左上 ----------
  const b=nrm([.55,-.5,.67]), r0=[.7,.7,0], r=nrm(sub(r0,b.map(v=>v*dot(r0,b)))), n=cross(b,r);
  // 越往手腕越往画布一侧让，笔杆才能搁在虎口上，不会穿过手背
  const at=(s,x,y)=>{ y-=Math.max(0,s-11.8)*.36; return [b[0]*s+r[0]*x+n[0]*y, b[1]*s+r[1]*x+n[1]*y, b[2]*s+r[2]*x+n[2]*y]; };
  const J={
    index: [at(14.0,2.75,.95), at(10.55,2.75,2.35), at(8.25,1.5,1.85), at(6.55,.42,1.02)],
    middle:[at(14.3,3.35,-1.05),at(10.1,3.35,-.35), at(7.75,1.95,-.95),at(6.2,.55,-.98)],
    ring:  [at(14.9,3.3,-2.95), at(10.7,3.2,-2.6),  at(8.7,1.45,-3.0), at(9.1,-.25,-2.85)],
    pinky: [at(15.8,2.85,-4.65),at(12.2,2.6,-4.6),  at(10.5,1.25,-4.75),at(10.9,-.1,-4.5)],
    thumb: [at(18.0,-.6,-2.6),  at(13.9,-1.75,-1.9),at(10.7,-1.75,-.55),at(8.35,-.98,.12)],
  };
  const R={ index:[.98,.84,.72,.63], middle:[1.0,.86,.74,.65], ring:[.95,.82,.7,.62], pinky:[.86,.71,.61,.54], thumb:[1.35,1.05,.9,.74] };
  const wrist=at(21.6,1.55,-1.9), arm=add(wrist,nrm([.50,-.80,.34]),4.6);
  // 每根手指的“背面”方向：指节弯曲时鼓出去的那一侧
  const up={}; for(const k in J){ const [a,p,d,t]=J[k], ax=nrm(sub(t,a)), m=sub(mix(p,d,.5),mix(a,t,.5)); up[k]=nrm(sub(m,ax.map(v=>v*dot(m,ax)))); }
  up.thumb=nrm(add(r.map(v=>-v*.62),n,.78));
  const back=nrm(cross(sub(J.pinky[0],J.index[0]),sub(wrist,J.middle[0]))); const bk=dot(back,add(r,n,.6))>0?back:back.map(v=>-v);     // 手背朝外的法线
  // ---------- 距离函数 ----------
  function cone(p,a,c,r1,r2){ const ba=sub(c,a), l2=dot(ba,ba), rr=r1-r2, a2=l2-rr*rr, il=1/l2, pa=sub(p,a), y=dot(pa,ba), z=y-l2, q=[pa[0]*l2-ba[0]*y,pa[1]*l2-ba[1]*y,pa[2]*l2-ba[2]*y], x2=dot(q,q), y2=y*y*l2, z2=z*z*l2, k=Math.sign(rr)*rr*rr*x2;
    if(Math.sign(z)*a2*z2>k) return Math.sqrt(x2+z2)*il-r2; if(Math.sign(y)*a2*y2<k) return Math.sqrt(x2+y2)*il-r1; return (Math.sqrt(x2*a2*il)+y*rr)*il-r1; }
  const ball=(p,c,q)=>len(sub(p,c))-q;
  const sm=(a,c,k)=>{ const h=Math.max(k-Math.abs(a-c),0)/k; return Math.min(a,c)-h*h*k*.25; };
  // 指骨之间稍微鼓一点肉，关节处略宽
  function finger(p,k){ const j=J[k],q=R[k],u=up[k]; let d=cone(p,j[0],j[1],q[0],q[1]);
    d=sm(d,cone(p,j[1],j[2],q[1]*.97,q[2]),.22); d=sm(d,cone(p,j[2],j[3],q[2]*.96,q[3]),.2);
    d=sm(d,ball(p,add(j[1],u,.12),q[1]*.96),.3); d=sm(d,ball(p,add(j[2],u,.07),q[2]*.95),.25);
    const pad=add(mix(j[2],j[3],.72),u,-.16); d=sm(d,ball(p,pad,q[3]*1.02),.4);                       // 指腹
    if(k!=="thumb"){ d=sm(d,ball(p,add(mix(j[0],j[1],.55),u,-.28),q[1]*.93),.6); d=sm(d,ball(p,add(mix(j[1],j[2],.5),u,-.2),q[2]*.93),.5); }
    return d; }
  const meta=["index","middle","ring","pinky"], K={ index:at(20.3,.9,-.55), middle:at(20.5,1.7,-1.55), ring:at(20.7,1.95,-2.7), pinky:at(20.8,1.6,-3.75) };
  const thenar=mix(J.thumb[0],J.thumb[1],.45), heel=at(19.6,.1,-4.5), hypo=mix(K.pinky,J.pinky[0],.35);
  function palm(p){ let d=1e9; for(const k of meta) d=d>1e8?cone(p,K[k],J[k][0],1.15,R[k][0]*1.0):sm(d,cone(p,K[k],J[k][0],1.12,R[k][0]*1.0),.9);
    d=sm(d,cone(p,at(20.2,.3,-1.9),J.thumb[1],1.45,1.12),1.3); d=sm(d,ball(p,add(thenar,r,.1),1.42),1.0);
    d=sm(d,cone(p,hypo,heel,1.1,1.25),1.2); d=sm(d,cone(p,at(17,.7,-2.4),at(19.6,.5,-2.6),1.55,1.6),1.4);    // 掌心厚度
    d=sm(d,cone(p,wrist,at(20.2,1.2,-2.1),1.85,1.75),1.5); d=sm(d,cone(p,wrist,arm,1.95,2.2),1.0);
    d=sm(d,ball(p,add(add(wrist,bk,.75),sub(J.pinky[0],J.index[0]),.24),.95),.8);                          // 尺骨茎突
    for(const k of meta) d=sm(d,ball(p,add(J[k][0],bk,.24),R[k][0]*.94),.45);                                // 掌指关节
    return d; }
  const wob=(p,f)=>Math.sin(p[0]*f+1.7*Math.sin(p[1]*f*.7))*Math.sin(p[1]*f*1.1+1.3*Math.sin(p[2]*f*.8))*Math.sin(p[2]*f*.9+p[0]*f*.3);
  function coarse(p){ const m=palm(p); let d=m; for(const k in J){ const f=finger(p,k); d=sm(d,sm(m,f,k==="thumb"?1.1:.75),.05); } 
    d=sm(d,cone(p,mix(J.index[0],K.index,.35),mix(J.thumb[1],J.thumb[0],.15),.55,.7),1.5);                    // 虎口的蹼
    return d; }
  // 细节：指节褶皱、手背的筋和血管
  function detail(p,d){ let o=0;
    for(const k in J){ const j=J[k],q=R[k],u=up[k]; for(const [i,amp,num,wd] of [[1,.055,3,.2],[2,.045,2,.15]]){ if(k==="thumb"&&i===1) continue; const c=j[i], ax=nrm(sub(j[i+1],j[i-1])), v=sub(p,c), l=len(v); if(l>q[i]*2) continue;
        const s=dot(v,ax), top=ss(.15,.8,dot(nrm(v),u)); let g=0; for(let m=0;m<num;m++){ const e=(s-(m-(num-1)/2)*wd*(1+.1*m)+.05*Math.sin(dot(v,cross(ax,u))*4+m))/.055; g+=Math.exp(-e*e)*(m===(num>>1)?1:.7); } o+=amp*g*top;
        const pal=ss(.3,.9,-dot(nrm(v),u)), e=s/.07; o+=.05*Math.exp(-e*e)*pal; } }
    const h=dot(sub(p,J.middle[0]),bk); if(h>-.6){ for(const k of meta){ const a=J[k][0],c=mix(K[k],J[k][0],.0),ba=sub(c,a),pa=sub(p,a),t=clamp(dot(pa,ba)/dot(ba,ba),0,1),q=sub(pa,ba.map(v=>v*t)), side=sub(q,bk.map(v=>v*dot(q,bk))), e=len(side)/.2; o-=.055*Math.exp(-e*e)*ss(0,.12,t)*(1-ss(.72,1,t)); }
      const s=nrm(sub(J.pinky[0],J.index[0])), w=dot(sub(p,J.index[0]),s), v=dot(sub(p,J.index[0]),nrm(sub(wrist,J.middle[0]))); for(const [w0,sl,ph] of [[1.4,.16,0],[3.9,-.22,2]]){ const e=(w-(w0+sl*v+.28*Math.sin(v*1.1+ph)))/.13; o-=.028*Math.exp(-e*e)*ss(.8,1.8,v)*(1-ss(6.5,8.5,v)); } }
    return d+o+.012*wob(p,2.1)+.006*wob(p,5.3); }
  const f=p=>{ const d=coarse(p); return d>.35||d<-.35?d:detail(p,d); };

  // ---------- 稀疏 Surface Nets ----------
  const lo=[1e9,1e9,1e9],hi=[-1e9,-1e9,-1e9]; for(const k in J) for(const p of [...J[k],wrist,arm]) for(let i=0;i<3;i++){ lo[i]=Math.min(lo[i],p[i]-2.9); hi[i]=Math.max(hi[i],p[i]+2.9); }
  const h=.15, B=5, D=lo.map((v,i)=>Math.ceil((hi[i]-v)/h/B)*B+1), NX=D[0],NY=D[1],id=(x,y,z)=>x+NX*(y+NY*z);
  const V=new Float32Array(D[0]*D[1]*D[2]).fill(9), pos=(x,y,z)=>[lo[0]+x*h,lo[1]+y*h,lo[2]+z*h], act=[];
  for(let z=0;z<D[2]-1;z+=B) for(let y=0;y<D[1]-1;y+=B) for(let x=0;x<D[0]-1;x+=B){ const c=pos(x+B/2,y+B/2,z+B/2); if(Math.abs(coarse(c))<h*B*.95+.12){ act.push([x,y,z]); for(let k=0;k<=B;k++) for(let j=0;j<=B;j++) for(let i=0;i<=B;i++){ const q=id(x+i,y+j,z+k); if(V[q]===9) V[q]=f(pos(x+i,y+j,z+k)); } } }
  const vid=new Int32Array(V.length).fill(-1), P=[], I=[], cor=[[0,0,0],[1,0,0],[0,1,0],[1,1,0],[0,0,1],[1,0,1],[0,1,1],[1,1,1]], ed=[[0,1],[2,3],[4,5],[6,7],[0,2],[1,3],[4,6],[5,7],[0,4],[1,5],[2,6],[3,7]];
  for(const [bx,by,bz] of act) for(let k=0;k<B;k++) for(let j=0;j<B;j++) for(let i=0;i<B;i++){ const x=bx+i,y=by+j,z=bz+k,v=cor.map(c=>V[id(x+c[0],y+c[1],z+c[2])]); let s=0; for(const q of v) if(q<0) s++; if(!s||s===8) continue; let m=[0,0,0],n0=0; for(const [a,c] of ed) if((v[a]<0)!==(v[c]<0)){ const t=v[a]/(v[a]-v[c]); for(let q=0;q<3;q++) m[q]+=cor[a][q]+(cor[c][q]-cor[a][q])*t; n0++; } vid[id(x,y,z)]=P.length/3; P.push(lo[0]+(x+m[0]/n0)*h,lo[1]+(y+m[1]/n0)*h,lo[2]+(z+m[2]/n0)*h); }
  const quad=(a,c,d,e,flip)=>{ if(a<0||c<0||d<0||e<0) return; flip?I.push(a,d,c,a,e,d):I.push(a,c,d,a,d,e); };
  for(const [bx,by,bz] of act) for(let k=0;k<B;k++) for(let j=0;j<B;j++) for(let i=0;i<B;i++){ const x=bx+i,y=by+j,z=bz+k,v0=V[id(x,y,z)]<0; if(!x||!y||!z) continue;
    if(v0!==(V[id(x+1,y,z)]<0)) quad(vid[id(x,y-1,z-1)],vid[id(x,y,z-1)],vid[id(x,y,z)],vid[id(x,y-1,z)],!v0);
    if(v0!==(V[id(x,y+1,z)]<0)) quad(vid[id(x-1,y,z-1)],vid[id(x-1,y,z)],vid[id(x,y,z)],vid[id(x,y,z-1)],!v0);
    if(v0!==(V[id(x,y,z+1)]<0)) quad(vid[id(x-1,y-1,z)],vid[id(x,y-1,z)],vid[id(x,y,z)],vid[id(x-1,y,z)],!v0); }
  // ---------- 法线、遮蔽、肤色 ----------
  const N=new Float32Array(P.length), C=new Float32Array(P.length), e=.05, tips=Object.keys(J).map(k=>[J[k][3],R[k][3]]), kn=meta.flatMap(k=>[[add(J[k][0],bk,.8),1.0],[add(J[k][1],up[k],.6),.8],[add(J[k][2],up[k],.5),.62]]);
  for(let i=0;i<P.length;i+=3){ const p=[P[i],P[i+1],P[i+2]], g=nrm([f([p[0]+e,p[1],p[2]])-f([p[0]-e,p[1],p[2]]),f([p[0],p[1]+e,p[2]])-f([p[0],p[1]-e,p[2]]),f([p[0],p[1],p[2]+e])-f([p[0],p[1],p[2]-e])]); N[i]=g[0];N[i+1]=g[1];N[i+2]=g[2];
    let ao=0,w=1; for(const s of [.18,.45,.9,1.7]){ ao+=Math.max(0,s-coarse(add(p,g,s)))/s*w; w*=.72; } ao=clamp(1-ao*.36,.2,1);
    let red=0; for(const [c,q] of tips) red+=.75*Math.exp(-Math.pow(len(sub(p,c))/(q*1.35),2)); for(const [c,q] of kn) red+=.62*Math.exp(-Math.pow(len(sub(p,c))/q,2)); red=Math.min(1,red+.12*wob(p,.9)+.05);
    const dors=ss(-.2,.7,dot(g,bk)), base=mix([.845,.64,.525],[.775,.565,.445],dors), c=mix(base,[.84,.47,.395],red*.62), m=.985+.03*wob(p,3.7), t=Math.pow(ao,.8);
    C[i]=c[0]*m*(.42+.58*t); C[i+1]=c[1]*m*(.24+.76*t); C[i+2]=c[2]*m*(.2+.8*t); }
  const nails=["index","middle","thumb"].map(k=>{ const j=J[k],ax=nrm(sub(j[3],j[2])); let u=up[k]; u=nrm(sub(u,ax.map(v=>v*dot(u,ax)))); return { c:add(j[3],ax,-.02), ax, u, s:cross(ax,u), r:R[k][3], k }; });
  return { P:new Float32Array(P), N, C, I:new Uint32Array(I), b, r, n, wrist, arm:nrm(sub(arm,wrist)), nails };
}


const d=buildHand(), n=d.P.length/3; if(n>65535) throw new Error("顶点太多，放不进 16 位索引");
let s=0; for(const v of d.P) s=Math.max(s,Math.abs(v)); s=Math.ceil(s);
const pos=new Int16Array(n*3), nor=new Int8Array(n*3), col=new Uint8Array(n*3);
for(let i=0;i<n*3;i++){ pos[i]=Math.round(d.P[i]/s*32767); nor[i]=Math.round(d.N[i]*127); col[i]=Math.round(Math.min(1,d.C[i])*255); }
const b64=a=>Buffer.from(a.buffer,a.byteOffset,a.byteLength).toString("base64");
const { b, wrist, arm, nails }=d;
writeFileSync(new URL("../painter/hand-data.js",import.meta.url),"// 由 tools/bake-hand.mjs 生成，不要手改\nwindow.PainterHandData="+JSON.stringify({ scale:s, b, wrist, arm, nails, pos:b64(pos), nor:b64(nor), col:b64(col), idx:b64(Uint16Array.from(d.I)) })+";\n");
console.log(n+" 顶点，"+d.I.length/3+" 三角面");
