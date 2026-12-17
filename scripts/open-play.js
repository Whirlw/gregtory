// 开放世界的试玩入口从头到尾走一遍，用本机 Chrome 和真实的界面操作，自己起服务，端口随机。读现有的 dist/，单独跑前先构建。
// node scripts/open-play.js [名字…]：不给名字就全跑。几项同时跑，PLAY_LANES 是同时几项。截图放在 target/open-play/。
// 点哪个像素由页面里的拾取反推；window.wild（src/open/enter.js）只用来读状态、挪镜头和冒充出事，改世界的都是鼠标、触摸和键盘。
import {preview} from 'vite'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {mkdirSync} from 'node:fs'
import {OUT,host,lanes} from './open-play-kit.js'
import game from './open-play-game.js'
import saves from './open-play-saves.js'
import entry from './open-play-entry.js'
import edit from './open-play-edit.js'
import bag from './open-play-bag.js'
const tests={...game,...saves,...entry,...edit,...bag},names=process.argv.slice(2),LANES=+(process.env.PLAY_LANES||4)
for(const n of names)if(!tests[n])throw Error('没有这一项：'+n+'，有 '+Object.keys(tests).join('、'))
mkdirSync(OUT,{recursive:true})
const server=await preview({build:{outDir:process.env.FACTORY_DIST??'dist'},preview:{port:0,host:'127.0.0.1'},logLevel:'error'}),begun=Date.now()
host.base=server.resolvedUrls.local[0]
host.browser=await chromium.launch({channel:'chrome'})
let failed=false
const run=name=>lanes.run({errors:[],contexts:[]},async()=>{
 const {errors,contexts}=lanes.getStore(),start=Date.now()
 try{
  await tests[name]()
  assert.deepEqual(errors,[],name+' 途中页面报错')
  console.log('通过 '+name+'　'+((Date.now()-start)/1e3).toFixed(1)+' 秒')
 }catch(e){
  failed=true;console.log('没过 '+name+'\n'+e.stack+(errors.length?'\n页面报错：\n'+errors.join('\n'):''))
  for(const [k,p] of contexts.flatMap(c=>c.pages()).entries())await p.screenshot({path:OUT+'没过-'+name+'-'+k+'.png',timeout:5000}).catch(()=>{})
 }finally{for(const c of contexts)await c.close().catch(()=>{})}
})
try{
 const left=names.length?names:Object.keys(tests)
 await Promise.all(Array.from({length:LANES},async()=>{for(let n;n=left.shift();)await run(n)}))
 console.log('一共 '+((Date.now()-begun)/1e3).toFixed(0)+' 秒')
}finally{await host.browser.close();await server.close()}
process.exit(failed?1:0)
