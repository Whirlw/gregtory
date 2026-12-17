// 两种首页都跑同一批网址。只换测试响应里的属性，不改构建产物。
import assert from 'node:assert/strict'
import {answer,card,click,close,create,fresh,host,inspect,keep,leave,look,open,OUT,plot,says,settled,shot,state,until} from './open-play-kit.js'
import {iconsReady} from './icons-ready.js'
const old=p=>p.waitForFunction(()=>/^v\d/.test(document.querySelector('#revision')?.textContent))
const last=p=>p.evaluate(()=>localStorage.getItem('factory.open.last.v1'))
const id=p=>new URL(p.url()).searchParams.get('worlds')
const go=(p,q)=>p.goto(host.base+(q?'?'+q:''))
const button=(p,name)=>p.getByRole('button',{name,exact:true})
async function matrix(home){
 const c=await fresh()
 await c.route(url=>url.pathname==='/',async route=>{
  const response=await route.fetch(),html=await response.text()
  await route.fulfill({response,body:html.replace(/data-default-entry="(worlds|legacy)"/,'data-default-entry="'+home+'"')})
 })
 const p=await open(c,'')
 const check=async kind=>{
  assert.equal(await p.evaluate(()=>window.entry),kind,p.url())
  assert.equal(await p.evaluate(()=>document.querySelector('meta[name=viewport]').content.includes('minimum-scale=1')),kind!=='legacy')
 }
 await check(home)
 if(home==='worlds')await says(p,'worldList','还没有世界')
 else await old(p)
 for(const [q,place] of [['legacy','开局地图'],['legacy&worlds=','开局地图'],['world=start','开局地图'],['creative','创造模式'],['showcase','林缘试摆'],['world=workshop','沙盒车间'],['debug','开局地图'],['pose=0.32,0.91,1,32,32','开局地图']]){
  await go(p,q);await check('legacy');await old(p)
  assert.equal(await p.textContent('#place'),place)
  assert.equal(await p.textContent('#openWorlds'),home==='legacy'?'开放世界（试验）':'开放世界')
 }
 await go(p,'lab');await check('legacy');await p.locator('#swatch').waitFor()
 await go(p,'legacy=saves&worlds');await check('saves');await says(p,'legacy','读档')
 await go(p,'open&legacy&worlds');await check('open');await p.locator('#revision').filter({hasText:'试验页就绪'}).waitFor({state:'attached'})
 for(const q of ['worlds','worlds=','worlds=&world=workshop&lab&creative&showcase&take=force&back=https%3A%2F%2Fexample.invalid']){
  await go(p,q);await check('worlds');await says(p,'worldList','还没有世界')
  assert.equal(await p.isVisible('#leaveWorlds'),false)
  assert.equal((await p.textContent('#worldsNote')).includes('试验'),home==='legacy')
  assert.equal(await p.isVisible('#resume'),false)
  assert.equal(await p.getAttribute('#newModes button:first-child','aria-pressed'),'true')
  assert.ok(!new URL(p.url()).searchParams.has('take'))
 }
 await create(p,'清白开局','普通')
 const world=id(p)
 assert.ok(await p.isVisible('#bag'));assert.ok(await p.isHidden('#openMint'))
 await leave(p);await go(p,'')
 if(home==='legacy')await old(p)
 else{await says(p,'resume','清白开局');assert.ok(await p.evaluate(()=>!window.wild))}
 await go(p,'worlds='+world+'&debug&creative&world=workshop');await check('worlds');await settled(p)
 assert.ok(await p.isVisible('#pose'));assert.equal(await p.textContent('#revision'),'普通世界')
 assert.ok(await p.isVisible('#bag'));assert.ok(await p.isHidden('#openMint'))
 await c.close()
}
export default {
 async 图标后补(){
  const c=await fresh(),p=await open(c)
  // 扣住空闲回调，快机器上也能在一张都没画时实际建造。放行后走没有空闲接口的路径。
  await p.evaluate(()=>{
   window.requestIdleCallback=f=>{window.resumeIcons=()=>{window.requestIdleCallback=window.cancelIdleCallback=undefined;f()};return 1}
   const gl=WebGL2RenderingContext.prototype,read=gl.readPixels
   window.reads=[]
   gl.readPixels=function(...args){
    if(!this.canvas.isConnected&&this.canvas.width===64)reads.push(typeof args[6])
    return read.apply(this,args)
   }
  })
  await create(p,'先建再画','沙盒','73')
  const at=await plot(p,3,3)
  await look(p,...at);await p.click('#make')
  const tank=button(p,'拿起 缓冲罐'),slots=p.locator('#slots button'),first=slots.first()
  const drag=async(from,to)=>{
   const r=await to.boundingBox()
   await from.hover();await p.mouse.down();await p.mouse.move(r.x+r.width/2,r.y+r.height/2,{steps:5})
  }
  await drag(tank,first);await p.mouse.up();await close(p,'craft')
  assert.equal(await first.getAttribute('aria-label'),'缓冲罐')
  await first.click();await click(p,at,'build');await until(()=>inspect(p,at),'图标还没画也能建造')
  await p.keyboard.press('Escape')
  const icon=first.locator('img:visible'),box=await icon.boundingBox()
  assert.ok(box.width>0&&box.height===box.width)
  assert.match(await icon.getAttribute('src'),/^data:image\/svg/)
  await drag(first,slots.nth(1))
  await p.locator('#carry img:visible').waitFor()
  assert.deepEqual(await p.evaluate(()=>[document.documentElement.dataset.icons,reads.length]),['pending',0])
  await p.waitForFunction(()=>window.resumeIcons)
  await p.evaluate(()=>resumeIcons())
  await p.waitForFunction(()=>document.querySelector('#carry img[src^="data:image/png"]'))
  assert.equal(await p.evaluate(()=>document.documentElement.dataset.icons),'pending','跟手的图标先画')
  await iconsReady(p)
  assert.equal(await p.evaluate(()=>document.documentElement.dataset.icons),'ready')
  assert.ok(await p.evaluate(()=>reads.length>0&&reads.every(t=>t==='number')),'缩略图只往像素缓冲读')
  assert.deepEqual(await icon.boundingBox(),box)
  assert.equal(await p.locator('#carry img:visible').getAttribute('src'),await icon.getAttribute('src'))
  await p.mouse.up()
  assert.equal(await slots.nth(1).getAttribute('aria-label'),'缓冲罐')
  await c.close()
 },
 async 图标断开(){
  const c=await fresh(),p=await open(c)
  // 第一批已经交给显卡，取回前丢掉缩略图的上下文。地图有自己的上下文。
  await p.evaluate(()=>{
   const gl=WebGL2RenderingContext.prototype,fence=gl.fenceSync
   gl.fenceSync=function(...args){
    const sync=fence.apply(this,args)
    if(!this.canvas.isConnected&&this.canvas.width===64){
     gl.fenceSync=fence
     this.getExtension('WEBGL_lose_context').loseContext()
     window.lostIcons=true
    }
    return sync
   }
  })
  await create(p,'还能操作','沙盒')
  await p.waitForFunction(()=>window.lostIcons&&document.documentElement.dataset.icons==='stopped')
  await p.click('#make');await button(p,'拿起 缓冲罐').click()
  assert.equal(await p.getAttribute('#tool','data-mode'),'build')
  await c.close()
 },
 旧首页:()=>matrix('legacy'),
 列表首页:()=>matrix('worlds'),
 async 旧存档入口(){
  const c=await fresh(),p=await open(c,'legacy=saves')
  const games=[['开局地图','world=start'],['创造模式','creative'],['沙盒车间','world=workshop'],['林缘试摆','showcase']]
  const keys=()=>p.evaluate(()=>Object.entries(localStorage).filter(([k])=>k.startsWith('factory.local.v1')).sort())
  await says(p,'oldList','没有本机存档')
  await p.evaluate(()=>{for(const s of ['','.start','.start.creative','.showcase'])localStorage.setItem('factory.local.v1'+s+'.bar','[]')})
  await p.reload();await says(p,'oldList','没有本机存档')
  assert.equal(await p.locator('#oldList .row').filter({hasText:'没有本机存档'}).count(),4)
  for(const [name,q] of games){
   await button(p,name).click();await old(p);assert.equal(new URL(p.url()).search,'?'+q)
   if(q==='creative'){
    await button(p,'拿取 原木').click()
    await p.locator('#slots button[aria-label^="原木"]').waitFor()
    // 拿到原木就完成了第一个任务。等它报完，免得盖掉「已保存」。
    await says(p,'message','任务完成')
   }
   await p.click('#openMenu');await p.click('#save');await says(p,'message','已保存到本机')
   await go(p,'legacy=saves')
  }
  const saved=await keys()
  await c.addInitScript(()=>{
   if(!new URLSearchParams(location.search).has('worlds'))return
   for(const op of ['getItem','setItem','removeItem']){
    const call=Storage.prototype[op]
    Storage.prototype[op]=function(key,...rest){
     if(key.startsWith('factory.local.v1'))console.error('开放世界碰了旧存档 '+key)
     return call.call(this,key,...rest)
    }
   }
  })
  await go(p,'worlds=');await says(p,'worldList','旧存档在')
  await p.click('#oldGames');await says(p,'oldList','有本机存档')
  assert.equal(await p.locator('#oldList .row').count(),4)
  assert.equal(await p.locator('#oldList small').filter({hasText:'有本机存档'}).count(),4)
  await p.click('#toWorlds');await create(p,'旁边','沙盒');await leave(p)
  await p.click('#oldGames');await button(p,'创造模式').click();await old(p)
  assert.equal(await p.locator('#slots button[aria-label^="原木"]').count(),0,'不会自动读档')
  assert.deepEqual(await keys(),saved)
  await p.click('#openMenu')
  const dialog=p.waitForEvent('dialog')
  const loading=p.click('#load'),d=await dialog
  assert.match(d.message(),/读取本机存档/);await d.accept();await loading
  await p.locator('#slots button[aria-label^="原木"]').waitFor()
  assert.deepEqual(await keys(),saved)
  await c.close()
 },
 async 开局往返(){
  const c=await fresh(),p=await open(c,'')
  if(await p.evaluate(()=>entry==='worlds'))await go(p,'legacy')
  await old(p)
  const url=p.url()
  await p.click('#openMenu');await p.click('#save');await says(p,'message','已保存到本机')
  const seconds=()=>p.evaluate(()=>document.querySelector('#time').textContent.split(':').reduce((n,k)=>n*60+Number(k),0))
  const start=await seconds()
  await p.click('#speed');await until(async()=>await seconds()>start+6,'开局存好后又走了一段')
  await p.click('#openWorlds');await says(p,'ask','没保存');await answer(p,'取消')
  assert.equal(p.url(),url);await p.click('#openWorlds');await answer(p,'保存并过去')
  await says(p,'worldList','还没有世界');await p.click('#leaveWorlds');await old(p)
  assert.equal(p.url(),url)
  await c.close()
 },
 async 继续游戏(){
  const c=await fresh(),p=await open(c)
  await create(p,'甲','沙盒');const a=id(p)
  await keep(p);await p.click('#addPoint')
  await button(p,'从这里开新世界').click();await p.fill('#ask input','分支');await answer(p,'开新世界');await answer(p,'留在这里')
  await close(p,'keep');await leave(p);await card(p,'分支').waitFor()
  assert.equal(await last(p),a)
  await create(p,'乙','创造');const b=id(p)
  await leave(p);await says(p,'resume','继续游戏');assert.equal(await last(p),b)
  assert.equal(await p.textContent('#resume b'),'乙');assert.match(await p.textContent('#resume small'),/^创造 · .+/)
  await button(card(p,'乙'),'改名').click();await p.fill('#ask input','北厂');await answer(p,'好');await says(p,'resume','北厂')
  const download=p.waitForEvent('download'),path=OUT+'继续游戏.gregtory'
  await button(card(p,'甲'),'导出').click();await (await download).saveAs(path)
  await p.setInputFiles('#worldFile',path);await until(async()=>await card(p,'甲').count()===2,'导入了副本')
  assert.equal(await last(p),b);await p.click('#resume button');await settled(p);assert.equal(id(p),b)
  const two=await open(c,'worlds='+a);await settled(two);assert.equal(await last(p),a)
  const view=await open(c,'worlds='+b+'&take=force');await settled(view)
  assert.equal((await state(view)).writing,false);assert.equal(await last(p),a)
  await leave(view);await leave(two);await leave(p)
  await go(p,'worlds=missing');await says(p,'worldsState','已经不在');await says(p,'resume','甲')
  assert.equal(await last(p),a)
  await button(p.locator('[data-world="'+a+'"]'),'删除').click();await answer(p,'删除')
  await p.locator('#resume').waitFor({state:'hidden'});assert.equal(await last(p),null)
  for(const bad of ['{','没有这个世界']){
   await p.evaluate(v=>localStorage.setItem('factory.open.last.v1',v),bad)
   await p.reload();await card(p,'北厂').waitFor()
   assert.ok(await p.isHidden('#resume'));assert.equal(await last(p),null)
  }
  await button(card(p,'分支'),'打开').click();await settled(p)
  assert.equal(await last(p),id(p));assert.notEqual(id(p),a)
  await c.close()
 },
 async 升级并继续(){
  const c=await fresh({viewport:{width:360,height:640},deviceScaleFactor:2,isMobile:true,hasTouch:true}),p=await open(c)
  await create(p,'旧港','沙盒')
  const source=id(p),rows=p.locator('#worldList .world'),original=p.locator('#worldList [data-world="'+source+'"]')
  await leave(p)
  await p.route(/mods\/base\.json/,async route=>{
   const response=await route.fetch(),pack=await response.json()
   for(const r of pack.recipes)r.duration_ticks++
   await route.fulfill({response,json:pack})
  })
  // 只给取消的那次预览补一长串损失，验证小屏能看到末项和两个按钮。
  await p.addInitScript(()=>{
   window.Worker=class extends Worker{
    constructor(...args){
     super(...args)
     this.addEventListener('message',({data})=>{
      const lost=data.value?.upgrade?.lost
      if(lost&&!sessionStorage.previewed){
       sessionStorage.previewed='1'
       for(let i=1;i<=60;i++)lost['旧材料'+i]=i
      }
     })
    }
   }
  })
  await p.reload();await says(p,'resume','升级并继续')
  await original.filter({hasText:'需要升级'}).waitFor()
  await button(p,'升级并继续').tap();await says(p,'askBody',/等 \d+ 项/)
  const body=p.locator('#askBody')
  assert.ok((await body.textContent()).includes('旧材料60 × 60'))
  assert.ok(await body.evaluate(b=>b.scrollHeight>b.clientHeight),'损失清单能滚动')
  for(const end of [false,true]){
   if(end)await body.evaluate(b=>{b.scrollTop=b.scrollHeight})
   for(const name of ['取消','升级副本']){
    const r=await button(p.locator('#askButtons'),name).boundingBox()
    assert.ok(r.x>=0&&r.y>=0&&r.x+r.width<=360&&r.y+r.height<=640,name+' 出屏')
   }
  }
  await answer(p,'取消');await says(p,'resume','升级并继续')
  assert.equal(await last(p),source);assert.equal(await rows.count(),1)
  await button(p,'升级并继续').tap();await answer(p,'升级副本');await settled(p)
  const copy=id(p)
  assert.ok(copy&&copy!==source);assert.equal(await last(p),copy)
  await leave(p);await says(p,'resume','继续游戏')
  await original.filter({hasText:/需要升级.*已有升级副本/}).waitFor()
  assert.equal(await rows.count(),2);assert.equal(await last(p),copy)
  await button(original,'打开').click();await answer(p,'升级副本');await settled(p)
  assert.equal(id(p),copy,'再打开原世界仍进已有副本')
  await leave(p);assert.equal(await rows.count(),2)
  await c.close()
 },
 async 启动失败(){
  const c=await fresh()
  await c.addInitScript(()=>{
   const error=sessionStorage.fail
   if(error==='settings')Object.defineProperty(window,'localStorage',{get(){throw Error('无法检查')}})
   window.Worker=class extends Worker{
    constructor(url,opts){
     if(error==='crash'&&String(url).includes('open-worker-'))throw Error('无法启动')
     super(url,opts)
    }
    postMessage(data,...rest){
     if(data.op==='list'&&['blocked','unknown'].includes(error)){
      queueMicrotask(()=>this.onmessage({data:{id:data.id,error:{code:error}}}));return
     }
     super.postMessage(data,...rest)
    }
   }
  })
  const p=await open(c)
  await create(p,'留在库里','普通');await leave(p)
  const fail=k=>p.evaluate(k=>{sessionStorage.fail=k},k)
  for(const [why,text] of [['blocked',/无法打开本机存档.*旧窗口/],['unknown','无法打开本机存档'],['crash','无法启动游戏核心']]){
   await fail(why);await p.reload();await says(p,'worldsState',text)
   for(const id of ['createWorld','importWorld'])assert.ok(await p.isDisabled('#'+id))
   assert.doesNotMatch(await p.textContent('#worldList'),/还没有世界/)
   assert.ok(await p.isVisible('#oldGames'))
   await fail('');await p.click('#retryWorlds');await says(p,'resume','留在库里')
  }
  await fail('settings');await p.reload();await card(p,'留在库里').waitFor()
  assert.ok(await p.isHidden('#resume'));await button(card(p,'留在库里'),'打开').click();await settled(p)
  await leave(p);await p.click('#oldGames');await says(p,'oldList','无法检查')
  await c.close()
 },
 async 手机入口(){
  const c=await fresh({viewport:{width:360,height:780},deviceScaleFactor:3,isMobile:true,hasTouch:true}),p=await open(c)
  await create(p,'长名字'.repeat(13),'沙盒');await leave(p)
  for(const [width,height] of [[360,780],[780,360],[880,440]]){
   await p.setViewportSize({width,height})
   await p.waitForFunction(w=>innerWidth===w&&document.querySelector('#worlds strong').offsetHeight===24,width)
   for(const sel of ['#resume button','#createWorld','#oldGames','#newName','#importWorld']){
    const r=await p.locator(sel).boundingBox()
    assert.ok(r.x>=0&&r.y>=0&&r.x+r.width<=width+1&&r.y+r.height<=height+1,sel+' 出屏')
   }
   await shot(p,'入口-'+width)
  }
  await p.tap('#resume button');await settled(p)
  // 安卓真机上连点两下按钮会把整页放大，模拟的触屏触发不了，只能核对样式。真机由 open-bench.js 的「走查」查。
  assert.equal(await p.evaluate(()=>getComputedStyle(document.documentElement).touchAction),'manipulation')
  await p.tap('#make')
  const panel=await p.locator('#craft').boundingBox(),dock=await p.locator('#dock').boundingBox()
  assert.ok(panel.y+panel.height<=dock.y||panel.x>=dock.x+dock.width,'建筑面板让开手持栏')
  await shot(p,'横屏建筑');await c.close()
 },
}
