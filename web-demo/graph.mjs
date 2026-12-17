import {signedPitchCoordinate,signedPitchInverse,hzToMidi,midiToHz,compactNumber,niceHzTicks} from "./parameter-units.mjs";
import {DISPLAY_MIN,DISPLAY_MAX,graphSegments} from "./harmonics.mjs";
import {sampleHoldImage} from "./crusher-visual.mjs";
// Geometry only. Live mapping is supplied by the SAME compiled Rust/WASM
// function warp_map_frequency used by native streaming DSP.

/** Equal-scale 0..2000/20000Hz plot. The precrusher map comes from shared
 * Rust/WASM. ZOH image frequencies/weights use the analytic linear
 * sample-hold response; amplitude quantization is nonlinear and is NEVER
 * represented as a single deterministic function of the input frequency.
 */
/** Shared signed frequency coordinate; the legacy low-view special case remains
 * a display option. No signal mapping depends on this coordinate. */
export function graphAxisCoordinate(f,max,amount,lowView=false){
  const v=Math.abs(f),linear=v/max;
  const logarithmic=lowView?Math.max(0,Math.log(Math.max(.001,v)/.001)/Math.log(20000)):
    Math.log1p(v/20)/Math.log1p(max/20);
  return Math.sign(f)*((1-amount)*linear+amount*logarithmic);
}
export function graphAxisInverse(z,max,amount){
  if(z===0)return 0;
  const s=Math.sign(z),v=Math.abs(z);
  if(amount===0)return z*max;
  if(amount===1)return s*20*Math.expm1(v*Math.log1p(max/20));
  let lo=0,hi=Math.min(v*max/(1-amount),20*Math.expm1(v*Math.log1p(max/20)/amount));
  if(!Number.isFinite(hi))hi=Number.MAX_VALUE;
  for(let j=0;j<72;j++){const mid=lo+(hi-lo)/2;if(graphAxisCoordinate(mid,max,amount)<v)lo=mid;else hi=mid;}
  return s*(lo+(hi-lo)/2);
}
/** Independent view-axis projection. Legacy graphAxisCoordinate uses log1p,
 * which is intentionally retained for its existing consumers. The pitch
 * endpoint here uses the canonical signed musical coordinate (not log1p).
 * The fixed reference makes the blend independent of pan/zoom extents. */
export function graphPitchAxisCoordinate(f,amount,reference=2000){
 const linear=f/reference;
 if(amount===0)return linear;
 const pitch=signedPitchCoordinate(f)/signedPitchCoordinate(reference);
 return amount===1?pitch:(1-amount)*linear+amount*pitch;
}
export function graphPitchAxisInverse(z,amount,reference=2000){
 if(z===0)return 0;
 if(amount===0)return z*reference;
 const sign=Math.sign(z),v=Math.abs(z),norm=signedPitchCoordinate(reference);
 const edge=.001,edgeCoord=graphPitchAxisCoordinate(edge,amount,reference);
 if(v<=edgeCoord)return sign*(v/edgeCoord)*edge;
 if(amount===1)return signedPitchInverse(z*norm);
 // Search in the existing pitch coordinate, not an enormous linear-Hz
 // interval; this remains well conditioned over the finite Hz range.
 let lo=signedPitchCoordinate(edge),hi=signedPitchCoordinate(Number.MAX_VALUE);
 if(v>graphPitchAxisCoordinate(Number.MAX_VALUE,amount,reference))return sign*Infinity;
 const hz=p=>Math.min(Number.MAX_VALUE,signedPitchInverse(p));
 for(let i=0;i<64;i++){
  const mid=lo+(hi-lo)/2;
  if(graphPitchAxisCoordinate(hz(mid),amount,reference)<v)lo=mid;else hi=mid;
 }
 return sign*hz(lo+(hi-lo)/2);
}
/** Select measured SVG text intervals without changing marker positions.
 * Rows are laid out independently by the caller. Earliest ending interval
 * first maximizes the number of labels that fit the available width. */
export function layoutSvgLabels(labels,{min=-Infinity,max=Infinity,gap=2}={}){
 const candidates=Array.from(labels,(node,i)=>{
  node.removeAttribute("visibility");
  const {x,width}=node.getBBox();return {node,i,left:x,right:x+width};
 });
 candidates.sort((a,b)=>a.right-b.right||a.i-b.i);
 let right=min-gap,shown=0;
 for(const item of candidates){
  const fit=Number.isFinite(item.left)&&Number.isFinite(item.right)&&item.right>item.left&&item.left>=min&&item.right<=max&&item.left>=right+gap;
  if(fit){right=item.right;shown++;}else item.node.setAttribute("visibility","hidden");
 }
 return shown;
}
/** Semitone-aligned tick candidates on a pure pitch axis. Negative labels
 * remain signed Hz; positive labels can use the same pitch codec in the UI.
 * Choose one readable lattice (1/2/3/6/12 or multiple octaves). */
export function graphPitchTicks(low,high,pixels,spacing,project,reference=440){
 const ranges=[];
 for(const sign of [-1,1]){
  const min=Math.max(.001,sign<0?-high:low),max=sign<0?-low:high;
  if(max>=min&&Number.isFinite(max))ranges.push({sign,lo:hzToMidi(min,reference),hi:hzToMidi(max,reference)});
 }
 const steps=[1,2,3,6,12];
 for(let step=24;step<=49152;step*=2)steps.push(step);
 const zero=low<=0&&high>=0?[{value:0,label:"0"}]:[];
 const budget=Math.ceil(pixels/spacing)+2;
 for(const step of steps){
  if(ranges.reduce((n,r)=>n+Math.max(0,Math.floor(r.hi/step)-Math.ceil(r.lo/step)+1),zero.length)>budget)continue;
  const ticks=[...zero];
  for(const r of ranges)for(let i=Math.ceil(r.lo/step);i<=Math.floor(r.hi/step);i++){
   const value=r.sign*midiToHz(i*step,reference);
   if(Number.isFinite(value)&&value>=low&&value<=high)ticks.push({value,label:compactNumber(value)});
  }
  ticks.sort((a,b)=>a.value-b.value);
  if(ticks.some((t,i)=>i&&Math.abs(project(t.value)-project(ticks[i-1].value))<spacing))continue;
  const near=niceHzTicks(Math.max(low,-.001),Math.min(high,.001),pixels,spacing);
  for(const t of near)if(ticks.every(x=>Math.abs(project(x.value)-project(t.value))>=spacing))ticks.push(t);
  return ticks.sort((a,b)=>a.value-b.value);
 }
 return zero;
}
/** Adaptive polyline segments. Projected coordinates are CSS pixels.
 * The caller supplies semantic breakpoints and a batch evaluator; this
 * module knows nothing about DSP or frequency mapping. No segment is
 * emitted on a failed test, exhausted budget, or unresolved category
 * boundary. Boundary gaps are bounded horizontally, not filled by an
 * invented line. The quartile test is an estimate, not an analytic
 * bound on the error between all possible samples. */
export function adaptiveCurveSegments({start,end,breaks=[],sample,projectX,unprojectX,describe,
 tolerance=.5,boundaryWidth=.125,maxPoints=8192,maxDepth=24}){
 const segments=[];let evaluations=0,incomplete=false,boundaryGaps=0;
 if(!(end>start))return {segments,evaluations,incomplete,boundaryGaps};
 const seeds=[...new Set([start,...breaks.filter(f=>Number.isFinite(f)&&f>start&&f<end),end])].sort((a,b)=>a-b);
 const cache=new Map();
 function read(values){
  const missing=[...new Set(values.filter(f=>!cache.has(f)))];
  if(evaluations+missing.length>maxPoints){incomplete=true;return false;}
  if(missing.length){const rows=sample(missing);evaluations+=missing.length;
   if(rows.length!==missing.length)throw Error("curve batch length mismatch");
   missing.forEach((f,i)=>cache.set(f,{row:rows[i],x:projectX(f),...describe(rows[i])}));
  }
  return true;
 }
 if(!read(seeds))return {segments,evaluations,incomplete,boundaryGaps};
 let pending=seeds.slice(1).map((b,i)=>({a:seeds[i],b,depth:0}));
 while(pending.length){
  const requests=pending.map(({a,b})=>{
   const x0=cache.get(a).x,x1=cache.get(b).x;
   const probes=[.25,.5,.75].map(t=>Math.max(a,Math.min(b,unprojectX(x0+(x1-x0)*t)))).filter(f=>Number.isFinite(f)&&f>a&&f<b);
   return [...new Set(probes)];
  });
  if(!read(requests.flat()))break;
  const next=[];
  for(let i=0;i<pending.length;i++){
   const {a,b,depth}=pending[i],fa=cache.get(a),fb=cache.get(b),probes=requests[i],rows=[fa,...probes.map(f=>cache.get(f)),fb];
   const width=fb.x-fa.x;
   if(!Number.isFinite(width)||width<0){incomplete=true;continue;}
   const valid=rows.every(p=>p.ys.every(Number.isFinite));
   const same=rows.every(p=>p.category===fa.category);
   const accurate=valid&&rows.every(p=>{
    const t=width>0?(p.x-fa.x)/width:0;
    return p.ys.length===fa.ys.length&&p.ys.every((y,k)=>Math.abs(y-(fa.ys[k]+(fb.ys[k]-fa.ys[k])*t))<=tolerance);
   });
   if(same&&accurate){segments.push([fa.row,fb.row]);continue;}
   if(!same&&width<=boundaryWidth){boundaryGaps++;continue;}
   // A nonrepresentable midpoint or exhausted refinement must not draw
   // the unchecked interval. Preserve other already accepted segments.
   const mid=probes[Math.floor(probes.length/2)];
   if(depth>=maxDepth||!(mid>a&&mid<b)){incomplete=true;continue;}
   next.push({a,b:mid,depth:depth+1},{a:mid,b,depth:depth+1});
  }
  pending=next;
 }
 segments.sort((a,b)=>a[0].f-b[0].f);
 return {segments,evaluations,incomplete,boundaryGaps};
}
export function drawFrequencyGraph(canvas,settings,warp,translate,maxHz=DISPLAY_MAX,logAmount=0) {
  const ratio=Math.min(globalThis.devicePixelRatio||1,2);
  const MAX=maxHz;
  const size=Math.max(250,Math.round(canvas.getBoundingClientRect().width*ratio));
  canvas.width=size;canvas.height=size;
  const ctx=canvas.getContext("2d");
  // Plot *inside* the canvas is square, not just the outer canvas.
  // Thus 100 Hz has equal physical extent on both x and y axes.
  const side=size-52*ratio,left=38*ratio,top=12*ratio;
  const right=left+side,bottom=top+side;
  const width=side,height=side;
  const amount=Math.min(1,Math.max(0,logAmount));
  // log1p keeps zero physically on both axes. Unlike ln(f/20),
  // there is no artificial discontinuity/clamp below 20Hz.
  const position=f=>{
    return Math.max(0,Math.min(1,graphAxisCoordinate(Math.max(0,f),MAX,amount,MAX===20)));
  };
  const x=f=>left+position(f)*width;
  const y=f=>bottom-position(f)*height;
  ctx.clearRect(0,0,size,size);
  ctx.fillStyle="#081a1f";ctx.fillRect(left,top,width,height);
  // The segment below L remains visible as a dashed reference, not claimed
  // as an audible processed frequency or a false line within the band.
  const cutoff=Math.min(MAX,Math.max(.001,settings.low));
  if(cutoff>.001){
    ctx.save();ctx.strokeStyle="#66858a";ctx.globalAlpha=.75;
    ctx.setLineDash([2*ratio,3*ratio]);ctx.lineWidth=ratio*.7;
    ctx.beginPath();ctx.moveTo(x(.001),y(.001));ctx.lineTo(x(cutoff),y(cutoff));ctx.stroke();
    ctx.restore();
  }
  {
    const lo=Math.max(DISPLAY_MIN,settings.low),hi=Math.min(MAX,settings.high);
    if(hi>lo){ctx.fillStyle="rgba(60,212,168,.12)";ctx.fillRect(x(lo),top,x(hi)-x(lo),height);}
  }
  ctx.font=(10*ratio)+"px system-ui";ctx.textAlign="center";ctx.textBaseline="top";
  ctx.strokeStyle="#244149";ctx.lineWidth=ratio;
  const ticks=logAmount>=.5?
    (MAX===20?[.001,.01,.1,1,5,10,20]:MAX===20000?[0,20,50,100,200,500,1000,2000,5000,10000,20000]:[0,20,50,100,200,500,1000,2000]):
    (MAX===20?[.001,5,10,15,20]:MAX===20000?[0,5000,10000,15000,20000]:[0,500,1000,1500,2000]);
  let lastTick=-Infinity;
  for(const value of ticks){
    const xx=x(value),yy=y(value);
    if(xx-lastTick<27*ratio&&value!==MAX)continue;
    lastTick=xx;
    ctx.beginPath();ctx.moveTo(xx,top);ctx.lineTo(xx,bottom);
    ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();
    ctx.fillStyle="#9cb7bb";
    ctx.fillText(value>=1000?(value/1000)+"k":String(value),xx,bottom+5*ratio);
    ctx.textAlign="right";ctx.textBaseline="middle";
    ctx.fillText(value>=1000?(value/1000)+"k":String(value),left-5*ratio,yy);
    ctx.textAlign="center";ctx.textBaseline="top";
  }
  ctx.setLineDash([4*ratio,5*ratio]);ctx.strokeStyle="#70878b";ctx.globalAlpha=.13+.75*(1-(settings.wet??1));
  ctx.beginPath();ctx.moveTo(left,bottom);ctx.lineTo(right,top);ctx.stroke();ctx.setLineDash([]);ctx.globalAlpha=1;
  {
    for(const [hz,label] of [[settings.low,"L"],[settings.high,"H"]]){
      if(hz<DISPLAY_MIN||hz>MAX)continue;
      const xx=x(hz);ctx.setLineDash([3*ratio,3*ratio]);ctx.strokeStyle="#e1b67b";
      ctx.beginPath();ctx.moveTo(xx,top);ctx.lineTo(xx,bottom);ctx.stroke();ctx.setLineDash([]);
      ctx.fillStyle="#e1b67b";ctx.fillText(label,xx,top+4*ratio);
    }
  }
  // Explicit pivot/anchor (not a generic "reference" hidden in F/m).
  // Same physical square scale is used on x and y.
  if(settings.axisPivot>=DISPLAY_MIN && settings.axisPivot<=MAX){
    const xx=x(settings.axisPivot);
    ctx.save();ctx.setLineDash([3*ratio,5*ratio]);ctx.strokeStyle="#ffd37e";
    ctx.beginPath();ctx.moveTo(xx,top);ctx.lineTo(xx,bottom);ctx.stroke();
    ctx.restore();ctx.fillStyle="#ffd37e";ctx.textAlign="center";
    ctx.fillText("起点",xx,top+5*ratio);
  }
  // Pixel-uniform sampling is essential when the x axis is logarithmic.
  // A linear 512-bin frequency grid gave almost no line detail below 100 Hz
  // in the 20 kHz view despite spreading that range across much of the plot.
  const inversePosition=t=>{
    if(amount===0)return Math.max(.001,MAX*t);
    if(amount===1)return MAX===20?.001*Math.exp(Math.log(20000)*t):20*Math.expm1(Math.log1p(MAX/20)*t);
    let lower=0,upper=MAX;
    for(let j=0;j<20;j++){
      const mid=(lower+upper)/2;
      if(position(mid)<t)lower=mid;else upper=mid;
    }
    return (lower+upper)/2;
  };
  const rows=graphSegments(settings,warp,translate,MAX,inversePosition);
  const crushing=settings.crusherBits>0&&(settings.crusherHold>1||settings.crusherHold===0);
  const effectiveHz=settings.crusherHold>0?
    settings.sampleRate/settings.crusherHold:0;
  canvas.dataset.crusherSpectrum=crushing?
    (effectiveHz===0?"dc-frozen":"linear-zoh-images-before-quantizer"):"none";
  canvas.dataset.crusherUpdateHz=String(effectiveHz);
  canvas.dataset.crusherMirrorHz=String(effectiveHz/2);
  if(crushing){
    // Horizontal mirror boundaries in the ACTUAL output-frequency axis:
    // the fundamental Nyquist reflection is y=F_hold/2.
    const mirror=effectiveHz/2;
    if(effectiveHz>0&&mirror<=MAX){
      ctx.save();ctx.strokeStyle="#f2bb79";ctx.lineWidth=.7*ratio;
      for(let m=0;m<8;m++){
        const frequency=(m+.5)*effectiveHz;
        if(frequency>MAX)break;
        ctx.globalAlpha=m===0?.65:.18;
        const yy=y(frequency);
        ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();
        if(m===0){ctx.globalAlpha=.92;ctx.fillStyle="#f2bb79";
          ctx.font=(9*ratio)+"px system-ui";ctx.textAlign="left";
          ctx.fillText("y="+Number(mirror.toFixed(2))+"Hz (Fs′/2)",left+3*ratio,yy-8*ratio);
        }
      }
      ctx.restore();
    }else if(effectiveHz===0){
      // At zero update frequency the actual held result is DC, not an
      // audio-frequency tone. DC lies at the true graph origin.
      ctx.save();ctx.strokeStyle="#f2bb79";ctx.lineWidth=1.2*ratio;
      ctx.globalAlpha=.7;ctx.beginPath();ctx.moveTo(left,bottom);
      ctx.lineTo(right,bottom);ctx.stroke();
      ctx.fillStyle="#f2bb79";ctx.font=(9*ratio)+"px system-ui";
      ctx.fillText("y=0Hz / sample frozen",left+3*ratio,bottom-8*ratio);
      ctx.restore();
    }
  }

  const wet=Math.min(1,Math.max(0,settings.wet??1));
  // Real PCM has multiple images after the held-sample step.
  // For visual legibility we plot baseband + two adjacent images and
  // an optional pre-crusher k=0 image; each uses the correct |H_N|.
  // These are representative EXACT sinusoidal kernel lines only, not a
  // complete spectrum of arbitrary audio after nonlinear quantization.
  const imageOffsets=crushing&&effectiveHz>0?
    [{delta:0,primary:true},{delta:-1,primary:false},
      {delta:1,primary:false},{delta:-2,primary:false},
      {delta:2,primary:false},{direct:true,primary:false}]:
    [{primary:true}];
  for(let channel=0;channel<(settings.ringEnabled?2:1);channel++){
    for(const imageVariant of imageOffsets){
      ctx.save();ctx.lineWidth=(imageVariant.primary?1.35:.85)*ratio;
      ctx.strokeStyle=imageVariant.primary?
        (channel===0?"#66e9ba":"#f0b97b"):"#e5a769";
      let previous=null;
      for(const point of rows){
        const before=point.outputs[channel];
        if(!Number.isFinite(before)){previous=null;continue;}
        const ampAfterReflect=point.reflected?
          Math.max(0,Math.min(1,point.reflectionGain??1)):1;
        const ringSideband=settings.ringEnabled&&point.inside?.5:1;
        let outputHz=before,amplitude=1,order=0;
        if(crushing&&effectiveHz>0){
          const baseOrder=-Math.round(before/effectiveHz);
          order=imageVariant.direct?0:baseOrder+(imageVariant.delta||0);
          if(imageVariant.direct&&order===baseOrder){previous=null;continue;}
          const image=sampleHoldImage(before,order,settings.sampleRate,settings.crusherHold);
          outputHz=image.frequency;amplitude=image.amplitude;
        }
        if(!Number.isFinite(outputHz)||outputHz<0||outputHz>MAX ||
          amplitude<1e-5){previous=null;continue;}
        const gain=wet*ampAfterReflect*ringSideband*amplitude;
        const current={x:x(point.f),y:y(outputHz),gain,order,
          inside:point.inside,reflected:Boolean(point.reflected)};
        if(previous&&previous.order===current.order&&
           previous.inside===current.inside &&
           previous.reflected===current.reflected &&
           Math.abs(current.y-previous.y)<height*.32){
          ctx.globalAlpha=Math.min(1,(current.gain+previous.gain)/2);
          if(ctx.globalAlpha>1e-4){
            ctx.setLineDash(current.inside?[]:[2*ratio,4*ratio]);
            ctx.beginPath();ctx.moveTo(previous.x,previous.y);
            ctx.lineTo(current.x,current.y);ctx.stroke();
          }
        }
        previous=current;
      }
      ctx.restore();
    }
  }
  ctx.globalAlpha=1;
  ctx.fillStyle="#b4c6c5";ctx.font=(11*ratio)+"px system-ui";
  ctx.textAlign="center";ctx.textBaseline="alphabetic";
  ctx.fillText("Input f (Hz)",(left+right)/2,size-3*ratio);
  ctx.save();ctx.translate(11*ratio,(top+bottom)/2);ctx.rotate(-Math.PI/2);
  ctx.fillText("Output f′ (Hz)",0,0);ctx.restore();
}
