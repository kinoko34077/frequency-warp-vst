/** 1× local-file audition host. The browser owns decode, resampling and
 * source time; the existing Worklet owns block DSP and aligned dry delay.
 * No second source clock, full-file PCM array, FFT or mapping formula. */
import {probeLocalAudio} from "./local-audio-source.mjs";
import {createPlaybackFeedback} from "./playback-feedback.mjs";
import {auditionFeedbackView} from "./audition-feedback-view.mjs";
import {switchAudioRoute,settleAudioRoute,bindAudioMediaSession,requestAudioPlaybackCategory,bindAudioSessionActivation} from "./audio-route.mjs";
const format=t=>{t=Math.max(0,Number.isFinite(t)?t:0);return Math.floor(t/60)+":"+String(Math.floor(t%60)).padStart(2,"0")};
const waitMedia=(media,signal)=>new Promise((resolve,reject)=>{
 let timeout;
 const cleanup=()=>{clearTimeout(timeout);media.removeEventListener("loadedmetadata",ready);media.removeEventListener("error",fail);signal.removeEventListener("abort",abort)};
 const done=(fn,v)=>{cleanup();fn(v)};
 const ready=()=>{if(media.readyState>=1)done(resolve)};
 const fail=()=>done(reject,Error("ブラウザで音源を再生できません"));
 const abort=()=>done(reject,Error("読込取消"));
 media.addEventListener("loadedmetadata",ready);media.addEventListener("error",fail);signal.addEventListener("abort",abort,{once:true});
 timeout=setTimeout(()=>done(reject,Error("音源の読込が時間切れです")),10000);
 if(signal.aborted)abort();else if(media.error)fail();else ready();
});
export function mountFileAudition({root,getMapping,getEngine=()=>1,getAOptions=()=>({band:1,quality:0,reverb:0}),getSpeed=()=>1,onStatus=()=>{},onContextRate=()=>{},dspBytes=null}){
 const q=id=>root.querySelector("#"+id),file=q("audio-file"),choose=q("audio-open"),play=q("audio-play"),dry=q("audio-dry"),wet=q("audio-wet"),seek=q("audio-seek"),clock=q("audio-clock"),name=q("audio-name"),status=q("audio-status"),band=q("audio-band");
 let ctx=null,core=dspBytes?Promise.resolve(dspBytes):null,workletSource=null,active=null,pending=null,mode="wet",notice="",frame=0,dragging=false,closed=false;
 const modules=new WeakMap();let recoveryTimer=0;
 const settings=()=>{const g=getMapping();return {qualityIndex:0,engine:getEngine(),aOptions:getAOptions(),general:g.geometryArgs,ringEnabled:!!g.ring,carrierHz:g.effectiveCarrier??0,crusherBits:g.crusher?g.bits:0,crusherRateHz:g.rate??ctx?.sampleRate??48000}};
 const view=()=>{
  const p=active,media=p?.media;
  const playing=!!p&&(p.playIntent||p.tail),interrupted=!!p?.playIntent&&!p.tail&&(p.context.state!=="running"||p.media.paused&&!p.media.seeking);
  play.disabled=!p;play.textContent=playing&&!interrupted?"Ⅱ":"▶";play.setAttribute("aria-label",interrupted?"再開":playing?"一時停止":"再生");
  dry.disabled=wet.disabled=!p;seek.disabled=!p;
  dry.setAttribute("aria-pressed",String(mode==="dry"||!!p?.directDry));wet.setAttribute("aria-pressed",String(mode==="wet"&&!p?.directDry));
  name.textContent=p?p.name:"音源なし";name.title=p?.name??"";
  if(p){
   seek.max=String(Number.isFinite(media.duration)?media.duration:0);
   const position=!media.paused&&!p.tail?Math.max(p.start,media.currentTime-(p.directDry?0:p.latency/p.context.sampleRate*p.media.playbackRate)):media.currentTime;
   if(!dragging)seek.value=String(Math.min(media.duration,position));
   clock.textContent=format(dragging?Number(seek.value):position)+" / "+format(media.duration);
   const low=p.applied?.general?.[0]??.001;
   band.textContent=p.directDry?"原音へ退避":((low>=p.high?"処理帯域なし":low+"–"+p.high.toFixed(0)+" Hz")+" · "+(p.latency*1000/p.context.sampleRate).toFixed(1)+" ms");
  }else{seek.value="0";clock.textContent="0:00 / 0:00";band.textContent=""}
  const shown=notice||(pending?"音源読込中…":p?.directDry&&p.dspError?"音源読込済 · "+p.dspError:p?.playIntent&&media.paused&&!p.tail?"再生準備中…":auditionFeedbackView({loaded:!!p,player:playing?p:null}).text);
  if(status.textContent!==shown){status.textContent=shown;status.title=shown;}
  onStatus({loaded:!!p,playing,phase:p?.feedback.current.phase??"idle",rate:p?p.context.sampleRate:0,applied:p?.applied?.general??null,mode,directDry:!!p?.directDry});
 };
 function tick(){frame=0;if(closed)return;view();if(active&&!active.media.paused||active?.tail)frame=requestAnimationFrame(tick)}
 function refresh(){view();if(!frame&&active&&(!active.media.paused||active.tail))frame=requestAnimationFrame(tick)}
 function context(){
  if(!ctx||ctx.state==="closed"){const c=new (window.AudioContext||window.webkitAudioContext)();ctx=c;onContextRate(c.sampleRate);c.addEventListener("statechange",()=>{if(ctx!==c)return;if(active?.playIntent&&!active.disposed){if(c.state==="running"){if(!active.directDry)notice="";}else notice="OSによる音声中断 · 再生意図を保持";}refresh()})}
  return ctx;
 }
 function readResource(url,read){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
  return fetch(url,{signal:controller.signal}).then(r=>{if(!r.ok)throw Error("変換資源読込失敗");return read(r)}).finally(()=>clearTimeout(timer));
 }
 function prepare(c){
  const url=new URL("./realtime.worklet.js",import.meta.url);
  // Keep the standalone processor source and matching WASM in memory
  // once used, so a resumed old page need not fetch a retired revision.
  if(!workletSource)workletSource=readResource(url,r=>r.text()).catch(e=>{workletSource=null;throw e});
  workletSource.catch(()=>{});
  if(!modules.has(c)){
   const entry={state:"pending",promise:null};
   entry.promise=Promise.resolve().then(()=>c.audioWorklet.addModule(url)).catch(async error=>{
    if(!workletSource)throw error;
    const source=await workletSource;
    const cached=URL.createObjectURL(new Blob([source],{type:"text/javascript"}));
    try{await c.audioWorklet.addModule(cached)}finally{URL.revokeObjectURL(cached)}
   }).then(()=>{entry.state="ready"},e=>{entry.state="failed";if(modules.get(c)===entry)modules.delete(c);throw e});
   modules.set(c,entry);
  }
  if(!core)core=readResource(new URL("./dsp_core.wasm",import.meta.url),r=>r.arrayBuffer()).catch(e=>{core=null;throw e});
  return Promise.all([modules.get(c).promise,core]).then(([,bytes])=>bytes);
 }
 function dispose(p){
  if(!p)return;
  p.disposed=true;p.dspAbort?.abort();p.op++;clearTimeout(p.tailTimer);clearTimeout(p.routeTimer);p.media.pause();p.node?.port.postMessage({type:"dispose"});
  for(const node of [p.source,p.node,p.dry,p.wet,p.fallback,p.master,p.directRoute,p.bridgeRoute]){try{node?.disconnect()}catch{}}
  p.bridgeInternalPause=true;if(p.mediaElement){p.mediaElement.pause();p.mediaElement.srcObject=null;p.mediaElement.remove();}
  p.node?.port.close();p.media.removeAttribute("src");p.media.load();p.media.remove();URL.revokeObjectURL(p.url);
 }
 function gains(p){
  const t=p.context.currentTime;
  for(const [g,v] of [[p.dry,!p.directDry&&mode==="dry"?1:0],[p.wet,!p.directDry&&mode==="wet"?1:0],[p.fallback,p.directDry?1:0]]){
   g.gain.cancelScheduledValues(t);g.gain.setTargetAtTime(v,t,.005);
  }
 }
 function gate(p,value){const c=p.context;if(c.state==="closed")return;const t=c.currentTime;p.master.gain.cancelScheduledValues(t);if(value===0)p.master.gain.setValueAtTime(0,t);else{p.master.gain.setValueAtTime(0,t);p.master.gain.linearRampToValueAtTime(1,t+.025)}}
 function apply(p){
  if(!p||p.disposed||p.directDry||!p.node)return;
  const next=settings(),previous=p.requested;
  if(previous&&JSON.stringify(previous)===JSON.stringify(next))return;
  p.requested=next;
  const revision=p.feedback.current.requestedRevision+1;p.feedback.request(revision);
  p.node.port.postMessage({type:"params",settings:next,revision,activeQualityIndex:0});
  refresh();
 }
 function retireDSP(p){
  const node=p.node;p.node=null;if(!node)return;
  try{p.source.disconnect(node)}catch{}try{node.disconnect()}catch{}try{node.port.postMessage({type:"dispose"});node.port.close()}catch{}
 }
 function fallback(p,message){
  if(p!==active||p.disposed)return;
  retireDSP(p);p.directDry=true;p.applied=null;p.dspError=message;p.feedback.fail(undefined,message);notice="変換停止 · 原音を継続: "+message;
  gains(p);refresh();
 }
 const stalledRegistration=p=>p.moduleTimedOut&&modules.get(p.context)?.state==="pending";
 async function attachDSP(p,signal=p.dspAbort.signal){
  if(p.disposed||signal.aborted||p.node||p.preparing||stalledRegistration(p))return;
  p.preparing=true;p.moduleTimedOut=false;let resourceTimedOut=false;
  try{
   // Bound this attempt without invalidating a shared in-flight resource.
   // A late successful fetch can still serve a later explicit retry.
   let timer;
   const bytes=await Promise.race([prepare(p.context),new Promise((_,reject)=>{timer=setTimeout(()=>{resourceTimedOut=true;reject(Error("変換資源の準備が時間切れです"))},10000)})]).finally(()=>clearTimeout(timer));
   if(p.disposed||signal.aborted)throw Error("読込取消");
   const channels=p.channels;
   p.node=new AudioWorkletNode(p.context,"frequency-warp-rust",{numberOfInputs:1,numberOfOutputs:2,outputChannelCount:[channels,channels],channelCount:channels,channelCountMode:"explicit"});
   p.source.connect(p.node);p.node.connect(p.wet,0);p.node.connect(p.dry,1);
   p.requested=settings();
   const ready=await new Promise((resolve,reject)=>{
    let timer;
    const finish=(fn,v)=>{clearTimeout(timer);signal.removeEventListener("abort",abort);p.node.port.onmessage=null;p.node.removeEventListener("processorerror",error);fn(v)};
    const abort=()=>finish(reject,Error("読込取消")),error=()=>finish(reject,Error("AudioWorklet起動失敗"));
    timer=setTimeout(()=>finish(reject,Error("AudioWorklet起動が時間切れです")),10000);
    signal.addEventListener("abort",abort,{once:true});p.node.addEventListener("processorerror",error,{once:true});
    p.node.port.onmessage=({data})=>{if(data.type==="ready")finish(resolve,data);else if(data.type==="error")finish(reject,Error(data.message))};
    if(signal.aborted)abort();else p.node.port.postMessage({type:"init",geometry:"v2-geometry",bytes,channels,settings:p.requested});
   });
   if(p.disposed||signal.aborted)throw Error("読込取消");
   p.latency=ready.latencyFrames;p.high=ready.processingHigh;p.applied=p.requested;p.feedback=createPlaybackFeedback();p.feedback.ready();p.lastStats=performance.now();
   p.node.port.onmessage=({data})=>{
    if(p!==active||p.disposed)return;
    if(data.type==="parameters-applied"){const {appliedRevision,requestedRevision}=p.feedback.current;
     if(data.revision>appliedRevision&&data.revision<=requestedRevision){
      if(Array.isArray(data.appliedGeneral))p.applied={...p.applied,general:data.appliedGeneral,engine:data.appliedEngine,...data.appliedEffects};
      else if(data.revision===requestedRevision)p.applied=p.requested;
      p.high=data.processingHigh??p.high;
     }
     p.feedback.ack(data.revision);refresh()}
    else if(data.type==="stats"){p.lastStats=performance.now()}
    else if(data.type==="error"){if(data.fatal)fallback(p,data.message);else{p.feedback.fail(data.revision,data.message);refresh()}}
   };
   const node=p.node;node.addEventListener("processorerror",()=>{if(p.node===node)fallback(p,"AudioWorklet処理エラー")});
   p.directDry=false;p.dspError="";
   if(p===active){notice="";gains(p);apply(p);refresh();}
  }catch(e){
   retireDSP(p);
   p.moduleTimedOut=resourceTimedOut&&modules.get(p.context)?.state==="pending";
   p.directDry=true;p.applied=null;p.dspError=(e?.message||String(e))+(p.moduleTimedOut?" · 変換ボタンで音声環境を再準備":"");
   if(p===active&&!p.disposed){notice="変換停止 · 原音を継続: "+p.dspError;gains(p);refresh();}
  }finally{p.preparing=false;}
 }
 function applySpeed(media,value){
  if(!Number.isFinite(value)||value<.25||value>4)return false;
  if("preservesPitch" in media)media.preservesPitch=true;
  else if("webkitPreservesPitch" in media)media.webkitPreservesPitch=true;
  else if(value!==1)return false;
  try{media.playbackRate=value;return media.playbackRate===value;}catch{return false;}
 }
 function buildGraph(p){
  const {media,context:ctx}=p;
   p.source=ctx.createMediaElementSource(media);
   p.dry=ctx.createGain();p.wet=ctx.createGain();p.fallback=ctx.createGain();p.master=ctx.createGain();
   p.master.gain.value=0;p.dry.gain.value=0;p.wet.gain.value=0;p.fallback.gain.value=0;
   p.source.connect(p.fallback);
   p.dry.connect(p.master);p.wet.connect(p.master);p.fallback.connect(p.master);p.directRoute=ctx.createGain();p.master.connect(p.directRoute);p.directRoute.connect(ctx.destination);p.directOutputConnected=true;p.exclusiveMediaOutput=true;
   if(ctx.createMediaStreamDestination){try{p.bridgeDestination=ctx.createMediaStreamDestination();p.bridgeRoute=ctx.createGain();p.bridgeRoute.gain.value=0.0001;p.master.connect(p.bridgeRoute);p.bridgeRoute.connect(p.bridgeDestination);p.mediaElement=document.createElement("audio");p.mediaElement.hidden=true;p.mediaElement.srcObject=p.bridgeDestination.stream;document.body.append(p.mediaElement);}catch{p.bridgeRoute?.disconnect();p.bridgeRoute=null;}}
   media.addEventListener("error",()=>{if(p===active){++p.op;p.playIntent=false;p.tail=false;gate(p,0);media.pause();notice="音源の再生エラー";refresh()}});
   media.addEventListener("ended",()=>{if(p!==active)return;p.playIntent=false;p.tail=!p.directDry&&!!p.node;const op=++p.op;clearTimeout(p.tailTimer);
    p.tailTimer=setTimeout(()=>{if(p===active&&p.op===op){p.tail=false;gate(p,0);pauseBridge(p);mediaState();refresh()}},p.directDry?0:p.latency*1000/p.context.sampleRate+20);refresh()});
   for(const event of ["timeupdate","play","pause","seeked","durationchange"])media.addEventListener(event,()=>{if(p===active)refresh()});

 }
 async function stage(blob,signal){
  // Native media is the actual decoder and clock for this path. The
  // optional PCM probe supplies channel metadata, not a second acceptance
  // gate (e.g. a native MP3/AAC decoder without WebCodecs support).
  if(signal.aborted)throw Error("読込取消");
  const media=document.createElement("audio"),url=URL.createObjectURL(blob);
  media.hidden=true;media.preload="auto";applySpeed(media,getSpeed());media.src=url;document.body.append(media);
  const p={media,url,blob,context:ctx,name:blob.name,latency:0,high:0,op:0,start:0,tail:false,playIntent:false,disposed:false,directDry:true,mode,feedback:createPlaybackFeedback(),dspAbort:new AbortController(),channels:2};
  try{
   await waitMedia(media,signal);
   if(!(Number.isFinite(media.duration)&&media.duration>0))throw Error("音源の長さが不明です");
   // Probe is opportunistic: it must not leave a native-playable source
   // waiting on a codec worker or on a permission that never resolves.
   const probeAbort=new AbortController(),cancelProbe=()=>probeAbort.abort();
   signal.addEventListener("abort",cancelProbe,{once:true});
   let timer;
   try{
    const meta=await Promise.race([probeLocalAudio(blob,{signal:probeAbort.signal}),new Promise((_,reject)=>{
     timer=setTimeout(()=>{probeAbort.abort();reject(Error("補助音源情報の取得中断"));},2000);
    })]);
    p.channels=meta.channels;p.sourceRate=meta.sampleRate;
   }catch(e){
    if(signal.aborted||media.error)throw e;
    p.channels=2;
   }finally{clearTimeout(timer);signal.removeEventListener("abort",cancelProbe);}
   if(signal.aborted||media.error)throw Error("音源の読込が中断されました");
   buildGraph(p);
   p.dspError=p.context.state==="running"?"変換準備中":"再生時に変換を準備";
   return p;
  }catch(e){dispose(p);throw e}
 }
 async function load(blob){
  if(!blob||closed)return;
  pending?.abort();const controller=new AbortController();pending=controller;notice="";refresh();
  let p;
  try{
   context();void ctx.resume().catch(()=>{});p=await stage(blob,controller.signal);
   if(closed||pending!==controller||controller.signal.aborted){dispose(p);return}
   applySpeed(p.media,getSpeed());const old=active;active=p;pending=null;dispose(old);p.mode=mode;gains(p);apply(p);notice=p.directDry?"音源読込済 · "+p.dspError:"";mediaState();refresh();if(p.context.state==="running")void attachDSP(p);
  }catch(e){
   if(p)dispose(p);
   if(pending===controller){pending=null;notice="読込失敗: "+e.message;refresh()}
  }
 }
 const mediaControls=bindAudioMediaSession({session:navigator.mediaSession,createMetadata:title=>typeof MediaMetadata==="function"?new MediaMetadata({title}):null,commands:{play:()=>{if(active&&!active.playIntent)start(active)},pause:()=>{if(active)stop(active)},stop:()=>{if(active)stop(active)},seekto:jump}});
 function mediaState(){mediaControls.update({playing:!!active?.playIntent,title:active?.name??"Frequency Warp"});}
 function pauseBridge(p){p.bridgeInternalPause=true;p.mediaElement?.pause();if(p.directRoute)switchAudioRoute(p,p.context,false);}
 function startBridge(p,op){
  const el=p.mediaElement;if(!el||!p.bridgeRoute)return;
  p.bridgeInternalPause=false;
  const fallback=()=>{if(p===active&&!p.disposed&&p.op===op&&p.playIntent)switchAudioRoute(p,p.context,false);};
  // MediaSession pause/stop is the explicit transport command. A bridge
  // pause is also emitted by OS route negotiation, notably in background.
  el.onpause=()=>{if(p!==active||p.bridgeInternalPause||!p.playIntent)return;
    if(document.hidden&&navigator.audioSession?.state==="interrupted"){notice="OSによる音声中断 · 再生意図を保持";refresh();return;}
    fallback();
  };
  el.onwaiting=el.onstalled=el.onerror=fallback;
  el.onplaying=()=>{if(p===active&&p.playIntent&&!p.bridgeInternalPause)switchAudioRoute(p,p.context,true);};
  Promise.resolve(el.play()).then(()=>{if(p===active&&p.op===op&&p.playIntent&&!el.paused)switchAudioRoute(p,p.context,true);},fallback);
 }
 function start(p){
  if(p!==active||p.disposed)return;
  if(p.context.state==="closed"||p.media.error){rebuild(p,true);return;}
  const op=++p.op;clearTimeout(p.tailTimer);p.tail=false;p.playIntent=true;notice="";
  if(p.media.ended)p.media.currentTime=0;
  if(!p.recovered)p.lastStats=performance.now();
  p.start=p.media.currentTime;p.node?.port.postMessage({type:"reset"});gate(p,1);
  // Both calls are made in the initiating gesture, without an awaited
  // rebuild between activation and the browser's native play request.
  requestAudioPlaybackCategory(navigator.audioSession);
  const resumed=p.context.resume(),playing=p.media.play();startBridge(p,op);mediaState();
  if(p.directDry&&!p.node)void resumed.then(()=>attachDSP(p)).catch(()=>{});
  Promise.all([resumed,playing]).catch(e=>{
   if(p!==active||p.disposed||op!==p.op)return;
   if(navigator.audioSession?.state==="interrupted"){notice="OSによる音声中断 · 再生意図を保持";refresh();return;}
   if(!p.recovered&&e?.name!=="NotAllowedError"&&(p.context.state!=="running"||p.media.error)){rebuild(p,true);return;}
   stop(p);notice="再生失敗: "+e.message;refresh();
  });
  checkProgress(p,op);refresh();
 }
 function stop(p){
  ++p.op;p.playIntent=false;clearTimeout(recoveryTimer);clearTimeout(p.tailTimer);gate(p,0);pauseBridge(p);mediaState();
  const at=p.tail?p.media.duration:p.media.paused?p.media.currentTime:Math.max(p.start,p.media.currentTime-(p.directDry?0:p.latency/p.context.sampleRate*p.media.playbackRate));
  p.tail=false;p.media.pause();p.media.currentTime=at;p.node?.port.postMessage({type:"reset"});refresh();
 }
 function jump(position){
  const p=active;if(!p)return;
  const playing=p.playIntent||p.tail,op=++p.op;clearTimeout(p.tailTimer);p.tail=false;
  gate(p,0);pauseBridge(p);p.media.pause();
  p.media.currentTime=Math.max(0,Math.min(p.media.duration,position));p.start=p.media.currentTime;p.node?.port.postMessage({type:"reset"});
  const done=()=>{if(p!==active||p.op!==op)return;if(playing&&p.media.currentTime<p.media.duration)start(p);else{p.playIntent=false;refresh()}};
  if(p.media.seeking)p.media.addEventListener("seeked",done,{once:true});else done();
  refresh();
 }
 choose.onclick=()=>{try{context();void ctx.resume().catch(()=>{})}catch{}file.click()};
 file.onchange=()=>{const blob=file.files?.[0];file.value="";void load(blob)};
 play.onclick=()=>{if(active){if(active.playIntent&&!active.tail&&(active.context.state!=="running"||active.media.paused)&&!active.media.ended){restoreRoute(true);return;}if(active.playIntent||active.tail)stop(active);else{active.recovered=false;start(active)}}};
 dry.onclick=()=>{mode="dry";if(active){active.mode=mode;gains(active);refresh()}};
 wet.onclick=()=>{
  mode="wet";const p=active;if(!p)return;p.mode=mode;
  // addModule cannot be aborted. Reissuing registration into the same
  // context risks a duplicate processor if the first eventually resolves.
  // Only an explicit retry replaces that context; original playback is
  // otherwise retained. Never start a paused source as a side effect.
  if(p.context.state==="closed"||p.directDry&&stalledRegistration(p)){rebuild(p,p.playIntent&&!p.media.ended,true);return;}
  gains(p);if(p.directDry&&!p.node)void p.context.resume().then(()=>attachDSP(p)).catch(()=>{});
  refresh();
 };
 seek.oninput=()=>{dragging=true;view()};
 seek.onchange=()=>{dragging=false;jump(Number(seek.value))};
 seek.onpointercancel=()=>{dragging=false;view()};
 function drop(e){if(!e.dataTransfer?.types.includes("Files"))return;e.preventDefault();if(e.type==="drop")void load(e.dataTransfer.files[0])}
 function rebuild(p,playing,preparePaused=false){
  if(p!==active||p.disposed||pending)return;
  const old=p.context,position=Number.isFinite(p.media.currentTime)?p.media.currentTime:p.start;
  const media=document.createElement("audio"),url=URL.createObjectURL(p.blob);
  media.hidden=true;media.preload="auto";applySpeed(media,getSpeed());media.src=url;document.body.append(media);
  let next;
  try{
   // Build the replacement before disposing the previous source. The
   // native play request is made synchronously on an explicit gesture.
   ctx=null;const c=context();
   next={media,url,blob:p.blob,context:c,name:p.name,channels:p.channels,sourceRate:p.sourceRate,latency:0,high:0,op:0,start:position,tail:false,playIntent:false,disposed:false,directDry:true,mode,feedback:createPlaybackFeedback(),dspAbort:new AbortController(),dspError:"音声処理を復旧中",recovered:true};
   applySpeed(media,getSpeed());buildGraph(next);media.currentTime=position;gains(next);
  }catch(e){
   const failedContext=ctx;if(next)dispose(next);else{media.remove();URL.revokeObjectURL(url)}
   if(failedContext&&failedContext!==old)void failedContext.close().catch(()=>{});
   ctx=old;active=p;stop(p);notice="音声復旧失敗 · 再生操作で再試行: "+e.message;refresh();return;
  }
  active=next;dispose(p);if(old!==next.context&&old.state!=="closed")void old.close().catch(()=>{});
  notice=next.dspError;if(playing)start(next);else{if(preparePaused)void next.context.resume().then(()=>attachDSP(next)).catch(()=>{});refresh();}
 }
 function checkProgress(p,op){
  clearTimeout(recoveryTimer);
  if(document.hidden||p!==active||p.disposed||!p.playIntent)return;
  const clock=p.context.currentTime,position=p.media.currentTime,started=performance.now(),deadline=Math.max(1800,160*128/p.context.sampleRate*2500);
  recoveryTimer=setTimeout(()=>{
   if(document.hidden||p!==active||p.disposed||!p.playIntent||p.op!==op||p.media.ended)return;
   if(p.media.seeking){checkProgress(p,op);return;}
   const contextStuck=p.context.state!=="running"||p.context.currentTime<=clock+.02;
   const sourceStuck=p.media.paused||p.media.currentTime<=position+.02;
   if(contextStuck||sourceStuck){
    if(navigator.audioSession?.state==="interrupted"){notice="OSによる音声中断 · 再生意図を保持";refresh();return;}
    if(!p.recovered){rebuild(p,true);return;}
    stop(p);notice="音声出力を再開できません · 再生操作で再試行";refresh();return;
   }
   // Worklet already reports completed blocks. Do not infer failure from
   // zero RMS: intentional silence and removal mappings are valid.
   if(p.node&&!p.directDry&&p.lastStats<started&&performance.now()-p.lastStats>deadline){fallback(p,"変換処理が応答しません");void attachDSP(p);}
   // One successful window ends the previous recovery incident. Keep
   // monitoring only this active, visible, explicitly playing source.
   p.recovered=false;checkProgress(p,op);
  },deadline);
 }
 function restoreRoute(resumeAfterInterruption=false){
  const p=active;if(!p?.playIntent||p.disposed||p.media.ended)return;
  if(document.hidden&&resumeAfterInterruption!==true){settleAudioRoute(p,p.context);return;}
  if(p.context.state==="closed"){rebuild(p,true);return;}
  const op=p.op;if(resumeAfterInterruption!==true)p.recovered=false;
  // Re-establish the actual route even when WebAudio reports running.
  switchAudioRoute(p,p.context,false);void p.context.resume().catch(()=>{});
  if(p.media.paused&&!p.media.seeking)void p.media.play().catch(()=>{});
  // The media bridge may still claim to be playing after OS interruption.
  // Rebind its existing stream without creating another source clock.
  // Only a foreground/restore event forces the existing bridge to rebind.
  // An AudioSession active notification must not pause the bridge again,
  // because that can itself cause another session transition on iOS.
  if(resumeAfterInterruption!==true&&p.mediaElement){p.bridgeInternalPause=true;p.mediaElement.pause();p.mediaElement.srcObject=p.bridgeDestination.stream;}
  startBridge(p,op);if(p.directDry&&!p.node)void attachDSP(p);
  checkProgress(p,op);refresh();
 }
 const detachAudioSession=bindAudioSessionActivation(navigator.audioSession,()=>restoreRoute(true));
 document.addEventListener("visibilitychange",restoreRoute);window.addEventListener("pageshow",restoreRoute);
 window.addEventListener("dragover",drop);window.addEventListener("drop",drop);
 refresh();
 return {update(){apply(active)},setSpeed(value){return active?applySpeed(active.media,value):Number.isFinite(value)&&value>=.25&&value<=4;},dispose({documentClosing=false}={}){closed=true;clearTimeout(recoveryTimer);pending?.abort();mediaControls.dispose({documentClosing});dispose(active);active=null;if(frame)cancelAnimationFrame(frame);window.removeEventListener("dragover",drop);window.removeEventListener("drop",drop);document.removeEventListener("visibilitychange",restoreRoute);window.removeEventListener("pageshow",restoreRoute);detachAudioSession();void ctx?.close()}};
}
