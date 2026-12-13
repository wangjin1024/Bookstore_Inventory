import { supabase, RECEIPTS_BUCKET } from './supabase'

/** 把图片压缩到长边 1600px 的 JPEG；浏览器无法解码时（如部分 HEIC）原样上传 */
async function compress(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/') || file.size < 400 * 1024) return file
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.82))
    return blob ?? file
  } catch {
    return file
  }
}

/** 上传收款凭据，返回存储路径 <store_id>/<yyyy-mm>/<uuid>.jpg */
export async function uploadReceipt(storeId: string, file: File): Promise<string> {
  const blob = await compress(file)
  const ext = blob.type === 'image/jpeg' ? 'jpg' : (file.name.split('.').pop() || 'jpg').toLowerCase()
  const month = new Date().toISOString().slice(0, 7)
  const path = `${storeId}/${month}/${crypto.randomUUID()}.${ext}`
  const { error } = await supabase.storage
    .from(RECEIPTS_BUCKET)
    .upload(path, blob, { contentType: blob.type || file.type, upsert: false })
  if (error) throw error
  return path
}

export async function signedReceiptUrl(path: string): Promise<string | null> {
  const { data } = await supabase.storage.from(RECEIPTS_BUCKET).createSignedUrl(path, 600)
  return data?.signedUrl ?? null
}
