export function connect(receive,fail,report){
 const worker=new Worker(new URL('./worker.js',import.meta.url),{type:'module'})
 let sequence=0,version=0,busy=false
 const post=(command,id)=>worker.postMessage({protocol:1,id,command})
 function send(command){
  if(command.op==='select'||command.op==='speed'){post(command);return true}
  if(busy)return false
  busy=true
  post({base:version,...command},++sequence)
  return true
 }
 worker.onerror=e=>fail(e.message)
 worker.onmessage=({data})=>{
  if(data.status)return report(data.status,data.speed)
  if(data.id!==sequence||!busy)return
  busy=false
  if(data.protocol!==1)return fail('protocol')
  if(data.error==='stale'||(data.base!=null&&data.base!==version))return send({op:'snapshot'})
  if(data.error)return fail(data.error)
  if(data.version!=null)version=data.version
  receive(data)
 }
 return send
}
