import {BLOCK,MIN,MAX} from './grid.js'
import {extent} from './chunks.js'
import {RIM,NONE,hash} from './soil.js'
import {SIDE} from './far.js'
import {PACKET,HEAD,FLOOR,WIDE,JSONS,BLOCKS,TILES,FLOWS} from './wire.js'
// 试验页的假数据源：按视口协议（docs/architecture/open-world-view.md）答话，内容由坐标算出来，不接模拟。
// shift 把整个世界平移这么多格，同样的内容就能放到原点、负坐标和坐标范围两端。
// slow 是每包最多晚多少毫秒，各包晚得不一样，所以次序也是乱的；hold 为真时先攒着，等 release 放行。
// 以下给测试用：lose 为真时改动不通知，deaf 里的块（'x,y'）要了也不答。
const LAYERS=64,PLANT=256,encoder=new TextEncoder()
export function createFake(reg,{shift:[sx,sy]=[0,0],slow=0}={}){
 const ids=o=>Object.keys(o).sort(),tables={machines:ids(reg.machines),hatches:ids(reg.hatches),resources:ids(reg.resources),spots:ids(reg.spots),floors:ids(reg.floors)}
 const floor=k=>tables.floors.indexOf('base:floor_'+k),kind=k=>tables.spots.indexOf('base:'+k),def=k=>tables.machines.indexOf('base:'+k)
 const G=floor('grass'),D=floor('dirt'),S=floor('sand'),R=floor('rock'),W=floor('water'),HILL=kind('hill'),CLIFF=kind('cliff')
 const spotOf=k=>reg.spots[tables.spots[k]],machineOf=k=>reg.machines[tables.machines[k]]
 const inside=(x,y)=>x>=MIN&&x<=MAX&&y>=MIN&&y<=MAX
 // 以下的 u、v 都是平移之前的坐标。
 const noise=(u,v,n,s)=>{
  const i=Math.floor(u/n),j=Math.floor(v/n),a=u/n-i,b=v/n-j,c=a*a*(3-2*a),d=b*b*(3-2*b)
  return (hash(i,j,s)*(1-c)+hash(i+1,j,s)*c)*(1-d)+(hash(i,j+1,s)*(1-c)+hash(i+1,j+1,s)*c)*d
 }
 // 离最近的厂区中心多远。厂区每隔 PLANT 格一个，正中在四块相接的角上。
 const plant=(u,v)=>Math.max(Math.abs(u-Math.round(u/PLANT)*PLANT),Math.abs(v-Math.round(v/PLANT)*PLANT))
 const memo=new Map()
 // 一列的地形：[地板, 岩体种类, 高]。
 function column(u,v){
  const k=u*2**21+v,old=memo.get(k)
  if(old)return old
  if(memo.size>2e5)memo.clear()
  const near=plant(u,v),river=Math.abs(noise(u,v,90,1)-.5),hill=noise(u,v,38,2)-Math.max(0,26-near)*.05
  let out
  if(hill>.6&&river>.06)out=[R,noise(u,v,120,3)>.5?CLIFF:HILL,Math.min(7,1+Math.floor((hill-.6)*22))]
  else if(near>14&&river<.025)out=[W,0,0]
  else if(near>14&&river<.05)out=[S,0,0]
  else out=[hill>.55?R:noise(u,v,30,4)>.64?D:G,0,0]
  memo.set(k,out)
  return out
 }
 // 资源点的候选，每 6 格见方一个，落得下才有。
 const TREES=['tree','fir','rubber_tree'].map(kind),ORES=['copper','tin','iron','coal_seam','sulfur_rock'].map(kind),SHORE=['gravel','claypit'].map(kind),ROCK=kind('rock')
 const spots=new Map()
 function candidate(i,j){
  const key=i*2**20+j
  if(spots.has(key))return spots.get(key)
  if(spots.size>5e4)spots.clear()
  const u=i*6+Math.floor(hash(i,j,11)*3),v=j*6+Math.floor(hash(i,j,12)*3),r=hash(i,j,13),pick=l=>l[Math.floor(hash(i,j,14)*l.length)]
  const [f,,h]=column(u,v),wood=noise(u,v,50,5)>.5
  let k=h?r<.3?pick(ORES):null:f===S?r<.3?pick(SHORE):null:f===W?null:wood&&r<.8?pick(TREES):r<.05?ROCK:r<.1?pick(ORES):null,out=null
  if(k!=null&&plant(u,v)>18){
   const [w,d]=spotOf(k).size,cells=[]
   for(let b=0;b<d;b++)for(let a=0;a<w;a++)cells.push([u+a,v+b])
   const cols=cells.map(c=>column(...c))
   if(cols.every(c=>!!c[2]===!!h&&c[0]!==W&&(h||(f===S)===(c[0]===S)))){
    // 旁边有空气才看得见。上面只压一层的格按露着算也不影响，石头柱子至少两层高才算埋着。
    const bare=!h||cols.some(c=>c[2]<2)||cells.some(([a,b])=>[[1,0],[-1,0],[0,1],[0,-1]].some(([p,q])=>!column(a+p,b+q)[2]))
    out={u,v,k,cells,bare}
   }
  }
  spots.set(key,out)
  return out
 }
 const around=(u0,v0,u1,v1)=>{
  const list=[]
  for(let j=Math.floor((v0-6)/6);j<=Math.floor(v1/6);j++)for(let i=Math.floor((u0-6)/6);i<=Math.floor(u1/6);i++){const c=candidate(i,j);if(c)list.push(c)}
  return list
 }
 // 玩家的改动：拆掉的、新建的机器和管道，采掉的岩体。键都是平移之前的坐标。
 const razed=new Set(),built=new Map(),laid=new Map(),dug=new Set(),halted=new Set()
 // 一个厂区：四角机器跨四块，管网向东西两边各跨一块。Id 由厂区和序号拼成。
 const LIST=[['miner',-1,-1,0,0],['chest',6,0,0,0],['blast_furnace',-40,-2,0,1],['crusher',-12,8,0,3],['tank',10,-6,0,0],['boiler',34,-2,0,0],['assembler',-2,10,0,1],['generator',12,12,1,0]]
 const code=(p,q,k)=>String((BigInt(p+2**23)<<40n)|(BigInt(q+2**23)<<8n)|BigInt(k+1))
 function machines(u0,v0,u1,v1){
  const list=[],add=m=>{const [w,d]=extent(machineOf(m.def),m.rot);if(m.u<=u1&&m.u+w>u0&&m.v<=v1&&m.v+d>v0)list.push(m)}
  for(let q=Math.round((v0-60)/PLANT);q<=Math.round((v1+60)/PLANT);q++)for(let p=Math.round((u0-60)/PLANT);p<=Math.round((u1+60)/PLANT);p++)LIST.forEach(([n,a,b,z,rot],k)=>{
   const id=code(p,q,k)
   if(!razed.has(id)&&!built.has(id))add({id,u:p*PLANT+a,v:q*PLANT+b,z,rot,def:def(n),run:k%2===0})
  })
  for(const m of built.values())add(m)
  return list
 }
 // 管道：一格一条，links 是连接。厂区里一条物品管从箱子往东走到锅炉旁，再上一层折返；一条流体管往西跨两块。
 const route=[]
 {
  const line=(name,points)=>{
   const trail=[points[0]]
   for(const p of points.slice(1))while(String(trail.at(-1))!==String(p)){const c=[...trail.at(-1)],k=c.findIndex((v,i)=>v!==p[i]);c[k]+=Math.sign(p[k]-c[k]);trail.push(c)}
   trail.forEach((c,i)=>{
    let links=0
    for(const o of [trail[i-1],trail[i+1]])if(o)links|=1<<[[1,0,0],[0,1,0],[-1,0,0],[0,-1,0],[0,0,1],[0,0,-1]].findIndex(s=>s.every((v,j)=>c[j]+v===o[j]))
    route.push([...c,def(name),links])
   })
  }
  line('item_pipe',[[7,0,0],[33,0,0]]);line('item_pipe',[[20,1,1],[20,6,1],[40,6,1],[40,6,3]]);line('fluid_pipe',[[-2,3,0],[-38,3,0],[-38,1,0]])
 }
 function pipes(u0,v0,u1,v1){
  const list=[]
  for(let q=Math.round((v0-60)/PLANT);q<=Math.round((v1+60)/PLANT);q++)for(let p=Math.round((u0-60)/PLANT);p<=Math.round((u1+60)/PLANT);p++)for(const [a,b,z,d,l] of route){
   const u=p*PLANT+a,v=q*PLANT+b
   if(u>=u0&&u<=u1&&v>=v0&&v<=v1&&!laid.has([u,v,z].join()))list.push([u,v,z,d,l])
  }
  for(const c of laid.values())if(c[3]!=null&&c[0]>=u0&&c[0]<=u1&&c[1]>=v0&&c[1]<=v1)list.push(c)
  return list
 }
 const row=m=>[m.id,m.u+sx,m.v+sy,m.z,m.def,m.rot,m.mask??0,(m.run&&!halted.has(m.id)?1:0)|(halted.has(m.id)?2:0),
  (machineOf(m.def).sockets??[]).slice(0,m.full?9:1).flatMap(s=>{
   const [w,d]=machineOf(m.def).size??[1,1,1],[a,b,c]=s.cell??[0,0,0],f=typeof s.face==='string'?['east','south','west','north','up','down'].indexOf(s.face):s.face,id=s.hatch??s.accepts?.[0]??tables.hatches[0]
   return [[...[[a,b],[d-1-b,a],[w-1-a,d-1-b],[b,w-1-a]][m.rot],c,f<4?(f+m.rot)%4:f,tables.hatches.indexOf(id)+1,0]]
  })]
 // 一块的内容，布局照协议。
 function block(bx,by,rev){
  const x0=bx*BLOCK,y0=by*BLOCK,u0=x0-sx,v0=y0-sy,floors=new Uint8Array(FLOOR*FLOOR),n=WIDE*WIDE,kinds=new Uint8Array(n),tops=new Uint8Array(n),odd=[]
  for(let b=0;b<FLOOR;b++)for(let a=0;a<FLOOR;a++)floors[a+b*FLOOR]=inside(x0+a-RIM,y0+b-RIM)?column(u0+a-RIM,v0+b-RIM)[0]:NONE
  const at=(x,y)=>x+1+WIDE*(y+1),ring=c=>c>=-1&&c<=BLOCK
  let hard=false
  for(let y=-1;y<=BLOCK;y++)for(let x=-1;x<=BLOCK;x++){
   if(!inside(x0+x,y0+y)){odd.push([at(x,y),0,255]);continue}
   const [,k,h]=column(u0+x,v0+y)
   if(h){kinds[at(x,y)]=k+1;tops[at(x,y)]=h;hard=true}
   for(let z=0;z<h;z++)if(dug.has([u0+x,v0+y,z].join()))odd.push([at(x,y),z,0])
  }
  const near=around(u0-1,v0-1,u0+BLOCK,v0+BLOCK)
  for(const s of near)for(const [u,v] of s.cells){
   const x=u-u0,y=v-v0
   if(ring(x)&&ring(y)&&tops[at(x,y)])odd.push([at(x,y),0,shown(s)?0:255])
  }
  const own=near.filter(s=>s.cells.some(([u,v])=>u>=u0&&v>=v0&&u<u0+BLOCK&&v<v0+BLOCK)),list=machines(u0,v0,u0+BLOCK-1,v0+BLOCK-1).map(row),tubes=pipes(u0,v0,u0+BLOCK-1,v0+BLOCK-1)
  const sizes=[HEAD,FLOOR*FLOOR,hard?2*n:0,4*odd.length,16*own.length,list.reduce((s,m)=>s+24+8*m[8].length,0),8*tubes.length],offs=[]
  let size=0
  for(const s of sizes){offs.push(size);size+=s+3&~3}
  const out=new Uint8Array(size),v=new DataView(out.buffer),u32=(a,x)=>v.setUint32(a,x,true),i32=(a,x)=>v.setInt32(a,x,true),u16=(a,x)=>v.setUint16(a,x,true)
  i32(0,bx);i32(4,by);u32(8,rev);u32(12,offs[1]);u32(16,hard?offs[2]:0)
  ;[[20,3,odd],[28,4,own],[36,5,list],[44,6,tubes]].forEach(([a,k,l])=>{u32(a,offs[k]);u32(a+4,l.length)})
  out.set(floors,offs[1]);if(hard){out.set(kinds,offs[2]);out.set(tops,offs[2]+n)}
  odd.forEach(([c,z,k],i)=>{const a=offs[3]+4*i;u16(a,c);out[a+2]=z;out[a+3]=k})
  own.forEach((s,i)=>{const a=offs[4]+16*i;i32(a,s.u+sx);i32(a+4,s.v+sy);u16(a+8,0);u16(a+10,s.k);out[a+12]=shown(s)?1:0})
  let a=offs[5]
  for(const [id,x,y,z,d,rot,mask,flags,faces] of list){
   const big=BigInt(id)
   u32(a,Number(big&0xffffffffn));u32(a+4,Number(big>>32n));i32(a+8,x);i32(a+12,y);u16(a+16,z);u16(a+18,d);out.set([rot,mask,flags,faces.length],a+20);a+=24
   for(const [dx,dy,dz,f,h,r] of faces){out.set([dx,dy,dz,f],a);u16(a+4,h);u16(a+6,r);a+=8}
  }
  tubes.forEach(([x,y,z,d,l],i)=>{const a=offs[6]+8*i;u16(a,x-u0+BLOCK*(y-v0));u16(a+2,z);u16(a+4,d);out[a+6]=l})
  return out
 }
 const solid=(u,v,z)=>column(u,v)[2]>z&&!dug.has([u,v,z].join())
 const shown=s=>s.bare||s.cells.some(([u,v])=>!solid(u,v,1)||[[1,0],[-1,0],[0,1],[0,-1]].some(([p,q])=>!solid(u+p,v+q,0)))
 // 区域摘要：每个采样取西北角那一格。
 function tile(level,tx,ty,rev){
  const out=new Uint8Array(16+4*SIDE*SIDE),v=new DataView(out.buffer),step=2**level,u0=tx*SIDE*step-sx,v0=ty*SIDE*step-sy,w=SIDE*step
  v.setInt32(0,tx,true);v.setInt32(4,ty,true);v.setUint32(8,rev,true);v.setUint32(12,level,true)
  const put=(u,v,f)=>{const a=Math.floor((u-u0)/step),b=Math.floor((v-v0)/step);if(a>=0&&b>=0&&a<SIDE&&b<SIDE)f(16+4*(a+SIDE*b))}
  for(let b=0;b<SIDE;b++)for(let a=0;a<SIDE;a++){
   const u=u0+a*step,v=v0+b*step
   if(!inside(u+sx,v+sy)){out[16+4*(a+SIDE*b)]=NONE;continue}
   const [f,k,h]=column(u,v)
   out.set(h?[f,k+1,h-1,0]:[f,0,0,0],16+4*(a+SIDE*b))
  }
  for(const s of around(u0,v0,u0+w,v0+w))if(!column(s.u,s.v)[2])for(const [u,v] of s.cells)put(u,v,a=>out[a+3]=16+s.k)
  for(const [u,v,z,d] of pipes(u0,v0,u0+w-1,v0+w-1))put(u,v,a=>{out[a+2]=z;out[a+3]=machineOf(d).pipe.carries==='fluid'?3:2})
  for(const m of machines(u0,v0,u0+w-1,v0+w-1)){const [w,d]=extent(machineOf(m.def),m.rot);for(let b=0;b<d;b++)for(let a=0;a<w;a++)put(m.u+a,m.v+b,i=>{out[i+2]=m.z;out[i+3]=1})}
  return out
 }
 const held=new Map(),loose=new Map(),log=[],waiting=[]
 let receive,rev=1,gen=0,watch=null,timers=0,seed=1,clock=0
 const self={
  tables,held,loose,log,waiting,hold:false,slow,lose:false,deaf:new Set(),
  get rev(){return rev},get watch(){return watch},
  connect(f){receive=f;post([part(JSONS,{type:'hello',layers:LAYERS,...tables})]);clock=setInterval(beat,1000);return commands=>{for(const c of commands){log.push(c.op);ops[c.op]?.(c)}}},
  // 放行攒着的包，order 给出先后（下标的数组），不给就按原来的次序。
  release(order){const list=waiting.splice(0);for(const k of order??list.keys())receive(list[k])},
  // 改世界，坐标都是绝对的：raze 机器 Id，build 机器，lay 管道 [x,y,z,ID,连接]（ID 为 null 是拆），dig 岩体的格，halt 停机的 Id。
  edit({raze=[],build=[],lay=[],dig=[],halt=[]}){
   const set=[],touched=new Set(),touch=(x0,y0,x1,y1)=>{for(let b=Math.floor(y0/BLOCK);b*BLOCK<=y1;b++)for(let a=Math.floor(x0/BLOCK);a*BLOCK<=x1;a++)touched.add(a+','+b)}
   const ground=m=>{const [w,d]=extent(machineOf(m.def),m.rot);touch(m.u+sx,m.v+sy,m.u+sx+w-1,m.v+sy+d-1)}
   const find=id=>built.get(id)??(()=>{const n=BigInt(id),p=Number(n>>40n)-2**23,q=Number(n>>8n&0xffffffffn)-2**23,k=Number(n&255n)-1;return machines(p*PLANT-60,q*PLANT-60,p*PLANT+60,q*PLANT+60).find(m=>m.id===id)})()
   for(const id of raze){ground(find(id));built.delete(id);razed.add(id)}
   for(const b of build){const m={id:b.id,u:b.x-sx,v:b.y-sy,z:b.z??0,rot:b.rot??0,def:tables.machines.indexOf(b.machine),run:false,full:b.full};built.set(m.id,m);razed.delete(m.id);ground(m);set.push(row(m))}
   for(const id of halt){halted.has(id)?halted.delete(id):halted.add(id);const m=find(id);ground(m);set.push(row(m))}
   const tubes=lay.map(([x,y,z,id,links])=>{const d=id==null?null:tables.machines.indexOf(id);laid.set([x-sx,y-sy,z].join(),[x-sx,y-sy,z,d,links]);touch(x,y,x,y);return [x,y,z,d,links]})
   const open=new Set()
   const before=dig.length?around(Math.min(...dig.map(d=>d[0]))-sx-2,Math.min(...dig.map(d=>d[1]))-sy-2,Math.max(...dig.map(d=>d[0]))-sx+2,Math.max(...dig.map(d=>d[1]))-sy+2).filter(s=>!shown(s)&&column(s.u,s.v)[2]):[]
   for(const [x,y,z] of dig){dug.add([x-sx,y-sy,z].join());touch(x-1,y-1,x+1,y+1)}
   const bare=before.filter(shown).map(s=>{for(const [u,v] of s.cells){open.add([u+sx,v+sy,0].join());touch(u+sx-1,v+sy-1,u+sx+1,v+sy+1)}return [s.u+sx,s.v+sy,0]})
   const list=[],to=++rev
   for(const k of touched){const h=held.get(k);if(h){list.push([...k.split(',').map(Number),h.hold,h.rev]);h.rev=to;h.at=performance.now()}}
   if(list.length&&!self.lose)post([part(JSONS,{type:'patch',to,blocks:list,set,gone:raze,pipes:tubes,air:[...dig,...[...open].map(k=>k.split(',').map(Number))],bare})])
  },
  stop(){clearInterval(clock)},
 }
 const post=parts=>{
  const n=16+parts.reduce((s,p)=>s+16+(p.bytes.length+3&~3),0),out=new Uint8Array(n),v=new DataView(out.buffer)
  ;[PACKET,7,n,parts.length].forEach((x,i)=>v.setUint32(4*i,x,true))
  let a=16
  for(const p of parts){[p.kind,p.bytes.length,p.gen,p.req].forEach((x,i)=>v.setUint32(a+4*i,x,true));out.set(p.bytes,a+16);a+=16+(p.bytes.length+3&~3)}
  if(self.hold)return waiting.push(out.buffer)
  const late=self.slow*hash(seed++,0,99)
  late?setTimeout(()=>receive(out.buffer),late):queueMicrotask(()=>receive(out.buffer))
 }
 const part=(kind,bytes,req=0,g=gen)=>({kind,bytes:bytes instanceof Uint8Array?bytes:encoder.encode(JSON.stringify(bytes)),gen:g,req})
 const ops={
  watch(w){watch=w;gen=w.gen;if(w.lod==='near')dynamic(true)},
  fetch({gen:g,list}){
   // 每块单独一包，慢的不拖累快的。
   for(const [a,b,req] of list)if(!self.deaf.has(a+','+b)){held.set(a+','+b,{hold:req,rev,at:0});post([part(BLOCKS,block(a,b,rev),req,g)])}
  },
  drop({list}){for(const k of list)held.delete(k.join())},
  tiles({gen:g,list}){for(const [l,a,b,req] of list){loose.set([l,a,b].join(),req);post([part(TILES,tile(l,a,b,rev),req,g)])}},
  loose({list}){for(const k of list)loose.delete(k.join())},
  detail({which}){if(which)post([part(JSONS,{type:'detail',which,value:which.id?{id:which.id}:null})])},
 }
 const span=()=>{const [a,b,c,d]=watch.rect;return [a*BLOCK-sx,b*BLOCK-sy,c*BLOCK+BLOCK-1-sx,d*BLOCK+BLOCK-1-sy]}
 function dynamic(all){
  const on=machines(...span()).filter(m=>m.run&&!halted.has(m.id)).map(m=>m.id)
  post([part(JSONS,{type:'run',all,on})])
 }
 // 每秒一次：物流流量和最近改过的块的版本。
 function beat(){
  if(!watch)return
  const now=performance.now(),list=[...held].filter(([,h])=>h.at&&now-h.at<3000).map(([k,h])=>[...k.split(',').map(Number),h.hold,h.rev]),parts=[]
  if(list.length)parts.push(part(JSONS,{type:'check',list}))
  if(watch.lod==='near'){
   const l=pipes(...span()).filter(p=>p[2]>=watch.z[0]&&p[2]<=watch.z[1]).slice(0,4096),out=new Uint8Array(8+16*l.length),v=new DataView(out.buffer)
   v.setUint32(0,l.length,true)
   l.forEach(([x,y,z,d,links],i)=>{
    // 连着两面的，从编号大的流向编号小的。
    const ins=links&-links,outs=links&~ins
    ;[x+sx,y+sy,z,ins|outs<<6|2<<12|(machineOf(d).pipe.carries==='fluid')<<14].forEach((n,k)=>v.setInt32(8+16*i+4*k,n,true))
   })
   parts.push(part(FLOWS,out))
  }
  if(parts.length)post(parts)
 }
 self.block=block;self.tile=tile;self.column=(x,y)=>column(x-sx,y-sy);self.machines=(a,b,c,d)=>machines(a-sx,b-sy,c-sx,d-sy).map(row)
 self.buried=(x0,y0,x1,y1)=>around(x0-sx,y0-sy,x1-sx,y1-sy).filter(s=>column(s.u,s.v)[2]&&!shown(s)).map(s=>[s.u+sx,s.v+sy,tables.spots[s.k]])
 return self
}
