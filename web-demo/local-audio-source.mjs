/** Local input capability: existing bounded PCM WAV reader, exact ATF
 * compressed/other audio source provider. No JS full-file decode.
 * The imported provider owns format detection, metadata, and PCM windows.
 * License notices: "./atf-source/vendor/mediabunny-MPL-2.0.txt"
 * "./atf-source/vendor/THIRD_PARTY_NOTICES.md"
 */
import {openWavChunkSource} from "./wav-chunk-source.mjs";
import {createProgressiveAudioSource} from "./atf-source/progressive-audio-source.mjs";
const abort=signal=>{if(signal?.aborted)throw Error("読込取消")};
export async function probeLocalAudio(blob,{signal}={}){
 abort(signal);
 let wav;
 try{wav=await openWavChunkSource(blob,{signal})}
 catch(e){if(!["NOT_WAV","UNSUPPORTED_CODEC"].includes(e.code))throw e}
 if(wav){
  const {channels,frames,sampleRate}=wav.info;
  if(channels>2)throw Error("モノラル・ステレオWAVに対応");
  if(!frames)throw Error("音声フレームがありません");
  await wav.readFrames(0,Math.min(4096,frames),{signal});abort(signal);
  return {channels,sampleRate};
 }
 // Small bounded first-window decode; native media remains sole clock.
 const source=await createProgressiveAudioSource(blob,{windowFrames:4096,maxCachedWindows:1,maxConcurrentDecodes:1});
 const cancel=()=>source.dispose();
 signal?.addEventListener("abort",cancel,{once:true});
 try{
  abort(signal);
  const first=await source.read(0,Math.min(4096,source.sourceFrames),{priority:"playback"});
  if(!first.channels.every(c=>c.every(Number.isFinite)))throw Error("不正な音声サンプル");
  abort(signal);
  return {channels:source.channelCount,sampleRate:source.sampleRate};
 }finally{signal?.removeEventListener("abort",cancel);source.dispose()}
}
