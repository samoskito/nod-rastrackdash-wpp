import type { Metadata } from "next";
import type { ReactNode } from "react";
import { BrandFooter } from "../../../../components/brand-footer";
import { getBrandConfig } from "../../../../lib/brand";
import "../../../../styles/public-report.css";

export const metadata: Metadata = {
  title: "Relatório",
  robots: { index: false, follow: false },
  // O token está na URL: nunca vaza pelo cabeçalho Referer.
  referrer: "no-referrer",
};

/**
 * Link público de relatório: layout próprio, sem AppShell e sem sessão. Fora
 * do middleware de login (o matcher dele só lista os prefixos do app).
 */
export default function PublicReportLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <div className="public-report-shell">
      {children}
      <BrandFooter brand={getBrandConfig()} className="content-footer" />
    </div>
  );
}
