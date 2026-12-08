import {noteCentsToHz,hzToNoteCents} from "../parameter-units.mjs";
import {defineParameter,createParameterBinding} from "../parameter-binding.mjs";
import {mountCanonicalTypedField} from "../frequency-unit-field.mjs";
const $=id=>document.getElementById(id);
const defaults=[350,87.5,4,1];
const specs=[["virtual-root-f",.001,Number.MAX_VALUE,["note","hz"]],["virtual-root-h",.001,Number.MAX_VALUE,["note","hz"]],["denominator",1,4294967295,["integer"]],["harmonic-index",1,4294967295,["integer"]]];
let engine,undo=[],redo=[],fields=[];
const bindings=specs.map(([id,min,max,units],i)=>createParameterBinding(defineParameter({id,min,max,units,defaultValue:defaults[i]})));
const state=()=>bindings.map(b=>b.value);
const fmt=x=>String(Number(x.toPrecision(8)));
const pitch=x=>hzToNoteCents(x,4);
function evaluate(g){
 const [f,v,m,n]=g;
 if(!Number.isFinite(f)||f<.001||!Number.isFinite(v)||v<.001||!Number.isInteger(m)||m<1||m>4294967295||!Number.isInteger(n)||n<1||n>4294967295)throw Error("invalid goal");
 const s=engine.fw_v2_goal_slope(...g),b=engine.fw_v2_goal_offset(...g),target=x=>engine.fw_v2_goal_target(...g,x);
 const xs=Array.from({length:6},(_,i)=>(i+1)*f),ys=xs.map(target),start=target(f/1000);
 if(![s,b,b/f,f*6,start,...ys].every(Number.isFinite)||ys.some(y=>y<=0))throw Error("unrepresentable goal");
 return {s,b,xs,ys,start,target};
}
const ns="http://www.w3.org/2000/svg";
function svg(tag,attrs,text){const e=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));if(text!==undefined)e.textContent=text;return e;}
function render(){
 const g=state(),{s,b,xs,ys,start,target}=evaluate(g),[f,v,m,n]=g;
 $("slope").textContent=fmt(s)+" ×";$("offset").textContent=fmt(b);$("u").textContent=fmt(b/f);
 $("equation").textContent="f′ = "+fmt(s)+"f "+(b<0?"− ":"+ ")+fmt(Math.abs(b));
 const xmax=xs[5],ymin=Math.min(0,start),ymax=Math.max(xmax,ys[5]);
 // Normalize before subtraction to avoid overflow in chart coordinates.
 const scale=Math.max(Math.abs(ymin),Math.abs(ymax)),ylo=ymin/scale,yhi=ymax/scale;
 const x=hz=>55+295*(hz/xmax),y=hz=>225-210*((hz/scale-ylo)/(yhi-ylo));
 const grid=$("grid");grid.replaceChildren();
 for(let i=0;i<=4;i++){
   const q=i/4,xx=55+295*q,yy=225-210*q;
   grid.append(svg("line",{x1:xx,x2:xx,y1:15,y2:225}),svg("line",{x1:55,x2:350,y1:yy,y2:yy}),svg("text",{x:xx,y:239,"text-anchor":"middle"},fmt(xmax*q)),svg("text",{x:51,y:yy+3,"text-anchor":"end"},fmt((ylo+(yhi-ylo)*q)*scale)));
 }
 const ident=$("identity");for(const [k,v] of Object.entries({x1:x(0),y1:y(0),x2:x(xmax),y2:y(xmax)}))ident.setAttribute(k,v);
 const samples=Array.from({length:65},(_,i)=>{const a=f/1000+(xmax-f/1000)*(i/64);return [x(a),y(target(a))]});
 $("curve").setAttribute("d",samples.map(([a,b],i)=>(i?"L":"M")+a+" "+b).join(" "));
 $("points").replaceChildren(...xs.map((a,i)=>svg("circle",{cx:x(a),cy:y(ys[i]),r:3,class:"point"})));
 $("rows").replaceChildren(...xs.map((a,i)=>{const tr=document.createElement("tr");for(const value of [i+1,fmt(a),n+i*m,fmt(ys[i]),pitch(ys[i])]){const td=document.createElement("td");td.textContent=value;tr.append(td)}return tr}));
 for(const {field,display} of fields){if(document.activeElement!==field)field.value=display();}
 $("undo").disabled=!undo.length;$("redo").disabled=!redo.length;
 $("status").textContent="WASM · 理論写像更新済み";
}
function restore(g){evaluate(g);bindings.forEach((b,i)=>b.setCanonical(g[i],{notify:false,overflow:"reject"}));render();}
function changed(i,previous){const old=state();old[i]=previous;undo.push(old);redo=[];render();}
function mount(id,i,kind){
 const field=$(id),binding=bindings[i],display=()=>kind==="note"?pitch(binding.value):fmt(binding.value);
 fields.push({field,display});
 mountCanonicalTypedField({field,binding,displayValue:display,focusValue:()=>kind==="note"?pitch(binding.value):String(binding.value),parseCanonical:raw=>{
  if(!String(raw).trim())throw Error("empty");const val=kind==="note"?noteCentsToHz(raw):Number(raw);
  const proposed=state();proposed[i]=val;evaluate(proposed);return val;
 },onValueChange:(_,previous)=>changed(i,previous)});
}
async function boot(){
 const response=await fetch("./dsp_core.wasm");if(!response.ok)throw Error("WASM "+response.status);
 const {instance}=await WebAssembly.instantiate(await response.arrayBuffer(),{});engine=instance.exports;
 mount("f-note",0,"note");mount("f-hz",0,"hz");mount("v-note",1,"note");mount("v-hz",1,"hz");mount("interval",2,"integer");mount("first",3,"integer");
 $("undo").onclick=()=>{if(undo.length){redo.push(state());restore(undo.pop())}};
 $("redo").onclick=()=>{if(redo.length){undo.push(state());restore(redo.pop())}};
 $("reset").onclick=()=>{undo.push(state());redo=[];restore(defaults)};
 render();document.documentElement.dataset.v2Boot="ready";
}
boot().catch(err=>{$("status").textContent="起動失敗: "+err.message;document.documentElement.dataset.v2Boot="failed";document.querySelectorAll("input,button").forEach(el=>el.disabled=true);});
