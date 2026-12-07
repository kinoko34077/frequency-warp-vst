import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import puppeteer from "puppeteer-core";

function sineWav(seconds=12) {
  const rate=16000,samples=rate*seconds,wav=Buffer.alloc(44+samples*2);
  wav.write("RIFF",0);wav.writeUInt32LE(wav.length-8,4);
  wav.write("WAVE",8);wav.write("fmt ",12);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
  wav.write("data",36);wav.writeUInt32LE(samples*2,40);
  for(let i=0;i<samples;i++)wav.writeInt16LE(
    Math.round(14000*Math.cos(2*Math.PI*900*i/rate)),44+i*2);
  return wav;
}
test("Chrome real-time Rust AudioWorklet streams, changes controls, seeks at waveform click",async()=>{
  const temp=await mkdtemp(path.join(os.tmpdir(),"warp-realtime-"));
  const server=spawn("python3",["-m","http.server","8765","--bind","127.0.0.1"],
    {cwd:path.resolve(process.env.WARP_WEB_ROOT||"web-demo"),stdio:"ignore"});
  let browser;
  try{
    const wavPath=path.join(temp,"twelve.wav");await writeFile(wavPath,sineWav());
    browser=await puppeteer.launch({
      executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",
      headless:true,
      args:["--no-sandbox","--disable-dev-shm-usage","--autoplay-policy=no-user-gesture-required"]
    });
    const page=await browser.newPage();
    // #240: independently observe the real AudioContext clock in the Chrome
    // page; do not mistake a stalled UI label for stopped source playback.
    await page.evaluateOnNewDocument(()=>{
      // This smoke measures the AudioContext clock and waveform timeline only.
      // Native MediaSession actions are outside this check; a separate browser
      // test covers the hidden-document HTMLMediaElement pause fallback.
      Object.defineProperty(navigator,"mediaSession",{configurable:true,value:undefined});
      const Native=window.AudioContext;
      if(!Native)return;
      window.__originalPlaybackAuditContexts=[];
      window.__originalPlaybackAuditNextSourceId=0;
      window.AudioContext=class extends Native{
        constructor(...args){
          super(...args);
          this.__auditSourceStarts=[];
          window.__originalPlaybackAuditContexts.push(this);
        }
        createBufferSource(...args){
          const source=super.createBufferSource(...args);
          const sourceId=++window.__originalPlaybackAuditNextSourceId;
          const start=source.start.bind(source);
          const stop=source.stop.bind(source);
          source.start=(...inputs)=>{
            this.__auditSourceStarts.push({
              sourceId,
              when:inputs[0],offset:inputs[1]??0,duration:source.buffer?.duration??null,
              length:source.buffer?.length??null,sampleRate:source.buffer?.sampleRate??null,
              loop:source.loop,loopStart:source.loopStart,loopEnd:source.loopEnd,
              activeAtStart:this.currentTime,stateAtStart:this.state
            });
            return start(...inputs);
          };
          source.stop=(...inputs)=>{
            window.__timelineEvents?.push({
              type:"source-stop",sourceId,audioTime:this.currentTime,args:inputs,
              callStack:new Error("AudioBufferSourceNode.stop caller").stack
            });
            return stop(...inputs);
          };
          source.addEventListener("ended",()=>window.__timelineEvents?.push({
            type:"source-ended",sourceId,audioTime:this.currentTime
          }));
          return source;
        }
      };
    });
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    let okay=false;
    for(let i=0;i<36;i++){
      try{
        const resp=await page.goto("http://127.0.0.1:8765/index.html?legacy_lab=1");
        if(resp?.ok()){okay=true;break;}
      }catch{}
      await new Promise(r=>setTimeout(r,250));
    }
    assert.ok(okay,"page not served");
    assert.equal(await page.evaluate(()=>navigator.mediaSession),undefined,
      "timeline smoke must isolate native MediaSession actions");
    await page.waitForFunction(()=>document.querySelector("#curve").width===document.querySelector("#curve").height&&
      document.querySelectorAll("#math-results math").length>=5 && document.querySelector("#mini-fundamental")?.textContent.includes("→"),{timeout:16000})
      .catch(async err=>{throw Error("UI boot failed: "+JSON.stringify(await page.evaluate(()=>({
        math:document.querySelector("#math-results")?.textContent,curve:[
          document.querySelector("#curve").width,document.querySelector("#curve").height],
        errors:window.__uiErrors||[]
      })))+" | "+err.message);});
    const dimensions=await page.$eval("#curve",el=>({w:el.width,h:el.height}));
    assert.equal(dimensions.w,dimensions.h,"20-2kHz mapping must be square");
    assert.equal(await page.$eval("#invert",el=>el.value),"0");
    assert.equal(await page.$eval("#engine",el=>el.value),"1","B must be initial manual engine");
    assert.equal(await page.$eval("#mode",el=>el.value),"reciprocal");
    assert.equal(await page.$eval("#mode",el=>[...el.options].some(x=>x.value==="blend")),false,"simple blend must not be user-selectable");
    assert.equal(await page.$eval("#harmonic-count",el=>el.value),"5");
    assert.equal(await page.$eval("#decimal-digits",el=>el.value),"1");
    assert.equal(await page.$eval("#graph-log",el=>el.value),"0");
    assert.equal(await page.$eval("#sine-heading",el=>el.textContent),"補助音");
    assert.equal(await page.$eval("#sine-volume",el=>el.value),"25");
    await page.$eval("#sine-volume",el=>{
      el.value="40";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#sine-volume-value",el=>el.textContent),"40%");
    // Fold/reference Hz must remain visible without opening the tooltip.
    const shapeMarker=await page.$eval("#invert-reference-hz",el=>({
      text:el.textContent,
      height:el.getBoundingClientRect().height,
      parent:el.parentElement.className
    }));
    assert.match(shapeMarker.text,/固定点.*Hz/);
    assert.ok(shapeMarker.height>0&&!shapeMarker.parent.includes("info-body"),
      "fold/reference Hz was accidentally hidden behind the ⓘ tooltip");
    // #309: untouched slope uses 0Hz anchor, so s=2 is f→2f even
    // for low frequencies; the nonzero P setting remains user-selectable.
    assert.equal(await page.$eval("#axis-pivot-value",el=>Number(el.value)),0);
    assert.equal(await page.$eval("#axis-pivot",el=>Number(el.value)),0);
    // Opt-in chain couples H=rF/m with axis pivot and supports reverse input.
    assert.equal(await page.$eval("#harmonic-pivot-link",el=>el.checked),false);
    // Direct F↔P is separate from virtual harmonic H=rF/m.
    // In direct mode denominator m changes the *audible shift*, not pivot P.
    await page.select("#pivot-link-target","F");
    await page.click(".harmonic-pivot-link");
    assert.equal(await page.$eval("#rational-enabled",el=>el.checked),true);
    assert.ok(Math.abs(await page.$eval("#axis-pivot-value",el=>Number(el.value))-350)<.005);
    // A25: a direct F↔P link must align F's draggable rail with the
    // physical pivot rail, rather than silently using H=rF/m.
    const directRail=await page.evaluate(()=>({
      f:Number(document.querySelector("#fundamental-range").value),
      p:Number(document.querySelector("#axis-pivot").value)
    }));
    assert.ok(Math.abs(directRail.f-directRail.p)<=1,
      "F direct mode must use the P rail for F slider and percentage view");
    await page.$eval("#fundamental-range",el=>{
      el.value="650";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const directGesture=await page.evaluate(()=>({
      F:Number(document.querySelector("#fundamental").dataset.fwCanonical),
      P:Number(document.querySelector("#axis-pivot-value").dataset.fwCanonical)
    }));
    assert.ok(directGesture.F>350 && Math.abs(directGesture.F-directGesture.P)<.01,
      "F rail drag must change physical P by the identical Hz, independent of m and r");
    await page.$eval("#fundamental",el=>{
      el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#denominator",el=>{
      el.value="5";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(await page.$eval("#axis-pivot-value",el=>Number(el.value))-350)<.005,
      "m must not shift the physical F-linked pivot");
    assert.match(await page.$eval("#harmonic-audio-status",el=>el.textContent),/有理数シフトON.*Δ=/);
    await page.$eval("#axis-pivot-value",el=>{
      el.value="660";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(await page.$eval("#fundamental",el=>Number(el.value))-660)<.005,
      "P→F in direct mode is P=F, never mP/r");
    await page.$eval("#harmonic-pivot-link",el=>{
      el.checked=false;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.equal(await page.$eval("#rational-enabled",el=>el.checked),false,
      "F link restores previously disabled rational DSP");
    await page.$eval("#fundamental",el=>{
      el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#denominator",el=>{
      el.value="4";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#pivot-link-target","H");
    await page.click(".harmonic-pivot-link");
    assert.equal(await page.$eval("#harmonic-pivot-link",el=>el.checked),true);
    assert.equal(await page.$eval("#rational-enabled",el=>el.checked),true,
      "the explicitly audible H↔P link must activate rational DSP, not only mathematical displays");
    assert.ok(Math.abs(await page.$eval("#axis-pivot-value",el=>Number(el.value))-87.5)<.002);
    const harmonicRail=await page.evaluate(()=>({
      f:Number(document.querySelector("#fundamental-range").value),
      p:Number(document.querySelector("#axis-pivot").value)
    }));
    assert.ok(Math.abs(harmonicRail.f-harmonicRail.p)<=1,
      "H-linked F slider must project H=rF/m onto physical pivot rail");
    await page.click("#tab-math");
    for(const [id,value] of [["fundamental","480"],["denominator","5"]]){
      await page.$eval("#"+id,(el,v)=>{
        el.value=v;el.dispatchEvent(new Event("input",{bubbles:true}));
      },value);
    }
    assert.ok(Math.abs(await page.$eval("#axis-pivot-value",el=>Number(el.value))-96)<.002);
    await page.$eval("#axis-pivot-value",el=>{
      el.value="120";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(await page.$eval("#fundamental",el=>Number(el.value))-600)<.005,
      "pivot→F must solve F=mP/r without recursive updates");
    await page.$eval("#pitch-ratio",el=>{
      el.value="2";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(await page.$eval("#axis-pivot-value",el=>Number(el.value))-240)<.005,
      "F/r/m→H→pivot must include pitch ratio");
    // Theoretical F may extend far above physical P. The earlier linked
    // behavior silently rewrote F down to fit P <= 20kHz.
    await page.$eval("#fundamental",el=>{
      el.value="100000";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#fundamental",el=>Number(el.value)),100000,
      "out-of-range derived H must NEVER silently rewrite theoretical F");
    assert.equal(await page.$eval("#axis-pivot-value",el=>Number(el.value)),240,
      "physical pivot retains previous accepted value");
    assert.equal(await page.$eval("#harmonic-pivot-link",el=>el.checked),false,
      "impossible physical link must visibly disengage");
    assert.match(await page.$eval("#harmonic-pivot-link-note",el=>el.textContent),
      /連動解除.*H=40000.*20,000.*Fの値と起点Pは保持/);
    await page.$eval("#fundamental",el=>{
      el.value="600";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#harmonic-pivot-link-note",el=>el.hidden),true);
    await page.$eval("#harmonic-pivot-link",el=>{
      el.checked=true;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.equal(await page.$eval("#harmonic-pivot-link",el=>el.checked),true);
    assert.ok(Math.abs(await page.$eval("#axis-pivot-value",el=>Number(el.value))-240)<.005,
      "valid relink restores H=rF/m without changing F or P");
    await page.$eval("#fundamental",el=>{
      el.value="0.001";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#fundamental",el=>Number(el.value)),.001,
      "sub-0.001Hz physical H must not force theoretical F to a different value");
    assert.equal(await page.$eval("#harmonic-pivot-link",el=>el.checked),false);
    assert.match(await page.$eval("#harmonic-pivot-link-note",el=>el.textContent),
      /連動解除.*0.001.*20,000.*Fの値と起点Pは保持/);
    await page.$eval("#fundamental",el=>{
      el.value="600";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#harmonic-pivot-link",el=>{
      el.checked=true;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.$eval("#harmonic-pivot-link",el=>{
      el.checked=false;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.$eval("#fundamental",el=>{
      el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(await page.$eval("#axis-pivot-value",el=>Number(el.value))-240)<.005,
      "unlink must preserve the independent existing pivot value");
    for(const [id,value] of [["denominator","4"],["pitch-ratio","1"]]){
      await page.$eval("#"+id,(el,v)=>{
        el.value=v;el.dispatchEvent(new Event("input",{bubbles:true}));
      },value);
    }
    await page.$eval("#axis-pivot-value",el=>{
      el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.click("#tab-map");
    // A22: optional L→P minimum constraint remains distinct from the
    // H↔P harmonic link; current L=.001 allows P=10 instead of imposing 20.
    await page.$eval("#pivot-follow-low",el=>{
      el.checked=true;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.$eval("#axis-pivot-value",el=>{
      el.value="10";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(await page.$eval("#axis-pivot-value",el=>Number(el.value))-10)<.01);
    await page.$eval("#low-value",el=>{
      el.value="30";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(await page.$eval("#axis-pivot-value",el=>Number(el.value))-30)<.01);
    await page.$eval("#pivot-follow-low",el=>{
      el.checked=false;el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.$eval("#axis-pivot-value",el=>{
      el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#low-value",el=>{
      el.value="20";el.dispatchEvent(new Event("input",{bubbles:true}));
    });

    assert.equal(await page.$eval(".dual-range",el=>el.querySelectorAll("input[type=range]").length),2);
    for(const root of ["reflection-dual","shape-dual","dual-range"]){
      const shape=await page.$eval("#"+root,el=>({
        sources:el.querySelectorAll("input[type=range]").length,
        thumbs:el.querySelectorAll("[role=slider]").length,
        inner:el.querySelector("[data-dual-inner]")?.getBoundingClientRect().height,
        track:el.getBoundingClientRect().height
      }));
      assert.equal(shape.sources,2,root+" must preserve both native Rust parameters");
      assert.equal(shape.thumbs,2,root+" must have TWO accessible thumbs");
      assert.ok(shape.track>=30&&shape.track<=32&&shape.inner>=30&&shape.inner<=32,
        root+" must keep a compact 30px track while preserving both 28px touch targets");
    }
    const dragDual=async(root,which,from,to)=>{
      await page.$eval("#"+root,el=>el.scrollIntoView({block:"center"}));
      const b=await page.$eval("#"+root+" [data-dual-inner]",el=>{
        const r=el.getBoundingClientRect();
        return {x:r.x,y:r.y,width:r.width,height:r.height};
      });
      const y=b.y+(which===0?11:b.height-11);
      await page.mouse.move(b.x+from*b.width,y);
      await page.mouse.down();
      await page.mouse.move(b.x+to*b.width,y,{steps:7});
      await page.mouse.up();
    };
    // Genuine Chrome pointer-drag, not element.value assignment: moving
    // ONE thumb MUST NOT move its companion.
    await dragDual("reflection-dual",0,1,.40);
    assert.ok(Math.abs(Number(await page.$eval("#zero-reflect",n=>n.value))-40)<=2);
    assert.equal(await page.$eval("#zero-decay",n=>n.value),"0");
    await dragDual("reflection-dual",1,0,.65);
    assert.ok(Math.abs(Number(await page.$eval("#zero-decay",n=>n.value))-65)<=2);
    assert.ok(Math.abs(Number(await page.$eval("#zero-reflect",n=>n.value))-40)<=2);
    await page.focus("#zero-decay-thumb");
    await page.keyboard.press("ArrowRight");
    assert.ok(Math.abs(Number(await page.$eval("#zero-decay",n=>n.value))-66)<=2,
      "thumb keyboard must update the real source parameter");
    assert.match(await page.$eval("#zero-reflect-status",n=>n.textContent),/合成.*反射/);
    await dragDual("shape-dual",0,0,.32);
    assert.ok(Math.abs(Number(await page.$eval("#invert",n=>n.value))-.32)<.02);
    assert.equal(await page.$eval("#curvature",n=>n.value),"1");
    await dragDual("shape-dual",1,1,.53);
    assert.ok(Math.abs(Number(await page.$eval("#curvature",n=>n.value))-.53)<.02);
    await dragDual("dual-range",1,.968,.82);
    assert.ok(Number(await page.$eval("#high",n=>n.value))<900);
    // Restore the original *unsnapped* DSP fixture while default snap is ON.
    // Holding Alt is the actual temporary bypass used by real users.
    await page.keyboard.down("Alt");
    for(const [id,value] of [["zero-reflect","100"],["zero-decay","0"],
      ["invert","0"],["curvature","1"],["low","200"],["high","974"]]){
      await page.$eval("#"+id,(el,v)=>{
        el.value=v;el.dispatchEvent(new Event("input",{bubbles:true}));
      },value);
    }
    await page.keyboard.up("Alt");

    assert.equal(await page.$eval("#engine",el=>el.value),"1");
    assert.equal(await page.$eval("#math-results",el=>el.querySelectorAll("math").length),5);
    assert.equal(await page.$eval("#math-results",el=>el.textContent.includes("|")),false);
    // A21: FX visualization is not a permanent placeholder. The HUD has
    // keyboard-accessible fold and restore controls independent of DSP.
    assert.equal(await page.$eval("#fx-wave-preview",el=>el.hidden),true);
    assert.equal(await page.$eval("#runtime-hud",el=>getComputedStyle(el).position),"static");
    await page.click("#runtime-hud-collapse");
    assert.equal(await page.$eval("#runtime-hud-body",el=>getComputedStyle(el).display),"none");
    await page.click("#runtime-hud-collapse");
    await page.click("#runtime-hud-hide");
    assert.equal(await page.$eval("#runtime-hud",el=>el.classList.contains("is-hidden")),true);
    await page.click("#runtime-hud-restore");
    assert.equal(await page.$eval("#runtime-hud",el=>el.classList.contains("is-hidden")),false);
    assert.equal(await page.$eval("#ring-enabled",el=>el.closest(".effects-panel")!==null),true);
    assert.equal(await page.$eval("#crusher-enabled",el=>el.closest(".effects-panel")!==null),true);
    assert.equal(await page.$eval("#carrier",el=>el.closest(".effects-panel")!==null),true);
    assert.equal(await page.$eval("#low",el=>el.value),"200");
    // L/H sliders remain continuous down to positive near-zero, and exact
    // 0.001 Hz typed input reaches the Rust/WASM mapping without truncation.
    assert.equal(await page.$eval("#low-value",el=>el.type),"text",
      "musical note spelling needs text input; typed Hz bounds live in the shared descriptor");
    assert.equal(await page.$eval("#low-unit",el=>el.value),"hz");
    await page.$eval("#low",el=>{
      el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#low-value",el=>Number(el.value)),.001);
    await page.$eval("#low-value",el=>{
      el.value="0.001";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#low-value",el=>Number(el.value)),.001);
    await page.$eval("#low",el=>{
      el.value="100";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const between=await page.$eval("#low-value",el=>Number(el.value));
    assert.ok(between>0.001&&between<20,"slider must travel continuously below 20Hz: "+between);
    await page.$eval("#low-value",el=>{
      el.value="20";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(await page.$eval("#low",el=>Number(el.value))-200)<=1);


    assert.equal(await page.$eval("#axis-shift",el=>Number(el.step)),0.05);
    for(const id of ["curvature","invert","wet"]){
      assert.ok(await page.$eval("#"+id,el=>Number(el.step))<=0.005,"percentage slider coarse: "+id);
    }
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.step)),0.001);
    // Direct numbers have finer precision than the existing drag step.
    // Input 0.123 must reach the actual coordinate model (0.123*350=43.05 Hz),
    // even when the slider itself snaps to 0.10 Hz-coordinate units.
    await page.$eval("#axis-shift-value",el=>{
      el.value="0.123";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#axis-shift",el=>Number(el.value)),0.1);
    assert.match(await page.$eval("#coordinate-details",el=>el.textContent),/43(?:\.0)?\b/);
    await page.$eval("#axis-shift-value",el=>el.blur());
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.value)),0.1);
    assert.equal(Number(await page.$eval("#axis-shift-value",el=>el.dataset.fwCanonical)),0.123);
    // Exact endpoint coordinates expose meaningful physical units, not Hz
    // aliases at a nonlinear intermediate p.
    await page.select("#axis-shift-unit","hz");
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.value)),43);
    await page.focus("#axis-shift-value");
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.value)),43.05);
    await page.$eval("#axis-shift-value",el=>el.blur());
    await page.$eval("#axis-shift-value",el=>{
      el.value="70";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(await page.$eval("#axis-shift",el=>Number(el.value))-.2)<.051);
    await page.$eval("#curvature",el=>{el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#axis-shift-unit",el=>el.value),"coordinate");
    assert.equal(await page.$eval("#axis-shift-unit option[value=hz]",el=>el.disabled),true);
    await page.select("#axis-shift-unit","ratio");
    await page.$eval("#axis-shift-value",el=>{
      el.value="2";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.ok(Math.abs(await page.$eval("#axis-shift",el=>Number(el.value))-Math.log(2))<.051);
    await page.$eval("#curvature",el=>{el.value="1";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#axis-shift-unit option[value=ratio]",el=>el.disabled),true);
    await page.$eval("#axis-shift-value",el=>{
      el.value="0.123";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.select("#axis-shift-unit","percent");
    assert.ok(Math.abs(await page.$eval("#axis-shift-value",el=>Number(el.value))-53.1)<.01);
    assert.equal(Number(await page.$eval("#axis-shift-value",el=>el.dataset.fwCanonical)),0.123);
    await page.select("#axis-shift-unit","coordinate");
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.value)),0.1);
    await page.select("#decimal-digits","2");
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.value)),0.12);
    await page.select("#decimal-digits","3");
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.value)),0.123);
    await page.$eval("#axis-shift-value",el=>el.focus());
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.value)),0.123);
    await page.$eval("#axis-shift-value",el=>el.blur());
    // Percent-unit precision must survive the 1/100 normalization too.
    await page.$eval("#invert-value",el=>{
      el.value="0.123";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#invert-value",el=>el.blur());
    await page.$eval("#invert-value",el=>el.focus());
    assert.equal(await page.$eval("#invert-value",el=>Number(el.value)),0.123);
    await page.$eval("#invert-value",el=>el.blur());
    await page.$eval("#invert",el=>{el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.$eval("#axis-shift",el=>{el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));});

    // Frequency slope ×2 with ZERO physical pivot is a normal octave
    // at either curvature endpoint, not the old log-coordinate exponent.
    await page.$eval("#axis-pivot-value",el=>{
      el.value="0";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.$eval("#axis-slope",el=>{el.value="2";el.dispatchEvent(new Event("input",{bubbles:true}));});
    for(const p of [0,1]){
      await page.$eval("#curvature", (el,p)=>{el.value=String(p);el.dispatchEvent(new Event("input",{bubbles:true}));},p);
      assert.match(await page.$eval("#listening-guide",el=>el.textContent),/500Hz → 1000Hz/);
    }
    assert.equal(await page.$eval("#axis-pivot",el=>Number(el.value)),0);
    assert.equal(await page.$eval("#axis-pivot-value",el=>Number(el.value)),0);
    const beforeLog=await page.$eval("#curve",el=>el.toDataURL());
    await page.$eval("#graph-log",el=>{el.value="100";el.dispatchEvent(new Event("input",{bubbles:true}));});
    const afterLog=await page.$eval("#curve",el=>el.toDataURL());
    assert.notEqual(beforeLog,afterLog,"display-axis slider must redraw the graph");
    await page.$eval("#graph-log",el=>{el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.click("#curve");
    assert.match(await page.$eval("#graph-title",el=>el.textContent),/20kHz/);
    await page.$eval("#curve",el=>el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
    assert.match(await page.$eval("#graph-title",el=>el.textContent),/0.001〜20Hz/);
    assert.equal(await page.$eval("#graph-log",el=>el.value),"0",
      "20Hz view must preserve the user's linear axis selection");
    await page.$eval("#curve",el=>el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
    assert.match(await page.$eval("#graph-title",el=>el.textContent),/2kHz/);
    assert.equal(await page.$eval("#graph-log",el=>el.value),"0",
      "leaving the 20Hz view must preserve the user's linear axis selection");
    await page.$eval("#graph-log",el=>{el.value="75";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.$eval("#curve",el=>el.dispatchEvent(new MouseEvent("click",{bubbles:true})));
    await page.$eval("#curve",el=>el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
    assert.equal(await page.$eval("#graph-log",el=>el.value),"75",
      "entering the 20Hz view must preserve a selected logarithmic blend");
    await page.$eval("#curve",el=>el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
    assert.equal(await page.$eval("#graph-log",el=>el.value),"75",
      "leaving the 20Hz view must preserve a selected logarithmic blend");
    await page.$eval("#axis-pivot",el=>{
      el.value="500";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#axis-slope",el=>{
      el.value="2";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.match(await page.$eval("#listening-guide",el=>el.textContent),/500Hz →/);
    assert.match(await page.$eval("#coordinate-details",el=>el.textContent),/線形移動量/);
    // Signed physical slope and 0-convergence are genuine live WASM parameters.
    await page.$eval("#axis-pivot-value",el=>{el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));});
    for(const [slope,expected] of [[-1,200],[0,350],[-4,250],[1,500]]){
      await page.$eval("#axis-slope-value",(el,v)=>{el.value=String(v);el.dispatchEvent(new Event("input",{bubbles:true}));},slope);
      assert.equal(await page.$eval("#axis-slope-value",el=>Number(el.value)),slope);
      assert.match(await page.$eval("#listening-guide",el=>el.textContent),
        new RegExp("500Hz → "+expected+"Hz"),"signed slope geometry should reach shared Rust graph");
    }
    // Information is hidden until requested, available by pointer and keyboard.
    const contextHint=await page.$(".shape-control .info-tip summary");
    assert.ok(contextHint);
    await contextHint.hover();
    assert.equal(await page.$eval(".shape-control .info-tip",el=>el.open),true,
      "mouse hover opens contextual formula help");
    assert.match(await page.$eval(".shape-control .info-body",el=>el.textContent),/反転/);
    await page.mouse.move(2,2);
    assert.equal(await page.$eval(".shape-control .info-tip",el=>el.open),false,
      "pointer leave must dismiss it without another click");
    await contextHint.focus();
    await contextHint.press("Enter");
    assert.equal(await page.$eval(".shape-control .info-tip",el=>el.open),true);
    await contextHint.press("Enter");
    assert.equal(await page.$eval(".shape-control .info-tip",el=>el.open),false);
    assert.equal(await page.$eval("#crusher-bits",el=>el.closest(".fx-item").textContent.includes("量子化")),true);
    assert.equal(await page.$eval("#crusher-hold",el=>el.closest(".fx-item").textContent.includes("打刻速度")),true);
    await page.click("#slope-one");
    assert.equal(await page.$eval("#axis-slope",el=>Number(el.value)),1);
    await page.$eval("#axis-shift-value",el=>{
      el.value=".35";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.equal(await page.$eval("#axis-shift",el=>Number(el.value)),.35);
    await page.click("#axis-zero");
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.value)),0);

    await page.$eval("#curvature",el=>{el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.$eval("#axis-shift",el=>{el.value=".7";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.match(await page.$eval("#axis-explainer",el=>el.textContent),/移動倍率 ×2/);
    assert.doesNotMatch(await page.$eval("#math-axis-note",el=>el.textContent),/準備中|未算出|計算中/);
    assert.match(await page.$eval("#math-axis-note",el=>el.textContent),/→/);
    await page.click("#axis-zero");
    assert.equal(await page.$eval("#axis-shift",el=>Number(el.value)),0);
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.value)),0);
    await page.$eval("#curvature",el=>{el.value="1";el.dispatchEvent(new Event("input",{bubbles:true}));});

    assert.equal(await page.$eval("#math-results",el=>el.querySelectorAll("math").length),5);
    // Independent sine test can run before an audio file has been loaded.
    assert.equal(await page.$eval("#sine-hz",el=>Number(el.value)),440);
    await page.click("#sine-enabled");
    assert.equal(await page.$eval("#sine-enabled",el=>el.checked),true);
    await page.keyboard.down("Alt");
    await page.$eval("#sine-pitch",el=>{el.value="69.5";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.keyboard.up("Alt");
    assert.match(await page.$eval("#sine-hz",el=>el.value),/452\.89/);
    assert.match(await page.$eval("#sine-cent",el=>el.value),/-50|50/);
    await page.click("#sine-enabled");
    await page.$eval("#axis-shift",el=>{el.value=".25";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.match(await page.$eval("#axis-explainer",el=>el.textContent),/Hz/);
    assert.match(await page.$eval("#mini-fundamental",el=>el.textContent),/→/);
    await page.click("#tab-math");
    assert.equal(await page.$eval("#view-math",el=>el.hidden),false);
    await page.$eval("#numerator-range",el=>{
      el.value="-3";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#numerator",el=>el.value),"-3");
    assert.match(await page.$eval("#math-variables",el=>el.textContent),/−|Δ/);
    await page.$eval("#carrier-range",el=>{el.value="1000";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#carrier",el=>Number(el.value)),20000);
    await page.$eval("#carrier-range",el=>{el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#carrier",el=>Number(el.value)),0);
    await page.$eval("#carrier-range",el=>{el.value="592";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.click("#ring-enabled");
    assert.equal(await page.$eval("#fx-wave-preview",el=>el.hidden),false,
      "ring modulation alone must show the shared FX waveform");
    await page.select("#mode","fold-h");
    await page.click("#carrier-link");
    await page.waitForFunction(()=>document.querySelector("#carrier-linked-value").textContent.includes("Hz") &&
      document.querySelector("#carrier").disabled,{timeout:10000});
    const linked1=await page.$eval("#carrier-linked-value",el=>el.textContent);
    await page.$eval("#invert",el=>{el.value=".45";el.dispatchEvent(new Event("input",{bubbles:true}));});
    const linked2=await page.$eval("#carrier-linked-value",el=>el.textContent);
    assert.notEqual(linked1,linked2,"Fold location must change with invert parameter");
    assert.match(await page.$eval("#invert-reference-hz",el=>el.textContent),/Hz/);
    await page.select("#mode","reciprocal");
    assert.match(await page.$eval("#invert-reference-hz",el=>el.textContent),/反転固定点.*Hz/);
    assert.match(await page.$eval("#carrier-linked-value",el=>el.textContent),/連動対象なし/);
    await page.select("#mode","fold-h");
    assert.match(await page.$eval("#curvature-log-formula",el=>el.textContent),/ln/);
    assert.match(await page.$eval("#graph-log-formula",el=>el.textContent),/α=/);

    await page.click("#tab-map");
    // Emulate a Touch PointerEvent at iPhone 390px; verify a lower thumb
    // can be swiped without moving the upper synthesis value or overflow.
    await page.$eval("#reflection-dual",el=>{
      el.scrollIntoView({block:"center"});
      const inner=el.querySelector("[data-dual-inner]");
      const r=inner.getBoundingClientRect(),y=r.y+r.height-10;
      const fire=(type,fraction)=>el.dispatchEvent(new PointerEvent(type,{
        bubbles:true,pointerType:"touch",pointerId:91,isPrimary:true,
        clientX:r.x+fraction*r.width,clientY:y
      }));
      fire("pointerdown",0);fire("pointermove",.58);fire("pointerup",.58);
    });
    assert.ok(Math.abs(Number(await page.$eval("#zero-decay",e=>e.value))-58)<=2);
    assert.equal(await page.$eval("#zero-reflect",e=>e.value),"100");
    const mobileRail=await page.$eval("#reflection-dual",el=>{
      const b=el.getBoundingClientRect(),parent=el.closest(".quick-panel").getBoundingClientRect();
      return {x:b.x,right:b.right,parentRight:parent.right,height:b.height};
    });
    assert.ok(mobileRail.right<=mobileRail.parentRight+2&&mobileRail.height>=30&&mobileRail.height<=32,
      "iOS-sized dual-thumb must fit in controls with a compact 30px track "+JSON.stringify(mobileRail));
    await page.$eval("#zero-decay",el=>{el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#view-map",el=>el.hidden),false);
    await page.click("#settings-open");
    assert.equal(await page.$eval("#settings-dialog",el=>el.open),true);
    assert.match(await page.$eval("#low-frequency-capability-help",el=>el.textContent),
      /入力できる下限.*再現限界|再現限界.*入力できる下限/,
      "the numeric L minimum must be distinguished from demonstrated PCM capability");
    assert.match(await page.$eval("#low-frequency-capability-help",el=>el.textContent),
      /Mix 0%.*原音|原音.*Mix 0%/,
      "unqualified low-frequency output must name an original-audio fallback");
    assert.equal(await page.$eval("#engine-auto",el=>el.checked),false);
    // Graph-negative even WITHOUT raw invert: physical shift -700Hz and
    // target-0 Reflect turn the audible low band into a descending curve.
    // The manual B dropdown must be replaced by the true effective A label.
    await page.click("#settings-reset");
    await page.click("#engine-auto");
    for(const [id,value] of [["low-value","100"],["high-value","500"],
                              ["axis-pivot-value","350"],["axis-shift-value","-2"]]){
      await page.$eval("#"+id,(el,v)=>{
        el.value=v;el.dispatchEvent(new Event("change",{bubbles:true}));
      },value);
    }
    assert.match(await page.$eval("#engine-summary",el=>el.textContent),/^A /);
    assert.match(await page.$eval("#engine-auto-result",el=>el.textContent),/A /);
    assert.equal(await page.$eval("#engine",el=>el.hidden),true);
    assert.equal(await page.$eval("#engine-a-settings",el=>el.hidden),false);
    // 0-Hz policy is now a FRONT-PANEL reflected-amplitude slider; 0%
    // kills the branch, 100% reflects it, and mid settings are translucent.
    assert.equal(await page.$("#zero-mode"),null,"obsolete modal policy select removed");
    assert.equal(await page.$eval("#zero-reflect",el=>el.value),"100");
    const reflectedFull=await page.$eval("#curve",el=>el.toDataURL());
    await page.$eval("#zero-reflect",el=>{
      el.value="50";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.match(await page.$eval("#zero-reflect-status",el=>el.textContent),/50%/);
    const reflectedHalf=await page.$eval("#curve",el=>el.toDataURL());
    assert.notEqual(reflectedFull,reflectedHalf,"reflected trajectory should become translucent at 50%");
    await page.$eval("#zero-reflect",el=>{
      el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.match(await page.$eval("#zero-reflect-status",el=>el.textContent),/合成 0%/);
    assert.match(await page.$eval("#engine-summary",el=>el.textContent),/^B /);
    assert.equal(await page.$eval("#engine-a-settings",el=>el.hidden),true);
    const reflectedKill=await page.$eval("#curve",el=>el.toDataURL());
    assert.notEqual(reflectedHalf,reflectedKill,"zero gain must remove reflected plot entirely");
    await page.$eval("#zero-reflect-value",el=>{
      el.value="100";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.match(await page.$eval("#zero-reflect-status",el=>el.textContent),/合成 100% \/ 反射 0%/);
    assert.equal(await page.$eval("#zero-decay",el=>el.value),"0");
    await page.$eval("#zero-decay",el=>{
      el.value="50";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.match(await page.$eval("#zero-reflect-status",el=>el.textContent),/反射 50%/);
    assert.match(await page.$eval("#zero-reflect-formula",el=>el.textContent),/350Hz/);
    const fadedGraph=await page.$eval("#curve",el=>el.toDataURL());
    assert.notEqual(reflectedFull,fadedGraph,"decay must change the drawn negative-target reflection");
    await page.$eval("#zero-decay",el=>{
      el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#zero-reflect",el=>el.value),"100","falloff must not move the separate synthesis slider");
    assert.match(await page.$eval("#engine-summary",el=>el.textContent),/^A /);
    await page.click("#engine-auto");
    assert.match(await page.$eval("#engine-summary",el=>el.textContent),/^B /);
    assert.equal(await page.$eval("#engine",el=>el.hidden),false);
    // Restore the existing Ring/Rational integration scenario for the next
    // playback tests, without leaking the auto-curve probe into it.
    await page.select("#mode","fold-h");
    for(const id of ["ring-enabled","rational-enabled"]){
      await page.$eval("#"+id,el=>{
        el.checked=true;el.dispatchEvent(new Event("input",{bubbles:true}));
      });
    }
    for(const [id,v] of [["low-value","20"],["high-value","16000"],
                         ["axis-shift-value",".25"],["invert-value","45"]]){
      await page.$eval("#"+id,(el,value)=>{
        el.value=value;el.dispatchEvent(new Event("change",{bubbles:true}));
      },v);
    }

    // Instrument old offline Worker: any attempt while clicking play would be a regression.
    await page.evaluate(()=>{
      window.offlineWorkersCreated=0;
      const NativeWorker=window.Worker;
      window.Worker=function(...args){
        window.offlineWorkersCreated++;
        return new NativeWorker(...args);
      };
    });
    await page.select("#quality","eco");
    await page.click("#settings-done");
    // Simulate iOS file-picker return where audible AudioContext.resume()
    // never resolves. A first upload must still decode and enable play.
    await page.evaluate(()=>{
      window.__originalAudioResume=AudioContext.prototype.resume;
      AudioContext.prototype.resume=function(){return new Promise(()=>{});};
    });
    await (await page.$("#audio-file")).uploadFile(wavPath);
    await page.waitForFunction(()=>!document.querySelector("#play-wet").disabled,{timeout:20000});
    assert.match(await page.$eval("#status",el=>el.textContent),/読み込み完了/);
    await page.evaluate(()=>{
      AudioContext.prototype.resume=window.__originalAudioResume;
      delete window.__originalAudioResume;
    });

    const metadata=await page.$eval("#file-meta",n=>n.textContent);
    assert.match(metadata,/12\.0秒/);
    assert.equal(await page.$eval("#stop",n=>n.disabled),true);

    // U4: compare whole canonical configurations, not rounded input strings.
    assert.equal(await page.$eval("#compare-save-a",el=>el.disabled),false);
    await page.$eval("#graph-log",el=>{el.value="25";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.click("#curve");
    assert.match(await page.$eval("#graph-title",el=>el.textContent),/20kHz/);
    await page.click("#compare-save-a");
    const savedA=await page.evaluate(()=>({
      low:document.querySelector("#low-value").dataset.fwCanonical,
      fundamental:document.querySelector("#fundamental").dataset.fwCanonical,
      move:document.querySelector("#axis-shift").value,
      graphTitle:document.querySelector("#graph-title").textContent,
      graphLog:document.querySelector("#graph-log").value
    }));
    await page.$eval("#axis-shift-value",el=>{
      el.value=".123";el.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await page.$eval("#graph-log",el=>{el.value="75";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.click("#curve");
    assert.match(await page.$eval("#graph-title",el=>el.textContent),/0.001〜20Hz/);
    assert.equal(await page.$eval("#graph-log",el=>el.value),"75",
      "the low graph view must keep the selected logarithmic blend before saving B");
    await page.click("#curve");
    assert.match(await page.$eval("#graph-title",el=>el.textContent),/2kHz/);
    await page.click("#compare-save-b");
    assert.equal(await page.$eval("#compare-load-a",el=>el.disabled),false);
    await page.click("#compare-load-a");
    assert.match(await page.$eval("#comparison-status",el=>el.textContent),/設定Aを復帰/);
    assert.equal(await page.$eval("#low-value",el=>el.dataset.fwCanonical),savedA.low);
    assert.equal(await page.$eval("#fundamental",el=>el.dataset.fwCanonical),savedA.fundamental);
    assert.equal(await page.$eval("#graph-title",el=>el.textContent),savedA.graphTitle,
      "A/B restore must include the saved graph range");
    assert.equal(await page.$eval("#graph-log",el=>el.value),savedA.graphLog,
      "A/B restore must include the chosen graph axis");
    await page.click("#compare-load-b");
    assert.match(await page.$eval("#graph-title",el=>el.textContent),/2kHz/);
    assert.equal(await page.$eval("#graph-log",el=>el.value),"75",
      "B restores its independent logarithmic graph-axis selection");
    assert.equal(await page.$eval("#axis-shift-value",el=>Number(el.value)),.1);
    assert.equal(Number(await page.$eval("#axis-shift-value",el=>el.dataset.fwCanonical)),.123);
    await page.click("#compare-load-a");
    assert.ok(Math.abs(await page.$eval("#axis-shift",el=>Number(el.value))-
      Number(savedA.move))<.051,"restoration leaves one consistent saved processing position");
    assert.equal(await page.$eval("#stop",el=>el.disabled),true,
      "A/B restores while stopped must never silently launch audio");
    const desktopViewport=page.viewport();
    for(const width of [320,390]){
      // This end-to-end page retains a live audio source. The dedicated
      // default-entry Browser test opens fresh mobile contexts and checks
      // coarse-pointer layout; here only the CSS viewport width changes.
      await page.setViewport({width,height:844,deviceScaleFactor:1});
      const geometry=await page.evaluate(()=>{
        const left=document.querySelector(".workspace-left").getBoundingClientRect();
        const right=document.querySelector(".workspace-right").getBoundingClientRect();
        const graph=document.querySelector("#curve").getBoundingClientRect();
        const buttons=[...document.querySelectorAll(".comparison-actions button")].map(el=>{
          const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
          return {width:r.width,height:r.height,reachable:hit===el||el.contains(hit)};
        });
        return {sourceBottom:left.bottom,graphPanelTop:right.top,graphLeft:graph.left,
          graphRight:graph.right,graphW:graph.width,graphH:graph.height,
          overflow:document.documentElement.scrollWidth>innerWidth,
          buttons};
      });
      assert.ok(geometry.sourceBottom<=geometry.graphPanelTop+1&&
        geometry.graphW>=width*.5&&geometry.graphLeft>=0&&geometry.graphRight<=width+1&&
        Math.abs(geometry.graphW-geometry.graphH)<2&&!geometry.overflow,
        "A/B compare must retain the source-first layout and a responsive square graph at "+width+": "+JSON.stringify(geometry));
      assert.ok(geometry.buttons.every(v=>v.height>=40&&v.reachable),
        "A/B actual touch hit targets at "+width+": "+JSON.stringify(geometry));
    }
    await page.setViewport(desktopViewport);
    assert.match(await page.$eval("#file-meta",el=>el.textContent),/12\.0秒/,
      "mobile-width layout checks must retain the loaded real WAV source");

    // U5: short real WAV render belongs to one source+DSP+Wet configuration.
    // Prepare exactly-zero u before rendering: pressing zero again later
    // must not falsely invalidate the generated DSP-owned WAV.
    await page.$eval("#axis-shift-value",el=>{
      el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.click("#export-toggle");
    assert.equal(await page.$eval(".offline-tool",el=>el.open),true,
      "Source → WAV action must expand the offline tool directly");
    const exportFocus=await page.evaluate(()=>({
      activeId:document.activeElement?.id||"",
      activeTag:document.activeElement?.tagName||"",
      renderDisabled:document.querySelector("#render").disabled,
      summaryFocused:document.activeElement===document.querySelector(".offline-tool summary"),
      sourceReady:Boolean(document.querySelector("#file-meta").textContent),
      offlineOpen:document.querySelector(".offline-tool").open
    }));
    assert.equal(exportFocus.summaryFocused,true,
      "The nearby real export disclosure should retain focus when it opens: "+JSON.stringify(exportFocus));
    await page.click("#render");
    await page.waitForFunction(()=>!document.querySelector("#download").disabled,
      {timeout:45000});
    assert.equal(await page.$eval("#progress",el=>Number(el.value)),100);
    // #297: merely focusing and confirming a coordinate input is not a
    // DSP change. WAV ownership is source+canonical settings, not DOM events.
    await page.select("#axis-shift-unit","coordinate");
    await page.$eval("#axis-shift-value",el=>{
      el.focus();
      el.dispatchEvent(new Event("input",{bubbles:true}));
      el.dispatchEvent(new Event("change",{bubbles:true}));
      el.blur();
    });
    assert.equal(await page.$eval("#download",el=>el.disabled),false,
      "no-op coordinate input/change/blur must preserve frozen WAV");
    // Changing only notation of u and reconfirming the same projection is
    // likewise a non-DSP action, including a signed 0 reference coordinate.
    await page.select("#axis-shift-unit","percent");
    await page.$eval("#axis-shift-value",el=>{
      el.focus();
      el.dispatchEvent(new Event("input",{bubbles:true}));
      el.dispatchEvent(new Event("change",{bubbles:true}));
      el.blur();
    });
    assert.equal(await page.$eval("#download",el=>el.disabled),false,
      "unchanged percent view must not reapply an already-exported value");
    await page.$eval("#axis-zero",el=>el.click());
    assert.equal(await page.$eval("#download",el=>el.disabled),false,
      "zero action when u is already zero must retain frozen WAV");
    // The remainder of this existing end-to-end test expects raw u
    // (not a percent presentation) after A/B restores.
    await page.select("#axis-shift-unit","coordinate");
    await page.$eval("#wet",el=>{
      el.value=".8";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#download",el=>el.disabled),false,
      "Mix is a download-time blend; old processed channels remain reusable");
    await page.$eval("#axis-shift",el=>{
      el.value=".15";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#download",el=>el.disabled),true,
      "DSP control change must invalidate completed frozen WAV");
    await page.$eval("#wet",el=>{el.value="1";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.$eval("#axis-shift",el=>{el.value=".25";el.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.$eval(".offline-tool",el=>el.open=false);
    // The existing real-time regression measures workers created DURING
    // playback, not the deliberate U5 export job already completed.
    await page.evaluate(()=>{window.offlineWorkersCreated=0;});

    // AUD-05: the independent original player has no DSP feedback tracker.
    // Reset must neither throw TypeError nor interrupt original transport.
    const resetPage=await browser.newPage();
    const resetErrors=[];
    resetPage.on("pageerror",e=>resetErrors.push(e.message));
    await resetPage.goto("http://127.0.0.1:8765/index.html?legacy_lab=1");
    await resetPage.waitForFunction(()=>document.documentElement.dataset.fwBoot==="ready",{timeout:15000});
    await (await resetPage.$("#audio-file")).uploadFile(wavPath);
    await resetPage.waitForFunction(()=>!document.querySelector("#play-dry").disabled,{timeout:20000});
    await resetPage.click("#play-dry");
    await resetPage.waitForFunction(()=>!document.querySelector("#stop").disabled&&
      document.querySelector("#rt-indicator").textContent.includes("原音再生中"),{timeout:15000});
    assert.equal(await resetPage.$eval("#harmonic-apply-evidence",el=>el.dataset.phase),"dry",
      "Original audio must not look like acknowledged processed playback near the graph");
    await resetPage.click("#settings-open");
    await resetPage.click("#settings-reset");
    assert.equal(resetErrors.length,0,
      "Settings Reset while original-only transport is active must not access absent DSP feedback: "+
      resetErrors.join("; "));
    assert.match(await resetPage.$eval("#status",el=>el.textContent),/初期値.*原音は再生中/);
    assert.equal(await resetPage.$eval("#stop",el=>el.disabled),false);
    await resetPage.close();

    // AUD-06: old HTMLMediaElement.play() can reject AFTER a new Dry player
    // has attached a new MediaStream. Only the current player owns srcObject.
    const bridgePage=await browser.newPage();
    const bridgeErrors=[];
    bridgePage.on("pageerror",e=>bridgeErrors.push(e.message));
    await bridgePage.goto("http://127.0.0.1:8765/index.html?legacy_lab=1");
    await bridgePage.waitForFunction(()=>document.documentElement.dataset.fwBoot==="ready",
      {timeout:15000});
    await (await bridgePage.$("#audio-file")).uploadFile(wavPath);
    await bridgePage.waitForFunction(()=>!document.querySelector("#play-dry").disabled,
      {timeout:20000});
    await bridgePage.evaluate(()=>{
      const el=document.querySelector("#background-output");
      window.__bridgePlayCalls=0;
      window.__rejectOldBridge=null;
      el.play=function(){
        window.__bridgePlayCalls++;
        if(window.__bridgePlayCalls===1)
          return new Promise((_,reject)=>{
            window.__rejectOldBridge=()=>reject(Error("delayed stale bridge rejection"));
          });
        return Promise.resolve();
      };
    });
    await bridgePage.click("#play-dry");
    await bridgePage.waitForFunction(()=>typeof window.__rejectOldBridge==="function",
      {timeout:10000});
    await bridgePage.click("#stop");
    await bridgePage.click("#play-dry");
    await bridgePage.waitForFunction(()=>
      window.__bridgePlayCalls===2 &&
      !!document.querySelector("#background-output").srcObject &&
      !document.querySelector("#stop").disabled,{timeout:10000});
    await bridgePage.evaluate(()=>{
      window.__currentBridgeStream=document.querySelector("#background-output").srcObject;
      window.__rejectOldBridge();
    });
    await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(await bridgePage.evaluate(()=>
      document.querySelector("#background-output").srcObject===window.__currentBridgeStream
    ),true,"late old bridge rejection must not detach the current player");
    assert.equal(await bridgePage.$eval("#stop",el=>el.disabled),false);
    assert.deepEqual(bridgeErrors,[]);
    await bridgePage.close();

    // AUD-03: a stale wet request waiting on worklet module registration
    // must not start or replace a newer decoded file's original playback.
    // This deliberately holds the *first* audio-worklet module load.
    const replacementPath=path.join(temp,"replacement.wav");
    await writeFile(replacementPath,sineWav(3));
    await page.evaluate(()=>{
      const proto=AudioWorklet.prototype;
      const original=proto.addModule;
      window.__auditWorkletProto=proto;
      window.__auditAddModule=original;
      window.__auditModuleRelease=null;
      let held=false;
      proto.addModule=function(...args){
        if(held)return original.apply(this,args);
        held=true;
        return new Promise((resolve,reject)=>{
          window.__auditModuleRelease=()=>{
            original.apply(this,args).then(resolve,reject);
          };
        });
      };
    });
    await page.click("#play-wet");
    await page.waitForFunction(()=>typeof window.__auditModuleRelease==="function",
      {timeout:10000});
    await (await page.$("#audio-file")).uploadFile(replacementPath);
    await page.waitForFunction(()=>
      document.querySelector("#file-meta").textContent.includes("replacement.wav") &&
      !document.querySelector("#play-dry").disabled,
      {timeout:20000});
    await page.evaluate(()=>{
      window.__auditDryClicked=0;
      document.querySelector("#play-dry").addEventListener("click",
        ()=>window.__auditDryClicked++,{capture:true,once:true});
    });
    await page.click("#play-dry");
    await page.waitForFunction(()=>
      document.querySelector("#rt-indicator").textContent.includes("原音再生中") &&
      !document.querySelector("#stop").disabled,{timeout:12000}).catch(async error=>{
      const evidence=await page.evaluate(()=>({
        indicator:document.querySelector("#rt-indicator")?.textContent,
        status:document.querySelector("#status")?.textContent,
        statusKind:document.querySelector("#status")?.dataset.kind,
        meta:document.querySelector("#file-meta")?.textContent,
        dryDisabled:document.querySelector("#play-dry")?.disabled,
        dryClickReceived:window.__auditDryClicked,
        wetDisabled:document.querySelector("#play-wet")?.disabled,
        stopDisabled:document.querySelector("#stop")?.disabled,
        workletLoadPending:typeof window.__auditModuleRelease==="function",
        audioContexts:Array.from(document.querySelectorAll("audio")).map(a=>({
          paused:a.paused,hasStream:!!a.srcObject
        })),
        boot:document.documentElement.dataset.fwBoot
      })).catch(e=>({diagnosticError:e.message}));
      throw Error("Stale-Wet→new-Dry state: "+JSON.stringify(evidence)+" | "+error.message);
    });
    assert.equal(await page.evaluate(()=>window.__auditDryClicked),1,
      "a click must actually reach the enabled original-audio button");
    await page.evaluate(()=>window.__auditModuleRelease());
    await new Promise(resolve=>setTimeout(resolve,250));
    assert.match(await page.$eval("#rt-indicator",el=>el.textContent),/原音再生中/,
      "late first wet startup must not take over a newer source/player");
    assert.equal(await page.$eval("#stop",el=>el.disabled),false);
    await page.click("#stop");
    await page.evaluate(()=>{
      window.__auditWorkletProto.addModule=window.__auditAddModule;
      delete window.__auditModuleRelease;
      delete window.__auditAddModule;
      delete window.__auditWorkletProto;
    });
    await (await page.$("#audio-file")).uploadFile(wavPath);
    await page.waitForFunction(()=>
      document.querySelector("#file-meta").textContent===
        "twelve.wav · 12.0秒 · 16000Hz · 1ch" &&
      document.querySelector("#duration").textContent==="0:12.0" &&
      document.querySelector("#status").textContent.includes("読み込み完了。再生できます。") &&
      !document.querySelector("#play-dry").disabled,
      {timeout:25000});
    assert.equal(await page.$eval("#stop",n=>n.disabled),true,
      "completed file replacement should leave playback stopped");

    // A16: stopped→original audio must bypass invalid wet DSP settings.
    // Count real AudioWorklet constructions so that accidentally starting
    // a neutral/bogus DSP is not mistaken for independent original playback.
    await page.evaluate(()=>{
      const Native=window.AudioWorkletNode;
      window.__dryWorkletCount=0;
      window.AudioWorkletNode=class extends Native{
        constructor(...args){super(...args);window.__dryWorkletCount++;}
      };
    });
    await page.$eval("#fundamental",el=>{
      el.value="100000";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    // Instrument only this direct original-buffer launch. A source start and
    // an advancing AudioContext clock are separate from a repainting timer.
    await page.evaluate(()=>{
      // Select the context that owns the *newly started* source, not a
      // separate closed context from other operations on this same page.
      for(const ctx of window.__originalPlaybackAuditContexts??[])
        ctx.__auditSourceStarts.length=0;
    });
    // A second tab was opened and closed above; keep this transport check in
    // the foreground so Chrome's hidden-page media pause policy is irrelevant.
    await page.bringToFront();
    await page.evaluate(()=>{
      window.__timelineEvents=[];
      const record=(type,details={})=>window.__timelineEvents.push({
        type,time:performance.now(),visibility:document.visibilityState,
        mediaSession:navigator.mediaSession?.playbackState??"unavailable",
        stopDisabled:document.querySelector("#stop")?.disabled,
        ...details
      });
      document.addEventListener("visibilitychange",()=>record("visibilitychange"));
      window.addEventListener("pagehide",event=>record("pagehide",{persisted:event.persisted}));
      window.addEventListener("pageshow",event=>record("pageshow",{persisted:event.persisted}));
      const output=document.querySelector("#background-output");
      for(const type of ["pause","playing","waiting","stalled","error"])
        output.addEventListener(type,()=>record("media-"+type,{
          paused:output.paused,readyState:output.readyState,hasStream:Boolean(output.srcObject)
        }));
    });
    await page.click("#play-dry");
    await page.waitForFunction(()=>
      !document.querySelector("#stop").disabled&&
      document.querySelector("#rt-indicator").textContent.includes("原音再生中"),
      {timeout:12000});
    assert.equal(await page.evaluate(()=>window.__dryWorkletCount),0,
      "original-audio transport must not instantiate a wet AudioWorklet");

    const timeline=[];
    const observationStarted=Date.now();
    while(Date.now()-observationStarted<1800){
      const snapshot=await page.evaluate(()=>{
        const contexts=window.__originalPlaybackAuditContexts??[];
        const owner=[...contexts].reverse().find(ctx=>ctx.__auditSourceStarts.length>0);
        return {
          uiTime:document.querySelector("#elapsed")?.textContent??"",
          uiSeconds:Number(document.querySelector("#elapsed")?.textContent?.split(":")[1]??0),
          audioTime:owner?.currentTime??null,
          audioState:owner?.state??"missing",
          visibility:document.visibilityState,
          mediaPlaybackState:navigator.mediaSession?.playbackState??"unavailable",
          starts:owner?.__auditSourceStarts??[],
          trackedContexts:contexts.length,
          otherContexts:contexts.filter(ctx=>ctx!==owner).map(ctx=>({time:ctx.currentTime,state:ctx.state,starts:ctx.__auditSourceStarts.length})),
          indicator:document.querySelector("#rt-indicator")?.textContent??"",
        };
      });
      timeline.push(snapshot);
      await new Promise(resolve=>setTimeout(resolve,140));
    }
    const firstAudio=timeline[0],lastAudio=timeline.at(-1);
    const diagnostic=await page.evaluate(()=>({
      fileMeta:document.querySelector("#file-meta")?.textContent??"",
      duration:document.querySelector("#duration")?.textContent??"",
      indicator:document.querySelector("#rt-indicator")?.textContent??"",
      stopDisabled:document.querySelector("#stop")?.disabled,
      events:window.__timelineEvents??[]
    }));
    const evidence=JSON.stringify({first:firstAudio,last:lastAudio,samples:timeline.length,diagnostic});
    assert.equal(diagnostic.events.some(event=>event.type==="source-stop"),false,
      "looping original-audio source must not receive stop() during observation: "+evidence);
    assert.ok(lastAudio.starts.some(source=>source.duration===12&&source.length===192000&&
      source.sampleRate===16000),
      "direct original-audio buffer must use the fully committed 12-second WAV: "+evidence);
    assert.equal(lastAudio.audioState,"running",
      "direct original-audio context must remain active: "+evidence);
    assert.ok(Number.isFinite(lastAudio.audioTime) &&
      lastAudio.audioTime-firstAudio.audioTime>.2,
      "independent AudioContext clock must advance: "+evidence);
    assert.ok(lastAudio.uiSeconds>.1,
      "displayed original-audio timeline must follow an advancing clock: "+evidence);
    await page.click("#play-wet");
    assert.match(await page.$eval("#status",el=>el.textContent),/原音再生を継続中.*変換設定は未反映/,
      "rejected wet switch must preserve original playback");
    assert.equal(await page.$eval("#stop",el=>el.disabled),false);
    assert.equal(await page.evaluate(()=>window.__dryWorkletCount),0);
    await page.$eval("#fundamental",el=>{
      el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.click("#play-wet");
    await page.waitForFunction(()=>
      document.querySelector("#rt-indicator").textContent.includes("稼働中")&&
      !document.querySelector("#stop").disabled,{timeout:25000});
    assert.match(await page.$eval("#harmonic-apply-evidence",el=>el.textContent),
      /DSP初期設定|DSPが最新設定/, "Wet entry must disclose DSP acceptance without claiming spectrum measurements");
    // Mix is a local gain, not a revisioned DSP parameter. A fully Dry
    // audition must immediately say original-only without inventing an ACK.
    await page.$eval("#wet",el=>{
      el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#harmonic-apply-evidence",el=>el.dataset.phase),"dry");
    await page.$eval("#wet",el=>{
      el.value="1";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const ackBeforeWet=await page.$eval("#rt-indicator",el=>el.dataset.appliedRevision);
    await page.$eval("#wet-value",el=>{
      el.value="12.345";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const wetLive=await page.$eval("#wet-value",el=>Number(el.dataset.fwCanonical));
    assert.ok(Math.abs(wetLive-.12345)<1e-12,
      "Live gain typed 12.345% must remain exact across slider presentation");
    assert.equal(await page.$eval("#rt-indicator",el=>el.dataset.appliedRevision),ackBeforeWet,
      "Gain-only edits must not masquerade as new Rust DSP revision ACK");
    await page.$eval("#wet",el=>{
      el.value="1";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#wet-value",el=>Number(el.dataset.fwCanonical)),1);
    // Use a genuine Rust parameter change for the request/ACK test.
    const previousShift=await page.$eval("#axis-shift",el=>el.value);
    await page.$eval("#axis-shift",el=>{
      el.value=el.value==="0.3"?"0.4":"0.3";
      el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.waitForFunction(()=>document.querySelector("#harmonic-apply-evidence")?.dataset.phase==="applied",
      {timeout:12000});
    const auditionAck=await page.$eval("#harmonic-apply-evidence",el=>({
      text:el.textContent,title:el.title,height:el.getBoundingClientRect().height
    }));
    assert.match(auditionAck.text,/最新設定を受理.*実音の測定ではありません/);
    assert.match(auditionAck.title,/DSP ACK #[1-9]/);
    assert.ok(auditionAck.height<=18,"Local feedback must not reflow the graph");
    await page.$eval("#axis-shift",(el,value)=>{
      el.value=value;el.dispatchEvent(new Event("input",{bubbles:true}));
    },previousShift);
    await page.waitForFunction(()=>document.querySelector("#harmonic-apply-evidence")?.dataset.phase==="applied",
      {timeout:12000});
    assert.ok(await page.evaluate(()=>window.__dryWorkletCount)>=1,
      "a valid wet switch must initialize the real Rust/WASM AudioWorklet");
    await page.click("#stop");

    await page.click("#play-wet");
    try{
      await page.waitForFunction(()=>document.querySelector("#rt-indicator").textContent.includes("稼働中")&&
        !document.querySelector("#stop").disabled,{timeout:25000});
    }catch(e){
      const snapshot=await page.evaluate(()=>({
        status:document.querySelector("#status").textContent,
        indicator:document.querySelector("#rt-indicator").textContent,
        buttons:[document.querySelector("#play-wet").disabled,document.querySelector("#stop").disabled],
        diag:window.__warpDebug?.()
      }));
      throw Error("AudioWorklet startup: "+JSON.stringify(snapshot)+"; page errors: "+errors.join("; ")+"; "+e.message);
    }
    // U4 live contract: A/B compare is not marked reflected until the
    // current real AudioWorklet acknowledges the newest complete snapshot.
    await page.click("#compare-save-a");
    const savedMove=await page.$eval("#axis-shift",el=>el.value);
    await page.$eval("#axis-shift",el=>{
      el.value=el.value===".55"?".65":".55";
      el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.click("#compare-save-b");
    await page.click("#compare-load-a");
    await page.waitForFunction(()=>document.querySelector("#comparison-status").dataset.phase==="applied",
      {timeout:15000});
    assert.match(await page.$eval("#comparison-status",el=>el.textContent),/設定A.*DSP最新設定の受理/);
    assert.ok(Math.abs(Number(await page.$eval("#axis-shift-value",el=>el.value))-Number(savedMove))<.06);
    await page.click("#compare-load-b");
    await page.waitForFunction(()=>document.querySelector("#comparison-status").dataset.phase==="applied",
      {timeout:15000});
    assert.ok(Math.abs(Number(await page.$eval("#axis-shift-value",el=>el.value))-.55)<.11||
      Math.abs(Number(await page.$eval("#axis-shift-value",el=>el.value))-.65)<.11);
    await page.click("#compare-load-a");
    await page.waitForFunction(()=>document.querySelector("#comparison-status").dataset.phase==="applied",
      {timeout:15000});
    assert.equal(await page.$eval("#stop",el=>el.disabled),false,
      "Live comparison must retain the chosen source and transport mode");

    // #321: 0.001Hz source F remains exact in the effective DSP request;
    // no hidden conversion to an arbitrary 1Hz reference is allowed.
    // The status panel stays in normal flow unless the user explicitly drags
    // it. Its changing text must not move the transport controls.
    const priorButtons=await page.$eval("#play-wet",node=>{
      const r=node.getBoundingClientRect();
      return {x:r.x,y:r.y,width:r.width,height:r.height};
    });
    const priorAck=await page.$eval("#rt-indicator",el=>
      Number(el.dataset.appliedRevision||0));
    await page.$eval("#fundamental",el=>{
      el.value="0.001";
      el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.waitForFunction(rev=>
      Number(document.querySelector("#rt-indicator").dataset.appliedRevision||0)>rev
      &&!document.querySelector("#status").textContent.includes("1 Hz"),{
        timeout:16000
      },priorAck);
    assert.equal(await page.$eval("#fundamental",el=>Number(el.value)),.001,
      "sub-Hz theoretical control must remain untouched");
    assert.match(await page.$eval("#rt-indicator",el=>el.textContent),/稼働中/);
    assert.equal(await page.$eval("#stop",el=>el.disabled),false);
    assert.equal(await page.$eval("#runtime-hud",el=>
      getComputedStyle(el).position),"static");
    const afterButtons=await page.$eval("#play-wet",node=>{
      const r=node.getBoundingClientRect();
      return {x:r.x,y:r.y,width:r.width,height:r.height};
    });
    assert.deepEqual(afterButtons,priorButtons,
      "floating parameter/status text must not resize or shift transport controls");
    const subHzAck=await page.$eval("#rt-indicator",el=>
      Number(el.dataset.appliedRevision||0));
    await page.$eval("#fundamental",el=>{
      el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.waitForFunction(rev=>
      Number(document.querySelector("#rt-indicator").dataset.appliedRevision||0)>rev,{
        timeout:16000
      },subHzAck);
    const before=await page.$eval("#elapsed",n=>n.textContent);
    // Dragging the actual reflected-rate thumb during live AudioWorklet
    // playback must go through the SAME Rust setter as the old range.
    await dragDual("reflection-dual",1,0,.36);
    assert.ok(Math.abs(Number(await page.$eval("#zero-decay",n=>n.value))-36)<=2);
    await page.waitForFunction(()=>document.querySelector("#rt-indicator").textContent.includes("操作反映済み"),{
      timeout:15000
    });
    await page.$eval("#zero-decay",n=>{n.value="0";n.dispatchEvent(new Event("input",{bubbles:true}));});
    await page.waitForFunction(()=>document.querySelector("#rt-indicator").textContent.includes("操作反映済み"),{
      timeout:15000
    });

    await page.$eval("#invert",node=>{
      node.value=".42";node.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.waitForFunction(()=>document.querySelector("#rt-indicator").textContent.includes("操作反映済み"),
      {timeout:15000});
    // Live stream must not silently accept theoretical out-of-Rust F values,
    // even with rational mode OFF. Keep the chosen F, reject the audio update,
    // then recover to the same real AudioWorklet via valid settings + ACK.
    await page.$eval("#rational-enabled",el=>{
      el.checked=false;el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.$eval("#fundamental",el=>{
      el.value="100000";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    assert.equal(await page.$eval("#fundamental",el=>Number(el.value)),100000,
      "future oversampling F remains theoretical rather than secretly clamped");
    assert.match(await page.$eval("#status",el=>el.textContent),
      /音声処理へ未反映.*20,000Hz/,
      "unsupported active Rust settings must surface their actual boundary");
    assert.match(await page.$eval("#rt-indicator",el=>el.textContent),/設定未反映/,
      "preflight must not leave an apparently applied DSP value");
    // A14: real 128-frame Rust/WASM worklet emits stats every ~0.43s.
    // Telemetry must remain visible without hiding persistent rejection.
    await page.waitForFunction(()=>document.querySelector("#rt-telemetry").textContent.includes("ms/block"),
      {timeout:15000});
    assert.match(await page.$eval("#signal-diagnostic",el=>el.title),/DSP処理の直近 .* 秒.*RMS/,
      "meter explicitly reports its recent observation window");
    await new Promise(resolve=>setTimeout(resolve,900));
    assert.match(await page.$eval("#rt-indicator",el=>el.textContent),/設定未反映/,
      "periodic real worklet stats must not overwrite a rejected edit");
    assert.match(await page.$eval("#status",el=>el.textContent),/音声処理へ未反映/,
      "unapplied setting remains explicit until a newer valid ACK");
    // The unsupported *theoretical* configuration may be saved, but cannot
    // later displace a valid live Wet stream when selected for playback.
    await page.click("#compare-save-b");
    assert.match(await page.$eval("#comparison-status",el=>el.textContent),/設定Bを記録/);
    await page.$eval("#fundamental",el=>{
      el.value="350";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.waitForFunction(()=>
      document.querySelector("#rt-indicator").textContent.includes("操作反映済み"),
      {timeout:15000});
    await page.click("#compare-load-b");
    assert.match(await page.$eval("#comparison-status",el=>el.textContent),/切替不可/);
    assert.equal(await page.$eval("#fundamental",el=>Number(el.dataset.fwCanonical)),350,
      "Rejected B must not rewrite current full-precision canonical F");
    assert.equal(await page.$eval("#stop",el=>el.disabled),false,
      "Rejected B must preserve existing original audio and Wet stream");
    await page.$eval("#rational-enabled",el=>{
      el.checked=true;el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.waitForFunction(()=>
      document.querySelector("#rt-indicator").textContent.includes("操作反映済み"),
      {timeout:15000});
    // Switch actual Rust DSP engines via the discoverable SETTINGS dialog.
    assert.equal(await page.$eval("#rational-enabled",el=>el.closest("label")?.parentElement?.id),
      "virtual-root-workbench");
    assert.equal(await page.$eval("#virtual-root-workbench",el=>
      Boolean(el.querySelector("#harmonic-placement-details"))),false);
    await page.click("#rational-enabled");
    await page.click("#settings-open");
    // Ring and rational layout are *effects*, not synthesis engines.
    assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll("#engine option:not(:disabled)")).map(n=>n.value)),["0","1"]);
    assert.match(await page.$eval("#engine-description",el=>el.textContent),/Ring Mod/);
    await page.waitForFunction(()=>document.querySelector("#rt-indicator").textContent.includes("操作反映済み"),{timeout:25000});
    await page.select("#engine","0");
    assert.equal(await page.$eval("#engine-a-settings",el=>el.hidden),false);
    assert.equal(await page.$$eval("#a-min, #a-min-value, #a-min-unit",els=>els.length),0,
      "Engine A has no separate extraction-floor control");
    await page.$eval("#low-value",el=>{el.value="12.345";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#low-value",el=>Number(el.dataset.fwCanonical)),12.345,
      "Engine A shares the exact typed common L");
    await page.$eval("#a-band",el=>{el.value="6";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#a-band-value",el=>Number(el.value)),6);
    await page.$eval("#a-quality",el=>{el.value="80";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#a-quality-value",el=>Number(el.value)),80);
    assert.match(await page.$eval("#a-quality-info",el=>el.textContent),/最大ピーク.*本/);
    try {
      await page.waitForFunction(()=>/操作反映済み|稼働中/.test(
        document.querySelector("#rt-indicator").textContent),{timeout:25000});
    }catch(error){
      const snapshot=await page.evaluate(()=>({
        indicator:document.querySelector("#rt-indicator").textContent,
        status:document.querySelector("#status").textContent,
        quality:document.querySelector("#a-quality").value,
        engine:document.querySelector("#engine").value,
        debug:window.__warpDebug?.()
      }));
      throw Error("A quality slider AudioWorklet: "+JSON.stringify(snapshot)+" / "+error.message);
    }

    await page.$eval("#a-reverb",el=>{el.value="35";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#a-reverb-value",el=>el.value),"35");
    await page.select("#engine","1");
    assert.equal(await page.$eval("#engine-a-settings",el=>el.hidden),true);
    await page.waitForFunction(()=>document.querySelector("#rt-indicator").textContent.includes("稼働中"),{timeout:25000});
    await page.select("#engine","0");
    await page.waitForFunction(()=>document.querySelector("#rt-indicator").textContent.includes("稼働中"),{timeout:25000});
    await page.select("#overlap","8");
    await page.waitForFunction(()=>document.querySelector("#rt-indicator").textContent.includes("稼働中"),{timeout:25000});
    await page.select("#mode","fold-l");
    await page.select("#outside","kill");
    await page.click("#settings-done");
    assert.equal(await page.$eval("#settings-dialog",el=>el.open),false);
    await page.$eval("#low",n=>{n.value="250";n.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#stop",n=>n.disabled),false);
    const canvas=await page.$("#wave");
    const rect=await canvas.boundingBox();
    assert.ok(rect?.width>100);
    await page.mouse.click(rect.x+rect.width*.62,rect.y+rect.height/2);
    await page.waitForFunction(()=>parseFloat(document.querySelector("#elapsed").textContent.split(":")[1])>6,
      {timeout:10000});
    const cursor=await page.$eval("#playhead",n=>parseFloat(n.style.left));
    assert.ok(cursor>50&&cursor<76,"seek playhead "+cursor);
    assert.equal(await page.$eval("#stop",n=>n.disabled),false);
    assert.equal(await page.evaluate(()=>window.offlineWorkersCreated),0,
      "whole-track offline Worker created during real-time playback");
    assert.deepEqual(errors,[]);
    await page.click("#stop");
    assert.equal(await page.$eval("#stop",n=>n.disabled),true);
    // Check mobile layout without overriding current application state.
    await page.setViewport({width:390,height:844,deviceScaleFactor:1,isMobile:true,hasTouch:true});
    await page.waitForFunction(()=>document.querySelector("#curve").width===document.querySelector("#curve").height);
    await page.evaluate(async()=>{
      document.querySelector("#axis-shift").scrollIntoView({block:"center",inline:"nearest"});
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    const layout=await page.evaluate(()=>({
      overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,
      settingsRect:((r)=>({x:r.x,width:r.width,right:r.right}))(document.querySelector("#settings-open").getBoundingClientRect()),
      curve:((r)=>({x:r.x,width:r.width,right:r.right}))(document.querySelector("#curve").getBoundingClientRect()),
      axis:((r)=>({x:r.x,width:r.width,left:r.left,right:r.right,top:r.top,bottom:r.bottom}))(document.querySelector("#axis-shift").getBoundingClientRect()),
      graphVisible:(()=>{const r=document.querySelector("#curve").getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})(),
      axisVisible:(()=>{const r=document.querySelector("#axis-shift").getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})(),
      overlap:(()=>{const a=document.querySelector("#axis-shift").getBoundingClientRect(),g=document.querySelector("#curve").getBoundingClientRect();return a.top<g.bottom&&a.bottom>g.top&&a.left<g.right&&a.right>g.left})(),
      graphHit:(()=>{const g=document.querySelector("#curve"),r=g.getBoundingClientRect();return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===g})(),
      axisHit:(()=>{const a=document.querySelector("#axis-shift"),r=a.getBoundingClientRect();return document.elementFromPoint(r.left+r.width*.75,r.top+r.height/2)===a})(),

      viewHidden:document.querySelector("#view-map").hidden,
      tabState:document.querySelector("#tab-map").getAttribute("aria-selected"),
      canvasSize:[document.querySelector("#curve").width,document.querySelector("#curve").height]
    }));
    assert.ok(layout.overflow<=2,"Mobile horizontal overflow "+layout.overflow);
    assert.ok(layout.curve.width>=195&&layout.curve.x>=0&&layout.curve.right<=391,
      "Mobile graph must remain large enough to inspect "+JSON.stringify(layout));
    assert.ok(layout.graphVisible&&layout.axisVisible&&!layout.overlap&&layout.graphHit&&layout.axisHit,
      "Mobile graph and active rail must remain simultaneously visible and reachable "+JSON.stringify(layout));
    assert.ok(layout.settingsRect.right<=390);
    // Contextual help must remain on-screen when opened in the narrow graph column.
    await page.click(".graph-scale .info-tip summary");
    const popoverBounds=await page.$eval(".graph-scale .info-body",el=>{
      const r=el.getBoundingClientRect();
      return {left:r.left,right:r.right,width:r.width,screen:document.documentElement.clientWidth};
    });
    assert.ok(popoverBounds.left>=-1 && popoverBounds.right<=popoverBounds.screen+1,
      "mobile help panel escaped viewport "+JSON.stringify(popoverBounds));
    await page.click(".graph-scale .info-tip summary");
    assert.ok(layout.curve.width>=195,"Mobile help layout must preserve the responsive graph "+JSON.stringify(layout));
    assert.equal(await page.$eval("#view-map",el=>el.hidden),false);
    assert.match(await page.$eval("#mini-harmonics",el=>el.textContent),/3：/);
    await page.click("#settings-open");
    const modalScroll=await page.evaluate(()=>{
      const body=document.querySelector(".settings-body");
      const overflow=body.scrollHeight-body.clientHeight;
      body.scrollTop=body.scrollHeight;
      return {overflow,top:body.scrollTop};
    });
    assert.ok(modalScroll.overflow>30&&modalScroll.top>30,"settings must scroll on small displays: "+JSON.stringify(modalScroll));
    await page.select("#harmonic-count","12");
    await page.click("#settings-done");
    await page.click("#crusher-enabled");
    assert.equal(await page.$eval("#fx-wave-preview",el=>el.hidden),false,
      "bitcrusher on must show a source/processed waveform");
    await page.$eval("#crusher-bits",el=>{el.value="3";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#crusher-bits-value",el=>el.value),"3");
    const crusherMin=await page.$eval("#crusher-hold",el=>el.min);
    const crusherMax=await page.$eval("#crusher-hold",el=>el.max);
    assert.equal(crusherMin,"0");
    assert.equal(crusherMax,"1000");
    await page.$eval("#crusher-hold",el=>{el.value="0";el.dispatchEvent(new Event("input",{bubbles:true}));});
    const slow=Number(await page.$eval("#crusher-hold-value",el=>el.value));
    assert.equal(slow,0,"leftmost update frequency must reach exactly 0Hz");
    assert.match(await page.$eval("#crusher-rate-explainer",el=>el.textContent),/0 Hz.*更新停止/);
    assert.equal(await page.$eval("#curve",el=>el.dataset.crusherSpectrum),"dc-frozen");
    assert.equal(await page.$eval("#curve",el=>Number(el.dataset.crusherUpdateHz)),0);
    await page.$eval("#crusher-hold",el=>{el.value="1000";el.dispatchEvent(new Event("input",{bubbles:true}));});
    const fast=Number(await page.$eval("#crusher-hold-value",el=>el.value));
    assert.ok(fast>slow*20,"crusher Hz slider must INCREASE toward the right");
    assert.match(await page.$eval("#crusher-rate-explainer",el=>el.textContent),/実効.*Hz/);
    const shape=await page.$eval("#crusher-preview",el=>({w:el.width,h:el.height}));
    assert.ok(shape.w>180&&shape.h>=80,"crusher visual must render at mobile size");
    await page.$eval("#crusher-hold",el=>{el.value="600";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.$eval("#crusher-alias-legend",el=>el.hidden),false);
    assert.equal(await page.$eval("#curve",el=>el.dataset.crusherSpectrum),
      "linear-zoh-images-before-quantizer");
    const info=await page.$eval("#curve",el=>({
      rate:Number(el.dataset.crusherUpdateHz),
      mirror:Number(el.dataset.crusherMirrorHz)
    }));
    assert.ok(info.rate>0 && Math.abs(info.mirror-info.rate/2)<.001);
    assert.match(await page.$eval("#crusher-alias-note",el=>el.textContent),/平均実効更新 .* Hz/);
    assert.match(await page.$eval("#crusher-alias-note",el=>el.textContent),/比較モデル/);
    const graphOn=await page.$eval("#curve",el=>el.toDataURL());
    await page.$eval("#crusher-hold",el=>{
      el.value="1000";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const graphOff=await page.$eval("#curve",el=>el.toDataURL());
    assert.notEqual(graphOn,graphOff,"main graph must show real sample-hold spectral branches");
    await page.$eval("#crusher-bits",el=>{
      el.value="2";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const coarse=await page.$eval("#crusher-preview",el=>el.toDataURL());
    await page.$eval("#crusher-bits",el=>{
      el.value="8";el.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const fine=await page.$eval("#crusher-preview",el=>el.toDataURL());
    assert.notEqual(coarse,fine,"faint quantisation-memory level lines must change with number of bits");

    await page.click("#mini-expand");
    assert.equal(await page.$eval("#view-map",el=>el.hidden),false,"graph must stay visible when equations open");
    assert.equal(await page.evaluate(()=>document.activeElement?.textContent?.trim()),"仮想基音と倍音",
      "Opening expert detail must focus the revealed heading");
    const detailRect=await page.$eval("#view-math .section-header h2",el=>{
      const r=el.getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:innerHeight};
    });
    assert.ok(detailRect.top>=0&&detailRect.bottom<=detailRect.height,
      "Expert detail must scroll into the visible viewport: "+JSON.stringify(detailRect));
    assert.match(await page.$eval("#harmonic-table-title",el=>el.textContent),/12倍音/);
    const harmonics=await page.$eval("#harmonics-body",el=>el.children.length);
    assert.equal(harmonics,12);
    await page.click("#tab-map");

    // Check a 601s source retains its complete duration, without silent 600s truncation.
    const longPath=path.join(temp,"six-hundred.wav");
    await writeFile(longPath,sineWav(601));
    await (await page.$("#audio-file")).uploadFile(longPath);
    await page.waitForFunction(()=>document.querySelector("#file-meta").textContent.includes("601.0秒"),{timeout:45000});
    assert.equal(await page.$eval("#duration",el=>el.textContent),"10:01.0");
    await page.$eval("#wave",el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    const longWave=await (await page.$("#wave")).boundingBox();
    assert.equal(await page.$eval("#stop",el=>el.disabled),true);
    await page.mouse.click(longWave.x+longWave.width*.9,longWave.y+longWave.height/2);
    assert.equal(await page.$eval("#stop",el=>el.disabled),true,
      "Waveform seek while stopped must not silently launch processed audio");
    const pausedPosition=await page.$eval("#elapsed",el=>{
      const [m,sec]=el.textContent.split(":").map(Number);return m*60+sec;
    });
    assert.ok(Math.abs(pausedPosition-540)<3,"Waveform seeks without starting: "+pausedPosition);
    assert.equal(await page.$eval("#wave",el=>el.getAttribute("role")),"slider");
    const initialAccessible=await page.$eval("#wave",el=>Number(el.getAttribute("aria-valuenow")));
    assert.ok(initialAccessible>=89&&initialAccessible<=91,
      "Accessible waveform seek should describe the actual selected position");
    await page.focus("#wave");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.$eval("#stop",el=>el.disabled),true,
      "Keyboard seek must not silently start Wet processing");
    const keyboardPosition=await page.$eval("#elapsed",el=>{
      const [m,sec]=el.textContent.split(":").map(Number);return m*60+sec;
    });
    assert.ok(Math.abs(keyboardPosition-pausedPosition-2)<.2,"ArrowRight adds two seconds");
    // The deliberate transport choice owns playback mode and retains seek.
    await page.click("#play-wet");
    await page.waitForFunction(()=>!document.querySelector("#stop").disabled&&
      document.querySelector("#rt-indicator").textContent.includes("稼働中"),{timeout:25000})
      .catch(async err=>{
        const state=await page.evaluate(()=>({
          status:document.querySelector("#status").textContent,
          indicator:document.querySelector("#rt-indicator").textContent,
          current:document.querySelector("#elapsed").textContent,
          selected:document.querySelector("#engine").value,
          crash:document.querySelector("#play-wet").disabled,
          errors:[]
        }));
        throw Error("600-second deliberate playback start: "+JSON.stringify(state)+" | "+err.message);
      });
    const soughtSeconds=await page.$eval("#elapsed",el=>{
      const [m,sec]=el.textContent.split(":").map(Number);
      return m*60+sec;
    });
    assert.ok(Math.abs(soughtSeconds-542)<3,
      "Explicit Wet start uses selected 9:02 position, got "+soughtSeconds);
    await page.click("#stop");
    // A18: a genuinely unrecoverable Worklet parameter failure must not
    // leave the user hearing an untrusted partial-DSP stream or silence.
    // Inject a fatal processor message into the REAL running Chrome Worklet
    // port; Rust setter failure timing is tested separately in VM.
    await page.evaluate(()=>{
      const Native=window.AudioWorkletNode;
      window.__a18NativeWorkletNode=Native;
      window.AudioWorkletNode=class extends Native{
        constructor(...args){super(...args);window.__a18Worklet=this;}
      };
    });
    await page.click("#play-wet");
    await page.waitForFunction(()=>
      !document.querySelector("#stop").disabled&&
      document.querySelector("#rt-indicator").textContent.includes("稼働中"),
      {timeout:25000});
    await page.evaluate(()=>window.__a18Worklet.port.onmessage({
      data:{type:"error",revision:0,fatal:true,message:"injected unrecoverable late setter"}
    }));
    await page.waitForFunction(()=>
      !document.querySelector("#stop").disabled &&
      document.querySelector("#rt-indicator").textContent.includes("原音再生中"),
      {timeout:20000});
    assert.match(await page.$eval("#status",el=>el.textContent),
      /変換の復旧に失敗したため、原音再生へ退避/);
    await page.click("#stop");
    await page.evaluate(()=>{
      window.AudioWorkletNode=window.__a18NativeWorkletNode;
      delete window.__a18NativeWorkletNode;
      delete window.__a18Worklet;
    });
    // Reproduce a cold iOS decoder that never settles on its first path.
    // The first file selection on a NEW page must recover on its own.
    const coldPage=await browser.newPage();
    await coldPage.goto("http://127.0.0.1:8765/index.html?legacy_lab=1");
    await coldPage.evaluate(()=>{
      OfflineAudioContext.prototype.decodeAudioData=function(){
        return new Promise(()=>{});
      };
    });
    await (await coldPage.$("#audio-file")).uploadFile(wavPath);
    await coldPage.waitForFunction(()=>!document.querySelector("#play-wet").disabled,
      {timeout:21000}).catch(async err=>{
      const status=await coldPage.$eval("#status",el=>el.textContent);
      throw Error("cold-start recovery: "+status+" | "+err.message);
    });
    assert.match(await coldPage.$eval("#status",el=>el.textContent),/読み込み完了/);
    assert.equal(await coldPage.$eval("#file-meta",el=>el.textContent.includes("12.0秒")),true);
    await coldPage.close();
    await page.close();
  }finally{
    if(browser)await browser.close();
    server.kill("SIGTERM");
    await rm(temp,{recursive:true,force:true});
  }
});
