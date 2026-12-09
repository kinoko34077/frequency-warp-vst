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
