import { Suspense } from "react";
import type { Metadata } from "next";
import { I18nProvider } from "@/hooks/useI18n";
import { StudioApp } from "@/components/studio/StudioApp";
import "./studio.css";

export const metadata: Metadata = {
  title: "Flying Free · flying-free",
  description: "A language-driven workbench for interactive pages and video",
};

export default function StudioPage() {
  return (
    <Suspense>
      <I18nProvider>
        <StudioApp />
      </I18nProvider>
    </Suspense>
  );
}
