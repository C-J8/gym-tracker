import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Academia",
  description: "Seus treinos, do seu jeito",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
