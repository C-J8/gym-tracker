import type { Metadata, Viewport } from "next";
import { GymApp } from "@/modules/gym/components/gym-app";
import "@/modules/gym/components/gym.css";

export const metadata: Metadata = {
  title: "Academia",
  description: "Seus treinos, do seu jeito",
  manifest: "/academia/manifest.webmanifest",
  icons: { icon: "/academia/icon-192.png", apple: "/academia/icon-192.png" },
  appleWebApp: {
    capable: true,
    title: "Academia",
    statusBarStyle: "black-translucent",
  },
};
export const viewport: Viewport = {
  themeColor: "#17191f",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function AcademiaPage() {
  return <GymApp hosted={process.env.GYM_PUBLIC_MODE === "true"} />;
}
