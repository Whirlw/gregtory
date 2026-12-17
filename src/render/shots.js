import {thumbnails} from './thumb.js'

// 一张图可以同时用在手持栏、面板和指针下。只换图片，不换正在按的按钮。
// 两种尺寸各自观察，窗口开合、滚动和大小格切换都由浏览器判断。
const LIMIT=4
const blank='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="%238a909d" d="M6 6h4v4H6z"/></svg>'
export function createShots(models){
 const pending=new Set(),visible=new Set(),batch=[]
 const observer=new IntersectionObserver(entries=>{
  for(const {target,isIntersecting,intersectionRatio} of entries){
   const job=target.shot
   if(!job||!pending.has(job))continue
   if(isIntersecting&&intersectionRatio>0)job.shown.add(target)
   else job.shown.delete(target)
   if(job.shown.size)visible.add(job)
   else visible.delete(job)
  }
 })
 let thumbs,raf,idle,waiting,started=false,stopped=false
 function picture(size,draw){
  const nodes=[],shown=new Set()
  let src
  const job={draw,shown,finish(canvas){
   if(canvas)src=canvas.toDataURL()
   for(const img of nodes){
    observer.unobserve(img);delete img.shot
    if(src)img.src=src
   }
   nodes.length=0;shown.clear()
  }}
  pending.add(job)
  return img=>{
   img.width=img.height=size
   img.src=src??blank
   if(!src&&!stopped){nodes.push(img);img.shot=job;observer.observe(img)}
  }
 }
 // 敲击也按单帧排队。开始采集时把整套提前，七帧都有了再播放。
 function sequence(draw){
  let left=7
  const frames=[],jobs=Array.from({length:7},(_,i)=>({
   draw:(t,c)=>draw(t,c,i),finish:c=>{if(c){frames[i]=c;left--}},
  }))
  for(const job of jobs)pending.add(job)
  return ()=>{
   if(!left)return frames
   for(const job of jobs)if(pending.has(job))visible.add(job)
  }
 }
 function pause(){
  cancelAnimationFrame(raf)
  if(window.cancelIdleCallback)cancelIdleCallback(idle)
  else clearTimeout(idle)
 }
 function schedule(){
  if(stopped||document.hidden)return
  raf=requestAnimationFrame(()=>{
   if(waiting){
    if(!waiting())waiting=null
    return schedule()
   }
   idle=window.requestIdleCallback?requestIdleCallback(step,{timeout:80}):setTimeout(step,0)
  })
 }
 function visibility(){pause();schedule()}
 function leave(e){if(e.persisted)pause();else stop(false)}
 function stop(done){
  stopped=true;pause()
  document.removeEventListener('visibilitychange',visibility)
  removeEventListener('pagehide',leave)
  removeEventListener('pageshow',visibility)
  observer.disconnect()
  for(const job of pending)job.finish(null)
  for(const job of batch)job.finish(null)
  pending.clear();visible.clear();batch.length=0
  thumbs?.dispose();thumbs=null
  document.documentElement.dataset.icons=done?'ready':'stopped'
 }
 function step(deadline){
  if(stopped||document.hidden)return
  try{
   if(!thumbs){
    thumbs=thumbnails(models)
    thumbs.prepare(LIMIT)
    return schedule()
   }
   // 手指按着时浏览器不给空闲，等到超时才叫一次。那一次也给足 3 毫秒，否则一秒只补十来张。
   const end=performance.now()+(deadline&&!deadline.didTimeout?Math.min(3,deadline.timeRemaining()):3)
   if(thumbs.lost())return stop(false)
   if(!thumbs.poll())return schedule()
   if(thumbs.lost())return stop(false)
   for(const job of batch){job.finish(job.canvas);job.canvas=null}
   const spent=batch.length&&performance.now()>=end
   batch.length=0
   if(!pending.size)return stop(true)
   if(spent)return schedule()
   // 一帧至多一批。空闲时间不足也让一张往前走，避免忙的时候一直等。
   do{
    const job=(visible.size?visible:pending).values().next().value
    visible.delete(job);pending.delete(job);batch.push(job)
    job.canvas=document.createElement('canvas')
    job.draw(thumbs,job.canvas)
   }while(pending.size&&batch.length<LIMIT&&performance.now()<end)
   thumbs.flush()
   schedule()
  }catch(e){
   if(!thumbs?.lost())console.warn('图标绘制中止',e)
   stop(false)
  }
 }
 function start(busy){
  if(started)return
  started=true
  // 先让眼前的块和小地图画出来。一开局就不停地移动镜头也不能一直等。
  const until=performance.now()+3000
  if(busy)waiting=()=>performance.now()<until&&busy()
  document.documentElement.dataset.icons='pending'
  document.addEventListener('visibilitychange',visibility)
  addEventListener('pagehide',leave)
  addEventListener('pageshow',visibility)
  schedule()
 }
 return {picture,sequence,start}
}
