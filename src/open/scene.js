// 开放世界现在只有一种开局：生成的大地图，出生区是原来的开局地图。库存 60 格不在存档里，每次打开由这里给。
const SLOTS=60,HEIGHT=64
export const SCENE={scenario:'start',slots:SLOTS}
// 导入时认识的场景。
export const SCENARIOS={start:{slots:SLOTS}}
const FULL=(1n<<64n)-1n
// 种子是 64 位数。填的是数字就照用，是字就算一个出来（FNV-1a），同样的字总是同样的地图；空着随机。
export function seedOf(text){
 text=text.trim()
 if(!text){const a=crypto.getRandomValues(new Uint32Array(2));return String(BigInt(a[0])<<32n|BigInt(a[1]))}
 if(/^\d{1,20}$/.test(text)&&BigInt(text)<=FULL)return String(BigInt(text))
 let h=0xcbf29ce484222325n
 for(const b of new TextEncoder().encode(text))h=(h^BigInt(b))*0x100000001b3n&FULL
 return String(h)
}
export const setupOf=(mode,seed)=>({scenario:'start',mode,height:HEIGHT,slots:SLOTS,stock:mode==='sandbox'?null:{},
 generator:{id:'wild',version:1,seed:seedOf(seed),params:{template:{id:'start',version:1}}}})
