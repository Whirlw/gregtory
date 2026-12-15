import * as icons from './icons.js'
const $=id=>document.getElementById(id),base='/audio/'
// 声音：提示音（cue）、背景音乐和世界的声音（bed，机器和野外），各走一条音量，再一起过总音量。哪个提示放哪个文件、多大声写在 public/audio/audio.json。
// level 是存在本机设置里的音量（0 到 100）和开关，改了就调 keep() 存下来。
// 浏览器要等玩家点过或按过键才准出声，所以音频上下文到那时才建；清单或文件缺了只是没声音，不影响玩。
export function createSound(level,keep){
 let ctx,all,ui,music,world,fade,fresh=false
 const buffers=new Map(),last=new Map()
 const ready=fetch(base+'audio.json').then(r=>r.json()).catch(()=>({cues:{},music:[]}))
 // 离线上下文解码不用等玩家点击，第一下点下去就有声音。
 const decoder=window.OfflineAudioContext&&new OfflineAudioContext(1,1,48000)
 if(decoder)ready.then(d=>{for(const f of new Set(Object.values(d.cues).map(c=>c.file)))fetch(base+f).then(async r=>{if(r.ok)buffers.set(f,await decoder.decodeAudioData(await r.arrayBuffer()))}).catch(()=>{})})
 let cues={},list=[],beds={}
 ready.then(d=>{cues=d.cues;list=d.music;beds=d.world??{};tell()})
 // 滑块读数到增益：平方，让一半听起来差不多是一半。
 const gain=v=>(v/100)**2
 function mix(){
  if(!ctx)return
  const t=ctx.currentTime
  all.gain.setTargetAtTime(level.on?gain(level.all):0,t,.02)
  ui.gain.setTargetAtTime(gain(level.ui),t,.02)
  music.gain.setTargetAtTime(gain(level.music),t,.02)
  world.gain.setTargetAtTime(gain(level.world),t,.02)
 }
 function wake(){
  if(ctx){if(ctx.state==='suspended'&&!document.hidden)ctx.resume();return}
  if(!window.AudioContext)return
  ctx=new AudioContext();all=ctx.createGain();ui=ctx.createGain();music=ctx.createGain();world=ctx.createGain();fade=ctx.createGain()
  ui.connect(all);fade.connect(music);music.connect(all);world.connect(all);all.connect(ctx.destination)
  all.gain.value=level.on?gain(level.all):0;ui.gain.value=gain(level.ui);music.gain.value=gain(level.music);world.gain.value=gain(level.world)
  ctx.createMediaElementSource(el).connect(fade)
  due=performance.now()+4000;play()
 }
 for(const type of ['pointerdown','click','keydown'])addEventListener(type,wake,true)
 // 放一个提示音。同一个提示离上次不到 gap 毫秒就不放；vary 让每次的音高差一点，连着摆东西不像机关枪。
 // near 是离得多近（1 是跟前），从世界里某处传来的提示用它。
 function cue(name,near=1){
  fresh=true
  const c=cues[name],buffer=c&&buffers.get(c.file),now=performance.now()
  if(!ctx||!buffer||!level.on||now-(last.get(name)??-1e9)<(c.gap??30))return
  last.set(name,now)
  const s=ctx.createBufferSource(),g=ctx.createGain()
  s.buffer=buffer;s.playbackRate.value=1+(Math.random()*2-1)*(c.vary??0);g.gain.value=(c.volume??1)*near
  s.connect(g).connect(ui);s.start()
 }
 // 按钮点下去没有自己的提示音时，补一声普通的按键声。
 addEventListener('click',()=>fresh=false,true)
 addEventListener('click',e=>{if(!fresh&&e.target.closest?.('button,summary'))cue('press')})

 // 世界的声音：一直循环的几种，mix 是每种现在多响（1 是跟前）和偏左偏右，没列的就是听不见。
 // 文件第一次要响时才下载解码；静了几秒就停掉，不白占。
 // loop 是一圈的秒数。文件两头各多带 0.15 秒绕回来的内容，从哪里切进去都接得上，不怕 mp3 解码多出的空白。
 const voices=new Map()
 function bed(mix){
  if(!ctx)return
  const t=ctx.currentTime
  for(const name of new Set([...voices.keys(),...Object.keys(mix)])){
   const c=beds[name],[g,p]=mix[name]??[0,0]
   if(!c)continue
   let v=voices.get(name)
   if(!v){
    v={g:ctx.createGain(),p:ctx.createStereoPanner(),quiet:0}
    v.g.gain.value=0;v.g.connect(v.p).connect(world);voices.set(name,v)
    load(c.file).then(b=>{
     if(voices.get(name)!==v)return
     const s=v.s=ctx.createBufferSource()
     s.buffer=b;s.loop=true;s.loopStart=.12;s.loopEnd=.12+c.loop;s.connect(v.g);s.start(0,.12)
    }).catch(()=>{})
   }
   v.g.gain.setTargetAtTime(g*(c.volume??1),t,g?.4:.25);v.p.pan.setTargetAtTime(p,t,.2)
   if(g)v.quiet=0
   else if(++v.quiet>12){v.s?.stop();v.p.disconnect();voices.delete(name)}
  }
 }
 const load=f=>{
  if(!buffers.has(f))buffers.set(f,fetch(base+f).then(r=>{if(!r.ok)throw Error(f);return r.arrayBuffer()}).then(b=>ctx.decodeAudioData(b)))
  return buffers.get(f)
 }

 // 背景音乐：随机挑一首放完，安静一两分钟再放下一首，不连着响。页面看不见时停住，回来接着放。
 const el=new Audio()
 let track=null,due=0,timer
 function play(){
  clearTimeout(timer)
  if(!ctx||!list.length)return
  if(!level.on||!level.all||!level.music||document.hidden)return el.pause()
  if(track)return void el.play().catch(()=>{})
  const left=due-performance.now()
  if(left>0){timer=setTimeout(play,left);return}
  const rest=list.filter(t=>t!==past)
  start((rest.length?rest:list)[Math.floor(Math.random()*(rest.length||list.length))])
 }
 let past
 function start(t){
  past=track=t;el.src=base+t.file
  fade.gain.cancelScheduledValues(ctx.currentTime)
  fade.gain.setValueAtTime(0,ctx.currentTime);fade.gain.linearRampToValueAtTime(1,ctx.currentTime+3)
  el.play().catch(()=>{});tell()
 }
 function ended(wait){track=null;due=performance.now()+wait;tell();play()}
 el.onended=()=>ended(60e3+Math.random()*60e3)
 // 放不出来的曲子从单子里去掉，换下一首。
 el.onerror=()=>{if(!track)return;list=list.filter(t=>t!==track);ended(0)}
 document.addEventListener('visibilitychange',()=>{
  if(!ctx)return
  document.hidden?ctx.suspend():ctx.resume()
  play()
 })

 // 面板：静音、四条音量、正在放的曲子。
 const rows=[['all','总音量'],['music','音乐'],['ui','音效'],['world','环境']].map(([k,name])=>{
  const row=document.createElement('label'),bar=document.createElement('input'),n=document.createElement('span')
  Object.assign(bar,{type:'range',min:0,max:100,step:5,value:level[k]})
  n.textContent=level[k]
  // 拖的时候就跟着变，松手才存盘，再响一声让人听听多大。
  bar.oninput=()=>{level[k]=+bar.value;n.textContent=bar.value;mix();play()}
  bar.onchange=()=>{keep();if(k==='all'||k==='ui')cue('pick')}
  row.append(name,bar,n)
  return row
 })
 $('soundRows').append(...rows)
 function tell(){
  $('soundTrack').textContent=track?'正在放：'+track.name:list.length?'歇一会儿再放下一首':'还没有背景音乐'
  $('soundNext').hidden=!list.length
 }
 $('soundNext').onclick=()=>{track=null;due=0;play()}
 function show(){
  $('openSound').innerHTML=level.on?icons.sound:icons.mute
  $('soundOff').setAttribute('aria-pressed',!level.on)
 }
 function toggle(){
  level.on=!level.on;keep();mix();show();play()
  if(level.on)cue('on');else fresh=true
 }
 $('soundOff').onclick=toggle
 show();tell()
 // hush：这次点击的声音等回执到了再放，先不补按键声。
 return {cue,bed,ready,toggle,hush(){fresh=true}}
}
