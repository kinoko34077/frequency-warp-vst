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

// One owner per document-local MediaSession. A merely opened/loaded
// document must not claim the browser's active media controls.
const mediaOwners=new WeakMap();
export function bindAudioMediaSession({session,commands={},createMetadata}={}){
 const owner={},installed=new Set();let disposed=false;
 function claim(){
  if(disposed||!session||typeof session.setActionHandler!=="function")return false;
  if(mediaOwners.get(session)===owner)return true;
  mediaOwners.set(session,owner);
  for(const action of ["play","pause","stop","seekto"]){
   try{
    const fn=commands[action];
    session.setActionHandler(action,typeof fn==="function"?event=>{
     if(disposed||mediaOwners.get(session)!==owner)return;
     if(action==="seekto"&&(!Number.isFinite(event?.seekTime)||event.seekTime<0))return;
     try{Promise.resolve(fn(action==="seekto"?event.seekTime:undefined)).catch(()=>{});}catch{}
    }:null);
    installed.add(action);
   }catch{}
  }
  return true;
 }
 return Object.freeze({
  update({playing,title}={}){
   if(disposed||!session)return false;
   if(playing){if(!claim())return false;}
   else if(mediaOwners.get(session)!==owner)return false;
   try{if(typeof createMetadata==="function"&&typeof title==="string")session.metadata=createMetadata(title);session.playbackState=playing?"playing":"paused";return true;}catch{return false;}
  },
  dispose({documentClosing=false}={}){
   disposed=true;
   if(!session||mediaOwners.get(session)!==owner)return;
   mediaOwners.delete(session);
   // The browser retires a destroyed document itself. Do not send a
   // platform-wide pause/reset while another tab may be the active owner.
   if(documentClosing)return;
   for(const action of installed)try{session.setActionHandler(action,null);}catch{}
   try{session.playbackState="none";session.metadata=null;}catch{}
  }
 });
}
// Request playback category only at an explicit play gesture. Do not
// restore a previous OS audio category when a document is being destroyed.
export function requestAudioPlaybackCategory(session){
 try{if(session&&session.type!=="playback")session.type="playback";}catch{}
}

// AudioSession is optional and browser-owned. Recover only an explicitly
// retained local play intent when the OS reports the session active again.
export function bindAudioSessionActivation(session,onActive){
 const listener=()=>{if(session?.state==="active")onActive();};
 session?.addEventListener?.("statechange",listener);
 return ()=>session?.removeEventListener?.("statechange",listener);
}
