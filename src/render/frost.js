import {grid} from '../pixel.js'
// 面板底下的材质层：像素版的 Mica 和 Acrylic。做的是真的模糊，只是分辨率停在界面像素：场景缩小求平均，再平滑插值放大回界面像素，
// 每个界面像素一个颜色，相邻像素之间缓缓过渡，没有色块也没有噪点。整页放大后它和界面其他部分一样是整数倍的硬像素。
// CSS 的 backdrop-filter 按物理像素模糊，出来的东西比界面像素细，和像素界面对不上，所以不用。
// Acrylic（.glass）给浮着的面板、窗口和提示框：模糊半径约 16 像素，还看得出后面东西的大致形状。
// Mica（.mica）给顶上的按钮条、物品栏和库存：模糊半径约 32 像素，只剩画面的大致颜色。
// 每块面板自带一张垫底的画布（.pane），里面是模糊的画面加上半透明的底色，整张不透明：
// 窗口能拖、能互相盖住，盖在上面的那块看到的仍是场景，不会透出底下窗口的字。
// 对话框不用材质：它盖在整个界面上面，后面压一层暗幕，底色是实的。
const A=8,M=32,TINT={glass:'#282c349c',mica:'#1c1f26b0'}
export function createFrost(scene){
 // fine、wide 都是场景的 1/8 大小，分别给 Acrylic 和 Mica；soft（1/16）和 coarse（1/32）是求平均的中间结果。
 const [fc,sc,cc,wc]=[0,0,0,0].map(()=>document.createElement('canvas').getContext('2d')),fine=fc.canvas,soft=sc.canvas,coarse=cc.canvas,wide=wc.canvas
 const panels=document.getElementsByClassName('glass'),bars=document.getElementsByClassName('mica'),panes=new WeakMap()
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
 // 按面板现在的位置重画。面板开合、拖动时场景不一定重画，所以和取样分开。
 function lay(){
  queued=false
  if(!ready)return
  const u=grid.u,o=scene.getBoundingClientRect()
  for(const [list,src,tint] of [[panels,fine,TINT.glass],[bars,wide,TINT.mica]])for(const el of list){
   const r=el.getBoundingClientRect()
   if(!r.width||!r.height)continue
   let g=panes.get(el)
   if(!g){
    const c=document.createElement('canvas')
    c.className='pane';panes.set(el,g=c.getContext('2d'));watch.observe(el)
   }
   const c=g.canvas,w=Math.round(r.width/u)-2,h=Math.round(r.height/u)-2
   if(c.parentNode!==el)el.prepend(c)
   if(c.width!==w||c.height!==h){c.width=w;c.height=h}
   g.imageSmoothingQuality='low'
   g.drawImage(src,Math.round((o.left-r.left)/u)-1,Math.round((o.top-r.top)/u)-1,src.width*A,src.height*A)
   g.fillStyle=tint;g.fillRect(0,0,w,h)
   // 台阶角内侧的那个像素让给描边。
   for(const x of [0,w-1])for(const y of [0,h-1])g.clearRect(x,y,1,1)
  }
 }
 const later=()=>{if(!queued){queued=true;requestAnimationFrame(()=>{if(queued)lay()})}}
 const watch=new ResizeObserver(later)
 watch.observe(document.body)
 // 提示框和窗口靠改 style 挪位置，面板靠 hidden 开合，尺寸不一定变。
 new MutationObserver(later).observe(document.body,{attributes:true,subtree:true,attributeFilter:['hidden','style']})
 return {take}
}
