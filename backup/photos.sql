-- Every file that a row names: photoKeys() in packages/domain/src/photos.ts.
select 'photos/' || id || '/' || rendering || '-' || size || '.webp'
from app.item_photos, unnest(array['large', 'thumbnail']) as size where rendering > 0
union all select 'photos/' || id || '/original' from app.item_photos where original_type is not null
union all select 'photos/' || id || '/1-' || size || '.webp'
from app.dispute_evidence, unnest(array['large', 'thumbnail']) as size where status = 'ready';
