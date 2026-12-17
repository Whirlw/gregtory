import {node} from '../tip.js'
import {ago,clearLast,last,modes} from './book.js'
const $=id=>document.getElementById(id)
// 目录读出来以前和读取失败时都不能创建、导入。旧游戏随时可以去。
export function lockList(locked){
 $('newWorld').inert=$('createWorld').disabled=$('importWorld').disabled=locked
 if(locked)$('resume').hidden=true
}
// 继续按钮和对应的卡片共用打开动作。目录没读成功时不清记录。
export async function directory(remote,packs){
 const previous=last(),all=await remote.call('list',{packs})
 const worlds=all.filter(w=>w.state!=='creating').sort((a,b)=>Number(b.time??0)-Number(a.time??0))
 const recent=worlds.find(w=>w.world===previous&&(w.state==='ready'||w.damaged))
 if(previous!==null&&!recent)clearLast(previous)
 return {worlds,recent}
}
export function resume(w,title,open){
 const box=$('resume'),name=node('b',title),play=node('button',w.damaged?'找回存档':w.upgrade?'升级并继续':'继续游戏','main')
 const facts=[modes[w.mode],w.time!=null&&ago(w.time)].filter(Boolean).join(' · ')
 play.onclick=open
 box.replaceChildren(node('div',[name,node('small',facts)]),play)
 box.hidden=false
 return name
}
