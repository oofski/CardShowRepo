# Another first picture

A baseball card from 1888 in a case of ours: Jas. H. Fogarty, right fielder, Philadelphia. The photo of the card is from The Metropolitan Museum of Art (public domain, object 410258). No page uses it.

It can take the place of the first picture of the home page:

1. Copy `slab-640.avif`, `slab-1000.avif` and `slab-1000.webp` into `public/site`. No page uses the wide cut.
2. Write "A baseball card from 1888 in a clear case: Jas. H. Fogarty, right fielder, Philadelphia." into the line `slab` of `src/site/Picture.tsx`.
3. The foot (`src/site/Site.tsx`) says that all cards are our own. Add that this one comes from The Metropolitan Museum of Art (public domain), and change `test/site.test.ts`, which holds that sentence and refuses the names of cards that are gone.

The Mickey Mantle card is then still in other pictures: `table`, `field`, `scan`, `tile-1` and `preview.jpg`.
