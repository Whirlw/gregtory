import {grid} from './pixel.js'

// 采集的进度只认模拟回执。敲击与声音共用节拍，碎屑在小画布上画，不触发场景重绘。
export function gathering(view,art,sound){
 const root=document.getElementById('gather'),bar=document.getElementById('reap'),gain=document.getElementById('yield')
 const canvas=root.querySelector('canvas'),ctx=canvas.getContext('2d')
 let target,offset,job,timer,frame=0,on=true
 function place(){
  if(root.hidden)return
  const [x,y]=view.screen(target,offset),f=root.parentElement.getBoundingClientRect()
  root.style.left=Math.round((x-f.left)/grid.u)+'px'
  root.style.top=Math.round((y-f.top)/grid.u)+'px'
 }
 function anchor(cell,s){
  const [w,d]=s?.size??[1,1]
  target=cell;offset=[(w-1)/2,(d-1)/2]
  root.hidden=false;place()
 }
 function clear(){
  clearInterval(timer)
  root.hidden=bar.hidden=gain.hidden=canvas.hidden=true
  job=null
 }
 function animate(value){
  on=value
  if(!on){
   canvas.hidden=true
   if(!gain.hidden)gain.style.top='-36px'
  }
 }
 // 横向速度、起跳速度和寿命（跳）。敲击点附近只溅起几片细屑。
 const chips=[[-3.4,4.4,4],[-1.7,6.2,5],[2.6,5,4],[3.7,2.6,3]]
 let side=1
 function burst(s,t){
  if(t>=5)return
  if(!t)side=-side
  const wood=s?.class==='wood',[light,shade]=wood?['#ffdb91','#995428']:s?.hand?['#efc58b','#955c39']:['#e4edf3','#606778']
  const k=t+1
  for(const [vx,vy,life] of chips){
   if(k>life)continue
   const x=32+Math.round(side*vx*k),y=32+Math.round(1.25*k*k-vy*k),dx=Math.sign(vx)*side
   ctx.fillStyle=light;ctx.fillRect(x,y,1,1)
   if(k===life)continue
   // 只画迎光面和背光面，木刺细长，石屑缺一角。
   ctx.fillStyle=shade;ctx.fillRect(x-dx,y+1,1,1)
   if(wood)ctx.fillRect(x-2*dx,y+2,1,1)
   else if(!s?.hand)ctx.fillRect(x,y+1,1,1)
  }
  if(!t){
   ctx.fillStyle='#fff7cf';ctx.fillRect(29,32,7,1);ctx.fillRect(32,29,1,7)
  }
 }
 function update(p){
  if(!p){if(job)clear();return}
  bar.toggleAttribute('data-waste',!!p.waste)
  const done=p.time-p.left
  bar.firstChild.style.width=Math.floor(48*done/p.time)+'px'
  bar.setAttribute('aria-valuenow',Math.floor(100*done/p.time))
  if(job&&target===p.cell&&job.tool===p.tool&&p.left<=job.left){job=p;return}
  clear()
  const s=view.chunks.spots.get(p.cell)??p.item,cue=s?.class==='wood'?p.tool?'chop':'pull':s?.hand?'dig':'mine'
  job=p;bar.hidden=false;anchor(p.cell,s)
  let last
  frame=0
  function tick(){
   if(!frame){
    if(last===job.left)return
    last=job.left;sound.cue(cue)
   }
   const swing=p.tool?art.swing(p.tool):art.fist?.()
   canvas.hidden=!on||(!swing&&frame>=5)
   if(!canvas.hidden){
    ctx.clearRect(0,0,canvas.width,canvas.height)
    if(swing)ctx.drawImage(swing[frame],16,0)
    burst(s,frame)
   }
   frame=(frame+1)%(swing?.length??7)
  }
  tick();timer=setInterval(tick,100)
 }
 function finish(h,s){
  if(h.error||h.waste)return
  clear();anchor(h.cell,s)
  gain.replaceChildren()
  for(const [id,n] of Object.entries(s.yields))gain.append(art.icon(id),'+'+n)
  gain.hidden=false;frame=0
  function tick(){
   if(frame===11)return clear()
   gain.style.top=-(on?28+Math.min(12,frame*2):36)+'px'
   frame++
  }
  tick();timer=setInterval(tick,100)
 }
 return {place,animate,update,finish,clear}
}
