import {test} from "node:test";import assert from "node:assert/strict";
import {initialState,resolve,createWorkbench,command,migrate,linkedGraphDrag,editBand,finalizeLegacyBand,MIN_F_HZ,MIN_V_HZ,MAX_HARMONIC,PARAMETER_DOMAINS,validParameter} from "./workbench-model.mjs";
import {createWorkspaceStorage} from "./workspace-storage.mjs";
// Moderate affine fake for state/transaction tests. Real nonlinear and
// signed geometry/ABI parity is tested by the actual WASM suite below.
const engine={fw_v2_goal_slope:(f,v,m)=>m*v/f,fw_v2_goal_offset:(f,v,m,n)=>(n-m)*v,
 fw_v2_general_raw:(f,l,h,p,a,mode,A,s,q,u)=>{
  const raw=x=>s*x+((1-s)+u)*A;
  return a===0&&q===1&&[l,h].every(x=>Number.isFinite(raw(x)))?raw(f):NaN;
 },
 fw_v2_anchor_before_shift:(l,h,p,a,mode,A,s,q,u)=>A,
 fw_v2_shift_for_target:(y,t,A,q)=>q===1?(t-y)/A:NaN,
 fw_v2_affine_shift:(A,s,b)=>(b-(1-s)*A)/A,fw_v2_affine_offset:(A,s,u)=>((1-s)+u)*A,
 fw_v2_legacy_high:r=>Math.min(16000,r/2-Number.EPSILON*r/2)};
const goalInitial=n=>command(engine,resolve(engine,initialState()),{type:"edit",key:"n",value:n});
const approx=(a,b)=>assert.ok(Math.abs(a-b)<1e-9*Math.max(1,Math.abs(b)),a+" != "+b);
test("one mapping owner; explicit off, spacing and direct target",()=>{let p=goalInitial(1);const doIt=(type,rest)=>p=command(engine,p,{type,...rest});assert.equal(p.s,1);doIt("link",{value:false});doIt("edit",{key:"f",value:440});assert.equal(p.linked,false);assert.equal(p.s,1);assert.equal(p.b,-262.5);assert.equal(p.v,110);doIt("link",{value:true});assert.equal(p.b,-330);doIt("spacing",{value:false});doIt("edit",{key:"v",value:100});assert.equal(p.keep,false);assert.equal(p.s,400/440);doIt("edit",{key:"b",value:0});assert.equal(p.linked,true);assert.equal(p.n,4);assert.equal(p.model.virtual,100);doIt("spacing",{value:true});assert.equal(p.b,0);assert.equal(p.v,110);doIt("link",{value:true});assert.equal(p.b,0);assert.equal(p.model.geometry.a,0);assert.ok(!("manual" in p.model));});
test("bounded transaction and rollback; one history step",()=>{let saves=0;const w=createWorkbench(engine,{limit:2,onCommit:()=>saves++});w.begin("v");for(let n=100;n<150;n++)assert.ok(w.dispatch({type:"edit",key:"v",value:n},"v"));assert.equal(saves,0);assert.equal(w.canUndo,false);w.end("v");assert.equal(saves,1);w.history(true);assert.equal(w.current.v,87.5);w.history(false);assert.equal(w.current.v,149);w.begin("v");assert.equal(w.dispatch({type:"edit",key:"v",value:-1},"v"),false);assert.equal(w.dispatch({type:"edit",key:"v",value:100},"f"),false);w.dispatch({type:"edit",key:"v",value:100},"v");w.cancel("v");assert.equal(w.current.v,149);for(let n=1;n<5;n++)w.dispatch({type:"edit",key:"n",value:n});assert.ok(w.history(true));assert.ok(w.history(true));assert.equal(w.history(true),false);});
test("migrate without guessing prior intent",()=>{const m=migrate({f:350,v:87.5,m:4,n:1,s:1,b:-262.5,linked:true},engine);assert.equal(m.virtual,87.5);assert.equal(m.geometry.high,null);assert.equal(resolve(engine,m).b,-262.5);assert.ok(!("manual" in m))});
function memory(){const m=new Map();return{get length(){return m.size},key:i=>[...m.keys()][i],getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)}}
test("independent tab snapshots and recoverable saved work",()=>{const l=memory(),a=memory(),b=memory();let n=0;const make=s=>createWorkspaceStorage({local:()=>l,session:()=>s,id:()=>String(++n)});const x=make(a),y=make(b);x.save({state:{f:350,v:100}});y.save({state:{f:440,v:87.5}});assert.equal(make(a).load().state.v,100);assert.equal(make(b).load().state.f,440);assert.equal(make(memory()).load().state.f,440);const reopened=make(b);reopened.load();assert.equal(reopened.records().length,1);});

test("keep-spacing projected graph is one degree of freedom and low F is accepted",()=>{
 const p=goalInitial(1),sx=.2,sy=.12,dx=30,dy=0;
 const action=linkedGraphDrag(p,{dx,dy,sx,sy}),q=command(engine,p,action);
 assert.equal(q.keep,true);assert.equal(q.v,q.f/q.m);assert.equal(q.s,1);
 const x=(q.f-p.f)*sx,y=(q.v-p.v)*sy;assert.ok(Math.abs((dx-x)*sx+(dy-y)*sy*p.n/p.m)<1e-10);
 assert.equal(command(engine,p,linkedGraphDrag(p,{dx:0,dy:0,sx,sy})),p);
 const low=command(engine,p,{type:"edit",key:"f",value:MIN_F_HZ});
 assert.equal(low.v,.00025);assert.equal(low.s,1);
 const min=command(engine,low,{type:"edit",key:"m",value:MAX_HARMONIC});assert.equal(min.v,MIN_F_HZ/MAX_HARMONIC);
 assert.equal(command(engine,min,{type:"spacing",value:false}).v,min.v);
});
test("durable commit beats stale session, and temporary commit beats stale durable",()=>{
 const l=memory(),s=memory(),status=[];let n=0,denyL=false,denyS=false;
 const wrap=(store,deny)=>({...store,setItem(k,v){if(deny())throw Error("denied");store.setItem(k,v)}});
 const make=()=>createWorkspaceStorage({local:()=>wrap(l,()=>denyL),session:()=>wrap(s,()=>denyS),id:()=>String(++n),onStatus:x=>status.push(x)});
 let w=make();w.load();w.save({v:87.5});denyS=true;w.save({v:100});assert.equal(status.at(-1),"saved");
 denyS=false;w=make();assert.deepEqual(w.load(),{v:100});w.save({v:101});denyL=true;w.save({v:102});assert.equal(status.at(-1),"session");
 denyL=false;assert.deepEqual(make().load(),{v:102});
});
test("failed session anchor is reported, duplicated document edits stay independent",()=>{
 const l=memory(),s=memory(),s2=memory();let n=0,deny=false,last;
 const make=(ss)=>createWorkspaceStorage({local:()=>l,session:()=>({...ss,setItem(k,v){if(deny)throw Error("denied");ss.setItem(k,v)}}),id:()=>String(++n),onStatus:x=>last=x});
 let w=make(s);w.load();w.save({v:80});
 // Simulate a duplicated tab's copied session anchor.
 for(let i=0;i<s.length;i++){const k=s.key(i);s2.setItem(k,s.getItem(k))}
 const dup=make(s2);assert.deepEqual(dup.load(),{v:80});w.save({v:90});dup.save({v:100});
 assert.deepEqual(make(s).load(),{v:90});assert.deepEqual(make(s2).load(),{v:100});
 deny=true;let z=make(memory());z.load();assert.equal(z.save({v:110}),false);assert.equal(last,"recovery");
});

test("signed start is a target, not an unsigned index or positive audio constraint",()=>{let p=resolve(engine,initialState());p=command(engine,p,{type:"edit",key:"n",value:-2});assert.equal(p.target(350),-175);p=command(engine,p,{type:"edit",key:"n",value:0});assert.equal(p.target(350),0);p=command(engine,p,{type:"spacing",value:false});assert.equal(linkedGraphDrag(p,{dx:10,dy:10,sx:1,sy:1}).v,p.v);});
test("previous unsigned maximum is preserved and virtual reference is independent of input floor",()=>{let p=goalInitial(MAX_HARMONIC);assert.equal(p.n,MAX_HARMONIC);p=command(engine,p,{type:"edit",key:"n",value:-MAX_HARMONIC});assert.equal(p.n,-MAX_HARMONIC);p=command(engine,p,{type:"spacing",value:false});p=command(engine,p,{type:"edit",key:"v",value:1e-15});assert.equal(p.v,1e-15);});
test("fresh mapping is neutral and direct edits keep follow on",()=>{let p=resolve(engine,initialState());assert.equal(p.b,0);assert.equal(p.s,1);assert.equal(p.n,4);p=command(engine,p,{type:"edit",key:"b",value:-262.5});assert.equal(p.linked,true);assert.equal(p.n,1);assert.equal(p.b,-262.5);assert.equal(p.goalExact,true);p=command(engine,p,{type:"edit",key:"b",value:23.1});assert.equal(p.linked,true);approx(p.b,23.1);assert.equal(p.goalExact,false);p=command(engine,p,{type:"edit",key:"n",value:2});assert.equal(p.linked,true);assert.equal(p.b,-175);assert.equal(p.goalExact,true);});

test("spacing chain fixes the relation in both directions, independently of mapping follow",()=>{
 let p=resolve(engine,initialState());
 const edit=(key,value)=>p=command(engine,p,{type:"edit",key,value});
 const spacing=value=>p=command(engine,p,{type:"spacing",value});
 const follow=value=>p=command(engine,p,{type:"link",value});
 edit("v",100);assert.deepEqual([p.f,p.v,p.m,p.keep,p.s],[400,100,4,true,1]);
 edit("f",440);assert.deepEqual([p.f,p.v,p.keep],[440,110,true]);
 edit("m",5);assert.deepEqual([p.f,p.v,p.keep],[440,88,true]);
 follow(false);const s=p.s,b=p.b;edit("v",80);assert.deepEqual([p.f,p.v,p.keep,p.linked,p.s,p.b],[400,80,true,false,s,b]);
 spacing(false);edit("v",100);assert.deepEqual([p.f,p.v,p.keep],[400,100,false]);
 spacing(true);assert.deepEqual([p.f,p.v,p.keep],[400,80,true]);
});
test("direct mapping conflicts do not switch off a spacing lock or erase explicit mapping on unlock",()=>{
 let p=resolve(engine,initialState());
 p=command(engine,p,{type:"edit",key:"s",value:2});
 assert.deepEqual([p.f,p.v,p.keep,p.linked,p.s,p.goalExact],[350,87.5,true,true,2,false]);
 const b=p.b;
 p=command(engine,p,{type:"spacing",value:false});
 assert.deepEqual([p.f,p.v,p.keep,p.linked,p.s,p.b],[350,87.5,false,true,2,b]);
});
test("both linked values undo and redo as one edit; invalid reverse values preserve state",()=>{
 const w=createWorkbench(engine);assert.ok(w.dispatch({type:"edit",key:"v",value:100}));
 assert.deepEqual([w.current.f,w.current.v,w.current.keep],[400,100,true]);
 assert.ok(w.history(true));assert.deepEqual([w.current.f,w.current.v,w.current.keep],[350,87.5,true]);
 assert.ok(w.history(false));const prior=w.current;
 for(const value of [0,-1,1e-100,Number.MAX_VALUE]){assert.equal(w.dispatch({type:"edit",key:"v",value}),false);assert.equal(w.current,prior);}
 assert.ok(w.begin("v"));assert.ok(w.dispatch({type:"edit",key:"v",value:120},"v"));w.cancel("v");assert.equal(w.current,prior);
});

test("band crossing moves the companion, never the independent reference",()=>{
 let g={low:100,high:1000,anchor:350};
 g=editBand(g,"high",50);assert.equal(g.high,50);assert.ok(g.low<50);assert.equal(g.anchor,350);
 g=editBand(g,"low",2000);assert.equal(g.low,2000);assert.ok(g.high>2000);assert.equal(g.anchor,350);
 g=editBand(g,"high",.001);assert.equal(g.low,.001);assert.ok(g.high>g.low);
 assert.throws(()=>editBand(g,"high",-1));assert.throws(()=>editBand(g,"low",0));
});

test("restore validates first, commits only after render and rolls model/history/view back",()=>{
 let view="old",saves=0,failRender=false,rendered;
 const w=createWorkbench(engine,{limit:2,onCommit:()=>saves++,onRender:p=>{if(failRender){failRender=false;throw Error("render failed")}rendered=[p.v,view]}});
 w.dispatch({type:"edit",key:"v",value:100});w.dispatch({type:"edit",key:"v",value:110});w.history(true);
 const prior=w.current,saveCount=saves;
 const options={applyView:()=>{view="new"},rollbackView:()=>{view="old"}};
 assert.equal(w.restore({...initialState(),f:-1},options),false);assert.equal(view,"old");
 failRender=true;assert.equal(w.restore({...initialState(),f:800},options),false);
 assert.equal(w.current,prior);assert.equal(view,"old");assert.equal(saves,saveCount);assert.ok(w.canUndo&&w.canRedo);assert.deepEqual(rendered,[100,"old"]);
 assert.ok(w.restore(prior.model,options));assert.equal(view,"new");assert.equal(saves,saveCount+1);assert.ok(w.canRedo);
 assert.ok(w.history(false));assert.equal(w.current.v,110);
 assert.ok(w.restore({...initialState(),f:800},options));assert.equal(w.current.v,200);assert.equal(w.canRedo,false);
 assert.ok(w.history(true));assert.equal(w.current.v,110);
});

test("one-time legacy affine bandwidth migration is not a second processing model",()=>{
 const old={f:350,m:4,n:1,virtual:null,manual:null,follow:true};
 const model=migrate(old,engine);assert.equal(model.geometry.high,null);assert.equal(resolve(engine,model).high,16000);
 const w=createWorkbench(engine,{initial:model});assert.ok(w.dispatch({type:"edit",key:"b",value:-440}));
 assert.ok(w.adoptLegacyRate(8192));const h=w.current.high;assert.ok(h<4096&&h>4095);
 assert.equal(w.current.b,-440);assert.ok(w.adoptLegacyRate(48000));assert.equal(w.current.high,h);
 assert.ok(w.history(true));assert.equal(w.current.high,h);assert.equal(w.current.b,-262.5);
 const edited=command(engine,resolve(engine,model),{type:"edit",key:"high",value:16000});
 assert.equal(edited.model.geometry.high,16000);assert.equal(finalizeLegacyBand(edited.model,engine,8192),edited.model);
 assert.equal(initialState().geometry.high,16000);assert.ok(!("manual" in w.current.model));
});

test("FX values are independent mapping history and migrate with defaults",()=>{
 const w=createWorkbench(engine);const p=w.current;
 assert.ok(w.dispatch({type:"edit",key:"crusher",value:1}));
 assert.ok(w.dispatch({type:"edit",key:"rate",value:0}));
 assert.ok(w.dispatch({type:"edit",key:"bits",value:3}));
 assert.equal(w.current.geometry,p.geometry);assert.equal(w.current.rate,0);
 assert.equal(w.current.bits,3);assert.ok(w.history(true));assert.equal(w.current.bits,8);
 assert.equal(migrate(w.current.model,engine).effects.rate,0);
 const old={...p.model};delete old.effects;assert.equal(migrate(old,engine).effects.crusher,0);
 assert.equal(w.dispatch({type:"edit",key:"bits",value:1}),false);
});

test("semantic limits have one authority; theoretical band crosses without audio caps",()=>{
 for(const [k,[lo,hi]] of Object.entries(PARAMETER_DOMAINS)){assert.ok(validParameter(k,lo),k+" low");assert.ok(validParameter(k,hi),k+" high");assert.equal(validParameter(k,NaN),false);}
 assert.equal(validParameter("m",1.5),false);assert.equal(validParameter("mode",2.5),false);
 assert.equal(validParameter("v",Number.MIN_VALUE),true);assert.equal(validParameter("f",Number.MIN_VALUE),false);
 const g=editBand({low:100,high:1000,anchor:350},"low",Number.MAX_VALUE,{low:MIN_F_HZ,high:Number.MAX_VALUE});
 assert.equal(g.high,Number.MAX_VALUE);assert.ok(g.low<g.high);assert.equal(g.anchor,350);
 const h=editBand(g,"high",MIN_F_HZ);assert.equal(h.low,MIN_F_HZ);assert.ok(h.high>h.low);
 const w=createWorkbench(engine);const p=w.current;assert.equal(w.restore({...p.model,follow:"false"}),false);assert.equal(w.current,p);
 assert.equal(w.dispatch({type:"edit",key:"m",value:1.5}),false);assert.equal(w.current,p);
});
test("render rejection never commits a partial edit or corrupts history",()=>{
 let fail=false,saves=0;
 const w=createWorkbench(engine,{onRender:()=>{if(fail){fail=false;throw Error("render failed")}},onCommit:()=>saves++});
 const initial=w.current;fail=true;assert.equal(w.dispatch({type:"edit",key:"v",value:100}),false);assert.equal(w.current,initial);assert.equal(saves,0);assert.equal(w.canUndo,false);
 assert.ok(w.dispatch({type:"edit",key:"v",value:100}));const committed=w.current;
 fail=true;assert.equal(w.history(true),false);assert.equal(w.current,committed);assert.ok(w.canUndo);assert.equal(w.canRedo,false);assert.equal(saves,1);
 assert.ok(w.begin("v"));fail=true;assert.equal(w.dispatch({type:"edit",key:"v",value:120},"v"),false);assert.equal(w.current,committed);assert.equal(w.owner,"v");
 assert.ok(w.dispatch({type:"edit",key:"v",value:120},"v"));fail=true;assert.equal(w.end("v"),false);assert.equal(w.current,committed);assert.equal(w.owner,null);assert.equal(saves,1);
 assert.ok(w.history(true));assert.equal(w.current,initial);assert.ok(w.canRedo);
});

test("resolve reads one actual geometry, not endpoint duplicates or a zero-shift variant",()=>{
 const calls=[];
 const e={...engine,fw_v2_general_raw:(...args)=>{calls.push(["raw",args[0],args.at(-1)]);return engine.fw_v2_general_raw(...args)},fw_v2_anchor_before_shift:(...args)=>{calls.push(["J",args.at(-1)]);return engine.fw_v2_anchor_before_shift(...args)}};
 const model={...initialState(),geometry:{...initialState().geometry,u:.125}};
 const p=resolve(e,model);
 assert.deepEqual(calls,[["raw",350,.125],["J",.125]]);
 assert.equal(p.J,350);assert.equal(p.move,43.75);assert.equal(p.Q,393.75);
 assert.throws(()=>resolve(e,{...model,s:Number.MAX_VALUE}),RangeError);
});
test("FX-only edit does not revalidate geometry or recompute unchanged goal/linked reference",()=>{
 let calls=0;
 const e=Object.fromEntries(Object.entries({...engine,fw_v2_invert_reference:()=>440}).map(([key,fn])=>[key,(...args)=>{calls++;return fn(...args)}]));
 const w=createWorkbench(e);const initial=w.current;calls=0;
 assert.ok(w.dispatch({type:"edit",key:"bits",value:3}));assert.equal(calls,0);
 assert.equal(w.current.raw,initial.raw);assert.equal(w.current.sample,initial.sample);assert.equal(w.current.geometryArgs,initial.geometryArgs);
 assert.ok(w.dispatch({type:"edit",key:"carrierLink",value:1}));assert.equal(calls,1);assert.equal(w.current.effectiveCarrier,440);
 calls=0;assert.ok(w.dispatch({type:"edit",key:"carrier",value:880}));assert.equal(calls,0);assert.equal(w.current.effectiveCarrier,440);assert.equal(w.current.carrier,880);
 assert.ok(w.dispatch({type:"edit",key:"carrierLink",value:0}));assert.equal(calls,0);assert.equal(w.current.effectiveCarrier,880);
 assert.ok(w.history(true));assert.equal(w.current.effectiveCarrier,440);
});

test("rejected load is not excluded as current work and does not duplicate a durable record",()=>{
 const l=memory(),s=memory();let n=0;const make=()=>createWorkspaceStorage({local:()=>l,session:()=>s,id:()=>String(++n)});
 const bad={state:{f:-1}},good={state:{f:432}};
 make().save(bad);const w=make();assert.deepEqual(w.load(),bad);assert.equal(w.records().length,0);
 const count=l.length,latest=l.getItem("fw-v2-workspace:2:latest");
 assert.equal(w.rejectLoaded(),true);assert.equal(l.length,count);assert.equal(l.getItem("fw-v2-workspace:2:latest"),latest);
 assert.deepEqual(w.records().map(r=>r.data),[bad]);
 assert.ok(w.save(good));assert.deepEqual(w.records().map(r=>r.data),[bad]);
 const reopened=make();assert.deepEqual(reopened.load(),good);assert.deepEqual(reopened.records().map(r=>r.data),[bad]);
});
test("rejected legacy/session-only data uses the same recovery records without pointer mutation",()=>{
 const l=memory(),s=memory();let n=0,denied=false;const bad={state:{f:-1}};
 const make=()=>createWorkspaceStorage({local:()=>({...l,setItem(k,v){if(denied)throw Error("denied");l.setItem(k,v)}}),session:()=>s,id:()=>String(++n)});
 l.setItem("frequency-warp-v2-workbench:1",JSON.stringify(bad));
 let w=make();assert.deepEqual(w.load(),bad);denied=true;assert.equal(w.rejectLoaded(),false);assert.deepEqual(w.records().map(r=>r.data),[bad]);
 denied=false;w=make();assert.deepEqual(w.load(),bad);assert.equal(w.rejectLoaded(),true);assert.equal(l.getItem("fw-v2-workspace:2:latest"),null);
 const count=l.length;w=make();assert.deepEqual(w.load(),bad);assert.equal(w.rejectLoaded(),true);assert.equal(l.length,count);
 assert.ok(w.save({state:{f:440}}));assert.deepEqual(w.records().map(r=>r.data),[bad]);assert.equal(l.getItem("frequency-warp-v2-workbench:1"),JSON.stringify(bad));
});

test("move boundary uses actual finite candidate even when target or inverse overflows",()=>{
 // Affine fake follows the same finite-domain rules as the existing
 // transaction fixture. A tiny anchor makes requested u overflow.
 const initial={...initialState(),follow:false,geometry:{...initialState().geometry,anchor:1e-300}};
 const w=createWorkbench(engine,{initial});
 assert.ok(w.dispatch({type:"edit",key:"move",value:1e100}));
 const first=w.current.move;
 assert.ok(first>0&&first<1e100&&Number.isFinite(first));
 assert.equal(w.lastMoveOutcome.limited,true);
 assert.equal(w.lastMoveOutcome.applied,first);
 assert.ok(w.history(true));assert.equal(w.current.move,0);
 assert.ok(w.dispatch({type:"edit",key:"move",value:-1e100}));
 assert.ok(w.current.move<0&&Number.isFinite(w.current.move));
 assert.equal(w.lastMoveOutcome.limited,true);
 const stable=w.current.model;
 assert.ok(w.dispatch({type:"edit",key:"move",value:w.current.move}));
 assert.equal(w.current.model,stable);assert.equal(w.lastMoveOutcome.limited,false);
});

test("slope-only edit keeps an origin-crossing affine map a pitch ratio",()=>{
 const w=createWorkbench(engine);
 assert.ok(w.dispatch({type:"edit",key:"s",value:1.5}));
 assert.equal(w.current.b,0);
 for(const f of [24,72,350,1000])approx(w.current.raw(f),1.5*f);
 assert.ok(w.history(true));assert.equal(w.current.s,1);
 assert.ok(w.history(false));assert.equal(w.current.b,0);
 assert.ok(w.dispatch({type:"edit",key:"move",value:100}));
 const before=w.current.move;
 assert.ok(w.dispatch({type:"edit",key:"s",value:2}));
 assert.equal(w.current.move,before);
});

test("processing limits constrain every band edit and survive history and restoration",()=>{
 const w=createWorkbench(engine);
 assert.deepEqual(w.current.model.processingBounds,{low:MIN_F_HZ,high:24000});
 assert.ok(w.dispatch({type:"processing-bounds",low:100,high:1000}));
 assert.equal(w.current.low,100);assert.equal(w.current.high,1000);
 assert.ok(w.dispatch({type:"edit",key:"low",value:1}));assert.equal(w.current.low,100);
 assert.ok(w.dispatch({type:"edit",key:"high",value:5000}));assert.equal(w.current.high,1000);
 assert.ok(w.dispatch({type:"edit",key:"low",value:5000}));
 assert.ok(w.current.low<w.current.high&&w.current.high<=1000);
 assert.ok(w.dispatch({type:"edit",key:"high",value:1}));
 assert.ok(w.current.low>=100&&w.current.low<w.current.high);
 const saved=JSON.parse(JSON.stringify(w.current.model));
 assert.deepEqual(resolve(engine,migrate(saved,engine)).model,saved);
 assert.equal(w.dispatch({type:"processing-bounds",low:1000,high:100}),false);
 assert.deepEqual(w.current.model,saved);
 assert.ok(w.history(true));assert.ok(w.history(false));assert.deepEqual(w.current.model,saved);
 assert.ok(w.dispatch({type:"reset"}));assert.deepEqual(w.current.model.processingBounds,{low:100,high:1000});
 assert.ok(w.current.low>=100&&w.current.high<=1000);
 assert.ok(w.dispatch({type:"processing-bounds",low:MIN_F_HZ,high:null}));
 assert.ok(w.dispatch({type:"edit",key:"high",value:50000}));assert.equal(w.current.high,24000);
 const old=initialState();delete old.processingBounds;
 assert.deepEqual(migrate(old,engine).processingBounds,{low:MIN_F_HZ,high:24000});
});
test("full-range band follows both configured edges without replacing interior edits",()=>{
 const w=createWorkbench(engine);
 assert.deepEqual([w.current.low,w.current.high],[MIN_F_HZ,16000]);
 const bounds=(low,high)=>assert.ok(w.dispatch({type:"processing-bounds",low,high}));
 const edit=(key,value)=>assert.ok(w.dispatch({type:"edit",key,value}));
 edit("high",24000);bounds(100,1000);
 assert.deepEqual([w.current.low,w.current.high],[100,1000]);
 bounds(10,40000);
 assert.deepEqual([w.current.low,w.current.high],[10,40000]);
 edit("low",200);edit("high",800);
 bounds(20,30000);
 assert.deepEqual([w.current.low,w.current.high],[200,800]);
 assert.ok(w.dispatch({type:"reset"}));
 assert.deepEqual([w.current.low,w.current.high],[20,16000]);
 assert.ok(w.history(true));
 assert.deepEqual([w.current.low,w.current.high],[200,800]);
});
test("disjoint bounds retain a usable band and reject invalid limits",()=>{
 const w=createWorkbench(engine);
 assert.ok(w.dispatch({type:"processing-bounds",low:30000,high:40000}));
 assert.ok(w.current.low>=30000&&w.current.high>w.current.low&&Number.isFinite(w.current.high));
 for(const [low,high] of [[0,10],[10,10],[10,NaN],[10,Infinity],[10,undefined]])
  assert.equal(w.dispatch({type:"processing-bounds",low,high}),false);
 assert.ok(w.dispatch({type:"processing-bounds",low:1,high:10}));
 assert.equal(w.current.low,1);assert.equal(w.current.high,10);
});

test("legacy manual bands are fitted to the default processing limits",()=>{
 const original=initialState();
 const old={f:original.f,m:original.m,n:original.n,virtual:null,follow:false,manual:{s:1,geometry:{...original.geometry,high:48000}}};
 const restored=migrate(old,engine);
 assert.equal(restored.geometry.high,24000);
 assert.equal(resolve(engine,restored).high,24000);
});

test("legacy unrestricted bounds above the default ceiling remain recoverable",()=>{
 const original=initialState();
 const saved={...original,processingBounds:{low:30000,high:null},geometry:{...original.geometry,low:30000,high:60000}};
 const restored=migrate(saved,engine);
 assert.deepEqual(restored.processingBounds,{low:30000,high:60000});
 assert.equal(resolve(engine,restored).high,60000);
});
