import * as T from 'three'
import {HOME,mod} from './grid.js'
import {PX,hash,grainData} from './soil.js'
// 地面：地基是一张不变的平面，每格一种地板（草、土、沙、岩、水……），没有高低。
// 一片地面是一张贴图，每格 16 个纹素，一个纹素就是模型的一个单位（1/16 格），缩放 1 时占 2 个画布像素，和机器表面的纹理一样粗细。
// 两种地板的交界不走格线的直角：一格的某个角上，横竖两个邻格是同一种别的地板时，这个角切掉半格让给它，
// 所以斜着排的格子连成一条 45° 的直边，河岸是折线，不是台阶。
// 纹素的 alpha 存地形标记：0 是水，255 是平地，其余是交界的朝向和位置。贴图怎么算见 soil.js。
// 旧地图整张是一片，开放世界一块一片，装入和释放都在这里。
export const rockGrain=new T.DataTexture(grainData,256,256,T.RedFormat)
rockGrain.magFilter=rockGrain.minFilter=T.NearestFilter
rockGrain.generateMipmaps=false;rockGrain.needsUpdate=true
// 碎石只用一个低面数网格。底部埋进地表，旋转镜头时轮廓、受光面和投影都跟随场景。
function pebble(){
 const geometry=new T.IcosahedronGeometry(1,0),pos=geometry.attributes.position
 for(let i=0;i<pos.count;i++){
  const x=pos.getX(i),y=pos.getY(i),z=pos.getZ(i)
  pos.setXYZ(i,x+.14*y,Math.max(-.24,y+.13*x-.1*z),z)
 }
 geometry.computeVertexNormals()
 // 同一切面保持整块明暗，近地的顶点再压暗，补足小于阴影纹素的接触阴影。
 const colors=new Float32Array(pos.count*3)
 for(let i=0;i<pos.count;i++){
  const tone=geometry.attributes.normal.getY(i)>.72?1.35:.9
  colors.fill(pos.getY(i)<=0?.4:tone,3*i,3*i+3)
 }
 geometry.setAttribute('color',new T.BufferAttribute(colors,3))
 return geometry
}
const scale=new T.Vector3()
function chip({hx:x,hz:z,r,sand},matrix,color){
 const a=hash(x,z,61),b=hash(x,z,62)
 matrix.makeRotationY(a*Math.PI*2).scale(scale.set(r,r*(.61+.38*b),r*(.65+.31*a)))
 color.setHex(sand?0xd2aa7d:0xa6b2c0).multiplyScalar(.74+.48*b)
}
// 草叶和花共用一张 4 帧小图。图底钉在地面，只有顶点偏移跟随镜头，受光方向始终朝上。
function leaves(){
 const grass=['........','........','...l....','...g..l.','l..g.lg.','.g.g.g..','.gdggd..','..ddd...']
 const flower=['........','...p....','..pyp...','...p....','...g..l.','.l.g.g..','..ggg...','...d....']
 const palette={l:0xc1db60,g:0x86b33b,d:0x416e2b,y:0xffb631}
 const data=new Uint8Array(32*8*4)
 for(let i=0;i<4;i++){
  palette.p=[0,0xfff6d8,0xffd44d,0xff9995][i]
  for(let y=0;y<8;y++)for(let x=0;x<8;x++){
   const c=palette[(i?flower:grass)[7-y][x]]
   if(c)data.set([c>>16,c>>8&255,c&255,255],4*(i*8+x+y*32))
  }
 }
 const map=new T.DataTexture(data,32,8)
 map.colorSpace=T.SRGBColorSpace;map.needsUpdate=true
 const mat=new T.MeshLambertMaterial({map,alphaTest:.5})
 mat.onBeforeCompile=shader=>{
  shader.vertexShader='attribute float frame;\n'+shader.vertexShader
   .replace('#include <uv_vertex>','#include <uv_vertex>\n vMapUv.x=(vMapUv.x+frame)*.25;')
   .replace('#include <begin_vertex>','vec3 transformed=transpose(mat3(viewMatrix))*position;')
 }
 return mat
}
function leaf(count){
 const geometry=new T.PlaneGeometry(1,1).translate(0,.5,0)
 for(let i=0;i<4;i++)geometry.attributes.normal.setXYZ(i,0,1,0)
 geometry.setAttribute('frame',new T.InstancedBufferAttribute(new Float32Array(count),1))
 return geometry
}
function tuft({hx:x,hz:z,style},matrix,color){
 const r=(style?.39:.24)+hash(x,z,75)*.16
 matrix.makeScale(r,r,r)
 color.setScalar(style?1.18:.82+hash(x,z,76)*.44)
}
// 相邻两片各往外多铺这么多格：两片的边各自换算到屏幕上，差最后一位也不会漏出底下的黑缝。
const SKIRT=1/32
// endless 为真时贴图坐标按片内算，水面的花纹按折回来的世界纹素算，见 grid.js 的 HOME。
// 旧地图保留原来的写法：换一种等价的算法，个别落在纹素边上的像素会取到另一边。
export function createGround(tick,endless){
 // 水面是流体，和机器里的流体一样每秒 10 跳地动：一道道短的亮波纹顺着 x 慢慢漂，稀疏的亮点每 3 跳换一批。
 // 远景只留成组的宽波纹，单点闪光淡出。
 const material=new T.ShaderMaterial({
  defines:endless?{ENDLESS:''}:{},
  uniforms:{map:{value:null},size:{value:new T.Vector2()},home:{value:new T.Vector2()},uTick:tick},
  vertexShader:`uniform vec2 size;varying vec2 vP;
void main(){
 vec4 p=modelMatrix*vec4(position,1.);
#ifdef ENDLESS
 vP=vec2(position.x,-position.y)+size*.5;
#else
 vP=p.xz+.5;
#endif
 gl_Position=projectionMatrix*viewMatrix*p;
}`,
  fragmentShader:`uniform sampler2D map;uniform vec2 size,home;uniform float uTick;varying vec2 vP;
#ifdef ENDLESS
#define WORLD(p) (p+home)
#else
#define WORLD(p) p
#endif
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
void main(){
 vec4 t=texture2D(map,vP/size);
 vec3 c=t.rgb;
 float footprint=max(fwidth(vP.x),fwidth(vP.y))*${PX}.;
 vec3 eye=vec3(viewMatrix[0][2],viewMatrix[1][2],viewMatrix[2][2]);
 float tag=floor(t.a*255.+.5);
 if(tag==0.){
  // 水面比岸顶低两个纹素。沿视线找水面上的交点，落在陆地内的部分露出湿岸。
  vec2 drop=eye.xz*(2./max(eye.y,.55));
  vec2 waterP=vP*${PX}.-drop;
  vec4 below=texture2D(map,waterP/(${PX}.*size));
  if(below.a>0.)c=below.rgb*vec3(.54,.41,.33);
  else{
   c=below.rgb;
   vec2 g=floor(WORLD(waterP)/(footprint>1.5?vec2(3.,1.5):vec2(1.)));
   float fade=1.-smoothstep(.6,1.2,footprint);
   float row=floor(g.y/2.),x=g.x-floor(uTick*.2)+floor(hash(vec2(row,5.))*14.),run=floor(x/14.);
   if(hash(vec2(run,row))>.8&&mod(x,14.)<3.+floor(hash(vec2(row,run)+3.)*4.))c=mix(c,vec3(.8,1.,1.),.23);
   float s=floor(uTick/3.);
   if(hash(g+vec2(s*7.,s*13.))>.9955)c=mix(c,vec3(1.),.5*fade);
  }
 }else if(t.a<1.){
  float code=mod(tag-1.,100.),band=floor(code/25.);
  vec2 n=normalize(vec2(mod(code,5.),mod(floor(code/5.),5.))-2.);
  // 正交镜头的视线对全图相同。近侧露出暗断面，远侧由高处遮住低处。
  float facing=dot(n,eye.xz);
  bool turf=tag>100.;
  float limit=turf?1.95:1.65;
  float shift=clamp(facing*(turf?1.7:1.)/max(eye.y,.45),-limit,limit);
  vec2 p=vP*${PX}.;
  float offset=dot(fract(p)-.5,n);
  if(band<2.){
   if(band+.5-offset<shift)c*=1.-(turf?.65:.46)*max(facing,0.);
   else c*=1.+.22*max(-facing,0.);
  }else if(band-1.5+offset < -shift){
   vec4 top=texture2D(map,(p+shift*n)/(${PX}.*size));
   if(top.a>0.)c=top.rgb;
  }else c*=1.-.23*max(facing,0.);
 }
 gl_FragColor=vec4(c,1.);
 #include <colorspace_fragment>
}`,
 })
 const blank=new T.MeshBasicMaterial({colorWrite:false}),stone=pebble(),rough=new T.MeshLambertMaterial({vertexColors:true}),green=leaves()
 const group=new T.Group(),tiles=new Map(),box=new T.Box3(),matrix=new T.Matrix4(),color=new T.Color()
 let ox=0,oy=0
 // 每类装饰一片一次绘制。占地变化时重排实例，空出机器、管道和资源点的占地。
 function scatter(points,geometry,material,place,cast){
  const mesh=new T.InstancedMesh(geometry,material,points.length),{frame}=geometry.attributes
  mesh.castShadow=cast;mesh.receiveShadow=true
  // 先建好颜色，第一次编译着色器时就带着它。
  mesh.instanceColor=new T.InstancedBufferAttribute(new Float32Array(points.length*3),3)
  return {mesh,sync(free){
   let n=0
   for(const p of points){
    if(!free(p.x>>4,p.z>>4))continue
    place(p,matrix,color)
    matrix.setPosition((p.x+.5)/PX-.5,-.02,(p.z+.5)/PX-.5)
    if(frame)frame.setX(n,p.style)
    mesh.setMatrixAt(n,matrix);mesh.setColorAt(n++,color)
   }
   mesh.count=n
   mesh.instanceMatrix.needsUpdate=mesh.instanceColor.needsUpdate=true
   if(frame)frame.needsUpdate=true
   mesh.computeBoundingSphere()
  }}
 }
 function drop(key){
  const t=tiles.get(key)
  if(!t)return
  tiles.delete(key);t.group.removeFromParent()
  t.plane.geometry.dispose();t.map.dispose()
  for(const {mesh} of t.details){mesh.dispose();if(mesh.geometry!==stone)mesh.geometry.dispose()}
 }
 return {group,tiles,drop,
  // 铺一片：x、y 是西北角的绝对坐标，w、h 是格数，baked 是 soil.js 的结果。返回占的显存字节数。
  add(key,x,y,w,h,baked){
   drop(key)
   const tw=w*PX+2*baked.pad,th=h*PX+2*baked.pad,edge=endless?2*SKIRT:0
   const map=new T.DataTexture(baked.data,tw,th,T.RGBAFormat)
   map.colorSpace=T.SRGBColorSpace;map.magFilter=map.minFilter=T.NearestFilter;map.generateMipmaps=false;map.needsUpdate=true
   // 一块一兆多，传上显卡就不留底了，上下文丢了由 stream.js 重新要。
   if(endless)map.onUpdate=()=>map.image.data=null
   const plane=new T.Mesh(new T.PlaneGeometry(w+edge,h+edge),material),size=new T.Vector2(tw/PX,th/PX),home=new T.Vector2(mod(x,HOME)*PX-baked.pad,mod(y,HOME)*PX-baked.pad)
   plane.rotation.x=-Math.PI/2;plane.position.set((w-1)/2,-.02,(h-1)/2)
   // 材质共用一个，画到这一片时才换上它的贴图。
   plane.onBeforeRender=()=>{
    const u=material.uniforms
    u.map.value=map;u.size.value=size;u.home.value=home;material.uniformsNeedUpdate=true
   }
   const t={x,y,map,plane,wet:baked.wet,group:new T.Group(),details:[]}
   if(baked.stones.length)t.details.push(scatter(baked.stones,stone,rough,chip,true))
   if(baked.tufts.length)t.details.push(scatter(baked.tufts,leaf(baked.tufts.length),green,tuft,false))
   t.group.add(plane,...t.details.map(d=>d.mesh))
   tiles.set(key,t);group.add(t.group)
   t.group.position.set(x-ox,0,y-oy)
   return baked.data.length+(baked.stones.length+baked.tufts.length)*76
  },
  // 世界原点换了：各片跟着挪。
  settle(gx,gy){ox=gx;oy=gy;for(const t of tiles.values())t.group.position.set(t.x-gx,0,t.y-gy)},
  // 给编号缓冲那一遍：地面只写深度，装饰不画。
  mask(on){for(const t of tiles.values()){t.plane.material=on?blank:material;for(const d of t.details)d.mesh.visible=!on}},
  // 重排一片上的装饰，free(x,y) 说这一片里第几格空着。
  sync(key,free){for(const d of tiles.get(key)?.details??[])d.sync(free)},
  // 视野里有没有会动的水面。
  moving(frustum){
   for(const t of tiles.values()){
    const {x,z}=t.group.position
    for(const [a,b] of t.wet){
     box.min.set(x+a-.5,-.1,z+b-.5);box.max.set(x+a+7.5,.1,z+b+7.5)
     if(frustum.intersectsBox(box))return true
    }
   }
   return false
  }}
}
