// 界面的像素图标：每行一个字符串，# 是实心像素，按 scale 个界面像素一格画成 SVG，颜色随文字。
export function icon(rows,scale=1){
 const w=rows[0].length,h=rows.length
 const d=rows.flatMap((r,y)=>[...r].map((c,x)=>c==='#'?`M${x} ${y}h1v1h-1z`:'')).join('')
 return `<svg width="${w*scale}" height="${h*scale}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg>`
}
export const eye=icon(['...######...','.##......##.','#....##....#','#...####...#','#....##....#','.##......##.','...######...'])
export const up=icon(['....##....','...####...','..##..##..','.##....##.','##......##'])
export const down=icon(['##......##','.##....##.','..##..##..','...####...','....##....'])
// 三种模式的图标：修改是指针，建造是加号，破坏是叉。
export const modes={
 modify:icon(['#.......','##......','###.....','####....','#####...','###.....','#.##....','...##...'],2),
 build:icon(['...##...','...##...','...##...','########','########','...##...','...##...','...##...'],2),
 destroy:icon(['##....##','###..###','.######.','..####..','..####..','.######.','###..###','##....##'],2),
}
// 层级图标：n 块斜放的板从下往上叠，每块错开 4 像素。fills[i] 是第 i 层（自下而上）的颜色。
export function stack(fills){
 const plate=[2,6,10,14,14,10,6,2],n=fills.length,h=8+4*(n-1)
 const rows=(z,top)=>plate.map((w,y)=>`M${8-w/2} ${top+y}h${w}v1h-${w}z`).join('')
 return `<svg width="16" height="${h}" viewBox="0 0 16 ${h}" aria-hidden="true">${fills.map((f,z)=>`<path fill="${f}" d="${rows(z,4*(n-1-z))}"/>`).join('')}</svg>`
}
