const $=id=>document.getElementById(id)
// 创造物品栏：调试用，列出全部以件计的物品，点一下凭空拿进工厂库存，或者把库存里的放回去。
// send 发命令，pile(id) 是一堆几件，grade(id) 是物品的分组在 tiers 里的下标。
export function conjurer(reg,sign,send,pile,grade,tiers){
 // 点一下做什么：拿满一堆、拿一件，或把库存里这种物品全放回去。
 const modes=[['拿一堆',id=>({op:'give',resource:id,amount:pile(id)})],['拿 1 件',id=>({op:'give',resource:id,amount:1})],['放回',id=>({op:'void',resource:id})]]
 let act=modes[0][1],held={}
 const buttons=modes.map(([name,f],k)=>{
  const b=document.createElement('button')
  b.textContent=name;b.setAttribute('aria-pressed',!k)
  b.onclick=()=>{act=f;for(const o of buttons)o.setAttribute('aria-pressed',o===b)}
  return b
 })
 $('mintModes').append(...buttons)
 // 分组照合成面板：工具、材料、零件、组件、机器、其他。流体不能用手拿，不列。
 const items=Object.values(reg.resources).filter(r=>r.unit==='item')
 const note=()=>$('mintNote').textContent='点一下放进库存，机器从物品栏摆到地图上'
 const groups=tiers.map((title,k)=>{
  const head=document.createElement('p')
  head.textContent=title
  return {head,cells:items.filter(r=>grade(r.id)===k).map(r=>{
   const b=document.createElement('button'),count=document.createElement('i')
   b.className='cell';b.setAttribute('aria-label','拿取 '+r.name)
   b.append(sign(r.id),count)
   b.onclick=()=>send(act(r.id))
   b.onpointerenter=b.onfocus=()=>$('mintNote').textContent=r.name+' · 库存 '+(held[r.id]??0)+' 件'
   b.onpointerleave=b.onblur=note
   return {b,count,r}
  })}
 }).filter(g=>g.cells.length)
 $('mintList').append(...groups.flatMap(g=>[g.head,...g.cells.map(c=>c.b)]))
 note()
 // 找不到的藏起来，整组都没有时连标题一起藏。
 $('mintFind').oninput=()=>{
  const text=$('mintFind').value.trim()
  for(const g of groups){
   for(const c of g.cells)c.b.hidden=!c.r.name.includes(text)
   g.head.hidden=g.cells.every(c=>c.b.hidden)
  }
 }
 return {
  stock(next){
   held=next
   for(const g of groups)for(const c of g.cells){
    const n=held[c.r.id]??0
    c.count.textContent=n>999?'999':n||''
   }
  },
 }
}
