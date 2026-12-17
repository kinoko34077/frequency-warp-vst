/** Each editing document owns one record. Before editing, write its
 * session anchor; the durable and temporary copies share this identity and
 * a monotonically increasing revision. On reload, compare copies only for
 * that identity, never let a stale session snapshot beat a newer durable
 * commit or merge another document's dependent musical parameters. */
export function createWorkspaceStorage({local=()=>localStorage,session=()=>sessionStorage,id=()=>crypto.randomUUID(),now=()=>Date.now(),onStatus=()=>{}}={}){
 const prefix="fw-v2-workspace:2:",pointer=prefix+"latest",tab=prefix+"tab",legacy="frequency-warp-v2-workbench:1";
 let writer=null,revision=0,last=null,lastId=null,anchored=false,loaded=false,initial=null,rejection=null;
 const read=(s,k)=>{try{return JSON.parse(s().getItem(k)||"null")}catch{return null}};
 const valid=r=>r&&typeof r.id==="string"&&r.id.length>0;
 const rev=r=>Number.isSafeInteger(r?.rev)&&r.rev>=0?r.rev:0;
 const put=(s,k,v)=>{try{s().setItem(k,JSON.stringify(v));return true}catch{return false}};
 function load(){
  if(loaded)return initial;
  loaded=true;
  const own=read(session,tab);
  let record=null;
  if(valid(own)){
   const durable=read(local,prefix+own.id);
   // Equal revision means identical commit; prefer the durable record.
   record=valid(durable)&&durable.id===own.id&&rev(durable)>=rev(own)?durable:own;
   initial=record.data??null;
  }else{
   const recent=read(local,pointer);
   record=typeof recent==="string"?read(local,prefix+recent):null;
   initial=record?.data??read(local,legacy);
  }
  if(record?.data)lastId=record.sourceId??record.id;
  last=initial===null?null:JSON.stringify(initial);
  // Fork once on document boot, not per edit. Duplicated tabs may have
  // copied sessionStorage, so never reuse their writer id for new writes.
  writer=id();
  anchored=put(session,tab,{id:writer,rev:0,time:now(),sourceId:lastId,data:initial});
  return initial;
 }
 function save(data){
  if(!loaded)load();
  const serialized=JSON.stringify(data);if(serialized===last)return true;
  const record={id:writer,rev:++revision,time:now(),data};
  const durable=put(local,prefix+writer,record);
  const latest=durable&&put(local,pointer,writer);
  const temporary=put(session,tab,record);
  if(temporary)anchored=true;
  if(durable){
   last=serialized;lastId=writer;
   onStatus(!anchored?"recovery":!latest?"latest":"saved");
   return anchored;
  }
  onStatus(temporary?"session":"failed");return false;
 }
 // The consumer validates the model, not storage. A rejected source is
 // not the current work; do not exclude it from the existing recovery list.
 function rejectLoaded(){
  if(!loaded||initial===null)return false;
  if(rejection)return rejection.durable;
  lastId=null;
  const serialized=JSON.stringify(initial);
  let record=records().find(r=>JSON.stringify(r.data)===serialized);
  let durable=!!record;
  // Session-only or legacy data may have no durable record. Preserve it
  // using the same record format, without changing the latest pointer.
  if(!record){record={id:id(),rev:0,time:now(),data:initial};durable=put(local,prefix+record.id,record);}
  rejection={record,durable};
  return durable;
 }
 function records(){
  const items=[];
  try{const storage=local();for(let i=0;i<storage.length;i++){const k=storage.key(i);if(!k?.startsWith(prefix)||k===pointer)continue;const r=read(local,k);if(valid(r)&&r.data!=null&&r.id!==lastId)items.push(r)}}catch{}
  // The rejected snapshot remains inspectable in this tab even if local
  // storage is unavailable or its source writer subsequently changes.
  if(rejection&&!items.some(r=>r.id===rejection.record.id&&JSON.stringify(r.data)===JSON.stringify(rejection.record.data)))items.push(rejection.record);
  return items.sort((a,b)=>b.time-a.time);
 }
 return {load,save,records,rejectLoaded};
}
