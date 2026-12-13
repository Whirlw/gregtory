import * as T from 'three'
const span=16,dirs=[[1,0],[0,1],[-1,0],[0,-1]]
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
 }
 index(x,y,z){
  return x>=0&&x<this.w&&y>=0&&y<this.h?x+this.w*(y+z*this.h):-1
 }
 point(i){
  return [i%this.w,Math.floor(i/this.w)%this.h,Math.floor(i/(this.w*this.h))]
 }
 patch({edits,base,masks=[],ports=[]}){
  const dirty=new Map()
  if(base===null){
   this.ports.clear();this.cells.fill(0);this.masks.fill(0)
   for(const [k,g] of this.groups)dirty.set(k,g.userData)
  }
  for(const [i,id] of edits){
   this.cells[i]=id;this.ports.delete(i)
   const [x,y,z]=this.point(i)
   const mark=(a,b)=>{
    if(this.index(a,b,z)<0)return
    const left=a-a%span,top=b-b%span,key=this.index(left,top,z)
    dirty.set(key,{left,top,z})
   }
   mark(x,y)
   const above=this.index(x,y,z+1)
   if(this.registry[this.cells[above]]?.type==='lift'){
    const left=x-x%span,top=y-y%span
    dirty.set(this.index(left,top,z+1),{left,top,z:z+1})
   }
   for(const [dx,dy] of dirs)mark(x+dx,y+dy)
  }
  for(const [i,p] of ports)this.ports.set(i,p)
  for(const [i,mask] of masks){
   if(this.masks[i]===mask)continue
   this.masks[i]=mask
   const [x,y,z]=this.point(i),left=x-x%span,top=y-y%span
   dirty.set(this.index(left,top,z),{left,top,z})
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
  const batches=new Map(),{models}=this
  const cable=v=>v&&(v.type==='pipe'||v.type==='lift')&&!v.pipe
  function add(model,i){
   if(!batches.has(model))batches.set(model,[])
   batches.get(model).push(i)
  }
  for(let y=top;y<Math.min(top+span,this.h);y++)for(let x=left;x<Math.min(left+span,this.w);x++){
   const i=this.index(x,y,z),id=this.cells[i]
   if(!id)continue
   const item=this.registry[id],links=[],port=this.ports.get(i)
   if(item.type==='pipe'||item.type==='lift')dirs.forEach(([dx,dy],j)=>{
    const other=this.registry[this.cells[this.index(x+dx,y+dy,z)]]
    // 有资源定义的管段按核心给出的连接掩码画，电缆只作展示，按邻格外观相连。
    if(item.pipe?this.masks[i]&(1<<j):other&&(item.type==='lift'?cable(other):other.id===item.id||other.type!=='pipe'))links.push(j)
   })
   // 机器接口的外观跟随该面端口的资源单位。
   const face=port&&[0,1,2,3].map(j=>this.masks[i]&1<<j&&port[j]?models.unit(port[j].resource):'').join()
   add(models.tile(item,{links,mask:this.masks[i],mark:(x+y)%3===0,port:face}),i)
   if(z>0&&(item.pipe||item.ports?.length?this.masks[i]&32:item.type==='lift'&&this.cells[this.index(x,y,z-1)])){
    const piping=item.type==='pipe'||item.type==='lift'
    add(models.riser(piping?models.kind(item):port?.[5]&&models.unit(port[5].resource)==='item'?'item':'fluid'),i)
   }
  }
  if(!batches.size)return
  const group=new T.Group(),matrix=new T.Matrix4()
  group.userData=area
  for(const [model,indices] of batches){
   const mesh=new T.InstancedMesh(model.geometry,model.material,indices.length)
   mesh.userData.indices=indices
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
