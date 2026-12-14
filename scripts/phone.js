// 手机真机调试：开发服务会自动给连上的安卓设备做 adb reverse（scripts/adb.js），这里负责连上手机并在它的默认浏览器打开游戏。
// 用法：npm run phone -- [设备地址]。给了地址（如 192.168.1.20:5555）先 adb connect；没给就用环境变量 PHONE 或唯一已连接的设备。
// 开发服务已在运行就不重复启动。手机访问的是 localhost，浏览器视为安全上下文，可以安装 PWA，来源固定、存档不丢。
import {execFileSync,spawn} from 'node:child_process'
const adb=process.env.ADB||'adb',addr=process.argv[2]||process.env.PHONE,port=5180,url=`http://localhost:${port}/`
const run=(...args)=>execFileSync(adb,addr?['-s',addr,...args]:args,{encoding:'utf8'}).trim()
const up=()=>fetch(url).then(r=>r.ok,()=>false)
try{
 if(addr)console.log(execFileSync(adb,['connect',addr],{encoding:'utf8'}).trim())
 run('reverse',`tcp:${port}`,`tcp:${port}`)
}catch(e){
 console.error('adb 失败：'+(e.stderr||e.message).toString().trim()+'\n确认手机已开无线调试并能连上，或用 USB 连接；多台设备时传入地址。')
 process.exit(1)
}
console.log(`已转发手机 localhost:${port} → 本机 ${port}`)
if(!await up()){
 const dev=spawn('npm run dev',{stdio:'inherit',shell:true,env:addr?{...process.env,PHONE:addr}:process.env})
 dev.on('exit',code=>process.exit(code??0))
 for(let i=0;i<600&&!await up();i++)await new Promise(r=>setTimeout(r,500))
}
run('shell','am','start','-a','android.intent.action.VIEW','-d',url)
console.log(`已在手机默认浏览器打开 ${url}。菜单里选「添加到主屏幕」或「安装」即成独立应用。`)
