// Shared numeric-field extension (#79/#355), based on ATF's accepted direct
// activation/draft contract. One owner for pointer recognition, not native
// dblclick plus touch listeners. Consumer supplies validated atomic commands.
import {parseView,editSeedView,compactView,compactNumber} from "./parameter-units.mjs";
import {snappedValue,snapPolicyForUnit,stepParameterValue,extendFrequencySpan,validFrequencySpan} from "./parameter-binding.mjs";
import {attachParameterContextMenu,parameterSnapBypassed} from "./parameter-context-menu.mjs";
import {mountRangeStepButtons} from "./shared-control/range-stepper.mjs";
let tapCandidate=null;
document.addEventListener("pointerdown",e=>{if(tapCandidate&&!tapCandidate.node.contains(e.target))tapCandidate=null;},true);
function directActivation(node,activate){
 let pressed=null,ready=false;
 const clear=()=>{if(tapCandidate?.node===node)tapCandidate=null;pressed=null;ready=false;};
 node.addEventListener("pointerdown",e=>{ready=false;if(e.button!==0||!node.readOnly){clear();return;}pressed={id:e.pointerId,x:e.clientX,y:e.clientY,at:performance.now()};});
 node.addEventListener("pointercancel",clear);
 node.addEventListener("pointerup",e=>{const p=pressed;pressed=null;if(!p||p.id!==e.pointerId||!node.readOnly){clear();return;}const now=performance.now();if(now-p.at>350||Math.hypot(e.clientX-p.x,e.clientY-p.y)>10){clear();return;}const first=tapCandidate;if(first?.node===node&&now-first.at<=450&&Math.hypot(e.clientX-first.x,e.clientY-first.y)<=18){tapCandidate=null;ready=true;}else tapCandidate={node,x:e.clientX,y:e.clientY,at:now};});
 node.addEventListener("click",e=>{if(!ready||e.button!==0||!node.readOnly)return;clear();e.preventDefault();activate();});
 node.addEventListener("contextmenu",clear);
 node.addEventListener("keydown",e=>{if(node.readOnly&&(e.key==="Enter"||e.key==="F2")){clear();e.preventDefault();activate();}});
}
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));

export function mountParameterControl({root,key,label,compact=false,orientation="horizontal",binding,views,spanLabel,spans=[],fixedSpan=false,getSpan,setSpan,propose,errorMessage=()=>"変換可能範囲外",begin,end,cancel,reset,openWheel,onViewChange,getSnap,setSnap,getDraftBasis=()=>binding.value,getDisplayDigits=()=>2}){
 const d=binding.descriptor,rail=d.rail,doc=root.ownerDocument;
 root.className=compact?"parameter compact-parameter":"parameter";
 if(orientation==="vertical")root.classList.add("vertical-parameter");
 const head=doc.createElement("div");head.className="param-head";
 const name=doc.createElement("span");name.className="param-label";name.textContent=label;
 const main=doc.createElement("span");main.className="param-values";
 head.append(name,main);root.append(head);
 const outsideHint=doc.createElement("span");outsideHint.className="range-outside";outsideHint.textContent="範囲外";outsideHint.hidden=true;head.append(outsideHint);
 const message=doc.createElement("div");message.className="param-message";message.setAttribute("role","status");
 const slider=doc.createElement("input");slider.type="range";slider.id=key+"-rail";slider.min="0";slider.max="1";slider.step=d.units.includes("integer")?String(1/(getSpan()[1]-getSpan()[0])):orientation==="vertical"?"any":"0.0001";slider.setAttribute("aria-label",label);slider.setAttribute("aria-orientation",orientation);if(compact){slider.tabIndex=-1;slider.setAttribute("aria-hidden","true");}
 root.append(slider,message);
 const fields=[],drafts=new Map();let pointer=null,keys=false,stepPointer=null;
 function viewValue(unit,exact=false){
  const v=binding.value;
  if(unit==="percent"&&(rail.toPosition(v)<0||rail.toPosition(v)>1))return "範囲外";
  const options={id:d.id,toRail:rail.toPosition,reference:d.reference?.()??440,sampleRate:d.sampleRate?.(),displayDigits:getDisplayDigits()};
  return exact?editSeedView(v,unit,options):compactView(v,unit,options);
 }
 function discard(field){
  const targets=field?(drafts.has(field)?[field]:[]):[...drafts.keys()];if(!targets.length)return;
  for(const target of targets)if(drafts.delete(target)){target.readOnly=true;target.removeAttribute("aria-invalid");}
  message.textContent="";refresh();
 }
 function selectUnit(unit){if(binding.unit!==unit){binding.selectUnit(unit);refresh();onViewChange();}}
 const step=(value,direction)=>stepParameterValue(d,value,direction,{unit:binding.unit,snapEnabled:getSnap(),displayDigits:getDisplayDigits()});
 function activate(field,unit){
  selectUnit(unit);
  if(drafts.has(field)){field.focus({preventScroll:true});return;}
  const draft={field,unit,initial:viewValue(unit,true),span:[...getSpan()],projection:rail.getProjection?.(),basis:getDraftBasis(),value:binding.value,reference:d.reference?.()??440,sampleRate:d.sampleRate?.(),error:""};
  drafts.set(field,draft);
  if(doc.activeElement===field)field.blur();
  field.readOnly=false;field.value=draft.initial==="範囲外"?"":draft.initial;draft.initial=field.value;
  field.focus({preventScroll:true});try{field.select()}catch{}
  showDraftMessage();
 }
 function draftConflict(draft){
  if(!draft)return "";
  if((draft.unit==="note"||draft.unit==="signedNote")&&draft.reference!==(d.reference?.()??440))
   return "基準 A4 が "+compactNumber(draft.reference)+" Hz から "+compactNumber(d.reference?.()??440)+" Hz に変更。取消して再編集してください";
  if((draft.unit==="samples"||draft.unit==="percent"&&draft.projection==="samples")&&!Object.is(draft.sampleRate,d.sampleRate?.()))return "音源のサンプルレートが変わりました。取消して再編集してください";
  if(draft.unit==="percent"&&(draft.span.some((n,i)=>n!==getSpan()[i])||draft.projection!==rail.getProjection?.()))return "操作範囲・尺度が変わりました。取消して再編集してください";
  if(!Object.is(draft.basis,getDraftBasis())||!Object.is(draft.value,binding.value))
   return "編集中に関連値が変更されました（開始時 "+draft.initial+"）。取消して再編集してください";
  return "";
 }
 function showDraftMessage(){
  const active=drafts.get(doc.activeElement);
  const text=d=>draftConflict(d)||d?.error||"";
  message.textContent=active?text(active):[...drafts.values()].map(text).find(Boolean)||"";
 }
 function commitDraft(field){
  const draft=drafts.get(field);if(!draft)return;
  const {unit,initial,reference}=draft,raw=field.value;
  if(raw===initial){discard(field);field.blur();return;}
  try{
   if(!raw.trim())throw Error("値を入力してください");
   const conflict=draftConflict(draft);if(conflict)throw Error(conflict);
   const next=parseView(raw,unit,{id:d.id,fromRail:rail.fromPosition,reference,sampleRate:draft.sampleRate});
   if(d.units.includes("integer")&&!Number.isInteger(next))throw Error("整数を指定してください");
   if(!propose(key,next))throw Error(errorMessage());
   if(d.units.some(u=>u==="note"||u==="signedNote")){
    const span=getSpan(),extended=extendFrequencySpan(span,binding.value,d.min,d.max);
    if(extended!==span){setSpan(extended);onViewChange();}
   }
   discard(field);field.blur();
  }catch(e){field.setAttribute("aria-invalid","true");draft.error=e.message||"有効な値を指定してください";showDraftMessage();}
 }
 for(const unit of views){
  const field=doc.createElement("input");field.type="text";field.id=(unit==="note"||unit==="signedNote")?key+"-note":unit==="hz"?(key==="b"?"offset":key+"-hz"):unit==="percent"?key+"-percent":key==="m"?"interval":key==="n"?"first":key==="s"?"slope":key+"-"+unit;field.className="inline-value";field.dataset.view=unit;field.readOnly=true;field.autocomplete="off";field.spellcheck=false;field.inputMode=(unit==="note"||unit==="signedNote")?"text":unit==="samples"?"numeric":"decimal";field.setAttribute("aria-label",label+" "+({note:"音高",signedNote:"符号付き音高",hz:"Hz",percent:"レール位置%",ratio:"倍率",integer:"整数",samples:"サンプル数"}[unit]||unit));
  field.title=unit==="samples"?"≈は近似間隔。整数を編集、0は保持。Enter確定、Esc取消":"ダブルタップ／クリックで編集。Enter確定、Esc取消";
  main.append(field);if(unit!=="note"&&unit!=="signedNote"&&unit!=="integer"){const u=doc.createElement("span");u.className="view-unit";u.textContent=unit==="hz"?"Hz":unit==="percent"?"%":unit==="ratio"?"×":unit==="samples"?"smpl":"";main.append(u);}
  fields.push({field,unit});
  field.addEventListener("focus",()=>{selectUnit(unit);showDraftMessage();});
  field.addEventListener("click",()=>selectUnit(unit));
  directActivation(field,()=>activate(field,unit));
  field.addEventListener("input",()=>{const draft=drafts.get(field);if(draft){field.removeAttribute("aria-invalid");draft.error="";showDraftMessage();}});
  field.addEventListener("change",e=>e.stopImmediatePropagation(),true);
  field.addEventListener("keydown",e=>{if(field.readOnly||e.isComposing)return;if(e.key==="Enter"||e.key==="Escape"){e.preventDefault();e.stopPropagation();if(e.key==="Enter")commitDraft(field);else{discard(field);field.blur();}}});
  for(const type of ["pointerdown","contextmenu"])field.addEventListener(type,e=>{if(!field.readOnly)e.stopImmediatePropagation();},true);
 }
 const snapButton=doc.createElement("button");snapButton.className="snap";snapButton.innerHTML='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 18a2 2 0 0 0 2-2v-4a4 4 0 0 1 8 0v4a2 2 0 0 0 2 2h2v-6a8 8 0 0 0-16 0v6z"/><path d="M4 15h4m8 0h4"/></svg>';snapButton.setAttribute("aria-label",label+" 吸着");snapButton.title="吸着 ON/OFF";if(views.length>1&&d.units.some(u=>snapPolicyForUnit(d,u)?.enabled)){head.insertBefore(snapButton,main);snapButton.addEventListener("click",()=>{setSnap(!getSnap());refresh();});}
 function refresh(){
  const pos=rail.toPosition(binding.value),outside=pos<0||pos>1;
  slider.dataset.outside=String(outside);outsideHint.hidden=!outside||views.includes("percent");slider.value=String(clamp(pos,0,1));
  slider.step=d.units.includes("integer")?String(1/(getSpan()[1]-getSpan()[0])):orientation==="vertical"?"any":"0.0001";
  slider.setAttribute("aria-valuetext",viewValue(binding.unit)+ (outside?"（レール範囲外）":""));
  snapButton.disabled=!snapPolicyForUnit(d,binding.unit)?.enabled;
  snapButton.setAttribute("aria-pressed",String(!snapButton.disabled&&getSnap()));
  const projection=rail.getProjection?.(),projectionLabel=projection==="pitch"?"音高尺度（対数）":projection==="samples"?"サンプル間隔尺度（対数、0は保持）":"線形尺度";root.dataset.projection=projection??"linear";slider.title=projectionLabel+" · "+spanLabel(getSpan())+(outside?"・指定値は範囲外（保持）":"");
  for(const {field,unit} of fields){
   field.dataset.canonicalValue=String(binding.value);
   field.dataset.activeUnit=String(unit===binding.unit);
   field.style.textDecoration=unit===binding.unit&&views.length>1?"underline":"";if(unit==="percent")field.title="レール位置（"+projectionLabel+"）。ダブルタップで編集";
   if(field.readOnly)field.value=viewValue(unit);
  }
  if(drafts.size)showDraftMessage();
 }
 const start=()=>{if(!begin())return false;discard();return true;};
 const changeRail=(e,p=Number(slider.value))=>{
  let v=rail.fromPosition(p);
  if(d.units.includes("integer"))v=Math.round(v);
  else if(snapPolicyForUnit(d,binding.unit)?.enabled&&getSnap()&&!parameterSnapBypassed(e)&&p>0&&p<1)v=snappedValue({...d,min:getSpan()[0],max:getSpan()[1]},v,{origin:"slider",railPixels:Math.max(1,slider.getBoundingClientRect()[orientation==="vertical"?"height":"width"]),unit:binding.unit});
  if(!propose(key,v))message.textContent=errorMessage();else message.textContent="";
  refresh();
 };
 // Native vertical ranges differ in touch handling across engines.
 // Use the same canonical rail command with explicit pointer capture for
 // vertical strips; horizontal consumers retain their native behavior.
 const verticalPointer=e=>{
  const b=slider.getBoundingClientRect(),inset=Math.min(7,b.height/4);
  const position=clamp((b.bottom-inset-e.clientY)/Math.max(1,b.height-2*inset),0,1);
  slider.value=String(position);changeRail(e,position);
 };
 slider.addEventListener("pointerdown",e=>{if(e.button!==0||pointer!==null)return;if(!start()){e.preventDefault();return;}pointer=e.pointerId;
  if(orientation==="vertical"){e.preventDefault();slider.focus({preventScroll:true});slider.setPointerCapture(e.pointerId);verticalPointer(e);}
 });
 slider.addEventListener("pointermove",e=>{if(orientation==="vertical"&&pointer===e.pointerId)verticalPointer(e);});
 slider.addEventListener("input",e=>{if(pointer===null&&!keys){if(!start()){refresh();return;}changeRail(e);end();}else changeRail(e);});
 slider.addEventListener("keydown",e=>{
  if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End","PageUp","PageDown"].includes(e.key))return;
  e.preventDefault();
  if(!keys){if(!start())return;keys=true;}
  const direction=["ArrowLeft","ArrowDown","PageDown"].includes(e.key)?-1:1;
  let next=binding.value;
  if(e.key==="Home"||e.key==="End")next=rail.fromPosition(e.key==="Home"?0:1);
  else for(let i=0;i<(e.key.startsWith("Page")?10:1);i++)next=clamp(step(next,direction),d.min,d.max);
  if(!propose(key,next))message.textContent=errorMessage();else message.textContent="";
  refresh();
 });
 slider.addEventListener("keyup",()=>{if(keys){keys=false;end();}});
 slider.addEventListener("blur",()=>{if(keys){keys=false;end();}});
 const finalizePointer=(e,abort=false)=>{if(pointer!==null&&(e===null||e.pointerId===pointer)){pointer=null;abort?cancel():end();}};
 const finalizeStep=(e,abort=false)=>{if(stepPointer!==null&&(e===null||e.pointerId===stepPointer)){stepPointer=null;abort?cancel():end();}};
 doc.addEventListener("pointerup",e=>{if(orientation==="vertical"&&pointer===e.pointerId)verticalPointer(e);finalizePointer(e);},true);
 doc.addEventListener("pointercancel",e=>{finalizePointer(e,true);finalizeStep(e,true);},true);
 slider.addEventListener("lostpointercapture",e=>finalizePointer(e,orientation!=="vertical"));
 // The shared press-repeat decides the tap on the button's pointerup.
 // End its transaction only AFTER that target handler, never in capture
 // or an ordering-dependent microtask. Window also handles outside release.
 window.addEventListener("pointerup",e=>finalizeStep(e));
 window.addEventListener("blur",()=>{if(keys){keys=false;end();}finalizePointer(null,true);finalizeStep(null,true);});
 doc.addEventListener("visibilitychange",()=>{if(doc.hidden){if(keys){keys=false;end();}finalizePointer(null,true);finalizeStep(null,true);}});
 const stepper=mountRangeStepButtons(slider,{onStep:direction=>{
  // Keyboard/assistive clicks are one discrete transaction; pointer
  // tap/hold already owns the transaction. A rejected begin never proposes.
  const discrete=stepPointer===null;
  if(discrete&&!start())return false;
  try{const next=clamp(step(binding.value,direction),d.min,d.max);return next!==binding.value&&propose(key,next);}
  finally{if(discrete)end();}
 }});
 if(orientation==="vertical"&&snapButton.isConnected)stepper.root.append(snapButton);
 stepper.root.addEventListener("pointerdown",e=>{const button=e.target.closest(".range-step");if(!button||button.disabled||e.button!==0||e.isPrimary===false)return;if(!start()){e.preventDefault();e.stopImmediatePropagation();return;}stepPointer=e.pointerId;},true);
 stepper.root.addEventListener("lostpointercapture",e=>{if(e.target.closest(".range-step"))finalizeStep(e,true);});
 // The common context-menu owner implements touch release-click suppression.
 const menuTargets=[name,...fields.map(x=>x.field)];name.tabIndex=0;name.title="範囲・吸着・リセット・桁ロール";
 attachParameterContextMenu({doc,targets:menuTargets,suppressClickAfterHold:true,getItems:node=>{
  if(slider.disabled||node.matches("input")&&!node.readOnly)return [];
  if(node.dataset.view)selectUnit(node.dataset.view);
  const chooseSpan=span=>{setSpan(span);refresh();onViewChange();};
  const [lo,hi]=getSpan();
  const extensions=d.units.some(u=>u==="note"||u==="signedNote")?[[Math.max(d.min,lo<0?lo*10:lo/10||lo),hi],[lo,Math.min(d.max,hi>0?hi*10:hi/10)]].map((span,i)=>({span,label:i===0?"低い方へ10倍拡張":"高い方へ10倍拡張"})).filter(({span})=>validFrequencySpan(span,d.min,d.max)&&(span[0]!==lo||span[1]!==hi)):[];
  return [...(!fixedSpan&&spans.length>1?spans:[]).map(span=>({label:spanLabel(span),role:"menuitemradio",checked:lo===span[0]&&hi===span[1],onSelect:()=>chooseSpan(span)})),
   ...(!fixedSpan?extensions:[]).map(({span,label})=>({label,onSelect:()=>chooseSpan(span)})),
   ...(snapPolicyForUnit(d,binding.unit)?.enabled?[{label:"選択単位の吸着",role:"menuitemcheckbox",checked:getSnap(),onSelect:()=>{setSnap(!getSnap());refresh();}}]:[]),
   {label:"初期値へ",onSelect:()=>{discard();reset(key);}},
   {label:"桁ロール",onSelect:()=>{openWheel(key,fields.find(x=>x.unit===binding.unit).field);}}];
 }});
 for(const {field} of fields)field.addEventListener("keydown",e=>{if(field.readOnly&&e.altKey&&e.key==="ArrowDown"){e.preventDefault();openWheel(key,field);}});
 refresh();
 return {refresh,discard,setLocked(locked){if(locked&&drafts.size)discard();slider.disabled=locked;for(const {field} of fields)field.disabled=locked;snapButton.disabled=locked||!snapPolicyForUnit(d,binding.unit)?.enabled;name.setAttribute("aria-disabled",String(locked));},editUnit(unit){const target=fields.find(x=>x.unit===unit);if(target)activate(target.field,unit);}};
}
