import type { Metadata } from "next";
import { OAuthConsentClient } from "../../components/OAuthConsentClient";

export const metadata: Metadata = {
  title: "Authorize Application · DataFest",
  robots: { index: false, follow: false },
};

export default async function OAuthAuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolved = await searchParams;
  return <OAuthConsentClient searchParams={resolved} />;
}
