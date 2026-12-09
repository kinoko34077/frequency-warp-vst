/** #276 V6: iOS-style multi-column scroll-snap numeric wheel (Web, NOT native UIKit).
 * Touch inertia is provided by browser scrolling; each column is one digit.
 */
import {NOTE_NAMES,pitchComponents,parseView,preciseView,formatView} from "./parameter-units.mjs";
export const WHEEL_ROW_PX=42;
// Preserve the historical hundredths minimum while allowing callers to
// request finer decimal positions without changing the canonical value.
function wheelPrecision(places){
  if(!Array.isArray(places)||!places.every(p=>Number.isInteger(p)&&p>=-12&&p<=12)||
     new Set(places).size!==places.length)throw RangeError("digit places");
  return Math.max(2,...places.map(p=>-p));
}
export function splitWheelNumber(value,{signed=false,places=[]}={}){
  if(!Number.isFinite(value))throw RangeError("finite");
  const precision=wheelPrecision(places);
  const magnitude=Math.round(Math.abs(value)*10**precision);
  if(!Number.isSafeInteger(magnitude))throw RangeError("wheel precision exceeds safe integer");
  return [...(signed?[value<0?1:0]:[]),...places.map(p=>
    Math.floor(magnitude/10**(p+precision))%10)];
}
export function composeWheelNumber(digits,{signed=false,places=[]}={}){
  const precision=wheelPrecision(places);
  if(digits.length!==places.length+Number(signed))throw RangeError("digit count");
  const sign=signed&&digits[0]===1?-1:1;
  if(digits.some((d,i)=>!Number.isInteger(d)||d<0||d>(signed&&i===0?1:9)))
    throw RangeError("digits");
  const offset=Number(signed);
  const magnitude=places.reduce((sum,p,i)=>sum+digits[i+offset]*10**(p+precision),0);
  if(!Number.isSafeInteger(magnitude))throw RangeError("wheel precision exceeds safe integer");
  return Number((sign*magnitude/10**precision).toFixed(precision));
}
const digitOptions=Object.freeze(Array.from({length:10},(_,n)=>String(n)));
function numericWheelModel(value,{places,signed=false}){
 const digits=splitWheelNumber(value,{places,signed});let index=0;
 const columns=[];
 if(signed)columns.push({id:"sign",label:"符号",options:["+","−"],selected:digits[index++]});
 for(const p of places){
  if(p===-1)columns.push({mark:"."});
  columns.push({id:String(p),label:p<0?"小数第"+(-p)+"位":"10の"+p+"乗の桁",options:digitOptions,selected:digits[index++]});
 }
 return {columns,compose:values=>composeWheelNumber(values,{places,signed})};
}
/** Build a view-specific model over the shared codec. No pitch/percent
 * conversion is duplicated in the picker or consumer. */
export function parameterWheelModel(d,value,unit){
 const opts={id:d.id,reference:d.reference?.()??440,toRail:d.rail?.toPosition,fromRail:d.rail?.fromPosition,sampleRate:d.sampleRate?.()};
 const decode=raw=>parseView(raw,unit,opts);
 const display=x=>{
  const suffix=unit==="hz"?" Hz":unit==="percent"?"%":unit==="ratio"?"×":"";
  return String(formatView(x,unit,{...opts,digits:12}))+suffix;
 };
 if(unit==="note"||unit==="signedNote"){
  const signed=unit==="signedNote",reference=opts.reference;
  // The zero offset has no pitch. Its sign column has a genuine zero
  // choice; the pitch columns provide a starting magnitude only.
  const seed=value===0?.001:Math.abs(value),parts=pitchComponents(seed,3,reference);
  const maximumOctave=Math.max(Math.abs(pitchComponents(Number.MIN_VALUE,0,reference).octave),Math.abs(pitchComponents(Number.MAX_VALUE,0,reference).octave));
  const octaveDigits=String(maximumOctave).length,columns=[];
  const add=(id,label,options,selected)=>columns.push({id,label,options,selected});
  const digits=(prefix,label,n,width)=>String(n).padStart(width,"0").split("").forEach((x,i)=>add(prefix+i,label+" "+(i+1),digitOptions,Number(x)));
  if(signed)add("pitch-sign","移動の符号",["0","+","−"],value===0?0:value>0?1:2);
  add("note","音名",NOTE_NAMES,NOTE_NAMES.indexOf(parts.note));
  add("octave-sign","オクターブの符号",["+","−"],parts.octave<0?1:0);
  digits("octave-","オクターブ",Math.abs(parts.octave),octaveDigits);
  columns.push({mark:"·"});
  add("cent-sign","セントの符号",["+","−"],parts.cents<0?1:0);
  const cent=Math.round(Math.abs(parts.cents)*1000);
  digits("cent-","セント",Math.floor(cent/1000),2);
  columns.push({mark:"."});
  digits("cent-decimal-","小数セント",cent%1000,3);
  columns.push({mark:"¢"});
  return {columns,display:x=>String(formatView(x,unit,{...opts,digits:3})),compose:values=>{
   let i=0;const sign=signed?values[i++]:1;
   if(sign===0)return 0;
   const note=NOTE_NAMES[values[i++]],octSign=values[i++]===1?-1:1;
   const octave=octSign*Number(values.slice(i,i+octaveDigits).join(""));i+=octaveDigits;
   const centSign=values[i++]===1?"-":"+";
   const cents=values.slice(i,i+2).join("")+"."+values.slice(i+2,i+5).join("");
   return decode((sign===2?"−":"")+note+octave+centSign+cents+"c");
  }};
 }
 const n=Number(preciseView(value,unit,opts));
 if(!Number.isFinite(n))throw RangeError("unit has no numeric wheel view");
 const highest=Math.max(0,Math.floor(Math.log10(Math.max(1,Math.abs(n)))));
 const precision=unit==="integer"?0:Math.min(12,Math.max(2,14-highest),Math.max(6,Math.ceil(-Math.log10(Math.abs(n)||1))+3));
 if(highest>12||n!==0&&Math.round(Math.abs(n)*10**Math.max(2,precision))===0)throw RangeError("use exact input");
 const places=Array.from({length:highest+precision+1},(_,i)=>highest-i);
 const model=numericWheelModel(n,{places,signed:unit!=="percent"&&d.min<0});
 return {...model,display,compose:values=>decode(model.compose(values))};
}
export function createDigitWheelPicker({document:doc=document,onValue,onClose=()=>{},root=doc.body}){
  const overlay=doc.createElement("div");overlay.id="vr-wheel-overlay";
  overlay.className="vr-wheel-overlay";overlay.hidden=true;
  overlay.innerHTML=`<div class="vr-wheel-backdrop" data-wheel-cancel></div>
    <section class="vr-wheel-sheet" role="dialog" aria-modal="true" aria-label="桁ごとの数値入力">
    <header class="vr-wheel-header"><button type="button" data-wheel-cancel>キャンセル</button>
    <span id="vr-wheel-title"></span><button type="button" data-wheel-done>完了</button></header>
    <div class="vr-wheel-scroller"><div id="vr-wheel-columns" class="vr-wheel-columns"></div>
    <div class="vr-wheel-selection" aria-hidden="true"></div></div>
    <output id="vr-wheel-value" class="vr-wheel-value" aria-live="polite"></output></section>`;
  root.append(overlay);
  const columns=overlay.querySelector("#vr-wheel-columns");
  const label=overlay.querySelector("#vr-wheel-title");
  const live=overlay.querySelector("#vr-wheel-value");
  let active=null,original=0,source=null,epoch=0;
  const close=(cancel=false)=>{
    if(overlay.hidden)return;
    ++epoch;
    const prior=active;
    overlay.hidden=true;active=null;columns.replaceChildren();
    doc.removeEventListener("keydown",escape,true);
    if(cancel&&prior&&prior.restoreOnCancel)onValue(prior.key,original);
    source?.setAttribute("aria-expanded","false");
    source?.focus();source=null;
    if(prior)onClose({cancel,key:prior.key});
  };
  function escape(e){if(e.key==="Escape"){e.preventDefault();e.stopPropagation();close(true);}}
  for(const btn of overlay.querySelectorAll("[data-wheel-cancel]"))
    btn.addEventListener("click",()=>close(true));
  overlay.querySelector("[data-wheel-done]").addEventListener("click",()=>{
    if(live.dataset.valid==="false")return;
    close(false);
  });
  const update=()=>{
    if(!active)return;
    try{
      const value=active.digits.every((n,i)=>n===active.initial[i])?original:active.model.compose(active.digits);
      const accepted=onValue(active.key,value);
      live.textContent=accepted===false?"範囲外":active.display(value);
      live.dataset.valid=String(accepted!==false);
    }catch{live.textContent="範囲外";live.dataset.valid="false";}
  };
  function makeColumn(column,index,session){
    if(column.mark!==undefined){
      const mark=doc.createElement("div");mark.className="vr-wheel-dot";
      mark.textContent=column.mark;mark.setAttribute("aria-hidden","true");return mark;
    }
    const {id:place,options,selected:digit,label}=column;
    const track=doc.createElement("div");track.className="vr-wheel-track";
    track.dataset.wheelPlace=String(place);
    track.tabIndex=0;track.setAttribute("role","spinbutton");
    track.setAttribute("aria-label",label);
    track.setAttribute("aria-valuemin","0");track.setAttribute("aria-valuemax",String(options.length-1));
    const pad=doc.createElement("div");pad.className="vr-wheel-pad";
    pad.setAttribute("aria-hidden","true");track.append(pad);
    options.forEach((value,n)=>{
      const item=doc.createElement("div");item.className="vr-wheel-item";item.textContent=value;
      item.style.scrollSnapAlign="center";
      item.dataset.value=String(n);item.setAttribute("aria-hidden","true");
      item.addEventListener("click",()=>track.scrollTo({top:n*WHEEL_ROW_PX,behavior:"smooth"}));
      track.append(item);
    });
    track.append(pad.cloneNode());
    let position=digit,initializing=true;
    const sync=()=>{
      active.digits[index]=position;
      track.setAttribute("aria-valuenow",String(position));
      track.setAttribute("aria-valuetext",options[position]);
      for(const el of track.querySelectorAll(".vr-wheel-item"))
        el.classList.toggle("is-selected",Number(el.dataset.value)===position);
    };
    const setPosition=n=>{
      const next=Math.max(0,Math.min(options.length-1,n));
      if(next===position)return;
      position=next;sync();update();
    };
    track.addEventListener("scroll",()=>{
      if(initializing||!active||epoch!==session)return;
      setPosition(Math.round(track.scrollTop/WHEEL_ROW_PX));
    },{passive:true});
    track.addEventListener("keydown",e=>{
      if(!active||epoch!==session||!["ArrowDown","ArrowUp"].includes(e.key))return;
      e.preventDefault();
      const next=Math.max(0,Math.min(options.length-1,position+(e.key==="ArrowDown"?1:-1)));
      track.scrollTop=next*WHEEL_ROW_PX;setPosition(next);
    });
    sync();
    requestAnimationFrame(()=>{
      if(epoch!==session)return;
      track.scrollTop=digit*WHEEL_ROW_PX;
      requestAnimationFrame(()=>{if(epoch===session)initializing=false;});
    });
    return track;
  }
  function open({key,label:heading,value,places,signed=false,trigger,model,restoreOnCancel=true}){
    model??=numericWheelModel(value,{places,signed});
    const digits=model.columns.filter(c=>c.mark===undefined).map(c=>c.selected);
    if(active)close();
    const session=++epoch;
    original=value;source=trigger;source.setAttribute("aria-expanded","true");
    const display=model.display??String;
    active={key,model,display,digits,initial:[...digits],restoreOnCancel};
    label.textContent=heading;live.textContent=display(value);live.dataset.valid="true";
    columns.replaceChildren();
    let index=0;
    for(const column of model.columns)columns.append(makeColumn(column,column.mark===undefined?index++:-1,session));
    overlay.hidden=false;
    doc.addEventListener("keydown",escape,true);
    overlay.querySelector("[data-wheel-done]").focus();
  }
  return Object.freeze({open,close,isOpen:()=>!overlay.hidden});
}
