
mode=1;ui()
const panel=document.createElement('div')
panel.style.cssText='position:fixed;bottom:0;left:0;right:0;background:#111b24ed;color:white;font:13px/1.7 monospace;padding:10px;z-index:6;text-align:center;pointer-events:none'
document.body.append(panel)
for(const el of document.querySelectorAll('header,article,.bar'))el.style.visibility='hidden'
document.body.style.pointerEvents='none'
const title=document.createElement('strong')
document.body.append(title)
title.style.cssText='position:absolute;top:12px;left:10px;font-size:15px'
const count=world.reduce((a,m)=>a+m.size,0)

const gl=gpu.getContext()
const stats={device:gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL),results:[]}
const layers0=world.map(m=>[...m.values()])
for(const [n,wide] of [[1,true],[3,true],[7,true],[13,false],[13,true]]){
 title.textContent='B · 三层渲染测试　'+(n*n*count)+' 对象 · '+(wide?'全景':'近景')
 repeat=n
 clearScene()
 for(let i=0;i<3;i++){
  world[i].clear()
  for(let dx=-(n>>1);dx<=n>>1;dx++)for(let dy=-(n>>1);dy<=n>>1;dy++)for(const item of layers0[i]){
   const x=item.x+dx*13,y=item.y+dy*7
   world[i].set(x+','+y,{...item,x,y})
  }
 }
 zoom=wide?1/n:1
 const frames=[],cpu=[],calls=[],tri=[]
 let prev
 for(let i=-15;i<180;i++){
  await new Promise(requestAnimationFrame)
  const now=performance.now()
  angle=i*.007;ox=Math.sin(i*.05)*1.5;oy=Math.cos(i*.05)
  render();clock+=.017;draw()
  if(i>=0){
   cpu.push(performance.now()-now);frames.push(now-prev)
   calls.push(gpu.info.render.calls);tri.push(gpu.info.render.triangles)
  }
  prev=now
 }
 const pct=(a,p=.5)=>+a.sort((a,b)=>a-b)[Math.floor(a.length*p)].toFixed(2)
 const row={n,wide,objects:n*n*count,machines:world.flatMap(m=>[...m.values()]).filter(v=>!['lift','pipe'].includes(v.type)).length, fps:Math.round(180000/frames.reduce((a,b)=>a+b)),frame95:pct(frames,.95),js:pct(cpu),js95:pct(cpu,.95),calls:pct(calls),tri:pct(tri)}
 stats.results.push(row)
 panel.innerText='对象数 / 视野　 平均 FPS　 P95 帧间隔\n'+stats.results.map(r=>r.objects+' / '+(r.wide?'全景':'近景')+'　 '+r.fps+' FPS　 '+r.frame95+' ms').join('\n')
 ;console.log(JSON.stringify(row))
}
title.textContent='测试完成 · 刷新重测'
stats.resolution=[gpu.domElement.width,gpu.domElement.height]
panel.innerText+='\n3D 画布 '+stats.resolution.join(' × ')+' · 仅测渲染'
window.stats=stats
