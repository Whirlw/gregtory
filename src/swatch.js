import * as T from 'three'
import {M} from './render/models.js'

// 材质测试场景（网址带 ?lab）：地上摆一片试样，每种材质一列、每种形状一行，旁边一台完整的粉碎机作对照。
// 试样走机器同一条路：同一套零件函数拼模型、同一个材质，挂在第一层上，所以照样投影受影、进编号缓冲，有描边、分界线和接触压暗，镜头操作也一样。
// 模拟不跑（main.js 不连核心），不读写本机存档。面板上能单独关掉各层效果、调几个强度，参数可以复制成一行，接在网址的 lab= 后面还原。
const $=id=>document.getElementById(id)
// 形状按行自北向南。每块占 2×2 格（模型坐标 0–32），块与块之间空一格，影子和接触压暗看得见，又不粘在一起。
const shapes=[
 ['平板',(b,m)=>b.solid([1,4,0],[31,28,3],m)],
 ['立板',(b,m)=>b.solid([1,14,0],[31,18,20],m)],
 ['方块',(b,m)=>b.solid([8,8,0],[24,24,16],m)],
 ['卧筒',(b,m)=>b.drum([16,7],[2,30],7,m,{axis:'x',n:12})],
 ['立筒',(b,m)=>b.drum([16,16],[0,20],7,m,{n:12})],
 // 料斗照粉碎机的做法：四棱台转 45°，上口大，两头不封。
 ['料斗',(b,m)=>b.drum([16,16],[0,12],8,m,{n:4,turn:Math.PI/4,top:13,open:true})],
 // 飞轮照粉碎机：轮缘、辐板、轮毂三段，轴朝南。
 ['飞轮',(b,m)=>{b.drum([16,8],[12,16],7.5,m,{axis:'y'});b.drum([16,8],[16,16.6],5.8,m,{axis:'y'});b.drum([16,8],[16.6,18],2.2,m,{axis:'y',n:8})}],
 ['细杆',(b,m)=>b.solid([2,15,0],[30,17,2],m,{bevel:.5})],
 // 螺栓大小：边长 1、1.5、2 单位的小块和一颗小圆柱，看最小的零件在画布上还剩几个像素。
 ['螺栓',(b,m)=>{b.solid([10,14,0],[11,15,1],m,{bevel:0});b.solid([14,14,0],[15.5,15.5,1.5],m,{bevel:.5});b.solid([18,14,0],[20,16,2],m,{bevel:.5});b.drum([23,15],[0,1.2],1,m,{n:8})}],
 // 罩子：本列材质的一只空心大盒罩着一块警示色的漆面小块。玻璃列看得见里面的小块、也看得出玻璃不投影；不透明的列把它整个挡住。
 ['罩子',(b,m)=>{b.solid([10,10,0],[22,22,10],M.warn);b.solid([6,6,0],[26,26,16],m)}],
]
const X=3,Y=18,STEP=3,kinds=['','金属','漆面','橡胶','玻璃','流体','发光','木','砖石']
// 开关默认全开；倍数以 0.1 为单位存成整数（10 即 1 倍），分档数是加在各类别档数上的偏移。
// 动画开关只管测试场景，和游戏顶栏的「动画」按钮（本机设置）互不影响；测试场景里那个按钮收起。
const flags=[['shadow','投影'],['soot','接触压暗'],['edges','描边和分界线'],['tex','纹理'],['env','环境反射'],['spec','太阳高光'],['quant','分档'],['motion','动画']]
const dials=[['bend','板面弯曲',10,0,20],['rows','拉丝',10,0,20],['grain','颗粒',10,0,20],['refl','反射强度',10,0,20],['gloss','高光强度',10,0,20],['steps','分档数',0,-3,3]]
const plain=()=>Object.fromEntries([...flags.map(([k])=>[k,true]),...dials.map(([k,,d])=>[k,d])])
const show=(k,v)=>k==='steps'?(v>0?'+':'')+v:(v/10).toFixed(1)
// 参数行：只写和默认不同的项，如 shadow:0,bend:0.5,steps:-2。
function encode(s){
 return [...flags.filter(([k])=>!s[k]).map(([k])=>k+':0'),...dials.filter(([k,,d])=>s[k]!==d).map(([k])=>k+':'+show(k,s[k]).replace('+',''))].join()
}
function decode(text){
 const s=plain()
 for(const t of (text??'').split(',')){
  const [k,v]=t.split(':'),f=flags.find(f=>f[0]===k),d=dials.find(d=>d[0]===k)
  if(f)s[k]=v!=='0'
  else if(d&&Number.isFinite(+v))s[k]=Math.min(d[4],Math.max(d[3],Math.round(k==='steps'?+v:v*10)))
 }
 return s
}
export function open(view,models,registry,query){
 // 只在这里给材质加 LAB 宏，倍数和开关才变成 uniform（见 models.js 的 knobs）；整场仍是一个材质。
 const {material,knobs:look}=models
 material.defines={...material.defines,LAB:''};material.needsUpdate=true
 const group=new T.Group(),matrix=new T.Matrix4()
 // 每个试样一个单实例的 InstancedMesh：编号缓冲按实例的平移算格号，每块落在自己的锚点格上，块与块之间有描边。
 const put=(model,x,y)=>{
  const mesh=new T.InstancedMesh(model.geometry,model.material,1)
  mesh.setMatrixAt(0,matrix.makeTranslation(x,0,y));mesh.castShadow=mesh.receiveShadow=true;mesh.customDepthMaterial=models.depth;mesh.computeBoundingSphere()
  group.add(mesh)
 }
 const names=Object.keys(M)
 shapes.forEach(([shape,make],r)=>names.forEach((name,c)=>put(models.model('lab|'+shape+'|'+name,b=>make(b,M[name])),X+c*STEP,Y+r*STEP)))
 const crusher=registry.find(m=>m?.type==='crusher')
 if(crusher)put(models.tile(crusher),X+names.length*STEP+1,Y+4*STEP)
 view.chunks.layers[0].add(group)
 // 默认镜头：和游戏打开时同样的转角和俯角，缩到整片试样都在面板左边。
 // 十九列以后缩到 0.3（1920 宽的桌面浏览器上整片连同粉碎机都在面板左边）。
 if(!query.has('pose'))view.pose([.32,Math.atan2(.79,.613),.3,X+names.length*STEP/2+9.5,Y+shapes.length*STEP/2-2])
 // 测试场景里没意义的界面收起来：产线实验、运行控制、存读档、模式按钮和手持栏。层级栏和转向、复位留着，只动镜头。
 for(const id of ['motion','flows','modes','corner','gesture','pause','speed','make','openMenu'])$(id).hidden=true
 document.querySelector('header').hidden=true
 // 手持栏只是看不见，也不占地方：调试读数按它的位置算高度，所以不能 display:none。
 $('dock').style.visibility='hidden'
 $('revision').textContent='材质测试场景'
 // 数字键在游戏里选手持栏，这里没有手持栏。
 const keys=window.onkeydown
 window.onkeydown=e=>/^[0-9]$/.test(e.key)||keys(e)
 const style=document.head.appendChild(document.createElement('style'))
 style.textContent=`#swatch{position:absolute;top:8px;right:56px;width:200px;max-height:calc(100% - 16px);overflow:auto;display:grid;gap:4px;align-content:start}
#swatch{z-index:5}
#swatch .row strong{line-height:20px}
#swatch .flags{display:grid;grid-template-columns:1fr 1fr;gap:2px}
#swatch .flags button{padding:0 4px}
#swatch .dials{display:grid;grid-template-columns:1fr 20px 28px 20px;gap:2px}
#swatch .dials span{line-height:20px}
#swatch .dials b{line-height:20px;text-align:right;color:var(--dim)}
#swatch .dials b.on{color:var(--amber)}
#swatch .dials button{padding:0 6px}
#swatch p{color:var(--dim)}
#swatch #swatchLine{color:var(--cyan);word-break:break-all}
#swatchBody{display:grid;gap:4px}
.narrow #swatch{top:4px;right:56px;width:184px}`
 const el=(tag,parent,text='',o={})=>parent.appendChild(Object.assign(document.createElement(tag),{textContent:text},o))
 const panel=el('article',$('ui'),'',{id:'swatch',className:'glass'}),head=el('div',panel,'',{className:'row'})
 el('strong',head,'材质测试')
 const fold=el('button',head,'收起'),body=el('div',panel,'',{id:'swatchBody'})
 // 手机竖屏放不下：默认收起，只剩标题一行，展开后面板自己滚动。
 const folded=on=>{body.hidden=on;fold.textContent=on?'展开':'收起'}
 fold.onclick=()=>folded(!body.hidden)
 folded(document.documentElement.classList.contains('narrow'))
 const grid=el('div',body,'',{className:'flags'}),buttons={}
 for(const [k,label] of flags)(buttons[k]=el('button',grid,label)).onclick=()=>{s[k]=!s[k];apply()}
 const rows=el('div',body,'',{className:'dials'}),values={}
 for(const [k,label,,lo,hi] of dials){
  el('span',rows,label)
  el('button',rows,'-',{ariaLabel:label+'减'}).onclick=()=>{s[k]=Math.max(lo,s[k]-1);apply()}
  values[k]=el('b',rows)
  el('button',rows,'+',{ariaLabel:label+'加'}).onclick=()=>{s[k]=Math.min(hi,s[k]+1);apply()}
 }
 const tools=el('div',body,'',{className:'row'})
 el('button',tools,'复位',{id:'swatchReset'}).onclick=()=>{s=plain();apply()}
 const line=el('p',body,'',{id:'swatchLine'})
 el('button',tools,'复制参数',{id:'swatchCopy'}).onclick=()=>navigator.clipboard?.writeText(line.textContent).then(()=>line.title='已复制',()=>{})
 // 图例：列按材质表的顺序，同类的连着写，类别名写在后面。
 const groups=[...new Set(names.map(n=>M[n].k))].map(k=>names.filter(n=>M[n].k===k).join(' ')+'（'+kinds[k]+'）')
 el('p',body,'列，自西向东：'+groups.join(' '))
 el('p',body,'行，自北向南：'+shapes.map(([n])=>n).join(' ')+'。最东边是粉碎机。')
 let s=decode(query.get('lab')),passes=''
 function apply(){
  const v=k=>s[k]/10
  look.uBend.value=v('bend');look.uRows.value=s.tex?v('rows'):0;look.uGrain.value=s.tex?v('grain'):0;look.uWorn.value=s.tex?1:0
  look.uEnv.value=s.env?v('refl'):0;look.uSpec.value=s.spec?v('gloss'):0;look.uSteps.value=s.steps;look.uQuant.value=s.quant?1:0
  for(const [k] of flags)buttons[k].setAttribute('aria-pressed',s[k])
  for(const [k,,d] of dials){values[k].textContent=show(k,s[k]);values[k].className=s[k]===d?'':'on'}
  // 参数同时写回网址（不留历史），刷新或把网址发给别人都还原到这一组。
  const text=encode(s),rest=location.search.slice(1).split('&').filter(p=>p&&!/^lab(=|$)/.test(p))
  line.textContent='lab'+(text?'='+text:'');line.title=''
  history.replaceState(null,'','?'+[...rest,line.textContent].join('&'))
  // 三遍的开关变了才交给 view（关投影要重编材质、重画阴影图）；其余只改 uniform，重画一帧。
  const p=[s.shadow,s.soot,s.edges].join()
  if(p!==passes){passes=p;view.passes(s)}else view.draw()
  view.animate(s.motion)
 }
 apply()
}
