// Makes the bucket for photos, or gives it our rules again. Safe to repeat.
import { businessConfig, loadConfig } from '@app/config';
import { createSupabaseStorage, PHOTO_BUCKET } from '@app/providers';

const { storage } = loadConfig(process.env);
await createSupabaseStorage({
  ...storage,
  ...PHOTO_BUCKET,
  maxBytes: businessConfig.photos.uploadBytes,
}).prepare();
process.stdout.write('The photo storage is ready.\n');
