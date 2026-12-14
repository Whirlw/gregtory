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
export function createModels(art,resources,hatches={}){
 const material=new T.MeshLambertMaterial({vertexColors:true,alphaTest:.5,side:T.DoubleSide,flatShading:true})
 if(art.texture)material.map=art.texture
 const stock=new Map()
 function builder(parts){
  function finish(g,c,o){
   if(o.rot)g.rotateX(o.rot[0]).rotateY(o.rot[1]).rotateZ(o.rot[2])
   g.translate(c.x,c.y,c.z)
   const color=new T.Color(o.tint??0xffffff),a=new Float32Array(g.attributes.position.count*3)
   for(let i=0;i<a.length;i+=3)color.toArray(a,i)
   g.setAttribute('color',new T.BufferAttribute(a,3))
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
   const pick=k=>typeof tex==='string'?tex:tex[k]??tex.t??tex.side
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
  return {box,drum,decal}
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
 // 管道：格子正中心一个方块，按六个方向的连接状态各伸出一段同样粗细的管身，伸到格子边界，端面开口。
 // 流体管和物品管外形、贴图相同，只靠颜色区分：流体管钢灰，物品管铜黄。上下两段在层间正中相接；above、below 表示上下邻格是机器，管身多伸一截接到机身。
 function pipe(b,item,links,above,below){
  const fluid=item.pipe?.carries!=='item',r=3,lo=8-r,hi=8+r
  const side='pipe_side',end='pipe_small_in',o={tint:fluid?0xaab1b9:0xd0a066}
  b.box([lo,lo,lo],[hi,hi,hi],side,o)
  for(let d=0;d<4;d++)if(links&1<<d){
   const {axis,span:[a,c],flip}=run(d,r,8),face=axis==='x'?flip?'w':'e':flip?'n':'s'
   if(axis==='x')b.box([a,lo,lo],[c,hi,hi],{all:side,side,[face]:end},o)
   else b.box([lo,a,lo],[hi,c,hi],{all:side,side,[face]:end},o)
  }
  if(links&16)b.box([lo,lo,hi],[hi,hi,above?16+GAP*2:16+GAP],{side,t:end},o)
  if(links&32)b.box([lo,lo,below?-10:-GAP],[hi,hi,lo],{side,t:end,b:end},o)
 }
 // 机器在已连接的面上露出接口法兰。
 function sockets_(b,mask,units=''){
  for(let d=0;d<4;d++)if(mask&1<<d){
   const {axis,span,flip}=run(d,5,8),[a,c]=span,face=axis==='x'?flip?'w':'e':flip?'n':'s',tex={all:'steel',[face]:units.split(',')[d]==='item'?'item_hatch':'fluid_hatch'}
   // 接口法兰与管道同高，居中在格子半高处。
   if(axis==='x')b.box([a,4,4],[c,12,12],tex,{fit:face})
   else b.box([4,a,4],[12,c,12],tex,{fit:face})
  }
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
  // 仓库：托盘上的金属货箱，箱盖贴着所存物品。
  crate(b,item){
   for(const y of [2,11.5])b.box([1,y,0],[15,y+2.5,1],'steel')
   b.box([1,1,1],[15,15,2],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.box([2,2,2],[14,14,12],'crate',{fit:'ewsn'})
   b.box([1.5,1.5,12],[14.5,14.5,13.5],{side:'hull',t:'steel_top'},{top:true})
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
   for(const x of [3,11])for(const y of [3,11])b.box([x,y,0],[x+2,y+2,2.5],'steel')
   b.drum([8,8],[1.5,13.5],6.5,{side:'drum_side',t:'drum_top',b:'steel_bottom'},{n:12,wrap:4})
   b.drum([8,8],[13.5,14.5],5,{side:'pipe_side',t:'drum_top'},{n:12,tint:STEEL})
   b.drum([8,8],[14.5,16],2,{side:'pipe_side',t:'pipe_large_in'},{n:8,tint:LIGHT,cap:'fit'})
   b.box([7,14.3,2],[9,14.9,13],'bars',{fit:'s'})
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
 // 贴图按格投影，跨格的盒体在格线处切开；转过角度的盒体用 raw 不切。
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
 const bigs={
  // 采矿机 2×2×2：三段收窄的井架吊着钻杆，东北角是出矿仓，东南角是卷扬机。
  miner:['2,2,2',b=>{
   b.box([1,1,0],[31,31,2],{side:'hull',t:'grate',b:'steel_bottom'})
   for(const [h,r0,r1] of [[2,13,10],[11,10,7.5],[20,7.5,5.5]])b.drum([12,20],[h,h+9],r0,'frame',{n:4,wrap:4,turn:Math.PI/4,top:r1,fit:true,open:true})
   for(const [h,r] of [[10.6,7.4],[19.6,5.6]])b.box([12-r,20-r,h],[12+r,20+r,h+.8],'steel')
   b.box([8,16,29],[16,24,33],{side:'gearbox',t:'engine_top',b:'steel_bottom'},{fit:true})
   b.box([8.6,16.6,28],[15.4,23.4,29],'stripes',{fit:'ewsn'})
   b.drum([12,20],[5,29],1.4,'pipe_side',{n:8,tint:DARK,fit:true})
   b.drum([12,20],[2,5.5],.6,'pipe_side',{n:8,tint:LIGHT,top:3,fit:true})
   b.box([20,1,2],[31,15,15],{side:'hull',t:'steel_top'})
   b.box([22,3,15],[29,13,15.8],{side:'steel',t:'grate'},{fit:'t'})
   b.box([13,5,6],[20,10,10],'steel')
   b.drum([24,6],[19,28],3.6,{side:'cell_side',t:'rotor',b:'rotor'},{axis:'x',n:10,wrap:2,fit:true})
   for(const x of [18.5,28])b.box([x,20,2],[x+1.5,28,8],'steel')
  }],
  // 粉碎机 2×1×2：机座上架着宽口料斗，斗口能看到破碎辊，正面挂飞轮。
  crusher:['2,1,2',b=>{
   b.box([1,1,0],[31,15,14.5],{side:'steel',s:'crusher_front',t:'steel_top',b:'steel_bottom'},{top:true})
   b.box([3,2.5,14.5],[29,13.5,19],'hull')
   b.box([2,1.5,19],[30,14.5,24],'steel')
   b.box([.8,.8,24],[31.2,15.2,30],{side:'hull',t:'wheels'})
   for(const [a,c] of [[[.5,.5,30],[31.5,1.8,31.2]],[[.5,14.2,30],[31.5,15.5,31.2]],[[.5,1.8,30],[1.8,14.2,31.2]],[[30.2,1.8,30],[31.5,14.2,31.2]]])b.box(a,c,'steel')
   b.drum([24,8],[15,16],5,{side:'pipe_side',t:'rotor',b:'rotor'},{axis:'y',n:10,tint:STEEL})
   b.drum([24,8],[0,1],5,{side:'pipe_side',t:'rotor',b:'rotor'},{axis:'y',n:10,tint:STEEL})
  }],
  // 洗矿机 2×2×1：西北角是阀室（进料、进水、回水都接在它上面），其余三格是连成 L 形的水槽，东、南两端各一个出料箱。
  washer:['2,2,1',b=>{
   b.box([1,1,0],[31,31,2],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.box([1,1,2],[16,16,13],{side:'hull',t:'steel_top'})
   b.box([16,1,2],[31,3,9],'steel');b.box([29,3,2],[31,31,9],{all:'steel',e:'washer_side'},{top:true})
   b.box([1,29,2],[29,31,9],{all:'steel',s:'washer_front'},{top:true});b.box([1,16,2],[3,29,9],'steel')
   b.box([16,3,2],[29,29,7.5],'water');b.box([3,16,2],[16,29,7.5],'water')
   b.box([26,1.5,2],[31,14.5,14.5],{side:'hull',t:'steel_top'})
   b.box([1.5,26,2],[14.5,31,14.5],{side:'hull',t:'steel_top'})
   for(const y of [1.2,28.8])b.box([21.5,y,9],[23.5,y+2,16],'hull')
   b.box([21,1.2,16],[24,30.8,17.5],{all:'hull',t:'steel_top'})
   for(const y of [10,22]){
    b.drum([22.5,y],[6,16],.8,'pipe_side',{n:6,tint:STEEL,fit:true})
    b.box([18.5,y-.4,6],[26.5,y+.4,8.6],'metal',{tint:STEEL})
    b.box([22.1,y-4,6],[22.9,y+4,8.6],'metal',{tint:STEEL})
   }
   b.box([4,18,7.5],[14,25,8.3],{side:'steel',t:'grate'})
  }],
  // 补水泵 2×1×1：卧式电机带蜗壳，东头是出水箱，吸水管朝上。
  pump:['2,1,1',b=>{
   b.box([1,3,0],[31,13,2],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.drum([8,7],[2,14],4.6,{side:'cell_side',t:'fan',b:'fan'},{axis:'x',n:10,wrap:2,fit:true})
   for(const x of [4,11])b.drum([8,7],[x,x+1],5.1,'pipe_side',{axis:'x',n:10,tint:DARK,fit:true})
   b.drum([8,7],[14,17],1.6,'pipe_side',{axis:'x',n:8,tint:LIGHT,fit:true})
   b.drum([8,7.5],[17,23],6,{side:'pipe_side',t:'rotor',b:'rotor'},{axis:'x',n:12,tint:STEEL,fit:true})
   b.box([23,1.5,2],[31,14.5,14.5],{side:'hull',t:'steel_top'})
   b.drum([20,8],[12,16],1.8,{side:'pipe_side',t:'pipe_in'},{n:8,tint:LIGHT,...round})
  }],
  // 净水机 2×2×1：西北角是集水箱，东侧两根滤柱，西南角是沉淀槽。
  purifier:['2,2,1',b=>{
   b.box([1,1,0],[31,31,2],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.box([1,1,2],[15,15,13],{side:'hull',t:'steel_top'})
   for(const y of [8,24]){
    b.drum([24,y],[2,16],5.5,{side:'pipe_side',t:'filter'},{n:10,tint:LIGHT,...round})
    for(const h of [4,13])b.drum([24,y],[h,h+1.2],6.1,'pipe_side',{n:10,tint:STEEL,...round})
    b.drum([24,y],[16,17.5],1.6,'pipe_side',{n:6,tint:STEEL,...round})
   }
   b.drum([24,17],[8,24],1,'pipe_side',{axis:'y',n:6,tint:STEEL,fit:true})
   b.drum([8,8],[15,19],1.4,'pipe_side',{axis:'x',n:6,tint:STEEL,fit:true})
   b.box([1.5,17,2],[15,31,7],{side:'steel',t:'filter'})
   b.box([16,27,2],[19,31,10],{side:'steel',s:'screen',t:'steel_top'},{fit:'s'})
   b.drum([8,18],[7,13.6],1.2,'pipe_side',{n:6,tint:STEEL,...round})
   b.drum([8,13],[13,18],1.2,'pipe_side',{axis:'y',n:6,tint:STEEL,fit:true})
  }],
  // 组装机 2×2×1：大工作台，三面各一个料柜，台面中间是装配板和机械臂，前沿是操作台。
  assembler:['2,2,1',b=>{
   b.box([1,1,0],[31,31,6],{side:'hull',t:'steel_top',b:'steel_bottom'},{top:true})
   b.box([1,1.5,6],[6,14.5,14.5],{side:'hull',t:'steel_top'})
   b.box([1.5,26,6],[14.5,31,14.5],{side:'hull',t:'steel_top'})
   b.box([26,1.5,6],[31,14.5,14.5],{side:'hull',t:'steel_top'})
   b.box([9,5,6],[23,19,6.8],{side:'steel',t:'grate'})
   b.drum([22,23],[6,8],3.4,{side:'pipe_side',t:'cell_top'},{n:8,tint:STEEL,...round})
   b.raw([20.4,21.4,8],[23.6,24.6,10.5],'gearbox',{fit:true})
   b.raw([21.2,22.2,10],[22.8,23.8,17.5],'stripes',{rot:[-.25,0,0],fit:true})
   b.drum([22.5,17],[20.6,23.4],1.5,{side:'pipe_side',t:'gearbox'},{axis:'x',n:8,tint:DARK,fit:true})
   b.raw([21.3,12,15.6],[22.7,20,17],'steel',{rot:[-.3,0,0],fit:true})
   b.raw([21.4,12.2,10.5],[22.6,13.4,15],'metal',{tint:DARK})
   b.raw([21,11.2,9.6],[23,12,11.2],'metal',{tint:LIGHT});b.raw([21,13.6,9.6],[23,14.4,11.2],'metal',{tint:LIGHT})
   b.box([16,26,6],[24,31,11],{side:'steel',s:'screen',t:'control'},{fit:'st'})
  }],
  // 发电机 2×1×1：卧式涡轮接铜线绕组，排气管朝上，东头是接线箱。
  generator:['2,1,1',b=>{
   b.box([1,3,0],[31,13,2],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.drum([8,8],[2,17],5.6,{side:'steel',t:'turbine',b:'turbine'},{axis:'x',n:12,wrap:4,fit:true})
   b.drum([8,8],[17,18.5],6.2,'pipe_side',{axis:'x',n:12,tint:DARK,fit:true})
   b.drum([8,8],[18.5,27],4.4,{side:'coil',t:'energy_out'},{axis:'x',n:12,wrap:4,fit:true})
   b.drum([7,8],[13,18],1.7,{side:'pipe_side',t:'pipe_in'},{n:8,tint:DARK,...round})
   b.box([27,3.5,2],[31,12.5,11],{side:'steel',s:'hazard',t:'steel_top'},{fit:'s'})
  }],
  // 配电站 1×1×2：两层高的油浸变压器，两侧散热片，顶上三根瓷套管和油枕。
  transformer:['1,1,2',b=>{
   b.box([1,1,0],[15,15,2],{side:'hull',t:'steel_top',b:'steel_bottom'})
   b.box([3.5,3.5,2],[12.5,12.5,23],'hull')
   b.box([5,12.5,6],[11,13.1,12],{all:'steel',s:'energy_multi'},{fit:'s'})
   for(const x of [1.2,12.8])for(const y of [4.5,6.5,8.5,10.5])b.box([x,y,4],[x+2,y+1,21],'fins',{fit:'ewsn'})
   b.box([3,3,23],[13,13,24.2],{side:'steel',t:'steel_top'})
   for(const x of [5,8,11]){
    b.drum([x,9.5],[24.2,31],.7,'pipe_side',{n:6,tint:CERAMIC,fit:true})
    for(const h of [25.4,27.2,29])b.drum([x,9.5],[h,h+.8],1.5,'cell_top',{n:6,tint:CERAMIC,...round})
   }
   b.drum([5,26.4],[4,12],1.8,{side:'pipe_side',t:'drum_top'},{axis:'x',n:8,tint:STEEL,fit:true})
  }],
  // 变电站 2×1×2：两座格构塔撑着横梁，梁下吊三串绝缘子接铜排，下方是一排开关柜。
  station:['2,1,2',b=>{
   for(const x of [1,27.5]){
    for(let h=1;h<29;h+=7)b.box([x,6,h],[x+3.5,10,h+7],'frame',{fit:'ewsn'})
    b.box([x-.5,5.5,0],[x+4,10.5,1],'steel')
   }
   b.box([.5,6,29],[31.5,10,31.5],{side:'stripes',t:'steel_top',b:'steel_bottom'})
   for(const x of [9,16,23]){
    b.drum([x,8],[20,29],.5,'pipe_side',{n:6,tint:DARK,fit:true})
    for(const h of [21.5,23.5,25.5])b.drum([x,8],[h,h+.8],1.5,'cell_top',{n:6,tint:CERAMIC,...round})
   }
   b.box([7,7.6,19.2],[25,8.4,20],'metal',{tint:COPPER})
   b.box([7,3,0],[25,13,12],{side:'hull',s:'energy_in',t:'hazard'},{fit:'st'})
  }],
  // 压板机 2×2×2：四柱液压机，台面上压着板坯，西、东两头是进出料箱，东南角是操作屏，蓄能罐立在出料箱上。
  press:['2,2,2',b=>{
   b.box([1,2,0],[31,30,4],{side:'hull',t:'steel_top',b:'steel_bottom'})
   // 俯视时顶面占了大半画面：横梁只做窄窄一条，台面和板坯从梁的前后露出来。
   b.box([7,4,4],[25,28,8],'bars')
   b.box([10,6,8],[22,26,8.8],'metal',{tint:COPPER})
   for(const x of [2,25])b.box([x,10,4],[x+5,22,26],'hull')
   b.box([1.5,9.5,26],[30.5,22.5,31],{side:'stripes',t:'steel_top',b:'steel_bottom'})
   b.drum([16,16],[31,34],4.5,{side:'pipe_side',t:'rotor'},{n:10,tint:LIGHT,...round})
   b.drum([16,16],[14,26],3.5,'pipe_side',{n:10,tint:LIGHT,fit:true})
   for(const x of [10,22])b.drum([x,16],[14,26],.8,'pipe_side',{n:6,tint:DARK,fit:true})
   b.box([9,11,12],[23,21,14],'metal',{tint:STEEL})
   b.box([1,2,4],[7,14.5,14.5],{side:'hull',t:'steel_top'})
   b.box([25,2,4],[31,14.5,14.5],{side:'hull',t:'steel_top'})
   b.box([1.5,25,4],[14.5,30,14.5],{side:'hull',t:'steel_top'})
   b.box([24,24,4],[30,30,11],{side:'steel',s:'screen',t:'control'},{fit:'st'})
   b.drum([28,6],[14.5,23],2.4,{side:'cell_side',t:'cell_top'},{n:8,wrap:2,...round})
   b.drum([28,6],[23,25.5],.8,'pipe_side',{n:6,tint:DARK,...round})
  }],
  // 制砖机 2×2×2：双膛砖窑，拱顶逐级收窄，北侧是进料的燃烧室，烟道横接到东北角的高烟囱。
  kiln:['2,2,2',b=>{
   b.box([1,9,0],[31,31,14.5],{side:'bricks',s:'kiln_front',t:'bricks'})
   b.box([3,9,14.5],[29,31,17],'bricks');b.box([6,9,17],[26,31,19.5],'bricks');b.box([10,9,19.5],[22,31,21],'bricks')
   for(const y of [14,25])b.box([.5,y,5],[31.5,y+1,6.5],'steel')
   b.box([13,16,21],[19,24,21.8],{side:'steel',t:'grate'})
   b.box([1.5,1,0],[14.5,9,14.5],{side:'firebox',t:'steel_top'})
   b.box([4,2.5,14.5],[12,8,15.5],{side:'steel',t:'heat_vent'},{fit:'t'})
   b.drum([5.5,8],[14.5,21],2.4,'pipe_side',{axis:'x',n:8,tint:DARK,fit:true})
   b.box([21,1,0],[31,9,29],'bricked')
   b.box([20.5,.5,14.5],[31.5,9.5,15.7],'steel')
   b.box([20,0,29],[32,10,32],{side:'firebricks',t:'pipe_casing'},{fit:'t'})
  }],
 }
 // 舱室：嵌在舱位那一面墙上的一个接口箱，外表面是接口贴图，略微凸出格子边界，永远盖在机身的面上，不会共面闪烁。
 // 贴图分物品（总线）和流体（仓）、输入（蓝圈）和输出（橙圈）。空舱位什么都不画，机身那面就是一堵平墙。
 const looks={'item|in':'bus_in','item|out':'bus_out','fluid|in':'hatch_in','fluid|out':'hatch_out'}
 const look=id=>looks[hatches[id].carries+'|'+hatches[id].mode]??'port_in'
 function hatchAt(b,[cx,cy,cz],f,id){
  if(!hatches[id])return
  const axis=f>3?2:f&1,out=f===0||f===1||f===4,key='eswntb'[f],o=[cx*16,cy*16,cz*(16+GAP*2)],e=.06
  // 沿面的法线从格心向外量 4 到 8（多凸出 e），另外两个轴上占 1.5–14.5。
  const r=[[1.5,14.5],[1.5,14.5]]
  r.splice(axis,0,out?[12,16+e]:[-e,4])
  b.box(r.map((p,k)=>o[k]+p[0]),r.map((p,k)=>o[k]+p[1]),{all:'hull',side:'hull',t:'steel_top',[key]:look(id)},{fit:key})
 }
 // 物品栏里舱室的图标：一个机壳方块，正面是接口贴图。
 const hatch=id=>model('hatch|'+id,b=>b.box([1.5,1.5,1.5],[14.5,14.5,14.5],{side:'hull',t:look(id),b:'steel_bottom',s:look(id)},{fit:'st'}))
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
    for(const {shape,center:[x,y,h],size:[w,d,t],color,texture} of item.parts){
     const tex=hasTile(texture)?texture:'metal',tint=new T.Color(color).getHex()
     if(shape==='box')wide(b).box([(x-w/2+.5)*16,(y-d/2+.5)*16,(h-t/2)*16],[(x+w/2+.5)*16,(y+d/2+.5)*16,(h+t/2)*16],tex,{tint})
     else b.drum([(x+.5)*16,(y+.5)*16],[(h-t/2)*16,(h+t/2)*16],w*8,tex,{tint,n:12,wrap:texture?4:1})
    }
   }else machines[item.type](b,item)
   // 阶位色：以后用来区分机器阶位，目前默认包不设。
   if(item.tint!=null)b.box([.5,.5,0],[15.5,15.5,1],'metal',{tint:item.tint})
   // 没有舱位的机器：已接通的面露出接口法兰（只画锚点格）。掩码是世界方向，不跟机身转。
   if(!sockets)sockets_(fixed,mask,port)
  },rot,size)
 }
 return {material,tile,unit,hatch}
}
