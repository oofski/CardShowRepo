import type { AdminCase, ListingPage } from '../../api/schema.ts';
import { Badge } from '../../parts/Badge.tsx';
import { Link } from '../../router.tsx';
import { cardName, gradeText } from '../../text/card-name.ts';
import { priceText } from '../../text/money.ts';
import { timeText } from '../../text/times.ts';
import { DECIDED, REASON_NAMES } from './words.ts';

type OneReport = AdminCase['reports'][number];

interface ReportListProps {
  reports: readonly OneReport[];
  subject: AdminCase['subject'];
}

/** What people wrote, and what they saw when they did. */
export function ReportList({ reports, subject }: ReportListProps) {
  return (
    <section className="stack tight">
      <h2>{reports.length === 1 ? 'One report' : `${reports.length} reports`}</h2>
      <ul className="stack tight">
        {reports.map((report) => (
          <li key={report.id} className="panel stack tight">
            <p>
              <b>{REASON_NAMES[report.reason]}</b>{' '}
              {report.decision && <Badge>{DECIDED[report.decision]}</Badge>}
            </p>
            {report.note !== null && <p className="admin-typed">{report.note}</p>}
            <Seen report={report} subject={subject} />
            <p className="muted">
              {report.reporter === null ? 'Our own check' : reporterText(report.reporter)},{' '}
              {timeText(report.createdAt)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Several reports about one seller are often from a rival, so it helps to know how often somebody was right. */
function reporterText({
  displayName,
  handle,
  decided,
  upheld,
}: NonNullable<OneReport['reporter']>): string {
  const before = decided === 0 ? 'the first report' : `right in ${upheld} of ${decided} before`;
  return `${displayName} @${handle}, ${before}`;
}

function Seen({ report: { listing }, subject }: { report: OneReport; subject: string }) {
  if (listing === null) return null;
  const { otherItemId } = listing;
  if (typeof otherItemId === 'string') {
    return (
      <p>
        <Link className="button quiet" href={`/admin/items/${otherItemId}`}>
          Open the other card
        </Link>
      </p>
    );
  }
  if (subject !== 'item') return null; // a name or stars, which stand above as they are now
  // Our API has saved it in the form that GET /listings/{itemId} had on that day.
  const seen = listing as Partial<ListingPage>;
  const { line1, line2, line3 } = cardName(seen);
  const price = seen.price && priceText(seen.price);
  return (
    <p>
      <span className="muted">They saw: </span>
      {[line1, line2, line3, gradeText(seen.slab), price].filter(Boolean).join(' · ')}
    </p>
  );
}
