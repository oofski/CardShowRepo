-- Every file that a row names, below photos/ in the storage (photoKeys() in packages/domain/src/photos.ts).
select id || '/' || rendering || '-' || size || '.webp'
from app.item_photos, unnest(array['large', 'thumbnail']) as size where rendering > 0
union all select id || '/original' from app.item_photos where original_type is not null
union all select id || '/1-' || size || '.webp'
from app.dispute_evidence, unnest(array['large', 'thumbnail']) as size where status = 'ready';
