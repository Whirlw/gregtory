import * as T from 'three'
import atlas from './atlas.json' with {type:'json'}
// 贴图来自 GregTechRefreshed（MIT），由 scripts/art.js 合成图集。
const {size,cell,pad,cols,tiles,icons}=atlas
const index=new Map(tiles.map((name,i)=>[name,i]))
export const hasTile=name=>index.has(name)
const split=c=>[c>>16&255,c>>8&255,c&255],mix=(a,b,t)=>a.map((v,k)=>v+(b[k]-v)*t)
// 工具模板的灰度换成材料的颜色：暗处是 dark，亮度 MID 处是 tint，最亮是 light，中间线性过渡。
// grain 让每个像素的明暗按位置错开一点，表面看着粗；描边（很暗的像素）不动。图案是固定的，同一种材料的工具每次画出来都一样。
const MID=.68
function coat({dark,tint,light,grain=0}){
 const [a,b,c]=[dark,tint,light].map(split)
 return (rgb,i)=>{
  const x=i%16,y=i>>4,noise=((x*73856093^y*19349663)>>>3)%7/6-.5
  let l=(rgb[0]*.3+rgb[1]*.59+rgb[2]*.11)/255
  if(l>.25)l=Math.min(1,Math.max(0,l+noise*grain/100))
  return l<MID?mix(a,b,l/MID):mix(b,c,(l-MID)/(1-MID))
 }
}
// 机器缩略图的边长：小格子、大格子。大格子那张由样式放大一倍，颗粒和放大的物品图标一样粗。
// 两张都放进格子里，由样式按 .big 显示其中一张。
export const SHOT=[22,18]
function picture(cls,src){
 const i=document.createElement('img')
 i.className=cls;i.alt='';i.draggable=false;i.src=src
 return i
}
export function pair(set){
 const s=document.createElement('span')
 s.className='shot';s.append(...set.map(src=>picture('',src)))
 return s
}
export async function loadArt(resources,materials={}){
 const image=new Image()
 image.src='/art/atlas.png'
 await image.decode()
 const texture=new T.Texture(image)
 texture.colorSpace=T.SRGBColorSpace
 // 放大缩小都取最近的贴图像素，不建多级纹理：任何缩放下都是硬边缘。
 texture.magFilter=texture.minFilter=T.NearestFilter
 texture.generateMipmaps=false
 texture.needsUpdate=true
 function origin(name){
  const i=index.get(name)
  if(i==null)throw Error('未知贴图 '+name)
  return [i%cols*cell+pad,Math.floor(i/cols)*cell+pad]
 }
 // 16×16 贴图在图集中的 [u, v, 宽, 高]，v 自下而上。
 function uv(name){
  const [x,y]=origin(name)
  return [x/size,1-(y+16)/size,16/size,16/size]
 }
 function canvas(name){
  const c=document.createElement('canvas'),[x,y]=origin(name)
  c.width=c.height=16
  c.getContext('2d').drawImage(image,x,y,16,16,0,0,16,16)
  return c
 }
 // 资源图标的图层：[贴图, 颜色, 模式]。
 function layers(id){
  const r=resources[id]??{},tint=r.tint??0xb8bcc2
  const dark=((tint>>16&255)*.62<<16)|((tint>>8&255)*.62<<8)|(tint&255)*.62
  return (icons[r.icon]??icons[r.unit==='ml'?'cell':'dust']).map(([name,mode])=>[name,mode===1||mode===3?tint:mode===2?dark:0xffffff,mode])
 }
 // 工具的材料；数据包里整件写出来的工具没有材料，用它自己的主色配一套。
 function material(id){
  const r=resources[id],m=materials[r.tool?.material]
  if(m)return m
  const tint=r.tint??0xb8bcc2,[s,l]=[[0,0,0],[255,255,255]].map((c,k)=>mix(split(tint),c,k?.6:.75).reduce((n,v)=>n<<8|v,0))
  return {dark:s,tint,light:l}
 }
 const urls=new Map()
 function url(id){
  if(!urls.has(id)){
   const out=document.createElement('canvas')
   out.width=out.height=16
   const ctx=out.getContext('2d'),sum=ctx.createImageData(16,16)
   for(const [name,color,mode] of layers(id)){
    const src=canvas(name).getContext('2d').getImageData(0,0,16,16).data,c=split(color),paint=mode===3&&coat(material(id))
    for(let i=0;i<1024;i+=4){
     const a=src[i+3]/255,b=sum.data[i+3]/255,o=a+b*(1-a)
     const top=paint?paint(src.subarray(i,i+3),i/4):c.map((v,k)=>src[i+k]*v/255)
     for(let k=0;k<3;k++)sum.data[i+k]=o?(top[k]*a+sum.data[i+k]*b*(1-a))/o:0
     sum.data[i+3]=o*255
    }
   }
   ctx.putImageData(sum,0,0)
   urls.set(id,out.toDataURL())
  }
  return urls.get(id)
 }
 // 图集里没有图的物品（做成物品的机器）由调用方给画好的图：行内用的 16 像素那张，和格子用的一对。
 const shots=new Map(),put=(id,small,set)=>shots.set(id,{small,set})
 // 界面里的资源图标。cell 为真是放在格子里的：16×16 的贴图在大格子里由样式放大一倍，机器的缩略图大小格子各有一张。
 function icon(id,cell){
  const own=shots.get(id)
  return own&&cell?pair(own.set):picture('icon',own?.small??url(id))
 }
 return {texture,uv,canvas,layers,icon,url,put}
}
