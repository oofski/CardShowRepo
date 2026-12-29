interface Drawn {
  /** Of the smaller cut. Only for its shape before the styles are there. */
  width: number;
  height: number;
  widths: readonly number[];
  /** Of another cut of it, for windows from 900 pixels on. */
  wideWidths?: readonly number[];
  /** What somebody hears who does not see it. */
  alt: string;
}

/**
 * All pictures of the website, by their place and not by what they show. To put another one there, exchange its files in
 * public/site and its lines here. The files: slab-640.avif in each width, slab-wide-1400.avif for the other cut, and
 * slab-1000.webp in the largest width for browsers without AVIF. site.css has the shape on the page.
 *
 * The cards in them are the founder's own. The number and the bar code on every label are covered, because fakes copy them,
 * and no file says where or when it was made (D47).
 */
const PICTURES = {
  slab: {
    width: 1000,
    height: 1400,
    widths: [640, 1000],
    wideWidths: [1000, 1400],
    alt: 'A Mickey Mantle baseball card from 1952 in a clear, graded case.',
  },
  table: {
    width: 1000,
    height: 1250,
    widths: [640, 1000],
    wideWidths: [1400, 2000],
    alt: 'A booth at a card show with the sign “Table 214” and six graded cards: LeBron James, James Harden, Mickey Mantle, Bryce Young, Rui Hachimura, and a wide one of Kobe Bryant and Michael Jordan.',
  },
  field: {
    width: 1000,
    height: 1250,
    widths: [640, 1000],
    wideWidths: [1000, 1400],
    alt: 'A James Harden basketball card from 2025 in a clear, graded case. Next to it lie cards of Mickey Mantle, LeBron James and Bryce Young.',
  },
  piles: {
    width: 1000,
    height: 667,
    widths: [640, 1000],
    wideWidths: [1000, 1400],
    alt: 'One graded card of Rui Hachimura, a small pile with James Harden on top, and a tall one with LeBron James.',
  },
  sign: {
    width: 1000,
    height: 1000,
    widths: [640, 1000],
    wideWidths: [1400, 2000],
    alt: 'A sign on a table, next to a LeBron James card in a clear, graded case. It has a QR code and says: “Second Row Cards. Scan it to see all my cards.”',
  },
  scan: {
    width: 1100,
    height: 1100,
    widths: [640, 1100],
    alt: 'The label at the top of a graded Mickey Mantle card from 1952, very close.',
  },
  'end-buyers': {
    width: 1200,
    height: 900,
    widths: [640, 1200],
    alt: 'A basketball card of Kobe Bryant and Michael Jordan from 2007 in a clear, graded case, with two signatures and two patches.',
  },
  'end-sellers': {
    width: 1200,
    height: 1300,
    widths: [640, 1200],
    alt: 'A Bryce Young football card from 2023 in a clear, graded case.',
  },
  // Side by side on the page for buyers. That row has a name of its own.
  'tile-1': { width: 600, height: 857, widths: [320, 600], alt: '' },
  'tile-2': { width: 600, height: 857, widths: [320, 600], alt: '' },
  'tile-3': { width: 600, height: 857, widths: [320, 600], alt: '' },
  'tile-4': { width: 600, height: 857, widths: [320, 600], alt: '' },
  'tile-5': { width: 600, height: 857, widths: [320, 600], alt: '' },
  'app-card': {
    width: 780,
    height: 1688,
    widths: [780],
    alt: 'The app: a Bryce Young football card with the grade 10 for $85, with “Table 214” at the Lakeport Card Show and the button “Make offer”.',
  },
  'app-who': {
    width: 780,
    height: 696,
    widths: [780],
    alt: 'The app asks “Who can see it?” with four answers: everyone, at my next show, coming soon, only my shop.',
  },
  'app-offer': {
    width: 780,
    height: 1280,
    widths: [780],
    alt: 'The app: “Marta K. offers $210. You ask $240.” for a James Harden card, with the buttons “Accept $210”, “Other price” and “No thanks”.',
  },
  'app-money': {
    width: 780,
    height: 1020,
    widths: [780],
    alt: 'The app: 9 sales for $486, less what the cards cost, less expenses, is a profit of $69.',
  },
} satisfies Record<string, Drawn>;

type Name = keyof typeof PICTURES;
type ScreenName = Extract<Name, `app-${string}`>;
export type PictureName = Exclude<Name, ScreenName>;

const filesOf = (name: string, widths: readonly number[]) =>
  widths.map((width) => `/site/${name}-${width}.avif ${width}w`).join(', ');

/** What every browser can read, and with it what the picture shows. */
function Plain({ name, isFirst = false }: { name: Name; isFirst?: boolean }) {
  const { width, height, widths, alt }: Drawn = PICTURES[name];
  return (
    <img
      src={`/site/${name}-${widths.at(-1)}.webp`}
      width={width}
      height={height}
      alt={alt}
      {...(isFirst ? { fetchPriority: 'high' } : { loading: 'lazy', decoding: 'async' })}
    />
  );
}

/**
 * A picture in the shape that site.css has for its place, so nothing moves when it arrives. `isFirst`: somebody sees it at
 * once. The others load when somebody comes near them. `sizes` and `wide`: how wide it stands on the page, below 900 pixels
 * and from there on.
 */
export function Picture({
  name,
  isFirst = false,
  sizes = '100vw',
  wide = 'min(56vw, 720px)',
}: {
  name: PictureName;
  isFirst?: boolean;
  sizes?: string;
  wide?: string;
}) {
  const { widths, wideWidths }: Drawn = PICTURES[name];
  const place = name.startsWith('tile-') ? 'tile' : name;
  return (
    <picture className={`pic pic-${place}`}>
      {wideWidths && (
        <source
          media="(min-width: 900px)"
          type="image/avif"
          srcSet={filesOf(`${name}-wide`, wideWidths)}
          sizes={wide}
        />
      )}
      <source
        type="image/avif"
        srcSet={filesOf(name, widths)}
        sizes={wideWidths ? sizes : `(min-width: 900px) ${wide}, ${sizes}`}
      />
      <Plain name={name} isFirst={isFirst} />
    </picture>
  );
}

/** A picture of the app. `isWhole`: all of it, and not one that goes on below. */
export function Screen({ name, isWhole = false }: { name: ScreenName; isWhole?: boolean }) {
  return (
    <div className={isWhole ? 'screen whole' : 'screen'}>
      <picture>
        <source type="image/avif" srcSet={filesOf(name, PICTURES[name].widths)} />
        <Plain name={name} />
      </picture>
    </div>
  );
}
