import * as T from 'three'
import {Chunks,pitch,extent} from './chunks.js'
import {HOME,MIN,MAX,bounded,mod,wrap} from './grid.js'
import {bake} from './soil.js'
import {grid} from '../pixel.js'
import {LEVEL,BAYER,PLACE} from './models.js'
import {createTraffic} from './traffic.js'
import {createFrost} from './frost.js'
import {createGround} from './ground.js'
import {createFar} from './far.js'

// stats(次数)：每帧画完报整帧的绘制次数。probe 只在调试时给：传进来才分遍计数、计时，见 meter。
// 缩放 1 时每格占的画布像素：模型的一个单位（1/16 格）正好 2 个画布像素。
const CELL=32
// size 是 [宽, 深, 层数]，没有边界的世界给 grid.js 的 endless(层数)。land 是场景的地面（每格一种地板，见 ground.js），没有地面的场景不给；
// 没有边界的世界只给地板的种类 {kinds}，内容由 stream.js 随镜头装进 chunks 和 soil。
// 世界原点（space.x、space.y）是镜头所在的格，cx、cy 是镜头在这一格里的偏移，显卡收到的位置全都减过原点，
// 所以画面只由镜头的世界位置决定，和怎么走到这里、离 0 多远都没有关系。固定大小的地图原点不动，cx、cy 就是坐标。
export function createView(canvas,size,registry,art,models,stats,probe,land){
 const space=Array.isArray(size)?bounded(size):size,{endless,w,h,n}=space,scene=new T.Scene(),camera=new T.OrthographicCamera()
 const renderer=new T.WebGLRenderer({canvas,antialias:false})
 if(endless)models.material.defines={...models.material.defines,ENDLESS:''}
 renderer.setClearColor(0x0b0e17)
 // 投影：平行光打一张硬边的阴影图，机器之间互相遮挡，也落在地面上。阴影图只跟着镜头看得见的那一片走，
 // 中心按阴影图的像素取整，平移镜头时影子边缘不抖。阴影图 2048² 不便宜，只在结果可能变了时重画（见 shadows）。
 const light=new T.DirectionalLight(0xfff4e0,2.3),sun=new T.Vector3(-5,7,4).normalize(),MAP=2048
 const aim0=new T.Quaternion().setFromRotationMatrix(new T.Matrix4().lookAt(sun,new T.Vector3(),new T.Vector3(0,1,0))),aim1=aim0.clone().invert()
 light.castShadow=true
 // 光源退到世界顶上面再远一点，高的世界里顶上的东西也投得出影子；偏移量按深度范围折算，矮的世界里和原来一样。
 // SPAN 是阴影图最多盖多大半径：没有边界的世界里镜头放得低时看得到更远。
 const SPAN=endless?192:96,FAR=Math.max(160,2*(n*pitch+8)/sun.y,endless?2.4*SPAN:0)
 light.shadow.mapSize.set(MAP,MAP);light.shadow.bias=-.064/FAR;light.shadow.normalBias=.02
 light.shadow.camera.near=1;light.shadow.camera.far=FAR
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.BasicShadowMap;renderer.shadowMap.autoUpdate=false
 // 绘制次数按整帧累计，paint 开头清零。Three 默认每次 render 都清零，只剩最后一遍。
 renderer.info.autoReset=false
 scene.add(light,light.target,new T.HemisphereLight(0xdfeaf5,0x59616b,1.5))
 const chunks=new Chunks(scene,space,registry,models,land)
 // 没有边界的世界里，网格板和阴影板是跟着镜头走的一大片。
 const [pw,ph]=endless?[2048,2048]:[w,h]
 const flat=(material,y)=>{
  const mesh=new T.Mesh(new T.PlaneGeometry(pw,ph),material)
  mesh.rotation.x=-Math.PI/2
  endless?mesh.position.set(0,y,0):mesh.position.set((w-1)/2,y,(h-1)/2)
  return mesh
 }
 // 地面：场景带地面时按它的地板画（草、土、水……）；不带的是试验场，铺最初版的深蓝灰方砖，每格一块，左上两条暗缝，角上一个亮点。
 const soil=land&&createGround(models.tick,endless)
 if(soil&&!endless)soil.add(0,0,0,w,h,bake(land.kinds,(x,y)=>land.cells[Math.min(w-1,Math.max(0,x))+w*Math.min(h-1,Math.max(0,y))],0,0,w,h,true))
 const tile=document.createElement('canvas')
 tile.width=tile.height=64
 const ctx=tile.getContext('2d')
 ctx.fillStyle='#253441';ctx.fillRect(0,0,64,64)
 ctx.fillStyle='#192632';ctx.fillRect(0,0,64,2);ctx.fillRect(0,0,2,64)
 ctx.fillStyle='#455766';ctx.fillRect(5,5,3,3)
 const ground=new T.CanvasTexture(tile)
 ground.magFilter=ground.minFilter=T.NearestFilter;ground.generateMipmaps=false
 ground.colorSpace=T.SRGBColorSpace;ground.wrapS=ground.wrapT=T.RepeatWrapping;ground.repeat.set(pw,ph)
 const floor=soil?null:flat(new T.MeshBasicMaterial({map:ground}),-.02),paved=floor?.material,blank=new T.MeshBasicMaterial({colorWrite:false})
 // 地面上的影子：一张只显示阴影的透明板，贴在地砖上面。影子不是黑的，是压暗的蓝紫，和机器暗面的色偏一个方向。
 const shade=flat(new T.ShadowMaterial({color:0x202453,opacity:.53}),-.015)
 shade.receiveShadow=true
 // 当前层的半透明网格板：下层透过它压暗可见。按画布像素逐点判断，线宽恒为 1 像素、硬边，不随缩放糊开。
 // 网格分级：间距 1、4、16、64 格……取画面上间距不小于 16 像素的最细一级画暗线，再粗一级画亮线；缩小时细线整级消失。
 const sheet=flat(new T.ShaderMaterial({
  transparent:true,depthWrite:false,
  uniforms:{step:{value:1},fill:{value:true},home:{value:new T.Vector2()}},
  vertexShader:`uniform vec2 home;varying vec2 vP;
void main(){
 vec4 p=modelMatrix*vec4(position,1.);
 vP=p.xz+.5+home;
 gl_Position=projectionMatrix*viewMatrix*p;
}`,
  fragmentShader:`uniform float step;uniform bool fill;varying vec2 vP;
bool line(vec2 r,float s){
 vec2 d=abs(vP/s-floor(vP/s+.5))*s;
 return d.x<r.x||d.y<r.y;
}
void main(){
 vec2 gx=dFdx(vP),gy=dFdy(vP),r=max(abs(gx),abs(gy))*.5;
 bool a=line(r,step*4.),b=line(r,step);
 if(!a&&!b&&!fill)discard;
 gl_FragColor=a?vec4(.549,.925,1.,.85):b?vec4(.247,.816,.961,.42):vec4(.059,.416,.58,.36);
}`,
 }),0)
 sheet.renderOrder=1
 // 网格板和建造虚影在描边之后另画一遍，不参与描边。
 const front=new T.Scene(),ghosts=new T.Group()
 scene.add(soil?.group??floor,shade);front.add(sheet,ghosts)
 // 远景：缩到看不清单台机器时换成区域摘要，见 far.js。
 const far=endless&&createFar()
 if(far)scene.add(far.group,far.gaps)
 // 建造预览：半透明的模型本体。冲突格上已有的物体整个叠一层红色（同指针扫过的提亮），待拆格另加红框。
 const ghost=tint=>new T.MeshBasicMaterial({map:art.texture,vertexColors:true,alphaTest:.5,transparent:true,opacity:.62,color:tint,depthWrite:false})
 const good=ghost(0x9dffd9),bad=ghost(0xff7a66)
 // 待拆红框按占地大小各做一个，缓存复用。
 const outlines=new Map()
 function outline(w,d,h){
  const key=w+'|'+d+'|'+h
  if(!outlines.has(key))outlines.set(key,new T.EdgesGeometry(new T.BoxGeometry(w-.04,(h-1)*pitch+.5,d-.04)))
  return outlines.get(key)
 }
 const frame=new T.LineBasicMaterial({color:0xff5a3c,depthTest:false,transparent:true})
 // 叠红的格。编号每帧都可能换，画之前才查出它们这一帧的编号，排好序写进贴图，着色器里折半查找。
 const MASK=1024,mask=new T.DataTexture(new Float32Array(MASK*4),MASK,4,T.RedFormat,T.FloatType)
 let marked=[]
 // 虚影和舱位的位置按摆下那一刻的世界原点算，原点换了整组一起挪。
 const pin=group=>{group.userData.at=[space.x,space.y];group.position.set(0,0,0)}
 // cells: [格, 冲突, 机器定义, 管道的连接状态, 朝向]；冲突为 'frame' 时画红框，其余为真时叠红。
 // 叠红按物体算：冲突格属于多格机器时，整台机器变红。
 // fail：整批建不成，所有虚影都染红。
 function preview(cells,fail){
  ghosts.clear();pin(ghosts)
  marked=[]
  for(const [i,conflict,item,links,rot] of cells){
   const [x,y,z]=chunks.point(i)
   const add=mesh=>{mesh.renderOrder=2;mesh.position.set(x-space.x,z*pitch,y-space.y);ghosts.add(mesh)}
   if(item)add(new T.Mesh(models.tile(item,{links,rot}).geometry,conflict||fail?bad:good))
   if(conflict==='frame'){
    const [ew,ed,eh]=extent(chunks.spots.get(i)??registry[chunks.cells[i]],chunks.rots[i]),wire=new T.LineSegments(outline(ew,ed,eh),frame)
    add(wire);wire.position.x+=(ew-1)/2;wire.position.z+=(ed-1)/2;wire.position.y+=.27+(eh-1)*pitch/2;wire.renderOrder=4
   }else if(conflict)marked.push(chunks.root(i))
  }
  draw()
 }
 // 可装舱室的面：拿着舱室时，装得下它的空舱位所在的面罩一层绿光，指针指着的那面更亮。隔着机身也看得见、点得到。
 const spots=new T.Group(),face=new T.PlaneGeometry(1,1)
 const lamp=opacity=>new T.MeshBasicMaterial({color:0x4fe36a,transparent:true,opacity,depthTest:false,depthWrite:false,side:T.DoubleSide})
 const dim=lamp(.42),lit2=lamp(.8)
 front.add(spots)
 // list: [格, 面]，面依次是东、南、西、北、上、下。
 function sockets(list){
  spots.clear();pin(spots)
  for(const [i,f] of list){
   const [x,y,z]=chunks.point(i),mesh=new T.Mesh(face,dim),r=.52
   mesh.position.set(x-space.x+[r,0,-r,0,0,0][f],z*pitch+.5+[0,0,0,0,r,-r][f],y-space.y+[0,r,0,-r,0,0][f])
   if(f>3)mesh.rotation.x=-Math.PI/2
   else if(!(f&1))mesh.rotation.y=Math.PI/2
   mesh.renderOrder=3;mesh.userData={cell:i,face:f}
   spots.add(mesh)
  }
  spots.updateMatrixWorld(true)
  draw()
 }
 // 指针下最靠前的那个可装舱位；带 mark 时顺便把它点亮。
 function socketAt(x,y,mark){
  let hit=null
  if(x!=null){
   const rect=canvas.getBoundingClientRect()
   ray.setFromCamera({x:(x-rect.left)*2/width-1,y:1-(y-rect.top)*2/height},camera)
   hit=ray.intersectObjects(spots.children)[0]?.object??null
  }
  if(mark){
   for(const m of spots.children)m.material=m===hit?lit2:dim
   draw()
  }
  return hit?.userData
 }
 // 描边：先把机器和管道画成编号缓冲（每格一个编号，记下是否管道），再逐像素比较上下左右四个邻像素。
 // 邻像素属于另一个更靠前的物体时，这个像素涂黑，所以线宽恰好一个画布像素、落在后面的物体或地面一侧。
 // 相连的管段编号不同但表面连续，只在深度跳变时才画线。选中的物体改用彩色描边，与相连管段之间也画。
 // 编号缓冲同时用来拾取：指针下的像素是哪一格就选哪一格。
 // 编号是格子在 view 这一窗里的序号：固定大小的地图里窗就是整张地图，编号就是格号加一；没有边界的世界里窗是这一帧看得见的几块，
 // 编号只在画它的那一帧有效，换算都走 tagOf 和 read。
 const win={x:0,y:0,w,h}
 function tagOf(i){
  if(i<0)return -1
  const [x,y,z]=chunks.point(i),a=x-win.x,b=y-win.y
  return a>=0&&b>=0&&a<win.w&&b<win.h?a+win.w*(b+win.h*z)+1:-1
 }
 function survey(){
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity
  for(const a of chunks.areas.values())if(a.group.visible){x0=Math.min(x0,a.left);y0=Math.min(y0,a.top);x1=Math.max(x1,a.left);y1=Math.max(y1,a.top)}
  Object.assign(win,x1<x0?{x:space.x,y:space.y,w:1,h:1}:{x:x0,y:y0,w:x1-x0+32,h:y1-y0+32})
  for(const t of tags){t.uniforms.size.value.set(win.w,win.h);t.uniforms.base.value.set(win.x-space.x,0,win.y-space.y)}
 }
 // 第二个颜色附件是发光缓冲：发光件写自己的颜色乘亮度，其余写黑，泛光拿它去模糊。和编号同一遍画出来，不多画一遍场景，遮挡也是对的。
 const ids=new T.WebGLRenderTarget(1,1,{count:2,minFilter:T.NearestFilter,magFilter:T.NearestFilter,depthTexture:new T.DepthTexture(1,1)})
 const tag=pipe=>new T.ShaderMaterial({
  side:T.DoubleSide,vertexColors:true,
  defines:endless?{ENDLESS:''}:{},
  uniforms:{map:{value:art.texture},size:{value:new T.Vector2(w,h)},base:{value:new T.Vector3()},pitch:{value:pitch},uTick:models.tick,uHome:models.home},
  vertexShader:`uniform vec2 size;uniform vec3 base;uniform float pitch;uniform float uTick;attribute vec3 mat;varying vec2 vUv;flat varying vec3 vId;flat varying vec3 vEmit;
`+LEVEL+PLACE+`
void main(){
 vUv=uv;
 // 发光件：颜色乘当前亮度。暗下去的那一拍（慢闪的暗、火光的低档）泛光收得更多，亮暗才分得开。
 vEmit=vec3(0.);
 if(mat.x>5.5&&mat.x<6.5){float b=level(mat.y,uTick,fract(sin(dot(PLACE,vec2(12.9898,78.233)))*43758.5453));vEmit=color*b*smoothstep(.4,1.,b);}
 // 格号按最近的格算：矿块在占地里错开了一点，位置不是整数，直接代进去会错到别的格。
#ifdef ENDLESS
 vec3 o=floor((modelMatrix[3].xyz+instanceMatrix[3].xyz)/vec3(1.,pitch,1.)+.5)-base;
#else
 vec3 o=floor(instanceMatrix[3].xyz/vec3(1.,pitch,1.)+.5);
#endif
 float id=o.x+size.x*(o.z+size.y*o.y)+1.;
 vId=vec3(mod(id,256.),mod(floor(id/256.),256.),floor(id/65536.))/255.;
 #include <begin_vertex>
 #include <project_vertex>
}`,
  fragmentShader:`uniform sampler2D map;varying vec2 vUv;flat varying vec3 vId;flat varying vec3 vEmit;layout(location=1) out highp vec4 gEmit;
void main(){
 if(texture2D(map,vUv).a<.5)discard;
 gl_FragColor=vec4(vId,${pipe?'.5':'1.'});
 gEmit=vec4(vEmit,1.);
}`,
 })
 const tags=[tag(false),tag(true)]
 const edges=new T.ShaderMaterial({
  depthFunc:T.AlwaysDepth,
  uniforms:{ids:{value:ids.texture},depth:{value:ids.depthTexture},gap:{value:0},sel:{value:0},hue:{value:new T.Color()}},
  vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:`uniform sampler2D ids,depth;uniform float gap,sel;uniform vec3 hue;
float id(vec4 c){return dot(floor(c.rgb*255.+.5),vec3(1.,256.,65536.));}
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy),top=textureSize(ids,0)-1;
 vec4 a=texelFetch(ids,p,0);
 float da=texelFetch(depth,p,0).r,near=2.,lit=2.;
 bool fold=false;
 bool own=a.a>0.&&id(a)==sel;
 for(int k=0;k<4;k++){
  ivec2 o=ivec2(k==0?1:k==1?-1:0,k==2?1:k==3?-1:0),q=clamp(p+o,ivec2(0),top);
  vec4 b=texelFetch(ids,q,0);
  if(b.a==0.)continue;
  float db=texelFetch(depth,q,0).r;
  // 同一个物体内部：前面的零件挡住后面的零件、深度明显跳变的地方，在后面一侧画一条淡线，把零件分开。
  // 斜着看的面本身每个像素深度就差很多，不能直接比相邻两点：先减掉这个面自己的坡度（用背向那一侧的邻点估），剩下的才是断层。
  // 否则整个斜面都被当成断层盖上一层暗色，镜头转过某个角度又整面消失。
  if(b==a){if(a.a>.75&&da-db-max(0.,texelFetch(depth,clamp(p-o,ivec2(0),top),0).r-da)>gap)fold=true;continue;}
  // 背景旁一律画线；物体之间只画在后面的一侧；两段管道之间还要有明显的深度跳变。
  if(a.a==0.||db<da&&(a.a>.75||b.a>.75||da-db>gap))near=min(near,db);
  // 选中物体的外缘：与相连管段之间不论前后都画。
  if(!own&&id(b)==sel&&(a.a==0.||db<da||a.a<.75&&b.a<.75))lit=min(lit,min(db,a.a==0.?1.:da));
 }
 if(min(near,lit)>1.){
  if(!fold)discard;
  gl_FragColor=vec4(.03,.04,.07,.42);gl_FragDepth=da;return;
 }
 gl_FragColor=vec4(lit<=1.?hue:vec3(0.),1.);
 gl_FragDepth=min(near,lit);
}`,
 })
 // 指针下的物体提亮；指针离开即熄灭，不留拖尾。用「滤色」混合：结果 = 底色 + 提亮量 ×（1 − 底色），
 // 暗处抬得多，亮处几乎不动，高光不会冲成白块，金属的明暗带还在。底色读不到，靠混合因子取。透明度不变。
 const glows=new T.ShaderMaterial({
  depthTest:false,depthWrite:false,transparent:true,
  blending:T.CustomBlending,blendEquation:T.AddEquation,blendSrc:T.OneMinusDstColorFactor,blendDst:T.OneFactor,
  blendEquationAlpha:T.AddEquation,blendSrcAlpha:T.ZeroFactor,blendDstAlpha:T.OneFactor,
  uniforms:{ids:{value:ids.texture},lit:{value:-1}},
  vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:`uniform sampler2D ids;uniform float lit;
void main(){
 vec4 a=texelFetch(ids,ivec2(gl_FragCoord.xy),0);
 if(a.a==0.||dot(floor(a.rgb*255.+.5),vec3(1.,256.,65536.))!=lit)discard;
 gl_FragColor=vec4(.22,.24,.27,1.);
}`,
 })
 // 冲突格叠红：编号缓冲里属于冲突格的像素盖一层半透明红色。
 const reds=new T.ShaderMaterial({
  depthTest:false,depthWrite:false,transparent:true,
  uniforms:{ids:{value:ids.texture},mask:{value:mask},count:{value:0}},
  vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:`uniform sampler2D ids,mask;uniform int count;
float mark(int k){return texelFetch(mask,ivec2(k%${MASK},k/${MASK}),0).r;}
void main(){
 vec4 a=texelFetch(ids,ivec2(gl_FragCoord.xy),0);
 if(a.a==0.||count==0)discard;
 float i=dot(floor(a.rgb*255.+.5),vec3(1.,256.,65536.));
 int lo=0,hi=count-1;
 while(lo<hi){int m=(lo+hi)/2;if(mark(m)<i)lo=m+1;else hi=m;}
 if(mark(lo)!=i)discard;
 gl_FragColor=vec4(1.,.22,.14,.55);
}`,
 })
 // 接触压暗：拿编号缓冲的深度图，在每个像素周围成对取样。正交镜头下平面两侧的深度一高一低正好抵消，
 // 只有凹进去的地方（墙根、零件接缝、料斗里面）两侧都更靠前，按凹的程度压暗。压暗量取成三档，不出渐变。
 // 取样范围是半径 0.16 格以内的所有像素（最多 8 像素），镜头拉远到半径不足一个像素时不画。
 const dims=new T.ShaderMaterial({
  depthTest:false,depthWrite:false,transparent:true,
  uniforms:{depth:{value:ids.depthTexture},span:{value:1},unit:{value:1}},
  vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:`uniform sampler2D depth;uniform float span,unit;
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy),top=textureSize(depth,0)-1;
 float d=texelFetch(depth,p,0).r,o=0.,c=0.,r=clamp(unit*.16,0.,8.);
 if(d>=1.||r<1.)discard;
 for(int y=0;y<=8;y++)for(int x=-8;x<=8;x++){
  if(y==0&&x<=0||float(x*x+y*y)>r*r)continue;
  ivec2 s=ivec2(x,y);
  float a=(d-texelFetch(depth,clamp(p+s,ivec2(0),top),0).r)*span,b=(d-texelFetch(depth,clamp(p-s,ivec2(0),top),0).r)*span;
  if(abs(a)<.6&&abs(b)<.6)o+=max(0.,a+b);
  c+=1.;
 }
 float v=floor(min(1.,o/c*14.)*3.+.4)/3.;
 if(v<=0.)discard;
 gl_FragColor=vec4(.02,.03,.06,v*.58);
}`,
 })
 // 泛光：把发光缓冲横竖各做一遍高斯模糊（先横着画进 haze，再竖着直接加到画面上），发光件周围就有一圈同色的光。
 // 画布本来就是低分辨率，模糊的结果按画布像素放大后自然是像素化的；亮度再取成几档，档与档之间按有序抖动过渡（和玻璃同一张拜耳矩阵），光晕的边是参差的点阵，不是平滑渐变也不是光滑的圆环。
 // 模糊半径按世界长度定（sigma 是 0.1 格），最多取 8 个像素；镜头拉远到不足半个像素时不画。视野里没有发光件时两遍都跳过。
 const haze=new T.WebGLRenderTarget(1,1,{minFilter:T.NearestFilter,magFilter:T.NearestFilter,depthBuffer:false})
 const blur=(src,last)=>new T.ShaderMaterial({
  depthTest:false,depthWrite:false,transparent:last,blending:last?T.AdditiveBlending:T.NoBlending,
  uniforms:{src:{value:src},sigma:{value:1}},
  vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:`uniform sampler2D src;uniform float sigma;
`+BAYER+`
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy),top=textureSize(src,0)-1;
 vec3 c=vec3(0.);float n=0.;
 for(int i=-8;i<=8;i++){
  float g=exp(-float(i*i)/(2.*sigma*sigma));
  c+=texelFetch(src,clamp(p+ivec2(${last?'0,i':'i,0'}),ivec2(0),top),0).rgb*g;n+=g;
 }
 c/=n;
 ${last?`float v=max(c.r,max(c.g,c.b))*3.,q=min(floor(v*5.+bayer(gl_FragCoord.xy))/5.,1.);
 if(q<=0.)discard;
 gl_FragColor=vec4(c/max(v/3.,1e-4)*q*.75,1.);`:'gl_FragColor=vec4(c,1.);'}
}`,
 })
 const smear=new T.Mesh(new T.PlaneGeometry(2,2),blur(ids.textures[1],false)),bloom=new T.Mesh(smear.geometry,blur(haze.texture,true))
 smear.frustumCulled=bloom.frustumCulled=false;bloom.renderOrder=3
 // 边线最后画，叠红和提亮不盖住黑线。
 edges.transparent=true
 const quad=new T.Mesh(new T.PlaneGeometry(2,2),edges),shine=new T.Mesh(quad.geometry,glows),red=new T.Mesh(quad.geometry,reds),soot=new T.Mesh(quad.geometry,dims)
 quad.frustumCulled=shine.frustumCulled=red.frustumCulled=soot.frustumCulled=false
 soot.renderOrder=-1;red.renderOrder=0;shine.renderOrder=1;quad.renderOrder=2
 const rim=new T.Scene().add(soot,red,shine,quad,bloom)
 const solid=[...chunks.layers,chunks.hills],meshes=()=>solid.flatMap(g=>g.visible?g.children.flatMap(c=>c.visible?c.children.filter(m=>m.visible):[]):[])
 const ray=new T.Raycaster()
 // above：是否显示当前层上方的各层；grid：是否铺分层遮板（选中物品时才铺）；motion：是否播放流体和发光的动画（用 animate 改）。
 const state={layer:n-1,selected:-1,above:false,grid:false,motion:false}
 // 物流线路层：另一张叠在上面的画布，自己管圆点的定时重画，见 traffic.js。running 是模拟在不在走。
 const traffic=createTraffic(canvas,chunks,camera,registry)
 // 面板底下的材质层，每次画完场景取一次样，见 frost.js。
 const frost=createFrost(canvas)
 let running=true
 let width,height,angle,tilt,zoom,cx,cy,queued=false
 function draw(){
  if(queued)return
  queued=true
  requestAnimationFrame(()=>{if(queued)paint()})
 }
 // 选中物体的描边色：物品管道橙、流体管道蓝、机器绿。
 const hues={item:0xff9a2e,fluid:0x3fa9ff,machine:0x4fe36a}
 // shown 是上次告诉界面的那一格，变了才再说。
 let lit=-1,shown=-1,aim=null
 // 阴影图要不要重画。投影的只有区块里的机器和管道（地面、阴影板、虚影都不投影），所以只看三件事：
 // 投影的网格换了没有（区块重建换成新对象、层的显隐都会让列表变），阴影相机挪了没有（update 里比），
 // 画布换了尺寸或 WebGL 上下文恢复。指针扫过、选中、转镜头都不重画。
 let stale=true,casts=null
 canvas.addEventListener('webglcontextrestored',()=>{stale=true;state.lost?.();draw()})
 const meter=probe?createMeter(renderer,probe):null,info=renderer.info.render
 // 动画：流体和闪烁的发光按 models.tick 一格一格跳，每秒 10 跳。平时画面仍是按需重画，不开每帧循环：
 // 画完一帧，若开着动画、页面看得见、视野里有带时间材质的网格（建模时标在几何体的 userData.moving 上，按网格的包围球和视锥比），
 // 就在下一跳的整点挂一个定时器重画一次（同时最多一个）；否则什么也不挂，静止的画面不重画。
 // 跳着重画不碰 stale，阴影图不跟着重画。关掉动画时时间停在 0。
 const RATE=10,frustum=new T.Frustum(),view4=new T.Matrix4()
 let timer=0
 const now=()=>Math.floor(performance.now()*RATE/1e3)
 const wake=()=>{timer=0;draw()}
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)draw()})
 function schedule(list){
  if(timer||!state.motion||document.hidden)return
  frustum.setFromProjectionMatrix(view4.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))
  if(list.some(m=>m.geometry.userData.moving&&frustum.intersectsObject(m))||soil?.group.visible&&soil.moving(frustum))timer=setTimeout(wake,(now()+1)*1e3/RATE-performance.now()+1)
 }
 function paint(){
  queued=false
  // 时间按墙钟取整，平移等别的原因引起的重画也落在正确的那一跳上。取模免得浮点精度不够，2400 跳（4 分钟）一轮，能被各种周期整除。
  models.tick.value=state.motion?now()%2400:0
  renderer.info.reset();meter?.frame()
  const {layer,selected}=state
  if(endless)state.arrive?.()
  if(chunks.show(layer,state.above,state.grid))stale=true
  if(endless)cull()
  // 镜头看着的高度：当前层离开它上下一层的范围时才跟着走。三层以内的世界里它不动，换层时画面是稳的；
  // 高的世界里换层像坐电梯，当前层始终在画面中间。
  const f=Math.max(layer-1,Math.min(layer+1,focus))
  if(f!==focus){focus=f;place();state.moved?.();if(endless)cull()}
  // 只在选中物品时铺网格板；与实体地面重叠（L1 正好贴着地面）时只画网格线，不画底色。
  sheet.position.y=layer*pitch-.006;sheet.visible=state.grid&&!state.far;sheet.material.uniforms.fill.value=layer>0
  const kind=registry[chunks.cells[selected]]
  edges.uniforms.sel.value=kind?tagOf(chunks.root(selected)):-1
  if(kind)edges.uniforms.hue.value.set(hues[kind.pipe?.carries??'machine'])
  const list=meshes()
  if(list.length!==casts?.length||list.some((m,i)=>m!==casts[i])){
   stale=true
   dress()
  }
  casts=list
  for(const m of list){m.userData.material=m.material;m.material=tags[+!!m.userData.pipe]}
  // 地面只写深度不写编号：编号缓冲里它仍算背景，接触压暗要用它的深度。
  if(floor)floor.material=blank
  // 远景和待加载的底只有一个颜色输出，画不进两个附件的编号缓冲。
  if(far)far.group.visible=far.gaps.visible=false
  shade.visible=false;soil?.mask(true)
  renderer.setClearColor(0,0);renderer.setRenderTarget(ids)
  meter?.begin(0);renderer.render(scene,camera);meter?.end(0)
  for(const m of list)m.material=m.userData.material
  // 指针扫过：等本帧的编号缓冲画好再读指针下那一格，一帧至多读一次。
  if(aim){lit=aim.length?read(...aim):-1;aim=null}
  glows.uniforms.lit.value=tagOf(lit)
  const reds=[...new Set(marked.map(tagOf))].filter(t=>t>0).sort((a,b)=>a-b).slice(0,MASK*4)
  if(reds.length||red.material.uniforms.count.value){mask.image.data.set(reds);mask.needsUpdate=true;red.material.uniforms.count.value=reds.length}
  soil?.mask(false);if(floor)floor.material=paved
  if(far)far.gaps.visible=!(far.group.visible=!!state.far)
  shade.visible=!state.far;renderer.setClearColor(0x0b0e17,1)
  // 放在主画面这一遍：编号缓冲那一遍换了材质、藏了阴影板，不能在那时画阴影图。
  if(stale){renderer.shadowMap.needsUpdate=true;stale=false}
  renderer.setRenderTarget(null)
  // 阴影图在这次 render 里、主画面之前画；调试时由 createMeter 在两者之间切开，这里只收尾。
  meter?.arm();renderer.render(scene,camera);meter?.end(2)
  // unit 是每格的画布像素数。网格板的最细一级：间距不小于 16 像素。
  const unit=ids.width/(camera.right-camera.left)
  dims.uniforms.unit.value=unit;dims.uniforms.span.value=camera.far-camera.near
  let step=1
  while(step*unit<16)step*=4
  sheet.material.uniforms.step.value=step
  // 只加到粗线间距以内的零头，数小，单精度才分得清线的边。
  if(endless)sheet.material.uniforms.home.value.set(mod(space.x,step*4),mod(space.y,step*4))
  // 管段之间的深度阈值：约 4 个画布像素宽的世界距离，换算到深度缓冲的 0–1。
  edges.uniforms.gap.value=4/unit/(camera.far-camera.near)
  const sigma=unit*.1
  bloom.visible=sigma>=.5&&list.some(m=>m.geometry.userData.glow)
  meter?.begin(3)
  if(bloom.visible){
   smear.material.uniforms.sigma.value=bloom.material.uniforms.sigma.value=Math.min(sigma,3.2)
   renderer.setRenderTarget(haze);renderer.render(smear,camera);renderer.setRenderTarget(null)
  }
  renderer.autoClear=false
  renderer.render(rim,camera);meter?.end(3)
  meter?.begin(4);renderer.render(front,camera);meter?.end(4)
  renderer.autoClear=true
  meter?.done(info.calls,info.triangles)
  stats(info.calls)
  if(lit!==shown)state.pointed?.(shown=lit)
  schedule(list)
  traffic.layout(z=>z<=layer||state.above,unit)
  frost.take()
 }
 let focus=Math.min(1,(n-1)/2)
 function update(){
  place()
  state.moved?.()
  draw()
 }
 // 没有边界的世界：镜头出了原点那一格就把原点换到它所在的格，场景里的东西一起挪。偏移和整数分开加减，没有舍入误差。
 function anchor(){
  const dx=Math.round(cx),dy=Math.round(cy)
  if(!endless||!dx&&!dy)return
  state.leap?.(space.x+dx,space.y+dy)
  space.x+=dx;space.y+=dy;cx-=dx;cy-=dy
  resettle()
 }
 function resettle(){
  const {x,y}=space
  chunks.settle();soil.settle(x,y);far.settle(x,y)
  for(const g of [ghosts,spots]){const [a,b]=g.userData.at??[x,y];g.position.set(a-x,0,b-y);g.updateMatrixWorld(true)}
  models.home.value.set(mod(x,HOME),mod(y,HOME))
  stale=true
 }
 // 把镜头中心挪到 (x,y)，相对世界原点。固定大小的地图夹在图内，没有边界的世界夹在坐标范围内。
 function steer(x,y){
  cx=endless?T.MathUtils.clamp(x,MIN-space.x,MAX-space.x):T.MathUtils.clamp(x,0,w-1)
  cy=endless?T.MathUtils.clamp(y,MIN-space.y,MAX-space.y):T.MathUtils.clamp(y,0,h-1)
  anchor()
 }
 // 重排装饰：占地变过的那一片才排。
 function dress(){
  if(soil)for(const [key,t] of soil.tiles){
   const s=endless?chunks.blocks.get(key)?.stamp:chunks.stamp
   if(t.stamp!==s){t.stamp=s;soil.sync(key,(x,y)=>!chunks.taken(t.x+x,t.y+y))}
  }
 }
 // 只画看得见的批。四周放宽到影子够得着的地方：太阳在西北，h 高的东西影子长 0.92h。
 const box=new T.Box3()
 const sees=(x0,y0,x1,y1,top)=>{
  box.min.set(x0-space.x-.5,-.1,y0-space.y-.5);box.max.set(x1-space.x-.5,top,y1-space.y-.5)
  return frustum.intersectsBox(box)
 }
 function aimed(){frustum.setFromProjectionMatrix(view4.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse))}
 function cull(){
  aimed()
  const near=!state.far
  for(const a of chunks.areas.values()){
   const top=a.roof*pitch,m=Math.ceil(top*.92)+4
   a.group.visible=near&&sees(a.left-4,a.top-m,a.left+32+m,a.top+36,top+.5)
  }
  soil.group.visible=far.gaps.visible=near;far.group.visible=!near
  survey()
 }
 // 镜头离看着的点多远：看得见的地面从近到远都要在镜头前面，取成 2 的半次幂的档位，缩放时深度的刻度不会每帧都变。
 const away=()=>endless?2**(Math.ceil(Math.log2(camera.top/Math.tan(tilt)+n*pitch+16)*2)/2):Math.max(w,h,n*pitch)*3
 function place(){
  const scale=CELL*grid.u*zoom
  camera.right=width/(2*scale);camera.left=-camera.right
  camera.top=height/(2*scale);camera.bottom=-camera.top
  const target=new T.Vector3(cx,focus*pitch,cy)
  const dist=away()
  camera.far=dist*2
  const r=Math.cos(tilt)
  camera.position.set(Math.sin(angle)*r,Math.sin(tilt),Math.cos(angle)*r).multiplyScalar(dist).add(target)
  camera.lookAt(target);camera.updateProjectionMatrix();camera.updateMatrixWorld()
  // 阴影图盖住看得见的地面：半径取成 2 的半次幂的档位，缩放时不会每帧都变。
  const reach=Math.hypot(camera.right,camera.top/Math.sin(tilt))+4,sr=Math.min(SPAN,2**(Math.ceil(Math.log2(reach)*2)/2)),t=2*sr/MAP,box=light.shadow.camera
  // 阴影图跟着镜头看的高度走：在高处干活时，盖住的是那一带，不是正下方的地面。
  // 取整按世界位置算，换原点时影子的边不动。坐标折到 TURN 以内，隔整数个 TURN 的地方影子也一样；
  // 折回的那条线上影子的边会跳不到一个阴影图像素，线在离 0 九万多格处，每隔 TURN 一条。
  const ox=wrap(space.x),oy=wrap(space.y),p=new T.Vector3(ox+cx,Math.max(0,focus-1)*pitch,oy+cy).applyQuaternion(aim1)
  p.x=Math.round(p.x/t)*t;p.y=Math.round(p.y/t)*t;p.applyQuaternion(aim0)
  p.x-=ox;p.z-=oy
  // 原地转镜头不动 cx、cy，p 算出来分毫不差；平移、跨档的缩放或俯角才让阴影相机变。
  if(box.right!==sr||!p.equals(light.target.position))stale=true
  box.left=box.bottom=-sr;box.right=box.top=sr;box.updateProjectionMatrix()
  state.turned?.()
  light.target.position.copy(p);light.position.copy(p).addScaledVector(sun,FAR/2);light.target.updateMatrixWorld()
 }
 // 低分辨率渲染后按整数倍放大：一个画布像素就是一个界面像素。
 function resize(){
  const box=canvas.parentElement,rw=Math.max(1,box.clientWidth),rh=Math.max(1,box.clientHeight)
  // width、height 是画布在页面上的 CSS 尺寸，和指针坐标同一个单位；样式里的尺寸是界面像素，由 body 的缩放放大。
  width=rw*grid.u;height=rh*grid.u
  canvas.style.width=rw+'px';canvas.style.height=rh+'px'
  renderer.setSize(rw,rh,false);ids.setSize(rw,rh);haze.setSize(rw,rh);traffic.size(rw,rh);stale=true
  update()
 }
 // tilt 是俯角，起始约 52°（与 scripts/check.js 的镜头公式一致），可在 20° 到 85° 之间调。
 const rest=Math.atan2(.79,.613)
 // 缩放是每格占多少画布像素，1 对应 CELL 个，和屏幕大小无关。
 // 以前缩放 1 是「画布横向放下 16 格」，小屏上同样的上限只有电脑三分之一的密度。
 // fit 是横向放下 16 格（或纵向 11 格）所需的缩放：打开时用它取景，但不超过上限 1；下限也跟着它走，小屏上才缩得到同样远。
 const fit=()=>Math.min(1,Math.min(width/16,height/11)/(CELL*grid.u))
 function home(){
  angle=.32;tilt=rest;zoom=1
  if(endless){place2(...space.base??[0,0]);resettle()}
  else{cx=Math.floor(w/2);cy=Math.floor(h/2)}
  resize();limit(fit());update()
 }
 // 缩放的上下限。没有边界的世界能再缩小到八分之一，低于原来的下限时换成远景。
 function limit(z){
  const low=fit()*.2
  zoom=T.MathUtils.clamp(z,endless?low/8:low,1);state.far=endless&&zoom<low*.999
 }
 home()
 new ResizeObserver(resize).observe(canvas.parentElement)
 function project(x,y){
  const rect=canvas.getBoundingClientRect()
  ray.setFromCamera({x:(x-rect.left)*2/width-1,y:1-(y-rect.top)*2/height},camera)
  // 镜头放低时，画面下边的地面可能在镜头后面：射线往回延长也要算，不能没有交点。
  const {origin:o,direction:d}=ray.ray
  return ray.ray.at(-(o.y-state.layer*pitch)/d.y,new T.Vector3())
 }
 const under2=at=>chunks.index(Math.round(at.x)+space.x,Math.round(at.z)+space.y,state.layer)
 // 读编号缓冲里指针下那个像素的格。只算看得见、且不在网格板下面的物体：铺着网格板时，当前层以下的不算。
 const texel1=new Uint8Array(4)
 function under(x,y){
  if(queued)paint()
  return read(x,y)
 }
 function read(x,y){
  const rect=canvas.getBoundingClientRect(),px=Math.floor((x-rect.left)*ids.width/width),py=ids.height-1-Math.floor((y-rect.top)*ids.height/height)
  if(px<0||py<0||px>=ids.width||py>=ids.height)return -1
  renderer.readRenderTargetPixels(ids,px,py,1,1,texel1)
  const k=texel1[0]+texel1[1]*256+texel1[2]*65536-1,i=endless?chunks.index(win.x+k%win.w,win.y+Math.floor(k/win.w)%win.h,Math.floor(k/(win.w*win.h))):k
  return texel1[3]&&(!state.grid||chunks.point(i)[2]>=state.layer)?i:-1
 }
 // how：'any' 取指针下任意可点的物体，'layer' 只取当前层的物体，否则不看物体；都没取到时取当前层平面上的格。
 function pick(x,y,how){
  const i=how?under(x,y):-1
  if(i>=0&&(how==='any'||chunks.point(i)[2]===state.layer))return i
  return under2(project(x,y))
 }
 // 铺管的起止格：编号缓冲里一台多格机器只记锚点格，从它右半边拉管会被当成从锚点拉，路径穿过机器自己。
 // 这里让指针的射线和这台机器的包围盒（占地 × 零件最高 1 格）求交，命中点所在的格就是玩家看到的那一格。
 function cell(x,y){
  const i=pick(x,y,'layer'),o=i>=0?chunks.root(i):-1
  const item=o>=0&&chunks.registry[chunks.cells[o]],list=item&&!item.pipe?chunks.cover(o,item,chunks.rots[o]):null
  if(!list||list.length<2)return i
  const box=new T.Box3()
  for(const j of list){const [p,q,c]=chunks.point(j),a=p-space.x,b=q-space.y;box.expandByPoint(new T.Vector3(a-.5,c*pitch,b-.5)).expandByPoint(new T.Vector3(a+.5,c*pitch+1,b+.5))}
  const rect=canvas.getBoundingClientRect()
  ray.setFromCamera({x:(x-rect.left)*2/width-1,y:1-(y-rect.top)*2/height},camera)
  const hit=ray.ray.intersectBox(box,new T.Vector3())
  if(!hit)return i
  hit.addScaledVector(ray.ray.direction,.01)
  const j=under2(hit)
  return list.includes(j)?j:i
 }
 // 指针扫过：不带坐标表示指针离开。
 function glow(x,y){
  // 不在这里同步重画再读像素：指针事件一帧能来好几次（双指时每指一次），每次都整帧重画会卡。
  aim=x==null?[]:[x,y];draw()
 }
 // 缩放上限是 1（每格 CELL 个画布像素）：再拉近，一格占的画布像素太多，面上只剩大块平涂，像素画的密度就没了。
 // 平移、缩放并转过 turn 弧度，(x,y) 下的地面点跟着指针走：缩放和转向都以它为中心。
 function move(x,y,dx=0,dy=0,factor=1,turn=0){
  const a=project(x-dx,y-dy)
  limit(zoom*factor);angle+=turn
  update()
  const b=project(x,y)
  steer(cx+a.x-b.x,cy+a.z-b.z)
  update()
 }
 // 格子中心在页面上的坐标，给贴着设备弹出的界面定位。
 // 第二个参数是从这格中心再偏出去的格数，多格的东西用它指到占地正中。
 function screen(i,[dx,dy]=[0,0]){
  const [x,y,z]=chunks.point(i),v=new T.Vector3(x-space.x+dx,z*pitch+.5,y-space.y+dy).project(camera),rect=canvas.getBoundingClientRect()
  return [rect.left+(v.x+1)*width/2,rect.top+(1-v.y)*height/2]
 }
 // 把镜头中心放到世界坐标 (x,y)。整数和小数分开，离 0 再远小数也不丢位。
 function place2(x,y){
  if(!endless){cx=x;cy=y;steer(x,y);return}
  const a=Math.round(T.MathUtils.clamp(x,MIN,MAX)),b=Math.round(T.MathUtils.clamp(y,MIN,MAX)),moved=a!==space.x||b!==space.y
  if(moved)state.leap?.(a,b)
  space.x=a;space.y=b;cx=x-a;cy=y-b
  if(moved)resettle()
  steer(cx,cy)
 }
 // 水平方向 d（东、南、西、北）在屏幕上的朝向，y 向下为正，长度为 1。
 const dirs=[[1,0],[0,1],[-1,0],[0,-1]]
 function heading(d){
  const v=new T.Vector3(dirs[d][0],0,dirs[d][1]).transformDirection(camera.matrixWorldInverse),l=Math.hypot(v.x,v.y)
  return [v.x/l,-v.y/l]
 }
 // 键盘平移：按屏幕方向移动若干格。
 function pan(dx,dy){
  const c=Math.cos(angle),s=Math.sin(angle)
  steer(cx+dx*c+dy*s,cy-dx*s+dy*c)
  update()
 }
 return {state,chunks,soil,far,space,renderer,unit:()=>CELL*zoom,preview,sockets,socketAt,draw,pick,cell,glow,home,move,pan,screen,heading,
  rotate(delta){angle+=delta;update()},
  // 开关动画。关掉时撤掉挂着的定时器，再画一帧把时间归零。
  animate(on){state.motion=!!on;if(!on){clearTimeout(timer);timer=0}traffic.play(state.motion,running);draw()},
  // 物流：flows 收核心下发的全表，calm 去掉编辑过的格，run 是模拟暂停或继续。
  flows(list){traffic.set(list);draw()},
  calm(cells){traffic.drop(cells)},
  run(on){if(running!==!!on){running=!!on;traffic.play(state.motion,running)}},
  // 开关物流线路层。
  routes(on){traffic.show(!!on);draw()},
  // 材质测试场景（?lab）用：单独关掉投影、接触压暗、描边和分界线这三遍。开关投影会让材质重编，阴影图也要重画。
  passes({shadow,soot:s,edges:e}){light.castShadow=shadow;soot.visible=s;quad.visible=e;stale=true;draw()},
  // 调试用：读出或还原镜头。依次是转角、俯角、缩放、镜头中心的格坐标；画面还取决于画布的宽高，一并读出但不能设。
  pose(p){
   if(p){
    [angle,tilt]=p;zoom=p[2]
    if(endless)limit(zoom)
    place2(p[3],p[4]);resize()
   }
   return [angle,tilt,zoom,space.x+cx,space.y+cy,width,height]
  },
  // 没有边界的世界：画面盖住的地面，[西, 北, 东, 南]，高到 top 的东西露在画面里时它脚下的地也算；sees 看一片是不是在画面里。
  cover(top){
   const r=canvas.getBoundingClientRect(),list=[]
   for(const [x,y] of [[r.left,r.top],[r.right,r.top],[r.right,r.bottom],[r.left,r.bottom]]){
    const p=project(x,y),{direction:d}=ray.ray,at=y=>{const t=(y-p.y)/d.y;list.push([p.x+d.x*t+space.x,p.z+d.z*t+space.y])}
    at(0);at(top)
   }
   aimed()
   return [Math.min,Math.max].flatMap(f=>[0,1].map(k=>f(...list.map(p=>p[k]))))
  },
  sees,
  // 小地图用：画面四个角落在当前层平面上的格坐标（左上、右上、右下、左下），和把镜头中心挪到某一格。
  frame(){
   const r=canvas.getBoundingClientRect()
   return [[r.left,r.top],[r.right,r.top],[r.right,r.bottom],[r.left,r.bottom]].map(([x,y])=>{const p=project(x,y);return [p.x+space.x,p.z+space.y]})
  },
  go(x,y){place2(x,y);update()},
  // 听声音的位置：镜头中心的格坐标、看的高度（层）、转角，和画面横向半边放得下几格。
  ear:()=>[space.x+cx,space.y+cy,focus,angle,camera.right],
  lean(delta){tilt=T.MathUtils.clamp(tilt+delta,.35,1.48);update()}}
}
// 调试计时：编号缓冲、阴影图、主画面、叠加层、网格和虚影五遍，各记本帧的绘制次数、三角形和毫秒数，毫秒另记最近 60 个里的最大值。
// 有 EXT_disjoint_timer_query_webgl2 时每遍一个 GPU 时间查询（不能嵌套，所以逐遍开关）。结果晚几帧才到，
// 画面又是按需重画，所以另起一个只读查询、只改读数的 requestAnimationFrame 轮询，查询都取回就停，不触发重画。
// 没有这个扩展（手机上常见）时，每遍前后各 gl.finish() 一次，用 performance.now() 量墙钟时间：会打乱流水线，数值偏大。
// 阴影图是 Three 在主画面那次 render 里、画任何东西之前调 shadowMap.render 画的。这里把这个方法包一层：
// arm 之后的下一次调用，阴影图要重画就单记一遍，然后开始记主画面。只在调试时包，平时画法不变。
// 升级 Three 时要确认 render 仍然调实例上的 shadowMap.render。
// rows：0–4 五遍，5 整帧（GPU 查询时是五遍之和，否则是 paint 的墙钟时间），6 paint 的 CPU 时间。
function createMeter(renderer,probe){
 const gl=renderer.getContext(),ext=gl.getExtension('EXT_disjoint_timer_query_webgl2'),info=renderer.info.render
 const map=renderer.shadowMap,inner=map.render
 let armed=false
 map.render=function(...a){
  if(!armed)return inner.apply(this,a)
  armed=false
  if(map.needsUpdate){meter.begin(1);inner.apply(this,a);meter.end(1)}
  meter.begin(2)
 }
 const rows=Array.from({length:7},()=>({calls:0,tris:0,last:null,max:null,ring:[]}))
 // paints 是重画的总次数，recent 是最近 1 秒内的次数（按重画时刻算，画面不动时这个数停在最后一次的值）。
 const out={gpu:!!ext,rows,shadow:{drawn:false,count:0},paints:0,recent:0},times=[]
 const free=[],pending=[]
 let c0=0,v0=0,w0=0,start=0,rec=null,polling=false
 const add=(r,v)=>{r.last=v;r.ring.push(v);if(r.ring.length>60)r.ring.shift();r.max=Math.max(...r.ring)}
 function poll(){
  const lost=pending.length&&gl.getParameter(ext.GPU_DISJOINT_EXT)
  // GPU_DISJOINT_EXT 置位说明这段时间里计时不可信（换频、切任务等），还在等的结果一律作废。
  if(lost)for(const p of pending)p[2].bad=true
  while(pending.length&&gl.getQueryParameter(pending[0][0],gl.QUERY_RESULT_AVAILABLE)){
   const [q,i,f]=pending.shift(),ms=gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6
   free.push(q)
   if(f.bad)continue
   add(rows[i],ms);f.sum+=ms
   if(!--f.left)add(rows[5],f.sum)
  }
  probe(out)
  if((polling=pending.length>0))requestAnimationFrame(poll)
 }
 const meter={
  arm(){armed=true},
  frame(){
   // 估算时先等上一帧的活干完，整帧才不算它。
   if(ext)rec={left:0,sum:0,bad:false}
   else gl.finish()
   start=performance.now()
   out.paints++;times.push(start);while(times[0]<start-1e3)times.shift();out.recent=times.length
   out.shadow.drawn=false;for(let i=0;i<5;i++)rows[i].calls=rows[i].tris=0
  },
  begin(i){
   c0=info.calls;v0=info.triangles
   if(i===1){out.shadow.drawn=true;out.shadow.count++}
   if(ext){const q=free.pop()??gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,q);pending.push([q,i,rec]);rec.left++}
   else{gl.finish();w0=performance.now()}
  },
  end(i){
   const r=rows[i]
   if(ext)gl.endQuery(ext.TIME_ELAPSED_EXT)
   else{gl.finish();add(r,performance.now()-w0)}
   r.calls=info.calls-c0;r.tris=info.triangles-v0
  },
  done(calls,tris){
   const ms=performance.now()-start
   rows[5].calls=calls;rows[5].tris=tris
   if(ext){add(rows[6],ms);if(!polling){polling=true;requestAnimationFrame(poll)}}
   else add(rows[5],ms)
   probe(out)
  }}
 return meter
}
