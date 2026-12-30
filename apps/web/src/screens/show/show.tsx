'use client';
import '../browse/browse.css';
import './show.css';

import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import type { Show } from '../../api/schema.ts';
import { type Asked, type AskedList, useAnswer } from '../../api/use-answer.ts';
import { later } from '../../later.ts';
import { mustShare } from '../../must-share.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import {
  findFocus,
  Frame,
  LookUp,
  PersonIcons,
  readSearch,
  useIsWide,
} from '../../parts/Frame.tsx';
import { Heart } from '../../parts/Heart.tsx';
import { Loaded, Loading } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { NotHere } from '../../parts/NotHere.tsx';
import { Note } from '../../parts/Note.tsx';
import { PhoneTop } from '../../parts/PhoneTop.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { useWho } from '../../person.tsx';
import {
  BOOTH_FIELD,
  CARD_FIELD,
  FIND_HERE,
  NextDay,
  NoList,
  ShowRows,
  ShowTitle,
  WhichShow,
} from '../../public/ShowParts.tsx';
import { cameBack, go, Link } from '../../router.tsx';
import { run } from '../../run.ts';
import { addressWith } from '../browse/filters.ts';
import { findBooths } from '../browse/find-table.ts';
import { ShowHead } from '../browse/ShowHead.tsx';
import { useAtShow, useChosenShow, useShows } from '../browse/the-show.ts';
import { useReadNews } from '../browse/use-read-news.ts';
import { AnswerSheets, type Opened } from '../deals/AnswerSheets.tsx';
import { Problems } from '../home/Problems.tsx';
import { pickShow } from '../home/show-now.ts';
import { BoothRows } from './BoothRows.tsx';
import { calendarFile, calendarName } from './calendar.ts';
import { FindDock, type Typed } from './FindDock.tsx';
import { Finder } from './Finder.tsx';
import { useMinute } from './use-minute.ts';
import { useWalk, type Walk } from './use-walk.ts';
import type { Booth } from './walk.ts';
import { WalkList } from './WalkList.tsx';

/**
 * The show. While it is on it is a walk: the next booth with its card, the others in their order, and at the thumb the ways to
 * find one. Before that it says when and where, and who comes. Without an id it is the show where this phone is, the only one
 * that is on, or the next one.
 */
export default function ShowScreen({ id }: { id: string }) {
  const { list, shows } = useShows();
  const [chosen, choose] = useChosenShow();
  const listed = shows.find((show) => show.id === id);
  // Those that are over are not in the list. Nor does one show wait for a list of all.
  const one = useAnswer(
    'GET /v1/shows/{showId}',
    id === '' || listed ? 'skip' : { path: { showId: id } },
  );
  const picked = id === '' ? pickShow(shows, chosen) : undefined;
  // Better one that is cancelled than none.
  const show = picked
    ? (picked.show ?? (picked.several > 0 ? undefined : shows[0]))
    : (listed ?? one.data);
  useAtShow(id !== '' && show?.isOn ? id : undefined);
  // On the page of the web server, before this app was there.
  const [drawn, setDrawn] = useState(readDrawn);

  if (id !== '' && (one.error?.status === 404 || one.error?.status === 400)) {
    return (
      <Frame title="Show" back="/shows">
        <NotHere text="We do not find this show.">
          <Button kind="second" href="/shows">
            All shows
          </Button>
        </NotHere>
      </Frame>
    );
  }
  if (show !== undefined) {
    return <OneShow key={show.id} {...{ show, list, shows, drawn }} isAlone={id !== ''} />;
  }
  const isSeveral = picked !== undefined && picked.several > 0;
  const by = id === '' ? list : (one as Asked<unknown>);
  if (!isSeveral && drawn.isOn && by.data === undefined && by.error === null) {
    return (
      <Outside isAlone={id !== ''}>
        <div className="show finding">
          <h1 className="sr">Show</h1>
          {/* Somebody types already, and the app still asks for the show. The field stays, or a digit would get lost. */}
          <FindDock
            showId={id}
            typed={drawn}
            onTyped={(change) => setDrawn((present) => ({ ...present, ...change }))}
          />
        </div>
      </Outside>
    );
  }
  return (
    <Outside isAlone={id !== ''}>
      {isSeveral ? (
        <div className="show">
          <CardSearch />
          <Several shows={shows} onChoose={choose} />
        </div>
      ) : (
        <>
          <h1 className="sr" tabIndex={-1}>
            Show
          </h1>
          <Loaded by={by}>{() => <Empty text="No show is planned yet." />}</Loaded>
        </>
      )}
    </Outside>
  );
}

/** As long as no show is chosen. */
function Outside({ isAlone, children }: { isAlone: boolean; children: ReactNode }) {
  return (
    <Frame title="Show" hasOwnTitle {...useTop(isAlone)}>
      {children}
    </Frame>
  );
}

/** What a phone has above the page. `isAlone`: it has an address of its own, so there is a way back. */
function useTop(isAlone: boolean) {
  const isWide = useIsWide();
  if (isWide) return {};
  return {
    ...(isAlone && { back: '/shows' }),
    top: <PhoneTop hasSide={!isAlone} />,
    icons: <PersonIcons hasSide={false} />,
  };
}

function Several({ shows, onChoose }: { shows: readonly Show[]; onChoose: (id: string) => void }) {
  const now = useMinute();
  const on = shows.filter(({ isOn, isCancelled }) => isOn && !isCancelled);
  const rest = shows.filter((show) => !on.includes(show));
  return (
    <>
      <WhichShow shows={on} now={now} a={Link} onChoose={onChoose} />
      {rest.length > 0 && (
        <section className="show-others">
          <h2>After that</h2>
          <ShowRows shows={rest} now={now} a={Link} />
        </section>
      )}
    </>
  );
}

/** The search for cards on a phone, as on Home. While a show is on the dock is in its place. */
function CardSearch() {
  const isWide = useIsWide();
  // What somebody has typed before the app was there.
  const [first] = useState(() => readField(CARD_FIELD));
  if (isWide) return null;
  return (
    <SearchField
      label="Search cards"
      placeholder="Player, set or number"
      value={first}
      onSearch={(q) => q !== '' && go(addressWith('/cards', { q }))}
    >
      <LookUp />
    </SearchField>
  );
}

const readField = (id: string): string =>
  document.querySelector<HTMLInputElement>(`#${id}`)?.value ?? '';

/** What was typed last to find a booth, by show. For whoever comes back from one booth to look at the next. */
const lastTyped = new Map<string, Typed>();
/** What stands in the field that the web server has drawn, and whether somebody types there. */
function readDrawn(): Typed {
  const text = readField(BOOTH_FIELD);
  const isOn = text !== '' || document.activeElement?.id === BOOTH_FIELD;
  return { text, hasLetters: false, isOn };
}

function useTyped(showId: string, drawn: Typed) {
  const [typed, setTyped] = useState((cameBack() && lastTyped.get(showId)) || drawn);
  useEffect(() => {
    lastTyped.set(showId, typed);
  }, [showId, typed]);
  return [
    typed,
    (change: Partial<Typed>) => setTyped((present) => ({ ...present, ...change })),
  ] as const;
}

/** The page begins at its top when something is typed, and goes back to where it was after that. */
function usePlace(isFinding: boolean): void {
  const place = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (isFinding) {
      place.current = scrollY;
      scrollTo(0, 0);
    } else if (place.current !== undefined) {
      scrollTo(0, place.current);
      place.current = undefined;
    }
  }, [isFinding]);
}

interface OneShowProps {
  show: Show;
  drawn: Typed;
  isAlone: boolean;
  list: AskedList<unknown>;
  shows: readonly Show[];
}

function OneShow({ show, drawn, isAlone, list, shows }: OneShowProps) {
  const { id, isOn, isOver, isCancelled } = show;
  const isWide = useIsWide();
  const now = useMinute();
  const isPresent = isOn && !isOver && !isCancelled;
  const isClosed = isOver || isCancelled;
  const booths = useAnswer(
    'GET /v1/shows/{showId}/booths',
    isClosed ? 'skip' : { path: { showId: id } },
  );
  const walk = useWalk(show, booths.data?.booths, now);
  const [typed, onTyped] = useTyped(id, drawn);
  // Of the walk and of a booth that is found: one that is open stays when the list below it changes.
  const [opened, setOpened] = useState<Opened>();
  useReadNews(id);
  // What waits has the shows for the menu.
  useNewDay(show, () => {
    list.reload();
    walk.reload();
  });
  useLayoutEffect(findFocus); // a booth goes to the end of the list, and its button with it

  // On a computer the search above the page has it, and somebody can have typed there before this page was ready.
  useLayoutEffect(() => {
    if (isPresent && isWide) onTyped({ text: readSearch()?.value ?? '' });
    // oxlint-disable-next-line react/exhaustive-deps -- only when the search begins to be about this show
  }, [isPresent, isWide]);
  const isFinding = isPresent && (isWide ? typed.text.trim() !== '' : typed.isOn);
  usePlace(isFinding);

  const cardsHref = (q?: string) => addressWith('/cards', { q, showId: id });
  /** One booth has exactly this number, so that is the page. All else can only be a card. */
  const onEnter = (text: string) => {
    if (text === '') return go(cardsHref());
    const { exact } = findBooths(booths.data?.booths ?? [], text);
    go(exact.length === 1 ? `/booths/${exact[0]?.id}` : cardsHref(text));
  };
  const find = {
    ...FIND_HERE,
    text: typed.text,
    onText: (text: string) => onTyped({ text }),
    onEnter,
  };
  const heart = <Heart target={{ showId: id }} name={show.name} isInTop />;
  const stops = walk.stops;
  const hasList = stops !== undefined && stops.open.length + stops.done.length > 0;
  const state = isFinding
    ? 'finding'
    : isPresent
      ? stops?.open.length || walk.isLoading
        ? 'on'
        : 'on plain'
      : isClosed
        ? 'closed'
        : 'coming';
  return (
    <Frame title="Show" hasOwnTitle {...useTop(isAlone)} {...(isPresent && { find })}>
      <div className={`show ${state}`}>
        {isFinding ? (
          <>
            <Finder
              text={typed.text}
              asked={booths}
              walk={walk}
              cardsHref={cardsHref(typed.text.trim())}
              onOpen={setOpened}
            />
            {walk.isPartial && <Missing walk={walk} />}
          </>
        ) : (
          <>
            {!isPresent && <CardSearch />}
            {isPresent || isClosed ? (
              <ShowTitle show={show} now={now} heart={heart}>
                <Missing walk={walk} />
                {isClosed && <ShowHead show={show} />}
                {isPresent && stops && !hasList && !walk.isPartial && <NothingHere />}
              </ShowTitle>
            ) : (
              <NextDay
                show={show}
                now={now}
                heart={heart}
                appUrl={location.origin}
                onRemind={(event) => {
                  const file = new File(
                    [calendarFile(show, location.origin, now)],
                    calendarName(show),
                    {
                      type: 'text/calendar',
                    },
                  );
                  if (!mustShare(file)) return; // the link has the same file
                  event.preventDefault();
                  // Whoever closes the list of apps has changed their mind.
                  run(() => navigator.share({ files: [file] }).catch(() => {}));
                }}
              />
            )}
            {isPresent && walk.isLoading && (
              <div className="show-now">
                <Loading shapes="page" onAgain={walk.reload} />
              </div>
            )}
            {hasList && isPresent && <WalkList walk={walk} stops={stops} onOpen={setOpened} />}
            {!isClosed && <AllBooths show={show} asked={booths} isPresent={isPresent} />}
            {!isPresent && (hasList || walk.asked.some(({ error }) => error !== null)) && (
              <div className="show-list">
                <Missing walk={walk} />
                {hasList && <WalkList walk={walk} stops={stops} isPlan onOpen={setOpened} />}
              </div>
            )}
            {!isPresent && !isClosed && stops && !hasList && <NothingHere isPlan />}
            {!isClosed && <Stranger next={isAlone ? `/shows/${id}` : '/shows'} />}
            {isPresent && (
              <section className="show-facts">
                <h2>When and where</h2>
                <ShowHead show={show} />
              </section>
            )}
            <Others show={show} list={list} shows={shows} now={now} />
          </>
        )}
        {isPresent && <FindDock showId={id} typed={typed} onTyped={onTyped} onEnter={onEnter} />}
      </div>
      <AnswerSheets open={opened} offers={walk.offers} onOpen={setOpened} onEnd={walk.reload} />
    </Frame>
  );
}

/** What did not come. A list without their offers looks whole, so it has to say what can be wrong in it. */
function Missing({ walk: { isPartial, asked, reload } }: { walk: Walk }) {
  if (!isPartial) return <Problems all={asked} />;
  return (
    <Note
      kind="bad"
      text="Your offers did not load, so prices can be different."
      action={{ label: 'Try again', onTap: reload }}
    />
  );
}

/** Only how many there are. Not the question of the want list itself: the library keeps that one as pages. */
const HOW_MANY = { query: { limit: 1 } };
const useWantSheet = later(() => import('../browse/WantSheet.tsx'));

/** Nothing of their list is at this show. Whoever has no list yet reads how to begin one. */
function NothingHere({ isPlan = false }: { isPlan?: boolean }) {
  const follows = useAnswer('GET /v1/follows/ids', {});
  const isWatching = follows.data?.follows.some(({ itemId }) => itemId !== null);
  const wants = useAnswer('GET /v1/wants', isWatching === false ? HOW_MANY : 'skip');
  const [isWanting, setWanting] = useState(false);
  const part = useWantSheet(isWanting);
  if (isWatching === false && wants.data?.count === 0) {
    return (
      <div className={isPlan ? 'show-start show-before' : 'show-start'}>
        <p>Tap a heart on a card to see its booth here.</p>
        <div className="show-line-below">
          <span>Looking for one card?</span>
          <Button onTap={() => setWanting(true)}>Tell us which one</Button>
        </div>
        {part && <part.WantSheet isOpen={isWanting} onClose={() => setWanting(false)} />}
      </div>
    );
  }
  const isKnown =
    isWatching === true ||
    wants.data !== undefined ||
    [follows, wants].some(({ error }) => error !== null);
  // Before the show only who comes is there, and nobody has asked for the list.
  return isKnown && !isPlan ? (
    <p className="show-nothing">Nothing from your list is here.</p>
  ) : null;
}

function Stranger({ next }: { next: string }) {
  const { state } = useWho();
  if (state !== 'nobody' && state !== 'no_account') return null;
  return <NoList next={next} a={Link} />;
}

/** The door has opened, or the show is over: what the API has said about it before is not true any more. */
function useNewDay({ isOn, isOver, startsAt, endsAt }: Show, reload: () => void): void {
  const now = useMinute();
  const isOther = isOn ? now >= Date.parse(endsAt) : !isOver && now >= Date.parse(startsAt);
  const look = useEffectEvent(reload);
  useEffect(() => {
    if (isOther) look(); // once, also when the API needs a moment longer
  }, [isOther]);
}

function AllBooths({
  show,
  asked,
  isPresent,
}: {
  show: Show;
  asked: Asked<{ booths: Booth[] }>;
  isPresent: boolean;
}) {
  const count = asked.data?.booths.length ?? show.boothCount;
  return (
    // Who stands where is no text for a search engine.
    <section className="show-all" data-nosnippet="">
      <div className="show-part">
        <h2>{isPresent ? 'All booths' : 'Who’s coming'}</h2>
        {count > 0 && (
          <Link className="button quiet" href={addressWith('/cards', { showId: show.id })}>
            <span>See all cards</span>
          </Link>
        )}
      </div>
      {/* The show has said so already, and nobody has to wait for an empty list. */}
      {count === 0 && asked.error === null ? (
        <p className="muted">No seller has added a booth yet.</p>
      ) : (
        <Loaded by={asked}>{({ booths }) => <BoothRows booths={booths} />}</Loaded>
      )}
    </section>
  );
}

function Others({
  show,
  list,
  shows,
  now,
}: Pick<OneShowProps, 'show' | 'list' | 'shows'> & { now: number }) {
  const others = shows.filter(({ id }) => id !== show.id);
  if (others.length === 0 && !list.hasMore) return null;
  const isAfter = others.every(({ startsAt }) => startsAt >= show.startsAt);
  return (
    <section className="show-others">
      <h2>{isAfter && !show.isOver ? 'After that' : 'Other shows'}</h2>
      <ShowRows shows={others} now={now} a={Link} />
      <More list={list} />
    </section>
  );
}
