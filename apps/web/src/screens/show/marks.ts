import { useOwn } from '../../kept.ts';
import type { Mark, Marks } from './walk.ts';

type Kept = Readonly<Record<string, Marks>>;
const NOTHING: Kept = {};
const NONE: Marks = {};
/** Nobody walks through more than that at the same time. What was before goes when another one begins. */
const SHOWS = 3;

/**
 * What this person has seen at a show and what they got there. It stays on this phone and goes when they sign out: we never
 * hear of it, and it is no purchase (D25).
 */
export function useMarks(showId: string): {
  marks: Marks;
  /** undefined takes it back. */
  setMark: (boothId: string, mark: Mark | undefined) => void;
} {
  const [kept, setKept] = useOwn<Kept>('show-marks', NOTHING);
  const marks = kept[showId] ?? NONE;
  const setMark = (boothId: string, mark: Mark | undefined) => {
    const { [boothId]: _, ...rest } = marks;
    const { [showId]: __, ...others } = kept;
    const recent = Object.entries(others).slice(1 - SHOWS);
    setKept({
      ...Object.fromEntries(recent),
      [showId]: mark === undefined ? rest : { ...rest, [boothId]: mark },
    });
  };
  return { marks, setMark };
}
