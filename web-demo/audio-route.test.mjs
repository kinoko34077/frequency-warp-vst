import {test} from "node:test";
import assert from "node:assert/strict";
import {switchAudioRoute,settleAudioRoute,bindAudioMediaSession,requestAudioPlaybackCategory,bindAudioSessionActivation} from "./audio-route.mjs";
test("direct and media routes use complementary gains",()=>{
 const param=()=>({value:1,last:null,
  cancelScheduledValues(t){this.cancel=t;},
  setTargetAtTime(value,time,constant){this.last={value,time,constant};}});
 const player={directRoute:{gain:param()},bridgeRoute:{gain:param()}};
 const ctx={currentTime:20};
 switchAudioRoute(player,ctx,true);
 assert.equal(player.directRoute.gain.last.value,0);
 assert.equal(player.bridgeRoute.gain.last.value,1);
 assert.equal(player.outputRoute,"media");
 switchAudioRoute(player,ctx,false);
 assert.equal(player.directRoute.gain.last.value,1);
 assert.equal(player.bridgeRoute.gain.last.value,.0001);
 assert.equal(player.outputRoute,"direct");
});

test("media route physically disconnects default destination and restores it on fallback",()=>{
 const param=()=>({cancelScheduledValues(){},setTargetAtTime(){}});
 const destination={},ctx={currentTime:0,destination};
 let connected=true;
 const player={exclusiveMediaOutput:true,directOutputConnected:true,directRoute:{gain:param(),connect(x){assert.equal(x,destination);connected=true},disconnect(x){assert.equal(x,destination);connected=false}},bridgeRoute:{gain:param()}};
 switchAudioRoute(player,ctx,true);settleAudioRoute(player,ctx);assert.equal(connected,false);assert.equal(player.directOutputConnected,false);
 switchAudioRoute(player,ctx,false);assert.equal(connected,true);assert.equal(player.directOutputConnected,true);
});

test("idle document cannot claim MediaSession; retiring owner performs no platform reset",()=>{
 const calls=[],session={setActionHandler(action,fn){calls.push(["handler",action,fn]);},set playbackState(v){calls.push(["state",v]);},set metadata(v){calls.push(["metadata",v]);}};
 let pauses=0;
 const first=bindAudioMediaSession({session,commands:{pause:()=>pauses++},createMetadata:title=>({title})});
 const second=bindAudioMediaSession({session,commands:{pause:()=>{throw Error("wrong owner")}}});
 assert.equal(second.update({playing:false,title:"idle"}),false);assert.deepEqual(calls,[]);
 assert.equal(first.update({playing:true,title:"playing"}),true);
 const handler=calls.find(c=>c[0]==="handler"&&c[1]==="pause")[2];handler();assert.equal(pauses,1);
 const count=calls.length;second.dispose({documentClosing:true});assert.equal(calls.length,count);
 first.dispose({documentClosing:true});assert.equal(calls.length,count);handler();assert.equal(pauses,1);
});
test("active ownership transfer and explicit disposal remain local",()=>{
 const calls=[],session={setActionHandler(k,v){calls.push([k,v])},set playbackState(v){calls.push(["state",v])},set metadata(v){calls.push(["meta",v])}};
 const a=bindAudioMediaSession({session}),b=bindAudioMediaSession({session});
 a.update({playing:true});b.update({playing:true});const count=calls.length;
 a.update({playing:false});a.dispose();assert.equal(calls.length,count);
 b.update({playing:false});assert.deepEqual(calls.at(-1),["state","paused"]);
 b.dispose();assert.deepEqual(calls.slice(-2),[["state","none"],["meta",null]]);
 let category="auto",writes=0;const audioSession={get type(){return category},set type(v){category=v;writes++}};
 requestAudioPlaybackCategory(audioSession);requestAudioPlaybackCategory(audioSession);assert.equal(writes,1);
});

test("session interruption recovery only responds to active and is detached locally",()=>{
 const session=new EventTarget();session.state="interrupted";let resumes=0;
 const detach=bindAudioSessionActivation(session,()=>resumes++);
 session.dispatchEvent(new Event("statechange"));assert.equal(resumes,0);
 session.state="active";session.dispatchEvent(new Event("statechange"));assert.equal(resumes,1);
 detach();session.dispatchEvent(new Event("statechange"));assert.equal(resumes,1);
});
