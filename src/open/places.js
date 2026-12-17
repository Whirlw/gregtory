import {node} from '../tip.js'
import {MAX,MIN} from '../render/grid.js'
import {say} from './ask.js'
// 地点：给地图上的一处起个名字，以后跳过去看。跟着世界存（名签），只记镜头的位置，不是恢复点，不留住那里的样子。
const $=id=>document.getElementById(id)
// places 是打开世界时的那些。here() 是镜头现在的 [x, y, 层]，go(x,y,层) 跳过去。
export function createPlaces({remote,places,here,go,notify}){
 const where=([x,y,z])=>x+', '+y+' · L'+(z+1)
 // 存好了才算数，回来的是改完的全部：别的窗口也可能记了几个。
 async function change(what){
  try{({places}=await remote.call('label',{change:what}));draw();return true}
  catch(e){notify(say(e))}
 }
 function draw(){
  $('placeList').replaceChildren(...places.map(p=>{
   const to=node('button',[node('b',p.name),node('small',where(p.at))],'place'),drop=node('button','×')
   to.onclick=()=>go(...p.at);to.setAttribute('aria-label','去 '+p.name)
   drop.setAttribute('aria-label','忘掉 '+p.name);drop.onclick=()=>change({drop:p})
   return node('div',[to,drop],'row')
  }),...places.length?[]:[node('small','记下常去的地方，点一下就过去。')])
 }
 $('addPlace').onclick=async()=>{
  const at=here(),name=$('placeName').value.trim()||where(at)
  if(await change({add:{name,at}})){$('placeName').value='';notify('记住了「'+name+'」','news')}
 }
 $('placeName').onkeydown=e=>{if(e.key==='Enter')$('addPlace').click()}
 $('goThere').onclick=()=>{
  const [x,y]=['goX','goY'].map(id=>$(id).value.trim())
  if(![x,y].every(v=>/^[-−]?\d+$/.test(v)))return notify('坐标要写两个整数')
  const at=[x,y].map(v=>Number(v.replace('−','-')))
  if(at.some(v=>v<MIN||v>MAX))return notify('坐标太远，到不了')
  go(...at)
 }
 for(const id of ['goX','goY'])$(id).onkeydown=e=>{if(e.key==='Enter')$('goThere').click()}
 $('goHome').onclick=()=>go(0,0,0)
 draw()
}
