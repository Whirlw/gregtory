// 只在要看成图（包括采集动作）时等。列表、试验页和改动前的构建没有队列。
export async function iconsReady(page){
 await page.waitForFunction(()=>{
  const state=document.documentElement.dataset.icons
  if(state==='stopped')throw Error('图标绘制中止')
  return state!=='pending'&&[...document.querySelectorAll('.shot img,img.icon')].every(i=>i.complete&&i.naturalWidth&&i.src.startsWith('data:image/png'))
 },null,{timeout:30000})
}
