// 试玩测试里玩的那一半：普通、创造、沙盒各走一遍，远处、后期机器、任务和合成，手机。由 open-play.js 跑。
import assert from 'node:assert/strict'
import {answer,ask,card,click,close,craft,create,feed,fresh,gather,go,hold,inspect,keep,leave,look,mint,nearest,open,pixel,player,plot,put,rest,says,settled,shot,sleep,speed,state,stock,take,until} from './open-play-kit.js'
// 窄屏和触屏：列表、建世界、采集、合成、存档、地点都不出屏，按钮上的字不被裁。
async function phone(width,height,deviceScaleFactor){
 const context=await fresh({viewport:{width,height},deviceScaleFactor,hasTouch:true,isMobile:true}),page=await open(context)
 const fits=async what=>{
  const out=await page.evaluate(()=>[...document.querySelectorAll('#ui .glass,#ui .mica,#ui button,#ui input,dialog[open],dialog[open] button')].flatMap(e=>{
   const r=e.getBoundingClientRect()
   if(!r.width||getComputedStyle(e).visibility==='hidden')return []
   // 在滚动列表里的，纵向出去不算。
   const wide=r.left<-.5||r.right>innerWidth+.5,tall=!e.closest('#worldList,#keepBody,#placesBody,#craftList,#questList,#deviceBody,#mintList,#stock')&&(r.top<-.5||r.bottom>innerHeight+.5),cut=e.matches('button')&&!e.matches('.slot,.cell,.place')&&e.scrollWidth>e.clientWidth+1
   return wide||tall||cut?[(e.id||e.className||e.tagName)+' '+e.textContent.trim().slice(0,12)+' '+[r.left,r.top,r.right,r.bottom].map(Math.round)]:[]
  }))
  assert.deepEqual(out,[],what+' 出屏了')
 }
 await page.locator('#worldList').filter({hasText:'还没有世界'}).waitFor();await fits('空的列表')
 await page.fill('#newName','口袋里的世界');await page.getByRole('button',{name:'新建世界'}).tap();await settled(page);await fits('开局')
 const tap=async(at,how)=>page.touchscreen.tap(...await pixel(page,at,how))
 const at=await nearest(page,'杉树')??await nearest(page,'树');await look(page,at[0]+1,at[1]+1,.4);await tap(at)
 await page.locator('#reap').waitFor();await page.locator('#speed').tap();await page.locator('#speed').tap()
 for(let n=1;n<5;n++){await until(async()=>await stock(page,'log')>=n,'摘到 '+n+' 根');if(n<4)await tap(at)}
 await page.locator('#make').tap();await fits('合成');await page.locator('#craftList button[aria-label="合成 工作台"]').tap();await page.locator('#tip').getByRole('button',{name:'做 1 份'}).tap()
 await until(async()=>await stock(page,'bench_item')===1,'做好工作台');await close(page,'craft')
 const site=await plot(page,2,1);await look(page,site[0],site[1],.4)
 await page.locator('#slots button[aria-label^="工作台"]').tap();await tap(site,'cell');await until(()=>inspect(page,site),'放下工作台')
 await shot(page,'手机-'+height)
 await page.locator('#mark').tap();await page.locator('#keepNote').filter({hasText:'。'}).waitFor();await page.locator('#addPoint').tap();await page.locator('#pointList .world').waitFor();await fits('存档');await shot(page,'手机存档-'+height)
 await page.locator('#openMenu').tap();await fits('菜单');await page.locator('#openPlaces').tap();await page.locator('#addPlace').tap();await fits('地点')
 if(!await page.locator('#menu').isVisible())await page.locator('#openMenu').tap();await page.locator('#leave').tap();await page.locator('.world').waitFor();await fits('列表')
 await card(page,'口袋里的世界').getByRole('button',{name:'删除'}).tap();await page.locator('#ask').waitFor();await fits('删除确认');await shot(page,'手机列表-'+height)
 await context.close()
}
export default {
 // 普通世界从空手到锅炉出汽：采集、合成、造机器、取放、铺管，中途直接关掉页面。
 async 从空手到锅炉(){
  const context=await fresh()
  let page=await open(context)
  await page.locator('#worldList').filter({hasText:'还没有世界'}).waitFor()
  await create(page,'长跑','普通')
  await sleep(300)
  await shot(page,'开局')
  assert.match(await page.locator('#time').textContent(),/静止/,'没有事做时说清楚时间停着')
  assert.equal(await page.locator('#mark').getAttribute('aria-label'),'存档：已保存')
  await close(page,'quest');await speed(page,20)
  await gather(page,['树','杉树'],'log',5)
  await craft(page,'工作台','bench_item',1);await close(page,'craft')
  await look(page,0,0,.4)
  const [x,y]=await plot(page,9,7)
  await look(page,x+4,y+3)
  await put(page,'工作台',[x,y]);await rest(page)
  await gather(page,'砾石滩','flint',6)
  await gather(page,['树','杉树'],'log',4)
  await craft(page,'燧石斧','flint_axe',1);await craft(page,'燧石镐','flint_pickaxe',1);await close(page,'craft')
  await gather(page,['树','杉树'],'log',34,'燧石斧')
  await gather(page,'石堆','stone',16,'燧石镐')
  await craft(page,'石炉','furnace_item',1);await craft(page,'燧石研钵','flint_mortar',1)
  await gather(page,'铜矿露头','ore',21,'燧石镐');await gather(page,'锡矿露头','tin_ore',7,'燧石镐')
  await gather(page,'黏土坑','clay',4)
  await craft(page,'青铜粉 ×3','bronze_dust',21)
  await close(page,'craft');await look(page,x+4,y+3)
  const oven=[x+3,y];await put(page,'石炉',oven)
  // 任务照着世界里实际造了多少算。
  await until(async()=>(await player(page)).built['base:furnace']===1,'数到石炉')
  await feed(page,oven,'青铜粉');await page.getByRole('button',{name:'从库存放入 原木'}).click()
  assert.match(await page.locator('#state').textContent(),/加工中|准备开工|缺少/)
  await until(async()=>(await inspect(page,oven)).job?.batches>=3,'石炉开工')
  // 直接关掉页面，不等、不存。
  const saved=async()=>{const {slots:s,job:j}=await inspect(page,oven),p=await player(page);return {dust:(p.stock['base:bronze_dust']??0)+s['base:bronze_dust'].stock,made:s['base:bronze_ingot'].stock+(p.stock['base:bronze_ingot']??0),tool:p.tools,batches:j.batches,ore:p.stock['base:ore']}}
  await sleep(1600)
  const before=await saved(),pose=await page.evaluate(()=>wild.view.pose().slice(0,5)),url=page.url()
  await page.close()
  page=await open(context,url.split('?')[1]);await settled(page)
  const after=await saved(),now=await page.evaluate(()=>wild.view.pose().slice(0,5))
  // 关掉以后世界停着，重开从最近一次保存接着走：只会差最后那一点，东西一件不多一件不少。
  assert.ok(Math.abs(after.batches-before.batches)<=8,'批数接得上 '+before.batches+' → '+after.batches)
  assert.equal(after.dust+after.made+(after.dust+after.made<21?1:0),21,'粉和锭加起来还是 21 '+JSON.stringify(after))
  assert.deepEqual([after.ore,after.tool],[before.ore,before.tool],'库存和工具')
  assert.deepEqual(now.map(v=>+v.toFixed(2)),pose.map(v=>+v.toFixed(2)),'镜头停在原处')
  await close(page,'quest');await speed(page,20)
  const take=async name=>{await rest(page);if(!await page.locator('#device').isVisible())await click(page,oven);await page.locator('#inventory button[aria-label="取出到库存 '+name+'"]').click()}
  for(;;){
   const p=await player(page),s=(await inspect(page,oven)).slots,left=p.stock['base:bronze_dust']??0
   if(s['base:bronze_ingot'].stock)await take('青铜锭')
   if(left&&s['base:bronze_dust'].stock<8)await feed(page,oven,'青铜粉')
   if(s['base:log'].stock<4&&await stock(page,'log')>6)await page.getByRole('button',{name:'从库存放入 原木'}).click()
   if((await stock(page,'bronze_ingot'))>=21)break
   await sleep(200)
  }
  await feed(page,oven,'黏土')
  await until(async()=>(await inspect(page,oven)).slots['base:fired_brick'].stock===4,'烧好 4 块砖');await take('砖')
  await close(page,'device')
  // 石炉吃掉多少原木看时机，做工具、水井和烧锅炉还要几根，不够就补。
  await gather(page,['树','杉树'],'log',10,'燧石斧')
  for(const [name,id] of [['青铜锤','bronze_hammer'],['青铜锉','bronze_file'],['青铜扳手','bronze_wrench'],['青铜锅炉','boiler_item'],['水井','well_item'],['流体管道 ×4','fluid_pipe_item']])await craft(page,name,id,1)
  await close(page,'craft');await look(page,x+3,y+4)
  // 水井的出水口和锅炉的进水口隔一格，拖一段管道两头接上。
  const well=[x,y+4],boiler=[x+3,y+4]
  await put(page,'水井',well);await put(page,'青铜锅炉',boiler)
  await hold(page,'流体管道')
  const a=await pixel(page,[x+1,y+5],'cell'),b=await pixel(page,[x+3,y+5],'cell')
  await page.mouse.move(...a);await page.mouse.down();await page.mouse.move((a[0]+b[0])/2,(a[1]+b[1])/2,{steps:4});await page.mouse.move(...b,{steps:4})
  assert.match(await page.locator('#draft').textContent(),/新建 1 格.*流体管道 1 件/,'拖的时候写出要多少料')
  await page.mouse.up()
  await until(async()=>(await inspect(page,[x+2,y+5]))?.machine==='base:fluid_pipe','铺好管道')
  await feed(page,boiler,'原木')
  await until(async()=>(await inspect(page,boiler)).slots['base:steam'].stock>0,'锅炉出汽')
  await page.locator('#inventory').filter({hasText:'蒸汽'}).waitFor()
  assert.match(await page.locator('#faces').textContent(),/已接通/,'设备面板写出接通的面')
  await page.locator('#census').filter({hasText:'4 台 · 管 1 格'}).waitFor()
  await page.mouse.move(640,700);await settled(page);await shot(page,'小工厂')
  // 拆管道要扳手，拆完退回来。
  await close(page,'device');await hold(page,'青铜扳手')
  await click(page,[x+2,y+5]);await until(async()=>!await inspect(page,[x+2,y+5]),'拆掉管道')
  await context.close()
 },
 // 创造世界：负坐标和十万格外各建一处，走远了照样生产，回来从面板上看得到。
 async 远处的工厂(){
  const context=await fresh(),page=await open(context)
  await create(page,'远方','创造');await close(page,'quest')
  if(!await page.locator('#mint').isVisible())await page.click('#openMint')
  await mint(page,'石炉','石炉','原木','原木','铜矿','铜矿','物品管道','青铜扳手')
  await close(page,'mint')
  const spots=[]
  // 第二处离得足够远，第一处的块一定已经放掉了。
  for(const [x,y] of [[-3000,-4567],[456789,-398765]]){
   await go(page,x,y)
   const at=await plot(page,2,2);assert.ok(at,'远处有平地')
   await look(page,at[0],at[1]);await put(page,'石炉',at)
   await feed(page,at,'铜矿');await page.getByRole('button',{name:'从库存放入 原木'}).click();await close(page,'device')
   spots.push(at)
  }
  assert.equal(await page.evaluate(()=>{const {chunks}=wild.view;return wild.registry.reduce((n,m,i)=>n+(m&&!m.pipe?chunks.count(i):0),0)}),1,'画面里只剩近处这台')
  await page.locator('#census').filter({hasText:'2 台'}).waitFor() // 镜头外的也数在内
  // 记住这里，回出生点，过一阵再从地点跳回来。
  await page.click('#openMenu');await page.click('#openPlaces');await page.fill('#placeName','东边的炉子');await page.click('#addPlace')
  await page.click('#goHome');await settled(page)
  // 镜头在零点偏西北不到半格，取整是 -0，也记得下来。
  await page.evaluate(()=>{const {view}=wild,p=view.pose();view.pose([p[0],p[1],p[2],-.3,-.3])})
  await page.fill('#placeName','零点');await page.click('#addPlace')
  await page.getByRole('button',{name:'去 零点'}).waitFor();await page.getByRole('button',{name:'忘掉 零点'}).click();await page.getByRole('button',{name:'去 零点'}).waitFor({state:'detached'})
  const jobs=()=>Promise.all(spots.map(async at=>(await inspect(page,at)).job.batches)),then=await jobs()
  await speed(page,5)
  await until(async()=>(await jobs()).every((n,k)=>n>=then[k]+3),'远处接着生产')
  await page.getByRole('button',{name:'去 东边的炉子'}).click();await close(page,'places','menu');await settled(page)
  const [x,y]=await page.evaluate(()=>wild.view.pose().slice(3,5));assert.ok(Math.hypot(x-spots[1][0],y-spots[1][1])<3,'跳回记住的地方')
  await click(page,spots[1]);await page.locator('#state').filter({hasText:/[3-9]|\d\d 批/}).waitFor()
  // 换着地方走，第一处在负坐标上：查得到账，能铺管、改连接、拆。
  await speed(page,1)
  await go(page,...spots[0]);await look(page,...spots[0]);await click(page,spots[0]);await page.locator('#device').waitFor();await close(page,'device')
  const line=await plot(page,4,1);await look(page,line[0]+1,line[1])
  assert.ok(line[0]<0&&line[1]<0,'在负坐标上 '+line)
  const a=await pixel(page,line,'cell'),b=await pixel(page,[line[0]+2,line[1]],'cell')
  await page.mouse.move(...a);assert.match(await page.locator('#coords').textContent(),new RegExp('^'+line[0]+', '+line[1]+'\\b'))
  await hold(page,'物品管道');await page.mouse.move(...a);await page.mouse.down();await page.mouse.move(...b,{steps:6});await page.mouse.up()
  const mid=[line[0]+1,line[1]];await until(async()=>(await inspect(page,mid))?.links===5,'负坐标铺好三格')
  await hold(page,'青铜扳手');if(await page.locator('#toolName').textContent()!=='改接')await page.keyboard.press('Tab')
  await click(page,mid);await page.locator('#disc').waitFor()
  const r=await page.locator('#disc').boundingBox();await page.mouse.click(r.x+r.width/2,r.y+r.height*.15)
  await until(async()=>(await inspect(page,mid)).links===21,'负坐标接上朝上的一面')
  await page.keyboard.press('Tab');assert.equal(await page.locator('#toolName').textContent(),'拆除')
  await click(page,mid);await until(async()=>!await inspect(page,mid),'负坐标拆掉')
  await rest(page)
  // 坐标填得不对说清楚；最远的那两头到得了。
  await page.click('#openMenu');await page.click('#openPlaces')
  for(const [x,y,text] of [['abc','1','坐标要写两个整数'],['9999999999','0','坐标太远，到不了'],['2147483648','0','坐标太远，到不了']]){await page.fill('#goX',x);await page.fill('#goY',y);await page.click('#goThere');await says(page,'message',text)}
  for(const [x,y] of [[-2147483648,0],[0,-2147483648],[2147483647,2147483647]]){
   if(!await page.locator('#places').isVisible()){if(!await page.locator('#menu').isVisible())await page.click('#openMenu');await page.click('#openPlaces')}
   await page.fill('#goX',String(x));await page.fill('#goY',String(y));await page.click('#goThere');await until(async()=>{const p=await page.evaluate(()=>wild.view.pose().slice(3,5));return Math.abs(p[0]-x)<2&&Math.abs(p[1]-y)<2},'到 '+[x,y])
  }
  await close(page,'places','menu')
  // 相隔 2²⁰ 格的两处格号一样：跳过去等装好，再按复位回来，画面里只剩出生点这一带的块。
  const near=()=>page.evaluate(()=>[...wild.view.chunks.blocks.values()].every(b=>Math.abs(b.x)<5e5)&&wild.view.chunks.blocks.size)
  await go(page,1048576,0);assert.equal(await near(),false)
  await page.click('#home');await settled(page)
  assert.ok(await near(),'远处的块都放掉了')
  // 取块的一侧也不再记着远处的：留着它们，以后释放时会把占着同一个格号的近处的块删掉。
  assert.deepEqual(await page.evaluate(()=>[...wild.stream.blocks.values()].filter(h=>Math.abs(h.x)>5e5||wild.view.chunks.block(h.x,h.y)?.x!==h.x).length),0)
  const [hx,hy]=await page.evaluate(()=>wild.view.pose().slice(3,5));assert.ok(Math.abs(hx)<1&&Math.abs(hy)<1)
  assert.ok(await nearest(page,'树')||await nearest(page,'杉树'),'出生点还是原来的样子')
  // 记在别的层上的地点，跳过去也换到那一层。
  await page.keyboard.press('e');const floor=await page.evaluate(()=>wild.view.state.layer);assert.ok(floor>0)
  await page.click('#openMenu');await page.click('#openPlaces');await page.fill('#placeName','楼上');await page.click('#addPlace');await page.getByRole('button',{name:'去 楼上'}).waitFor()
  await page.click('#goHome');assert.equal(await page.evaluate(()=>wild.view.state.layer),0);await page.getByRole('button',{name:'去 楼上'}).click();assert.equal(await page.evaluate(()=>wild.view.state.layer),floor)
  // 地点跟着世界存：重开还在；忘掉就没有了。
  await page.reload();await settled(page);await close(page,'quest','mint')
  await page.click('#openMenu');await page.click('#openPlaces')
  await page.getByRole('button',{name:'去 东边的炉子'}).waitFor();await page.getByRole('button',{name:'忘掉 东边的炉子'}).click()
  await page.getByRole('button',{name:'去 东边的炉子'}).waitFor({state:'detached'})
  await context.close()
 },
 // 没装入的地方不能建也不能拆；换层、开关上层时重新订阅那几层的运转。
 async 没载入的地方(){
  const context=await fresh(),page=await open(context)
  await create(page,'雾里','沙盒')
  const at=await plot(page,3,3);await look(page,...at);await take(page,'水井');await click(page,at,'cell');await until(()=>inspect(page,at),'放下水井')
  await page.evaluate(()=>{const c=wild.remote.call;window.ops=[];wild.remote.call=(op,a,o)=>{ops.push(op);return c(op,a,o)}})
  // 画面的数据先不来，跳到没去过的地方：点了只说还没准备好，什么都没建。
  const away=async(x,y)=>{await page.evaluate(([x,y])=>{wild.remote.sight(false);wild.view.go(x,y);document.getElementById('message').textContent=''},[x,y]);await page.mouse.click(640,360);await says(page,'message','地形还没准备好')}
  await away(70000,70000)
  // 拆也一样。
  await page.keyboard.press('Tab');assert.equal(await page.locator('#toolName').textContent(),'破坏');await away(-70000,70000)
  assert.equal(await page.evaluate(()=>ops.includes('command')),false,'没有发给核心')
  await page.evaluate(()=>wild.remote.sight(true));await page.keyboard.press('Escape');await settled(page)
  assert.equal((await player(page)).built['base:well'],1)
  // 镜头不动，换层和显示上层都马上重新订阅。
  await page.evaluate(()=>{const v=wild.remote.view;window.asked=[];wild.remote.view=c=>{asked.push(...c);return v(c)}})
  for(const key of ['e','v']){
   await page.evaluate(()=>{asked.length=0});await page.keyboard.press(key)
   await until(()=>page.evaluate(()=>asked.some(c=>c.op==='watch')),'按 '+key+' 重新订阅')
  }
  await context.close()
 },
 // 后面阶段的机器每类摆一台：放得下、面板打得开、能开端口和舱室窗口，土高炉炼得出钢。
 async 后期机器(){
  const context=await fresh(),page=await open(context)
  await create(page,'钢铁','创造');await close(page,'quest')
  // [名字, 端口按钮, 有没有停机按钮]
  const list=[['采矿机','舱室',true],['制砖机','舱室',true],['组装机','舱室',true],['净水机','舱室',true],['粉碎机','舱室',true],
   ['发电机','',false],['储能站','',false],['铜板仓','六面端口',false],['清水箱','六面端口',false],['青铜箱','六面端口',false],
   ['蒸汽熔炉','六面端口',true],['合金炉','六面端口',true],['蒸汽锻锤','六面端口',true],['研磨机','六面端口',true],['焦炉','六面端口',true],['土高炉','六面端口',true]]
  await mint(page,...list.map(l=>l[0]),'输入总线','铁锭','焦炭')
  const at={}
  for(const [name,ports,stop] of list){
   const spot=at[name]=await plot(page,4,4);assert.ok(spot,'有地方放'+name)
   await look(page,spot[0]+1,spot[1]+1);await put(page,name,spot);await rest(page);await click(page,spot)
   await page.locator('#device').waitFor();assert.equal(await page.locator('#title').textContent(),name)
   assert.ok((await page.locator('#state').textContent()).length,name+'有状态')
   assert.equal(await page.locator('#ports').isVisible()?await page.locator('#ports').textContent():'',ports,name);assert.equal(await page.locator('#stop').isVisible(),stop,name)
   if(ports){await page.click('#ports');await page.locator('#config').waitFor();assert.ok(await page.locator('#face option').count(),name+'的面列得出来');await page.keyboard.press('Escape');await page.locator('#config').waitFor({state:'hidden'})}
   await close(page,'device')
  }
  // 制砖机有一面空舱位：拿着输入总线点泛绿光的面装上，再从窗口里拆掉、装回去。
  const kiln=at['制砖机'],third=async()=>(await inspect(page,kiln)).sockets[2].hatch??null
  await look(page,kiln[0]+1,kiln[1]+1);assert.equal(await third(),null);await hold(page,'输入总线')
  const face=await until(()=>page.evaluate(()=>{const map=document.getElementById('map');for(let y=100;y<620;y+=4)for(let x=300;x<980;x+=4)if(document.elementFromPoint(x,y)===map&&wild.view.socketAt(x,y))return [x,y]}),'有泛绿光的面')
  await page.mouse.click(...face);await until(async()=>await third()==='base:item_in','装上输入总线');await rest(page);await click(page,kiln)
  // 拆舱室要拿着扳手，没有就说。
  await page.click('#ports');await page.locator('#face').selectOption({index:2});await page.locator('#hatch').selectOption('');await page.click('#apply');await says(page,'message','没有对的工具')
  await close(page,'device');await mint(page,'青铜扳手');await hold(page,'青铜扳手');if(await page.locator('#toolName').textContent()!=='改接')await page.keyboard.press('Tab')
  await click(page,kiln)
  for(const id of ['','base:item_in']){
   await page.click('#ports');await page.locator('#face').selectOption({index:2});await page.locator('#hatch').selectOption(id);await page.click('#apply')
   await until(async()=>(await third()??'')===id,'从窗口换成 '+id);await page.locator('#config').waitFor({state:'hidden'});await sleep(400) // 面板上的那份晚一点才到
  }
  await rest(page);await close(page,'device')
  // 青铜箱：改一面端口。
  const chest=at['青铜箱'];await look(page,...chest);await click(page,chest);await page.click('#ports')
  await page.locator('#face').selectOption({index:0});await page.locator('#mode').selectOption('2');await page.fill('#rate','5');await page.click('#apply')
  await until(async()=>(await inspect(page,chest)).ports.some(p=>p.mode===2&&p.rate===5),'改好一面端口');await close(page,'config','device')
  // 土高炉：放料、炼钢、本批后停机、取出来。
  const blast=at['土高炉'];await speed(page,20);await look(page,blast[0]+1,blast[1]+1);await feed(page,blast,'铁锭');await page.locator('#inventory button[aria-label="从库存放入 焦炭"]').click()
  await until(async()=>(await inspect(page,blast)).slots['base:steel_ingot'].stock>=1,'炼出钢锭',60000)
  await page.click('#stop');await until(async()=>(await inspect(page,blast)).stopped,'本批后停机')
  await page.locator('#inventory button[aria-label="取出到库存 钢锭"]').click();await until(async()=>await stock(page,'steel_ingot')>=1,'取出钢锭')
  await shot(page,'后期机器');await context.close()
 },
 // 要交付的任务、排队和取消、暂停和倍速。现在的数据包里没有要交付的任务，借第一个改一下。
 async 任务和合成(){
  const context=await fresh()
  await context.route(/mods\/base\.json/,async route=>{const r=await route.fetch(),p=await r.json();p.quests[0].deliver=true;await route.fulfill({response:r,json:p})})
  const page=await open(context);await create(page,'跑腿','创造')
  await close(page,'mint')
  const board=async()=>{if(!await page.locator('#quest').isVisible())await page.click('#task')}
  await board()
  const give=page.locator('#questList button',{hasText:'交付'}).first();assert.equal(await give.isDisabled(),true,'没攒够交不了')
  await close(page,'quest');await mint(page,'原木','工作台','燧石','石料');await board()
  const had=await stock(page,'log'),done=(await player(page)).quests.length;await give.click()
  await until(async()=>(await player(page)).quests.length>done,'交付了');assert.ok(await stock(page,'log')<had,'交出去的从库存里扣')
  await close(page,'quest')
  const at=await plot(page,3,2);await look(page,...at);await put(page,'工作台',at);await rest(page)
  await until(async()=>(await player(page)).built['base:bench'],'数到工作台')
  // 暂停着排三份，第一份做完以后再去点它原来的按钮：只说已经做完了，不会取消别的。
  await page.click('#pause');await until(async()=>(await page.locator('#pause').textContent())==='继续','暂停了')
  await page.click('#make')
  const queue=async()=>(await player(page)).queue
  for(const name of ['燧石研钵','燧石镐','燧石斧']){const n=(await queue()).length;await page.locator('#craftList button[aria-label="合成 '+name+'"]').click();await until(async()=>(await queue()).length>n,'排上'+name)}
  const before=await queue();assert.ok(before.length>=3)
  await page.evaluate(()=>{window.late=document.querySelector('#queue button').onclick})
  await page.click('#pause')
  await until(async()=>!(await queue()).some(o=>o.id===before[0].id),'第一份做完了',60000)
  await page.click('#pause');await until(async()=>(await page.locator('#pause').textContent())==='继续','又暂停了')
  const left=await queue();assert.ok(left.length);await page.evaluate(()=>late());await says(page,'message','已经做完或者取消了')
  assert.deepEqual((await queue()).map(o=>o.id),left.map(o=>o.id),'别的订单都在')
  // 取消还在排的最后一份：只少它。
  const gone=left.at(-1);await page.locator('#queue button').last().click()
  await until(async()=>!(await queue()).some(o=>o.id===gone.id),'取消了最后一份');assert.deepEqual((await queue()).map(o=>o.id),left.slice(0,-1).map(o=>o.id))
  // 暂停着也能换倍速，换了不会自己走起来；按钮照 Worker 说的写。
  await page.click('#speed');await page.locator('#speed').filter({hasText:'5×'}).waitFor()
  assert.deepEqual([(await state(page)).speed,(await state(page)).pace,await page.locator('#pause').textContent()],[0,5,'继续'])
  await page.click('#pause');await until(async()=>(await state(page)).speed===5,'按 5 倍接着走');assert.equal(await page.locator('#pause').textContent(),'暂停')
  await context.close()
 },
 // 沙盒：从建筑里拿，随便摆，圆盘改连接，撤销。
 async 沙盒(){
  const context=await fresh(),page=await open(context)
  await create(page,'积木','沙盒')
  const pickUp=async name=>{await page.click('#make');await page.locator('#craftList button[aria-label*="'+name+'"]').first().click();await close(page,'craft')}
  const [x,y]=await plot(page,6,3);await look(page,x+2,y+1)
  await pickUp('水井');await click(page,[x,y],'cell');await until(()=>inspect(page,[x,y]),'放下水井')
  await pickUp('流体管道')
  const a=await pixel(page,[x+3,y+1],'cell'),b=await pixel(page,[x+5,y+1],'cell')
  await page.mouse.move(...a);await page.mouse.down();await page.mouse.move(...b,{steps:6});await page.mouse.up()
  await until(()=>inspect(page,[x+5,y+1]),'铺好三格')
  await page.locator('#census').filter({hasText:'1 台 · 管 3 格'}).waitFor()
  const mid=[x+4,y+1],was=(await inspect(page,mid)).links
  await page.keyboard.press('Escape')
  await click(page,mid);await page.locator('#disc').waitFor()
  // 圆盘最上面那个扇区是朝上的连接。
  const r=await page.locator('#disc').boundingBox();await page.mouse.click(r.x+r.width/2,r.y+r.height*.15)
  await until(async()=>(await inspect(page,mid)).links===(was|16),'接上朝上的一面')
  await page.keyboard.press('Escape')
  for(const left of [was,null]){
   await page.keyboard.press('Control+z')
   await until(async()=>((await inspect(page,mid))?.links??null)===left,'撤销到 '+left)
  }
  assert.ok(await inspect(page,[x,y]),'只撤销了管道')
  await context.close()
 },
 // 竖着的两种高度，再加横着拿。
 手机:()=>phone(360,780,3),
 小手机:()=>phone(360,640,2),
 横着拿:()=>phone(780,360,2),
 // 触屏的几种手势。
 async 触屏手势(){
  const context=await fresh({viewport:{width:360,height:780},deviceScaleFactor:2,hasTouch:true,isMobile:true}),page=await open(context)
  await create(page,'指头','沙盒')
  const cdp=await context.newCDPSession(page),touch=(type,...points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([x,y],id)=>({x,y,id}))})
  // 单指从一处划到另一处，中途多停一下看看画面。
  const swipe=async([ax,ay],[bx,by],during)=>{
   await touch('touchStart',[ax,ay]);for(let k=1;k<=8;k++)await touch('touchMove',[ax+(bx-ax)*k/8,ay+(by-ay)*k/8])
   await during?.();await touch('touchEnd')
  }
  const eye=()=>page.evaluate(()=>wild.view.pose().slice(3,5))
  // 空着手单指划是挪镜头，拖动盘按住也是。
  const was=await eye();await swipe([180,300],[100,300]);const then=await eye();assert.ok(Math.hypot(then[0]-was[0],then[1]-was[1])>1,'单指挪镜头')
  const pad=await page.locator('#gesture').boundingBox(),mid=[pad.x+pad.width/2,pad.y+pad.height/2]
  await swipe(mid,[mid[0]+18,mid[1]],()=>sleep(400));const pushed=await eye();assert.ok(Math.hypot(pushed[0]-then[0],pushed[1]-then[1])>.5,'拖动盘挪镜头');await sleep(200);assert.deepEqual(await eye(),await eye(),'松手就停')
  // 拿着管道单指划是铺管，拖动盘照样挪镜头。
  const [x,y]=await plot(page,4,1);await look(page,x+1,y,.4)
  await page.locator('#make').tap();await page.locator('#craftList button[aria-label*="流体管道"]').first().tap()
  // 触屏点一下建筑只出说明，拿起来要再按说明里的按钮。
  const pick=page.locator('#tip button').first();if(await page.locator('#tip').isVisible()&&await pick.count())await pick.tap()
  await close(page,'craft');await settled(page)
  await swipe(await pixel(page,[x,y],'cell'),await pixel(page,[x+2,y],'cell'))
  await until(()=>inspect(page,[x+2,y]),'单指铺好三格')
  const here=await eye();await swipe(mid,[mid[0]+18,mid[1]],()=>sleep(300));assert.notDeepEqual(await eye(),here,'拿着管道也能挪镜头')
  // 放下管道，点一下选中，再点一下出圆盘。
  await look(page,x+1,y,.4);for(let n=0;n<3&&await page.locator('#toolName').textContent()!=='修改';n++)await page.locator('#tool').tap()
  const p=await pixel(page,[x+1,y]);for(let n=0;n<2&&!await page.locator('#disc').isVisible();n++){await page.touchscreen.tap(...p);await sleep(300)}
  await page.locator('#disc').waitFor()
  // 提示条不盖住拖动盘和换层，点得到。
  await page.evaluate(()=>wild.keep.state({...wild.keep.now,unsaved:true,error:'abort'}));await page.locator('#notice').waitFor()
  for(const [w,h] of [[360,780],[360,640],[780,360]]){
   await page.setViewportSize({width:w,height:h});await sleep(200)
   const hit=await page.evaluate(()=>{const n=document.getElementById('notice').getBoundingClientRect();return ['gesture','levels','pause','make','openMenu','mark'].filter(id=>{const e=document.getElementById(id),r=e?.getBoundingClientRect();return r?.width&&r.left<n.right&&r.right>n.left&&r.top<n.bottom&&r.bottom>n.top})})
   assert.deepEqual(hit,[],`${w}×${h} 提示条盖住了`)
  }
  await shot(page,'手机提示条');await context.close()
 },
 async 试验页(){
  // 画面试验页的面板也不出屏。
  const context=await fresh({viewport:{width:360,height:780},deviceScaleFactor:3,hasTouch:true,isMobile:true}),page=await open(context,'open')
  await page.locator('#revision').filter({hasText:'试验页就绪'}).waitFor({state:'attached'})
  const out=await page.evaluate(()=>[document.getElementById('trial'),...document.querySelectorAll('#trial *')].map(e=>[e,e.getBoundingClientRect(),document.getElementById('trial').getBoundingClientRect()]).filter(([,r,box])=>r.width&&(r.left<box.left||r.right>Math.min(box.right,innerWidth)+.5)).map(([e,r])=>(e.id||e.tagName)+' '+Math.round(r.right)))
  assert.deepEqual(out,[],'试验页面板出屏了');await shot(page,'手机试验页')
  await context.close()
 },
}
