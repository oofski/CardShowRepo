import { describeLegal, PresentText } from '../../src/site/LegalPage.tsx';

export const generateMetadata = () => describeLegal('terms');

export default function Terms() {
  return <PresentText kind="terms" />;
}
