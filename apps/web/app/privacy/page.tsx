import { describeLegal, PresentText } from '../../src/site/LegalPage.tsx';

export const generateMetadata = () => describeLegal('privacy');

export default function Privacy() {
  return <PresentText kind="privacy" />;
}
