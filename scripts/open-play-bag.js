// 创造模式也要按收到的顺序排格子，重开时恢复本机的排法。
import assert from 'node:assert/strict'
import {iconsReady} from './icons-ready.js'
import {click,close,create,fresh,inspect,leave,look,mint,nearest,open,pixel,plot,says,settled,shot,stock,until} from './open-play-kit.js'
const cells=p=>p.evaluate(()=>['#slots button','#stockList button'].flatMap(s=>[...document.querySelectorAll(s)].map(b=>b.getAttribute('aria-label')+(b.ariaPressed==='true'?'*':''))))
const rows=(p,want,from=0)=>until(async()=>{
 const row=(await cells(p)).slice(from,from+want.split(',').length)
 return row.map(s=>s.replace(/ [^*]*/,'').replace('空格','')).join()===want
},'从第 '+(from+1)+' 格起是 '+want)
export default {
 async 创造库存(){
  const c=await fresh({viewport:{width:1920,height:1080}}),p=await open(c)
  await create(p,'随身物品','创造')
  const mode=()=>p.getAttribute('#tool','data-mode')
  await rows(p,',,,,,,,,,')
  assert.equal((await cells(p)).length,60)
  await mint(p,'原木','燧石镐','青铜扳手','发电机')
  const first='原木,燧石镐,青铜扳手,发电机,,,,,,'
  await rows(p,first);await p.keyboard.press('2')
  await rows(p,'原木,燧石镐*,青铜扳手,发电机,,,,,,');assert.equal(await mode(),'gather')
  const site=await plot(p,2,2);await look(p,...site)
  const at=await pixel(p,site,'build'),middle=()=>p.mouse.click(...at,{button:'middle'})
  await p.mouse.move(...at);await p.mouse.wheel(0,100)
  await rows(p,'原木,燧石镐,青铜扳手*,发电机,,,,,,');assert.equal(await mode(),'destroy')
  const held='原木,燧石镐,青铜扳手,发电机*,,,,,,'
  await p.mouse.wheel(0,100);await rows(p,held);assert.equal(await mode(),'build')
  await middle();await rows(p,first);assert.equal(await mode(),'modify')
  const zoom=()=>p.evaluate(()=>wild.view.pose()[2]),was=await zoom()
  await p.mouse.wheel(0,100);await until(async()=>await zoom()<was,'空手滚轮缩放');await rows(p,first)
  await p.mouse.wheel(0,-100);await until(async()=>await zoom()>=was-.001,'放大回来');await rows(p,first)
  await middle();await rows(p,held);await p.keyboard.press('Escape')
  await mint(p,'青铜锯','青铜锉','青铜锤','原木','铜锭','锡锭','木板')
  const tail=',青铜锯,青铜锉,青铜锤,原木,铜锭,锡锭'
  await rows(p,'原木,燧石镐,青铜扳手,发电机'+tail)
  await p.keyboard.press('i');await rows(p,'木板,,',10)
  const mid=async b=>{const r=await b.boundingBox();return [r.x+r.width/2,r.y+r.height/2]}
  const end=await mid(p.locator('#stockList .cell').nth(2))
  await p.mouse.move(...await mid(p.locator('#slots .slot').nth(3)));await p.mouse.down()
  await p.mouse.move(...end,{steps:5});await p.mouse.up();await rows(p,'木板,,发电机',10)
  await p.mouse.move(end[0]+1,end[1]);await p.keyboard.press('1')
  const head='发电机,燧石镐,青铜扳手,'
  await rows(p,head+tail);await rows(p,'木板,,原木',10);await shot(p,'创造库存')
  await p.keyboard.press('i');await p.click('#make')
  await p.locator('#craftTabs button').filter({hasText:'建筑'}).click()
  await p.getByRole('button',{name:'合成 工作台',exact:true}).click()
  await rows(p,head+'工作台'+tail);await close(p,'craft')
  await p.keyboard.press('4');assert.equal(await mode(),'build')
  await click(p,site,'build');await says(p,'message','任务完成：工作台')
  await rows(p,head+'*'+tail);assert.equal(await mode(),'modify')
  await says(p,'census',/^1 台/);assert.equal((await inspect(p,site)).machine,'base:bench')
  await p.keyboard.press('Escape');await rows(p,head+tail)
  const packed=await cells(p)
  await leave(p);await p.click('#resume button');await settled(p)
  await rows(p,head+tail);assert.deepEqual(await cells(p),packed,'重开后手持栏和库存逐格相同')
  await c.close()
 },
 async 采集动画(){
  const c=await fresh(),p=await open(c)
  await create(p,'采石','创造','97');await mint(p,'原木','燧石镐')
  await iconsReady(p)
  const rock=await nearest(p,'石堆')
  await look(p,rock[0]+1,rock[1]+1)
  const at=await pixel(p,rock)
  await p.mouse.click(...at);await says(p,'message','采石堆要用镐，这样采要 10 倍时间')
  await p.locator('#reap[data-waste]').waitFor()
  const bar=await p.locator('#reap').boundingBox()
  assert.ok(Math.hypot(bar.x+bar.width/2-at[0],bar.y+bar.height/2-at[1])<100,'进度条在采集点旁边')
  await p.waitForFunction(()=>document.querySelector('#reap u').offsetWidth>0)
  assert.ok(await p.isHidden('#gather canvas'));assert.equal(await stock(p,'stone'),0)
  await p.click('#motion')
  // 空手也画出拳头，敲击时能看到石屑的亮色。
  await p.waitForFunction(()=>{
   const c=document.querySelector('#gather canvas'),a=c.getContext('2d').getImageData(0,0,c.width,c.height).data
   return !c.hidden&&a.filter((v,i)=>i%4===3&&v).length>100&&a.some((v,i)=>i%4===0&&v===228&&a[i+1]===237&&a[i+2]===243)
  })
  await p.keyboard.press('2');await p.mouse.click(...at)
  await p.locator('#reap:not([data-waste])').waitFor()
  await p.waitForFunction(()=>{
   const c=document.querySelector('#gather canvas'),ctx=c.getContext('2d')
   const ink=y=>ctx.getImageData(0,y,c.width,1).data.some((v,i)=>i%4===3&&v)
   return !c.hidden&&!ink(0)&&ink(14)&&!ink(32)
  })
  await p.locator('#yield .icon').first().waitFor()
  assert.match(await p.textContent('#yield'),/\+\d+/);assert.ok(await p.isHidden('#reap'))
  await until(async()=>await stock(p,'stone')>0,'石头进库存')
  await p.locator('#gather').waitFor({state:'hidden'})
  await c.close()
 },
}
