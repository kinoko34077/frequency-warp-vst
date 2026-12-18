import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {harmonicTargetIndex} from "./workbench-model.mjs";
import puppeteer from "puppeteer-core";
const live=process.env.WARP_ENTRY_URL?.trim();
test("exact target ordinal keeps integer precision, sign and zero",()=>{
 const m=4294967295,k=9007199;
 const exact=1n+(BigInt(k)-1n)*BigInt(m);
 assert.ok(exact>BigInt(Number.MAX_SAFE_INTEGER));
 assert.notEqual(BigInt(Number(exact)),exact);
 assert.equal(harmonicTargetIndex({m,n:1},k),exact);
 assert.equal(harmonicTargetIndex({m,n:-m},1),-BigInt(m));
 assert.equal(harmonicTargetIndex({m,n:-m},2),0n);
});
test("v2 workbench: actual pointer/touch/keyboard, atomic undo, stable viewport",async()=>{
 const server=live?null:spawn("python3",["-m","http.server","8767","--bind","127.0.0.1"],{cwd:"_site",stdio:"ignore"});
 let browser;
 try{
 browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
 const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(String(e)));
 const url=(live||"http://127.0.0.1:8767/").replace(/\/$/,"")+"/v2/";
 let ready=false;
 for(let i=0;i<10&&!ready;i++){try{const r=await page.goto(url,{waitUntil:"domcontentloaded",timeout:15000});if(!r?.ok())throw Error("HTTP");await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready",{timeout:8000});ready=true}catch{await new Promise(r=>setTimeout(r,1000))}}
 assert.ok(ready,"v2 did not boot: "+errors.join(";"));
 // A new entry must boot without requesting any unversioned JS or WASM.
 const isolated=await browser.newPage();
 await isolated.setRequestInterception(true);
 const seen=new Set();let retireOnce=false,retired=false,retried=false;
 isolated.on("framenavigated",frame=>{if(frame===isolated.mainFrame()&&new URL(frame.url()).searchParams.has("fw-reload"))retried=true;});
 isolated.on("request",req=>{
  const url=new URL(req.url());
  if(url.pathname.endsWith(".css")){req.abort("failed");return;}
  if(/\.(?:mjs|js|wasm)$/.test(url.pathname)){
   const m=url.pathname.match(/\/_assets\/([a-f0-9]{24})\//);
   if(!m){req.abort("failed");return;}
   if(retireOnce&&!retired&&url.pathname.endsWith("/v2/app.mjs")){retired=true;req.abort("failed");return;}
   seen.add(m[1]);
  }
  req.continue();
 });
 await isolated.goto(url,{waitUntil:"domcontentloaded"});
 await isolated.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready",{timeout:15000});
 assert.equal(seen.size,1,"one revision must own the entire v2 boot");
 assert.ok(await isolated.$eval(".mixer-bank",e=>getComputedStyle(e).display==="flex"),"all CSS network requests blocked; actual compact layout must survive");
 // Simulate an entry cached from a now-retired release. The first module
 // request fails; a fresh document must recover without clearing work.
 await isolated.evaluate(()=>{
  localStorage.clear();sessionStorage.clear();
  localStorage.setItem("frequency-warp-v2-workbench:1",JSON.stringify({
   graphLog:.5,state:{f:432,m:4,n:4,virtual:null,manual:null,follow:true}
  }));
 });
 await isolated.setCacheEnabled(false);retireOnce=true;
 await isolated.goto(url+"?fw-reload=424",{waitUntil:"domcontentloaded"}).catch(()=>{});
 await isolated.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready"&&!new URL(location.href).searchParams.has("fw-reload"),{timeout:20000});
 assert.ok(retired&&retried,"retired release must have recovered through a fresh request");
 assert.equal(await isolated.$eval("#f-hz",e=>Number(e.dataset.canonicalValue)),432);
 assert.equal(await isolated.$eval("#graph-log",e=>e.value),"50");assert.equal(await isolated.$eval("#graph-log-y",e=>e.value),"50");
 await isolated.close();
 // A semantically invalid saved model is not a fresh start. Keep its
 // record visible alongside valid prior work and do not replace it on boot.
 await page.evaluate(()=>{
  localStorage.clear();sessionStorage.clear();
  const prefix="fw-v2-workspace:2:",bad={id:"rejected-test",rev:1,time:1,data:{state:{f:-1}}},good={id:"valid-test",rev:1,time:2,data:{state:{f:432,m:4,n:4,virtual:null,manual:null,follow:true}}};
  localStorage.setItem(prefix+bad.id,JSON.stringify(bad));localStorage.setItem(prefix+good.id,JSON.stringify(good));localStorage.setItem(prefix+"latest",JSON.stringify(bad.id));
 });
 await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
 assert.match(await page.$eval("#status",e=>e.textContent),/保存設定を復元できません/);
 assert.equal(await page.$eval("#f-hz",e=>Number(e.dataset.canonicalValue)),350);
 await page.click("[aria-label=表示設定]");await page.click("#recoveries summary");
 await page.waitForFunction(()=>document.querySelectorAll("#recovery-list button").length===2);
 assert.ok(await page.evaluate(()=>Array.from(document.querySelectorAll("#recovery-list button")).some(e=>e.textContent.includes("F -1 Hz"))));
 await page.evaluate(()=>Array.from(document.querySelectorAll("#recovery-list button")).find(e=>e.textContent.includes("F 432 Hz")).click());
 await page.waitForFunction(()=>Number(document.querySelector("#f-hz").dataset.canonicalValue)===432);
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem("fw-v2-workspace:2:rejected-test")).data.state.f),-1);
 const waitBoot=async p=>{
  try{
   await p.waitForFunction(()=>["ready","failed"].includes(document.documentElement.dataset.v2Boot),{polling:100,timeout:30000});
   const boot=await p.evaluate(()=>({state:document.documentElement.dataset.v2Boot,status:document.querySelector("#status")?.textContent,hidden:document.hidden,url:location.href}));
   assert.equal(boot.state,"ready",JSON.stringify(boot));
  }catch(e){throw Error("Tab boot: "+JSON.stringify(await p.evaluate(()=>({state:document.documentElement.dataset.v2Boot,status:document.querySelector("#status")?.textContent,hidden:document.hidden,url:location.href})).catch(()=>null)),{cause:e});}
 };
 const val=id=>page.$eval(id,el=>Number(el.dataset.canonicalValue));
 const rect=id=>page.$eval(id,el=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height]});
 const grid=()=>page.$eval("#grid",e=>e.innerHTML);
 for(const [width,height,touch] of [[320,568,true],[390,844,true],[393,853,true],[844,390,true],[768,1024,true],[1024,768,true],[1365,900,false]]){
  await page.setViewport({width,height,isMobile:touch,hasTouch:touch});
  await page.evaluate(()=>{localStorage.clear();sessionStorage.clear()});await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
  const click=async id=>{await page.$eval(id,el=>el.scrollIntoView({block:"center"}));if(touch)await page.tap(id);else await page.click(id);};
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"horizontal overflow "+width);
  // Required direct manipulation, not an arbitrary total number of bars.
  for(const key of ["f","v","m","n","s","move","a","anchor","p","q"]){
   const rail=await page.$eval("#"+key+"-rail",e=>{e.scrollIntoView({block:"center"});const b=e.getBoundingClientRect();return {width:b.width,height:b.height,hit:document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===e,hidden:e.getAttribute("aria-hidden"),tab:e.tabIndex};});
   assert.ok(rail.width>=40&&rail.height>=70&&rail.hit&&rail.hidden!=="true"&&rail.tab>=0,"required rail "+key+" inaccessible at "+width+" "+JSON.stringify(rail));
  }
  assert.ok(await page.$eval("#v-control",e=>{const r=[...e.querySelectorAll(".inline-value")].map(x=>x.getBoundingClientRect());return r.length===3&&r.every((x,i)=>x.width>20&&(i===0||x.y>r[i-1].y))&&r.every(x=>x.left>=e.getBoundingClientRect().left-1&&x.right<=e.getBoundingClientRect().right+1)}),"numeric row "+width);
  assert.ok(await page.$eval("#v-control",e=>{const rail=e.querySelector("input[type=range]"),b=rail.getBoundingClientRect(),name=e.querySelector(".param-label").getBoundingClientRect(),values=e.querySelector(".param-values").getBoundingClientRect();return rail.getAttribute("aria-orientation")==="vertical"&&b.height>b.width&&name.bottom<=b.top&&values.top>=b.bottom&&e.getBoundingClientRect().width<=60;}),"compact vertical strip "+width);
  assert.ok(await page.$eval("#goal-content",e=>{const a=e.querySelector("#f-control").getBoundingClientRect(),b=e.querySelector("#v-control").getBoundingClientRect(),c=e.querySelector("#m-control").getBoundingClientRect(),link=e.querySelector("#spacing-link");return a.top===b.top&&b.top===c.top&&Math.abs(b.left-a.right)<1&&getComputedStyle(link).position==="absolute"}),"floating link and one-row goal "+width);
  assert.ok(await page.$eval("#mapping-content",e=>{const a=e.querySelector("#a-control").getBoundingClientRect(),b=e.querySelector("#move-control").getBoundingClientRect(),c=e.querySelector("#anchor-control").getBoundingClientRect();return a.top===b.top&&b.top===c.top&&a.height>100&&a.height===b.height&&b.height===c.height}),"single row compact mapping "+width);
  assert.ok(await page.evaluate(()=>{const ids=["f","v","m","n","a","p","move","q","s","anchor","carrier","bits","rate"];const top=ids.map(k=>document.getElementById(k+"-rail").getBoundingClientRect().top),heights=ids.map(k=>document.getElementById(k+"-control").getBoundingClientRect().height);return Math.max(...top)-Math.min(...top)<1&&Math.max(...heights)-Math.min(...heights)<1&&!document.querySelector(".mixer-bank .formula")}),"all general and FX strips aligned "+width);
  assert.equal(await page.$eval("#carrier-control",e=>e.dataset.projection),"linear");assert.equal(await page.$eval("#rate-control",e=>e.dataset.projection),"linear");
  assert.ok(await page.$eval("#graph-log",e=>e.getBoundingClientRect().width<=115),"compact log rail");
  const axisPosition=await page.evaluate(()=>{
   const graph=document.querySelector("#graph"),area=document.querySelector("#graph-bg"),m=graph.getScreenCTM(),at=(x,y)=>{const p=graph.createSVGPoint();p.x=x;p.y=y;return p.matrixTransform(m)},center=id=>{const b=document.getElementById(id).getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}},l=at(+area.getAttribute("x"),+area.getAttribute("y")),r=at(+area.getAttribute("x") + +area.getAttribute("width"),+area.getAttribute("y") + +area.getAttribute("height"));
   const xp=center("zoom-in"),xm=center("zoom-out"),yp=center("zoom-y-in"),ym=center("zoom-y-out");
   return {ok:Math.abs(xp.x-r.x)<2&&Math.abs(xm.x-l.x)<2&&xp.y>r.y&&xm.y>r.y&&yp.x<l.x&&ym.x<l.x&&Math.abs(ym.y-r.y)<3&&yp.y<=l.y+13,l:{x:l.x,y:l.y},r:{x:r.x,y:r.y},xp,xm,yp,ym};
  });assert.ok(axisPosition.ok,"axis-end button position "+width+" "+JSON.stringify(axisPosition));
  const axisControls=await page.evaluate(()=>{const box=id=>document.getElementById(id).getBoundingClientRect(),x=box("graph-scale-x"),y=box("graph-scale-y"),xp=box("zoom-in"),xm=box("zoom-out"),yp=box("zoom-y-in"),ym=box("zoom-y-out");return {ok:x.left>=xm.right&&x.right<=xp.left&&y.top>=yp.bottom&&y.bottom<=ym.top&&Math.abs((x.top+x.bottom-xp.top-xp.bottom)/2)<2&&Math.abs((y.left+y.right-yp.left-yp.right)/2)<2,railX:box("graph-log").width,railY:box("graph-log-y").height};});assert.ok(axisControls.ok&&axisControls.railX>10&&axisControls.railY>10,"axis scale adjacent, no button overlap "+width+" "+JSON.stringify(axisControls));
  await click("[aria-label=操作ヘルプ]");assert.ok(await page.$eval(".quick-help",e=>e.closest("details").open));await click("#reset");assert.ok(await page.$eval(".quick-help",e=>!e.closest("details").open));
  await page.$eval("#v-rail",e=>e.scrollIntoView({block:"center"}));
  assert.ok(await page.$eval("#v-rail",e=>{const r=e.getBoundingClientRect();return r.width>=40&&r.height>=70&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===e;}),"rail inaccessible "+width);
  assert.equal(await val("#v-hz"),87.5);assert.equal(await val("#move-hz"),0);assert.equal(await val("#first"),4);
  const before=await grid();
  await click("#v-control .range-step[data-range-step=plus]");assert.ok(await val("#v-hz")>87.5);assert.equal(await grid(),before);
  await click("#undo");
  await page.focus("#v-percent");await page.focus("#v-rail");await page.keyboard.press("ArrowRight");assert.ok(Math.abs(await val("#v-hz")-87.5*100**.001)<1e-9);await click("#undo");assert.equal(await val("#v-hz"),87.5);
  await page.focus("#v-hz");await page.focus("#v-rail");await page.keyboard.press("ArrowRight");assert.ok(Math.abs(await val("#v-hz")-87.51)<1e-9);await click("#undo");
  await page.focus("#v-percent");await page.focus("#v-rail");await page.keyboard.press("ArrowRight");assert.ok(Math.abs(await val("#v-hz")-89.48)<1e-9);await click("#undo");assert.equal(await val("#v-hz"),87.5);
  // Real completed taps: first tap never makes the input writable.
  await click("#v-hz");assert.ok(await page.$eval("#v-hz",e=>e.readOnly));
  if(touch)await page.tap("#v-hz");else await page.click("#v-hz");
  assert.ok(await page.$eval("#v-hz",e=>!e.readOnly&&document.activeElement===e),"double activation "+width);
  await page.keyboard.press("Backspace");await page.keyboard.type("100");
  assert.equal(await val("#v-hz"),87.5);
  await page.keyboard.press("Tab");assert.ok(await page.$eval("#v-hz",e=>!e.readOnly&&e.value==="100"));
  await page.focus("#v-hz");await page.keyboard.press("Enter");
  assert.equal(await val("#v-hz"),100);assert.equal(await val("#f-hz"),400);assert.equal(await page.$eval("#spacing-link",e=>e.getAttribute("aria-pressed")),"true");assert.equal(await val("#move-hz"),0);assert.equal(await grid(),before);assert.equal(await page.$eval("#slope",e=>e.value),"1.00");
  await click("#undo");assert.equal(await val("#v-hz"),87.5);assert.equal(await val("#f-hz"),350);
  await click("#redo");assert.equal(await val("#v-hz"),100);assert.equal(await val("#f-hz"),400);
  // Both directions through real mouse/touch pointer input with link ON.
  const fRail=await page.$eval("#f-rail",e=>{e.scrollIntoView({block:"center",inline:"center"});const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height*.25};});
  if(touch)await page.touchscreen.tap(fRail.x,fRail.y);else await page.mouse.click(fRail.x,fRail.y);
  assert.notEqual(await val("#f-hz"),400,"source rail didn't edit "+width);assert.ok(Math.abs(await val("#f-hz")/4-await val("#v-hz"))<1e-8);
  await click("#undo");assert.equal(await val("#f-hz"),400);assert.equal(await val("#v-hz"),100);
  await page.focus("#v-hz");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("-1");await page.keyboard.press("Enter");
  assert.equal(await val("#v-hz"),100);assert.equal(await page.$eval("#v-hz",e=>e.getAttribute("aria-invalid")),"true");await page.keyboard.press("Escape");
  await page.focus("#f-note");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("A4");await page.keyboard.press("Enter");assert.equal(await val("#f-hz"),440);assert.equal(await val("#v-hz"),110);
  // Geometry is independent of digit count and link mode.
  await page.$eval("#v-rail",e=>e.scrollIntoView({block:"center"}));const a=await rect("#v-rail");await page.focus("#v-hz");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("999.12345");await page.keyboard.press("Enter");await page.$eval("#v-rail",e=>e.scrollIntoView({block:"center"}));const b=await rect("#v-rail");assert.equal(await page.$eval("#v-hz",e=>e.value),"999.12");assert.equal(await val("#v-hz"),999.12345);await page.focus("#v-hz");await page.keyboard.press("F2");assert.equal(await page.$eval("#v-hz",e=>e.value),"999.123");await page.keyboard.press("Enter");assert.equal(await val("#v-hz"),999.12345);assert.ok(a.every((v,i)=>Math.abs(v-b[i])<1),"rail layout shifted "+width);
  // Actual keyboard changes the direct mapping, no extra mode-switch step.
  await page.focus("#s-rail");await page.keyboard.press("ArrowRight");assert.equal(await page.$eval("#goal-link",e=>e.checked),true);
  await click("#undo");assert.equal(await page.$eval("#goal-link",e=>e.checked),true);
  await click("#reset");assert.equal(await val("#v-hz"),87.5);
  await page.focus("#v-note");await page.focus("#v-percent");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("50");await page.keyboard.press("Enter");assert.ok(Math.abs(await val("#v-hz")-200)<1e-9);
  await click("#undo");await page.focus("#v-hz");await page.focus("#v-percent");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("50");await page.keyboard.press("Enter");assert.ok(Math.abs(await val("#v-hz")-1010)<1e-9);
  await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");assert.ok(Math.abs(await val("#v-hz")-1010)<1e-9);assert.equal(await page.$eval("#v-percent",e=>e.dataset.activeUnit),"true");assert.equal(await page.$eval("#v-percent",e=>e.value),"50.0");
  console.log("V2_VIEWPORT",width,height,"PASS");
 }
 await page.click("#reset");
 await page.focus("#f-hz");await page.$eval("#handle-first",e=>e.focus());await page.keyboard.press("ArrowRight");assert.ok(Math.abs(await val("#f-hz")-350.01)<1e-9);await page.click("#undo");
 await page.focus("#v-hz");await page.$eval("#handle-first",e=>e.focus());await page.keyboard.press("ArrowUp");assert.ok(Math.abs(await val("#v-hz")-87.51)<1e-9);await page.click("#undo");
 const axes=()=>page.$eval("#grid",e=>[Array.from(e.querySelectorAll("line")).filter(x=>x.getAttribute("x1")===x.getAttribute("x2")).map(x=>x.outerHTML),Array.from(e.querySelectorAll("line")).filter(x=>x.getAttribute("y1")===x.getAttribute("y2")).map(x=>x.outerHTML)]);
 const axis0=await axes();await page.click("#zoom-in");const axis1=await axes();assert.notDeepEqual(axis1[0],axis0[0]);assert.deepEqual(axis1[1],axis0[1]);await page.click("#zoom-y-in");const axis2=await axes();assert.deepEqual(axis2[0],axis1[0]);assert.notDeepEqual(axis2[1],axis1[1]);await page.click("#reset");assert.deepEqual(await axes(),axis2);await page.click("#fit");
 const box=await page.$eval("#handle-first",e=>{const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}});
 const old=await val("#v-hz"),before=await grid();await page.mouse.move(box.x,box.y);await page.mouse.down();await page.mouse.move(box.x+12,box.y-14,{steps:15});await page.mouse.up();
 assert.notEqual(await val("#v-hz"),old);assert.equal(await grid(),before);await page.click("#undo");assert.equal(await val("#v-hz"),old);
 // Real rail gesture and long-hold fine step each occupy one Undo.
 await page.click("#reset");
 const center=async selector=>page.$eval(selector,e=>{e.scrollIntoView({block:"center"});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height};});
 await page.focus("#v-note");
 const plus=await center("#v-control .range-step[data-range-step=plus]");
 await page.mouse.move(plus.x,plus.y);await page.mouse.down();await new Promise(r=>setTimeout(r,650));await page.mouse.up();
 assert.ok(await val("#v-hz")>87.6,"hold must repeat");
 await page.click("#undo");assert.equal(await val("#v-hz"),87.5);
 const rail=await center("#v-rail");await page.mouse.move(rail.x,rail.y+rail.h*.2);await page.mouse.down();await page.mouse.move(rail.x,rail.y-rail.h*.25,{steps:25});await page.mouse.up();
 assert.notEqual(await val("#v-hz"),87.5);await page.click("#undo");assert.equal(await val("#v-hz"),87.5);
 // Existing wheel, cancellation restores all linked state, not just one value.
 await page.focus("#slope");await page.keyboard.down("Alt");await page.keyboard.press("ArrowDown");await page.keyboard.up("Alt");
 await page.waitForSelector("#vr-wheel-overlay:not([hidden])");
 await new Promise(r=>setTimeout(r,100));await page.focus('.vr-wheel-track[data-wheel-place="-2"]');await page.keyboard.press("ArrowDown");
 assert.equal(await page.$eval("#goal-link",e=>e.checked),true);
 await page.click("button[data-wheel-cancel]");assert.equal(await val("#slope"),1);assert.equal(await page.$eval("#goal-link",e=>e.checked),true);
 await page.focus("#v-percent");await page.keyboard.down("Alt");await page.keyboard.press("ArrowDown");await page.keyboard.up("Alt");
 await page.waitForSelector("#vr-wheel-overlay:not([hidden])");assert.ok(await page.$eval("#vr-wheel-value",e=>e.textContent.endsWith("%")));
 await page.focus('.vr-wheel-track[data-wheel-place="0"]');await page.keyboard.press("ArrowDown");
 assert.notEqual(await val("#v-hz"),87.5);await page.click("button[data-wheel-cancel]");assert.equal(await val("#v-hz"),87.5);
 await page.focus("#v-note");await page.keyboard.down("Alt");await page.keyboard.press("ArrowDown");await page.keyboard.up("Alt");
 await page.waitForSelector("#vr-wheel-overlay:not([hidden])");await page.click("button[data-wheel-done]");assert.equal(await val("#v-hz"),87.5);
 await page.focus("#v-note");await page.keyboard.down("Alt");await page.keyboard.press("ArrowDown");await page.keyboard.up("Alt");
 await page.waitForSelector("#vr-wheel-overlay:not([hidden])");await page.focus('.vr-wheel-track[data-wheel-place="note"]');await page.keyboard.press("ArrowDown");
 assert.notEqual(await val("#v-hz"),87.5);await page.click("button[data-wheel-cancel]");assert.equal(await val("#v-hz"),87.5);
 await page.focus("#v-hz");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("100");
 await page.focus("#v-note");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("A3");
 assert.equal(await page.$eval("#v-hz",e=>e.value),"100");assert.equal(await page.$eval("#v-note",e=>e.value),"A3");
 await page.keyboard.press("Enter");assert.equal(await val("#v-hz"),220);
 await page.focus("#f-hz");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("999");
 await page.click("#fold-mapping");assert.equal(await page.$eval("#f-hz",e=>e.value),"999");assert.equal(await page.$eval("#f-hz",e=>e.readOnly),false);
 await page.click("#fold-mapping");await page.focus("#f-hz");await page.keyboard.press("Escape");
 await page.focus("#move-note");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("A4");
 await page.click("#fold-mapping");assert.equal(await page.$eval("#move-note",e=>e.readOnly),true);await page.click("#fold-mapping");
 await page.focus("#v-hz");await page.keyboard.press("Enter");assert.equal(await val("#v-hz"),220);assert.equal(await page.$eval("#v-hz",e=>e.getAttribute("aria-invalid")),"true");await page.keyboard.press("Escape");await page.click("#reset");
 // Actual two-finger CDP transition: rollback first-point edit, zoom view only.
 await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
 await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
 await page.tap("#reset");const graphBefore=await grid(),v0=await val("#v-hz"),f0=await val("#f-hz");
 const h=await center("#handle-first"),g=await center("#graph"),cdp=await page.createCDPSession();
 const t1={x:h.x,y:h.y,id:1};
 const send=(type,points)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:points});
 await send("touchStart",[t1]);const a1={...t1,x:t1.x+10,y:t1.y-10};await send("touchMove",[a1]);
 assert.notEqual(await val("#v-hz"),v0,"first finger edit did not begin");
 const a2={x:Math.min(g.x+g.w*.24,a1.x+100),y:Math.max(g.y-g.h*.22,a1.y-65),id:2};
 await send("touchStart",[a1,a2]);
 assert.equal(await val("#f-hz"),f0);assert.equal(await val("#v-hz"),v0);
 await send("touchMove",[{...a1,x:a1.x-12,y:a1.y+8},{...a2,x:a2.x+20,y:a2.y-10}]);await new Promise(r=>setTimeout(r,100));
 await send("touchEnd",[]);assert.notEqual(await grid(),graphBefore);assert.equal(await val("#v-hz"),v0);assert.equal(await val("#f-hz"),f0);
 await cdp.detach();
 // Audit negatives: explicit off, spacing, meaningful table, stable error geometry and independent tabs.
 await page.setViewport({width:1365,height:900,isMobile:false,hasTouch:false});await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
 const type=async(id,v,p=page)=>{await p.focus(id);await p.keyboard.press("F2");await p.keyboard.press("Backspace");await p.keyboard.type(v);await p.keyboard.press("Enter")};
 await page.click("#reset");await page.click("#goal-link");await type("#f-hz","440");assert.equal(await page.$eval("#goal-link",e=>e.checked),false);assert.equal(await val("#slope"),1);assert.equal(await val("#move-hz"),0);
 await page.click("#goal-link");assert.equal(await val("#v-hz"),110);assert.equal(await val("#slope"),1);
 await page.click("#spacing-link");await type("#v-hz","100");assert.equal(await page.$eval("#spacing-link",e=>e.getAttribute("aria-pressed")),"false");assert.ok(Math.abs(await val("#slope")-400/440)<1e-12);
 await page.click("#spacing-link");assert.equal(await val("#v-hz"),110);assert.equal(await val("#slope"),1);
 await type("#slope","2");assert.equal(await page.$eval("#goal-link",e=>e.checked),true);assert.equal(await val("#v-hz"),110);assert.equal(await page.$eval("#spacing-link",e=>e.getAttribute("aria-pressed")),"true");assert.equal(await page.$eval("#goal-status",e=>e.textContent),"目標と不一致");await page.click("#goal-link");await page.click(".harmonics summary");await page.waitForFunction(()=>document.querySelector("#target-col").hidden&&document.querySelector("#rows tr")?.cells.length===4);assert.equal(await page.$eval("#rows tr",e=>e.cells.length),4);
 await page.click("#reset");await type("#f-hz","100");assert.ok(await page.$$eval("#points circle",e=>e.length)>6);await page.click("#reset");
 await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await waitBoot(page);const layoutRect=()=>page.$eval("#m-rail",e=>{const r=e.getBoundingClientRect(),bank=e.closest(".mixer-bank");return [r.x+scrollX+(bank?.scrollLeft??0),r.y+scrollY,r.width,r.height]});const beforeError=await layoutRect();await type("#v-hz","-1");const afterError=await layoutRect();assert.ok(beforeError.every((v,i)=>Math.abs(v-afterError[i])<1),"error shifted controls");await page.keyboard.press("Escape");
 // A background tab may not receive requestAnimationFrame callbacks.
 // Poll actual boot state independently of painting, without reloading
 // again or accepting a failed boot. Report the real failure if present.
 await page.setViewport({width:1365,height:900,isMobile:false,hasTouch:false});await waitBoot(page);await page.click("#reset");const tab=await browser.newPage();await tab.goto(url);await waitBoot(tab);await page.bringToFront();await type("#v-hz","100");await tab.bringToFront();await type("#f-hz","440",tab);await page.reload();await waitBoot(page);assert.equal(await val("#v-hz"),100);assert.equal(await val("#f-hz"),400);await tab.reload();await waitBoot(tab);assert.equal(await tab.$eval("#f-hz",e=>Number(e.dataset.canonicalValue)),440);await tab.close();await page.bringToFront();
 // Keep-spacing drag stays on its visible constraint, without silently changing mode.
 await page.click("#reset");const pt0=await center("#handle-first"),track=await page.$eval("#goal-track",e=>e.getAttribute("visibility"));assert.equal(track,"visible");
 const graphPoint=()=>page.$eval("#handle-first",e=>[Number(e.getAttribute("cx")),Number(e.getAttribute("cy"))]);
 const graphPt0=await graphPoint();
 await page.mouse.move(pt0.x,pt0.y);await page.mouse.down();await page.mouse.move(pt0.x+30,pt0.y,{steps:8});await page.mouse.up();
 assert.equal(await page.$eval("#spacing-link",e=>e.getAttribute("aria-pressed")),"true");assert.ok(Math.abs(await val("#v-hz")-await val("#f-hz")/4)<1e-10);assert.ok(Math.abs(await val("#slope")-1)<1e-12);
 const graphPt1=await graphPoint();assert.ok(graphPt1[0]>graphPt0[0]&&graphPt1[1]<graphPt0[1],JSON.stringify({graphPt0,graphPt1,f:await val("#f-hz")}));await page.click("#undo");assert.equal(await val("#f-hz"),350);
 // Virtual reference is not the physical input floor.
 await type("#f-hz","0.001");assert.equal(await val("#f-hz"),.001);assert.equal(await val("#v-hz"),.00025);assert.equal(await page.$eval("#f-hz",e=>e.getAttribute("aria-invalid")),null);
 await page.click("#reset");
 // Reproduce prior silent stale-session bug, using an established document anchor.
 await page.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(this===sessionStorage)throw Error("session unavailable");return original.call(this,k,v)}});
 await type("#v-hz","100");assert.equal(await val("#v-hz"),100);await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");assert.equal(await val("#v-hz"),100);
 await page.click("#reset");await type("#first","1");assert.ok(await page.$$eval(".mapped-number",e=>e.some(x=>x.textContent==="1")&&e.some(x=>x.textContent==="5")));assert.ok(await page.$$eval("#harmonic-lines .harmonic-number:not(.mapped-number)",e=>e.some(x=>x.textContent==="4")&&e.some(x=>x.textContent==="8")));await type("#move-note","−A4");assert.equal(await val("#move-hz"),-440);assert.equal(await page.$eval("#goal-link",e=>e.checked),true);await page.click("#reset");await type("#first","-2");assert.equal(await val("#move-hz"),-525);await type("#first","0");assert.equal(await val("#move-hz"),-350);await page.click("#reset");await page.click("[aria-label=表示設定]");await page.$eval("#tuning",e=>{e.value="432";e.dispatchEvent(new Event("change"))});await type("#f-note","A4");assert.equal(await val("#f-hz"),432);await page.$eval("#tuning",e=>{e.value="440";e.dispatchEvent(new Event("change"))});assert.equal(await val("#f-hz"),432);await page.click("[aria-label=表示設定]");await page.click("#reset");// A4 changes cannot silently reinterpret an unfinished note; Hz draft is independent.
 await page.focus("#v-hz");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("100");
 await page.$eval("#tuning",e=>{e.value="432";e.dispatchEvent(new Event("change"))});
 assert.equal(await page.$eval("#v-hz",e=>e.value),"100");await page.keyboard.press("Enter");assert.equal(await val("#v-hz"),100);await page.click("#undo");
 await page.focus("#v-note");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("A4");
 await page.$eval("#tuning",e=>{e.value="440";e.dispatchEvent(new Event("change"))});
 await page.keyboard.press("Enter");assert.equal(await val("#v-hz"),87.5);assert.equal(await page.$eval("#v-note",e=>e.getAttribute("aria-invalid")),"true");await page.keyboard.press("Escape");
 await page.focus("#v-hz");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("100");
 await type("#f-hz","440");await page.focus("#v-hz");await page.keyboard.press("Enter");assert.equal(await val("#v-hz"),110);assert.equal(await page.$eval("#v-hz",e=>e.getAttribute("aria-invalid")),"true");await page.keyboard.press("Escape");await page.click("#reset");
 // Recover old snapshots with missing view fields, without retaining the current settings.
 await page.$eval("#tuning",e=>{e.value="432";e.dispatchEvent(new Event("change"))});
 await page.focus("#v-percent");
 await page.evaluate(()=>{const prefix="fw-v2-workspace:2:";const rec={id:"legacy-settings-test",rev:1,time:Date.now()+100000,data:{state:{f:350,m:4,n:4,virtual:null,manual:null,follow:true}}};localStorage.setItem(prefix+rec.id,JSON.stringify(rec));});
 await page.click("[aria-label=表示設定]");await page.click("#recoveries summary");await page.waitForSelector("#recovery-list button:first-child",{visible:true});await page.click("#recovery-list button:first-child");
 assert.equal(await page.$eval("#tuning",e=>e.value),"440");assert.equal(await page.$eval("#v-note",e=>e.dataset.activeUnit),"true");assert.equal(await val("#v-hz"),87.5);
 assert.equal(await page.$eval("#status",e=>e.textContent),"設定を復元 · 音源を選択");
 const recoveredGrid=await grid(),curve0=await page.$eval("#curve",e=>e.getAttribute("d")),undoBeforeDetails=await page.$eval("#undo",e=>e.disabled);assert.equal(await page.$eval("[aria-label=表示設定]",e=>e.closest("details").open),false);await page.click("#general-toggle");assert.equal(await page.$eval("#general-fields",e=>e.hidden),false);assert.equal(await grid(),recoveredGrid);assert.equal(await page.$eval("#curve",e=>e.getAttribute("d")),curve0);assert.equal(await page.$eval("#undo",e=>e.disabled),undoBeforeDetails);
 // An independent FX edit must not regenerate a geometrically identical scene.
 await page.evaluate(()=>{window.__guideBefore=document.querySelector("#guides").firstChild;window.__stripBefore=document.querySelector("#harmonic-lines").firstChild;});
 await page.click("#ring-enabled");assert.ok(await page.evaluate(()=>window.__guideBefore===document.querySelector("#guides").firstChild&&window.__stripBefore===document.querySelector("#harmonic-lines").firstChild));await page.click("#undo");
 await type("#high-hz","100000");assert.equal(await val("#high-hz"),24000);
 assert.ok(await page.$eval("#high-rail",e=>Number(e.value)===1&&e.dataset.outside==="false"));
 await type("#anchor-hz","200000");assert.equal(await val("#anchor-hz"),200000);
 await type("#low-hz","150000");assert.ok(await val("#high-hz")>await val("#low-hz"));
 await type("#high-hz","100");assert.ok(await val("#low-hz")<await val("#high-hz"));
 assert.equal(await page.$eval("#goal-link",e=>e.checked),true);
 await type("#low-hz","100");await type("#high-hz","2000");await type("#anchor-hz","512");await type("#move-hz","0");await type("#a-percent","100");
 assert.equal(await val("#a-percent"),1);
 // The restored view is the default linear viewport. Full p=1
 // inversion is exactly 2100-f, not an arbitrary minimum line count.
 const checkInversionCurve=async amount=>{
  const evidence=await page.evaluate(amount=>{
   const graph=document.querySelector("#graph"),d=document.querySelector("#curve").getAttribute("d"),H=graph.viewBox.baseVal.height-49,scale=Math.abs(graph.getScreenCTM().a);
   const segments=[...d.matchAll(/M([^ML]+)L([^ML]+)/g)].map(m=>[m[1],m[2]].map(v=>v.trim().split(/\s+/).map(Number)));
   const hz=x=>(x-57)*2400/291,py=f=>10+H*(2400-f)/3000;
   const expected=f=>amount===1?2100-f:Math.sqrt(f*(2100-f));
   let error=0;
   for(const [a,b] of segments)for(let i=0;i<=16;i++){
    const t=i/16,x=a[0]+(b[0]-a[0])*t,y=a[1]+(b[1]-a[1])*t;
    error=Math.max(error,Math.abs(y-py(expected(hz(x))))*scale);
   }
   return {n:segments.length,error,first:segments.length?hz(segments[0][0][0]):null,last:segments.length?hz(segments.at(-1)[1][0]):null,incomplete:graph.dataset.curveIncomplete};
  },amount);
  assert.ok(evidence.n>0&&evidence.incomplete==="false"&&Math.abs(evidence.first-100)<1e-6&&Math.abs(evidence.last-2000)<1e-6&&evidence.error<=.51,JSON.stringify(evidence));
 };
 await checkInversionCurve(1);
 await type("#a-percent","50");await checkInversionCurve(.5);
 await type("#a-percent","100");
 const curveBeforeFold=await page.$eval("#curve",e=>e.getAttribute("d"));assert.equal(await page.$eval("#general-toggle",e=>e.textContent),"一般");await page.click("#general-toggle");assert.equal(await page.$eval("#general-toggle",e=>e.textContent),"詳細");assert.equal(await page.$eval("#general-fields",e=>e.hidden),true);assert.equal(await val("#a-percent"),1);assert.equal(await page.$eval("#curve",e=>e.getAttribute("d")),curveBeforeFold);await page.click("#general-toggle");
 await page.click("#fit");
 const svgPoint=id=>page.$eval("#"+id,e=>({x:Number(e.getAttribute("cx")),y:Number(e.getAttribute("cy")),scale:e.getScreenCTM().a}));
 const g0=await center("#handle-move"),movePoint0=await svgPoint("handle-move"),u0=await val("#move-hz");
 await page.mouse.move(g0.x,g0.y);await page.mouse.down();await page.mouse.move(g0.x,g0.y-18,{steps:6});await page.mouse.up();
 const movePoint1=await svgPoint("handle-move");assert.ok(Math.abs(movePoint1.x-movePoint0.x)<1&&Math.abs((movePoint1.y-movePoint0.y)*movePoint0.scale+18)<2,"anchor inverse drag");
 assert.notEqual(await val("#move-hz"),u0);await page.click("#undo");assert.equal(await val("#move-hz"),u0);
 // Full reciprocal p=1 maps 100→2000, 2000→100. With A=512,
 // the farthest inversion value from J=1588 is B=2000.
 await page.click("#goal-link");
 const b0=await center("#handle-second"),slopePoint0=await svgPoint("handle-second"),s0=await val("#slope"),move0=await val("#move-hz");
 const bx=await page.$eval("#handle-second",e=>Number(e.getAttribute("cx")));
 const fittedView=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("fw-v2-workspace:2:tab")).data.view);
 assert.ok(Math.abs(bx-(57+291*2000/fittedView.x))<1e-8);
 await page.mouse.move(b0.x,b0.y);await page.mouse.down();await page.mouse.move(b0.x,b0.y-12,{steps:5});await page.mouse.up();
 const slopePoint1=await svgPoint("handle-second");
 assert.ok(Math.abs(slopePoint1.x-slopePoint0.x)<1&&Math.abs((slopePoint1.y-slopePoint0.y)*slopePoint0.scale+12)<2,"nonlinear slope inverse drag");
 assert.ok(await val("#slope")<s0);assert.equal(await val("#move-hz"),move0);
 await page.click("#undo");assert.equal(await val("#slope"),s0);
 await page.click("#undo");assert.equal(await page.$eval("#goal-link",e=>e.checked),true);
 for(const [width,height] of [[320,568],[390,844],[844,390],[768,1024],[1365,900]]){
  await page.setViewport({width,height});const overflow=await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1?[]:[...document.querySelectorAll("body *")].filter(e=>{const b=e.getBoundingClientRect();return b.width&&b.right>innerWidth+1}).slice(0,12).map(e=>[e.id||e.className?.baseVal||e.className,e.getBoundingClientRect().right]));assert.deepEqual(overflow,[],"general horizontal overflow "+width);
  for(const key of ["a","low","high","anchor","p","q","reflection","decay"]){
   const id="#"+key+"-rail";
   await page.$eval(id,e=>e.scrollIntoView({block:"center",behavior:"instant"}));
   // Scroll and ResizeObserver settle on a later frame; verify the real
   // hit target, not simply whether the native range has a client rect.
   const measure=e=>{const b=e.getBoundingClientRect(),hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return {width:b.width,height:b.height,hit:hit===e,obstruction:hit?.id||hit?.className?.baseVal||hit?.className,top:b.top,tab:e.tabIndex};};
   await page.waitForFunction(id=>{const e=document.querySelector(id),b=e.getBoundingClientRect();return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===e},{polling:100,timeout:3000},id).catch(()=>{});
   const r=await page.$eval(id,measure);assert.ok(r.width>=40&&r.height>=70&&r.hit&&r.tab>=0,"general rail "+key+" inaccessible "+width+" "+JSON.stringify(r));
  }
  console.log("V2_GENERAL_VIEWPORT",width,height,"PASS");
 }
 assert.equal(await page.evaluate(()=>{const ids=[...document.querySelectorAll("[id]")].map(e=>e.id);return new Set(ids).size===ids.length}),true);
 await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
 assert.equal(await val("#a-percent"),1);assert.equal(await page.$eval("#general-fields",e=>e.hidden),false);
 await page.click("#goal-link");assert.equal(await page.$eval("#general-fields",e=>e.hidden),false);assert.equal(await page.$eval("#goal-link",e=>e.checked),false);await page.click("#undo");assert.equal(await val("#a-percent"),1);
 await page.click("#reset");
 const linearGrid=await grid(),axisPoint=()=>page.$eval("#handle-first",e=>[e.getAttribute("cx"),e.getAttribute("cy")]);
 const axisScale=async(id,value)=>page.$eval(id,(e,v)=>{e.value=String(v);e.dispatchEvent(new Event("input",{bubbles:true}))},value);
 const [linearX,linearY]=await axisPoint();await page.focus("#graph-log");await page.keyboard.press("End");assert.equal(await page.$eval("#graph-log",e=>e.value),"100");assert.equal(await page.$eval("#graph-log-y",e=>e.value),"0");
 assert.notEqual(await grid(),linearGrid);const [pitchX,unchangedY]=await axisPoint();assert.notEqual(pitchX,linearX);assert.equal(unchangedY,linearY);
 const guideEvidence=await page.evaluate(async()=>{
  const graph=document.querySelector("#graph"),m=graph.getScreenCTM(),H=graph.viewBox.baseVal.height-49;
  const v=JSON.parse(sessionStorage.getItem("fw-v2-workspace:2:tab")).data.view;
  const url=performance.getEntriesByType("resource").map(r=>r.name).find(url=>url.endsWith("/graph.mjs"));
  const {graphPitchAxisCoordinate:coordinate,graphPitchAxisInverse:inverse}=await import(url);
  const x0=coordinate(v.xlo,1),x1=coordinate(v.x,1),expected=x=>10+H*(v.hi-inverse(x0+(x-57)*(x1-x0)/291,1))/(v.hi-v.lo);
  const d=document.querySelector("#identity").getAttribute("d");
  const segments=[...d.matchAll(/M([^ML]+)L([^ML]+)/g)].map(m=>[m[1],m[2]].map(p=>p.trim().split(/\s+/).map(Number)));
  let error=0;
  for(const [a,b] of segments)for(let j=0;j<=16;j++){const t=j/16,x=a[0]+(b[0]-a[0])*t,y=a[1]+(b[1]-a[1])*t;error=Math.max(error,Math.abs(y-expected(x))*Math.abs(m.a));}
  return {count:segments.length,error,first:segments[0]?.[0][0],last:segments.at(-1)?.[1][0],incomplete:graph.dataset.guideIncomplete};
 });
 assert.ok(guideEvidence.count>1&&guideEvidence.count<95&&guideEvidence.incomplete==="false"&&Math.abs(guideEvidence.first-57)<1e-8&&Math.abs(guideEvidence.last-348)<1e-8&&guideEvidence.error<=.55,JSON.stringify(guideEvidence));
 await page.focus("#graph-log-y");await page.keyboard.press("End");assert.equal(await page.$eval("#graph-log-y",e=>e.value),"100");const [unchangedX,pitchY]=await axisPoint();assert.equal(unchangedX,pitchX);assert.notEqual(pitchY,linearY);
 assert.equal(await val("#slope"),1);assert.equal(await val("#move-hz"),0);
 assert.equal(await page.$eval("#identity",e=>(e.getAttribute("d").match(/L/g)||[]).length),1,"equal projections require only two identity endpoints");
 await axisScale("#graph-log-y",35);
 await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");assert.equal(await page.$eval("#graph-log",e=>e.value),"100");assert.equal(await page.$eval("#graph-log-y",e=>e.value),"35");
 await axisScale("#graph-log",0);await axisScale("#graph-log-y",0);
 await page.click("#reset");
 const curveSegments=()=>page.$eval("#curve",e=>(e.getAttribute("d").match(/L/g)||[]).length);
 assert.equal(await curveSegments(),1,"neutral linear graph must not generate redundant subdivisions");
 await type("#move-hz","100");assert.equal(await curveSegments(),1,"positive affine mapping is determined by endpoints");
 await axisScale("#graph-log",100);assert.ok(await curveSegments()>1,"unequal projection still needs subdivisions");
 assert.equal(await page.$eval("#graph",e=>e.dataset.curveIncomplete),"false");
 await axisScale("#graph-log",0);await page.click("#reset");
 await type("#a-percent","50");
 const curveEvidence=await page.$eval("#graph",e=>({n:Number(e.dataset.curveEvaluations),incomplete:e.dataset.curveIncomplete,segments:(e.querySelector("#curve").getAttribute("d").match(/L/g)||[]).length}));
 assert.equal(curveEvidence.incomplete,"false");assert.ok(curveEvidence.segments>1);assert.ok(curveEvidence.n>5);
 await axisScale("#graph-log",0);await page.click("#reset");
 await type("#move-hz","-440");assert.ok(await page.evaluate(()=>document.querySelectorAll("#reflection-curve path").length)>0);assert.ok(await page.$eval("#signed-curve",e=>e.getAttribute("d").length)>0);
 const dcBoundary=await page.evaluate(()=>{
  const d=document.querySelector("#curve").getAttribute("d"),s=document.querySelector("#signed-curve").getAttribute("d");
  const first=Number(d.match(/M([^ ]+)/)?.[1]),end=Number(s.match(/L([^ ]+)[^ML]*$/)?.[1]);
  const graph=document.querySelector("#graph"),v=JSON.parse(sessionStorage.getItem("fw-v2-workspace:2:tab")).data.view,x=57+291*(440-v.xlo)/(v.x-v.xlo);
  return {first,end,x,complete:graph.dataset.curveIncomplete};
 });
 assert.ok(dcBoundary.complete==="false"&&Math.abs(dcBoundary.first-dcBoundary.x)<1e-8&&Math.abs(dcBoundary.end-dcBoundary.x)<1e-8,JSON.stringify(dcBoundary));
 await page.click("#reset");
 // Independent strip and disclosures: no graph or sound parameter change.
 const stripHTML=()=>page.$eval("#harmonic-lines",e=>e.innerHTML);
 const strip0=await stripHTML();await page.click("#zoom-out");assert.equal(await stripHTML(),strip0);
 const grid0=await grid(),stripBox=await center("#harmonic-plot");
 await page.mouse.move(stripBox.x,stripBox.y);await page.mouse.down();await page.mouse.move(stripBox.x-stripBox.w*.4,stripBox.y,{steps:12});await page.mouse.up();
 assert.notEqual(await stripHTML(),strip0);assert.equal(await grid(),grid0);
 assert.ok(Number(await page.$eval("#harmonic-plot",e=>e.dataset.first))>1);
 await page.click("#fold-goal");assert.equal(await page.$eval("#goal-content",e=>e.hidden),true);await page.click("#fold-goal");assert.equal(await page.$eval("#goal-content",e=>e.hidden),false);
 await page.click("#fold-mapping");assert.equal(await page.$eval("#mapping-content",e=>e.hidden),true);await page.click("#fold-mapping");
 if(await page.$eval("#general-fields",e=>e.hidden))await page.click("#general-toggle");await type("#anchor-hz","40000");assert.equal(await val("#anchor-hz"),40000);
 await type("#high-hz","18000");await type("#low-hz","20000");assert.equal(await val("#low-hz"),20000);assert.ok(await val("#high-hz")>20000);assert.equal(await val("#anchor-hz"),40000);
 await type("#high-hz","50");assert.equal(await val("#high-hz"),50);assert.ok(await val("#low-hz")<50);assert.equal(await val("#anchor-hz"),40000);
 await page.click("#reset");
 assert.equal(await page.$$("#b-control,#Q-control,#u-control,#harmonic-range,#offscreen").then(x=>x.length),0);
 // A and L have the same input frequency, but independent hit targets.
 await type("#low-hz","100");await type("#high-hz","1000");await type("#anchor-hz","100");
 const axisView=await grid(),beforeA=await val("#anchor-hz");
 for(const key of ["low","high","anchor"]){
  const handle=await center("#handle-"+key+" rect");
  assert.ok(await page.evaluate(({x,y,key})=>document.elementFromPoint(x,y)?.closest("[data-axis-key]")?.dataset.axisKey===key,{...handle,key}),"independent horizontal handle "+key);
 }
 const la=await center("#handle-low rect");
 await page.mouse.move(la.x,la.y);await page.mouse.down();await page.mouse.move(la.x+12,la.y+8,{steps:5});await page.mouse.up();
 assert.ok(await val("#low-hz")>100);assert.equal(await val("#anchor-hz"),beforeA);assert.equal(await val("#high-hz"),1000);assert.equal(await grid(),axisView);
 await page.click("#undo");assert.equal(await val("#low-hz"),100);
 const aa=await center("#handle-anchor rect");
 await page.mouse.move(aa.x,aa.y);await page.mouse.down();await page.mouse.move(aa.x,aa.y+12,{steps:4});await page.mouse.up();
 assert.equal(await val("#anchor-hz"),beforeA);
 await page.$eval("#handle-anchor",e=>e.focus());await page.keyboard.press("ArrowRight");
 assert.ok(await val("#anchor-hz")>beforeA);assert.equal(await val("#low-hz"),100);
 await page.click("#undo");assert.equal(await val("#anchor-hz"),beforeA);
 await page.$eval("#handle-high",e=>e.focus());await page.keyboard.press("ArrowRight");assert.ok(await val("#high-hz")>1000);
 await page.click("#undo");assert.equal(await val("#high-hz"),1000);
 await page.click("#reset");
 const move=await page.$("#move-hz");
 await type("#slope","2");await type("#q-percent","0");await type("#move-hz","-700");
 assert.ok(await page.$eval("#move-control",e=>e.dataset.limited==="true"&&e.querySelector(".param-label").title.includes("実値")));
 // Many valid coordinates share the rounded -350 Hz displacement.
 // Verify the actual saved coordinate and the far end of the native map.
 const plateau=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("fw-v2-workspace:2:tab")).data.state);
 assert.ok(plateau.geometry.u<=-700&&Number.isFinite(plateau.geometry.u),JSON.stringify(plateau));
 assert.ok(await val("#move-hz")>=-350);assert.equal(await page.$eval("#move-hz",e=>e.getAttribute("aria-invalid")),null);
 await page.click("#undo");assert.equal(await page.$eval("#move-control",e=>e.dataset.limited),"false");
 await type("#slope","1");
 await type("#q-percent","50");await type("#move-hz","-700");assert.ok(Math.abs(await val("#move-hz")+700)<1e-7);
 assert.ok(await page.evaluate(el=>el===document.querySelector("#move-hz"),move));
 await type("#q-percent","1");assert.ok(Math.abs(await val("#move-hz")+700)<1e-6);await type("#move-hz","-700");assert.ok(Math.abs(await val("#move-hz")+700)<1e-6);
 await page.click("#reset");
 // A slope-only change from the origin keeps a zero intercept. The
 // reference displacement changes to represent the same pure ratio.
 await page.click("#reset");await type("#slope","1.5");
 assert.ok(Math.abs(await val("#move-hz")-175)<1e-8);
 await type("#slope","0.75");
 assert.ok(Math.abs(await val("#move-hz")+87.5)<1e-8);
 await page.click("#reset");
 // Each restored rail must actually edit its value through the shared
 // control owner, keep one undo, and not just exist in the DOM.
 if(await page.$eval("#general-fields",e=>e.hidden))await page.click("#general-toggle");
 for(const [key,id,direction] of [["anchor","#anchor-hz","ArrowRight"],["p","#p-percent","ArrowLeft"],["q","#q-percent","ArrowLeft"],["decay","#decay-percent","ArrowRight"],["m","#interval","ArrowRight"],["n","#first","ArrowRight"]]){
  const before=await val(id);
  await page.$eval("#"+key+"-rail",e=>e.scrollIntoView({block:"center"}));
  await page.focus("#"+key+"-rail");await page.keyboard.press(direction);
  assert.notEqual(await val(id),before,"restored rail "+key+" did not edit");
  await page.$eval("#undo",e=>e.click());assert.equal(await val(id),before,"restored rail "+key+" undo");
 }
 await page.click("#reset");
 await page.click("[aria-label=表示設定]");
 const selectSetting=async(id,value)=>page.$eval(id,(e,value)=>{e.value=value;e.dispatchEvent(new Event("change",{bubbles:true}))},String(value));
 await selectSetting("#processing-engine","auto");assert.match(await page.$eval("#engine-auto-result",e=>e.textContent),/B ·/);
 await selectSetting("#harmonic-count",24);await selectSetting("#decimal-digits",3);
 await page.click("[aria-label=表示設定]");
 await type("#f-hz","400.12345");assert.equal(await val("#f-hz"),400.12345);assert.equal(await page.$eval("#f-hz",e=>e.value),"400.123");
 if(!await page.$eval(".harmonics",e=>e.open))await page.click(".harmonics summary");
 // Native details toggle events are dispatched asynchronously. Wait for
 // the actual table content, not merely the reflected open attribute.
 await page.waitForFunction(()=>document.querySelector(".harmonics").open&&document.querySelectorAll("#rows tr").length===24,{polling:100,timeout:5000});
 await type("#a-percent","100");assert.match(await page.$eval("#engine-auto-result",e=>e.textContent),/A ·/);
 await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready",{polling:100});
 assert.equal(await page.$eval("#processing-engine",e=>e.value),"auto");assert.equal(await page.$eval("#harmonic-count",e=>e.value),"24");assert.equal(await page.$eval("#decimal-digits",e=>e.value),"3");assert.equal(await val("#f-hz"),400.12345);
 // Fit the exact off-grid extremum, not a fixed 129-point estimate.
 await page.evaluate(()=>{
  localStorage.clear();sessionStorage.clear();
  localStorage.setItem("frequency-warp-v2-workbench:1",JSON.stringify({geometryDetails:true,state:{f:350,m:4,n:4,virtual:null,follow:false,s:-10,geometry:{low:100,high:2000,anchor:100,p:1,a:.4,mode:3,q:1,u:0,reflection:1,decay:0,outside:1}}}));
 });
 await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
 await page.click("#fit");
 const fitted=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("fw-v2-workspace:2:tab")).data.view);
 const j=100**.6*2000**.4,c=1260,peak=c**.6*(2100-c)**.4,min=j-10*(peak-j),max=2800,pad=(max-min)*.05;
 assert.equal(fitted.x,2800);assert.equal(fitted.xlo,0);
 assert.ok(Math.abs(fitted.lo-(min-pad))<1e-8&&Math.abs(fitted.hi-(max+pad))<1e-8,JSON.stringify(fitted));
 // Restore a large ordinal window through the real saved-work entry.
 await page.evaluate(()=>{
  const m=4294967295;localStorage.clear();sessionStorage.clear();
  localStorage.setItem("frequency-warp-v2-workbench:1",JSON.stringify({harmonicFirst:9007199,state:{processingBounds:{low:.001,high:1e11},f:350,m,n:1,virtual:null,follow:true,s:1,geometry:{low:.001,high:1e11,anchor:350,p:1,a:0,mode:3,q:1,u:(350/m-350)/350,reflection:1,decay:0,outside:1}}}));
 });
 await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
 assert.equal(await val("#interval"),4294967295);
 if(!await page.$eval(".harmonics",e=>e.open))await page.click(".harmonics summary");
 await page.waitForFunction(()=>document.querySelector("#rows tr")?.cells[2]?.title);
 const expected=String(harmonicTargetIndex({m:4294967295,n:1},9007199));
 const target=await page.$eval("#rows tr td:nth-child(3)",e=>({short:e.textContent,exact:e.title}));
 assert.equal(target.exact,expected);assert.match(target.short,/^≈/);assert.ok(target.short.length<expected.length);
 const strip=await page.evaluate(()=>({first:document.querySelector("#harmonic-plot").dataset.first,goal:document.querySelector("#goal-status").textContent,unit:document.querySelector("#harmonic-plot").dataset.outputUnit,table:document.querySelector("#rows tr").textContent,labels:Array.from(document.querySelectorAll("#harmonic-lines .mapped-number"),e=>({short:e.textContent,exact:e.getAttribute("aria-label")})),html:document.querySelector("#harmonic-lines").innerHTML}));
 assert.ok(strip.labels.some(e=>e.exact===expected&&e.short===target.short),"same unreduced target ordinal in strip and table: "+JSON.stringify(strip));
 assert.ok(await page.evaluate(exact=>Array.from(document.querySelectorAll("#harmonic-lines .harmonic-target-mark title")).some(n=>n.textContent.includes(exact)),expected),"marker retains exact number even if its text is omitted");
 // Collapse the mapped frequencies to one location. The markers must
 // remain present; only overlapping labels may be omitted.
 await page.click("#goal-link");await type("#slope","0");
 assert.equal(await val("#slope"),0);
 for(const [width,height] of [[320,568],[1365,900]]){
  await page.setViewport({width,height});
  const density=await page.evaluate(()=>{
   const all=[...document.querySelectorAll("#harmonic-lines .mapped-number")];
   const visible=all.filter(n=>n.getAttribute("visibility")!=="hidden").map(n=>n.getBBox()).sort((a,b)=>a.x-b.x);
   const nonoverlap=visible.every((r,i)=>!i||r.x>=visible[i-1].x+visible[i-1].width+2-1e-6);
   return {total:all.length,shown:visible.length,marks:document.querySelectorAll("#harmonic-lines .harmonic-target-mark title").length,nonoverlap};
  });
  assert.ok(density.total>1&&density.shown===1&&density.marks===density.total&&density.nonoverlap,JSON.stringify(density));
 }
 // Restore the default processing interval after the wide-interval fixture.
 if(!await page.$eval("[aria-label=表示設定]",e=>e.closest("details").open))await page.click("[aria-label=表示設定]");
 if(!await page.$eval("#processing-full",e=>e.checked))await page.click("#processing-full");
 await page.click("#processing-bounds button[type=submit]");
 await page.click("[aria-label=表示設定]");
 if(await page.$eval("#general-fields",e=>e.hidden))await page.click("#general-toggle");
 // Default processing ceiling and full-span rails, regardless of saved display spans.
 assert.equal(await page.$eval("#processing-high",e=>e.value),"24000");
 await page.focus("#high-rail");await page.keyboard.press("End");
 assert.equal(await val("#high-hz"),24000);
 await page.focus("#low-rail");await page.keyboard.press("Home");
 assert.equal(await val("#low-hz"),0.001);
 // Processing settings constrain both numeric input and the actual rails.
 if(!await page.$eval("[aria-label=表示設定]",e=>e.closest("details").open))await page.click("[aria-label=表示設定]");
 await page.click("#processing-full");
 await page.$eval("#processing-low",e=>{e.value="100"});await page.$eval("#processing-high",e=>{e.value="1000"});
 await page.click("#processing-bounds button[type=submit]");
 assert.equal(await page.$eval("#processing-bound-status",e=>e.textContent),"適用済み");
 await page.click("[aria-label=表示設定]");
 if(await page.$eval("#general-fields",e=>e.hidden))await page.click("#general-toggle");
 await type("#low-hz","1");assert.ok(await val("#low-hz")>=100);
 await type("#high-hz","5000");assert.ok(await val("#high-hz")<=1000);
 // The displayed interval and the rail's coordinate adapter must agree.
 await page.$eval("#low-rail",e=>e.scrollIntoView({block:"center",inline:"center"}));
 const railBox=await (await page.$("#low-rail")).boundingBox();assert.ok(railBox);
 await page.mouse.click(railBox.x+railBox.width/2,railBox.y+railBox.height/2);
 assert.ok(await val("#low-hz")>500&&await val("#low-hz")<600);
 // Sweep both rails through the whole configured span in both directions.
 // Crossing the peer may adjust it, but must never stop the pointer.
 for(const key of ["low","high"]){
  const selector="#"+key+"-rail";
  assert.equal(await page.$eval(selector,e=>e.step),"any");
  await page.$eval(selector,e=>e.scrollIntoView({block:"center",inline:"center"}));
  const box=await (await page.$(selector)).boundingBox(),x=box.x+box.width/2;
  const y=p=>box.y+box.height-7-p*(box.height-14);
  await page.mouse.move(x,y(0));await page.mouse.down();
  const values=[];
  for(const p of [.2,.4,.6,.8,1,.8,.6,.4,.2,0]){
   await page.mouse.move(x,y(p));values.push(await val("#"+key+"-hz"));
  }
  await page.mouse.up();
  assert.ok(values[3]>values[1]&&values[4]>990,key+" must reach the top: "+values);
  assert.ok(values[8]<values[6]&&values[9]<110,key+" must return to the bottom: "+values);
 }
 await page.focus("#low-rail");await page.keyboard.press("End");
 assert.ok(await val("#low-hz")>=100&&await val("#low-hz")<await val("#high-hz"));
 await page.focus("#high-rail");await page.keyboard.press("Home");
 assert.ok(await val("#low-hz")>=100&&await val("#low-hz")<await val("#high-hz"));
 await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
 await page.click("[aria-label=表示設定]");
 assert.equal(await page.$eval("#processing-full",e=>e.checked),false);
 assert.equal(await page.$eval("#processing-low",e=>e.value),"100");
 assert.equal(await page.$eval("#processing-high",e=>e.value),"1000");
 await page.click("#processing-full");await page.click("#processing-bounds button[type=submit]");
 assert.equal(await page.$eval("#processing-full",e=>e.checked),true);
 await page.click("[aria-label=表示設定]");
 // A options and independent transport speed persist through reload.
 if(!await page.$eval("[aria-label=表示設定]",e=>e.closest("details").open))await page.click("[aria-label=表示設定]");
 await page.$eval("#processing-engine",e=>{e.value="0";e.dispatchEvent(new Event("change",{bubbles:true}))});
 assert.equal(await page.$eval("#a-options",e=>e.hidden),false);
 for(const [id,value] of [["a-band","4"],["a-quality","65"],["a-reverb","25"]])
  await page.$eval("#"+id,(e,value)=>{e.value=value;e.dispatchEvent(new Event("input",{bubbles:true}))},value);
 await page.click("[aria-label=表示設定]");
 if(await page.$eval("#play-speed-value",e=>!e.disabled)){
  await page.$eval("#play-speed-value",e=>{e.value="0.75";e.dispatchEvent(new Event("change",{bubbles:true}))});
  assert.equal(await page.$eval("#play-speed-value",e=>e.value),"0.75");
 }
 await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
 await page.click("[aria-label=表示設定]");
 assert.equal(await page.$eval("#a-band",e=>e.value),"4");
 assert.equal(await page.$eval("#a-quality",e=>e.value),"65");
 assert.equal(await page.$eval("#a-reverb",e=>e.value),"25");
 // Exercise the actual shared adapter with an instrumented transaction
 // owner. A rejected keyboard/assistive click must never reach propose.
 const stepCalls=await page.evaluate(async()=>{
  const url=performance.getEntriesByType("resource").map(x=>x.name).find(x=>x.endsWith("/parameter-control.mjs"));
  if(!url)throw Error("shared control module not loaded");
  const {mountParameterControl}=await import(url);
  const {createParameterBinding,defineParameter}=await import(new URL("parameter-binding.mjs",url).href);
  const root=document.createElement("div");root.style.cssText="position:fixed;top:0;left:0;width:200px;z-index:1000";document.body.append(root);
  const span=[1,1000],rail={toPosition:x=>(x-1)/999,fromPosition:x=>1+x*999};
  const binding=createParameterBinding(defineParameter({id:"fundamental",min:1,max:1000,defaultValue:350,units:["hz"],rail}));
  let allowed=false,active=false;const calls=[];
  const control=mountParameterControl({root,key:"txn-test",label:"test",binding,views:["hz"],spanLabel:()=>"",getSpan:()=>span,setSpan:()=>{},getSnap:()=>false,setSnap:()=>{},begin:()=>{calls.push("begin");if(!allowed||active)return false;active=true;return true;},end:()=>{calls.push("end");active=false},cancel:()=>{calls.push("cancel");active=false},propose:(key,value)=>{calls.push(active?"propose":"unowned");binding.setCanonical(value);return true},reset:()=>{},openWheel:()=>{},onViewChange:()=>{}});
  const plus=root.querySelector(".range-step[data-range-step=plus]");
  plus.click();allowed=true;plus.click();root.remove();return {calls,value:binding.value,active};
 });
 assert.deepEqual(stepCalls.calls,["begin","begin","propose","end"]);assert.equal(stepCalls.active,false);assert.ok(stepCalls.value>350);
 assert.deepEqual(errors,[]);
 }finally{await browser?.close();server?.kill()}
});
