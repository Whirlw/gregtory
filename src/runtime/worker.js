const encoder=new TextEncoder(),decoder=new TextDecoder()
const ready=WebAssembly.instantiateStreaming(fetch('/core.wasm'))
let core,monitor,selected=null,timer,speed=1,last=0,debt=0
function call(command){
 const experiment=command.op==='experiment'
 const input=encoder.encode(JSON.stringify(experiment?command.args:command))
 const address=core.reserve(input.length)
 new Uint8Array(core.memory.buffer,address,input.length).set(input)
 const length=experiment?core.experiment():core.live()
 const response=JSON.parse(decoder.decode(new Uint8Array(core.memory.buffer,core.output(),length)))
 if(response.error)throw Error(response.error)
 return experiment?{result:response}:response
}
function pulse(){
 const now=performance.now()
 debt+=Math.min(1000,now-last)*speed
 last=now
 const ticks=Math.floor(debt/50)
 debt-=ticks*50
 self.postMessage({status:call({op:'step',ticks,index:selected,monitor}),speed})
}
self.onmessage=async ({data:{protocol,id,command}})=>{
 try{
  if(protocol!==1)throw Error('protocol')
  core=(await ready).instance.exports
  if(command.op==='select'){selected=command.index;pulse();return}
  if(command.op==='speed'){pulse();speed=command.speed;pulse();return}
  const response=call(command)
  self.postMessage({protocol,id,...response})
  if(command.op==='init'){
   monitor=command.scenario.nodes.find(n=>n.key===command.scenario.monitor)?.cell
   clearInterval(timer)
   last=performance.now();debt=0;selected=null
   timer=setInterval(()=>{if(speed)pulse()},200)
  }
  if(timer)pulse()
 }catch(e){self.postMessage({protocol,id,error:e.message})}
}
