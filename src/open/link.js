import {REACH} from '../render/grid.js'
// 开放世界接在界面后面的那一层：main.js 照旧收发格号和旧核心样子的状态，这里换成绝对坐标、机器的 Id 和开放世界的命令，反过来也一样。
// 格号只在镜头附近有效（见 render/grid.js），所以留着不放的东西，比如选中的那台和正在采的那处，在这里记绝对坐标，每次现换。
const ALL=2**32-1
// 停下的世界和规则拒绝的命令共用一张表，撤销不了也叫 history，所以「存档对不上」在这里叫 stale。
const refusals={readonly:'这里只能看，不能改',lost:'这个世界在另一个窗口里接着玩了',unsaved:'太久没有存上，工厂先停住了',busy:'正在导出，等它做完',
 unloaded:'这里的地形还没准备好，再试一次',crash:'游戏核心出了错，停了下来',damaged:'存档有损坏，停了下来',stale:'存档和这里记着的对不上，停了下来',
 closing:'正在存好，准备离开',asleep:'刚回到这个页面，再试一次',order:'这一份已经做完或者取消了',input:'这个操作做不了',unknown:'不认识的设备'}
export function createLink({remote,stream,space,registry,reg,sandbox}){
 const kinds=new Map(registry.map((m,i)=>[m?.id,i]))
 let receive=()=>{},fail=()=>{},report=()=>{},chunks=null,state={},busy=false
 // tick 是最近听说的；at 是正在处理的这一包里的内容属于哪一 Tick。
 let tick=0,still=false,at=0,player=null,from=0,picking=null,began=0,ended='',detail=null,aim=null
 const index=({x,y,z})=>Math.max(Math.abs(x-space.x),Math.abs(y-space.y))<REACH/2?chunks.index(x,y,z):-1
 const place=i=>{const [x,y,z]=chunks.point(i);return {x,y,z}}
 const going=()=>state.speed>0&&!still&&!!state.writing&&!state.fault&&!state.asleep&&state.level!=='halt'
 // 一台机器的详情换成旧状态的字段。管道没有槽位，给空表，设备面板照样打开。
 function facts(){
  const v=detail
  if(!v)return {}
  const item=registry[kinds.get(v.machine)],anchor=index(v.anchor),faces=new Map()
  for(const p of v.ports??[]){
   const c=index(p.at)
   if(!faces.has(c))faces.set(c,[null,null,null,null,null,null])
   if(p.mode)faces.get(c)[p.face]=p
  }
  return {item,anchor,rot:v.rot,job:v.job,slots:v.slots??{},stopped:v.stopped,links:v.links,mask:v.mask,ports:[...faces],
   sockets:v.sockets?.map(s=>({...s,cell:index(s.at)}))}
 }
 function push(extra){
  if(!player)return
  // 排在第一的订单和正在采的这一份，进度由这边按 Tick 往下数；Tick 不走它们就不动。
  const queue=player.queue.map((o,k)=>k||player.wait?o:{...o,left:Math.max(1,o.left-(tick-from))})
  const spot=picking&&index(picking.origin)
  report({tick,undo:state.undo,still:still&&state.speed>0,speed:state.speed,pace:state.pace,able:!!state.writing&&!state.fault,...sandbox?{}:{stock:player.stock,tools:player.tools,queue,wait:player.wait,seen:player.seen,quests:player.quests},
   gathering:picking&&spot>=0?{...picking,cell:spot,item:reg.spots[picking.spot],left:Math.max(0,picking.left-(tick-began))}:null,
   ...facts(),index:aim?index(aim.at):-1,...extra},going()?state.speed:0)
 }
 // 看哪一格上的东西：机器记 Id，别的记坐标。
 function look(i){
  detail=null
  if(i<0){aim=null;stream.inspect(null);return}
  const o=chunks.root(i),id=chunks.machine(o)?.id
  aim={at:place(o),which:id?{id}:{at:place(o)}}
  aim.key=JSON.stringify(aim.which);stream.inspect(aim.which)
 }
 const commands={
  edit:({edits,tool})=>['place',{edits:edits.map(([i,id,links,rot=0])=>({at:place(i),id:id?registry[id].id:null,rot,links})),tool}],
  hatch:({index,face,hatch,tool})=>['hatch',{at:place(index),face,hatch,tool}],
  port:({index,face,config})=>['port',{at:place(index),face,config}],
  stop:({index})=>['stop',{at:place(index),stopped:!detail?.stopped}],
  take:({index,resource})=>['take',{at:place(index),resource,amount:ALL}],
  put:({index,resource})=>['put',{at:place(index),resource,amount:ALL}],
  give:({resource,amount})=>['give',{resource,amount}],
  void:({resource})=>['vanish',{resource,amount:ALL}],
  craft:({craft,count})=>['craft',{craft,count}],
  cancel:({id})=>['cancel',{id}],
  gather:({index,tool})=>['gather',{at:place(index),tool}],
  deliver:({quest})=>['deliver',{quest}],
  undo:()=>['undo',{}],
 }
 // 停下来的原因怎么说。没列的是程序自己的错。
 const halted=code=>['history','conflict'].includes(code)?'stale':Object.hasOwn(refusals,code)?code:'crash'
 function send(cmd){
  if(cmd.op==='select'){look(cmd.index??-1);return true}
  // 改成了没有看状态：暂停和倍速的按钮跟着它走。
  if(cmd.op==='speed'){remote.call('speed',{speed:cmd.speed,pace:cmd.pace}).catch(()=>{});return true}
  if(busy)return false
  // 拒绝总是晚一步才说，和真的问过核心一样。
  if(state.fault||!state.writing){queueMicrotask(()=>fail(state.fault?halted(state.fault):'readonly'));return true}
  const [op,args]=commands[cmd.op](cmd)
  busy=true
  remote.call('command',{op,...args}).then(value=>{busy=false;receive({wild:true,op:cmd.op,moved:typeof value==='number'?value:undefined,broke:value?.broke})},e=>{busy=false;fail(state.fault||cmd.op!=='undo'&&e.code==='history'?halted(e.code):e.code)})
  return true
 }
 const self={
  refusals,
  // 和 runtime/client.js 的 connect 同样的用法。
  connect(...all){[receive,fail,report]=all;return send},
  attach(view){chunks=view.chunks},
  built:id=>player?.built[id]??0,
  census(){
   let machines=0,pipes=0
   for(const [id,n] of Object.entries(player?.built??{}))if(registry[kinds.get(id)]?.pipe)pipes+=n;else machines+=n
   return {machines,pipes}
  },
  // 核心发来的。
  packet(buffer,t){at=tick=t;stream.packet(buffer)},
  clock(c){tick=c.tick;still=c.still;push()},
  state(s){state=s;still=s.still;if(chunks)push()},
  on:{
   // 造了几台也在这一路里，和画面的改动不一定同时到：数目变了也算变。
   player(m){const was=JSON.stringify(player?.built);player=m.value;from=at;push();if(was!==JSON.stringify(player.built))self.on.change?.()},
   gather(m){
    picking=m.value;began=at
    const h=m.harvest,key=h&&h.tick+' '+h.spot+' '+JSON.stringify(h.origin)
    if(!h||key===ended)return push()
    ended=key
    // 采掉的岩体随画面的改动一起没，不用这边再挖一次。
    push({harvest:{...h,cell:index(h.origin),gone:false}})
   },
   detail(m){if(aim&&JSON.stringify(m.which)===aim.key){detail=m.value;push()}},
   run(busy){push({busy})},
  },
  get player(){return player},
  // 镜头走远了，选中的那台已经换不回格号。
  get astray(){return !!aim&&index(aim.at)<0},
 }
 return self
}
