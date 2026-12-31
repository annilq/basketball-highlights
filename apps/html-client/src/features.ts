const TILE_W = 144;
const TILE_H = 140;

type Cv = any;
type Mat = any;

export function extractFeatures(
  cv: Cv,
  img: Mat,
  ref: Mat,
  before: Mat,
): number[] {
  const diff = new cv.Mat();
  const moved = new cv.Mat();
  const motion = new cv.Mat();
  const warmInput = new cv.Mat(TILE_H, TILE_W, cv.CV_8UC1);
  const ball = new cv.Mat();

  try {
    cv.absdiff(img, ref, diff);
    cv.cvtColor(diff, moved, cv.COLOR_BGR2GRAY);

    const imgData = img.data as Uint8Array;
    const movedData = moved.data as Uint8Array;
    const warmData = warmInput.data as Uint8Array;
    for (let pixel = 0; pixel < TILE_W * TILE_H; pixel += 1) {
      const offset = pixel * 3;
      const b = imgData[offset];
      const g = imgData[offset + 1];
      const r = imgData[offset + 2];
      warmData[pixel] =
        r > g + 10 &&
        r > b + 14 &&
        g > b - 16 &&
        g > 22 &&
        movedData[pixel] > 18
          ? 1
          : 0;
    }

    cv.boxFilter(
      warmInput,
      ball,
      cv.CV_16U,
      new cv.Size(9, 9),
      new cv.Point(-1, -1),
      false,
      cv.BORDER_DEFAULT,
    );
    const ballBytes = ball.data as Uint8Array;
    const ballValues = new Uint16Array(
      ballBytes.buffer,
      ballBytes.byteOffset,
      TILE_W * TILE_H,
    );

    const peak = (
      x: number,
      y: number,
      dx: number,
      dy: number,
    ): [number, number, number] => {
      const rowStart = y + 84;
      const rowEnd = y + dy + 84;
      const columnStart = x + 72;
      const columnEnd = x + dx + 72;
      let best = -1;
      let u = 0;
      let v = 0;
      for (let row = rowStart; row < rowEnd; row += 1) {
        const base = row * TILE_W;
        for (let column = columnStart; column < columnEnd; column += 1) {
          const value = ballValues[base + column];
          if (value > best) {
            best = value;
            u = column - columnStart;
            v = row - rowStart;
          }
        }
      }
      return [x + u, y + v, best];
    };

    cv.absdiff(img, before, motion);
    const motionData = motion.data as Uint8Array;
    let netSum = 0;
    for (let row = 88; row < 107; row += 1) {
      for (let column = 61; column < 83; column += 1) {
        const offset = (row * TILE_W + column) * 3;
        netSum +=
          motionData[offset] + motionData[offset + 1] + motionData[offset + 2];
      }
    }
    const net = netSum / (19 * 22 * 3);

    let rimSum = 0;
    for (let row = 75; row < 87; row += 1) {
      for (let column = 60; column < 84; column += 1) {
        const offset = (row * TILE_W + column) * 3;
        rimSum +=
          motionData[offset] + motionData[offset + 1] + motionData[offset + 2];
      }
    }
    const rim = rimSum / (12 * 24 * 3);

    return [
      ...peak(-58, -67, 116, 63),
      ...peak(-60, 5, 120, 43),
      net,
      rim,
      peak(-13, 6, 26, 20)[2],
    ];
  } finally {
    diff.delete();
    moved.delete();
    motion.delete();
    warmInput.delete();
    ball.delete();
  }
}
