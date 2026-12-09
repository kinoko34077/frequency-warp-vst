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
   const i=mapFrequency(f,low,high,p,a,name),expected=shift(base+slope*(i-base),anchor,q,u);
   try{approx(wasm.fw_v2_general_raw(f,low,high,p,a,mode,anchor,slope,q,u),expected);}catch(e){throw new Error(JSON.stringify({f,p,a,mode,slope,q,u,base,i,y:base+slope*(i-base),expected}),{cause:e});}
  }
 }
 assert.ok(Number.isNaN(wasm.fw_v2_general_raw(10,100,1000,.5,0,0,350,1,1,0)));
 assert.ok(Number.isNaN(wasm.fw_v2_signed_shift(1,0,.5,1)));
});
