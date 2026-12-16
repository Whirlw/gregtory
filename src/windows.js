import {grid} from './pixel.js'
// 浮着的窗口（.win）：默认位置写在样式里，抓着标题行能拖走，双击标题行回到默认位置，点到哪个哪个到最上面。
// 位置存在本机设置 places 里，只在大屏上用：小屏的窗口照样式排。
export function windows(settings,keep){
 const root=document.documentElement,places=settings.places??={},wins=[...document.querySelectorAll('.win')]
 let top=10
 const raise=el=>{if(+el.style.zIndex!==top)el.style.zIndex=++top}
 function set(el){
  const at=root.classList.contains('big')&&places[el.id]
  if(!at){Object.assign(el.style,{left:'',top:'',right:'',bottom:''});return}
  // 标题行总留在屏幕里，抓得回来。
  const W=document.body.clientWidth,H=document.body.clientHeight,w=el.offsetWidth||200
  Object.assign(el.style,{left:Math.max(0,Math.min(W-w,at[0]))+'px',top:Math.max(0,Math.min(H-32,at[1]))+'px',right:'auto',bottom:'auto'})
 }
 for(const el of wins){
  const bar=el.querySelector('.row')
  let grab=null
  el.addEventListener('pointerdown',()=>raise(el),true)
  bar.onpointerdown=e=>{
   if(e.button||e.target.closest('button')||!root.classList.contains('big'))return
   const r=el.getBoundingClientRect()
   grab=[e.clientX-r.left,e.clientY-r.top];bar.setPointerCapture(e.pointerId)
  }
  bar.onpointermove=e=>{if(grab){places[el.id]=[Math.round((e.clientX-grab[0])/grid.u),Math.round((e.clientY-grab[1])/grid.u)];set(el)}}
  bar.onpointerup=bar.onpointercancel=()=>{if(grab){grab=null;keep()}}
  bar.ondblclick=e=>{if(!e.target.closest('button')){delete places[el.id];set(el);keep()}}
  set(el)
 }
 addEventListener('resize',()=>wins.forEach(set))
 return {
  // 打开时放到最上面，再按现在的大小摆一次。
  open(el){raise(el);set(el)},
  // 最上面的那个开着的窗口。
  front:()=>wins.filter(w=>!w.hidden).sort((a,b)=>(+b.style.zIndex||0)-(+a.style.zIndex||0))[0],
 }
}
