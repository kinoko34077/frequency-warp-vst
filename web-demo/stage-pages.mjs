/** Build a GitHub Pages artifact from the actual static entry dependency graph.
 * Any new import / worker / worklet / fetch("./...") must be staged without
 * manually editing a separate list of JavaScript files.
 * This is a build-only script; no tooling or tests are published.
 */
import {readFile,copyFile,mkdir,rm,writeFile} from "node:fs/promises";
import {resolve,join,dirname,relative,isAbsolute,sep,posix} from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";

const here=dirname(fileURLToPath(import.meta.url));
const assetReference=/["']\.\/([A-Za-z0-9_./-]+\.(?:mjs|js|css|wasm|html|svg|png|jpe?g|webp|gif|ico|json|woff2?|txt|md))["']/gi;
const cssReference=/url\(\s*["']?\.\/([A-Za-z0-9_./-]+\.(?:svg|png|jpe?g|webp|gif|ico|woff2?))["']?\s*\)/gi;

function safePath(name){
  if(name.startsWith("/") || name.split("/").includes("..") || name.includes("\\")){
    throw Error("Unsafe relative Pages asset: "+name);
  }
  return name;
}
export async function collectAssets({sourceDir=here,wasmPath,extraEntries=[]}={}){
  const seen=new Set(),queue=["index.html",...extraEntries];
  while(queue.length){
    const name=safePath(queue.shift());
    if(seen.has(name))continue;
    const location=name==="dsp_core.wasm" && wasmPath
      ?resolve(wasmPath):join(sourceDir,name);
    let data;
    try{data=await readFile(location);}
    catch(error){throw Error("Pages dependency missing: "+name+" ("+location+"): "+error.message);}
    if(!data.length)throw Error("Pages dependency empty: "+name);
    seen.add(name);
    if(name.endsWith(".wasm"))continue;
    const source=data.toString("utf8");
    // Scan literal relative references in HTML, module imports, Worklets,
    // Worker URL constructors and fetch calls. Only reachable files ship.
    for(const pattern of [assetReference,cssReference]){
      pattern.lastIndex=0;
      for(const match of source.matchAll(pattern)){
        const dependency=posix.join(posix.dirname(name),safePath(match[1]));
        if(!seen.has(dependency))queue.push(dependency);
      }
    }
  }
  if(!seen.has("app.mjs") || !seen.has("dsp_core.wasm")){
    throw Error("Pages entry graph must reference app.mjs and dsp_core.wasm");
  }
  return [...seen].sort();
}
export async function stageSite({sourceDir=here,outputDir=resolve("_site"),wasmPath,extraEntries=[]}={}){
  const files=await collectAssets({sourceDir,wasmPath,extraEntries});
  const sourceRoot=resolve(sourceDir),dest=resolve(outputDir);
  if(dest===sourceRoot || dest.startsWith(sourceRoot+sep)){
    throw Error("Pages staging destination may not replace the source tree");
  }
  // Clear old staging so an orphan module cannot conceal missing references.
  await rm(dest,{recursive:true,force:true});
  await mkdir(dest,{recursive:true});
  for(const name of files){
    const input=name==="dsp_core.wasm"&&wasmPath?resolve(wasmPath):join(sourceRoot,name);
    const target=join(dest,name);
    await mkdir(dirname(target),{recursive:true});
    await copyFile(input,target);
  }
  await writeFile(join(dest,".nojekyll"),"");
  return files;
}
/** Keep each v2 browser dependency graph under one content-addressed
 * directory. The entry URL and storage origin stay stable; shared assets
 * still have their original paths for legacy consumers. A cached document
 * cannot silently load a different version of a module/WASM file.
 * Copy only the actual v2 closure from the already validated artifact. */
export async function stageRevisionGraph(outputDir,entry="v2/index.html"){
 const root=resolve(outputDir),assets=new Map(),queue=[entry];
 const refs=/["']((?:\.\.\/|\.\/)[A-Za-z0-9_./-]+\.(?:mjs|js|css|wasm|html|svg|png|jpe?g|webp|gif|ico|json|woff2?|txt|md))["']/gi;
 const styles=/url\(\s*["']?((?:\.\.\/|\.\/)[A-Za-z0-9_./-]+\.(?:svg|png|jpe?g|webp|gif|ico|woff2?))["']?\s*\)/gi;
 const pathFor=(from,reference)=>safePath(posix.normalize(posix.join(posix.dirname(from),reference)));
 while(queue.length){
  const name=queue.shift();if(assets.has(name))continue;
  const data=await readFile(join(root,name));assets.set(name,data);
  if(!/\.(?:mjs|js|css|html)$/.test(name))continue;
  for(const pattern of [refs,styles]){
   pattern.lastIndex=0;
   for(const m of data.toString("utf8").matchAll(pattern))queue.push(pathFor(name,m[1]));
  }
 }
 const hash=createHash("sha256");
 for(const name of [...assets.keys()].sort()){
  hash.update(name+"\0");hash.update(assets.get(name));hash.update("\0");
 }
 const revision=hash.digest("hex").slice(0,24),prefix="_assets/"+revision;
 for(const [name,data] of assets){
  if(name===entry)continue;
  const file=join(root,prefix,name);await mkdir(dirname(file),{recursive:true});await writeFile(file,data);
 }
 const source=assets.get(entry).toString("utf8");
 // Self-contained styling: no network dependency for the current v2 UI.
 // Styles with relative resources/imports must keep their own URL base.
 const styled=source.replace(/<link rel="stylesheet" href="([^"]+\.css)">/g,(tag,ref)=>{
  const css=assets.get(pathFor(entry,ref))?.toString("utf8");
  return css&&!/(?:url\s*\(|@import\b|<\/style)/i.test(css)?`<style data-staged-css>${css}</style>`:tag;
 });
 const html=styled.replace(refs,(match,ref)=>{
  const target=pathFor(entry,ref);
  if(target===entry)return match;
  const path=posix.relative(posix.dirname(entry),posix.join(prefix,target));
  return match[0]+(path.startsWith(".")?path:"./"+path)+match.at(-1);
 });
 await writeFile(join(root,entry),html);
 return {revision,assets:[...assets.keys()].sort()};
}
/** Joint entry graph: stage the v2 parent imports from their canonical root
 * source rather than copying common modules into v2 or maintaining a list. */
export async function stageWorkbenchSite({sourceDir=here,v2SourceDir=resolve(here,"../v2/web"),outputDir=resolve("_site"),legacyWasmPath,mappingWasmPath}={}){
 const v2=await collectAssets({sourceDir:v2SourceDir,wasmPath:mappingWasmPath}),rootEntries=new Set(),rewrites=new Map();
 const parents=/["']((?:\.\.\/)+[A-Za-z0-9_./-]+\.(?:mjs|js|css|json|svg))["']/g;
 for(const name of v2){
  if(name.endsWith(".wasm"))continue;
  const data=await readFile(join(v2SourceDir,name),"utf8");
  for(const m of data.matchAll(parents)){
   const actual=resolve(v2SourceDir,posix.dirname(name),m[1]);
   const rel=relative(resolve(sourceDir),actual).split(sep).join("/");
   const sourceRelative=rel&&!isAbsolute(rel)&&rel!==".."&&!rel.startsWith("../");
   const target=sourceRelative?rel:posix.normalize(posix.join("v2",posix.dirname(name),m[1]));
   if(target.startsWith("../")||target.startsWith("/")||target.startsWith("v2/"))throw Error("Unexpected shared asset reference: "+m[1]);
   rootEntries.add(safePath(target));
   if(sourceRelative){const deployed=posix.relative(posix.join("v2",posix.dirname(name)),target);if(!rewrites.has(name))rewrites.set(name,new Map());rewrites.get(name).set(m[1],deployed);}
  }
 }
 const root=await stageSite({sourceDir,outputDir,wasmPath:legacyWasmPath,extraEntries:[...rootEntries]});
 await stageSite({sourceDir:v2SourceDir,outputDir:join(outputDir,"v2"),wasmPath:mappingWasmPath});
 for(const [name,refs] of rewrites){const target=join(outputDir,"v2",name);const source=await readFile(target,"utf8");await writeFile(target,source.replace(parents,(match,ref)=>refs.has(ref)?match[0]+refs.get(ref)+match.at(-1):match));}
 const release=await stageRevisionGraph(outputDir);
 return {root,v2,release};
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const files=await stageSite({wasmPath:process.argv[2]});
    console.log("GitHub Pages staged "+files.length+" required assets: "+files.join(", "));
  }catch(error){console.error(error);process.exitCode=1;}
}
