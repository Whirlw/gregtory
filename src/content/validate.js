// materials 是材质表（models.js 的 M），给了就查零件的材质名在不在表里。
export function validateModel(model,materials){
 const {id,parts}=model
 if(typeof id!=='string'||!/^[-a-z0-9_]+:[-a-z0-9_]+$/.test(id))throw Error('model.id')
 if(typeof model.name!=='string'||!model.name.trim()||model.name.length>40)throw Error(id+'.name')
 if(!Array.isArray(parts)||!parts.length||parts.length>32)throw Error(id+'.parts')
 const triple=a=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite)
 // 多格机器的零件可以铺满整块占地：水平从 −0.5 到 宽 − 0.5，高度从 0 到 高。
 const span=model.size??[1,1,1]
 parts.forEach(({shape,center,size,color,material,texture,axis,top,bottom,sides},i)=>{
  function check(ok,key){if(!ok)throw Error(id+'.parts['+i+'].'+key)}
  check(['box','drum'].includes(shape),'shape')
  check(color===undefined||typeof color==='string'&&/^#[a-f0-9]{6}$/i.test(color),'color')
  check(material===undefined||typeof material==='string'&&/^[A-Za-z0-9_]{1,32}$/.test(material)&&(!materials||material in materials),'material')
  check(texture===undefined||typeof texture==='string'&&/^[A-Za-z0-9_]{1,32}$/.test(texture),'texture')
  check(triple(center),'center')
  // 圆柱横截面的两个尺寸是直径，必须相等：竖放是前两个，沿 x 横放是后两个，沿 y 横放是第一和第三个。
  const [a,b]={x:[1,2],y:[0,2]}[axis]??[0,1],share=v=>v===undefined||Number.isFinite(v)&&v>=0&&v<=1
  check(triple(size)&&size.every(v=>v>0)&&(shape!=='drum'||size[a]===size[b]),'size')
  check(axis===undefined||shape==='drum'&&(axis==='x'||axis==='y'),'axis')
  check(shape==='drum'?share(top)&&share(bottom)&&Math.max(top??1,bottom??1)>0:top===undefined&&bottom===undefined,'top')
  check(sides===undefined||shape==='drum'&&Number.isInteger(sides)&&sides>=3&&sides<=16,'sides')
  check(center.every((c,j)=>c-size[j]/2>=(j===2?0:-.5)-1e-6&&c+size[j]/2<=span[j]-(j===2?0:.5)+1e-6),'bounds')
 })
 return model
}
