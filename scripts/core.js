import {existsSync,mkdirSync,copyFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
const env=process.env,mode=process.argv[2]
if(existsSync('.tools/cargo/bin/cargo.exe')){
 env.CARGO_HOME=resolve('.tools/cargo')
 env.RUSTUP_HOME=resolve('.tools/rustup')
 // 桌面外壳依赖的 windows 包在 GNU 目标下要用 dlltool 和汇编器，自带工具链缺后者，所以只有它走 MSVC
 env.RUSTUP_TOOLCHAIN='1.90.0-x86_64-pc-windows-'+(mode==='desktop'?'msvc':'gnu')
 env.PATH=resolve('.tools/cargo/bin')+';'+env.PATH
}
const cargo=(...args)=>execFileSync('cargo',args,{stdio:'inherit'})
if(mode==='desktop'){
 // desktop debug 出调试版：开着开发者工具、右键菜单和浏览器快捷键
 const debug=process.argv[3]==='debug',out='release/Gregtory'+(debug?'-debug':'')+'.exe'
 // 单独的目标目录，免得两套工具链互相覆盖 target/release
 cargo('build','--locked',...(debug?[]:['--release']),'-p','desktop','--target-dir','target/desktop')
 mkdirSync('release',{recursive:true})
 copyFileSync('target/desktop/'+(debug?'debug':'release')+'/desktop.exe',out)
 // 第三方的许可证要随程序一起给出去
 copyFileSync('public/licenses.txt','release/licenses.txt')
 console.log('已生成 '+out)
}
else if(mode) cargo(...process.argv.slice(2))
else{
 cargo('build','--locked','--release','--target','wasm32-unknown-unknown','-p','runtime-wasm')
 mkdirSync('public',{recursive:true})
 copyFileSync('target/wasm32-unknown-unknown/release/runtime_wasm.wasm','public/core.wasm')
}
