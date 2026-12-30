'use client';
import { Frame } from '../../parts/Frame.tsx';
import { RELEASES } from '../../releases.ts';
import { useServices } from '../../services.tsx';

const DAY = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

/** The last versions that went online, and what was new in each. */
export default function WhatsNew() {
  const { release } = useServices().app;
  return (
    <Frame title="What's new" back="/account">
      <div className="narrow stack">
        {RELEASES.map(({ version, date, points }, index) => (
          <section key={version} className="panel stack tight">
            <h2>Version {version}</h2>
            <p className="muted">
              {DAY.format(new Date(date))}
              {index === 0 && `, build ${release.slice(0, 7)}`}
            </p>
            <ul className="points">
              {points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Frame>
  );
}
