// 开放世界端到端测试共用：共用轨迹怎样变成命令。node 和浏览器都用，不依赖 node 的模块。
import {ok,same} from './store-kit.js'
// 和 crates/sim-core/tests/open_world.rs 里跑这条轨迹的世界一样，摘要才比得上。
export const SCENE={scenario:'yard',slots:24}
export const setup=(trace,more)=>({...SCENE,mode:'sandbox',height:trace.world.layers,stock:trace.world.player,generator:{id:'bare',version:1,seed:'7',params:{b:[1,'二'],a:null}},...more})
// 十万格外整片的仓库，一批就装不进一个事务。
export const yard=n=>({do:'edit',set:Array.from({length:n},(_,i)=>({at:[i%100,-5000-(i/100|0),1],id:'mini:crate',rot:0}))})
// 走完 factory 的步子，两座工厂都没事做，玩家手里还有 100 件矿石。feed 给第一座添料，它就接着走，2 件矿石压 20 Tick。
export const factory=trace=>trace.steps.slice(0,-2),feed=n=>({do:'put',at:[27,-1,0],resource:'mini:ore',amount:n,moved:n})
// 走一步。g 的 command 和 step 可以返回 Promise。
export async function act(g,s){
 const {do:op,note,fails,moved,set,...args}=s
 if(op==='expect')return
 if(op==='step')return g.step(s.ticks)
 const run=async()=>g.command(op==='edit'?'place':op,op==='edit'?{edits:set}:args)
 if(!fails){const n=await run();if(moved!==undefined)same(n,moved,JSON.stringify(s));return}
 const e=await run().then(()=>null,e=>e)
 ok(['occupied','stock','empty'].includes(e?.code),`应当拒绝：${JSON.stringify(s)}，${e?.message}`)
}
// 再走 ticks。世界静下来以后 Tick 不走，光调 step 就什么也没比，所以每次停下都往料仓添料（没有料仓就建一个）、从成品仓取一件，
// 把睡着的域和停着的机器叫醒接着走。同样的世界走出来也同样。g 还要有 tick()。返回实际走过的 Tick 数。
const FEED=[['place',{edits:[{at:[27,-1,0],id:'mini:crate',rot:0}]}],...[['put',[27,-1,0],'mini:ore',20],['take',[36,0,0],'mini:plate',1],['take',[31,1,0],'mini:plate',1]].map(([op,at,resource,amount])=>[op,{at,resource,amount}])]
export async function onward(g,ticks=600){
 const from=await g.tick(),gone=async()=>await g.tick()-from
 await g.step(ticks)
 for(let n=0;n<4&&await gone()<ticks;n++){
  const was=await gone()
  for(const [op,args] of FEED)try{await g.command(op,args)}catch(e){if(!['occupied','carry'].includes(e.code))throw e}
  await g.step(ticks-was)
  ok(await gone()>was,'叫不醒静止的世界')
 }
 return gone()
}
