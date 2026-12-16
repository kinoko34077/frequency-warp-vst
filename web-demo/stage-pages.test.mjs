import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {collectAssets,stageSite,stageRevisionGraph ,stageWorkbenchSite} from "./stage-pages.mjs";

test("L settings keep a short user caveat and collapse the detailed low-frequency PCM evidence",async()=>{
  const html=await readFile(new URL("./index.html",import.meta.url),"utf8");
  const match=html.match(/<p\b(?=[^>]*\bid="low-frequency-capability-help")[^>]*>([\s\S]*?)<\/p>/);
  assert.ok(match,"the low-frequency capability note must be present in the settings UI");
  assert.match(match[1],/入力できる下限.*再現限界/);
  assert.match(match[1],/N=4096/);
  assert.match(match[1],/44\.1\/48\/96kHz/);
  assert.match(match[1],/1Hz以上.*0\.1Hz/);
  assert.match(match[1],/0\.1.*20\.001Hz/);
  assert.match(match[1],/Mix 0%.*原音/);
  const detail=html.match(/<details id="low-frequency-capability-details"([^>]*)>([\s\S]*?)<\/details>/);
  assert.ok(detail,"the measurements should be available under a disclosure");
  assert.doesNotMatch(detail[1],/\bopen\b/,"the long report should not expand by default");
  assert.match(detail[2],/<summary>低域の実測範囲<\/summary>/);
  assert.match(html,/<p\b(?=[^>]*\bid="low-frequency-short-note")[^>]*>入力できる下限と実PCMで確認した範囲は異なります。<\/p>/,
    "the concise caveat should remain visible next to L");
});

test("Pages staging resolves transitive module/worker dependencies and fails closed",async()=>{
  const root=await mkdtemp(join(tmpdir(),"warp-pages-"));
  const src=join(root,"source"),dest=join(root,"site"),wasm=join(root,"compiled.wasm");
  try{
    await mkdir(src);
    await writeFile(join(src,"index.html"),
      '<link rel="stylesheet" href="./style.css"><script type="module" src="./app.mjs"></script>');
    await writeFile(join(src,"style.css"),"body{color:white}");
    await writeFile(join(src,"app.mjs"),
      'import {mode} from "./engine-policy.mjs"; import "./nested/index.mjs"; new URL("./worker.mjs",import.meta.url); fetch("./dsp_core.wasm");');
    await writeFile(join(src,"engine-policy.mjs"),'export const mode=1;');
    await mkdir(join(src,"nested"));
    await writeFile(join(src,"nested","index.mjs"),'import "./child.mjs";');
    await writeFile(join(src,"nested","child.mjs"),'export const nested=true;');
    await writeFile(join(src,"worker.mjs"),'import "./export-policy.mjs";');
    await writeFile(join(src,"export-policy.mjs"),'export const max=40_000_000;');
    await writeFile(wasm,Buffer.from([0,97,115,109,1,0,0,0]));
    const expected=["app.mjs","dsp_core.wasm","engine-policy.mjs","export-policy.mjs","index.html","nested/child.mjs","nested/index.mjs","style.css","worker.mjs"];
    assert.deepEqual(await collectAssets({sourceDir:src,wasmPath:wasm}),expected);
    assert.deepEqual(await stageSite({sourceDir:src,outputDir:dest,wasmPath:wasm}),expected);
    assert.match(await readFile(join(dest,"worker.mjs"),"utf8"),/export-policy.mjs/);
    // New imports must be auto-staged; no human-maintained allow-list exists.
    await writeFile(join(src,"export-policy.mjs"),'import "./not-staged-yet.mjs";');
    await assert.rejects(()=>collectAssets({sourceDir:src,wasmPath:wasm}),/Pages dependency missing: not-staged-yet.mjs/);
    // Missing compiled WASM is equally fatal, even though source UI exists.
    await assert.rejects(()=>collectAssets({sourceDir:src,wasmPath:join(root,"absent.wasm")}),
      /Pages dependency missing: dsp_core.wasm/);
  }finally{await rm(root,{recursive:true,force:true});}
});

test("v2 entry graph has one content-addressed namespace across shared module and binary assets",async()=>{
 const root=await mkdtemp(join(tmpdir(),"warp-revision-"));
 try{
  const put=async(name,value)=>{const path=join(root,name);await mkdir(join(path,".."),{recursive:true});await writeFile(path,value);};
  const html='<link rel="stylesheet" href="../shared.css"><script type="module">import("./app.mjs");</script><a href="../">old</a>';
  await put("v2/index.html",html);await put("v2/app.mjs",'import "../common.mjs"; fetch(new URL("./dsp_core.wasm",import.meta.url));');
  await put("common.mjs",'new URL("./dsp_core.wasm",import.meta.url);');
  await put("v2/dsp_core.wasm",Buffer.from([0,97,115,109,1,0,0,0]));
  await put("dsp_core.wasm",Buffer.from([0,97,115,109,1,0,0,1]));
  await put("shared.css","body{color:white}");
  const first=await stageRevisionGraph(root),dir=join(root,"_assets",first.revision);
  assert.ok((await readFile(join(root,"v2/index.html"),"utf8")).includes("../_assets/"+first.revision+"/v2/app.mjs"));
  assert.match(await readFile(join(root,"v2/index.html"),"utf8"),/<a href="..\/">old<\/a>/);
  assert.match(await readFile(join(root,"v2/index.html"),"utf8"),/<style data-staged-css>body\{color:white\}<\/style>/);
  assert.doesNotMatch(await readFile(join(root,"v2/index.html"),"utf8"),/<link rel="stylesheet"/);
  assert.equal(await readFile(join(dir,"common.mjs"),"utf8"),'new URL("./dsp_core.wasm",import.meta.url);');
  assert.deepEqual(await readFile(join(dir,"v2/dsp_core.wasm")),Buffer.from([0,97,115,109,1,0,0,0]));
  await put("v2/index.html",html);assert.equal((await stageRevisionGraph(root)).revision,first.revision);
  await put("v2/index.html",html);await put("shared.css","body{color:black}");
  assert.notEqual((await stageRevisionGraph(root)).revision,first.revision);
 }finally{await rm(root,{recursive:true,force:true});}
});

test("source-relative shared import is staged without a shadow module",async()=>{
 const root=await mkdtemp(join(tmpdir(),"warp-source-relative-"));
 try{
  const put=async(name,value)=>{const path=join(root,name);await mkdir(join(path,".."),{recursive:true});await writeFile(path,value);};
  const wasm=join(root,"engine.wasm");await writeFile(wasm,Buffer.from([0,97,115,109,1,0,0,0]));
  await put("web-demo/index.html",'<script type="module" src="./app.mjs"></script>');
  await put("web-demo/app.mjs",'fetch("./dsp_core.wasm");');
  await put("web-demo/common.mjs","export const n=1;");
  await put("v2/web/index.html",'<script type="module" src="./app.mjs"></script>');
  await put("v2/web/app.mjs",'import "../../web-demo/common.mjs"; fetch("./dsp_core.wasm");');
  const out=join(root,"out"),result=await stageWorkbenchSite({sourceDir:join(root,"web-demo"),v2SourceDir:join(root,"v2/web"),outputDir:out,legacyWasmPath:wasm,mappingWasmPath:wasm});
  assert.match(await readFile(join(out,"v2/app.mjs"),"utf8"),/import "\.\.\/common\.mjs"/);
  assert.equal(await readFile(join(out,"_assets",result.release.revision,"common.mjs"),"utf8"),"export const n=1;");
 }finally{await rm(root,{recursive:true,force:true});}
});
