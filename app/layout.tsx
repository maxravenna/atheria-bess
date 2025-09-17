import "./globals.css";
import Header from "@/components/Header";

export const metadata = { title: "Atheria BESS Sizer" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="it">
      <body className="text-slate-800 bg-white">
        <Header />
        {children}
      </body>
    </html>
  );
}
