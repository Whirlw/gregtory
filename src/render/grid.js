// 坐标换算，画面这一侧只有这一处。
// 格号是一格的编号，界面各模块之间都传它：选中、悬停、路径、虚影、拾取。固定大小的地图里它就是核心用的线性索引；
// 没有边界的世界里是坐标低 20 位拼起来的数，离镜头 2^18 格以内不会重号，换回绝对坐标靠镜头所在的格。
// x、y 是镜头所在的格（世界原点），显卡只收减掉它之后的坐标。固定大小的地图里原点不动，永远是 0。
export const BLOCK=32,MIN=-(2**31),MAX=2**31-1,REACH=2**18
// 按世界位置取的花纹都有周期，坐标先按周期折回来再算，离原点多远都一样准：着色器里是 HOME 格，单精度够用；
// 内存里烘的地面和摆放的随机数是 TURN 格，它是两边全部周期的公倍数，相隔整数个 TURN 的两处画面完全相同。
export const HOME=2016,TURN=191520
export const mod=(a,n)=>{const r=a%n;return r<0?r+n:r}
// 折到 [-n/2, n/2)：原点附近的坐标不变。
export const wrap=(a,n=TURN)=>{const r=mod(a,n);return r*2<n?r:r-n}
// 西北角对齐到边长 s（2 的幂）的坐标。
export const snap=(a,s=BLOCK)=>a-(a&s-1)
export function bounded([w,h,n]){
 return {
  endless:false,w,h,n,x:0,y:0,
  index:(x,y,z)=>x>=0&&x<w&&y>=0&&y<h?x+w*(y+z*h):-1,
  point:i=>[i%w,Math.floor(i/w)%h,Math.floor(i/(w*h))],
 }
}
const W=2**20,M=W-1
export function endless(n){
 const near=(low,at)=>{const d=low-(at&M)&M;return at+(d<W/2?d:d-W)}
 return {
  endless:true,w:Infinity,h:Infinity,n,x:0,y:0,
  index(x,y,z){return x>=MIN&&x<=MAX&&y>=MIN&&y<=MAX&&z>=0&&z<n?(x&M)+W*((y&M)+W*z):-1},
  point(i){const r=Math.floor(i/W);return [near(i%W,this.x),near(r%W,this.y),Math.floor(r/W)]},
 }
}
