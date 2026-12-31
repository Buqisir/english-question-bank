import { A4_SIZE, MARK_SHEET_ORIGIN, flattenMarkSheet } from '../../../../shared/vocabulary/flattenMarkSheet.mjs'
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

/** 摆正、去掉阴影的 A4，只留在这台手机上给老师核对。 */
export function cleanMarkSheet({ sheet, canvas }: MarkSheetPhoto, count: number): HTMLCanvasElement {
  const photo = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height)
  const page = flattenMarkSheet(photo, sheet, count)
  const clean = document.createElement('canvas')
  clean.width = page.width
  clean.height = page.height
  clean.getContext('2d')!.putImageData(new ImageData(page.data, page.width, page.height), 0, 0)
  return clean
}

/** 从摆正的纸上剪「英文单词」那一格：spelling 是左边方格的中心，格子在它右边 4 到 47mm。 */
export function cropWrittenWord(clean: HTMLCanvasElement, [x, y]: MarkPoint): string {
  const perMm = clean.width / A4_SIZE[0]
  const crop = document.createElement('canvas')
  crop.width = 344
  crop.height = 120
  crop.getContext('2d')!.drawImage(clean, (MARK_SHEET_ORIGIN[0] + x + 4) * perMm, (MARK_SHEET_ORIGIN[1] + y - 10) * perMm,
    43 * perMm, 15 * perMm, 0, 0, crop.width, crop.height)
  return crop.toDataURL('image/jpeg', 0.7)
}
