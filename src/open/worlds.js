import {node} from '../tip.js'
import {ask,say,sayList} from './ask.js'
import {ago,forget,modes,played,size,titleOf} from './book.js'
import {directory,lockList,resume} from './lobby.js'
import {SCENARIOS,setupOf} from './scene.js'
import {confirmUpgrade,download,upgradeWorld,whole} from './rescue.js'
import {candidate} from '../runtime/store/worlds.js'
import {NAME} from '../runtime/store/codec.js'
// 世界列表：新建、打开、改名、导出、删除、导入。选好了兑现成 {world,name} 或 {world,name,setup}（新建）。
const $=id=>document.getElementById(id)
const hints={normal:'从空手开始，材料、工具和任务都照规矩来。',creative:'规则一样，东西随意拿，什么都不锁。',sandbox:'不要材料，随便摆，可以撤销。没有库存和任务。'}
export function chooseWorld(remote,{packs,trouble}){
 const box=$('worlds'),list=$('worldList')
 let mode='normal',busy=false,over=false,round=0
 const tell=text=>{$('worldsState').textContent=text??''}
 box.hidden=false;tell(trouble)
 lockList(true)
 for(const b of $('newModes').children)b.onclick=()=>{
  mode=b.value;$('newHint').textContent=hints[mode]
  for(const o of $('newModes').children)o.setAttribute('aria-pressed',o===b)
 }
 $('newModes').firstElementChild.onclick()
 return new Promise(done=>{
  // 选好以后这张列表就作废了，它的按钮都不再响应，忙不忙由 enter.js 管。
  const finish=r=>{round++;over=true;box.hidden=true;done(r)}
  // 一次只做一件事，做的时候按钮不响应。
  const act=f=>async()=>{
   if(busy||over)return
   busy=true;box.toggleAttribute('data-busy',true)
   try{await f()}catch(e){if(e.code!=='cancelled')tell(say(e))}
   finally{busy=false;if(!over)box.removeAttribute('data-busy')}
  }
  function card(w,recent){
   let title=titleOf(w.name)
   const name=node('b',title),about=node('small'),row=node('div','','row')
   const facts=[w.upgrade&&'需要升级',w.copy&&'已有升级副本',modes[w.mode]??'',w.tick!=null&&played(w.tick),w.time!=null&&ago(w.time),w.bookmarks.length&&w.bookmarks.length+' 个恢复点'].filter(Boolean)
   const write=more=>{about.textContent=[...facts,more].filter(Boolean).join(' · ')}
   write()
   const button=(text,f,look)=>{const b=node('button',text,look);b.onclick=act(f);row.append(b);return b}
   const ready=w.state==='ready'
   const open=async()=>{
    if(w.upgrade){
     tell('正在检查「'+title+'」…')
     try{
      const world=await upgradeWorld(remote,w.world,{},packs,title)
      if(world)return finish({world,name:title})
      if(world===null)return
     }catch(e){
      // 字节或原规则校验没过，交给正常打开流程找能恢复到哪里。
      if(e.items||e.code==='record'&&e.key==='world'&&['content','version','generator','params','scenario'].includes(e.why)){
       await ask({title:'打不开「'+title+'」',text:say(e),buttons:[['知道了','ok','main']]})
       return
      }
      if(e.code!=='damaged'&&e.code!=='record')throw e
     }finally{tell('')}
    }
    finish({world:w.world,name:title})
   }
   button('打开',open,'main').disabled=!ready&&!w.damaged
   const copy=w===recent&&resume(w,title,act(open))
   if(w.upgrade&&w.bookmarks.length)button('恢复点',async()=>{
    const b=await ask({title:'从恢复点升级',buttons:[['取消',null],...w.bookmarks.map(b=>[b.name,b])]})
    if(!b)return
    const world=await upgradeWorld(remote,w.world,{name:b.name},packs,b.name)
    if(world)finish({world,name:title})
   })
   button('改名',async()=>{
    const r=await ask({title:'改名',input:title,buttons:[['取消',null],['好','ok','main']]})
    if(r?.[1]){
     name.textContent=title=(await remote.call('label',{world:w.world,change:{name:r[1]}})).name
     if(copy)copy.textContent=title
     if(w.upgrade)await refresh()
    }
   })
   button('导出',async()=>{
    const r=await remote.call('export',{world:w.world},{progress:n=>tell('正在导出 '+size(n))})
    download(r.file,title);tell(whole(r)??'已导出「'+title+'」')
   }).disabled=!ready&&!w.damaged
   button('删除',async()=>{
    const r=await ask({title:'删除「'+title+'」？',text:['这个世界和它的 '+w.bookmarks.length+' 个恢复点都会删掉，不能恢复。','想留一份就先导出。'],buttons:[['取消',null],['删除','yes','bad']]})
    if(r!=='yes')return
    try{await remote.call('remove',{world:w.world,force:w.damaged})}
    catch(e){
     if(e.code!=='held')throw e
     if(await ask({title:'别的窗口正开着它',text:'删掉以后，那个窗口会停下，没存上的也没有了。不能恢复。',buttons:[['取消',null],['仍然删除','yes','bad']]})!=='yes')return
     await remote.call('remove',{world:w.world,force:true})
    }
    forget(w.world);tell('已删除');await refresh()
   },'bad')
   const el=node('div',[name,about,...w.damaged?[node('em','存档有损坏，打开时会帮你找回还好的部分')]:[],row],'world')
   el.dataset.world=w.world
   return {el,write,world:w.world}
  }
  async function refresh(){
   const mine=++round
   let rows
   try{rows=await directory(remote,packs)}
   catch(e){
    if(mine!==round)return
    lockList(true);list.replaceChildren()
    $('retryWorlds').hidden=false;tell(sayList(e))
    return
   }
   if(mine!==round)return
   $('resume').hidden=true
   const cards=rows.worlds.map(w=>card(w,rows.recent))
   lockList(false)
   list.replaceChildren(...cards.length?cards.map(c=>c.el):[node('small','还没有世界，在下面新建一个。旧存档在「旧游戏与存档」里。')])
   const room=await navigator.storage?.estimate?.().catch(()=>null)
   $('worldsRoom').textContent=room?.usage?'这个网站一共占了 '+size(room.usage):''
   // 占多少要把数据翻一遍，列表先出来，一个一个补上。
   for(const c of cards){
    const n=await remote.call('measure',{world:c.world}).catch(()=>null)
    if(mine!==round)return
    if(n!=null)c.write(size(n))
   }
  }
  $('createWorld').onclick=act(async()=>{
   const world=candidate(Date.now()),name=$('newName').value.trim()||'新世界'
   // 浏览器多半不答应，答应了就不会在空间紧张时清掉存档。
   navigator.storage?.persist?.().catch(()=>{})
   finish({world,name,setup:setupOf(mode,$('newSeed').value)})
  })
  for(const id of ['newName','newSeed'])$(id).onkeydown=e=>{if(e.key==='Enter')$('createWorld').click()}
  $('importWorld').onclick=()=>{if(!busy&&!over)$('worldFile').click()}
  $('worldFile').onchange=act(async()=>{
   const file=$('worldFile').files[0]
   $('worldFile').value=''
   if(!file)return
   tell('正在读「'+file.name+'」…')
   // 文件里带着世界的名字，早先导出的没有，就用文件名。
   const name=file.name.replace(/\.gregtory$/,'').replace(/ \d{8}-\d{4}( \(\d+\))?$/,'').slice(0,NAME).toWellFormed().trim()||'导入的世界'
   try{
    const take=confirm=>remote.call('import',{file,name,packs,scenarios:SCENARIOS,confirm},{progress:n=>tell('正在导入 '+Math.floor(n*100)+'%')})
    const plan=await take()
    if(plan.upgrade){
     const confirm=await confirmUpgrade(packs,plan,plan.about.label?.name??name,'原文件留着不动。')
     if(!confirm)return tell('')
     const made=await take(confirm)
     if(made.existing){tell('这份文件已经升级过了，副本在世界列表里。');return refresh()}
    }
   }
   catch(e){if(e.code==='limit')throw Error('这个文件太大，导入不了');throw e}
   tell('已导入，列在最上面');await refresh()
  })
  list.replaceChildren(node('small','正在读取…'))
  refresh()
 })
}
