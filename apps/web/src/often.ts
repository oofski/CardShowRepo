/**
 * What the first page needs, and most screens too. In the file of the app itself a phone gets it once. Otherwise the build copies
 * each of these into up to 26 files, because they are too small for one of their own, and the app loads all screens (D46).
 */
import './api/use-send.ts';
import './parts/Badge.tsx';
import './parts/Chips.tsx';
import './parts/Choice.tsx';
import './parts/Field.tsx';
import './parts/More.tsx';
import './parts/Picture.tsx';
import './parts/Price.tsx';
import './parts/SearchField.tsx';
import './screens/browse/filters.ts';
import './screens/browse/the-show.ts';
import './text/card-name.ts';
import './text/money.ts';
import './text/place.ts';
