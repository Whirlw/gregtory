import {extent,pitch} from './render/chunks.js'
// 世界的声音：开工的机器和野外的底子，跟着镜头算每种声音多响、偏左还是偏右，交给 sound.bed 去放。
// 同一种声音只放一份，机器多了只是更响（按能量相加），所以几十台熔炉不会吵成一片，也不多占性能。
// 哪种机器出哪种声音、野外放什么写在 public/audio/audio.json 的 world 里。
const NEAR=8,FAR=64
export function ambient(sound,view,registry,reg,land){
 const {chunks}=view
 let voices=[],of=new Map(),busy=[],always=[],on=true,seen=null,trees=[],spots=-1
 sound.ready.then(d=>{
  voices=Object.entries(d.world??{})
  for(const [name,v] of voices)for(const id of v.machines??[])of.set(id,name)
 })
 const name=i=>of.get(registry[chunks.cells[i]]?.id)
 // 没有配方的机器（发电机、配电站这些）核心不报开没开工，摆着就算在响。
 const makes=new Set(Object.values(reg.recipes).map(r=>r.machine))
 const water=[]
 if(land)land.cells.forEach((k,i)=>{if(land.kinds[k].look==='water')water.push(i)})
 // 听者在镜头中心上方，拉得越远离得越高。给出一个点的远近（1 是跟前）和左右（-1 到 1）。
 function ear(){
  const [cx,cy,z,angle,reach]=view.ear(),c=Math.cos(angle),s=Math.sin(angle),up=reach*.7
  return {reach,z,at(x,y,h=z){
   const dx=x-cx,dy=y-cy,d=Math.hypot(dx,dy,(h-z)*pitch,up)
   return [d>FAR?0:Math.min(1,(NEAR/d)**1.25),Math.max(-1,Math.min(1,(dx*c-dy*s)/reach))]
  }}
 }
 function tick(){
  const e=ear(),mix={},sum={}
  const add=(n,g,p)=>{if(!g)return;const t=sum[n]??=[0,0];t[0]+=g*g;t[1]+=g*g*p}
  if(on)for(const i of [...busy,...always]){
   const n=name(i)
   if(!n)continue
   const [x,y,z]=chunks.point(i),[w,d,h]=extent(registry[chunks.cells[i]],chunks.rots[i])
   add(n,...e.at(x+(w-1)/2,y+(d-1)/2,z+(h-1)/2))
  }
  // 同一种最多响到一台贴着耳朵的 1.4 倍，所有机器合起来最多 2 倍，超过就一起压下来。
  let all=0
  for(const [n,[g,p]] of Object.entries(sum)){const a=Math.min(1.4,Math.sqrt(g));mix[n]=[a,p/g*.7];all+=a*a}
  all=Math.sqrt(all)
  if(all>2)for(const n in mix)mix[n][0]*=2/all
  if(land){
   // 机器响起来，鸟叫和风声就退下去。
   const quiet=1/(1+all),wild=(where,g,p=0)=>{g*=quiet;if(g>.02)for(const [n,v] of voices)if(v.at===where)mix[n]=[g,p]}
   if(spots!==chunks.spots.size){spots=chunks.spots.size;trees=[...chunks.spots].filter(([,s])=>s.class==='wood').map(([i])=>chunks.point(i))}
   let wood=0;for(const [x,y] of trees)wood+=e.at(x,y,0)[0]**2
   wood=Math.min(1,Math.sqrt(wood)/3)
   wild('forest',wood)
   // 风：往上走越来越大，没有树的空地上也有一点。
   wild('high',Math.max(.35*(1-wood),Math.min(1,(e.z-4)/12)))
   let river=0,side=0;for(const i of water){const [g,p]=e.at(i%chunks.w,Math.floor(i/chunks.w),0);if(g>river){river=g;side=p}}
   wild('river',river,side*.5)
  }
  sound.bed(mix)
 }
 setInterval(()=>{if(!document.hidden)tick()},250)
 return {
  // 核心每秒报一次开工的机器（锚点格）。刚开工的，声音登记了 start 的响一下。
  busy(list){
   const old=seen;seen=new Set(list);busy=list
   if(old&&on)for(const i of list)if(!old.has(i)){
    const v=voices.find(([n])=>n===name(i))?.[1]
    if(!v?.start)continue
    const [x,y,z]=chunks.point(i),[g]=ear().at(x,y,z)
    sound.cue(v.start,g)
   }
  },
  // 建造拆除之后重新认一遍：拆掉的不再响，没有配方的机器按摆着的算。
  patch(reset){
   if(reset){busy=[];seen=null;spots=-1}
   always=[]
   chunks.owner.forEach((o,i)=>{if(o===i&&name(i)&&!makes.has(registry[chunks.cells[i]].id))always.push(i)})
  },
  // 模拟暂停时机器不响，野外照常。
  run(go){on=go},
 }
}
