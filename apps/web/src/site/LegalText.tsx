import { BOLD } from '../server/legal.ts';

// A lawyer types a dash, an apostrophe or a bracket right behind an address. Taken along, it would make another host of
// ours. So a host has only what every host has, and one with other letters is no link at all.
const HOST = String.raw`(?:\w+(?:-\w+)*\.)+(?:[a-z]{2,}|[A-Z]{2,})`;
const PATH = String.raw`[/?#][\p{L}\p{N}\w.~:/?#@!$&()+,;=%-]*[\p{L}\p{N}\w~/#@$&+=%-]|/`;
const ADDRESS = String.raw`https://${HOST}(?:${PATH})?|(?<![\p{L}\p{N}\w'’.+-])[\w.+-]+@${HOST}`;
const ADDRESSES = new RegExp(`(${ADDRESS})`, 'u');
/** A link is seen without being bold, and next to words a finger hits it more easily when it is no bold line of its own. */
const BOLD_ADDRESS = new RegExp(String.raw`\*\*(${ADDRESS})\*\*`, 'gu');

interface Block {
  tag: 'h2' | 'h3' | 'ul' | 'p';
  lines: string[];
}
const TAGS: Record<string, Block['tag']> = { '##': 'h2', '###': 'h3', '-': 'ul' };

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let isAfterGap = true;
  for (const line of text.split('\n')) {
    const [, sign = '', words = line] = /^(#{2,3}|-)\s+(.*)$/.exec(line) ?? [];
    const tag = TAGS[sign] ?? 'p';
    const last = blocks.at(-1);
    // Some people leave an empty line between the points of a list. It is one list all the same.
    const goesOn = last?.tag === tag && (tag === 'ul' || (tag === 'p' && !isAfterGap));
    isAfterGap = line.trim() === '';
    if (isAfterGap) continue;
    if (goesOn) last.lines.push(words);
    else blocks.push({ tag, lines: [words] });
  }
  return blocks;
}

/**
 * The text of a lawyer (apps/web/legal/README.md). Only as text, whatever stands in it: headings, lists, bold words and
 * links to an address that is written there are all that it can have. src/server/legal.ts refuses what would look wrong.
 */
export function LegalText({ text }: { text: string }) {
  return blocksOf(text).map(({ tag: Tag, lines }, index) => {
    if (Tag !== 'ul') {
      return (
        <Tag key={index} className={Tag === 'p' ? 'as-typed' : undefined}>
          <Words text={lines.join('\n')} />
        </Tag>
      );
    }
    return (
      <ul key={index} className="site-list">
        {lines.map((line, point) => (
          <li key={point}>
            <Words text={line} />
          </li>
        ))}
      </ul>
    );
  });
}

function Words({ text }: { text: string }) {
  return text
    .replaceAll(BOLD_ADDRESS, '$1')
    .split(BOLD)
    .map((part, index) => {
      if (index % 2 === 0) return <Links key={index} text={part} />;
      return (
        <strong key={index}>
          <Links text={part} />
        </strong>
      );
    });
}

function Links({ text }: { text: string }) {
  const parts = text.split(ADDRESSES);
  // Alone in its line it has to be high enough for a finger.
  const isAlone = parts.length === 3 && parts.at(0) === '' && parts.at(2) === '';
  return parts.map((part, index) => {
    if (index % 2 === 0) return part;
    const href = part.startsWith('https://') ? part : `mailto:${part}`;
    return (
      <a key={part + index} href={href} className={isAlone ? 'out' : undefined}>
        {part}
      </a>
    );
  });
}
