/** Exclusive gain routing between direct WebAudio and HTMLMedia bridge.
 * During mediaElement.play() startup, the bridge stays nearly inaudible.
 */
export function settleAudioRoute(player,context){
  if(player.exclusiveMediaOutput&&player.outputRoute==="media"&&player.directOutputConnected){
    try{player.directRoute.disconnect(context.destination);player.directOutputConnected=false;}catch{}
  }
}
export function switchAudioRoute(player,context,media){
  const now=context.currentTime;
  if(player.exclusiveMediaOutput){
    clearTimeout(player.routeTimer);
    if(!media&&!player.directOutputConnected){
      try{player.directRoute.connect(context.destination);player.directOutputConnected=true;}catch{}
    }
  }
  player.directRoute.gain.cancelScheduledValues(now);
  player.bridgeRoute?.gain.cancelScheduledValues(now);
  player.directRoute.gain.setTargetAtTime(media?0:1,now,.008);
  if(player.bridgeRoute)player.bridgeRoute.gain.setTargetAtTime(media?1:0.0001,now,.008);
  player.outputRoute=media?"media":"direct";
  if(player.mediaElement)player.mediaElement.dataset.route=player.outputRoute;
  if(media&&player.exclusiveMediaOutput)player.routeTimer=setTimeout(()=>settleAudioRoute(player,context),40);
}

// Shared ATF media-session ownership contract, reused without new transport.
const mediaOwners=new WeakMap();
export function bindAudioMediaSession({session,commands={},createMetadata}={}){
  const owner={},installed=new Set();
  if(session&&typeof session.setActionHandler==="function"){
    mediaOwners.set(session,owner);
    for(const action of ["play","pause","stop","seekto"]){
      try{
        const fn=commands[action];
        session.setActionHandler(action,typeof fn==="function"?event=>{
          if(mediaOwners.get(session)!==owner)return;
          if(action==="seekto"&&(!Number.isFinite(event?.seekTime)||event.seekTime<0))return;
          try{Promise.resolve(fn(action==="seekto"?event.seekTime:undefined)).catch(()=>{});}catch{}
        }:null);
        installed.add(action);
      }catch{}
    }
  }
  return Object.freeze({
    update({playing,title}={}){
      if(!session||mediaOwners.get(session)!==owner)return false;
      try{if(typeof createMetadata==="function"&&typeof title==="string")session.metadata=createMetadata(title);session.playbackState=playing?"playing":"paused";return true;}catch{return false;}
    },
    dispose(){
      if(!session||mediaOwners.get(session)!==owner)return;
      mediaOwners.delete(session);
      for(const action of installed)try{session.setActionHandler(action,null);}catch{}
      try{session.playbackState="none";session.metadata=null;}catch{}
    }
  });
}
