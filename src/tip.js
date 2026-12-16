import {grid} from './pixel.js'
const $=id=>document.getElementById(id)
// 格子的说明框：指到、聚焦或触屏点到一个格子时，在它旁边写出名字和细节。
// 内容由 fill(touch) 现算，返回节点列表，返回空就不显示；数据变了调 refresh() 重算，格子不动说明也跟着变。
// 触屏没有悬停也没有右键：说明框留着不收，点别处才收，里面可以放按钮。
const el=$('tip'),body=el.firstElementChild
let owner=null,fill,touch=false
function place(){
 const u=grid.u,r=owner.getBoundingClientRect(),W=document.body.clientWidth,H=document.body.clientHeight,w=el.offsetWidth,h=el.offsetHeight
 const left=r.left/u,right=r.right/u,top=r.top/u
 // 先放右边，放不下放左边；两边都放不下（窄屏）放到格子上面，再不行放下面。
 let x=Math.round(right)+4,y=Math.round(top)
 if(x+w>W-4)x=Math.round(left)-w-4
 if(x<4){x=Math.max(4,Math.min(W-w-4,Math.round(left)));y=Math.round(top)-h-4;if(y<4)y=Math.round(r.bottom/u)+4}
 el.style.left=x+'px';el.style.top=Math.max(4,Math.min(H-h-4,y))+'px'
}
export function hide(o){if(!o||o===owner){owner=null;el.hidden=true}}
export function refresh(){
 if(!owner)return
 const list=owner.isConnected&&owner.getClientRects().length&&fill(touch)
 if(!list)return hide()
 body.replaceChildren(...list);el.toggleAttribute('data-touch',touch)
 el.hidden=false;place()
}
export function watch(target,f){
 const show=()=>{owner=target;fill=f;el.hidden=true;refresh()}
 target.onpointerenter=e=>{touch=e.pointerType==='touch';show()}
 target.onfocus=()=>{if(owner!==target&&target.matches(':focus-visible')){touch=false;show()}}
 target.onpointerleave=e=>{if(e.pointerType!=='touch')hide(target)}
 target.onblur=e=>{if(!el.contains(e.relatedTarget)&&!touch)hide(target)}
}
export const owned=()=>owner
addEventListener('pointerdown',e=>{if(owner&&!owner.contains(e.target)&&!el.contains(e.target))hide()},true)
// 写说明框内容用的小工具。
export function node(tag,text='',cls){
 const n=document.createElement(tag)
 if(cls)n.className=cls
 n.append(...[text].flat().filter(t=>t!==''))
 return n
}
// 从格子里拖东西：按住挪开几个像素就拎起来，图标跟着指针走，松手时把指针下的元素交给 drop。
// take() 返回拎起来的图标，没有可拖的返回空。拖过之后那一下点击不算数。
const carry=$('carry')
export function lift(target,take,drop){
 let from=null,held=false
 const end=()=>{from=null;held=false;carry.hidden=true;document.documentElement.classList.remove('carrying')}
 target.addEventListener('pointerdown',e=>{if(e.button===0){from=e;target.setPointerCapture(e.pointerId)}})
 target.addEventListener('pointermove',e=>{
  if(!from)return
  if(!held){
   if(Math.hypot(e.clientX-from.clientX,e.clientY-from.clientY)<6)return
   const pic=take()
   if(!pic)return from=null
   held=true;hide()
   carry.replaceChildren(pic);carry.hidden=false;document.documentElement.classList.add('carrying')
  }
  carry.style.left=Math.round(e.clientX/grid.u)-16+'px';carry.style.top=Math.round(e.clientY/grid.u)-16+'px'
 })
 target.addEventListener('pointerup',e=>{
  if(held){
   addEventListener('click',stop,{capture:true,once:true});setTimeout(()=>removeEventListener('click',stop,true))
   drop(document.elementFromPoint(e.clientX,e.clientY))
  }
  end()
 })
 target.addEventListener('pointercancel',end)
}
const stop=e=>{e.stopPropagation();e.preventDefault()}
