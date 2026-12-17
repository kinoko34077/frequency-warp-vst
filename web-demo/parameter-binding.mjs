/** #79 Declarative parameter binding and rail-aware snap contract.
 * Independent of DOM, native host IDs, and Rust DSP. The underlying canonical
 * Float64 value must never be rewritten on a display-unit selection.
 */
import {
  compatibleUnits, parseView, formatView, ratioToSemitones,
  semitonesToRatio, compactView, sampleInterval, signedPitchCoordinate, signedPitchInverse, hzToMidi, midiToHz
} from "./parameter-units.mjs";

const finite = value => typeof value === "number" && Number.isFinite(value);
const requireFinite = (value, name) => {
  if (!finite(value)) throw new RangeError(name+" must be finite");
  return value;
};
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// Unit metadata does not own a parameter's limits/defaults/slider transfer.
export const UNIT_REGISTRY = Object.freeze({
  hz: Object.freeze({label:"Hz", dimension:"frequency", snapAxis:"hz"}),
  samples: Object.freeze({label:"サンプル数", dimension:"frequency", snapAxis:"samples"}),
  note: Object.freeze({label:"音名＋セント", dimension:"frequency", snapAxis:"midi"}),
  signedNote: Object.freeze({label:"符号付き音高",dimension:"frequency",snapAxis:"signed-midi"}),
  percent: Object.freeze({label:"%", dimension:"rail", snapAxis:"rail", requiresRail:true}),
  ratio: Object.freeze({label:"倍", dimension:"ratio-or-slope", snapAxis:"canonical"}),
  semitones: Object.freeze({label:"半音", dimension:"ratio", snapAxis:"semitones"}),
  cents: Object.freeze({label:"cent", dimension:"ratio", snapAxis:"cents"}),
  coordinate: Object.freeze({label:"座標", dimension:"coordinate", snapAxis:"canonical"}),
  integer: Object.freeze({label:"整数", dimension:"integer", snapAxis:"canonical"})
});

/** A selectable projection belongs to the physical rail, not the DSP value.
 * Percent retains the projection; selecting Hz/note/samples changes it.
 * Nonfrequency controls remain linear. No independent canonical state. */
export function createUnitAwareRail(getSpan,{positivePitch=false,signedPitch=false,projection=positivePitch?"pitch":"linear",sampleRate=null}={}){
 const pitchCapable=positivePitch||signedPitch,sampleCapable=typeof sampleRate==="function";
 const validMode=next=>sampleCapable&&next==="samples"?"samples":pitchCapable&&next==="pitch"?"pitch":"linear";
 let mode=validMode(projection);
 // A count of zero is the distinct freeze command, not the limit Fs/Hz.
 // Reserve one existing rail step for that isolated point. On the positive
 // segment, log(count) increases precisely as log(Hz) decreases.
 const sampleSpan=()=>{
  const [lo,hi]=getSpan(),fs=sampleRate();
  const floor=lo>0?lo:Math.max(Number.MIN_VALUE,Math.min(hi/2||hi,(finite(fs)&&fs>0?fs:hi)/Number.MAX_SAFE_INTEGER));
  return {lo,hi,floor,first:lo===0?.0001:0};
 };
 const logRatio=(hi,lo)=>{const d=(hi-lo)/lo;return finite(d)?Math.log1p(d):Math.log(hi)-Math.log(lo);};
 const samplePosition=value=>{
  const {lo,hi,floor,first}=sampleSpan();
  if(value===0)return lo===0?0:-1;
  if(value>hi||value<0)return -1;
  if(value<floor)return 2;
  if(value===hi||floor===hi)return first;
  if(value===floor)return 1;
  return first+(1-first)*logRatio(hi,value)/logRatio(hi,floor);
 };
 const sampleFrequency=p=>{
  const {lo,hi,floor,first}=sampleSpan();
  if(p===0&&lo===0)return 0;
  if(p<=first||floor===hi)return hi;
  if(p===1)return floor;
  const delta=-logRatio(hi,floor)*(p-first)/(1-first),direct=hi*Math.exp(delta);
  return clamp(direct>0&&finite(direct)?direct:Math.exp(Math.log(hi)+delta),floor,hi);
 };
 const project=v=>mode==="linear"?v:signedPitch?signedPitchCoordinate(v):Math.log(v);
 const inverse=v=>mode==="linear"?v:signedPitch?signedPitchInverse(v):Math.exp(v);
 const api={
  toPosition(value){
   if(mode==="samples")return samplePosition(value);
   const [lo,hi]=getSpan();if(value===lo)return 0;if(value===hi)return 1;
   const a=project(lo),b=project(hi),v=project(value);if(Number.isFinite(b-a))return (v-a)/(b-a);const scale=Math.max(Math.abs(a),Math.abs(b));return (v/scale-a/scale)/(b/scale-a/scale);
  },
  fromPosition(p){
   if(mode==="samples")return sampleFrequency(p);
   const [lo,hi]=getSpan();if(p===0)return lo;if(p===1)return hi;
   const a=project(lo),b=project(hi);return inverse(Number.isFinite(b-a)?a+(b-a)*p:a*(1-p)+b*p);
  }
 };
 if(pitchCapable||sampleCapable)Object.assign(api,{
  getProjection:()=>mode,
  restoreProjection:next=>{mode=validMode(next);},
  selectUnit:unit=>{if(unit==="hz")mode="linear";else if(unit==="note"||unit==="signedNote")mode=validMode("pitch");else if(unit==="samples"&&sampleCapable)mode="samples";}
 });
 return Object.freeze(api);
}

/** A rail maps canonical values to normalized physical positions, [0,1].
 * A discontinuous special value (e.g. pivot 0 Hz) must be handled by its
 * caller-provided rail functions, never by treating % as percentage of Hz.
 */
export function defineParameter({id, min, max, defaultValue, units, rail,
    digits=3, snap=null, snapByUnit=null, sampleRate=null, reference=()=>440}) {
  const compatible = compatibleUnits(id); // typed authority from #77
  requireFinite(min, "min"); requireFinite(max, "max");
  requireFinite(defaultValue, "defaultValue");
  if (min >= max || defaultValue < min || defaultValue > max)
    throw new RangeError("invalid parameter bounds/default");
  if (!Number.isInteger(digits) || digits < 0 || digits > 12)
    throw new RangeError("digits must be 0..12");
  if (!Array.isArray(units) || units.length === 0 || new Set(units).size !== units.length ||
      units.some(unit => !compatible.includes(unit) || !UNIT_REGISTRY[unit]))
    throw new RangeError("invalid units for parameter");
  if (rail !== undefined && (typeof rail?.toPosition !== "function" ||
      typeof rail?.fromPosition !== "function"))
    throw new TypeError("rail requires toPosition and fromPosition");
  if (units.includes("samples") && typeof sampleRate!=="function")
    throw new TypeError("sample count unit requires sample rate provider");
  if (units.includes("percent") && !rail)
    throw new RangeError("percentage requires the parameter's actual rail transfer");
  const parseSnapSpec=(config)=>{
    if(config===false || config===null)return null;
    const {unit, mode, step, origin=0, targets, thresholdPx=6, enabled=true,
      during=["slider"]} = config;
    if(typeof enabled!=="boolean")throw new TypeError("snap enabled must be boolean");
    if(!units.includes(unit))throw new RangeError("snap unit must be enabled for this parameter");
    if(!rail)throw new RangeError("snap needs physical rail transfer");
    if(!finite(thresholdPx)||thresholdPx<0)throw new RangeError("snap thresholdPx must be nonnegative");
    if(!Array.isArray(during)||during.some(v=>!["slider","typed"].includes(v))||
        new Set(during).size!==during.length)
      throw new RangeError("invalid snap input modes");
    if(mode==="step"){
      if(!finite(step)||step<=0||!finite(origin))
        throw new RangeError("step snap needs positive step and finite origin");
    }else if(mode==="targets"){
      if(!Array.isArray(targets)||!targets.length||targets.some(v=>!finite(v)))
        throw new RangeError("targets snap needs numeric target values");
    }else throw new RangeError("unknown snap mode");
    return Object.freeze({unit,mode,step,origin,enabled,
      targets:targets?Object.freeze([...targets]):undefined,
      thresholdPx,during:Object.freeze([...during])});
  };
  const snapConfig=parseSnapSpec(snap);
  if(snapByUnit!==null&&(typeof snapByUnit!=="object"||Array.isArray(snapByUnit)))
    throw new TypeError("snapByUnit must be a per-unit options object");
  const unitSnaps=Object.create(null);
  for(const [unit,rule] of Object.entries(snapByUnit||{})){
    if(!units.includes(unit)||rule===null)throw new RangeError("invalid per-unit snap declaration");
    if(rule===false){unitSnaps[unit]=null;continue;}
    // Every override is keyed by active display unit, but may snap on any
    // compatible axis (e.g. percent view with custom Hz target anchors).
    unitSnaps[unit]=parseSnapSpec(rule);
  }
  return Object.freeze({id, min, max, defaultValue, units:Object.freeze([...units]),
    rail:rail ? Object.freeze({toPosition:rail.toPosition,fromPosition:rail.fromPosition,...(rail.selectUnit?{selectUnit:rail.selectUnit,getProjection:rail.getProjection,restoreProjection:rail.restoreProjection}:{})}) : null,
    digits, snap:snapConfig, snapByUnit:Object.freeze(unitSnaps),sampleRate,reference});
}

function toSnapCoordinate(value, unit, descriptor) {
  if (unit === "note") {
    if (value <= 0) return NaN; // no pitch representation for 0 Hz
    return hzToMidi(value,descriptor.reference?.()??440);
  }
  if (unit === "semitones" || unit === "cents")
    return ratioToSemitones(value) * (unit === "cents" ? 100 : 1);
  if (unit === "percent") return descriptor.rail.toPosition(value) * 100;
  return value;
}
function fromSnapCoordinate(value, unit, descriptor) {
  if (unit === "note") return midiToHz(value,descriptor.reference?.()??440);
  if (unit === "semitones" || unit === "cents")
    return semitonesToRatio(value / (unit === "cents" ? 100 : 1));
  if (unit === "percent") return descriptor.rail.fromPosition(value / 100);
  return value;
}
function checkedRailPosition(descriptor, value) {
  const pos = requireFinite(descriptor.rail.toPosition(value), "rail position");
  if (pos < -1e-9 || pos > 1+1e-9)
    throw new RangeError("rail coordinate must be within [0,1]");
  return clamp(pos, 0, 1);
}

/** Snap by actual pixel distance, NOT raw Hz/cent distance.
 * Nearby grid values are separately projected onto the physical rail.
 */
/** Shared default gesture policy: 1% of the actual rail and 1 musical
 * semitone in note view; individual snapByUnit rules override this.
 * Other views retain their explicitly declared historical snap policy.
 * This determines a gesture's target; it does not mutate the preference. */
export function snapPolicyForUnit(descriptor, unit){
  if(unit==null)return descriptor.snap;
  if(!descriptor.units.includes(unit))throw new RangeError("snap view is incompatible");
  if(Object.prototype.hasOwnProperty.call(descriptor.snapByUnit||{},unit))
    return descriptor.snapByUnit[unit];
  if(unit==="percent")return Object.freeze({
    unit:"percent",mode:"step",step:1,origin:0,enabled:true,
    targets:undefined,thresholdPx:6,during:Object.freeze(["slider"])
  });
  if(unit==="signedNote")return Object.freeze({unit:"signedNote",mode:"step",step:1,origin:0,enabled:true,thresholdPx:6,during:Object.freeze(["slider"])});
  if(unit==="note")return descriptor.snap?.unit==="note"?descriptor.snap:Object.freeze({
    unit:"note",mode:"step",step:1,origin:0,enabled:true,
    targets:undefined,thresholdPx:6,during:Object.freeze(["slider"])
  });
  return descriptor.snap;
}
/** Step the chosen view without quantizing the stored value first.
 * Percentage means the actual rail position, not a percentage of Hz.
 * Zero has no pitch: signed-note stepping leaves it via a small Hz seed;
 * crossing zero explicitly remains available in Hz/percent. */
export function stepParameterValue(d,value,direction,{unit=d.units[0],snapEnabled=true,displayDigits=2}={}){
  requireFinite(value,"value");
  if(!d.units.includes(unit)||![-1,1].includes(direction))throw new RangeError("invalid step");
  const sign=unit==="signedNote"?Math.sign(value):1;
  const note=unit==="note"||unit==="signedNote";
  if(unit==="samples"){
    const rate=d.sampleRate?.();if(!finite(rate)||rate<=0)return value;
    const {count}=sampleInterval(value,rate);
    if(!finite(count)||count>Number.MAX_SAFE_INTEGER)return value;
    const next=direction>0?Math.floor(count)+1:Math.max(0,Math.ceil(count)-1);
    if(!Number.isSafeInteger(next))return value;
    const hz=next===0?0:rate/next;
    return finite(hz)&&hz>=d.min&&hz<=d.max?hz:value;
  }
  if(note&&value===0)return unit==="signedNote"||d.min===0?clamp(direction*.001,d.min,d.max):value;
  const axis=note?"note":unit;
  const c=toSnapCoordinate(note?Math.abs(value):value,axis,d);
  if(!finite(c)||unit==="percent"&&(c<0||c>100))return value;
  const dir=direction*(note?sign:1);
  const snap=note&&snapEnabled&&snapPolicyForUnit(d,unit)?.enabled;
  let q=note?(snap?1:.01):unit==="percent"?.1:unit==="integer"?1:10**-displayDigits;
  if(!note&&["hz","ratio","coordinate"].includes(unit)&&value!==0&&(Math.abs(value)>=1e5||Math.abs(value)<.01))
    q=Math.max(Number.MIN_VALUE,10**(Math.floor(Math.log10(Math.abs(value)))-2));
  let target=snap?(dir>0?Math.floor(c+1e-10)+1:Math.ceil(c-1e-10)-1):c+dir*q;
  const opts={id:d.id,toRail:d.rail?.toPosition,reference:d.reference?.()??440,sampleRate:d.sampleRate?.(),displayDigits};
  const show=x=>compactView(x,unit,opts);
  for(let i=0;i<4;i++,target+=dir*q){
    const x=fromSnapCoordinate(unit==="percent"?clamp(target,0,100):target,axis,d)*(note?sign:1);
    if(!finite(x))return value;
    const next=clamp(x,d.min,d.max);
    // Percent is physical rail travel, which may run opposite to Hz.
    const delta=unit==="percent"?toSnapCoordinate(next,unit,d)-c:next-value;
    if(delta*direction>0&&(show(next)!==show(value)||next===d.min||next===d.max))return next;
  }
  return value;
}
/** A positive-frequency rail is a viewport, not a canonical limit.
 * Keep finite ordered endpoints, bounded only by the descriptor's domain. */
export function validFrequencySpan(span,min,max){
 return Array.isArray(span)&&span.length===2&&span.every(Number.isFinite)&&span[0]>=min&&span[1]<=max&&span[0]<span[1]&&(min<=0||span[0]>0&&Math.log(span[0])<Math.log(span[1]));
}
export function extendFrequencySpan(span,value,min,max){
 if(!validFrequencySpan(span,min,max)||!Number.isFinite(value)||value<min||value>max)return span;
 const [lo,hi]=span;
 if(value<lo)return [Math.max(min,value<0?value*10:value/10||value),hi];
 if(value>hi)return [lo,Math.min(max,value>0?value*10:value/10)];
 return span;
}
export function snappedValue(descriptor, value, {origin="slider", railPixels, unit=null}={}) {
  requireFinite(value, "value");
  const spec = snapPolicyForUnit(descriptor,unit);
  if (!spec || !spec.enabled || !spec.during.includes(origin)) return value;
  if (!finite(railPixels) || railPixels <= 0)
    throw new RangeError("snapping requires positive railPixels");
  const rawPos = checkedRailPosition(descriptor, value);
  if(spec.unit==="signedNote"){
    if(value===0)return 0;
    const reference=descriptor.reference?.()??440,sign=Math.sign(value),midi=hzToMidi(Math.abs(value),reference);
    const candidates=[0,...[Math.floor(midi),Math.ceil(midi)].map(m=>sign*midiToHz(m,reference))];
    let best=value,distance=Infinity;
    for(const candidate of candidates){if(candidate<descriptor.min||candidate>descriptor.max||!finite(candidate))continue;const p=descriptor.rail.toPosition(candidate);if(p<0||p>1||!finite(p))continue;const d=Math.abs(p-rawPos)*railPixels;if(d<=spec.thresholdPx&&d<distance){best=candidate;distance=d;}}
    return best;
  }
  const coord = toSnapCoordinate(value, spec.unit, descriptor);
  if (!finite(coord)) return value;
  const candidates = spec.mode === "targets" ? spec.targets : (() => {
    const index = (coord - spec.origin) / spec.step;
    if (!finite(index)) return [];
    return [Math.floor(index), Math.ceil(index)].map(k => spec.origin + k * spec.step);
  })();
  let best = value, nearestPx = Infinity;
  for (const target of candidates) {
    const numeric = fromSnapCoordinate(target, spec.unit, descriptor);
    if (!finite(numeric) || numeric < descriptor.min || numeric > descriptor.max) continue;
    const pixelDistance = Math.abs(checkedRailPosition(descriptor, numeric) - rawPos) * railPixels;
    if (pixelDistance < nearestPx) {nearestPx = pixelDistance; best = numeric;}
  }
  return nearestPx <= spec.thresholdPx ? best : value;
}

/** State-mutating operations notify at most once per user action.
 * notify:false supports derivations (e.g. H<->P) controlled by an outer event.
 */
export function createParameterBinding(descriptor, {initialValue=descriptor.defaultValue,
    initialUnit=descriptor.units[0], onChange=()=>{}}={}) {
  if (!descriptor?.id || typeof onChange !== "function")
    throw new TypeError("invalid descriptor or callback");
  if (!descriptor.units.includes(initialUnit)) throw new RangeError("invalid initial unit");
  let canonical = requireFinite(initialValue, "initialValue"), unit = initialUnit;
  descriptor.rail?.selectUnit?.(unit);
  if (canonical < descriptor.min || canonical > descriptor.max)
    throw new RangeError("initial value outside bounds");
  let notifying = false;
  const commit = (next, {origin="program", notify=true, snap=false,
      railPixels, overflow="clamp", snapUnit}={}) => {
    if (notifying) throw new Error("reentrant parameter update");
    requireFinite(next, "parameter value");
    if (!["clamp", "reject"].includes(overflow)) throw new RangeError("invalid overflow policy");
    if (overflow === "reject" && (next < descriptor.min || next > descriptor.max))
      throw new RangeError("parameter value outside bounds");
    next = clamp(next, descriptor.min, descriptor.max);
    if (snap) next = snappedValue(descriptor, next, {origin, railPixels,
      unit:snapUnit??(origin==="slider"?unit:null)});
    if (Object.is(next, canonical)) return canonical;
    const previous = canonical;
    canonical = next;
    if (notify) {
      notifying = true;
      try {onChange(Object.freeze({id:descriptor.id, value:canonical, previous, origin}));}
      finally {notifying = false;}
    }
    return canonical;
  };
  return Object.freeze({
    get value(){return canonical;},
    get unit(){return unit;},
    get descriptor(){return descriptor;},
    selectUnit(nextUnit){
      if (!descriptor.units.includes(nextUnit)) throw new RangeError("incompatible unit");
      descriptor.rail?.selectUnit?.(nextUnit);
      unit = nextUnit; // never rounds/reassigns canonical DSP state
      return unit;
    },
    display(digits=descriptor.digits){
      return formatView(canonical, unit, {
        id:descriptor.id, digits,
        toRail:descriptor.rail?.toPosition,
        sampleRate:descriptor.sampleRate?.(),reference:descriptor.reference?.()
      });
    },
    setCanonical:commit,
    setView(raw, {unit:inputUnit=unit, snap=false, railPixels,
        overflow="clamp", notify=true, origin="typed"}={}){
      if (!descriptor.units.includes(inputUnit)) throw new RangeError("incompatible unit");
      if (typeof raw !== "string" && typeof raw !== "number") throw new TypeError("invalid input type");
      if (!String(raw).trim()) throw new RangeError("empty input");
      const next = parseView(raw, inputUnit, {
        id:descriptor.id, fromRail:descriptor.rail?.fromPosition,
        sampleRate:descriptor.sampleRate?.(),reference:descriptor.reference?.()
      });
      return commit(next,{origin,notify,snap,railPixels,overflow});
    },
    setPosition(pos,{railPixels,notify=true,snap=true,origin="slider",snapUnit}={}) {
      if (!descriptor.rail) throw new RangeError("parameter has no physical rail");
      requireFinite(pos,"slider position");
      if (pos < 0 || pos > 1) throw new RangeError("slider position outside [0,1]");
      return commit(descriptor.rail.fromPosition(pos),{origin,notify,snap,railPixels,snapUnit});
    },
    reset({notify=true}={}) {return commit(descriptor.defaultValue,{origin:"reset",notify});}
  });
}
