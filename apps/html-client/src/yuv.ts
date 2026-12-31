const TABLE_SIZE = 2048;
const Y_OFFSETS = 326 + 512;
const LUMA_SCALE = Math.floor((65536 * 255) / 219);

function scaledChroma(coefficient: number): number {
  return Math.trunc((coefficient * 65536 + 0x8000) / LUMA_SCALE);
}

const CRV = scaledChroma(104597);
const CBU = scaledChroma(132201);
const CGU = scaledChroma(-25675);
const CGV = scaledChroma(-53279);

function buildYTable(): Uint8Array {
  const table = new Uint8Array(TABLE_SIZE);
  let luma = -(384 << 16) - 512 * LUMA_SCALE - (16 << 16);
  for (let index = 0; index < TABLE_SIZE; index += 1) {
    const value = (luma + 0x8000) >> 16;
    table[index] = value < 0 ? 0 : value > 255 ? 255 : value;
    luma += LUMA_SCALE;
  }
  return table;
}

const Y_TABLE = buildYTable();
const OFFSET_BU = new Int16Array(256);
const OFFSET_RV = new Int16Array(256);
const OFFSET_GU = new Int16Array(256);
const OFFSET_GV = new Int16Array(256);

for (let value = 0; value < 256; value += 1) {
  OFFSET_BU[value] = -(CBU >> 9) + ((value * CBU) >> 16);
  OFFSET_RV[value] = -(CRV >> 9) + ((value * CRV) >> 16);
  OFFSET_GU[value] = -(CGU >> 9) + ((value * CGU) >> 16);
  OFFSET_GV[value] = -(CGV >> 9) + ((value * CGV) >> 16);
}

export function i420ToBgr(
  native: Uint8Array,
  width: number,
  height: number,
  output: Uint8Array,
): void {
  const chromaWidth = width >> 1;
  const chromaHeight = height >> 1;
  const uOffset = width * height;
  const vOffset = uOffset + chromaWidth * chromaHeight;
  let target = 0;

  for (let row = 0; row < height; row += 1) {
    const yRow = row * width;
    const uvRow = (row >> 1) * chromaWidth;
    for (let column = 0; column < width; column += 1) {
      const y = native[yRow + column];
      const uvIndex = uvRow + (column >> 1);
      const u = native[uOffset + uvIndex];
      const v = native[vOffset + uvIndex];
      const base = Y_OFFSETS + y;
      output[target] = Y_TABLE[base + OFFSET_BU[u]];
      output[target + 1] = Y_TABLE[base + OFFSET_GU[u] + OFFSET_GV[v]];
      output[target + 2] = Y_TABLE[base + OFFSET_RV[v]];
      target += 3;
    }
  }
}
