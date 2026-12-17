// 沙盒编辑。格子都是绝对坐标，换层、转向以后重新找能点中的像素。
import assert from 'node:assert/strict'
import {click,close,create,fresh,inspect,leave,look,open,pixel,plot,says,settled,shot,take,until} from './open-play-kit.js'
const layer=p=>p.getAttribute('#level','data-layer').then(Number)
const mode=p=>p.getAttribute('#tool','data-mode')
async function level(p,want){
 for(let z;(z=await layer(p))!==want;){
  await p.keyboard.press(z<want?'e':'q')
  assert.notEqual(await layer(p),z,'可以换层')
 }
 await settled(p)
}
const place=async(p,name,at)=>{
 await take(p,name);await click(p,at,'build')
 await until(()=>inspect(p,at),'放下'+name)
 await p.keyboard.press('Escape');await settled(p)
}
const links=(p,line)=>Promise.all(line.map(async at=>(await inspect(p,at))?.links??null))
const masks=async(p,line,want)=>until(async()=>String(await links(p,line))===String(want),'管道连接 '+want)
const start=async(p,at)=>{
 const a=await pixel(p,at,'cell')
 await p.mouse.move(...a);await p.mouse.down()
 // 越过拖动门槛再回到原格，保证第一根竖管从按下的地方起。
 await p.mouse.move(a[0]+8,a[1]);await p.mouse.move(...a)
 await p.locator('#draft').waitFor()
}
const drag=async(p,at)=>p.mouse.move(...await pixel(p,at,'cell'),{steps:5})
export default {
 async 沙盒手持栏(){
  const c=await fresh({hasTouch:true}),p=await open(c)
  await create(p,'转向','沙盒','73')
  assert.ok(await p.isDisabled('#undo'));assert.ok(await p.isHidden('#tool'))
  const [x,y]=await plot(p,2,2),at=[x,y,2]
  await look(p,x,y);await p.click('#rotate');await level(p,3)
  assert.ok(await p.evaluate(()=>Math.abs(wild.view.pose()[0]-.32-Math.PI/2)<.001),'镜头转了四分之一圈')
  await take(p,'缓冲罐');assert.equal(await mode(p),'build');await says(p,'card',/^缓冲罐/)
  await p.click('#make');await p.hover('[aria-label="拿起 缓冲罐"]');await p.keyboard.press('3');await close(p,'craft')
  const slot=p.locator('#slots button').nth(2)
  assert.equal(await slot.getAttribute('aria-label'),'缓冲罐')
  for(const on of [true,false,true]){
   await slot.click();assert.equal(await slot.getAttribute('aria-pressed'),String(on))
   assert.equal(await mode(p),on?'build':'modify')
  }
  const info=()=>p.locator('#info').evaluate(e=>e.dataset.name+' · '+e.textContent)
  const placed='缓冲罐 · L3  ('+x+', '+y+')'
  await click(p,at,'build');await until(async()=>await info()===placed,'转向后建在 L3')
  await click(p,at,'build');await says(p,'message','该格已被占用')
  await says(p,'census','1 台 · 管 0 格')
  await p.keyboard.press('PageDown');assert.equal(await info(),placed+'　跳过去');assert.equal(await layer(p),2)
  await p.keyboard.press('PageUp');assert.equal(await layer(p),3)
  await p.keyboard.press('q');assert.equal(await layer(p),2)
  await p.keyboard.press('v');assert.equal(await p.getAttribute('#above','aria-pressed'),'true')
  await p.click('#above');assert.equal(await p.getAttribute('#above','aria-pressed'),'false')
  await p.keyboard.press('e');await settled(p)
  await p.keyboard.press('Tab');assert.equal(await mode(p),'destroy')
  await click(p,at);await until(async()=>!await inspect(p,at)&&(await info()).startsWith('空格'),'拆掉后选中空格')
  await p.keyboard.press('Control+z');await until(async()=>await info()===placed,'撤销拆除')
  await p.setViewportSize({width:390,height:844})
  await p.tap('#down');await p.tap('#down');assert.equal(await layer(p),1);assert.ok(await p.isDisabled('#down'))
  await p.tap('#home');await settled(p);assert.ok(await p.evaluate(()=>wild.view.pose().slice(3,5).every(n=>Math.abs(n)<1)))
  await p.tap('#tool');assert.equal(await mode(p),'modify');await shot(p,'手机复位')
  await p.tap('#undo');await p.locator('#undo:disabled').waitFor()
  assert.equal(await inspect(p,at),null)
  const r=await p.locator('#level svg').boundingBox()
  await p.mouse.click(r.x+r.width/2,r.y+1)
  await p.keyboard.press('e');await p.locator('#up:disabled').waitFor();assert.equal(await layer(p),64)
  await c.close()
 },
 async 三层铺管(){
  const c=await fresh({viewport:{width:390,height:844},hasTouch:true,isMobile:true,deviceScaleFactor:3}),p=await open(c)
  await create(p,'向上','沙盒','108')
  const washer=await plot(p,3,2)
  await look(p,...washer);await place(p,'洗矿机',washer)
  // 在上端口上方铺一根管，设备面板的「已接通」才会列出它。
  await level(p,2);await place(p,'流体管道',[...washer,1])
  await click(p,[...washer,1]);await p.locator('#disc').waitFor()
  const dial=await p.locator('#disc').boundingBox()
  await p.mouse.click(dial.x+dial.width/2,dial.y+dial.height*.85)
  await masks(p,[[...washer,1]],[32]);await says(p,'title','流体管道');await close(p,'device')
  await level(p,1);await p.touchscreen.tap(...await pixel(p,washer))
  await says(p,'title','洗矿机');await says(p,'faces','上 +Z')
  const port=async()=>{
   await p.tap('#ports');await p.selectOption('#face','4')
  }
  await port();assert.equal(await p.inputValue('#mode'),'2')
  await p.selectOption('#mode','0');await p.tap('#apply')
  const upper=async()=> (await inspect(p,washer)).ports.find(v=>v.face===4&&v.mode)
  await until(async()=>!await upper(),'上端口关了')
  await p.waitForFunction(()=>!document.querySelector('#faces').textContent.includes('上 +Z'))
  await close(p,'device')
  const [x,y]=await plot(p,3,1),line=[[x,y,0],[x,y,1],[x,y,2],[x+1,y,2],[x+2,y,2]]
  await look(p,x+1,y,.6);await take(p,'流体管道')
  const cdp=await c.newCDPSession(p),touch=(type,...points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([x,y],id)=>({x,y,id}))})
  const a=await pixel(p,line[0],'cell')
  await touch('touchStart',a);await touch('touchMove',[a[0]+12,a[1]]);await touch('touchMove',a)
  await p.locator('#draft').waitFor()
  for(let i=0;i<2;i++)await p.locator('#up').dispatchEvent('pointerdown',{pointerType:'touch'})
  await settled(p)
  await touch('touchMove',await pixel(p,line[2],'cell'));await touch('touchMove',await pixel(p,line[4],'cell'))
  await says(p,'summary','L1 / L2 / L3 · 新建 5 格 · 改接 0 格 · 冲突 0')
  await shot(p,'三层铺管');await touch('touchEnd')
  const want=[16,48,33,5,4]
  await masks(p,line,want);await leave(p);await p.click('#resume button');await settled(p)
  assert.ok(await p.isDisabled('#undo'));assert.deepEqual(await links(p,line),want)
  assert.ok(!await upper())
  await level(p,1);await look(p,...washer);await click(p,washer);await says(p,'title','洗矿机')
  await port();assert.equal(await p.inputValue('#mode'),'0')
  await p.selectOption('#mode','2');await p.selectOption('#resource','base:return');await p.fill('#rate','5000');await p.click('#apply')
  await until(async()=>{const v=await upper();return v?.mode===2&&v.resource==='base:return'&&v.rate===5000},'上面每秒输出 5 L 回水')
  await says(p,'faces','上 +Z');await c.close()
 },
 async 管道旁路(){
  const c=await fresh({viewport:{width:1920,height:1080}}),p=await open(c)
  await create(p,'旁路','沙盒','9')
  const [x,y]=await plot(p,6,4),at=(a,b,z=2)=>[x+a,y+3+b,z]
  await look(p,x+2,y+2,.7)
  const tank=at(2,-1,0)
  await place(p,'缓冲罐',tank)
  const ends=[at(0,0,1),at(4,-3,1)]
  await level(p,2);await take(p,'流体管道')
  for(const end of ends){
   await click(p,end,'build');await until(()=>inspect(p,end),'放下端点')
  }
  await settled(p)
  const top=[0,1,2,3,4,5].map(a=>at(a,0)).concat([at(5,-1),at(5,-2),at(5,-3),at(4,-3)])
  await start(p,ends[0]);await p.keyboard.press('PageUp');await settled(p)
  await drag(p,top[5]);await p.keyboard.press('Space')
  await drag(p,top[8]);await drag(p,top[9]);await p.mouse.wheel(0,100)
  await says(p,'summary','L2 / L3 · 新建 10 格 · 改接 2 格 · 冲突 0')
  await shot(p,'管道旁路');await p.mouse.up()
  await masks(p,ends,[16,16]);await masks(p,top,[33,5,5,5,5,12,10,10,6,33])
  await level(p,1)
  const free=[at(2,-2,0),at(2,0,0)]
  await start(p,free[0]);await drag(p,free[1]);await says(p,'summary','冲突 1');await p.mouse.up()
  await says(p,'message',/^无法铺设：/)
  for(const pos of free)assert.equal(await inspect(p,pos),null)
  assert.equal((await inspect(p,tank)).machine,'demo:reservoir')
  await p.mouse.click(...await pixel(p,free[0],'cell'),{button:'right'})
  assert.equal(await mode(p),'modify');assert.ok(await p.isHidden('#tool'))
  await level(p,3);await click(p,top[2]);await p.locator('#disc').waitFor()
  const both=/^已接通　东 \+X　西 −X$/,pair=top.slice(2,4)
  await says(p,'faces',both)
  const r=await p.locator('#disc').boundingBox()
  const pull=async([a,b],dir)=>{
   await p.mouse.move(a,b);await p.mouse.down()
   await p.mouse.move(a+dir*r.width*.32,b+dir*r.height*.18,{steps:5});await p.mouse.up()
  }
  await pull([r.x+r.width/2,r.y+r.height/2],1);await masks(p,pair,[4,1])
  await says(p,'faces',/^已接通　西 −X$/);await shot(p,'断开东面')
  await p.keyboard.press('Escape');await pull(await pixel(p,top[3]),-1)
  await masks(p,pair,[5,5]);await says(p,'faces',both)
  for(const want of [[4,1],[5,5],[null,null]]){await p.click('#undo');await masks(p,pair,want)}
  assert.deepEqual(await links(p,ends),[0,0])
  for(const pos of top)assert.equal(await inspect(p,pos),null)
  await c.close()
 },
 async 输出总线(){
  const c=await fresh(),p=await open(c)
  await create(p,'舱室','沙盒')
  const at=await plot(p,2,2);await look(p,at[0]+1,at[1]+1)
  await place(p,'压板机',at)
  const panel=async text=>{
   await click(p,at);await says(p,'title','压板机');await p.click('#ports')
   await p.locator('#portList div').filter({hasText:'南 +Y'}).filter({hasText:text}).waitFor()
   await p.keyboard.press('Escape');await close(p,'device')
  }
  await panel('空舱位');await take(p,'输出总线');assert.ok(await p.isHidden('#spin'))
  const face=await until(()=>p.evaluate(()=>{
   const map=document.querySelector('#map'),v=wild.view
   for(let y=100;y<innerHeight-100;y+=4)for(let x=innerWidth/4;x<innerWidth*.75;x+=4)
    if(document.elementFromPoint(x,y)===map&&v.socketAt(x,y)?.face===1)return [x,y]
  }),'压板机朝南的空舱位')
  await p.mouse.click(...face)
  await until(async()=>(await inspect(p,at)).sockets.some(s=>s.face===1&&s.hatch==='base:item_out'),'装好输出总线')
  await p.keyboard.press('Escape');await panel('输出总线');await c.close()
 },
}
