import {test} from "node:test";
import assert from "node:assert/strict";
import {compatibleUnits,noteCentsToHz,hzToNoteCents,parseView,formatView,preciseView,
 semitonesToRatio,ratioToSemitones} from "./parameter-units.mjs";
test("canonical Hz <-> note+cents uses a stable A4 reference and direct decimal cents",()=>{
 assert.equal(noteCentsToHz("A4"),440);
 assert.ok(Math.abs(noteCentsToHz("A4+100c")-466.1637615180899)<1e-7);
 assert.ok(Math.abs(noteCentsToHz("Bb3")-233.081880759)<1e-7);
 assert.equal(hzToNoteCents(440),"A4");
 for(const hz of [.001,20,87.5,350,440,2000,20000]){
   const pitch=hzToNoteCents(hz,5),roundtrip=noteCentsToHz(pitch);
   assert.ok(Math.abs(1200*Math.log2(roundtrip/hz))<.00006,
     "pitch conversion drift: "+JSON.stringify({hz,pitch,roundtrip}));
 }
 assert.throws(()=>noteCentsToHz("xyz"),RangeError);
 assert.throws(()=>hzToNoteCents(0),RangeError);
});
test("display units are typed and never change the canonical DSP number",()=>{
 assert.deepEqual(compatibleUnits("low"),["hz","note","percent"]);
 assert.deepEqual(compatibleUnits("invert"),["percent"]);
 assert.deepEqual(compatibleUnits("pitch-ratio"),["ratio","semitones","cents","percent"]);
 assert.deepEqual(compatibleUnits("axis-shift"),["coordinate","percent"]);
 assert.ok(Math.abs(semitonesToRatio(12)-2)<1e-12);
 assert.ok(Math.abs(ratioToSemitones(2)-12)<1e-12);
 assert.equal(parseView("A4+50c","note",{id:"low"}),noteCentsToHz("A4+50c"));
 assert.throws(()=>parseView("500","hz",{id:"invert"}),RangeError);
 assert.throws(()=>parseView("C4","note",{id:"axis-shift"}),RangeError);
 assert.equal(parseView("50%","percent",{id:"axis-slope",fromRail:t=>-4+8*t}),0);
 assert.equal(formatView(0,"percent",{id:"axis-slope",toRail:v=>(v+4)/8}),50);
 assert.equal(formatView(2,"semitones",{id:"pitch-ratio"}),12);
 assert.throws(()=>parseView("50","percent",{id:"low"}),RangeError,
   "percent must not silently mean a linear share of Hz");
});

test("Crusher sample periods share one canonical frequency and never fake an exact integer at 440 Hz",()=>{
 assert.deepEqual(compatibleUnits("crusher-hold"),["hz","note","percent","samples"]);
 assert.equal(parseView("109","samples",{id:"crusher-hold",sampleRate:48000}),48000/109);
 assert.equal(parseView("0","samples",{id:"crusher-hold",sampleRate:48000}),0);
 assert.equal(formatView(0,"samples",{id:"crusher-hold",sampleRate:48000}),0);
 assert.ok(Math.abs(formatView(440,"samples",{id:"crusher-hold",sampleRate:48000})-109.091)<.001);
 assert.throws(()=>parseView("109.5","samples",{id:"crusher-hold",sampleRate:48000}),RangeError);
 assert.throws(()=>parseView("-1","samples",{id:"crusher-hold",sampleRate:48000}),RangeError);
 assert.throws(()=>parseView("109","samples",{id:"low",sampleRate:48000}),RangeError);
});

import {compactNumber,compactView,editSeedView,niceHzTicks,sampleInterval} from "./parameter-units.mjs";
test("compact normal values do not expose arbitrary canonical precision",()=>{
 assert.equal(compactNumber(0.909090909,{fixed:true}),"0.91");
 assert.equal(compactNumber(-.948051948,{fixed:true}),"-0.95");
 assert.equal(compactNumber(999.12345),"999.12");
 assert.equal(compactNumber(.001),"0.001");
 assert.notEqual(compactNumber(.000000001),"0");
 assert.equal(compactView(1,"percent",{toRail:()=>.61412345}),"61.4");
 assert.equal(compactView(1,"percent",{toRail:()=>.99999}),">99.9");
 assert.equal(compactView(432,"note",{reference:432}),"A4");
 assert.equal(parseView("A4","note",{reference:432}),432);
 assert.equal(compactView(440*2**(.496/12),"note"),"A#4-50¢");
 assert.deepEqual(niceHzTicks(-1114.999,7850.0005,177,28).map(t=>t.label),["0","2000","4000","6000"]);
});
test("tuning and subnormal ratios remain representable",()=>{assert.equal(noteCentsToHz("A4",432),432);assert.ok(Math.abs(noteCentsToHz("A4+25¢",432)-432*2**(25/1200))<1e-10);const x=1e-200,ref=1e200;const text=hzToNoteCents(x,8,ref);assert.ok(Math.abs(noteCentsToHz(text,ref)/x-1)<1e-8);});
test("signed displacement pitch is a magnitude with direction, not negative physical pitch",()=>{for(const [text,hz] of [["−A4",-440],["A4",440],["0",0]]){assert.equal(parseView(text,"signedNote",{id:"affine-offset"}),hz);assert.equal(compactView(hz,"signedNote"),text);}});

test("explicit precision is round-trip numeric text and parseable tiny cent text",()=>{
 const hz=440.00000001,raw=preciseView(hz,"note",{id:"low",reference:440});
 assert.match(raw,/^A4\+0\.\d+c$/);
 assert.ok(Math.abs(parseView(raw,"note",{id:"low",reference:440})-hz)<1e-10);
 assert.equal(Number(preciseView(999.1234567890123,"hz",{id:"low"})),999.1234567890123);
 assert.equal(preciseView(1e-200,"hz",{id:"low"}),"1e-200");
});

test("display precision is optional and preserves signed nonzero and percent conventions",()=>{assert.equal(compactView(400.12345,"hz",{displayDigits:3}),"400.123");assert.equal(compactView(400.12345,"hz",{displayDigits:1}),"400.1");assert.equal(compactView(0.123456,"ratio",{displayDigits:3}),"0.123");assert.equal(compactView(1,"percent",{toRail:()=>0.123456,displayDigits:3}),"12.3");assert.notEqual(compactView(0.00001,"hz",{displayDigits:1}),"0");});

test("bounded UI seed and small-value display",()=>{
 assert.equal(editSeedView(999.1234567890123,"hz"),"999.123");
 assert.equal(editSeedView(.000123456789012345,"hz"),"1.23e-4");
 assert.equal(compactNumber(.005012345678),"0.00501");
 assert.equal(compactNumber(-.00999),"-0.00999");
 assert.equal(editSeedView(440.00000001,"note"),"A4");
});

test("sample interval display distinguishes requested arbitrary Hz and exact integer edits",()=>{
 const sampleRate=48000,options={id:"crusher-hold",sampleRate};
 assert.deepEqual(sampleInterval(sampleRate/31,sampleRate),{count:31,exact:true});
 assert.deepEqual(sampleInterval(0,sampleRate),{count:0,exact:true});
 assert.equal(compactView(sampleRate/31,"samples",options),"31");
 assert.equal(compactView(440,"samples",options),"≈109.09");
 assert.equal(compactView(sampleRate*2,"samples",options),"≈0.5");
 assert.equal(compactView(0,"samples",options),"0");
 assert.equal(compactView(440,"samples",{...options,sampleRate:NaN}),"—");
 assert.equal(editSeedView(440,"samples",options),"109");
 assert.equal(editSeedView(sampleRate*2,"samples",options),"1");
 assert.throws(()=>parseView("109.09","samples",options),RangeError);
 assert.throws(()=>parseView("≈109.09","samples",options),RangeError);
 assert.equal(parseView("109","samples",options),sampleRate/109);
 assert.equal(compactView(Number.MIN_VALUE,"samples",options),"—");
});
