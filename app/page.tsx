import Link from "next/link";
export default function Home(){
  return (<main className="min-h-screen grid place-items-center p-6">
    <div className="max-w-xl text-center space-y-4">
      <h1 className="text-3xl font-semibold">Atheria BESS Sizer</h1>
      <p className="text-slate-600">Carica profili e ottieni la dimensione ottimale del BESS.</p>
      <Link href="/sizer" className="inline-block px-4 py-2 rounded-xl border">Apri il tool</Link>
      <p className="text-xs text-slate-500">I CSV restano nel tuo browser.</p>
    </div></main>);
}
