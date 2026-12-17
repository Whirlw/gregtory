import {BLOCK,TURN,wrap,mod} from './grid.js'
// 地面贴图的计算，只有数组，没有 Three：开放世界放在 Worker 里按块算，旧地图在主线程整张算一次，同一段代码。
export const PX=16
const ROUND=TURN*PX
const hash=(x,y,s)=>{
 let h=Math.imul(x,374761393)^Math.imul(y,668265263)^Math.imul(s,1442695041)
 h=Math.imul(h^h>>>13,1274126177)
 return ((h^h>>>16)>>>0)/4294967296
}
export {hash}
// 大色块拉远仍然可见。随机值只存稀疏格点，插值后分档，细节固定在世界坐标上。
// 格点按 TURN 的周期折回，所以 n 要整除 ROUND。grid 里先备好这一片用得到的格点。
function field(x0,y0,w,h,n,seed){
 const i0=Math.floor(x0/n),j0=Math.floor(y0/n),stride=Math.floor((x0+w)/n)-i0+2,rows=Math.floor((y0+h)/n)-j0+2,grid=new Float32Array(stride*rows),turn=ROUND/n
 for(let j=0;j<rows;j++)for(let i=0;i<stride;i++)grid[i+j*stride]=hash(wrap(i0+i,turn),wrap(j0+j,turn),seed)-.5
 return (x,y)=>{
  const u=x/n,v=y/n,fu=Math.floor(u),fv=Math.floor(v),i=fu-i0+(fv-j0)*stride,a=u-fu,b=v-fv
  return (grid[i]*(1-a)+grid[i+1]*a)*(1-b)+(grid[i+stride]*(1-a)+grid[i+stride+1]*a)*b
 }
}
// 底色、视觉高度、纹理。高度只给边沿画明暗，建造面仍是平的。
export const LOOKS={
 grass:[0x69963e,2,(x,y,f)=>{
  const a=soilGrain(x,y),blade=hash(x,y,3)
  return f*.34+a*.14+(blade>.976?.11:hash(x-1,y+1,3)>.976?-.055:0)
 }],
 dirt:[0x895737,1,(x,y,f)=>{
  const a=soilGrain(x,y),t=hash(x,y,6)
  if(t>.993)return 0xa67b55
  return f*.31+a*.17+(t<.04?-.075:hash(x-1,y,6)>.993?.1:0)
 }],
 sand:[0xdcb773,0,(x,y,f)=>{
  const line=mod(y+Math.floor(f*12)+32,9)
  return f*.18+(hash(x>>3,y>>3,8)>.55?(line===0?.09:line===1?-.07:0):0)+(hash(x,y,10)>.96?.08:0)
 }],
 rock:[0x7a8492,3,(x,y,f)=>f*.32+(grainData[(x&255)+256*(y&255)]-128)/220],
 water:[0x1c86ac,-1,(x,y,f,d)=>d<=3?.29:d<=12?.11:f*.24-.08],
}
const plain=[0x4a4f55,0,()=>0]
// 石地和石山共用一张单通道纹理。拉长的细纹随岩层起伏，不描出封闭边界。
function grainField(nx,ny,seed){
 const grid=Float32Array.from({length:nx*ny},(_,i)=>hash(i%nx,Math.floor(i/nx),seed)-.5)
 return (x,y)=>{
  const u=x*nx/256,v=y*ny/256,i=Math.floor(u),j=Math.floor(v)
  const a=i&(nx-1),b=(i+1)&(nx-1),c=(j&(ny-1))*nx,d=((j+1)&(ny-1))*nx
  const t=u-i,r=v-j
  return (grid[c+a]*(1-t)+grid[c+b]*t)*(1-r)+(grid[d+a]*(1-t)+grid[d+b]*t)*r
 }
}
// 草皮和泥土用错开的细纹打散色斑边缘，避免按方格切分底色。
const fine=grainField(32,64,23),warp=grainField(16,16,24)
const soilGrain=(x,y)=>fine(x+y*.5,y+warp(x,y)*9)
export const grainData=new Uint8Array(256*256)
function bakeGrain(){
 const warp=grainField(4,4,51),body=grainField(8,16,52),streak=grainField(16,64,53),grit=grainField(64,128,54)
 for(let y=0;y<256;y++)for(let x=0;x<256;x++){
  const v=y+warp(x,y)*29,a=body(x,v),b=streak(x,v),c=grit(x,v)
  const fleck=hash(x,y,55)
  const tone=a*85+b*42+c*24+(b>.27?24:b<-.31?-25:0)+(fleck>.978?29:fleck<.021?-21:0)
  grainData[x+y*256]=128+Math.round(tone/8)*8
 }
}
bakeGrain()
// 一块地面要的外圈：地板带 RIM 格，够算格角的斜边、离岸 16 个纹素的远近和从邻块伸过来的碎石。
// 贴图四周多留 EDGE 个纹素：岸边和坎子沿视线取邻处的颜色，最多偏出 3.4 个纹素，取到的和邻块自己画的一样。
export const RIM=3,EDGE=4
// kinds 是地板的种类 [{look,tint,solid}]，NONE 是世界以外。at(x,y) 给这一片里第几格的地板，(0,0) 是西北角，
// x、y 是西北角的绝对坐标，w、h 是格数。alone 为真是整张地图：外面没有东西，贴图不留边，地图边上也不算坎。
// 返回 data（RGBA 贴图，alpha 是地形标记）、pad（贴图四周多出的纹素）、stones 和 tufts（位置是这一片里的纹素）、
// wet（有水的 8×8 格小块）。
export const NONE=255
export function bake(kinds,at,x,y,w,h,alone){
 const M=alone?0:2*PX,pad=alone?0:EDGE,W=w*PX+2*M,H=h*PX+2*M,kind=new Uint8Array(W*H),ox=x*PX-M,oy=y*PX-M
 const solid=kinds.map(k=>k.solid!==false),water=i=>solid[i]===false
 const X=Int32Array.from({length:W},(_,i)=>wrap(ox+i,ROUND)),Y=Int32Array.from({length:H},(_,i)=>wrap(oy+i,ROUND))
 const cells=M/PX
 for(let y=-cells;y<h+cells;y++)for(let x=-cells;x<w+cells;x++){
  const own=at(x,y),n=at(x,y-1),s=at(x,y+1),e=at(x+1,y),o=at(x-1,y)
  for(let v=0;v<PX;v++)for(let u=0;u<PX;u++){
   const du=u<8?u:15-u,dv=v<8?v:15-v
   let k=own
   if(du+dv<8){
    const a=u<8?o:e,b=v<8?n:s
    if(a===b)k=a
   }
   kind[x*PX+M+u+W*(y*PX+M+v)]=k
  }
 }
 // 离另一边（水面看岸，地面看水）有几个纹素，只量到 16。两遍扫过的街区距离。
 const far=new Uint8Array(W*H).fill(16),wet=i=>water(kind[i])
 const pass=(i,j)=>{if(wet(i)!==wet(j))far[i]=1;else if(far[j]+1<far[i])far[i]=far[j]+1}
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){const i=x+W*y;if(x)pass(i,i-1);if(y)pass(i,i-W)}
 for(let y=H-1;y>=0;y--)for(let x=W-1;x>=0;x--){const i=x+W*y;if(x<W-1)pass(i,i+1);if(y<H-1)pass(i,i+W)}
 const broad=field(wrap(ox,ROUND),wrap(oy,ROUND),W,H,72,21),patch=field(wrap(ox,ROUND),wrap(oy,ROUND),W,H,19,22)
 const looks=kinds.map(k=>LOOKS[k.look]??plain),level=looks.map(l=>l[1])
 level[NONE]=0
 const tw=w*PX+2*pad,th=h*PX+2*pad,skip=M-pad,data=new Uint8Array(tw*th*4)
 // 固定日照烘进底色。另存指向低处的方向和距边缘的档位，转动时再计算侧面露出多少。
 const height=i=>level[kind[i]]
 function relief(i,x,y,z,o){
  if(x<2||y<2||x>=W-2||y>=H-2)return 0
  const l=height(i-1),r=height(i+1),t=height(i-W),b=height(i+W)
  const ll=height(i-2),rr=height(i+2),tt=height(i-2*W),bb=height(i+2*W)
  if(l===z&&r===z&&t===z&&b===z&&ll===z&&rr===z&&tt===z&&bb===z)return 0
  const dx=2*(r-l)+rr-ll,dz=2*(b-t)+bb-tt
  const low=Math.max(l,r,t,b)>z,outer=Math.max(ll,rr,tt,bb)>z
  const band=low?2:outer?3:Math.min(l,r,t,b)<z?0:1
  const turf=Math.min(z,l,r,t,b,ll,rr,tt,bb)===1&&Math.max(z,l,r,t,b,ll,rr,tt,bb)===2
  if(dx||dz){
   const k=2/Math.hypot(dx,dz)
   data[o+3]=1+2-Math.round(dx*k)+5*(2-Math.round(dz*k))+band*25+(turf?100:0)
  }
  const slope=turf?9:14
  const light=(5*dx+7*slope-4*dz)/(7*Math.hypot(dx,slope,dz))-1
  // 高处保留受光的草皮边，低处压一条接触阴影，避免亮色连到沙地上。
  const rim=Math.max(-.2,Math.min(.18,light))
  if(low)return rim*.55-(turf?.21:.14)
  if(outer)return rim*.65-(turf?.11:.06)
  return rim
 }
 for(let b=0;b<th;b++)for(let a=0;a<tw;a++){
  const u=a+skip,v=b+skip,i=u+W*v,o=4*(a+tw*b),id=kind[i]
  if(id===NONE)continue
  const x=X[u],y=Y[v],k=kinds[id],look=looks[id],z=level[id],s=water(id)
  const f=broad(x,y)+patch(x,y)*.48,d=far[i],grain=hash(x>>2,y>>1,25)
  const steps=look===LOOKS.grass||look===LOOKS.dirt?32:16
  let c=k.tint??look[0],m=look[2](x,y,f,d),warm=0
  if(m>1){c=m;m=0}
  if(s){
   // 浅水偏青，贴岸处留出断续的反光。自定义水色照常保留。
   if(k.look==='water'&&k.tint==null){
    if(d===1&&grain>.38)c=0x81ada1
    else if(d<=3)c=0x369992
    else if(d<=11+Math.floor(f*6))c=0x299eab
   }
  }else{
   m+=relief(i,u,v,z,o)
   if(d<=4)m-=d<=2?.14:.07
   warm=Math.round(m*steps/2)*2/steps
  }
  m=Math.round((1+m)*steps)/steps
  data[o]=Math.min(255,(c>>16&255)*(m+warm*.32))
  data[o+1]=Math.min(255,(c>>8&255)*m)
  data[o+2]=Math.min(255,(c&255)*(m-warm*.42))
  if(!s&&!data[o+3])data[o+3]=255
 }
 // 碎石和草的候选点在固定的格网上，再随机挪开几个纹素。落在哪一块就归哪一块，邻块伸过来的也算。
 // hx、hz 是世界上的纹素，大小和转角的随机数按它取。
 const stones=[],tufts=[],inside=(u,v)=>u>=M&&v>=M&&u<W-M&&v<H-M
 const first=(list,n,r)=>{let i=0;while(mod(list[i],n)!==r)i++;return i}
 const t0=alone?2:0
 for(let v=first(Y,5,2);v<H-t0;v+=5)for(let u=first(X,5,2);u<W-t0;u+=5){
  const x=X[u],y=Y[v],z=v+Math.floor(hash(x,y,70)*5)-2,a=u+Math.floor(hash(x,y,71)*5)-2
  if(!inside(a,z))continue
  const id=kind[a+z*W]
  if(water(id)||looks[id]!==LOOKS.grass)continue
  const f=patch(X[a],Y[z]),seed=hash(x,y,72)
  if(seed<.12+f*.46){
   const style=hash(x,y,73)<.115?1+Math.floor(hash(x,y,74)*3):0
   tufts.push({x:a-M,z:z-M,hx:X[a],hz:Y[z],style})
  }
 }
 function chip(u,v,r,sand){
  if(!inside(u,v))return
  const look=looks[kind[u+W*v]]
  if(sand?look!==LOOKS.sand:look!==LOOKS.rock&&look!==LOOKS.grass)return
  stones.push({x:u-M,z:v-M,hx:X[u],hz:Y[v],r:r/PX,sand})
 }
 for(let v=first(Y,12,0);v<H;v+=12)for(let u=first(X,12,0);u<W;u+=12){
  const i=u+v*W,look=looks[kind[i]],sand=look===LOOKS.sand
  if(sand?far[i]<16:look!==LOOKS.rock)continue
  const x=X[u],y=Y[v],seed=hash(x,y,31)
  if(seed>(sand?.23:.45)+patch(x,y)*.55)continue
  const a=u+Math.floor(hash(x,y,32)*10)-5,b=v+Math.floor(hash(x,y,33)*10)-5
  const r=hash(x,y,34)
  chip(a,b,1.8+4.2*r,sand)
  if(r>.45)chip(a+(seed>.2?7:-7),b+3,1.7,sand)
  if(r>.8)chip(a-4,b-7,2.8,sand)
 }
 const wets=[]
 for(let b=0;b<h;b+=8)for(let a=0;a<w;a+=8){
  let any=false
  for(let j=b;j<Math.min(h,b+8)&&!any;j++)for(let i=a;i<Math.min(w,a+8);i++)if(water(at(i,j))){any=true;break}
  if(any)wets.push([a,b])
 }
 return {data,pad,stones,tufts,wet:wets}
}
// 协议里一块的地板：边长 BLOCK+2*RIM，从西北外圈起逐行排。
export const floorAt=floor=>(x,y)=>floor[x+RIM+(BLOCK+2*RIM)*(y+RIM)]
