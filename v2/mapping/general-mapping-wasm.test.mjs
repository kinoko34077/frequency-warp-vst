/** Independent moderate-range mathematical oracle for the actual WASM. */
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {mapFrequency} from "../../web-demo/mapping-oracle.test-helper.mjs";
const path=new URL("./target/wasm32-unknown-unknown/release/frequency_warp_v2_mapping.wasm",import.meta.url);
const shift=(y,r,q,u)=>{
 if(q===0)return y===0?0:y*Math.exp(Math.sign(y)*u);
 const z=Math.sign(y)*Math.pow(Math.abs(y)/r,q)+q*u;
 return Math.sign(z)*r*Math.pow(Math.abs(z),1/q);
};
const approx=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=1e-8*Math.max(1,Math.abs(b)),a+" != "+b);
test("actual WASM geometry agrees with independent signed coordinate and inversion oracle",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{});
 const wasm=instance.exports;
 for(const y of [-1000,-25,-.001,0,.001,25,1000])for(const q of [0,.125,.5,1])for(const u of [-2,-.3,0,.7,2])approx(wasm.fw_v2_signed_shift(y,100,q,u),shift(y,100,q,u));
 for(const mode of [0,1,2,3])for(const p of [0,.5,1])for(const a of [0,.25,.5,1])for(const slope of [-2,0,1,2])for(const q of [0,.5,1])for(const u of [-1,0,1]){
  const name=["fold-h","blend","fold-l","reciprocal"][mode],low=100,high=1000,anchor=350,base=mapFrequency(anchor,low,high,p,a,name);
  for(const f of [100,200,350,600,1000]){
   const i=mapFrequency(f,low,high,p,a,name),y=base+slope*(i-base),expected=shift(y,anchor,q,u);
   const actual=wasm.fw_v2_general_raw(f,low,high,p,a,mode,anchor,slope,q,u);
   // At signed zero, q<1 has an unbounded coordinate derivative.
   // Propagate a conservative roundoff envelope from the upstream map
   // and affine cancellation through the monotone signed shift instead
   // of loosening every output comparison.
   const dy=64*Number.EPSILON*Math.max(1,Math.abs(base),Math.abs(i),Math.abs(slope*(i-base)))*(1+Math.abs(slope));
   if(q>0&&q<1&&Math.abs(y)<=dy){
    const lo=shift(y-dy,anchor,q,u),hi=shift(y+dy,anchor,q,u);
    const tol=1e-8*Math.max(1,Math.abs(lo),Math.abs(hi));
    assert.ok(Number.isFinite(actual)&&actual>=lo-tol&&actual<=hi+tol,JSON.stringify({f,p,a,mode,slope,q,u,y,actual,lo,hi}));
   }else{
    try{approx(actual,expected);}catch(e){throw new Error(JSON.stringify({f,p,a,mode,slope,q,u,y,actual,expected}),{cause:e});}
   }
  }
 }
 approx(wasm.fw_v2_signed_shift(0,350,.5,-1),-87.5);
 assert.ok(Number.isNaN(wasm.fw_v2_general_raw(10,100,1000,.5,0,0,350,1,1,0)));
 assert.ok(Number.isNaN(wasm.fw_v2_signed_shift(1,0,.5,1)));
});

test("actual core WASM uses shared geometry and signed phase in 128-frame PCM blocks",async()=>{
 const path=new URL("../../core/target/wasm32-unknown-unknown/release/frequency_warp_core.wasm",import.meta.url);
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}), w=instance.exports,rate=8192,frames=128;
 const args=(shift,reflection)=>[20,3000,1,0,3,512,1,1,shift,1,reflection,0];
 const process=(config,tones=[[512,.25]],invalid=false,model=0)=>{
  const stream=w.warp_stream_create_v2(rate,2,0,...config);
  assert.ok(stream);assert.equal(w.warp_stream_set_v2_engine(stream,model),0);
  const src=w.warp_alloc_f32(2*frames),dst=w.warp_alloc_f32(2*frames);
  assert.ok(src&&dst);const left=[],right=[],reference=[];
  try{
   assert.equal(w.warp_stream_latency(stream),1023);
   if(invalid)assert.equal(w.warp_stream_set_v2(stream,...args(.25,2)),-2);
   for(let block=0;block<64;block++){
    const input=new Float32Array(w.memory.buffer,src,2*frames);
    for(let i=0;i<frames;i++){
     let l=0,r=0;
     for(const [frequency,amplitude] of tones){
      const phase=2*Math.PI*frequency*(block*frames+i)/rate;
      l+=amplitude*Math.cos(phase);r+=amplitude*Math.cos(phase+Math.PI/2);
     }
     input[i]=l;input[frames+i]=r;
     reference.push(input[i]);
    }
    assert.equal(w.warp_stream_process(stream,src,dst,frames),0);
    const output=new Float32Array(w.memory.buffer,dst,2*frames);
    left.push(...output.subarray(0,frames));right.push(...output.subarray(frames));
   }
   assert.ok(left.every(Number.isFinite)&&right.every(Number.isFinite));
   return {left,right,reference};
  }finally{
   w.warp_free_f32(src,2*frames);w.warp_free_f32(dst,2*frames);w.warp_stream_free(stream);
  }
 };
 const component=(x,f)=>{
  let r=0,i=0;
  for(let k=4096;k<8192;k++){
   const phase=2*Math.PI*f*(k-4096)/rate;
   r+=x[k]*Math.cos(phase);i-=x[k]*Math.sin(phase);
  }
  return [r/2048,i/2048];
 };
 for(const [shift,f,sign] of [[.25,640,1],[-1.5,256,-1]]){
  const {left,right}=process(args(shift,1));
  const [lr,li]=component(left,f),[rr,ri]=component(right,f);
  const l=Math.hypot(lr,li),r=Math.hypot(rr,ri),relative=(lr*ri-li*rr)/(l*r);
  const old=Math.hypot(...component(left,512));
  assert.ok(l>.2&&l<.3&&r>.2&&r<.3&&sign*relative>.95&&old<.01,
   JSON.stringify({shift,f,l,r,relative,old}));
  console.log("v2 PCM",JSON.stringify({shift,f,l,r,relative,old}));
 }
 assert.ok(Math.hypot(...component(process(args(-1.5,0)).left,256))<.001);
 assert.ok(process(args(8,1)).left.slice(4096).every(x=>Math.abs(x)<.001));
 for(const [shift,f,sign] of [[.25,640,1],[-1.5,256,-1]]){const {left,right}=process(args(shift,1),[[512,.25]],false,1);const [lr,li]=component(left,f),[rr,ri]=component(right,f),l=Math.hypot(lr,li),r=Math.hypot(rr,ri),relative=(lr*ri-li*rr)/(l*r);assert.ok(l>.2&&l<.3&&r>.2&&r<.3&&sign*relative>.95,JSON.stringify({model:1,shift,f,l,r,relative}));console.log("v2 B STFT",JSON.stringify({shift,f,l,r,relative}));}
 // Valid logical bounds beyond Nyquist retain the actual transform;
 // an empty physical band has the documented outside pass/kill result.
 const wide=[100,100000,1,0,3,200000,1,1,128/200000,1,1,0];
 for(const model of [0,1]){
  const {left}=process(wide,[[512,.25]],false,model);
  assert.ok(Math.hypot(...component(left,640))>.2);
  const outside=[5000,8000,1,0,3,350,1,1,0,1,1,0];
  assert.ok(Math.hypot(...component(process(outside,[[512,.25]],false,model).left,512))>.2);
  const killed=[...outside];killed[9]=0;
  assert.ok(Math.hypot(...component(process(killed,[[512,.25]],false,model).left,512))<.001);
 }
 // Pure pitch through the exact origin: no additive offset. A low
 // fundamental and its third harmonic must retain the same frequency ratio.
 // Both expected targets are analytical, not FFT-bin-rounded.
 for(const slope of [.75,1.25]){
  const config=[.001,3000,1,0,3,512,slope,1,slope-1,0,1,0];
  for(const model of [0,1]){
   const tones=[[24,.18],[72,.12]],{left,right}=process(config,tones,false,model);
   for(const [f,amplitude] of tones){
    const target=f*slope,[lr,li]=component(left,target),[rr,ri]=component(right,target);
    const l=Math.hypot(lr,li),r=Math.hypot(rr,ri),relative=(lr*ri-li*rr)/(l*r);
    console.log("origin pitch PCM",JSON.stringify({model,slope,f,target,l,r,relative}));
    assert.ok(Math.abs(l-amplitude)<.035&&Math.abs(r-amplitude)<.035&&relative>.90,JSON.stringify({model,slope,f,target,l,r,relative}));
   }
  }
 }
 const {left,reference}=process(args(0,1),[[512,.25]],true,1);
 assert.deepEqual(left.slice(1023),reference.slice(0,left.length-1023));
 // Non-affine, two simultaneous off-grid output partials. Expected targets
 // are computed from the independent oracle, not measured peaks or DSP output.
 const low=20,high=3000,p=.5,a=.25,anchor=512,slope=1.3,q=.5,u=.2;
 const tones=[[512,.18],[768,.12]],config=[low,high,p,a,3,anchor,slope,q,u,1,1,0];
 const nonlinear=process(config,tones);
 const base=mapFrequency(anchor,low,high,p,a,"reciprocal");
 for(const [f,amplitude] of tones){
  const y=base+slope*(mapFrequency(f,low,high,p,a,"reciprocal")-base),target=shift(y,anchor,q,u);
  const measured=Math.hypot(...component(nonlinear.left,target));
  const original=Math.hypot(...component(nonlinear.left,f));
  assert.ok(Math.abs(measured-amplitude)<.015&&original<.01,JSON.stringify({f,target,measured,amplitude,original}));
  console.log("v2 nonlinear PCM",JSON.stringify({f,target,measured,amplitude,original}));
 }
});

test("actual core WASM snapshot rejection preserves ongoing PCM",async()=>{
 const path=new URL("../../core/target/wasm32-unknown-unknown/release/frequency_warp_core.wasm",import.meta.url);
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports,rate=8192,frames=128;
 const g=[20,3000,1,0,3,512,1,1,.25,1,1,0];
 const a=w.warp_stream_create_v2(rate,1,0,...g),b=w.warp_stream_create_v2(rate,1,0,...g);
 const src=w.warp_alloc_f32(frames),dst=w.warp_alloc_f32(frames);
 assert.ok(a&&b&&src&&dst);
 try{
  for(const p of [a,b])assert.equal(w.warp_stream_set_v2_snapshot(p,...g,0,1,128,8,3333),0);
  for(let block=0;block<48;block++){
   if(block===24){
    const other=[...g];other[8]=-.25;
    assert.equal(w.warp_stream_set_v2_snapshot(a,...other,1,0,350,1,4000),-2);
    assert.equal(w.warp_stream_set_v2_snapshot(a,...other,1,0,350,8,NaN),-2);
    assert.equal(w.warp_stream_set_affine_v2_snapshot(a,1,-128,1,0,350,1,4000),-2);
   }
   const input=new Float32Array(w.memory.buffer,src,frames);
   for(let i=0;i<frames;i++)input[i]=.4*Math.cos(2*Math.PI*512*(block*frames+i)/rate);
   assert.equal(w.warp_stream_process(a,src,dst,frames),0);
   const first=Array.from(new Float32Array(w.memory.buffer,dst,frames));
   assert.equal(w.warp_stream_process(b,src,dst,frames),0);
   assert.deepEqual(Array.from(new Float32Array(w.memory.buffer,dst,frames)),first);
  }
 }finally{w.warp_free_f32(src,frames);w.warp_free_f32(dst,frames);w.warp_stream_free(a);w.warp_stream_free(b);}
});
test("actual WASM inverse signed shift preserves the requested anchor target",async()=>{
 const path=new URL("./target/wasm32-unknown-unknown/release/frequency_warp_v2_mapping.wasm",import.meta.url);
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 for(const q of [0,1e-12,.1,.5,1])for(const y of [-512,-25,0,25,512])for(const target of [-640,-30,0,30,640]){
  const u=w.fw_v2_shift_for_target(y,target,350,q);
  if(q===0&&y!==target&&(y===0||target===0||Math.sign(y)!==Math.sign(target))){assert.ok(Number.isNaN(u));continue}
  // A near-log sign crossing may be numerically ill-conditioned. For the
  // editable precision range test actual invertibility, not huge q^-1
  // coordinates whose increments cannot be represented.
  if(q===1e-12&&Math.sign(y)!==Math.sign(target))continue;
  approx(w.fw_v2_signed_shift(y,350,q,u),target);
 }
});

test("signed goal ABI preserves historical u32 positive domain without wrap",async()=>{const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;for(const n of [-4294967295,-2,0,1,4294967295]){assert.equal(w.fw_v2_goal_offset(350,87.5,4,n),(n-4)*87.5);approx(w.fw_v2_goal_target(350,87.5,4,n,350),n*87.5);}for(const n of [NaN,.5,4294967296,-4294967296])assert.ok(Number.isNaN(w.fw_v2_goal_offset(350,87.5,4,n)));});
test("graph reflection uses the same signed crossing and actual fold gain",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const g=(f,kind,amount=1,decay=0)=>w.fw_v2_general_reflection(f,100,1000,1,0,3,350,1,1,-1,amount,decay,kind);
 approx(g(200,0),150);approx(g(200,1,.5),.5);approx(g(400,0),0);approx(g(400,1,0),1);
 const fold=(f,kind)=>w.fw_v2_general_reflection(f,100,1000,1,.5,0,350,1,1,0,.25,0,kind);
 assert.ok(fold(900,0)>0);approx(fold(900,1),.25);approx(fold(200,0),0);
});

test("logical band above Nyquist and external reference do not prevent audio initialization",async()=>{
 const core=new URL("../../core/target/wasm32-unknown-unknown/release/frequency_warp_core.wasm",import.meta.url);
 const {instance}=await WebAssembly.instantiate(await readFile(core),{}),w=instance.exports;
 for(const [rate,low,high,anchor] of [[44100,100,30000,20],[48000,100,30000,40000],[8192,5000,8000,350]]){
  const args=[low,high,1,0,3,anchor,1,1,0,1,1,0],p=w.warp_stream_create_v2(rate,1,0,...args);
  assert.ok(p,JSON.stringify({rate,low,high,anchor}));try{
   assert.equal(w.warp_stream_v2_high(p),Math.min(high,rate/2));
   assert.equal(w.warp_stream_set_v2(p,...args),0);
  }finally{w.warp_stream_free(p)}
 }
 const {instance:m}=await WebAssembly.instantiate(await readFile(path),{}),g=m.exports;
 approx(g.fw_v2_general_raw(1200,100,1000,1,1,1,1200,2,1,0),300);
 approx(g.fw_v2_general_raw(500,100,1000,1,1,1,1200,2,1,0),900);
});

test("unified persisted geometry and legacy migration use actual WASM",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const {initialState,resolve,command,migrate,finalizeLegacyBand}=await import("../web/workbench-model.mjs");
 const old={f:350,m:4,n:1,virtual:null,manual:null,follow:true};
 let p=resolve(w,migrate(old,w));assert.equal(p.model.geometry.high,null);
 approx(p.target(350),87.5);approx(p.target(700),437.5);
 const fixed=finalizeLegacyBand(p.model,w,8192);assert.ok(fixed.geometry.high<4096);assert.equal(finalizeLegacyBand(fixed,w,48000),fixed);
 p=resolve(w,initialState());p=command(w,p,{type:"edit",key:"a",value:.5});p=command(w,p,{type:"edit",key:"high",value:2000});
 const g=p.model.geometry,s=p.s;
 p=command(w,p,{type:"edit",key:"n",value:1});assert.deepEqual(p.model.geometry,g);assert.equal(p.s,s);assert.equal(p.goalState,"unverified");
 const snapshot=JSON.parse(JSON.stringify(p.model));assert.deepEqual(migrate(snapshot,w),p.model);
 const legacy={...old,manual:{s:p.s,geometry:p.model.geometry}};
 const migrated=resolve(w,migrate(legacy,w));for(const f of [100,350,700,1500])approx(migrated.raw(f),p.raw(f));
 p=command(w,p,{type:"edit",key:"Q",value:p.Q+100});approx(p.Q,migrated.Q+100);
 assert.ok(!("manual" in p.model)&&!("b" in p.model)&&!("Q" in p.model));
});

test("unified affine specialization avoids cancellation for representable tiny targets",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const {initialState,resolve,command}=await import("../web/workbench-model.mjs");
 let p=resolve(w,initialState());p=command(w,p,{type:"spacing",value:false});p=command(w,p,{type:"edit",key:"v",value:1e-20});
 assert.equal(p.b,0);assert.ok(p.goalExact);assert.ok(Math.abs(p.raw(350)/4e-20-1)<1e-12);
});

test("native prepared batch separates signed theory, reflection and physical boundaries",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const {evaluateGeometry,POINT_KIND:K}=await import("../web/workbench-model.mjs");
 const args=[100,3000,1,0,3,350,1,1,-1,1,1,0];
 const freqs=[0,50,100,350,512,3000,4096,5000];
 const p=evaluateGeometry(w,args,freqs,8192),theory=evaluateGeometry(w,args,freqs);
 assert.deepEqual(p.map(x=>x.kind),[K.pass,K.pass,K.mapped,K.dc,K.mapped,K.mapped,K.pass,K.absent]);
 approx(p[2].raw,-250);approx(p[2].output,250);approx(p[2].distance,250);approx(p[2].physicalGain,1);
 assert.ok(Number.isNaN(p[7].output)&&Number.isNaN(theory[4].output));assert.equal(p[7].y,5000);assert.equal(theory[7].y,5000);
 const suppressed=evaluateGeometry(w,[...args.slice(0,10),0,0],[100],8192);assert.equal(suppressed[0].kind,K.suppressed);assert.ok(Number.isNaN(suppressed[0].output));
 const shifted=[...args];shifted[8]=20;assert.equal(evaluateGeometry(w,shifted,[512],8192)[0].kind,K.nyquist);
 const killed=[...args];killed[9]=0;assert.equal(evaluateGeometry(w,killed,[50],8192)[0].kind,K.kill);
 // Switching the cached specification cannot reuse stale geometry.
 approx(evaluateGeometry(w,args,[512])[0].raw,162);
 approx(w.fw_v2_general_raw(512,...args.slice(0,9)),162);
 const many=Array.from({length:1000},(_,i)=>100+i);
 const points=evaluateGeometry(w,args,many);
 for(let i=0;i<many.length;i++)approx(points[i].raw,w.fw_v2_general_raw(many[i],...args.slice(0,9)));
 assert.equal(w.fw_v2_batch_evaluate(2000,...args,0),-1);
});

test("one reference displacement across positive shift curvatures and logarithmic boundary",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const {initialState,resolve,command}=await import("../web/workbench-model.mjs");
 for(const q of [1,.5,.1,.01,.001]){
  let p=resolve(w,initialState());p=command(w,p,{type:"edit",key:"q",value:q});
  for(const value of [-700,500,0]){
   p=command(w,p,{type:"edit",key:"move",value});
   approx(p.move,value);approx(p.Q,p.J+value);assert.equal(p.q,q);
  }
  assert.ok(!("move" in p.model)&&!("Q" in p.model));
  p=command(w,p,{type:"edit",key:"move",value:-700});p=command(w,p,{type:"edit",key:"q",value:.5});approx(p.move,-700);
 }
 let p=resolve(w,initialState());p=command(w,p,{type:"edit",key:"q",value:0});
 p=command(w,p,{type:"edit",key:"move",value:-700});
 assert.ok(p.Q>=0&&p.Q<1e-100);assert.equal(p.q,0);
});

test("actual WASM accepts finite affine coefficients without a finite intermediate step",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const f=1e308,v=1e308;
 assert.equal(w.fw_v2_goal_slope(f,v,2,1),2);
 assert.equal(w.fw_v2_goal_offset(f,v,2,1),-1e308);
 assert.equal(w.fw_v2_goal_target(f,v,2,1,f),1e308);
 assert.ok(Number.isNaN(w.fw_v2_goal_target(f,v,2,1,Number.MAX_VALUE)));
 assert.equal(w.fw_v2_goal_slope(f,v,2,2),2);
 assert.equal(w.fw_v2_goal_offset(f,v,2,2),0);
 assert.equal(w.fw_v2_goal_target(f,v,2,2,1e307),2e307);
 assert.ok(Number.isNaN(w.fw_v2_goal_target(f,v,2,2,f)));
});

test("finite extreme and adjacent inversion bands use the actual shared WASM geometry",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const low=.001,high=Number.MAX_VALUE,f=1e155;
 for(const p of [0,1]){
  const expected=p===0?(high/f)*low:high-f+low;
  for(const mode of [0,1,2,3]){
   const raw=(x,a)=>w.fw_v2_general_raw(x,low,high,p,a,mode,low,1,1,0);
   assert.equal(raw(low,1),high);assert.equal(raw(high,1),low);
   assert.ok(Math.abs(raw(f,1)/expected-1)<5e-13);
   for(const a of [.25,.5,.75]){const y=raw(f,a);assert.ok(Number.isFinite(y)&&y>=low&&y<=high);}
  }
  const center=w.fw_v2_invert_reference(low,high,p,.5,3);
  const expectedCenter=p===0?Math.sqrt(low)*Math.sqrt(high):high*.5;
  assert.ok(Math.abs(center/expectedCenter-1)<5e-13);
 }
});

test("actual WASM middle power inversion shares the finite-band distance and log limit",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const l=.001,h=Number.MAX_VALUE;
 for(const p of [Number.MIN_VALUE,1e-300,1e-12,.125,.25,.5,.9,1-Number.EPSILON]){
  for(const mode of [0,1,2,3]){
   const raw=(f,a)=>w.fw_v2_general_raw(f,l,h,p,a,mode,l,1,1,0);
   assert.equal(raw(l,1),h);assert.equal(raw(h,1),l);
   for(const f of [l,1,1e100,1e155,h*.25,h*.99,h])for(const a of [.25,.5,.75,1]){
    const y=raw(f,a);assert.ok(Number.isFinite(y)&&y>=l&&y<=h,JSON.stringify({p,f,a,mode,y}));
   }
   if(p<=1e-300)assert.ok(Math.abs(raw(1e155,1)/((h/1e155)*l)-1)<5e-12);
  }
 }
 for(const f of [h*.25,h*.99]){
  const expected=(Math.sqrt(l)+(h-f)/(Math.sqrt(h)+Math.sqrt(f)))**2;
  const y=w.fw_v2_general_raw(f,l,h,.5,1,3,l,1,1,0);
  assert.ok(Math.abs(y/expected-1)<5e-12);
 }
});

test("actual WASM rejects nonfinite interior extrema even if both endpoints are finite",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 for(const [mode,p,center] of [[3,1,50.5],[1,0,10]]){
  const raw=(f,s)=>w.fw_v2_general_raw(f,1,100,p,.5,mode,1,s,1,0);
  assert.ok(Number.isNaN(raw(1,1e307)));
  assert.ok(Number.isNaN(raw(100,1e307)));
  for(const f of [1,center,100])assert.ok(Number.isFinite(raw(f,1e305)));
 }
});

test("prepared critical frequency is the same turning point used by batch geometry",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const args=[1,100,1,.5,3,1,1,1,0];
 const f=w.fw_v2_critical_frequency(...args);
 assert.ok(Math.abs(f-50.5)<1e-12);
 assert.ok(w.fw_v2_general_raw(f,...args)>w.fw_v2_general_raw(1,...args));
 assert.ok(Number.isNaN(w.fw_v2_critical_frequency(1,100,1,0,3,1,1,1,0)));
});

test("native level boundary seeds preserve adjacent input values around DC and both Nyquist crossings",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const ptr=w.fw_v2_batch_buffer(2),args=[100,1000,1,0,3,350,1,1,-1];
 const count=w.fw_v2_level_boundaries(0,100,1000,...args);
 assert.equal(count,3);
 const points=Array.from(new Float64Array(w.memory.buffer,ptr,count));
 assert.equal(points[1],350);
 assert.ok(w.fw_v2_general_raw(points[0],...args)<0);
 assert.ok(w.fw_v2_general_raw(points[2],...args)>0);
 const curved=[1,100,1,.5,3,1,1,1,0];
 const n=w.fw_v2_level_boundaries(30,1,100,...curved);
 const roots=Array.from(new Float64Array(w.memory.buffer,ptr,n));
 for(const x of [(101-Math.sqrt(6601))/2,(101+Math.sqrt(6601))/2])assert.ok(roots.some(f=>Math.abs(f-x)<1e-10));
 assert.equal(w.fw_v2_level_boundaries(0,500,1000,...args),0);
});

test("slope reference and inverse reuse prepared nonlinear geometry",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 for(const mode of [0,1,2,3])for(const q of [0,.5,1]){
  const args=[100,1000,.5,.4,mode,1200,.5,q,.125];
  const b=w.fw_v2_slope_reference(...args);assert.ok(Number.isFinite(b));
  const next=args.slice();next[6]=.75;
  const target=w.fw_v2_general_raw(b,...next),s=w.fw_v2_slope_for_target(b,target,...args);
  assert.ok(Math.abs(s-.75)<1e-10,JSON.stringify({mode,q,b,target,s}));
 }
 const constant=[100,1000,1,.5,1,550,1,1,0];
 assert.ok(Number.isNaN(w.fw_v2_slope_reference(...constant)));
 assert.ok(Number.isNaN(w.fw_v2_slope_for_target(100,200,...constant)));
});

test("origin-crossing slope edit preserves ratios in the actual WASM geometry",async()=>{
 const {instance}=await WebAssembly.instantiate(await readFile(path),{}),w=instance.exports;
 const {initialState,resolve,command}=await import("../web/workbench-model.mjs");
 for(const s of [.5,.75,1.25,2]){
  let p=resolve(w,initialState());
  p=command(w,p,{type:"edit",key:"s",value:s});
  assert.equal(p.b,0);
  for(const f of [0.001,24,72,350,1000])approx(p.raw(f),s*f);
  p=command(w,p,{type:"edit",key:"s",value:1});
  assert.equal(p.b,0);approx(p.raw(24),24);
 }
});
