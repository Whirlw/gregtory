import * as T from 'three'
import {Chunks,pitch,extent} from './chunks.js'
import {texel} from '../pixel.js'

export function createView(canvas,size,registry,art,models,stats){
 const [w,h,n]=size,scene=new T.Scene(),camera=new T.OrthographicCamera()
 const renderer=new T.WebGLRenderer({canvas,antialias:false})
 renderer.setClearColor(0x0b0e17)
 // 投影：平行光打一张硬边的阴影图，机器之间互相遮挡，也落在地面上。阴影图只跟着镜头看得见的那一片走，
 // 中心按阴影图的像素取整，平移镜头时影子边缘不抖。阴影图 2048² 不便宜，只在结果可能变了时重画（见 shadows）。
 const light=new T.DirectionalLight(0xfff4e0,2.3),sun=new T.Vector3(-4,8,3).normalize(),MAP=2048
 const aim0=new T.Quaternion().setFromRotationMatrix(new T.Matrix4().lookAt(sun,new T.Vector3(),new T.Vector3(0,1,0))),aim1=aim0.clone().invert()
 light.castShadow=true
 light.shadow.mapSize.set(MAP,MAP);light.shadow.bias=-.0004;light.shadow.normalBias=.02
 light.shadow.camera.near=1;light.shadow.camera.far=160
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.BasicShadowMap;renderer.shadowMap.autoUpdate=false
 scene.add(light,light.target,new T.HemisphereLight(0xdfeaf5,0x59616b,1.5))
 const chunks=new Chunks(scene,size,registry,models)
 const flat=(material,y)=>{
  const mesh=new T.Mesh(new T.PlaneGeometry(w,h),material)
  mesh.rotation.x=-Math.PI/2
  mesh.position.set((w-1)/2,y,(h-1)/2)
  return mesh
 }
 // 地面：最初版的深蓝灰方砖，每格一块，左上两条暗缝，角上一个亮点。
 const tile=document.createElement('canvas')
 tile.width=tile.height=64
 const ctx=tile.getContext('2d')
 ctx.fillStyle='#253441';ctx.fillRect(0,0,64,64)
 ctx.fillStyle='#192632';ctx.fillRect(0,0,64,2);ctx.fillRect(0,0,2,64)
 ctx.fillStyle='#455766';ctx.fillRect(5,5,3,3)
 const ground=new T.CanvasTexture(tile)
 ground.colorSpace=T.SRGBColorSpace;ground.wrapS=ground.wrapT=T.RepeatWrapping;ground.repeat.set(w,h)
 const floor=flat(new T.MeshBasicMaterial({map:ground}),-.02),paved=floor.material,blank=new T.MeshBasicMaterial({colorWrite:false})
 // 地面上的影子：一张只显示阴影的透明板，贴在地砖上面。
 const shade=flat(new T.ShadowMaterial({opacity:.42}),-.015)
 shade.receiveShadow=true
 // 当前层的半透明网格板：下层透过它压暗可见。按画布像素逐点判断，线宽恒为 1 像素、硬边，不随缩放糊开。
 // 网格分级：间距 1、4、16、64 格……取画面上间距不小于 16 像素的最细一级画暗线，再粗一级画亮线；缩小时细线整级消失。
 const sheet=flat(new T.ShaderMaterial({
  transparent:true,depthWrite:false,
  uniforms:{step:{value:1},fill:{value:true}},
  vertexShader:`varying vec2 vP;
void main(){
 vec4 p=modelMatrix*vec4(position,1.);
 vP=p.xz+.5;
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
 scene.add(floor,shade);front.add(sheet,ghosts)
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
 // 叠红的格：每格一个字节，按线性索引排成 w × (h·n) 的贴图。
 const mask=new T.DataTexture(new Uint8Array(w*h*n),w,h*n,T.RedFormat,T.UnsignedByteType)
 let marked=[]
 // cells: [格, 冲突, 机器定义, 管道的连接状态, 朝向]；冲突为 'frame' 时画红框，其余为真时叠红。
 // 叠红按物体算：冲突格属于多格机器时，整台机器变红。
 // fail：整批建不成，所有虚影都染红。
 function preview(cells,fail){
  ghosts.clear()
  for(const i of marked)mask.image.data[i]=0
  marked=[]
  for(const [i,conflict,item,links,rot] of cells){
   const [x,y,z]=chunks.point(i)
   const add=mesh=>{mesh.renderOrder=2;mesh.position.set(x,z*pitch,y);ghosts.add(mesh)}
   if(item)add(new T.Mesh(models.tile(item,{links,rot}).geometry,conflict||fail?bad:good))
   if(conflict==='frame'){
    const [ew,ed,eh]=extent(registry[chunks.cells[i]],chunks.rots[i]),wire=new T.LineSegments(outline(ew,ed,eh),frame)
    add(wire);wire.position.x+=(ew-1)/2;wire.position.z+=(ed-1)/2;wire.position.y+=.27+(eh-1)*pitch/2;wire.renderOrder=4
   }else if(conflict){const j=chunks.root(i);mask.image.data[j]=255;marked.push(j)}
  }
  mask.needsUpdate=true
  draw()
 }
 // 可装舱室的面：拿着舱室时，装得下它的空舱位所在的面罩一层绿光，指针指着的那面更亮。隔着机身也看得见、点得到。
 const spots=new T.Group(),face=new T.PlaneGeometry(1,1)
 const lamp=opacity=>new T.MeshBasicMaterial({color:0x4fe36a,transparent:true,opacity,depthTest:false,depthWrite:false,side:T.DoubleSide})
 const dim=lamp(.42),lit2=lamp(.8)
 front.add(spots)
 // list: [格, 面]，面依次是东、南、西、北、上、下。
 function sockets(list){
  spots.clear()
  for(const [i,f] of list){
   const [x,y,z]=chunks.point(i),mesh=new T.Mesh(face,dim),r=.52
   mesh.position.set(x+[r,0,-r,0,0,0][f],z*pitch+.5+[0,0,0,0,r,-r][f],y+[0,r,0,-r,0,0][f])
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
 const ids=new T.WebGLRenderTarget(1,1,{minFilter:T.NearestFilter,magFilter:T.NearestFilter,depthTexture:new T.DepthTexture(1,1)})
 const tag=pipe=>new T.ShaderMaterial({
  side:T.DoubleSide,
  uniforms:{map:{value:art.texture},size:{value:new T.Vector2(w,h)},pitch:{value:pitch}},
  vertexShader:`uniform vec2 size;uniform float pitch;varying vec2 vUv;flat varying vec3 vId;
void main(){
 vUv=uv;
 vec3 o=instanceMatrix[3].xyz;
 float id=o.x+size.x*(o.z+size.y*floor(o.y/pitch+.5))+1.;
 vId=vec3(mod(id,256.),mod(floor(id/256.),256.),floor(id/65536.))/255.;
 #include <begin_vertex>
 #include <project_vertex>
}`,
  fragmentShader:`uniform sampler2D map;varying vec2 vUv;flat varying vec3 vId;
void main(){
 if(texture2D(map,vUv).a<.5)discard;
 gl_FragColor=vec4(vId,${pipe?'.5':'1.'});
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
  uniforms:{ids:{value:ids.texture},mask:{value:mask},w:{value:w}},
  vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:`uniform sampler2D ids,mask;uniform float w;
void main(){
 vec4 a=texelFetch(ids,ivec2(gl_FragCoord.xy),0);
 if(a.a==0.)discard;
 float i=dot(floor(a.rgb*255.+.5),vec3(1.,256.,65536.))-1.;
 if(texelFetch(mask,ivec2(mod(i,w),floor(i/w)),0).r==0.)discard;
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
 gl_FragColor=vec4(.02,.03,.06,v*.5);
}`,
 })
 // 边线最后画，叠红和提亮不盖住黑线。
 edges.transparent=true
 const quad=new T.Mesh(new T.PlaneGeometry(2,2),edges),shine=new T.Mesh(quad.geometry,glows),red=new T.Mesh(quad.geometry,reds),soot=new T.Mesh(quad.geometry,dims)
 quad.frustumCulled=shine.frustumCulled=red.frustumCulled=soot.frustumCulled=false
 soot.renderOrder=-1;red.renderOrder=0;shine.renderOrder=1;quad.renderOrder=2
 const rim=new T.Scene().add(soot,red,shine,quad)
 const meshes=()=>chunks.layers.flatMap(g=>g.visible?g.children.flatMap(c=>c.children):[])
 const ray=new T.Raycaster(),plane=new T.Plane(new T.Vector3(0,1,0))
 // above：是否显示当前层上方的各层；grid：是否铺分层遮板（选中物品时才铺）。
 const state={layer:n-1,selected:-1,above:false,grid:false}
 let width,height,angle,tilt,zoom,cx,cy,queued=false
 function draw(){
  if(queued)return
  queued=true
  requestAnimationFrame(()=>{if(queued)paint()})
 }
 // 选中物体的描边色：物品管道橙、流体管道蓝、机器绿。
 const hues={item:0xff9a2e,fluid:0x3fa9ff,machine:0x4fe36a}
 let lit=-1,aim=null
 // 阴影图要不要重画。投影的只有区块里的机器和管道（地面、阴影板、虚影都不投影），所以只看三件事：
 // 投影的网格换了没有（区块重建换成新对象、层的显隐都会让列表变），阴影相机挪了没有（update 里比），
 // 画布换了尺寸或 WebGL 上下文恢复。指针扫过、选中、转镜头都不重画。
 let stale=true,casts=[]
 canvas.addEventListener('webglcontextrestored',()=>{stale=true;draw()})
 function paint(){
  queued=false
  const {layer,selected}=state
  chunks.layers.forEach((g,i)=>g.visible=i<=layer||state.above)
  // 只在选中物品时铺网格板；与实体地面重叠（L1 正好贴着地面）时只画网格线，不画底色。
  sheet.position.y=layer*pitch-.006;sheet.visible=state.grid;sheet.material.uniforms.fill.value=layer>0
  const kind=registry[chunks.cells[selected]]
  edges.uniforms.sel.value=kind?selected+1:-1
  if(kind)edges.uniforms.hue.value.set(hues[kind.pipe?.carries??'machine'])
  const list=meshes()
  if(list.length!==casts.length||list.some((m,i)=>m!==casts[i]))stale=true
  casts=list
  for(const m of list){m.userData.material=m.material;m.material=tags[+!!m.userData.pipe]}
  // 地面只写深度不写编号：编号缓冲里它仍算背景，接触压暗要用它的深度。
  floor.material=blank;shade.visible=false
  renderer.setClearColor(0,0);renderer.setRenderTarget(ids);renderer.render(scene,camera)
  for(const m of list)m.material=m.userData.material
  // 指针扫过：等本帧的编号缓冲画好再读指针下那一格，一帧至多读一次。
  if(aim){lit=aim.length?read(...aim):-1;aim=null}
  glows.uniforms.lit.value=lit>=0?lit+1:-1
  floor.material=paved;shade.visible=true;renderer.setClearColor(0x0b0e17,1)
  // 放在主画面这一遍：编号缓冲那一遍换了材质、藏了阴影板，不能在那时画阴影图。
  if(stale){renderer.shadowMap.needsUpdate=true;stale=false}
  renderer.setRenderTarget(null);renderer.render(scene,camera)
  const calls=renderer.info.render.calls
  // unit 是每格的画布像素数。网格板的最细一级：间距不小于 16 像素。
  const unit=ids.width/(camera.right-camera.left)
  dims.uniforms.unit.value=unit;dims.uniforms.span.value=camera.far-camera.near
  let step=1
  while(step*unit<16)step*=4
  sheet.material.uniforms.step.value=step
  // 管段之间的深度阈值：约 4 个画布像素宽的世界距离，换算到深度缓冲的 0–1。
  edges.uniforms.gap.value=4/unit/(camera.far-camera.near)
  renderer.autoClear=false
  renderer.render(rim,camera);renderer.render(front,camera)
  renderer.autoClear=true
  stats(calls)
 }
 function update(){
  const scale=Math.min(width/16,height/11)*zoom
  camera.right=width/(2*scale);camera.left=-camera.right
  camera.top=height/(2*scale);camera.bottom=-camera.top
  const target=new T.Vector3(cx,(n-1)*pitch/2,cy)
  const dist=Math.max(w,h,n*pitch)*3
  camera.far=dist*2
  const r=Math.cos(tilt)
  camera.position.set(Math.sin(angle)*r,Math.sin(tilt),Math.cos(angle)*r).multiplyScalar(dist).add(target)
  camera.lookAt(target);camera.updateProjectionMatrix();camera.updateMatrixWorld()
  // 阴影图盖住看得见的地面：半径取成 2 的半次幂的档位，缩放时不会每帧都变。
  const reach=Math.hypot(camera.right,camera.top/Math.sin(tilt))+4,sr=Math.min(96,2**(Math.ceil(Math.log2(reach)*2)/2)),t=2*sr/MAP,box=light.shadow.camera
  const p=new T.Vector3(cx,0,cy).applyQuaternion(aim1)
  p.x=Math.round(p.x/t)*t;p.y=Math.round(p.y/t)*t;p.applyQuaternion(aim0)
  // 原地转镜头不动 cx、cy，p 算出来分毫不差；平移、跨档的缩放或俯角才让阴影相机变。
  if(box.right!==sr||!p.equals(light.target.position))stale=true
  box.left=box.bottom=-sr;box.right=box.top=sr;box.updateProjectionMatrix()
  light.target.position.copy(p);light.position.copy(p).addScaledVector(sun,80);light.target.updateMatrixWorld()
  state.moved?.()
  draw()
 }
 // 低分辨率渲染后按整数倍放大：每个画布像素对齐界面的像素网格。
 function resize(){
  const px=texel(),rect=canvas.parentElement.getBoundingClientRect()
  const rw=Math.max(1,Math.ceil(rect.width/px-.01)),rh=Math.max(1,Math.ceil(rect.height/px-.01))
  width=rw*px;height=rh*px
  canvas.style.width=width+'px';canvas.style.height=height+'px'
  renderer.setSize(rw,rh,false);ids.setSize(rw,rh);stale=true
  update()
 }
 // tilt 是俯角，起始约 52°（与 scripts/check.js 的镜头公式一致），可在 20° 到 85° 之间调。
 const rest=Math.atan2(.79,.613)
 function home(){angle=.32;tilt=rest;zoom=1;cx=Math.floor(w/2);cy=Math.floor(h/2);resize()}
 home()
 new ResizeObserver(resize).observe(canvas.parentElement)
 function project(x,y){
  const rect=canvas.getBoundingClientRect()
  ray.setFromCamera({x:(x-rect.left)*2/width-1,y:1-(y-rect.top)*2/height},camera)
  plane.constant=-state.layer*pitch
  return ray.ray.intersectPlane(plane,new T.Vector3())
 }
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
  const i=texel1[0]+texel1[1]*256+texel1[2]*65536-1
  return texel1[3]&&(!state.grid||chunks.point(i)[2]>=state.layer)?i:-1
 }
 // how：'any' 取指针下任意可点的物体，'layer' 只取当前层的物体，否则不看物体；都没取到时取当前层平面上的格。
 function pick(x,y,how){
  const i=how?under(x,y):-1
  if(i>=0&&(how==='any'||chunks.point(i)[2]===state.layer))return i
  const at=project(x,y)
  return chunks.index(Math.round(at.x),Math.round(at.z),state.layer)
 }
 // 指针扫过：不带坐标表示指针离开。
 function glow(x,y){
  // 不在这里同步重画再读像素：指针事件一帧能来好几次（双指时每指一次），每次都整帧重画会卡。
  aim=x==null?[]:[x,y];draw()
 }
 // 缩放上限是 1（默认镜头，横向约 16 格）：再拉近，一格占的画布像素太多，面上只剩大块平涂，像素画的密度就没了。
 // 平移、缩放并转过 turn 弧度，(x,y) 下的地面点跟着指针走：缩放和转向都以它为中心。
 function move(x,y,dx=0,dy=0,factor=1,turn=0){
  const a=project(x-dx,y-dy)
  zoom=T.MathUtils.clamp(zoom*factor,.2,1);angle+=turn
  update()
  const b=project(x,y)
  cx=T.MathUtils.clamp(cx+a.x-b.x,0,w-1);cy=T.MathUtils.clamp(cy+a.z-b.z,0,h-1)
  update()
 }
 // 格子中心在页面上的坐标，给贴着设备弹出的界面定位。
 function screen(i){
  const [x,y,z]=chunks.point(i),v=new T.Vector3(x,z*pitch+.5,y).project(camera),rect=canvas.getBoundingClientRect()
  return [rect.left+(v.x+1)*width/2,rect.top+(1-v.y)*height/2]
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
  cx=T.MathUtils.clamp(cx+dx*c+dy*s,0,w-1);cy=T.MathUtils.clamp(cy-dx*s+dy*c,0,h-1)
  update()
 }
 return {state,chunks,preview,sockets,socketAt,draw,pick,glow,home,move,pan,screen,heading,
  rotate(delta){angle+=delta;update()},
  // 调试用：读出或还原镜头。依次是转角、俯角、缩放、镜头中心的格坐标；画面还取决于画布的宽高，一并读出但不能设。
  pose(p){
   if(p){[angle,tilt,zoom,cx,cy]=p;resize()}
   return [angle,tilt,zoom,cx,cy,width,height]
  },
  lean(delta){tilt=T.MathUtils.clamp(tilt+delta,.35,1.48);update()}}
}
