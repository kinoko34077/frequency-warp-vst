import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {toneComponentQuality,stereoImageQuality,qualityGate,
  interauralDelayQuality} from "./acoustic-quality.mjs";

/** #299 M3 bounded transformed-domain scorecard.
 * Unlike an identity waveform test, the oracle here KNOWS a constant
 * source component at 480 Hz must be mapped to 504 Hz by +24 Hz rational
 * translation. Broadband noise is deliberately not assigned a "correct"
 * output waveform. Test records a candidate's failures without laundering
 * them into a fictitious perceptual MOS or failing instrumentation itself.
 */
test("same actual Rust/WASM mapped stereo fixture distinguishes target, ghost and image",async()=>{
  const binary=await readFile("web-demo/dsp_core.wasm");
  const {instance}=await WebAssembly.instantiate(binary,{});
  const e=instance.exports,fs=8192,frames=8192,channels=2,count=frames*channels;
  assert.equal(typeof e.warp_stream_render_f32_a_quality_ext,"function");
  const src=e.warp_alloc_f32(count),dst=e.warp_alloc_f32(count);
  assert.ok(src&&dst);
  let seed=47201;
  const noise=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return seed/0x80000000-1;};
  const source=new Float32Array(count);
  for(let i=0;i<frames;i++){
    const mono=.35*Math.cos(2*Math.PI*480*i/fs)+.04*noise();
    source[i]=mono;source[i+frames]=.6*mono;
  }
  const range={start:2400,end:7300};
  const sourceStats=toneComponentQuality(source.subarray(0,frames),
    {sampleRate:fs,targetHz:504,sourceHz:480,...range});
  assert.ok(sourceStats.ghostToTargetDb>15,
    "negative control: original 480Hz source must NOT pass 504Hz oracle");
  const scorecards=[];
  try{
    new Float32Array(e.memory.buffer,src,count).set(source);
    for(const candidate of [
      {engine:0,aQuality:0,name:"A_peak_only"},
      {engine:0,aQuality:100,name:"A_partial_residual"},
      {engine:1,aQuality:0,name:"B_fft_bins"}
    ]){
      const start=performance.now();
      const result=e.warp_stream_render_f32_a_quality_ext(
        src,dst,frames,channels,fs,20,3000,1,0,1,0,1,
        candidate.engine,1,24,0,0,4,0,1,0,350,0,1,350,1,20,0,1,candidate.aQuality);
      assert.equal(result,0,"actual DSP invocation failed "+candidate.name);
      const elapsedMs=performance.now()-start;
      const out=Float32Array.from(new Float32Array(e.memory.buffer,dst,count));
      assert.ok(out.every(Number.isFinite),"nonfinite real PCM "+candidate.name);
      const tone=toneComponentQuality(out.subarray(0,frames),
        {sampleRate:fs,targetHz:504,sourceHz:480,...range});
      const stereo=stereoImageQuality(
        source.subarray(0,frames),source.subarray(frames),
        out.subarray(0,frames),out.subarray(frames),range);
      const knownPartial=qualityGate(tone,{
        targetAmplitude:{min:.1},
        ghostToTargetDb:{max:-12}
      });
      const spatial=qualityGate(stereo,{
        ildErrorDb:{min:-.25,max:.25},
        correlationDelta:{min:-.02,max:.02}
      });
      scorecards.push({
        candidate: candidate.name,
        actualRustWasm:true,
        map:{sourceHz:480,targetHz:504,shiftHz:24,rationalEnabled:true},
        renderedSamples:count,rate:fs,channels,latencyCompensatedOffline:true,
        aQuality:candidate.aQuality,
        expectedToneAmplitude:sourceStats.sourceGhostAmplitude,
        tone,stereo:{
          ildErrorDb:stereo.ildErrorDb,
          correlationDelta:stereo.correlationDelta,
          sideEnergyRatio:stereo.sideEnergyRatio
        },
        oracleKnownPartialVerdict:knownPartial,
        spatialFixtureVerdict:spatial,
        wasmElapsedMs:Number(elapsedMs.toFixed(3)),
        caveat:"WASM wall time not realtime host CPU and not perceptual MOS; no noise-waveform oracle"
      });
    }
    assert.equal(scorecards.length,3);
    assert.ok(scorecards.every(row=>row.tone.targetAmplitude>=0),
      "all candidates must actually be evaluated");
    console.log("TRANSFORMED_RUST_WASM_QUALITY_AXES "+JSON.stringify(scorecards));

    const itdDelaySamples=4,itdSource=new Float32Array(count);
    let itdSeed=56023;
    const itdNoise=()=>{itdSeed=(Math.imul(itdSeed,1664525)+1013904223)>>>0;
      return itdSeed/0x80000000-1;};
    for(let i=0;i<frames;i++){
      itdSource[i]=.25*itdNoise();
      itdSource[i+frames]=i>=itdDelaySamples?
        .6*itdSource[i-itdDelaySamples]:0;
    }
    const itdInput=interauralDelayQuality(
      itdSource.subarray(0,frames),itdSource.subarray(frames),
      itdSource.subarray(0,frames),itdSource.subarray(frames),
      {sampleRate:fs,start:range.start,end:range.end,maxLagSamples:16});
    assert.equal(itdInput.source.delaySamples,itdDelaySamples,
      "the linked broadband fixture must expose its declared four-sample delay");
    assert.ok(Math.abs(itdInput.source.peakCorrelation)>.99,
      "the input fixture itself must be strongly measurable");
    const itdScorecards=[];
    for(const candidate of [
      {engine:0,aQuality:0,name:"A_peak_only"},
      {engine:0,aQuality:100,name:"A_partial_residual"},
      {engine:1,aQuality:0,name:"B_fft_bins"}
    ]){
      new Float32Array(e.memory.buffer,src,count).set(itdSource);
      const start=performance.now();
      const result=e.warp_stream_render_f32_a_quality_ext(
        src,dst,frames,channels,fs,20,3000,1,0,1,0,1,
        candidate.engine,1,24,0,0,4,0,1,0,350,0,1,350,1,20,0,1,candidate.aQuality);
      assert.equal(result,0,"actual DSP invocation failed on ITD fixture "+candidate.name);
      const elapsedMs=performance.now()-start;
      const out=Float32Array.from(new Float32Array(e.memory.buffer,dst,count));
      assert.ok(out.every(Number.isFinite),"nonfinite real ITD PCM "+candidate.name);
      const itd=interauralDelayQuality(
        itdSource.subarray(0,frames),itdSource.subarray(frames),
        out.subarray(0,frames),out.subarray(frames),
        {sampleRate:fs,start:range.start,end:range.end,maxLagSamples:16});
      itdScorecards.push({
        candidate:candidate.name,actualRustWasm:true,
        fixture:{kind:"seeded-broadband-noise",rightDelaySamples:itdDelaySamples,
          rightGain:.6,rate:fs,measuredSamples:range.end-range.start},
        aQuality:candidate.aQuality,itd,
        wasmElapsedMs:Number(elapsedMs.toFixed(3)),
        caveat:"integer-lag diagnostic only; weak/boundary/silent measurements are null; not a quality gate or perceptual MOS"
      });
    }
    assert.equal(itdScorecards.length,3);
    console.log("TRANSFORMED_RUST_WASM_ITD_DIAGNOSTIC "+JSON.stringify(itdScorecards));
  }finally{
    e.warp_free_f32(src,count);e.warp_free_f32(dst,count);
  }
});
