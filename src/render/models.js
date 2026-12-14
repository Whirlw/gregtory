import * as T from 'three'
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import {hasTile} from './art.js'
import {turn} from './chunks.js'

// 模型坐标以 1/16 格为单位：x 向东，y 向南（默认镜头看到的正面），h 向上，各取 0–16。
// 贴图按格内位置投影，1 单位对应 1 个贴图像素；颜色只留给材料色和以后的机器阶位。
// GAP 是层间空隙的一半：层高 1.16 格，格内模型高 16。
const U=1/16,GAP=1.28,STEEL=0x9aa1a9,LIGHT=0xc9ced4,DARK=0x565b63,RUBBER=0x33363b,COPPER=0xd9823f,CERAMIC=0xe9e2d0
const faces=['e','w','t','b','s','n']
const axes=[['z',-1,'y',1],['z',1,'y',1],['x',1,'z',-1],['x',1,'z',1],['x',1,'y',1],['x',-1,'y',1]]
const dirs=[[1,0],[0,1],[-1,0],[0,-1]]
const clamp=v=>Math.min(1,Math.max(0,v))
function project(mid,size,t){
 const lo=mid-size/2
 return clamp(lo-Math.floor(lo+1e-6)+size*t)
}
// 材质表。k 是类别：1 金属、2 漆面、3 橡胶、4 玻璃、5 流体、6 发光、7 木、8 砖石；c 是底色。w、g 两个参数的意思按类别分：
// 金属、漆面、橡胶：w 是新旧，0 全新，1 很旧；g 是光洁度，0 粗糙、1 镜亮。
// 光洁度是同一类里拉开差别用的：铸铁和不锈钢都是金属，只靠底色深浅分不开；粗的反射弱、颗粒重、没有拉丝，亮的反过来。
// 玻璃：w 是留下的像素比例（其余按有序抖动挖掉，透出后面），g 不用。
// 流体：w 是不透明度，1 不透明，小于 1 时同玻璃一样抖动挖掉；g 是流速，0 静止只有波纹，1 最快（每跳一下前进一单位）。
// 发光：w 是闪法，0 常亮，0.5 左右慢闪（约 1 秒亮 1 秒暗，暗时不全黑），1 像火一样乱跳；g 不用。
// 木：w 是新旧，越旧板与板的深浅差得越多；g 不用。
// 砖石：w 是新旧，越旧砖与砖的深浅差得越多；g 选纹理，0 是砖缝，1 是混凝土那样的颗粒。
// 类别决定受光分几档、有没有高光、表面带什么纹理，都在下面的着色器里；零件只说自己是哪种材质。
const mt=(k,c,w=.3,g=.5)=>({k,c,w,g})
export const M={
 cast:mt(1,0x474a50,.5,.1),iron:mt(1,0x5a6068,.4,.4),steel:mt(1,0x8e969e,.3,.7),bright:mt(1,0xaab1b8,.1,1),
 copper:mt(1,0xc7793d,.3,.7),
 grey:mt(2,0x7f8a90,.18),blue:mt(2,0x4d6689),warn:mt(2,0xe0a422,.5),ceramic:mt(2,0xe6dfcd,.1),
 rubber:mt(3,0x34373c,.3,.6),pit:mt(3,0x1f2226,.3,0),
 glass:mt(4,0x7fb4c6,.5,0),
 water:mt(5,0x2f78b8,1,.3),slurry:mt(5,0x6e6556,1,.12),
 lampOk:mt(6,0x4fe36a,0,0),lampBusy:mt(6,0xffb02e,.5,0),fire:mt(6,0xff7424,1,0),
 wood:mt(7,0x8e6842,.5,0),
 brick:mt(8,0x96523f,.5,0),firebrick:mt(8,0xc4a272,.4,0),concrete:mt(8,0x8b8e8c,.3,1),ore:mt(8,0x5f5348,.6,1),
}
// 随时间变的材质：流体都算（波纹流动、亮点跳动），发光只算会闪的。重画策略按它决定视野里要不要定时重画（见 view.js）。
const moving=(k,w)=>k===5||k===6&&w>0
// 材质着色：接在通用材质后面，类别不为 0 的零件改用这里算出的颜色，贴图零件照旧。
// 每个面先按受光定三档底亮度（阴影里一律落到暗档），再叠上面内的明暗落差、横纹和颗粒，合起来量化成几档；
// 档与档的交界因此是参差的硬边，不是直线。高光在量化之后叠加，自己也分档。法线用零件自己的面法线，不用屏幕导数，免得整面正好卡在阈值上时出噪点。
//高光按法线查：镜头是正交的，视线方向固定，半角向量也就固定。
// face 是零件表面上的二维位置和这个面的长宽，单位是 1/16 格，所以纹理的粗细不随零件大小变；
// 面内弯曲始终按连续坐标算，只有细纹、颗粒和磨损随像素覆盖范围淡出。
// 材质测试场景（?lab，见 src/swatch.js）调的全局倍数和开关：各类别自己的常数仍写在下面，这里只乘在上面。
// 只有测试场景给材质加 LAB 宏，它们才是 uniform；平时是字面量 1 和 0，编译时折掉，画面和没有这些量时逐位相同。
// 不能平时也用值为 1 的 uniform：D3D 下乘一个 uniform 会挡住常数折叠、改变乘加的合并方式，实测几万个像素差最低一位。
const knobs={uBend:{value:1},uRows:{value:1},uGrain:{value:1},uWorn:{value:1},uEnv:{value:1},uSpec:{value:1},uSteps:{value:0},uQuant:{value:1}}
// 发光件的亮度：按闪法 w、时间 t 和每台机器自己的相位 ph 取。主画面和泛光用的发光缓冲（view.js 的编号那一遍）各算一次，必须同一个式子。
const HASH='float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}'
export const LEVEL=HASH+`
float level(float w,float t,float ph){
 if(w>.75){float h=hash(vec2(t,floor(ph*997.)));return h<.34?.62:h<.67?.8:1.;}
 if(w>.25)return mod(floor((t+floor(ph*20.))/10.),2.)<.5?1.:.38;
 return 1.;
}`
// 4×4 拜耳矩阵，按画布像素取抖动阈值：玻璃的透明和泛光的分档过渡（view.js）共用。
export const BAYER=`float bayer(vec2 p){
 ivec2 i=ivec2(mod(p,4.));
 int k=i.x+i.y*4;
 float v=k==0?0.:k==1?8.:k==2?2.:k==3?10.:k==4?12.:k==5?4.:k==6?14.:k==7?6.:k==8?3.:k==9?11.:k==10?1.:k==11?9.:k==12?15.:k==13?7.:k==14?13.:5.;
 return (v+.5)/16.;
}`
const SURFACE=`
#ifdef LAB
uniform float uBend,uRows,uGrain,uWorn,uEnv,uSpec,uSteps,uQuant;
#else
#define uBend 1.
#define uRows 1.
#define uGrain 1.
#define uWorn 1.
#define uEnv 1.
#define uSpec 1.
#define uSteps 0.
#define uQuant 1.
#endif
uniform float uTick;
`+LEVEL+`
// 世界空间的厂房倒影。用方向分量构造连续亮带，避免方位角接缝和随机块的跳变。最后与受光一起分档。
float env(vec3 r){
 float sky=mix(.52,.78,smoothstep(-.4,.65,r.y));
 float horizon=1.-smoothstep(.025,.18,abs(r.y-.055));
 float wall=1.-smoothstep(.06,.31,abs(r.y+.18));
 float pillar=1.-smoothstep(.035,.16,abs(r.x+.34*r.z));
 float roof=1.-smoothstep(.035,.18,abs(r.y-.64-.18*r.x));
 return sky+.62*horizon-.32*wall+.54*roof-.26*pillar*(1.-smoothstep(.4,.85,abs(r.y)));
}
vec3 surface(vec3 base,vec3 N,vec3 L,float s,vec3 m,vec4 f,vec3 P){
 // 背着太阳的面一律算在阴影里。阴影图在这种面上正好落在明暗交界，查出来时有时无，镜头稍微一动就翻，整面跟着跳。
 if(dot(N,L)<.02)s=0.;
 float lit=dot(N,L)*s;
 vec2 u1=dFdx(f.xy),u2=dFdy(f.xy),w=sqrt(u1*u1+u2*u2);
 float q=max(w.x,w.y),e=1e3;
 bool tube=f.z>0.&&f.w<0.,metal=m.x<1.5,paint=m.x>1.5&&m.x<2.5,sun=lit>.16;
 if(f.z>0.)e=min(f.x,f.z-f.x);
 if(f.w>0.)e=min(e,min(f.y,f.w-f.y));
 // 每类材质：三档底亮度、面内明暗的落差、横纹和颗粒的强弱、高光的宽窄和强弱、亮边的强弱、量化的档数。
 vec3 lv=paint?vec3(.5,.77,1.):vec3(.46,.6,.82);
 // 光洁度 m.z：金属越亮拉丝越明显、颗粒越细；橡胶越光颗粒越淡。
 float rows=(metal?mix(.02,.14,m.z):paint?.035:0.)*uRows,grain=(metal?mix(.1,.025,m.z):paint?.012:mix(.12,.05,m.z))*uGrain,steps=(metal?7.:paint?12.:7.)+uSteps;
 float b=lit>.62?lv.z:sun?lv.y:lv.x,spec=0.,worn=0.;
 // 纹理固定在零件上。横纹只看跨纹方向，一条长边斜向镜头时也能保留清晰的拉丝。
 vec2 g=floor(f.xy)+.5;
 float k=(hash(g)-.5)*(1.-smoothstep(.55,1.,q));
 float row=(hash(vec2(1.,g.y))-.5)*(1.-smoothstep(.65,1.,w.y));
 if(e<1.&&min(f.z,f.w)>3.&&hash(vec2(g.x+g.y,2.)+floor(g/3.))<m.y)worn=(1.-smoothstep(.75,1.,q))*uWorn;
 vec2 n=vec2(f.z>0.?f.x/f.z-.5:f.x*.04,f.w>0.?f.y/f.w-.5:f.y*.04);
 if(tube)n=vec2(0.);
 // 法线沿面内位置略微弯一点，金属和漆面共用：正交镜头下平面只有一个反射方向，不弯的话反射和高光整面同亮同暗。
 vec3 nn=N,H=normalize(L+vec3(0.,0.,1.));
 if(m.x<2.5){
  vec3 p1=dFdx(P),p2=dFdy(P);
  vec3 T=p1*u2.y-p2*u1.y,B=p2*u1.x-p1*u2.x;
  float tl=length(T),bl=length(B);
  // P 是指向相机的向量，消除面坐标轴交换和正反面带来的符号差异。
  float hand=sign(u2.x*u1.y-u1.x*u2.y);
  // 只跨着纹路弯（像一张微微卷起的板）：两个方向都弯的话板面成了鼓包，反射绕着面心成环，太阳高光成了一团不规则的亮斑；
  // 只弯一个方向，反射和高光都是顺着纹路的直带。
  if(tl>0.&&bl>0.)nn=normalize(N+hand*B/bl*(n.y*.6*uBend+row*rows));
 }
 vec3 R=(vec4(reflect(vec3(0.,0.,-1.),nn),0.)*viewMatrix).xyz;
 // 高光只出在朝着太阳的面上：半角高光本身不管面是否背光，镜头转到合适的角度，背光面也会整面亮起来。
 float face=s*smoothstep(0.,.2,dot(N,L));
 if(metal){
  // 金属不用面内的假明暗：亮度来自真的反射。镜头是正交的，一个平面上视线和法线都不变，整面会同亮同暗，
  // 所以让法线沿面内位置略微弯一点（像一块微微鼓起的板），再按横纹抖一下，反射就会在面上扫过去，转镜头时是一条带子在移动，不是整面跳变。
  // 圆柱本身的法线就绕着轴变，不再沿轴弯：沿轴一弯，高光的边就成了斜线，量化后是一排三角形锯齿。
  // 粗糙的金属（铸铁）以漫反射为主，反射只剩一点；亮的金属（不锈钢）反过来。亮度压在 1.06 以内：
  // 朝上的面反射的正好是天窗那一带，不压的话亮钢的顶面整片顶到纯白，和钢分不开，面上的反射带也看不见了。
  b=.16+mix(.46,.26,m.z)*max(dot(nn,L),0.)*s+mix(.2,.52,m.z)*env(R)*(s>.5?1.:.6)*uEnv+k*grain+worn*(sun?.14:0.);
  b=min(b,1.06);
  spec=pow(max(dot(nn,H),0.),mix(8.,110.,m.z*m.z))*face*mix(.5,1.3,m.z)*uSpec;
 }else{
  // 漆面：底下是平整的漫反射，面内只有很缓的落差和极细的颗粒；上面一层清漆，淡淡映出环境，带一道宽而软的真高光。橡胶只有颗粒。
  // 面内落差只跨着纹路走，和清漆的反射带同向：以前斜着从一角落到对角，分档后是一条斜的明暗交界，像板子折了一道。
  b+=-n.y*(paint?.05:.1)*(sun?1.:.4)+k*grain-worn*.22;
  if(paint){
   b+=(env(R)-.66)*.14*(s>.5?1.:.5)*uEnv;
   spec=pow(max(dot(nn,H),0.),26.)*face*.95*uSpec;
  }
 }
 // uQuant 为 0 时不分档，只在测试场景里用来看分档前的连续亮度。
 if(uQuant>.5)b=floor(b*steps+.5)/steps;
 vec3 c=base*b*mix(vec3(.92,.98,1.14),vec3(1.08,1.04,.97),clamp(b,0.,1.));
 return c+(uQuant>.5?floor(min(spec,1.)*3.+.5)/3.:min(spec,1.))*(metal?.7*mix(base,vec3(1.),.85):.3*mix(base,vec3(1.),.7));
}
// 下面三类（玻璃、流体、发光）单独成一个函数，不并进 surface：surface 的写法一动，D3D 编出来的指令就可能变，前三类的像素跟着差最低一位。
// 半透明一律用有序抖动：4×4 拜耳矩阵按画布像素取阈值，比例 a 以下的像素留下，其余丢弃。深度、阴影、描边、编号缓冲都不用改。
// 0.5 时正好是棋盘格。
`+BAYER+`
// uTick 是整数的时间（每秒 10 跳，见 view.js 的 paint），流动和闪烁都按它一格一格跳，不做平滑过渡。vPhase 是每台机器自己的相位，一排同样的灯不一齐闪。
vec3 extra(vec3 base,vec3 N,vec3 L,float s,vec3 m,vec4 f,vec3 P){
 // 发光：不受光、不受影、不分档，只按闪法调亮度。
 if(m.x>5.5){
  float b=level(m.y,uTick,vPhase);
  return base*b;
 }
 if(dot(N,L)<.02)s=0.;
 float lit=clamp(dot(N,L),0.,1.)*s;
 // 导数在丢弃像素之前取：丢弃之后相邻像素的值没有定义。
 vec2 u1=dFdx(f.xy),u2=dFdy(f.xy),w=sqrt(u1*u1+u2*u2);
 float q=max(w.x,w.y),fade=1.-smoothstep(.55,1.,q),hole=bayer(gl_FragCoord.xy);
 bool sun=lit>.16;
 if(m.x>4.5){
  // 流体：底色乘一个平的亮度（影子里暗一档），不分三档。不透明度小于 1 时同玻璃一样抖动挖掉。
  if(hole>=m.y)discard;
  // 纹理在 1/16 格的面内格上：跨着长边的硬边波纹，波峰亮一点、波谷暗一点，间距 4 单位，每两行按 hash 错开 0–1 单位。
  // 逐行错开的话缩放 1 时一单位只有 2 个画布像素，波纹碎成噪点，看不出是一道一道的。
  // 有流速时整片沿 f.x 每跳前进整数个单位。
  vec2 c=floor(f.xy);
  c.x-=floor(uTick*m.z);
  float p=mod(c.x+floor(hash(vec2(floor(c.y*.5),5.))*2.),4.);
  float b=(sun?1.:.72)+(p<1.?.12:p>=2.&&p<3.?-.1:0.)*fade;
  vec3 col=base*b;
  // 稀疏的近白亮点，只在受光面上，每 3 跳整体换一批格子。
  float t=floor(uTick/3.);
  if(sun&&hash(c+vec2(t*7.,t*13.))>.988)col=mix(col,mix(base,vec3(1.),.85),fade);
  return col;
 }
 // 玻璃：留下的像素是底色提亮的一层薄色，随受光略有明暗，不分档；面边一圈 1 单位宽的亮线，和反光带一样不挖空。
 // 反光：沿用金属的弯法线，平板上是一条随镜头移动的带子，不是整面闪。管子绕圈方向没有边，只沿轴的两端有亮线。
 float e=1e3;
 if(f.z>0.)e=min(f.x,f.z-f.x);
 if(f.w>0.)e=min(e,min(f.y,f.w-f.y));
 vec2 n=vec2(f.z>0.?f.x/f.z-.5:f.x*.04,f.w>0.?f.y/f.w-.5:f.y*.04);
 if(f.z>0.&&f.w<0.)n=vec2(0.);
 vec3 nn=N,H=normalize(L+vec3(0.,0.,1.));
 vec3 p1=dFdx(P),p2=dFdy(P);
 vec3 T=p1*u2.y-p2*u1.y,B=p2*u1.x-p1*u2.x;
 float tl=length(T),bl=length(B),hand=sign(u2.x*u1.y-u1.x*u2.y);
 if(tl>0.&&bl>0.)nn=normalize(N+hand*B/bl*n.y*.6*uBend);
 vec3 R=(vec4(reflect(vec3(0.,0.,-1.),nn),0.)*viewMatrix).xyz;
 float face=s*smoothstep(0.,.2,dot(N,L));
 float glint=env(R)*(s>.5?1.:.7)*uEnv+pow(max(dot(nn,H),0.),40.)*face*uSpec;
 // 阈值高于天空加半条天窗带：低俯角时竖直的面整片都映着天窗，阈值低了整面发白。
 if(glint>1.3)return mix(base,vec3(1.),.8);
 if(e<max(.5,q))return mix(base,vec3(1.),.3)*(.8+.2*lit);
 if(hole>=m.y)discard;
 return base*(.5+.3*lit);
}
// 木和砖石也单独成一个函数，理由同上。两类都没有高光和反射，亮度只有受光三档加纹理，合起来量化。
// seam：周期 p、宽 1 单位的缝，在以 x 为中心、宽 q 的一个画布像素里占多少。按面积算而不是按像素中心取，
// 缝比一个像素窄时是一条均匀变淡的线，不会断成一截一截、镜头一动就闪。
float seam(float x,float p,float q){
 q=max(q,1e-3);
 float a=(x-q*.5)/p,b=(x+q*.5)/p;
 return clamp((floor(b)-floor(a)+min(fract(b)*p,1.)-min(fract(a)*p,1.))/q,0.,1.);
}
vec3 rough(vec3 base,vec3 N,vec3 L,float s,vec3 m,vec4 f,vec3 P){
 if(dot(N,L)<.02)s=0.;
 float lit=dot(N,L)*s;
 vec2 u1=dFdx(f.xy),u2=dFdy(f.xy),w=sqrt(u1*u1+u2*u2);
 float q=max(w.x,w.y),fade=1.-smoothstep(.55,1.,q),far=1.-smoothstep(2.,4.,q);
 float b=lit>.62?.94:lit>.16?.72:.5,j=0.;
 float k=(hash(floor(f.xy)+.5)-.5)*fade;
 if(m.x<7.5){
  // 木：木板顺着面的长边，宽 4 单位，板缝居中压在 4 的整数倍上（面宽是 4 的倍数时两边各露半条缝）。
  // 每块板每隔 24 单位一个对接缝，各板错开；板与板深浅不同；木纹是沿长边的细横纹加一些短的深色条。
  float y=f.y+.5,pl=floor(y/4.),x=f.x+hash(vec2(pl,3.))*24.;
  b+=(hash(vec2(pl,floor(x/24.)))-.5)*mix(.06,.22,m.y)*far;
  b+=(hash(vec2(2.,floor(f.y)))-.5)*.07*(1.-smoothstep(.65,1.,w.y))*uRows;
  if(hash(vec2(floor(x/6.),floor(f.y)))>.8)b-=.07*fade*uRows;
  b+=k*.03*uGrain;
  j=max(seam(y,4.,w.y),seam(x,24.,w.x)*step(1.,mod(y,4.)));
  b-=j*.3;
 }else if(m.z<.5){
  // 砖：f.xy 是模型坐标（沿墙走向、高度），不是面内位置，所以砖层在转角两边同高，叠起来的几段墙也接得上。
  // 砖长 8、高 4，隔层错开半块；砖与砖深浅不同；灰缝宽 1，颜色压暗并褪一点色。
  float row=floor(f.y/4.),x=f.x+mod(row,2.)*4.;
  b+=(hash(vec2(floor(x/8.),row))-.5)*mix(.08,.3,m.y)*far+k*.05*uGrain;
  // 砖缝是一道沟，不是画在面上的线：沟比砖面低，朝光那一侧的砖在沟里投下影子，光越是贴着墙面横着扫过这道缝，影子占得越满、缝越黑；
  // 沟对面那块砖的边迎着光，亮一条；背光的砖边暗一条。光在面内的方向按切线算，所以横缝和竖缝深浅不同，转镜头不变、机器转向才变。
  // 背光和影子里的面没有直射光，砖投不出影子：砖缝只按比例压暗一点（灰缝本身的深浅），没有亮边暗边。
  // 受光面上影子的强度从明暗交界起由零渐强；压暗按砖面亮度的比例算，不是减一个定值，否则暗面上的缝反而比亮面上的显眼。
  // 影子和亮边也按面积算，拉远时均匀变淡。整块砖再各自歪一点，砖面有深有浅。
  vec3 p1=dFdx(P),p2=dFdy(P),T=p1*u2.y-p2*u1.y,B=p2*u1.x-p1*u2.x;
  float tl=length(T),bl=length(B),hand=sign(u2.x*u1.y-u1.x*u2.y),on=s*smoothstep(.02,.4,dot(N,L))*uBend;
  vec2 lt=tl>0.&&bl>0.?hand*vec2(dot(L,T)/tl,dot(L,B)/bl):vec2(0.);
  vec2 sh=clamp(abs(lt)*1.3/max(dot(N,L),.2),0.,1.),jj=pow(vec2(seam(x,8.,w.x),seam(f.y,4.,w.y)),vec2(.55));
  vec2 fore=vec2(seam(x+1.,8.,w.x),seam(f.y+1.,4.,w.y)),back=vec2(seam(x-1.,8.,w.x),seam(f.y-1.,4.,w.y));
  j=max(jj.x,jj.y);
  b-=b*max(jj.x*(.3+.3*sh.x*on),jj.y*(.3+.3*sh.y*on));
  // fore 是缝前一单位（坐标小的那块砖的边），光从坐标大的一侧来时它迎光。
  vec2 rim=mix(back,fore,step(0.,lt))*(1.-jj),dim=mix(fore,back,step(0.,lt))*(1.-jj);
  b+=(max(rim.x*sh.x,rim.y*sh.y)*.2-max(dim.x*sh.x,dim.y*sh.y)*.1)*on;
  vec2 d=(vec2(hash(vec2(floor(x/8.),row)+3.),hash(vec2(floor(x/8.),row)+5.))-.5)*.4*far*uBend;
  if(tl>0.&&bl>0.)b+=clamp((dot(normalize(N+hand*(T/tl*d.x+B/bl*d.y)),L)-dot(N,L))*on*.8,-.1,.12);
 }else{
  // 混凝土：只有颗粒和 4 单位见方的深浅斑。
  b+=k*.08*uGrain+(hash(floor(f.xy/4.)+7.)-.5)*.06*far;
 }
 if(uQuant>.5)b=floor(b*8.+.5)/8.;
 vec3 c=base*b*mix(vec3(.92,.98,1.14),vec3(1.08,1.04,.97),clamp(b,0.,1.));
 return mix(c,vec3(dot(c,vec3(.3,.5,.2))),j*.45);
}`
// 时间：每秒 10 跳的整数，平时也是 uniform（只有上面三类用到，前三类的像素不受影响）。view.js 每次重画前按墙钟设。
const clock={uTick:{value:0}}
export function createModels(art,resources,hatches={}){
 const material=new T.MeshLambertMaterial({vertexColors:true,alphaTest:.5,side:T.DoubleSide,flatShading:true})
 if(art.texture)material.map=art.texture
 material.onBeforeCompile=sh=>{
  Object.assign(sh.uniforms,knobs,clock)
  // vPhase：每台机器（实例）一个 0–1 的相位，按实例所在的格算；物品栏图标是普通网格，没有实例矩阵，相位取 0。
  sh.vertexShader=sh.vertexShader.replace('void main() {',`attribute vec3 mat;attribute vec4 face;varying vec3 vMat;varying vec4 vFace;varying vec3 vFlat;varying float vPhase;
void main() {
vMat=mat;vFace=face;vFlat=normalMatrix*normal;
#ifdef USE_INSTANCING
vPhase=fract(sin(dot(instanceMatrix[3].xz,vec2(12.9898,78.233)))*43758.5453);
#else
vPhase=0.;
#endif
`)
  sh.fragmentShader=sh.fragmentShader.replace('void main() {','varying vec3 vMat;varying vec4 vFace;varying vec3 vFlat;varying float vPhase;'+SURFACE+'\nvoid main() {').replace('#include <opaque_fragment>',`
  #if NUM_DIR_LIGHTS>0
  if(vMat.x>.5){
   float lit=1.;
   #if defined(USE_SHADOWMAP)&&NUM_DIR_LIGHT_SHADOWS>0
   DirectionalLightShadow ds=directionalLightShadows[0];
   if(receiveShadow)lit=getShadow(directionalShadowMap[0],ds.shadowMapSize,ds.shadowIntensity,ds.shadowBias,ds.shadowRadius,vDirectionalShadowCoord[0]);
   #endif
   if(vMat.x>6.5)outgoingLight=rough(vColor.rgb,normalize(vFlat)*(gl_FrontFacing?1.:-1.),directionalLights[0].direction,lit,vMat,vFace,vViewPosition);
   else if(vMat.x>3.5)outgoingLight=extra(vColor.rgb,normalize(vFlat)*(gl_FrontFacing?1.:-1.),directionalLights[0].direction,lit,vMat,vFace,vViewPosition);
   else outgoingLight=surface(vColor.rgb,normalize(vFlat)*(gl_FrontFacing?1.:-1.),directionalLights[0].direction,lit,vMat,vFace,vViewPosition);
  }
  #endif
  #include <opaque_fragment>`)
 }
 // 阴影图用的深度材质：玻璃不投影，否则罩在玻璃里的东西整个落在影子里。流体总是投影（抖动挖空的流体也算实心，省得深度图里再抖一遍）。
 // 其余照 Three 默认的做法：RGBA 打包的深度，贴图零件的透明像素按 alphaTest 挖掉（map、alphaTest、正反面由 WebGLShadowMap 每次从机器材质抄过来）。
 // 所有投影的网格共用这一个，挂在 customDepthMaterial 上（chunks.js、swatch.js）。
 const depth=new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking})
 depth.onBeforeCompile=sh=>{
  sh.vertexShader=sh.vertexShader.replace('void main() {','attribute vec3 mat;varying float vKind;\nvoid main() {\nvKind=mat.x;')
  sh.fragmentShader=sh.fragmentShader.replace('void main() {','varying float vKind;\nvoid main() {\nif(vKind>3.5&&vKind<4.5)discard;')
 }
 const stock=new Map()
 function builder(parts){
  function finish(g,c,o){
   if(o.rot)g.rotateX(o.rot[0]).rotateY(o.rot[1]).rotateZ(o.rot[2])
   g.translate(c.x,c.y,c.z)
   const m=o.mat,n=g.attributes.position.count,color=new T.Color(m?.c??o.tint??0xffffff),a=new Float32Array(n*3),k=new Float32Array(n*3)
   for(let i=0;i<n;i++){color.toArray(a,i*3);if(m){k[i*3]=m.k;k[i*3+1]=m.w;k[i*3+2]=m.g}}
   g.setAttribute('color',new T.BufferAttribute(a,3))
   g.setAttribute('mat',new T.BufferAttribute(k,3))
   if(!g.attributes.face)g.setAttribute('face',new T.BufferAttribute(new Float32Array(n*4),4))
   parts.push(g)
  }
  // tex 是贴图名，或按面给出 {e,w,s,n,t,b,side,all}。fit 里列出的面把整张贴图拉满，其余按格内位置投影。
  function box(a,b,tex,o={}){
   const dim={x:(b[0]-a[0])*U,y:(b[2]-a[2])*U,z:(b[1]-a[1])*U}
   const c={x:(a[0]+b[0])/2*U-.5,y:(a[2]+b[2])/2*U,z:(a[1]+b[1])/2*U-.5}
   const g=new T.BoxGeometry(dim.x,dim.y,dim.z).toNonIndexed(),uv=g.attributes.uv
   for(let f=0;f<6;f++){
    const key=faces[f],flat=f===2||f===3
    const name=typeof tex==='string'?tex:tex[key]??(flat?tex.all??tex.t:tex.side)??tex.all
    const [ua,ud,va,vd]=axes[f],fit=o.fit===true||o.fit?.includes(key),r=art.uv(name)
    for(let i=f*6;i<f*6+6;i++){
     let p=uv.getX(i),q=uv.getY(i)
     if(!fit){
      p=project(ud*c[ua]+.5,dim[ua],p)
      // top：侧面改为顶边对齐贴图顶边，用来露出前脸贴图的上半部分。
      q=va==='y'?o.top?clamp(1-dim.y*(1-q)):project(c.y,dim.y,q):project(vd*c[va]+.5,dim[va],q)
     }
     uv.setXY(i,r[0]+p*r[2],r[1]+q*r[3])
    }
   }
   // only：只留这一个面，用来往墙上贴一张图。
   if(o.only){
    const k=faces.indexOf(o.only)*6
    for(const n of ['position','normal','uv']){
     const t=g.attributes[n]
     g.setAttribute(n,new T.BufferAttribute(t.array.slice(k*t.itemSize,(k+6)*t.itemSize),t.itemSize))
    }
   }
   finish(g,c,o)
  }
  // 板材：贴图跟着零件走，不按格子切，1 单位仍是 1 像素。有连接贴图（名字带 #0…#2）的按连接纹理取图：
  // 四角取原图，四边取留边的那两块，中间取全连通的那块，整个面只有最外一圈边框；尺寸取 16 的整数倍时内部花纹正好接上。
  // 没有连接贴图的，四周画 edge 像素宽的原图边框，中间用原图芯部平铺；edge 为 0 就是整张平铺。
  function plate(a,b,tex,o={}){
   const dim={x:b[0]-a[0],y:b[2]-a[2],z:b[1]-a[1]}
   const c={x:(a[0]+b[0])/2*U-.5,y:(a[2]+b[2])/2*U,z:(a[1]+b[1])/2*U-.5}
   // 一条边切成 [起, 止, 贴图起点, 是否在中间] 的若干段。
   const cuts=(n,k,m)=>{
    if(n<=k*2)return [[0,n/2,0,0],[n/2,n,16-n/2,0]]
    const r=k?[[0,k,0,0]]:[]
    if(m===16)for(let v=k;v<n-k-1e-6;){const e=Math.min((Math.floor(v/16+1e-6)+1)*16,n-k);r.push([v,e,v%16,1]);v=e}
    else for(let v=k;v<n-k-1e-6;v+=m)r.push([v,Math.min(v+m,n-k),k,1])
    if(k)r.push([n-k,n,16-k,0])
    return r
   }
   const pos=[],nor=[],uv=[]
   for(let f=0;f<6;f++){
    const key=faces[f],flat=f===2||f===3,na='xxyyzz'[f],sign=f&1?-1:1
    const name=typeof tex==='string'?tex:tex[key]??(flat?tex.all??tex.t:tex.side)??tex.all
    const [ua,ud,va,vd]=axes[f],link=hasTile(name+'#0'),k=link?8:o.edge??2,m=link?16:16-k*2
    for(const [u0,u1,s,ui] of cuts(dim[ua],k,m))for(const [v0,v1,t,vi] of cuts(dim[va],k,m)){
     const r=art.uv(link&&(ui||vi)?name+'#'+(ui&&vi?0:vi?1:2):name)
     for(const [u,v] of [[u0,v0],[u1,v0],[u1,v1],[u0,v0],[u1,v1],[u0,v1]]){
      const q={[na]:sign*dim[na]/2,[ua]:ud*(u-dim[ua]/2),[va]:vd*(v-dim[va]/2)}
      pos.push(q.x*U,q.y*U,q.z*U)
      nor.push(na==='x'?sign:0,na==='y'?sign:0,na==='z'?sign:0)
      uv.push(r[0]+(s+u-u0)/16*r[2],r[1]+(t+v-v0)/16*r[3])
     }
    }
   }
   const g=new T.BufferGeometry()
   g.setAttribute('position',new T.Float32BufferAttribute(pos,3))
   g.setAttribute('normal',new T.Float32BufferAttribute(nor,3))
   g.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
   finish(g,c,o)
  }
  // 圆柱。竖放时 at=[x,y]、span=[h0,h1]；axis 为 'x' 或 'y' 时横放，at=[横向位置, 高度]、span 是沿轴的起止。
  // wrap 是贴图绕一圈的次数，必须整除边数 n。顶面在 +轴一侧。fit 把侧面贴图沿轴拉满；
  // cap 为 'fit' 时端面铺满整张贴图（横放时默认如此），open 去掉两端。
  function drum(at,span,r,tex,o={}){
   const {axis,n=12,wrap=1}=o,len=(span[1]-span[0])*U,mid=(span[0]+span[1])/2*U,r0=r*U,r1=(o.top??r)*U
   const c=axis==='x'?{x:mid-.5,y:at[1]*U,z:at[0]*U-.5}:axis==='y'?{x:at[0]*U-.5,y:at[1]*U,z:mid-.5}:{x:at[0]*U-.5,y:mid,z:at[1]*U-.5}
   const g=new T.CylinderGeometry(r1,r0,len,n,1,!!o.open,o.turn??0).toNonIndexed(),uv=g.attributes.uv,pos=g.attributes.position
   const along=axis==='x'?c.x+.5:axis==='y'?c.z+.5:c.y
   const mat=tex.k?tex:null,pick=k=>mat?'flat':typeof tex==='string'?tex:tex[k]??tex.t??tex.side
   // 材质零件：侧面的位置是（沿轴，绕圈的弧长），绕圈方向首尾相接，没有边；端面是平面位置，也不算边。
   if(mat){
    const f=new Float32Array(pos.count*4)
    // 砖石不用面内位置，用模型坐标：侧面是（绕圈，高度），一圈铺整数块砖（按大的那头的周长算，上下两段同半径时竖缝对得上）；端面是平面坐标。
    const brick=mat.k===8,ring=Math.max(1,Math.round(2*Math.PI*Math.max(r,o.top??r)/8))*8
    for(const {start,count,materialIndex:m} of g.groups)for(let j=start;j<start+count;j++)f.set(brick?m?[pos.getX(j)/U+at[0],pos.getZ(j)/U+at[1],0,0]:[uv.getX(j)*ring,span[0]+uv.getY(j)*len/U,0,0]:m?[pos.getX(j)/U,pos.getZ(j)/U,-1,-1]:[uv.getY(j)*len/U,uv.getX(j)*2*Math.PI*r,len/U,-1],j*4)
    g.setAttribute('face',new T.BufferAttribute(f,4))
    // 圆柱的顶点法线是绕轴平滑的，反射在柱面上连续；边数少的其实是棱柱、棱台，每个面各用自己的法线。
    if(n<8&&!brick){
     g.computeVertexNormals()
     // 料斗等棱台按每块斜板算反射。沿板宽投影，避免上下口宽度不同造成三角形接缝。
     const width=2*Math.max(r0,r1)*Math.sin(Math.PI/n)/U,normal=g.attributes.normal
     for(const {start,count,materialIndex:m} of g.groups)if(!m)for(let j=start;j<start+count;j++){
      const x=normal.getX(j),z=normal.getZ(j),u=(pos.getX(j)*z-pos.getZ(j)*x)/Math.hypot(x,z)/U
      f.set([u+width/2,uv.getY(j)*len/U,width,len/U],j*4)
     }
    }
    o={...o,mat,fit:true}
   }
   for(const {start,count,materialIndex:m} of g.groups){
    const r=art.uv(pick(['side','t','b'][m])),fit=o.cap?o.cap==='fit':!!axis,radius=(m===1?r1:r0)||1
    for(let i=start;i<start+count;i+=3){
     const shift=Math.floor(Math.min(uv.getX(i),uv.getX(i+1),uv.getX(i+2))*wrap+1e-6)
     for(let j=i;j<i+3;j++){
      let p,q
      if(!m){
       p=clamp(uv.getX(j)*wrap-shift)
       q=o.fit?uv.getY(j):project(along,len,uv.getY(j))
      }else if(fit){
       p=.5+pos.getX(j)/radius/2;q=.5-pos.getZ(j)/radius/2
      }else{
       p=clamp(.5+c.x+pos.getX(j));q=clamp(.5+(m===1?-1:1)*(c.z+pos.getZ(j)))
      }
      uv.setXY(j,r[0]+p*r[2],r[1]+q*r[3])
     }
    }
   }
   if(axis==='x')g.rotateZ(-Math.PI/2)
   if(axis==='y')g.rotateX(Math.PI/2)
   finish(g,c,o)
  }
  // 平贴的图标，逐层略微抬高。face 为 's' 时竖贴在朝南的面上。
  function decal(at,h,size,layers,face){
   layers.forEach(([name,tint],k)=>{
    const g=new T.PlaneGeometry(size*U,size*U).toNonIndexed(),uv=g.attributes.uv,r=art.uv(name)
    for(let i=0;i<uv.count;i++)uv.setXY(i,r[0]+uv.getX(i)*r[2],r[1]+uv.getY(i)*r[3])
    if(face!=='s')g.rotateX(-Math.PI/2)
    const lift=(k+1)*.004
    finish(g,face==='s'?{x:at[0]*U-.5,y:h*U,z:at[1]*U-.5+lift}:{x:at[0]*U-.5,y:h*U+lift,z:at[1]*U-.5},{tint})
   })
  }
  // 材质块：不贴图，tint 给材质表里的一项（也可以只给颜色，那就是不带材质的平涂）。顶面四条边倒角（bevel，默认 1 单位），斜面受光不同，自然出一条亮边。
  // 每个面记下面内位置和面的长宽，长边在前，纹理顺着长边走。along（'x'、'y' 或 'z'，模型方向）指定纹理顺着哪个方向走，给管身用。
  function solid(a,b,tint,o={}){
   const c={x:(a[0]+b[0])/2*U-.5,y:(a[2]+b[2])/2*U,z:(a[1]+b[1])/2*U-.5}
   const w=(b[0]-a[0])/2*U,d=(b[1]-a[1])/2*U,h=(b[2]-a[2])/2*U,k=Math.min(o.bevel??1,(b[0]-a[0])/2,(b[1]-a[1])/2,b[2]-a[2])*U
   const ring=(x,z,y)=>[[-x,y,-z],[x,y,-z],[x,y,z],[-x,y,z]],lo=ring(w,d,-h),mid=ring(w,d,h-k),top=ring(w-k,d-k,h)
   // hide 列出不画的面（b、t、n、e、s、w），给被别的零件完全挡住的面用。
   const quads=[],hid=o.hide??''
   if(!hid.includes('b'))quads.push(lo)
   if(!hid.includes('t'))quads.push([...top].reverse())
   for(let i=0;i<4;i++){
    const j=(i+1)%4
    if(hid.includes('nesw'[i]))continue
    quads.push([lo[j],lo[i],mid[i],mid[j]])
    if(k)quads.push([mid[j],mid[i],top[i],top[j]])
   }
   const pos=[],nor=[],uv=[],fc=[],r=art.uv('flat'),e=new T.Vector3(),g2=new T.Vector3(),ax={x:'x',y:'z',z:'y'}[o.along]
   for(const q of quads){
    e.set(q[1][0]-q[0][0],q[1][1]-q[0][1],q[1][2]-q[0][2]);g2.set(q[2][0]-q[1][0],q[2][1]-q[1][1],q[2][2]-q[1][2])
    const lu=e.length()/U,lv=g2.length()/U,e2=e.clone(),n=e.cross(g2).normalize(),at=[[0,0],[lu,0],[lu,lv],[0,lv]]
    for(const i of [0,1,2,0,2,3]){
     pos.push(...q[i]);nor.push(n.x,n.y,n.z);uv.push(r[0]+r[2]/2,r[1]+r[3]/2)
     // 砖石用模型坐标（转动之前的）：侧面是（沿墙走向，高度），朝东西的面错开半块砖，转角处一边露整砖、一边露半砖；顶面是平面坐标。
     if(tint.k===8){
      const X=(q[i][0]+c.x+.5)/U,H=(q[i][1]+c.y)/U,Y=(q[i][2]+c.z+.5)/U,ax=Math.abs(n.x),az=Math.abs(n.z)
      fc.push(...(Math.abs(n.y)>.9?[X,Y]:ax>az?[Y+4,H]:[X,H]),0,0)
     }else if(o.along&&Math.abs(n[ax])<.9){
      // 管身：纹理一律顺着管子走，沿管方向用模型坐标、不算边。一格一段拼起来的长管因此是一整根，段与段之间没有接缝，也不各自换纹理方向。
      const run=Math.abs(e2[ax])>1e-6
      fc.push((q[i][ax==='x'?0:ax==='y'?1:2]+c[ax]+(ax==='y'?0:.5))/U,at[i][run?1:0],-1,run?lv:lu)
     }else fc.push(...(lu<lv?[at[i][1],at[i][0],lv,lu]:[...at[i],lu,lv]))
    }
   }
   const g=new T.BufferGeometry()
   g.setAttribute('position',new T.Float32BufferAttribute(pos,3))
   g.setAttribute('normal',new T.Float32BufferAttribute(nor,3))
   g.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
   g.setAttribute('face',new T.Float32BufferAttribute(fc,4))
   finish(g,c,tint.k?{...o,mat:tint}:{...o,tint})
  }
  return {box,drum,decal,plate,solid}
 }
 // make 拿到两个构件表：第一个是机身，按朝向 rot 整体转过去；第二个直接用世界方向（舱室）。
 // 转向绕竖直轴顺时针（俯视），转完平移回去，让占地的西北下角仍在锚点格。
 function model(key,make,rot=0,[w,d]=[1,1]){
  if(!stock.has(key)){
   const parts=[],fixed=[]
   make(builder(parts),builder(fixed))
   let geometry=mergeGeometries(parts)
   if(rot){
    const [x,z]=[[0,0],[d-1,0],[w-1,d-1],[0,w-1]][rot]
    geometry.rotateY(-rot*Math.PI/2).translate(x,0,z)
   }
   if(fixed.length)geometry=mergeGeometries([geometry,...fixed])
   // 建模时记下有没有随时间变的材质，重画时只查这个标记，不扫顶点。
   const k=geometry.attributes.mat.array
   for(let i=0;i<k.length;i+=3){if(moving(k[i],k[i+1]))geometry.userData.moving=true;if(k[i]===6)geometry.userData.glow=true}
   stock.set(key,{geometry,material})
  }
  return stock.get(key)
 }
 const unit=id=>resources[id]?.unit
 // 沿方向 d 把 [a0,a1] 这段（从格心向外量）转成横放构件的参数。
 const run=(d,a0,a1)=>{
  const [x,y]=dirs[d],s=x+y
  return {axis:x?'x':'y',span:s>0?[8+a0,8+a1]:[8-a1,8-a0],flip:s<0}
 }
 // 管道：方管，按六个方向的连接状态从格心朝打开的方向伸出同样粗细的管身，伸到格子边界。
 // 直通和断头的格子是一整段管身；拐弯、三通、四通的格子正中是一个方块，每段管身靠格边的那头套一道箍，整格读成一只弯头或三通。
 // 流体管和物品管外形相同，只靠颜色区分：流体管钢灰，物品管铜黄，都是金属材质。上下两段在层间正中相接；above、below 表示上下邻格是机器，管身多伸一截接到机身。
 const tubes=[mt(1,0x9ba3ab,.3,.7),mt(1,0xc9974e,.3,.6)]
 function pipe(b,item,links,above,below){
  const m=tubes[+(item.pipe?.carries==='item')],r=3,lo=8-r,hi=8+r,k=.7,w=1.6
  // 六个方向各自伸到哪：东、南、西、北、上、下；caps 是各方向端面的名字。连着的那头总有别的管子或机身挡着，端面不画；管身压在格心方块上的那一面、方块被管身盖住的面也不画。
  const top=16+GAP,ends=[16,16,0,0,above?top+GAP:top,below?-10:-GAP],caps='eswntb',on=d=>links>>d&1
  const seg=(axis,a,c,hide,e=0)=>{
   const p=[lo-e,lo-e,lo-e],q=[hi+e,hi+e,hi+e],i='xyz'.indexOf(axis)
   p[i]=a;q[i]=c
   b.solid(p,q,m,{bevel:0,along:axis,hide})
  }
  const all=[0,1,2,3,4,5].filter(on),n=all.length,pairs=[['x',0,2],['y',1,3],['z',4,5]]
  const one=pairs.find(([,f,g])=>n===2&&on(f)&&on(g)||n===1&&(on(f)||on(g)))
  if(one){const [axis,f,g]=one;return seg(axis,on(g)?ends[g]:lo,on(f)?ends[f]:hi,all.map(d=>caps[d]).join(''))}
  b.solid([lo,lo,lo],[hi,hi,hi],m,{bevel:0,hide:all.map(d=>caps[d]).join('')})
  // 箍套在管身靠格边的那一头：格心方块连同几截短管合起来是一只弯头或三通，箍是它和直管相接的地方。
  for(const [axis,f,g] of pairs){
   const end=axis==='z'?[top,-GAP]:[16,0]
   if(on(f)){seg(axis,hi,ends[f],caps[f]+caps[g]);seg(axis,end[0]-w,end[0],'',k)}
   if(on(g)){seg(axis,ends[g],lo,caps[f]+caps[g]);seg(axis,end[1],end[1]+w,'',k)}
  }
 }
 // 机器在已连接的面上露出一截接口法兰，与管道同高，居中在格子半高处。
 function sockets_(b,mask){
  for(let d=0;d<4;d++)if(mask&1<<d){
   const {axis,span}=run(d,5,8)
   b.drum([8,8],span,4.5,M.iron,{axis,n:12})
  }
 }
 // 流体的颜色取资源的 tint：清水和回水。g 是流速。
 const fluid=(id,g)=>mt(5,resources[id]?.tint??0x2f78b8,1,g),clean=fluid('base:water',.3),muddy=fluid('base:return',.12)
 // 敞口的池子：四面墙围着一块流体，墙厚 t，墙从 h0 到 h1，液面在 level。
 const basin=(b,[x0,y0,x1,y1],h0,h1,level,wall,liquid,t=1.5)=>{
  b.solid([x0,y0,h0],[x1,y0+t,h1],wall,{bevel:.5});b.solid([x0,y1-t,h0],[x1,y1,h1],wall,{bevel:.5})
  b.solid([x0,y0+t,h0],[x0+t,y1-t,h1],wall,{bevel:.5});b.solid([x1-t,y0+t,h0],[x1,y1-t,h1],wall,{bevel:.5})
  b.solid([x0+t,y0+t,h0],[x1-t,y1-t,level],liquid,{bevel:0})
 }
 const plinth=(b,a=1,c=15,h=2)=>b.box([a,a,0],[c,c,h],{side:'hull',t:'steel_top',b:'steel_bottom'})
 const machines={
  // 采矿机：四腿井架，中间吊着钻杆。
  miner(b){
   b.box([1,1,0],[15,15,1.5],{side:'hull',t:'grate',b:'steel_bottom'})
   for(const [h,r0,r1] of [[1.5,9.2,7],[6,7,4.8],[10.5,4.8,3.4]])b.drum([8,8],[h,h+4.5],r0,'frame',{n:4,wrap:4,turn:Math.PI/4,top:r1,fit:true,open:true})
   for(const [h,r] of [[5.6,5.2],[10.1,3.7]])b.box([8-r,8-r,h],[8+r,8+r,h+.8],'steel')
   b.box([5,5,14.2],[11,11,16],{side:'gearbox',t:'engine_top',b:'steel_bottom'},{top:true})
   b.box([5.6,5.6,13.4],[10.4,10.4,14.2],'stripes',{fit:'ewsn'})
   b.drum([8,8],[4.5,14.2],1.2,'pipe_side',{n:8,tint:DARK})
   b.drum([8,8],[1.5,5],.5,'pipe_side',{n:8,tint:LIGHT,top:2.6})
  },
  // 粉碎机：上宽下窄的料斗，斗口能看到破碎辊，侧面挂飞轮。
  crusher(b){
   b.box([1,2,0],[15,14,9],{side:'steel',s:'crusher_front',t:'steel_top',b:'steel_bottom'},{top:true})
   b.drum([8,8],[9,15],5.6,'hull',{n:4,wrap:4,turn:Math.PI/4,top:10.4,fit:true,open:true})
   b.box([3.2,3.2,9],[12.8,12.8,11.5],{side:'steel',t:'wheels'})
   for(const [a,c] of [[[.7,.7,14.6],[15.3,1.7,15.4]],[[.7,14.3,14.6],[15.3,15.3,15.4]],[[.7,1.7,14.6],[1.7,14.3,15.4]],[[14.3,1.7,14.6],[15.3,14.3,15.4]]])b.box(a,c,'steel')
   b.drum([8,4.5],[15,16],3.5,{side:'pipe_side',t:'rotor'},{axis:'x',n:10,tint:STEEL})
   b.drum([8,4.5],[0,1],3.5,{side:'pipe_side',t:'rotor',b:'rotor'},{axis:'x',n:10,tint:STEEL})
  },
  // 洗矿机：敞口水槽，上方横跨搅拌龙门。
  washer(b){
   b.box([1,1,0],[15,15,2],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.box([1,1,2],[15,3,9],'steel');b.box([1,13,2],[15,15,9],{all:'steel',s:'washer_front'},{top:true})
   b.box([1,3,2],[3,13,9],{all:'steel',w:'washer_side'},{top:true});b.box([13,3,2],[15,13,9],{all:'steel',e:'washer_side'},{top:true})
   b.box([3,3,2],[13,13,7.5],'water')
   b.box([1.2,7,9],[2.8,9,14],'hull');b.box([13.2,7,9],[14.8,9,14],'hull')
   b.box([1.2,6.5,14],[14.8,9.5,15.5],{all:'hull',t:'steel_top'})
   b.drum([8,8],[6,14],.8,'pipe_side',{n:6,tint:STEEL})
   b.box([4.5,7.6,6],[11.5,8.4,8.6],'metal',{tint:STEEL})
   b.box([7.6,4.5,6],[8.4,11.5,8.6],'metal',{tint:STEEL})
  },
  // 压板机：四立柱液压机，上下压板之间留空。
  press(b){
   b.box([1,2,0],[15,14,4],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.box([4,4.5,4],[12,11.5,6],{side:'bars',t:'press_top'})
   for(const x of [3,13])for(const y of [4,12])b.drum([x,y],[4,11],1,'pipe_side',{n:6,tint:LIGHT})
   b.box([1,2,11],[15,14,16],{side:'stripes',t:'press_top',b:'steel_bottom'})
   b.drum([8,8],[8,11],2.6,'pipe_side',{n:8,tint:LIGHT})
   b.box([4.5,5,7],[11.5,11,8.2],'metal',{tint:STEEL})
  },
  // 制砖机：砖砌窑体加高烟囱。
  kiln(b){
   b.box([1,5,0],[15,15,9],{side:'bricks',s:'kiln_front',t:'bricks'})
   b.box([2,5,9],[14,15,10.5],'bricks');b.box([4,5,10.5],[12,15,12],'bricks')
   b.box([9,.5,0],[14,5,14],'bricked');b.box([8.5,0,14],[14.5,5.5,16],{side:'firebricks',t:'pipe_casing'},{fit:'t'})
   b.box([2,1,0],[8,5,5],{side:'firebox',t:'steel_top'})
  },
  // 组装机：工作台上立着机械臂。
  assembler(b){
   b.box([1,1,0],[15,15,5],{side:'hull',t:'steel_top',b:'steel_bottom'},{top:true})
   b.box([7.5,2.5,5],[14,9.5,5.6],{side:'steel',t:'grate'},{fit:'t'})
   b.drum([4.5,6],[5,6.5],2.8,{side:'pipe_side',t:'cell_top'},{n:8,tint:STEEL,cap:'fit'})
   b.box([3.2,4.7,6.5],[5.8,7.3,8.5],'gearbox',{fit:true})
   b.box([4.6,5.2,8],[6.2,6.8,14.5],'stripes',{rot:[0,0,-.3],fit:true})
   b.drum([6.4,14.2],[5,7],1.4,{side:'pipe_side',t:'gearbox'},{axis:'y',n:8,tint:DARK})
   b.box([6.2,5.3,13.2],[12,6.7,14.6],'steel',{rot:[0,0,-.32],fit:true})
   b.box([10.9,5.4,8.6],[11.9,6.6,12.4],'metal',{tint:DARK})
   b.box([9.9,5.2,7.8],[10.7,6.8,9.4],'metal',{tint:LIGHT});b.box([12.1,5.2,7.8],[12.9,6.8,9.4],'metal',{tint:LIGHT})
   b.box([9.4,5.2,9.2],[13.4,6.8,10],'metal',{tint:LIGHT})
   b.box([2,10.5,5],[8,14.5,9.5],{side:'steel',s:'screen',t:'control'},{fit:'st'})
  },
  // 仓库：木托盘上的木板箱，四角包铁，箱盖贴着所存物品。
  crate(b,item){
   // 材质版。托盘是三根垫木加一层面板；箱身四面横木板，四根角铁从箱底包到箱盖；箱盖比箱身大一圈，四周一道铁边。
   for(const y of [1.5,7,12.5])b.solid([1,y,0],[15,y+2,1.2],M.wood,{bevel:0})
   b.solid([1,1,1.2],[15,15,2],M.wood,{bevel:0})
   b.solid([2,2,2],[14,14,12],M.wood,{bevel:0})
   for(const x of [1.6,12.8])for(const y of [1.6,12.8])b.solid([x,y,2],[x+1.6,y+1.6,12],M.iron,{bevel:0})
   b.solid([1.5,1.5,12],[14.5,14.5,13.5],M.wood,{bevel:.5})
   b.solid([1.2,1.2,12.2],[14.8,14.8,12.9],M.iron,{bevel:0})
   const slots=Object.keys(item.slots??{})
   if(slots.length===1){
    b.decal([8,8],13.5,8,art.layers(slots[0]))
    b.decal([8,14],7,6,art.layers(slots[0]),'s')
   }
  },
  // 补水泵：卧式电机带蜗壳，出口朝上。
  pump(b){
   b.box([1,3,0],[15,13,2],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.drum([8,6],[1.5,9],3.2,{side:'cell_side',t:'fan',b:'fan'},{axis:'x',n:10})
   b.drum([8,6],[3,4],3.7,'pipe_side',{axis:'x',n:10,tint:DARK});b.drum([8,6],[6.5,7.5],3.7,'pipe_side',{axis:'x',n:10,tint:DARK})
   b.drum([8,6.5],[9.5,13],4.6,{side:'pipe_side',t:'rotor',b:'rotor'},{axis:'x',n:12,tint:STEEL})
   b.drum([8,6.5],[13,16],1.8,{side:'pipe_side',t:'pipe_in'},{axis:'x',n:8,tint:LIGHT})
   b.drum([11.2,8],[10.5,15],1.6,'pipe_side',{n:8,tint:STEEL})
   b.drum([11.2,8],[15,16],2.4,{side:'pipe_side',t:'pipe_in'},{n:8,tint:LIGHT,cap:'fit'})
   b.box([4,3.5,2],[6,12.5,3.2],'steel')
  },
  // 清水箱：带箍的立式圆罐，顶部人孔。
  tank(b){
   // 材质版：漆成蓝色的罐身、两道铁箍，正面一根玻璃液位管，里面是清水。
   for(const x of [3,11])for(const y of [3,11])b.solid([x,y,0],[x+2,y+2,2.5],M.iron,{bevel:0})
   b.drum([8,8],[1.5,13.5],6.5,M.blue,{n:12})
   for(const h of [3.5,10.5])b.drum([8,8],[h,h+1],6.9,M.iron,{n:12})
   b.drum([8,8],[13.5,14.5],5,M.steel,{n:12})
   b.drum([8,8],[14.5,16],2,M.iron,{n:8})
   b.solid([7.2,14.3,3],[8.8,15.1,9.5],clean,{bevel:0})
   b.solid([6.7,14.1,2.5],[9.3,15.6,12.5],M.glass,{bevel:0})
   for(const h of [2,12.5])b.solid([6.4,13.8,h],[9.6,15.9,h+.8],M.steel,{bevel:0})
  },
  // 净水机：两根滤柱加前置沉淀槽。
  purifier(b){
   plinth(b)
   for(const x of [4.5,11.5]){
    b.drum([x,5],[2,14],3,{side:'pipe_side',t:'filter'},{n:10,tint:LIGHT})
    for(const h of [3,12])b.drum([x,5],[h,h+1],3.5,'pipe_side',{n:10,tint:STEEL})
    b.drum([x,5],[14,15.2],1.2,'pipe_side',{n:6,tint:STEEL})
   }
   b.drum([5,14.6],[4.5,11.5],.9,'pipe_side',{axis:'x',n:6,tint:STEEL})
   b.box([2,9,2],[14,14.5,6],{side:'steel',t:'filter'})
   b.box([9.5,9.5,6],[13.5,12.5,10],{side:'steel',s:'screen',t:'steel_top'},{fit:'s'})
   b.drum([4.5,11.5],[6,8],1,'pipe_side',{n:6,tint:STEEL})
  },
  // 发电机：卧式涡轮接铜线绕组，顶部排气管。
  generator(b){
   b.box([1,3,0],[15,13,2],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.drum([8,7],[1.5,9.5],4.6,{side:'steel',t:'turbine',b:'turbine'},{axis:'x',n:12,wrap:4})
   b.drum([8,7],[9.5,10.5],5,'pipe_side',{axis:'x',n:12,tint:DARK})
   b.drum([8,7],[10.5,14.5],3.6,{side:'coil',t:'energy_out'},{axis:'x',n:12,wrap:4})
   b.drum([4.5,8],[11,16],1.4,{side:'pipe_side',t:'pipe_in'},{n:8,tint:DARK,cap:'fit'})
   b.box([10.5,11,2],[14.5,13.5,7],{side:'steel',s:'hazard',t:'steel_top'},{fit:'s'})
  },
  // 配电站：带散热片的变压器，顶部三根瓷套管。
  transformer(b){
   b.box([2,2,0],[14,14,1.5],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.box([4,4,1.5],[12,12,10],{side:'hull',t:'steel_top',s:'energy_multi'},{fit:'s'})
   for(const x of [1,13])for(const y of [4.5,6.5,8.5,10.5])b.box([x,y,2.5],[x+2,y+1,9],'fins',{fit:'ewsn'})
   b.box([3.5,3.5,10],[12.5,12.5,11],{side:'steel',t:'steel_top'})
   for(const x of [5,8,11]){
    b.drum([x,9],[11,15.5],.7,'pipe_side',{n:6,tint:CERAMIC})
    for(const h of [11.8,13.2,14.6])b.drum([x,9],[h,h+.7],1.4,'cell_top',{n:6,tint:CERAMIC,cap:'fit'})
   }
   b.drum([5,13],[4.5,11.5],1.6,{side:'pipe_side',t:'drum_top'},{axis:'x',n:8,tint:STEEL})
  },
  // 变电站：门型构架吊着绝缘子串，下方是开关柜。
  station(b){
   for(const x of [1,12.5]){
    for(const h of [1,5.4,9.7])b.box([x,6.5,h],[x+2.5,9.5,h+4.3],'frame',{fit:'ewsn'})
    b.box([x-.5<0?0.5:x-.5,6,0],[x+3,10,1],'steel')
   }
   b.box([1,6.5,14],[15,9.5,15.5],{side:'stripes',t:'steel_top',b:'steel_bottom'})
   for(const x of [5,8,11]){
    b.drum([x,8],[10,14],.5,'pipe_side',{n:6,tint:DARK})
    for(const h of [10.2,11.4,12.6])b.drum([x,8],[h,h+.7],1.3,'cell_top',{n:6,tint:CERAMIC,cap:'fit'})
   }
   b.box([4,7.6,9.2],[12,8.4,10],'metal',{tint:COPPER})
   b.box([5,4.5,0],[11,11.5,7],{side:'hull',s:'energy_in',t:'hazard'},{fit:'st'})
  },
  // 储能站：托盘上四只电池罐，铜排相连。
  battery(b){
   plinth(b)
   for(const x of [4.6,11.4])for(const y of [4.6,11.4]){
    b.drum([x,y],[2,12],3,{side:'cell_side',t:'cell_top'},{n:10,wrap:2,fit:true,cap:'fit'})
    b.drum([x,y],[12,13.4],.9,'metal',{n:6,tint:COPPER})
   }
   for(const y of [4.6,11.4])b.box([4.6,y-.5,13.4],[11.4,y+.5,14],'metal',{tint:COPPER})
   b.box([7.5,4.6,13.4],[8.5,11.4,14],'metal',{tint:COPPER})
  },
 }
 // 多格机身：模型从锚点格向东、向南、向上伸出去，x、y 每格 16，上一层从 18.56 起。
 // 大面用 plate：贴图跟着零件走，整面一圈边框，不按格切。box 仍按格投影并在格线处切开，只留给小零件；转过角度的盒体和贴花用 raw 不切。
 // 舱位所在的那一格，机身在那一面留一堵贴近格边的实墙，舱室嵌在墙上。
 const cut=(a,b)=>{
  const r=[]
  for(let v=a;v<b;){const n=Math.min(b,(Math.floor(v/16+1e-6)+1)*16);r.push([v,n]);v=n}
  return r
 }
 const wide=b=>({...b,raw:b.box,box(a,c,tex,o){
  for(const [x0,x1] of cut(a[0],c[0]))for(const [y0,y1] of cut(a[1],c[1]))for(const [h0,h1] of cut(a[2],c[2]))b.box([x0,y0,h0],[x1,y1,h1],tex,o)
 }})
 const round={fit:true,cap:'fit'}
 // 贴花：在墙面上贴一张 n×n 的图案（只有图案、没有底板），at 是它在墙面上的最小角，face 是墙朝哪边。
 const sign=(b,face,[x,y,h],tex,n=16)=>{
  const e=.06,c={s:[[x,y,h],[x+n,y+e,h+n]],n:[[x,y-e,h],[x+n,y,h+n]],e:[[x,y,h],[x+e,y+n,h+n]],w:[[x-e,y,h],[x,y+n,h+n]],t:[[x,y,h],[x+n,y+n,h+e]]}[face]
  b.raw(...c,tex,{fit:face,only:face})
 }
 const bigs={
  // 采矿机 3×3×3：钢甲板中间偏东立一座两节格构井架，架顶两片耳板夹着大天轮；西边是卷扬机房，两根斜撑从架顶落到房顶，
  // 钢缆从天轮拉到卷扬机；矿斗在架腰卸矿，顺一条溜槽滑进东墙的矿仓。贴图整面一框，不按格分块。
  miner:['3,3,3',b=>{
   // 材质版。井架漆成警示黄：四根立柱、两圈横梁，每节四面各一根斜撑，上下两节方向相反。井口是一圈铁沿围着的黑洞。
   const pipe=(at,span,r,m,o)=>b.drum(at,span,r,m,{n:12,...o})
   b.solid([0,0,0],[48,48,3],M.cast)
   // 甲板南半边铺一块钢走道板，免得一大片铸铁平板。
   b.solid([19,36,3],[45,46,3.5],M.steel,{bevel:.3})
   b.solid([23,17,3],[37,31,3.8],M.iron,{bevel:.5})
   b.solid([25,19,3.8],[35,29,4],M.pit,{bevel:0})
   for(const x of [22,36])for(const y of [16,30])b.solid([x,y,3],[x+2,y+2,35.6],M.warn,{bevel:0})
   for(const h of [18.6,33.6]){
    for(const y of [16.3,30.3])b.solid([24,y,h],[36,y+1.4,h+1.4],M.iron,{bevel:0})
    for(const x of [22.3,36.3])b.solid([x,18,h],[x+1.4,30,h+1.4],M.iron,{bevel:0})
   }
   for(const [c,l,t] of [[11.2,19,.89],[26.8,18,-.85]]){
    for(const [y,k] of [[16.4,1],[30.4,-1]])b.solid([30-l/2,y,c-.6],[30+l/2,y+1.2,c+.6],M.warn,{rot:[0,0,t*k],bevel:0})
    for(const [x,k] of [[22.4,1],[36.4,-1]])b.solid([x,24-l/2,c-.6],[x+1.2,24+l/2,c+.6],M.warn,{rot:[t*k,0,0],bevel:0})
   }
   // 架顶平台、两片耳板夹着天轮，钻杆从井口一直通到平台。
   b.solid([21,15,35.6],[39,33,37.6],M.iron)
   for(const y of [20,26])b.solid([26,y,37.6],[34,y+2,47],M.grey,{bevel:1.5})
   pipe([30,45],[22.6,25.4],7,M.iron,{axis:'y',n:16})
   pipe([30,45],[19.4,28.6],1.4,M.bright,{axis:'y',n:8})
   pipe([30,24],[4,35.6],1.2,M.steel,{n:8})
   // 卷扬机房（西边）：两根斜撑从架顶落到房顶，钢缆从天轮拉进房顶的缆口。
   b.solid([1,14,3],[17,34,6],M.iron,{bevel:0})
   b.solid([1,14,6],[17,34,19],M.blue)
   b.solid([5,21,19],[12,27,19.3],M.pit,{bevel:0})
   for(const y of [16.5,29])b.solid([13.75,y,15.3],[16.25,y+2.5,38.2],M.warn,{rot:[0,0,-.563],bevel:0})
   b.solid([15.1,23.6,15.4],[15.9,24.4,46.6],M.pit,{rot:[0,0,-.464],bevel:0})
   b.solid([4,34,13],[6,34.6,15],M.lampBusy,{bevel:0})
   // 矿仓（东墙）敞着口，里面是碎矿；溜槽从架腰斜着落进矿仓。
   basin(b,[38,16,48,32],3,16,14,M.grey,M.ore)
   for(const y of [20,27])b.solid([35,y,20],[48,y+1,22.5],M.iron,{rot:[0,0,-.5],bevel:0})
   b.solid([35,20,19.6],[48,28,20.6],M.steel,{rot:[0,0,-.5],bevel:0})
  }],
  // 粉碎机 2×2×2（平涂切片）：不用方块贴图，全是纯色块和纯色圆柱，细节靠倒角、箍、筋这些几何体。
  // 料从西墙进，由斗式提升机提到顶上，机头伸到料斗上方卸料；料斗底下是一对破碎辊，碎料落进机身从东墙出。
  // 西南角的电机用皮带带着机身正面的飞轮。
  crusher:['2,2,2',b=>{
   const pipe=(at,span,r,tint,o)=>b.drum(at,span,r,tint,{n:12,...o})
   b.solid([0,0,0],[32,32,3],M.cast)
   // 机身：底下一圈深色踢脚，正面两道筋。
   b.solid([12,0,3],[32,30,6],M.iron,{bevel:0})
   b.solid([12,0,6],[32,30,20],M.grey)
   for(const x of [13,29])b.solid([x,30,6],[x+2,31,19],M.iron,{bevel:.5})
   // 料斗：倒锥斗身，斗口一圈沿，斗底是深色的破碎腔和两根辊。
   b.drum([22,15],[20,30],11.4,M.steel,{n:4,turn:Math.PI/4,top:14,open:true})
   for(const [p,q] of [[[12,5,30],[32,6.5,31.5]],[[12,23.5,30],[32,25,31.5]],[[12,6.5,30],[13.5,23.5,31.5]],[[30.5,6.5,30],[32,23.5,31.5]]])b.solid(p,q,M.iron,{bevel:.5})
   b.solid([14,7,20],[30,23,20.6],M.pit,{bevel:0})
   for(const x of [18.5,25.5])pipe([x,22.5],[8,22],3.2,M.bright,{axis:'y',n:8})
   // 提升机：底座、立筒（两道法兰）、机头（一圈警示色）、卸料嘴。
   b.solid([0,0,3],[10,16,16],M.grey)
   b.solid([2,4,16],[8,12,33],M.grey,{bevel:0})
   for(const h of [21,27])b.solid([1.4,3.4,h],[8.6,12.6,h+1.2],M.iron,{bevel:.4})
   b.solid([1,3,33],[17,13,38],M.grey,{bevel:1.5})
   b.solid([.7,2.7,33.8],[17.3,13.3,35.4],M.warn,{bevel:0})
   b.solid([12,5,29],[17,11,33],M.iron,{bevel:0})
   // 电机：机脚、带散热箍的机壳、皮带轮。
   b.solid([2,19,3],[10,29,4.5],M.iron,{bevel:.5})
   pipe([6,8.5],[18,30],4.3,M.blue,{axis:'y'})
   for(const y of [20,23,26])pipe([6,8.5],[y,y+1],4.9,M.iron,{axis:'y'})
   pipe([6,8.5],[30,31.6],2.2,M.pit,{axis:'y',n:8})
   // 机身正面一道腰线，四角各一颗螺栓。
   b.solid([15,30,13],[29,30.4,14],M.iron,{bevel:0})
   for(const x of [16,27.5])for(const h of [7.5,17])b.solid([x,30,h],[x+1,30.6,h+1],M.steel,{bevel:0})
   // 飞轮和皮带。
   pipe([23,12.5],[30,32],7,M.iron,{axis:'y'})
   pipe([23,12.5],[32,32.6],5.4,M.cast,{axis:'y'})
   pipe([23,12.5],[32.6,33],2.2,M.bright,{axis:'y',n:8})
   b.solid([5.5,30.4,10.1],[23.5,31.4,10.9],M.rubber,{rot:[0,0,.218],bevel:0})
  }],
  // 洗矿机 3×2×1：北排一条线——西头的给料箱（进料、进水、回水都接在它上面）把矿浆送进滚筒筛，筛上的精矿从东头的出料箱出去；
  // 筛下的泥水落进南半边的沉淀池，尾砂由一条斜刮板拉上来，送进西南角的尾砂箱。
  washer:['3,2,1',b=>{
   // 材质版。池子占东边两格宽、整个进深，滚筒筛架在池子北半边上方，筛下的泥水直接落进池里；东南角是带动滚筒的电机。
   const pipe=(at,span,r,m,o)=>b.drum(at,span,r,m,{n:12,...o})
   b.solid([0,0,0],[48,32,4],M.cast)
   b.solid([0,0,4],[16,16,16],M.grey)
   b.solid([40,0,4],[48,16,16],M.grey)
   basin(b,[16,0,40,32],4,9,7.5,M.grey,muddy)
   pipe([8,10.5],[16,40],5.5,M.steel,{axis:'x'})
   for(const x of [19,35]){pipe([8,10.5],[x,x+2],6.3,M.iron,{axis:'x'});b.solid([x,1.5,4],[x+2,14.5,7],M.iron,{bevel:.5})}
   // 尾砂箱和斜刮板：橡胶刮带夹在两条铁护板之间，从池里斜着拉上箱顶。
   b.solid([0,16,4],[16,32,14],M.grey)
   b.solid([.7,16.7,11.4],[15.3,31.3,12.6],M.warn,{bevel:0})
   b.solid([15,20,8.5],[33,28,9.5],M.rubber,{rot:[0,0,-.27],bevel:0})
   for(const y of [19,28])b.solid([15,y,8.5],[33,y+1,11],M.iron,{rot:[0,0,-.27],bevel:0})
   // 电机：机脚、带散热箍的机壳，轴朝北对着滚筒。
   b.solid([41,18,4],[47,30,5.5],M.iron,{bevel:.5})
   pipe([44,9],[19,29],3.6,M.blue,{axis:'y'})
   for(const y of [21,24,27])pipe([44,9],[y,y+1],4.1,M.iron,{axis:'y'})
   pipe([44,9],[16,19],1.4,M.bright,{axis:'y',n:8})
   b.solid([2,18,14],[4,20,15],M.lampBusy,{bevel:0})
  }],
  // 补水泵 2×1×1：卧式电机带蜗壳。吸水管从蜗壳正面弯下去插进井口，出水管从蜗壳顶上拐进东头的出水箱。
  pump:['2,1,1',b=>{
   // 材质版。
   const pipe=(at,span,r,m,o)=>b.drum(at,span,r,m,{n:12,...o})
   b.solid([0,0,0],[32,16,2],M.cast)
   b.solid([3,3,2],[12,11,3.2],M.iron,{bevel:.4})
   pipe([7,7],[2,13],4.6,M.blue,{axis:'x'})
   for(const x of [4,7,10])pipe([7,7],[x,x+1],5.1,M.iron,{axis:'x'})
   pipe([7,7],[13,16],1.6,M.bright,{axis:'x',n:8})
   pipe([7,7.5],[16,21],5.5,M.iron,{axis:'x'})
   pipe([7,7.5],[21,21.6],3,M.cast,{axis:'x'})
   b.solid([24,0,2],[32,16,16],M.grey)
   pipe([7,13],[18.5,25],1.8,M.steel,{axis:'x',n:8})
   pipe([18.5,7],[11,14.8],1.8,M.steel,{n:8})
   pipe([18.5,7.5],[12,14.5],1.6,M.steel,{axis:'y',n:8})
   pipe([18.5,13.5],[2,9],1.6,M.steel,{n:8})
   pipe([18.5,13.5],[2,4],2.5,M.cast,{n:8})
  }],
  // 净水机 2×2×1：西北角是集水箱，东侧两根滤柱，西南角是沉淀槽。
  purifier:['2,2,1',b=>{
   // 材质版。两根滤柱是玻璃筒：北边那根里是还没滤的回水，南边那根里是滤好的清水；沉淀槽敞着口，看得见回水。
   const pipe=(at,span,r,m,o)=>b.drum(at,span,r,m,{n:12,...o})
   b.solid([0,0,0],[32,32,2],M.cast)
   b.solid([0,0,2],[16,16,16],M.grey)
   for(const [y,m] of [[8,muddy],[24,clean]]){
    pipe([24,y],[2,4],6.1,M.iron)
    pipe([24,y],[4,11.5],4.2,m)
    pipe([24,y],[4,13],5.3,M.glass,{open:true})
    pipe([24,y],[13,14.5],6.1,M.iron)
    pipe([24,y],[14.5,16],3,M.steel,{n:8})
   }
   pipe([24,3.4],[13,19],1.2,M.steel,{axis:'y',n:6})
   basin(b,[1,18,15,31],2,8,6.5,M.grey,muddy)
   pipe([8,10.5],[16,19],1.4,M.steel,{axis:'x',n:6})
   // 集水箱朝南的墙上两盏灯：绿灯常亮，黄灯慢闪。
   b.solid([3,16,11],[5,16.6,13],M.lampOk,{bevel:0})
   b.solid([9,16,11],[11,16.6,13],M.lampBusy,{bevel:0})
  }],
  // 组装机 3×2×2：一整块工作台，背后一面两层高的控制柜墙；台前立两根柱子托一条导轨，桥架一头搭在柜墙上、一头搭在导轨上，
  // 桥上吊着工具头，正对台面装配板上的半成品。三面进出料都开在台身上。
  assembler:['3,2,2',b=>{
   // 材质版。
   b.solid([0,0,0],[48,32,4],M.iron,{bevel:0})
   b.solid([0,0,4],[48,32,14],M.grey)
   b.solid([0,0,14],[48,10,32],M.grey)
   sign(b,'s',[2,10,15],'d_screen')
   b.solid([22,10,26],[24,10.6,28],M.lampOk,{bevel:0})
   b.solid([27,10,26],[29,10.6,28],M.lampBusy,{bevel:0})
   b.solid([18,12,14],[46,28,15],M.steel,{bevel:.4})
   b.solid([26,16,15],[34,24,18],M.iron,{bevel:.5})
   b.solid([28,18,18],[32,22,19.5],M.copper,{bevel:.4})
   for(const x of [17,44])b.solid([x,29,14],[x+3,32,29],M.iron,{bevel:0})
   b.solid([16,29,29],[48,32,32],M.warn)
   b.solid([27,10,29],[33,29,32],M.iron)
   b.solid([27,17,25],[33,23,29],M.grey,{bevel:0})
   b.drum([30,20],[20.5,25],1.4,M.bright,{n:8})
  }],
  // 发电机 3×2×2：滑橇上一台带筋的长机体，西头是百叶散热器，顶上两根排气管，东头接一只大发电机筒。
  generator:['3,2,2',b=>{
   // 材质版。机体两侧一排铁筋，西头散热器朝外一面百叶；东头的发电机筒中段露着铜绕组，两头是铁端盖。
   const pipe=(at,span,r,m,o)=>b.drum(at,span,r,m,{n:12,...o})
   b.solid([0,2,0],[48,30,3],M.cast)
   b.solid([8,6,3],[32,26,22],M.grey)
   for(const x of [10,14.5,19,23.5,28])b.solid([x,5.4,4],[x+1.4,26.6,21],M.iron,{bevel:0})
   b.solid([12,10,22],[28,22,24],M.iron)
   b.solid([2,4,3],[8,28,25],M.grey)
   b.solid([1.7,6,5],[2,26,23],M.pit,{bevel:0})
   for(const h of [6.5,9.5,12.5,15.5,18.5,21.5])b.solid([1.2,5.5,h],[1.8,26.5,h+1.2],M.steel,{bevel:0})
   for(const x of [15,25]){pipe([x,16],[24,31],2.6,M.cast);pipe([x,16],[31,31.2],1.8,M.pit,{n:8})}
   pipe([16,13.5],[32,35],10,M.iron,{axis:'x',n:16})
   pipe([16,13.5],[35,43],9.2,M.copper,{axis:'x',n:16})
   pipe([16,13.5],[43,46],10,M.iron,{axis:'x',n:16})
   pipe([16,13.5],[46,47],3,M.bright,{axis:'x',n:8})
   b.solid([36,13,22],[42,19,25.5],M.grey)
   b.solid([38,19,23],[40,19.6,24.6],M.lampOk,{bevel:0})
  }],
  // 配电站 2×1×2：两层高的油箱，两头各一组百叶散热器，顶上三根瓷套管，正面一块接线牌。
  transformer:['2,1,2',b=>{
   // 材质版。油箱两头各五片散热片，顶上三根白瓷套管，每根三道伞裙、铜接线头。
   const pipe=(at,span,r,m,o)=>b.drum(at,span,r,m,{n:8,...o})
   b.solid([6,1,0],[26,15,3],M.iron,{bevel:0})
   b.solid([6,1,3],[26,15,23],M.grey)
   for(const x of [1,26])for(const y of [3.5,5.5,7.5,9.5,11.5])b.solid([x,y,3],[x+5,y+1,20],M.iron,{bevel:0})
   for(const x of [10,16,22]){
    pipe([x,8],[23,31],1.2,M.ceramic)
    for(const h of [24.5,26.5,28.5])pipe([x,8],[h,h+1],2.3,M.ceramic,{top:1.4})
    pipe([x,8],[31,32.5],.7,M.copper,{n:6})
   }
   sign(b,'s',[8,15,4],'d_energy_multi')
  }],
  // 变电站 2×2×2：花纹钢地台，后半是不锈钢配电房，房顶三根瓷套管；前院一座门型构架，横梁下吊三串绝缘子，三根导线从绝缘子引到套管顶。
  station:['2,2,2',b=>{
   // 材质版。
   const pipe=(at,span,r,m,o)=>b.drum(at,span,r,m,{n:8,...o})
   b.solid([0,0,0],[32,32,1.5],M.cast,{bevel:.5})
   b.solid([2,2,1.5],[30,18,19.5],M.steel,{bevel:0})
   b.solid([1.5,1.5,19.5],[30.5,18.5,20.5],M.iron,{bevel:.5})
   sign(b,'s',[8,18,2.5],'d_energy_in')
   for(const x of [8,16,24]){
    pipe([x,10],[20.5,28],1.2,M.ceramic)
    for(const h of [22,24.5])pipe([x,10],[h,h+1],2.3,M.ceramic,{top:1.4})
    pipe([x,23.5],[25,30],1,M.ceramic)
    for(const h of [25.5,27.5])pipe([x,23.5],[h,h+1],2,M.ceramic,{top:1.2})
    b.solid([x-.4,9.6,26],[x+.4,23.9,26.8],M.copper,{rot:[.21,0,0],bevel:0})
   }
   for(const x of [3,26])b.solid([x,22,1.5],[x+3,25,30],M.iron,{bevel:0})
   b.solid([2,21.5,30],[30,25.5,33],M.warn)
  }],
  // 储能站 2×1×1：一只电池柜，顶上两个铜接线柱。
  battery:['2,1,1',b=>{
   // 材质版。柜身前后各四扇蓝色的电池仓门，顶上两个瓷座铜接线柱，一根铜排相连。
   b.solid([0,2,0],[32,14,2],M.cast,{bevel:0})
   b.solid([0,2,2],[32,14,13],M.grey)
   for(const x of [1.5,9.1,16.7,24.3])for(const y of [1.5,14])b.solid([x,y,3],[x+6.2,y+.5,11],M.blue,{bevel:0})
   for(const x of [8,24]){b.drum([x,8],[13,14],2.4,M.ceramic,{n:8});b.drum([x,8],[14,15.5],1.4,M.copper,{n:8})}
   b.solid([8,7.4,14.4],[24,8.6,15],M.copper,{bevel:0})
   b.solid([15,14,11.2],[17,14.5,12.4],M.lampOk,{bevel:0})
  }],
  // 压板机 2×2×2：四柱液压机，台面上压着板坯，西、东两头是进出料箱，东南角是操作屏，蓄能罐立在出料箱上。
  press:['2,2,2',b=>{
   // 材质版。四根亮钢立柱托着横梁，横梁腰上一道警示色；台面上压着铜板坯。
   const pipe=(at,span,r,m,o)=>b.drum(at,span,r,m,{n:12,...o})
   b.solid([0,2,0],[32,30,4],M.cast)
   b.solid([7,6,4],[25,26,8],M.iron)
   b.solid([10,8,8],[22,24,8.8],M.copper,{bevel:0})
   for(const x of [4.5,27.5])for(const y of [11,21])pipe([x,y],[4,26],1.8,M.bright)
   b.solid([1,8,26],[31,24,31],M.grey)
   b.solid([.7,7.7,27.6],[31.3,24.3,29],M.warn,{bevel:0})
   pipe([16,16],[31,34.5],4.5,M.iron)
   pipe([16,16],[34.5,35.3],2,M.steel,{n:8})
   pipe([16,16],[14,26],3.2,M.bright)
   b.solid([9,10,12],[23,22,14],M.iron,{bevel:.5})
   // 西、东、南三面的进出料箱，东南角的操作台，出料箱上的蓄能罐。
   b.solid([0,1,4],[7,15,15],M.grey)
   b.solid([25,1,4],[32,15,15],M.grey)
   b.solid([1,25,4],[15,32,15],M.grey)
   b.solid([24,24,4],[30,30,11],M.grey)
   b.solid([25,30,6.5],[29,30.3,9.5],M.pit,{bevel:0})
   b.solid([25,25.5,11],[26.5,27,11.8],M.lampOk,{bevel:0})
   b.solid([27.5,25.5,11],[29,27,11.8],M.lampBusy,{bevel:0})
   pipe([28,6],[15,23],2.4,M.blue)
   pipe([28,6],[18.5,19.5],2.8,M.iron)
   pipe([28,6],[23,24],1.6,M.iron,{n:8})
  }],
  // 制砖机 3×3×2：钢底台上一座瓶形砖窑，圆窑身收成窑颈，正面是烧火的窑门；西北角是压坯机，尾砂从北墙进，压成的坯码进窑里；
  // 东北角是出砖台，台上码着烧好的砖。
  kiln:['3,3,2',b=>{
   // 材质版。窑身、窑肩、窑颈三段都是砖，砖层按高度排，三段接得上；窑腰和窑颈各一道铁箍，窑口一圈耐火砖，里面是黑的。
   // 正面的窑门是一座耐火砖门脸，铁门框里烧着火（发光，带泛光）。
   const pipe=(at,span,r,m,o)=>b.drum(at,span,r,m,{n:16,...o})
   b.solid([0,0,0],[48,48,2],M.cast)
   pipe([24,26],[2,16],21,M.brick)
   pipe([24,26],[16,28],21,M.brick,{top:10})
   pipe([24,26],[28,33],10,M.brick,{top:8.5})
   pipe([24,26],[15.4,16.6],21.5,M.iron)
   pipe([24,26],[27.4,28.6],10.6,M.iron)
   pipe([24,26],[33,34.5],9.5,M.firebrick)
   pipe([24,26],[34.5,34.7],7,M.pit)
   b.solid([15,43,2],[33,48,18],M.firebrick,{bevel:0})
   b.solid([18,48,2],[30,48.6,13],M.iron,{bevel:0})
   b.solid([19.5,48.6,3.5],[28.5,48.8,11.5],M.fire,{bevel:0})
   for(const h of [5.5,8.5])b.solid([19.5,48.8,h],[28.5,49.1,h+.8],M.iron,{bevel:0})
   // 压坯机（西北角，尾砂从北墙进）：机箱上一根液压缸顶着压头。
   b.solid([0,0,2],[16,14,16],M.grey)
   b.solid([.7,.7,12.4],[15.3,14.3,13.6],M.warn,{bevel:0})
   b.drum([8,7],[16,22],3,M.bright,{n:12})
   b.solid([4,3,22],[12,11,24.5],M.iron,{bevel:.5})
   // 出砖台（东北角）：台上码着烧好的砖。西边是坯料箱。
   b.solid([36,0,2],[48,16,16],M.grey)
   b.solid([38,3,16],[46,13,20],M.brick,{bevel:0})
   b.solid([40,5,20],[46,11,24],M.brick,{bevel:0})
   b.solid([0,16,2],[7,32,16],M.grey)
   b.solid([2,18,15],[4,20,16.6],M.lampBusy,{bevel:0})
  }],
 }
 // 舱室：贴在舱位那面墙上的一张接口图，只有色环和中间的接口标记，没有底板，略微浮出格子边界，不会和机身共面闪烁。
 // 贴图分物品（总线）和流体（仓）、输入（蓝环）和输出（橙环）。空舱位什么都不画，机身那面就是一堵平墙。
 const looks={'item|in':'bus_in','item|out':'bus_out','fluid|in':'hatch_in','fluid|out':'hatch_out'}
 const look=id=>looks[hatches[id].carries+'|'+hatches[id].mode]??'bus_in'
 function hatchAt(b,[cx,cy,cz],f,id){
  if(!hatches[id])return
  const axis=f>3?2:f&1,out=f===0||f===1||f===4,key='eswntb'[f],o=[cx*16,cy*16,cz*(16+GAP*2)],e=.06
  const r=[[0,16],[0,16]]
  r.splice(axis,0,out?[16,16+e]:[-e,0])
  b.box(r.map((p,k)=>o[k]+p[0]),r.map((p,k)=>o[k]+p[1]),look(id),{fit:key,only:key})
 }
 // 物品栏里舱室的图标：一个机壳方块，顶面和正面贴着接口图。
 const hatch=id=>model('hatch|'+id,b=>{
  b.solid([1.5,1.5,1.5],[14.5,14.5,14.5],M.grey,{bevel:0})
  b.box([1.5,1.5,14.5],[14.5,14.5,14.56],look(id),{fit:'t',only:'t'})
  b.box([1.5,14.5,1.5],[14.5,14.56,14.5],look(id),{fit:'s',only:'s'})
 })
 // 旧数据包里零件的贴图名对应的材质，过渡用。
 const OLD={hull:'grey',casing:'grey',steel:'steel',steel_top:'steel',steel_bottom:'iron',metal:'steel',drum_side:'steel',drum_top:'iron',pipe_side:'bright',grate:'cast',bricks:'brick',firebricks:'firebrick',wood:'wood',planks:'wood',glass:'glass',rubber:'rubber',copper:'copper'}
 // links 是管道自己的六向连接状态；mask 是核心算出的机器各面连通情况，port 是各面端口的资源单位。
 // rot 是机器的朝向；hatch 按 item.sockets 的顺序给出各舱位装着的舱室，不给时取数据包里自带的。
 function tile(item,{links=0,mask=0,above=false,below=false,port,rot=0,hatch}={}){
  if(item.type==='pipe')return model(item.id+'|'+links+'|'+above+'|'+below,b=>pipe(b,item,links,above,below))
  mask&=15
  const size=item.size??[1,1,1],sockets=item.sockets,[shape,large]=bigs[item.type]??[]
  hatch??=sockets?.map(s=>s.hatch??'')
  return model(item.id+'|'+rot+'|'+(sockets?hatch.join():mask+'|'+(port??'')),(b,fixed)=>{
   sockets?.forEach((s,k)=>hatchAt(fixed,...turn(item,rot,s.cell,s.face),hatch[k]))
   if(!item.parts&&shape===String(size))return large(wide(b),item)
   if(item.parts){
    // 数据包的自定义零件：material 是材质表里的名字，color 可选，换掉材质的底色。
    // 旧包写的是 texture（贴图名）和必填的 color：贴图名按 OLD 对到最接近的材质，白色当年表示「保留贴图原色」，所以不当底色用。
    for(const {shape,center:[x,y,h],size:[w,d,t],color,material,texture} of item.parts){
     const base=M[material]??M[OLD[texture]??'steel'],m=color&&(material||!/^#f{6}$/i.test(color))?{...base,c:new T.Color(color).getHex()}:base
     if(shape==='box')b.solid([(x-w/2+.5)*16,(y-d/2+.5)*16,(h-t/2)*16],[(x+w/2+.5)*16,(y+d/2+.5)*16,(h+t/2)*16],m)
     else b.drum([(x+.5)*16,(y+.5)*16],[(h-t/2)*16,(h+t/2)*16],w*8,m,{n:16})
    }
   }else machines[item.type](b,item)
   // 阶位色：以后用来区分机器阶位，目前默认包不设。
   if(item.tint!=null)b.solid([.5,.5,0],[15.5,15.5,1],mt(2,item.tint),{bevel:0})
   // 没有舱位的机器：已接通的面露出接口法兰（只画锚点格）。掩码是世界方向，不跟机身转。
   if(!sockets)sockets_(fixed,mask)
  },rot,size)
 }
 // model 和 knobs 给材质测试场景（src/swatch.js）用：同一套零件函数拼的试样，和机器同一个材质、同样的顶点属性。
 // depth 是投影网格的深度材质，tick 是时间 uniform，view.js 每次重画前设。
 return {material,depth,tick:clock.uTick,tile,unit,hatch,model,knobs}
}
