// 把 art/gtr 下的 GregTechRefreshed 贴图合成 public/art/atlas.png 和 src/render/atlas.json。
// 用法：node scripts/art.js [GregTechRefreshed 检出目录]。给出目录时先把清单里的源文件拷进 art/gtr。
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,existsSync} from 'node:fs'
import {dirname} from 'node:path'
import {decode,encode} from './png.js'
const B='block/',C=B+'casings/',M=B+'machines/',O=B+'overlay/machine/',I='item/',D=I+'material_sets/dull/'
const side=C+'voltage/lv/side'
// 每块贴图由若干图层自下而上叠成。图层是路径、[路径, 染色] 或 '#rrggbb' 底色。
const tiles={
 steel:[side],steel_top:[C+'voltage/lv/top'],steel_bottom:[C+'voltage/lv/bottom'],
 hull:[C+'steam/steel/side'],hull_top:[C+'steam/steel/top'],rust:[C+'voltage/ulv/side'],
 bars:[C+'solid/machine_casing_solid_steel'],stainless:[C+'solid/machine_casing_clean_stainless_steel'],
 bricks:[C+'solid/machine_primitive_bricks'],firebricks:[C+'solid/machine_coke_bricks'],bricked:[C+'steam/bricked_steel/side'],
 gearbox:[C+'gearbox/machine_casing_gearbox_steel'],pipe_casing:[C+'pipe/machine_casing_pipe_steel'],grate:[C+'pipe/machine_casing_grate'],
 firebox:[C+'firebox/machine_casing_firebox_steel'],control:[C+'mechanic/machine_casing_assembly_control'],line:[C+'mechanic/machine_casing_assembly_line'],
 coil:[C+'coils/machine_coil_cupronickel'],cell_side:[C+'battery/empty_tier_i/side'],cell_top:[C+'battery/empty_tier_i/top'],
 stripes:[C+'signs/machine_casing_stripes_a'],hazard:[C+'signs/machine_casing_highvoltagehazard'],
 wheels:[C+'unique/crushing_wheels'],heat_vent:[C+'unique/heat_vent'],fins:[C+'hpca/computer_heat_vent_side'],filter:[C+'cleanroom/filter_casing'],
 water:['#2b5fae',[C+'transparent/tempered_glass','#9fd0ff']],window:['#1b2026',C+'transparent/tempered_glass'],
 pipe_side:[B+'pipe/pipe_side'],pipe_in:[B+'pipe/pipe_normal_in'],pipe_large_in:[B+'pipe/pipe_large_in'],pipe_small_in:[B+'pipe/pipe_small_in'],
 duct_side:[B+'pipe/pipe_duct_side'],duct_in:[B+'pipe/pipe_duct_in'],drill:[B+'pipe/miner_pipe'],
 insulation:[B+'cable/insulation_5'],cable_end:[B+'cable/insulation_2'],wire_side:[B+'material_sets/dull/wire_side'],wire_end:[B+'material_sets/dull/wire_end'],
 frame:[B+'material_sets/dull/frame_gt'],metal:[B+'material_sets/dull/block'],flat:['#ffffff'],
 crate:[B+'storage/crates/metal_crate'],drum_side:[B+'storage/drums/drum/side'],drum_top:[B+'storage/drums/drum/top'],
 floor:[B+'stones/light_concrete/tiled'],panel:[C+'mechanic/machine_casing_turbine_steel'],deck:[C+'voltage/lv/top'],
 // 贴花：只有图案，底下透明，贴在机身的墙上。
 d_crusher:[M+'macerator/overlay_front'],d_washer:[M+'ore_washer/overlay_front'],d_assembler:[M+'assembler/overlay_front'],d_furnace:[M+'furnace/overlay_front'],
 d_screen:[O+'overlay_screen'],d_vent:[O+'overlay_air_vent'],d_fan:[O+'overlay_blower'],d_energy_in:[O+'overlay_energy_in'],d_energy_out:[O+'overlay_energy_out'],d_energy_multi:[O+'overlay_energy_out_multi'],
 crusher_front:[side,M+'macerator/overlay_front'],crusher_top:[C+'voltage/lv/top',M+'macerator/overlay_top'],
 washer_front:[side,M+'ore_washer/overlay_front'],washer_side:[side,M+'ore_washer/overlay_side'],
 bender_front:[side,M+'bender/overlay_front'],press_front:[side,M+'forming_press/overlay_front'],press_top:[C+'voltage/lv/top',M+'forming_press/overlay_top'],
 assembler_front:[side,M+'assembler/overlay_front'],assembler_top:[C+'voltage/lv/top',M+'assembler/overlay_top'],
 miner_front:[side,M+'miner/overlay_front'],miner_side:[side,M+'miner/overlay_side'],
 kiln_front:[C+'solid/machine_primitive_bricks',M+'furnace/overlay_front'],boiler_front:[C+'steam/bricked_steel/side',B+'generators/boiler/coal/overlay_front'],
 pump_face:[side,O+'overlay_adv_pump'],screen:[side,O+'overlay_screen'],vent:[side,O+'overlay_air_vent'],fan:[side,O+'overlay_blower'],muffler:[side,O+'overlay_muffler'],
 rotor:[side,O+'overlay_rotor_holder'],turbine:[side,B+'generators/steam_turbine/overlay_side'],engine_top:[C+'voltage/lv/top',B+'generators/combustion/overlay_top'],
 energy_out:[side,O+'overlay_energy_out'],energy_in:[side,O+'overlay_energy_in'],energy_multi:[side,O+'overlay_energy_out_multi'],
 port_out:[side,O+'overlay_pipe_out'],port_in:[side,O+'overlay_pipe_in'],fluid_hatch:[side,O+'overlay_fluid_hatch'],item_hatch:[side,O+'overlay_item_hatch'],
 tank_face:[side,O+'overlay_qtank'],chest_face:[side,O+'overlay_qchest'],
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
}
// 物品图标：图层 [贴图, 模式]，0 原色，1 主色，2 主色压暗。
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
}
const root='art/gtr/',from=process.argv[2]
// 连接贴图：上游给一部分机壳配了 32×32 的 _ctm.png（全连通、左右留边、上下留边、内角各 16×16），
// 只有一层的贴图若有它就一起进图集，名字是「贴图名#0…#2」。own 里的贴图上游没有，按同样的格式自己生成。
// deck 是花纹钢板：边框取机壳顶面的，芯部压一层防滑纹。
const own=['steel','steel_top','hull','deck']
const linked=name=>tiles[name].length===1&&typeof tiles[name][0]==='string'&&tiles[name][0][0]!=='#'?tiles[name][0]+'_ctm':null
const layers=Object.values(tiles).flat().map(l=>Array.isArray(l)?l[0]:l).filter(l=>l[0]!=='#')
if(from){
 for(const path of new Set(layers)){
  mkdirSync(dirname(root+path),{recursive:true})
  copyFileSync(from+'/assets/gtceu/textures/'+path+'.png',root+path+'.png')
  if(existsSync(from+'/assets/gtceu/textures/'+path+'_ctm.png'))copyFileSync(from+'/assets/gtceu/textures/'+path+'_ctm.png',root+path+'_ctm.png')
 }
 copyFileSync(from+'/LICENSE',root+'LICENSE')
}
const hex=s=>[1,3,5].map(i=>parseInt(s.slice(i,i+2),16))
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
  if(!existsSync(root+path+'.png'))throw Error('缺少贴图 '+path+'，先运行 node scripts/art.js <GregTechRefreshed 目录>')
  const img=decode(readFileSync(root+path+'.png')),c=tint?hex(tint):[255,255,255]
  if(img.w<16||img.h<16)throw Error(path+' 尺寸 '+img.w+'×'+img.h)
  // 取左上角 16×16：动画条只用首帧。
  for(let y=0;y<16;y++)for(let x=0;x<16;x++){
   const s=(y*img.w+x)*4,d=(y*16+x)*4,a=img.data[s+3]/255,b=tile[d+3]/255,o=a+b*(1-a)
   for(let k=0;k<3;k++)tile[d+k]=o?(img.data[s+k]*c[k]/255*a+tile[d+k]*b*(1-a))/o:0
   tile[d+3]=o*255
  }
 }
 made.push([name,tile])
 const path=linked(name)
 if(path&&existsSync(root+path+'.png')){
  const img=decode(readFileSync(root+path+'.png'))
  if(img.w<32||img.h<32)throw Error(path+' 尺寸 '+img.w+'×'+img.h)
  for(const [q,qx,qy] of [[0,0,0],[1,16,0],[2,0,16]]){
   const t=new Float64Array(1024)
   for(let y=0;y<16;y++)for(let x=0;x<16;x++)for(let k=0;k<4;k++)t[(y*16+x)*4+k]=img.data[((qy+y)*img.w+qx+x)*4+k]
   made.push([name+'#'+q,t])
  }
 }else if(own.includes(name)){
  // 自制连接贴图：芯部取原图中间的平均色，沿对角线压几道拉丝（只跟 x+y 有关，平铺无缝）；留边的两块把原图中线上的 3 像素边框拉成一条。
  const at=(x,y)=>[0,1,2].map(k=>tile[(y*16+x)*4+k]),mean=[0,0,0]
  for(let y=4;y<12;y++)for(let x=4;x<12;x++)at(x,y).forEach((v,k)=>mean[k]+=v/64)
  const streak=[0,0,5,9,5,0,0,-4,-6,-4,0,0,3,5,3,0]
  const core=name==='deck'?(x,y)=>mean.map(v=>v+((x+y)%4===0&&(x-y+16)%8<3?16:(x-y+16)%4===2&&(x+y)%8<3?-12:0)):(x,y)=>mean.map(v=>v+streak[(x+y)%16])
  if(name==='deck')for(let y=3;y<13;y++)for(let x=3;x<13;x++)tile.set(core(x,y),(y*16+x)*4)
  const k=3
  for(const [q,pick] of [[0,core],[1,(x,y)=>x<k?at(x,8):x>=16-k?at(x,8):core(x,y)],[2,(x,y)=>y<k?at(8,y):y>=16-k?at(8,y):core(x,y)]]){
   const t=new Float64Array(1024)
   for(let y=0;y<16;y++)for(let x=0;x<16;x++)t.set([...pick(x,y),255],(y*16+x)*4)
   made.push([name+'#'+q,t])
  }
 }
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
