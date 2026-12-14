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
 // 单独的目标目录，免得两套工具链互相覆盖 target/release
 cargo('build','--locked','--release','-p','desktop','--target-dir','target/desktop')
 mkdirSync('release',{recursive:true})
 copyFileSync('target/desktop/release/desktop.exe','release/分层工厂.exe')
 console.log('已生成 release/分层工厂.exe')
}
else if(mode) cargo(...process.argv.slice(2))
else{
 cargo('build','--locked','--release','--target','wasm32-unknown-unknown','-p','runtime-wasm')
 mkdirSync('public',{recursive:true})
 copyFileSync('target/wasm32-unknown-unknown/release/runtime_wasm.wasm','public/core.wasm')
}
