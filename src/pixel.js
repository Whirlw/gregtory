// 像素网格：界面的 1 个像素等于整数个物理像素（n 个），画布的 1 个像素也是它。
// n 只看窗口短边的物理像素数：除以一个固定的界面像素数再四舍五入。竖屏短边是宽，除以 320；横屏短边是高，除以 448（画面 360 加上下两条界面 88）。
// 同一块屏幕不管系统缩放、浏览器缩放设成多少，n 都一样。u=n/设备像素比，是一个界面像素的 CSS 宽度。
// 整页按界面像素排版（宽 --w 高 --h，全是整数），再由 body 上的一次 scale(u) 放大：每条边都落在 n 的整数倍物理像素上。
// 不用 CSS zoom：u 常是小数（设备像素比 1.25 时 2.4，手机上 8/7），zoom 把每个长度各自换算再按 1/64 像素取整，误差累积后文字发虚、色块之间漏缝。
// big：放得下 48 像素的大格子和左右两边的面板；compact、narrow 逐级收起次要的东西（见 style.css 末尾）。
export const grid={u:2}
export function fit(){
 const d=devicePixelRatio,root=document.documentElement
 const W=innerWidth*d,H=innerHeight*d,n=Math.max(1,W<H?Math.round(W/320):Math.round(H/448))
 const u=grid.u=n/d,w=Math.floor(innerWidth/u),h=Math.floor(innerHeight/u)
 root.style.setProperty('--zoom',u);root.style.setProperty('--w',w);root.style.setProperty('--h',h)
 root.classList.toggle('compact',w<600);root.classList.toggle('narrow',w<480);root.classList.toggle('big',w>=800&&h>=420)
}
fit()
addEventListener('resize',fit)
