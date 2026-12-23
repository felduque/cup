import type {Metadata, Viewport} from "next";
import type {ReactNode} from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Commerce Reliability",
  description:
    "A same-origin observability console for scheduled browser journeys, evidence, incidents, and delivery channels.",
  applicationName: "Commerce Reliability",
  robots: {index: false, follow: false},
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    {media: "(prefers-color-scheme: light)", color: "#f4f6fb"},
    {media: "(prefers-color-scheme: dark)", color: "#070b14"},
  ],
};

const preferenceScript = `(function(){try{var t=localStorage.getItem("crp.theme");var d=window.matchMedia("(prefers-color-scheme: dark)").matches;var m=t==="dark"||t!=="light"&&d?"dark":"light";document.documentElement.dataset.theme=m;document.documentElement.style.colorScheme=m;var l=localStorage.getItem("crp.locale");if(l==="es"||l==="en"){document.documentElement.lang=l;}}catch(e){}})();`;

export default function RootLayout({children}: {children: ReactNode}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: static theme bootstrap must run before first paint */}
        <script dangerouslySetInnerHTML={{__html: preferenceScript}} />
      </head>
      <body>{children}</body>
    </html>
  );
}
