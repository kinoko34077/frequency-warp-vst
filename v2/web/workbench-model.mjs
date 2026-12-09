/** Affine workbench intent contract (#392/#386 D2). Domain state is NOT UI bindings.
 * virtual=null means keep spacing; manual=null means goal owns the mapping.
 * No duplicated solved coefficients or persisted derived virtual frequency. */
export const initialState=()=>({f:350,m:4,n:4,virtual:null,manual:null,follow:true});
export const MIN_F_HZ=.001,MAX_HARMONIC=4294967295;
// V is a virtual reference, not an actual processing frequency floor.
export const MIN_V_HZ=Number.MIN_VALUE;
const frequency=(x,min)=>Number.isFinite(x)&&x>=min;
const count=x=>Number.isInteger(x)&&x>=1&&x<=MAX_HARMONIC;
// Retain all previously accepted positive u32 start values while admitting
// the symmetric signed domain. Avoid an i32 migration that loses old work.
export const MIN_FIRST=-MAX_HARMONIC,MAX_FIRST=MAX_HARMONIC;
const first=x=>Number.isInteger(x)&&x>=MIN_FIRST&&x<=MAX_FIRST;
export const geometryDefaults=()=>({low:MIN_F_HZ,high:16000,anchor:350,p:1,a:0,mode:3,q:1,u:0,reflection:1,decay:0,outside:1});
const geometryKeys=Object.keys(geometryDefaults());
const sameGeometry=(a,b)=>a===b||!!a&&!!b&&geometryKeys.every(k=>Object.is(a[k],b[k]));
export const geometryArgs=(g,s)=>[g.low,g.high,g.p,g.a,g.mode,g.anchor,s,g.q,g.u,g.outside,g.reflection,g.decay];
function geometryRaw(engine,g,s,f){return engine.fw_v2_general_raw(f,...geometryArgs(g,s).slice(0,9))}
function validateGeometry(engine,g,s){
 if(!geometryKeys.every(k=>Number.isFinite(g[k]))||g.low<MIN_F_HZ||g.high<=g.low||g.anchor<=0||
 ![g.p,g.a,g.q,g.reflection,g.decay].every(x=>x>=0&&x<=1)||![0,1,2,3].includes(g.mode)||![0,1].includes(g.outside))
  throw RangeError("有限の正の周波数・順序のある帯域・有効な変換係数を指定してください");
 if(![g.low,g.anchor,g.high].every(f=>Number.isFinite(geometryRaw(engine,g,s,f))))throw RangeError("有限な一般写像を構成できません");
}
export function resolve(engine,model){
 const {f,m,n,virtual,manual}=model;
 if(!frequency(f,MIN_F_HZ))throw RangeError("元基音は0.001 Hz以上");
 if(!count(m)||!first(n))throw RangeError("番号間隔は正整数、開始番号は符号付き整数");
 if(virtual!==null&&!frequency(virtual,MIN_V_HZ))throw RangeError("仮想基音が正の表現可能範囲外");
 const v=virtual===null?f/m:virtual;
 if(!frequency(v,MIN_V_HZ))throw RangeError("仮想基音が正の表現可能範囲外");
 const s=manual===null?engine.fw_v2_goal_slope(f,v,m,n):manual.s;
 const general=manual?.geometry??null;
 if(general)validateGeometry(engine,general,s);
 const b=general?geometryRaw(engine,general,s,general.anchor)-s*general.anchor:manual===null?engine.fw_v2_goal_offset(f,v,m,n):manual.b;
 const raw=x=>general?geometryRaw(engine,general,s,x):engine.fw_v2_affine_target(s,b,x);
 const target=x=>general&&(x<general.low||x>general.high)?general.outside?x:NaN:raw(x);
 if(![s,b,2*f].every(Number.isFinite)||!general&&(![target(f),target(2*f)].every(Number.isFinite)||manual===null&&!(s>0)))throw RangeError("有限な線形写像を構成できません");
 const linked=model.follow??manual===null;
 const same=(a,b)=>Math.abs(a-b)<=16*Number.EPSILON*Math.max(1,Math.abs(a),Math.abs(b));
 const exact=manual===null||(!general||general.a===0&&general.q===1)&&same(s,m*v/f)&&same(b,(n-m)*v);
 return {model,f,v,m,n,s,b,...(general??geometryDefaults()),general,geometryArgs:general?geometryArgs(general,s):null,linked,goalExact:exact,keep:virtual===null,target,raw};
}
/** Keep endpoints ordered without coupling either to the reference.
 * On a crossing the edited endpoint wins, with only the minimum
 * floating-point separation needed by the inversion coordinate. */
export function editBand(g,key,value){
 if((key==="low"||key==="high")&&(!Number.isFinite(value)||value<MIN_F_HZ))throw RangeError("帯域は0.001 Hz以上の有限値を指定してください");
 const gap=Math.max(Number.MIN_VALUE,Math.abs(value)*Number.EPSILON*2);
 if(key==="low"&&value>=g.high)return {...g,low:value,high:value+gap};
 if(key==="high"&&value<=g.low){
  const low=Math.max(MIN_F_HZ,value-gap);
  return {...g,low,high:value>low?value:low+gap};
 }
 return {...g,[key]:value};
}
export function command(engine,current,action){
 const p=current,model=p.model;
 let next=model;
 switch(action.type){
 case "reset": next=initialState(); break;
 case "link": next={...model,follow:action.value,manual:action.value?(p.general?model.manual:null):p.general?model.manual:{s:p.s,b:p.b}};break;
 case "general":{
  if(action.value===!!p.general)return p;
  if(action.value){
   const g=geometryDefaults();
   g.u=(p.b-(1-p.s)*g.anchor)/g.anchor;
   next={...model,manual:{s:p.s,geometry:g}};
  }else next={...model,manual:{s:p.s,b:p.b}};
  break;
 }
 case "spacing": {
  if(action.value===p.keep)return p;
  next={...model,virtual:action.value?null:p.v};break;
 }
 case "edit":{
  const {key,value}=action;if(!Number.isFinite(value))throw RangeError("有限の数値を指定してください");
  if(Object.is(value,p[key]))return p;
  if(p.general&&geometryKeys.includes(key))next={...model,manual:{s:p.s,geometry:editBand(p.general,key,value)}};
  else if(key==="s"&&p.general)next={...model,manual:{s:value,geometry:p.general}};
  else if(key==="s"||key==="b")next={...model,manual:{s:p.s,b:p.b,[key]:value}};
  else if(key==="v"){
   // The chain fixes a relation, not a source-of-truth direction.
   // F is the stored coordinate; either endpoint can drive it while linked.
   next=p.keep?{...model,f:value*model.m}:{...model,virtual:value};
  }
  else if(["f","m","n"].includes(key))next={...model,[key]:value};
  else throw RangeError("未対応の操作");
  break;
 }
 case "graph":{
  const {f,v,s,b}=action;
  if(p.general)next={...model,manual:{s:p.s,geometry:{...p.general,u:action.u}}};
  else if(p.linked&&p.goalExact)next={...model,f,virtual:p.keep?null:v,manual:null};
  else next={...model,manual:{s,b}};
  break;
 }
 default:throw RangeError("未対応の操作");
 }
 // Follow is an explicit user intent, not a consequence of an internal
 // coefficient representation. Direct edits feed the actual harmonic view.
 // Preserve integer goal semantics; derive exact goal values only if feasible.
 const goalEdit=action.type==="spacing"&&action.value||action.type==="edit"&&["f","v","m","n"].includes(action.key)||action.type==="link"&&action.value;
 if((next.follow??p.linked)&&goalEdit){
  if(!next.manual?.geometry)next={...next,manual:null,follow:true};
  else {const g=next.manual.geometry;if(g.a===0&&g.q===1){const v=next.virtual??next.f/next.m,s=engine.fw_v2_goal_slope(next.f,v,next.m,next.n),b=engine.fw_v2_goal_offset(next.f,v,next.m,next.n);next={...next,manual:{s,geometry:{...g,u:(b-(1-s)*g.anchor)/g.anchor}},follow:true};}}
 }
 if(p.linked&&(action.type==="edit"&&(["s","b"].includes(action.key)||p.general&&geometryKeys.includes(action.key))||action.type==="graph"&&(!p.goalExact||p.general))){
  next={...next,follow:true};
  const c=resolve(engine,next),s=c.s;
  // An explicit spacing lock is independent of follow. A non-unit slope
  // cannot satisfy that lock's target spacing; retain the user's relation
  // and actual mapping rather than silently unlocking either.
  if((!c.general||c.general.a===0&&c.general.q===1)&&(!p.keep||s===1)){
   const v=p.keep?c.v:s*c.f/c.m,n=c.m+c.b/v,integer=Math.round(n);
   if(v>0&&Number.isFinite(v)){
    next={...next,virtual:p.keep?null:v};
    if(first(integer)&&Math.abs(n-integer)<=16*Number.EPSILON*Math.max(1,Math.abs(n)))next={...next,n:integer};
   }
  }
 }
 if(p.linked&&action.type==="general"||p.linked&&p.general&&action.type==="edit"||p.linked&&p.general&&action.type==="graph")next={...next,follow:true};
 return equal(model,next)?p:resolve(engine,next);
}
export function equal(a,b){return (a.follow??a.manual===null)===(b.follow??b.manual===null)&&["f","m","n","virtual"].every(k=>Object.is(a[k],b[k]))&&(a.manual===null&&b.manual===null||a.manual!==null&&b.manual!==null&&Object.is(a.manual.s,b.manual.s)&&Object.is(a.manual.b,b.manual.b)&&sameGeometry(a.manual.geometry,b.manual.geometry));}
export function migrate(raw){
 if(!raw||typeof raw!=="object")throw RangeError("保存値がありません");
 if("virtual" in raw&&"manual" in raw)return {f:raw.f,m:raw.m,n:raw.n,virtual:raw.virtual,follow:raw.follow??raw.manual===null,manual:raw.manual===null?null:raw.manual.geometry?{s:raw.manual.s,geometry:Object.fromEntries(geometryKeys.map(k=>[k,raw.manual.geometry[k]]))}:{s:raw.manual.s,b:raw.manual.b}};
 // α2: preserve accepted values; do not infer keep-spacing from equality.
 if(typeof raw.linked!=="boolean")throw RangeError("保存形式が不明");
 return {f:raw.f,m:raw.m,n:raw.n,virtual:raw.v,follow:raw.linked,manual:raw.linked?null:{s:raw.s,b:raw.b}};
}
export function createWorkbench(engine,{initial=initialState(),onRender=()=>{},onCommit=()=>{},limit=128}={}){
 let current=resolve(engine,initial),transaction=null,lastError="";const undo=[],redo=[];
 const push=(list,value)=>{list.push(value);if(list.length>limit)list.shift();};
 const render=()=>onRender(current);
 const commit=()=>{onCommit(current.model);render();};
 const set=p=>{current=p;render();};
 return {
  get current(){return current},get lastError(){return lastError},get owner(){return transaction?.owner??null},get canUndo(){return undo.length>0},get canRedo(){return redo.length>0},
  begin(owner){if(transaction)return false;transaction={owner,initial:current};return true},
  dispatch(action,owner=null,origin=current){
   lastError="";
   if(transaction&&transaction.owner!==owner){lastError="別の操作を編集中";return false;}
   try{const next=command(engine,origin,action);if(equal(current.model,next.model))return true;
    const prior=current;if(transaction){set(next);}else{push(undo,prior);redo.length=0;current=next;commit();}return true;
   }catch(error){lastError=error?.message||"変換可能範囲外";return false;}
  },
  end(owner){if(!transaction||transaction.owner!==owner)return;const prior=transaction.initial;transaction=null;if(!equal(prior.model,current.model)){push(undo,prior);redo.length=0;commit();}else render();},
  cancel(owner){if(!transaction||transaction.owner!==owner)return;const prior=transaction.initial;transaction=null;set(prior);},
  history(back){if(transaction)return false;const from=back?undo:redo,to=back?redo:undo;if(!from.length)return false;push(to,current);current=from.pop();commit();return true;},
  // Restore a settings snapshot and optional view in one transaction.
  // Validate before touching view/history; persist only after successful render.
  restore(model,{applyView,rollbackView}={}){
   if(transaction)return false;
   lastError="";
   let next;try{next=resolve(engine,model)}catch(e){lastError=e.message;return false;}
   const changed=!equal(next.model,current.model);
   if(!changed&&!applyView)return true;
   const prior=current,oldUndo=[...undo],oldRedo=[...redo];
   try{
    applyView?.();
    if(changed){push(undo,prior);redo.length=0;current=next;}
    render();onCommit(current.model);
    return true;
   }catch(e){
    current=prior;undo.splice(0,undo.length,...oldUndo);redo.splice(0,redo.length,...oldRedo);
    lastError=e.message||"復元できない記録";
    try{rollbackView?.()}catch{}
    try{render()}catch{}
    return false;
   }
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
