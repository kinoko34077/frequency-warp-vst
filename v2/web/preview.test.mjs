import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
const live=process.env.WARP_ENTRY_URL?.trim();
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
 const val=id=>page.$eval(id,el=>Number(el.dataset.canonicalValue));
 const rect=id=>page.$eval(id,el=>{const r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height]});
 const grid=()=>page.$eval("#grid",e=>e.innerHTML);
 for(const [width,height,touch] of [[320,568,true],[390,844,true],[393,853,true],[844,390,true],[768,1024,true],[1024,768,true],[1365,900,false]]){
  await page.setViewport({width,height,isMobile:touch,hasTouch:touch});
  await page.evaluate(()=>localStorage.removeItem("frequency-warp-v2-workbench:1"));await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");
  const click=async id=>{await page.$eval(id,el=>el.scrollIntoView({block:"center"}));if(touch)await page.tap(id);else await page.click(id);};
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"horizontal overflow "+width);
  assert.equal(await page.$$eval("input[type=range]",e=>e.length),6);
  assert.equal(await val("#v-hz"),87.5);
  const before=await grid();
  await click("#v-control .range-step[data-range-step=plus]");assert.ok(await val("#v-hz")>87.5);assert.equal(await grid(),before);
  await click("#undo");assert.equal(await val("#v-hz"),87.5);
  // Real completed taps: first tap never makes the input writable.
  await click("#v-hz");assert.ok(await page.$eval("#v-hz",e=>e.readOnly));
  if(touch)await page.tap("#v-hz");else await page.click("#v-hz");
  assert.ok(await page.$eval("#v-hz",e=>!e.readOnly&&document.activeElement===e),"double activation "+width);
  await page.keyboard.press("Backspace");await page.keyboard.type("100");
  assert.equal(await val("#v-hz"),87.5);
  await page.keyboard.press("Tab");assert.ok(await page.$eval("#v-hz",e=>!e.readOnly&&e.value==="100"));
  await page.focus("#v-hz");await page.keyboard.press("Enter");
  assert.equal(await val("#v-hz"),100);assert.equal(await val("#offset"),-300);assert.equal(await grid(),before);
  await click("#undo");assert.equal(await val("#v-hz"),87.5);
  await click("#redo");assert.equal(await val("#v-hz"),100);
  await page.focus("#v-hz");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("-1");await page.keyboard.press("Enter");
  assert.equal(await val("#v-hz"),100);assert.equal(await page.$eval("#v-hz",e=>e.getAttribute("aria-invalid")),"true");await page.keyboard.press("Escape");
  await page.focus("#f-note");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("A4");await page.keyboard.press("Enter");assert.equal(await val("#f-hz"),440);
  // Geometry is independent of digit count and link mode.
  const a=await rect("#v-rail");await page.focus("#v-hz");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("999.12345");await page.keyboard.press("Enter");const b=await rect("#v-rail");assert.ok(a.every((v,i)=>Math.abs(v-b[i])<1),"rail layout shifted "+width);
  // Actual keyboard changes the direct mapping, no extra mode-switch step.
  await page.focus("#s-rail");await page.keyboard.press("ArrowRight");assert.equal(await page.$eval("#goal-link",e=>e.checked),false);
  await click("#undo");assert.equal(await page.$eval("#goal-link",e=>e.checked),true);
  await click("#reset");assert.equal(await val("#v-hz"),87.5);
  await page.focus("#v-percent");await page.keyboard.press("F2");await page.keyboard.press("Backspace");await page.keyboard.type("50");await page.keyboard.press("Enter");assert.ok(Math.abs(await val("#v-hz")-200)<1e-9);
  await page.reload();await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready");assert.ok(Math.abs(await val("#v-hz")-200)<1e-9);
  console.log("V2_VIEWPORT",width,height,"PASS");
 }
 await page.click("#reset");
 const box=await page.$eval("#handle-first",e=>{const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}});
 const old=await val("#v-hz"),before=await grid();await page.mouse.move(box.x,box.y);await page.mouse.down();await page.mouse.move(box.x+12,box.y-14,{steps:15});await page.mouse.up();
 assert.notEqual(await val("#v-hz"),old);assert.equal(await grid(),before);await page.click("#undo");assert.equal(await val("#v-hz"),old);
 assert.deepEqual(errors,[]);
 }finally{await browser?.close();server?.kill()}
});
