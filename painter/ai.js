/**
 * 画师的“眼睛和脑子”：Claude 读画、定计划、退后审视。
 *
 * 模型不再逐笔吐坐标，只输出一份几千 token 的作画计划（NDJSON，边想边流出来），
 * 落笔交给本地规划器，所以又快又细。画到塑造阶段时，把画布拍给它看一次，
 * 它像画师退后三步那样指出哪里不对，再改。
 */
(function(){
"use strict";

const MODEL       = "claude-opus-5-6";
const MODEL_LABEL = "Claude Opus 5.6";
const SDK_URL     = "https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.25.0/+esm";

const HANDS = {
  auto:      { name:"忠于原作", hint:"看懂它，再照它的样子画",   brief:"Stay faithful to the picture. If it is a historical painting, work the way its own painter did; if it is a photograph, paint it the way a well-trained academic painter would. Keep grade and adjust values within ±0.12." },
  rembrandt: { name:"伦勃朗",   hint:"暗处隐没，亮处堆厚",       brief:"Paint it as Rembrandt would: one warm light, large transparent umber shadows with lost edges, thick lead-white impasto only in the lights, a restrained earth palette, background pushed down in value." },
  vermeer:   { name:"维米尔",   hint:"安静的窗光，柔和的边",     brief:"Paint it as Vermeer would: cool daylight from one side, soft edges, smooth thin layers, ultramarine and lead-tin yellow, small pearly points of light." },
  monet:     { name:"莫奈",     hint:"碎笔触，色光颤动",         brief:"Paint it as Monet would: short broken dabs, high key, violet and blue shadows instead of black, warm light against cool shadow, forms dissolving in atmosphere, but keep the main subject readable." },
  vangogh:   { name:"梵高",     hint:"长而厚的旋转笔触",         brief:"Paint it as Van Gogh would: long loaded strokes that swirl around forms and across backgrounds (make the flow lines curve and circulate, especially in skies, walls and empty grounds), saturated complementary colour, heavy impasto." },
  sargent:   { name:"萨金特",   hint:"大笔概括，一笔到位",       brief:"Paint it as Sargent would: large confident flat strokes, simplified planes, fine finish only at the focal point, everything else suggested, crisp light against soft shadow." },
};

const SYSTEM = `You are a master European oil painter with full atelier training. You look at a picture and direct how it is painted in oils. An assistant with perfect hand control executes the strokes: it matches local colour and follows visible contours by itself. What it lacks is judgement. It does not know what the picture is about, where one form ends and another begins, which way a form turns, what to finish and what to leave loose. You supply that.

Answer with NDJSON only: one JSON object per line, no markdown, no blank lines. Start writing as soon as you have read the picture; lines are executed while you write. All coordinates are integer pixels of the image (origin top left). Text fields named title, read, name and say are in Simplified Chinese, in the voice of a painter talking to a student: concrete, about this picture, at most 32 characters for say.

Lines, in this order:

{"t":"meta","title":"…","read":"…","palette":[{"n":"铅白","hex":"#f2ecdc"}],"glaze":"#6b4a22","impasto":0.6,"boldness":0.4,"grade":{"contrast":0,"value":0,"sat":0,"warm":0}}
  title: the painting's name if you recognise it, otherwise a fitting title. read: one sentence on the light and what the picture is about. palette: 8 to 10 real historical pigments you would squeeze out for this picture. impasto, boldness: 0 to 1. grade: overall shift, -0.4 to 0.4.

{"t":"region","name":"…","poly":[[x,y],…],"flow":[[[x,y],[x,y],[x,y]],…],"brush":"flat","size":1,"detail":0.5,"edge":"firm","load":0.5,"adjust":{"value":0,"sat":0,"warm":0},"say":"…"}
  7 to 13 regions, strictly from back to front, each painted over the previous ones. The first is the whole background and covers the full canvas. Later polygons may run underneath regions that come after them. Trace the silhouette with 8 to 24 points; accuracy matters most for faces, hands and other key forms, and they get their own regions.
  flow: 1 to 4 polylines of 2 to 5 points showing how the brush travels there: around a cheek, down a fold, along a branch, across a wall.
  brush: flat (planes, cloth, walls), round (flesh, small forms), sfumato (skin, soft transitions), scumble (foliage, cloud, rough stone), fan (hair, grass), knife (thick snow, rock, bright walls).
  size: 0.5 to 2, stroke size relative to normal. detail: 0 loose to 1 highly finished; keep backgrounds low so the eye goes where you want. edge: firm, soft or lost. load: paint thickness; lights fat, shadows thin.

{"t":"focal","e":[cx,cy,rx,ry],"k":1,"say":"…"}
  2 to 6 ellipses where the picture is won or lost: each eye, the mouth, a hand, the brightest accent. Fit them tightly. k: importance 0 to 1.

{"t":"accent","c":"#fff6e0","w":5,"p":[[x,y],[x,y]],"say":"…"}
  8 to 18 last touches placed by you: catchlights, wet highlights, the glint on metal, and a few deepest darks. w: width in pixels, 2 to 12. p: 1 to 4 points. say only on the two or three that matter most.

{"t":"end"}`;

const REVIEW = `This is your canvas now: drawing, underpainting, block-in and modelling are done, the fine detail pass and the highlights are still to come. Step back and compare it with the original. Ignore missing small detail and visible brushwork; look for what is wrong in the big things: drawing or likeness of key features, values, colour temperature, a form that does not turn, an edge that should be softer, a background that competes with the subject.

Answer with NDJSON only, in the same voice:
{"t":"look","say":"…"}   one honest sentence on how it stands, at most 40 characters
{"t":"fix","op":"refine","e":[cx,cy,rx,ry],"k":0.6,"say":"…"}   2 to 7 corrections, most important first
{"t":"end"}
op is one of refine (redraw with small strokes), darken, lighten, warm, cool, saturate, mute, soften, simplify, thicken. e is an ellipse in image pixels, k is strength 0 to 1.`;

const userText = (w,h,hand)=>`The picture is ${w} by ${h} pixels. ${HANDS[hand]?.brief||HANDS.auto.brief}\n\nDirect the painting.`;

let sdk=null;
function loadSDK(){
  if(!sdk) sdk=import(SDK_URL).then(m=>m.default).catch(e=>{ sdk=null; throw new Error("连不上 cdn.jsdelivr.net，没能载入 Anthropic SDK"); });
  return sdk;
}
function explain(A,err){
  if(err instanceof A.AuthenticationError) return "API Key 无效或已失效";
  if(err instanceof A.PermissionDeniedError) return `这个 Key 没有 ${MODEL_LABEL} 的权限`;
  if(err instanceof A.RateLimitError) return "请求太频繁或额度用完了";
  if(err instanceof A.BadRequestError) return `请求被拒：${err.message}`;
  if(err instanceof A.APIConnectionError) return "连不上 api.anthropic.com";
  if(err instanceof A.APIError) return `Anthropic 服务出错（${err.status??""}）`;
  return err.message||String(err);
}

class OilMaster{
  constructor(apiKey){ this.key=apiKey; this.messages=[]; this.usage={input:0,output:0}; this.abort=new AbortController(); }
  stop(){ this.abort.abort(); }

  async _ask(content,effort,onLine,onTitle){
    const A=await loadSDK();
    const client=new A({ apiKey:this.key, dangerouslyAllowBrowser:true });
    this.messages.push({ role:"user", content });
    const stream=client.beta.messages.stream({
      model:MODEL, max_tokens:32000, system:SYSTEM,
      thinking:{ type:"adaptive", display:"titles" },
      output_config:{ effort },
      cache_control:{ type:"ephemeral" },
      betas:["server-side-fallback-2026-07-01","thinking-display-titles-2026-12-01"], fallbacks:"default",
      messages:this.messages,
    },{ signal:this.abort.signal });
    let buf="", title="", n=0;
    const line=s=>{ s=s.trim(); if(!s.startsWith("{")) return; let o; try{ o=JSON.parse(s); }catch{ return; } if(o&&o.t){ n++; onLine(o); } };
    try{
      for await(const ev of stream){
        if(ev.type!=="content_block_delta") continue;
        if(ev.delta.type==="thinking_delta"&&ev.delta.thinking){ title+=ev.delta.thinking; let i; while((i=title.indexOf("\n"))>=0){ const s=title.slice(0,i).trim(); title=title.slice(i+1); if(s) onTitle?.(s); } }
        else if(ev.delta.type==="text_delta"){ buf+=ev.delta.text; let i; while((i=buf.indexOf("\n"))>=0){ line(buf.slice(0,i)); buf=buf.slice(i+1); } }
      }
      line(buf);
      const msg=await stream.finalMessage();
      this.usage.input+=msg.usage.input_tokens+(msg.usage.cache_read_input_tokens||0)+(msg.usage.cache_creation_input_tokens||0);
      this.usage.output+=msg.usage.output_tokens;
      if(msg.stop_reason==="refusal") throw new Error("模型没有接受这张图，换一张试试");
      this.messages.push({ role:"assistant", content:msg.content });   // 原样保留，下一轮接着用
      if(!n) throw new Error("模型没有给出作画计划");
    }catch(e){
      if(this.abort.signal.aborted) throw new DOMException("stopped","AbortError");
      throw e instanceof A.APIError||e instanceof A.APIConnectionError ? new Error(explain(A,e)) : e;
    }
  }
  static image(b64){ return { type:"image", source:{ type:"base64", media_type:"image/jpeg", data:b64 } }; }
  plan(b64,w,h,hand,effort,onLine,onTitle){ return this._ask([OilMaster.image(b64),{ type:"text", text:userText(w,h,hand) }],effort,onLine,onTitle); }
  review(b64,effort,onLine){ return this._ask([OilMaster.image(b64),{ type:"text", text:REVIEW }],effort,onLine); }
}

Object.assign(OilMaster,{ MODEL, MODEL_LABEL, HANDS, SYSTEM, REVIEW, userText });
window.OilMaster=OilMaster;
})();
