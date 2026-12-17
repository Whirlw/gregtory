// 试玩测试里存档的那一半：恢复点、导入导出、坏掉的存档、两个窗口、藏到后台、离开、存不上、崩溃、旧游戏的进度。由 open-play.js 跑。
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {peek,unpack} from '../src/runtime/file.js'
import {Disk} from '../src/runtime/store/memory.js'
import {canonical,decode,encode,stampHead,toSeq} from '../src/runtime/store/codec.js'
import {Air,join} from './store-kit.js'
import {DB,opened,stop} from './store-window.js'
import {OUT,answer,card,click,close,create,feed,fresh,gather,hide,inspect,keep,leave,look,mint,nearest,now,open,player,plot,put,rest,says,settled,shot,sleep,speed,state,stock,take,until,well} from './open-play-kit.js'
const label=page=>page.locator('#mark').getAttribute('aria-label')
const download=async(page,what,name)=>{const p=page.waitForEvent('download');await what();const f=await p,path=OUT+name+'.gregtory';await f.saveAs(path);return {path,name:f.suggestedFilename()}}
const point=(page,name)=>page.locator('#pointList .world').filter({hasText:name})
const marked=async(page,name)=>{await page.fill('#pointName',name);await page.click('#addPoint');await point(page,name).waitFor()}
// 现成的世界装进页面的库里：在 node 的内存盘上做好，一行一行搬过去。make 把它弄成要测的样子。
async function plant(page,world,text,make){
 const disk=new Disk(),s=opened(disk,new Air()),lines=text.split('\n').slice(0,-1),tick=JSON.parse(lines.at(-1))[2].tick
 await s.plant(world,{tick,count:String(lines.length),chunks:()=>[encode(text)],label:{name:world,places:[]}})
 await s.open(world,{write:true})
 // 再存一批：改几条记录，world 记录照例跟着。
 const commit=(changes,request)=>{
  const w={...JSON.parse(lines.at(-1))[2],id:world},rows=[...Object.entries(changes),['world',w]].sort(([a],[b])=>a<b?-1:1)
  return s.commit({request,tick,count:String(rows.length),chunks:()=>[encode(rows.map(([k,v],i)=>canonical([k,['2',String(+request*10+i)],v])+'\n').join(''))]})
 }
 await make({s,commit,records:new Map(lines.map(l=>{const [k,,v]=JSON.parse(l);return [k,v]}))})
 await s.release()
 return {disk,async put(){
  const rows=Object.entries(disk.dump(DB)).flatMap(([store,list])=>list.map(([k,v])=>[store,k,v.payload?{...v,payload:[...new Uint8Array(v.payload)]}:v]))
  stop(s)
  await page.evaluate(([db,rows])=>new Promise((ok,no)=>{
   const q=indexedDB.open(db)
   q.onerror=()=>no(q.error)
   q.onsuccess=()=>{
    const t=q.result.transaction([...q.result.objectStoreNames],'readwrite')
    for(const [store,k,v] of rows)t.objectStore(store).put(v.payload?{...v,payload:new Uint8Array(v.payload).buffer}:v,k)
    t.oncomplete=()=>{q.result.close();ok()};t.onerror=()=>no(t.error)
   }
  }),[DB,rows])
 }}
}
const inside=async path=>{const file=new Blob([await readFile(path)]),parts=[];for await(const b of unpack(file,await peek(file)))parts.push(b);return decode(join(parts))}
const taker=text=>JSON.parse(text.split('\n').find(l=>l.startsWith('["player"')))[2]
export default {
 // 恢复点：留、同名先问、换成现在、导出、删，从它开新世界；列表没读到之前不让留。
 async 恢复点(){
  const context=await fresh(),page=await open(context)
  await create(page,'分岔','普通');await close(page,'quest');await speed(page,20)
  await gather(page,['树','杉树'],'log',2)
  // 读列表读得慢的时候按不动，读到了才行：不然同名的会不声不响地换掉。
  await page.evaluate(()=>{const c=wild.remote.call;window.calls=[];window.gate=new Promise(go=>window.lift=go);wild.remote.call=async(op,a,o)=>{calls.push([op,a]);if(op==='about')await window.gate;return c(op,a,o)}})
  await page.click('#mark');await page.locator('#keep').waitFor()
  assert.equal(await page.locator('#addPoint').isDisabled(),true,'还没读到列表');await page.evaluate(()=>lift())
  await page.locator('#addPoint:enabled').waitFor()
  await marked(page,'两根原木');await shot(page,'存档窗口')
  await page.click('#keepNow');await says(page,'message','已保存')
  assert.match(await page.locator('#keepState').textContent(),/游戏时间 \d\d:\d\d/)
  // 不写名字的挑第一个没用过的号。
  await page.click('#addPoint');await point(page,'恢复点 1').waitFor();await page.locator('#addPoint:enabled').click();await point(page,'恢复点 2').waitFor()
  await point(page,'恢复点 1').getByRole('button',{name:'删除'}).click();await answer(page,'取消');assert.equal(await page.locator('#pointList .world').count(),3,'取消就不删')
  await point(page,'恢复点 1').getByRole('button',{name:'删除'}).click();await answer(page,'删除');await until(async()=>await page.locator('#pointList .world').count()===2,'删掉了')
  await page.locator('#addPoint:enabled').click();await point(page,'恢复点 1').waitFor();assert.equal(await page.locator('#ask').isVisible(),false,'空着的号不用问')
  const marks=()=>page.evaluate(()=>calls.filter(([op])=>op==='mark').length)
  // 留好了，列表却没读回来：不知道有哪些就不让再留，重新打开窗口读到了才行。
  await page.evaluate(()=>{const c=wild.remote.call;window.deaf=true;wild.remote.call=async(op,a,o)=>{if(op==='about'&&window.deaf)throw Object.assign(Error('x'),{code:'abort'});return c(op,a,o)}})
  await page.click('#addPoint');await says(page,'message','恢复点 3');await sleep(200);assert.equal(await page.locator('#addPoint').isDisabled(),true,'列表不作数了')
  await page.evaluate(()=>{window.deaf=false});await close(page,'keep');await keep(page);await point(page,'恢复点 3').getByRole('button',{name:'删除'}).click();await answer(page,'删除');await until(async()=>await page.locator('#pointList .world').count()===3,'又列出来了');await page.locator('#addPoint:enabled').waitFor()
  await close(page,'keep');await gather(page,['树','杉树'],'log',4);await keep(page);await page.locator('#addPoint:enabled').waitFor()
  const had=await marks();await page.fill('#pointName','两根原木');await page.click('#addPoint');await says(page,'askTitle','两根原木');await answer(page,'取消')
  assert.equal(await marks(),had,'没答应就不换')
  const out=await download(page,()=>point(page,'两根原木').getByRole('button',{name:'导出'}).click(),'两根原木')
  assert.equal(taker(await inside(out.path)).stock['base:log'],'2','导出的是那一刻')
  await says(page,'keepNote','上次导出是刚刚')
  await point(page,'恢复点 2').getByRole('button',{name:'换成现在'}).click();await answer(page,'换掉');await until(async()=>await marks()===had+1,'换成现在');await page.locator('#addPoint:enabled').waitFor()
  // 开新世界：先留在这里，再从另一个过去。
  const branch=async(from,name,go)=>{await point(page,from).getByRole('button',{name:'从这里开新世界'}).click();await page.locator('#ask input').fill(name);await answer(page,'开新世界');await says(page,'askTitle','新世界开好了');await answer(page,go)}
  await branch('恢复点 2','四根','留在这里');assert.equal(await page.locator('#place').textContent(),'分岔')
  await page.locator('#addPoint:enabled').waitFor();await branch('两根原木','岔路','现在过去')
  await page.waitForFunction(()=>window.wild&&document.getElementById('place').textContent==='岔路');await settled(page)
  assert.equal(await stock(page,'log'),2,'新世界从恢复点那一刻接着走')
  await leave(page);await card(page,'分岔').filter({hasText:'3 个恢复点'}).filter({hasText:/KB|MB/}).waitFor();await shot(page,'世界列表')
  await card(page,'四根').getByRole('button',{name:'打开'}).click();await settled(page);assert.equal(await stock(page,'log'),4,'换过的恢复点是后来那一刻')
  await context.close()
 },
 // 世界列表：改名、导出、删除、导入。名字和地点跟着世界走，不在本机设置里。
 async 世界列表(){
  const context=await fresh(),page=await open(context),cards=()=>page.locator('.world').count()
  await create(page,'老家','普通','7');await close(page,'quest');await speed(page,20);await gather(page,['树','杉树'],'log',1)
  await page.click('#openMenu');await page.click('#openPlaces');await page.fill('#placeName','树下');await page.click('#addPlace');await page.getByRole('button',{name:'去 树下'}).waitFor();await close(page,'places')
  await leave(page)
  await card(page,'老家').getByRole('button',{name:'改名'}).click();await page.locator('#ask input').fill('新家');await answer(page,'好');await card(page,'新家').waitFor()
  await page.evaluate(()=>localStorage.clear());await page.reload();await card(page,'新家').waitFor()
  await says(page,'worldsRoom',/这个网站一共占了 .*[KMG]B/)
  const out=await download(page,()=>card(page,'新家').getByRole('button',{name:'导出'}).click(),'新家');assert.match(out.name,/^新家 \d{8}-\d{4}\.gregtory$/);assert.match(await inside(out.path),/"seed":"7"/,'种子是填的那个')
  // 原来的还在，导进来是另一个，名字和地点都在文件里。
  await page.setInputFiles('#worldFile',out.path);await until(async()=>await cards()===2,'多出一个');assert.equal(await card(page,'新家').count(),2)
  // 截断的、不是世界文件的，说得清楚，什么都不留。
  const bytes=await readFile(out.path)
  for(const [buffer,text] of [[bytes.subarray(0,bytes.length>>1),'文件不完整或者损坏了'],[Buffer.from('x'.repeat(500)),'不是导出的世界文件']]){
   await page.setInputFiles('#worldFile',{name:'x.gregtory',mimeType:'',buffer});await says(page,'worldsState',text);assert.equal(await cards(),2)
  }
  await card(page,'新家').first().getByRole('button',{name:'删除'}).click();await page.locator('#ask').filter({hasText:'不能恢复'}).waitFor();await shot(page,'删除确认')
  await answer(page,'取消');assert.equal(await cards(),2,'取消就不删')
  await card(page,'新家').last().getByRole('button',{name:'删除'}).click();await answer(page,'删除');await until(async()=>await cards()===1,'删掉一个')
  // 挑好以后这张列表就作废：打开的途中再点别的不算数。
  await page.evaluate(async()=>{const b=[...document.querySelectorAll('.world button')],by=t=>b.find(x=>x.textContent===t);const [a,c,d]=['打开','删除','改名'].map(by);a.click();await new Promise(f=>setTimeout(f));c.click();d.click()})
  await settled(page);assert.equal(await page.locator('#ask').isVisible(),false,'打开的途中不响应别的')
  assert.deepEqual([await stock(page,'log'),await page.locator('#place').textContent()],[1,'新家'],'还是导出那一刻的样子')
  await page.click('#openMenu');await page.click('#openPlaces');await page.getByRole('button',{name:'去 树下'}).waitFor()
  await context.close()
 },
 // 存档坏了：说清楚能救回多少、先导出一份，再开副本接着玩，原来那份还在。
 async 存档损坏(){
  const context=await fresh(),page=await open(context)
  await create(page,'摔坏了','普通');await close(page,'quest')
  await speed(page,20);await gather(page,['树','杉树'],'log',2);await leave(page)
  // 把最后一条日志改坏一个字节。
  const n=await page.evaluate(()=>new Promise((ok,no)=>{
   const q=indexedDB.open('factory.open')
   q.onerror=()=>no(q.error)
   q.onsuccess=()=>{
    const t=q.result.transaction('journal','readwrite'),s=t.objectStore('journal'),keys=s.getAllKeys()
    keys.onsuccess=()=>{const key=keys.result.at(-1),g=s.get(key);g.onsuccess=()=>{const v=g.result;v.digest='0'.repeat(32);s.put(v,key)}}
    t.oncomplete=()=>{q.result.close();ok(keys.result.length)}
   }
  }))
  assert.ok(n>1,'有几条日志可坏 '+n)
  await card(page,'摔坏了').getByRole('button',{name:'打开'}).click()
  await says(page,'ask','存档有损坏');assert.match(await page.locator('#askBody').textContent(),/能救回到游戏时间 \d\d:\d\d，.*最后存到游戏时间 \d\d:\d\d/);await shot(page,'存档损坏')
  const out=await download(page,()=>answer(page,'导出'),'救回来的');await says(page,'askBody','已导出能读出来的部分，后面坏掉的不在文件里')
  assert.ok((await inside(out.path)).length>100)
  await answer(page,'开恢复副本')
  await settled(page);assert.equal(await page.locator('#place').textContent(),'摔坏了（恢复）')
  assert.ok((await player(page)).stock['base:log']>=1||(await state(page)).tick>0,'副本里有坏掉之前的进度')
  await leave(page);assert.equal(await page.locator('.world').count(),2,'原来那份还在')
  await context.close()
 },
 // 几种难办的存档：有规则不认的记录、两份头对不上、上次的导出没做完。
 async 难办的存档(){
  const context=await fresh(),page=await open(context)
  await create(page,'底子','创造');await close(page,'quest')
  const at=await plot(page,3,3);await look(page,...at);await mint(page,'石炉')
  await put(page,'石炉',at);await leave(page)
  const text=await inside((await download(page,()=>card(page,'底子').getByRole('button',{name:'导出'}).click(),'底子')).path)
  const some=(records,log)=>{const p=records.get('player');return {...p,seen:[...new Set([...p.seen,'base:log'])].sort(),stock:{...p.stock,'base:log':String(log)}}}
  const rules=await plant(page,'认不出',text,async({commit,records})=>{
   await commit({player:some(records,5)},'1')
   const key=[...records.keys()].find(k=>k.startsWith('machine/'));await commit({[key]:{...records.get(key),rot:9}},'2')
  })
  await rules.put()
  const heads=await plant(page,'两份头',text,async({commit,records})=>{await commit({player:some(records,5)},'1');await commit({player:some(records,7)},'2')})
  // 两次提交的 Tick 一样，光写时间分不出是哪一份。
  const [first,last]=heads.disk.dump(DB).journal.map(([,v])=>v)
  heads.disk.damage(DB,'heads',['两份头',0],h=>stampHead({...h,seq:toSeq(1),batch:first.batch,digest:first.digest}));assert.equal(first.digest,last.prevHash)
  await heads.put()
  // 没做完的导出留满了 8 个，照样能导出。
  const left=await plant(page,'半截导出',text,async({s})=>{for(let n=0;n<8;n++)await s.pin()});await left.put()
  // 现在的两份快照都坏了：一个还有恢复点，一个连恢复点也坏了。
  for(const [name,all] of [['只剩恢复点',false],['什么都没剩',true]]){
   const w=await plant(page,name,text,async({s,commit,records})=>{await commit({player:some(records,5)},'1');await s.bookmark('还好的');await commit({player:some(records,7)},'2');await s.compact();await commit({player:some(records,8)},'3');await s.compact()})
   const h=w.disk.dump(DB).heads.find(([k])=>k[0]===name&&!k[1])[1]
   for(const [a,b] of [h.root,h.previous,...all?[h.bookmarks['还好的'].root]:[]])w.disk.damage(DB,'blobs',[name,a,b])
   await w.put()
  }
  await page.reload();await card(page,'两份头').filter({hasText:'存档有损坏'}).waitFor()
  await card(page,'认不出').getByRole('button',{name:'打开'}).click();await says(page,'askBody','能救回到');await answer(page,'开恢复副本')
  await settled(page);assert.deepEqual([await page.locator('#place').textContent(),await stock(page,'log')],['认不出（恢复）',5],'退到规则认得的最后一次')
  assert.ok(await inspect(page,at));await leave(page)
  for(const [n,log] of [[0,5],[1,7]]){
   await card(page,'两份头').getByRole('button',{name:'打开'}).click();await says(page,'askBody','几份记录对不上')
   const ways=page.locator('#askButtons button').filter({hasText:/^第 \d 份/});assert.equal(await ways.count(),2);assert.notEqual(await ways.nth(0).textContent(),await ways.nth(1).textContent())
   const times=+(await ways.nth(n).textContent()).match(/存过 (\d+) 次/)[1];await ways.nth(n).click();await settled(page);assert.ok(times>0)
   const other=log===5?7:5;assert.ok([log,other].includes(await stock(page,'log')));heads['seen'+n]=[times,await stock(page,'log')];await leave(page)
  }
  // 存得多的那份是后来的。
  const [a,b]=[heads.seen0,heads.seen1].sort((p,q)=>p[0]-q[0]);assert.ok(a[0]<b[0]);assert.deepEqual([a[1],b[1]],[5,7],'选的是哪份就开哪份')
  // 打开走的路上就坏了，不一定在列表里先标出来；坏了的原来那份一直在。
  await card(page,'只剩恢复点').getByRole('button',{name:'打开'}).click();await says(page,'askBody','这些恢复点还是好的');await page.locator('#askButtons button').filter({hasText:'还好的（'}).click()
  await settled(page);assert.equal(await stock(page,'log'),5,'回到恢复点那一刻');await leave(page)
  await card(page,'什么都没剩').getByRole('button',{name:'打开'}).click();await says(page,'askBody','没有能救回来的部分');assert.equal(await page.locator('#askButtons button').count(),1);await answer(page,'先放着');await card(page,'什么都没剩').waitFor()
  await card(page,'半截导出').getByRole('button',{name:'打开'}).click();await settled(page);await close(page,'quest','mint');await keep(page)
  const jobs=page.locator('#pointList .world').filter({hasText:'有一次导出没有做完'});await until(async()=>await jobs.count()===8,'列出没做完的导出')
  assert.ok(await download(page,()=>page.click('#keepOut'),'导出没做完的也能导出'));await says(page,'message','已导出');await page.locator('#addPoint:enabled').waitFor()
  for(let n=8;n--;){await jobs.first().getByRole('button',{name:'清掉'}).click();await until(async()=>await jobs.count()===n,'清掉一个');await page.locator('#addPoint:enabled').waitFor()}
  assert.deepEqual((await page.evaluate(()=>wild.remote.call('about'))).exports,[])
  // 内容包只改生产时间。取消不写，确认后能玩，旧文件也要确认。
  await leave(page);await page.route(/mods\/base\.json/,async route=>{const r=await route.fetch(),p=await r.json();p.recipes[0].duration_ticks++;await route.fulfill({response:r,json:p})})
  await page.reload()
  const old=card(page,'底子').filter({hasText:'需要升级'})
  await old.waitFor()
  const n=await page.locator('#worldList .world').count()
  assert.ok(n>5)
  await old.getByRole('button',{name:'打开'}).click()
  await says(page,'askBody','原世界和恢复点都保留')
  await says(page,'askBody','配方')
  await answer(page,'取消');await old.waitFor()
  assert.equal(await page.locator('#worldList .world').count(),n)
  await old.getByRole('button',{name:'打开'}).click();await answer(page,'升级副本')
  await settled(page);assert.ok(await inspect(page,at));await leave(page)
  await old.waitFor()
  assert.equal(await page.locator('#worldList .world').count(),n+1)
  await page.setInputFiles('#worldFile',OUT+'底子.gregtory');await says(page,'askBody','原文件留着不动')
  await answer(page,'升级副本');await says(page,'worldsState','已导入')
  await until(async()=>await page.locator('#worldList .world').count()===n+2,'导入的升级副本列在目录里')
  await context.close()
 },
 // 两个页面开同一个世界：后来的只读，接管以后先来的停下，没存上的那一段说得出来、导得出来。
 async 两个窗口(){
  const context=await fresh(),one=await open(context,'worlds=',{tag:'one'})
  await create(one,'共用','沙盒');await well(one);await until(async()=>await player(one).then(p=>p.built['base:well']),'放下第一口')
  // 水井灌满了就静止，存好以后不再有要写的。
  await until(async()=>{const s=await now(one);return s.still&&!s.unsaved},'静下来')
  const query=one.url().split('?')[1],two=await open(context,query);await settled(two)
  await two.locator('#notice').filter({hasText:'这里只能看'}).waitFor()
  assert.equal(await label(two),'存档：只能看')
  assert.equal((await state(one)).writing,true,'先开的照常')
  // 只能看的：改不动，暂停、倍速、存档的按钮都按不了；提示条收得起来，点标记再出来。
  await two.keyboard.press('Control+z');await says(two,'message','这里只能看')
  for(const id of ['pause','speed'])assert.equal(await two.locator('#'+id).isDisabled(),true,id)
  await two.locator('#notice').getByRole('button',{name:'收起'}).click();await two.locator('#notice').waitFor({state:'hidden'});await two.click('#mark');await two.locator('#notice').waitFor()
  if(!await two.locator('#keep').isVisible()){await two.click('#openMenu');await two.click('#openKeep')}
  await two.locator('#keepNote').filter({hasText:'。'}).waitFor()
  for(const id of ['keepNow','addPoint'])assert.equal(await two.locator('#'+id).isDisabled(),true,id)
  await close(two,'keep','menu')
  // 先开的那边刚做了事还没存上，这时被接管。
  await one.jam({full:true});await well(one);await until(async()=>(await state(one)).error==='quota','存不上')
  if(!await two.locator('#notice').isVisible())await two.click('#mark')
  await two.locator('#notice').getByRole('button',{name:'在这里接着玩'}).click();await two.locator('#askButtons .main').click()
  await two.waitForFunction(()=>window.wild?.keep?.now?.writing);await settled(two)
  await one.locator('#notice').filter({hasText:'另一个窗口里接着玩'}).filter({hasText:'最后一小段没有存上'}).waitFor()
  assert.deepEqual([(await state(one)).fault,(await state(one)).unsaved,await label(one)],['lost',true,'存档：已停下'])
  assert.equal(await one.locator('#pause').isDisabled(),true);await one.keyboard.press('Control+z');await says(one,'message','在另一个窗口里接着玩了')
  const built=async page=>(await player(page)).built['base:well']??0
  assert.deepEqual([await built(one),await built(two)],[2,1])
  const out=await download(one,()=>one.locator('#notice').getByRole('button',{name:'导出这里的'}).click(),'没存上的')
  assert.equal((await inside(out.path)).split('\n').filter(l=>l.startsWith('["machine/')).length,2,'导出的带着没存上的')
  await one.click('#openMenu');await one.click('#leave');await says(one,'ask','最后一小段没有存上');await answer(one,'先不走');assert.equal(await one.locator('#worlds').isVisible(),false)
  // 接过来的窗口真的能玩、能存。
  const seq=(await state(two)).saved.seq;await well(two);await until(async()=>{const s=await state(two);return s.saved.seq>seq&&!s.unsaved},'接着存');assert.equal(await built(two),2)
  // 别的窗口开着也能删，要再问一次；开着它的那个马上停下，哪怕它静止着、没有要写的。
  await until(async()=>{const s=await now(two);return s.still&&!s.unsaved},'静下来')
  const three=await open(context);await card(three,'共用').getByRole('button',{name:'删除'}).click();await answer(three,'删除');await says(three,'askTitle','别的窗口正开着它');await answer(three,'仍然删除')
  await says(three,'worldList','还没有世界');await until(async()=>(await state(two)).fault,'开着它的停下');await two.locator('#notice').waitFor()
  await context.close()
 },
 // 藏到后台：停住、存好；回来照原来的倍率接着走，不补。藏着的时候被接管，回来马上知道。
 async 藏到后台(){
  const context=await fresh(),page=await open(context)
  await create(page,'后台','创造');await close(page,'quest')
  await mint(page,'石炉','原木','铜矿');const at=await plot(page,3,3);await look(page,...at);await put(page,'石炉',at);await feed(page,at,'铜矿');await page.getByRole('button',{name:'从库存放入 原木'}).click();await close(page,'device')
  await speed(page,5);await sleep(500)
  // 一直在生产，说明就不能一直写着已保存：每一眼都和 Worker 说的对得上。
  const looks=await page.evaluate(async()=>{const out=[];for(let n=0;n<60;n++){out.push([document.getElementById('mark').getAttribute('aria-label'),wild.keep.now.unsaved]);await new Promise(f=>setTimeout(f,50))}return out})
  assert.ok(looks.every(([t,u])=>t===(u?'存档：正在保存':'存档：已保存')),JSON.stringify(looks));assert.ok(looks.some(([,u])=>u),'生产着总有没存的')
  await hide(page,true)
  const s=await until(async()=>{const s=await now(page);return s.asleep&&!s.unsaved&&s},'停住并且存好');assert.deepEqual([s.saved.tick,s.speed],[s.tick,5])
  await sleep(2500);assert.equal((await now(page)).tick,s.tick,'藏着的时候不走')
  const back=Date.now();await hide(page,false);await until(async()=>+(await now(page)).tick>+s.tick,'接着走')
  const gone=+(await now(page)).tick-+s.tick,most=(Date.now()-back)/50*5+10;assert.ok(gone<=most,`回来以后走了 ${gone} Tick，最多 ${most}`)
  assert.deepEqual([await page.locator('#speed').textContent(),await page.locator('#pause').textContent()],['5×','暂停'],'倍率不变')
  await hide(page,true);const at2=await until(async()=>{const s=await now(page);return s.asleep&&!s.unsaved&&s.tick},'又停住')
  // 接管的那一声也可能先到，所以只看回来以后：停下了，一 Tick 都没有多走。
  const two=await open(context,page.url().split('?')[1]);await settled(two);await two.locator('#notice').getByRole('button',{name:'在这里接着玩'}).click();await two.locator('#askButtons .main').click()
  await two.waitForFunction(()=>window.wild?.keep?.now?.writing)
  await hide(page,false);await page.locator('#notice').filter({hasText:'另一个窗口里接着玩'}).waitFor();assert.deepEqual([(await now(page)).tick,(await state(page)).unsaved],[at2,false])
  assert.doesNotMatch(await page.locator('#noticeText').textContent(),/没有存上|不确定/,'都存好了就不吓人')
  await context.close()
 },
 // 标记和离开：没存上的时候照实说；正在存最后一次时界面锁住，做过的都在。
 async 正在保存(){
  const context=await fresh(),page=await open(context,'worlds=',{tag:'slow'})
  await create(page,'慢盘','沙盒');await until(async()=>!(await state(page)).unsaved,'存好');await page.locator('#mark[aria-label="存档：已保存"]').waitFor()
  await page.jam({slow:true});const first=await well(page);await until(()=>inspect(page,first),'放下第一口')
  await until(async()=>(await state(page)).unsaved,'有没存的')
  assert.equal(await label(page),'存档：正在保存','说明马上就改')
  assert.match(await page.locator('#keepState').textContent(),/^有新的改动，正在保存，已存到游戏时间 \d\d:\d\d$/)
  await page.locator('#mark[data-kind=saving]').waitFor()
  await page.click('#openMenu');await page.click('#leave')
  assert.equal(await page.evaluate(()=>document.querySelector('main').inert),true,'界面锁住');await says(page,'notice','正在存好，准备离开')
  assert.equal(await page.evaluate(()=>wild.remote.call('command',{op:'undo'}).catch(e=>e.code??e.message)),'closing','这时做的事不收')
  await page.keyboard.press('Control+z');assert.equal(await page.locator('#worlds').isVisible(),false,'没存好就不走')
  await page.jam({slow:false});await card(page,'慢盘').waitFor()
  await card(page,'慢盘').getByRole('button',{name:'打开'}).click();await settled(page);assert.ok(await inspect(page,first),'离开之前做的都在')
  // 一直有东西没存上：说明跟着真实的状态走，不会一直说已保存。
  await page.jam({slow:true});await well(page);await until(async()=>(await state(page)).unsaved,'又有没存的');const seen=new Set
  for(let n=0;n<20;n++){seen.add(await label(page));await sleep(50)}
  assert.deepEqual([...seen],['存档：正在保存']);await page.jam({slow:false});await page.locator('#mark[aria-label="存档：已保存"][data-kind=saved]').waitFor()
  // 存不上，点了头不要：走得掉，没存上的不会在走的途中又存进去。
  await until(async()=>!(await state(page)).unsaved,'存好');await page.jam({full:true});const lost=await well(page);await until(async()=>(await state(page)).unsaved,'又有没存的')
  await page.click('#openMenu');await page.click('#leave');await says(page,'askTitle','还没有存上');await page.jam({full:false});await answer(page,'仍然离开')
  await card(page,'慢盘').getByRole('button',{name:'打开'}).click();await settled(page);assert.equal(await inspect(page,lost),null,'不要的没有存进去')
  await context.close()
 },
 // 磁盘满了：提示、停住、能从内存导出，离开和关页都先拦一下，腾出地方以后自动接着存。
 async 存不上(){
  const context=await fresh(),page=await open(context,'worlds=',{tag:'disk'})
  await create(page,'磁盘满','普通');await close(page,'quest')
  await page.jam({full:true})
  const at=await nearest(page,'杉树')??await nearest(page,'树');await look(page,at[0]+1,at[1]+1);await click(page,at)
  await says(page,'notice','空间不够');await shot(page,'存档提示')
  assert.match(await label(page),/没存上/,'没存上时标记不说已保存')
  // 知道存不上了就拦，不等它停住。
  assert.equal((await state(page)).level,'ok')
  const asked=page.waitForEvent('dialog'),closing=page.close({runBeforeUnload:true}),d=await asked;assert.equal(d.type(),'beforeunload');await d.dismiss();await closing;assert.equal(page.isClosed(),false)
  await page.click('#openMenu');await page.click('#leave');await says(page,'ask','空间不够');await says(page,'askBody','最近的改动还没有存上');await answer(page,'先不走')
  await until(()=>page.evaluate(()=>!document.querySelector('main').inert),'照样能玩');assert.equal(await page.locator('#worlds').isVisible(),false,'还在原处');await close(page,'menu')
  await says(page,'notice','工厂先停住了')
  assert.equal(await label(page),'存档：很久没存上')
  const {tick}=await now(page);await sleep(1000);assert.equal((await now(page)).tick,tick,'停住以后时间不走')
  await click(page,at);await says(page,'message','太久没有存上，工厂先停住了')
  const out=await download(page,()=>page.locator('#notice').getByRole('button',{name:'导出'}).click(),'磁盘满')
  const here=taker(await inside(out.path));assert.ok(here.picking||here.stock['base:log'],'导出的带着没存上的');assert.equal((await peek(new Blob([await readFile(out.path)]))).label.name,'磁盘满')
  await page.jam({full:false});await page.locator('#notice').getByRole('button',{name:'再试一次'}).click()
  await until(async()=>{const s=await state(page);return s.level==='ok'&&!s.error},'存上了')
  await page.locator('#notice').waitFor({state:'hidden'})
  await until(async()=>await stock(page,'log')===1,'接着采完')
  await leave(page);await page.setInputFiles('#worldFile',out.path);await until(async()=>await card(page,'磁盘满').count()===2,'导出的能导入')
  await card(page,'磁盘满').first().getByRole('button',{name:'打开'}).click();await settled(page);await until(async()=>await stock(page,'log')===1,'接着采那根')
  // 都存好了，关页不拦。
  await until(async()=>!(await state(page)).unsaved,'存好');await page.close({runBeforeUnload:true});await until(()=>page.isClosed(),'直接关掉',5000)
  await context.close()
 },
 // 模拟 Worker 倒下：玩着的时候说清楚丢了什么，重新打开回到上次保存；还没接上画面就倒下的回到列表，能再开。
 async 核心停下(){
  const context=await fresh(),page=await open(context,'worlds=',{tag:'boom'})
  await create(page,'崩过','沙盒');const at=await well(page);await until(async()=>await inspect(page,at)&&!(await state(page)).unsaved,'存好')
  await page.jam({slow:true});await well(page);await until(async()=>(await state(page)).unsaved,'有没存的');await page.jam({boom:true})
  await says(page,'notice','游戏核心出了错');await says(page,'noticeText','不确定存上没有')
  assert.doesNotMatch(await page.locator('#notice').textContent(),/导出/,'内存不能信了，不提导出');assert.equal(await label(page),'存档：已停下')
  await page.keyboard.press('Control+z');await says(page,'message','游戏核心出了错')
  await page.locator('#notice').getByRole('button',{name:'重新打开'}).click();await says(page,'ask','不确定存上没有');assert.equal(await page.locator('#askButtons').getByRole('button',{name:'导出'}).count(),0);await answer(page,'仍然离开')
  await page.waitForFunction(()=>window.wild?.keep?.now&&!wild.keep.now.fault);await settled(page);assert.ok(await inspect(page,at),'存好的都在')
  // 命令成了，紧接着取画面时倒下：一样要停下来说清楚，不能当没事。
  await page.jam({slow:false,trap:true});await now(page);await says(page,'notice','游戏核心出了错')
  const two=await open(context,'worlds=',{early:1});await card(two,'崩过').waitFor()
  await two.locator('#newName').fill('刚出生');await two.getByRole('button',{name:'沙盒',exact:true}).click();await two.getByRole('button',{name:'新建世界'}).click()
  await says(two,'worldsState','游戏核心出了错');assert.equal(await two.locator('#worlds').isVisible(),true)
  await card(two,'刚出生').getByRole('button',{name:'打开'}).click();await settled(two);assert.equal((await state(two)).writing,true)
  await context.close()
 },
 // 各种停下和存不上的说法，拿假的状态挨个看；提醒导出的那条按了以后再说，过几天再来。
 async 说法和提醒(){
  const context=await fresh(),page=await open(context)
  await create(page,'说法','沙盒');await until(async()=>!(await state(page)).unsaved,'存好')
  const real=await state(page),say=async s=>{await page.evaluate(s=>{wild.link.state(s);wild.keep.state(s)},{...real,...s});return await page.locator('#notice').isVisible()?page.locator('#notice').innerText():''}
  for(const [s,has,not] of [
   [{fault:'lost',unsaved:true,published:true},/另一个窗口里接着玩了.*最后一小段没有存上.*导出这里的/s],[{fault:'lost',unsaved:false,published:true},/另一个窗口里接着玩了/,/没有存上|导出这里的/],
   [{fault:'lost',unsaved:true,published:null},/不确定存上没有.*导出这里的/s],[{fault:'lost',unsaved:true},/正在查最后一小段/],
   [{fault:'damaged',unsaved:true,published:false},/有一部分坏了.*没有存上.*导出这里的.*找回存档/s],[{fault:'crash',unsaved:true,published:null},/重新打开会回到最近一次保存.*不确定/s,/导出/],
   [{fault:'history',unsaved:false,published:true},/对不上，要重新打开/],[{unsaved:true,error:'abort'},/还没有存上.*正在自动重试.*再试一次/s],[{unsaved:true,level:'late'},/还没有存上/],[{unsaved:true,error:'blocked'},/另一个旧窗口占着存档/],[{unsaved:true},/^$/]
  ]){const t=await say({published:undefined,...s});assert.match(t,has,JSON.stringify(s));if(not)assert.doesNotMatch(t,not,JSON.stringify(s))}
  // 存档对不上和没东西可撤销，在核心里是同一个词。
  await say({fault:'history',unsaved:false,published:true});await page.keyboard.press('Control+z');await says(page,'message','存档和这里记着的对不上');await say({})
  await page.keyboard.press('Control+z');await says(page,'message','没有可撤销的操作')
  // 两个确认撞在一起：一个答完再问下一个，谁都不丢。
  await page.evaluate(()=>{const c=wild.remote.call;wild.remote.call=async(op,a,o)=>{if(op==='backup')return {commits:2000,since:null,safe:false,...window.fake};const r=await c(op,a,o);if(op==='branch')await new Promise(go=>window.lift=go);return r}})
  await keep(page);await page.locator('#addPoint:enabled').waitFor();await marked(page,'岔口');await point(page,'岔口').getByRole('button',{name:'从这里开新世界'}).click();await answer(page,'开新世界');await page.waitForFunction(()=>window.lift);await close(page,'keep')
  await say({writing:false});await page.locator('#notice').getByRole('button',{name:'在这里接着玩'}).click();await says(page,'askTitle','在这里接着玩');await page.evaluate(()=>lift());await sleep(200)
  assert.match(await page.locator('#askTitle').textContent(),/在这里接着玩/,'没有被顶掉');await answer(page,'取消');await says(page,'askTitle','新世界开好了');await answer(page,'留在这里');await page.locator('#ask').waitFor({state:'hidden'})
  await say({})
  // 提醒导出：很久没导出又存了很多次才说。以后再说就过三天，记在本机。
  const remind=async()=>{await page.evaluate(()=>wild.keep.remind());return page.locator('#notice').isVisible()}
  assert.equal(await remind(),true);await says(page,'notice','浏览器空间紧张时可能清掉存档');await page.locator('#notice').getByRole('button',{name:'以后再说'}).click();assert.equal(await remind(),false)
  const later=days=>page.evaluate(days=>{const t=Date.now;Date.now=()=>t()+days*864e5},days)
  await later(2);assert.equal(await remind(),false,'两天以后还不说');await later(1.1);assert.equal(await remind(),true,'过了三天再说')
  const out=await download(page,()=>page.locator('#notice').getByRole('button',{name:'导出'}).click(),'提醒以后');assert.ok(out);await page.locator('#notice').waitFor({state:'hidden'})
  // 导出到一半按取消：没有文件，恢复照常，还能再导。
  await page.evaluate(()=>{const c=wild.remote.call;wild.remote.call=(op,a,o)=>op!=='export'||window.quick?c(op,a,o):new Promise((ok,no)=>{o.progress(2048);o.signal.onabort=()=>no(Object.assign(Error('x'),{code:'cancelled'}))})})
  await keep(page);await page.click('#keepOut');await close(page,'keep');await says(page,'notice','正在导出，已写 2 KB');await page.locator('#notice').getByRole('button',{name:'取消'}).click();await page.locator('#notice').waitFor({state:'hidden'})
  await page.evaluate(()=>{window.quick=true});await keep(page);await download(page,()=>page.click('#keepOut'),'取消以后');await close(page,'keep')
  for(const fake of [{safe:true},{commits:3},{since:864e5}]){await page.evaluate(f=>{window.fake=f},fake);assert.equal(await remind(),false,JSON.stringify(fake))}
  // 玩着的时候发现坏了：找回存档就地打开，先放着什么都不变。
  await say({fault:'damaged',unsaved:false,published:true});await page.locator('#notice').getByRole('button',{name:'找回存档'}).click();await says(page,'askBody','最近一次保存的内容还是完整的');await answer(page,'先放着')
  await context.close()
 },
 // 本机设置写不进去、坏掉：世界照样是它的模式，名字也不丢。
 async 本机设置坏了(){
  const context=await fresh()
  await context.addInitScript(()=>{if(sessionStorage.full)Storage.prototype.setItem=()=>{throw new DOMException('full','QuotaExceededError')}})
  const page=await open(context,'worlds=')
  await page.evaluate(()=>{sessionStorage.full=1});await page.reload()
  await create(page,'随便拿','创造');assert.equal(await page.locator('#openMint').isVisible(),true,'创造面板')
  const url=page.url();await leave(page);await create(page,'随便摆','沙盒');assert.equal(await page.locator('#make').textContent(),'建筑','沙盒的界面');await well(page);await leave(page)
  for(const name of ['随便拿','随便摆'])await card(page,name).waitFor()
  await page.evaluate(()=>{delete sessionStorage.full});await page.reload();const id=new URLSearchParams(url.split('?')[1]).get('worlds')
  for(const bad of ['false','7','"x"','[]','{"ID":7}','{"ID":{"pose":[1,2],"layer":-4,"later":"x","places":{}}}','{"ID":{"pose":[0,0,0,0,null],"layer":1e9}}','{']){
   await page.evaluate(t=>localStorage.setItem('factory.open.v1',t),bad.replace('ID',id));await page.goto(url);await settled(page);assert.equal(await page.locator('#place').textContent(),'随便拿',bad);const p=await page.evaluate(()=>wild.view.pose());assert.ok(p.every(Number.isFinite),bad)
  }
  await context.close()
 },
 // 进开放世界玩一圈，旧游戏的存档一个字节都不变，回来还是原来那个场景；没保存的先问。
 async 从旧游戏过来(){
  const context=await fresh(),page=await open(context,'world=workshop')
  const ready=()=>page.waitForFunction(()=>/v\d/.test(document.getElementById('revision')?.textContent))
  const go=async()=>{if(!await page.locator('#menu').isVisible())await page.click('#openMenu');await page.click('#openWorlds')}
  const old=()=>page.evaluate(()=>JSON.stringify(Object.entries(localStorage).filter(([k])=>k.startsWith('factory.local')).sort()))
  await ready();await go();await says(page,'worldList','还没有世界')
  await page.click('#leaveWorlds');await ready();assert.equal(new URL(page.url()).search,'?world=workshop','回到原来的场景')
  // 车间里放一样东西，就有没保存的了。
  const build=async()=>{
   await page.click('#make');await page.locator('#craftList button').filter({visible:true}).first().click();await close(page,'craft')
   const was=await page.locator('#revision').textContent()
   for(const [x,y] of [[640,360],[500,300],[760,420],[420,420],[860,300],[560,480]]){await page.mouse.click(x,y);await sleep(250);if(await page.locator('#revision').textContent()!==was)break}
   assert.notEqual(await page.locator('#revision').textContent(),was,'放下了');await page.keyboard.press('Escape')
  }
  await build();const none=await old()
  await go();await says(page,'ask','没保存');await answer(page,'取消');assert.equal(new URL(page.url()).search,'?world=workshop','取消就不走');assert.equal(await old(),none)
  await go();await answer(page,'保存并过去');await says(page,'worldList','还没有世界');const kept=await old();assert.ok(kept.length>none.length+100,'存好了才走')
  await create(page,'旁边','沙盒');await leave(page);assert.equal(await old(),kept)
  await page.click('#leaveWorlds');await ready();assert.equal(new URL(page.url()).search,'?world=workshop')
  // 打开以后没再动，直接走；又改了，选直接过去，存档不变。
  await go();await card(page,'旁边').waitFor();await page.click('#leaveWorlds');await ready()
  await build();await go();await answer(page,'直接过去');await card(page,'旁边').waitFor();assert.equal(await old(),kept)
  // 存不进去就不走。
  await page.click('#leaveWorlds');await ready();await build();await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw new DOMException('full','QuotaExceededError')}})
  await go();await answer(page,'保存并过去');await says(page,'message','保存失败');assert.equal(new URL(page.url()).search,'?world=workshop')
  await context.close()
 },
}
