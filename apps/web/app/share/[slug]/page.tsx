import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicShareClient } from "../../components/PublicShareClient";

export const metadata: Metadata = {
  title: "Shared Analytics · DataFest",
  robots: { index: false, follow: false },
};

export default async function PublicSharePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  let decoded: string;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    notFound();
  }

  return <PublicShareClient slug={decoded} />;
}
