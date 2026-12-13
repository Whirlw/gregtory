import * as T from 'three'
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const stock=new Map(), mat=new T.MeshStandardMaterial({roughness:.82,flatShading:true,vertexColors:true})
function model(key,build){
 if(!stock.has(key)){
  const parts=[]
  function shape(g,x,y,h,c){
   g=g.index?g.toNonIndexed():g
   g.deleteAttribute('uv')
   const color=new T.Color(c), a=new Float32Array(g.attributes.position.count*3)
   for(let i=0;i<a.length;i+=3)color.toArray(a,i)
   g.setAttribute('color',new T.BufferAttribute(a,3))
   parts.push(g.translate(x,h,y))
  }
  const box=(x,y,h,w,d,t,c)=>shape(new T.BoxGeometry(w,t,d),x,y,h,c)
  const drum=(x,y,h,r,t,c,n=12)=>shape(new T.CylinderGeometry(r,r,t,n),x,y,h,c)
  build(box,drum)
  stock.set(key,new T.Mesh(mergeGeometries(parts),mat))
 }
 return stock.get(key)
}
const dark=0x18252f,steel=0x668292,white=0xc3d5d8,amber=0xffac40,mint=0x50ffbe
export const colors={矿石:0xd78b56,精矿:0xf2ad63,清水:0x58adff,回水:0x37d8cd,尾砂:0xe2be63,电力:0xb192ff}
export function tile(v,occupant){
 if(!v)return model('floor'+(occupant?occupant==='pipe'?'pipe':'base':''),(b)=>{
  b(0,0,-.07,.985,.985,.14,0x344451)
  b(0,0,.002,.91,.91,.007,0x30404c)
  if(occupant){
   const size=occupant==='pipe'?.48:.97
   b(.025,.025,.011,size,size,.003,0x1b2934)
  }
  for(let x of [-.42,.42])for(let y of [-.42,.42])b(x,y,.01,.035,.035,.012,0x647782)
 })
 if(v.parts)return model(v.id,(box,drum)=>{
  for(const {shape,center,size,color} of v.parts){
   if(shape==='box')box(...center,...size,color)
   else drum(...center,size[0]/2,size[2],color)
  }
 })
 const {type,tint,links}=v
 return model(type+tint+links,(b,d)=>{
  if(type==='riser'){
   d(0,0,.37,.14,.74,dark)
   d(0,0,.37,.15,.73,tint)
   for(const h of [.1,.59]){
    d(0,0,h,.205,.11,steel)
    d(0,0,h+.04,.21,.035,white)
   }
   return
  }
  if(type==='pipe'){
   for(const [i,[x,y]] of dirs.entries())if(links.includes(i)){
    const w=x?.54:.27,l=y?.54:.27
    b(x*.25,y*.25,.135,w,l,.23,dark)
    b(x*.25,y*.25,.19,w-.03,l-.03,.19,tint)
    b(x*.25,y*.25,.29,x?.5:.06,y?.5:.06,.015,white)
    b(x*.39,y*.39,.18,x?.105:.32,y?.105:.32,.29,steel)
    b(x*.39,y*.39,.33,x?.035:.28,y?.035:.28,.02,white)
   }
   d(0,0,.17,.18,.26,tint,8)
   if(links.length!==2||links[1]-links[0]!==2){d(0,0,.28,.19,.1,dark,8);d(0,0,.34,.13,.05,tint,8)}
   return
  }
  b(0,0,.08,.98,.94,.15,dark)
  b(0,0,.22,.9,.86,.26,steel)
  b(0,0,.36,.95,.91,.09,white)
  b(0,0,.41,.85,.81,.06,dark)
  for(let s of [-1,1]){
   b(s*.38,0,.46,.09,.84,.12,tint)
   b(s*.38,.43,.24,.1,.07,.24,tint)
   for(let y of [-.34,.34])b(s*.38,y,.53,.05,.05,.03,white)
  }
  b(0,.441,.23,.58,.04,.16,dark)
  for(let i=0;i<4;i++)b(-.2+i*.075,.47,.23,.034,.025,.1,steel)
  b(.18,.47,.23,.13,.025,.075,mint)
  if(type==='tank'||type==='lift'){
   d(0,0,.58,.35,.32,steel);d(0,0,.73,.37,.08,white)
   d(0,0,.78,.31,.04,dark);d(0,0,.806,.25,.025,tint)
   if(type==='tank'){d(0,0,.83,.12,.04,white);b(0,0,.86,.28,.05,.04,steel)}
   else for(let i=-1;i<=1;i++)b(i*.09,Math.abs(i)*.09,.83,.1,.105,.04,dark)
  }else if(type==='fan'||type==='wash'){
   d(0,-.04,.51,.34,.16,tint);d(0,-.04,.61,.29,.06,white);d(0,-.04,.65,.245,.04,dark)
   for(let i=0;i<8;i++)d(.18*Math.sin(i*.785),-.04+.18*Math.cos(i*.785),.68,.054,.05,tint,6)
   d(0,-.04,.7,.1,.08,white)
   b(0,.32,.5,.49,.08,.08,steel)
  }else if(type==='crate'){
   b(0,0,.57,.64,.72,.27,tint)
   for(let i of [-1,1])b(i*.21,0,.714,.065,.74,.03,white)
   for(let i=-2;i<=2;i++)b(0,i*.13,.71,.6,.023,.015,dark)
  }else{
   for(let y of [-.23,0,.23]){
    b(0,y,.55,.61,.19,.24,tint)
    b(-.08,y,.68,.41,.1,.035,white)
    b(.18,y,.69,.05,.12,.04,dark)
   }
   if(type==='press')b(0,0,.72,.22,.65,.1,steel)
   else {d(.23,-.27,.69,.115,.38,steel);d(.23,-.27,.89,.128,.07,white);d(.23,-.27,.93,.09,.02,dark)}
  }
 })
}
const dirs=[[1,0],[0,1],[-1,0],[0,-1]]
