/** #79 M1: exercise the staged, actual Web GUI (not a mocked unit widget).
 * This test uses the exact _site closure, the existing audio/graph modules and
 * a 390px mobile viewport. It intentionally avoids altering native VST3.
 */
import {test} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {resolve} from "node:path";
import puppeteer from "puppeteer-core";

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test("low Hz / note+cents / true rail% / optional snap / invalid and reset",async()=>{
  const server=spawn("python3",["-m","http.server","8774","--bind","127.0.0.1"],{
    cwd:resolve(process.env.WARP_WEB_ROOT||"_site"),stdio:"ignore"
  });
  let browser;
  try {
    browser=await puppeteer.launch({
      executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",
      headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]
    });
    const page=await browser.newPage();
    await page.setViewport({width:390,height:844,deviceScaleFactor:2,isMobile:true,hasTouch:true});
    const errors=[];
    page.on("pageerror",e=>errors.push(String(e.message)));
    let started=false;
    for(let i=0;i<30;i++){
      try {
        const response=await page.goto("http://127.0.0.1:8774/index.html?legacy_lab=1",{waitUntil:"domcontentloaded"});
        if(response?.ok()){started=true;break;}
      }catch{}
      await sleep(250);
    }
    assert.ok(started,"staged Web app HTTP server not ready");
    await page.waitForFunction(()=>document.documentElement.dataset.fwBoot==="ready",{timeout:18000});
    // #321: the shared minimum initializes to exact 0.001Hz.
    assert.equal(await page.$eval("#processing-min-hz",el=>el.value),"0.001");
    assert.equal(Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical)),0.001);
    // A three-decimal input stays a real Hz value, not rounded to an integer.
    await page.$eval("#processing-min-hz",el=>{
      el.value="0.001";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.equal(await page.$eval("#processing-min-hz",el=>el.value),"0.001");
    assert.equal(Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical)),0.001);
    await page.$eval("#processing-min-hz",el=>{
      el.value="19.999";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.equal(await page.$eval("#processing-min-hz",el=>el.value),"19.999");
    assert.equal(Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical)),19.999);
    await page.$eval("#processing-min-hz",el=>{
      el.value="20";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.equal(await page.$eval("#processing-min-hz",el=>el.value),"20");
    assert.deepEqual(await page.$$eval("#low-unit option",options=>options.map(o=>o.value)),["hz","note","percent"]);
    assert.equal(await page.$eval("#low-unit",el=>el.value),"hz");
    assert.equal(await page.$eval("#low",el=>el.dataset.fwSnap),"on");
    const selectorVisible=await page.$eval("#low-unit",el=>getComputedStyle(el).opacity!=="0");
    assert.equal(selectorVisible,false,"unit select is hidden behind three icon controls");
    assert.equal(await page.$$eval("#low-unit + .unit-switch button",buttons=>buttons.length),3);
    assert.equal(await page.$eval("#low-unit + .unit-switch button[data-unit=hz]",b=>b.getAttribute("aria-pressed")),"true");

    // #309: slider near the 2kHz physical landmark must snap to exactly
    // 2,000Hz in canonical state, while typed values bypass gesture snap.
    const near2k=Math.round(200+800*Math.log(2000/20)/Math.log(1000));
    await page.$eval("#low", (el,step)=>{
      el.value=String(step);el.dispatchEvent(new Event("input",{bubbles:true}));
    },near2k);
    assert.equal(Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical)),2000);
    await page.$eval("#low-value",el=>{
      el.value="2000.125";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical)),2000.125);
    await page.$eval("#low-value",el=>{
      el.value="20";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    // After explicitly setting L=20Hz, a unit-only view change must not change L.
    const original=await page.$eval("#low",el=>el.value);
    await page.select("#low-unit","note");
    assert.match(await page.$eval("#low-value",el=>el.value),/^[A-G](#)?-?\d/);
    assert.equal(await page.$eval("#low",el=>el.value),original);

    // Actual musical note input becomes a full-precision canonical Hz value.
    await page.$eval("#low-value",el=>{
      el.value="A4+25c";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#low-unit","hz");
    await page.focus("#low-value");
    const exact=Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(exact-440*2**(25/1200))<1e-9,"full precision note conversion: "+exact);
    assert.equal(Number(await page.$eval("#low-value",el=>el.value)),exact,
      "focused editor must expose the full canonical Hz value");
    await page.$eval("#low-value",el=>el.blur());

    // % means its actual piecewise logarithmic thumb rail, not f/20000.
    await page.select("#low-unit","percent");
    const pct=Number(await page.$eval("#low-value",el=>el.value));
    const expected=100*(.2+.8*Math.log(exact/20)/Math.log(1000));
    assert.ok(Math.abs(pct-expected)<.051,"nonlinear percent: "+pct+" expected "+expected);
    await page.$eval("#low-value",el=>{
      el.value="50";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#low-unit","hz");
    await page.focus("#low-value");
    const half=Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(half-(20*Math.exp(Math.log(1000)*(.5-.2)/.8)))<1e-8);

    // #293 standard shared control: percent mode snaps to an integer
    // physical rail percentage (not an integer frequency).
    await page.$eval("#low-value",el=>el.blur());
    await page.select("#low-unit","percent");
    await page.$eval("#low",el=>{
      el.value="553";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(Number(await page.$eval("#low-value",el=>el.value)),55);
    await page.$eval("#low-value",el=>{
      el.value="50";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#low-unit","hz");
    await page.focus("#low-value");
    assert.ok(Math.abs(Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical))-half)<1e-8,
      "typed 50% restores exact canonical frequency without gesture snap");

    // Invalid musical text must never turn the current accepted DSP value to zero.
    await page.$eval("#low-value",el=>el.blur());
    await page.select("#low-unit","note");
    await page.$eval("#low-value",el=>{
      el.value="INVALID";el.dispatchEvent(new Event("input",{bubbles:true}));
      el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.select("#low-unit","hz");
    await page.focus("#low-value");
    assert.ok(Math.abs(Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical))-half)<1e-8);

    // Snap is ON by default and uses the same source rail as dual thumbs.
    await page.$eval("#low-value",el=>el.blur());
    const railStep=Math.round(200+800*Math.log(440/20)/Math.log(1000));
    await page.$eval("#low", (el,step)=>{
      el.value=String(step);el.dispatchEvent(new Event("input",{bubbles:true}));
    },railStep);
    await page.focus("#low-value");
    assert.ok(Math.abs(Number(await page.$eval("#low-value",el=>el.value))-440)<1e-8,
      "default-on semitone snap must land exactly on A4 440 Hz");
    assert.equal(await page.$eval("#low-thumb",el=>el.getAttribute("aria-valuetext")),"440 Hz",
      "accessible physical tooltip must reflect snapped canonical DSP Hz");
    await page.$eval("#low-value",el=>el.blur());

    // No permanent toggle: context menus own the per-control snap state.
    assert.equal(await page.$eval(".snap-toggle",el=>el!==null).catch(()=>false),false,
      "permanent snap checkboxes are removed");
    await page.$eval("#low-thumb",el=>el.dispatchEvent(new MouseEvent("contextmenu",{
      bubbles:true,cancelable:true,clientX:60,clientY:120
    })));
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),false);
    assert.match(await page.$eval("#fw-unit-snap-menu button",el=>el.textContent),/オフ/);
    await page.$eval("#fw-unit-snap-menu button",el=>el.click());
    assert.equal(await page.$eval("#low",el=>el.dataset.fwSnap),"off");
    await page.$eval("#low",(el,step)=>{
      el.value=String(step);el.dispatchEvent(new Event("input",{bubbles:true}));
    },railStep);
    await page.focus("#low-value");
    assert.ok(Math.abs(Number(await page.$eval("#low-value",el=>el.value))-440)>.05,
      "manual snap OFF preserves the coarse physical slider frequency");
    await page.$eval("#low-value",el=>el.blur());
    // Keyboard context menu works without a mouse and can turn snap back ON.
    await page.focus("#low-value");
    await page.keyboard.down("Shift");await page.keyboard.press("F10");await page.keyboard.up("Shift");
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),false);
    await page.$eval("#fw-unit-snap-menu button",el=>el.click());
    assert.equal(await page.$eval("#low",el=>el.dataset.fwSnap),"on");
    // The same singleton now serves radio choices without replacing the snap
    // adapter. The caller owns its value, and holding never invokes its tap.
    await page.evaluate(async()=>{
      const {attachParameterContextMenu}=await import("./parameter-context-menu.mjs");
      const target=document.createElement("button");target.id="shared-menu-probe";
      target.textContent="Range probe";target.style.cssText="position:fixed;top:8px;left:8px;z-index:2999";
      document.body.append(target);
      const probe={range:2,taps:0,target};
      target.addEventListener("click",()=>probe.taps++);
      probe.control=attachParameterContextMenu({doc:document,targets:[target],
        suppressClickAfterHold:true,getItems:()=>[1,2,4,8].map(value=>({
          label:"±"+value+"倍",role:"menuitemradio",checked:probe.range===value,
          onSelect:()=>{probe.range=value;}
        }))});
      window.__sharedMenuProbe=probe;
    });
    await page.click("#shared-menu-probe",{button:"right"});
    assert.equal(await page.evaluate(()=>document.querySelectorAll("#fw-unit-snap-menu").length),1);
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll("#fw-unit-snap-menu button")].map(e=>[e.textContent,e.getAttribute("aria-checked")])),
      [["±1倍","false"],["±2倍","true"],["±4倍","false"],["±8倍","false"]]);
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll("#fw-unit-snap-menu button")].map(e=>e.tabIndex)),
      [0,0,0,0],"pointer-open menus retain tab stops for keyboard handoff");
    await page.click("#fw-unit-snap-menu button:nth-child(4)");
    assert.equal(await page.evaluate(()=>window.__sharedMenuProbe.range),8);
    await page.focus("#shared-menu-probe");
    await page.keyboard.down("Shift");await page.keyboard.press("F10");await page.keyboard.up("Shift");
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),false,
      "focus moving between menu items keeps the menu open");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(()=>window.__sharedMenuProbe.range),2);
    assert.equal(await page.evaluate(()=>document.activeElement.id),"shared-menu-probe");
    for(const [key,boundary,expected] of [["Tab","End","±8倍"],["Shift+Tab","Home","±1倍"]]){
      await page.focus("#shared-menu-probe");
      await page.keyboard.down("Shift");await page.keyboard.press("F10");await page.keyboard.up("Shift");
      assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),false,
        "keyboard invocation opens the shared menu before "+key);
      await page.keyboard.press(boundary);
      assert.equal(await page.evaluate(()=>document.activeElement.textContent),expected,
        boundary+" moves focus to the menu boundary before "+key);
      if(key==="Shift+Tab"){
        await page.keyboard.down("Shift");await page.keyboard.press("Tab");await page.keyboard.up("Shift");
      }else await page.keyboard.press(key);
      assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),true,
        key+" moving focus outside closes the shared menu");
      assert.equal(await page.evaluate(()=>!document.activeElement.closest("#fw-unit-snap-menu")),true,
        key+" keeps focus outside the dismissed menu");
    }
    // A moving gesture cancels; a held one opens and suppresses the subsequent tap.
    await page.$eval("#shared-menu-probe",el=>{
      el.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,pointerId:850,pointerType:"touch",button:0,clientX:20,clientY:20}));
      el.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,pointerId:850,pointerType:"touch",clientX:50,clientY:20}));
    });
    await sleep(610);
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),true);
    await page.$eval("#shared-menu-probe",el=>el.dispatchEvent(new PointerEvent("pointerdown",{
      bubbles:true,pointerId:851,pointerType:"touch",button:0,clientX:20,clientY:20
    })));
    await sleep(610);
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),false);
    await page.$eval("#shared-menu-probe",el=>{
      el.dispatchEvent(new PointerEvent("pointerup",{bubbles:true,pointerId:851,pointerType:"touch",button:0}));
      el.click();
    });
    assert.equal(await page.evaluate(()=>window.__sharedMenuProbe.taps),0);
    assert.equal(await page.evaluate(()=>window.__sharedMenuProbe.range),2);
    await page.keyboard.press("Escape");
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),true);
    // The menu may be retargeted at release on a narrow touch viewport.
    // Recreate that click at a menu button without a new pointerdown.
    await page.evaluate(()=>{
      const {target}=window.__sharedMenuProbe;
      target.style.cssText="position:fixed;right:8px;bottom:8px;z-index:2999";
      const r=target.getBoundingClientRect();
      const point={bubbles:true,pointerId:852,pointerType:"touch",button:0,
        clientX:r.x+r.width/2,clientY:r.y+r.height/2};
      window.__menuHoldPoint=point;
      target.dispatchEvent(new PointerEvent("pointerdown",point));
    });
    await sleep(610);
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),false);
    assert.ok(await page.evaluate(()=>{
      const r=document.querySelector("#fw-unit-snap-menu").getBoundingClientRect();
      return r.bottom<window.__menuHoldPoint.clientY;
    }),"near-bottom touch menu opens above the finger");
    await page.evaluate(()=>{
      const {target}=window.__sharedMenuProbe;
      target.dispatchEvent(new PointerEvent("pointerup",window.__menuHoldPoint));
      document.querySelector("#fw-unit-snap-menu button:last-child").dispatchEvent(
        new MouseEvent("click",{bubbles:true,cancelable:true,detail:1}));
    });
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),false);
    assert.equal(await page.evaluate(()=>window.__sharedMenuProbe.range),2);
    await page.click("#fw-unit-snap-menu button:last-child");
    assert.equal(await page.evaluate(()=>window.__sharedMenuProbe.range),8,
      "a deliberate fresh click still selects a menu item");
    // Actual CDP touch on the same lower-edge target must keep the menu
    // open through release; a fresh tap remains the selection action.
    const menuTouch=await page.createCDPSession();
    await menuTouch.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:1});
    try{
      const point=await page.$eval("#shared-menu-probe",el=>{
        const r=el.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),id:1};
      });
      await menuTouch.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[point]});
      await page.waitForSelector("#fw-unit-snap-menu:not([hidden])",{timeout:2500});
      await menuTouch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await sleep(100);
      assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),false);
      assert.equal(await page.evaluate(()=>window.__sharedMenuProbe.range),8);
      assert.equal(await page.evaluate(()=>window.__sharedMenuProbe.taps),0);
      await page.keyboard.press("Escape");
      assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),true);
    }finally{
      await menuTouch.send("Emulation.setTouchEmulationEnabled",{enabled:false});
      await menuTouch.detach();
    }
    console.log("U07_SHARED_MENU_RELEASE retargetRejected=true realTouch=true freshSelection=true");
    await page.click("#shared-menu-probe");
    assert.equal(await page.evaluate(()=>window.__sharedMenuProbe.taps),1);
    await page.click("#shared-menu-probe",{button:"right"});
    await page.evaluate(()=>{const p=window.__sharedMenuProbe;p.control.dispose();p.control.dispose();p.target.remove();delete window.__sharedMenuProbe;});
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),true);
    await page.$eval("#low-thumb",el=>el.dispatchEvent(new MouseEvent("contextmenu",{
      bubbles:true,cancelable:true,clientX:60,clientY:120
    })));
    assert.equal(await page.evaluate(()=>document.querySelectorAll("#fw-unit-snap-menu button").length),1);
    assert.equal(await page.$eval("#fw-unit-snap-menu button",el=>el.getAttribute("role")),"menuitemcheckbox");
    await page.keyboard.press("Escape");
    console.log("U05_SHARED_CONTEXT_MENU radio/right-click/keyboard/focus-exit/hold/cancel/dispose/snap singleton PASS");
    // Holding either Ctrl or Alt bypasses snapping for that gesture only.
    for(const modifier of ["Alt","Control"]){
      await page.keyboard.down(modifier);
      await page.$eval("#low",(el,step)=>{
        el.value=String(step);el.dispatchEvent(new Event("input",{bubbles:true}));
      },railStep);
      await page.keyboard.up(modifier);
      await page.focus("#low-value");
      assert.ok(Math.abs(Number(await page.$eval("#low-value",el=>el.value))-440)>.05,
        modifier+" must temporarily bypass ON snapping");
      await page.$eval("#low-value",el=>el.blur());
    }
    await page.$eval("#low",(el,step)=>{
      el.value=String(step);el.dispatchEvent(new Event("input",{bubbles:true}));
    },railStep);
    await page.focus("#low-value");
    assert.ok(Math.abs(Number(await page.$eval("#low-value",el=>el.value))-440)<1e-8);
    await page.$eval("#low-value",el=>el.blur());
    // Fractional cents are parsed and preserved, but shown as whole cents.
    await page.select("#low-unit","note");
    await page.$eval("#low-value",el=>{
      el.value="A4+25.375c";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#low-value",el=>el.blur());
    assert.equal(await page.$eval("#low-value",el=>el.value),"A4+25c");
    await page.focus("#low-value");
    assert.equal(await page.$eval("#low-value",el=>el.value),"A4+25.375c",
      "focused editor exposes fractional cents independently of display rounding");
    await page.select("#low-unit","hz");
    // Puppeteer's select() dispatches change without focusing the select.
    // Explicitly blur and refocus to expose the full canonical Hz editor.
    await page.$eval("#low-value",el=>el.blur());
    await page.focus("#low-value");
    const recoveredLow=Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(recoveredLow-440*2**(25.375/1200))<1e-9,
      "hidden fractional cents remain canonical; actual "+recoveredLow+
      " vs expected "+(440*2**(25.375/1200)));
    await page.$eval("#low-value",el=>el.blur());

    // Existing keyboard accessible thumb path must continue to emit native input.
    await page.focus("#low-thumb");
    await page.keyboard.press("ArrowRight");
    assert.ok(Number(await page.$eval("#low",el=>el.value))>=railStep);

    // Upper H is a second independent binding with the same unit registry.
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll("#high-unit option")].map(i=>i.value)),
      ["hz","note","percent"]);
    assert.equal(await page.$eval("#high",el=>el.dataset.fwSnap),"on");
    const highRailInitial=await page.$eval("#high",el=>el.value);
    await page.select("#high-unit","note");
    assert.equal(await page.$eval("#high",el=>el.value),highRailInitial,
      "H unit-only changes must not update the DSP value");
    await page.$eval("#high-value",el=>{
      el.value="A5+25c";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#high-unit","hz");
    await page.focus("#high-value");
    const highExact=Number(await page.$eval("#high-value",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(highExact-880*2**(25/1200))<1e-9);
    await page.$eval("#high-value",el=>el.blur());
    await page.select("#high-unit","percent");
    const highPercent=Number(await page.$eval("#high-value",el=>el.value));
    const expectedHighPercent=100*(.2+.8*Math.log(highExact/20)/Math.log(1000));
    assert.ok(Math.abs(highPercent-expectedHighPercent)<.051);
    await page.select("#high-unit","note");
    await page.$eval("#high-value",el=>{
      el.value="invalid";el.dispatchEvent(new Event("input",{bubbles:true}));
      el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.select("#high-unit","hz");
    await page.focus("#high-value");
    assert.ok(Math.abs(Number(await page.$eval("#high-value",el=>el.dataset.fwCanonical))-highExact)<1e-9);
    await page.$eval("#high-value",el=>el.blur());

    // H default-on snap and keyboard gestures are a peer, not a new DSP path.
    const highStep=Math.round(200+800*Math.log(880/20)/Math.log(1000));
    await page.$eval("#high",(el,step)=>{
      el.value=String(step);el.dispatchEvent(new Event("input",{bubbles:true}));
    },highStep);
    await page.focus("#high-value");
    assert.ok(Math.abs(Number(await page.$eval("#high-value",el=>el.value))-880)<1e-8);
    await page.$eval("#high-value",el=>el.blur());
    assert.equal(await page.$eval("#high-thumb",el=>el.getAttribute("aria-valuetext")),"880 Hz");
    // A touch long press opens the same toggle menu (without any button).
    await page.$eval("#high-value",el=>{
      el.dispatchEvent(new PointerEvent("pointerdown",{
        bubbles:true,pointerId:718,pointerType:"touch",isPrimary:true,button:0,
        clientX:48,clientY:90
      }));
    });
    await sleep(610);
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),false);
    await page.$eval("#high-value",el=>{
      el.dispatchEvent(new PointerEvent("pointerup",{
        bubbles:true,pointerId:718,pointerType:"touch",isPrimary:true,button:0
      }));
    });
    await page.$eval("#fw-unit-snap-menu button",el=>el.click());
    assert.equal(await page.$eval("#high",el=>el.dataset.fwSnap),"off");
    await page.$eval("#high-value",el=>el.dispatchEvent(new MouseEvent("contextmenu",{
      bubbles:true,cancelable:true,clientX:60,clientY:115
    })));
    await page.$eval("#fw-unit-snap-menu button",el=>el.click());
    assert.equal(await page.$eval("#high",el=>el.dataset.fwSnap),"on");

    // P is a distinct physical frequency; zero is a special valid state
    // with no musical-note representation, and note selection must recover.
    assert.equal(await page.$eval("#pivot-unit",el=>el.value),"hz");
    assert.equal(await page.$eval("#axis-pivot",el=>el.dataset.fwSnap),"on");
    await page.select("#pivot-unit","note");
    await page.$eval("#axis-pivot-value",el=>{
      el.value="A4+25c";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#pivot-unit","hz");
    await page.focus("#axis-pivot-value");
    const pivotExact=Number(await page.$eval("#axis-pivot-value",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(pivotExact-440*2**(25/1200))<1e-9);
    await page.$eval("#axis-pivot-value",el=>el.blur());
    await page.select("#pivot-unit","percent");
    const pivotPct=Number(await page.$eval("#axis-pivot-value",el=>el.value));
    const expectedPivotPct=100*(.2+.8*Math.log(pivotExact/20)/Math.log(1000));
    assert.ok(Math.abs(pivotPct-expectedPivotPct)<.051);
    await page.select("#pivot-unit","note");
    await page.$eval("#axis-pivot",el=>{
      el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#pivot-unit",el=>el.value),"note",
      "zero pivot must preserve the chosen notation");
    assert.equal(await page.$eval("#axis-pivot-value",el=>el.value),"—");
    await page.select("#pivot-unit","hz");
    assert.equal(await page.$eval("#axis-pivot-value",el=>Number(el.value)),0);
    await page.select("#pivot-unit","note");
    assert.equal(await page.$eval("#pivot-unit",el=>el.value),"note");

    // Existing opt-in harmonic link remains bidirectional after P migration.
    await page.click(".harmonic-pivot-link");
    assert.equal(await page.$eval("#harmonic-pivot-link",el=>el.checked),true);
    await page.select("#pivot-unit","note");
    await page.$eval("#axis-pivot-value",el=>{
      el.value="A3";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(Number(await page.$eval("#fundamental",el=>el.value))-880)<.005,
      "P=220Hz with m=4 and r=1 must solve F=880Hz");
    await page.select("#pivot-unit","hz");
    await page.$eval("#axis-pivot-value",el=>el.blur());

    // F is now the harmonic panel's one canonical number; its slider is
    // linear rather than logarithmic, and linked H/P uses this same value.
    await page.click("#tab-math");
    assert.equal(await page.$eval("#fundamental-unit",el=>getComputedStyle(el).opacity!=="0"),false);
    assert.equal(await page.$$eval("#fundamental-unit + .unit-switch button",bs=>bs.length),3);
    assert.equal(await page.$eval("#fundamental-range",el=>el.dataset.fwSnap),"on");
    await page.select("#fundamental-unit","note");
    await page.$eval("#fundamental",el=>{
      el.value="A4+25c";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#fundamental-unit","hz");
    await page.focus("#fundamental");
    const fExact=Number(await page.$eval("#fundamental",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(fExact-440*2**(25/1200))<1e-9);
    await page.$eval("#fundamental",el=>el.blur());
    await page.select("#fundamental-unit","percent");
    assert.ok(Math.abs(Number(await page.$eval("#fundamental",el=>el.value))-
      100*(.2+.8*Math.log((fExact/4)/20)/Math.log(1000)))<.051,
      "linked F percentage must share its pivot octave rail");
    await page.select("#fundamental-unit","hz");
    await page.focus("#fundamental");
    assert.ok(Math.abs(Number(await page.$eval("#fundamental",el=>el.dataset.fwCanonical))-fExact)<1e-9);
    await page.$eval("#fundamental",el=>el.blur());
    // The preexisting opt-in H/P link remains tied to the precise F.
    const linkedPivot=Number(await page.$eval("#axis-pivot-value",el=>el.value));
    assert.ok(Math.abs(linkedPivot-fExact/4)<.005,
      "harmonic H/P link must read shared exact F");
    await page.$eval("#fundamental-range",el=>{
      const t=.2+.8*Math.log(110/20)/Math.log(1000);
      el.value=String(Math.round(t*1000));
      el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.focus("#fundamental");
    const fromRail=Number(await page.$eval("#fundamental",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(fromRail-440)<3,"linked octave rail resolves F");
    await page.$eval("#fundamental",el=>el.blur());
    assert.ok(Math.abs(Number(await page.$eval("#axis-pivot-value",el=>el.value))-110)<1);
    await page.select("#fundamental-unit","note");
    await page.$eval("#fundamental",el=>{
      el.value="invalid";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.select("#fundamental-unit","hz");
    await page.focus("#fundamental");
    assert.ok(Math.abs(Number(await page.$eval("#fundamental",el=>el.dataset.fwCanonical))-fromRail)<1e-6);
    await page.$eval("#fundamental",el=>el.blur());
    // Signed slope s is a dimensionless orientation/scale, not a musical
    // frequency or semitone interval. Its real rail is -4..+4 linearly.
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll(
      "#axis-slope-unit option")].map(el=>el.value)),["ratio","percent"]);
    assert.equal(await page.$eval("#axis-slope",el=>el.dataset.fwSnap),"on");
    const slopeRailInitial=await page.$eval("#axis-slope",el=>el.value);
    await page.select("#axis-slope-unit","percent");
    assert.equal(await page.$eval("#axis-slope",el=>el.value),slopeRailInitial);
    assert.equal(Number(await page.$eval("#axis-slope-value",el=>el.value)),62.5);
    await page.$eval("#axis-slope-value",el=>{
      el.value="25";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#axis-slope-unit","ratio");
    await page.focus("#axis-slope-value");
    assert.equal(Number(await page.$eval("#axis-slope-value",el=>el.value)),-2);
    await page.$eval("#axis-slope-value",el=>el.blur());
    await page.$eval("#axis-slope-value",el=>{
      el.value="-1.25";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.focus("#axis-slope-value");
    assert.equal(Number(await page.$eval("#axis-slope-value",el=>el.value)),-1.25);
    await page.$eval("#axis-slope-value",el=>el.blur());
    for(const [thumb,target] of [["-.98",-1],[".02",0],[".98",1]]){
      await page.$eval("#axis-slope",(el,t)=>{
        el.value=t;el.dispatchEvent(new Event("input",{bubbles:true}));
      },thumb);
      await page.focus("#axis-slope-value");
      assert.equal(Number(await page.$eval("#axis-slope-value",el=>el.value)),target,
        "snap actual signed scale to -1/0/+1");
      await page.$eval("#axis-slope-value",el=>el.blur());
    }
    await page.$eval("#axis-slope-value",el=>{
      el.value="C4";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.focus("#axis-slope-value");
    assert.equal(Number(await page.$eval("#axis-slope-value",el=>el.value)),1,
      "signed slope never parses a musical note name");
    await page.$eval("#axis-slope-value",el=>el.blur());
    await page.click("#slope-one");
    assert.equal(await page.$eval("#axis-slope-value",el=>Number(el.value)),1);

    // M2 positive ratio r: its units are intervals, NOT absolute note Hz.
    const initialRThumb=await page.$eval("#pitch-ratio-range",el=>el.value);
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll(
      "#pitch-ratio-unit option")].map(el=>el.value)),
      ["ratio","semitones","cents","percent"]);
    assert.equal(await page.$eval("#pitch-ratio-range",el=>el.dataset.fwSnap),"on");
    await page.select("#pitch-ratio-unit","semitones");
    assert.equal(await page.$eval("#pitch-ratio-range",el=>el.value),initialRThumb,
      "view-only changes must preserve the source ratio and DSP");
    await page.$eval("#pitch-ratio",el=>{
      el.value="7";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#pitch-ratio-unit","ratio");
    await page.focus("#pitch-ratio");
    const ratioExact=Number(await page.$eval("#pitch-ratio",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(ratioExact-2**(7/12))<1e-12);
    await page.$eval("#pitch-ratio",el=>el.blur());
    await page.select("#pitch-ratio-unit","cents");
    assert.ok(Math.abs(Number(await page.$eval("#pitch-ratio",el=>el.value))-700)<.001);
    // Relative cent fields accept decimals while hiding them on display.
    await page.$eval("#pitch-ratio",el=>{
      el.value="700.375";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#pitch-ratio",el=>el.blur());
    assert.equal(await page.$eval("#pitch-ratio",el=>el.value),"700");
    await page.select("#pitch-ratio-unit","ratio");
    await page.focus("#pitch-ratio");
    assert.ok(Math.abs(Number(await page.$eval("#pitch-ratio",el=>el.dataset.fwCanonical))-
      2**(7.00375/12))<1e-12);
    await page.$eval("#pitch-ratio",el=>el.blur());
    // Restore the round-number case used by the existing link contract.
    await page.select("#pitch-ratio-unit","semitones");
    await page.$eval("#pitch-ratio",el=>{
      el.value="7";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#pitch-ratio-unit","cents");
    await page.select("#pitch-ratio-unit","percent");
    assert.ok(Math.abs(Number(await page.$eval("#pitch-ratio",el=>el.value))-
      100*(ratioExact-.25)/3.75)<.051, "ratio% uses the physical linear rail");
    assert.ok(Math.abs(Number(await page.$eval("#axis-pivot-value",el=>el.dataset.fwCanonical))-
      ratioExact*440/4)<.001, "r edit still updates linked P exactly, regardless of display digits");
    await page.select("#pitch-ratio-unit","ratio");
    await page.$eval("#pitch-ratio",el=>{
      el.value="1";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#pitch-ratio-range",el=>{
      el.value="1.05";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.focus("#pitch-ratio");
    assert.ok(Math.abs(Number(await page.$eval("#pitch-ratio",el=>el.dataset.fwCanonical))-
      2**(1/12))<1e-12, "physical-pixel snap targets one interval semitone");
    await page.$eval("#pitch-ratio",el=>el.blur());
    await page.select("#pitch-ratio-unit","semitones");
    await page.$eval("#pitch-ratio",el=>{
      el.value="bad";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.select("#pitch-ratio-unit","ratio");
    await page.focus("#pitch-ratio");
    assert.ok(Math.abs(Number(await page.$eval("#pitch-ratio",el=>el.dataset.fwCanonical))-
      2**(1/12))<1e-12, "invalid typed ratio intervals must not overwrite r");
    await page.$eval("#pitch-ratio",el=>el.blur());
    await page.$eval("#pitch-ratio",el=>{
      el.value="1";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.ok(Math.abs(Number(await page.$eval("#axis-pivot-value",el=>el.value))-110)<.005);

    // Audit A24: Ctrl must have the same truly free ratio rail as Alt.
    // The semitone snap toggle was already bypassed, but a stale step=0.05
    // still quantized gestures while Ctrl was held.
    await page.keyboard.down("Control");
    assert.equal(await page.$eval("#pitch-ratio-range",el=>el.step),"any");
    await page.$eval("#pitch-ratio-range",el=>{
      el.value="1.037";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.focus("#pitch-ratio");
    assert.ok(Math.abs(Number(await page.$eval("#pitch-ratio",el=>el.value))-1.037)<1e-12,
      "Ctrl held must allow fractional ratio positions without 0.05 step");
    await page.$eval("#pitch-ratio",el=>el.blur());
    await page.keyboard.up("Control");
    assert.equal(await page.$eval("#pitch-ratio-range",el=>el.step),"0.05");
    await page.focus("#pitch-ratio");
    assert.ok(Math.abs(Number(await page.$eval("#pitch-ratio",el=>el.value))-1.037)<1e-12,
      "releasing Ctrl may quantize the slider proxy, never canonical r");
    await page.$eval("#pitch-ratio",el=>el.blur());
    // Two simultaneous held modifiers must remain fine until BOTH release.
    await page.keyboard.down("Control");
    await page.keyboard.down("Alt");
    await page.keyboard.up("Alt");
    assert.equal(await page.$eval("#pitch-ratio-range",el=>el.step),"any");
    await page.keyboard.up("Control");
    assert.equal(await page.$eval("#pitch-ratio-range",el=>el.step),"0.05");
    // Focus exposes the 3-digit edit value even when the at-rest label is
    // rounded to one digit. A change-only event without focus isn't typing.
    await page.focus("#pitch-ratio");
    await page.$eval("#pitch-ratio",el=>{
      el.value="1";el.dispatchEvent(new Event("input",{bubbles:true}));
      el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.$eval("#pitch-ratio",el=>el.blur());
    assert.match(await page.$eval(
      "#pitch-ratio-unit + .unit-switch button[data-unit=semitones]",el=>el.title),
      /半音|セント/,"unit tooltip must not be replaced by snap help");
    assert.match(await page.$eval(
      "#pitch-ratio-unit + .unit-switch button[data-unit=semitones]",
      el=>el.getAttribute("aria-description")) ,/Alt|Ctrl/,
      "snap gesture help remains accessible without replacing unit tooltip");

    // Linked P→F cannot lose fractional cents through historical round3().
    await page.select("#pivot-unit","note");
    await page.$eval("#axis-pivot-value",el=>{
      el.value="A3+25c";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.focus("#fundamental");
    const linkedExactF=Number(await page.$eval("#fundamental",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(linkedExactF-4*220*2**(25/1200))<1e-9,
      "linked P→F fractional cents must stay exact (actual F="+linkedExactF+
      ", physical P="+await page.$eval("#axis-pivot-value",el=>el.dataset.fwCanonical)+")");
    await page.$eval("#fundamental",el=>el.blur());
    await page.select("#pivot-unit","hz");

    // Carrier c is independent of F/P, but its manual value is retained
    // while the pre-existing Fold-linked carrier mode disables manual edits.
    await page.$eval("#ring-enabled",el=>{
      el.checked=true;el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#carrier-unit",el=>el.getBoundingClientRect().height>0),true);
    assert.equal(await page.$eval("#carrier-range",el=>el.dataset.fwSnap),"on");
    await page.select("#carrier-unit","note");
    await page.$eval("#carrier",el=>{
      el.value="A4+25c";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#carrier-unit","hz");
    await page.focus("#carrier");
    const carrierExact=Number(await page.$eval("#carrier",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(carrierExact-440*2**(25/1200))<1e-9);
    await page.$eval("#carrier",el=>el.blur());
    await page.select("#carrier-unit","percent");
    assert.ok(Math.abs(Number(await page.$eval("#carrier",el=>el.value))-
      100*(1+999*Math.log(carrierExact)/Math.log(20000))/1000)<.051,
      "carrier percent must follow original zero+positive logarithmic rail");
    // Even below 1Hz, the view percentage must convert both directions.
    await page.$eval("#carrier",el=>{
      el.value="0.05";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#carrier-unit","hz");
    await page.focus("#carrier");
    assert.ok(Math.abs(Number(await page.$eval("#carrier",el=>el.value))-.5)<1e-8,
      "0.05% rail travel must roundtrip to 0.5Hz");
    await page.$eval("#carrier",el=>el.blur());
    await page.select("#carrier-unit","note");
    await page.$eval("#carrier-range",el=>{
      el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#carrier-unit",el=>el.value),"note",
      "0Hz keeps the user's selected musical-note mode");
    assert.equal(await page.$eval("#carrier",el=>el.value),"—");
    await page.select("#carrier-unit","hz");
    assert.equal(await page.$eval("#carrier",el=>Number(el.value)),0);
    await page.select("#carrier-unit","note");
    assert.equal(await page.$eval("#carrier-unit",el=>el.value),"note");
    await page.select("#carrier-unit","hz");
    await page.$eval("#carrier",el=>{
      el.value="350";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.select("#mode","fold-l");
    await page.$eval("#carrier-link",el=>{
      el.checked=true;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.equal(await page.$eval("#carrier",el=>el.disabled),true);
    assert.equal(await page.$eval("#carrier-range",el=>el.disabled),true);
    assert.equal(await page.$eval("#carrier-unit",el=>el.disabled),true);
    assert.equal(await page.$$eval("#carrier-unit + .unit-switch button",
      buttons=>buttons.every(button=>button.disabled)),true,
      "Fold-linked carrier must lock visible unit icons, not only hidden select");
    const lockedUnit=await page.$eval("#carrier-unit",el=>el.value);
    await page.$eval("#carrier-unit + .unit-switch button[data-unit=note]",
      el=>el.click());
    assert.equal(await page.$eval("#carrier-unit",el=>el.value),lockedUnit,
      "disabled visible unit buttons must not change the linked state");
    await page.$eval("#carrier-link",el=>{
      el.checked=false;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.equal(await page.$eval("#carrier",el=>el.disabled),false);
    assert.equal(await page.$$eval("#carrier-unit + .unit-switch button",
      buttons=>buttons.every(button=>!button.disabled)),true,
      "unlinking carrier must restore its visible unit icon controls");
    await page.$eval("#carrier-unit + .unit-switch button[data-unit=note]",
      el=>el.click());
    assert.equal(await page.$eval("#carrier-unit",el=>el.value),"note");
    await page.$eval("#carrier-unit + .unit-switch button[data-unit=hz]",
      el=>el.click());
    assert.equal(await page.$eval("#carrier-unit",el=>el.value),"hz");
    await page.focus("#carrier");
    assert.equal(Number(await page.$eval("#carrier",el=>el.value)),350);
    await page.$eval("#carrier",el=>el.blur());
    await page.select("#mode","reciprocal");

    // Audit rev22: deliberately diverge the other harmonic parameters from
    // defaults and turn selected snap menus OFF before global Settings reset.
    await page.click("#tab-math");
    await page.select("#fundamental-unit","note");
    await page.$eval("#fundamental",el=>{
      el.value="A4";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#carrier-unit","note");
    await page.$eval("#carrier",el=>{
      el.value="A5";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    for(const [id,value] of [
      ["denominator","5"],["numerator","2"],["harmonic-index","3"]
    ])await page.$eval("#"+id,(el,value)=>{
      el.value=value;el.dispatchEvent(new Event("change",{bubbles:true}));
    },value);
    await page.$eval("#carrier-link",el=>{
      el.checked=true;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    for(const id of ["fundamental","carrier","sine-pitch"]){
      await page.$eval("#"+id,el=>el.dispatchEvent(new MouseEvent(
        "contextmenu",{bubbles:true,cancelable:true,clientX:90,clientY:130})));
      await page.$eval("#fw-unit-snap-menu button",el=>el.click());
      assert.equal(await page.$eval("#"+(id==="fundamental"?"fundamental-range":
        id==="carrier"?"carrier-range":id),el=>el.dataset.fwSnap),"off");
    }
    // Engine A consumes the shared L binding; there is no duplicate frequency UI.
    await page.click("#settings-open");
    await page.select("#engine","0");
    assert.equal(await page.$eval("#engine-a-settings",el=>el.hidden),false);
    assert.equal(await page.$$eval("#a-min, #a-min-value, #a-min-unit",els=>els.length),0);

    await page.click("#settings-reset");
    assert.equal(await page.$eval("#decimal-digits",el=>el.value),"1",
      "Settings reset must restore an actual selected one-decimal option");
    assert.equal(await page.$eval("#low-value",el=>Number(el.dataset.fwCanonical)),0.001,
      "global reset restores the common minimum L");
    assert.equal(await page.$eval("#pitch-ratio-unit",el=>el.value),"ratio");
    assert.equal(await page.$eval("#pitch-ratio-range",el=>el.dataset.fwSnap),"on");
    assert.equal(await page.$eval("#pitch-ratio",el=>Number(el.value)),1);
    assert.equal(await page.$eval("#axis-slope-unit",el=>el.value),"ratio");
    assert.equal(await page.$eval("#axis-slope",el=>el.dataset.fwSnap),"on");
    assert.equal(await page.$eval("#axis-slope-value",el=>Number(el.value)),1);
    assert.equal(await page.$eval("#fundamental-unit",el=>el.value),"hz");
    assert.equal(await page.$eval("#fundamental-range",el=>el.dataset.fwSnap),"on");
    assert.equal(await page.$eval("#fundamental",el=>Number(el.value)),350);
    assert.equal(await page.$eval("#carrier-unit",el=>el.value),"hz");
    assert.equal(await page.$eval("#carrier-range",el=>el.dataset.fwSnap),"on");
    assert.equal(await page.$eval("#carrier",el=>Number(el.value)),350);
    assert.equal(await page.$eval("#carrier-link",el=>el.checked),false);
    for(const [id,value] of [
      ["denominator",4],["numerator",-3],["harmonic-index",1]
    ]){
      assert.equal(await page.$eval("#"+id,el=>Number(el.value)),value);
      assert.equal(await page.$eval("#"+id+"-range",el=>Number(el.value)),value);
    }
    assert.equal(await page.$eval("#sine-pitch",el=>el.dataset.fwSnap),"on",
      "monitor frequency preserved, but its snap preference returns to ON");
    await page.click("#settings-done");

    // #183: Unlinked theoretical F must use its entire .001..5.12MHz rail
    // rather than silently saturating at 20kHz.
    assert.equal(await page.$eval("#fundamental-unit",el=>el.tabIndex),-1);
    assert.equal(await page.$eval("#fundamental-unit",el=>el.getAttribute("aria-hidden")),"true");
    await page.$eval("#fundamental",el=>{
      el.value="100000";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#fundamental-unit","percent");
    const theoreticalPct=Number(await page.$eval("#fundamental",el=>el.value));
    assert.equal(theoreticalPct,100,
      "physical F gesture rail must stop at 20kHz and avoid fake MHz oversampling");
    const theoreticalThumb=Number(await page.$eval("#fundamental-range",el=>el.value));
    assert.equal(theoreticalThumb,1000,
      "a separately typed theoretical F above 20k may exist, but gestures must cap at the actual audio range");
    await page.select("#fundamental-unit","hz");
    await page.focus("#fundamental");
    assert.equal(Number(await page.$eval("#fundamental",el=>el.value)),100000);
    await page.$eval("#fundamental",el=>el.blur());

    // Changing only the link mode projects F through H without rewriting F.
    await page.$eval("#fundamental",el=>{
      el.value="10000";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#harmonic-pivot-link",el=>{
      el.checked=true;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.focus("#fundamental");
    assert.equal(Number(await page.$eval("#fundamental",el=>el.value)),10000);
    await page.$eval("#fundamental",el=>el.blur());
    const linkedThumb=Number(await page.$eval("#fundamental-range",el=>el.value));
    const expectedLinked=Math.round(1000*(.2+.8*Math.log(2500/20)/Math.log(1000)));
    assert.ok(Math.abs(linkedThumb-expectedLinked)<2,
      "linked F rail must align to physical H=2500Hz pivot scale");
    await page.$eval("#harmonic-pivot-link",el=>{
      el.checked=false;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.$eval("#fundamental",el=>{
      el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#axis-pivot-value",el=>{
      el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));
    });

    // Three icon buttons retain four distinct ratio representations.
    await page.select("#pitch-ratio-unit","semitones");
    assert.equal(await page.$eval("#pitch-ratio-unit + .unit-switch button[data-unit=semitones]",
      el=>el.textContent),"♩");
    await page.click("#pitch-ratio-unit + .unit-switch button[data-unit=semitones]");
    assert.equal(await page.$eval("#pitch-ratio-unit",el=>el.value),"cents");
    assert.equal(await page.$eval("#pitch-ratio-unit + .unit-switch button[data-unit=semitones]",
      el=>el.textContent),"¢");
    assert.match(await page.$eval("#pitch-ratio-unit + .unit-switch button[data-unit=semitones]",
      el=>el.getAttribute("aria-label")),/セント/);
    await page.select("#pitch-ratio-unit","ratio");

    // Browser-only reference sine still has ONE physical Hz authority;
    // the MIDI36..20kHz track retains .01 semitone granularity.
    assert.equal(await page.$eval("#sine-unit",el=>el.getBoundingClientRect().height>0),true);
    assert.equal(await page.$eval("#sine-unit",el=>el.value),"hz");
    // #309 Crusher requested rate uses the existing shared frequency unit
    // icons and a Float64 canonical rate, not a separate 3-digit text store.
    assert.deepEqual(await page.$$eval("#crusher-hold-unit option",els=>els.map(x=>x.value)),["hz","note","percent","samples"]);
    await page.$eval("#crusher-hold-value",el=>{
      el.value="440";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(Number(await page.$eval("#crusher-hold-value",el=>el.dataset.fwCanonical)),440);
    await page.select("#crusher-hold-unit","note");
    assert.match(await page.$eval("#crusher-hold-value",el=>el.value),/^A4/);
    await page.select("#crusher-hold-unit","percent");
    await page.select("#crusher-hold-unit","samples");
    assert.ok(Math.abs(Number(await page.$eval("#crusher-hold-value",el=>el.value))-
      48000/440)<.02,"fractional sample period must not mislabel a fixed 109 samples");
    await page.$eval("#crusher-hold-value",el=>{
      el.value="109";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(Number(await page.$eval("#crusher-hold-value",el=>el.dataset.fwCanonical))-
      48000/109)<1e-8);
    await page.select("#crusher-hold-unit","hz");
    assert.ok(Math.abs(Number(await page.$eval("#crusher-hold-value",el=>el.dataset.fwCanonical))-
      48000/109)<1e-8);
    await page.$eval("#crusher-hold-value",el=>{
      el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(Number(await page.$eval("#crusher-hold-value",el=>el.dataset.fwCanonical)),0);
    await page.$eval("#crusher-hold-value",el=>{
      el.value="12000";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#sine-pitch",el=>el.dataset.fwSnap),"on");
    // #309: 8kHz was previously clamped to C7 (~2.09kHz). Unit switching
    // and full-size note rail must not alter the exact canonical frequency.
    assert.ok(Number(await page.$eval("#sine-pitch",el=>el.max))>135);
    await page.$eval("#sine-hz",el=>{
      el.value="8000";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(Number(await page.$eval("#sine-hz",el=>el.dataset.fwCanonical)),8000);
    await page.select("#sine-unit","note");
    await page.select("#sine-unit","hz");
    assert.equal(Number(await page.$eval("#sine-hz",el=>el.dataset.fwCanonical)),8000);
    await page.$eval("#sine-hz",el=>{
      el.value="440";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#sine-unit","note");
    await page.$eval("#sine-hz",el=>{
      el.value="A4+25c";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#sine-unit","hz");
    await page.focus("#sine-hz");
    const sineExact=Number(await page.$eval("#sine-hz",el=>el.dataset.fwCanonical));
    assert.ok(Math.abs(sineExact-440*2**(25/1200))<1e-9);
    assert.ok(Math.abs(Number(await page.$eval("#sine-cent",el=>el.value))-25)<.01);
    await page.select("#sine-unit","note");
    await page.$eval("#sine-hz",el=>{
      el.value="A4+25.375c";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#sine-hz",el=>el.blur());
    assert.equal(await page.$eval("#sine-hz",el=>el.value),"A4+25c");
    assert.equal(Number(await page.$eval("#sine-cent",el=>el.value)),25);
    await page.select("#sine-unit","hz");
    await page.focus("#sine-hz");
    assert.ok(Math.abs(Number(await page.$eval("#sine-hz",el=>el.dataset.fwCanonical))-
      440*2**(25.375/1200))<1e-9);
    await page.$eval("#sine-hz",el=>el.blur());
    // Restore original +25c reference for the existing percent tests.
    await page.select("#sine-unit","note");
    await page.$eval("#sine-hz",el=>{
      el.value="A4+25c";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#sine-unit","hz");
    await page.$eval("#sine-hz",el=>el.blur());
    await page.select("#sine-unit","percent");
    assert.ok(Math.abs(Number(await page.$eval("#sine-hz",el=>el.value))-
      100*(69.25-36)/(await page.$eval("#sine-pitch",el=>Number(el.max))-36))<.051);
    await page.select("#sine-unit","hz");
    await page.keyboard.down("Alt");
    await page.$eval("#sine-pitch",el=>{
      el.value="69.01";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.keyboard.up("Alt");
    assert.equal(await page.$eval("#sine-pitch",el=>el.value),"69.01",
      "MIDI rail must not be rounded to integer semitones");
    await page.$eval("#sine-cent",el=>{
      el.value="20";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(Number(await page.$eval("#sine-pitch",el=>el.value))-69.2)<.0001);
    await page.select("#sine-unit","note");
    await page.$eval("#sine-hz",el=>{
      el.value="bad";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.select("#sine-unit","hz");
    await page.focus("#sine-hz");
    assert.ok(Math.abs(Number(await page.$eval("#sine-hz",el=>el.dataset.fwCanonical))-
      440*2**(.2/12))<1e-9);
    await page.$eval("#sine-hz",el=>el.blur());
    await page.$eval("#sine-pitch",el=>{
      el.value="69.05";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.focus("#sine-hz");
    assert.ok(Math.abs(Number(await page.$eval("#sine-hz",el=>el.value))-440)<1e-8);
    await page.$eval("#sine-hz",el=>el.blur());

    assert.equal(await page.$eval("#pivot-unit",el=>el.value),"hz");
    assert.equal(await page.$eval("#axis-pivot",el=>el.dataset.fwSnap),"on");
    // Earlier test gestures explicitly edited pivot to 350Hz; keep that exact
    // user-selected anchor even though untouched defaults now start at 0Hz.
    assert.equal(await page.$eval("#axis-pivot-value",el=>Number(el.value)),350);
    assert.equal(await page.$eval("#harmonic-pivot-link",el=>el.checked),false);
    assert.equal(await page.$eval("#high-unit",el=>el.value),"hz");
    assert.equal(await page.$eval("#high",el=>el.dataset.fwSnap),"on");
    assert.equal(await page.$eval("#high-value",el=>Number(el.value)),16000);
    assert.equal(await page.$eval("#low-unit",el=>el.value),"hz");
    assert.equal(await page.$eval("#low",el=>el.dataset.fwSnap),"on");
    assert.equal(await page.$eval("#low-value",el=>Number(el.value)),0.001);
    assert.equal(await page.$eval("#low",el=>el.value),"0");
    // #321: editing L within the valid interval must preserve H exactly.
    await page.$eval("#low-value",el=>{
      el.value="15500";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.focus("#high-value");
    assert.equal(Number(await page.$eval("#high-value",el=>el.value)),16000,
      "a valid close L/H interval must retain H without an artificial gap");
    await page.$eval("#high-value",el=>el.blur());
    await page.focus("#low-value");
    assert.equal(Number(await page.$eval("#low-value",el=>el.value)),15500);
    await page.$eval("#low-value",el=>el.blur());
    // Even a display-only precision change triggers more graph/settings
    // render passes; these must not silently rewrite the previous edit.
    await page.$eval("#decimal-digits",el=>{
      el.value="2";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.focus("#high-value");
    assert.equal(Number(await page.$eval("#high-value",el=>el.value)),16000);
    await page.$eval("#high-value",el=>el.blur());
    // Crossing H over L moves L to its closest representable lower Hz value.
    await page.$eval("#high-value",el=>{
      el.value="10000";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.focus("#low-value");
    const adjustedL=Number(await page.$eval("#low-value",el=>el.dataset.fwCanonical));
    assert.ok(adjustedL<10000&&10000-adjustedL<1e-8,
      "crossing H must minimally adjust canonical L without percentage spacing");
    await page.$eval("#low-value",el=>el.blur());
    await page.focus("#high-value");
    assert.equal(Number(await page.$eval("#high-value",el=>el.value)),10000);
    await page.$eval("#high-value",el=>el.blur());
    await page.click("#settings-open");
    await page.click("#settings-reset");
    await page.click("#settings-done");
    assert.equal(Number(await page.$eval("#low-value",el=>el.value)),0.001);
    assert.equal(Number(await page.$eval("#high-value",el=>el.value)),16000);
    // #295: m/n/q have one canonical integer owner, even while a number
    // input is temporarily empty or incomplete. A sibling update must not
    // recompute the harmonic model from the stale/empty DOM fallback.
    const harmonicModule=await page.evaluate(async()=>typeof (await import(
      "./harmonics-panel.mjs")).captureHarmonicConfiguration==="function");
    assert.equal(harmonicModule,true);
    const initialHarmonic=await page.evaluate(async()=>
      (await import("./harmonics-panel.mjs")).captureHarmonicConfiguration());
    assert.equal(initialHarmonic.m,4);
    await page.$eval("#denominator",el=>{
      el.value="7";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#denominator",el=>{
      el.value="";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#numerator",el=>{
      el.value="-9";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const liveHarmonic=await page.evaluate(async()=>
      (await import("./harmonics-panel.mjs")).captureHarmonicConfiguration());
    assert.equal(liveHarmonic.m,7,"incomplete m editor must preserve canonical m");
    assert.equal(liveHarmonic.n,-9);
    assert.equal(await page.$eval("#denominator-range",el=>el.value),"7");
    assert.match(await page.$eval("#mini-fundamental",el=>el.textContent),
      /H 50(?:\.0+)?/,"other harmonic edits must use canonical m=7");
    await page.$eval("#denominator",el=>el.dispatchEvent(new Event(
      "change",{bubbles:true})));
    assert.equal(await page.$eval("#denominator",el=>el.value),"7");
    await page.evaluate(async saved=>{
      (await import("./harmonics-panel.mjs")).restoreHarmonicConfiguration(saved);
    },initialHarmonic);
    assert.equal(await page.$eval("#denominator",el=>el.value),"4");
    assert.equal(await page.$eval("#numerator",el=>el.value),"-3");
    assert.equal(await page.$eval("#harmonic-index",el=>el.value),"1");
    assert.equal((await page.evaluate(async()=>
      (await import("./harmonics-panel.mjs")).captureHarmonicConfiguration())).m,4);
    // Opt-in layout editor coexists: it must NOT hijack snap menus on
    // a recognized parameter, but retains its context menu elsewhere.
    await page.goto("http://127.0.0.1:8774/index.html?legacy_lab=1&layout_editor=1",{
      waitUntil:"domcontentloaded"
    });
    await page.waitForFunction(()=>document.documentElement.dataset.fwBoot==="ready",{
      timeout:18000
    });
    await page.waitForSelector("#fw-layout-inspector");
    await page.$eval("#low-thumb",el=>el.dispatchEvent(new MouseEvent("contextmenu",{
      bubbles:true,cancelable:true,clientX:80,clientY:135
    })));
    assert.equal(await page.$eval("#fw-unit-snap-menu",el=>el.hidden),false);
    assert.equal(await page.$eval("#fw-layout-inspector",el=>
      el.shadowRoot.querySelector("#fw-context-menu").hidden),true);
    assert.deepEqual(errors,[],"browser JS errors: "+errors.join("; "));
  }finally {
    await browser?.close();
    server.kill();
  }
});
