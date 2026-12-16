import {watch,lift,node} from './tip.js'
const $=id=>document.getElementById(id)
const ROW=10
// 一格一格的东西：前十格是底部的手持栏，展开的库存接在后面，每行十格，是同一排格子的两段。
// 有库存时格子里是库存的物品：每种占几格、各有几件由 fill 给，放在哪几格由这里排。收到新东西先进手持栏，从左到右，满了再从库存最上面一行往下。
// 沙盒没有库存，只有前十格，放的是玩家自己摆进来的建筑。
// 选中的格子就是手里的东西：hold(id) 在它变了之后调用，空格是 null。
// face(id,big) 给图标，gauge(id,n,big) 给耐久条，没有的返回空；tell(id,n,total) 给说明框的内容，about(格子或 null) 报指针停在手持栏的哪一格。
export function bag({size=ROW,economy,store,face,gauge,name,tell,hold,about}){
 const root=document.documentElement,read=()=>{try{const a=JSON.parse(localStorage.getItem(store));return Array.isArray(a)?a:[]}catch{return []}}
 const write=()=>{try{localStorage.setItem(store,JSON.stringify(order))}catch{}}
 // order[k] 是第 k 格放什么。库存的排法跟着存档走：存档时一起写，读档时一起读；沙盒的手持栏改了就写。
 const load=ok=>{const a=read();return Array.from({length:size},(_,k)=>ok(a[k])?a[k]:null)}
 let order=economy?Array(size).fill(null):load(name),lists={},sel=-1,lit=true,over=-1
 // 第 k 格现在的内容：[ID, 这格几件或剩多少耐久, 一共几件]。
 function at(k){
  const id=order[k]
  if(!id)return null
  if(!economy)return [id,0,0]
  let i=0
  for(let j=0;j<k;j++)if(order[j]===id)i++
  return [id,lists[id]?.[i]??0,lists[id]?.reduce((a,b)=>a+b,0)??0]
 }
 const cells=Array.from({length:size},(_,k)=>{
  const bar=k<ROW,b=node('button','',bar?'slot':'cell')
  b.append(node('span'),...bar?[node('kbd',String((k+1)%ROW))]:[],node('i'))
  b.onclick=()=>choose(k)
  if(bar){
   b.onpointerenter=b.onfocus=()=>about(k);b.onpointerleave=()=>about(null);b.onblur=()=>over!==k&&about(null)
   if(!economy)b.oncontextmenu=()=>put(k,null)
  }else watch(b,()=>order[k]&&tell(...at(k)))
  b.addEventListener('pointerenter',()=>over=k);b.addEventListener('pointerleave',()=>over=-1)
  // 拖到别的格子对调。沙盒里拖到外面是拿掉，库存里的东西拖到外面不动。
  lift(b,()=>order[k]&&face(order[k],false),to=>{const j=cells.indexOf(to?.closest('button'));if(j>=0)swap(k,j);else if(!economy&&!to?.closest('#dock'))put(k,null)})
  return b
 })
 $('slots').append(...cells.slice(0,ROW));$('stockList').append(...cells.slice(ROW))
 function draw(){
  const big=root.classList.contains('big')
  cells.forEach((b,k)=>{
   const c=at(k),key=c?c[0]+big:''
   if(b.dataset.key!==key){b.dataset.key=key;b.firstChild.replaceChildren(...c?[face(c[0],big)]:[])}
   b.querySelector('u')?.remove()
   const bar=c&&gauge(c[0],c[1],big)
   if(bar)b.firstChild.after(bar)
   b.lastChild.textContent=c&&economy&&!bar?c[1]:''
   b.toggleAttribute('data-void',!c);b.disabled=k>=ROW&&!c
   b.setAttribute('aria-label',c?name(...c):'空格');b.setAttribute('aria-pressed',lit&&k===sel)
  })
 }
 // 格子里的东西变了之后：选中的那格跟着变，手里的东西也变；库存里那几行的格子空了就算放下。
 function settle(was){
  if(sel>=ROW&&!order[sel])sel=-1
  draw()
  if(was!==(order[sel]??null))hold(order[sel]??null,true)
 }
 function put(k,id){
  const was=order[sel]??null,old=id?order.indexOf(id):-1
  // 沙盒里一样东西只占一格：已经在别的格子里就对调。
  if(old>=0)order[old]=order[k]
  order[k]=id;write();settle(was)
 }
 function swap(a,b){
  const was=order[sel]??null;
  [order[a],order[b]]=[order[b],order[a]]
  if(!economy)write()
  settle(was)
 }
 // 选中第 k 格，再选一次放下。库存那几行里拿不到手上的东西点了没反应。
 function choose(k,again=true){
  if(k>=ROW&&!order[k])k=0
  if(again&&lit&&k===sel){sel=-1;draw();return hold(null)}
  const old=sel
  sel=k
  if(hold(order[k]??null)===false&&k>=ROW)sel=old
  draw()
 }
 addEventListener('resize',draw)
 draw()
 return {
  at,draw,choose,put,
  get sel(){return sel},
  // 选中了但手里换成了别的模式（沙盒的破坏模式）时，格子不亮。
  light(on){lit=on;draw()},
  release(){sel=-1;draw()},
  // next：物品 ID 到它每一格的数量。多出来的格子从后往前腾，拿在手里的那格最后腾；少的补进最靠前的空格。
  fill(next){
   const was=order[sel]??null
   lists=next
   for(const id of new Set(order))if(id){
    const mine=order.flatMap((o,k)=>o===id?[k]:[])
    for(let n=mine.length-(next[id]?.length??0);n>0;n--){
     const k=mine.findLast(k=>k!==sel&&order[k])??sel
     order[k]=null
    }
   }
   for(const id in next)for(let n=next[id].length-order.filter(o=>o===id).length;n>0;n--){const k=order.indexOf(null);if(k>=0)order[k]=id}
   settle(was)
  },
  save:write,
  load(){order=load(name);sel=-1},
  // 滚轮往后或往前换一格，到头绕回来。没选中格子时从两头开始。
  turn(step){choose(sel<0||sel>=ROW?step>0?0:ROW-1:(sel+step+ROW)%ROW,false)},
  // 数字键选第 n 格。库存开着、指针停在一格上时，把那格和第 n 格对调。
  key(n){if(economy&&over>=0&&over!==n&&!$('stock').hidden)swap(over,n);else choose(n)},
 }
}
