import * as T from 'three'
const span=16
export const pitch=1.16
const FACES=['east','south','west','north','up','down']
const noise=(x,y)=>{
 let h=Math.imul(x,374761393)^Math.imul(y,668265263)
 h=Math.imul(h^h>>>13,1274126177)
 return ((h^h>>>16)>>>0)/4294967296
}
// 占地的宽、深、高：朝向为奇数时宽深互换。朝向是俯视顺时针转过几个 90°。
export function extent(item,rot=0){
 const [w,d,h]=item?.size??[1,1,1]
 return rot&1?[d,w,h]:[w,d,h]
}
// 把数据包里按朝向 0 写的占地格偏移和面，换算到朝向 rot。锚点始终是占地的西北下角。
export function turn(item,rot,[dx,dy,dz]=[0,0,0],face){
 const [w,d]=item.size??[1,1,1],f=typeof face==='string'?FACES.indexOf(face):face
 return [[...[[dx,dy],[d-1-dy,dx],[w-1-dx,d-1-dy],[dy,w-1-dx]][rot],dz],f<4?(f+rot)%4:f]
}
export class Chunks{
 constructor(scene,[w,h,n],registry,models,land){
  this.layers=Array.from({length:n},()=>new T.Group())
  scene.add(...this.layers)
  this.registry=registry
  this.models=models
  // 地面：每格一种地板（见 ground.js），没有地面的场景是 undefined。
  this.land=land
  this.w=w;this.h=h
  this.n=n
  // cells 记下每格的机器编号，多格机器的每个占地格都填；owner 是该格所属机器的锚点格，空格为 -1。
  this.cells=new Uint16Array(w*h*n)
  this.owner=new Int32Array(w*h*n).fill(-1)
  this.rots=new Uint8Array(w*h*n)
  // 每格六个面上装的舱室 ID，只有声明了舱位的机器才有。
  this.hatches=new Map()
  this.groups=new Map()
  this.ports=new Map()
  this.masks=new Uint8Array(w*h*n)
  // 每格管道自己的六向连接状态（东、南、西、北、上、下各一位），随编辑一起由核心下发。
  this.links=new Uint8Array(w*h*n)
  // 资源点：锚点格到数据包里的资源点定义。它们不在 cells 里，只在快照里随世界一起下发。
  // ground 是资源点占的每一格到它的锚点格：占地同机器一样从锚点向东、向南伸，高出世界顶的那几层不算。
  this.spots=new Map()
  this.ground=new Map()
 }
 // 这格上的资源点定义，没有是 undefined。
 spot(i){
  return this.spots.get(this.ground.get(i))
 }
 // 岩体：山的一格，采一次就没了。和核心同一条规则：有一面挨着空气才看得见、采得到，
 // 空气是不是岩体的邻格和顶层上面的天，地图边和地面不算。
 rock(i){
  return !!this.spots.get(i)?.rock
 }
 bare(i){
  const [x,y,z]=this.point(i),layer=this.w*this.h
  return z+1===this.n||!this.rock(i+layer)||z>0&&!this.rock(i-layer)||x>0&&!this.rock(i-1)||x+1<this.w&&!this.rock(i+1)||y>0&&!this.rock(i-this.w)||y+1<this.h&&!this.rock(i+this.w)
 }
 // 采掉一块岩体：它自己和六个邻格的区块重画，原先埋着的邻格露出来。
 dig(i){
  if(!this.spots.delete(i))return
  this.ground.delete(i)
  const dirty=new Map(),layer=this.w*this.h,[x,y]=this.point(i)
  for(const j of [i,i+layer,i-layer,x>0?i-1:-1,x+1<this.w?i+1:-1,i-this.w,i+this.w]){
   if(j<0||j>=this.cells.length)continue
   const [a,b,z]=this.point(j),left=a-a%span,top=b-b%span
   dirty.set(this.index(left,top,z),{left,top,z})
  }
  for(const [k,area] of dirty)this.rebuild(k,area)
 }
 // 机器放在 cover 这些格上，地面答不答应（同核心的 grounded）：bad 是落在立不住东西的地板上的格，
 // miss 是机器要的那种地板一格也没踩到。只管第一层。
 grounded(cover,item){
  const {land}=this,layer=this.w*this.h,bad=[]
  if(!land)return {bad,miss:false}
  let met=!item.floor
  for(const c of cover)if(c<layer){
   const k=land.kinds[land.cells[c]]
   if(k.id===item.floor)met=true
   else if(k.solid===false)bad.push(c)
  }
  return {bad,miss:!met}
 }
 index(x,y,z){
  return x>=0&&x<this.w&&y>=0&&y<this.h?x+this.w*(y+z*this.h):-1
 }
 // 机器放在锚点 i、朝向 rot 时占的所有格；有一格出界就返回 null。
 cover(i,item,rot=0){
  const [x,y,z]=this.point(i),[w,d,h]=extent(item,rot),list=[]
  if(x+w>this.w||y+d>this.h||z+h>this.n)return null
  for(let c=0;c<h;c++)for(let b=0;b<d;b++)for(let a=0;a<w;a++)list.push(this.index(x+a,y+b,z+c))
  return list
 }
 // 所在机器的锚点格；空格和管道返回自身。
 root(i){
  return i>=0&&this.owner[i]>=0?this.owner[i]:i
 }
 // 还空着、装得下舱室 id 的舱位：[格, 面] 的列表，格和面都按机器的朝向换算过。
 free(id){
  const list=[]
  this.owner.forEach((o,i)=>{
   const item=o===i&&this.registry[this.cells[i]]
   if(!item?.sockets)return
   const [x,y,z]=this.point(i)
   for(const s of item.sockets){
    if(s.hatch||s.accepts&&!s.accepts.includes(id))continue
    const [[a,b,c],f]=turn(item,this.rots[i],s.cell,s.face),cell=this.index(x+a,y+b,z+c)
    if(!this.hatches.get(cell)?.[f])list.push([cell,f])
   }
  })
  return list
 }
 point(i){
  return [i%this.w,Math.floor(i/this.w)%this.h,Math.floor(i/(this.w*this.h))]
 }
 // 方向依次是东、南、西、北、上、下；出界返回 -1。
 neighbor(i,d){
  const [x,y,z]=this.point(i),[dx,dy,dz]=[[1,0,0],[0,1,0],[-1,0,0],[0,-1,0],[0,0,1],[0,0,-1]][d]
  const j=this.index(x+dx,y+dy,z+dz)
  return z+dz>=0&&j<this.cells.length?j:-1
 }
 patch({edits,base,masks=[],ports=[],hatches=[],spots}){
  const dirty=new Map()
  if(base===null){
   this.ports.clear();this.hatches.clear();this.cells.fill(0);this.owner.fill(-1);this.rots.fill(0);this.links.fill(0);this.masks.fill(0)
   for(const [k,g] of this.groups)dirty.set(k,g.userData)
  }
  // 模型挂在锚点格所在的区块上，所以占地格有变化时刷新的是锚点的区块。
  const mark=i=>{
   if(i<0||i>=this.cells.length)return
   const [x,y,z]=this.point(this.root(i)),left=x-x%span,top=y-y%span
   dirty.set(this.index(left,top,z),{left,top,z})
  }
  // 管道外形只看自己的连接状态，另加上下邻格是不是机器，所以改动只波及本格，以及上下紧挨着的管道。
  const pipe=i=>this.registry[this.cells[i]]?.type==='pipe'
  const layer=this.w*this.h
  const fill=(i,item,rot,id)=>{
   for(const c of this.cover(i,item,rot)??[i]){
    mark(c)
    this.cells[c]=id;this.owner[c]=id?i:-1;this.ports.delete(c);this.hatches.delete(c)
    for(const j of [c+layer,c-layer])if(pipe(j))mark(j)
   }
  }
  // 编辑项只列锚点：[格, 编号, 连接, 朝向]，朝向为 0 时省略。拆除或换成别的东西时先清掉原来的整块占地。
  for(const [i,id,links,rot=0] of edits){
   const old=this.cells[i]
   if(old&&old!==id)fill(i,this.registry[old],this.rots[i],0)
   if(id)fill(i,this.registry[id],rot,id)
   else mark(i)
   this.links[i]=links;this.rots[i]=id?rot:0
  }
  if(spots){
   for(const i of this.spots.keys())mark(i)
   this.spots=new Map(spots);this.ground=new Map()
   for(const [i,{size:[a,b,c]=[1,1,1]}] of this.spots){
    mark(i)
    for(const j of this.cover(i,{size:[a,b,Math.min(c,this.n-this.point(i)[2])]})??[i])this.ground.set(j,i)
   }
  }
  for(const [i,p] of ports)this.ports.set(i,p)
  for(const [i,h] of hatches){this.hatches.set(i,h);mark(i)}
  for(const [i,mask] of masks){
   if(this.masks[i]===mask)continue
   this.masks[i]=mask;mark(i)
  }
  for(const [k,area] of dirty)this.rebuild(k,area)
  return dirty.size
 }
 rebuild(key,area){
  const {left,top,z}=area
  const old=this.groups.get(key)
  if(old){
   for(const mesh of old.children)mesh.dispose()
   old.removeFromParent()
   this.groups.delete(key)
  }
  const batches=new Map(),{models}=this,layer=this.w*this.h
  const machine=i=>i>=0&&i<this.cells.length&&this.cells[i]>0&&this.registry[this.cells[i]].type!=='pipe'
  function add(model,i){
   if(!batches.has(model))batches.set(model,[])
   batches.get(model).push(i)
  }
  for(let y=top;y<Math.min(top+span,this.h);y++)for(let x=left;x<Math.min(left+span,this.w);x++){
   const i=this.index(x,y,z),id=this.cells[i],spot=this.spots.get(i)
   // 岩体：露着的画成岩石，同层顶面相接；埋着的是一块黑，切层时看到的山体内部。
   if(spot?.rock){
    const top=z+1===this.n||!this.rock(i+layer),side=top?(y>0&&!this.rock(i-this.w)?1:0)|(x+1<this.w&&!this.rock(i+1)?2:0)|(y+1<this.h&&!this.rock(i+this.w)?4:0)|(x>0&&!this.rock(i-1)?8:0):0
    add(models.rock(spot,this.bare(i),top,side),i);continue
   }
   if(spot){
    // 树和矿块各缓存两个朝向，仍按区块合批。半圈不改变占地和拾取锚点。
    const rot=['wood','stone','earth'].includes(spot.class)&&noise(x,y)>.5?2:0
    add(models.tile(spot,{rot}),i);continue
   }
   if(!id||this.owner[i]!==i)continue
   const item=this.registry[id],port=this.ports.get(i)
   if(item.type==='pipe'){add(models.tile(item,{links:this.links[i],above:machine(i+layer),below:machine(i-layer)}),i);continue}
   // 机器接口的外观跟随该面端口的资源单位。
   const face=port&&[0,1,2,3].map(j=>this.masks[i]&1<<j&&port[j]?port[j].resource?models.unit(port[j].resource):'item':'').join()
   // 有舱位的机器：按舱位顺序列出各自装着的舱室，空舱位为空串。
   const rot=this.rots[i],hatch=item.sockets?.map(s=>{
    const [[a,b,c],f]=turn(item,rot,s.cell,s.face)
    return this.hatches.get(this.index(x+a,y+b,z+c))?.[f]??''
   })
   add(models.tile(item,{mask:this.masks[i],port:face,rot,hatch}),i)
  }
  if(!batches.size)return
  const group=new T.Group(),matrix=new T.Matrix4()
  group.userData=area
  for(const [model,indices] of batches){
   const mesh=new T.InstancedMesh(model.geometry,model.material,indices.length)
   mesh.userData.indices=indices
   mesh.castShadow=mesh.receiveShadow=true
   // 投影用自己的深度材质：玻璃不挡光（见 models.js 的 depth）。
   mesh.customDepthMaterial=models.depth
   // 描边按此区分管道和机器：相连的管段之间不画线。
   // 岩体同理：一座山是连着的一整块，格与格之间只在高低错开时才画线。
   mesh.userData.rock=!!model.rock
   mesh.userData.pipe=!!model.rock||this.registry[this.cells[indices[0]]]?.type==='pipe'
   indices.forEach((i,j)=>{
    const [x,y]=this.point(i)
    matrix.makeTranslation(x,z*pitch,y)
    const spot=this.spots.get(i)
    if(spot?.class==='wood')matrix.elements[5]=.78+.22*noise(x+37,y)
    // 两格见方的露头在占地内缩放、偏移，避免相邻矿块排成等距的队列。
    if((spot?.class==='stone'||spot?.class==='earth')&&!spot.rock&&spot.size[0]===2&&spot.size[1]===2){
     const scale=.68+.32*noise(x+19,y),margin=1-scale
     matrix.makeScale(scale,scale,scale)
     matrix.setPosition(x+margin*(noise(x,y+15)*1.5-.25),z*pitch,y+margin*(noise(x+12,y)*1.5-.25))
    }
    mesh.setMatrixAt(j,matrix)
   })
   mesh.computeBoundingSphere()
   group.add(mesh)
  }
  this.groups.set(key,group)
  this.layers[z].add(group)
  this.stamp=(this.stamp??0)+1
 }
 // 当前层上方怎么画。above 为真全画。否则机器和管道不画，岩体看 flat：
 // flat 为真（铺着网格板，正要建东西）同机器一样按当前层切平，看得清这一层哪里是石头、哪里能建；
 // 平时山画全，只有当前层那一格不是岩体的那几柱不画上面的：挖进山里的洞掀掉顶，看得见里面。
 // 岩体是一格一个实例，不画的缩成零。返回画法变了没有，阴影图据此重画。
 show(layer,above,flat){
  const key=[layer,above,flat,this.stamp].join()
  if(key===this.shown)return false
  this.shown=key
  const area=this.w*this.h,m=new T.Matrix4(),none=new T.Matrix4().makeScale(0,0,0)
  this.layers.forEach((g,z)=>{
   const all=z<=layer||above
   g.visible=all||!flat
   if(g.visible)for(const chunk of g.children)for(const mesh of chunk.children){
    mesh.visible=all||mesh.userData.rock
    if(!mesh.userData.rock)continue
    mesh.userData.indices.forEach((i,j)=>mesh.setMatrixAt(j,all||this.rock(i%area+area*layer)?m.makeTranslation(i%this.w,z*pitch,Math.floor(i/this.w)%this.h):none))
    mesh.instanceMatrix.needsUpdate=true
   }
  })
  return true
 }
}
