import {BLOCK} from './grid.js'
import {RIM,NONE} from './soil.js'
import {SIDE} from './far.js'
// 视口协议的解码，布局见 docs/architecture/open-world-view.md。全部小端，各段按 4 字节对齐。
export const PACKET=0x31505647,HEAD=64,FLOOR=BLOCK+2*RIM,WIDE=BLOCK+2
export const JSONS=1,BLOCKS=2,TILES=3,FLOWS=4
const text=new TextDecoder()
// 拆开一包：{session, parts:[{kind, gen, req, bytes}]}，bytes 是原缓冲上的视图。
export function unpack(buffer){
 const v=new DataView(buffer),parts=[]
 if(v.getUint32(0,true)!==PACKET||v.getUint32(8,true)!==buffer.byteLength)throw Error('视口包不完整')
 for(let k=v.getUint32(12,true),at=16;k--;){
  const [kind,size,gen,req]=[0,4,8,12].map(d=>v.getUint32(at+d,true))
  parts.push({kind,gen,req,bytes:new Uint8Array(buffer,at+16,size)})
  at+=16+(size+3&~3)
 }
 return {session:v.getUint32(4,true),parts}
}
export const json=bytes=>JSON.parse(text.decode(bytes))
const ID=(lo,hi)=>String((BigInt(hi)<<32n)|BigInt(lo))
// 机器的一条，二进制的和 JSON 里的数组都变成 chunks.js 要的样子。
// faces 是 [dx,dy,dz,面,舱室编号+1,资源编号+1]，0 是没有。
function machine(t,id,x,y,z,def,rot,mask,flags,faces){
 const ports=[null,null,null,null,null,null],hatches=new Map()
 for(const [dx,dy,dz,f,hatch,resource] of faces){
  if(!dx&&!dy&&!dz)ports[f]=resource?{resource:t.resources[resource-1]}:{}
  if(hatch){
   const k=[dx,dy,dz].join()
   if(!hatches.has(k))hatches.set(k,[[x+dx,y+dy,z+dz],[null,null,null,null,null,null]])
   hatches.get(k)[1][f]=t.hatches[hatch-1]
  }
 }
 return {id,x,y,z,kind:t.machines[def],rot,mask,ports,hatches:[...hatches.values()],running:!!(flags&1),stopped:!!(flags&2),
  // 外观变没变只比这一串，运转状态不算。
  sign:[x,y,z,def,rot,mask,faces.join(';')].join('|')}
}
// t 是 hello 里的内容表换成本机的定义：machines 是 registry 的下标，hatches、resources 是 ID，spots、floors 是定义。
export function block(bytes,t){
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),u32=a=>v.getUint32(a,true),i32=a=>v.getInt32(a,true),u16=a=>v.getUint16(a,true)
 const x=i32(0)*BLOCK,y=i32(4)*BLOCK,rocks=[],spots=[],machines=[],pipes=[],at=u32(16)
 if(at){
  const n=WIDE*WIDE
  for(let k=0;k<n;k++)for(let z=0;z<bytes[at+n+k];z++)(rocks[z]??=new Uint8Array(n))[k]=bytes[at+k]
 }
 for(let k=u32(24),a=u32(20);k--;a+=4)(rocks[v.getUint8(a+2)]??=new Uint8Array(WIDE*WIDE))[u16(a)]=v.getUint8(a+3)
 for(let k=u32(32),a=u32(28);k--;a+=16)spots.push({x:i32(a),y:i32(a+4),z:u16(a+8),item:t.spots[u16(a+10)],bare:!!(v.getUint8(a+12)&1)})
 for(let k=u32(40),a=u32(36);k--;){
  const faces=[],n=v.getUint8(a+23),m=a
  a+=24
  for(let j=0;j<n;j++,a+=8)faces.push([bytes[a],bytes[a+1],bytes[a+2],bytes[a+3],u16(a+4),u16(a+6)])
  machines.push(machine(t,ID(u32(m),u32(m+4)),i32(m+8),i32(m+12),u16(m+16),u16(m+18),bytes[m+20],bytes[m+21],bytes[m+22],faces))
 }
 for(let k=u32(48),a=u32(44);k--;a+=8){const c=u16(a);pipes.push([x+c%BLOCK,y+Math.floor(c/BLOCK),u16(a+2),t.machines[u16(a+4)],bytes[a+6]])}
 return {x,y,rev:u32(8),floor:bytes.slice(u32(12),u32(12)+FLOOR*FLOOR),rocks,spots,machines,pipes}
}
// patch 里的改动换成 chunks.apply 要的样子。
export const change=(p,t)=>({rev:p.to,set:(p.set??[]).map(m=>machine(t,...m)),gone:p.gone??[],air:p.air??[],bare:p.bare??[],
 pipes:(p.pipes??[]).map(([x,y,z,def,links])=>[x,y,z,def==null?0:t.machines[def],links])})
// 一片区域摘要画成 SIDE×SIDE 的颜色。每个采样 4 字节：地板、岩体种类加一、最高的东西在第几层、上面是什么。
// 最后一个字节：0 没有，1 机器，2 物品管道，3 流体管道，16 起是资源点的编号加 16。
export function tile(bytes,t,tone){
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),rgba=new Uint8Array(SIDE*SIDE*4),cache=new Map()
 const machine={},pipes=[{pipe:{carries:'item'}},{pipe:{carries:'fluid'}}]
 const color=(floor,rock,z,top)=>top>=16?tone.item(t.spots[top-16],0):top?tone.item(top===1?machine:pipes[top-2],z):rock?tone.item(t.spots[rock-1],z):floor===NONE?[0x0b,0x0e,0x17]:tone.soil(t.floors[floor])
 for(let k=0;k<SIDE*SIDE;k++){
  const a=16+4*k,key=v.getUint32(a,true)
  let c=cache.get(key)
  if(!c)cache.set(key,c=[...color(bytes[a],bytes[a+1],bytes[a+2],bytes[a+3]),255])
  rgba.set(c,4*k)
 }
 return {x:v.getInt32(0,true),y:v.getInt32(4,true),level:v.getUint32(12,true),rgba}
}
export function flows(bytes){
 const v=new DataView(bytes.buffer,bytes.byteOffset,8)
 return {list:new Int32Array(bytes.buffer,bytes.byteOffset+8,4*v.getUint32(0,true)),cut:!!(v.getUint32(4,true)&1)}
}
