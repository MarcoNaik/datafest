import type { Metadata } from "next";
import { AdminFrame } from "../components/AdminFrame";
import { OnboardingClient } from "../components/OnboardingClient";

export const metadata: Metadata = {
  title: "Setup · DataFest",
  robots: { index: false, follow: false },
};

export default function OnboardingPage() {
  return (
    <AdminFrame layoutVariant="subpage">
      <OnboardingClient />
    </AdminFrame>
  );
}
