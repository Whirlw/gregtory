// 试玩测试（open-play.js）共用的手：开页面、点格子、采集、合成、盖东西，和冒充存储出事。
import {AsyncLocalStorage} from 'node:async_hooks'
import {iconsReady} from './icons-ready.js'
import assert from 'node:assert/strict'
export const OUT='target/open-play/'
export const sleep=ms=>new Promise(go=>setTimeout(go,ms))
export async function until(f,what,ms=30000){
 for(const end=Date.now()+ms;;){const v=await f();if(v)return v;if(Date.now()>end)throw Error('等不到：'+what);await sleep(100)}
}
// 每一项测试有自己的一路：开过的浏览器上下文和页面上报的错都记在这一路上，几项同时跑也分得清。
export const lanes=new AsyncLocalStorage(),host={browser:null,base:''}
// 冒充存储出事。只有带 tag 打开的页面装上，听同名的广播：full 是写库报空间不足，slow 是写事务拖着不提交，boom 让模拟 Worker 抛出没接住的错，
// trap 让它下一条命令之后取视口的包时倒下一次。
// 存储 Worker 是模拟 Worker 里开的，拦不到它的脚本：改外面那个，换成一段先装上它、再装上开关的代码。
const inner=tag=>`const j={};new BroadcastChannel(${JSON.stringify(tag)}).onmessage=e=>Object.assign(j,e.data);
for(const k of ['put','add']){const f=IDBObjectStore.prototype[k];IDBObjectStore.prototype[k]=function(...a){if(j.full)throw new DOMException('full','QuotaExceededError');return f.apply(this,a)}}
const end=IDBTransaction.prototype.commit;IDBTransaction.prototype.commit=function(){
 if(!j.slow||this.mode!=='readwrite')return end.call(this)
 const s=this.objectStore(this.objectStoreNames[0]),spin=()=>{if(j.slow)s.get(['']).onsuccess=spin;else end.call(this)};spin()}`
const outer=tag=>`{const W=Worker;self.Worker=function(url,o){return new W(URL.createObjectURL(new Blob(["import "+JSON.stringify(String(url))+";"+${JSON.stringify(inner(tag))}],{type:"text/javascript"})),o)};new BroadcastChannel(${JSON.stringify(tag)}).onmessage=e=>{if(e.data.boom)setTimeout(()=>{throw Error("boom")});if(e.data.trap)trap=true};
let trap=false,armed=false;const I=WebAssembly.Instance;WebAssembly.Instance=function(...a){const {exports}=new I(...a);return {exports:{...exports,open_view_next(n){if(armed){armed=false;throw Error("boom")}return exports.open_view_next(n)}}}};
addEventListener('message',e=>{if(trap&&e.data.op){trap=false;armed=true}})}
`
// early 是头几个模拟 Worker 一接上视口就倒下。
export async function open(context,query='worlds=',{tag,early=0}={}){
 const page=await context.newPage(),{errors}=lanes.getStore()
 page.setDefaultTimeout(30000)
 page.on('pageerror',e=>errors.push(e.stack));page.on('console',m=>{if(m.type()==='error'&&!/\bboom\b/.test(m.text()))errors.push(m.text())})
 if(tag||early){
  let n=0
  await page.route(/assets\/open-worker-.*\.js$/,async route=>{
   const r=await route.fetch(),head=n++<early?"addEventListener('message',e=>{if(e.data.sight)throw Error('boom')});\n":tag?outer(tag):''
   await route.fulfill({response:r,body:head+await r.text()})
  })
 }
 page.jam=what=>page.evaluate(([tag,what])=>{new BroadcastChannel(tag).postMessage(what)},[tag,what])
 await page.goto(host.base+(query?'?'+query:''))
 return page
}
export const fresh=async(options={})=>{
 const c=await host.browser.newContext({viewport:{width:1280,height:720},reducedMotion:'reduce',acceptDownloads:true,...options})
 lanes.getStore().contexts.push(c)
 return c
}
// 画面补齐了，也画过一帧。
export const settled=async page=>{
 await page.waitForFunction(()=>window.wild&&!document.documentElement.classList.contains('lobby')&&wild.stream.waiting===0)
 await page.evaluate(()=>new Promise(done=>{wild.view.draw();requestAnimationFrame(()=>requestAnimationFrame(done))}))
}
export async function create(page,name,mode,seed='42'){
 await page.locator('#createWorld:enabled').waitFor()
 await page.fill('#newName',name);await page.fill('#newSeed',seed)
 await page.getByRole('button',{name:mode,exact:true}).click()
 await page.getByRole('button',{name:'新建世界'}).click()
 await settled(page)
}
export const player=page=>page.evaluate(()=>wild.link.player),state=page=>page.evaluate(()=>wild.keep.now)
export const ask=(page,op,args)=>page.evaluate(([op,args])=>wild.remote.call('query',{op,...args}),[op,args])
export const inspect=(page,[x,y,z=0])=>ask(page,'inspect',{at:{x,y,z}})
export const stock=async(page,id)=>(await player(page)).stock['base:'+id]??0
export const look=async(page,x,y,zoom=.5)=>{await page.evaluate(([x,y,z])=>wild.view.pose([.32,.91,z,x,y]),[x,y,zoom]);await settled(page)}
// 点哪个像素能点中这一格。how 是 cell（拉管）、build（建造平面）或 any（看得见的东西，格号是它的锚点或资源点的原点）。
export async function pixel(page,[x,y,z=0],how='any'){
 for(let n=0;n<20;n++){
  const at=await page.evaluate(([x,y,z,how])=>{
   const {view}=wild,{chunks}=view,i=chunks.index(x,y,z),map=document.getElementById('map'),[cx,cy]=view.screen(i)
   const hit=(a,b)=>{if(document.elementFromPoint(a,b)!==map)return false;if(how==='cell')return view.cell(a,b)===i;if(how==='build')return view.pick(a,b)===i;const j=view.pick(a,b,'any');return j>=0&&(chunks.origin(j)??chunks.root(j))===i}
   for(let r=0;r<90;r+=4)for(let k=0;k<(r?16:1);k++){const a=Math.round(cx+r*Math.cos(k*Math.PI/8)),b=Math.round(cy+r*Math.sin(k*Math.PI/8));if(hit(a,b))return [a,b]}
  },[x,y,z,how])
  if(at)return at
  await sleep(100)
 }
 throw Error('点不到 '+[x,y,z])
}
export const click=async(page,at,how)=>{const [x,y]=await pixel(page,at,how);await page.mouse.click(x,y)}
// 最近的、露在外面的一处资源点，坐标是它的原点。
export const nearest=(page,name)=>page.evaluate(name=>{
 const {chunks,ear}=wild.view,[cx,cy]=ear(),list=[]
 for(const [k,t] of chunks.things)if(k[0]==='s'&&t.item.name===name&&t.bare!==false){const p=chunks.point(t.i);if(!p[2])list.push([Math.hypot(p[0]-cx,p[1]-cy),p])}
 return list.sort((a,b)=>a[0]-b[0])[0]?.[1]
},name)
export const close=async(page,...ids)=>{for(const id of ids)if(await page.locator('#'+id).isVisible())await page.locator('#'+id+' .row button[aria-label^=收起]').first().click()}
// 按钮照 Worker 说的变，等它变了再按下一次。
export async function speed(page,want){
 for(let t;(t=await page.locator('#speed').textContent())!==want+'×';){await page.click('#speed');await page.waitForFunction(t=>document.getElementById('speed').textContent!==t,t)}
}
// 页面藏起来和回来。
export const hide=(page,on)=>page.evaluate(on=>{
 for(const [k,v] of [['hidden',on],['visibilityState',on?'hidden':'visible']])Object.defineProperty(document,k,{configurable:true,get:()=>v})
 document.dispatchEvent(new Event('visibilitychange'))
},on)
// 问 Worker 现在的状态：页面上的那份不跟着 Tick 变。
export const now=page=>page.evaluate(()=>wild.remote.call('state'))
export const says=(page,id,text)=>page.locator('#'+id).filter({hasText:text}).waitFor()
// 对话框里按一个按钮。
export const answer=(page,name)=>page.locator('#askButtons').getByRole('button',{name,exact:true}).click()
// 拿起一样东西；已经拿着就不动。手持栏满了的时候东西在库存里，打开库存拿。名字是格子读法的开头。
export async function hold(page,name){
 const b=page.locator('#slots button[aria-label^="'+name+'"], #stockList button[aria-label^="'+name+'"]').first()
 await b.waitFor({state:'attached'})
 if(await b.getAttribute('aria-pressed')==='true')return
 const deep=!await b.isVisible()
 if(deep)await page.click('#bag')
 await b.click()
 if(deep)await page.click('#bag')
}
export async function rest(page){await page.mouse.move(640,400);while(await page.locator(':is(#slots,#stockList) button[aria-pressed=true]').count())await page.keyboard.press('Escape')}
// 采 n 份，直到库存里有 want 件。
export async function gather(page,names,id,want,tool){
 if(await stock(page,id)>=want)return
 const at=(await Promise.all([names].flat().map(n=>nearest(page,n)))).find(Boolean)
 assert.ok(at,'附近没有 '+names)
 await look(page,at[0]+1,at[1]+1)
 if(tool)await hold(page,tool);else await rest(page)
 const p=await pixel(page,at)
 for(let had=await stock(page,id);had<want;){
  await page.mouse.click(...p)
  await until(async()=>(await player(page)).stock['base:'+id]>had,'采到 '+names)
  had=await stock(page,id)
 }
}
export async function craft(page,name,id,want){
 if(!await page.locator('#craft').isVisible())await page.click('#make')
 const all=page.locator('#craftTabs button').first()
 if(await all.getAttribute('aria-pressed')!=='true')await all.click()
 const b=page.locator('#craftList button[aria-label="合成 '+name+'"]')
 while(await stock(page,id)<want){
  const had=await stock(page,id)
  await b.click()
  await until(async()=>await stock(page,id)>had,'做出'+name,60000)
 }
}
// 一块平地，w×d 格，当前层上什么都没有，能盖东西。
export const plot=(page,w,d)=>page.evaluate(([w,d])=>{
 const {chunks,ear}=wild.view,[cx,cy]=ear().map(Math.round),free=(x,y)=>{const i=chunks.index(x,y,0);return chunks.known(i)&&!chunks.cells[i]&&!chunks.spot(i)&&chunks.floor(x,y)?.solid!==false}
 for(let r=0;r<30;r++)for(let y=cy-r;y<=cy+r;y++)for(let x=cx-r;x<=cx+r;x++){
  if(Math.max(Math.abs(x-cx),Math.abs(y-cy))!==r)continue
  let ok=true
  for(let b=-1;ok&&b<=d;b++)for(let a=-1;ok&&a<=w;a++)ok=free(x+a,y+b)
  if(ok)return [x,y]
 }
},[w,d])
export async function put(page,name,at,tick=true){
 await hold(page,name);await click(page,at,'cell')
 if(tick)await until(()=>inspect(page,at),'放下'+name)
}
export async function feed(page,at,name){
 await rest(page);await click(page,at)
 await page.locator('#device').waitFor()
 await page.locator('#inventory button[aria-label="从库存放入 '+name+'"]').click()
}
export async function shot(page,name){
 await iconsReady(page)
 return page.screenshot({path:OUT+name+'.png'})
}
export const leave=async page=>{if(!await page.locator('#menu').isVisible())await page.click('#openMenu');await page.click('#leave');await page.locator('#worldList').filter({hasNotText:'正在读取'}).filter({hasText:/./}).waitFor()}
export const card=(page,name)=>page.locator('.world').filter({has:page.locator('b',{hasText:new RegExp('^'+name+'$')})})
export const go=async(page,x,y)=>{
 if(!await page.locator('#places').isVisible()){if(!await page.locator('#menu').isVisible())await page.click('#openMenu');await page.click('#openPlaces')}
 await page.fill('#goX',String(x));await page.fill('#goY',String(y));await page.click('#goThere')
 await close(page,'places','menu');await settled(page)
}
export const keep=async page=>{if(!await page.locator('#keep').isVisible())await page.click('#mark');await page.locator('#keepNote').filter({hasText:'。'}).waitFor()}
// 创造面板里各拿一堆，同一个名字写两遍就拿两堆。
export async function mint(page,...names){
 if(!await page.locator('#mint').isVisible())await page.click('#openMint')
 const held=()=>page.evaluate(()=>JSON.stringify([wild.link.player.stock,wild.link.player.tools]))
 for(const name of names){
  const was=await held()
  await page.fill('#mintFind',name);await page.locator('#mintList button[aria-label="拿取 '+name+'"]').click();await until(async()=>await held()!==was,'拿到'+name)
 }
 await close(page,'mint')
}
// 沙盒里从建筑面板拿一种；well 在附近放一口水井，返回它在哪。
export const take=async(page,name)=>{await page.click('#make');await page.locator('#craftList button[aria-label*="'+name+'"]').first().click();await close(page,'craft')}
export async function well(page){
 const at=await plot(page,3,3);await look(page,...at);await take(page,'水井');await click(page,at,'cell')
 await page.keyboard.press('Escape');return at
}
