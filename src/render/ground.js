import * as T from 'three'
// 地面：地基是一张不变的平面，每格一种地板（草、土、沙、岩、水……），没有高低。
// 整张地图画成一张贴图，每格 16 个纹素，一个纹素就是模型的一个单位（1/16 格），缩放 1 时占 2 个画布像素，和机器表面的纹理一样粗细。
// 两种地板的交界不走格线的直角：一格的某个角上，横竖两个邻格是同一种别的地板时，这个角切掉半格让给它，
// 所以斜着排的格子连成一条 45° 的直边，河岸是折线，不是台阶。
// 纹素的 alpha 存地形标记：0 是水，255 是平地，其余是交界的朝向和位置。
const PX=16
const hash=(x,y,s)=>{
 let h=Math.imul(x,374761393)^Math.imul(y,668265263)^Math.imul(s,1442695041)
 h=Math.imul(h^h>>>13,1274126177)
 return ((h^h>>>16)>>>0)/4294967296
}
// 大色块拉远仍然可见。随机值只存稀疏格点，插值后分档，细节固定在世界坐标上。
function field(w,h,n,seed){
 const stride=Math.ceil(w/n)+1,grid=new Float32Array(stride*(Math.ceil(h/n)+1))
 for(let i=0;i<grid.length;i++)grid[i]=hash(i%stride,Math.floor(i/stride),seed)-.5
 return (x,y)=>{
  const u=x/n,v=y/n,i=Math.floor(u)+Math.floor(v)*stride,a=u-Math.floor(u),b=v-Math.floor(v)
  return (grid[i]*(1-a)+grid[i+1]*a)*(1-b)+(grid[i+stride]*(1-a)+grid[i+stride+1]*a)*b
 }
}
// 底色、视觉高度、纹理。高度只给边沿画明暗，建造面仍是平的。
const LOOKS={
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
  const line=(y+Math.floor(f*12)+32)%9
  return f*.18+(hash(x>>3,y>>3,8)>.55?(line===0?.09:line===1?-.07:0):0)+(hash(x,y,10)>.96?.08:0)
 }],
 rock:[0x7a8492,3,(x,y,f)=>f*.32+(grainData[(x&255)+256*(y&255)]-128)/220],
 water:[0x1c86ac,-1,(x,y,f,d)=>d<=3?.29:d<=12?.11:f*.24-.08],
}
const plain=[0x4a4f55,0,()=>0]
// 碎石只用一个低面数网格。底部埋进地表，旋转镜头时轮廓、受光面和投影都跟随场景。
function createPebbles(points){
 if(!points.length)return null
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
 return scatter(geometry,new T.MeshLambertMaterial({vertexColors:true}),points,({x,z,r,sand},matrix,color)=>{
  const a=hash(x,z,61),b=hash(x,z,62)
  matrix.makeRotationY(a*Math.PI*2).scale(scale.set(r,r*(.61+.38*b),r*(.65+.31*a)))
  color.setHex(sand?0xd2aa7d:0xa6b2c0).multiplyScalar(.74+.48*b)
 })
}
const scale=new T.Vector3()
// 每类装饰一次绘制。区块变化时重排实例，空出机器、管道和资源点的占地。
function scatter(geometry,material,points,place,cast=true){
 const mesh=new T.InstancedMesh(geometry,material,points.length)
 mesh.castShadow=cast;mesh.receiveShadow=true
 const matrix=new T.Matrix4(),color=new T.Color()
 function sync(chunks){
  let n=0
  for(const p of points){
   if(chunks.cells[p.cell]||chunks.ground.has(p.cell))continue
   place(p,matrix,color,n)
   matrix.setPosition((p.x+.5)/PX-.5,-.02,(p.z+.5)/PX-.5)
   mesh.setMatrixAt(n,matrix)
   mesh.setColorAt(n++,color)
  }
  mesh.count=n
  mesh.instanceMatrix.needsUpdate=true
  if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true
  mesh.computeBoundingSphere()
 }
 return {mesh,sync}
}
// 草叶和花共用一张 4 帧小图。图底钉在地面，只有顶点偏移跟随镜头，受光方向始终朝上。
function plants(points){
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
 const geometry=new T.PlaneGeometry(1,1).translate(0,.5,0)
 for(let i=0;i<4;i++)geometry.attributes.normal.setXYZ(i,0,1,0)
 const frame=new T.InstancedBufferAttribute(new Float32Array(points.length),1)
 geometry.setAttribute('frame',frame)
 const mat=new T.MeshLambertMaterial({map,alphaTest:.5})
 mat.onBeforeCompile=shader=>{
  shader.vertexShader='attribute float frame;\n'+shader.vertexShader
   .replace('#include <uv_vertex>','#include <uv_vertex>\n vMapUv.x=(vMapUv.x+frame)*.25;')
   .replace('#include <begin_vertex>','vec3 transformed=transpose(mat3(viewMatrix))*position;')
 }
 const batch=scatter(geometry,mat,points,({x,z,style},matrix,color,n)=>{
  const r=(style?.39:.24)+hash(x,z,75)*.16
  matrix.makeScale(r,r,r)
  color.setScalar(style?1.18:.82+hash(x,z,76)*.44)
  frame.setX(n,style)
 },false)
 return {mesh:batch.mesh,sync(chunks){batch.sync(chunks);frame.needsUpdate=true}}
}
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
const grainData=new Uint8Array(256*256)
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
export const rockGrain=new T.DataTexture(grainData,256,256,T.RedFormat)
rockGrain.magFilter=rockGrain.minFilter=T.NearestFilter
rockGrain.generateMipmaps=false;rockGrain.needsUpdate=true
// land：{kinds:[{look,tint,solid}],cells:每格的地板在 kinds 里的下标}。tick 是 models 的时间 uniform。
// 返回地面的材质和 wet：有水的地方按 8×8 格一块列出的包围盒，重画策略拿它判断视野里有没有会动的水面。
export function createGround([w,h],land,tick){
 const W=w*PX,H=h*PX,kind=new Uint8Array(W*H),water=land.kinds.map(k=>k.solid===false)
 const at=(x,y)=>land.cells[Math.min(w-1,Math.max(0,x))+w*Math.min(h-1,Math.max(0,y))]
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const own=at(x,y)
  for(let v=0;v<PX;v++)for(let u=0;u<PX;u++){
   const du=u<8?u:15-u,dv=v<8?v:15-v
   let k=own
   if(du+dv<8){
    const a=at(x+(u<8?-1:1),y),b=at(x,y+(v<8?-1:1))
    if(a===b)k=a
   }
   kind[x*PX+u+W*(y*PX+v)]=k
  }
 }
 // 离另一边（水面看岸，地面看水）有几个纹素，只量到 16。两遍扫过的街区距离。
 const far=new Uint8Array(W*H).fill(16),wet=i=>water[kind[i]]
 const pass=(i,j)=>{if(wet(i)!==wet(j))far[i]=1;else if(far[j]+1<far[i])far[i]=far[j]+1}
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){const i=x+W*y;if(x)pass(i,i-1);if(y)pass(i,i-W)}
 for(let y=H-1;y>=0;y--)for(let x=W-1;x>=0;x--){const i=x+W*y;if(x<W-1)pass(i,i+1);if(y<H-1)pass(i,i+W)}
 const data=new Uint8Array(W*H*4),broad=field(W,H,72,21),patch=field(W,H,19,22)
 const looks=land.kinds.map(k=>LOOKS[k.look]??plain),level=looks.map(l=>l[1])
 // 固定日照烘进底色。另存指向低处的方向和距边缘的档位，转动时再计算侧面露出多少。
 const height=i=>level[kind[i]]
 function relief(i,x,y,z){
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
   data[4*i+3]=1+2-Math.round(dx*k)+5*(2-Math.round(dz*k))+band*25+(turf?100:0)
  }
  const slope=turf?9:14
  const light=(5*dx+7*slope-4*dz)/(7*Math.hypot(dx,slope,dz))-1
  // 高处保留受光的草皮边，低处压一条接触阴影，避免亮色连到沙地上。
  const rim=Math.max(-.2,Math.min(.18,light))
  if(low)return rim*.55-(turf?.21:.14)
  if(outer)return rim*.65-(turf?.11:.06)
  return rim
 }
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){
  const i=x+W*y,id=kind[i],k=land.kinds[id],look=looks[id],z=level[id],s=water[id]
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
   m+=relief(i,x,y,z)
   if(d<=4)m-=d<=2?.14:.07
   warm=Math.round(m*steps/2)*2/steps
  }
  m=Math.round((1+m)*steps)/steps
  data[i*4]=Math.min(255,(c>>16&255)*(m+warm*.32))
  data[i*4+1]=Math.min(255,(c>>8&255)*m)
  data[i*4+2]=Math.min(255,(c&255)*(m-warm*.42))
  if(!s&&!data[i*4+3])data[i*4+3]=255
 }
 const points=[],tufts=[]
 for(let y=2;y<H-2;y+=5)for(let x=2;x<W-2;x+=5){
  const z=y+Math.floor(hash(x,y,70)*5)-2,u=x+Math.floor(hash(x,y,71)*5)-2
  const i=u+z*W,id=kind[i],look=looks[id],cell=(u>>4)+(z>>4)*w
  if(water[id])continue
  const f=patch(u,z),seed=hash(x,y,72)
  if(look===LOOKS.grass&&seed<.12+f*.46){
   const style=hash(x,y,73)<.115?1+Math.floor(hash(x,y,74)*3):0
   tufts.push({x:u,z,style,cell})
  }
 }
 function chip(x,z,r,sand){
  if(x<0||z<0||x>=W||z>=H)return
  const look=looks[kind[x+W*z]]
  if(sand?look!==LOOKS.sand:look!==LOOKS.rock&&look!==LOOKS.grass)return
  points.push({x,z,r:r/PX,sand,cell:Math.floor(x/PX)+Math.floor(z/PX)*w})
 }
 for(let y=0;y<H;y+=12)for(let x=0;x<W;x+=12){
  const i=x+y*W,look=looks[kind[i]],sand=look===LOOKS.sand
  if(sand?far[i]<16:look!==LOOKS.rock)continue
  const seed=hash(x,y,31)
  if(seed>(sand?.23:.45)+patch(x,y)*.55)continue
  const cx=x+Math.floor(hash(x,y,32)*10)-5,cy=y+Math.floor(hash(x,y,33)*10)-5
  const r=hash(x,y,34)
  chip(cx,cy,1.8+4.2*r,sand)
  if(r>.45)chip(cx+(seed>.2?7:-7),cy+3,1.7,sand)
  if(r>.8)chip(cx-4,cy-7,2.8,sand)
 }
 const map=new T.DataTexture(data,W,H,T.RGBAFormat)
 map.colorSpace=T.SRGBColorSpace;map.magFilter=map.minFilter=T.NearestFilter;map.generateMipmaps=false;map.needsUpdate=true
 // 水面是流体，和机器里的流体一样每秒 10 跳地动：一道道短的亮波纹顺着 x 慢慢漂，稀疏的亮点每 3 跳换一批。
 // 远景只留成组的宽波纹，单点闪光淡出。
 const material=new T.ShaderMaterial({
  uniforms:{map:{value:map},size:{value:new T.Vector2(w,h)},uTick:tick},
  vertexShader:`varying vec2 vP;
void main(){
 vec4 p=modelMatrix*vec4(position,1.);
 vP=p.xz+.5;
 gl_Position=projectionMatrix*viewMatrix*p;
}`,
  fragmentShader:`uniform sampler2D map;uniform vec2 size;uniform float uTick;varying vec2 vP;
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
   vec2 g=floor(waterP/(footprint>1.5?vec2(3.,1.5):vec2(1.)));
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
 const boxes=[]
 for(let y=0;y<h;y+=8)for(let x=0;x<w;x+=8){
  let any=false
  for(let b=y;b<Math.min(h,y+8)&&!any;b++)for(let a=x;a<Math.min(w,x+8);a++)if(water[at(a,b)]){any=true;break}
  if(any)boxes.push(new T.Box3(new T.Vector3(x-.5,-.1,y-.5),new T.Vector3(x+7.5,.1,y+7.5)))
 }
 return {material,wet:boxes,details:[createPebbles(points),tufts.length&&plants(tufts)].filter(Boolean)}
}
