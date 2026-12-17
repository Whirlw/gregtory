import {node} from '../tip.js'
import {icon} from '../icons.js'
import {ask,risky,say,sayHold,sayLoose} from './ask.js'
import {ago,clock,inherit,jot,note,played,size,titleOf} from './book.js'
import {download,rescue,whole} from './rescue.js'
// 存档的界面：顶上一个小标记，「存档」窗口里的恢复点和导出，出了事才出来的提示条。存盘本身是 runtime/open.js 自动做的，不用玩家管。
const $=id=>document.getElementById(id)
const marks={
 saved:[icon(['........','.......#','......##','#....##.','##..##..','.####...','..##....','........'],2),'已保存'],
 saving:[icon(['........','........','........','##.##.##','##.##.##','........','........','........'],2),'正在保存'],
 late:[icon(['...##...','...##...','...##...','...##...','...##...','........','...##...','...##...'],2),'很久没存上'],
 view:[icon(['........','..####..','.#....#.','#..##..#','#..##..#','.#....#.','..####..','........'],2),'只能看'],
 off:[icon(['########','#......#','#.#..#.#','#..##..#','#..##..#','#.#..#.#','#......#','########'],2),'已停下'],
}
// 没存上的改动留了这么久，图标才换成正在保存：世界在走的时候每秒存一次，不等一等会一直闪。只有图标等，说明照实说。
const CALM=1500
// 上次完整导出过了这么久、又存了这么多次，提醒一回；说了以后再说，过几天再提。
const STALE=7*864e5,COMMITS=1800,SNOOZE=3*864e5
export function createKeep({remote,world,name:title,packs,epoch,notify,flip,leave}){
 // since 是没存上的改动从什么时候开始有的。list 是恢复点和导出，读到之前是 null；working 是正在改它们。
 let state=null,since=null,busy=null,hidden='',list=null,room=null,working=false,round=0,latest=null
 // 提示条一次只显示一条，按要紧的程度排：正在准备离开、正在导出、停下了、存不上、只读、提醒导出。
 const notices={hold:null,job:null,stop:null,trouble:null,view:null,hint:null}
 function show(){
  const id=Object.keys(notices).find(k=>notices[k]),n=notices[id],box=$('notice'),key=n?id+n.text:''
  if(key!==box.dataset.key){
   box.dataset.key=key
   $('noticeText').textContent=n?.text??''
   $('noticeButtons').replaceChildren(...(n?.buttons??[]).map(([name,f,look])=>{const b=node('button',name,look);b.onclick=f;return b}))
  }
  // 停下和只读会一直在，可以先收起来看画面，点标记再出来。
  box.hidden=!n||key===hidden
 }
 const say1=(id,n)=>{notices[id]=n;show()}
 const fold=()=>{hidden=$('notice').dataset.key;show()}
 function mark(){
  if(!state)return
  since=state.unsaved?since??performance.now():null
  const kind=state.fault?'off':!state.writing?'view':risky(state)?'late':state.unsaved?'saving':'saved'
  const look=kind==='saving'&&performance.now()-since<CALM?'saved':kind,b=$('mark'),name=kind==='late'&&state.level==='ok'?'还没存上':marks[kind][1]
  if(b.dataset.kind!==look){b.dataset.kind=look;b.innerHTML=marks[look][0]}
  if(b.title!==name){b.setAttribute('aria-label','存档：'+name);b.title=name}
  const to=state.saved&&kind!=='view'?clock(state.saved.tick):''
  $('keepState').textContent=kind==='saving'?'有新的改动，正在保存，已存到'+to:kind==='off'&&state.unsaved?name+'。'+sayLoose(state)+'已存到'+to:name+(to&&'，存到'+to)
  able()
 }
 // 改恢复点要有写权，要先知道现在有哪些，一次只做一件：不然同名的会悄悄换掉。
 function able(){
  const on=state.writing&&!state.fault
  $('keepNow').disabled=!on
  $('addPoint').disabled=!on||!list||working
  for(const b of $('pointList').querySelectorAll('button'))b.disabled=working||!list||b.dataset.need==='1'&&!on
 }
 const reopen=async take=>leave({to:world,take})
 function judge(){
  const s=state,{fault}=s
  if(fault){
   // 出错停下的时候内存已经不能信，导不出来。
   const out=s.unsaved&&fault!=='crash',tail=sayLoose(s)+(out?'可以先导出这里的。':''),first=out?[['导出这里的',()=>save(),'']]:[]
   say1('stop',fault==='lost'?{text:'这个世界在另一个窗口里接着玩了，这里停在原地，只能看。'+tail,buttons:[...first,['收起',fold],['在这里接着玩',()=>takeover(),'main']]}
    :fault==='damaged'?{text:'存档有一部分坏了，先停在这里。'+tail,buttons:[...first,['找回存档',mend,'main']]}
    :{text:sayStop(fault)+tail,buttons:[...first,['重新打开',()=>reopen(),'main']]})
  }else say1('stop',null)
  if(!fault&&risky(s))say1('trouble',{text:(s.level==='halt'?'太久没有存上，工厂先停住了。':'还没有存上。')+sayHold(s.error)+(s.level==='halt'?'存上以后自动接着走。':''),buttons:[['导出',()=>save()],['再试一次',retry,'main']]})
  else if(notices.trouble){say1('trouble',null);if(!fault)notify('存上了','saved')}
  say1('view',!fault&&!s.writing?{text:'另一个窗口正开着这个世界，这里只能看，画面停在它上次保存的时候。',buttons:[['收起',fold],['在这里接着玩',()=>takeover(),'main']]}:null)
  mark()
 }
 const sayStop=fault=>say({code:fault})+(fault==='crash'?'重新打开会回到最近一次保存。':'')
 async function retry(){
  // 存不上的原因会回到状态里，这里不用再报一遍。
  try{await remote.call('save')}catch(e){notify(sayHold(e.code))}
 }
 async function takeover(){
  const r=await ask({title:'在这里接着玩？',text:'正开着它的那个窗口会停下，存好的进度都在，还没存上的那一点会留在那边。',buttons:[['取消',null],['在这里接着玩','yes','main']]})
  if(r==='yes')reopen(state.fault?'force':epoch)
 }
 async function mend(){
  try{const made=await rescue(remote,world,{packs,tell:t=>say1('job',t?{text:t,buttons:[]}:null)});if(made)leave({to:made})}
  catch(e){notify(say(e))}
 }
 // 导出一份：name 是恢复点，不写是现在。做的时候能接着玩，能取消。
 async function save(name){
  if(busy)return
  busy=new AbortController()
  const tell=text=>say1('job',{text,buttons:[['取消',()=>busy?.abort()]]})
  tell('正在导出…')
  try{
   const r=await remote.call('export',name===undefined?{}:{name},{progress:n=>tell('正在导出，已写 '+size(n)),signal:busy.signal})
   download(r.file,title);notify(whole(r)??'已导出','saved')
   say1('hint',null)
  }catch(e){if(e.code!=='cancelled')notify('没有导出成：'+say(e))}
  finally{busy=null;say1('job',null);refresh()}
 }
 const act=f=>async()=>{
  if(working)return
  working=true;able()
  try{await f()}catch(e){notify(say(e))}
  finally{working=false;able()}
 }
 // 留、换、删之后原来列的就不作数了，没成也一样，可能只是丢了回执。重新列出来之前不能再留，不然会悄悄换掉同名的。
 async function change(op,args,done){
  try{await remote.call(op,args);if(done)notify(done,'saved')}
  finally{list=null;await refresh()}
 }
 const add=name=>change('mark',{name},'留好恢复点「'+name+'」')
 const taken=name=>list.bookmarks.some(b=>b.name===name)
 $('addPoint').onclick=act(async()=>{
  let name=$('pointName').value.trim()
  for(let n=1;!name;n++)if(!taken('恢复点 '+n))name='恢复点 '+n
  if(taken(name)&&await ask({title:'换掉「'+name+'」？',text:'已经有同名的恢复点，换成现在这一刻以后，原来那个就没有了。',buttons:[['取消',null],['换掉','yes','bad']]})!=='yes')return
  $('pointName').value='';await add(name)
 })
 $('pointName').onkeydown=e=>{if(e.key==='Enter')$('addPoint').click()}
 $('keepNow').onclick=async()=>{try{await remote.call('save');notify('已保存','saved')}catch(e){notify(sayHold(e.code))}}
 $('keepOut').onclick=()=>save()
 $('mark').onclick=()=>{if(hidden&&hidden===$('notice').dataset.key){hidden='';show()}else flip('keep')}
 // 打开窗口时、留了删了恢复点以后重新列一遍。占了多少地方问得慢，不等它。
 const refresh=()=>latest=read()
 async function read(){
  const mine=++round
  try{
   const next=await remote.call('about')
   // 又有人要重新列：等最新的那一遍，别拿旧的当真。
   if(mine!==round)return latest
   list=next;draw()
   room=await remote.call('backup')
  }catch(e){
   if(mine!==round)return latest
   $('keepNote').textContent=say(e)
   return
  }
  if(mine===round)draw()
 }
 function draw(){
  $('pointList').replaceChildren(...list.bookmarks.map(b=>{
   const row=node('div','','row'),button=(text,f,look,need)=>{const x=node('button',text,look);x.onclick=f;x.dataset.need=need?1:0;row.append(x)}
   button('从这里开新世界',act(async()=>{
    const r=await ask({title:'从「'+b.name+'」开一个新世界',text:'现在这个世界不动，新世界从那一刻接着走。',input:(titleOf(title)+' · '+b.name).slice(0,40).toWellFormed(),buttons:[['取消',null],['开新世界','yes','main']]})
    if(!r)return
    const made=await remote.call('branch',{name:b.name,label:{name:r[1]||b.name}})
    inherit(world,made.world)
    if(await ask({title:'新世界开好了',text:'它在世界列表里，想什么时候去都行。',buttons:[['留在这里',null],['现在过去','go','main']]})==='go')leave({to:made.world})
   }))
   button('换成现在',act(async()=>{
    if(await ask({title:'把「'+b.name+'」换成现在？',text:'原来留的那一刻就没有了。',buttons:[['取消',null],['换掉','yes','bad']]})==='yes')await add(b.name)
   }),'',true)
   button('导出',()=>save(b.name))
   button('删除',act(async()=>{
    if(await ask({title:'删除恢复点「'+b.name+'」？',text:'世界不受影响，但再也回不到那一刻。',buttons:[['取消',null],['删除','yes','bad']]})!=='yes')return
    await change('unmark',{name:b.name})
   }),'bad',true)
   return node('div',[node('b',b.name),node('small',played(b.tick)+' · '+ago(b.time)),row],'world')
  }),...busy?[]:list.exports.map(x=>{
   // 上次没写完就关掉的导出，一直占着地方。
   const b=node('button','清掉');b.dataset.need=1;b.onclick=act(async()=>{await remote.call('unexport',{job:x.job});await refresh()})
   return node('div',[node('small','有一次导出没有做完，还占着地方'),node('div',[b],'row')],'world')
  }))
  if(!list.bookmarks.length)$('pointList').prepend(node('small','恢复点留住这一刻，以后能从它开一个新世界。'))
  $('keepNote').textContent=[list.exported?'上次导出是'+ago(list.exported.time):'还没有导出过',room?.used&&'这个网站一共占了 '+size(room.used),room&&(room.safe?'浏览器答应留着存档':'浏览器可能会清掉存档，隔一阵导出一份更稳妥')].filter(Boolean).join('。')+'。'
  able()
 }
 async function remind(){
  if(!state?.writing||state.fault||document.hidden||note(world).later>Date.now())return
  const r=await remote.call('backup').catch(()=>null)
  if(!r||r.safe||r.commits<COMMITS||r.since!==null&&r.since<STALE)return
  say1('hint',{text:'浏览器空间紧张时可能清掉存档。导出一份放在自己的文件夹里，更稳妥。',buttons:[['以后再说',()=>{jot(world,{later:Date.now()+SNOOZE});say1('hint',null)}],['导出',()=>save(),'main']]})
 }
 // 图标要等一等才换，没有新的状态来也得换。
 setInterval(mark,1000)
 setTimeout(remind,60e3);setInterval(remind,600e3)
 return {
  // 存好、放开写权之后页面马上就走，不用说什么。
  state(s){state=s;if(!s.closing||s.writing)judge()},
  refresh,remind,save,
  // 在做一件要等的事，写在提示条上；空的是做完了。
  hold(text){say1('hold',text?{text,buttons:[]}:null)},
  get now(){return state},
 }
}
