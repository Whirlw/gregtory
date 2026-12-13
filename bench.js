import fs from 'node:fs'
import {chromium} from 'playwright'
import {pathToFileURL} from 'node:url'
import './build.js'
const b=await chromium.launch({channel:'chrome'})
try{
 const p=await b.newPage({viewport:{width:1440,height:900}})
 p.on('console',m=>console.log(m.text().slice(0,300)))
 p.on('pageerror',e=>console.log(e.message))
 await p.goto(pathToFileURL(process.cwd()+'/M-1-benchmark.html').href,{waitUntil:'commit'})
 await p.waitForFunction(()=>window.stats,null,{timeout:180000})
 const stats=await p.evaluate(()=>window.stats)
 console.log(stats.device)
 fs.writeFileSync('bench-'+(process.argv[2]||'current')+'.json',JSON.stringify(stats,null,2))
}finally{await b.close()}
