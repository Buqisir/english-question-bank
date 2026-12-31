import { readMarkSheet, type MarkPoint } from '../../../../shared/vocabulary/markSheet.mjs'

/** 照片只在手机上处理：读完勾就丢，留下的只有写错的那几格小图。 */
const PHOTO_MAX_SIDE = 2000

export type MarkSheetPhoto = {
  sheet: NonNullable<ReturnType<typeof readMarkSheet>>
  canvas: HTMLCanvasElement
}

export async function readMarkSheetPhoto(file: Blob, count: number): Promise<MarkSheetPhoto | null> {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(image.naturalWidth * scale)
    canvas.height = Math.round(image.naturalHeight * scale)
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
    const gray = new Uint8Array(canvas.width * canvas.height)
    for (let index = 0; index < gray.length; index += 1) {
      gray[index] = (data[index * 4] * 77 + data[index * 4 + 1] * 150 + data[index * 4 + 2] * 29) >> 8
    }
    const sheet = readMarkSheet({ gray, width: canvas.width, height: canvas.height }, count)
    return sheet && { sheet, canvas }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** 把「英文单词」那一格摆正剪下来：spelling 是左边方格的中心，格子在它右边 4 到 47mm。 */
export function cropWrittenWord({ sheet, canvas }: MarkSheetPhoto, [x, y]: MarkPoint): string {
  const [width, height] = [344, 120]
  const source = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height)
  const crop = document.createElement('canvas')
  crop.width = width
  crop.height = height
  const context = crop.getContext('2d')!
  const pixels = context.createImageData(width, height)
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const [px, py] = sheet.project([x + 4 + column / 8, y - 10 + row / 8]).map(Math.round)
      const from = (py * source.width + px) * 4
      const inside = px >= 0 && py >= 0 && px < source.width && py < source.height
      pixels.data.set(inside ? source.data.subarray(from, from + 4) : [255, 255, 255, 255], (row * width + column) * 4)
    }
  }
  context.putImageData(pixels, 0, 0)
  return crop.toDataURL('image/jpeg', 0.7)
}
