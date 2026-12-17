// 画面层的浏览器测试，用本机 Chrome，自己起服务，端口随机。
// node scripts/view.js [名字…]：跑开放世界的试验页（?open），不给名字就全跑。读现有的 dist/，单独跑前先构建。
// node scripts/view.js old <旧构建目录> [新构建目录] [场景]：旧游戏两份构建的画面对照，见 view-old.js。
import {preview} from 'vite'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {decode,encode} from './png.js'
import {differ,old} from './view-old.js'
const REST=Math.atan2(.79,.613)
// 相隔整数个 TURN 的两处画面相同（src/render/grid.js）。四个远处依次是负坐标、十万格开外两侧、坐标范围两端。
const TURN=191520,END=11212*TURN
const PLACES={西北:[-TURN,-TURN],东北:[TURN,-TURN],最东南:[END,END],最西北:[-END,-END],西端南端:[-END,END]}
let browser,base
const errors=[]
async function enter(query='',options={}){
 const page=await browser.newPage({viewport:{width:1280,height:720},reducedMotion:'reduce',...options})
 page.setDefaultTimeout(60000)
 page.on('pageerror',e=>errors.push(e.stack))
 page.on('console',m=>{if(m.type()==='error'||/GL_INVALID/.test(m.text()))errors.push(m.text())})
 // renderer.info 不数实例矩阵的缓冲，自己数显卡对象的建和删。
 await page.addInitScript(()=>{
  window.alive={Buffer:0,Texture:0,VertexArray:0}
  for(const k in alive)for(const [name,n] of [['create',1],['delete',-1]]){
   const p=WebGL2RenderingContext.prototype,f=p[name+k]
   p[name+k]=function(...a){if(n>0||a[0])alive[k]+=n;return f.apply(this,a)}
  }
 })
 await page.goto(base+'?'+(query.includes('open=')?'':'open')+query)
 await page.locator('#revision').filter({hasText:'试验页就绪'}).waitFor({state:'attached'})
 return page
}
const settle=async page=>{
 await page.waitForFunction(()=>trial.stream.waiting===0)
 // 装完之后画两帧，编号缓冲和阴影都是最后的样子。
 await page.evaluate(()=>new Promise(done=>{trial.view.draw();requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done)))}))
}
// 只比画布：坐标文字各处不一样。
async function shot(page){
 await page.evaluate(()=>{document.getElementById('ui').style.visibility='hidden'})
 const image=decode(await page.screenshot())
 await page.evaluate(()=>{document.getElementById('ui').style.visibility=''})
 return image
}
const mini=page=>page.evaluate(()=>{const c=document.querySelector('#mini canvas');return [...c.getContext('2d').getImageData(0,0,c.width,c.height).data].join()})
function same(name,a,b){
 const n=differ(a,b)
 if(n){
  mkdirSync('target/view',{recursive:true})
  writeFileSync('target/view/'+name+'-a.png',encode(a));writeFileSync('target/view/'+name+'-b.png',encode(b))
 }
 assert.equal(n,0,name+'：差 '+n+' 像素，图在 target/view/')
}
const view=(page,[a,t,z,x,y],s=[0,0])=>page.evaluate(p=>{trial.view.pose(p)},[a,t,z,x+s[0],y+s[1]])
// 一组镜头和状态。do 在页面里跑，s 是平移量。
const SCENES=[
 ['厂区',[.32,REST,1,0.3,0.7]],
 ['半格',[.9,REST,.55,10.5,-3.5]],
 ['山和河',[.32,REST,.2,100,60]],
 ['放平',[3.9,.5,.4,140.25,40.75]],
 ['网格和虚影',[.32,REST,.6,4,2],([x,y])=>{trial.hold(trial.registry.findIndex(m=>m?.id==='base:miner'));trial.view.preview([[trial.view.chunks.index(x+12,y+4,0),false,trial.registry[trial.registry.findIndex(m=>m?.id==='base:miner')],0,1],[trial.view.chunks.index(x+6,y,0),true,null,0]])}],
 ['高层',[2.2,REST,.6,30,3],()=>{trial.hold(trial.registry.findIndex(m=>m?.id==='base:miner'));trial.layer(2)}],
 ['选中',[.32,REST,.7,4,2],([x,y])=>{trial.select(trial.view.chunks.index(x,y,1))}],
 ['物流',[.32,REST,.5,10,0],()=>{trial.view.routes(true)}],
 ['远景',[.32,REST,.1,90,50]],
 ['最远',[1.1,REST,.03,300,-200]],
]
const reset=()=>{if(trial.view.state.grid)trial.hold(0);trial.layer(0);trial.select(-1);trial.view.preview([]);trial.view.routes(false)}
const tests={
 async 各处画面相同(){
  const first=await enter(),want=[]
  for(const [name,pose,act] of SCENES){
   await view(first,pose);await settle(first);await first.evaluate(act??(()=>{}),[0,0])
   if(name==='物流')await first.waitForTimeout(1500)
   await settle(first)
   want.push([await shot(first),await mini(first)]);await first.evaluate(reset)
  }
  await first.close()
  // 先确认这组图不是空的，也不是同一张。
  assert.equal(new Set(want.map(w=>Buffer.from(w[0].data).toString('base64'))).size,SCENES.length)
  for(const [place,s] of Object.entries(PLACES)){
   const page=await enter('&shift='+s)
   for(const [i,[name,pose,act]] of SCENES.entries()){
    await view(page,pose,s);await settle(page);await page.evaluate(act??(()=>{}),s)
    if(name==='物流')await page.waitForTimeout(1500)
    await settle(page)
    same(place+'-'+name,want[i][0],await shot(page))
    assert.equal(await mini(page)===want[i][1],true,place+'-'+name+' 的小地图')
    await page.evaluate(reset)
   }
   await page.close()
  }
 },
 // 镜头中心从一格跨到下一格时原点换一次。画面只由镜头的世界位置决定，所以从哪边走过来都逐像素相同。
 // 紧挨着交界两侧、相隔两百万分之一格的两处，原点不同：镜头真的挪了一点，显卡把顶点取整到 1/256 像素，
 // 零星的纹素会翻到另一边，不换原点时也一样，所以容许九十万像素里有三百个。花纹、相位、影子有一样没跟上都不止这些。
 async 换原点画面不动(){
  let worst=0
  for(const s of [[0,0],[-END,END]]){
   const page=await enter('&shift='+s)
   for(const [x,y] of [[10.5,4.2],[-3.5,-.5],[150.5,50.5],[20.5,30.5]])for(const z of [1,.45]){
    const e=2**-20
    await view(page,[.7,REST,z,x-e,y-e],s);await settle(page)
    const a=await shot(page),o=await page.evaluate(()=>[trial.view.space.x,trial.view.space.y])
    await view(page,[.7,REST,z,x+e,y+e],s);await settle(page)
    const b=await shot(page),p=await page.evaluate(()=>[trial.view.space.x,trial.view.space.y])
    assert.notDeepEqual(o,p,'原点没有换')
    const n=differ(a,b);worst=Math.max(worst,n)
    if(n>300)same('换原点',a,b)
   }
   // 一格一格挪过去，和直接跳过去，画面一样。
   await view(page,[.32,REST,.5,0,0],s);await settle(page)
   for(let i=0;i<40;i++)await page.evaluate(()=>trial.view.go(trial.view.space.x+1,trial.view.space.y+1))
   await settle(page);const a=await shot(page)
   await view(page,[.32,REST,.5,5000,5000],s);await settle(page)
   await view(page,[.32,REST,.5,40,40],s);await settle(page)
   same('走过去和跳过去',a,await shot(page))
   await page.close()
  }
  console.log('   交界两侧最多差 '+worst+' 像素')
 },
 async 拾取命中绝对坐标(){
  let want
  for(const s of [[0,0],...Object.values(PLACES)]){
   const page=await enter('&shift='+s)
   const got=[]
   for(const pose of [[.32,REST,.6,6,2],[2.4,.6,.4,-20,0],[.32,REST,.25,100,60]]){
    await view(page,pose,s);await settle(page)
    got.push(await page.evaluate(([sx,sy])=>{
     const {view}=trial,out=[]
     // 逐像素读回来的格换成绝对坐标，再减掉平移。平面上的格和物体上的格都算。
     for(let y=20;y<720;y+=47)for(let x=15;x<1280;x+=53){
      const i=view.pick(x,y,'any'),[a,b,c]=view.chunks.point(i),t=trial.target(i)
      out.push([a-sx,b-sy,c,t.at.x-sx,t.at.y-sy,t.at.z,t.id].join())
     }
     return out
    },s))
   }
   // 认得出的几样东西：屏幕上的位置由坐标算出来，再点回去，命中的还是那个绝对坐标。
   await view(page,[.32,REST,.6,6,2],s);await settle(page)
   const hits=await page.evaluate(([sx,sy])=>[[6,0,0],[12,0,0],[-12,8,0],[10,-6,0]].map(([x,y,z])=>{
    const {view}=trial,i=view.chunks.index(x+sx,y+sy,z),t=trial.target(view.pick(...view.screen(i),'any'))
    return [t.at.x-sx,t.at.y-sy,t.at.z]
   }),s)
   assert.deepEqual(hits,[[6,0,0],[12,0,0],[-12,8,0],[10,-6,0]])
   // 用鼠标点：连接圆盘开在点到的那一格，坐标栏写的是绝对坐标。
   const [x,y]=await page.evaluate(([sx,sy])=>trial.view.screen(trial.view.chunks.index(12+sx,sy,0)),s)
   await page.mouse.move(x,y);await page.mouse.click(x,y)
   await page.waitForTimeout(100)
   assert.equal(await page.locator('#tracked').textContent(),(12+s[0])+', '+s[1]+' · L1')
   assert.equal(await page.locator('#disc').isVisible(),true)
   want??=got
   assert.deepEqual(got,want,'平移 '+s+' 后拾取不同')
   assert.ok(new Set(got.flat()).size>300)
   await page.close()
  }
 },
 async 坐标范围的尽头(){
  const page=await enter(),max=2**31-1,min=-(2**31)
  for(const [x,y] of [[max,max],[min,min],[max,min]]){
   await view(page,[.32,REST,.5,x,y]);await settle(page)
   const r=await page.evaluate(([x,y])=>{
    const {view}=trial,{chunks}=view,out=x>0?1:-1
    view.pan(50,50);view.pan(-50,-50);view.go(x,y)
    const i=chunks.index(x,y,0),s=view.screen(i)
    return {at:chunks.point(view.pick(...s)),beyond:chunks.index(x+out,y,0),known:chunks.known(i),origin:[view.space.x,view.space.y],blocks:[...trial.stream.blocks.values()].every(b=>b.x>=-(2**31)&&b.x<=2**31-32)}
   },[x,y])
   assert.deepEqual(r.at,[x,y,0]);assert.equal(r.beyond,-1);assert.ok(r.known);assert.ok(r.blocks)
   assert.ok(r.origin.every(v=>v>=min&&v<=max))
   await page.evaluate(()=>trial.view.go(1e12,-1e12))
   assert.deepEqual(await page.evaluate(()=>[trial.view.space.x,trial.view.space.y]),[max,min])
  }
  // 相隔正好 2^20 格的两块格号一样，跳过去之后旧的那块不能冒充新的。
  await view(page,[.32,REST,1,0,0]);await settle(page)
  await page.evaluate(()=>{trial.source.hold=true;trial.view.go(2**20,0)})
  await page.waitForTimeout(200)
  assert.equal(await page.evaluate(()=>trial.view.chunks.known(trial.view.chunks.index(2**20,0,0))),false)
  await page.evaluate(()=>{trial.source.hold=false;trial.source.release()});await settle(page)
  await page.close()
 },
 async 一万块往返不涨(total=Number(process.env.BLOCKS)||10000){
  const page=await enter('&pose=.32,'+REST+',1,0,0');await settle(page)
  const read=()=>page.evaluate(()=>{const {stream,view}=trial,{geometries,textures}=view.renderer.info.memory;return {blocks:stream.blocks.size,bytes:stream.stats.bytes,geometries,textures,
   areas:view.chunks.areas.size,things:view.chunks.things.size,ports:view.chunks.ports.size,hatches:view.chunks.hatches.size,ground:view.chunks.ground.size,anchored:view.chunks.anchored.size,tiles:view.soil.tiles.size,
   held:trial.source.held.size,running:stream.running.size,installed:stream.stats.installed,peak:stream.stats.peak,...alive,heap:performance.memory?.usedJSHeapSize}})
  // 往东走 n 步再走回来，一步两块，等装完再走。
  const trip=n=>page.evaluate(async n=>{
   const {view,stream}=trial,rest=async()=>{while(stream.waiting)await new Promise(requestAnimationFrame)}
   for(let i=1;i<=2*n;i++){const k=i<=n?i:2*n-i;view.go(k*64,0);await rest()}
  },n)
  const start=await read(),t0=Date.now()
  // 先走到缓存装满，这是稳定时的水位。
  await trip(20);await settle(page)
  const full=await read(),per=(full.installed-start.installed)/40
  await trip(Math.ceil((total-full.installed)/per/2));await settle(page)
  const far=await read()
  for(let i=0;i<3;i++)await trip(20)
  await settle(page);const last=await read()
  console.log('  ',JSON.stringify({full,far,last,秒:(Date.now()-t0)/1e3}))
  assert.ok(far.installed>=total*.95,'只装过 '+far.installed+' 块')
  for(const r of [far,last]){
   assert.ok(r.peak<=320&&r.blocks<=320&&r.bytes<=256*2**20)
   assert.equal(r.tiles,r.blocks);assert.equal(r.held,r.blocks)
   for(const k of ['blocks','geometries','textures','Buffer','Texture','VertexArray','areas','things','ports','hatches','ground','anchored'])assert.ok(r[k]<=full[k]*1.15+12,k+' 从 '+full[k]+' 涨到 '+r[k])
  }
  // 全部放掉之后，只剩共用的模型和贴图。
  const clean=await page.evaluate(()=>{const {stream,view:{chunks,soil}}=trial;for(const k of [...stream.blocks.keys()])stream.release(k);return [chunks.blocks.size,chunks.areas.size,chunks.things.size,chunks.anchored.size,chunks.ground.size,chunks.ports.size,chunks.hatches.size,soil.tiles.size,stream.stats.bytes,Math.max(...chunks.tally.filter(Boolean),0)]})
  assert.deepEqual(clean,Array(10).fill(0))
  await page.close()
 },
 async 乱序和迟到(){
  const plain=await enter('&pose=.32,'+REST+',.4,5000,40');await settle(plain)
  const want=await shot(plain)
  await plain.close()
  // 随机晚到，各包次序不定。
  const slow=await enter('&slow=300&pose=.32,'+REST+',.4,5000,40');await settle(slow)
  same('随机晚到',want,await shot(slow));await slow.close()
  // 甲地的回应攒着不放，跳到乙地，乙地的先到，再把甲地的倒着放出来。
  const page=await enter('&pose=.32,'+REST+',.4,0,0');await settle(page)
  await page.evaluate(()=>{trial.source.hold=true;trial.view.go(2000,40)});await page.waitForTimeout(150)
  const old=await page.evaluate(()=>{window.kept=trial.source.waiting.splice(0);trial.source.hold=false;trial.view.go(5000,40);return kept.length})
  assert.ok(old>10);await settle(page)
  const r=await page.evaluate(()=>{const {stream}=trial,n=stream.blocks.size,late=stream.stats.late;for(const b of kept.reverse())stream.packet(b);return [late,stream.stats.late,n,stream.blocks.size,[...stream.blocks.values()].filter(b=>b.x>1500&&b.x<3000).length]})
  assert.ok(r[1]-r[0]>10,'迟到的没有丢');assert.equal(r[2],r[3]);assert.equal(r[4],0)
  await settle(page);same('迟到的回应',want,await shot(page))
  // 同一块先后两个请求，后到的旧回应不能盖掉新的。
  const k=await page.evaluate(()=>{
   const {source,stream,view}=trial,[key,h]=[...stream.blocks].find(([k])=>k==='156,1'),[a,b]=key.split(',').map(Number)
   source.hold=true;h.stale=true;stream.chart([]);window.first=null
   return [a,b]
  })
  await page.waitForTimeout(700)
  await page.evaluate(([a,b])=>{
   const {source,stream}=trial,p=stream.pending.get(a+','+b)
   window.first=source.waiting.splice(0);p.until=0
  },k)
  await page.waitForTimeout(700)
  await page.evaluate(([a,b])=>{const {source}=trial;source.hold=false;source.edit({build:[{id:'77',x:a*32+8,y:b*32+8,machine:'base:chest'}]});for(const p of first)trial.stream.packet(p);source.release()},k)
  await settle(page)
  const before=await shot(page),late=await page.evaluate(()=>trial.stream.stats.late)
  assert.ok(differ(before,want)>0,'新建的箱子没画出来')
  await page.evaluate(()=>{for(const b of first)trial.stream.packet(b)});await settle(page)
  assert.ok(await page.evaluate(()=>trial.stream.stats.late)>late)
  same('旧请求的回应',before,await shot(page))
  await page.close()
 },
 async 改动和丢包(){
  const page=await enter('&pose=.32,'+REST+',.5,4,2');await settle(page)
  const start=await shot(page)
  const four=await page.evaluate(()=>trial.target(trial.view.chunks.index(0,0,0)).id)
  const edit=o=>page.evaluate(o=>trial.source.edit(o),o)
  // 跨四块的机器整个拆掉、原地换一台别的，四块的改动一次到齐。
  await edit({raze:[four]});await settle(page)
  assert.deepEqual(await page.evaluate(()=>[[-1,-1],[0,-1],[-1,0],[1,1]].map(([x,y])=>trial.view.chunks.cells[trial.view.chunks.index(x,y,0)])),[0,0,0,0])
  await edit({build:[{id:'9001',x:-1,y:-1,rot:1,machine:'base:blast_furnace'}],lay:[[3,3,0,'base:item_pipe',1],[4,3,0,'base:item_pipe',4]]});await settle(page)
  const a=await shot(page);assert.ok(differ(a,start)>1000)
  // 同样的内容重新装一遍，画面一样：增量和首次下发没有差别。
  const fresh=async()=>{await page.evaluate(()=>{trial.view.state.lost();trial.view.draw()});await settle(page);return shot(page)}
  same('增量和重取',a,await fresh())
  // 丢一次通知：后一次改动的起点对不上，只重取那几块。
  const n=await page.evaluate(()=>trial.stream.stats.installed)
  await page.evaluate(()=>{trial.source.lose=true;trial.source.edit({lay:[[20,10,0,'base:item_pipe',0]]});trial.source.lose=false;trial.source.edit({lay:[[21,10,0,'base:item_pipe',0]]})})
  await settle(page)
  assert.equal(await page.evaluate(()=>trial.stream.stats.installed)-n,1)
  const pipe=x=>page.evaluate(x=>trial.view.chunks.cells[trial.view.chunks.index(x,10,0)]>0,x)
  assert.deepEqual([await pipe(20),await pipe(21)],[true,true])
  // 最后一次改动丢了、后面再没有改动：靠每秒一次的版本核对找回来。
  await page.evaluate(()=>{trial.source.lose=true;trial.source.edit({lay:[[22,10,0,'base:item_pipe',0]]});trial.source.lose=false})
  assert.equal(await pipe(22),false);await page.waitForTimeout(1600);await settle(page);assert.equal(await pipe(22),true)
  // 采掉岩体：跨块的外圈一起改，埋着的矿露出来。
  const ore=await page.evaluate(()=>trial.source.buried(-400,-400,400,400)[0])
  assert.ok(ore,'假数据里没有埋着的矿')
  await view(page,[.32,REST,.5,ore[0],ore[1]]);await settle(page)
  const hidden=await shot(page),state=()=>page.evaluate(([x,y])=>trial.view.chunks.things.get('s'+trial.view.chunks.index(x,y,0)).bare,ore)
  assert.equal(await state(),false)
  const dig=[];for(let x=ore[0]-12;x<=ore[0]+2;x++)for(const z of [0,1])if(await page.evaluate(([x,y,z])=>trial.view.chunks.rock(trial.view.chunks.index(x,y,z))>0,[x,ore[1],z]))dig.push([x,ore[1],z])
  await edit({dig});await settle(page)
  assert.equal(await state(),true);const b=await shot(page);assert.ok(differ(b,hidden)>100);same('采掘后重取',b,await fresh())
  // 采掉贴着块边的一柱：隔壁那块的坡面也要跟着变。
  const rim=await page.evaluate(()=>{for(let x=31;x<400;x+=32)for(let y=-300;y<300;y++)if([x-1,x,x+1,x+2].every(x=>trial.source.column(x,y)[2]>2&&trial.source.column(x,y)[2]===trial.source.column(x,y+1)[2]))return [x,y,trial.source.column(x,y)[2]]})
  await view(page,[.32,REST,1,...rim]);await settle(page)
  await edit({dig:Array.from({length:rim[2]},(_,z)=>[rim[0],rim[1],z]).filter(([,,z])=>z)});await settle(page)
  same('块边采掘后重取',await shot(page),await fresh())
  await view(page,[.32,REST,.5,ore[0],ore[1]]);await settle(page)
  // 等着烘地面的时候来的改动也要接上。
  await page.evaluate(()=>{trial.view.state.lost();trial.view.draw()})
  await page.waitForFunction(()=>trial.source.held.size>0)
  await page.evaluate(([x,y])=>trial.source.edit({build:[{id:'9100',x:x+6,y:y+6,z:8,machine:'base:chest'}]}),ore)
  await settle(page)
  assert.equal(await page.evaluate(()=>trial.view.chunks.things.has('m9100')),true)
  same('等待时的改动',await shot(page),await fresh())
  await page.close()
 },
 // 锚点那块一直要不来，只有东南角那一块到了。
 async 只见一角的机器(){
  const page=await enter('&open=8064,8064');await settle(page)
  await page.evaluate(()=>{for(const k of ['-1,-1','0,-1','-1,0'])trial.source.deaf.add(k);trial.view.pose([.32,Math.atan2(.79,.613),1,8,1])})
  await page.waitForFunction(()=>trial.stream.blocks.has('0,0')&&trial.stream.blocks.has('1,0'))
  await page.waitForTimeout(400)
  const r=await page.evaluate(()=>{
   const {view,target}=trial,{chunks}=view,i=chunks.index(1,1,0),[x,y]=view.screen(i),hit=view.pick(x,y,'any'),t=target(hit)
   return {known:chunks.known(chunks.index(-1,-1,0)),count:[...chunks.things.values()].filter(t=>t.item.id==='base:miner').length,at:t.at,id:t.id,spot:[x,y],meshes:[...chunks.areas.values()].flatMap(a=>a.group.children).filter(m=>m.userData.cells.some(c=>c[1]===-1&&c[2]===-1)).length}
  })
  assert.equal(r.known,false);assert.equal(r.count,1);assert.equal(r.meshes,1);assert.deepEqual(r.at,{x:-1,y:-1,z:0});assert.ok(r.id)
  // 画了出来，也选得中。
  await page.mouse.click(...r.spot);await page.waitForTimeout(100)

  assert.match(await page.locator('#place').textContent(),new RegExp('采矿机 '+r.id))
  const part=await shot(page)
  // 其余三块到齐，还是一台、一份网格。
  await page.evaluate(()=>{trial.source.deaf.clear();for(const p of trial.stream.pending.values())p.until=0})
  await settle(page)
  const whole=await page.evaluate(()=>[...trial.view.chunks.areas.values()].flatMap(a=>a.group.children).filter(m=>m.userData.cells.some(c=>c[1]===-1&&c[2]===-1)).length)
  assert.equal(whole,1);assert.ok(differ(part,await shot(page))>1000,'缺块的画面和装齐的应当不同')
  // 只放掉锚点那块，机器还在；四块全放掉才消失。
  const gone=await page.evaluate(()=>{const {stream,view:{chunks}}=trial,has=()=>[...chunks.things.values()].some(t=>t.item.id==='base:miner'),out=[];for(const k of ['-1,-1','0,-1','-1,0','0,0']){stream.release(k);out.push(has())}return out})
  assert.deepEqual(gone,[true,true,true,false])
  await page.close()
 },
 async 未知的格不能放(){
  const page=await enter('&open=8064,8064');await settle(page)
  await page.evaluate(()=>{trial.source.deaf.add('0,0');trial.view.pose([.32,Math.atan2(.79,.613),.5,0,14])})
  await page.waitForFunction(()=>trial.stream.pending.size===1);await page.waitForTimeout(300)
  const at=(x,y)=>page.evaluate(([x,y])=>trial.view.screen(trial.view.chunks.index(x,y,0)),[x,y])
  await page.locator('#trialTools button',{hasText:'采矿机'}).click()
  // 网格板没有遮住待加载的底：底色和点都在，不是黑的。
  await page.mouse.move(...await at(8,12));assert.equal(await page.evaluate(()=>trial.ghost()),false);assert.equal(await page.locator('#soil').textContent(),'还没载入')
  await page.mouse.move(...await at(-9,12));await page.waitForTimeout(50);assert.equal(await page.evaluate(()=>trial.ghost()),true)
  await page.mouse.move(...await at(-2,16));assert.equal(await page.evaluate(()=>trial.ghost()),false,'占地伸进未知的格')
  await page.locator('#trialTools button',{hasText:'物品管道'}).click()
  await page.mouse.move(...await at(-7,18));await page.mouse.down();await page.mouse.move(...await at(-3,18),{steps:4})
  assert.match(await page.locator('#summary').textContent(),/新建 5 格.*冲突 0/);assert.match(await page.locator('#draft p').textContent(),/\d+ · 松手建造/)
  await page.mouse.move(...await at(3,18),{steps:4})
  assert.match(await page.locator('#draft p').textContent(),/4 格还没载入/)
  await page.mouse.up();await page.waitForTimeout(50);assert.match(await page.locator('#message').textContent(),/无法铺设/)
  // 长线有上限，不展开。
  const long=await page.evaluate(()=>{const {plan,view,registry}=trial,t=performance.now();plan.begin(registry.findIndex(m=>m?.id==='base:item_pipe'),view.chunks.index(-10,20,0));plan.to(view.chunks.index(90000,90000,0));const r=[performance.now()-t,document.getElementById('draft').querySelector('p').textContent];plan.commit();return r})
  assert.ok(long[0]<50);assert.match(long[1],/一条线最多 1024 格，这条有 1\d+ 格/)
  await page.close()
 },
 async 音源和平移无关(){
  const out=[]
  for(const s of [[0,0],...Object.values(PLACES)]){
   const page=await enter('&shift='+s);await view(page,[.8,REST,.5,68.3,29.2],s);await settle(page)
   out.push(await page.evaluate(()=>new Promise(done=>{
    const sound={ready:Promise.resolve({world:{mill:{machines:['base:generator','base:tank']},leaves:{at:'forest'},stream:{at:'river'},wind:{at:'high'}}}),bed:m=>done(m),cue(){}}
    const a=trial.ambient(sound,trial.view,trial.registry,trial.reg,{});a.busy(trial.stream.busy())
   })))
   await page.close()
  }
  assert.ok(out[0].leaves&&out[0].stream&&out[0].mill,JSON.stringify(out[0]))
  for(const o of out)for(const k in out[0])o[k].forEach((v,i)=>assert.ok(Math.abs(v-out[0][k][i])<1e-9))
 },
}
const [,,...names]=process.argv
if(names[0]==='old')await old(...names.slice(1))
else{
 const server=await preview({preview:{host:'127.0.0.1',port:0,strictPort:false},build:{outDir:process.env.DIST??'dist'}})
 base=server.resolvedUrls.local[0];browser=await chromium.launch({channel:'chrome'})
 try{
  for(const name of names.length?names:Object.keys(tests)){
   const t=Date.now();await tests[name]()
   assert.deepEqual(errors,[]);console.log('通过',name,((Date.now()-t)/1e3).toFixed(1)+' 秒')
  }
 }finally{await browser.close();server.httpServer.close()}
}
