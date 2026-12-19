/**
 * Photos from a phone camera are 3 to 8 MB. Before uploading one (a bill copy), make it at most 2000 pixels
 * on the long side and save it as JPEG: about 0.5 to 1.5 MB, still sharp enough to read every line of a bill.
 * Anything that is not a photo (a PDF), or is already small, is sent as it is.
 */
const MAX_SIDE = 2000
const SMALL_ENOUGH = 1.5 * 1024 * 1024

export async function shrinkPhoto(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.size <= SMALL_ENOUGH) return file
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.82))
    if (!blob || blob.size >= file.size) return file
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' })
  } catch {
    return file // an image the phone cannot read here: let the server decide
  }
}
