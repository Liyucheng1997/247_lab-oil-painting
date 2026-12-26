/** AI 画师页：选图 → 开始 → 看它画 → 收下成品。每个状态只出现当下用得着的按钮。 */
(function(){
"use strict";
const $=id=>document.getElementById(id), root=$("replay");
const M=window.OilMaster, S=window.OilSession;
const KEY="atelier.anthropicKey", PREF="atelier.painter";
const wm=(p,f)=>[250,960].map(w=>`https://upload.wikimedia.org/wikipedia/commons/thumb/${p}/${encodeURIComponent(f)}/${w}px-${encodeURIComponent(f)}`);
const SAMPLES=[
  ["戴珍珠耳环的少女",...wm("0/0f","1665_Girl_with_a_Pearl_Earring.jpg")],
  ["倒牛奶的女仆",...wm("2/20","Johannes_Vermeer_-_Het_melkmeisje_-_Google_Art_Project.jpg")],
  ["撑阳伞的女人",...wm("1/1b","Claude_Monet_-_Woman_with_a_Parasol_-_Madame_Monet_and_Her_Son_-_Google_Art_Project.jpg")],
  ["伦勃朗自画像",...wm("b/bd","Rembrandt_van_Rijn_-_Self-Portrait_-_Google_Art_Project.jpg")],
  ["日出·印象",...wm("5/59","Monet_-_Impression,_Sunrise.jpg")],
  ["星月夜",...wm("e/ea","Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg")],
];
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

let engine=null, puppet=null, session=null, image=null, hand="auto", state="pick", title="", apiKey="", noAI=false, side=false, compare=false;
let pref={quality:"standard"}; try{ pref={...pref,...JSON.parse(localStorage.getItem(PREF)||"{}")}; }catch{}
if(!S.QUALITY[pref.quality]) pref.quality="standard";
try{ apiKey=localStorage.getItem(KEY)||""; }catch{}

function go(s){ state=s; root.dataset.state=s; $("ptCompareBtn").classList.toggle("active",compare); }
let toastT=0; function toast(t,ms=3600){ const e=$("ptToast"); e.textContent=t; e.classList.add("show"); clearTimeout(toastT); toastT=setTimeout(()=>e.classList.remove("show"),ms); }

/* ---------- 选图 ---------- */
SAMPLES.forEach(([name,thumb,full])=>{ const b=document.createElement("button"); b.className="pt-sample"; b.title=name; b.innerHTML=`<img alt="${name}" src="${thumb}" loading="lazy"><span>${name}</span>`;
  b.querySelector("img").onerror=()=>b.remove(); b.onclick=()=>{ b.classList.add("busy"); load(full,true).finally(()=>b.classList.remove("busy")); }; $("ptSamples").append(b); });
async function load(src,remote){
  const img=new Image(); if(remote) img.crossOrigin="anonymous"; img.src=src;
  try{ await img.decode(); }catch{ toast(remote?"这张名画没下载下来，检查网络或换一张":"这张图片打不开，换一张试试"); return; }
  if(Math.min(img.naturalWidth,img.naturalHeight)<120){ toast("图片太小了，至少要 120 像素"); return; }
  if(Math.max(img.width/img.height,img.height/img.width)>4){ toast("图片太长了，裁一下再来"); return; }
  puppet ||= new window.HandView($("ptStage"),$("ptFrame")); puppet.enabled=pref.hand!==false; puppet.load().catch(e=>console.warn(e)); image=img; $("ptPreview").src=img.src; $("ptOrig").src=img.src; go("ready");
}
const file=f=>{ if(f&&f.type.startsWith("image/")){ session?.stop(); session=null; load(URL.createObjectURL(f)); } else if(f) toast("请选一张图片"); };
$("ptFile").onchange=e=>{ file(e.target.files[0]); e.target.value=""; };
$("ptDrop").onclick=()=>$("ptFile").click();
root.addEventListener("dragover",e=>{ e.preventDefault(); if(state!=="paint") root.classList.add("drag"); });
root.addEventListener("dragleave",e=>{ if(!root.contains(e.relatedTarget)) root.classList.remove("drag"); });
root.addEventListener("drop",e=>{ e.preventDefault(); root.classList.remove("drag"); if(state!=="paint") file(e.dataTransfer.files[0]); });
document.addEventListener("paste",e=>{ if(!root.classList.contains("visible")||state==="paint") return; const f=[...e.clipboardData.files][0]; if(f) file(f); });
root.querySelectorAll("[data-pick]").forEach(b=>b.onclick=()=>{ session?.stop(); session=null; go("pick"); });

/* ---------- 画法 ---------- */
Object.entries(M.HANDS).forEach(([k,h])=>{ const b=document.createElement("button"); b.className="chip"; b.textContent=h.name; b.dataset.hand=k; b.setAttribute("aria-pressed",k===hand); b.classList.toggle("active",k===hand);
  b.onclick=()=>{ hand=k; $("ptHands").querySelectorAll(".chip").forEach(c=>{ const on=c===b; c.classList.toggle("active",on); c.setAttribute("aria-pressed",on); }); $("ptHandHint").textContent=h.hint; }; $("ptHands").append(b); });
$("ptHandHint").textContent=M.HANDS.auto.hint;

/* ---------- 设置 ---------- */
const dlg=$("ptDialog");
let startAfter=false;
function openSettings(start){ startAfter=start; $("ptKey").value=apiKey; try{ $("ptKeySave").checked=!!localStorage.getItem(KEY); }catch{}
  $("ptDlgTitle").textContent=start?"请 AI 画师来执笔":"设置"; $("ptDlgSkip").hidden=!start; $("ptDlgOk").textContent=start?"开始作画":"完成"; $("ptKeyErr").textContent="";
  root.querySelectorAll("[data-quality]").forEach(b=>b.classList.toggle("active",b.dataset.quality===pref.quality)); $("ptQHint").textContent=QH[pref.quality]; dlg.showModal(); if(start) $("ptKey").focus(); }
const QH={ sketch:"约半分钟，看个大意", standard:"一分多钟，画师会退后审视一次", fine:"更细更大，审视两次，适合存图打印" };
root.querySelectorAll("[data-quality]").forEach(b=>b.onclick=()=>{ pref.quality=b.dataset.quality; try{ localStorage.setItem(PREF,JSON.stringify(pref)); }catch{} root.querySelectorAll("[data-quality]").forEach(x=>x.classList.toggle("active",x===b)); $("ptQHint").textContent=QH[pref.quality]; });
function saveKey(){ apiKey=$("ptKey").value.trim(); try{ if(apiKey&&$("ptKeySave").checked) localStorage.setItem(KEY,apiKey); else localStorage.removeItem(KEY); }catch{} }
$("ptDlgOk").onclick=()=>{ if(startAfter&&!$("ptKey").value.trim()){ $("ptKeyErr").textContent="还没填 Key。也可以先不用 AI 试试。"; $("ptKey").focus(); return; } saveKey(); noAI=false; dlg.close(); if(startAfter) start(); };
$("ptDlgSkip").onclick=()=>{ noAI=true; dlg.close(); start(); };
$("ptKey").onkeydown=e=>{ if(e.key==="Enter") $("ptDlgOk").click(); };
$("ptDlgX").onclick=()=>dlg.close(); dlg.onclick=e=>{ if(e.target===dlg) dlg.close(); };
$("btnSettings").onclick=()=>openSettings(false);

/* ---------- 作画 ---------- */
$("ptStart").onclick=()=>{ if(!apiKey&&!noAI) openSettings(true); else start(); };
S.STAGES.forEach(s=>{ const li=document.createElement("li"); li.textContent=s; $("ptStages").append(li); });
function stage(i,done){ [...$("ptStages").children].forEach((li,k)=>{ li.className=done||k<i?"done":k===i?"cur":""; if(!done&&k===i) li.setAttribute("aria-current","step"); else li.removeAttribute("aria-current"); }); }
const setSay=(who,text)=>{ $("ptWho").textContent=who; $("ptText").textContent=text; };
function note({who,text}){ if(!text) return; const li=document.createElement("li"); li.innerHTML=`<b>${esc(who)}</b>${esc(text)}`; $("ptNotes").append(li); $("ptNotes").scrollTop=1e9; $("ptBook").classList.add("has"); }

async function start(){
  session?.stop(); session=null;
  try{ engine ||= new window.OilEngine($("ptCanvas")); }catch(e){ toast(e.message,8000); return; }
  setSide(false); compare=false; resetZoom(); setPaused(false); title=""; $("ptNotes").innerHTML=""; $("ptPalette").innerHTML=""; $("ptBook").classList.remove("has"); $("ptSkip").disabled=false; $("ptWait").textContent=""; stage(0); setSay("铺底","准备画布"); go("paint");
  const mine=session=new S(engine,{
    batch:b=>{ if(session!==mine) return; stage(b.stage); setSay(b.region||S.STAGES[b.stage],b.say||""); },
    note:n=>session===mine&&note(n),
    title:t=>{ if(session===mine){ title=t; $("ptTitle").textContent=t?`《${t.replace(/[《》]/g,"")}》`:""; } },
    palette:l=>{ if(session!==mine) return; $("ptPalette").innerHTML=l.filter(p=>/^#[0-9a-f]{6}$/i.test(p.hex)).slice(0,10).map(p=>`<i style="background:${p.hex}" title="${esc(p.n)}"></i>`).join(""); $("ptBook").classList.add("has"); },
    status:t=>{ if(session===mine) $("ptWait").textContent=t?`${t}…`:""; },
    warn:t=>session===mine&&toast(t,7000),
    done:i=>{ if(session!==mine) return; stage(9,true); $("ptDoneInfo").textContent=`${i.strokes.toLocaleString("zh-CN")} 笔${i.usage?.output?` · ${M.MODEL_LABEL} 执笔 · 约 $${(i.usage.input*4e-6+i.usage.output*20e-6).toFixed(2)}`:""}`; go("done"); },
  },puppet);
  $("ptTitle").textContent="";
  mine.player.speed=SPEEDS[speedI]; puppet.start();
  mine.start({ image, hand, quality:pref.quality, master:noAI||!apiKey?null:new M(apiKey) }).catch(e=>{ console.error(e); if(session===mine) toast(e.message,8000); });
}
const SPEEDS=[1,2,4]; let speedI=0;
$("ptSpeed").onclick=()=>{ speedI=(speedI+1)%SPEEDS.length; $("ptSpeed").textContent=`${SPEEDS[speedI]}×`; if(session) session.player.speed=SPEEDS[speedI]; };
function setPaused(p){ if(session) session.player.paused=p; $("ptPause").querySelector("use").setAttribute("href",p?"#i-play":"#i-pause"); $("ptPause").title=$("ptPause").ariaLabel=p?"继续":"暂停"; }
const setHand=on=>{ $("ptHandBtn").classList.toggle("active",on); $("ptHandBtn").setAttribute("aria-pressed",on); if(puppet){ puppet.enabled=on; if(puppet.cv) puppet.cv.style.opacity=on&&puppet.on?1:0; } };
$("ptHandBtn").onclick=()=>{ pref.hand=pref.hand===false; try{ localStorage.setItem(PREF,JSON.stringify(pref)); }catch{} setHand(pref.hand); }; setHand(pref.hand!==false);
$("ptPause").onclick=()=>session&&setPaused(!session.player.paused);
$("ptSkip").onclick=()=>{ if(!session) return; setPaused(false); puppet.stop(); session.player.flush(); if(!session.planned){ session.player.speed=30; $("ptSkip").disabled=true; setSay("快进","画师还在想后面几步，想到哪就画到哪"); } };
$("ptReplay").onclick=()=>{ if(!session?.planned) return; compare=false; setSide(false); session.player.speed=SPEEDS[speedI]; $("ptSkip").disabled=false; stage(0); go("paint"); puppet.start(); session.replay(); };

/* ---------- 成品 ---------- */
$("ptSave").onclick=async()=>{ const blob=await engine.toBlob(), a=document.createElement("a"); a.download=`${(title||"油画").replace(/[\\/:*?"<>|《》]/g,"")}.png`; a.href=URL.createObjectURL(blob); a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),4000); };
$("ptHang").onclick=()=>{ const c=document.createElement("canvas"), k=900/Math.max(engine.W,engine.H); c.width=engine.W*k; c.height=engine.H*k; engine.render(); c.getContext("2d").drawImage(engine.canvas,0,0,c.width,c.height); window.showView("atelier3d"); window.__atelier3dHang?.(c.toDataURL("image/jpeg",.86)); };
$("ptCompareBtn").onclick=()=>{ compare=!compare; root.classList.toggle("compare",compare); setCut(.5); go(state); };
const setCut=f=>$("ptFrame").style.setProperty("--cut",`${Math.max(0,Math.min(1,f))*100}%`);
$("ptFrame").addEventListener("pointermove",e=>{ const r=$("ptFrame").getBoundingClientRect(), x=(e.clientX-r.left)/r.width, y=(e.clientY-r.top)/r.height; if(compare) setCut(x);
  if(side){ const a=(x-.5)*2, b=(y-.5)*2; engine.light=[a*1.5,b*1.5,.42]; engine.dirty=true; requestAnimationFrame(()=>engine.dirty&&engine.render()); } });
// 侧光：把灯压低，移动鼠标看颜料的起伏
function setSide(on){ side=on; $("ptSide").classList.toggle("active",on); if(engine){ engine.light=on?[-1.2,-.6,.42]:[-.55,-.75,.95]; if(engine.live) engine.render(); } }
$("ptSide").onclick=()=>setSide(!side);
const _go=go; go=function(s){ if(s!=="paint") puppet?.stop(); if(s!=="done"&&s!=="paint"){ compare=false; } root.classList.toggle("compare",compare); _go(s); };

/* ---------- 放大细看：滚轮缩放，拖动平移，双击还原 ---------- */
let z=1,zx=0,zy=0,drag=null; const fr=$("ptFrame");
const applyZ=()=>{ fr.style.transform=z===1?"":`translate(${zx}px,${zy}px) scale(${z})`; fr.classList.toggle("zoomed",z>1); };
function resetZoom(){ z=1; zx=zy=0; applyZ(); }
$("ptStage").addEventListener("wheel",e=>{ if(state!=="paint"&&state!=="done") return; e.preventDefault(); const r=fr.getBoundingClientRect(), n=Math.max(1,Math.min(6,z*(e.deltaY<0?1.15:1/1.15))), cx=e.clientX-(r.left+r.width/2), cy=e.clientY-(r.top+r.height/2); zx-=cx*(n/z-1); zy-=cy*(n/z-1); z=n; if(z===1) zx=zy=0; applyZ(); },{passive:false});
fr.addEventListener("pointerdown",e=>{ if(z===1) return; drag=[e.clientX-zx,e.clientY-zy]; fr.setPointerCapture(e.pointerId); });
fr.addEventListener("pointermove",e=>{ if(drag){ zx=e.clientX-drag[0]; zy=e.clientY-drag[1]; applyZ(); } });
["pointerup","pointercancel"].forEach(n=>fr.addEventListener(n,()=>drag=null)); fr.addEventListener("dblclick",resetZoom);
document.addEventListener("keydown",e=>{ if(!root.classList.contains("visible")||dlg.open||/INPUT|TEXTAREA|BUTTON/.test(e.target.tagName)) return; if(e.code==="Space"&&state==="paint"){ e.preventDefault(); $("ptPause").click(); } });

go("pick");
window.__painter={ get session(){return session;}, get engine(){return engine;}, get hand(){return puppet;}, load, setKey:k=>{ apiKey=k; } };   // 自动化测试用
})();
