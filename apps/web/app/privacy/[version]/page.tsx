import { describeLegal, OneText } from '../../../src/site/LegalPage.tsx';

interface Props {
  params: Promise<{ version: string }>;
}

export const generateMetadata = async ({ params }: Props) =>
  describeLegal('privacy', (await params).version);

export default async function OldOrNewPrivacy({ params }: Props) {
  return <OneText kind="privacy" version={(await params).version} />;
}
