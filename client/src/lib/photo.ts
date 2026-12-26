import { ApiError } from './api'
import { t } from './i18n'
import { supabase } from './supabase/client'

/** Draws the picture again at a sensible size. That also drops the location and other details a camera stores in the file. */
async function shrink(file: File, most: number): Promise<Blob> {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const scale = Math.min(1, most / Math.max(image.width, image.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.width * scale))
  canvas.height = Math.max(1, Math.round(image.height * scale))
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  image.close()
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.82))
  if (!blob) throw new Error('no picture')
  return blob
}

export type Bucket = 'trip-photos' | 'avatars' | 'provider-documents'
/** Uploads to the person's own private folder and returns the path to give to our server. */
export async function upload(bucket: Bucket, file: File): Promise<string> {
  let picture: Blob = file
  const paper = bucket === 'provider-documents', pdf = paper && file.type === 'application/pdf'
  if (pdf && file.size > 10 * 1024 * 1024) throw new ApiError(422, 'too_big', t.photo.tooBig)
  if (!pdf) try { picture = await shrink(file, paper ? 2400 : 1600) } catch { throw new ApiError(422, 'bad_photo', t.photo.unreadable) }
  const { data } = await supabase().auth.getSession()
  if (!data.session) throw new ApiError(401, 'not_signed_in', t.errors.signedOut)
  const path = `${data.session.user.id}/${crypto.randomUUID()}.${pdf ? 'pdf' : 'jpg'}`
  const { error } = await supabase().storage.from(bucket).upload(path, picture, { contentType: pdf ? 'application/pdf' : 'image/jpeg' })
  if (error) throw new ApiError(navigator.onLine ? 500 : 0, 'upload_failed', navigator.onLine ? t.photo.failed : t.errors.offline)
  return path
}
