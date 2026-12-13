// 像素网格：界面的 1 个像素等于整数个物理像素，画布按同一张网格渲染。
// u 是一个界面像素的 CSS 宽度，目标 2px；窗口太小时减到能放下界面为止。
export const grid={u:2}
export function fit(){
 const d=devicePixelRatio,root=document.documentElement
 const n=Math.max(1,Math.min(Math.round(d*2),Math.floor(innerWidth*d/288),Math.floor(innerHeight*d/240)))
 const u=grid.u=n/d,w=Math.floor(innerWidth/u),h=Math.floor(innerHeight/u)
 root.style.setProperty('--zoom',u);root.style.setProperty('--w',w);root.style.setProperty('--h',h)
 root.classList.toggle('compact',w<600);root.classList.toggle('narrow',w<480)
 // 页面裁到整数个界面像素，靠右靠下的面板才落在网格上。
 document.body.style.width=w*u+'px';document.body.style.height=h*u+'px'
}
// 画布像素：不小于 1.5 CSS 像素，且是界面像素的整数倍。
export const texel=()=>grid.u*(grid.u<1.5?2:1)
fit()
addEventListener('resize',fit)
