// 一键打开浏览器游戏：不打包，直接起开发服务（改了代码刷新即生效），就绪后用默认浏览器打开。
// 「开始游戏.cmd」双击即走这里。服务已在运行时只打开浏览器，不重复启动。
import {existsSync} from 'node:fs'
import {execSync,spawn} from 'node:child_process'
const url='http://localhost:5180/'
const up=()=>fetch(url).then(r=>r.ok,()=>false)
const open=()=>spawn('cmd',['/c','start','',url],{detached:true,stdio:'ignore'}).unref()
if(await up()){
 console.log('游戏服务已在运行，打开 '+url)
 open()
}else{
 if(!existsSync('node_modules')){console.log('首次运行，安装依赖…');execSync('npm ci',{stdio:'inherit'})}
 console.log('启动游戏服务（首次会编译 Rust 核心，稍等）…')
 const dev=spawn('npm run dev',{stdio:'inherit',shell:true})
 dev.on('exit',code=>process.exit(code??0))
 for(let i=0;i<600&&!await up();i++)await new Promise(r=>setTimeout(r,500))
 open()
 console.log('\n已在浏览器打开 '+url+'\n关掉这个窗口或按 Ctrl+C 即停止游戏服务。\n')
}
