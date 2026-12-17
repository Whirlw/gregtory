// 放在本机设置里的小事：镜头停在哪、什么时候再提醒导出、手持栏的排法。丢了、坏了都不影响世界；
// 模式、名字和地点跟着世界存在 IndexedDB 里，见 runtime/store/codec.js 的名签。
// 每次现读现写：两个窗口可能同时改不同的世界。旧游戏的键（factory.local.v1 开头的）一律不碰。
const KEY='factory.open.v1',BAR='factory.open.v1.'
// 只记最后一次能写的世界。名字、模式和保存时间都从目录现查。
const LAST='factory.open.last.v1'
export function last(){try{return localStorage.getItem(LAST)}catch{return null}}
export function rememberLast(world){try{localStorage.setItem(LAST,world)}catch{}}
export function clearLast(world){try{if(last()===world)localStorage.removeItem(LAST)}catch{}}
const isMap=x=>!!x&&typeof x==='object'&&!Array.isArray(x)
const read=()=>{try{const all=JSON.parse(localStorage.getItem(KEY));return isMap(all)?all:{}}catch{return {}}}
const put=all=>{try{localStorage.setItem(KEY,JSON.stringify(all))}catch{}}
// 不像样的一项一项当没有：镜头是转角、俯角、缩放和中心的两个坐标。
export function note(world){
 const all=read(),{pose,layer,later}=Object.hasOwn(all,world)&&isMap(all[world])?all[world]:{}
 return {
  pose:Array.isArray(pose)&&pose.length===5&&pose.every(Number.isFinite)&&pose[1]>.3&&pose[1]<1.5&&pose[2]>0?pose:null,
  layer:Number.isInteger(layer)&&layer>=0?layer:0,later:Number.isFinite(later)?later:0
 }
}
export function jot(world,change){const all=read();all[world]={...isMap(all[world])?all[world]:{},...change};put(all)}
// 手持栏和库存的排法，一个世界一份，bag.js 在后面接 .bar。
export const barOf=world=>BAR+world
export function forget(world){
 clearLast(world)
 const all=read()
 delete all[world];put(all)
 try{localStorage.removeItem(barOf(world)+'.bar')}catch{}
}
// 从一个世界搬出来的新世界：镜头和手持栏的排法跟着走。
export function inherit(from,to){
 const {pose,layer}=note(from)
 jot(to,{pose,layer})
 try{const bar=localStorage.getItem(barOf(from)+'.bar');if(bar)localStorage.setItem(barOf(to)+'.bar',bar)}catch{}
}
export const titleOf=name=>name||'没有名字的世界'
// 时间、时长和大小的写法，几处共用。
export function ago(time,now=Date.now()){
 const s=(now-Number(time))/1e3
 if(s<60)return '刚刚'
 if(s<3600)return Math.floor(s/60)+' 分钟前'
 if(s<86400)return Math.floor(s/3600)+' 小时前'
 if(s<7*86400)return Math.floor(s/86400)+' 天前'
 const d=new Date(Number(time))
 return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate()
}
// 「玩了」多久，列表里用。
export function played(tick){
 const m=Math.floor(Number(tick)/1200),h=Math.floor(m/60)
 return '玩了'+(m<1?'不到 1 分钟':h?' '+h+' 小时 '+m%60+' 分':' '+m+' 分钟')
}
// 存到哪一刻，要看得出差几秒，写法和右上角的钟一样。
export function clock(tick){
 const s=Math.floor(Number(tick)/20)
 return '游戏时间 '+String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0')
}
export const size=n=>n<2**20?Math.max(1,Math.round(n/2**10))+' KB':(n/2**20).toFixed(n<10*2**20?1:0)+' MB'
export const modes={normal:'普通',creative:'创造',sandbox:'沙盒'}
