export function validateModel(model){
 const {id,parts}=model
 if(typeof id!=='string'||!/^[-a-z0-9_]+:[-a-z0-9_]+$/.test(id))throw Error('model.id')
 if(typeof model.name!=='string'||!model.name.trim()||model.name.length>40)throw Error(id+'.name')
 if(!Array.isArray(parts)||!parts.length||parts.length>32)throw Error(id+'.parts')
 const triple=a=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite)
 // 多格机器的零件可以铺满整块占地：水平从 −0.5 到 宽 − 0.5，高度从 0 到 高。
 const span=model.size??[1,1,1]
 parts.forEach(({shape,center,size,color,texture},i)=>{
  function check(ok,key){if(!ok)throw Error(id+'.parts['+i+'].'+key)}
  check(['box','drum'].includes(shape),'shape')
  check(typeof color==='string'&&/^#[a-f0-9]{6}$/i.test(color),'color')
  check(texture===undefined||typeof texture==='string'&&/^[a-z0-9_]{1,32}$/.test(texture),'texture')
  check(triple(center),'center')
  check(triple(size)&&size.every(v=>v>0)&&(shape!=='drum'||size[0]===size[1]),'size')
  check(center.every((c,j)=>c-size[j]/2>=(j===2?0:-.5)-1e-6&&c+size[j]/2<=span[j]-(j===2?0:.5)+1e-6),'bounds')
 })
 return model
}
