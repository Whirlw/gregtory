// store.js 和 probe.js 共用：把 store-page.js 打包注入页面，和一个只有空白页的本机服务。
import {createServer} from 'node:http'
import {build} from 'esbuild'
const {outputFiles:[{text}]}=await build({entryPoints:['scripts/store-page.js'],bundle:true,write:false,format:'iife',target:'es2022'})
export const inject=page=>page.evaluate('globalThis.storeSource='+JSON.stringify(text)+';(0,eval)(storeSource)')
// 只听回环地址，用 localhost 打开就是安全上下文。
export const serve=port=>new Promise((ok,no)=>{
 const server=createServer((_,res)=>res.setHeader('content-type','text/html; charset=utf-8').end('<!doctype html><title>存储测试</title>'))
 server.once('error',no).listen(port,'127.0.0.1',()=>ok({url:`http://localhost:${port}/`,close:()=>{server.closeAllConnections();server.close()}}))
})
