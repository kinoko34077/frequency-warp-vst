/** Independent durable workspace records, not one shared mutable settings slot.
 * A tab reload uses its own session record. A new tab starts from the latest
 * workspace. Only the last-workspace pointer is shared; overwriting it cannot
 * destroy any saved work. Old records remain available on demand. */
export function createWorkspaceStorage({local=()=>localStorage,session=()=>sessionStorage,id=()=>crypto.randomUUID(),now=()=>Date.now(),onStatus=()=>{}}={}){
 const prefix="fw-v2-workspace:2:",pointer=prefix+"latest",tab=prefix+"tab",legacy="frequency-warp-v2-workbench:1";
 let writer=null,last=null,lastId=null;
 function read(s,k){try{return JSON.parse(s().getItem(k)||"null")}catch{return null}}
 function load(){
  const own=read(session,tab),recent=read(local,pointer);
  const record=own?.data?own:typeof recent==="string"?read(local,prefix+recent):null;
  if(record?.data){last=JSON.stringify(record.data);lastId=record.id;return record.data}
  return read(local,legacy);
 }
 function save(data){
  const serialized=JSON.stringify(data);if(serialized===last)return true;
  if(!writer)writer=id();
  const record={id:writer,time:now(),data},raw=JSON.stringify(record);
  let durable=false,temporary=false;
  try{local().setItem(prefix+writer,raw);durable=true;local().setItem(pointer,JSON.stringify(writer));}catch{}
  try{session().setItem(tab,raw);temporary=true}catch{}
  if(durable){last=serialized;lastId=writer;onStatus("saved");return true}
  onStatus(temporary?"session":"failed");return false;
 }
 function records(){try{const storage=local(),items=[];for(let i=0;i<storage.length;i++){const k=storage.key(i);if(!k?.startsWith(prefix)||k===pointer)continue;const r=read(local,k);if(r?.data&&r.id!==lastId)items.push(r)}return items.sort((a,b)=>b.time-a.time)}catch{return []}}
 return {load,save,records};
}
