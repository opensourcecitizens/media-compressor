'use strict';

// metadataStripper.js — removes metadata (EXIF incl. GPS location, XMP,
// IPTC, comments, text chunks, embedded previews) from image bytes without
// re-encoding: the file is rebuilt from the segments/chunks needed to
// display it. Supports JPEG, PNG, WebP and GIF; anything else is returned
// unchanged with `stripped: false`.
//
// Kept, because removing them changes how the image looks:
//   - orientation: if the source's EXIF orientation isn't 1 (upright), a
//     minimal EXIF block holding only that tag is written back;
//   - colour profile (JPEG APP2 ICC_PROFILE, PNG iCCP, WebP ICCP);
//   - JFIF (APP0) and Adobe (APP14) JPEG headers, which decoders use;
//   - GIF looping (NETSCAPE2.0 / ANIMEXTS1.0 application extensions) and
//     animation/transparency chunks in PNG (APNG) and WebP.
// Also dropped: anything after a JPEG's end-of-image marker (phones append
// gain maps and depth images there, each with its own EXIF).
//
// Shared by media-compressor-js (browser) and media-compressor-rn: the two
// copies (js/src/browser/metadataStripper.js, rn/src/metadataStripper.js)
// must stay identical; rn's tests check that.
//
// Plain <script src> global (window.MetadataStripper), plus module.exports
// for bundlers, Node and React Native, like the other files here.

(function (global) {
  // ---- EXIF orientation helpers -------------------------------------

  // Reads tag 0x0112 (Orientation) from a TIFF block (EXIF payload after
  // "Exif\0\0"). Returns 1-8, or null if absent/unreadable.
  function readTiffOrientation(t) {
    if (!t || t.length < 8) return null;
    const le = t[0] === 0x49 && t[1] === 0x49;
    const be = t[0] === 0x4d && t[1] === 0x4d;
    if (!le && !be) return null;
    const u16 = (o) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
    const u32 = (o) => (le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16)) + t[o + 3] * 0x1000000 : t[o] * 0x1000000 + ((t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]));
    const ifd = u32(4);
    if (ifd + 2 > t.length) return null;
    const count = u16(ifd);
    for (let k = 0; k < count; k++) {
      const e = ifd + 2 + k * 12;
      if (e + 12 > t.length) return null;
      if (u16(e) === 0x0112 && u16(e + 2) === 3) {
        const v = u16(e + 8);
        return v >= 1 && v <= 8 ? v : null;
      }
    }
    return null;
  }

  // A big-endian TIFF block with one IFD entry: Orientation.
  function orientationTiff(orientation) {
    return new Uint8Array([
      0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
      0x00, 0x01,
      0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
    ]);
  }

  const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"

  function startsWith(bytes, offset, ascii) {
    if (offset + ascii.length > bytes.length) return false;
    for (let i = 0; i < ascii.length; i++) {
      if (bytes[offset + i] !== (typeof ascii === 'string' ? ascii.charCodeAt(i) : ascii[i])) return false;
    }
    return true;
  }

  function concat(parts) {
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }

  // ---- JPEG ----------------------------------------------------------

  // Index just past the EOI marker that ends the entropy-coded data
  // starting at `from` (or the end of the buffer if there's none).
  function findJpegEnd(b, from) {
    let j = from;
    while (j < b.length - 1) {
      if (b[j] !== 0xff) {
        j++;
        continue;
      }
      const n = b[j + 1];
      if (n === 0xd9) return j + 2;
      if (n === 0x00 || n === 0xff || (n >= 0xd0 && n <= 0xd7)) {
        j += n === 0xff ? 1 : 2;
        continue;
      }
      // A marker segment between progressive scans (DHT, SOS, ...).
      if (j + 3 >= b.length) return b.length;
      j += 2 + ((b[j + 2] << 8) | b[j + 3]);
    }
    return b.length;
  }

  function keepJpegSegment(marker, b, start) {
    const p = start + 4; // payload
    if (marker === 0xe0) return startsWith(b, p, 'JFIF\0') || startsWith(b, p, 'JFXX\0');
    if (marker === 0xe2) return startsWith(b, p, 'ICC_PROFILE\0');
    if (marker === 0xee) return startsWith(b, p, 'Adobe');
    if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) return false; // APPn, COM
    return true; // tables, frame headers, restart intervals, ...
  }

  function stripJpeg(b) {
    const parts = [b.subarray(0, 2)];
    let insertAt = 1; // after SOI, or after a leading JFIF APP0
    let orientation = null;
    let i = 2;
    while (i < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m === 0xd9) {
        parts.push(b.subarray(i, i + 2));
        break;
      }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        parts.push(b.subarray(i, i + 2));
        i += 2;
        continue;
      }
      if (i + 3 >= b.length) return null;
      const end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
      if (end > b.length) return null;
      if (m === 0xda) {
        parts.push(b.subarray(i, findJpegEnd(b, end)));
        break;
      }
      if (m === 0xe1 && orientation == null && startsWith(b, i + 4, EXIF_HEADER)) {
        orientation = readTiffOrientation(b.subarray(i + 10, end));
      }
      if (keepJpegSegment(m, b, i)) {
        parts.push(b.subarray(i, end));
        if (m === 0xe0 && parts.length === 2) insertAt = 2;
      }
      i = end;
    }
    if (orientation && orientation !== 1) {
      const tiff = orientationTiff(orientation);
      const len = 2 + EXIF_HEADER.length + tiff.length;
      const app1 = concat([new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff]), new Uint8Array(EXIF_HEADER), tiff]);
      parts.splice(insertAt, 0, app1);
    }
    return { bytes: concat(parts), orientation: orientation };
  }

  // ---- PNG -----------------------------------------------------------

  const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  // Chunks needed to display the image (incl. APNG animation and colour);
  // every other ancillary chunk (tEXt, zTXt, iTXt, eXIf, tIME, private
  // chunks) is dropped, which the PNG spec allows for ancillary chunks.
  const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT', 'cICP', 'mDCv', 'cLLi']);

  let crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function u32be(n) {
    return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
  }

  function pngChunk(type, data) {
    const typeAndData = concat([new Uint8Array([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)]), data]);
    return concat([u32be(data.length), typeAndData, u32be(crc32(typeAndData))]);
  }

  function stripPng(b) {
    const parts = [b.subarray(0, 8)];
    let orientation = null;
    let exifInserted = false;
    let i = 8;
    while (i + 8 <= b.length) {
      const len = b[i] * 0x1000000 + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
      const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
      const end = i + 12 + len;
      if (end > b.length) return null;
      if (type === 'eXIf') orientation = readTiffOrientation(b.subarray(i + 8, i + 8 + len));
      if (type === 'IDAT' && !exifInserted && orientation && orientation !== 1) {
        parts.push(pngChunk('eXIf', orientationTiff(orientation))); // must precede IDAT
        exifInserted = true;
      }
      if (PNG_KEEP.has(type)) parts.push(b.subarray(i, end));
      i = end;
      if (type === 'IEND') break;
    }
    return { bytes: concat(parts), orientation: orientation };
  }

  // ---- WebP ----------------------------------------------------------

  const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

  function u32le(n) {
    return new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
  }

  function riffChunk(fourcc, data) {
    const head = concat([new Uint8Array([fourcc.charCodeAt(0), fourcc.charCodeAt(1), fourcc.charCodeAt(2), fourcc.charCodeAt(3)]), u32le(data.length)]);
    return data.length % 2 ? concat([head, data, new Uint8Array(1)]) : concat([head, data]);
  }

  function stripWebp(b) {
    const chunks = [];
    let orientation = null;
    let vp8x = null;
    let i = 12;
    while (i + 8 <= b.length) {
      const fourcc = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
      const size = b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] * 0x1000000);
      const end = i + 8 + size + (size % 2);
      if (i + 8 + size > b.length) return null;
      const data = b.subarray(i + 8, i + 8 + size);
      if (fourcc === 'EXIF') {
        orientation = readTiffOrientation(startsWith(data, 0, EXIF_HEADER) ? data.subarray(6) : data);
      } else if (WEBP_KEEP.has(fourcc)) {
        const copy = fourcc === 'VP8X' ? Uint8Array.from(data) : data;
        if (fourcc === 'VP8X') vp8x = copy;
        chunks.push({ fourcc: fourcc, data: copy });
      }
      i = end;
    }
    const writeOrientation = vp8x && orientation && orientation !== 1;
    if (vp8x) {
      vp8x[0] &= ~(0x08 | 0x04); // clear EXIF and XMP flags
      if (writeOrientation) {
        vp8x[0] |= 0x08;
        chunks.push({ fourcc: 'EXIF', data: orientationTiff(orientation) }); // after image data
      }
    }
    const body = concat(chunks.map((c) => riffChunk(c.fourcc, c.data)));
    const head = concat([new Uint8Array([0x52, 0x49, 0x46, 0x46]), u32le(4 + body.length), new Uint8Array([0x57, 0x45, 0x42, 0x50])]);
    return { bytes: concat([head, body]), orientation: orientation };
  }

  // ---- GIF -----------------------------------------------------------

  // Index just past a run of GIF data sub-blocks starting at `i`.
  function skipSubBlocks(b, i) {
    while (i < b.length) {
      const n = b[i];
      i += 1 + n;
      if (n === 0) return i;
    }
    return -1;
  }

  function stripGif(b) {
    if (b.length < 13) return null;
    let i = 13;
    if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 0x07) + 1)); // global colour table
    const parts = [b.subarray(0, i)];
    while (i < b.length) {
      const block = b[i];
      if (block === 0x3b) {
        parts.push(b.subarray(i, i + 1));
        break;
      }
      if (block === 0x21) {
        const label = b[i + 1];
        const end = skipSubBlocks(b, i + 2);
        if (end < 0) return null;
        let keep = label !== 0xfe; // comment
        if (label === 0xff) {
          keep = startsWith(b, i + 3, 'NETSCAPE2.0') || startsWith(b, i + 3, 'ANIMEXTS1.0'); // looping
        }
        if (keep) parts.push(b.subarray(i, end));
        i = end;
      } else if (block === 0x2c) {
        let j = i + 10;
        if (j > b.length) return null;
        if (b[i + 9] & 0x80) j += 3 * (1 << ((b[i + 9] & 0x07) + 1)); // local colour table
        const end = skipSubBlocks(b, j + 1); // after the LZW minimum code size
        if (end < 0) return null;
        parts.push(b.subarray(i, end));
        i = end;
      } else {
        return null;
      }
    }
    return { bytes: concat(parts), orientation: null };
  }

  // ---- public API ------------------------------------------------------

  function detectFormat(b) {
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
    if (startsWith(b, 0, PNG_SIGNATURE)) return 'png';
    if (startsWith(b, 0, 'RIFF') && startsWith(b, 8, 'WEBP')) return 'webp';
    if (startsWith(b, 0, 'GIF87a') || startsWith(b, 0, 'GIF89a')) return 'gif';
    return null;
  }

  const STRIPPERS = { jpeg: stripJpeg, png: stripPng, webp: stripWebp, gif: stripGif };

  /**
   * strip(bytes: Uint8Array) -> { bytes, format, stripped, removedBytes,
   *                               orientation }
   * `stripped: false` means the format isn't supported (HEIC, AVIF, TIFF,
   * BMP, video, ...) or the file couldn't be parsed: `bytes` is then the
   * input, unchanged, still carrying whatever metadata it had.
   * `orientation` is the EXIF orientation found (and kept), if any.
   */
  function strip(bytes) {
    const format = detectFormat(bytes);
    const result = format ? STRIPPERS[format](bytes) : null;
    if (!result) return { bytes: bytes, format: format, stripped: false, removedBytes: 0, orientation: null };
    return {
      bytes: result.bytes,
      format: format,
      stripped: true,
      removedBytes: bytes.length - result.bytes.length,
      orientation: result.orientation,
    };
  }

  const MetadataStripper = { strip: strip, detectFormat: detectFormat, readTiffOrientation: readTiffOrientation };
  global.MetadataStripper = MetadataStripper;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MetadataStripper;
  }
})(typeof window !== 'undefined' ? window : this);
