import { type Known, Site } from './Site.tsx';
import { WaitlistForm } from './WaitlistForm.tsx';

interface WaitlistProps {
  known: Known;
  /** Where the form is sent to. */
  apiUrl: string;
  /** How long we keep an email and a phone number. undefined: the API has never answered this server. */
  keepDays: number | undefined;
}

export function Waitlist({ known, apiUrl, keepDays }: WaitlistProps) {
  const { appName, supportEmail, minimumAge, hasPrivacy } = known;
  return (
    <Site known={known} here="/waitlist">
      <section className="joining">
        <div className="in">
          <WaitlistForm apiUrl={apiUrl} appName={appName} supportEmail={supportEmail}>
            {minimumAge !== undefined && <b>{minimumAge}+ only.</b>} We only email or text you about
            the opening
            {keepDays !== undefined && `, and delete your details after ${keepDays} days`}.
            {hasPrivacy && (
              <>
                {' '}
                <a href="/privacy">What we do with your data</a>
              </>
            )}
          </WaitlistForm>
        </div>
      </section>
    </Site>
  );
}
