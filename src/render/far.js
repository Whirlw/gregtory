import * as T from 'three'
import {BLOCK} from './grid.js'
// 一格地从正上方看是什么颜色，小地图和远景共用。地板照它的样子，矿点用它出产的东西的颜色，树是深绿，
// 设备亮青，管道照它的颜色，山越高越亮。
const SOIL={grass:0x5d8a3a,dirt:0x895737,sand:0xcfae70,rock:0x6d7684,water:0x1c86ac},BARE=0x3a3f48
const shade=(c,f)=>[c>>16&255,c>>8&255,c&255].map(v=>Math.max(0,Math.min(255,v*f)))
export function tones(reg){
 return {
  soil:k=>shade(k?SOIL[k.look]??BARE:BARE,1),
  // item 是机器、管道、资源点或岩体的定义，z 是它在第几层。
  item(item,z){
   if(item.rock)return shade(item.cap==='sand'||/hill/.test(item.id??'')?0xc09a66:0x8b93a0,.72+z*.07)
   if(item.yields)return shade(item.class==='wood'?0x2f5527:reg.resources[Object.keys(item.yields)[0]]?.tint??0x9aa0aa,1)
   return shade(item.pipe?item.pipe.carries==='fluid'?0xa9b4c2:0xe0a03c:0x60cdff,1)
  },
 }
}
// 区域摘要：一片 SIDE×SIDE 个采样，第 l 档的一个采样是 2^l 格见方。画面上一个采样不小于 3 个画布像素，缩得越远用越粗的档。
export const SIDE=64,LEVELS=3
export const depth=unit=>Math.min(LEVELS-1,Math.max(0,Math.ceil(Math.log2(3/unit))))
// 还没装入的地方：深色底，隔四个像素的点阵，一看就知道不是地面也不是黑夜。图样的周期整除一块，块与块之间连得上。
function createVoid(){
 const data=new Uint8Array(32*32*4)
 for(let y=0;y<32;y++)for(let x=0;x<32;x++){
  const dot=(x&15)<4&&(y&15)<4||(x+8&15)<4&&(y+8&15)<4
  data.set(dot?[0x30,0x36,0x42,255]:[0x1c,0x1f,0x26,255],4*(x+32*y))
 }
 const map=new T.DataTexture(data,32,32)
 map.colorSpace=T.SRGBColorSpace;map.wrapS=map.wrapT=T.RepeatWrapping;map.needsUpdate=true
 return new T.MeshBasicMaterial({map})
}
// 各片共用一张跟着镜头的大平面，着色器里先取整到格，再丢掉不归这一片的像素：片与片之间没有缝，
// 采样的边落在哪个像素上也和世界怎么分片无关。
const REACH=8192,SKIRT=1/64
export function createFar(){
 const group=new T.Group(),tiles=new Map(),at=new T.Vector2(),plane=new T.PlaneGeometry(REACH,REACH).rotateX(-Math.PI/2).translate(0,-.02,0)
 // blank 是等着数据的片；gaps 是近景里等着装入的块，和 group 分开，两种画法各自显示。
 const blank=createVoid(),square=new T.PlaneGeometry(BLOCK+2*SKIRT,BLOCK+2*SKIRT).rotateX(-Math.PI/2),gaps=new T.Group(),pool=[],material=new T.ShaderMaterial({
  uniforms:{map:{value:null},corner:{value:new T.Vector2()},cell:{value:1},empty:{value:false}},
  vertexShader:`varying vec2 vP;
void main(){vP=position.xz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:`uniform sampler2D map;uniform vec2 corner;uniform float cell;uniform bool empty;varying vec2 vP;
void main(){
 vec2 p=floor(vP+.5)-corner,g=floor(p/cell);
 if(min(g.x,g.y)<0.||max(g.x,g.y)>=${SIDE}.)discard;
 gl_FragColor=texelFetch(map,ivec2(empty?mod(floor((vP+.5-corner)*4./cell),32.):g),0);
 #include <colorspace_fragment>
}`,
 })
 // 图样四格一轮。
 for(let i=0,{position:p,uv}=square.attributes;i<4;i++)uv.setXY(i,p.getX(i)/4,p.getZ(i)/4)
 const drop=key=>{const t=tiles.get(key);if(t){tiles.delete(key);t.mesh.removeFromParent();t.map?.dispose()}}
 return {group,gaps,tiles,drop,
  // rgba 是 SIDE×SIDE 的颜色，不给就是还在等的样子。
  add(key,level,x,y,rgba){
   drop(key)
   const s=2**level,t={mesh:new T.Mesh(plane,material)}
   if(rgba){t.map=new T.DataTexture(rgba,SIDE,SIDE);t.map.colorSpace=T.SRGBColorSpace;t.map.needsUpdate=true}
   t.mesh.frustumCulled=false
   t.mesh.onBeforeRender=()=>{
    const u=material.uniforms
    u.map.value=t.map??blank.map;u.empty.value=!t.map;u.cell.value=s;u.corner.value.set(x*SIDE*s-at.x,y*SIDE*s-at.y);material.uniformsNeedUpdate=true
   }
   tiles.set(key,t);group.add(t.mesh)
  },
  settle(x,y){at.set(x,y);for(const m of pool)m.position.set(m.userData.x-x+BLOCK/2-.5,-.02,m.userData.y-y+BLOCK/2-.5)},
  // 近景里看得见、还没装入的块：[西北角 x, y] 的列表。
  wait(list){
   list.forEach(([x,y],i)=>{
    const m=pool[i]??=gaps.add(new T.Mesh(square,blank))&&gaps.children.at(-1)
    m.userData.x=x;m.userData.y=y;m.visible=true
    m.position.set(x-at.x+BLOCK/2-.5,-.02,y-at.y+BLOCK/2-.5)
   })
   for(let i=list.length;i<pool.length;i++)pool[i].visible=false
  }}
}
