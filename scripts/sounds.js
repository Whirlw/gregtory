// Vite 插件：采集、机器和野外的音效来自 Sonniss，授权不许单独分发，所以不在仓库里，从环境变量 FACTORY_SOUNDS 指的文件夹取。
// 文件用 scripts/cut.js 从素材包剪出来，要哪些看 public/audio/audio.json 里 world/ 开头的。变量设在系统里或写进 .env.local 都行，FACTORY_SOUNDS=none 是不带这些音效。
// 构建时没设或缺文件就报错停下，免得不知不觉发布一个没声音的版本；开发服务只提醒，照常启动。
import fs from 'node:fs'
import path from 'node:path'
import {loadEnv} from 'vite'
export default function(){
 let dir,need,build
 const list=root=>{
  const {cues,world}=JSON.parse(fs.readFileSync(path.join(root,'public/audio/audio.json'),'utf8'))
  return [...new Set([...Object.values(cues),...Object.values(world)].map(c=>c.file).filter(f=>f.startsWith('world/')))]
 }
 const at=f=>path.join(dir,path.basename(f))
 return {
  name:'factory-sounds',
  configResolved(config){
   const root=config.root,set=loadEnv(config.mode,root,'FACTORY_SOUNDS').FACTORY_SOUNDS?.trim()
   build=config.command==='build';need=()=>list(root);dir=undefined
   const off='文件用 npm run cut 从素材包剪，不要这些音效就设 FACTORY_SOUNDS=none。做法见 docs/operations/audio.md 的「配置音效文件夹」。'
   let wrong
   if(!set)wrong='没设环境变量 FACTORY_SOUNDS：它指向放采集、机器和野外音效的文件夹，这些文件不在仓库里。'
   else if(set!=='none'){
    dir=path.resolve(root,set)
    const gone=need().filter(f=>!fs.existsSync(at(f))).map(f=>path.basename(f))
    if(gone.length)wrong=`FACTORY_SOUNDS 指的文件夹 ${dir} 里缺 ${gone.length} 个文件：${gone.join('、')}。`
   }
   if(wrong&&build)throw Error(wrong+off)
   if(wrong)config.logger.warn(wrong+off)
  },
  configureServer(server){
   server.middlewares.use('/audio/world',(req,res)=>{
    const f='world'+decodeURIComponent(req.url.split('?')[0])
    if(!dir||!need().includes(f)||!fs.existsSync(at(f))){res.statusCode=404;return res.end()}
    res.setHeader('Content-Type','audio/mpeg');res.setHeader('Cache-Control','no-cache')
    fs.createReadStream(at(f)).pipe(res)
   })
  },
  generateBundle(){if(dir)for(const f of need())this.emitFile({type:'asset',fileName:'audio/'+f,source:fs.readFileSync(at(f))})},
 }
}
