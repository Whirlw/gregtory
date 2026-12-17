// 旧游戏的画面对照：同一组镜头和操作在两份构建上各走一遍，画布和小地图逐像素相同才算过。
// node scripts/view.js old <旧构建目录> [新构建目录，默认 dist]。改渲染之前先把旧的 dist 另存一份。
import {preview} from 'vite'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {decode,encode} from './png.js'
import {iconsReady} from './icons-ready.js'
const pose=(a,t,z,x,y)=>'pose='+[a,t,z,x,y].join()
const REST=Math.atan2(.79,.613)
// [名字, 网址参数, 键盘和指针操作]。pose 依次是转角、俯角、缩放、镜头中心。
const tap=async(p,...keys)=>{for(const k of keys)await p.keyboard.press(k)}
const pick=async(p,name)=>{
 await p.click('#make')
 await p.getByRole('button',{name:'拿起 '+name,exact:true}).click()
 await p.click('#closeCraft')
}
export const scenes=[
 ['icons','creative'],
 ['start-home','world=start'],
 ...[[.32,REST,1,20,20],[.32,REST,.5,40,24],[.32,REST,.2,32,32],[1.7,.62,.5,30,40],[-2.2,1.4,.6,12,50],[3.9,REST,.75,55,10],[.32,REST,.5,0,0],[.32,.6,.2,60,60]].map((a,k)=>['start-pose'+k,pose(...a)]),
 ['start-up',pose(.32,REST,.5,40,24),p=>tap(p,'e','e','e','e')],
 ['start-above',pose(.9,REST,.4,40,24),p=>tap(p,'e','v')],
 ['start-grid','creative&'+pose(.32,REST,.6,36,30),async p=>{
  await p.getByRole('button',{name:'拿取 发电机',exact:true}).click()
  await tap(p,'1');await p.mouse.move(800,400);await tap(p,'e')}],
 ['start-ghost','creative&'+pose(.32,REST,.6,36,30),async p=>{
  await p.getByRole('button',{name:'拿取 发电机',exact:true}).click()
  await tap(p,'1');await p.mouse.move(690,620);await p.waitForTimeout(200);await p.mouse.move(700,620);await p.waitForTimeout(200);await tap(p,'r')}],
 ['start-build','creative&'+pose(.32,REST,.6,36,30),async p=>{
  await p.getByRole('button',{name:'拿取 发电机',exact:true}).click()
  await tap(p,'1')
  for(const [x,y] of [[700,620],[900,620],[1000,420]]){await p.mouse.move(x,y,{steps:2});await p.waitForTimeout(150);await p.mouse.click(x,y);await p.waitForTimeout(150)}
  await tap(p,'Control+z');await p.waitForTimeout(150);await tap(p,'Escape');await p.mouse.move(700,615)}],
 ['start-glow',pose(.32,REST,1,40,30),p=>p.mouse.move(1300,500)],
 ['show-near','showcase&'+pose(.32,REST,1,33,33)],
 ['show-far','showcase&'+pose(2.5,.7,.5,33,33)],
 ['show-select','showcase&'+pose(.32,REST,1,33,33),p=>p.mouse.click(960,540)],
 ['work-home','world=workshop'],
 ...[[.32,REST,1,30,32],[2,REST,.5,32,32],[5,.4,.3,32,32],[.32,1.48,1,34,32]].map((a,k)=>['work-pose'+k,'world=workshop&'+pose(...a)]),
 ['work-low','world=workshop&'+pose(.32,REST,.8,32,32),p=>tap(p,'q','q')],
 ['work-select','world=workshop&'+pose(.32,REST,1,32,32),async p=>{await tap(p,'q','q');await p.mouse.click(960,600)}],
 ['work-break','world=workshop&'+pose(.32,REST,1,32,32),async p=>{await pick(p,'缓冲罐');await tap(p,'Tab','q','q');await p.mouse.move(960,600)}],
 ['work-route','world=workshop&'+pose(.32,REST,.8,32,32),async p=>{
  await pick(p,'流体管道');await tap(p,'q','q')
  await p.mouse.move(500,700);await p.mouse.down();await p.mouse.move(540,700,{steps:3});await p.mouse.move(1200,420,{steps:6})
  await tap(p,'e');await p.mouse.move(1300,300,{steps:4})}],
 ['work-hatch','world=workshop&'+pose(.9,REST,1,34,32),async p=>{await pick(p,'输出总线');await tap(p,'q','q')}],
 ['work-flow','world=workshop&'+pose(.32,REST,1,32,32),p=>p.click('#flows')],
 ['lab','lab=motion:0'],
]
// 一份构建上把全部场景走一遍，返回 {名字: {map, mini, calls}}。
export async function shoot(browser,dir,only){
 const server=await preview({preview:{host:'127.0.0.1',port:0,strictPort:false},build:{outDir:dir}}),out={}
 try{
  for(const [name,query,act] of scenes){
   if(only&&!name.includes(only))continue
   const page=await browser.newPage({viewport:{width:1920,height:1080},reducedMotion:'reduce'})
   page.on('pageerror',e=>console.error(name,e.message))
   page.setDefaultTimeout(8000)
   // 也收下没有放进界面的 16 像素小图。绘制顺序会变，按解码后的 RGBA 排序。
   if(name==='icons')await page.addInitScript(()=>{
    const p=HTMLCanvasElement.prototype,save=p.toDataURL
    window.pictures=[]
    p.toDataURL=function(...args){
     const src=save.apply(this,args)
     if(this.width===this.height&&[16,22,36].includes(this.width))pictures.push(src)
     return src
    }
   })
   await page.goto(server.resolvedUrls.local[0]+'?'+query)
   if(name!=='lab'){await page.locator('#revision').filter({hasText:'v0 ·'}).waitFor({state:'attached'});await page.click('#pause')}
   await act?.(page)
   if(name==='icons')await iconsReady(page)
   await page.waitForTimeout(400)
   await page.addStyleTag({content:'#ui{visibility:hidden}'})
   await page.waitForTimeout(100)
   out[name]={map:decode(await page.screenshot()),calls:await page.locator('#calls').textContent(),
    mini:await page.evaluate(()=>{const c=document.querySelector('#mini canvas');return c.width?[...c.getContext('2d').getImageData(0,0,c.width,c.height).data].join():''}),
    draft:await page.evaluate(()=>[...document.querySelectorAll('#summary,#draft p,#card,#census')].map(e=>e.textContent).join('|'))}
   if(name==='icons'){
    const pixels=src=>Buffer.from(decode(Buffer.from(src.split(',')[1],'base64')).data).toString('base64')
    const all=await page.evaluate(()=>pictures),cells=await page.locator('#mintList .shot img,#craftList .shot img').evaluateAll(list=>list.map(i=>i.src))
    assert.ok(all.length&&cells.length,'应该画出物品和机器图标')
    out[name].icons=JSON.stringify([all.map(pixels).sort(),cells.map(pixels)])
   }
   await page.close()
  }
 }finally{server.httpServer.close()}
 return out
}
export const differ=(a,b)=>{let n=0;for(let i=0;i<a.data.length;i+=4)if(a.data[i]!==b.data[i]||a.data[i+1]!==b.data[i+1]||a.data[i+2]!==b.data[i+2])n++;return n}
export async function old(before,after='dist',only){
 const browser=await chromium.launch({channel:'chrome'})
 try{
  const a=await shoot(browser,before,only),b=await shoot(browser,after,only),bad=[]
  for(const name in a){
   const n=differ(a[name].map,b[name].map),same=['mini','draft'].every(k=>a[name][k]===b[name][k])
   assert.ok(a[name].icons===b[name].icons,'物品或机器图标像素不同')
   console.log(name.padEnd(14),n?'差 '+n+' 像素':'相同',same?'':'小地图或文字不同',a[name].calls+' → '+b[name].calls)
   if(n||!same){
    bad.push(name);mkdirSync('target/view',{recursive:true})
    const save=(tag,i)=>writeFileSync('target/view/'+name+'-'+tag+'.png',encode(i))
    save('old',a[name].map);save('new',b[name].map)
   }
  }
  assert.deepEqual(bad,[],'旧游戏的画面变了，两边的图在 target/view/')
 }finally{await browser.close()}
}
