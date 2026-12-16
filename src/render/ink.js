// 描边色：物体自身颜色的深色。色相留着、饱和度加一点、稍微偏冷，最亮的通道一律压到 INK，
// 所以不管物体本身多亮，线都一样深。地图（着色器）和机器缩略图共用这一条规则。物品图标不走这里，深色边画在贴图里。
const INK=.18,RICH=1.35,COOL=[.94,.96,1.08],LUMA=[.3,.59,.11]
// 输入和返回都是 0–255 的屏幕颜色。
export function deep(r,g,b){
 const l=r*LUMA[0]+g*LUMA[1]+b*LUMA[2],c=[r,g,b].map((v,k)=>Math.max(0,l+(v-l)*RICH)*COOL[k]),top=Math.max(...c,13)
 return c.map(v=>Math.round(v/top*INK*255))
}
const vec=a=>`vec3(${a})`
export const DEEP=`vec3 deep(vec3 c){
 float l=dot(c,${vec(LUMA)});
 c=max(mix(vec3(l),c,${RICH}),0.)*${vec(COOL)};
 return c/max(max(c.r,max(c.g,c.b)),.05)*${INK};
}`
