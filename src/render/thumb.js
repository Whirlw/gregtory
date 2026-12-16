import * as T from 'three'
import {deep} from './ink.js'
// 物品栏图标：用同一套模型和材质，在离屏画布上按游戏视角各渲染一张。
// 按界面像素的分辨率渲染，不做抗锯齿，再描一圈自身颜色的深色，与场景里的描边一致。
export function thumbnails(models){
 const canvas=document.createElement('canvas')
 const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:false})
 const scene=new T.Scene(),camera=new T.OrthographicCamera(),mesh=new T.Mesh(undefined,models.material)
 const light=new T.DirectionalLight(0xfff4e0,2.3),v=new T.Vector3()
 light.position.set(-4,8,3)
 scene.add(mesh,light,new T.HemisphereLight(0xdfeaf5,0x59616b,1.5))
 camera.position.set(Math.sin(.6)*.613,.79,Math.cos(.6)*.613);camera.lookAt(0,0,0);camera.updateMatrixWorld()
 return {
  // model 不给时画 item 的模型；舱室没有机器定义，直接给模型。size 是边长，一个像素对一个界面像素。
  draw(item,target,model,size){
   if(canvas.width!==size)renderer.setSize(size,size,false)
   mesh.geometry=(model??models.tile(item,{links:item.type==='pipe'?5:0})).geometry
   // 取景框对准模型在镜头里的正中，高矮不同的机器在格子里才都居中。
   const at=mesh.geometry.attributes.position,lo=[1/0,1/0,1/0],hi=[-1/0,-1/0,-1/0]
   for(let i=0;i<at.count;i++)v.fromBufferAttribute(at,i).applyMatrix4(camera.matrixWorldInverse).toArray().forEach((n,k)=>{lo[k]=Math.min(lo[k],n);hi[k]=Math.max(hi[k],n)})
   const x=(lo[0]+hi[0])/2,y=(lo[1]+hi[1])/2
   // 多格机器按占地缩小，整台放进同一格图标里；还装不下的再缩一点，四边留一个像素给描边。
   const r=Math.max(.78*Math.max(...item?.size??[1]),Math.max(hi[0]-lo[0],hi[1]-lo[1])/2*size/(size-2))
   camera.left=x-r;camera.right=x+r;camera.bottom=y-r;camera.top=y+r;camera.near=-hi[2]-1;camera.far=1-lo[2]
   camera.updateProjectionMatrix()
   renderer.render(scene,camera)
   target.width=target.height=size
   const ctx=target.getContext('2d')
   for(const [x,y] of [[1,0],[-1,0],[0,1],[0,-1]])ctx.drawImage(canvas,x,y)
   const ring=ctx.getImageData(0,0,size,size),c=ring.data
   for(let i=0;i<c.length;i+=4)if(c[i+3])c.set([...deep(c[i],c[i+1],c[i+2]),255],i)
   ctx.putImageData(ring,0,0);ctx.drawImage(canvas,0,0)
  },
  dispose(){renderer.dispose();renderer.forceContextLoss()},
 }
}
