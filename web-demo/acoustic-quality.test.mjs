import {test} from "node:test";
import assert from "node:assert/strict";
import {fullReferenceQuality,stereoImageQuality,toneComponentQuality,
  qualityGate,baselineNeutralContract,transientEnvelopeQuality,
  interauralDelayQuality} from "./acoustic-quality.mjs";

const N=4096,rate=8192;
const clean=Float32Array.from({length:N},(_,i)=>
  .4*Math.sin(2*Math.PI*256*i/rate)+.2*Math.sin(2*Math.PI*701*i/rate));
const gate=(a,c=baselineNeutralContract)=>qualityGate(fullReferenceQuality(clean,a),c);

test("transparent input passes and deterministic adverse injections cannot game reference gates",()=>{
  assert.equal(gate(clean).pass,true);
  const mute=new Float32Array(N);
  assert.equal(gate(mute).pass,false,"silence is not fidelity");
  assert.equal(gate(Float32Array.from(clean,v=>v*.4)).pass,false,"gain loss is audible damage");
  assert.equal(gate(Float32Array.from(clean,v=>v*1.3)).pass,false,"gain boost is not accuracy");
  const moved=Float32Array.from(clean,(_,i)=>clean[(i-37+N)%N]);
  assert.equal(gate(moved).pass,false,"time shift without an allowed alignment fails");
  const clipped=Float32Array.from(clean,v=>Math.max(-.25,Math.min(.25,v)));
  assert.equal(gate(clipped).pass,false,"clipping/in-range soft limiting changes spectrum");
  const dropped=Float32Array.from(clean,(v,i)=>i>=N/2&&i<N*.75?0:v);
  assert.equal(gate(dropped).pass,false,"dropout cannot pass");
  assert.throws(()=>fullReferenceQuality(new Float32Array(N),mute),/silent reference/);
  assert.throws(()=>fullReferenceQuality(clean,Float32Array.from(clean,(v,i)=>
    i===100?NaN:v)),/non-finite/);
});
test("gain, correlation and distortion remain separate; no arbitrary combined MOS",()=>{
  const exact=fullReferenceQuality(clean,clean);
  assert.ok(exact.nrmse<1e-15);
  assert.ok(Math.abs(exact.gainDb)<1e-12);
  assert.ok(Math.abs(exact.correlation-1)<1e-12);
  const inverted=fullReferenceQuality(clean,Float32Array.from(clean,v=>-v));
  assert.ok(Math.abs(inverted.rmsGain-1)<1e-12);
  assert.ok(inverted.correlation<-.999);
  assert.ok(inverted.nrmse>1.999,"polarity flip must not pass only on RMS gain");
  assert.equal(qualityGate(inverted,baselineNeutralContract).pass,false);
});
test("stereo collapse and left/right gain change are visible independently",()=>{
  const inputR=Float32Array.from(clean,(v,i)=>
    .6*v+.05*Math.sin(2*Math.PI*1100*i/rate));
  const source=stereoImageQuality(clean,inputR,clean,inputR);
  assert.ok(Math.abs(source.ildErrorDb)<1e-12);
  assert.ok(Math.abs(source.correlationDelta)<1e-12);
  const collapsed=Float32Array.from(clean,(v,i)=>(v+inputR[i])*.5);
  const result=stereoImageQuality(clean,inputR,collapsed,collapsed);
  assert.ok(result.sideEnergyRatio<.001,"identical L/R is stereo collapse");
  assert.ok(result.correlationDelta>.001);
  const lowRight=Float32Array.from(inputR,v=>v*.5);
  const imbalance=stereoImageQuality(clean,inputR,clean,lowRight);
  assert.ok(Math.abs(imbalance.ildErrorDb+6.0205999)<.002);
});
test("known broadband interaural delay detects shifts and marks ambiguous output unknown",()=>{
  const frames=4096,delay=4;
  let seed=29904;
  const noise=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/0x80000000-1;};
  const left=Float32Array.from({length:frames},()=>.25*noise());
  const delayed=(samples,polarity=1)=>Float32Array.from({length:frames},(_,i)=>
    i>=samples?polarity*.6*left[i-samples]:0);
  const right=delayed(delay);
  const measure=(outRight,maxLagSamples=12)=>interauralDelayQuality(
    left,right,left,outRight,{sampleRate:rate,start:32,end:frames-32,maxLagSamples});

  const exact=measure(right);
  assert.equal(exact.source.delaySamples,delay);
  assert.equal(exact.output.delaySamples,delay);
  assert.equal(exact.delayChangeSamples,0);
  assert.equal(exact.delayChangeMs,0);
  assert.equal(exact.source.delayMs,delay*1000/rate);
  assert.equal(exact.output.delayMs,delay*1000/rate);
  assert.ok(exact.source.peakCorrelation>.999);

  const removed=measure(Float32Array.from(left,v=>.6*v));
  assert.equal(removed.output.delaySamples,0);
  assert.equal(removed.delayChangeSamples,-delay,
    "removing a known right-channel delay must be measurable");

  const inverted=measure(delayed(delay,-1));
  assert.equal(inverted.output.delaySamples,delay);
  assert.ok(inverted.output.peakCorrelation<-.999,
    "delay alone must not hide opposite channel polarity");

  const boundary=measure(delayed(8),8);
  assert.equal(boundary.output.available,false);
  assert.equal(boundary.output.delaySamples,null);
  assert.equal(boundary.output.unavailableReason,"search-boundary");
  assert.equal(boundary.delayChangeSamples,null,
    "a bounded candidate lag is not an exact delay measurement");

  const silent=measure(new Float32Array(frames));
  assert.equal(silent.output.delaySamples,null);
  assert.equal(silent.output.unavailableReason,"silent-channel");
  assert.equal(silent.delayChangeSamples,null,
    "silent output is unknown, never zero-delay success");

  let otherSeed=12991;
  const unrelated=Float32Array.from({length:frames},()=>{
    otherSeed=(Math.imul(otherSeed,1664525)+1013904223)>>>0;
    return .25*(otherSeed/0x80000000-1);
  });
  const weak=measure(unrelated);
  assert.equal(weak.output.delaySamples,null);
  assert.equal(weak.output.unavailableReason,"low-correlation");
  assert.equal(weak.delayChangeSamples,null);
  assert.throws(()=>interauralDelayQuality(left,right,left,
    Float32Array.from(right,(v,i)=>i===100?NaN:v),{sampleRate:rate}),/non-finite/);
});
test("tone oracle identifies deliberate target and old-frequency ghosts",()=>{
  const shifted=Float32Array.from({length:N},(_,i)=>
    .35*Math.sin(2*Math.PI*850*i/rate)+.04*Math.sin(2*Math.PI*440*i/rate));
  const valid=toneComponentQuality(shifted,{sampleRate:rate,targetHz:850,
    sourceHz:440,start:256,end:N});
  assert.ok(valid.targetAmplitude>.33);
  assert.ok(valid.ghostToTargetDb< -17,"small old-frequency ghost");
  const unshifted=toneComponentQuality(clean,{sampleRate:rate,targetHz:850,
    sourceHz:256,start:256,end:N});
  assert.ok(unshifted.ghostToTargetDb>10,"missing target is not a good transform");
});
test("criteria cannot silently pass missing data or unknown metric names",()=>{
  const q=fullReferenceQuality(clean,clean);
  assert.equal(qualityGate(q,{correlation:{min:.999}}).pass,true);
  assert.equal(qualityGate({...q,correlation:null},
    {correlation:{min:.999}}).pass,false);
  assert.throws(()=>qualityGate(q,{invented:{min:5}}),/unknown metric/);
});

test("known-onset metric rejects pre-echo, delayed attack and unnatural tail",()=>{
  const fs=8192,frames=8192,onset=2048,end=3072;
  const burst=Float32Array.from({length:frames},(_,i)=>
    (i>=onset&&i<end)?0.45*Math.sin(2*Math.PI*704*(i-onset)/fs):0);
  const measure=signal=>transientEnvelopeQuality(signal,
    {sampleRate:fs,onsetSample:onset,endSample:end,windowMs:70});
  const base=measure(burst);
  assert.equal(base.outputSilent,false);
  assert.ok(Math.abs(base.onsetOffsetSamples)<32,
    "calibration: undistorted signal has onset near the declared sample");
  assert.ok(base.preToActiveDb< -80&&base.tailToActiveDb< -80);
  const precursor=Float32Array.from(burst);
  for(let i=onset-240;i<onset;i++)precursor[i]=
    0.24*Math.sin(2*Math.PI*704*(i-onset)/fs);
  const early=measure(precursor);
  assert.ok(early.preToActiveDb>base.preToActiveDb+30);
  assert.ok(early.onsetOffsetSamples< -120,"pre-echo must move measured onset earlier");
  const late=Float32Array.from({length:frames},(_,i)=>
    i>=120?burst[i-120]:0);
  const delayed=measure(late);
  assert.ok(delayed.onsetOffsetSamples>60,"late onset cannot pass as on-time");
  const tail=Float32Array.from(burst);
  for(let i=end;i<end+450;i++)tail[i]=
    0.23*Math.sin(2*Math.PI*704*(i-end)/fs);
  assert.ok(measure(tail).tailToActiveDb>base.tailToActiveDb+30,
    "tail leakage must be measurable separately");
  const silent=measure(new Float32Array(frames));
  assert.equal(silent.outputSilent,true);
  assert.equal(silent.onsetOffsetSamples,null);
  assert.equal(qualityGate(silent,{onsetOffsetSamples:{min:-32,max:32}}).pass,false,
    "silence can never pass as a correctly timed attack");
  assert.throws(()=>measure(Float32Array.from(burst,(v,i)=>i===onset?NaN:v)),
    /nonfinite/);
  assert.throws(()=>transientEnvelopeQuality(burst,{sampleRate:fs,onsetSample:end,endSample:onset}),
    /invalid/);
});
