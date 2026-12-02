//! Usage: tree-art <PoB TreeData dir> <output dir>
//! For every tree version, decodes each `*.dds.zst` texture array listed in tree.json's `ddsCoords`
//! into one PNG per layer, and writes `<version>/manifest.json`: { "<asset name>": "<file>.png" }.
//! The connector textures in tree.json's `assets` are not converted: the canvas draws connectors itself.

use ddsfile::{Dds, DxgiFormat};
use image::{imageops::FilterType, RgbaImage};
use serde_json::{Map, Value};
use std::{collections::HashMap, fs, path::Path};

/// Sprites larger than this are halved until they fit: full-size backgrounds would be ~100 MB of PNGs.
/// shortcut: fixed downscale, upgrade to zoom-dependent tiles if backgrounds look soft when zoomed in.
const MAX_DIM: u32 = 1024;

/// Byte size of one array layer including its mip chain. Computed here because ddsfile's
/// `get_data(layer)` mis-sizes these arrays (it reports layer 13 of 35 as out of bounds).
fn layer_size(w: u32, h: u32, mips: u32, bytes_per_unit: usize, block_compressed: bool) -> usize {
    (0..mips)
        .map(|m| {
            let (mw, mh) = ((w >> m).max(1) as usize, (h >> m).max(1) as usize);
            if block_compressed { mw.div_ceil(4) * mh.div_ceil(4) * bytes_per_unit } else { mw * mh * bytes_per_unit }
        })
        .sum()
}

fn decode_layer(dds: &Dds, layer: u32) -> Result<RgbaImage, String> {
    let (w, h) = (dds.get_width(), dds.get_height());
    let mips = dds.get_num_mipmap_levels().max(1);
    let (unit, bc) = match dds.get_dxgi_format() {
        Some(DxgiFormat::BC1_UNorm) | Some(DxgiFormat::BC1_UNorm_sRGB) => (8, true),
        Some(DxgiFormat::R8G8B8A8_UNorm) | Some(DxgiFormat::R8G8B8A8_UNorm_sRGB) => (4, false),
        _ => (16, true), // BC7
    };
    let size = layer_size(w, h, mips, unit, bc);
    let start = layer as usize * size;
    let data = dds.data.get(start..start + size).ok_or("layer out of bounds")?;
    let mut px = vec![0u32; (w * h) as usize];
    let (w_, h_) = (w as usize, h as usize);
    let blocks = w_.div_ceil(4) * h_.div_ceil(4);
    let res = match dds.get_dxgi_format() {
        Some(DxgiFormat::BC1_UNorm) | Some(DxgiFormat::BC1_UNorm_sRGB) => texture2ddecoder::decode_bc1(&data[..blocks * 8], w_, h_, &mut px),
        Some(DxgiFormat::BC7_UNorm) | Some(DxgiFormat::BC7_UNorm_sRGB) => texture2ddecoder::decode_bc7(&data[..blocks * 16], w_, h_, &mut px),
        Some(DxgiFormat::R8G8B8A8_UNorm) | Some(DxgiFormat::R8G8B8A8_UNorm_sRGB) => {
            let bytes = data[..w_ * h_ * 4].to_vec();
            return RgbaImage::from_raw(w, h, bytes).ok_or("bad RGBA size".into());
        }
        other => return Err(format!("unsupported format {other:?}")),
    };
    res.map_err(|e| e.to_string())?;
    // texture2ddecoder packs pixels as 0xAARRGGBB
    let bytes = px.iter().flat_map(|p| { let [b, g, r, a] = p.to_le_bytes(); [r, g, b, a] }).collect();
    RgbaImage::from_raw(w, h, bytes).ok_or("bad pixel buffer".into())
}

fn shrink(mut img: RgbaImage) -> RgbaImage {
    while img.width().max(img.height()) > MAX_DIM {
        img = image::imageops::resize(&img, img.width() / 2, img.height() / 2, FilterType::Triangle);
    }
    img
}

fn convert_version(src: &Path, out: &Path) -> Result<(), String> {
    let tree: Value = serde_json::from_str(&fs::read_to_string(src.join("tree.json")).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    fs::create_dir_all(out).map_err(|e| e.to_string())?;
    let mut manifest = Map::new();

    for (file, names) in tree["ddsCoords"].as_object().ok_or("no ddsCoords")? {
        let Ok(raw) = fs::read(src.join(file)) else {
            eprintln!("  skip {file}: missing");
            continue;
        };
        let dds = Dds::read(&zstd::decode_all(&raw[..]).map_err(|e| format!("{file}: {e}"))?[..]).map_err(|e| format!("{file}: {e}"))?;
        let stem = file.trim_end_matches(".dds.zst");
        let mut layers: HashMap<u32, RgbaImage> = HashMap::new();
        for (name, coords) in names.as_object().unwrap() {
            // Either a 1-based layer index, or [x, y, w, h, layer] cropping a rect out of a layer (see applyDDSCoords).
            let (idx, rect) = match coords {
                Value::Number(n) => (n.as_u64().unwrap_or(1) as u32, None),
                Value::Array(a) if a.len() == 5 => {
                    let v: Vec<u32> = a.iter().map(|x| x.as_f64().unwrap_or(0.0) as u32).collect();
                    (v[4], Some((v[0], v[1], v[2], v[3])))
                }
                _ => continue,
            };
            let out_name = match rect {
                None => format!("{stem}_{idx}.png"),
                Some((x, y, w, h)) => format!("{stem}_{idx}_{x}_{y}_{w}_{h}.png"),
            };
            let target = out.join(&out_name);
            if !target.exists() {
                if !layers.contains_key(&idx) {
                    let img = decode_layer(&dds, idx - 1).map_err(|e| format!("{file}[{idx}]: {e}"))?;
                    layers.insert(idx, img);
                }
                let layer = &layers[&idx];
                let img = match rect {
                    None => layer.clone(),
                    Some((x, y, w, h)) => image::imageops::crop_imm(layer, x, y, w, h).to_image(),
                };
                shrink(img).save(&target).map_err(|e| e.to_string())?;
            }
            manifest.insert(name.clone(), Value::String(out_name));
        }
        println!("  {file}: {} sprites", names.as_object().unwrap().len());
    }

    fs::write(out.join("manifest.json"), Value::Object(manifest).to_string()).map_err(|e| e.to_string())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, src, out] = &args[..] else {
        eprintln!("usage: tree-art <TreeData dir> <output dir>");
        std::process::exit(2);
    };
    let mut failed = false;
    for entry in fs::read_dir(src).expect("read TreeData").flatten() {
        let dir = entry.path();
        if !dir.join("tree.json").exists() {
            continue;
        }
        let version = entry.file_name().to_string_lossy().to_string();
        println!("{version}");
        if let Err(e) = convert_version(&dir, &Path::new(out).join(&version)) {
            eprintln!("  FAILED: {e}");
            failed = true;
        }
    }
    std::process::exit(failed as i32);
}
