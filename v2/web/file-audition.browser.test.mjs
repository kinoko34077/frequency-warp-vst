import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import puppeteer from "puppeteer-core";
test("local WAV through actual shared Worklet: position, revision, dry/wet and source retention",async()=>{
 const live=process.env.WARP_ENTRY_URL?.trim(),url=live?live.replace(/\/$/,"")+"/v2/":"http://127.0.0.1:8769/v2/";
 const server=live?null:spawn("python3",["-m","http.server","8769","--bind","127.0.0.1"],{cwd:"_site",stdio:"ignore"});
 let browser;
 try{
  browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage","--autoplay-policy=no-user-gesture-required"]});
  const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(String(e)));
  // Observe actual destination signal without adding a production diagnostic path.
  await page.evaluateOnNewDocument(()=>{
   const connect=AudioNode.prototype.connect,disconnect=AudioNode.prototype.disconnect;window.__destinationRoutes=new Set();
   window.__actualWorklet=null;
   AudioNode.prototype.disconnect=function(target,...args){if(target instanceof AudioDestinationNode||target===undefined)window.__destinationRoutes.delete(this);return disconnect.apply(this,arguments)};
   AudioNode.prototype.connect=function(target,...args){
    if(this instanceof AudioWorkletNode)window.__actualWorklet=this;
    if(target instanceof AudioDestinationNode)window.__destinationRoutes.add(this);
    if(target instanceof MediaStreamAudioDestinationNode){
     const analyser=this.context.createAnalyser();analyser.fftSize=8192;analyser.smoothingTimeConstant=0;
     connect.call(this,analyser);window.__actualOutput=analyser;
    }
    return connect.call(this,target,...args);
   };
  });
  let ready=false;for(let i=0;i<10&&!ready;i++){try{await page.goto(url);await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready",{timeout:5000});ready=true}catch{await new Promise(r=>setTimeout(r,400))}}
  assert.ok(ready,errors.join(";"));
  await page.evaluate(()=>{
   const rate=48000,frames=rate*12,buf=new ArrayBuffer(44+frames*2),v=new DataView(buf);
   const str=(at,s)=>[...s].forEach((x,i)=>v.setUint8(at+i,x.charCodeAt(0)));
   str(0,"RIFF");v.setUint32(4,buf.byteLength-8,true);str(8,"WAVE");str(12,"fmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,"data");v.setUint32(40,frames*2,true);
   for(let i=0;i<frames;i++)v.setInt16(44+i*2,Math.round(8192*Math.cos(2*Math.PI*512*i/rate)),true);
   const dt=new DataTransfer();dt.items.add(new File([buf],"actual.wav",{type:"audio/wav"}));const input=document.querySelector("#audio-file");input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));
  });
  await page.waitForFunction(()=>document.querySelector("#audio-name").textContent==="actual.wav"&&!document.querySelector("#audio-play").disabled,{timeout:20000});
  assert.equal(await page.$eval("audio",e=>e.paused),true);
  await page.waitForFunction(()=>document.querySelector("#audio-wet").getAttribute("aria-pressed")==="true",{timeout:15000});
  assert.equal(await page.$eval("#audio-wet",e=>e.getAttribute("aria-pressed")),"true");
  assert.equal(await page.$eval("#audio-dry",e=>e.getAttribute("aria-pressed")),"false");
  const spectral=async(target)=>page.evaluate(f=>{
   const a=window.__actualOutput,x=new Float32Array(a.fftSize);a.getFloatTimeDomainData(x);
   let r=0,i=0;for(let n=0;n<x.length;n++){const phase=2*Math.PI*f*n/a.context.sampleRate;r+=x[n]*Math.cos(phase);i-=x[n]*Math.sin(phase)}
   return 2*Math.hypot(r,i)/x.length;
  },target);
  const waitTone=async(f,old)=>{
   let a=0,b=1;for(let i=0;i<25;i++){a=await spectral(f);b=await spectral(old);if(a>.12&&b<.045)return {a,b};await new Promise(r=>setTimeout(r,100))}
   assert.fail(JSON.stringify({f,old,a,b}));
  };
  await page.click("#audio-play");await page.waitForFunction(()=>!document.querySelector("audio").paused);
  await waitTone(512,249.5); // fresh neutral, transform selected
  await page.waitForFunction(()=>window.__destinationRoutes.size===0);
  assert.equal(await page.evaluate(()=>navigator.mediaSession?.playbackState),"playing");
  assert.equal(await page.$eval("#processing-engine",e=>e.value),"1");
  await page.click("#audio-wet");await waitTone(512,249.5);
  const editFx=async(id,value)=>{await page.focus(id);await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type(String(value));await page.keyboard.press("Enter");};
  await page.click("#ring-enabled");await editFx("#carrier-hz",128);
  await page.waitForFunction(()=>document.querySelector("#audio-status").textContent.includes("最新設定を受理"));
  await page.waitForFunction(()=>{const a=window.__actualOutput,x=new Float32Array(a.fftSize);a.getFloatTimeDomainData(x);const amp=f=>{let re=0,im=0;for(let i=0;i<x.length;i++){let p=2*Math.PI*f*i/a.context.sampleRate;re+=x[i]*Math.cos(p);im+=x[i]*Math.sin(p)}return 2*Math.hypot(re,im)/x.length};return amp(384)>.08&&amp(640)>.08&&amp(512)<.045},{polling:100,timeout:8000});
  await page.click("#audio-dry");await waitTone(512,384);await page.click("#audio-wet");await page.click("#ring-enabled");
  await page.click("#crusher-enabled");await editFx("#bits-integer",3);
  // Actual output Fs, not a guessed nominal rate. No-change edit must not
  // silently round a requested fractional sample period to an integer.
  const fs=await page.evaluate(()=>window.__actualOutput.context.sampleRate),requested=fs/4.36;
  const rateValue=()=>page.$eval("#rate-hz",e=>Number(e.dataset.canonicalValue));
  await editFx("#rate-hz",requested);
  assert.equal(await rateValue(),requested);
  assert.match(await page.$eval("#rate-samples",e=>e.value),/^≈4\.36$/);
  await page.focus("#rate-samples");await page.keyboard.press("F2");
  assert.equal(await page.$eval("#rate-samples",e=>e.value),"4");
  await page.keyboard.press("Enter");assert.equal(await rateValue(),requested);
  await page.focus("#rate-samples");await page.focus("#rate-rail");
  assert.equal(await page.$eval("#rate-control",e=>e.dataset.projection),"samples");
  const thumb=()=>page.$eval("#rate-rail",e=>Number(e.value));
  const priorThumb=await thumb();await page.keyboard.press("ArrowUp");
  assert.equal(await rateValue(),fs/5);assert.ok(await thumb()>priorThumb);
  await page.focus("#rate-percent");assert.equal(await page.$eval("#rate-control",e=>e.dataset.projection),"samples");
  await page.focus("#rate-samples");await page.focus("#rate-rail");
  await page.keyboard.press("ArrowDown");assert.equal(await rateValue(),fs/4);
  await editFx("#rate-samples",31);assert.equal(await rateValue(),fs/31);
  await page.focus("#rate-rail");await page.keyboard.press("ArrowUp");assert.equal(await rateValue(),fs/32);
  await page.$eval("#rate-rail",e=>e.scrollIntoView({block:"center"}));
  const rect=await page.$eval("#rate-rail",e=>{const r=e.getBoundingClientRect();return {x:r.left+r.width/2,top:r.top,h:r.height};});
  await page.mouse.click(rect.x,rect.top+rect.h*.7);const lower=await rateValue();
  await page.mouse.click(rect.x,rect.top+rect.h*.3);assert.ok(await rateValue()<lower,"upward sample rail travel increases positive count");
  await page.focus("#rate-rail");await page.keyboard.press("Home");assert.equal(await rateValue(),0);
  await editFx("#rate-hz",12000);assert.equal(await page.$eval("#rate-control",e=>e.dataset.projection),"linear");
  await page.waitForFunction(()=>document.querySelector("#audio-status").textContent.includes("最新設定を受理"));
  await page.waitForFunction(()=>{const a=window.__actualOutput,x=new Float32Array(a.fftSize);a.getFloatTimeDomainData(x);return x.some(v=>Math.abs(v)>.2)&&x.every(v=>Math.abs(v*4-Math.round(v*4))<.002)&&x.filter((v,i)=>i&&v===x[i-1]).length>x.length*.7},{polling:100,timeout:8000});
  await page.click("#crusher-enabled");await waitTone(512,249.5);
  // Explicit B maps a tone by exactly two bins at the actual output Fs/1024.
  const shift=await page.evaluate(()=>2*window.__actualOutput.context.sampleRate/1024);
  await page.focus("#move-hz");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type(String(shift));await page.keyboard.press("Enter");
  await waitTone(512+shift,512);
  await page.$eval("#processing-engine",e=>{e.value="0";e.dispatchEvent(new Event("change"))});
  const before=await page.$eval("audio",e=>e.currentTime);
  await page.click("#audio-dry");await waitTone(512,512+shift);
  assert.ok(await page.$eval("audio",e=>e.currentTime)>=before);
  await page.click("#audio-wet");
  await page.focus("#move-hz");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("128");await page.keyboard.press("Enter");
  await waitTone(640,512);
  await page.waitForFunction(()=>document.querySelector("#audio-status").textContent.includes("最新設定を受理"));
  await page.click("#audio-play");assert.equal(await page.$eval("audio",e=>e.paused),true);assert.equal(await page.evaluate(()=>navigator.mediaSession?.playbackState),"paused");
  const savedPosition=await page.$eval("audio",e=>e.currentTime);
  await page.evaluate(()=>window.__actualOutput.context.close());
  await page.evaluate(()=>window.dispatchEvent(new Event("pageshow")));
  assert.equal(await page.$eval("audio",e=>e.paused),true,"paused source must not auto-start");
  await page.click("#audio-play");await waitTone(640,512);
  assert.equal(await page.$eval("#audio-name",e=>e.textContent),"actual.wav");
  assert.ok(await page.$eval("audio",e=>e.currentTime)>=savedPosition-.1,"recovered source position");
  await page.click("#audio-play");assert.equal(await page.$eval("audio",e=>e.paused),true);
  // Simulate WebKit returning running/resume success while its render clock is stopped.
  await page.$eval("#audio-seek",e=>{e.value="2";e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}))});
  await page.waitForFunction(()=>Math.abs(document.querySelector("audio").currentTime-2)<.05);
  await page.evaluate(async()=>{const c=window.__actualOutput.context;await c.suspend();Object.defineProperty(c,"state",{get:()=>"running"});c.resume=()=>Promise.resolve();window.__stuckContext=c;});
  await page.click("#audio-play");
  await page.waitForFunction(()=>window.__actualOutput.context!==window.__stuckContext,{polling:100,timeout:8000});
  await waitTone(640,512);assert.equal(await page.$eval("#audio-name",e=>e.textContent),"actual.wav");
  await page.click("#audio-play");assert.equal(await page.$eval("audio",e=>e.paused),true);
  // A healthy initial window is not lifetime proof of playback health.
  await page.$eval("#audio-seek",e=>{e.value="0";e.dispatchEvent(new Event("change",{bubbles:true}))});
  await page.waitForFunction(()=>document.querySelector("audio").currentTime<.05);
  await page.click("#audio-play");await waitTone(640,512);
  await page.waitForFunction(()=>document.querySelector("audio").currentTime>2.3,{timeout:5000});
  await page.evaluate(async()=>{const c=window.__actualOutput.context;await c.suspend();Object.defineProperty(c,"state",{get:()=>"running"});c.resume=()=>Promise.resolve();window.__lateStallContext=c;});
  await page.waitForFunction(()=>window.__actualOutput.context!==window.__lateStallContext,{polling:100,timeout:8000});
  await waitTone(640,512);assert.equal(await page.$eval("#audio-name",e=>e.textContent),"actual.wav");
  await page.click("#audio-play");assert.equal(await page.$eval("audio",e=>e.paused),true);
  await page.$eval("#audio-seek",e=>{e.value="4";e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}))});
  await page.waitForFunction(()=>Math.abs(document.querySelector("audio").currentTime-4)<.05);
  assert.equal(await page.$eval("audio",e=>e.paused),true);
  await page.click("#audio-play");await waitTone(640,512);
  await page.evaluate(()=>window.__actualWorklet.dispatchEvent(new Event("processorerror")));
  await waitTone(512,640);await page.click("#audio-wet");await waitTone(640,512);
  await page.$eval("#audio-seek",e=>{e.value="2";e.dispatchEvent(new Event("change",{bubbles:true}))});
  await page.waitForFunction(()=>document.querySelector("audio").currentTime>=1.95&&!document.querySelector("audio").paused);
  await page.setCacheEnabled(false);await page.setRequestInterception(true);
  let blocked=0;const retire=req=>{if(new URL(req.url()).pathname.endsWith("/realtime.worklet.js")){blocked++;req.abort("failed")}else req.continue()};page.on("request",retire);
  await page.evaluate(async()=>{window.__retiredContext=window.__actualOutput.context;await window.__retiredContext.close();window.dispatchEvent(new Event("pageshow"));});
  await page.waitForFunction(()=>window.__actualOutput.context!==window.__retiredContext,{polling:100,timeout:8000});await waitTone(640,512);
  assert.ok(blocked>0,"retired worklet URL was exercised");assert.equal(await page.$eval("#audio-name",e=>e.textContent),"actual.wav");
  page.off("request",retire);await page.setRequestInterception(false);
  // Rapid seeks during play must preserve the explicit play intent, not
  // interpret the internal pause as a user pause. No second source clock.
  await page.$eval("#audio-seek",e=>{for(const at of ["7","8"]){e.value=at;e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}))}});
  await page.waitForFunction(()=>{const e=document.querySelector("audio");return !e.paused&&e.currentTime>=7.95},{timeout:5000});
  await waitTone(640,512);
  await page.evaluate(()=>{const dt=new DataTransfer();dt.items.add(new File(["broken"],"broken.wav",{type:"audio/wav"}));const e=document.querySelector("#audio-file");e.files=dt.files;e.dispatchEvent(new Event("change",{bubbles:true}))});
  await page.waitForFunction(()=>document.querySelector("#audio-status").textContent.includes("読込失敗"));
  assert.equal(await page.$eval("#audio-name",e=>e.textContent),"actual.wav");assert.equal(await page.$eval("audio",e=>e.paused),false);await waitTone(640,512);
  await page.click("#audio-play");assert.equal(await page.$eval("audio",e=>e.paused),true);
  // True MP3, generated independently from the same analytic stereo tone.
  const encoded=Array.from(await readFile(new URL("./fixtures/512hz-stereo.mp3",import.meta.url)));
  await page.evaluate(bytes=>{const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(bytes)],"actual.mp3",{type:"audio/mpeg"}));const e=document.querySelector("#audio-file");e.files=dt.files;e.dispatchEvent(new Event("change",{bubbles:true}))},encoded);
  await page.waitForFunction(()=>document.querySelector("#audio-name").textContent==="actual.mp3",{timeout:20000});
  await page.click("#audio-play");await waitTone(640,512);
  await page.click("#audio-dry");await waitTone(512,640);
  await page.$eval("#audio-seek",e=>{e.value="3";e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}))});
  await page.waitForFunction(()=>{const e=document.querySelector("audio");return !e.paused&&e.currentTime>=2.95});
  await waitTone(512,640);
  await page.click("#audio-play");assert.equal(await page.$eval("audio",e=>e.paused),true);
  // General reciprocal inversion in [128,2048] with p=1 maps 512→1664.
  await page.click("#general-toggle");
  const edit=async(id,value)=>{await page.focus(id);await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type(String(value));await page.keyboard.press("Enter")};
  await edit("#low-hz",128);await edit("#high-hz",2048);await edit("#anchor-hz",512);await edit("#move-hz",0);await edit("#a-percent",100);
  await page.click("#audio-wet");await page.click("#audio-play");await waitTone(1664,512);
  await page.waitForFunction(()=>document.querySelector("#audio-status").textContent.includes("最新設定を受理"));
  await page.click("#audio-play");
  // Previously this valid file failed to load when the stored logical H
  // exceeded the device Nyquist. Keep the reference outside as well.
  // Extend the configured processing range before testing a logical H above Nyquist.
  await page.click('summary[aria-label="表示設定"]');
  await page.click("#processing-full");
  await page.$eval("#processing-high",e=>{e.value="100000";e.dispatchEvent(new Event("input",{bubbles:true}))});
  await page.click("#processing-bounds button[type=submit]");
  await page.click('summary[aria-label="表示設定"]');
  await edit("#a-percent",0);await edit("#high-hz",100000);await edit("#anchor-hz",200000);await edit("#move-hz",0);
  await page.evaluate(bytes=>{const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(bytes)],"wide-band.mp3",{type:"audio/mpeg"}));const e=document.querySelector("#audio-file");e.files=dt.files;e.dispatchEvent(new Event("change",{bubbles:true}))},encoded);
  await page.waitForFunction(()=>document.querySelector("#audio-name").textContent==="wide-band.mp3",{timeout:20000});
  assert.equal(await page.$eval("#high-hz",e=>Number(e.dataset.canonicalValue)),100000);
  await page.waitForFunction(()=>document.querySelector("#graph").classList.contains("has-applied-mapping")&&document.querySelector("#physical-curve").getAttribute("d").length>0);
  await page.click(".harmonics summary");await page.waitForSelector("#rows .physical-cell");assert.ok(await page.$$eval("#rows .physical-cell",e=>e.every(x=>x.textContent.length>0)));
  assert.equal(await page.$eval("#anchor-hz",e=>Number(e.dataset.canonicalValue)),200000);
  await page.click("#audio-wet");await page.click("#audio-play");await waitTone(512,1664);await page.click("#audio-play");
  assert.deepEqual(errors,[]);
  // A native-playable compressed file must not depend on a second decoder
  // or on successful DSP initialization. Force both failures separately.
  const degraded=await browser.newPage();
  await degraded.evaluateOnNewDocument(()=>{
   const getter=Object.getOwnPropertyDescriptor(BaseAudioContext.prototype,"audioWorklet");
   const seen=new WeakSet();
   Object.defineProperty(BaseAudioContext.prototype,"audioWorklet",{...getter,get(){
    const worklet=getter.get.call(this);
    if(!seen.has(worklet)){
     seen.add(worklet);const original=worklet.addModule.bind(worklet);
     worklet.addModule=(...args)=>window.__rejectDSP===false?original(...args):new Promise((resolve,reject)=>{window.__releaseDSP=()=>reject(Error("simulated stalled DSP fetch"));});
    }
    return worklet;
   }});
  });
  await degraded.setRequestInterception(true);
  degraded.on("request",req=>{if(req.url().includes("mediabunny-1.66.1.mjs"))req.abort("failed");else req.continue()});
  await degraded.goto(url);await degraded.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
  const [chooser]=await Promise.all([degraded.waitForFileChooser(),degraded.click("#audio-open")]);
  await chooser.accept([fileURLToPath(new URL("./fixtures/512hz-stereo.mp3",import.meta.url))]);
  await degraded.waitForFunction(()=>document.querySelector("#audio-name").textContent==="512hz-stereo.mp3"&&!document.querySelector("#audio-play").disabled,{timeout:5000});
  assert.equal(await degraded.$eval("#audio-dry",e=>e.getAttribute("aria-pressed")),"true");
  await degraded.click("#audio-play");await degraded.waitForFunction(()=>!document.querySelector("audio").paused&&document.querySelector("audio").currentTime>0.1,{timeout:5000});
  await degraded.waitForFunction(()=>typeof window.__releaseDSP==="function");await degraded.evaluate(()=>{window.__rejectDSP=false;window.__releaseDSP()});
  await degraded.waitForFunction(()=>document.querySelector("#audio-wet").getAttribute("aria-pressed")==="true",{timeout:15000});
  // A registration that never settles cannot be recovered by awaiting
  // the very same promise. Explicit Wet retry must retain a paused file.
  const stalled=await browser.newPage();
  await stalled.evaluateOnNewDocument(()=>{
   const getter=Object.getOwnPropertyDescriptor(BaseAudioContext.prototype,"audioWorklet"),seen=new WeakSet();
   window.__moduleContexts=0;
   Object.defineProperty(BaseAudioContext.prototype,"audioWorklet",{...getter,get(){
    const worklet=getter.get.call(this);
    if(!seen.has(worklet)){seen.add(worklet);const n=++window.__moduleContexts,original=worklet.addModule.bind(worklet);
     worklet.addModule=(...args)=>n===1?new Promise(()=>{}):original(...args);}
    return worklet;
   }});
  });
  await stalled.goto(url);await stalled.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
  const [stalledChooser]=await Promise.all([stalled.waitForFileChooser(),stalled.click("#audio-open")]);
  await stalledChooser.accept([fileURLToPath(new URL("./fixtures/512hz-stereo.mp3",import.meta.url))]);
  await stalled.waitForFunction(()=>document.querySelector("#audio-name").textContent==="512hz-stereo.mp3",{timeout:5000});
  await stalled.waitForFunction(()=>document.querySelector("#audio-status").textContent.includes("時間切れ"),{timeout:16000});
  assert.equal(await stalled.$eval("audio",e=>e.paused),true);
  await stalled.click("#audio-wet");
  await stalled.waitForFunction(()=>window.__moduleContexts===2&&document.querySelector("#audio-wet").getAttribute("aria-pressed")==="true",{timeout:15000});
  assert.equal(await stalled.$eval("#audio-name",e=>e.textContent),"512hz-stereo.mp3");
  assert.equal(await stalled.$eval("audio",e=>e.paused),true,"DSP recovery must not auto-start paused source");
  await stalled.click("#audio-play");await stalled.waitForFunction(()=>document.querySelector("audio").currentTime>.1&&!document.querySelector("audio").paused);
  await stalled.close();
  // Keep two real players active, then retire one document. The surviving
  // player must preserve its source clock and actual PCM output.
  // Puppeteer pointer helpers depend on a foreground painting frame.
  await page.bringToFront();
  await page.$eval("#audio-seek",e=>{e.value="0";e.dispatchEvent(new Event("change",{bubbles:true}))});
  await page.click("#audio-play");await waitTone(512,1664);
  const beforeClose=await page.$eval("audio",e=>e.currentTime);
  await degraded.bringToFront();
  await degraded.close();
  await page.bringToFront();
  await page.waitForFunction(t=>{const e=document.querySelector("audio");return !e.paused&&e.currentTime>t+.15},{polling:100,timeout:5000},beforeClose);
  await waitTone(512,1664);
  await page.click("#audio-play");
 }finally{await browser?.close();server?.kill()}
});
