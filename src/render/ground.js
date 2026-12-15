import * as T from 'three'
// 地面：地基是一张不变的平面，每格一种地板（草、土、沙、岩、水……），没有高低。
// 整张地图画成一张贴图，每格 16 个纹素，一个纹素就是模型的一个单位（1/16 格），缩放 1 时占 2 个画布像素，和机器表面的纹理一样粗细。
// 两种地板的交界不走格线的直角：一格的某个角上，横竖两个邻格是同一种别的地板时，这个角切掉半格让给它，
// 所以斜着排的格子连成一条 45° 的直边，河岸是折线，不是台阶。
// 水面（数据包里 solid 为 false 的地板）按离岸远近分三档深浅，岸边的地面压暗一圈；纹素的不透明度留给着色器认水面：0 是水，255 是地。
const PX=16
const hash=(x,y,s)=>{
 let h=Math.imul(x,374761393)^Math.imul(y,668265263)^Math.imul(s,1442695041)
 h=Math.imul(h^h>>>13,1274126177)
 return ((h^h>>>16)>>>0)/4294967296
}
// 每种画法：底色，和一个按纹素位置给出亮度增减的函数；返回数组时是直接换成的颜色（花、石子）。
// 地面是背景：明度压在机器和资源点之下，但颜色不压灰，几种地板的色相拉开（草绿、土褐、沙黄、岩地蓝紫灰、水青蓝），
// 画面的颜色主要靠这一大片撑着。岩地偏蓝紫，和山岩背光面的色偏一个方向，矿点的暖色在它上面跳得出来。
const LOOKS={
 grass:[0x4b7337,(x,y)=>{
  const a=hash(x>>2,y>>2,1),b=hash(x>>4,y>>4,2),t=hash(x,y,3)
  if(hash(x>>1,y>>1,4)>.9955&&!(x&1)&&!(y&1))return a>.66?0xe0d26a:a>.33?0xd6dde0:0xd48a9a
  return (a<.28?-.07:a>.8?.06:0)+(b<.4?-.05:0)+(t>.968?.15:hash(x,y-1,3)>.968?-.12:0)
 }],
 dirt:[0x6b4a32,(x,y)=>{
  const a=hash(x>>2,y>>2,5)
  if(hash(x,y,6)>.988)return 0x7d766b
  return (a<.3?-.07:a>.75?.06:0)+(hash(x>>1,y,7)>.93?-.08:0)
 }],
 sand:[0xab9662,(x,y)=>(hash(x>>2,y>>2,8)<.3?-.05:0)+(hash(x>>1,y>>1,9)<.2?-.04:0)+(hash(x,y,10)>.975?.08:0)],
 rock:[0x525a6a,(x,y)=>{
  const a=hash(x>>2,y>>2,11)
  return (a<.3?-.07:a>.72?.06:0)+(hash(x>>1,y,12)>.972?-.17:0)+(hash(x,y,13)>.985?.1:0)
 }],
 water:[0x23708f,(x,y,d)=>(d<2?.3:d<5?.1:hash(x>>3,y>>3,14)<.4?-.1:-.04)],
}
const plain=[0x4a4f55,()=>0]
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
 // 离另一边（水面看岸，地面看水）有几个纹素，只量到 8。两遍扫过的街区距离。
 const far=new Uint8Array(W*H).fill(8),wet=i=>water[kind[i]]
 const pass=(i,j)=>{if(wet(i)!==wet(j))far[i]=1;else if(far[j]+1<far[i])far[i]=far[j]+1}
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){const i=x+W*y;if(x)pass(i,i-1);if(y)pass(i,i-W)}
 for(let y=H-1;y>=0;y--)for(let x=W-1;x>=0;x--){const i=x+W*y;if(x<W-1)pass(i,i+1);if(y<H-1)pass(i,i+W)}
 const data=new Uint8Array(W*H*4)
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){
  const i=x+W*y,k=land.kinds[kind[i]],[base,vary]=LOOKS[k.look]??plain,d=far[i],s=wet(i)
  let c=k.tint??base,m=vary(x,y,d)
  if(m>1){c=m;m=0}
  // 岸边的地面：贴水的一圈湿土压暗。
  if(!s&&d<3)m-=d<2?.24:.1
  m=Math.round((1+m)*16)/16
  data[i*4]=Math.min(255,(c>>16&255)*m);data[i*4+1]=Math.min(255,(c>>8&255)*m);data[i*4+2]=Math.min(255,(c&255)*m);data[i*4+3]=s?0:255
 }
 const map=new T.DataTexture(data,W,H,T.RGBAFormat)
 map.colorSpace=T.SRGBColorSpace;map.magFilter=T.NearestFilter;map.minFilter=T.LinearMipmapLinearFilter;map.generateMipmaps=true;map.needsUpdate=true
 // 水面是流体，和机器里的流体一样每秒 10 跳地动：一道道短的亮波纹顺着 x 慢慢漂，稀疏的亮点每 3 跳换一批。
 // 纹素不到一个画布像素时波纹淡出，拉远了是一片平的水色。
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
 if(t.a<.5){
  vec2 g=floor(vP*${PX}.);
  float fade=1.-smoothstep(.6,1.2,max(fwidth(vP.x),fwidth(vP.y))*${PX}.);
  float row=floor(g.y/2.),x=g.x-floor(uTick*.2)+floor(hash(vec2(row,5.))*14.),run=floor(x/14.);
  if(hash(vec2(run,row))>.8&&mod(x,14.)<3.+floor(hash(vec2(row,run)+3.)*4.))c=mix(c,vec3(1.),.09*fade);
  float s=floor(uTick/3.);
  if(hash(g+vec2(s*7.,s*13.))>.9955)c=mix(c,vec3(1.),.5*fade);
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
 return {material,wet:boxes}
}
