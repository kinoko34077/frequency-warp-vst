import {test} from "node:test";
import assert from "node:assert/strict";
import {switchAudioRoute,settleAudioRoute} from "./audio-route.mjs";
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
