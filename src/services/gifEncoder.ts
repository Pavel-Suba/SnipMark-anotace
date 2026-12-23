/**
 * Čistě klientský kodér animovaného GIF89a (LZW + adaptivní 256barevná paleta).
 * Funguje 100 % offline bez externích knihoven a podporuje plynulé smyčky s přesným zpožděním snímků.
 */

export interface GifFrameInput {
  rgba: Uint8ClampedArray;
  delayCs: number; // v setinách sekundy (např. 10 = 100 ms = 10 fps)
}

function buildQuantizedPalette(
  sampleRgba: Uint8ClampedArray
): { palette: Uint8Array; lookup: (r: number, g: number, b: number) => number } {
  // 6x6x6 web-safe krychle (216 barev) + 40 nejčastějších odstínů ze scény (UI šedé, modré, akcenty)
  const palette = new Uint8Array(256 * 3);
  let idx = 0;

  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        palette[idx * 3] = Math.round((r * 255) / 5);
        palette[idx * 3 + 1] = Math.round((g * 255) / 5);
        palette[idx * 3 + 2] = Math.round((b * 255) / 5);
        idx++;
      }
    }
  }

  // Sbíráme histogram kvantovaných 5-bitových barev ze vzorku, abychom doplnili 40 nejčastějších tónů UI
  const counts = new Map<number, { count: number; rSum: number; gSum: number; bSum: number }>();
  const pixelCount = Math.floor(sampleRgba.length / 4);
  const stride = Math.max(1, Math.floor(pixelCount / 16000));
  for (let p = 0; p < pixelCount; p += stride) {
    const o = p * 4;
    const r = sampleRgba[o];
    const g = sampleRgba[o + 1];
    const b = sampleRgba[o + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const entry = counts.get(key);
    if (entry) {
      entry.count++;
      entry.rSum += r;
      entry.gSum += g;
      entry.bSum += b;
    } else {
      counts.set(key, { count: 1, rSum: r, gSum: g, bSum: b });
    }
  }

  const topBuckets = Array.from(counts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 64);

  for (const bucket of topBuckets) {
    if (idx >= 256) break;
    const r = Math.round(bucket.rSum / bucket.count);
    const g = Math.round(bucket.gSum / bucket.count);
    const b = Math.round(bucket.bSum / bucket.count);
    // Vyhneme se duplikátům blízkým existující paletě
    let duplicate = false;
    for (let j = 0; j < idx; j++) {
      const dr = palette[j * 3] - r;
      const dg = palette[j * 3 + 1] - g;
      const db = palette[j * 3 + 2] - b;
      if (dr * dr + dg * dg + db * db < 180) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      palette[idx * 3] = r;
      palette[idx * 3 + 1] = g;
      palette[idx * 3 + 2] = b;
      idx++;
    }
  }

  // Zbývající sloty doplníme jemnými stupni šedi pro hladký text a UI stíny
  const remaining = 256 - idx;
  for (let k = 0; k < remaining; k++) {
    const v = Math.round(((k + 1) * 255) / (remaining + 1));
    palette[idx * 3] = v;
    palette[idx * 3 + 1] = v;
    palette[idx * 3 + 2] = v;
    idx++;
  }

  // 15-bitová LUT tabulka (32x32x32) pro bleskové mapování každého pixelu v O(1)
  const lut = new Uint8Array(32768);
  const lutFilled = new Uint8Array(32768);

  const lookup = (r: number, g: number, b: number): number => {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (lutFilled[key]) return lut[key];

    let bestIndex = 0;
    let bestDist = 1e9;
    for (let i = 0; i < 256; i++) {
      const dr = palette[i * 3] - r;
      const dg = palette[i * 3 + 1] - g;
      const db = palette[i * 3 + 2] - b;
      // Percepční vážení RGB (lidské oko je nejcitlivější na zelenou)
      const dist = dr * dr * 2 + dg * dg * 4 + db * db;
      if (dist < bestDist) {
        bestDist = dist;
        bestIndex = i;
        if (dist === 0) break;
      }
    }
    lut[key] = bestIndex;
    lutFilled[key] = 1;
    return bestIndex;
  };

  return { palette, lookup };
}

function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  const maxTableSize = 4096;

  // Pole pro rychlou hašovací tabulku LZW prefix+suffix -> code
  const hashSize = 8192;
  const hashKeys = new Int32Array(hashSize);
  const hashVals = new Int32Array(hashSize);
  hashKeys.fill(-1);

  const outBytes: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;

  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  let maxCodeForSize = (1 << codeSize) - 1;

  const writeCode = (code: number) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      outBytes.push(bitBuffer & 0xff);
      bitBuffer >>= 8;
      bitCount -= 8;
    }
  };

  const resetTable = () => {
    hashKeys.fill(-1);
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
    maxCodeForSize = (1 << codeSize) - 1;
  };

  writeCode(clearCode);

  if (indices.length > 0) {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      let slot = ((prefix << 5) ^ k) & (hashSize - 1);
      let found = -1;

      while (hashKeys[slot] !== -1) {
        if (hashKeys[slot] === key) {
          found = hashVals[slot];
          break;
        }
        slot = (slot + 1) & (hashSize - 1);
      }

      if (found !== -1) {
        prefix = found;
      } else {
        writeCode(prefix);
        if (nextCode < maxTableSize) {
          hashKeys[slot] = key;
          hashVals[slot] = nextCode++;
          if (nextCode > maxCodeForSize + 1 && codeSize < 12) {
            codeSize++;
            maxCodeForSize = (1 << codeSize) - 1;
          }
        } else {
          writeCode(clearCode);
          resetTable();
        }
        prefix = k;
      }
    }
    writeCode(prefix);
  }

  writeCode(eoiCode);
  if (bitCount > 0) {
    outBytes.push(bitBuffer & 0xff);
  }

  return new Uint8Array(outBytes);
}

/**
 * Zakóduje sekvenci RGBA snímků shodných rozměrů do animovaného GIF89a Blobu.
 */
export function encodeAnimatedGif(
  width: number,
  height: number,
  frames: GifFrameInput[],
  onProgress?: (percent: number) => void
): Blob {
  if (frames.length === 0) {
    throw new Error('Nelze vytvořit GIF bez snímků.');
  }

  const chunks: Uint8Array[] = [];
  const pushBytes = (bytes: number[] | Uint8Array) => {
    chunks.push(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  };

  const writeUint16LE = (val: number): [number, number] => [val & 0xff, (val >> 8) & 0xff];

  // Vytvoříme sdílenou adaptivní 256barevnou paletu z prvního, prostředního a posledního snímku
  const sampleIndices = Array.from(
    new Set([0, Math.floor(frames.length / 2), frames.length - 1])
  );
  const sampleLen = sampleIndices.reduce((acc, idx) => acc + frames[idx].rgba.length, 0);
  const combinedSample = new Uint8ClampedArray(sampleLen);
  let sampleOffset = 0;
  for (const sIdx of sampleIndices) {
    combinedSample.set(frames[sIdx].rgba, sampleOffset);
    sampleOffset += frames[sIdx].rgba.length;
  }

  const { palette, lookup } = buildQuantizedPalette(combinedSample);

  // 1. GIF89a Header
  pushBytes([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);

  // 2. Logical Screen Descriptor (Global Color Table = 256 colors -> packed 0xF7)
  pushBytes([
    ...writeUint16LE(width),
    ...writeUint16LE(height),
    0xf7,
    0x00,
    0x00,
  ]);

  // 3. Global Color Table (768 B)
  pushBytes(palette);

  // 4. NETSCAPE 2.0 Application Extension (nekonečná smyčka)
  pushBytes([
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
    0x03, 0x01, 0x00, 0x00, 0x00,
  ]);

  const pixelCount = width * height;
  const indexed = new Uint8Array(pixelCount);

  for (let f = 0; f < frames.length; f++) {
    const frame = frames[f];
    const rgba = frame.rgba;
    for (let p = 0; p < pixelCount; p++) {
      const o = p * 4;
      indexed[p] = lookup(rgba[o], rgba[o + 1], rgba[o + 2]);
    }

    const delayCs = Math.max(2, Math.min(65535, Math.round(frame.delayCs)));

    // Graphic Control Extension
    pushBytes([
      0x21, 0xf9, 0x04,
      0x04, // disposal = do not dispose
      ...writeUint16LE(delayCs),
      0x00,
      0x00,
    ]);

    // Image Descriptor
    pushBytes([
      0x2c,
      0x00, 0x00,
      0x00, 0x00,
      ...writeUint16LE(width),
      ...writeUint16LE(height),
      0x00,
    ]);

    // LZW Image Data (minCodeSize = 8)
    const minCodeSize = 8;
    pushBytes([minCodeSize]);
    const compressed = lzwEncode(indexed, minCodeSize);

    // Rozdělení na GIF sub-bloky po max 255 B
    let offset = 0;
    while (offset < compressed.length) {
      const blockLen = Math.min(255, compressed.length - offset);
      pushBytes([blockLen]);
      pushBytes(compressed.subarray(offset, offset + blockLen));
      offset += blockLen;
    }
    pushBytes([0x00]); // konec bloku

    onProgress?.(Math.round(((f + 1) / frames.length) * 100));
  }

  // GIF Trailer
  pushBytes([0x3b]);

  return new Blob(chunks as BlobPart[], { type: 'image/gif' });
}
