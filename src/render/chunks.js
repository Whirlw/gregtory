import * as T from 'three'
const span=16
export const pitch=1.16
export class Chunks{
 constructor(scene,[w,h,n],registry,models){
  this.layers=Array.from({length:n},()=>new T.Group())
  scene.add(...this.layers)
  this.registry=registry
  this.models=models
  this.w=w;this.h=h
  this.cells=new Uint16Array(w*h*n)
  this.groups=new Map()
  this.ports=new Map()
  this.masks=new Uint8Array(w*h*n)
  // 每格管道自己的六向连接状态（东、南、西、北、上、下各一位），随编辑一起由核心下发。
  this.links=new Uint8Array(w*h*n)
 }
 index(x,y,z){
  return x>=0&&x<this.w&&y>=0&&y<this.h?x+this.w*(y+z*this.h):-1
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
 patch({edits,base,masks=[],ports=[]}){
  const dirty=new Map()
  if(base===null){
   this.ports.clear();this.cells.fill(0);this.links.fill(0);this.masks.fill(0)
   for(const [k,g] of this.groups)dirty.set(k,g.userData)
  }
  const mark=i=>{
   if(i<0||i>=this.cells.length)return
   const [x,y,z]=this.point(i),left=x-x%span,top=y-y%span
   dirty.set(this.index(left,top,z),{left,top,z})
  }
  // 管道外形只看自己的连接状态，另加上下邻格是不是机器，所以改动只波及本格，以及上下紧挨着的管道。
  const pipe=i=>this.registry[this.cells[i]]?.type==='pipe'
  for(const [i,id,links] of edits){
   this.cells[i]=id;this.links[i]=links;this.ports.delete(i)
   mark(i)
   for(const j of [i+this.w*this.h,i-this.w*this.h])if(pipe(j))mark(j)
  }
  for(const [i,p] of ports)this.ports.set(i,p)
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
   const i=this.index(x,y,z),id=this.cells[i]
   if(!id)continue
   const item=this.registry[id],port=this.ports.get(i)
   if(item.type==='pipe'){add(models.tile(item,{links:this.links[i],above:machine(i+layer),below:machine(i-layer)}),i);continue}
   // 机器接口的外观跟随该面端口的资源单位。
   const face=port&&[0,1,2,3].map(j=>this.masks[i]&1<<j&&port[j]?models.unit(port[j].resource):'').join()
   add(models.tile(item,{mask:this.masks[i],port:face}),i)
  }
  if(!batches.size)return
  const group=new T.Group(),matrix=new T.Matrix4()
  group.userData=area
  for(const [model,indices] of batches){
   const mesh=new T.InstancedMesh(model.geometry,model.material,indices.length)
   mesh.userData.indices=indices
   // 描边按此区分管道和机器：相连的管段之间不画线。
   mesh.userData.pipe=this.registry[this.cells[indices[0]]].type==='pipe'
   indices.forEach((i,j)=>{
    const [x,y]=this.point(i)
    mesh.setMatrixAt(j,matrix.makeTranslation(x,z*pitch,y))
   })
   mesh.computeBoundingSphere()
   group.add(mesh)
  }
  this.groups.set(key,group)
  this.layers[z].add(group)
 }
}
