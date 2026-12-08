import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";
const live=process.env.WARP_ENTRY_URL?.trim();
test("v2 staged/public WASM preview, goal linkage, recovery and responsive layout",async()=>{
 const server=live?null:spawn("python3",["-m","http.server","8767","--bind","127.0.0.1"],{cwd:"_site",stdio:"ignore"});
 let browser;
 try{
 browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
 const page=await browser.newPage(),errors=[];page.on("pageerror",e=>errors.push(String(e)));
 const url=(live||"http://127.0.0.1:8767/").replace(/\/$/,"")+"/v2/";
 let ready=false;
 for(let i=0;i<10&&!ready;i++){try{const r=await page.goto(url,{waitUntil:"domcontentloaded",timeout:15000});if(!r?.ok())throw Error("HTTP");await page.waitForFunction(()=>document.documentElement.dataset.v2Boot==="ready",{timeout:8000});ready=true}catch{await new Promise(r=>setTimeout(r,1000))}}
 assert.ok(ready,"v2 did not boot: "+errors.join(";"));
 for(const [width,height] of [[390,844],[844,390],[768,1024],[1024,768],[1365,900]]){
  await page.setViewport({width,height});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.ok(await page.$eval("#graph",el=>el.getBoundingClientRect().height>50));
 }
 assert.equal(await page.$eval("#offset",el=>el.textContent),"-262.5");
 const before=await page.$eval("#curve",el=>el.getAttribute("d"));
 await page.$eval("#v-hz",el=>{el.value="100";el.dispatchEvent(new Event("input",{bubbles:true}))});
 assert.equal(await page.$eval("#offset",el=>el.textContent),"-300");
 assert.notEqual(await page.$eval("#curve",el=>el.getAttribute("d")),before);
 assert.equal(await page.$eval("#rows tr td:nth-child(4)",el=>el.textContent),"100");
 await page.$eval("#v-hz",el=>{el.value="-1";el.dispatchEvent(new Event("input",{bubbles:true}))});
 assert.equal(await page.$eval("#v-hz",el=>el.getAttribute("aria-invalid")),"true");
 assert.equal(await page.$eval("#offset",el=>el.textContent),"-300");
 await page.click("#undo");assert.equal(await page.$eval("#offset",el=>el.textContent),"-262.5");
 await page.click("#redo");assert.equal(await page.$eval("#offset",el=>el.textContent),"-300");
 await page.$eval("#f-note",el=>{el.value="A4";el.dispatchEvent(new Event("input",{bubbles:true}))});
 assert.equal(await page.$eval("#f-hz",el=>el.value),"440");
 assert.deepEqual(errors,[]);
 }finally{await browser?.close();server?.kill()}
});
