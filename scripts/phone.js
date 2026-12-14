// 手机真机调试：经 adb 把手机的 localhost:5180 转到本机开发服务，手机上打开即可，也能装成 PWA。
// 用法：npm run phone -- [设备地址]。给了地址（如 192.168.1.20:5555）先 adb connect；没给就用唯一已连接的设备。
// 手机访问的是 localhost，Chrome 视为安全上下文，可以安装 PWA，来源固定、存档不丢。
import {execFileSync,spawn} from 'node:child_process'
const adb=process.env.ADB||'adb',addr=process.argv[2]||process.env.PHONE,port=5180,url=`http://localhost:${port}/`
const run=(...args)=>execFileSync(adb,addr?['-s',addr,...args]:args,{encoding:'utf8'}).trim()
try{
 if(addr)console.log(execFileSync(adb,['connect',addr],{encoding:'utf8'}).trim())
 run('reverse',`tcp:${port}`,`tcp:${port}`)
}catch(e){
 console.error('adb 失败：'+(e.stderr||e.message).toString().trim()+'\n确认手机已开无线调试并能连上，或用 USB 连接；多台设备时传入地址。')
 process.exit(1)
}
console.log(`已转发手机 localhost:${port} → 本机 ${port}`)
// 只监听 IPv4 回环：adb 反向转发连的是 127.0.0.1
const dev=spawn('npm run dev -- --host 127.0.0.1',{stdio:'inherit',shell:true})
dev.on('exit',code=>process.exit(code??0))
for(let i=0;i<300;i++){
 await new Promise(r=>setTimeout(r,1000))
 if(await fetch(`http://127.0.0.1:${port}/`).then(r=>r.ok,()=>false)){
  run('shell','am','start','-a','android.intent.action.VIEW','-d',url)
  console.log(`已在手机默认浏览器打开 ${url}。用 Chrome 打开时，菜单里选「添加到主屏幕」→「安装」即成独立应用。`)
  break
 }
}
