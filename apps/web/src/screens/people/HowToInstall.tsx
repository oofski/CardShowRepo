'use client';
import { useInstall } from '../../offline/install.ts';
import { Button } from '../../parts/Button.tsx';
import { Icon, type IconName } from '../../parts/icons.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import './people.css';

interface HowToInstallProps {
  isOpen: boolean;
  onClose: () => void;
}

const STEPS: Record<'iphone' | 'other', { icon: IconName; text: string }[]> = {
  iphone: [
    { icon: 'share', text: 'Tap Share. In Safari it can be behind the three dots.' },
    { icon: 'plus', text: 'Tap Add to Home Screen.' },
    { icon: 'check', text: 'Leave Open as Web App on, and tap Add.' },
    { icon: 'grid', text: 'Open the app from there and sign in with a code.' },
  ],
  other: [
    { icon: 'more', text: 'Open the menu of your browser.' },
    { icon: 'plus', text: 'Tap Install app, or Add to Home screen.' },
    { icon: 'grid', text: 'Open the app from there.' },
  ],
};

/** How the app gets on the home screen, for browsers that cannot do it themselves. */
export function HowToInstall({ isOpen, onClose }: HowToInstallProps) {
  const install = useInstall();
  const phone = 'phone' in install ? install.phone : 'other';
  return (
    <Sheet title="Put the app on your home screen" isOpen={isOpen} onClose={onClose}>
      {install.state === 'elsewhere' && (
        <p>Open this page in {phone === 'iphone' ? 'Safari' : 'Chrome'} first.</p>
      )}
      <ol className="how stack">
        {STEPS[phone].map(({ icon, text }, index) => (
          <li key={text}>
            <span className="how-icon">
              <Icon name={icon} />
            </span>
            {index + 1}. {text}
          </li>
        ))}
      </ol>
      <Button kind="main" onTap={onClose}>
        All right
      </Button>
    </Sheet>
  );
}
