import {test} from "node:test";import assert from "node:assert/strict";import {graphAxisCoordinate,graphAxisInverse,graphPitchAxisCoordinate,graphPitchAxisInverse,graphPitchTicks,adaptiveCurveSegments} from "./graph.mjs";
test("signed blended graph coordinate is monotone, zero preserving and invertible",()=>{for(const a of [0,.1,.5,.9,1]){let previous=-Infinity;for(const f of [-20000,-2000,-440,-20,-.001,0,.001,20,440,2000,20000]){const z=graphAxisCoordinate(f,2000,a);assert.ok(z>previous);assert.ok(Math.abs(graphAxisInverse(z,2000,a)-f)<1e-9*Math.max(1,Math.abs(f)));previous=z;}}});

test("pitch blend uses the canonical signed musical axis and has a stable inverse",()=>{
 for(const a of [0,.01,.3,.5,.99,1]){
  let last=-Infinity;
  for(const f of [-1e100,-20000,-440,-.001,-1e-100,0,1e-100,.001,20,440,880,20000,1e100]){
   const z=graphPitchAxisCoordinate(f,a),back=graphPitchAxisInverse(z,a);
   assert.ok(z>last);last=z;
   assert.ok(f===0?back===0:Math.abs(back/f-1)<1e-11,JSON.stringify({a,f,z,back}));
  }
 }
 const z=f=>graphPitchAxisCoordinate(f,1);
 assert.ok(Math.abs((z(880)-z(440))-(z(440)-z(220)))<1e-14);
 assert.ok(Math.abs((z(440*2**(1/12))-z(440))*12-(z(880)-z(440)))<1e-13);
 assert.equal(z(0),0);assert.equal(z(-440),-z(440));
 const lo=-880,hi=880,project=f=>600*(z(f)-z(lo))/(z(hi)-z(lo));
 const ticks=graphPitchTicks(lo,hi,600,28,project);
 assert.ok(ticks.some(t=>t.value===0));assert.ok(ticks.some(t=>t.value>0));assert.ok(ticks.some(t=>t.value<0));
 for(let i=1;i<ticks.length;i++)assert.ok(project(ticks[i].value)-project(ticks[i-1].value)>=28);
 for(const t of ticks.filter(t=>t.value>=.001)){const midi=69+12*Math.log2(t.value/440);assert.ok(Math.abs(midi-Math.round(midi))<1e-8);}
});

test("adaptive curve uses quartiles, preserves critical seeds and omits unchecked intervals",()=>{
 const base={start:0,end:100,projectX:f=>f,unprojectX:x=>x,sample:fs=>fs.map(f=>({f,y:f*f/100})),describe:p=>({ys:[p.y],category:0})};
 const result=adaptiveCurveSegments(base);
 assert.ok(!result.incomplete&&result.evaluations<97);
 assert.ok(result.segments.length>1);
 for(const [a,b] of result.segments)for(let j=0;j<=32;j++){
  const t=j/32,f=a.f+(b.f-a.f)*t;
  assert.ok(Math.abs(f*f/100-(a.y+(b.y-a.y)*t))<=.5+1e-12);
 }
 const linear=adaptiveCurveSegments({...base,sample:fs=>fs.map(f=>({f,y:2*f}))});
 assert.equal(linear.segments.length,1);assert.equal(linear.evaluations,5);
 const peak=adaptiveCurveSegments({...base,breaks:[39],sample:fs=>fs.map(f=>({f,y:100-Math.abs(f-39)}))});
 assert.equal(peak.segments.length,2);assert.ok(peak.segments.some(([a,b])=>a.f===39||b.f===39));
 const boundary=adaptiveCurveSegments({...base,sample:fs=>fs.map(f=>({f,y:f-39})),describe:p=>({ys:[p.y],category:Math.sign(p.y)})});
 assert.ok(!boundary.incomplete&&boundary.boundaryGaps>0);
 assert.ok(boundary.segments.every(([a,b])=>Math.sign(a.y)===Math.sign(b.y)));
 const limited=adaptiveCurveSegments({...base,maxPoints:5});
 assert.ok(limited.incomplete);assert.equal(limited.segments.length,0);
});
