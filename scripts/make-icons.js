#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Regenerates every raster the app ships from the committed logo:
//   public/Logo_Stable.webp   -> public/icons/<size>x<size>.png (linux dir)
//                                 public/icon.ico                (windows)
//                                 public/favicon-production.{png,ico}
//   (falls back to public/app-icon.png when the webp is absent)
//   public/favicon-<channel>.png -> public/favicon-<channel>.ico
//
// PNGs are decoded/encoded by hand with zlib, resized with an area-average
// box filter so downscaling stays crisp; the webp source needs sharp, a
// devDependency purely for this script. Run after swapping the logo:
//   node scripts/make-icons.js
// ---------------------------------------------------------------------------
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const root = path.join(__dirname, "..");
const LINUX_SIZES = [16, 24, 32, 48, 64, 96, 128, 256, 512, 1024];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

// ---------------------------------------------------------------- png decode
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function decodePng(file) {
  const buf = fs.readFileSync(file);
  let pos = 8; // skip signature
  let width = 0,
    height = 0,
    bitDepth = 0,
    colorType = 0,
    interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(
      `${file}: unsupported PNG (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`,
    );
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      switch (filter) {
        case 0:
          break;
        case 1:
          v += a;
          break;
        case 2:
          v += b;
          break;
        case 3:
          v += (a + b) >> 1;
          break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a),
            pb = Math.abs(p - b),
            pc = Math.abs(p - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        default:
          throw new Error(`${file}: bad scanline filter ${filter}`);
      }
      cur[x] = v & 0xff;
    }
    cur.copy(out, y * stride);
    prev = cur;
  }
  return { width, height, channels, pixels: out };
}

// ------------------------------------------------------------------- resize
// area-average box filter with fractional edge coverage - the same thing
// browsers do for image downscaling, without any library
function resize(img, w, h) {
  const { width: sw, height: sh, channels, pixels } = img;
  const out = Buffer.alloc(w * h * 4);
  for (let oy = 0; oy < h; oy++) {
    const sy0 = (oy * sh) / h,
      sy1 = ((oy + 1) * sh) / h;
    for (let ox = 0; ox < w; ox++) {
      const sx0 = (ox * sw) / w,
        sx1 = ((ox + 1) * sw) / w;
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        cov = 0;
      for (let iy = Math.floor(sy0); iy < Math.ceil(sy1); iy++) {
        const wy = Math.min(iy + 1, sy1) - Math.max(iy, sy0);
        if (wy <= 0) continue;
        for (let ix = Math.floor(sx0); ix < Math.ceil(sx1); ix++) {
          const wx = Math.min(ix + 1, sx1) - Math.max(ix, sx0);
          if (wx <= 0) continue;
          const wgt = wx * wy;
          const p = (iy * sw + ix) * channels;
          r += pixels[p] * wgt;
          g += pixels[p + 1] * wgt;
          b += pixels[p + 2] * wgt;
          a += (channels === 4 ? pixels[p + 3] : 255) * wgt;
          cov += wgt;
        }
      }
      const o = (oy * w + ox) * 4;
      out[o] = Math.round(r / cov);
      out[o + 1] = Math.round(g / cov);
      out[o + 2] = Math.round(b / cov);
      out[o + 3] = Math.round(a / cov);
    }
  }
  return { width: w, height: h, pixels: out };
}

// ---------------------------------------------------------------- png encode
function chunk(type, data) {
  const head = Buffer.alloc(8 + data.length + 4);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  data.copy(head, 8);
  head.writeUInt32BE(crc32(head.subarray(4, 8 + data.length)), 8 + data.length);
  return head;
}

function encodePng(img) {
  const { width, height, pixels } = img;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------ ico file
// PNG-compressed entries (Vista+ format) - Windows 10/11 read these fine,
// which is all electron-builder's NSIS installer needs
function encodeIco(images) {
  const count = images.length;
  const header = Buffer.alloc(6 + count * 16);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(count, 4);
  let offset = 6 + count * 16;
  images.forEach((img, i) => {
    const e = 6 + i * 16;
    header[e] = img.width >= 256 ? 0 : img.width;
    header[e + 1] = img.height >= 256 ? 0 : img.height;
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(img.png.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += img.png.length;
  });
  return Buffer.concat([header, ...images.map((img) => img.png)]);
}

// ---------------------------------------------------------------- webp decode
// the production logo ships as webp; sharp is a devDependency only for this
function decodeWebp(file) {
  const sharp = require("sharp");
  return sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
    .then(({ data, info }) => ({
      width: info.width,
      height: info.height,
      channels: info.channels,
      pixels: data,
    }));
}

// --------------------------------------------------------------------- main
function buildSet(img, sizes) {
  const map = new Map();
  for (const size of sizes) {
    map.set(size, encodePng(resize(img, size, size)));
  }
  return map;
}

async function main() {
  // the production logo feeds the linux ladder, the windows icon and the
  // production favicon; app-icon.png is only the README/fallback image
  const stablePath = path.join(root, "public/Logo_Stable.webp");
  const logoPath = fs.existsSync(stablePath)
    ? stablePath
    : path.join(root, "public/app-icon.png");
  const logo = logoPath.endsWith(".webp")
    ? await decodeWebp(logoPath)
    : decodePng(logoPath);
  console.log(
    `source: ${path.relative(root, logoPath)} (${logo.width}x${logo.height}, ${logo.channels} channels)`,
  );

  // linux icon directory (electron-builder linux.icon)
  const iconsDir = path.join(root, "public/icons");
  fs.mkdirSync(iconsDir, { recursive: true });
  const logoSet = buildSet(logo, LINUX_SIZES);
  for (const size of LINUX_SIZES) {
    const file = path.join(iconsDir, `${size}x${size}.png`);
    fs.writeFileSync(file, logoSet.get(size));
    console.log(`wrote public/icons/${size}x${size}.png`);
  }

  // windows icon referenced by build.win.icon
  const icoImages = ICO_SIZES.map((s) => ({
    width: s,
    height: s,
    png: logoSet.get(s),
  }));
  fs.writeFileSync(path.join(root, "public/icon.ico"), encodeIco(icoImages));
  console.log(`wrote public/icon.ico (${ICO_SIZES.join(", ")})`);

  // production favicon: the same logo as the ladder
  const prod512 = encodePng(resize(logo, 512, 512));
  fs.writeFileSync(path.join(root, "public/favicon-production.png"), prod512);
  console.log("wrote public/favicon-production.png");
  const prodSet = buildSet(logo, ICO_SIZES);
  const prodImages = ICO_SIZES.map((s) => ({
    width: s,
    height: s,
    png: prodSet.get(s),
  }));
  fs.writeFileSync(
    path.join(root, "public/favicon-production.ico"),
    encodeIco(prodImages),
  );
  console.log("wrote public/favicon-production.ico");

  // remaining channels: png in, multi-size ico out
  for (const channel of ["staging", "internal"]) {
    const img = decodePng(path.join(root, `public/favicon-${channel}.png`));
    const set = buildSet(img, ICO_SIZES);
    const images = ICO_SIZES.map((s) => ({
      width: s,
      height: s,
      png: set.get(s),
    }));
    fs.writeFileSync(
      path.join(root, `public/favicon-${channel}.ico`),
      encodeIco(images),
    );
    console.log(`wrote public/favicon-${channel}.ico`);
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});