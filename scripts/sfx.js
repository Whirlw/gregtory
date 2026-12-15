// 从 npm 包 uisfx（音频 CC0）里把 public/audio/audio.json 用到的界面音效拷进 public/audio/ui。
// 用法：node scripts/sfx.js [音色包]，默认 mechanical。十二个音色包每个提示都有，换一包只换声音，不用改别的。
import {readFileSync,copyFileSync,mkdirSync,existsSync,rmSync,readdirSync} from 'node:fs'
const packs='node_modules/uisfx/sounds/',pack=process.argv[2]??'mechanical',out='public/audio/ui/'
if(!existsSync(packs+pack))throw Error('没有音色包 '+pack+'，可选：'+readdirSync(packs).join('、'))
const files=[...new Set(Object.values(JSON.parse(readFileSync('public/audio/audio.json','utf8')).cues).map(c=>c.file).filter(f=>f.startsWith('ui/')).map(f=>f.slice(3)))]
const lost=files.filter(f=>!existsSync(packs+pack+'/'+f))
if(lost.length)throw Error('uisfx 里没有 '+lost.join('、'))
rmSync(out,{recursive:true,force:true});mkdirSync(out,{recursive:true})
for(const f of files)copyFileSync(packs+pack+'/'+f,out+f)
console.log('已从 '+pack+' 拷入 '+files.length+' 个音效')
