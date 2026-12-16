import * as T from 'three'
import atlas from './atlas.json' with {type:'json'}
// 贴图来自 GregTechRefreshed（MIT），由 scripts/art.js 合成图集。
const {size,cell,pad,cols,tiles,icons}=atlas
const index=new Map(tiles.map((name,i)=>[name,i]))
export const hasTile=name=>index.has(name)
export async function loadArt(resources){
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
 // 资源图标的图层：[贴图, 颜色]。
 function layers(id){
  const r=resources[id]??{},tint=r.tint??0xb8bcc2
  const dark=((tint>>16&255)*.62<<16)|((tint>>8&255)*.62<<8)|(tint&255)*.62
  return (icons[r.icon]??icons[r.unit==='ml'?'cell':'dust']).map(([name,mode])=>[name,mode===1?tint:mode===2?dark:0xffffff])
 }
 const urls=new Map()
 function url(id){
  if(!urls.has(id)){
   const out=document.createElement('canvas')
   out.width=out.height=16
   const ctx=out.getContext('2d'),sum=ctx.createImageData(16,16)
   for(const [name,color] of layers(id)){
    const src=canvas(name).getContext('2d').getImageData(0,0,16,16).data,c=[color>>16&255,color>>8&255,color&255]
    for(let i=0;i<1024;i+=4){
     const a=src[i+3]/255,b=sum.data[i+3]/255,o=a+b*(1-a)
     for(let k=0;k<3;k++)sum.data[i+k]=o?(src[i+k]*c[k]/255*a+sum.data[i+k]*b*(1-a))/o:0
     sum.data[i+3]=o*255
    }
   }
   ctx.putImageData(sum,0,0)
   urls.set(id,out.toDataURL())
  }
  return urls.get(id)
 }
 // 图集里没有图的物品（做成物品的机器）由调用方给画好的图，按边长分几张。
 const shots=new Map(),put=(id,set)=>shots.set(id,set)
 // 界面里的资源图标。room 是格子里放得下的边长：16 行内用，26 小格子，44 大格子。
 // 贴图只有 16×16，大格子里放大一倍；机器的缩略图每种大小各画了一张，原样放。
 function icon(id,room=16){
  const img=document.createElement('img'),set=shots.get(id)
  img.className=set&&room>16?'shot':room>=32?'icon twice':'icon'
  img.alt='';img.draggable=false;img.src=set?.[room]??url(id)
  return img
 }
 return {texture,uv,canvas,layers,icon,url,put}
}
