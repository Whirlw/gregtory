// 手机走查：在真的触屏浏览器里从新建世界走到铺管，切到后台再回来，强制结束再打开，导出再导入，换成横屏。
// 由 open-bench.js 的「走查」跑。手指走调试协议的触摸事件，不碰系统的输入；截图只截自己的页面。
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {sleep,until} from './open-bench-tab.js'
export async function walk(b,{url,out,say}){
 const {tab}=b,ev=(fn,arg)=>tab.evaluate(fn,arg)
 const touch=async(...path)=>{
  const at=([x,y])=>[{x,y}]
  await tab.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:at(path[0])});await sleep(40)
  for(const p of path.slice(1)){await tab.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:at(p)});await sleep(30)}
  await tab.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await sleep(80)
 }
 // 找一个看得见的按钮，滚到眼前再按。text 是字或读法的开头。
 const spot=(box,text)=>ev(([box,text])=>{
  for(const e of document.querySelectorAll(box)){
   const r=e.getBoundingClientRect(),name=e.getAttribute('aria-label')??''
   if(!r.width||e.disabled||e.closest('[inert]')||text&&!name.startsWith(text)&&!e.textContent.trim().startsWith(text))continue
   e.scrollIntoView({block:'nearest'});const q=e.getBoundingClientRect();return [q.left+q.width/2,q.top+q.height/2]
  }
 },[box,text])
 const tap=async(box,text)=>touch(await until(()=>spot(box,text),box+' '+(text??''),20000))
 const visible=id=>ev(id=>!!document.getElementById(id)?.getBoundingClientRect().width,id)
 const shut=async(...ids)=>{for(const id of ids)if(await visible(id))await tap('#'+id+' button','收起')}
 const settled=()=>until(()=>ev(()=>!!window.wild&&!document.documentElement.classList.contains('lobby')&&wild.stream.waiting===0),'画面补齐',60000)
 const stock=id=>ev(id=>wild.link.player.stock['base:'+id]??0,id)
 const inspect=([x,y,z=0])=>ev(at=>wild.remote.call('query',{op:'inspect',at}),{x,y,z})
 const look=async([x,y],zoom=.4)=>{await ev(p=>wild.view.pose(p),[.32,.91,zoom,x,y]);await settled();await sleep(200)}
 const cell=(at,how='any')=>until(()=>ev(([x,y,z=0,how])=>{
  const {view}=wild,{chunks}=view,i=chunks.index(x,y,z),map=document.getElementById('map'),[cx,cy]=view.screen(i)
  const hit=(a,b)=>{if(document.elementFromPoint(a,b)!==map)return false;if(how==='cell')return view.cell(a,b)===i;const j=view.pick(a,b,'any');return j>=0&&(chunks.origin(j)??chunks.root(j))===i}
  for(let r=0;r<90;r+=4)for(let k=0;k<(r?16:1);k++){const a=Math.round(cx+r*Math.cos(k*Math.PI/8)),b=Math.round(cy+r*Math.sin(k*Math.PI/8));if(hit(a,b))return [a,b]}
 },[at[0],at[1],at[2]??0,how]),'点得到 '+at,5000)
 const plot=(w,d)=>ev(([w,d])=>{
  const {chunks,ear}=wild.view,[cx,cy]=ear().map(Math.round),free=(x,y)=>{const i=chunks.index(x,y,0);return chunks.known(i)&&!chunks.cells[i]&&!chunks.spot(i)&&chunks.floor(x,y)?.solid!==false}
  for(let r=0;r<30;r++)for(let y=cy-r;y<=cy+r;y++)for(let x=cx-r;x<=cx+r;x++){
   if(Math.max(Math.abs(x-cx),Math.abs(y-cy))!==r)continue
   let ok=true
   for(let b=-1;ok&&b<=d;b++)for(let a=-1;ok&&a<=w;a++)ok=free(x+a,y+b)
   if(ok)return [x,y]
  }
 },[w,d])
 // 一屏里的按钮和面板都不出屏。
 const fits=async what=>{
  const bad=await ev(()=>[...document.querySelectorAll('#ui .glass,#ui .mica,#ui button,#ui input,dialog[open],dialog[open] button')].flatMap(e=>{
   const r=e.getBoundingClientRect()
   if(!r.width||getComputedStyle(e).visibility==='hidden')return []
   const wide=r.left<-.5||r.right>innerWidth+.5,tall=!e.closest('#worldList,#keepBody,#placesBody,#craftList,#questList,#deviceBody,#mintList,#stock')&&(r.top<-.5||r.bottom>innerHeight+.5),cut=e.matches('button')&&!e.matches('.slot,.cell,.place')&&e.scrollWidth>e.clientWidth+1
   return wide||tall||cut?[(e.id||e.className||e.tagName)+' '+[r.left,r.top,r.right,r.bottom].map(Math.round)]:[]
  }))
  if(bad.length)notes.push(what+' 出屏：'+bad.slice(0,4).join('；'))
 }
 const notes=[],shot=async name=>writeFileSync(out+'phone-'+name+'.png',await tab.shot())
 const step=async(name,f)=>{const t=performance.now();let r;try{r=await f();assert.equal(await ev(()=>visualViewport.scale),1,'整页被浏览器放大了')}catch(e){await shot('没做成').catch(()=>{});throw Error(name+'：'+e.message)}say(`  ${name}：好${r?'，'+r:''}（${((performance.now()-t)/1000).toFixed(1)} 秒）`)}
 const create=async(name,mode)=>{
  await tab.goto(url+'/?worlds=');await until(()=>visible('newName'),'世界列表')
  await ev(name=>{for(const [id,v] of [['newName',name],['newSeed','42']]){const e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}},name)
  await tap('#newModes button',mode);await fits('世界列表');await shot('列表');await tap('#createWorld');await settled();await shut('quest','mint')
 }
 const reopen=async()=>{await tab.goto(url+'/?worlds='+world);await settled();await shut('quest','mint')}
 let world
 say('\n■ 走查，'+b.name+'，页面 '+await ev(()=>innerWidth+'×'+innerHeight+' @'+devicePixelRatio))
 await step('新建普通世界',async()=>{await create('走查','普通');world=await ev(()=>new URLSearchParams(location.search).get('worlds')||wild.keep.now.world||wild.link.world);await fits('开局');await shot('开局')})
 await step('采四根原木',async()=>{
  const at=await ev(()=>{const {chunks,ear}=wild.view,[cx,cy]=ear(),list=[];for(const [k,t] of chunks.things)if(k[0]==='s'&&/树/.test(t.item.name)&&t.bare!==false){const p=chunks.point(t.i);if(!p[2])list.push([Math.hypot(p[0]-cx,p[1]-cy),p])}return list.sort((a,b)=>a[0]-b[0])[0]?.[1]})
  assert.ok(at,'附近没有树');await look([at[0]+1,at[1]+1])
  while(await stock('log')<4){const had=await stock('log');await touch(await cell(at));await until(async()=>await stock('log')>had,'采到原木',20000)}
 })
 await step('合成工作台，放下',async()=>{
  await tap('#make');await fits('合成');await shot('合成');await tap('#craftList button','合成 工作台')
  await sleep(300);if(await spot('#tip button','做 1 份'))await tap('#tip button','做 1 份')
  await until(async()=>await stock('bench_item')>0,'做好工作台',30000);await shut('craft')
  const at=await plot(2,1);await look(at);await tap('#slots button','工作台');await touch(await cell(at,'cell'));await until(()=>inspect(at),'放下工作台')
 })
 await step('记住一个地点、留一个恢复点',async()=>{
  await tap('#openMenu');await fits('菜单');await tap('#openPlaces');await ev(()=>{const e=document.getElementById('placeName');e.value='工作台边';e.dispatchEvent(new Event('input',{bubbles:true}))});await tap('#addPlace')
  await until(()=>spot('#placeList button','去 工作台边'),'记下地点');await fits('地点');await shot('地点');await shut('places','menu')
  await tap('#mark');await tap('#addPoint');await until(()=>ev(()=>document.querySelectorAll('#pointList .world').length),'恢复点');await fits('存档');await shot('存档');await shut('keep','menu')
 })
 const face=()=>ev(async()=>({digest:await wild.remote.call('digest'),log:wild.link.player.stock['base:log']??0,pose:wild.view.pose().slice(0,5).map(v=>+v.toFixed(2))}))
 if(b.phone)await step('切到后台十秒再回来',async()=>{
  const was=await ev(()=>wild.remote.call('state')),seen=ev(()=>new Promise(go=>{const l=[];document.addEventListener('visibilitychange',()=>{l.push([document.visibilityState,performance.now()]);if(l.length>1)go(l[1][1]-l[0][1])})}))
  b.app.home();await sleep(10000);b.app.front();const away=await Promise.race([seen,sleep(15000)]);assert.ok(away,'没有收到切走再回来')
  await sleep(1500);const now=await ev(()=>wild.remote.call('state')),errors=await ev(()=>({level:wild.keep.now.level,error:wild.keep.now.error}))
  return `藏了 ${(away/1000).toFixed(0)} 秒，世界从第 ${was.tick} 走到 ${now.tick}，存档状态 ${JSON.stringify(errors)}`
 })
 await step('刷新重开',async()=>{await ev(()=>wild.remote.call('save'));const a=await face();await reopen();const c=await face();assert.deepEqual([c.digest,c.log,c.pose],[a.digest,a.log,a.pose],'库存、世界、镜头都接着')})
 if(b.phone)await step('强制结束浏览器再打开',async()=>{
  if(!await b.app.alone())return '跳过：浏览器里有别的标签页'
  const a=await face();await sleep(1500);await b.app.kill(url+'/?worlds='+world);await reopen()
  const c=await face();assert.deepEqual([c.log,c.pose],[a.log,a.pose],'库存和镜头接着')
 })
 await step('地点还在',async()=>{await tap('#openMenu');await tap('#openPlaces');await tap('#placeList button','去 工作台边');await shut('places','menu');await settled()})
 await step('导出再导入',async()=>{
  // 走正式的按钮，只是不让浏览器真的存下文件，免得在用户的下载目录里留东西。
  await ev(()=>{const make=URL.createObjectURL;URL.createObjectURL=f=>{if(f instanceof Blob&&!/javascript/.test(f.type))window.exported=f;return make.call(URL,f)};HTMLAnchorElement.prototype.click=function(){window.named=this.download}})
  await tap('#mark');await tap('#keepOut');await until(()=>ev(()=>!!window.named&&exported.size),'导出的文件');const said=await ev(()=>[named,exported.size])
  const bytes=await ev(async()=>[...new Uint8Array(await exported.arrayBuffer())]);await shut('keep','menu')
  await tap('#openMenu');await tap('#leave');await until(()=>spot('.world button','打开'),'世界列表')
  await ev(bytes=>{const t=new DataTransfer();t.items.add(new File([new Uint8Array(bytes)],'x.gregtory'));const i=document.getElementById('worldFile');i.files=t.files;i.dispatchEvent(new Event('change',{bubbles:true}))},bytes)
  await until(()=>ev(()=>document.querySelectorAll('.world').length===2),'多出一个世界');await fits('两个世界');await shot('两个世界')
  return said[1]+' 字节'
 })
 await step('沙盒里放水井、拖一段流体管道',async()=>{
  await create('走查沙盒','沙盒');const at=await plot(6,4);await look([at[0]+3,at[1]+1])
  const take=async name=>{await tap('#make');await ev(name=>[...document.querySelectorAll('#craftList button')].find(b=>(b.getAttribute('aria-label')??'').includes(name))?.scrollIntoView({block:'center'}),name);await touch(await until(()=>ev(name=>{const r=[...document.querySelectorAll('#craftList button')].find(b=>(b.getAttribute('aria-label')??'').includes(name))?.getBoundingClientRect();return r?.width&&[r.left+r.width/2,r.top+r.height/2]},name),name));await sleep(200);await shut('craft')}
  await take('水井');await touch(await cell(at,'cell'));await until(()=>inspect(at),'放下水井')
  await take('流体管道');const a=await cell([at[0]+1,at[1]+2],'cell'),c=await cell([at[0]+4,at[1]+2],'cell'),k=t=>[a[0]+(c[0]-a[0])*t,a[1]+(c[1]-a[1])*t]
  await touch(a,k(.2),k(.4),k(.6),k(.8),c);await until(async()=>(await inspect([at[0]+2,at[1]+2]))?.machine==='base:fluid_pipe','铺好管道',8000);await shot('铺管')
 })
 await step('横屏',async()=>{
  // 全屏以后锁方向是网页自己的事，退出全屏就还原，不动系统设置。
  const turned=await ev(async()=>{try{await document.documentElement.requestFullscreen();await screen.orientation.lock('landscape');return ''}catch(e){return e.message}})
  const size=()=>ev(()=>[innerWidth,innerHeight])
  if(turned){const [w,h]=await size();await tab.send('Emulation.setDeviceMetricsOverride',{width:Math.max(w,h),height:Math.min(w,h),deviceScaleFactor:0,mobile:true})}
  await sleep(1500);await settled();await fits('横屏');await shot('横屏');const s=await size()
  await tap('#openMenu');await fits('横屏菜单');await shut('menu');await tap('#make');await fits('横屏合成');await shot('横屏合成');await shut('craft')
  if(turned)await tab.send('Emulation.clearDeviceMetricsOverride');else await ev(()=>{screen.orientation.unlock();return document.exitFullscreen()})
  return s.join('×')+(turned?'（浏览器不让锁方向，是模拟的）':'')
 })
 for(const n of notes)say('  '+n)
 return notes
}
