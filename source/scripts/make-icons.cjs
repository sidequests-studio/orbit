/* eslint-disable @typescript-eslint/no-require-imports -- a plain Electron script, run directly. */
// Renders the Orbit logo to assets/orbit.png (256 px, tray and window) and assets/orbit.ico
// (16–256 px, Windows), and (0.70) the phone app's icons in public/icons, (0.80) the iPhone and Mac apps' icons. Run with Electron:
// npx electron scripts/make-icons.cjs
// Draws off-screen; no window is shown.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-icons-')));
const logo = `<g transform="translate(50 50) rotate(-22)"><path d="M -44 0 A 44 14 0 0 1 44 0" fill="none" stroke="#2bd9a8" stroke-width="6" stroke-linecap="round"/></g>
    <circle cx="50" cy="50" r="22" fill="#c4f24a"/>
    <g transform="translate(50 50) rotate(-22)"><path d="M 44 0 A 44 14 0 0 1 -44 0" fill="none" stroke="#2bd9a8" stroke-width="6" stroke-linecap="round"/><circle cx="36" cy="8" r="7" fill="#f3f4f6"/></g>`;
// The rounded tile (Windows, and phones that show an icon as it is).
const tile = `<rect width="256" height="256" rx="58" fill="#0d0f12"/>
  <g transform="translate(13 13) scale(2.3)">${logo}</g>`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  ${tile}
</svg>`;
// 0.80: the Mac app — Apple's grid, the tile 824 px wide in the middle of 1024 (so it sits right in the Dock).
const macTile = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <g transform="translate(100 100) scale(3.21875)">${tile}</g>
</svg>`;
// 0.70: edge to edge, the logo inside the middle 80 % — iPhones round the corners themselves, and Android's
// "maskable" icons may be cut to any shape (a circle, a squircle) that keeps that middle.
const fullBleed = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="#0d0f12"/>
  <g transform="translate(43 43) scale(1.7)">${logo}</g>
</svg>`;
const sizes = [16, 24, 32, 48, 64, 128, 256];

function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size >= 256 ? 0 : size, entry);
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    header.writeUInt8(0, entry + 2);
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

async function render(win, source, sizeList) {
  const urls = await win.webContents.executeJavaScript(`(async () => {
    const source = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(${JSON.stringify(source)});
    const image = new Image();
    image.src = source;
    await image.decode();
    return ${JSON.stringify(sizeList)}.map((size) => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, size, size);
      return canvas.toDataURL('image/png');
    });
  })()`);
  return urls.map((url, index) => ({ size: sizeList[index], png: Buffer.from(url.split(',')[1], 'base64') }));
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 600,
    height: 600,
    webPreferences: { offscreen: true },
  });
  await win.loadURL('data:text/html,<html><body></body></html>');
  const images = await render(win, svg, sizes);
  const assets = path.join(__dirname, '..', 'assets');
  fs.writeFileSync(path.join(assets, 'orbit.png'), images.at(-1).png);
  fs.writeFileSync(path.join(assets, 'orbit.ico'), ico(images));
  console.log('wrote assets/orbit.png and assets/orbit.ico', images.map((image) => image.size).join(','));

  const icons = path.join(__dirname, '..', 'public', 'icons');
  fs.mkdirSync(icons, { recursive: true });
  const [tile192, tile512] = await render(win, svg, [192, 512]);
  const [apple, maskable] = await render(win, fullBleed, [180, 512]);
  fs.writeFileSync(path.join(icons, 'orbit-192.png'), tile192.png);
  fs.writeFileSync(path.join(icons, 'orbit-512.png'), tile512.png);
  fs.writeFileSync(path.join(icons, 'orbit-180.png'), apple.png);
  fs.writeFileSync(path.join(icons, 'orbit-maskable-512.png'), maskable.png);
  console.log('wrote public/icons (192, 512, 180, maskable 512)');
  // 0.80: the iPhone app (edge to edge; iOS rounds the corners) and the Mac app.
  const [iphone] = await render(win, fullBleed, [1024]);
  const iconSet = path.join(__dirname, '..', 'ios', 'Orbit', 'Assets.xcassets', 'AppIcon.appiconset');
  fs.writeFileSync(path.join(iconSet, 'icon-1024.png'), iphone.png);
  const [mac] = await render(win, macTile, [1024]);
  fs.writeFileSync(path.join(assets, 'orbit-mac.png'), mac.png);
  console.log('wrote the iPhone icon (ios/) and assets/orbit-mac.png, 1024 px');
  app.quit();
});
