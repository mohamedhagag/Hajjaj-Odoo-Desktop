'use strict';
// ESC/POS byte builders. Images are converted with Electron's nativeImage,
// so no image library is needed.
const { nativeImage } = require('electron');

const ESC = 0x1b;
const GS = 0x1d;

const INIT = Buffer.from([ESC, 0x40]);
const FEED_AND_CUT = Buffer.from([ESC, 0x64, 0x04, GS, 0x56, 0x42, 0x00]); // feed 4 lines, partial cut
const FEED = Buffer.from([ESC, 0x64, 0x04]);

/** Cash drawer kick on pin 2 (0) or pin 5 (1). */
function drawerKick(pin = 0) {
  return Buffer.from([ESC, 0x70, pin ? 1 : 0, 0x19, 0xfa]);
}

/**
 * Convert an image (JPEG/PNG bytes) to ESC/POS raster commands (GS v 0),
 * scaled to the paper width in dots and thresholded to black and white.
 */
function imageToRaster(imageBytes, widthDots = 576) {
  let img = nativeImage.createFromBuffer(imageBytes);
  if (img.isEmpty()) throw new Error('Receipt image could not be decoded');
  const size = img.getSize();
  if (size.width !== widthDots) img = img.resize({ width: widthDots, quality: 'best' });
  const { width, height } = img.getSize();
  const bgra = img.toBitmap(); // BGRA, 4 bytes per pixel
  const rowBytes = Math.ceil(width / 8);
  const chunks = [];
  const BAND = 255; // many printers limit the height of a single raster command

  for (let y0 = 0; y0 < height; y0 += BAND) {
    const h = Math.min(BAND, height - y0);
    const data = Buffer.alloc(rowBytes * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < width; x++) {
        const i = ((y0 + y) * width + x) * 4;
        const alpha = bgra[i + 3] / 255;
        // Luminance on white background.
        const lum = (0.114 * bgra[i] + 0.587 * bgra[i + 1] + 0.299 * bgra[i + 2]) * alpha + 255 * (1 - alpha);
        if (lum < 128) data[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    chunks.push(Buffer.from([GS, 0x76, 0x30, 0x00, rowBytes & 0xff, rowBytes >> 8, h & 0xff, h >> 8]), data);
  }
  return Buffer.concat(chunks);
}

function receiptJob(imageBytes, { width = 576, cut = true } = {}) {
  return Buffer.concat([INIT, imageToRaster(imageBytes, width), cut ? FEED_AND_CUT : FEED]);
}

module.exports = { INIT, FEED_AND_CUT, drawerKick, imageToRaster, receiptJob };
