import {hzToNoteCents,hzToMidi,midiToHz} from "../parameter-units.mjs";
import {defineParameter,createParameterBinding} from "../parameter-binding.mjs";
import {createDigitWheelPicker} from "../digit-wheel-picker.mjs";
import {mountParameterControl} from "./shared/parameter-control.mjs";
const $=id=>document.getElementById(id);
const defaultState={f:350,v:87.5,m:4,n:1,s:1,b:-262.5,linked:true};
const defaultsSpans={f:[20,2000],v:[20,2000],m:[1,64],n:[1,64],s:[-4,4],b:[-2000,2000]};
const spans=Object.fromEntries(Object.entries(defaultsSpans).map(([k,v])=>[k,[...v]]));
const snaps={f:true,v:true};
const configs={
 f:["virtual-root-f","元基音 F",.001,Number.MAX_VALUE,["note","hz","percent"],[[.001,20],[1,200],[20,2000],[200,20000],[.001,20000]]],
 v:["virtual-root-h","仮想基音 V",.001,Number.MAX_VALUE,["note","hz","percent"],[[.001,20],[1,200],[20,2000],[200,20000],[.001,20000]]],
 m:["denominator","倍音番号間隔",1,4294967295,["integer"],[[1,16],[1,64],[1,256],[1,1024]]],
 n:["harmonic-index","開始倍音番号",1,4294967295,["integer"],[[1,16],[1,64],[1,256],[1,1024]]],
 s:["axis-slope","傾き s",-Number.MAX_VALUE,Number.MAX_VALUE,["ratio","percent"],[[-1,1],[-4,4],[-16,16],[-64,64]]],
 b:["affine-offset","移動 b",-Number.MAX_VALUE,Number.MAX_VALUE,["hz","percent"],[[-100,100],[-2000,2000],[-20000,20000],[-100000,100000]]]
};
const keys=Object.keys(configs),bindings={},controls={};
let engine,linked=true,undo=[],redo=[],gesture=null,view={x:2400,lo:-600,hi:2400},wheel=null,graphGesture=null;
const storageKey="frequency-warp-v2-workbench:1",fmt=x=>String(Number(x.toPrecision(8))),pitch=x=>hzToNoteCents(x,1),clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
for(const key of keys){
 const [id,,min,max,units]=configs[key],freq=units.includes("note");
 const rail={toPosition:v=>{const [a,b]=spans[key];return freq?(Math.log(v)-Math.log(a))/(Math.log(b)-Math.log(a)):(v-a)/(b-a);},
 fromPosition:p=>{const [a,b]=spans[key];if(p===0)return a;if(p===1)return b;return freq?Math.exp(Math.log(a)+p*(Math.log(b)-Math.log(a))):a+p*(b-a);}};
 bindings[key]=createParameterBinding(defineParameter({id,min,max,units,rail,defaultValue:defaultState[key]}));
}
const state=()=>({...Object.fromEntries(keys.map(k=>[k,bindings[k].value])),linked});
const same=(a,b)=>a.linked===b.linked&&keys.every(k=>Object.is(a[k],b[k]));
function evaluate(g){
 for(const k of keys){const d=bindings[k].descriptor;if(!Number.isFinite(g[k])||g[k]<d.min||g[k]>d.max||d.units.includes("integer")&&!Number.isInteger(g[k]))throw Error("変換可能範囲外");}
 if(g.linked){
  g={...g,s:engine.fw_v2_goal_slope(g.f,g.v,g.m,g.n),b:engine.fw_v2_goal_offset(g.f,g.v,g.m,g.n)};
 }
 const target=x=>engine.fw_v2_affine_target(g.s,g.b,x);
 const xs=Array.from({length:6},(_,i)=>(i+1)*g.f),ys=xs.map(target);
 if(![g.s,g.b,xs[5],...ys,target(g.f/1000)].every(Number.isFinite)||g.linked&&ys.some(y=>y<=0))throw Error("変換可能範囲外");
 return {g,xs,ys,target};
}
function setState(g){const accepted=evaluate(g).g;keys.forEach(k=>bindings[k].setCanonical(accepted[k],{notify:false,overflow:"reject"}));linked=accepted.linked;render();}
function save(){try{localStorage.setItem(storageKey,JSON.stringify({state:state(),view,spans,snaps}));}catch{$("status").textContent="変換は保持中・端末保存に失敗";}}
function load(){
 try{const raw=JSON.parse(localStorage.getItem(storageKey)||"null");if(!raw)return;
  if(raw.state&&typeof raw.state.linked==="boolean"){const valid=evaluate(raw.state).g;keys.forEach(k=>bindings[k].setCanonical(valid[k],{notify:false,overflow:"reject"}));linked=valid.linked;}
  for(const k of keys){const s=raw.spans?.[k];if(configs[k][5].some(a=>a[0]===s?.[0]&&a[1]===s?.[1]))spans[k]=s;}
  for(const k of ["f","v"])if(typeof raw.snaps?.[k]==="boolean")snaps[k]=raw.snaps[k];
  if(validView(raw.view))view=raw.view;
 }catch{/* invalid saved state never modifies accepted defaults */}
}
function validView(v){return v&&Number.isFinite(v.x)&&v.x>0&&Number.isFinite(v.lo)&&Number.isFinite(v.hi)&&v.lo<v.hi&&Number.isFinite(v.hi-v.lo);}
function begin(){if(!gesture)gesture=state();}
function end(){if(!gesture)return;const old=gesture;gesture=null;if(!same(old,state())){undo.push(old);redo=[];save();}renderHistory();}
function cancel(){if(!gesture)return;const old=gesture;gesture=null;setState(old);renderHistory();}
function apply(proposal){
 try{const old=state(),next=evaluate(proposal).g;if(same(old,next))return true;setState(next);if(!gesture){undo.push(old);redo=[];save();renderHistory();}return true;}catch{return false;}
}
function propose(k,v){const old=state();if(Object.is(old[k],v))return true;return apply({...old,[k]:v,linked:!["s","b"].includes(k)});}
function reset(k){if(k)propose(k,defaultState[k]);else{for(const c of Object.values(controls))c.discard();apply({...defaultState});fit();}}
function renderHistory(){$("undo").disabled=!undo.length;$("redo").disabled=!redo.length;}
function history(back){for(const c of Object.values(controls))c.discard();if(gesture)end();const from=back?undo:redo,to=back?redo:undo;if(!from.length)return;to.push(state());setState(from.pop());save();renderHistory();}
const ns="http://www.w3.org/2000/svg",svg=(tag,attrs,text)=>{const e=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));if(text!==undefined)e.textContent=text;return e;};
const X=57,Y=10,W=291,H=177;
const px=(x,v=view)=>X+W*x/v.x,py=(y,v=view)=>Y+H*(v.hi-y)/(v.hi-v.lo);
function fit(){const {g,xs,ys}=evaluate(state());const x=xs[5],lo=Math.min(0,g.b,...ys),hi=Math.max(x,0,g.b,...ys);const next={x,lo,hi};if(validView(next)){view=next;renderGraph();save();}}
function zoom(scale){const mid=view.lo+(view.hi-view.lo)/2,half=(view.hi-view.lo)*scale/2;const next={x:view.x*scale,lo:mid-half,hi:mid+half};if(validView(next)){view=next;renderGraph();save();}}
let gridKey="";
function renderGraph(){
 const {g,xs,ys,target}=evaluate(state()),x=v=>px(v),y=v=>py(v),key=JSON.stringify(view);
 if(key!==gridKey){gridKey=key;const grid=$("grid");grid.replaceChildren();
  for(let i=0;i<=4;i++){const q=i/4,xx=X+W*q,yy=Y+H*(1-q),f=view.x*q,fy=view.lo+(view.hi-view.lo)*q;
   grid.append(svg("line",{x1:xx,x2:xx,y1:Y,y2:Y+H}),svg("line",{x1:X,x2:X+W,y1:yy,y2:yy}),svg("text",{x:xx,y:199,"text-anchor":"middle"},fmt(f)),svg("text",{x:X-3,y:yy+3,"text-anchor":"end"},fmt(fy)));
   if(f>0)grid.append(svg("text",{x:xx,y:209,"text-anchor":"middle"},pitch(f)));
  }
  const zero=clamp(y(0),Y,Y+H);$("negative-zone").setAttribute("y",zero);$("negative-zone").setAttribute("height",Y+H-zero);
  for(const [k,v] of Object.entries({x1:X,x2:X+W,y1:zero,y2:zero}))$("zero-line").setAttribute(k,v);
  const id=$("identity");for(const [k,v] of Object.entries({x1:x(0),y1:y(0),x2:x(view.x),y2:y(view.x)}))id.setAttribute(k,v);
 }
 // Evaluate the same Rust affine mapping, not a duplicate JS target formula.
 const samples=[Math.max(Number.MIN_VALUE,view.x*1e-9),view.x].map(a=>[x(a),y(target(a))]);
 // SVG cannot represent nonfinite coordinates. Extreme offscreen values are
 // clipped at a generous visual bound, never change the canonical value.
 const safe=a=>Number.isFinite(a)?clamp(a,-100000,100000):Math.sign(a)*100000;
 $("curve").setAttribute("d",samples.every(p=>p.every(a=>!Number.isNaN(a)))?samples.map(([a,b],i)=>(i?"L":"M")+safe(a)+" "+safe(b)).join(" "):"");
 const inside=(a,b)=>a>=0&&a<=view.x&&b>=view.lo&&b<=view.hi;
 const points=$("points");if(points.childElementCount!==6)points.replaceChildren(...xs.map(()=>svg("circle",{r:3,class:"point"})));
 xs.forEach((a,i)=>{const p=points.children[i];p.setAttribute("visibility",inside(a,ys[i])?"visible":"hidden");if(inside(a,ys[i])){p.setAttribute("cx",x(a));p.setAttribute("cy",y(ys[i]));}});
 for(const [id,i] of [["handle-first",0],["handle-second",1]]){const h=$(id),visible=inside(xs[i],ys[i])&&(i===0||!g.linked);h.setAttribute("visibility",visible?"visible":"hidden");h.tabIndex=visible?0:-1;if(visible){h.setAttribute("cx",x(xs[i]));h.setAttribute("cy",y(ys[i]));}}
 $("handle-first").setAttribute("aria-label",g.linked?"基音と仮想基音の操作点":"移動量の操作点");
 $("graph-mode").textContent=g.linked?"基音 ↔ 仮想基音":"移動／傾き";
 $("offscreen").textContent=xs.some((a,i)=>!inside(a,ys[i]))?"範囲外あり":"";
 const strip=$("harmonic-lines");strip.replaceChildren(svg("text",{x:3,y:11},"元"),svg("text",{x:3,y:54},"先"),svg("line",{x1:X,y1:25,x2:X+W,y2:25}),svg("line",{x1:X,y1:61,x2:X+W,y2:61}));
 const lo=Math.min(0,view.lo),hi=Math.max(view.x,view.hi),pos=z=>X+W*(z-lo)/(hi-lo);
 for(let i=0;i<xs.length;i++){const a=pos(xs[i]),b=pos(ys[i]);if(a>=X&&a<=X+W)strip.append(svg("line",{x1:a,x2:a,y1:25,y2:8,style:"stroke:#9ba9bc;stroke-width:2"}),svg("text",{x:a,y:7,"text-anchor":"middle"},i+1));if(b>=X&&b<=X+W){strip.append(svg("line",{x1:b,x2:b,y1:61,y2:43,style:"stroke:#79d7c4;stroke-width:2"}));if(a>=X&&a<=X+W)strip.append(svg("line",{x1:a,x2:b,y1:26,y2:42,style:"stroke:#758c90;stroke-dasharray:2 3"}));}}
 if($("rows").closest("details").open)renderTable();
}
function renderTable(){const {g,xs,ys}=evaluate(state());$("rows").replaceChildren(...xs.map((a,i)=>{const tr=document.createElement("tr");for(const v of [i+1,fmt(a),g.n+i*g.m,fmt(ys[i]),ys[i]>0?pitch(ys[i]):"—"]){const td=document.createElement("td");td.textContent=v;tr.append(td)}return tr}));}
function render(){
 const g=state();for(const c of Object.values(controls))c.refresh();
 $("u").textContent=Number.isFinite(g.b/g.f)?fmt(g.b/g.f):"—";
 $("equation").textContent="f′ = "+fmt(g.s)+"f "+(g.b<0?"− ":"+ ")+fmt(Math.abs(g.b));
 $("goal-link").checked=g.linked;$("mapping-mode").textContent=g.linked?"目標連動":"手動";
 $("goal-status").textContent=g.linked?"目標 → 共通写像":"手動中・倍音目標は保持";
 $("status").textContent="WASM · 理論写像";renderGraph();renderHistory();
}
function point(e){const svg=$("graph"),p=svg.createSVGPoint();p.x=e.clientX;p.y=e.clientY;return p.matrixTransform(svg.getScreenCTM().inverse());}
function graphStart(e,index){
 if(e.button!==0||graphGesture)return;e.preventDefault();begin();graphGesture={id:e.pointerId,index,initial:state(),view:{...view},start:point(e)};e.currentTarget.setPointerCapture(e.pointerId);
}
function graphMove(e){const q=graphGesture;if(!q||e.pointerId!==q.id)return;const p=point(e),dx=(p.x-q.start.x)/W*q.view.x,dy=-(p.y-q.start.y)/H*(q.view.hi-q.view.lo),g=q.initial;
 if(g.linked){const f=Math.max(.001,g.f+dx),v=Math.max(.001,g.v+dy/g.n);apply({...g,f,v});}
 else if(q.index===0)apply({...g,b:g.b+dy});
 else apply({...g,s:g.s+dy/(2*g.f)});
}
function graphEnd(e,abort){if(!graphGesture||e.pointerId!==graphGesture.id)return;graphGesture=null;abort?cancel():end();}
function graphKeys(e,index){if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;e.preventDefault();const g=state(),dir=["ArrowLeft","ArrowDown"].includes(e.key)?-1:1;
 if(g.linked){const k=e.key==="ArrowLeft"||e.key==="ArrowRight"?"f":"v";propose(k,midiToHz(hzToMidi(g[k])+dir*.01));}
 else if(e.key==="ArrowUp"||e.key==="ArrowDown")propose(index===0?"b":"s",index===0?g.b+dir*.1:g.s+dir*.01);
}
async function boot(){
 const r=await fetch("./dsp_core.wasm");if(!r.ok)throw Error("WASM "+r.status);engine=(await WebAssembly.instantiate(await r.arrayBuffer(),{})).instance.exports;
 load();
 wheel=createDigitWheelPicker({onValue:(k,value)=>propose(k,value)});
 const overlay=$("vr-wheel-overlay");new MutationObserver(()=>{if(overlay.hidden&&gesture)end();}).observe(overlay,{attributes:true,attributeFilter:["hidden"]});
 const openWheel=(key,trigger)=>{if(wheel.isOpen())return;const value=bindings[key].value,highest=Math.max(0,Math.floor(Math.log10(Math.max(1,Math.abs(value))))),digits=bindings[key].descriptor.units.includes("integer")?0:Math.min(6,Math.max(2,14-highest));const places=Array.from({length:highest+digits+1},(_,i)=>highest-i);try{begin();wheel.open({key,label:configs[key][1],value,places,signed:bindings[key].descriptor.min<0,trigger});}catch{cancel();$("status").textContent="この値は桁ロール範囲外。直接編集できます。";}};
 for(const k of keys){const c=configs[k],freq=c[4].includes("note");
  controls[k]=mountParameterControl({root:$(k+"-control"),key:k,label:c[1],binding:bindings[k],views:c[4],spans:c[5],getSpan:()=>spans[k],setSpan:s=>{spans[k]=s;},spanLabel:s=>s.join(" … "),step:(v,dir)=>freq?midiToHz(hzToMidi(v)+dir*.01):v+dir*(c[4].includes("integer")?1:k==="s"?.01:.1),propose,begin,end,cancel,reset,openWheel,onViewChange:save,getSnap:()=>!!snaps[k],setSnap:v=>{snaps[k]=v;save();}});
 }
 $("undo").onclick=()=>history(true);$("redo").onclick=()=>history(false);$("reset").onclick=()=>reset();
 $("goal-link").onchange=e=>apply({...state(),linked:e.target.checked});
 $("fit").onclick=fit;$("zoom-in").onclick=()=>zoom(.8);$("zoom-out").onclick=()=>zoom(1.25);
 $("rows").closest("details").addEventListener("toggle",()=>{if($("rows").closest("details").open)renderTable();else $("rows").replaceChildren();});
 for(const [id,index] of [["handle-first",0],["handle-second",1]]){const h=$(id);h.addEventListener("pointerdown",e=>graphStart(e,index));h.addEventListener("pointermove",graphMove);h.addEventListener("pointerup",e=>graphEnd(e,false));h.addEventListener("pointercancel",e=>graphEnd(e,true));h.addEventListener("lostpointercapture",e=>graphEnd(e,true));h.addEventListener("keydown",e=>graphKeys(e,index));}
 document.addEventListener("keydown",e=>{if(e.target.matches("input:not([readonly]),textarea")||wheel.isOpen())return;if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z"){e.preventDefault();history(!e.shiftKey);}else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="y"){e.preventDefault();history(false);}});
 render();document.documentElement.dataset.v2Boot="ready";
}
boot().catch(err=>{$("status").textContent="起動失敗: "+err.message;document.documentElement.dataset.v2Boot="failed";document.querySelectorAll("input,button").forEach(el=>el.disabled=true);});
