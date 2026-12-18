import {hzToNoteCents,hzToMidi,midiToHz,compactNumber,niceHzTicks} from "../parameter-units.mjs";
import {defineParameter,createParameterBinding,validFrequencySpan,extendFrequencySpan,createUnitAwareRail,stepParameterValue} from "../parameter-binding.mjs";
import {createDigitWheelPicker,parameterWheelModel} from "../digit-wheel-picker.mjs";
import {mountParameterControl} from "../parameter-control.mjs";
import {initialState,resolve,createWorkbench,migrate,MIN_F_HZ,PARAMETER_DOMAINS,linkedGraphDrag,evaluateGeometry,geometryLevelBoundaries,POINT_KIND,harmonicTargetIndex,processingBoundsRange,DEFAULT_PROCESSING_HIGH_HZ} from "./workbench-model.mjs";
import {createWorkspaceStorage} from "./workspace-storage.mjs";
import {mountFileAudition} from "../file-audition.mjs";
import {engineForInbandCurve} from "../engine-policy.mjs";
import {beginAxisPinch,advanceAxisPinch} from "./axis-pinch.mjs";
import {graphPitchAxisCoordinate,graphPitchAxisInverse,graphPitchTicks,adaptiveCurveSegments,layoutSvgLabels} from "../graph.mjs";
const $=id=>document.getElementById(id);
const defaultsSpans={f:[20,2000],v:[20,2000],m:[1,64],n:[-16,16],s:[-4,4],move:[-2000,2000],low:[.001,20000],high:[20,20000],anchor:[20,2000],p:[0,1],a:[0,1],q:[0,1],reflection:[0,1],decay:[0,1],carrier:[0,2000],bits:[2,16],rate:[0,48000]};
const spans=Object.fromEntries(Object.entries(defaultsSpans).map(([k,v])=>[k,[...v]]));
const controlMetadata={
 f:["virtual-root-f","元基音 F",["note","hz","percent"],[[.001,20],[1,200],[20,2000],[200,20000],[.001,20000]]],
 v:["virtual-root-h","仮想基音 V",["note","hz","percent"],[[.001,20],[1,200],[20,2000],[200,20000],[.001,20000]]],
 m:["denominator","倍音番号間隔",["integer"],[[1,16],[1,64],[1,256],[1,1024]]],
 n:["harmonic-index","開始倍音番号",["integer"],[[-16,16],[-64,64],[-256,256],[-1024,1024]]],
 s:["axis-slope","傾き s",["ratio","percent"],[[-1,1],[-4,4],[-16,16],[-64,64]]],
 move:["affine-offset","移動",["signedNote","hz","percent"],[[-100,100],[-2000,2000],[-20000,20000],[-100000,100000]]],
 low:["low","下限 L",["note","hz","percent"],[[.001,20],[20,2000],[.001,20000]]],
 high:["high","上限 H",["note","hz","percent"],[[20,20000],[200,20000],[.001,20000]]],
 anchor:["axis-pivot","基準 A",["note","hz","percent"],[[.001,20],[20,2000],[.001,20000]]],
 p:["curvature","反転曲率",["percent"],[[0,1]]],
 a:["invert","反転量",["percent"],[[0,1]]],
 q:["shift-curvature","移動曲率",["percent"],[[0,1]]],
 reflection:["zero-reflect","反射量",["percent"],[[0,1]]],
 decay:["zero-decay","反射減衰",["percent"],[[0,1]]],
 carrier:["carrier","搬送波",["note","hz","percent"],[[0,200],[0,2000],[0,20000],[0,200000]]],
 bits:["crusher-bits","量子化 bit",["integer"],[[2,16]]],
 rate:["crusher-hold","打刻速度",["note","hz","percent","samples"],[[0,48000]]]
};
const configs=Object.fromEntries(Object.entries(controlMetadata).map(([key,[id,label,units,ranges]])=>[key,[id,label,...PARAMETER_DOMAINS[key],units,ranges]]));

const keys=Object.keys(configs),bindings={},controls={};
const snaps=Object.fromEntries(keys.filter(k=>configs[k][4].includes("percent")).map(k=>[k,true]));
const defaultView=Object.freeze({xlo:0,x:2400,lo:-600,hi:2400});
let audition=null,engine,workbench,view={...defaultView},wheel=null,graphGesture=null;
let aOptions={band:1,quality:0,reverb:0},playSpeed=1;
let tuning=440,processingEngine=1,tableCount=9,displayDigits=2,graphLogX=0,graphLogY=0,harmonicFirst=1,stripGesture=null,contextRate=null;
let audioVisual={rate:0,applied:null,mode:"wet",phase:"idle",directDry:false},audioVisualRevision=0;
const fmt=x=>compactNumber(x,{digits:displayDigits}),pitch=x=>hzToNoteCents(x,0,tuning).replace(/c$/,"¢"),clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const state=()=>workbench.current;
 let autoEngineMemo=null;
 function selectedEngine(){
  if(processingEngine!=="auto")return processingEngine;
  const g=state(),rate=contextRate??0;
  const key=JSON.stringify([g.geometryArgs,rate]);if(autoEngineMemo?.key===key)return autoEngineMemo.value;
  const high=rate>0?Math.min(g.high,rate/2):g.high;
  const value=engineForInbandCurve({low:g.low,high},null,fs=>g.sample(fs,rate).map(row=>{
   if(rate>0)return row.kind===POINT_KIND.mapped?row.output:NaN;
   return Number.isFinite(row.raw)&&row.gain>0?Math.abs(row.raw):NaN;
  }));
  autoEngineMemo={key,value};return value;
 }
 function renderEngineChoice(){$("a-options").hidden=selectedEngine()!==0;$("engine-auto-result").hidden=processingEngine!=="auto";$("engine-auto-result").textContent=processingEngine==="auto"?"自動選択："+(selectedEngine()===0?"A · 部分音再合成":"B · STFT変換"):"";}
const storage=createWorkspaceStorage({onStatus:status=>{
 $("save-status").textContent=status==="saved"?"":status==="session"?"端末保存に失敗。このタブ内で保持中":status==="recovery"?"作業は端末に保存済み・自動復元不可。保存した作業から復元できます":status==="latest"?"このタブに保存済み・新規タブへの引継ぎに失敗":"保存できません。現在の作業は保持中";
 $("save-status").hidden=status==="saved";
}});
function validView(v){return v&&Number.isFinite(v.xlo)&&v.xlo>=0&&Number.isFinite(v.x)&&v.x>v.xlo&&Number.isFinite(v.x-v.xlo)&&Number.isFinite(v.lo)&&Number.isFinite(v.hi)&&v.lo<v.hi&&Number.isFinite(v.hi-v.lo);}
function savedUnit(raw,k){const units=configs[k][4],unit=raw?.units?.[k]??(k==="move"?raw?.units?.b:undefined);return units.includes(unit)?unit:k!=="f"&&k!=="v"&&units.includes("hz")?"hz":units[0];}
function savedProjection(raw,k){const p=raw?.railProjections?.[k]??(k==="move"?raw?.railProjections?.b:undefined);return p==="pitch"||p==="linear"||p==="samples"&&k==="rate"?p:savedUnit(raw,k)==="samples"?"samples":savedUnit(raw,k)==="note"||savedUnit(raw,k)==="signedNote"?"pitch":"linear";}
function viewSnapshot(){return {view:{...view},spans:Object.fromEntries(keys.map(k=>[k,[...spans[k]]])),snaps:{...snaps},units:Object.fromEntries(keys.map(k=>[k,bindings[k]?.unit??configs[k][4][0]])),railProjections:Object.fromEntries(keys.filter(k=>bindings[k]?.descriptor.rail.getProjection).map(k=>[k,bindings[k].descriptor.rail.getProjection()])),tuning,processingEngine,aOptions:{...aOptions},playSpeed,tableCount,displayDigits,graphLogX,graphLogY,harmonicFirst,folded:{mapping:$("mapping-content").hidden,goal:$("goal-content").hidden},geometryDetails:!$("general-fields").hidden};}
function save(){if(workbench.owner!==null)return;storage.save({state:state().model,...viewSnapshot()});}
function syncAudioControls(){
 for(const [id,value,out,suffix] of [["a-band",aOptions.band,"a-band-out"," bin"],["a-quality",aOptions.quality,"a-quality-out","%"],["a-reverb",aOptions.reverb*100,"a-reverb-out","%"]]){
  $(id).value=String(value);$(out).textContent=compactNumber(value,{digits:1})+suffix;
 }
 $("play-speed").value=String(Math.round(100*Math.log2(playSpeed)));
 $("play-speed-value").value=String(playSpeed);
}
function loadView(raw){
 const a=raw?.aOptions;
 aOptions={band:Number.isInteger(a?.band)&&a.band>=1&&a.band<=8?a.band:1,
  quality:Number.isInteger(a?.quality)&&a.quality>=0&&a.quality<=100?a.quality:0,
  reverb:Number.isFinite(a?.reverb)&&a.reverb>=0&&a.reverb<=1?a.reverb:0};
 const canStretch="preservesPitch" in HTMLMediaElement.prototype||"webkitPreservesPitch" in HTMLMediaElement.prototype;
 playSpeed=canStretch&&Number.isFinite(raw?.playSpeed)&&raw.playSpeed>=.25&&raw.playSpeed<=4?raw.playSpeed:1;
 syncAudioControls();audition?.setSpeed(playSpeed);
 $("play-speed").disabled=$("play-speed-value").disabled=!canStretch;
 $("speed-status").textContent=canStretch?"":"このブラウザは音程保持速度変更に非対応";
 tuning=Number.isFinite(raw?.tuning)&&raw.tuning>0?raw.tuning:440;
 $("tuning").value=compactNumber(tuning,{digits:3});
 const axisScale=value=>Number.isFinite(value)?clamp(value,0,1):0;
 graphLogX=axisScale(raw?.graphLogX??raw?.graphLog);graphLogY=axisScale(raw?.graphLogY??raw?.graphLog);
 $("graph-log").value=String(graphLogX*100);$("graph-log-y").value=String(graphLogY*100);
 harmonicFirst=Number.isFinite(raw?.harmonicFirst)?clamp(raw.harmonicFirst,1,Number.MAX_SAFE_INTEGER-16):1;
 for(const key of ["mapping","goal"])setFold(key,!!raw?.folded?.[key]);
 setGeometryDetails(raw?.geometryDetails??!!raw?.state?.manual?.geometry);
 processingEngine=raw?.processingEngine==="auto"?"auto":raw?.processingEngine===0?0:1; $("processing-engine").value=String(processingEngine);
 tableCount=[3,5,7,9,12,16,24,32].includes(raw?.tableCount)?raw.tableCount:9;$("harmonic-count").value=String(tableCount);
 displayDigits=[1,2,3].includes(raw?.displayDigits)?raw.displayDigits:2;$("decimal-digits").value=String(displayDigits);
 for(const k of keys){const s=raw?.spans?.[k]??(k==="move"?raw?.spans?.b:undefined),c=configs[k];spans[k]=[...(c[4].some(u=>u==="note"||u==="signedNote")&&validFrequencySpan(s,c[2],c[3])?s:c[5].find(a=>a[0]===s?.[0]&&a[1]===s?.[1])??defaultsSpans[k])];bindings[k]?.descriptor.rail.restoreProjection?.(savedProjection(raw,k));bindings[k]?.selectUnit(savedUnit(raw,k));}
 for(const k of Object.keys(snaps))snaps[k]=typeof raw?.snaps?.[k]==="boolean"?raw.snaps[k]:true;
 if(contextRate&&!raw?.spans?.rate)spans.rate=[0,contextRate];
 const candidate={xlo:0,...raw?.view};view=validView(candidate)?candidate:{...defaultView};
}
const begin=owner=>workbench.begin(owner),end=owner=>{workbench.end(owner);if(contextRate)workbench.adoptLegacyRate(contextRate)},cancel=owner=>{workbench.cancel(owner);if(contextRate)workbench.adoptLegacyRate(contextRate)};
function showMoveOutcome(){
 const root=$("move-control"),outcome=workbench.lastMoveOutcome,label=root.querySelector(".param-label");
 if(!label)return;
 const limited=!!outcome?.limited;
 root.dataset.limited=String(limited);
 const text=limited?"移動・限界":configs.move[1];
 if(label.textContent!==text)label.textContent=text;
 label.title=limited?"要求 "+fmt(outcome.requested)+" Hz → 実値 "+fmt(outcome.applied)+" Hz":"";
}
function propose(key,value){const ok=workbench.dispatch({type:"edit",key,value},key);showMoveOutcome();return ok;}
// The draft checks only its current dependency set, not display-only edits
// or independent effect values. No second model or revision counter.
function draftBasis(key){
 const g=state(),goal=["f","v","m","n"],mapping=["s","move","low","high","anchor","p","a","q","u","mode"];
 const related=[key];
 if(g.linked&&(goal.includes(key)||mapping.includes(key)))related.push(...goal,...mapping,"keep");
 else if(g.keep&&["f","v","m"].includes(key))related.push("f","v","m");
 if(key==="low"||key==="high")related.push("low","high");
 if(key==="move")related.push(...mapping);
 return JSON.stringify([g.linked,...related.map(k=>g[k]),...(key==="low"||key==="high"?[g.model.processingBounds]:[])]);
}
function setGeometryDetails(open){
 $("general-fields").hidden=!open;const tab=$("general-toggle");
 tab.setAttribute("aria-expanded",String(open));tab.setAttribute("aria-pressed",String(open));tab.textContent=open?"一般":"詳細";tab.title=open?"一般表示に戻る（詳細表示中）":"詳細表示に切り替える";
}
function setFold(key,closed){
 $(""+key+"-content").hidden=closed;$("fold-"+key).setAttribute("aria-expanded",String(!closed));
}
function reset(k){if(workbench.owner!==null)return;if(k){const d=resolve(engine,initialState()),value=k==="low"||k==="high"?processingBoundsRange(state().model.processingBounds)[k==="low"?0:1]:d[k];if(propose(k,value)){spans[k]=[...defaultsSpans[k]];if(k in snaps)snaps[k]=true;controls[k].refresh();save();}}else{for(const c of Object.values(controls))c.discard();workbench.dispatch({type:"reset"});}}
function renderHistory(){$("undo").disabled=!workbench.canUndo;$("redo").disabled=!workbench.canRedo;}
function discardHiddenDrafts(){for(const k of keys)if($(k+"-control").closest("[hidden]"))controls[k]?.discard();}
function history(back){if(workbench.owner!==null)return;if(workbench.history(back))discardHiddenDrafts();}
const ns="http://www.w3.org/2000/svg",svg=(tag,attrs,text)=>{const e=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));if(text!==undefined)e.textContent=text;return e;};
const X=57,Y=10,W=291;let H=291;
const axisKeys=["low","high","anchor"];
// Keep the existing guide coordinates; only their labelled hit targets
// may move to avoid a coincident guide or a curve operation point.
function renderAxisHandles(g,x,scale){
 const w=Math.min(W/3,Math.max(22,24/scale)),h=Math.min(H/4,Math.max(18,24/scale));
 const occupied=[...$("handles").children].filter(n=>n.getAttribute("visibility")==="visible").map(n=>{
  const cx=Number(n.getAttribute("cx")),cy=Number(n.getAttribute("cy")),r=Number(n.getAttribute("r"));
  return {x:cx-r,y:cy-r,w:2*r,h:2*r};
 });
 const overlap=(a,b)=>a.x<b.x+b.w+2&&a.x+a.w+2>b.x&&a.y<b.y+b.h+2&&a.y+a.h+2>b.y;
 for(const key of axisKeys){
  const node=$("handle-"+key),visible=g[key]>=view.xlo&&g[key]<=view.x;
  node.setAttribute("visibility","hidden");node.tabIndex=-1;
  if(!visible)continue;
  const actual=x(g[key]),left=clamp(actual-w/2,X,X+W-w);
  const xs=[left,...Array.from({length:Math.max(1,Math.floor(W/(w+2)))},(_,i)=>X+i*(w+2))].sort((a,b)=>Math.abs(a-left)-Math.abs(b-left));
  let box=null;
  for(const xx of xs){
   for(let yy=Y;yy+h<=Y+H;yy+=h+2){
    const candidate={x:xx,y:yy,w,h};
    if(!occupied.some(other=>overlap(candidate,other))){box=candidate;break;}
   }
   if(box)break;
  }
  if(!box)continue;
  occupied.push(box);
  node.setAttribute("visibility","visible");node.tabIndex=0;
  node.setAttribute("aria-label",controlMetadata[key][1]+"（横方向） "+fmt(g[key])+" Hz");
  const [leader,hit,label]=node.children,cx=box.x+w/2,cy=box.y+h/2;
  for(const [k,v] of Object.entries({x1:actual,y1:cy,x2:cx,y2:cy}))leader.setAttribute(k,v);
  for(const [k,v] of Object.entries({x:box.x,y:box.y,width:w,height:h}))hit.setAttribute(k,v);
  label.setAttribute("x",cx);label.setAttribute("y",cy+3);
 }
}
function fitGraphBox(){
 const plot=$("graph"),width=plot.clientWidth,max=parseFloat(getComputedStyle(plot).maxHeight);
 if(!width)return;
 const height=Math.min(width*340/360,Number.isFinite(max)?max:Infinity),next=Math.max(120,Math.min(291,Math.floor(height/width*360-49)));
 if(next===H){positionAxisButtons();return;}H=next;plot.setAttribute("viewBox","0 0 360 "+(H+49));
 for(const id of ["graph-bg","clip-rect","band-zone"])$(id).setAttribute("height",H);
 $("graph-x-label").setAttribute("y",H+46);const mid=Y+H/2;$("graph-y-label").setAttribute("y",mid);$("graph-y-label").setAttribute("transform","rotate(-90 9 "+mid+")");positionAxisButtons();
}
function positionAxisButtons(){
 const frame=$("graph").closest(".plot-frame"),rect=frame.getBoundingClientRect(),m=$("graph").getScreenCTM();
 if(!m)return;
 const pos=(id,x,y,axis)=>{const p=$("graph").createSVGPoint();p.x=x;p.y=y;const v=p.matrixTransform(m),el=$(id);
  el.style.left=axis==="y"?"13px":"clamp(13px, "+((v.x-rect.left)/Math.max(1,rect.width)*100)+"%, calc(100% - 13px))";
  el.style.top=axis==="x"?"calc(100% - 13px)":"clamp(13px, "+((v.y-rect.top)/Math.max(1,rect.height)*100)+"%, calc(100% - 13px))";
 };
 pos("zoom-y-in",X,Y,"y");pos("zoom-y-out",X,Y+H,"y");pos("zoom-out",X,Y+H,"x");pos("zoom-in",X+W,Y+H,"x");
 pos("graph-scale-x",X+W/2,Y+H,"x");pos("graph-scale-y",X,Y+H/2,"y");
 // Reuse the existing axis margins. Leave room for both endpoint buttons.
 $("graph-scale-x").style.width=Math.max(24,Math.min(108,Math.abs(W*m.a)-35))+"px";
 $("graph-scale-y").style.width=Math.max(24,Math.min(108,Math.abs(H*m.d)-35))+"px";
}
const axisAmount=axis=>axis==="x"?graphLogX:graphLogY;
const coord=(f,axis)=>graphPitchAxisCoordinate(f,axisAmount(axis)),hz=(z,axis)=>graphPitchAxisInverse(z,axisAmount(axis));
const blend=(a,b,t)=>a+(b-a)*t;
const px=(x,v=view)=>X+W*(coord(x,"x")-coord(v.xlo,"x"))/(coord(v.x,"x")-coord(v.xlo,"x"));
const py=(y,v=view)=>Y+H*(coord(v.hi,"y")-coord(y,"y"))/(coord(v.hi,"y")-coord(v.lo,"y"));
const fromX=(x,v=view)=>hz(blend(coord(v.xlo,"x"),coord(v.x,"x"),(x-X)/W),"x");
const fromY=(y,v=view)=>hz(blend(coord(v.hi,"y"),coord(v.lo,"y"),(y-Y)/H),"y");
function axisExtent(v,axis,scale,anchor=.5){
 const [a,b]=axis==="x"?[coord(v.xlo,axis),coord(v.x,axis)]:[coord(v.lo,axis),coord(v.hi,axis)],width=(b-a)*scale;
 const start=blend(a,b,anchor)-width*anchor,lo=axis==="x"?Math.max(0,start):start;
 return [hz(lo,axis),hz(lo+width,axis)];
}
function projectionTicks(lo,hi,pixels,spacing,project,axis){
 const amount=axisAmount(axis);
 if(amount===0)return niceHzTicks(lo,hi,pixels,spacing);
 if(amount===1)return graphPitchTicks(lo,hi,pixels,spacing,project,tuning);
 const candidates=new Map(niceHzTicks(lo,hi,pixels*2,spacing).map(t=>[t.value,t]));
 const max=Math.max(Math.abs(lo),Math.abs(hi));
 const min=lo<=0&&hi>=0?Math.min(.001,max):Math.min(Math.abs(lo),Math.abs(hi));
 if(lo<=0&&hi>=0)candidates.set(0,{value:0,label:"0"});
 for(let k=Math.max(-323,Math.floor(Math.log10(min||.001)));k<=Math.min(308,Math.ceil(Math.log10(max)));k++)for(const m of [1,2,5])for(const sign of [-1,1]){
  const value=sign*m*10**k;if(Number.isFinite(value)&&value>=lo&&value<=hi)candidates.set(value,{value,label:fmt(value)});
 }
 const selected=[];for(const t of [...candidates.values()].sort((a,b)=>a.value-b.value)){
  if(selected.every(x=>Math.abs(project(x.value)-project(t.value))>=spacing))selected.push(t);
 }
 return selected;
}
const criticalFrequency=args=>engine.fw_v2_critical_frequency(...args.slice(0,9));
const slopeReference=g=>engine.fw_v2_slope_reference(...g.geometryArgs.slice(0,9));
// Origin-crossing affine slope edits preserve the zero intercept.
const slopeForTarget=(g,f,y)=>g.bEditable&&g.b===0
 ?y/f:engine.fw_v2_slope_for_target(f,y,...g.geometryArgs.slice(0,9));
function fit(){
 const g=state(),x=g.linear?8*g.f:Math.max(g.high,8*g.f);
 // The prepared monotonic intervals determine the image range. No
 // fixed frequency grid is needed, and an off-grid extremum is not lost.
 const ys=(g.linear?[g.b,g.target(g.f),g.target(x)]:g.sample([...new Set([g.low,criticalFrequency(g.geometryArgs),g.high].filter(Number.isFinite))]).map(p=>p.raw)).filter(Number.isFinite);
 const lo=Math.min(0,...ys),hi=Math.max(x,0,...ys),pad=(hi-lo)*.05,next={xlo:0,x,lo:lo-pad,hi:hi+pad};
 if(validView(next)){view=next;renderGraph();save();}
}
function zoom(scale,axis){const [xlo,x]=axisExtent(view,"x",scale),[lo,hi]=axisExtent(view,"y",scale);const next=axis==="x"?{...view,xlo,x}:axis==="y"?{...view,lo,hi}:{xlo,x,lo,hi};if(validView(next)){view=next;renderGraph();save();}}
/** Density-dependent sample indices; no fixed harmonic count. Include every
 * visible harmonic when legible, otherwise sample at an integer stride. */
function sampleHarmonics(g){
 const lo=Math.max(1,Math.ceil(view.xlo/g.f)),hi=Math.min(Number.MAX_SAFE_INTEGER,Math.floor(view.x/g.f));
 if(!Number.isSafeInteger(lo)||hi<lo)return {rows:[],stride:1};
 const budget=Math.max(8,Math.min(64,Math.floor(($("graph").clientWidth||360)/11))),stride=Math.max(1,Math.ceil((hi-lo+1)/budget));
 const indices=[];for(let k=lo;k<=hi&&indices.length<budget;k+=stride)indices.push(k);
 const rows=g.sample(indices.map(k=>k*g.f)).map((p,i)=>({...p,k:indices[i]}));
 return {rows,stride};
}
let gridKey="",sceneKey="",gridIncomplete=false;
const graphModelKey=g=>JSON.stringify([g.geometryArgs,g.f,g.v,g.m,g.n,g.linked,g.keep,g.goalState]);
function renderGraph(){
 if(!graphGesture)fitGraphBox();
 const g=state(),x=v=>px(v),y=v=>py(v),scale=$("graph").getScreenCTM()?.a??1,key=JSON.stringify([view,tuning,scale,graphLogX,graphLogY,H]);
 const nextScene=JSON.stringify([key,graphModelKey(g),audioVisualRevision,harmonicFirst,displayDigits,$("graph").clientWidth]);
 if(sceneKey===nextScene)return;
 sceneKey=""; // a partial render must never masquerade as a cached success
 const safe=a=>Number.isFinite(a)?clamp(a,-100000,100000):Math.sign(a)*100000;
 const cssScale=Math.max(Number.EPSILON,Math.abs(scale));
 let guideIncomplete=gridIncomplete,guideEvaluations=0;
 const segment=(start,end,factor=1)=>{
  if(!(end>start))return "";
  const point=f=>({f,y:f*factor}),path=([a,b])=>"M"+safe(x(a.f))+" "+safe(y(a.y))+"L"+safe(x(b.f))+" "+safe(y(b.y));
  // Identity on equal projections and affine on two Hz axes are exact.
  // Constant output is also a straight horizontal line in every scale.
  const straight=factor===0||graphLogX===0&&graphLogY===0||factor===1&&graphLogX===graphLogY;
  if(straight){
   const ends=[point(start),point(end)];guideEvaluations+=2;
   if(ends.every(p=>Number.isFinite(x(p.f))&&Number.isFinite(y(p.y))))return path(ends);
   guideIncomplete=true;return "";
  }
  const result=adaptiveCurveSegments({start,end,breaks:[graphLogX>0?.001:NaN,graphLogY>0?.001/Math.abs(factor):NaN],
   sample:fs=>fs.map(point),projectX:f=>x(f)*cssScale,unprojectX:v=>fromX(v/cssScale),
   describe:p=>({ys:[Number.isFinite(p.y)?safe(y(p.y))*cssScale:NaN],category:0})});
  guideEvaluations+=result.evaluations;guideIncomplete||=result.incomplete;
  return result.segments.map(path).join(" ");
 };
 if(key!==gridKey){gridKey="";guideIncomplete=false;const grid=$("grid");grid.replaceChildren();
  for(const {value:f,label} of projectionTicks(view.xlo,view.x,W*Math.abs(scale),56,f=>x(f)*Math.abs(scale),"x")){
   const xx=x(f);grid.append(svg("line",{x1:xx,x2:xx,y1:Y,y2:Y+H}),svg("text",{x:xx,y:Y+H+12,"text-anchor":"middle"},label));
   if(f>0)grid.append(svg("text",{x:xx,y:Y+H+22,"text-anchor":"middle"},pitch(f)));
  }
  for(const {value:fy,label} of projectionTicks(view.lo,view.hi,H*Math.abs(scale),28,f=>y(f)*Math.abs(scale),"y")){
   const yy=y(fy);grid.append(svg("line",{x1:X,x2:X+W,y1:yy,y2:yy}),svg("text",{x:X-3,y:yy+2,"text-anchor":"end"},label));
   if(fy>0)grid.append(svg("text",{x:X-3,y:yy+10,"text-anchor":"end",class:"pitch-tick"},pitch(fy)));
  }
  const zero=clamp(y(0),Y,Y+H);$("negative-zone").setAttribute("y",zero);$("negative-zone").setAttribute("height",Y+H-zero);
  $("zero-line").setAttribute("visibility",view.lo<=0&&view.hi>=0?"visible":"hidden");
  for(const [k,v] of Object.entries({x1:X,x2:X+W,y1:zero,y2:zero}))$("zero-line").setAttribute(k,v);
  $("identity").setAttribute("d",segment(view.xlo,view.x));
  gridIncomplete=guideIncomplete;gridKey=key;
 }
 const l=Math.max(Number.MIN_VALUE,view.xlo||view.x*1e-9),r=view.x;
 const start=Math.max(l,g.low),end=Math.min(r,g.high);
 const bandLow=Math.max(view.xlo,g.low),bandHigh=Math.min(view.x,g.high),band=$("band-zone");
 band.setAttribute("x",x(bandLow));band.setAttribute("width",bandHigh>bandLow?x(bandHigh)-x(bandLow):0);
 const guides=$("guides");guides.replaceChildren();
 for(const key of axisKeys)if(g[key]>=view.xlo&&g[key]<=view.x){
  const xx=x(g[key]);guides.append(svg("line",{x1:xx,x2:xx,y1:Y,y2:Y+H,class:"graph-guide"}));
 }
 const reflected=$("reflection-curve"),reflectionPaths=new Map();let main="",signed="";
 const rate=audioVisual.rate,applied=audioVisual.directDry?null:audioVisual.applied,same=applied&&applied.every((v,i)=>Object.is(v,g.geometryArgs[i]));
 let evaluations=0,incomplete=false,boundaryGaps=0;
 const adaptive=(a,b,args,fs,sample)=>{
  if(!(b>a))return [];
  const critical=criticalFrequency(args);
  const levels=[0,...(fs>0?[-fs/2,fs/2]:[]),...(graphLogY>0?[-.001,.001]:[])];
  const boundaries=geometryLevelBoundaries(engine,args,a,b,levels);
  const result=adaptiveCurveSegments({start:a,end:b,breaks:[critical,.001,fs>0?fs/2:NaN,...boundaries],sample,
   projectX:f=>x(f)*cssScale,unprojectX:v=>fromX(v/cssScale),
   describe:p=>({category:[Math.sign(p.raw),p.distance>0,fs>0?p.kind:null].join(":"),
    ys:[Number.isFinite(p.raw)?safe(y(p.raw))*cssScale:NaN,Number.isFinite(p.raw)?safe(y(Math.abs(p.raw)))*cssScale:NaN,
     p.gain*16,fs>0&&p.kind===POINT_KIND.mapped?p.physicalGain*16:0]})});
  evaluations+=result.evaluations;incomplete||=result.incomplete;boundaryGaps+=result.boundaryGaps;
  return result.segments;
 };
 // A positive affine segment on linear axes, or exact identity on
 // equal projections, is already determined by its two endpoints.
 // The same native evaluation must also certify the physical endpoints
 // if this batch supplies the applied curve. Leave reflection, DC,
 // Nyquist crossings and curved projections on the existing dense path.
 const straight=g.linear&&((graphLogX===0&&graphLogY===0)||(graphLogX===graphLogY&&g.s===1&&g.b===0));
 let theory;
 if(straight&&end>start){
  const ends=g.sample([start,end],same?rate:0);
  evaluations+=ends.length;
  if(ends.length===2&&ends.every(p=>Number.isFinite(p.raw)&&p.raw>=0&&p.distance===0&&(!same||!(rate>0)||p.kind===POINT_KIND.mapped)))theory=[ends];
 }
 if(!theory)theory=adaptive(start,end,g.geometryArgs,same?rate:0,fs=>g.sample(fs,same?rate:0));
 const projectPoint=({f,raw,distance,gain})=>({x:x(f),y:y(raw),out:y(Math.abs(raw)),distance,gain});
 for(const [left,right] of theory){
  const prev=projectPoint(left),point=projectPoint(right);
  if([prev.x,prev.y,point.x,point.y].every(Number.isFinite)){
   const d=(a,b,c,d)=>"M"+safe(a)+" "+safe(b)+"L"+safe(c)+" "+safe(d);
   if(prev.distance>0||point.distance>0){
    signed+=d(prev.x,prev.y,point.x,point.y);
    const alpha=(prev.gain+point.gain)/2;
    if(Number.isFinite(alpha)&&alpha>0&&[prev.out,point.out].every(Number.isFinite)){const bucket=Math.max(1,Math.round(clamp(alpha,0,1)*32))/32;reflectionPaths.set(bucket,(reflectionPaths.get(bucket)||"")+d(prev.x,prev.out,point.x,point.out));}
   }else main+=d(prev.x,prev.y,point.x,point.y);
  }
 }
 reflected.replaceChildren(...[...reflectionPaths].map(([opacity,d])=>svg("path",{d,class:"reflected-curve",opacity})));
 $("curve").setAttribute("d",main);$("signed-curve").setAttribute("d",signed);
 $("outside-curve").setAttribute("d",g.outside?segment(l,Math.min(r,g.low))+segment(Math.max(l,g.high),r):"");
 // An ACKed mapping is a prediction of the applied DSP settings, not
 // measured audio. Physical input/output limits come from Geometry.resolve.
 let physical="",outsidePhysical="";
 const physicalReflection=new Map();
 if(applied&&rate>0){
  const begin=Math.max(l,applied[0]),finish=Math.min(r,applied[1],rate/2);
  const mapped=same?theory:adaptive(begin,finish,applied,rate,fs=>evaluateGeometry(engine,applied,fs,rate));
  for(const [last,p] of mapped){
   const valid=(p.kind===POINT_KIND.mapped)&&Number.isFinite(p.output);
   if(valid&&last.kind===POINT_KIND.mapped&&Number.isFinite(last.output)){
    const d="M"+safe(x(last.f))+" "+safe(y(last.output))+"L"+safe(x(p.f))+" "+safe(y(p.output));
    if(p.distance>0||last.distance>0){
     const bucket=Math.max(1,Math.round(clamp((p.physicalGain+last.physicalGain)/2,0,1)*32))/32;
     physicalReflection.set(bucket,(physicalReflection.get(bucket)||"")+d);
    }else physical+=d;
   }
  }
  if(applied[9]===1){
   const right=Math.min(r,rate/2);
   outsidePhysical=segment(l,Math.min(right,applied[0]))+segment(Math.max(l,applied[1]),right);
  }
 }
 $("physical-curve").setAttribute("d",physical);$("physical-outside").setAttribute("d",outsidePhysical);
 $("physical-reflection").replaceChildren(...[...physicalReflection].map(([opacity,d])=>svg("path",{d,class:"physical-reflected",opacity})));
 $("graph").classList.toggle("has-applied-mapping",!!applied&&rate>0);
 const status=$("physical-status");
 status.textContent=audioVisual.directDry?"原音へ退避・変換未適用":!applied?"":audioVisual.mode==="dry"?"原音試聴中・適用設定":audioVisual.phase==="pending"||audioVisual.phase==="failed"?"直前の適用写像":"適用写像";
 const plot=$("graph");plot.dataset.curveEvaluations=String(evaluations);plot.dataset.curveIncomplete=String(incomplete);plot.dataset.curveBoundaryGaps=String(boundaryGaps);
 if(rate>0){const N=rate/2;
  if(N>=view.xlo&&N<=view.x){const xx=x(N);guides.append(svg("line",{x1:xx,x2:xx,y1:Y,y2:Y+H,class:"nyquist-guide"}),svg("text",{x:xx+2,y:Y+18,class:"graph-guide-label"},"N"));}
  if(N>=view.lo&&N<=view.hi){const yy=y(N);guides.append(svg("line",{x1:X,x2:X+W,y1:yy,y2:yy,class:"nyquist-guide"}),svg("text",{x:X+3,y:yy-2,class:"graph-guide-label"},"N"));}
 }
 const inside=(a,b)=>a>=view.xlo&&a<=view.x&&b>=view.lo&&b<=view.hi;
 const {rows}=sampleHarmonics(g),points=$("points");
 while(points.childElementCount<rows.length)points.append(svg("circle",{r:1.15,class:"point"}));
 while(points.childElementCount>rows.length)points.lastElementChild.remove();
 rows.forEach(({f,y:hz},i)=>{const p=points.children[i];p.setAttribute("visibility",inside(f,hz)?"visible":"hidden");if(inside(f,hz)){p.setAttribute("cx",x(f));p.setAttribute("cy",y(hz));}});
 const B=!g.linked?slopeReference(g):NaN;
 for(const [id,f,hz,enabled,label] of [
  ["handle-move",g.anchor,g.Q,true,"移動（縦方向）"],
  ["handle-first",g.f,g.target(g.f),g.linked&&g.goalExact,"倍音目標"],
  ["handle-second",B,Number.isFinite(B)?g.raw(B):NaN,Number.isFinite(B),"傾き（縦方向）"]
 ]){const h=$(id),visible=enabled&&inside(f,hz);h.setAttribute("visibility",visible?"visible":"hidden");h.tabIndex=visible?0:-1;
  const mark=$("mark-"+id.slice(7));mark.setAttribute("visibility",visible?"visible":"hidden");
  if(visible){for(const el of [h,mark]){el.setAttribute("cx",x(f));el.setAttribute("cy",y(hz));}}
  h.setAttribute("aria-label",label+" "+fmt(f)+" Hz → "+fmt(hz)+" Hz");
 }
 renderAxisHandles(g,x,cssScale);
 const track=$("goal-track"),constrained=g.linked&&g.goalExact&&g.keep&&g.bEditable;
 track.setAttribute("visibility",constrained?"visible":"hidden");
 if(constrained){
  const left=Math.max(view.xlo,MIN_F_HZ),right=view.x;
  track.setAttribute("d",segment(left,right,g.n/g.m));
 }
 if(incomplete||guideIncomplete)status.textContent+=(status.textContent?" · ":"")+"曲線の未評価区間を省略";
 plot.dataset.guideEvaluations=String(guideEvaluations);plot.dataset.guideIncomplete=String(guideIncomplete);
 status.hidden=!status.textContent;
 renderHarmonics(g);sceneKey=nextScene;
}
// One compact display adapter for exact integer ordinals in the strip and table.
// Keep the exact decimal available even when the common numeric formatter abbreviates it.
function ordinalView(value){
 const exact=String(value),short=compactNumber(Number(value));
 return {exact,short:short===exact?exact:"≈"+short};
}
function harmonicText(x,y,value,className){
 const ordinal=typeof value==="bigint"?ordinalView(value):null;
 const text=svg("text",{x,y,"text-anchor":"middle",class:className},ordinal?ordinal.short:value);
 if(!ordinal||ordinal.short===ordinal.exact)return text;
 text.setAttribute("aria-label",ordinal.exact);
 const group=svg("g",{});group.append(svg("title",{},ordinal.exact),text);return group;
}
function harmonicMark(x,y1,y2,style,kind,k,label,hz){
 const line=svg("line",{x1:x,x2:x,y1,y2,style,class:"harmonic-"+kind+"-mark"});
 const detail=k+"倍音 · "+String(label)+" · "+fmt(hz)+" Hz";
 line.setAttribute("aria-label",detail);line.append(svg("title",{},detail));
 return line;
}
const STRIP_INTERVALS=8;
let stripSamples=[],lastStrip=null;
function renderHarmonics(g){
 const stamp=[graphModelKey(g),harmonicFirst,tuning,audioVisualRevision,displayDigits];if(lastStrip&&stamp.every((v,i)=>v===lastStrip[i]))return;lastStrip=null;
 const strip=$("harmonic-lines"),maxFirst=Math.max(1,Math.min(Number.MAX_SAFE_INTEGER-16,Math.floor(Number.MAX_VALUE/g.f)-STRIP_INTERVALS)),first=clamp(harmonicFirst,1,maxFirst),last=first+STRIP_INTERVALS,rows=[];
 // A continuous independent window in harmonic-index space. Both rows
 // use the same frequency projection, not the main graph's zoom/log.
 for(let k=Math.ceil(first);k<=Math.floor(last);k++){
  const f=k*g.f;if(!Number.isFinite(f))break;rows.push({k,f});
 }
 const theory=g.sample(rows.map(r=>r.f)),applied=audioVisual.directDry?null:audioVisual.applied;
 const physical=applied?evaluateGeometry(engine,applied,rows.map(r=>r.f),audioVisual.rate):[];
 for(let i=0;i<rows.length;i++)Object.assign(rows[i],theory[i],{physical:physical[i]});
 const ends=[first*g.f,last*g.f,g.target(first*g.f),g.target(last*g.f)];
 // Scale by F before subtracting extrema to retain stable positions
 // even when frequency values are large; do not include offscreen rows
 // in the extent or a fractional drag would jump at integer indices.
 const values=[...ends,...rows.flatMap(r=>[r.f,r.y,r.physical?.kind!==POINT_KIND.dc?r.physical?.output:NaN])].map(v=>v/g.f).filter(Number.isFinite);
 const low=Math.min(...values),high=Math.max(...values),scale=Math.max(1,Math.abs(low),Math.abs(high));
 const a=low/scale,b=high/scale,span=b-a,pad=span>0?span*.025:.025;
 const lo=a-pad,hi=b+pad;
 const pos=z=>X+W*((z/g.f/scale-lo)/(hi-lo));
 stripSamples=rows;
 $("harmonic-plot").dataset.first=String(first);
 // One common multiplier for the whole output row, never a per-bar denominator.
 const gcd=(a,b)=>{while(b){const t=a%b;a=b;b=t}return a<0n?-a:a};
 const exact=g.linked&&g.goalExact&&rows.filter(r=>Number.isFinite(r.y)).every(({k,y})=>{const expected=Number(harmonicTargetIndex(g,k))*g.v;return Number.isFinite(expected)&&Math.abs(y-expected)<=64*Number.EPSILON*Math.max(1,Math.abs(y),Math.abs(expected));});
 const divisor=exact?gcd(BigInt(g.n),BigInt(g.m))||1n:1n;
 const unit=exact?Number(divisor)*g.v:g.f,common=exact&&g.keep,sourceUnit=common?unit:g.f;
 const sourceLabel=k=>common?BigInt(k)*BigInt(g.m)/divisor:BigInt(k);
 const ratioLabel=(k,hz)=>{
  if(exact)return harmonicTargetIndex(g,k)/divisor;
  const v=hz/unit;if(!Number.isFinite(v))return "—";
  const label=fmt(v);return Number(label)===v?label:"≈"+label;
 };
 const children=[svg("text",{x:3,y:11},"元"),svg("text",{x:3,y:60},"先"),svg("line",{x1:X,y1:25,x2:X+W,y2:25}),svg("line",{x1:X,y1:51,x2:X+W,y2:51})];
 $("harmonic-plot").setAttribute("aria-label","倍音列。元は "+fmt(sourceUnit)+" Hz単位、先は "+fmt(unit)+" Hz単位。符号付き理論値。点は適用写像の出力。左右ドラッグまたは矢印キーで移動");
 $("harmonic-plot").dataset.outputUnit=String(unit);$("ratio-unit").textContent=common?"共通単位 "+fmt(unit)+" Hz":"元：F　先："+fmt(unit)+" Hz/1";
 if(lo<=0&&hi>=0)children.push(svg("line",{x1:pos(0),x2:pos(0),y1:7,y2:61,class:"zero"}));
 for(const {k,f,y:hz,physical} of stripSamples){
  const a=pos(f),b=pos(hz);
  if(a>=X&&a<=X+W){const label=sourceLabel(k);children.push(harmonicMark(a,25,12,"stroke:#9ba9bc;stroke-width:2","source",k,label,f),harmonicText(a,9,label,"harmonic-number"));}
  if(b>=X&&b<=X+W){const label=ratioLabel(k,hz);
   children.push(harmonicMark(b,51,43,physical&&![POINT_KIND.pass,POINT_KIND.mapped].includes(physical.kind)?"stroke:#a3a3a3;stroke-width:1;stroke-dasharray:2 2":"stroke:#79d7c4;stroke-width:2","target",k,label,hz),harmonicText(b,64,label,"harmonic-number mapped-number"));
   if(a>=X&&a<=X+W)children.push(svg("line",{x1:a,x2:b,y1:26,y2:42,style:"stroke:#758c90;stroke-dasharray:2 3"}));
  }
  if(physical&&[POINT_KIND.pass,POINT_KIND.mapped].includes(physical.kind)&&Number.isFinite(physical.output)&&physical.output!==hz){
   const c=pos(physical.output);if(c>=X&&c<=X+W){const mark=svg("circle",{cx:c,cy:47,r:2.8,class:"applied-harmonic"});mark.append(svg("title",{},"適用写像 "+fmt(physical.output)+" Hz"));children.push(mark);}
  }
 }
 strip.replaceChildren(...children);
 // Text is optional at dense positions; the exact marker titles and table
 // remain available, and the frequency positions never move to fit text.
 const bounds={min:16,max:$("harmonic-plot").viewBox.baseVal.width,gap:2};
 layoutSvgLabels(strip.querySelectorAll(".harmonic-number:not(.mapped-number)"),bounds);
 layoutSvgLabels(strip.querySelectorAll(".mapped-number"),bounds);
 if($("rows").closest("details").open)renderTable();
 lastStrip=stamp;
}
function renderTable(){
 const g=state();$("target-col").hidden=!g.linked;
 const classification={0:"通過",1:"除去",2:"変換",3:"DC未合成",4:"出力帯域外",5:"反射抑制",6:"入力帯域外",7:"評価不可"};
 const first=Math.ceil(Math.max(1,Math.min(harmonicFirst,Number.MAX_SAFE_INTEGER-tableCount,Math.floor(Number.MAX_VALUE/g.f)-tableCount+1)));
 const rows=[];for(let i=0;i<tableCount;i++){const k=first+i,f=k*g.f;if(!Number.isFinite(f))break;rows.push({k,f});}
 const fs=rows.map(r=>r.f),theory=g.sample(fs),applied=audioVisual.directDry?null:audioVisual.applied,physical=applied?evaluateGeometry(engine,applied,fs,audioVisual.rate):[];
 for(let i=0;i<rows.length;i++)Object.assign(rows[i],theory[i],{physical:physical[i]});
 const tableFmt=x=>compactNumber(x,{digits:displayDigits});
 $("rows").replaceChildren(...rows.map(({k,f,y,physical})=>{
  const tr=document.createElement("tr"),vals=[BigInt(k),tableFmt(f),...(g.linked?[harmonicTargetIndex(g,k)]:[]),Number.isFinite(y)?tableFmt(y):"除去",y>0?pitch(y):"—"];
  for(const v of vals){const td=document.createElement("td");if(typeof v==="bigint"){const label=ordinalView(v);td.textContent=label.short;if(label.short!==label.exact){td.title=label.exact;td.setAttribute("aria-label",label.exact);}}else td.textContent=v;tr.append(td)}
  if(physical){const info=document.createElement("small");info.className="physical-cell";info.textContent=classification[physical.kind]+([POINT_KIND.pass,POINT_KIND.mapped].includes(physical.kind)?" "+tableFmt(physical.output)+" Hz":"");tr.cells[vals.length-2].append(info);}
  return tr;
 }));
}
let renderedBounds="";
function renderProcessingBounds(g){
 const bounds=g.model.processingBounds??{low:MIN_F_HZ,high:null},signature=JSON.stringify(bounds);
 if(signature===renderedBounds)return;
 renderedBounds=signature;
 const full=bounds.low===MIN_F_HZ&&(bounds.high??DEFAULT_PROCESSING_HIGH_HZ)===DEFAULT_PROCESSING_HIGH_HZ;
 $("processing-full").checked=full;
 $("processing-low").value=String(bounds.low);
 $("processing-high").value=String(bounds.high??DEFAULT_PROCESSING_HIGH_HZ);
 $("processing-low").disabled=full;$("processing-high").disabled=full;
 $("processing-bound-status").textContent="";
}
function controlSpan(k){
 // L and H share the entire configured interval, regardless of saved
 // display spans or previously selected presets.
 if(k==="low"||k==="high")return processingBoundsRange(state().model.processingBounds);
 return spans[k];
}
function render(){
 const g=state();renderProcessingBounds(g);const carrierLocked=!!g.carrierLink&&Number.isFinite(g.linkedCarrier)&&g.effectiveCarrier>=0;
 for(const k of keys){bindings[k].setCanonical(k==="carrier"&&carrierLocked?g.effectiveCarrier:g[k],{notify:false,overflow:"reject"});controls[k]?.refresh();}
 if($("equation").closest("details").open)$("equation").textContent=!g.linear?"I → I(A)+s(I−I(A)) → Tq(u,A)":"f′ = "+compactNumber(g.s,{fixed:true})+"f "+(g.b<0?"− ":"+ ")+fmt(Math.abs(g.b));
 discardHiddenDrafts();showMoveOutcome();
 $("inversion-mode").value=String(g.mode);$("outside-mode").value=String(g.outside);
 for(const k of ["ring","carrierLink","crusher"])$(k==="carrierLink"?"carrier-link":k+"-enabled").checked=!!g[k];
 controls.carrier.setLocked(carrierLocked);$("carrier-effective").textContent=g.carrierLink?(carrierLocked?"連動":"基準なし"):"";
 $("rate-effective").textContent=contextRate&&g.rate>contextRate?"実効 "+compactNumber(contextRate/1000)+"kHz":"";
 $("link-label").textContent="連動";
 $("goal-link").checked=g.linked;
 $("spacing-link").setAttribute("aria-pressed",String(g.keep));
 $("goal-status").textContent=g.linked?({empty:"帯域内に対象なし",mismatch:"目標と不一致",unverified:"目標との一致未確認"}[g.goalState]??""):"目標のみ";
 $("goal-status").hidden=g.linked&&g.goalExact;
 renderGraph();renderHistory();renderEngineChoice();audition?.update();
}
function point(e){const svg=$("graph"),p=svg.createSVGPoint();p.x=e.clientX;p.y=e.clientY;return p.matrixTransform(svg.getScreenCTM().inverse());}
const graphPointers=new Map();
let pinchFrame=0;
function graphStart(e){
 if(e.button!==0||graphPointers.has(e.pointerId)||graphPointers.size>=2)return;
 if(workbench.owner!==null&&workbench.owner!=="graph")return;
 e.preventDefault();const p=point(e),target=e.target.id;
 graphPointers.set(e.pointerId,p);$("graph").setPointerCapture(e.pointerId);
 if(graphPointers.size===1){
  const index=target==="handle-first"?0:target==="handle-second"?1:target==="handle-move"?2:-1;
  const axisKey=e.target.closest("[data-axis-key]")?.dataset.axisKey;
  if(axisKey||index>=0){if(!begin("graph")){graphPointers.delete(e.pointerId);return;}const initial=state();graphGesture={kind:"edit",id:e.pointerId,index,axisKey,initial,B:index===1?slopeReference(initial):NaN,view:{...view},start:p};}
  else graphGesture={kind:"pan",id:e.pointerId,view:{...view},start:p};
 }else{
  if(graphGesture?.kind==="edit")cancel("graph");
  const [a,b]=[...graphPointers.values()],mid={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
  graphGesture={kind:"pinch",view:{...view},mid,axisPinch:beginAxisPinch(a,b,Math.abs($("graph").getScreenCTM()?.a??1))};
 }
}
function changeView(next){if(validView(next)){view=next;renderGraph();}}
function panFrom(q,p){
 const dx=(p.x-q.start.x)/W*(coord(q.view.x,"x")-coord(q.view.xlo,"x")),dy=(p.y-q.start.y)/H*(coord(q.view.hi,"y")-coord(q.view.lo,"y")),left=Math.max(0,coord(q.view.xlo,"x")-dx);
 changeView({xlo:dx===0?q.view.xlo:hz(left,"x"),x:dx===0?q.view.x:hz(left+coord(q.view.x,"x")-coord(q.view.xlo,"x"),"x"),lo:dy===0?q.view.lo:hz(coord(q.view.lo,"y")+dy,"y"),hi:dy===0?q.view.hi:hz(coord(q.view.hi,"y")+dy,"y")});
}
function pinchFrom(q){
 const [a,b]=[...graphPointers.values()];if(!a||!b||q!==graphGesture)return;
 const p=advanceAxisPinch(q.axisPinch,a,b);if(!p)return;
 const mid={x:p.mode==="zoom"&&p.axis==="y"?q.mid.x:p.mx,y:p.mode==="zoom"&&p.axis==="x"?q.mid.y:p.my};
 const xw=(coord(q.view.x,"x")-coord(q.view.xlo,"x"))*p.sx,yw=(coord(q.view.hi,"y")-coord(q.view.lo,"y"))*p.sy;
 const anchorX=blend(coord(q.view.xlo,"x"),coord(q.view.x,"x"),(q.mid.x-X)/W),anchorY=blend(coord(q.view.hi,"y"),coord(q.view.lo,"y"),(q.mid.y-Y)/H);
 const xlo=Math.max(0,anchorX-(mid.x-X)/W*xw),hi=anchorY+(mid.y-Y)/H*yw;
 const keepX=p.sx===1&&mid.x===q.mid.x,keepY=p.sy===1&&mid.y===q.mid.y;
 changeView({xlo:keepX?q.view.xlo:hz(xlo,"x"),x:keepX?q.view.x:hz(xlo+xw,"x"),lo:keepY?q.view.lo:hz(hi-yw,"y"),hi:keepY?q.view.hi:hz(hi,"y")});
}
function graphMove(e){
 if(!graphPointers.has(e.pointerId)||!graphGesture)return;
 const p=point(e);graphPointers.set(e.pointerId,p);const q=graphGesture;
 if(q.kind==="pinch"){if(!pinchFrame)pinchFrame=requestAnimationFrame(()=>{pinchFrame=0;pinchFrom(q);});return;}
 if(q.kind==="pan"){panFrom(q,p);return;}
 if(q.kind!=="edit"||e.pointerId!==q.id)return;
 if(q.axisKey){
  const key=q.axisKey,dx=p.x-q.start.x;
  const value=dx===0?q.initial[key]:clamp(fromX(px(q.initial[key],q.view)+dx,q.view),...PARAMETER_DOMAINS[key]);
  if(Number.isFinite(value))workbench.dispatch({type:"edit",key,value},"graph",q.initial);
  showMoveOutcome();return;
 }
 const g=q.initial,f=q.index===2?g.anchor:q.index===1?q.B:g.f,y=q.index===2?g.Q:q.index===1?g.raw(f):g.target(f),dx=fromX(px(f,q.view)+p.x-q.start.x,q.view)-f,dy=fromY(py(y,q.view)+p.y-q.start.y,q.view)-y;
 if(q.index===2){workbench.dispatch({type:"edit",key:"move",value:g.move+dy},"graph",g);showMoveOutcome();}
 else if(g.linked&&g.goalExact){
  const mx=p.x-q.start.x,my=q.start.y-p.y;
  const sx=mx&&dx?mx/dx:graphLogX===0?W/(q.view.x-q.view.xlo):1/(fromX(px(f,q.view)+1,q.view)-f);
  const sy=my&&dy?my/dy:graphLogY===0?H/(q.view.hi-q.view.lo):1/(fromY(py(y,q.view)-1,q.view)-y);
  if(sx>0&&sy>0)workbench.dispatch(linkedGraphDrag(g,{dx:p.x-q.start.x,dy:q.start.y-p.y,sx,sy}),"graph",g);
 }
 else if(q.index===1&&Number.isFinite(f)){
  const slope=slopeForTarget(g,f,y+dy);
  if(Number.isFinite(slope))workbench.dispatch({type:"edit",key:"s",value:slope},"graph",g);
 }
}
function graphEnd(e,abort=false){
 if(!graphPointers.has(e.pointerId))return;
 const q=graphGesture;if(q?.kind==="pinch"&&!abort)pinchFrom(q);
 graphPointers.delete(e.pointerId);if(pinchFrame){cancelAnimationFrame(pinchFrame);pinchFrame=0;}
 if(q?.kind==="edit")abort?cancel("graph"):end("graph");
 if(abort&&q&&(q.kind==="pinch"||q.kind==="pan"))changeView(q.view);
 graphGesture=graphPointers.size?{kind:"wait"}:null;
 if(!graphPointers.size)save();
}
function graphAbort(){if(graphGesture?.kind==="edit")cancel("graph");else if(graphGesture?.view)changeView(graphGesture.view);if(pinchFrame)cancelAnimationFrame(pinchFrame);pinchFrame=0;graphPointers.clear();graphGesture=null;}
function graphKeys(e,index){
 if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key))return;
 e.preventDefault();const g=state(),vertical=e.key==="ArrowUp"||e.key==="ArrowDown",dir=["ArrowLeft","ArrowDown"].includes(e.key)?-1:1;
 const step=(k,direction)=>{const b=bindings[k],next=stepParameterValue(b.descriptor,b.value,direction,{unit:b.unit,snapEnabled:!!snaps[k],displayDigits});if(next!==b.value)propose(k,next);};
 if(typeof index==="string"){if(!vertical)step(index,dir);}
 else if(index===2){if(vertical)step("move",dir);}
 else if(g.linked&&g.goalExact){
  if(vertical&&g.n===0)return;
  step(vertical?"v":"f",dir*(vertical&&g.n<0?-1:1));
 }else if(index===1&&vertical){
  const f=slopeReference(g);
  if(!Number.isFinite(f))return;
  const y=g.raw(f),next=slopeForTarget(g,f,fromY(py(y)-dir));
  if(Number.isFinite(next)&&next!==g.s)step("s",Math.sign(next-g.s));
 }
}
async function boot(){
 const r=await fetch(new URL("./dsp_core.wasm",import.meta.url));if(!r.ok)throw Error("WASM "+r.status);const dspBytes=await r.arrayBuffer();engine=(await WebAssembly.instantiate(dspBytes,{})).instance.exports;
 const raw=storage.load();let initial=initialState(),restored=false,recoveryNotice="";
 try{if(raw!==null){initial=migrate(raw?.state,engine);resolve(engine,initial);restored=true}}
 catch{initial=initialState();recoveryNotice=storage.rejectLoaded()?"保存設定を復元できません · 原記録は「保存した作業」に保持":"保存設定を復元できません · 原記録はこのタブ内のみ保持";}
 loadView(restored?raw:null);
 workbench=createWorkbench(engine,{initial,onRender:render,onCommit:()=>{for(const k of keys){const c=configs[k];if(!c[4].some(u=>u==="note"||u==="signedNote"))continue;const before=spans[k],next=extendFrequencySpan(before,state()[k],c[2],c[3]);if(next!==before){spans[k]=next;controls[k]?.refresh();}}save();}});
 for(const key of keys){
  const [id,,min,max,units]=configs[key];
  const rail=createUnitAwareRail(()=>controlSpan(key),{positivePitch:units.includes("note")&&min>0,signedPitch:units.includes("signedNote")||units.includes("note")&&min===0,projection:savedProjection(restored?raw:null,key),sampleRate:key==="rate"?()=>contextRate??NaN:null});
  bindings[key]=createParameterBinding(defineParameter({id,min,max,units,rail,reference:()=>tuning,sampleRate:key==="rate"?()=>contextRate??NaN:null,defaultValue:state()[key]}),{initialUnit:savedUnit(restored?raw:null,key)});
 }
 wheel=createDigitWheelPicker({onValue:(k,value)=>propose(k,value),onClose:result=>result.cancel?cancel(result.key):end(result.key)});
 const openWheel=(key,trigger)=>{
  if(wheel.isOpen())return;
  const binding=bindings[key],unit=binding.unit,value=binding.value;
  let model;
  try{model=parameterWheelModel(binding.descriptor,value,unit);}
  catch{controls[key].editUnit(unit);return;}
  if(!begin(key))return;
  try{wheel.open({key,label:configs[key][1],value,model,trigger,restoreOnCancel:false});}
  catch{cancel(key);controls[key].editUnit(unit);}
 };
 for(const k of keys){const c=configs[k];
  controls[k]=mountParameterControl({root:$(k+"-control"),key:k,label:c[1],orientation:"vertical",binding:bindings[k],views:c[4],spans:c[5],fixedSpan:k==="low"||k==="high",getSpan:()=>controlSpan(k),setSpan:s=>{spans[k]=s;},spanLabel:s=>s.map(v=>fmt(v)).join(" … "),propose,errorMessage:()=>workbench.lastError||"変換可能範囲外",begin:()=>begin(k),end:()=>end(k),cancel:()=>cancel(k),reset,openWheel,onViewChange:save,getSnap:()=>!!snaps[k],setSnap:v=>{snaps[k]=v;save();},getDraftBasis:()=>draftBasis(k),getDisplayDigits:()=>displayDigits});
 }
 for(const k of ["ring","carrierLink","crusher"]){const el=$(k==="carrierLink"?"carrier-link":k+"-enabled");el.onchange=()=>{if(!propose(k,Number(el.checked)))render();};}
 const updateBoundInputs=()=>{const full=$("processing-full").checked;$("processing-low").disabled=full;$("processing-high").disabled=full;$("processing-bound-status").textContent="";};
 $("processing-full").onchange=updateBoundInputs;
 $("processing-bounds").onsubmit=e=>{
  e.preventDefault();
  const full=$("processing-full").checked,low=full?MIN_F_HZ:Number($("processing-low").value),high=full?DEFAULT_PROCESSING_HIGH_HZ:Number($("processing-high").value);
  if(!full&&(!$("processing-low").value.trim()||!$("processing-high").value.trim())){$("processing-bound-status").textContent="上下限を入力してください";return;}
  try{processingBoundsRange({low,high});}catch(error){$("processing-bound-status").textContent=error.message;return;}
  if(!workbench.dispatch({type:"processing-bounds",low,high})){$("processing-bound-status").textContent=workbench.lastError;return;}
  // Also synchronize when the submitted bounds equal the current values.
  renderedBounds="";renderProcessingBounds(state());
  $("processing-bound-status").textContent="適用済み";
 };
 for(const [id,key,scale] of [["a-band","band",1],["a-quality","quality",1],["a-reverb","reverb",100]]){
  $(id).oninput=e=>{aOptions={...aOptions,[key]:Number(e.target.value)/scale};syncAudioControls();audition?.update();save();};
 }
 function changeSpeed(value){
  if(!Number.isFinite(value)||value<.25||value>4||audition&&!audition.setSpeed(value)){
   syncAudioControls();$("speed-status").textContent="速度を変更できません";return;
  }
  playSpeed=value;syncAudioControls();$("speed-status").textContent="";save();
 }
 $("play-speed").oninput=e=>changeSpeed(2**(Number(e.target.value)/100));
 $("play-speed-value").onchange=e=>changeSpeed(Number(e.target.value));
 $("processing-engine").onchange=e=>{processingEngine=e.target.value==="auto"?"auto":Number(e.target.value)===0?0:1;renderEngineChoice();audition?.update();save();};
 $("harmonic-count").onchange=e=>{tableCount=Number(e.target.value);if($("rows").closest("details").open)renderTable();save();};
 $("decimal-digits").onchange=e=>{displayDigits=Number(e.target.value);for(const c of Object.values(controls))c.refresh();gridKey="";lastStrip=null;renderGraph();if($("rows").closest("details").open)renderTable();save();};
 $("equation").closest("details").addEventListener("toggle",()=>{if($("equation").closest("details").open)render();else $("equation").textContent="";});
 $("tuning").addEventListener("change",e=>{const value=Number(e.target.value);if(!(value>0&&Number.isFinite(value))){e.target.value=compactNumber(tuning,{digits:3});return;}if(e.target.value===compactNumber(tuning,{digits:3}))return;tuning=value;e.target.value=compactNumber(tuning,{digits:3});render();save();});
 $("general-toggle").onclick=()=>{setGeometryDetails($("general-fields").hidden);discardHiddenDrafts();save();};
 for(const [id,key] of [["inversion-mode","mode"],["outside-mode","outside"]])$(id).onchange=e=>{if(!propose(key,Number(e.target.value)))render();};
 $("undo").onclick=()=>history(true);$("redo").onclick=()=>history(false);$("reset").onclick=()=>reset();
 $("goal-link").onchange=e=>{if(!workbench.dispatch({type:"link",value:e.target.checked}))render();};
 $("spacing-link").onclick=()=>{if(!workbench.dispatch({type:"spacing",value:!state().keep}))render();};
 for(const [id,axis] of [["graph-log","x"],["graph-log-y","y"]])$(id).oninput=e=>{if(graphGesture)graphAbort();if(axis==="x")graphLogX=Number(e.target.value)/100;else graphLogY=Number(e.target.value)/100;renderGraph();save();};
 for(const key of ["mapping","goal"])$("fold-"+key).onclick=()=>{setFold(key,!$(""+key+"-content").hidden);discardHiddenDrafts();save();};
 const strip=$("harmonic-plot");
 function moveStrip(value){harmonicFirst=clamp(value,1,Math.max(1,Math.min(Number.MAX_SAFE_INTEGER-16,Math.floor(Number.MAX_VALUE/state().f)-STRIP_INTERVALS)));renderHarmonics(state());}
 strip.addEventListener("pointerdown",e=>{if(e.button!==0||stripGesture)return;stripGesture={id:e.pointerId,x:e.clientX,first:harmonicFirst,width:Math.max(1,strip.clientWidth*W/360)};strip.setPointerCapture(e.pointerId);});
 strip.addEventListener("pointermove",e=>{if(stripGesture?.id===e.pointerId)moveStrip(stripGesture.first-(e.clientX-stripGesture.x)/stripGesture.width*STRIP_INTERVALS);});
 const finishStrip=(e,abort=false)=>{if(stripGesture?.id!==e.pointerId)return;const start=stripGesture.first;stripGesture=null;if(abort)moveStrip(start);else save();};
 strip.addEventListener("pointerup",e=>finishStrip(e));strip.addEventListener("pointercancel",e=>finishStrip(e,true));strip.addEventListener("lostpointercapture",e=>finishStrip(e,true));
 strip.addEventListener("keydown",e=>{if(!["ArrowLeft","ArrowRight","Home"].includes(e.key))return;e.preventDefault();moveStrip(e.key==="Home"?1:harmonicFirst+(e.key==="ArrowLeft"?-1:1));save();});
 strip.addEventListener("wheel",e=>{if(!e.deltaX&&!e.shiftKey)return;e.preventDefault();moveStrip(harmonicFirst+(e.deltaX||e.deltaY)/Math.max(1,strip.clientWidth)*STRIP_INTERVALS);save();},{passive:false});
 $("fit").onclick=fit;$("zoom-in").onclick=()=>zoom(.8,"x");$("zoom-out").onclick=()=>zoom(1.25,"x");$("zoom-y-in").onclick=()=>zoom(.8,"y");$("zoom-y-out").onclick=()=>zoom(1.25,"y");
 $("rows").closest("details").addEventListener("toggle",()=>{if($("rows").closest("details").open)renderTable();else $("rows").replaceChildren();});
 // Only transient disclosures light-dismiss; section folds and recovery stay deliberate.
 const popups=[...document.querySelectorAll("details[data-light-dismiss]")];
 document.addEventListener("click",e=>{for(const popup of popups)if(popup.open&&!popup.contains(e.target))popup.open=false;});
 document.addEventListener("keydown",e=>{if(e.key==="Escape"){const popup=popups.find(p=>p.open);if(popup){popup.open=false;popup.querySelector("summary").focus();}}});
 $("recoveries").addEventListener("toggle",()=>{const list=$("recovery-list");list.replaceChildren();if(!$("recoveries").open)return;for(const item of storage.records()){const b=document.createElement("button");b.textContent=new Date(item.time).toLocaleString()+" · F "+fmt(item.data.state?.f)+" Hz";b.onclick=()=>{try{const m=migrate(item.data.state,engine,contextRate);if(workbench.owner!==null)return;const before=viewSnapshot();if(workbench.restore(m,{applyView:()=>loadView(item.data),rollbackView:()=>loadView(before)})){for(const c of Object.values(controls))c.discard();$("recoveries").open=false;$("recoveries").closest("details[data-light-dismiss]").open=false;$("status").textContent=$("audio-play").disabled?"設定を復元 · 音源を選択":"設定を復元 · 現在の音源を保持";}else throw Error(workbench.lastError||"復元できない記録");}catch{b.textContent="復元できない記録";b.disabled=true}};list.append(b);}if(!list.childElementCount)list.textContent="別の保存作業はありません";});
 const graph=$("graph");graph.addEventListener("pointerdown",graphStart);graph.addEventListener("pointermove",graphMove);graph.addEventListener("pointerup",e=>graphEnd(e));graph.addEventListener("pointercancel",e=>graphEnd(e,true));graph.addEventListener("lostpointercapture",e=>graphEnd(e,true));window.addEventListener("blur",graphAbort);document.addEventListener("visibilitychange",()=>{if(document.hidden)graphAbort();});
 for(const [id,index] of [["handle-first",0],["handle-second",1],["handle-move",2],...axisKeys.map(key=>["handle-"+key,key])])$(id).addEventListener("keydown",e=>graphKeys(e,index));
 document.addEventListener("keydown",e=>{if(e.target.matches("input:not([readonly]),textarea")||wheel.isOpen())return;if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z"){e.preventDefault();history(!e.shiftKey);}else if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="y"){e.preventDefault();history(false);}});
 new ResizeObserver(()=>{if(!graphGesture)renderGraph()}).observe(graph);
 audition=mountFileAudition({root:$("audition"),dspBytes,getMapping:state,getEngine:selectedEngine,getAOptions:()=>({...aOptions}),getSpeed:()=>playSpeed,onContextRate:rate=>{if(spans.rate[0]===0&&(spans.rate[1]===defaultsSpans.rate[1]||spans.rate[1]===contextRate))spans.rate=[0,rate];contextRate=rate;workbench.adoptLegacyRate(rate);render();},onStatus:next=>{
  const visual={rate:next.rate??0,applied:next.applied??null,mode:next.mode??"wet",phase:next.phase,directDry:!!next.directDry};
  if(Object.keys(visual).every(k=>visual[k]===audioVisual[k]))return;
  audioVisual=visual;audioVisualRevision++;renderGraph();
 }});
 window.addEventListener("pagehide",e=>{if(!e.persisted)audition.dispose({documentClosing:true})});
 $("status").textContent=recoveryNotice||(restored?"設定を復元 · 音源を選択":"周波数写像・音源試聴");render();if(restored&&!("geometry" in raw.state))save();document.documentElement.dataset.v2Boot="ready";
}
export const bootResult=boot().then(()=>({ok:true})).catch(err=>{
 const reason=err?.message||String(err);
 // An old cached entry with a newly loaded stable app is a known mixed
 // version failure. A fresh document request preserves workspace storage.
 if(!$("move-control")){
  const url=new URL(location.href);
  if(!url.searchParams.has("fw-reload")){url.searchParams.set("fw-reload",String(Date.now()));location.replace(url.href);return {ok:false,reason};}
 }
 $("status").textContent="起動失敗: "+reason;document.documentElement.dataset.v2Boot="failed";document.querySelectorAll("input,button").forEach(el=>el.disabled=true);
 return {ok:false,reason};
});
