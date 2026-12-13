import {existsSync,mkdirSync,copyFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
const env=process.env
if(existsSync('.tools/cargo/bin/cargo.exe')){
 env.CARGO_HOME=resolve('.tools/cargo')
 env.RUSTUP_HOME=resolve('.tools/rustup')
 env.RUSTUP_TOOLCHAIN='1.90.0-x86_64-pc-windows-gnu'
 env.PATH=resolve('.tools/cargo/bin')+';'+env.PATH
}
const cargo=(...args)=>execFileSync('cargo',args,{stdio:'inherit'})
if(process.argv[2]) cargo(...process.argv.slice(2))
else{
 cargo('build','--locked','--release','--target','wasm32-unknown-unknown','-p','runtime-wasm')
 mkdirSync('public',{recursive:true})
 copyFileSync('target/wasm32-unknown-unknown/release/runtime_wasm.wasm','public/core.wasm')
}
