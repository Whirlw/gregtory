import * as T from 'three'
import {pitch} from './chunks.js'
// 物流线路层：按需打开的辅助视图（右侧视图栏「物流」），叠在主画布上面的一张 2D 画布，和主画布同样的像素网格。有物流的管道上画一条线（带暗边），
// 颜色只分两种：流体蓝、物品橙，和选中管道的描边同色，不看具体是哪种流体或物品。
// 路口和接机器的管口画节点，节点之间的小圆点顺着物流方向排队前进。没有物流的管道什么都不画。
// 它是抽象的示意，不参与场景的遮挡和光照：线画在所有东西上面，被机器挡住的管道也看得见。
// 单独一张画布是为了省：圆点每秒走 10 跳，只重画这一层（一张缓存好的线和节点，加上几十个小方块），主场景不跟着重画。
// 数据来自核心每秒下发一次的全表（见 sim-core.md 的「物流状态」），每格管道给出进、出的方向、档位和是不是流体。
// 一格管道从格心分成几条臂，每条臂只看自己是进还是出：出的臂圆点离开格心，进的臂走向格心。
// 圆点的间距（档位 1 低于满流量，8 单位；档位 2 满流量，4 单位）都整除 16，所以格与格、拐弯、路口上自然接得上，不用知道整条路径。
const DIRS=[[1,0,0],[0,1,0],[-1,0,0],[0,-1,0],[0,0,1],[0,0,-1]],GAPS=[8,4],RATE=10,DARK='#0b0e17'
// 线和节点的颜色、圆点的颜色（掺白的同色）：物品、流体。
const LINE=['#ff9a2e','#3fa9ff'],DOT=['#ffd7ab','#b2ddff']
export function createTraffic(canvas,chunks,camera,registry){
 const over=document.createElement('canvas'),base=document.createElement('canvas'),ctx=over.getContext('2d'),bg=base.getContext('2d')
 over.style.cssText='position:absolute;left:0;top:0;pointer-events:none'
 canvas.after(over)
 const cells=new Map(),v=new T.Vector3()
 let arms=[],motion=false,running=true,frozen=0,timer=0,dots=true,shown=false
 const now=()=>Math.floor(performance.now()*RATE/1e3)
 // 格心朝方向 d 走 t 格（竖直方向按层高算）的点，落在哪个画布像素上。
 function at(i,d,t){
  const [a,b,z]=chunks.point(i),[dx,dy,dz]=DIRS[d],x=a-chunks.grid.x,y=b-chunks.grid.y
  v.set(x+dx*t,z*pitch+.5+dz*t*pitch,y+dy*t).project(camera)
  return [Math.floor((v.x+1)*over.width/2),Math.floor((1-v.y)*over.height/2)]
 }
 // 硬边的线：沿线逐像素盖方块，不用 2D 画布自带的抗锯齿线。
 function line(g,[x0,y0],[x1,y1],size){
  const n=Math.max(Math.abs(x1-x0),Math.abs(y1-y0),1),o=size>>1
  for(let s=0;s<=n;s++)g.fillRect(Math.round(x0+(x1-x0)*s/n)-o,Math.round(y0+(y1-y0)*s/n)-o,size,size)
 }
 // 切掉四角的方块，边长 2r+1。
 const blob=(g,[x,y],r)=>{g.fillRect(x-r+1,y-r,r*2-1,r*2+1);g.fillRect(x-r,y-r+1,r*2+1,r*2-1)}
 // 线和节点画进缓存，镜头、楼层或数据变了才重排（主画面每次重画后调）。show(z)：这一层看不看得见；unit：每格的画布像素。
 function layout(show,unit){
  const nodes=[],pipe=j=>j>=0&&registry[chunks.cells[j]]?.type==='pipe',W=over.width,H=over.height,m=unit*2
  arms=[];dots=unit>=12
  for(const [i,f] of shown?cells:[]){
   if(!show(chunks.point(i)[2])||!pipe(i))continue
   const c=at(i,0,0),all=f.ins|f.outs
   if(c[0]<-m||c[1]<-m||c[0]>W+m||c[1]>H+m)continue
   let count=0
   for(let d=0;d<6;d++)if(all>>d&1){
    const e=at(i,d,.5)
    count++;arms.push({c,e,out:f.outs>>d&1,gap:GAPS[f.level-1],f})
    if(!pipe(chunks.neighbor(i,d)))nodes.push([e,f])
   }
   if(count>2)nodes.push([c,f])
  }
  bg.clearRect(0,0,W,H)
  bg.fillStyle=DARK
  for(const a of arms)line(bg,a.c,a.e,3)
  for(const [p] of nodes)blob(bg,p,3)
  for(const a of arms){bg.fillStyle=a.f.line;line(bg,a.c,a.e,1)}
  for(const [p,f] of nodes){bg.fillStyle=f.line;blob(bg,p,2)}
  frame()
 }
 // 一跳：缓存贴上去，再画圆点。镜头拉远到一格不足 12 像素时圆点挤成一片，只留线和节点。
 function frame(){
  clearTimeout(timer);timer=0
  const t=motion?running?frozen=now()%2400:frozen:0
  ctx.clearRect(0,0,over.width,over.height)
  if(!arms.length)return
  ctx.drawImage(base,0,0)
  if(!dots)return
  for(const {c,e,out,gap,f} of arms){
   ctx.fillStyle=f.dot
   for(let u=0;u<8;u++){
    if((((out?u:-u-1)-t)%gap+gap)%gap)continue
    const k=(u+.5)/8,x=Math.round(c[0]+(e[0]-c[0])*k),y=Math.round(c[1]+(e[1]-c[1])*k)
    ctx.fillRect(x-1,y,3,1);ctx.fillRect(x,y-1,1,3)
   }
  }
  if(motion&&running&&!document.hidden)timer=setTimeout(frame,(now()+1)*1e3/RATE-performance.now()+1)
 }
 return {layout,
  // list：核心给的 [格, 编码, …]。
  set(list){
   cells.clear()
   for(let k=0;k<list.length;k+=2){
    const code=list[k+1],kind=code>>14&1
    cells.set(list[k],{ins:code&63,outs:code>>6&63,level:code>>12&3,line:LINE[kind],dot:DOT[kind]})
   }
  },
  // 编辑过的格先去掉，下一次下发前不沿用旧的。
  drop(list){for(const i of list)cells.delete(i)},
  // 整层的开关，关着时什么都不画、不挂定时器。
  show(on){shown=on},
  // 动画开关和模拟是否在走：暂停时圆点停在原地，关掉动画时停在起点，都不再定时重画。
  play(on,run){motion=on;running=run;frame()},
  size(rw,rh){
   over.width=base.width=rw;over.height=base.height=rh
   over.style.width=rw+'px';over.style.height=rh+'px'
  }}
}
