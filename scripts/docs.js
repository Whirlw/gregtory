// 文档索引与链接检查。不带参数时按各文件的一级标题重写 docs/INDEX.md；
// --check 只检查：索引是否最新、docs/ 与根目录 Markdown 里的相对链接和标题锚点是否有效，有问题时退出码 1。
import {readFileSync,writeFileSync,readdirSync,existsSync,statSync} from 'node:fs'
import {join,dirname,relative,resolve,sep} from 'node:path'

const root=resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/,'$1')),'..'),docs=join(root,'docs')
const check=process.argv.includes('--check')
const posix=p=>p.split(sep).join('/')
const walk=d=>readdirSync(d).flatMap(f=>{const p=join(d,f);return statSync(p).isDirectory()?walk(p):f.endsWith('.md')?[p]:[]})
// 去掉围栏代码块，免得把示例里的链接和标题当真。
const prose=text=>text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm,'')
const title=p=>prose(readFileSync(p,'utf8')).match(/^# (.+)$/m)?.[1].trim()??relative(docs,p)

// 目录顺序与 docs/README.md 的表一致；没列到的目录排在最后。
const order=['getting-started','guides','architecture','operations','reference','decisions','design']
const dirs=readdirSync(docs).filter(d=>statSync(join(docs,d)).isDirectory()).sort((a,b)=>((order.indexOf(a)+1)||99)-((order.indexOf(b)+1)||99)||a.localeCompare(b))
let index='# 文档索引\n\n按目录列出 docs 下全部 Markdown，由 `npm run docs` 从各文件的一级标题生成，不要手改。\n\n## 入口\n\n- [Gregtory 文档](README.md)\n'
for(const d of dirs){
 const files=walk(join(docs,d)).sort((a,b)=>(b.endsWith(sep+'README.md')-a.endsWith(sep+'README.md'))||a.localeCompare(b))
 const head=existsSync(join(docs,d,'README.md'))?title(join(docs,d,'README.md')):d
 index+=`\n## ${head}（${d}/）\n\n`+files.map(f=>`- [${title(f)}](${posix(relative(docs,f))})`).join('\n')+'\n'
}
const file=join(docs,'INDEX.md'),problems=[]
if(!check)writeFileSync(file,index)
else if(!existsSync(file)||readFileSync(file,'utf8').replace(/\r\n/g,'\n')!==index)problems.push('docs/INDEX.md 不是最新的，运行 npm run docs')

// 标题锚点按 GitHub 的规则：小写，去掉标点，空格换成短横线；另收 <a id="…">。
const slug=h=>h.trim().toLowerCase().replace(/[`*_]/g,'').replace(/[^\p{L}\p{N}\s-]/gu,'').replace(/\s/g,'-')
const anchors=new Map()
function ids(p){
 if(!anchors.has(p)){
  const text=prose(readFileSync(p,'utf8'))
  anchors.set(p,new Set([...text.matchAll(/^#{1,6} (.+)$/gm)].map(m=>slug(m[1])).concat([...text.matchAll(/<a id="([^"]+)"/g)].map(m=>m[1]))))
 }
 return anchors.get(p)
}
const sources=[...walk(docs),...['README.md','AGENTS.md'].map(f=>join(root,f)).filter(existsSync)]
for(const p of sources){
 const text=prose(readFileSync(p,'utf8')).replace(/`[^`\n]*`/g,'')
 for(const [,link] of text.matchAll(/\]\(([^)\s]+)\)/g)){
  if(/^[a-z]+:/i.test(link))continue
  const [path,hash]=link.split('#'),target=path?resolve(dirname(p),decodeURI(path)):p,where=posix(relative(root,p))
  if(!existsSync(target)){problems.push(`${where}：链接目标不存在 ${link}`);continue}
  if(hash&&target.endsWith('.md')&&!ids(target).has(decodeURIComponent(hash)))problems.push(`${where}：锚点不存在 ${link}`)
 }
}
if(problems.length){console.error(problems.join('\n'));process.exit(1)}
console.log(check?`文档检查通过：${sources.length} 个文件`:`已写入 docs/INDEX.md`)
