import { AwsClient } from 'aws4fetch';
import sharp from 'sharp';
import { db } from './db.ts';
import { errorKind } from './diagnostics.ts';

/** Accept Railway bucket variables directly, or a full bucket URL for path-style S3. */
export function photoStorage() {
  const {
    PHOTO_BUCKET_URL,
    BUCKET,
    ENDPOINT,
    ACCESS_KEY_ID: accessKeyId,
    SECRET_ACCESS_KEY: secretAccessKey,
    REGION: region,
  } = process.env;
  const url = PHOTO_BUCKET_URL || (BUCKET && ENDPOINT && `https://${BUCKET}.${new URL(ENDPOINT).host}`);
  if (!url || !accessKeyId || !secretAccessKey || !region) return null;
  const client = new AwsClient({ accessKeyId, secretAccessKey, region, service: 's3', retries: 1 });
  const path = (key: string) => url.replace(/\/+$/, '') + '/' + key;
  async function write(method: 'PUT' | 'DELETE', key: string, body?: Uint8Array<ArrayBuffer>) {
    const response = await client.fetch(path(key), {
      method,
      body,
      headers: body ? { 'Content-Type': 'image/webp' } : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`Photo storage ${method} failed (${response.status})`);
  }
  return {
    put: (key: string, data: Uint8Array<ArrayBuffer>) => write('PUT', key, data),
    remove: (key: string) => write('DELETE', key),
    async sign(key: string) {
      const request = await client.sign(path(key) + '?X-Amz-Expires=900', { aws: { signQuery: true } });
      return request.url;
    },
  };
}

/** Decode raster inputs only. Re-encoding also strips camera metadata, including location. */
export async function encodePhoto(base64: string) {
  const data = Buffer.from(base64, 'base64');
  const magic = data.subarray(0, 12).toString('hex');
  if (!/^(ffd8ff|89504e470d0a1a0a|52494646.{8}57454250)/.test(magic)) return null;
  return sharp(data, { limitInputPixels: 50_000_000 })
    .autoOrient()
    .resize(2400, 2400, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 88 })
    .toBuffer()
    .catch(() => null);
}

/** Failed deletes stay queued for the next pass. Deleting an absent S3 key is safe. */
export async function cleanPhotos() {
  const storage = photoStorage();
  if (!storage) return;
  const pending = await db
    .selectFrom('photo_cleanup')
    .select('object_key')
    .where('delete_after', '<=', new Date())
    .orderBy('delete_after')
    .limit(50)
    .execute();
  for (const row of pending) {
    try {
      await storage.remove(row.object_key);
    } catch (error) {
      console.error('Photo deletion failed, will retry', errorKind(error));
      await db
        .updateTable('photo_cleanup')
        .set({ delete_after: new Date(Date.now() + 300_000) })
        .where('object_key', '=', row.object_key)
        .execute();
      continue;
    }
    await db.deleteFrom('photo_cleanup').where('object_key', '=', row.object_key).execute();
  }
}
