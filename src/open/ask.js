import {node} from '../tip.js'
// 问玩家一件事：标题、几段话、可选的一个输入框、几个按钮。兑现成选中按钮的 value（有输入框时是 [value, 文字]），关掉是 null。
// 按钮 [文字, value, 样子]，样子是 main（主按钮）或 bad（不能反悔的）。
const $=id=>document.getElementById(id)
// 只有一个对话框，一次问一件。前一件还没答，后一件就排着，谁也不会被悄悄关掉。
let last=Promise.resolve()
export const ask=question=>last=last.then(()=>show(question))
const show=({title,text,input,buttons,scroll=false})=>new Promise(done=>{
 const box=$('ask'),field=input!==undefined&&Object.assign(document.createElement('input'),{value:input,maxLength:40,autocomplete:'off'})
 let value=null
 if(field)field.setAttribute('aria-label','名字')
 const end=v=>{value=v;box.close()}
 box.toggleAttribute('data-scroll',scroll)
 $('askTitle').textContent=title
 $('askBody').replaceChildren(...[text].flat().filter(Boolean).map(t=>node('p',t)),...field?[field]:[])
 $('askButtons').replaceChildren(...buttons.map(([name,v,look])=>{
  const b=node('button',name,look);b.onclick=()=>end(v);return b
 }))
 if(field)field.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();end(buttons.at(-1)[1])}}
 // close 事件是关掉之后才来的，等它来了再接着问下一件，不然会被下一件当成自己的。
 box.onclose=()=>{box.onclose=null;done(value===null||!field?value:[value,field.value.trim()])}
 box.showModal()
 $('askBody').scrollTop=0
 if(field){field.focus();field.select()}
})
// 存盘、打开、导入出的错说成玩家看得懂的话。没列的是程序自己的错，把原因带上好报告。
const words={
 quota:'空间不够，存不下了。腾出一些磁盘空间，或者删掉不要的世界和恢复点。',
 blocked:'另一个旧窗口占着存档，把它关掉就能继续。',
 damaged:'这个世界的存档有一部分坏了。',
 crash:'游戏核心出了错，停了下来。',
 history:'存档和这里记着的对不上，要重新打开。',stale:'存档和这里记着的对不上，要重新打开。',conflict:'存档和这里记着的对不上，要重新打开。',
 record:'存档里有认不出的内容。',
 missing:'这个世界已经不在了。',creating:'这个世界没有建完。',retired:'这个世界已经删掉了。',
 held:'别的窗口正开着这个世界。',
 gone:'这个恢复点已经不在了。',limit:'恢复点留满了，先删掉一个，或者用同名的换掉。',places:'地点记满了，先忘掉一个。',
 format:'这不是导出的世界文件，或者这个浏览器打不开它。',broken:'文件不完整或者损坏了，重新拷一份试试。',
 file:'文件读写失败，换个位置再试。',cancelled:'已取消。',busy:'正在导出或导入，等它做完。',
 moved:'别的窗口一直在改这个世界，再试一次。',stopped:'别的窗口一直在改这个世界，再试一次。',
 readonly:'这里只能看，不能改。',lost:'这个世界在另一个窗口里接着玩了。',unsaved:'太久没有存上，工厂先停住了。',
}
// 还没读到目录，报的是启动时的错。
export function sayList(e){
 if(e.code==='crash')return words.crash
 const why=e.code==='blocked'||e.code==='quota'?words[e.code]:e.code==='worker'?'存档程序没有回应。':'请检查浏览器的存储权限。'
 return '无法打开本机存档。'+why
}
const passing='暂时存不进去，正在自动重试。'
for(const k of ['abort','closed','unknown','worker'])words[k]=passing
const versions={scenario:'开局场景',generator:'地形生成方式',params:'地形参数',content:'内容包',version:'游戏规则',file:'文件格式'}
export function say(e){
 if(e.code==='record'&&!e.items&&e.key==='world'&&versions[e.why])return say({...e,code:'incompatible'})
 if(e.items)return '这些内容缺少转换说明，或按新规则放不下。'+Object.entries(e.items).map(([k,n])=>k.split('/').at(-1)+'（'+n+' 处）').join('、')
 if(e.code==='incompatible'&&e.why==='content')return '不认识这个世界的内容包版本，可能比游戏更新。请用对应的版本打开。'
 if(e.code==='incompatible'&&e.why==='version')return '不认识这个存档或规则版本，可能需要更新游戏。'
 if(e.code==='incompatible')return '它用的'+(versions[e.why]??'版本')+'和这个版本的游戏不同，要用对应的版本才能打开。'
 return words[e.code]??'出错了：'+(e.message||e.code)
}
// 存的时候 broken 是页没写齐，和文件损坏不是一回事。
export const sayHold=code=>code==='broken'?passing:words[code]??passing
// 有没有一段没存上只看 unsaved；published 是停下时在途的那一批的下落，只用来挑说法：null 是怎么也查不到，停下了还没有它是正在查。
export const sayLoose=s=>!s.unsaved?'':!s.fault?'最近的改动还没有存上。':s.published===null?'最后一小段不确定存上没有。':s.published===undefined?'正在查最后一小段存上没有。':'最后一小段没有存上。'
// 平时没存上的最多差一秒，不用拦；已经存不上、停下了的才要提醒、离开时才要拦。
export const risky=s=>s.unsaved&&!!(s.fault||s.error||s.writing&&s.level!=='ok')
