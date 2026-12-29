import { Picture } from './Picture.tsx';
import { type Known, Site } from './Site.tsx';
import { WaitlistForm } from './WaitlistForm.tsx';

interface WaitlistProps {
  known: Known;
  /** Where the form is sent to. */
  apiUrl: string;
  /** How long we keep an email. undefined: the API has never answered this server. */
  keepDays: number | undefined;
}

export function Waitlist({ known, apiUrl, keepDays }: WaitlistProps) {
  const { appName, supportEmail, minimumAge, hasPrivacy } = known;
  return (
    <Site known={known} here="/waitlist">
      <section className="case beside form">
        <div className="in">
          <div>
            <WaitlistForm apiUrl={apiUrl} appName={appName} supportEmail={supportEmail} />
            <div className="join-notes">
              <p>
                We keep your email, what you do, and the city or show if you type one. We use them
                to tell you when {appName} opens, and to see where people want it.
              </p>
              <p>
                {keepDays === undefined
                  ? 'To leave the list, write to '
                  : `We take you off the list after ${keepDays} days. To leave earlier, write to `}
                <a href={`mailto:${supportEmail}`}>{supportEmail}</a> from the same address.
              </p>
              {minimumAge !== undefined && <p>You have to be {minimumAge} or older.</p>}
              {hasPrivacy && (
                <p>
                  <a className="out" href="/privacy">
                    What we do with your data
                  </a>
                </p>
              )}
            </div>
          </div>
          <Picture name="end-buyers" />
        </div>
      </section>
    </Site>
  );
}
