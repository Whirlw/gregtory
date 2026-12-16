//! 把 dist/ 整个嵌进 exe，并用图集里的一块贴图生成窗口图标和 exe 图标。
use std::{
    env,
    fmt::Write as _,
    fs,
    io::{BufReader, Cursor},
    path::{Path, PathBuf},
};

/// 图标用的贴图，取自 src/render/atlas.json 的 tiles。
const ICON_TILE: &str = "press_front";

fn main() {
    let root = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()).join("../..");
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let dist = root.join("dist");
    println!("cargo:rerun-if-changed={}", dist.display());
    println!(
        "cargo:rerun-if-changed={}",
        root.join("public/art/atlas.png").display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        root.join("src/render/atlas.json").display()
    );
    assert!(
        dist.join("index.html").exists(),
        "缺少 dist/index.html：先运行 npm run build，或直接用 npm run desktop"
    );

    let mut files = Vec::new();
    walk(&dist, &dist, &mut files);
    files.sort();
    let mut table = String::from("&[\n");
    for (name, path) in &files {
        writeln!(table, "({name:?}, include_bytes!({path:?})),").unwrap();
    }
    table.push(']');
    fs::write(out.join("files.rs"), table).unwrap();

    let tile = icon_tile(&root);
    fs::write(out.join("icon.rgba"), scale(&tile, 32)).unwrap();
    let ico = out.join("icon.ico");
    fs::write(&ico, ico_file(&tile, &[16, 24, 32, 48, 64, 256])).unwrap();

    if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        let mut res = winresource::WindowsResource::new();
        res.set_icon(ico.to_str().unwrap())
            .set("ProductName", "Gregtory")
            .set("FileDescription", "Gregtory");
        res.compile()
            .expect("编译 exe 资源失败：需要 Windows SDK 的 rc.exe");
    }
}

/// 收集 dist 下的文件，路径用 `/` 分隔。跳过测试留下的 `*.new`。
fn walk(base: &Path, dir: &Path, files: &mut Vec<(String, String)>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            walk(base, &path, files);
        } else if path.extension().is_none_or(|e| e != "new") {
            let name = path
                .strip_prefix(base)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let path = fs::canonicalize(&path)
                .unwrap()
                .to_string_lossy()
                .into_owned();
            files.push((name, path));
        }
    }
}

/// 从图集取出 16×16 的 RGBA 贴图。图集每格 cell 像素，贴图在格内偏移 pad。
fn icon_tile(root: &Path) -> Vec<u8> {
    let meta = fs::read_to_string(root.join("src/render/atlas.json")).unwrap();
    let number = |key: &str| -> usize {
        let at = meta.find(&format!("\"{key}\":")).unwrap() + key.len() + 3;
        meta[at..]
            .split(|c: char| !c.is_ascii_digit())
            .next()
            .unwrap()
            .parse()
            .unwrap()
    };
    let (cell, pad, cols) = (number("cell"), number("pad"), number("cols"));
    let tiles = &meta[meta.find("\"tiles\":[").unwrap() + 9..];
    let tiles = &tiles[..tiles.find(']').unwrap()];
    let index = tiles
        .split(',')
        .position(|t| t == format!("\"{ICON_TILE}\""))
        .unwrap();

    let file = fs::File::open(root.join("public/art/atlas.png")).unwrap();
    let mut decoder = png::Decoder::new(BufReader::new(file));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::ALPHA);
    let mut reader = decoder.read_info().unwrap();
    let mut buf = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut buf).unwrap();
    assert_eq!(info.color_type, png::ColorType::Rgba, "图集应为 RGBA");
    let width = info.width as usize;
    let (ox, oy) = (index % cols * cell + pad, index / cols * cell + pad);
    let mut tile = Vec::with_capacity(16 * 16 * 4);
    for y in 0..16 {
        let at = ((oy + y) * width + ox) * 4;
        tile.extend_from_slice(&buf[at..at + 16 * 4]);
    }
    tile
}

/// 最近邻放大到 size×size。
fn scale(tile: &[u8], size: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(size * size * 4);
    for y in 0..size {
        for x in 0..size {
            let at = (y * 16 / size * 16 + x * 16 / size) * 4;
            out.extend_from_slice(&tile[at..at + 4]);
        }
    }
    out
}

/// 多尺寸 .ico，每个尺寸内嵌一张 PNG。
fn ico_file(tile: &[u8], sizes: &[usize]) -> Vec<u8> {
    let images: Vec<Vec<u8>> = sizes
        .iter()
        .map(|&size| {
            let mut png = Vec::new();
            let mut encoder = png::Encoder::new(Cursor::new(&mut png), size as u32, size as u32);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&scale(tile, size)).unwrap();
            writer.finish().unwrap();
            png
        })
        .collect();
    let mut ico = vec![0, 0, 1, 0];
    ico.extend_from_slice(&(sizes.len() as u16).to_le_bytes());
    let mut offset = 6 + 16 * sizes.len();
    for (&size, png) in sizes.iter().zip(&images) {
        let side = if size >= 256 { 0 } else { size as u8 };
        ico.extend_from_slice(&[side, side, 0, 0, 1, 0, 32, 0]);
        ico.extend_from_slice(&(png.len() as u32).to_le_bytes());
        ico.extend_from_slice(&(offset as u32).to_le_bytes());
        offset += png.len();
    }
    for png in images {
        ico.extend_from_slice(&png);
    }
    ico
}
