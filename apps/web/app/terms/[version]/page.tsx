import { describeLegal, OneText } from '../../../src/site/LegalPage.tsx';

interface Props {
  params: Promise<{ version: string }>;
}

export const generateMetadata = async ({ params }: Props) =>
  describeLegal('terms', (await params).version);

export default async function OldOrNewTerms({ params }: Props) {
  return <OneText kind="terms" version={(await params).version} />;
}
