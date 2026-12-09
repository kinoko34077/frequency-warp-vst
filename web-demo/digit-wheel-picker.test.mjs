import {test} from "node:test";
import assert from "node:assert/strict";
import {splitWheelNumber,composeWheelNumber,WHEEL_ROW_PX,parameterWheelModel} from "./digit-wheel-picker.mjs";

test("coordinated wheel preserves decimal positions without rounding Hz",()=>{
  assert.equal(WHEEL_ROW_PX,42);
  const places=[4,3,2,1,0,-1,-2];
  const digits=splitWheelNumber(87.25,{places});
  assert.deepEqual(digits,[0,0,0,8,7,2,5]);
  assert.equal(composeWheelNumber(digits,{places}),87.25);
  digits[6]=6;
  assert.equal(composeWheelNumber(digits,{places}),87.26);
});

test("signed integer picker and 9-column F-scale retain place meanings",()=>{
  const sign={signed:true,places:[2,1,0]};
  assert.deepEqual(splitWheelNumber(-5,sign),[1,0,0,5]);
  assert.equal(composeWheelNumber([0,0,0,5],sign),5);
  assert.equal(composeWheelNumber([1,1,2,9],sign),-129);
  const frequency={places:[6,5,4,3,2,1,0,-1,-2]};
  assert.equal(composeWheelNumber(splitWheelNumber(5120000,frequency),frequency),5120000);
  assert.deepEqual(splitWheelNumber(100.05,{places:[2,1,0,-1,-2]}),[1,0,0,0,5]);
});

test("invalid wheel column values are rejected, not silently repaired",()=>{
  const places=[1,0];
  assert.throws(()=>composeWheelNumber([10,0],{places}),RangeError);
  assert.throws(()=>composeWheelNumber([1],{places}),RangeError);
  assert.throws(()=>composeWheelNumber([-1,0],{places}),RangeError);
  assert.throws(()=>splitWheelNumber(NaN,{places}),RangeError);
});

test("shared wheel supports signed four to twelve decimal places",()=>{
  for(const precision of [3,4,6,12]){
    const places=[1,0,...Array.from({length:precision},(_,i)=>-i-1)];
    const options={signed:true,places};
    const original=-Number("7."+"123456789012".slice(0,precision));
    const digits=splitWheelNumber(original,options);
    assert.equal(composeWheelNumber(digits,options),original);
    digits[0]=0;
    assert.equal(composeWheelNumber(digits,options),-original);
  }
  const options={signed:true,places:[1,0,-1,-2,-3,-4]};
  assert.deepEqual(splitWheelNumber(-7.1234,options),[1,0,7,1,2,3,4]);
  assert.equal(composeWheelNumber([1,0,7,1,2,3,5],options),-7.1235);
  assert.throws(()=>splitWheelNumber(1e15,{places:[0,-12]}),RangeError);
  assert.throws(()=>composeWheelNumber([1,1],{places:[0,0]}),RangeError);
  assert.throws(()=>splitWheelNumber(1,{places:[0,-13]}),RangeError);
});

test("parameter wheel uses the selected codec, not the canonical Hz digits",()=>{
 const descriptor={id:"virtual-root-f",min:.001,max:Number.MAX_VALUE,reference:()=>440,rail:{toPosition:v=>Math.log(v/20)/Math.log(100),fromPosition:p=>20*100**p}};
 const initial=model=>model.columns.filter(c=>c.mark===undefined).map(c=>c.selected);
 const change=(model,id,value)=>{const columns=model.columns.filter(c=>c.mark===undefined),digits=initial(model);digits[columns.findIndex(c=>c.id===id)]=value;return model.compose(digits)};
 const percent=parameterWheelModel(descriptor,200,"percent");assert.ok(Math.abs(percent.compose(initial(percent))-200)<1e-9);
 assert.ok(Math.abs(change(percent,"0",1)-20*100**.51)<1e-9);
 const hz=parameterWheelModel(descriptor,440,"hz");assert.equal(change(hz,"0",1),441);
 const note=parameterWheelModel(descriptor,440,"note");assert.equal(note.compose(initial(note)),440);assert.ok(Math.abs(change(note,"note",10)-440*2**(1/12))<1e-9);
 const signed={...descriptor,id:"affine-offset",min:-Number.MAX_VALUE};
 const negative=parameterWheelModel(signed,-440,"signedNote");assert.equal(negative.compose(initial(negative)),-440);
 assert.equal(change(negative,"pitch-sign",1),440);assert.equal(change(negative,"pitch-sign",0),0);
 const zero=parameterWheelModel(signed,0,"signedNote");assert.equal(zero.compose(initial(zero)),0);
 const lower=parameterWheelModel(descriptor,0.001,"note");assert.ok(Math.abs(lower.compose(initial(lower))-.001)<1e-8);
 assert.throws(()=>parameterWheelModel(descriptor,1e100,"hz"),RangeError);
});
