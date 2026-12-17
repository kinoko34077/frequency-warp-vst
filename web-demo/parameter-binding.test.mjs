import {test} from "node:test";
import assert from "node:assert/strict";
import {UNIT_REGISTRY, defineParameter, snappedValue, createParameterBinding, stepParameterValue, extendFrequencySpan, validFrequencySpan, createUnitAwareRail} from "./parameter-binding.mjs";

const logRail = Object.freeze({
  toPosition:hz=>Math.log2(hz/20)/Math.log2(20000/20),
  fromPosition:p=>20*2**(p*Math.log2(20000/20))
});
const lineRail=(min,max)=>({toPosition:v=>(v-min)/(max-min),fromPosition:p=>min+p*(max-min)});
const pitch=()=>defineParameter({id:"fundamental",min:20,max:20000,defaultValue:440,
  units:["hz","note","percent"],rail:logRail,digits:5,
  snap:{mode:"step",unit:"note",step:1,thresholdPx:8}});

test("unit registry, typed per-parameter allowed units, and invalid declarations",()=>{
  assert.equal(UNIT_REGISTRY.note.dimension,"frequency");
  assert.equal(UNIT_REGISTRY.percent.requiresRail,true);
  assert.deepEqual(pitch().units,["hz","note","percent"]);
  assert.throws(()=>defineParameter({id:"invert",min:0,max:1,defaultValue:0.5,
    units:["hz"],rail:lineRail(0,1)}),RangeError);
  assert.throws(()=>defineParameter({id:"low",min:20,max:20000,defaultValue:100,
    units:["hz","percent"]}),RangeError);
  assert.throws(()=>defineParameter({id:"low",min:20000,max:20,defaultValue:100,
    units:["hz"],rail:logRail}),RangeError);
  assert.throws(()=>defineParameter({id:"fundamental",min:20,max:20000,defaultValue:100,
    units:["hz","note"],rail:logRail,snap:{mode:"step",unit:"cents",step:1}}),RangeError);
});

test("switching views does not change the canonical value or emit DSP callbacks",()=>{
  const changes=[];
  const p=createParameterBinding(pitch(),{initialValue:443.123456789,onChange:e=>changes.push(e)});
  const initial=p.value;
  assert.equal(p.selectUnit("note"),"note");
  assert.match(p.display(),/^[A-G]/);
  p.selectUnit("percent");
  assert.ok(Math.abs(p.display()-100*logRail.toPosition(initial))<.00001);
  p.selectUnit("hz");
  assert.equal(p.value,initial);
  assert.equal(changes.length,0);
  assert.throws(()=>p.selectUnit("cents"),RangeError);
});

test("nonlinear rail percentage uses actual transfer, not percentage of Hz",()=>{
  const p=createParameterBinding(pitch(),{initialUnit:"percent"});
  p.setView("50%");
  assert.ok(Math.abs(p.value-Math.sqrt(20*20000))<1e-8);
  assert.equal(p.display(),50);
  assert.throws(()=>p.setView("101%"),RangeError);
  assert.throws(()=>p.setView(""),RangeError);
});

test("0-Hz pivot is valid canonically but incompatible with note formatting",()=>{
  const zeroRail={toPosition:v=>v===0?0:0.1+0.9*Math.log(v/.001)/Math.log(20000/.001),
    fromPosition:t=>t===0?0:.001*(20000/.001)**((t-.1)/.9)};
  const desc=defineParameter({id:"axis-pivot",min:0,max:20000,defaultValue:0,
    units:["hz","note","percent"],rail:zeroRail});
  const p=createParameterBinding(desc);
  assert.equal(p.value,0);
  assert.throws(()=>{p.selectUnit("note");p.display();},RangeError);
  assert.equal(p.value,0);
  p.selectUnit("hz");
  assert.equal(p.display(),0);
  assert.throws(()=>p.setView("xyz",{unit:"note",overflow:"reject"}),RangeError);
});

test("note+cents parses without rounding canonical state; overflow is explicit",()=>{
  const p=createParameterBinding(pitch());
  p.setView("A4+25c",{unit:"note"});
  const expected=440*2**(25/1200);
  assert.ok(Math.abs(p.value-expected)<1e-10);
  p.setView("200000 Hz",{overflow:"clamp"});
  assert.equal(p.value,20000);
  assert.throws(()=>p.setView("200000",{overflow:"reject"}),RangeError);
  assert.equal(p.value,20000);
  assert.throws(()=>p.setView("xyz"),RangeError);
  assert.equal(p.value,20000);
});

test("snap selects closest actual rail-pixel semitone, not a numeric Hz interval",()=>{
  const desc=pitch();
  const near=440*2**(5/1200); // 5 cents away
  assert.equal(snappedValue(desc,near,{railPixels:350}),440);
  assert.equal(snappedValue(desc,near,{railPixels:100000}),near);
  assert.equal(snappedValue(desc,near,{origin:"typed",railPixels:350}),near);
  assert.throws(()=>snappedValue(desc,near,{railPixels:0}),RangeError);
  const events=[];
  const p=createParameterBinding(desc,{onChange:e=>events.push(e)});
  p.setCanonical(near,{origin:"slider",snap:true,railPixels:350});
  assert.equal(p.value,440);
  assert.equal(events.length,0); // same canonical as initial default
  p.setCanonical(near,{origin:"typed"});
  assert.equal(p.value,near);
  assert.equal(events.length,1);
  assert.equal(events[0].origin,"typed");
});

test("target snap, linked silent derivation, reset and single user transaction",()=>{
  const desc=defineParameter({id:"axis-slope",min:-4,max:4,defaultValue:1,
    units:["ratio","percent"],rail:lineRail(-4,4),
    snap:{mode:"targets",unit:"ratio",targets:[-1,0,1],thresholdPx:10}});
  const ev=[];
  const p=createParameterBinding(desc,{onChange:e=>ev.push(e)});
  p.setPosition((.03+4)/8,{railPixels:350});
  assert.equal(p.value,0);
  assert.equal(ev.length,1);
  p.setCanonical(1.2,{notify:false});
  assert.equal(ev.length,1);
  p.reset();
  assert.equal(p.value,1);
  assert.equal(ev.length,2);
  assert.equal(p.display(),1);
});

test("ratio/semitones/cents and display rounding preserve canonical state",()=>{
  const desc=defineParameter({id:"pitch-ratio",min:.25,max:4,defaultValue:1,
    units:["ratio","semitones","cents","percent"],rail:{
      toPosition:v=>Math.log2(v/.25)/4,
      fromPosition:t=>.25*2**(4*t)
    }});
  const p=createParameterBinding(desc);
  p.setView("700",{unit:"cents"});
  assert.ok(Math.abs(p.value-2**(7/12))<1e-12);
  p.selectUnit("semitones");
  assert.equal(p.display(),7);
  const v=p.value;
  p.selectUnit("ratio");p.display(2);
  assert.equal(p.value,v);
});

test("reentrant user callbacks fail rather than recursively rescheduling",()=>{
  let binding;
  binding=createParameterBinding(pitch(),{onChange:()=>binding.setCanonical(660)});
  assert.throws(()=>binding.setCanonical(442),/reentrant/);
  assert.equal(binding.value,442);
});

test("Wet M3 fraction: typed precision, invalid retention, coarse proxy and silent reset",()=>{
  const events=[];
  const descriptor=defineParameter({id:"wet",min:0,max:1,defaultValue:1,
    units:["percent"],rail:lineRail(0,1),digits:3});
  const wet=createParameterBinding(descriptor,{onChange:e=>events.push(e)});
  wet.setView("12.345",{unit:"percent",notify:false});
  assert.ok(Math.abs(wet.value-.12345)<1e-12);
  assert.equal(wet.display(),12.345);
  const before=wet.value;
  for(const text of ["","oops","NaN"]){
    assert.throws(()=>wet.setView(text,{unit:"percent",notify:false}));
    assert.equal(wet.value,before);
  }
  assert.throws(()=>wet.setView("101",{unit:"percent",notify:false}));
  assert.equal(wet.value,before);
  for(const [pos,display] of [[0,0],[.5,50],[1,100]]){
    wet.setPosition(pos,{snap:false,notify:false});
    assert.equal(wet.value,pos);
    assert.equal(wet.display(),display);
  }
  wet.setCanonical(.12345,{notify:false});
  assert.equal(wet.value,.12345);
  wet.reset({notify:false});
  assert.equal(wet.value,1);
  assert.equal(events.length,0,"silent A/B and reset cause no second DSP callback");
});

test("A reverb M3: 0.001% typed step independent of 1% gesture proxy",()=>{
  const descriptor=defineParameter({id:"a-reverb",min:0,max:1,defaultValue:0,
    units:["percent"],rail:lineRail(0,1),digits:3});
  const notifications=[];
  const p=createParameterBinding(descriptor,{onChange:event=>notifications.push(event)});
  p.setView("33.333",{unit:"percent",notify:false});
  assert.ok(Math.abs(p.value-.33333)<1e-12);
  assert.equal(p.display(),33.333);
  assert.equal(Math.round(p.value*100),33,"coarse slider is only a projection");
  for(const bad of ["","bad","NaN"]){
    assert.throws(()=>p.setView(bad,{notify:false}),RangeError);
    assert.ok(Math.abs(p.value-.33333)<1e-12);
  }
  p.setPosition(.75,{notify:false,snap:false});
  assert.equal(p.value,.75);
  p.setCanonical(.33333,{notify:false}); // frozen A/B direct owner restore
  assert.equal(p.display(),33.333);
  p.reset({notify:false});
  assert.equal(p.value,0);
  assert.deepEqual(notifications,[]);
});

test("reflection synthesis gain M3: 0.001% typing, whole-percent thumb, A/B and reset",()=>{
  const changes=[];
  const p=createParameterBinding(defineParameter({
    id:"zero-reflect",min:0,max:1,defaultValue:1,units:["percent"],
    rail:lineRail(0,1),digits:3
  }),{onChange:e=>changes.push(e)});
  p.setView("37.125",{unit:"percent",notify:false});
  assert.ok(Math.abs(p.value-.37125)<1e-12);
  assert.equal(p.display(),37.125);
  assert.equal(Math.round(p.value*100),37,"dual thumb is a coarse display proxy only");
  const accepted=p.value;
  for(const invalid of ["","oops","NaN"]){
    assert.throws(()=>p.setView(invalid,{unit:"percent",notify:false}),RangeError);
    assert.equal(p.value,accepted);
  }
  p.setCanonical(.75,{notify:false});
  const b=p.value;
  p.setCanonical(accepted,{notify:false});
  assert.equal(p.value,accepted);
  p.setCanonical(b,{notify:false});
  assert.equal(p.value,.75);
  p.setPosition(0,{snap:false,notify:false});
  assert.equal(p.value,0);
  p.setPosition(1,{snap:false,notify:false});
  assert.equal(p.value,1);
  p.reset({notify:false});
  assert.equal(p.value,1);
  assert.deepEqual(changes,[],"silent restore must not duplicate DSP notifications");
});

test("reflection decay M3: precise percent, whole-percent thumb, A/B and zero reset",()=>{
  const events=[];
  const p=createParameterBinding(defineParameter({
    id:"zero-decay",min:0,max:1,defaultValue:0,units:["percent"],
    rail:lineRail(0,1),digits:3
  }),{onChange:e=>events.push(e)});
  p.setView("12.345",{unit:"percent",notify:false});
  assert.ok(Math.abs(p.value-.12345)<1e-12);
  assert.equal(p.display(),12.345);
  assert.equal(Math.round(p.value*100),12);
  const a=p.value;
  for(const bad of ["","NaN","bad"]){
    assert.throws(()=>p.setView(bad,{notify:false}),RangeError);
    assert.equal(p.value,a);
  }
  p.setCanonical(.8,{notify:false});
  const b=p.value;
  p.setCanonical(a,{notify:false});assert.equal(p.value,.12345);
  p.setCanonical(b,{notify:false});assert.equal(p.value,.8);
  p.setPosition(0,{snap:false,notify:false});assert.equal(p.value,0);
  p.setPosition(1,{snap:false,notify:false});assert.equal(p.value,1);
  p.reset({notify:false});assert.equal(p.value,0);
  assert.deepEqual(events,[],"silent A/B and reset must not duplicate DSP callbacks");
});

test("inversion M3 fraction: typed precision, .005 shape rail, A/B and zero reset",()=>{
  const changes=[];
  const p=createParameterBinding(defineParameter({
    id:"invert",min:0,max:1,defaultValue:0,units:["percent"],
    rail:lineRail(0,1),digits:3
  }),{onChange:e=>changes.push(e)});
  p.setView("34.567",{unit:"percent",notify:false});
  assert.ok(Math.abs(p.value-.34567)<1e-12);
  assert.equal(p.display(),34.567);
  assert.ok(Math.abs(Math.round(p.value/.005)*.005-.345)<1e-12);
  const a=p.value;
  for(const bad of ["","NaN","bad"]){
    assert.throws(()=>p.setView(bad,{notify:false}),RangeError);
    assert.equal(p.value,a);
  }
  p.setCanonical(.7,{notify:false});
  p.setCanonical(a,{notify:false});assert.equal(p.value,a);
  p.setPosition(0,{snap:false,notify:false});assert.equal(p.value,0);
  p.setPosition(1,{snap:false,notify:false});assert.equal(p.value,1);
  p.reset({notify:false});assert.equal(p.value,0);
  assert.deepEqual(changes,[],"silent A/B and reset must not duplicate DSP callbacks");
});

test("default percent gestures snap to integer rail% while typed values and unit switches remain exact",()=>{
  const d=defineParameter({id:"fundamental",min:20,max:20000,defaultValue:440,
    units:["hz","note","percent"],rail:logRail,digits:5});
  const p=createParameterBinding(d,{initialUnit:"percent"});
  p.setPosition(.4235,{railPixels:350,notify:false});
  assert.ok(Math.abs(p.value-logRail.fromPosition(.42))<1e-9);
  const typed=logRail.fromPosition(.42375);
  p.setView("42.375",{unit:"percent",notify:false});
  assert.ok(Math.abs(p.value-typed)<1e-9,"typed decimal percent retains precision");
  const stored=p.value;
  p.selectUnit("note");
  assert.equal(p.value,stored,"unit switch does not commit");
  p.setCanonical(440*2**(4/1200),{origin:"slider",snap:true,railPixels:350,notify:false});
  assert.equal(p.value,440,"note mode defaults to nearest semitone");
  p.selectUnit("hz");
  assert.equal(p.value,440);
});

test("per-unit snapByUnit overrides take precedence without changing other unit policies",()=>{
  const d=defineParameter({id:"fundamental",min:20,max:20000,defaultValue:440,
    units:["hz","note","percent"],rail:logRail,
    snap:{unit:"note",mode:"step",step:1,thresholdPx:6},
    snapByUnit:{
      percent:{unit:"percent",mode:"step",step:5,thresholdPx:6},
      note:false
    }});
  const p=createParameterBinding(d,{initialUnit:"percent"});
  p.setPosition(.438,{railPixels:350,notify:false});
  assert.ok(Math.abs(logRail.toPosition(p.value)-.45)<1e-10,
    "custom 5%-step override applies in percent view");
  p.selectUnit("note");
  const near=440*2**(3/1200);
  p.setCanonical(near,{origin:"slider",snap:true,railPixels:350,notify:false});
  assert.equal(p.value,near,"explicit note:false bypasses default note snap");
  assert.throws(()=>defineParameter({id:"fundamental",min:20,max:20000,defaultValue:440,
    units:["hz","note","percent"],rail:logRail,
    snapByUnit:{coordinate:false}}),RangeError);
});

test("Crusher samples display is a reversible view; direct integer edits set exact Fs/N",()=>{
  let rate=48000,events=0;
  const d=defineParameter({id:"crusher-hold",min:0,max:192000,defaultValue:440,
    units:["hz","note","percent","samples"],sampleRate:()=>rate,
    rail:lineRail(0,48000),digits:3});
  const p=createParameterBinding(d,{onChange:()=>events++});
  assert.equal(p.value,440);
  p.selectUnit("samples");
  assert.equal(p.value,440,"unit switch cannot quantize requested frequency");
  assert.equal(p.display(3),109.091);
  p.selectUnit("hz");
  assert.equal(p.value,440);
  p.selectUnit("samples");
  p.setView("109");
  assert.equal(p.value,rate/109);
  assert.equal(p.display(3),109);
  p.selectUnit("hz");
  assert.equal(p.value,rate/109,"A/B unit switching keeps exact canonical rate");
  rate=44100;
  p.selectUnit("samples");
  assert.equal(p.display(3),Number((44100/(48000/109)).toFixed(3)));
  p.setView("1");
  assert.equal(p.value,44100,"one sample updates every frame");
  p.setView("0");
  assert.equal(p.value,0,"zero is the explicit freeze state");
  assert.throws(()=>p.setView("4.5"),RangeError);
  assert.equal(p.value,0,"rejected fractional sample edits do not mutate DSP");
  assert.equal(events,3);
});

 test("selected unit steps share a canonical value without pre-rounding",()=>{
 const d=pitch(),v=440.004;
 assert.ok(Math.abs(stepParameterValue(d,v,1,{unit:"hz"})-440.014)<1e-10);
 const percent=stepParameterValue(d,v,1,{unit:"percent"});
 assert.ok(Math.abs(logRail.toPosition(percent)-logRail.toPosition(v)-.001)<1e-12);
 assert.ok(Math.abs(stepParameterValue(d,440,1,{unit:"note"})-440*2**(1/12))<1e-10);
 assert.ok(Math.abs(stepParameterValue(d,440,1,{unit:"note",snapEnabled:false})-440*2**(1/1200))<1e-10);
 const offset=defineParameter({id:"affine-offset",min:-1000,max:1000,defaultValue:-440,units:["signedNote","hz","percent"],rail:lineRail(-1000,1000)});
 assert.ok(stepParameterValue(offset,-440,1,{unit:"signedNote"})>-440);
 assert.ok(stepParameterValue(offset,-440,-1,{unit:"signedNote"})<-440);
 assert.equal(stepParameterValue(offset,0,-1,{unit:"signedNote"}),-.001);
 });

test("positive frequency operation span expands without imposing an upper processing limit",()=>{
 const span=[20,20000];assert.deepEqual(extendFrequencySpan(span,100000,.001,Number.MAX_VALUE),[20,1000000]);
 assert.deepEqual(extendFrequencySpan(span,.001,.001,Number.MAX_VALUE),[.001,20000]);
 assert.equal(extendFrequencySpan(span,350,.001,Number.MAX_VALUE),span);
 assert.ok(validFrequencySpan([20,1e300],.001,Number.MAX_VALUE));
 assert.equal(validFrequencySpan([100,20],.001,Number.MAX_VALUE),false);
});

test("unit-sensitive rail preserves percent projection and canonical frequency",()=>{
 const rail=createUnitAwareRail(()=>[20,2000],{positivePitch:true});
 const d=defineParameter({id:"virtual-root-f",min:.001,max:Number.MAX_VALUE,defaultValue:200,units:["note","hz","percent"],rail});
 const b=createParameterBinding(d);
 assert.ok(Math.abs(rail.fromPosition(.5)-200)<1e-9);
 assert.ok(Math.abs(rail.toPosition(200)-.5)<1e-9);
 b.selectUnit("hz");assert.equal(rail.fromPosition(.5),1010);assert.equal(b.value,200);
 b.selectUnit("percent");assert.equal(rail.getProjection(),"linear");assert.equal(rail.fromPosition(.5),1010);
 b.selectUnit("note");b.selectUnit("percent");assert.equal(rail.getProjection(),"pitch");assert.ok(Math.abs(rail.fromPosition(.5)-200)<1e-9);
 assert.equal(b.value,200);
 const signed=createUnitAwareRail(()=>[-2000,2000],{signedPitch:true});
 const d2=defineParameter({id:"affine-offset",min:-Number.MAX_VALUE,max:Number.MAX_VALUE,defaultValue:0,units:["signedNote","hz","percent"],rail:signed});
 const b2=createParameterBinding(d2);assert.equal(signed.fromPosition(.5),0);
 for(const n of [-440,-.001,0,.001,440])assert.ok(Math.abs(signed.fromPosition(signed.toPosition(n))-n)<1e-9);
 b2.selectUnit("hz");b2.selectUnit("percent");assert.equal(signed.fromPosition(.75),1000);
});

test("display increments follow selected precision",()=>{
 const d=pitch();assert.ok(Math.abs(stepParameterValue(d,440,1,{unit:"hz",displayDigits:1})-440.1)<1e-9);
 assert.ok(Math.abs(stepParameterValue(d,440,1,{unit:"hz",displayDigits:3})-440.001)<1e-9);
});

test("zero and signed frequency span extensions are not physical limits",()=>{
 assert.deepEqual(extendFrequencySpan([0,2000],5000,0,Number.MAX_VALUE),[0,50000]);
 assert.deepEqual(extendFrequencySpan([-2000,2000],-5000,-Number.MAX_VALUE,Number.MAX_VALUE),[-50000,2000]);
 const r=createUnitAwareRail(()=>[-Number.MAX_VALUE,Number.MAX_VALUE],{signedPitch:true});
 assert.equal(r.fromPosition(.5),0);assert.equal(r.toPosition(0),.5);
});

test("integer sample steps skip reciprocal floating-point noise, not valid counts",()=>{
 const rate=48000,d=defineParameter({id:"crusher-hold",min:0,max:Number.MAX_VALUE,defaultValue:440,units:["hz","samples"],sampleRate:()=>rate,rail:lineRail(0,rate)});
 const step=(f,dir)=>stepParameterValue(d,f,dir,{unit:"samples"});
 assert.equal(step(rate/31,1),rate/32);assert.equal(step(rate/31,-1),rate/30);
 assert.equal(step(rate/57,1),rate/58);assert.equal(step(rate/57,-1),rate/56);
 assert.equal(step(440,1),rate/110);assert.equal(step(440,-1),rate/109);
 assert.equal(step(0,1),rate);assert.equal(step(rate,-1),0);assert.equal(step(0,-1),0);
 assert.equal(step(rate/Number.MAX_SAFE_INTEGER,1),rate/Number.MAX_SAFE_INTEGER);
 assert.equal(step(Number.MIN_VALUE,1),Number.MIN_VALUE);
});

test("sample interval rail reverses only positive Hz and keeps freeze separate",()=>{
 let fs=48000,span=[0,48000];
 const rail=createUnitAwareRail(()=>span,{signedPitch:true,sampleRate:()=>fs});
 const d=defineParameter({id:"crusher-hold",min:0,max:Number.MAX_VALUE,defaultValue:fs/4,units:["hz","note","percent","samples"],sampleRate:()=>fs,rail});
 const p=createParameterBinding(d,{initialUnit:"samples"});
 assert.equal(rail.getProjection(),"samples");assert.equal(p.value,fs/4);
 assert.equal(rail.toPosition(0),0);assert.equal(rail.fromPosition(0),0);
 assert.equal(rail.fromPosition(.0001),48000);assert.equal(rail.toPosition(48000),.0001);
 assert.equal(rail.fromPosition(1),fs/Number.MAX_SAFE_INTEGER);
 const counts=[1,2,4,31,1000,Number.MAX_SAFE_INTEGER];
 for(let i=0;i<counts.length;i++){
  const hz=fs/counts[i],pos=rail.toPosition(hz);
  if(i)assert.ok(pos>rail.toPosition(fs/counts[i-1]));
  assert.ok(Math.abs(rail.fromPosition(pos)/hz-1)<1e-12);
 }
 p.selectUnit("percent");assert.equal(rail.getProjection(),"samples");assert.equal(p.value,fs/4);
 const up=stepParameterValue(d,p.value,1,{unit:"percent"}),down=stepParameterValue(d,p.value,-1,{unit:"percent"});
 assert.ok(up<p.value&&down>p.value);
 assert.ok(rail.toPosition(up)>rail.toPosition(p.value)&&rail.toPosition(down)<rail.toPosition(p.value));
 p.setPosition(.5,{snap:false});assert.ok(p.value<fs/4);
 p.selectUnit("hz");assert.equal(rail.getProjection(),"linear");assert.equal(rail.toPosition(fs/4),.25);
 p.selectUnit("note");assert.equal(rail.getProjection(),"pitch");
 p.selectUnit("samples");span=[100,1000];
 assert.equal(rail.fromPosition(0),1000);assert.equal(rail.fromPosition(1),100);assert.ok(rail.toPosition(0)<0);
 fs=NaN;span=[0,48000];assert.ok(rail.toPosition(12000)>0&&rail.toPosition(12000)<1);
 assert.ok(Math.abs(rail.fromPosition(rail.toPosition(12000))/12000-1)<1e-12);
});
