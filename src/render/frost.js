import {grid} from '../pixel.js'
// 面板底下的材质层：像素版的 Mica 和 Acrylic。做的是真的模糊，只是分辨率停在界面像素：场景缩小求平均，再平滑插值放大回界面像素，
// 每个界面像素一个颜色，相邻像素之间缓缓过渡，没有色块也没有噪点。整页放大后它和界面其他部分一样是整数倍的硬像素。
// CSS 的 backdrop-filter 按物理像素模糊，出来的东西比界面像素细，和像素界面对不上，所以不用。
// Acrylic 给浮在画面上的面板（工具栏、设备面板、提示框）：模糊半径约 16 像素，还看得出后面东西的大致形状。
// Mica 给贴边的底栏和顶栏：模糊半径约 32 像素，只剩画面的大致颜色。顶栏底下没有画面，取画面顶边往上镜像的那几行。
// 这一层是夹在场景和界面之间的一张 2D 画布，只在面板的矩形里画，画的是不透明的；面板自己的底色是半透明的，压在上面。
// 对话框不用材质：它盖在整个界面上面，后面压一层暗幕，底色是实的。
const A=8,M=32,MICA='header,#dock',PANELS='aside,article,output,#tip,#levelTip,#gesture'
export function createFrost(scene){
 const out=document.createElement('canvas'),ctx=out.getContext('2d')
 // fine、wide 都是场景的 1/8 大小，分别给 Acrylic 和 Mica；soft（1/16）和 coarse（1/32）是求平均的中间结果。
 const [fc,sc,cc,wc]=[0,0,0,0].map(()=>document.createElement('canvas').getContext('2d')),fine=fc.canvas,soft=sc.canvas,coarse=cc.canvas,wide=wc.canvas
 out.id='frost'
 document.body.append(out)
 let ready=false,queued=false
 // 把 src 缩小 k 倍画进 g：每个像素是 k×k 个源像素的平均。画布尺寸不是 k 的整数倍时最后一行一列只盖住一部分、带着透明度，
 // 所以先把整张图略微拉伸铺满垫底，再按准确的倍数画一遍。
 function shrink(g,src,k){
  const c=g.canvas,w=Math.ceil(src.width/k),h=Math.ceil(src.height/k)
  if(c.width!==w||c.height!==h){c.width=w;c.height=h}
  g.imageSmoothingQuality='high'
  if(src.width%k||src.height%k)g.drawImage(src,0,0,w,h)
  g.drawImage(src,0,0,src.width/k,src.height/k)
 }
 // 把小图 src 平滑放大 k 倍盖满 g。分两级放大（先到 1/8，贴的时候再到原大）比一步放大 32 倍匀，看不出插值的菱形格。
 function grow(g,src,k){
  const c=g.canvas
  if(c.width!==fine.width||c.height!==fine.height){c.width=fine.width;c.height=fine.height}
  g.imageSmoothingQuality='low';g.drawImage(src,0,0,src.width*k,src.height*k)
 }
 // 场景刚画完时调：WebGL 画布的内容只在这一帧里读得到。
 function take(){
  shrink(fc,scene,A);shrink(sc,fine,2);shrink(cc,soft,M/A/2)
  grow(fc,soft,2);grow(wc,coarse,M/A)
  ready=true;lay()
 }
 // 按面板现在的位置重画。面板开合、挪位置时场景不一定重画，所以和取样分开。
 function lay(){
  queued=false
  const u=grid.u,W=document.body.clientWidth,H=document.body.clientHeight
  if(out.width!==W||out.height!==H){out.width=W;out.height=H;out.style.width=W+'px';out.style.height=H+'px'}
  else ctx.clearRect(0,0,W,H)
  if(!ready)return
  const o=scene.getBoundingClientRect(),ox=Math.round(o.left/u),oy=Math.round(o.top/u)
  ctx.imageSmoothingQuality='low'
  for(const el of document.querySelectorAll(MICA+','+PANELS)){
   const r=el.getBoundingClientRect()
   if(!r.width||!r.height)continue
   const x=Math.round(r.left/u),y=Math.round(r.top/u),w=Math.round(r.width/u),h=Math.round(r.height/u)
   const mica=el.matches(MICA),src=mica?wide:fine
   ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip()
   ctx.drawImage(src,ox,oy,src.width*A,src.height*A)
   // 画面以上的部分：整张图沿顶边翻上去再画一遍。不能一行一行地贴，那样每行内部没有竖向过渡，会出横纹。
   if(y<oy){ctx.translate(0,oy);ctx.scale(1,-1);ctx.drawImage(src,ox,0,src.width*A,src.height*A);ctx.setTransform(1,0,0,1,0,0)}
   if(!mica){
    // 面板切了两级台阶角，角上那三个像素不能露出来。
    for(const cx of [x,x+w-2])for(const cy of [y,y+h-1])ctx.clearRect(cx,cy,2,1)
    for(const cx of [x,x+w-1])for(const cy of [y+1,y+h-2])ctx.clearRect(cx,cy,1,1)
   }
   ctx.restore()
  }
 }
 const later=()=>{if(!queued){queued=true;requestAnimationFrame(()=>{if(queued)lay()})}}
 const watch=new ResizeObserver(later)
 watch.observe(document.body)
 for(const el of document.querySelectorAll(MICA+','+PANELS))watch.observe(el)
 // 提示框靠改 style 挪位置，面板靠 hidden 开合，尺寸不一定变。
 new MutationObserver(later).observe(document.body,{attributes:true,subtree:true,attributeFilter:['hidden','style']})
 return {take}
}
