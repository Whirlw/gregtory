import * as T from 'three'
import atlas from './atlas.json' with {type:'json'}
// 贴图来自 GregTechRefreshed（MIT），由 scripts/art.js 合成图集。
const {size,cell,pad,cols,tiles,icons}=atlas
const index=new Map(tiles.map((name,i)=>[name,i]))
export const hasTile=name=>index.has(name)
// 格子里图标的边长：小格子、大格子，都是一个像素对一个界面像素，和文字、边框一样粗。
// 两张都放进格子里，由样式按 .big 显示其中一张。
export const SHOT=[22,36]
function picture(cls,fill){
 const i=document.createElement('img')
 i.className=cls;i.alt='';i.draggable=false;fill(i)
 return i
}
export function pair(set){
 const s=document.createElement('span')
 s.className='shot';s.append(...set.map(fill=>picture('',fill)))
 return s
}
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
 // 图集里有没有这个物品图案。
 const drawn=icon=>Object.hasOwn(icons,icon)
 // 物品图案按图层叠：[贴图, 颜色]。贴在仓库箱盖上，也给还没建模的物品占位。
 function layers(id){
  const r=resources[id]??{},tint=r.tint??0xb8bcc2
  const dark=((tint>>16&255)*.62<<16)|((tint>>8&255)*.62<<8)|(tint&255)*.62
  return (icons[r.icon]??icons[r.unit==='ml'?'cell':'dust']).map(([name,mode])=>[name,mode===1?tint:mode===2?dark:0xffffff])
 }
 // 界面里的物品图标由 catalog.js 登记，画好后原地补上：行内用的 16 像素那张，和格子用的一对。cell 为真是放在格子里的。
 const shots=new Map(),put=(id,small,set,swing)=>shots.set(id,{small,set,swing})
 const icon=(id,cell)=>cell?pair(shots.get(id).set):picture('icon',shots.get(id).small)
 return {texture,uv,drawn,layers,icon,put,swing:id=>shots.get(id)?.swing?.()}
}
