/** SDP source/client/src/view.ts beginPinchState/advancePinch:
 * same screen-space thresholds and axis decision, adapted to Hz extents.
 * No pointer ownership or view state in this pure function. */
export function beginAxisPinch(a,b,screenScale=1){return {screenScale,dx:Math.abs(a.x-b.x),dy:Math.abs(a.y-b.y),mx:(a.x+b.x)/2,my:(a.y+b.y)/2,dist:Math.hypot(a.x-b.x,a.y-b.y),mode:null,axis:null}}
export function advanceAxisPinch(p,a,b){
 const dx=Math.abs(a.x-b.x),dy=Math.abs(a.y-b.y),mx=(a.x+b.x)/2,my=(a.y+b.y)/2;
 if(!p.mode){const dist=Math.abs(Math.hypot(dx,dy)-p.dist),move=Math.hypot(mx-p.mx,my-p.my);if(dist*p.screenScale<7&&move*p.screenScale<7)return null;
  if(dist>=move){const x=Math.abs(dx-p.dx),y=Math.abs(dy-p.dy),dom=Math.max(x,y);if(dom*p.screenScale<12)return null;p.mode="zoom";p.axis=dom>=2*Math.min(x,y)?x>=y?"x":"y":"both";}
  else p.mode="pan";
 }
 const scale=(v,start)=>Math.max(.02,Math.min(50,start*p.screenScale>=24?start/Math.max(1/p.screenScale,v):(start*p.screenScale+40)/(v*p.screenScale+40)));
 return {mx,my,mode:p.mode,axis:p.axis,sx:p.mode==="zoom"&&p.axis!=="y"?scale(dx,p.dx):1,sy:p.mode==="zoom"&&p.axis!=="x"?scale(dy,p.dy):1};
}
