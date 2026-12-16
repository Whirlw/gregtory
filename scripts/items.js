// 把每种物品的模型画成一张对照表 previews/items.png：格子里的两种大小，各有放大看细节的和接近实际观感的。
// 用法：先开着 npm run dev，再 node scripts/items.js。改了 src/render/items.js 之后跑一遍，打开图看。
import {chromium} from 'playwright-core'
import {writeFile} from 'node:fs/promises'

const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']})
try{
 const page=await browser.newPage()
 await page.goto('http://localhost:5180/mods/base.json')
 const png=await page.evaluate(async()=>{
  const {createModels}=await import('/src/render/models.js'),{loadArt}=await import('/src/render/art.js')
  const {itemModel}=await import('/src/render/items.js'),{thumbnails}=await import('/src/render/thumb.js')
  const pack=await (await fetch('/mods/base.json')).json(),byId=list=>Object.fromEntries(list.map(x=>[x.id,x]))
  const resources=byId(pack.resources),materials=byId(pack.materials),machines=byId(pack.machines)
  resources.arm={id:'arm',name:'机械臂',icon:'arm'}
  const order='raw_ore crushed purified dust gem flint clay resin log plank rubber cable red_brick brick ingot plate rod bolt gear small_gear wire pipe firebox hull lv_hull piston motor pump arm board circuit cell'.split(' ')
  const rank=r=>order.indexOf(['base:log','base:plank','base:rubber','base:cable'].includes(r.id)?r.id.slice(5):r.icon)
  const ids=Object.values(resources).filter(r=>r.icon).sort((a,b)=>rank(a)-rank(b)).map(r=>r.id)
  const rows=[['base:miner','base:furnace','base:generator']]
  for(const t of pack.tools)rows.push(pack.materials.map(a=>{
   if(!a.tools.includes(t.id))return
   const id=a.id+'_'+t.id.split(':')[1]
   resources[id]={id,icon:t.icon,name:a.name+t.name,tool:{material:a.id}}
   return id
  }))
  for(let i=0;i<ids.length;i+=4)rows.push(ids.slice(i,i+4))
  const art=await loadArt(resources),models=createModels(art,resources,byId(pack.hatches)),thumb=thumbnails(models)
  const canvas=()=>document.createElement('canvas'),out=canvas(),ctx=out.getContext('2d')
  const panels=[[36,4,160],[22,4,112],[36,2,96],[22,2,96]],step=184
  out.width=panels.reduce((x,[,,w])=>x+4*w+16,0)
  out.height=rows.length*step+56
  ctx.fillStyle='#2a2e38'
  ctx.fillRect(0,0,out.width,out.height)
  ctx.imageSmoothingEnabled=false
  ctx.textAlign='center'
  let left=8
  for(const [n,s,w] of panels){
   ctx.fillStyle='#edbc79'
   ctx.font='bold 19px sans-serif'
   ctx.fillText(n+' px   × '+s,left+w*2,30)
   ctx.font='15px "Microsoft YaHei",sans-serif'
   rows.forEach((row,j)=>row.forEach((id,i)=>{
    if(!id)return
    const item=machines[id],c=canvas(),x=left+(i+.5)*w,y=120+j*step
    thumb.draw(item,c,item?null:itemModel(models,art,resources,id,materials),n,item?0:2)
    ctx.drawImage(c,x-n*s/2,y-n*s/2,n*s,n*s)
    ctx.fillStyle='#d6dbe4'
    ctx.fillText((item??resources[id]).name,x,y+n*s/2+19)
   }))
   left+=4*w+16
  }
  thumb.dispose()
  return out.toDataURL().split(',')[1]
 })
 await writeFile('previews/items.png',Buffer.from(png,'base64'))
}finally{await browser.close()}
