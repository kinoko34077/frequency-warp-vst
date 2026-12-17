/** #77 Shared pure unit adapter: store only DSP canonical numbers.
 * Percent means normalized slider position (never percent of frequency). */
export const NOTE_NAMES=Object.freeze(["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"]);
const finite=x=>typeof x==="number"&&Number.isFinite(x);
export const UNIT_KINDS=Object.freeze({
 frequency:Object.freeze(["hz","note","percent"]),
 signedFrequency:Object.freeze(["signedNote","hz","percent"]),
 frequencySamples:Object.freeze(["hz","note","percent","samples"]),
 ratio:Object.freeze(["ratio","semitones","cents","percent"]),
 fraction:Object.freeze(["percent"]),
 signedRatio:Object.freeze(["ratio","percent"]),
 coordinate:Object.freeze(["coordinate","percent"]),
 integer:Object.freeze(["integer","percent"])
});
export const PARAMETER_KIND=Object.freeze({
 low:"frequency",high:"frequency","axis-pivot":"frequency",fundamental:"frequency",
 carrier:"frequency","sine-hz":"frequency",
 "virtual-root-f":"frequency","virtual-root-h":"frequency",
 "pitch-ratio":"ratio","axis-slope":"signedRatio",
 invert:"fraction",curvature:"fraction","shift-curvature":"fraction","zero-reflect":"fraction",
 "zero-decay":"fraction",wet:"fraction","a-reverb":"fraction",
 "graph-log":"fraction","a-quality":"fraction",
 "axis-shift":"coordinate","affine-offset":"signedFrequency","crusher-bits":"integer","crusher-hold":"frequencySamples","a-band":"integer",
 denominator:"integer",numerator:"integer","harmonic-index":"integer"
});
export function compatibleUnits(parameter){
 const kind=PARAMETER_KIND[parameter];if(!kind)throw RangeError("unknown parameter");
 return UNIT_KINDS[kind];
}
export function midiToHz(midi,reference=440){
  if(!finite(midi)||!finite(reference)||reference<=0)throw RangeError("invalid MIDI pitch");
  const exponent=(midi-69)/12,result=reference*2**exponent;
  return finite(result)&&result>0?result:2**(Math.log2(reference)+exponent);
}
export function hzToMidi(hz,reference=440){
  if(!finite(hz)||hz<=0||!finite(reference)||reference<=0)throw RangeError("invalid frequency");
  return 69+12*(Math.log2(hz)-Math.log2(reference));
}
export function noteCentsToHz(note,reference=440){
 if(!finite(reference)||reference<=0)throw RangeError("invalid tuning");
 const match=/^\s*([A-Ga-g])([#♯b♭]?)(-?\d+)(?:\s*([+-])\s*(\d+(?:\.\d+)?)\s*[c¢]?)?\s*$/.exec(String(note));
 if(!match)throw RangeError("音名は A4, C#4+25c, Bb3-12.5c の形式");
 const base={C:0,D:2,E:4,F:5,G:7,A:9,B:11}[match[1].toUpperCase()];
 const accidental=["#","♯"].includes(match[2])?1:["b","♭"].includes(match[2])?-1:0;
 const cents=match[4]?(match[4]==="-"?-1:1)*Number(match[5]):0;
 const midi=12*(Number(match[3])+1)+base+accidental+cents/100;
 const hz=midiToHz(midi,reference);
 if(!finite(hz)||hz<=0)throw RangeError("pitch outside numeric range");
 return hz;
}
export function pitchComponents(hz,digits=2,reference=440){
 if(!finite(hz)||hz<=0||!finite(reference)||reference<=0)throw RangeError("pitch requires positive Hz");
 const midi=hzToMidi(hz,reference);let m=Math.round(midi);
 let cents=Number(((midi-m)*100).toFixed(digits));
 if(cents>=50){m++;cents-=100;}
 const oct=Math.floor(m/12)-1;
 return {note:NOTE_NAMES[((m%12)+12)%12],octave:oct,cents};
}
export function hzToNoteCents(hz,digits=2,reference=440){
 const {note,octave,cents}=pitchComponents(hz,digits,reference);
 if(cents===0)return note+octave;
 // A small cent offset must remain valid note input rather than JS
 // scientific notation (the note grammar uses decimal cents).
 const decimal=digits>0?Math.abs(cents).toFixed(digits).replace(/0+$/,"").replace(/\.$/,""):String(Math.abs(cents));
 return note+octave+(cents>0?"+":"-")+decimal+"c";
}
// A signed displacement is not a negative pitch. Use the specified
// continuous signed pitch projection with a small linear zero neighborhood.
const PITCH_ZERO_HZ=.001;
export function signedPitchCoordinate(hz){
 const n=Math.abs(hz);
 return Math.sign(hz)*(n<PITCH_ZERO_HZ?n/PITCH_ZERO_HZ:1+Math.log2(n)-Math.log2(PITCH_ZERO_HZ));
}
export function signedPitchInverse(p){
 const n=Math.abs(p);
 return Math.sign(p)*(n<1?n*PITCH_ZERO_HZ:2**(Math.log2(PITCH_ZERO_HZ)+n-1));
}
export const semitonesToRatio=s=>Math.pow(2,s/12);
export function ratioToSemitones(r){
 if(!finite(r)||r<=0)throw RangeError("ratio must be positive");
 return 12*Math.log2(r);
}
export function parseView(value,unit,{id,fromRail,sampleRate,reference=440}={}){
 if(id&&!compatibleUnits(id).includes(unit))throw RangeError("unit incompatible with parameter");
 if(unit==="signedNote"){const s=String(value).trim().replace(/^−/,"-");if(s==="0")return 0;const negative=s.startsWith("-");return (negative?-1:1)*noteCentsToHz(s.replace(/^[+-]/,""),reference);}
 if(unit==="note")return (id==="carrier"||id==="crusher-hold")&&String(value).trim()==="0"?0:noteCentsToHz(value,reference);
 const x=Number(String(value).trim().replace(/(?:Hz|%|c)$/i,""));
 if(!finite(x))throw RangeError("invalid numeric value");
 if(unit==="percent"){
  if(x<0||x>100||typeof fromRail!=="function")throw RangeError("percent needs slider scale");
  return fromRail(x/100);
 }
 if(unit==="samples"){
  if(!finite(sampleRate)||sampleRate<=0||!Number.isSafeInteger(x)||x<0)
   throw RangeError("sample interval requires a nonnegative integer and sample rate");
  return x===0?0:sampleRate/x;
 }
 if(unit==="semitones"||unit==="cents")return semitonesToRatio(x/(unit==="cents"?100:1));
 return x;
}
/** Reciprocal sample-period view. Normalize only a count which reproduces
 * the requested canonical Hz exactly; never quantize arbitrary Hz. */
export function sampleInterval(value,sampleRate){
 if(!finite(value)||value<0||!finite(sampleRate)||sampleRate<=0)return {count:NaN,exact:false};
 if(value===0)return {count:0,exact:true};
 const count=sampleRate/value,nearest=Math.round(count);
 const exact=Number.isSafeInteger(nearest)&&nearest>0&&sampleRate/nearest===value;
 return {count:exact?nearest:count,exact};
}
export function formatView(value,unit,{id,toRail,sampleRate,digits=3,reference=440}={}){
 if(id&&!compatibleUnits(id).includes(unit))throw RangeError("unit incompatible with parameter");
 if(!finite(value))throw RangeError("invalid canonical number");
 if(unit==="signedNote")return value===0?"0":(value<0?"−":"")+hzToNoteCents(Math.abs(value),digits,reference);
 if(unit==="note")return value===0&&(id==="carrier"||id==="crusher-hold")?"0":hzToNoteCents(value,digits,reference);
 if(unit==="percent"){
  if(typeof toRail!=="function")throw RangeError("percent needs slider scale");
  return Number((100*toRail(value)).toFixed(digits));
 }
 if(unit==="samples"){
  if(!finite(sampleRate)||sampleRate<=0||value<0)throw RangeError("sample period needs rate and positive Hz");
  return Number(sampleInterval(value,sampleRate).count.toFixed(digits));
 }
 if(unit==="semitones"||unit==="cents")
  return Number((ratioToSemitones(value)*(unit==="cents"?100:1)).toFixed(digits));
 // Very small positive Hz must not be presented as 0 Hz: zero is a
 // different physical state (crusher freeze / DC / unavailable note).
 if(unit==="hz"&&value>0&&value<.05&&digits<=1)
  return Number(value.toPrecision(3));
 return Number(value.toFixed(digits));
}

/** Explicit edit/readback, not the ordinary compact display. Hz, ratios and
 * coordinates retain round-trip Float64 text; pitch is the codec's precision. */
export function preciseView(value,unit,options={}){
 if(unit==="note"||unit==="signedNote")return String(formatView(value,unit,{...options,digits:12}));
 if(unit==="percent"){
  const p=100*options.toRail(value);
  return finite(p)&&p>=0&&p<=100?String(p):"範囲外";
 }
 if(unit==="hz"||unit==="integer"||unit==="ratio"||unit==="coordinate")return String(value);
 if(unit==="samples"&&!(finite(options.sampleRate)&&options.sampleRate>0))return "—";
 return String(formatView(value,unit,{...options,digits:12}));
}

/** Compact ordinary display is a view policy, never a quantization operation.
 * Consumers may opt in without changing the existing formatView contract. */
export function compactNumber(value,{digits=2,fixed=false,limit=1e5}={}){
 if(!finite(value))return "—";
 if(value===0)return fixed?(0).toFixed(digits):"0";
 const abs=Math.abs(value),rounded=Number(value.toFixed(digits));
 if(abs>=limit||abs<.01||rounded===0){
   if(abs>=.001&&abs<.01)return String(Number(value.toPrecision(3)));
   return value.toExponential(2).replace("e+","e");
 }
 return fixed?value.toFixed(digits):String(rounded);
}
export function compactView(value,unit,options={}){
 if(unit==="signedNote")return value===0?"0":(value<0?"−":"")+hzToNoteCents(Math.abs(value),0,options.reference??440).replace(/c$/,"¢");
 if(unit==="note")return value===0&&(options.id==="carrier"||options.id==="crusher-hold")?"0":hzToNoteCents(value,0,options.reference??440).replace(/c$/,"¢");
 if(unit==="samples"){
  const {count,exact}=sampleInterval(value,options.sampleRate);
  if(!finite(count))return "—";
  const shown=compactNumber(count,{digits:2});
  return exact&&Number(shown)===count?shown:"≈"+shown;
 }
 if(unit==="integer")return String(value);
 if(unit==="percent"){
  const p=options.toRail(value)*100;
  if(!finite(p)||p<0||p>100)return "範囲外";
  if(p>0&&Number(p.toFixed(1))===0)return "<0.1";
  if(p<100&&Number(p.toFixed(1))===100)return ">99.9";
  return p.toFixed(1);
 }
 return compactNumber(value,{digits:[1,2,3].includes(options.displayDigits)?options.displayDigits:2,fixed:unit==="ratio"||unit==="coordinate"});
}
/** Bounded parseable UI edit seed; canonical value remains separate. */
export function editSeedView(value,unit,options={}){
 if(unit==="note"||unit==="signedNote")return String(formatView(value,unit,{...options,digits:3}));
 if(unit==="percent"){const p=100*options.toRail(value);return finite(p)&&p>=0&&p<=100?compactNumber(p,{digits:3}):"範囲外";}
 if(unit==="integer")return String(value);
 if(unit==="samples"){
  if(!finite(options.sampleRate)||options.sampleRate<=0)return "—";
  const {count}=sampleInterval(value,options.sampleRate),n=value===0?0:Math.max(1,Math.round(count));return Number.isSafeInteger(n)?String(n):"—";
 }
 if(unit==="hz"||unit==="ratio"||unit==="coordinate")return compactNumber(value,{digits:3});
 return compactNumber(Number(formatView(value,unit,{...options,digits:3})),{digits:3});
}
/** Ordinary Hz grid, independent from canonical mapping and view extent. */
export function niceHzTicks(low,high,pixels,minSpacing){
 const span=high-low;
 if(!finite(span)||span<=0||!(pixels>0)||!(minSpacing>0))return [];
 const ideal=span*minSpacing/pixels,pow=10**Math.floor(Math.log10(ideal));
 if(!(pow>0)||!finite(pow))return [];
 const step=([1,2,5,10].find(x=>x*pow>=ideal)??10)*pow;
 if(!finite(step)||!(step>0))return [];
 const start=Math.ceil(low/step),end=Math.floor(high/step),out=[];
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end))return out;
 const digits=Math.max(0,-Math.floor(Math.log10(step)));
 for(let i=start;i<=end&&out.length<=Math.ceil(pixels/minSpacing)+2;i++){
  const value=i*step;if(!finite(value)||value<low||value>high)continue;
  const label=digits>2||Math.abs(value)>=1e5?compactNumber(value,{digits:Math.min(12,digits),limit:1e5}):String(Number(value.toFixed(digits)));
  out.push({value,label});
 }
 return out;
}
