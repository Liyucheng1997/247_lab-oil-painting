/**
 * 一次作画：AI 计划 → 规划器出笔触 → 影子画布验证 → 动画播放。
 *
 * 三条线同时跑，谁也不等谁：
 *  - 铺底、起形、单色底层不需要 AI，点下按钮立刻开始画
 *  - AI 计划边生成边执行，来一个区域就铺一个区域
 *  - 规划器远远跑在动画前面，所以“退后审视”的往返时间藏在动画里
 */
(function(){
"use strict";
const F=window.OilStrokeFloats;
const STAGES=["铺底","起形","单色底层","铺色","塑造","细节","点睛"];
const QUALITY={
  sketch:  { label:"速写", work:1000, paint:1500, effort:"low",    reviews:0, thr:1.2,  time:.55 },
  standard:{ label:"标准", work:1200, paint:1900, effort:"low",    reviews:1, thr:1,    time:1 },
  fine:    { label:"精绘", work:1400, paint:2600, effort:"medium", reviews:2, thr:.8,   time:1.5 },
};
const FIX_NAME={refine:"重新刻画",darken:"压暗",lighten:"提亮",warm:"调暖",cool:"调冷",saturate:"提纯",mute:"压灰",soften:"揉软边缘",simplify:"概括",thicken:"加厚高光"};

class Player{
  constructor(engine,hooks){ this.e=engine; this.h=hooks; this.speed=1; this.paused=false; this.reset(); this._tick=this._tick.bind(this); }
  reset(){ this.queue=[]; this.cur=null; this.lead=null; this.active=[]; this.acc=0; this.painted=0; this.closed=false; this.finished=false; }
  push(b){ if(b.data.length){ this.queue.push(b); this.start(); } }
  close(){ this.closed=true; this.start(); }
  start(){ if(this.on) return; this.on=true; this.last=performance.now(); requestAnimationFrame(this._tick);
    this.bg=setInterval(()=>{ if(performance.now()-this.last>350) this._step(performance.now()); },200); }   // 后台标签页没有 rAF，用定时器兜底
  stop(){ this.on=false; clearInterval(this.bg); }
  _tick(now){ if(!this.on) return; requestAnimationFrame(this._tick); this._step(now); }
  _step(now){
    const dt=Math.min(.1,(now-this.last)/1000); this.last=now;
    if(!this.paused){ this._advance(dt*this.speed); this.h.frame?.(); }
    if(this.hand){ this.hand.speed=this.speed; this.hand.update(this.paused?0:dt); }
    if(this.e.dirty) this.e.render();
  }
  /** 曲线上 t 处的点（归一化到画布） */
  _at(a){ const d=a.b.data,o=a.i*F,u=a.t,p=u,q=u-1/3,r=u-2/3,s=u-1, w=[-4.5*q*r*s,13.5*p*r*s,-13.5*p*q*s,4.5*p*q*r]; let x=0,y=0; for(let k=0;k<4;k++){ x+=d[o+k*2]*w[k]; y+=d[o+k*2+1]*w[k]; }
    const c=u*.7; return [x/this.e.W,y/this.e.H,[0,1,2].map(k=>d[o+8+k]+(d[o+20+k]-d[o+8+k])*c)]; }
  _advance(dt){
    const segs=[], keep=[], hand=this.hand?.active?this.hand:null;
    if(hand&&hand.busy) return;                                          // 正在蘸颜料或换笔
    for(const a of this.active){ if(a===this.lead&&hand&&!hand.arrived()&&(a.wait=(a.wait||0)+dt)<.35*this.speed){ keep.push(a); continue; }
      const t1=Math.min(1,a.t+dt/a.dur); segs.push({data:a.b.data,i:a.i,t0:a.t,t1}); a.t=t1; if(t1<1) keep.push(a); }
    this.active=keep;
    for(let guard=0;guard<40;guard++){
      if(!this.cur){ this.cur=this.queue.shift(); this.acc=0; if(!this.cur) break; this.cur.i=0; this.h.batch?.(this.cur); if(hand&&this._pickBrush(hand,this.cur)) break; }
      const b=this.cur, total=b.data.length/F; this.acc+=dt*total/Math.max(.05,b.secs); let n=Math.min(total-b.i,this.acc|0); this.acc-=n;
      const per=b.secs/total;                                       // 每笔间隔；慢的时候一笔一笔看得见
      for(;n>0;n--,b.i++){ const len=b.data[b.i*F+18]/this.e.W, dur=Math.min(.7,Math.max(.03,Math.min(len*1.6,per*14)));
        const t1=Math.min(1,dt/dur*.5);
        if(hand&&!this.lead&&b.data[b.i*F+18]>b.data[b.i*F+12]*1.5){ this.lead={b,i:b.i,t:0,dur:Math.min(.95,Math.max(.17,len*1.5))}; this.active.push(this.lead); this.painted++; continue; }   // 这一笔由手来画
        segs.push({data:b.data,i:b.i,t0:0,t1}); if(t1<1) this.active.push({b,i:b.i,t:t1,dur}); this.painted++; }
      if(b.i<total) break; this.cur=null; dt=0; if(!this.queue.length) break; if(this.active.length) break;
    }
    if(segs.length) this.e.paintLive(segs);
    if(this.lead&&!this.active.includes(this.lead)) this.lead=null;
    if(hand){ if(this.lead) hand.follow(...this._at(this.lead)); else if(!this.cur) hand.lead=null; }
    if(this.closed&&!this.cur&&!this.queue.length&&!this.active.length&&!this.finished){ this.finished=true; this.stop(); this.e.render(); this.h.finish?.(); }
  }
  _pickBrush(hand,b){ let r=0; const n=b.data.length/F; for(let i=0;i<n;i++) r+=b.data[i*F+12]; const cm=r/n/this.e.W*hand.fw/hand.ppc*(b.stage<2?1:1.25), k=hand.kindFor(cm||.5);
    if(k===hand.h.kind&&!b.region) return false; hand.dip(k); return true; }
  /** 跳过动画，把排队的笔触全部画完 */
  flush(){
    const s=this.active.map(a=>({data:a.b.data,i:a.i,t0:a.t,t1:1})); this.active=[]; this.lead=null;
    const all=[...(this.cur?[this.cur]:[]),...this.queue]; let lastB=null;
    for(const b of all){ const total=b.data.length/F; for(let i=b===this.cur?b.i:0;i<total;i++){ s.push({data:b.data,i,t0:0,t1:1}); this.painted++; if(s.length>=160){ this.e.paintLive(s); s.length=0; } } lastB=b; }
    if(s.length) this.e.paintLive(s); this.cur=null; this.queue=[]; if(lastB) this.h.batch?.(lastB); this.e.render();
  }
  get pending(){ let n=this.cur?this.cur.data.length/F-this.cur.i:0; for(const b of this.queue) n+=b.data.length/F; return n; }
}

class OilSession{
  /** hooks: batch(b) 正在画的一批, note({who,text}) 画师手记, palette(list), title(text), status(text), done(info), warn(text) */
  constructor(engine,hooks={},hand=null){ this.engine=engine; this.h=hooks; this.history=[]; this.count=0;
    this.player=new Player(engine,{ batch:b=>hooks.batch?.(b), frame:()=>hooks.frame?.(), finish:()=>this._finish() }); this.player.hand=hand; }

  async start({ image, hand="auto", quality="standard", master=null }){
    const q=this.q=QUALITY[quality]||QUALITY.standard, e=this.engine; this.t0=performance.now(); this.stopped=false; this.master=master;
    const sc=q.work/Math.max(image.width,image.height), w=Math.max(64,Math.round(image.width*sc)&~1), h=Math.max(64,Math.round(image.height*sc)&~1);
    const c=document.createElement("canvas"); c.width=w; c.height=h; const x=c.getContext("2d",{willReadFrequently:true}); x.imageSmoothingQuality="high"; x.drawImage(image,0,0,w,h);
    this.w=w; this.h_=h; const k=q.paint/q.work; e.resize(Math.round(w*k),Math.round(h*k),w,h);
    const b64=c.toDataURL("image/jpeg",.9).split(",")[1];
    this.planner=new window.OilPlanner(); this.lastErr=null;
    // AI 与起稿同时开始
    const inbox=[]; let wake=null; const feed=o=>{ inbox.push(o); wake?.(); }; const next=()=>inbox.length?Promise.resolve(inbox.shift()):new Promise(r=>{ wake=()=>{ wake=null; r(inbox.shift()); }; });
    if(master) master.plan(b64,w,h,hand,q.effort,feed,t=>this.h.status?.(t)).then(()=>feed({t:"_eof"}),err=>feed({t:"_eof",err}));
    try{
      const px=x.getImageData(0,0,w,h).data, info=await this._call("init",{ px,w,h,k,style:hand,quality });
      this.h.status?.(master?"正在端详这幅画":"");
      await this._do("ground",{c:info.ground},{stage:0,secs:2.6,say:"先铺一层暖灰的有色底，明暗才好判断"});
      await this._do("drawing",{},{stage:1,secs:5,say:"用稀释的熟褐起形，只找大的位置和比例"});
      await this._do("grisaille",{c:info.ground},{stage:2,secs:4.5,say:"单色铺出明暗，素描关系先站住"});
      const accents=[], focal=[]; let regions=0;
      if(master) for(;;){ const o=await next();
        if(o.t==="_eof"){ if(o.err){ if(o.err.name==="AbortError") throw o.err; this.h.warn?.(`${o.err.message}。${regions?"已按收到的计划":"改由本地画师"}继续画。`); this.master=null; } break; }
        if(o.t==="meta"){ this.h.status?.(""); await this._call("meta",{meta:o}); this.meta=o; this.h.title?.(o.title||""); this.h.palette?.(o.palette||[]); if(o.read) this.h.note?.({who:"读画",text:o.read}); }
        else if(o.t==="region"){ regions++; this.h.note?.({who:o.name,text:o.say||""}); await this._do("region",{region:o},{stage:3,secs:1.7,say:o.say,region:o.name}); }
        else if(o.t==="focal"&&Array.isArray(o.e)&&o.e.length===4){ focal.push({e:o.e.map(Number),k:+o.k||.8}); if(o.say) this.h.note?.({who:"焦点",text:o.say}); }
        else if(o.t==="accent"){ accents.push(o); }
      }
      this.h.status?.("");
      await this._call("finalize",{focal});
      await this._do("wholeBlock",{},{stage:3,secs:2.6,say:"把各块颜色接起来，画面先成一个整体"});
      await this._do("fine",{R:12,thr:12*q.thr},{stage:4,secs:5,say:"换中号笔，顺着形体把面转过去"});
      await this._do("fine",{R:6.5,thr:11*q.thr},{stage:4,secs:6,say:"往下收一号笔，形体之间的关系再咬紧些"});
      await this._do("sfumato",{},{stage:4,secs:1.8,say:"趁湿揉软该虚的边缘"});
      let rv=this.master&&q.reviews>0?this._review():null;
      await this._do("outline",{},{stage:5,secs:2,say:"勾几道有力的轮廓"});
      await this._do("fine",{R:3.6,thr:10*q.thr},{stage:5,secs:7,say:"细节只给该看的地方"});
      if(rv) await this._fixes(await rv,"退后三步看");
      if(quality!=="sketch") await this._do("fine",{R:2.1,thr:9*q.thr},{stage:5,secs:6,say:"小号貂毛笔，收拾五官和物件的边"});
      if(this.master&&q.reviews>1) await this._fixes(await this._review(),"再看一眼");
      await this._do("fine",{R:quality==="fine"?1.05:1.3,thr:9*q.thr},{stage:5,secs:4.5,say:"最细的笔，只碰焦点"});
      await this._do("glaze",{},{stage:6,secs:1.2,say:"薄薄罩一层透明色，把画面统一起来"});
      await this._do("highlights",{n:quality==="fine"?60:36},{stage:6,secs:3,say:"高光最后点，颜料要厚"});
      const say=accents.filter(a=>a.say).map(a=>a.say); for(const s of say.slice(0,3)) this.h.note?.({who:"点睛",text:s});
      if(accents.length) await this._do("accents",{list:accents},{stage:6,secs:3.2,say:say[0]||"最后几笔，画龙点睛"});
      this.lastErr=(await this._call("error")).err;
      this.computeSecs=(performance.now()-this.t0)/1000; this.planned=true; this.player.close();
    }catch(err){ if(err.name==="AbortError"||this.stopped) return; this.player.close(); this.h.warn?.(err.message); throw err; }
    finally{ this.planner.close(); }
  }
  async _call(cmd,args={}){ if(this.stopped) throw new DOMException("stopped","AbortError"); const S=this.engine.read("shadow"); return this.planner.call(cmd,{...args,S},[S.buffer]); }
  async _do(cmd,args,info){ const r=await this._call(cmd,args); if(this.stopped) throw new DOMException("stopped","AbortError");
    for(const data of [r.data,...(r.parts||[])].filter(d=>d&&d.length)){ this.engine.paintShadow(data); const b={data,...info,secs:Math.max(.15,info.secs*this.q.time)*Math.min(1,.12+data.length/F/(info.stage<3?60:260))}; this.count+=data.length/F; this.history.push(b); this.player.push(b); } }
  /** 把影子画布拍成照片给画师看 */
  async _review(){
    const px=this.engine.read("shadow"), c=document.createElement("canvas"); c.width=this.w; c.height=this.h_; c.getContext("2d").putImageData(new ImageData(px,this.w,this.h_),0,0);
    const out=[]; try{ await this.master.review(c.toDataURL("image/jpeg",.9).split(",")[1],this.q.effort,o=>out.push(o)); }catch(e){ if(e.name==="AbortError") throw e; this.h.warn?.(`审视这一步没做成（${e.message}），继续画完。`); }
    return out;
  }
  async _fixes(list,who){
    const look=list.find(o=>o.t==="look"); if(look?.say) this.h.note?.({who,text:look.say});
    for(const f of list.filter(o=>o.t==="fix"&&FIX_NAME[o.op]&&Array.isArray(o.e)&&o.e.length===4).slice(0,8)){ this.h.note?.({who:FIX_NAME[f.op],text:f.say||""}); await this._do("fix",{fix:f},{stage:5,secs:2,say:f.say,region:FIX_NAME[f.op],fix:true}); }
  }
  _finish(){ this.player.hand?.stop(); this.h.done?.({ strokes:this.count, compute:this.computeSecs, usage:this.master?.usage, err:this.lastErr }); }
  stop(){ this.stopped=true; this.master?.stop(); this.planner?.close(); this.player.queue=[]; this.player.cur=null; this.player.active=[]; this.player.stop(); }
  replay(){ if(!this.planned) return; this.player.stop(); this.player.reset(); this.engine.clear("live"); for(const b of this.history) this.player.push(b); this.player.close(); }
}
Object.assign(OilSession,{ STAGES, QUALITY });
window.OilSession=OilSession;
})();
