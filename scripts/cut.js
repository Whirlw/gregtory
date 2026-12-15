// 从 Sonniss GDC 2017 的压缩包里剪出采集、机器和野外的音效。用法：npm run cut -- 放压缩包的文件夹 [输出文件夹，默认 sounds]
// 授权不许把音效单独分发，所以仓库里只有这份配方，没有声音，见 docs/operations/audio.md。压缩包不用解开，直接读里面要的那一段。
import {openSync,readSync,fstatSync,createReadStream,readdirSync,readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs'
import {createInflateRaw} from 'node:zlib'
import {join,resolve} from 'node:path'
import {createMp3Encoder} from 'wasm-media-encoders'
const R=48000
// 配方。src 是原素材的文件名，from 和 len 是从第几秒起、取几秒（len 按剪好的算），rate 是放慢到几倍，hp 和 lp 是切掉多少赫兹以下、以上。
// 响一下的：out 是结尾淡出几秒。几段叠成一个的写成数组，at 是晚几秒进来，gain 是它的峰值。
const hits={
 chop:{src:'Small Wood Pile, Smash.wav',from:.0075,len:1.2925},
 pull:{src:'Impacts Soft - Short, Crack.wav',from:.006,len:.305,rate:.8,out:.122},
 wood:{src:'Rustles - Pile, Debris 22.wav',from:.0075,len:.65148},
 mine:{src:'289_Foley_Footsteps_Rocks_Sneaker_Jump_Land_On_Two_Feet_Close.wav',from:0,len:.6,out:.24},
 stone:[
  {src:'289_Foley_Footsteps_Rocks_Sneaker_Jump_Land_On_Two_Feet_Close.wav',from:.998,len:.6275,rate:.8,out:.31375},
  {src:'289_Foley_Footsteps_Rocks_Sneaker_Jump_Land_On_Two_Feet_Close.wav',from:2.04175,len:.50917,rate:.9,out:.25458,at:.19,gain:.6},
 ],
 dig:{src:'Multiple Rock Hit Dirt_RBDII 07.wav',from:4.9,len:1.1},
 saw:{src:'hand sawing metal 2 stereo .wav',from:3,len:1.4,lp:8000},
 thud:{src:'Metal_Plate_Hit_02_06.wav',from:.0425,len:1.1575},
 broke:{src:'Metal_Jolt_Rattle_Scrape_52.wav',from:.1525,len:1.2975},
 hiss:{src:'Compressed Air 06 Hiss and Spurt.wav',from:.0125,len:.5375,lp:9000,out:.215},
}
// 一直循环的：一圈几秒以 audio.json 的 loop 为准，x 是头尾叠化几秒。over 再叠一层别的声音，gain 是它相对的响度。
// wide 是立体声，机器声都并成单声道。lufs 是剪好的响度，默认 -24。
const loops={
 fire:{src:'MEDIEVAL, Smithy - 24 - Bellows - Fire, oven accent.wav',from:62.2,x:1.08},
 blast:{src:'MEDIEVAL, Smithy - 24 - Bellows - Fire, oven accent.wav',from:63.52,x:1.2,rate:.8,
  over:{src:'Hvac,Ventilation,Exhaust,Industrial,Drone,Slight rumble,Loop.wav',from:45.6,x:1.2,gain:.5}},
 boiler:{src:'Gas Burner Stereo 4.wav',from:14,x:1.08,over:{src:'water_dropped_on_electric_stove_02.wav',from:7.3,x:1.08,gain:.5}},
 hammer:{src:'Machine_2_mono_02.wav',from:0,x:0,lp:9000},
 grind:{src:'SW016_Big_Machines_Coal-Dispatcher_Start_Speed_Up_Stop_Side_MKH8040.wav',from:5.4,x:1.2},
 miner:{src:'CEFA - Drone Bass Squeaky Cog Close 01.wav',from:0,x:.96},
 press:{src:'Medium Distance - Machine, Clicking, Air Compressor 01.wav',from:20.9,x:1.2},
 pump:{src:'Hvac,Heating,Pressure pump,Industrial,Whine,Slight rumble,Loop.wav',from:10.1,x:.96},
 wash:{src:'water river Guber small stream detailed close perspective stereoXY.wav',from:23.9,x:1.2,hp:60,lufs:-27.3},
 diesel:{src:'tractor Case II CX90 exterior engine on idle and off stereo M10.wav',from:2.8,x:.96},
 hum:{src:'air_conditioner_unit_exterior_01.wav',from:54.5,x:.96},
 well:{src:'ANTIQUE_MILL_WOOD_MECHANIC_01.wav',from:16.5,x:1.08},
 birds:{src:'birds_outside_002_wide.wav',from:17.5,x:1.2,hp:200,wide:1},
 grass:{src:'Wind,Ext,Breeze,Grass,Tall,Rustle,Buffeting.wav',from:3.5,x:1.2,hp:60,wide:1},
 breeze:{src:'Wind,Ext,Breeze,Treeline,Whoosh,Noise,Constant.wav',from:126.2,x:1.2,hp:60,wide:1},
 creek:{src:'FLWA 07 - Creek, water, flowing, splashing.wav',from:1.7,x:1.2,hp:60,wide:1},
}

// 压缩包末尾的目录：文件名对到它在哪个包、从哪开始。
function index(path,found){
 const fd=openSync(path,'r'),size=fstatSync(fd).size,get=(at,n)=>{const b=Buffer.alloc(n);readSync(fd,b,0,n,at);return b}
 const tail=get(Math.max(0,size-65557),Math.min(size,65557)),e=tail.lastIndexOf(Buffer.from('PK\x05\x06','latin1'))
 if(e<0)throw Error(path+' 不完整，重新下载这一包')
 const dir=get(tail.readUInt32LE(e+16),tail.readUInt32LE(e+12))
 for(let p=0;p+46<=dir.length&&dir.readUInt32LE(p)===0x02014b50;){
  const n=dir.readUInt16LE(p+28),name=dir.toString('utf8',p+46,p+46+n).trim().split(/[/\\]/).pop()
  found.set(name,{path,fd,packed:dir.readUInt16LE(p+10),size:dir.readUInt32LE(p+20),at:dir.readUInt32LE(p+42)})
  p+=46+n+dir.readUInt16LE(p+30)+dir.readUInt16LE(p+32)
 }
}
// 读 wav 从第 a 秒到第 b 秒，边解压边数，够了就停。超出文件的部分是静音。返回左右声道，单声道的只有左。
async function read(f,a,b){
 const h=Buffer.alloc(30);readSync(f.fd,h,0,30,f.at)
 const start=f.at+30+h.readUInt16LE(26)+h.readUInt16LE(28),raw=createReadStream(f.path,{start,end:start+f.size-1})
 const stream=f.packed?raw.pipe(createInflateRaw()):raw,list=[]
 let have=0,w,need=0
 for await(const c of stream){
  list.push(c);have+=c.length
  if(!w){const all=Buffer.concat(list);list.splice(0,list.length,all);w=header(all);if(w)need=w.at+Math.min(w.size,Math.ceil(b*w.rate)*w.align)}
  if(w&&have>=need)break
 }
 raw.destroy()
 if(!w||have<need)throw Error('读不出 '+f.path+' 里的素材，重新下载这一包')
 const d=Buffer.concat(list),s=Math.round(a*w.rate),n=Math.round(b*w.rate)-s,step=w.align/w.channels
 return {rate:w.rate,sides:Array.from({length:Math.min(2,w.channels)},(_,c)=>Float64Array.from({length:n},(_,i)=>{
  const p=w.at+(s+i)*w.align+c*step
  return s+i<0||p+step>need?0:step===3?d.readIntLE(p,3)/8388608:d.readInt16LE(p)/32768
 }))}
}
function header(b){
 let f
 for(let p=12;p+8<=b.length;){
  const id=b.toString('latin1',p,p+4),n=b.readUInt32LE(p+4)
  if(id==='data'){
   if(f.bits!==16&&f.bits!==24)throw Error('不认识的 wav：'+f.bits+' 位')
   return {...f,at:p+8,size:n}
  }
  if(id==='fmt '&&p+24<=b.length)f={channels:b.readUInt16LE(p+10),rate:b.readUInt32LE(p+12),align:b.readUInt16LE(p+20),bits:b.readUInt16LE(p+22)}
  p+=8+n+n%2
 }
}

function fft(re,im,back){
 const n=re.length
 for(let i=1,j=0;i<n;i++){
  let b=n>>1
  for(;j&b;b>>=1)j^=b
  j^=b
  if(i<j){let t=re[i];re[i]=re[j];re[j]=t;t=im[i];im[i]=im[j];im[j]=t}
 }
 for(let m=2;m<=n;m*=2){
  const h=m/2,c=new Float64Array(h),s=new Float64Array(h)
  for(let k=0;k<h;k++){const a=(back?2:-2)*Math.PI*k/m;c[k]=Math.cos(a);s[k]=Math.sin(a)}
  for(let i=0;i<n;i+=m)for(let k=0;k<h;k++){
   const p=i+k,q=p+h,x=re[q]*c[k]-im[q]*s[k],y=re[q]*s[k]+im[q]*c[k]
   re[q]=re[p]-x;im[q]=im[p]-y;re[p]+=x;im[p]+=y
  }
 }
}
// 取出一段素材：降到 48 kHz、切高低频、放慢。返回 len 个采样的左右声道（不要立体声就只有一个）。
async function take(found,{src,from,rate=1,hp=70,lp=15000},len,wide){
 // 前后多读半秒，免得滤波在切口上留下响声。
 const lead=.5,w=await read(found.get(src),from-lead,from+len/R*rate+lead),q=w.rate/R
 if(!Number.isInteger(q)||q&(q-1))throw Error(src+' 的采样率是 '+w.rate)
 let [l,r=l]=w.sides
 if(!wide){l=l.map((v,i)=>(v+r[i])/2);r=null}
 let n=1
 while(n<l.length)n*=2
 // 滤波的系数是实数，左右声道可以放在实部和虚部里一次做完。
 const re=new Float64Array(n),im=new Float64Array(n);re.set(l);if(r)im.set(r)
 fft(re,im)
 const m=n/q,a=new Float64Array(m),b=new Float64Array(m)
 for(let k=1-m/2;k<m/2;k++){
  const f=Math.abs(k)*w.rate/n*rate,g=f?1/Math.sqrt(1+(hp/f)**6)/Math.sqrt(1+(f/lp)**8)/n:0,i=(k+n)%n,j=(k+m)%m
  a[j]=re[i]*g;b[j]=im[i]*g
 }
 fft(a,b,true)
 return (wide?[a,b]:[a]).map(x=>Float64Array.from({length:len},(_,i)=>{const p=lead*R+i*rate,k=Math.floor(p),t=p-k;return x[k]*(1-t)+(x[k+1]??0)*t}))
}
// 剪一圈：多取 x 秒，叠到开头上，尾巴就接得上头。两段越像，叠起来越响，按相似程度压回去。
async function ring(found,c,n,wide){
 const k=Math.round(c.x*R),s=await take(found,c,n+k,wide),mid=i=>s.reduce((t,x)=>t+x[i],0)
 let ab=0,aa=1e-12,bb=1e-12
 for(let i=0;i<k;i++){const a=mid(i),b=mid(n+i);ab+=a*b;aa+=a*a;bb+=b*b}
 const like=Math.max(0,ab/Math.sqrt(aa*bb))
 return s.map(x=>{
  const y=x.slice(0,n)
  for(let i=0;i<k;i++){const t=i/(k-1);y[i]=(x[i]*Math.sqrt(t)+x[n+i]*Math.sqrt(1-t))/Math.sqrt(1+2*Math.sqrt(t*(1-t))*like)}
  return y
 })
}
// 响度按 BS.1770 的加权算，接近耳朵听到的。turns 是转几圈，循环的声音转第二圈时滤波器才稳。
function weigh(x,turns=1){
 const n=x.length,y=new Float64Array(n)
 let a1=0,a2=0,b1=0,b2=0
 for(let i=0;i<n*turns;i++){
  const a=x[i%n]+1.69065929318241*a1-.73248077421585*a2,u=1.53512485958697*a-2.69169618940638*a1+1.19839281085285*a2
  const b=u+1.99004745483398*b1-.99007225036621*b2
  y[i%n]=b-2*b1+b2;a2=a1;a1=a;b2=b1;b1=b
 }
 return y
}
const power=x=>x.reduce((t,v)=>t+v*v,0)/x.length,peak=s=>s.reduce((t,x)=>x.reduce((m,v)=>Math.max(m,Math.abs(v)),t),0)
// 响一下的：各段叠好，最响的 50 毫秒对到 -16 dB，超出峰值的软压。
async function hit(found,parts){
 const cuts=[]
 for(const c of parts){
  const n=Math.round(c.len*R),[x]=await take(found,c,n),a=96,b=Math.round((c.out??.25)*R)
  for(let i=0;i<a;i++)x[i]*=i/(a-1)
  for(let i=0;i<b;i++)x[n-b+i]*=Math.cos(i/(b-1)*Math.PI/2)**2
  cuts.push({x,at:Math.round((c.at??0)*R),g:(c.gain??1)/peak([x])})
 }
 const y=new Float64Array(Math.max(...cuts.map(c=>c.at+c.x.length)))
 for(const {x,at,g} of cuts)for(let i=0;i<x.length;i++)y[at+i]+=x[i]*g
 const pad=new Float64Array(y.length+12000);pad.set(y)
 const k=weigh(pad);let most=0
 for(let i=0;i+2400<=k.length;i+=2400)most=Math.max(most,power(k.subarray(i,i+2400)))
 const g=10**(-16/20)/Math.sqrt(most),top=peak([y])*g/.84
 return [y.map(v=>top>1?Math.tanh(v*g/.84*.9)*.84/Math.tanh(top*.9):v*g)]
}
// 循环的：整圈对到同一个响度，两头各多带 0.15 秒绕回来的内容，mp3 解码多出空白也接得上。
async function loop(found,c,n){
 const s=await ring(found,c,n,c.wide)
 if(c.over){
  const o=await ring(found,c.over,n,c.wide)
  s.forEach((x,k)=>{const g=c.over.gain*Math.sqrt(power(x)/power(o[k]));for(let i=0;i<n;i++)x[i]+=o[k][i]*g})
 }
 const g=10**(((c.lufs??-24)+.691-10*Math.log10(s.reduce((t,x)=>t+power(weigh(x,3)),0)))/20),hard=peak(s)*g>.84,p=.15*R
 return s.map(x=>Float64Array.from({length:n+2*p},(_,i)=>{const v=x[(i-p+n)%n]*g;return hard?Math.tanh(v/.84)*.84:v}))
}
async function mp3(s){
 const e=await createMp3Encoder(),out=[]
 e.configure({sampleRate:R,channels:s.length,bitrate:s.length>1?128:96})
 out.push(Buffer.from(e.encode(s.map(x=>Float32Array.from(x)))));out.push(Buffer.from(e.finalize()))
 return Buffer.concat(out)
}

const [,,from,to='sounds']=process.argv
if(!from||!existsSync(from))throw Error('用法：npm run cut -- 放 GDC 2017 压缩包的文件夹 [输出文件夹]')
const {world}=JSON.parse(readFileSync('public/audio/audio.json','utf8')),found=new Map()
for(const f of readdirSync(from))if(/\.zip$/i.test(f))index(join(from,f),found)
const lost=[...new Set([...Object.values(hits),...Object.values(loops)].flat().flatMap(c=>c.over?[c.src,c.over.src]:[c.src]))].filter(f=>!found.has(f))
if(lost.length)throw Error('这些素材没找到，要 GDC 2017 的第 1、3、4、5、6、7、8 包：\n'+lost.join('\n'))
mkdirSync(to,{recursive:true})
const save=async(name,s)=>{writeFileSync(join(to,name+'.mp3'),await mp3(s));console.log(name+' '+(s[0].length/R).toFixed(2)+' 秒')}
for(const [name,c] of Object.entries(hits))await save(name,await hit(found,[c].flat()))
for(const [name,c] of Object.entries(loops))await save(name,await loop(found,c,Math.round(Object.values(world).find(w=>w.file==='world/'+name+'.mp3').loop*R)))
console.log('剪好了。在 .env.local 里写一行：FACTORY_SOUNDS='+resolve(to).replaceAll('\\','/'))
