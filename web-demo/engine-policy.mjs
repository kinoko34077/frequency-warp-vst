/** Choose the engine from the final audible/displayed in-band curve.
 * The sampler is shared with the plot: Rust/WASM mapping + physical pivot,
 * ratio / shift, 0-Hz policy and Nyquist. The graph's zoom or logarithmic
 * axis *presentation* cannot affect the frequency mapping itself.
 *
 * A is chosen only for an overall descending trend of surviving in-band
 * frequencies (regression slope); short local fold kinks do not force A.
 * When no meaningful audible segment remains, choose B rather than
 * misreporting a direction.
 */
export function engineForInbandCurve(s,sampleOutput,sampleMany){
  const low=Number(s.low),high=Number(s.high);
  if((typeof sampleOutput!=="function"&&typeof sampleMany!=="function") ||
     !Number.isFinite(low)||!Number.isFinite(high)||high<=low)return 1;
  const points=[],inputs=Array.from({length:65},(_,i)=>low+(high-low)*(i/64));
  const outputs=typeof sampleMany==="function"?sampleMany(inputs):inputs.map(sampleOutput);
  for(let i=0;i<inputs.length;i++){
    const x=inputs[i],y=outputs[i];
    if(Number.isFinite(y)&&y>0)points.push([x,y]);
  }
  if(points.length<3)return 1;
  const xs=Math.max(...points.map(([x])=>Math.abs(x))),ys=Math.max(...points.map(([,y])=>Math.abs(y)));
  const normalized=points.map(([x,y])=>[x/xs,y/ys]);
  const xm=normalized.reduce((sum,[x])=>sum+x,0)/points.length;
  const ym=normalized.reduce((sum,[,y])=>sum+y,0)/points.length;
  let numerator=0,denominator=0;
  for(const [x,y] of normalized){
    numerator+=(x-xm)*(y-ym);
    denominator+=(x-xm)*(x-xm);
  }
  return denominator>0 && numerator<0 && (-numerator/denominator)*(ys/xs)>1e-6 ? 0 : 1;
}
