// 把 art/gtr 下的 GregTechRefreshed 贴图和 art/own 下自己画的图合成 public/art/atlas.png 和 src/render/atlas.json。
// 用法：node scripts/art.js [GregTechRefreshed 检出目录]。给出目录时先把清单里的源文件拷进 art/gtr。
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,existsSync} from 'node:fs'
import {dirname} from 'node:path'
import {decode,encode} from './png.js'
const B='block/',C=B+'casings/',M=B+'machines/',O=B+'overlay/machine/',I='item/',D=I+'material_sets/dull/',T=I+'tools/'
// 机器和管道都是程序化材质，不从图集取图。图集里只剩：材质件用的一块纯白、贴在机身上的贴花、舱室的接口图、物品图标，和生成 PWA 图标用的压板机前脸。
// 每块贴图由若干图层自下而上叠成。图层是路径、[路径, 染色]、'#rrggbb' 底色，或 '@名字'：art/own/tools.txt 里自己画的图。
const tiles={
 flat:['#ffffff'],
 // 贴花：只有图案，底下透明，贴在机身的墙上。
 d_screen:[O+'overlay_screen'],d_energy_in:[O+'overlay_energy_in'],d_energy_multi:[O+'overlay_energy_out_multi'],
 // 只给 PWA 图标用，画面里不出现。
 press_front:[C+'voltage/lv/side',M+'forming_press/overlay_front'],
 // 舱室的接口面：只有叠加层，底下透明，贴在机身的墙上。总线运物品，仓运流体，各分输入（蓝环）、输出（橙环）。
 bus_in:[O+'overlay_item_hatch',O+'overlay_pipe_in'],bus_out:[O+'overlay_item_hatch',O+'overlay_pipe_out'],
 hatch_in:[O+'overlay_fluid_hatch',O+'overlay_pipe_in'],hatch_out:[O+'overlay_fluid_hatch',O+'overlay_pipe_out'],
 i_raw_ore:[D+'raw_ore'],i_raw_ore_secondary:[D+'raw_ore_secondary'],
 i_crushed:[D+'crushed'],i_crushed_overlay:[D+'crushed_overlay'],
 i_purified:[D+'crushed_purified'],i_purified_secondary:[D+'crushed_purified_secondary'],
 i_plate:[D+'plate'],i_plate_secondary:[D+'plate_secondary'],i_plate_overlay:[D+'plate_overlay'],
 i_ingot:[D+'ingot'],i_ingot_secondary:[D+'ingot_secondary'],i_ingot_overlay:[D+'ingot_overlay'],
 i_dust:[D+'dust'],i_dust_secondary:[D+'dust_secondary'],
 i_gear:[D+'gear'],i_gear_secondary:[D+'gear_secondary'],i_gear_overlay:[D+'gear_overlay'],
 i_brick:[I+'firebrick'],i_pump:[I+'lv_electric_pump'],i_motor:[I+'lv_electric_motor'],i_arm:[I+'lv_robot_arm'],
 i_cell:[I+'fluid_cell/base'],i_cell_fluid:[I+'fluid_cell/overlay'],
 // 零件：杆、螺栓、小齿轮按材料上色；燧石借宝石碎片的图。
 i_rod:[D+'rod'],i_rod_secondary:[D+'rod_secondary'],
 i_bolt:[D+'bolt'],i_bolt_secondary:[D+'bolt_secondary'],i_bolt_overlay:[D+'bolt_overlay'],
 i_gear_small:[D+'gear_small'],i_gear_small_secondary:[D+'gear_small_secondary'],i_gear_small_overlay:[D+'gear_small_overlay'],
 i_flint:[D+'gem_chipped'],i_flint_secondary:[D+'gem_chipped_secondary'],i_flint_overlay:[D+'gem_chipped_overlay'],
 i_clay:[I+'compressed_clay'],i_red_brick:[I+'coke_oven_brick'],i_piston:[I+'lv_electric_piston'],
 // 组件借机壳方块的一面当图标：管口、炉栅、青铜壳。
 i_pipe:[C+'pipe/machine_casing_pipe_bronze'],i_firebox:[C+'firebox/machine_casing_firebox_bronze'],i_hull:[C+'steam/bronze/side'],
 // 炼钢到低压：煤和焦炭借宝石的图，线借细线的图，都按材料上色；树脂、基板、电路是原图，低压机壳借机壳方块的一面。
 i_gem:[D+'gem'],i_gem_secondary:[D+'gem_secondary'],i_gem_overlay:[D+'gem_overlay'],
 i_wire:[D+'wire_fine'],i_wire_secondary:[D+'wire_fine_secondary'],i_wire_overlay:[D+'wire_fine_overlay'],
 i_resin:[I+'sticky_resin'],i_board:[I+'resin_circuit_board'],i_circuit:[I+'basic_electronic_circuit'],i_lv_hull:[C+'voltage/lv/side'],
 // 工具的模板：t_ 开头的是头部和柄，头部是灰度的，界面按工具材料的颜色上色；柄和研钵的碗是原色。
 // 镐、斧、铲的头和所有木柄是自己画的，其余工具头用 GregTechRefreshed 的。
 t_handle:['@handle'],t_axe_handle:['@handle_axe'],t_axe:['@axe'],t_pickaxe:['@pickaxe'],t_shovel_handle:['@handle_shovel'],t_shovel:['@shovel'],
 t_hammer_handle:['@handle_hammer'],t_hammer:[T+'hammer'],t_hammer_overlay:[T+'hammer_overlay'],
 t_file_handle:['@handle_file'],t_file:[T+'file'],t_saw_handle:['@handle_saw'],t_saw:[T+'saw'],
 t_screwdriver_handle:['@handle_screwdriver'],t_screwdriver:[T+'screwdriver'],
 t_wrench:[T+'wrench'],t_wire_cutter:[T+'wire_cutter_base',T+'wire_cutter'],
 t_mortar_bowl:[T+'mortar_base'],t_mortar:[T+'mortar'],
}
// 物品图标：图层 [贴图, 模式]，0 原色，1 主色，2 主色压暗，3 按工具材料的暗部、主色、亮部三种颜色换掉灰度。
const icons={
 raw_ore:[['i_raw_ore',1],['i_raw_ore_secondary',2]],
 crushed:[['i_crushed',1],['i_crushed_overlay',0]],
 purified:[['i_purified',1],['i_purified_secondary',2]],
 plate:[['i_plate',1],['i_plate_secondary',2],['i_plate_overlay',0]],
 ingot:[['i_ingot',1],['i_ingot_secondary',2],['i_ingot_overlay',0]],
 dust:[['i_dust',1],['i_dust_secondary',2]],
 gear:[['i_gear',1],['i_gear_secondary',2],['i_gear_overlay',0]],
 brick:[['i_brick',0]],pump:[['i_pump',0]],motor:[['i_motor',0]],arm:[['i_arm',0]],
 cell:[['i_cell',0],['i_cell_fluid',1]],
 rod:[['i_rod',1],['i_rod_secondary',2]],
 bolt:[['i_bolt',1],['i_bolt_secondary',2],['i_bolt_overlay',0]],
 small_gear:[['i_gear_small',1],['i_gear_small_secondary',2],['i_gear_small_overlay',0]],
 flint:[['i_flint',1],['i_flint_secondary',2],['i_flint_overlay',0]],
 clay:[['i_clay',0]],red_brick:[['i_red_brick',0]],piston:[['i_piston',0]],
 pipe:[['i_pipe',0]],firebox:[['i_firebox',0]],hull:[['i_hull',0]],
 gem:[['i_gem',1],['i_gem_secondary',2],['i_gem_overlay',0]],
 wire:[['i_wire',1],['i_wire_secondary',2],['i_wire_overlay',0]],
 resin:[['i_resin',0]],board:[['i_board',0]],circuit:[['i_circuit',0]],lv_hull:[['i_lv_hull',0]],
 axe:[['t_axe_handle',0],['t_axe',3]],pickaxe:[['t_handle',0],['t_pickaxe',3]],shovel:[['t_shovel_handle',0],['t_shovel',3]],
 hammer:[['t_hammer_handle',0],['t_hammer',3],['t_hammer_overlay',0]],
 file:[['t_file_handle',0],['t_file',3]],saw:[['t_saw_handle',0],['t_saw',3]],
 screwdriver:[['t_screwdriver_handle',0],['t_screwdriver',3]],
 wrench:[['t_wrench',3]],wire_cutter:[['t_wire_cutter',3]],mortar:[['t_mortar_bowl',0],['t_mortar',3]],
}
const root='art/gtr/',from=process.argv[2]
const layers=Object.values(tiles).flat().map(l=>Array.isArray(l)?l[0]:l).filter(l=>!'#@'.includes(l[0]))
if(from){
 for(const path of new Set(layers)){
  mkdirSync(dirname(root+path),{recursive:true})
  copyFileSync(from+'/assets/gtceu/textures/'+path+'.png',root+path+'.png')
 }
 copyFileSync(from+'/LICENSE',root+'LICENSE')
}
const hex=s=>[1,3,5].map(i=>parseInt(s.slice(i,i+2),16))
// 自己画的图是字符画，一个字符一个像素；用到的字符写在文件开头。
const ink={'#':'#404040','=':'#181818',a:'#585858',b:'#888888',c:'#aeaeae',d:'#d2d2d2',e:'#fafafa',k:'#241a16',n:'#4a3222',m:'#6e4c32',l:'#946c48',R:'#343a44',S:'#5e6774',T:'#98a2ae'}
const own=Object.fromEntries([...readFileSync('art/own/tools.txt','utf8').replace(/\r/g,'').matchAll(/^\[(\w+)\]\n((?:.{16}\n){16})/gm)].map(([,name,rows])=>{
 const data=new Uint8Array(16*16*4)
 rows.replace(/\n/g,'').split('').forEach((c,i)=>{if(c!=='.')data.set([...hex(ink[c]),255],i*4)})
 return [name,{w:16,h:16,data}]
}))
const made=[]
for(const name of Object.keys(tiles)){
 const tile=new Float64Array(16*16*4)
 for(let layer of tiles[name]){
  if(typeof layer==='string'&&layer[0]==='#'){
   const c=hex(layer)
   for(let i=0;i<256;i++)tile.set([...c,255],i*4)
   continue
  }
  const [path,tint]=Array.isArray(layer)?layer:[layer]
  const mine=path[0]==='@'&&own[path.slice(1)]
  if(!mine&&!existsSync(root+path+'.png'))throw Error('缺少贴图 '+path+'，先运行 node scripts/art.js <GregTechRefreshed 目录>')
  const img=mine||decode(readFileSync(root+path+'.png')),c=tint?hex(tint):[255,255,255]
  if(img.w<16||img.h<16)throw Error(path+' 尺寸 '+img.w+'×'+img.h)
  // 取左上角 16×16：动画条只用首帧。
  for(let y=0;y<16;y++)for(let x=0;x<16;x++){
   const s=(y*img.w+x)*4,d=(y*16+x)*4,a=img.data[s+3]/255,b=tile[d+3]/255,o=a+b*(1-a)
   for(let k=0;k<3;k++)tile[d+k]=o?(img.data[s+k]*c[k]/255*a+tile[d+k]*b*(1-a))/o:0
   tile[d+3]=o*255
  }
 }
 made.push([name,tile])
}
const cell=32,pad=8,names=made.map(m=>m[0]),cols=16,rows=Math.ceil(names.length/cols)
const size=2**Math.ceil(Math.log2(Math.max(cols,rows)*cell)),data=new Uint8Array(size*size*4)
made.forEach(([,tile],n)=>{
 const ox=n%cols*cell,oy=Math.floor(n/cols)*cell
 // 向四周各外扩 8 像素，缩小采样和多级纹理不会串到邻格。
 for(let y=0;y<cell;y++)for(let x=0;x<cell;x++){
  const sx=Math.min(15,Math.max(0,x-pad)),sy=Math.min(15,Math.max(0,y-pad)),s=(sy*16+sx)*4,d=((oy+y)*size+ox+x)*4
  for(let k=0;k<4;k++)data[d+k]=Math.round(tile[s+k])
 }
})
mkdirSync('public/art',{recursive:true})
writeFileSync('public/art/atlas.png',encode({w:size,h:size,data}))
writeFileSync('src/render/atlas.json',JSON.stringify({size,cell,pad,cols,tiles:names,icons})+'\n')
// PWA 图标取 press_front，与桌面版 exe 图标同源。maskable 版垫 --ink 底色，贴图留在中间 62.5% 的安全区内。
{
 const n=names.indexOf('press_front'),tx=n%cols*cell+pad,ty=Math.floor(n/cols)*cell+pad
 const icon=(w,scale,bg)=>{
  const out=new Uint8Array(w*w*4),off=(w-16*scale)/2
  for(let y=0;y<w;y++)for(let x=0;x<w;x++){
   const sx=Math.floor((x-off)/scale),sy=Math.floor((y-off)/scale),d=(y*w+x)*4
   if(sx>=0&&sx<16&&sy>=0&&sy<16)out.set(data.subarray(((ty+sy)*size+tx+sx)*4,((ty+sy)*size+tx+sx)*4+4),d)
   else if(bg)out.set([...hex(bg),255],d)
  }
  return encode({w,h:w,data:out})
 }
 writeFileSync('public/art/icon-192.png',icon(192,12))
 writeFileSync('public/art/icon-512.png',icon(512,32))
 writeFileSync('public/art/icon-maskable.png',icon(512,20,'#0b0e17'))
}
console.log(names.length+' 块贴图 → public/art/atlas.png '+size+'×'+size)
