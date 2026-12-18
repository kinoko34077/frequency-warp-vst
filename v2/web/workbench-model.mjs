/** One persisted geometry, independent goal intent, view and audio clock.
 * A null high is only the unresolved legacy-affine migration boundary.
 * b and Q are derived, never a second stored mapping. */
import {reconcileFrequencyBounds,lastAcceptedFloat} from "../../web-demo/frequency-bounds.mjs";
export const MIN_F_HZ=.001,MAX_HARMONIC=4294967295,MIN_V_HZ=Number.MIN_VALUE;
export const MIN_FIRST=-MAX_HARMONIC,MAX_FIRST=MAX_HARMONIC;
// Semantic domain, independent of viewport and physical sample rate.
const MAX=Number.MAX_VALUE;
export const PARAMETER_DOMAINS=Object.freeze(Object.fromEntries(Object.entries({
 f:[MIN_F_HZ,MAX],v:[MIN_V_HZ,MAX],m:[1,MAX_HARMONIC],n:[MIN_FIRST,MAX_FIRST],
 s:[-MAX,MAX],move:[-MAX,MAX],low:[MIN_F_HZ,MAX],high:[MIN_F_HZ,MAX],anchor:[MIN_V_HZ,MAX],
 p:[0,1],a:[0,1],q:[0,1],reflection:[0,1],decay:[0,1],u:[-MAX,MAX],mode:[0,3],outside:[0,1],
 ring:[0,1],carrierLink:[0,1],crusher:[0,1],carrier:[0,MAX],bits:[2,16],rate:[0,MAX]
}).map(([key,range])=>[key,Object.freeze(range)])));
const integers=new Set(["m","n","mode","outside","ring","carrierLink","crusher","bits"]);
export function validParameter(key,value){
 const range=PARAMETER_DOMAINS[key];
 return !!range&&Number.isFinite(value)&&value>=range[0]&&value<=range[1]&&(!integers.has(key)||Number.isInteger(value));
}
const first=x=>validParameter("n",x);
const LEGACY_BAND_HIGH_HZ=16000;
export const geometryDefaults=()=>({low:MIN_F_HZ,high:24000,anchor:350,p:1,a:0,mode:3,q:1,u:0,reflection:1,decay:0,outside:1});
export const effectsDefaults=()=>({ring:0,carrier:350,carrierLink:0,crusher:0,bits:8,rate:12000});
const effectKeys=Object.keys(effectsDefaults());
function effectValues(model){
 const e={...effectsDefaults(),...model.effects};
 if(!effectKeys.every(k=>validParameter(k,e[k])))throw RangeError("有効なFX設定を指定してください");
 return e;
}
// Default processing limits; individual settings may select a different interval.
export const DEFAULT_PROCESSING_HIGH_HZ=24000;
export const processingBoundsDefaults=()=>({low:MIN_F_HZ,high:DEFAULT_PROCESSING_HIGH_HZ});
const boundsOf=model=>model.processingBounds??processingBoundsDefaults();
export function processingBoundsRange(bounds=processingBoundsDefaults()){
 const {low,high}=bounds;
 if(!validParameter("low",low)||high!==null&&!validParameter("high",high))
  throw RangeError("処理上下限には有限の正の Hz を指定してください");
 const cap=high??DEFAULT_PROCESSING_HIGH_HZ;
 try{reconcileFrequencyBounds({low,high:cap,min:low,cap});}
 catch{throw RangeError("処理上限は下限より十分大きい値を指定してください");}
 return [low,cap];
}
function fitProcessingBand(g,bounds,changed="high"){
 const [min,cap]=processingBoundsRange(bounds);
 const low=Math.max(min,g.low),high=Math.min(cap,g.high??LEGACY_BAND_HIGH_HZ);
 const fallback= bounds.high===null?Math.min(cap,Math.max(LEGACY_BAND_HIGH_HZ,min<=MAX/2?min*2:MAX)):cap;
 const band=low<high?{low,high}:reconcileFrequencyBounds({low:min,high:fallback,min,cap:fallback,changed});
 return {...g,...band};
}
// A band at a configured edge follows that edge when settings change.
// Preserve independently edited interior values where the new bounds permit.
function followProcessingBounds(g,previous,bounds){
 const [oldLow,oldHigh]=processingBoundsRange(previous);
 const [low,high]=processingBoundsRange(bounds);
 return fitProcessingBand({...g,low:g.low===oldLow?low:g.low,high:g.high===oldHigh?high:g.high},bounds);
}
export const initialState=()=>({f:350,m:4,n:4,virtual:null,follow:true,s:1,geometry:geometryDefaults(),effects:effectsDefaults(),processingBounds:processingBoundsDefaults()});
const geometryKeys=Object.keys(geometryDefaults());
const sameGeometry=(a,b)=>geometryKeys.every(k=>Object.is(a[k],b[k]));
export const geometryArgs=(g,s)=>[g.low,g.high,g.p,g.a,g.mode,g.anchor,s,g.q,g.u,g.outside,g.reflection,g.decay];
function geometryRaw(engine,g,s,f){return engine.fw_v2_general_raw(f,...geometryArgs(g,s).slice(0,9))}
/** Shared native batch result; the temporary WASM buffer never escapes. */
export const POINT_KIND=Object.freeze({pass:0,kill:1,mapped:2,dc:3,nyquist:4,suppressed:5,absent:6,invalid:7});
export function evaluateGeometry(engine,args,frequencies,rate=0){
 const n=frequencies.length;if(!n)return [];
 const stride=7,ptr=engine.fw_v2_batch_buffer(n);
 if(!ptr)throw RangeError("写像の評価領域を確保できません");
 let data=new Float64Array(engine.memory.buffer,ptr,n*stride);
 for(let i=0;i<n;i++)data[i*stride]=frequencies[i];
 if(engine.fw_v2_batch_evaluate(n,...args,rate)!==0)throw RangeError("写像を評価できません");
 data=new Float64Array(engine.memory.buffer,ptr,n*stride);
 return frequencies.map((f,i)=>{const k=i*stride,raw=data[k+1],kind=data[k+5];
  return {f,raw,distance:data[k+2],gain:data[k+3],output:data[k+4],kind,physicalGain:data[k+6],y:Number.isFinite(raw)?raw:data[k+3]===1?f:NaN};
 });
}
/** Native monotone-interval boundary seeds, copied out of shared scratch. */
export function geometryLevelBoundaries(engine,args,start,end,levels){
 const ptr=engine.fw_v2_batch_buffer(2); // 14 f64 slots, at most 8 returned
 if(!ptr)throw RangeError("写像の評価領域を確保できません");
 const result=[];
 for(const level of levels){
  const count=engine.fw_v2_level_boundaries(level,start,end,...args.slice(0,9));
  if(count<0||count>8)throw RangeError("写像の境界を評価できません");
  result.push(...new Float64Array(engine.memory.buffer,ptr,count));
 }
 return result;
}
const linear=g=>g.a===0&&(g.q===1||g.u===0);
const bEditable=g=>g.a===0&&g.q===1;
const close=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=16*Number.EPSILON*Math.max(Number.MIN_VALUE,Math.abs(a),Math.abs(b));
function validateGeometryDomain(g,s){
 if(!validParameter("s",s)||!geometryKeys.every(k=>validParameter(k,g[k]))||g.high<=g.low)
  throw RangeError("有限の正の周波数・順序のある帯域・有効な変換係数を指定してください");
}
// FX fields do not change a prepared geometry, harmonic goal or its closures.
function effectProjection(engine,model,g,prior){
 const effects=effectValues(model);
 const linkedCarrier=effects.carrierLink?(prior?.carrierLink===effects.carrierLink?prior.linkedCarrier:engine.fw_v2_invert_reference(g.low,g.high,g.p,g.a,g.mode)):NaN;
 return {...effects,effects,effectiveCarrier:Number.isFinite(linkedCarrier)?linkedCarrier:effects.carrier,linkedCarrier};
}
function goalValues(model){
 const {f,m,n,virtual}=model;
 if(!validParameter("f",f))throw RangeError("元基音は0.001 Hz以上");
 if(!validParameter("m",m)||!first(n))throw RangeError("番号間隔は正整数、開始番号は符号付き整数");
 const v=virtual===null?f/m:virtual;
 if(!validParameter("v",v))throw RangeError("仮想基音が正の表現可能範囲外");
 return {f,m,n,v};
}
function effectiveGeometry(model){return model.geometry.high===null?{...model.geometry,high:LEGACY_BAND_HIGH_HZ}:model.geometry;}
function targetRange(g,f){
 // Avoid enumerating an unbounded number of harmonics. Boundary index
 // arithmetic is only used for the zero/one cases if exactly representable.
 const first=Math.max(1,Math.ceil(g.low/f)),last=Math.floor(g.high/f);
 return {first,last,count:last<first?0:last===first&&Number.isSafeInteger(first)?1:2};
}
function affineOffset(engine,g,s){return engine.fw_v2_affine_offset(g.anchor,s,g.u);}
/** Exact harmonic ordinal; convert only at the floating-point Hz boundary. */
export function harmonicTargetIndex({m,n},k){return BigInt(n)+(BigInt(k)-1n)*BigInt(m);}
function goalTarget(goal,k){return Number(harmonicTargetIndex(goal,k))*goal.v;}
function goalCoefficients(engine,{f,v,m,n}){
 return {s:engine.fw_v2_goal_slope(f,v,m,n),b:engine.fw_v2_goal_offset(f,v,m,n)};
}
function setAffineOffset(engine,g,s,b){
 const u=engine.fw_v2_affine_shift(g.anchor,s,b);
 if(!Number.isFinite(u))throw RangeError("有限な移動量を構成できません");
 return {...g,u};
}
export function resolve(engine,model){
 if(typeof model.follow!=="boolean")throw RangeError("連動状態が不正です");
 const {f,m,n,v}=goalValues(model),g=effectiveGeometry(model),s=model.s;
 validateGeometryDomain(g,s);
 const [boundLow,boundHigh]=processingBoundsRange(boundsOf(model));
 if(g.low<boundLow||g.high>boundHigh)throw RangeError("処理帯域が設定範囲外です");
 const args=Object.freeze(geometryArgs(g,s)),rawArgs=args.slice(0,9),raw=x=>engine.fw_v2_general_raw(x,...rawArgs);
 // Geometry::new validates both endpoints and the hinge. One actual
 // anchor evaluation also checks its independent, possibly outside, value.
 const Q=raw(g.anchor),J=engine.fw_v2_anchor_before_shift(...rawArgs);
 if(!Number.isFinite(Q)||!Number.isFinite(J))throw RangeError("有限な写像を構成できません");
 const move=g.u===0?0:g.q===1?g.anchor*g.u:Q-J;
 if(!Number.isFinite(move))throw RangeError("移動量を数値で表現できません");
 const target=x=>x<g.low||x>g.high?g.outside?x:NaN:raw(x);
 const isLinear=linear(g),canEditB=bEditable(g),b=isLinear?affineOffset(engine,g,s):0;
 const range=targetRange(g,f);
 const goal={f,m,n,v};
 let goalState=range.count===0?"empty":"unverified";
 if(range.count===1)goalState=close(raw(range.first*f),goalTarget(goal,range.first))?"exact":"mismatch";
 else if(range.count>1&&isLinear){const expected=goalCoefficients(engine,goal);goalState=close(s,expected.s)&&close(b,expected.b)?"exact":"mismatch";}
 return {model,f,v,m,n,s,b,Q,J,move,...g,...effectProjection(engine,model,g),geometry:g,geometryArgs:args,sample:(frequencies,rate=0)=>evaluateGeometry(engine,args,frequencies,rate),linear:isLinear,bEditable:canEditB,linked:model.follow,goalExact:goalState==="exact",goalState,keep:model.virtual===null,target,raw};
}
/** Keep endpoints ordered without coupling either to the reference.
 * On a crossing the edited endpoint wins, with only the minimum
 * floating-point separation needed by the inversion coordinate. */
export function editBand(g,key,value,bounds=processingBoundsDefaults()){
 if(key!=="low"&&key!=="high")return {...g,[key]:value};
 if(!validParameter(key,value))throw RangeError("帯域は0.001 Hz以上の有限値を指定してください");
 // Reuse the existing ordered-pair owner, with the theoretical domain.
 const [min,cap]=processingBoundsRange(bounds);
 return {...g,...reconcileFrequencyBounds({low:key==="low"?value:g.low,high:key==="high"?value:g.high,cap,min,changed:key})};
}

function setGeometry(model,g,s=model.s){
 return {...model,s,geometry:{...g,high:model.geometry.high===null&&g.high===LEGACY_BAND_HIGH_HZ?null:g.high}};
}
function solveGoal(engine,model){
 const goal=goalValues(model),g=effectiveGeometry(model),range=targetRange(g,goal.f);
 if(!range.count)return model;
 if(range.count===1){
  const k=range.first,at=k*goal.f,target=goalTarget(goal,k),now=geometryRaw(engine,g,model.s,at);
  if(close(now,target))return model;
  const base=geometryRaw(engine,{...g,u:0},model.s,at);
  const u=engine.fw_v2_shift_for_target(base,target,g.anchor,g.q);
  if(!Number.isFinite(u))return model;
  const next=setGeometry(model,{...g,u});
  try{return resolve(engine,next).goalExact?next:model}catch{return model}
 }
 if(bEditable(g)){
  const {s,b}=goalCoefficients(engine,goal);
  if(!Number.isFinite(s)||!(s>0)||!Number.isFinite(b))throw RangeError("有限な線形写像を構成できません");
  return setGeometry(model,setAffineOffset(engine,g,s,b),s);
 }
 // Non-affine all-k proof remains D2. Never substitute a two-point fit,
 // linearize silently, or discard the last mapping for an unproven goal.
 return model;
}
/** One signed Hz displacement at I(A), independent of curvature.
 * Try the actual inverse first; only a real numeric/domain boundary can
 * stop an operation. The resulting value is read from the accepted map. */
function moveGeometry(engine,p,value){
 const g=p.geometry;
 if(Object.is(value,p.move))return p.model;
 const direction=Math.sign(value-p.move);
 const target=p.J+value;
 // A log shift cannot cross zero. Its smallest positive target is
 // independent of the precision of the displayed displacement J→Q.
 const endpoint=g.q===0&&target<=0?Number.MIN_VALUE:target;
 const inverse=g.q===1?value/g.anchor:engine.fw_v2_shift_for_target(p.J,endpoint,g.anchor,g.q);
 const bounded=Number.isFinite(inverse),limit=bounded?inverse:direction*MAX;
 const candidate=u=>{
  const next=setGeometry(p.model,{...g,u});
  try{
   const result=resolve(engine,next);
   // If the inverse itself overflowed, a finite candidate must not
   // overshoot the requested displacement. The normal inverse endpoint
   // already bounds the search in the canonical coordinate.
   if(!bounded&&direction*(result.move-value)>0&&!close(result.move,value))return null;
   return next;
  }catch{return null}
 };
 const exact=candidate(limit);
 if(exact)return exact;
 // Search the actual stored coordinate, including the many valid u
 // values that can share one rounded Hz displacement near Q=0.
 return lastAcceptedFloat(g.u,limit,p.model,candidate);
}
export function command(engine,current,action){
 const p=current,model=p.model;
 let next=model,goalEdit=false,direct=false;
 switch(action.type){
 case "reset":{
  const bounds=boundsOf(model),defaults=initialState();
  const [low,high]=processingBoundsRange(bounds);
  next={...defaults,processingBounds:bounds,geometry:{...defaults.geometry,low,high}};break;
 }
 case "processing-bounds":{
  const bounds={low:action.low,high:action.high===null?DEFAULT_PROCESSING_HIGH_HZ:action.high};
  processingBoundsRange(bounds);
  next={...model,processingBounds:bounds,geometry:followProcessingBounds(p.geometry,boundsOf(model),bounds)};
  break;
 }
 case "link":if(action.value===p.linked)return p;next={...model,follow:action.value};goalEdit=action.value;break;
 case "spacing":if(action.value===p.keep)return p;next={...model,virtual:action.value?null:p.v};goalEdit=action.value;break;
 case "edit":{
  const {key,value}=action;if(!Number.isFinite(value))throw RangeError("有限の数値を指定してください");
  if(Object.hasOwn(PARAMETER_DOMAINS,key)&&!validParameter(key,value))throw RangeError("指定値が有効な範囲外です");
  if(Object.is(value,p[key])&&!(key==="high"&&model.geometry.high===null))return p;
  const g=p.geometry;
  if(effectKeys.includes(key)){
   next={...model,effects:{...p.effects,[key]:value}};
   return {...p,model:next,...effectProjection(engine,next,g,p)};
  }
  else if(geometryKeys.includes(key)){
   const edited=editBand(g,key,value,boundsOf(model));
   next=setGeometry(model,edited);
   // Once a shape/band is explicitly edited, it uses the displayed
   // provisional bound as its definite bound rather than changing later.
   if(["low","high","a","p","mode","anchor","q"].includes(key))next.geometry={...next.geometry,high:edited.high};
   if(key==="q"){
    // Changing curvature changes the distribution, not the displacement
    // at the reference. Re-express the same move in the new coordinate.
    const zero=resolve(engine,{...next,geometry:{...next.geometry,u:0}});
    next=moveGeometry(engine,zero,p.move);
   }
   direct=!["reflection","decay","outside","low","high"].includes(key);
  }else if(key==="s"){
    // A slope-only edit of an origin-crossing affine line remains a
    // frequency ratio. Keep the zero intercept while retaining the same
    // canonical geometry and independent movement control.
    next=p.bEditable&&p.b===0
      ?setGeometry(model,setAffineOffset(engine,g,value,0),value)
      :{...model,s:value};direct=true;
   }
  else if(key==="b"){
   if(!p.bEditable)throw RangeError("この形状は基準点の変換先で編集してください");
   next=setGeometry(model,setAffineOffset(engine,g,p.s,value));direct=true;
  }else if(key==="move"||key==="Q"){
   next=moveGeometry(engine,p,key==="Q"?value-p.J:value);if(next===model)return p;direct=true;
  }else if(key==="v"){next=p.keep?{...model,f:value*model.m}:{...model,virtual:value};goalEdit=true;}
  else if(["f","m","n"].includes(key)){next={...model,[key]:value};goalEdit=true;}
  else throw RangeError("未対応の操作");
  break;
 }
 case "graph":{
  if("u" in action){next=setGeometry(model,{...p.geometry,u:action.u});direct=true;}
  else if("f" in action){next={...model,f:action.f,virtual:p.keep?null:action.v};goalEdit=true;}
  else {next=setGeometry(model,setAffineOffset(engine,p.geometry,action.s,action.b),action.s);direct=true;}
  break;
 }
 default:throw RangeError("未対応の操作");
 }
 if(goalEdit&&next.follow)next=solveGoal(engine,next);
 if(direct&&next.follow){
  const c=resolve(engine,next);
  if(c.linear&&(!p.keep||c.s===1)){
   const v=p.keep?c.v:c.s*c.f/c.m,n=c.m+c.b/v,integer=Math.round(n);
   if(v>0&&Number.isFinite(v)){
    next={...next,virtual:p.keep?null:v};
    if(first(integer)&&Math.abs(n-integer)<=16*Number.EPSILON*Math.max(1,Math.abs(n)))next.n=integer;
   }
  }
 }
 return equal(model,next)?p:resolve(engine,next);
}
export function equal(a,b){return ["f","m","n","virtual","follow","s"].every(k=>Object.is(a[k],b[k]))&&sameGeometry(a.geometry,b.geometry)&&effectKeys.every(k=>Object.is((a.effects??effectsDefaults())[k],(b.effects??effectsDefaults())[k]))&&["low","high"].every(k=>Object.is(boundsOf(a)[k],boundsOf(b)[k]));}
export function migrate(raw,engine,rate){
 if(!raw||typeof raw!=="object")throw RangeError("保存値がありません");
 if("geometry" in raw&&"s" in raw){
  const savedBounds=raw.processingBounds??processingBoundsDefaults();
  // An older unrestricted interval may start above the new default cap.
  // Preserve its usable band when choosing a finite ceiling for migration.
  const legacyHigh=raw.geometry?.high;
  const migratedHigh=savedBounds.low>=DEFAULT_PROCESSING_HIGH_HZ
   ? Math.max(savedBounds.low<=MAX/2?savedBounds.low*2:MAX,Number.isFinite(legacyHigh)?legacyHigh:0)
   : DEFAULT_PROCESSING_HIGH_HZ;
  const bounds={low:savedBounds.low,high:savedBounds.high??migratedHigh};
  const model={f:raw.f,m:raw.m,n:raw.n,virtual:raw.virtual,follow:raw.follow,s:raw.s,effects:effectValues(raw),processingBounds:bounds,geometry:Object.fromEntries(geometryKeys.map(k=>[k,raw.geometry?.[k]]))};
  processingBoundsRange(bounds);
  // Older unrestricted snapshots may have a band outside the new default.
  if(Number.isFinite(model.geometry.low)&&Number.isFinite(model.geometry.high)&&model.geometry.low<model.geometry.high)
   model.geometry=fitProcessingBand(model.geometry,bounds);
  return rate?finalizeLegacyBand(model,engine,rate):model;
 }
 const v2="virtual" in raw&&"manual" in raw;
 if(!v2&&typeof raw.linked!=="boolean")throw RangeError("保存形式が不明");
 const manual=v2?raw.manual:raw.linked?null:{s:raw.s,b:raw.b};
 const model={f:raw.f,m:raw.m,n:raw.n,virtual:v2?raw.virtual:raw.v,follow:v2?(raw.follow??manual===null):raw.linked,s:1,geometry:geometryDefaults(),effects:effectsDefaults()};
 if(manual?.geometry){
  model.s=manual.s;model.geometry=Object.fromEntries(geometryKeys.map(k=>[k,manual.geometry[k]]));
  const g=model.geometry;
  if(Number.isFinite(g.low)&&Number.isFinite(g.high)&&g.low<g.high)
   model.geometry=fitProcessingBand(g,boundsOf(model));
  return rate?finalizeLegacyBand(model,engine,rate):model;
 }
 const {s,b}=manual??goalCoefficients(engine,goalValues(model));
 model.s=s;model.geometry={...setAffineOffset(engine,model.geometry,s,b),high:null};
 return rate?finalizeLegacyBand(model,engine,rate):model;
}
export function finalizeLegacyBand(model,engine,rate){
 if(model.geometry.high!==null)return model;
 const high=engine.fw_v2_legacy_high(rate);
 if(!(Number.isFinite(high)&&high>model.geometry.low))throw RangeError("旧帯域を復元できません");
 return {...model,geometry:fitProcessingBand({...model.geometry,high},boundsOf(model))};
}
export function createWorkbench(engine,{initial=initialState(),onRender=()=>{},onCommit=()=>{},limit=128}={}){
 let current=resolve(engine,initial),transaction=null,lastError="",lastMoveOutcome=null;const undo=[],redo=[];
 const push=(list,value)=>{list.push(value);if(list.length>limit)list.shift();};
 const render=()=>onRender(current);
 // One rollback boundary for model/history transitions. Validate the
 // candidate beforehand; never persist it before a successful render.
 const transition=(next,mutate=null,persist=true,rollback=current,{applyView,rollbackView}={})=>{
  // A drag preview changes neither history list; do not copy it per event.
  const oldUndo=mutate?[...undo]:null,oldRedo=mutate?[...redo]:null;
  lastError="";
  try{applyView?.();mutate?.();current=next;render();if(persist)onCommit(current.model);return true;}
  catch(e){
   current=rollback;
   if(mutate){undo.splice(0,undo.length,...oldUndo);redo.splice(0,redo.length,...oldRedo);}
   lastError=e?.message||"変更を適用できません";
   try{rollbackView?.()}catch{}
   try{render()}catch{}
   return false;
  }
 };
 return {
  get current(){return current},get lastError(){return lastError},get lastMoveOutcome(){return lastMoveOutcome},get owner(){return transaction?.owner??null},get canUndo(){return undo.length>0},get canRedo(){return redo.length>0},
  begin(owner){if(transaction)return false;transaction={owner,initial:current};return true},
  dispatch(action,owner=null,origin=current){
   lastError="";lastMoveOutcome=null;
   if(transaction&&transaction.owner!==owner){lastError="別の操作を編集中";return false;}
   try{
    const next=command(engine,origin,action),prior=current;
    const ok=equal(current.model,next.model)?true:transaction?transition(next,undefined,false):transition(next,()=>{push(undo,prior);redo.length=0;});
    if(ok&&action.type==="edit"&&(action.key==="move"||action.key==="Q")){
     const requested=action.key==="move"?action.value:action.value-origin.J,applied=current.move;
     lastMoveOutcome={requested,applied,limited:!close(requested,applied)};
    }
    return ok;
   }catch(error){lastError=error?.message||"変換可能範囲外";return false;}
  },
  end(owner){if(!transaction||transaction.owner!==owner)return false;const prior=transaction.initial;transaction=null;return !equal(prior.model,current.model)?transition(current,()=>{push(undo,prior);redo.length=0;},true,prior):transition(current,undefined,false);},
  cancel(owner){if(!transaction||transaction.owner!==owner)return false;const prior=transaction.initial;transaction=null;lastMoveOutcome=null;return transition(prior,undefined,false,prior);},
  adoptLegacyRate(rate){
   if(transaction)return false;
   try{
    const convert=p=>p.model.geometry.high===null?resolve(engine,finalizeLegacyBand(p.model,engine,rate)):p;
    const next=convert(current),u=undo.map(convert),r=redo.map(convert);
    if(next===current&&u.every((p,i)=>p===undo[i])&&r.every((p,i)=>p===redo[i]))return true;
    return transition(next,()=>{undo.splice(0,undo.length,...u);redo.splice(0,redo.length,...r);});
   }catch(e){lastError=e.message;return false;}
  },
  history(back){if(transaction)return false;const from=back?undo:redo,to=back?redo:undo;if(!from.length)return false;lastMoveOutcome=null;const prior=current,next=from.at(-1);return transition(next,()=>{push(to,prior);from.pop();});},
  // Restore a settings snapshot and optional view in one transaction.
  // Validate before touching view/history; persist only after successful render.
  restore(model,{applyView,rollbackView}={}){
   if(transaction)return false;
   lastError="";lastMoveOutcome=null;
   let next;try{next=resolve(engine,model)}catch(e){lastError=e.message;return false;}
   const changed=!equal(next.model,current.model);
   if(!changed&&!applyView)return true;
   const prior=current;
   return transition(changed?next:prior,changed?()=>{push(undo,prior);redo.length=0;}:null,true,prior,{applyView,rollbackView});
  }
 };
}

/** A keep-spacing goal has ONE free coordinate: (F,nF/m).
 * Orthogonally project the pointer displacement onto its visible trajectory.
 * Scales are positive SVG pixels per Hz; deltaY is positive upwards. */
export function linkedGraphDrag(p,{dx,dy,sx,sy}){
 if(!p.linked)throw RangeError("目標連動中のみ");
 if(![dx,dy,sx,sy].every(Number.isFinite)||sx<=0||sy<=0)throw RangeError("表示座標範囲外");
 if(!p.keep)return {type:"graph",f:Math.max(MIN_F_HZ,p.f+dx/sx),v:p.n===0?p.v:Math.max(MIN_V_HZ,p.v+dy/sy/p.n)};
 const vx=sx,vy=sy*(p.n/p.m),norm=Math.hypot(vx,vy);
 const d=(dx*(vx/norm)+dy*(vy/norm))/norm;
 return {type:"graph",f:Math.max(MIN_F_HZ,p.f+d),v:p.v};
}
