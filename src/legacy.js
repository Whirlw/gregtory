import {node} from './tip.js'
// 只有玩家进了旧游戏选择页才查旧键。存档内容留给旧游戏读档时检查。
export function chooseLegacy(query){
 const $=id=>document.getElementById(id),prefix='factory.local.v1'
 const scenes=[
  ['开局地图','world=start','.start'],['创造模式','creative','.start.creative'],
  ['沙盒车间','world=workshop',''],['林缘试摆','showcase','.showcase']
 ]
 let keys
 try{
  const found=new Set()
  for(let i=0;i<localStorage.length;i++)found.add(localStorage.key(i))
  keys=found
 }catch{}
 for(const key of keys??[]){
  if(!key?.startsWith(prefix+'.'))continue
  const suffix=key.slice(prefix.length),m=/^\.([a-z0-9_-]+)(\.creative)?$/.exec(suffix)
  if(!m||suffix==='.bar'||scenes.some(s=>s[2]===suffix))continue
  scenes.push([m[1]+(m[2]?'（创造）':''),'world='+m[1]+(m[2]?'&creative':''),suffix])
 }
 for(const [name,params,suffix] of scenes){
  const play=node('button',name),status=!keys?'无法检查':keys.has(prefix+suffix)?'有本机存档':'没有本机存档'
  play.onclick=()=>{location.href=location.pathname+'?'+params}
  $('oldList').append(node('div',[play,node('small',status)],'row'))
 }
 $('toWorlds').onclick=()=>{location.href=location.pathname+'?'+new URLSearchParams({worlds:'',...query.has('back')?{back:query.get('back')}:{}})}
 $('legacy').hidden=false
}
