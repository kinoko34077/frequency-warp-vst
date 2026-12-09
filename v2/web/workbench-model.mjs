/** Affine workbench intent contract (#392/#386 D2). Domain state is NOT UI bindings.
 * virtual=null means keep spacing; manual=null means goal owns the mapping.
 * No duplicated solved coefficients or persisted derived virtual frequency. */
export const initialState=()=>({f:350,m:4,n:1,virtual:null,manual:null});
export const MIN_F_HZ=.001,MAX_HARMONIC=4294967295;
// V is a virtual reference, not a processing lower bound. Its supported
// minimum follows from the smallest F and largest supported interval.
export const MIN_V_HZ=MIN_F_HZ/MAX_HARMONIC;
const frequency=(x,min)=>Number.isFinite(x)&&x>=min;
const count=x=>Number.isInteger(x)&&x>=1&&x<=MAX_HARMONIC;
export function resolve(engine,model){
 const {f,m,n,virtual,manual}=model;
 if(!frequency(f,MIN_F_HZ))throw RangeError("元基音は0.001 Hz以上");
 if(!count(m)||!count(n))throw RangeError("倍音番号は1以上の整数");
 if(virtual!==null&&!frequency(virtual,MIN_V_HZ))throw RangeError("仮想基音が正の表現可能範囲外");
 const v=virtual===null?f/m:virtual;
 if(!frequency(v,MIN_V_HZ))throw RangeError("仮想基音が正の表現可能範囲外");
 const s=manual===null?engine.fw_v2_goal_slope(f,v,m,n):manual.s;
 const b=manual===null?engine.fw_v2_goal_offset(f,v,m,n):manual.b;
 const target=x=>engine.fw_v2_affine_target(s,b,x);
 if(![s,b,2*f,target(f),target(2*f)].every(Number.isFinite)||manual===null&&!(target(f)>0&&target(2*f)>0))throw RangeError("有限な線形写像を構成できません");
 return {model, f,v,m,n,s,b,linked:manual===null,keep:virtual===null,target};
}
export function command(engine,current,action){
 const p=current,model=p.model;
 let next=model;
 switch(action.type){
 case "reset": next=initialState(); break;
 case "link": next={...model,manual:action.value?null:{s:p.s,b:p.b}};break;
 case "spacing": next={...model,virtual:action.value?null:p.v};break;
 case "edit":{
  const {key,value}=action;if(!Number.isFinite(value))throw RangeError("有限の数値を指定してください");
  if(Object.is(value,p[key]))return p;
  if(key==="s"||key==="b")next={...model,manual:{s:p.s,b:p.b,[key]:value}};
  else if(key==="v")next={...model,virtual:value};
  else if(["f","m","n"].includes(key))next={...model,[key]:value};
  else throw RangeError("未対応の操作");
  break;
 }
 case "graph":{
  const {f,v,s,b}=action;
  if(p.linked)next={...model,f,virtual:p.keep?null:v};
  else next={...model,manual:{s,b}};
  break;
 }
 default:throw RangeError("未対応の操作");
 }
 return equal(model,next)?p:resolve(engine,next);
}
export function equal(a,b){return ["f","m","n","virtual"].every(k=>Object.is(a[k],b[k]))&&(a.manual===null&&b.manual===null||a.manual!==null&&b.manual!==null&&Object.is(a.manual.s,b.manual.s)&&Object.is(a.manual.b,b.manual.b));}
export function migrate(raw){
 if(!raw||typeof raw!=="object")throw RangeError("保存値がありません");
 if("virtual" in raw&&"manual" in raw)return {f:raw.f,m:raw.m,n:raw.n,virtual:raw.virtual,manual:raw.manual===null?null:{s:raw.manual.s,b:raw.manual.b}};
 // α2: preserve accepted values; do not infer keep-spacing from equality.
 if(typeof raw.linked!=="boolean")throw RangeError("保存形式が不明");
 return {f:raw.f,m:raw.m,n:raw.n,virtual:raw.v,manual:raw.linked?null:{s:raw.s,b:raw.b}};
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
  restore(model){if(transaction)return false;try{const p=resolve(engine,model);if(equal(p.model,current.model))return true;push(undo,current);redo.length=0;current=p;commit();return true}catch{return false}}
 };
}

/** A keep-spacing goal has ONE free coordinate: (F,nF/m).
 * Orthogonally project the pointer displacement onto its visible trajectory.
 * Scales are positive SVG pixels per Hz; deltaY is positive upwards. */
export function linkedGraphDrag(p,{dx,dy,sx,sy}){
 if(!p.linked)throw RangeError("目標連動中のみ");
 if(![dx,dy,sx,sy].every(Number.isFinite)||sx<=0||sy<=0)throw RangeError("表示座標範囲外");
 if(!p.keep)return {type:"graph",f:Math.max(MIN_F_HZ,p.f+dx/sx),v:Math.max(MIN_V_HZ,p.v+dy/sy/p.n)};
 const vx=sx,vy=sy*(p.n/p.m),norm=Math.hypot(vx,vy);
 const d=(dx*(vx/norm)+dy*(vy/norm))/norm;
 return {type:"graph",f:Math.max(MIN_F_HZ,p.f+d),v:p.v};
}
