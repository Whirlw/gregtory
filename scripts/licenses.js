// 生成 public/licenses.txt：本项目和随成品分发的第三方内容各用什么许可证，连同全文。它跟着构建进 dist/ 和桌面版。
// 换了依赖或素材后重跑：npm run licenses。测试和构建工具不随成品分发，不列。
import {readFileSync,writeFileSync,readdirSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {execFileSync} from 'node:child_process'
const text=f=>readFileSync(f,'utf8').replace(/^﻿/,'').replace(/\r\n/g,'\n').trim()
const own=text('LICENSE')
const head=`Gregtory（格雷工厂）许可证说明

本项目自己写的代码、数据包、模型和文档采用 MIT 许可证，全文在第一节。
下面这些不是我们写的，遵循各自的协议，不适用本项目的 MIT：

- 图集里的贴花、舱室接口图、物品图标，以及锤、锉、锯、扳手、线钳、螺丝刀、研钵的工具头：GregTechRefreshed，MIT，https://github.com/ULSTICK/GregTechRefreshed
- 界面字体：缝合像素字体，SIL OFL 1.1，全文在 fonts/OFL.txt 和 fonts/LICENSES/
- 界面音效：uisfx，CC0 1.0，https://github.com/romainsimon/uisfx
- 背景音乐：Suno 生成，只限随本项目分发，全文在 audio/music/LICENSE-AUDIO.txt
- 采集、机器和野外的音效（成品里才有）：Sonniss GDC 2017 素材包，可以随游戏分发，不能单独分发，https://sonniss.com/gdc-bundle-license/
- three.js、PixiJS 和 Rust 依赖：全文在后面各节，标着「桌面版」的只有 Windows 桌面版用到，标着「M-1 原型」的只在仓库根目录的 M-1 页面里
- Rust 标准库：MIT 或 Apache-2.0，https://github.com/rust-lang/rust
`
const parts=[['本项目',own],['GregTechRefreshed',text('art/gtr/LICENSE')]]
const legal=/^(licen[sc]e|copying|notice|unlicense)/i
const npm=(name,note='')=>{
 const dir='node_modules/'+name,file=readdirSync(dir).find(f=>legal.test(f)),{version,license,author,dependencies}=JSON.parse(text(dir+'/package.json'))
 parts.push([name+' '+version+note,file?text(join(dir,file)):'包里没有附许可证文件，协议是 '+license+'，作者：'+(author?.name??author)])
 return Object.keys(dependencies??{})
}
npm('three')
// 类型声明不进成品。
for(const name of npm('pixi.js','（M-1 原型）'))if(!/^@(types|webgpu)\//.test(name))npm(name,'（M-1 原型）')
// 从工作区的包出发找编进成品的依赖。过程宏只在编译时跑，不算。
const meta=JSON.parse(execFileSync(process.execPath,['scripts/core.js','metadata','--format-version','1','--locked','--filter-platform','x86_64-pc-windows-msvc'],{maxBuffer:1e8,stdio:['ignore','pipe','inherit']}))
const pack=new Map(meta.packages.map(p=>[p.id,p])),deps=new Map(meta.resolve.nodes.map(n=>[n.id,n.deps]))
const reach=name=>{
 const seen=new Set(),walk=id=>{
  if(seen.has(id)||pack.get(id).targets.some(t=>t.kind.includes('proc-macro')))return
  seen.add(id)
  for(const d of deps.get(id))if(d.dep_kinds.some(k=>k.kind===null))walk(d.pkg)
 }
 walk(meta.packages.find(p=>p.name===name&&!p.source).id)
 return seen
}
const core=reach('runtime-wasm'),mit=own.slice(own.indexOf('Permission is hereby'))
// 能选 MIT 的选 MIT，否则把包里的许可证文件全带上。全文一样的并成一节。
const same=new Map()
for(const id of new Set([...core,...reach('desktop')])){
 const p=pack.get(id);if(!p.source)continue
 const dir=dirname(p.manifest_path),files=readdirSync(dir).filter(f=>legal.test(f)&&!/\.(html|spdx)$/i.test(f))
 const one=files.filter(f=>/mit/i.test(f)),either=/\bOR\b|\//.test(p.license)&&!/\bAND\b/.test(p.license)
 const body=files.length?(either&&one.length?one:files).map(f=>text(join(dir,f))).join('\n\n'):/\bMIT\b/.test(p.license)?'包里没有附许可证文件，作者：'+(p.authors.join('、')||p.repository)+'\n\n'+mit:null
 if(!body)throw Error(p.name+' 没有许可证文件，协议是 '+p.license)
 same.set(body,[...same.get(body)??[],p.name+' '+p.version+(core.has(id)?'':'（桌面版）')])
}
for(const [body,names] of same)parts.push([names.sort().join('、'),body])
const line='='.repeat(72)
writeFileSync('public/licenses.txt',head+parts.map(([name,body])=>`\n${line}\n${name}\n${line}\n\n${body}\n`).join(''))
console.log('已写入 public/licenses.txt：'+parts.length+' 节')
