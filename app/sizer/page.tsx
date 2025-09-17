"use client";
import React, { useMemo, useState } from "react";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import jsPDF from "jspdf";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { AlertCircle, Upload, Calculator, Info, RefreshCcw, FileDown, FileText } from "lucide-react";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";

/**
 * BESS Sizer — single‑file React tool (v2)
 * Novità: upload prezzi orari (PUN), F1/F2/F3 Italia, demand charge, limiti di rete, degrado & O&M,
 * export Excel e one‑pager PDF.
 *
 * Dati attesi:
 *  - CSV profili: timestamp, load_kWh, pv_kWh (passo costante; tipicamente orario)
 *  - (Opzionale) CSV prezzi: timestamp, price_eur_kWh  (stessa cadenza del profilo)
 */

// Helpers
function parseNumber(v: any, fallback = 0) {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = Number(v.replace(",", "."));
    return isFinite(n) ? n : fallback;
  }
  return fallback;
}

function annualize(capex: number, years: number, discount: number) {
  const r = discount;
  const n = years;
  if (r === 0) return capex / n;
  const crf = (r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
  return capex * crf;
}

function computeIRR(cashflows: number[]) {
  let low = -0.99, high = 1.0;
  for (let i = 0; i < 80; i++) {
    const mid = (low + high) / 2;
    const npv = cashflows.reduce((acc, cf, t) => acc + cf / Math.pow(1 + mid, t), 0);
    if (npv > 0) low = mid; else high = mid;
  }
  return (low + high) / 2;
}

// F1/F2/F3 mapping (semplificata, Italia, senza festività):
function itaBandForDate(idxHour: number, stepHours: number) {
  const stepsPerDay = Math.round(24 / stepHours);
  const dayIdx = Math.floor(idxHour / stepsPerDay);
  const hourInDay = idxHour % stepsPerDay;
  const hour = Math.round(hourInDay * stepHours);
  const dow = dayIdx % 7; // 0 lunedì ... 6 domenica (approssimazione)
  // F3: 23–7 e domenica tutto il giorno
  const isSunday = dow === 6;
  if (isSunday) return "F3";
  if (hour < 7 || hour >= 23) return "F3";
  // F1: 8–19 lun-ven
  if (dow <= 4 && hour >= 8 && hour < 19) return "F1";
  // F2: il resto (7–8 e 19–23 lun-ven; 7–23 sabato)
  return "F2";
}

// Dispatch con limiti di rete (import/export) e tracciamento di curtailment
function simulateDispatch(
  series: { load: number; pv: number }[],
  cap_kWh: number,
  pwr_kW: number,
  roundtripEff: number,
  stepHours: number,
  gridImportLimitKW: number | null,
  gridExportLimitKW: number | null,
  socMin = 0,
  socMax = 1
) {
  const eta_c = Math.sqrt(roundtripEff);
  const eta_d = Math.sqrt(roundtripEff);
  let soc = cap_kWh * socMin; // kWh
  let importWithBess = 0, exportWithBess = 0;
  let curtailedPV = 0, unservedLoad = 0; // metri diagnostici
  let peakImportKW = 0; // per demand charge

  const trace: { idx: number; soc: number; import: number; export: number; charge: number; discharge: number; curtailed: number; unserved: number }[] = [];

  for (let i = 0; i < series.length; i++) {
    const { load, pv } = series[i];
    let net = load - pv; // + deficit

    let imp = 0, exp = 0, ch = 0, dis = 0, curt = 0, uns = 0;

    if (net > 0) {
      // Deficit: prova a scaricare
      const maxDisByPower = pwr_kW * stepHours; // kWh per step
      const maxDisByEnergy = soc; // kWh
      const disTry = Math.min(maxDisByPower, maxDisByEnergy, net / eta_d);
      dis = disTry;
      soc -= dis;
      net -= dis * eta_d; // residuo da rete

      // Import dalla rete, rispettando limite
      if (net > 0) {
        const maxImpAllowed = gridImportLimitKW ? gridImportLimitKW * stepHours : Infinity;
        const impActual = Math.min(net, maxImpAllowed);
        imp = impActual;
        const leftover = net - impActual;
        if (leftover > 0) uns = leftover; // carico non servito (diagnostico)
      }
    } else if (net < 0) {
      // Surplus: prova a caricare
      const avail = -net; // kWh
      const maxChByPower = pwr_kW * stepHours;
      const headroom = cap_kWh * socMax - soc;
      const chTry = Math.min(maxChByPower, headroom / eta_c, avail);
      ch = chTry;
      soc += ch * eta_c;
      net += ch; // meno surplus

      // Export in rete del surplus residuo, rispettando limite
      if (net < 0) {
        const surplus = -net;
        const maxExpAllowed = gridExportLimitKW ? gridExportLimitKW * stepHours : Infinity;
        const expActual = Math.min(surplus, maxExpAllowed);
        exp = expActual;
        const leftover = surplus - expActual;
        if (leftover > 0) curt = leftover; // curtailment FV
        net = 0;
      }
    }

    importWithBess += imp;
    exportWithBess += exp;
    const impKW = imp / stepHours; // kw medi sullo step
    peakImportKW = Math.max(peakImportKW, impKW);

    trace.push({ idx: i, soc, import: imp, export: exp, charge: ch, discharge: dis, curtailed: curt, unserved: uns });
  }

  return { importWithBess, exportWithBess, trace, peakImportKW };
}

function formatEUR(x: number) {
  return x.toLocaleString("it-IT", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
}

export default function App() {
  const [rows, setRows] = useState<{ ts: string; load: number; pv: number }[]>([]);
  const [priceRows, setPriceRows] = useState<{ ts: string; price: number }[] | null>(null);
  const [stepHours, setStepHours] = useState<number>(1);

  // Prezzi
  const [flatPrice, setFlatPrice] = useState<number>(0.22);
  const [feedInPrice, setFeedInPrice] = useState<number>(0.07);
  const [peakPrice, setPeakPrice] = useState<number>(0.32);
  const [offpeakPrice, setOffpeakPrice] = useState<number>(0.18);
  const [peakStart, setPeakStart] = useState<number>(8);
  const [peakEnd, setPeakEnd] = useState<number>(20);
  const [useBands, setUseBands] = useState<boolean>(false);
  const [f1Price, setF1Price] = useState<number>(0.32);
  const [f2Price, setF2Price] = useState<number>(0.24);
  const [f3Price, setF3Price] = useState<number>(0.18);

  // Tecnici
  const [cRate, setCRate] = useState<number>(0.5);
  const [eff, setEff] = useState<number>(0.92);
  const [capMax, setCapMax] = useState<number>(1000);
  const [gridImportLimit, setGridImportLimit] = useState<number | "">("");
  const [gridExportLimit, setGridExportLimit] = useState<number | "">("");

  // Economics
  const [capexPerKWh, setCapexPerKWh] = useState<number>(350);
  const [capexPerKW, setCapexPerKW] = useState<number>(150);
  const [lifetimeYears, setLifetimeYears] = useState<number>(10);
  const [discountRate, setDiscountRate] = useState<number>(0.08);
  const [degRate, setDegRate] = useState<number>(0.025); // 2.5%/anno
  const [omPerKWhYear, setOmPerKWhYear] = useState<number>(6); // €/kWh anno (cap installato)
  const [omPerKWYear, setOmPerKWYear] = useState<number>(10); // €/kW anno
  const [demandChargeEURperKWmonth, setDemandChargeEURperKWmonth] = useState<number>(4); // €/kW·mese
  const [demandChargePeakBand, setDemandChargePeakBand] = useState<'ALL'|'F1'>('F1');

  const [result, setResult] = useState<any | null>(null);

  function handleCSV(file: File) {
    Papa.parse(file, {
      header: true,
      dynamicTyping: true,
      complete: (res) => {
        const data = (res.data as any[])
          .map((r) => ({
            ts: String(r.timestamp ?? r.time ?? r.date ?? ""),
            load: parseNumber(r.load_kWh ?? r.load ?? r.consumo ?? 0),
            pv: parseNumber(r.pv_kWh ?? r.generation ?? r.produzione ?? 0),
          }))
          .filter((r) => isFinite(r.load) && isFinite(r.pv));
        setRows(data);
      },
    });
  }

  function handlePriceCSV(file: File) {
    Papa.parse(file, {
      header: true,
      dynamicTyping: true,
      complete: (res) => {
        const data = (res.data as any[])
          .map((r) => ({ ts: String(r.timestamp ?? r.time ?? r.date ?? ""), price: parseNumber(r.price_eur_kWh ?? r.price ?? r.prezzo ?? 0) }))
          .filter((r) => isFinite(r.price));
        setPriceRows(data);
        setFlatPrice(0); // usa serie oraria se presente
      },
    });
  }

  const series = useMemo(() => rows.map((r) => ({ load: r.load, pv: r.pv })), [rows]);

  function priceAtIndex(i: number) {
    if (priceRows && priceRows.length === rows.length) {
      return priceRows[i].price;
    }
    if (useBands) {
      const band = itaBandForDate(i, stepHours);
      if (band === "F1") return f1Price; if (band === "F2") return f2Price; return f3Price;
    }
    // TOU semplice vs flat
    const stepsPerDayGuess = Math.round(24 / stepHours);
    const h = i % stepsPerDayGuess;
    const hour = Math.round(h * stepHours);
    if (flatPrice > 0) return flatPrice;
    return hour >= peakStart && hour < peakEnd ? peakPrice : offpeakPrice;
  }

  function annualScaleFactor() {
    const hoursInYear = 8760;
    return hoursInYear / (rows.length * stepHours);
  }

  function runSizing() {
    if (series.length === 0) return;

    // Baseline bill senza BESS
    let baseBill = 0;
    let basePeakImportKW = 0;
    const impPerStep: number[] = [];
    rows.forEach((r, i) => {
      const net = r.load - r.pv;
      const price = priceAtIndex(i);
      if (net >= 0) baseBill += net * price; else baseBill += net * feedInPrice;
      const imp = Math.max(0, net);
      impPerStep.push(imp);
      basePeakImportKW = Math.max(basePeakImportKW, imp / stepHours);
    });

    const candidates: number[] = [];
    const n = 40; // risoluzione
    for (let i = 0; i <= n; i++) candidates.push((i / n) * capMax);

    const points = candidates.map((cap) => {
      const pwr = cap * cRate;
      const sim = simulateDispatch(
        series,
        cap,
        pwr,
        eff,
        stepHours,
        gridImportLimit === "" ? null : Number(gridImportLimit),
        gridExportLimit === "" ? null : Number(gridExportLimit)
      );

      // Calcolo bolletta con BESS
      let bill = 0;
      let peakImportKW = 0;
      sim.trace.forEach((t, idx) => {
        // import positivo => acquisto; export negativo => vendita
        const netWith = t.import - t.export; // kWh
        const price = priceAtIndex(idx);
        if (netWith >= 0) bill += netWith * price; else bill += netWith * feedInPrice;
        peakImportKW = Math.max(peakImportKW, t.import / stepHours);
      });

      // Demand charge: applica su picco import nelle ore considerate (ALL o F1)
      let dcKW = 0;
      if (demandChargePeakBand === 'ALL') dcKW = peakImportKW; else {
        // calcola picco solo quando band = F1
        let peakF1 = 0;
        sim.trace.forEach((t, idx) => {
          if (itaBandForDate(idx, stepHours) === 'F1') peakF1 = Math.max(peakF1, t.import / stepHours);
        });
        dcKW = peakF1;
      }
      const dcAnnual = demandChargeEURperKWmonth * 12 * dcKW * annualScaleFactor();

      // O&M annuo
      const omAnnual = omPerKWhYear * cap + omPerKWYear * pwr;

      // Degrado: riduce i risparmi nel tempo (applichiamo fattore (1-deg)^(y-1))
      const capex = cap * capexPerKWh + pwr * capexPerKW;
      const yearlySavingsNoDeg = (baseBill - bill) * annualScaleFactor();
      const cashflows: number[] = [-capex];
      for (let y = 1; y <= lifetimeYears; y++) {
        const degFactor = Math.pow(1 - degRate, y - 1);
        const sv = yearlySavingsNoDeg * degFactor - (omAnnual + dcAnnual);
        cashflows.push(sv);
      }

      const irr = computeIRR(cashflows);
      const npv = cashflows.reduce((acc, cf, t) => acc + cf / Math.pow(1 + discountRate, t), 0);

      // Per confronto annuo equivalente (anno 1)
      const annualSavingsYear1 = yearlySavingsNoDeg - (omAnnual + dcAnnual);
      const annualCostCRF = annualize(capex, lifetimeYears, discountRate) + omAnnual + dcAnnual;
      const annualNet = yearlySavingsNoDeg - annualCostCRF;

      // Metriche addizionali
      const curtailed = sim.trace.reduce((s, t) => s + t.curtailed, 0) * annualScaleFactor();
      const unserved = sim.trace.reduce((s, t) => s + t.unserved, 0) * annualScaleFactor();

      return {
        cap,
        pwr,
        annualSavingsYear1,
        annualCostCRF,
        annualNet,
        irr,
        npv,
        peakImportKW,
        curtailed,
        unserved,
        dcAnnual,
        omAnnual,
      };
    });

    const best = points.reduce((a, b) => (b.annualNet > a.annualNet ? b : a), points[0]);
    setResult({ baseBill, points, best });
  }

  function resetAll() {
    setRows([]); setResult(null); setPriceRows(null);
  }

  function exportExcel() {
    if (!result) return;
    const wb = XLSX.utils.book_new();
    const inputs = [
      ["Step (h)", stepHours],
      ["Prezzo: flat", flatPrice],
      ["Prezzo: feed-in", feedInPrice],
      ["Prezzo: F1/F2/F3", useBands ? `${f1Price}/${f2Price}/${f3Price}` : "no"],
      ["CAPEX €/kWh", capexPerKWh],
      ["CAPEX €/kW", capexPerKW],
      ["C‑rate", cRate],
      ["Rendimento RT", eff],
      ["Vita (anni)", lifetimeYears],
      ["Tasso sconto", discountRate],
      ["Degrado annuo", degRate],
      ["O&M €/kWh·y", omPerKWhYear],
      ["O&M €/kW·y", omPerKWYear],
      ["Demand charge €/kW·mese", demandChargeEURperKWmonth],
      ["Limite import kW", gridImportLimit === "" ? "∞" : gridImportLimit],
      ["Limite export kW", gridExportLimit === "" ? "∞" : gridExportLimit],
    ];
    const wsInputs = XLSX.utils.aoa_to_sheet([["Parametro", "Valore"], ...inputs]);
    XLSX.utils.book_append_sheet(wb, wsInputs, "Input");

    const rowsPoints = result.points.map((p: any) => ({
      Cap_kWh: Math.round(p.cap),
      P_kW: Math.round(p.pwr),
      UtileNettoAnnuo: p.annualNet,
      IRR: p.irr,
      NPV: p.npv,
      PeakImport_kW: p.peakImportKW,
      Curtailment_kWh_y: p.curtailed,
      Unserved_kWh_y: p.unserved,
      OandM_y: p.omAnnual,
      DemandCharge_y: p.dcAnnual,
    }));
    const wsPoints = XLSX.utils.json_to_sheet(rowsPoints);
    XLSX.utils.book_append_sheet(wb, wsPoints, "Scansione");

    const summary = [["Capacità ottimale (kWh)", Math.round(result.best.cap)], ["Potenza ottimale (kW)", Math.round(result.best.pwr)], ["IRR", result.best.irr], ["NPV", result.best.npv], ["Utile netto annuo", result.best.annualNet]];
    const wsSummary = XLSX.utils.aoa_to_sheet([["KPI", "Valore"], ...summary]);
    XLSX.utils.book_append_sheet(wb, wsSummary, "KPI");

    const wbout = XLSX.write(wb, { type: "array", bookType: "xlsx" });
    const blob = new Blob([wbout], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "BESS_Sizer_Result.xlsx"; a.click(); URL.revokeObjectURL(url);
  }

  function exportPDF() {
    if (!result) return;
    const doc = new jsPDF();
    const left = 14; let y = 18;
    doc.setFontSize(16);
    doc.text("BESS Sizer — One‑pager", left, y); y += 8;
    doc.setFontSize(11);
    const kv = [
      ["Cliente", "—"],
      ["Step (h)", String(stepHours)],
      ["Prezzi", priceRows ? "Serie PUN" : useBands ? `F1/F2/F3 ${f1Price}/${f2Price}/${f3Price}` : flatPrice > 0 ? `Flat ${flatPrice} €/kWh` : `TOU ${offpeakPrice}/${peakPrice}`],
      ["Feed‑in", `${feedInPrice} €/kWh`],
      ["Limiti rete", `${gridImportLimit || "∞"} kW / ${gridExportLimit || "∞"} kW`],
      ["C‑rate", String(cRate)],
      ["Rendimento", String(eff)],
      ["Vita / Sconto", `${lifetimeYears} anni / ${Math.round(discountRate*100)}%`],
      ["Degrado", `${Math.round(degRate*100)}%/anno`],
      ["O&M", `${omPerKWhYear} €/kWh·y + ${omPerKWYear} €/kW·y`],
      ["Demand charge", `${demandChargeEURperKWmonth} €/kW·mese (${demandChargePeakBand})`],
    ];
    kv.forEach(([k, v]) => { doc.text(`${k}: ${v}`, left, y); y += 6; }); y += 4;
    doc.setFontSize(13); doc.text("Risultato consigliato", left, y); y += 7;
    doc.setFontSize(12);
    const b = result.best;
    const lines = [
      `Capacità: ${Math.round(b.cap)} kWh | Potenza: ${Math.round(b.pwr)} kW`,
      `Utile netto annuo (CRF): ${formatEUR(b.annualNet)}`,
      `IRR: ${(b.irr*100).toFixed(1)}% | NPV: ${formatEUR(b.npv)}`,
      `O&M: ${formatEUR(b.omAnnual)} | Demand charge: ${formatEUR(b.dcAnnual)}`,
    ];
    lines.forEach((t) => { doc.text(t, left, y); y += 6; });
    y += 4; doc.setFontSize(10);
    doc.text("Note: simulazione oraria semplice con limiti di scambio e rendimento di ciclo. Non include festività per F1/F2/F3.", left, y);

    doc.save("BESS_Sizer_OnePager.pdf");
  }

  const preview = useMemo(() => rows.slice(0, 24), [rows]);

  return (
    <div className="min-h-screen bg-gradient-to-b from-white to-slate-50 p-6">
      <div className="max-w-6xl mx-auto grid gap-6">
        <h1 className="text-3xl md:text-4xl font-semibold tracking-tight">BESS Sizer</h1>
        <p className="text-slate-600">v2 — Con prezzi PUN o F1/F2/F3, demand charge, limiti di rete, degrado & O&M, export Excel/PDF.</p>

        <Card className="border rounded-2xl shadow-sm">
          <CardContent className="p-4 md:p-6 grid gap-4">
            <div className="grid md:grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label>Carica CSV profili (timestamp, load_kWh, pv_kWh)</Label>
                <div className="flex items-center gap-2">
                  <Input type="file" accept=".csv" onChange={(e) => e.target.files && handleCSV(e.target.files[0])} />
                  <Button variant="secondary" onClick={resetAll}><RefreshCcw className="mr-2 h-4 w-4"/>Reset</Button>
                </div>
                <p className="text-xs text-slate-500 flex items-center gap-1"><Info className="h-3 w-3"/>Risoluzione consigliata: oraria. Se diversa, imposta le ore/step.</p>
                <div className="grid grid-cols-2 gap-3 mt-2">
                  <div>
                    <Label>Ore per step</Label>
                    <Input type="number" step="0.01" value={stepHours} onChange={(e)=>setStepHours(parseNumber(e.target.value,1))}/>
                  </div>
                  <div>
                    <Label>Capacità max da scansionare (kWh)</Label>
                    <Input type="number" value={capMax} onChange={(e)=>setCapMax(parseNumber(e.target.value,1000))}/>
                  </div>
                </div>

                <div className="mt-4 grid gap-2">
                  <Label>Upload prezzi orari (PUN) — opzionale</Label>
                  <Input type="file" accept=".csv" onChange={(e)=> e.target.files && handlePriceCSV(e.target.files[0])} />
                  <p className="text-xs text-slate-500">Intestazioni: <code>timestamp,price_eur_kWh</code>. Se presente, sovrascrive le impostazioni sotto.</p>
                </div>
              </div>

              <div className="grid gap-3">
                <Label>Prezzi energia</Label>
                <Tabs defaultValue="flat">
                  <TabsList>
                    <TabsTrigger value="flat" onClick={()=>{setUseBands(false)}}>Fisso/TOU</TabsTrigger>
                    <TabsTrigger value="bands" onClick={()=>{setUseBands(true)}}>F1/F2/F3 (Italia)</TabsTrigger>
                  </TabsList>
                  <TabsContent value="flat" className="pt-2">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label>Prezzo flat (€/kWh)</Label>
                        <Input type="number" step="0.01" value={flatPrice} onChange={(e)=>{setFlatPrice(parseNumber(e.target.value,0.22));}}/>
                      </div>
                      <div>
                        <Label>Feed‑in (€/kWh)</Label>
                        <Input type="number" step="0.01" value={feedInPrice} onChange={(e)=>setFeedInPrice(parseNumber(e.target.value,0.07))}/>
                      </div>
                      <div>
                        <Label>Peak (€/kWh)</Label>
                        <Input type="number" step="0.01" value={peakPrice} onChange={(e)=>{setPeakPrice(parseNumber(e.target.value,0.32)); setFlatPrice(0);}}/>
                      </div>
                      <div>
                        <Label>Off‑peak (€/kWh)</Label>
                        <Input type="number" step="0.01" value={offpeakPrice} onChange={(e)=>{setOffpeakPrice(parseNumber(e.target.value,0.18)); setFlatPrice(0);}}/>
                      </div>
                      <div>
                        <Label>Peak start (h)</Label>
                        <Input type="number" value={peakStart} onChange={(e)=>{setPeakStart(parseNumber(e.target.value,8)); setFlatPrice(0);}}/>
                      </div>
                      <div>
                        <Label>Peak end (h)</Label>
                        <Input type="number" value={peakEnd} onChange={(e)=>{setPeakEnd(parseNumber(e.target.value,20)); setFlatPrice(0);}}/>
                      </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="bands" className="pt-2">
                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <Label>F1 (€/kWh)</Label>
                        <Input type="number" step="0.01" value={f1Price} onChange={(e)=>setF1Price(parseNumber(e.target.value,0.32))}/>
                      </div>
                      <div>
                        <Label>F2 (€/kWh)</Label>
                        <Input type="number" step="0.01" value={f2Price} onChange={(e)=>setF2Price(parseNumber(e.target.value,0.24))}/>
                      </div>
                      <div>
                        <Label>F3 (€/kWh)</Label>
                        <Input type="number" step="0.01" value={f3Price} onChange={(e)=>setF3Price(parseNumber(e.target.value,0.18))}/>
                      </div>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">Mappatura semplificata: lun–ven 8–19 F1, 7–8 & 19–23 F2, notte F3; sabato F2 7–23; domenica F3. Festività non considerate.</p>
                  </TabsContent>
                </Tabs>

                <div className="grid grid-cols-3 gap-3 mt-3">
                  <div>
                    <Label>C‑rate</Label>
                    <Input type="number" step="0.1" value={cRate} onChange={(e)=>setCRate(parseNumber(e.target.value,0.5))}/>
                  </div>
                  <div>
                    <Label>Rendimento RT</Label>
                    <Input type="number" step="0.01" value={eff} onChange={(e)=>setEff(parseNumber(e.target.value,0.92))}/>
                  </div>
                  <div>
                    <Label>Vita (anni)</Label>
                    <Input type="number" value={lifetimeYears} onChange={(e)=>setLifetimeYears(parseNumber(e.target.value,10))}/>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3 mt-3">
                  <div>
                    <Label>CAPEX €/kWh</Label>
                    <Input type="number" value={capexPerKWh} onChange={(e)=>setCapexPerKWh(parseNumber(e.target.value,350))}/>
                  </div>
                  <div>
                    <Label>CAPEX €/kW</Label>
                    <Input type="number" value={capexPerKW} onChange={(e)=>setCapexPerKW(parseNumber(e.target.value,150))}/>
                  </div>
                  <div>
                    <Label>Tasso sconto</Label>
                    <Input type="number" step="0.01" value={discountRate} onChange={(e)=>setDiscountRate(parseNumber(e.target.value,0.08))}/>
                  </div>
                </div>
              </div>
            </div>

            <div className="grid md:grid-cols-3 gap-4 mt-4">
              <div>
                <Label>Limiti di rete (kW)</Label>
                <div className="grid grid-cols-2 gap-3 mt-1">
                  <div>
                    <Label className="text-xs">Max import</Label>
                    <Input placeholder="∞" value={gridImportLimit as any} onChange={(e)=> setGridImportLimit(e.target.value === '' ? '' : parseNumber(e.target.value,0))}/>
                  </div>
                  <div>
                    <Label className="text-xs">Max export</Label>
                    <Input placeholder="∞" value={gridExportLimit as any} onChange={(e)=> setGridExportLimit(e.target.value === '' ? '' : parseNumber(e.target.value,0))}/>
                  </div>
                </div>
              </div>

              <div>
                <Label>Degrado & O&M</Label>
                <div className="grid grid-cols-3 gap-3 mt-1">
                  <div>
                    <Label className="text-xs">Degrado %/anno</Label>
                    <Input type="number" step="0.1" value={degRate*100} onChange={(e)=>setDegRate(parseNumber(e.target.value,2.5)/100)}/>
                  </div>
                  <div>
                    <Label className="text-xs">O&M €/kWh·y</Label>
                    <Input type="number" value={omPerKWhYear} onChange={(e)=>setOmPerKWhYear(parseNumber(e.target.value,6))}/>
                  </div>
                  <div>
                    <Label className="text-xs">O&M €/kW·y</Label>
                    <Input type="number" value={omPerKWYear} onChange={(e)=>setOmPerKWYear(parseNumber(e.target.value,10))}/>
                  </div>
                </div>
              </div>

              <div>
                <Label>Demand charge</Label>
                <div className="grid grid-cols-3 gap-3 mt-1">
                  <div className="col-span-2">
                    <Label className="text-xs">€/kW·mese</Label>
                    <Input type="number" step="0.1" value={demandChargeEURperKWmonth} onChange={(e)=>setDemandChargeEURperKWmonth(parseNumber(e.target.value,4))}/>
                  </div>
                  <div>
                    <Label className="text-xs">Picco su</Label>
<select
  className="w-full h-9 px-2 rounded-md bg-white text-brand border border-brand focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
  value={demandChargePeakBand}
  onChange={(e)=>setDemandChargePeakBand(e.target.value as any)}
>
                      <option value="ALL">Tutte le ore</option>
                      <option value="F1">Solo F1</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex gap-3 mt-4">
              <Button onClick={runSizing} disabled={rows.length===0}><Calculator className="mr-2 h-4 w-4"/>Calcola dimensione</Button>
              <Button variant="outline" onClick={exportExcel} disabled={!result}><FileDown className="mr-2 h-4 w-4"/>Export Excel</Button>
              <Button variant="outline" onClick={exportPDF} disabled={!result}><FileText className="mr-2 h-4 w-4"/>One‑pager PDF</Button>
            </div>
          </CardContent>
        </Card>

        {rows.length===0 && (
          <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 mt-1"/> Carica un CSV di esempio: "timestamp,load_kWh,pv_kWh". È sufficiente 1–4 settimane, meglio 12 mesi.
          </div>
        )}

        {rows.length>0 && (
          <Card className="border rounded-2xl shadow-sm">
            <CardContent className="p-4 md:p-6 grid gap-4">
              <h2 className="text-xl font-semibold">Anteprima dati (prime 24 righe)</h2>
              <div className="overflow-auto rounded-lg border">
                <table className="min-w-full text-sm">
                  <thead className="bg-slate-50">
                    <tr>
                      <th className="px-3 py-2 text-left">timestamp</th>
                      <th className="px-3 py-2 text-right">load_kWh</th>
                      <th className="px-3 py-2 text-right">pv_kWh</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((r, i)=> (
                      <tr key={i} className="border-t">
                        <td className="px-3 py-1">{r.ts}</td>
                        <td className="px-3 py-1 text-right">{r.load}</td>
                        <td className="px-3 py-1 text-right">{r.pv}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        )}

        {result && (
          <Card className="border rounded-2xl shadow-sm">
            <CardContent className="p-4 md:p-6 grid gap-4">
              <div className="grid md:grid-cols-3 gap-6 items-start">
                <div className="md:col-span-2">
                  <h2 className="text-xl font-semibold">NPV / Risultati per taglia</h2>
                  <div className="h-72">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={result.points.map((p:any)=>({ cap: p.cap, annualNet: p.annualNet, irr: p.irr*100 }))}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="cap" tickFormatter={(v)=>`${v}`}/>
                        <YAxis yAxisId="left" tickFormatter={(v)=>`${formatEUR(v)}`}/>
                        <YAxis yAxisId="right" orientation="right" tickFormatter={(v)=>`${v.toFixed(0)}%`}/>
                        <Tooltip formatter={(val:any, name:any)=> name==="annualNet"? formatEUR(val): `${val.toFixed(1)}%`} labelFormatter={(l:any)=>`Capacità: ${l} kWh`}/>
                        <Line yAxisId="left" type="monotone" dataKey="annualNet" dot={false} name="Utile netto annuo" />
                        <Line yAxisId="right" type="monotone" dataKey="irr" dot={false} name="IRR %" />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
                <div className="space-y-2 bg-slate-50 rounded-xl p-4">
                  <h3 className="font-semibold">Taglia consigliata</h3>
                  <div className="text-3xl font-bold">{result.best.cap.toFixed(0)} kWh</div>
                  <div className="text-slate-600">Potenza {result.best.pwr.toFixed(0)} kW (C‑rate {cRate}C)</div>
                  <div className="pt-2 text-sm">
                    <div>Utile netto annuo (CRF): <b>{formatEUR(result.best.annualNet)}</b></div>
                    <div>IRR stimata: <b>{(result.best.irr*100).toFixed(1)}%</b></div>
                    <div>NPV: <b>{formatEUR(result.best.npv)}</b></div>
                    <div>Peak import stimato: <b>{result.best.peakImportKW.toFixed(0)} kW</b></div>
                    <div>Curtailed FV ~ <b>{result.best.curtailed.toFixed(0)} kWh/anno</b></div>
                    <div>Carico non servito ~ <b>{result.best.unserved.toFixed(0)} kWh/anno</b></div>
                  </div>
                </div>
              </div>

              <div className="overflow-auto rounded-lg border">
                <table className="min-w-full text-sm">
                  <thead className="bg-slate-50">
                    <tr>
                      <th className="px-3 py-2 text-right">Capacità (kWh)</th>
                      <th className="px-3 py-2 text-right">Potenza (kW)</th>
                      <th className="px-3 py-2 text-right">Utile netto annuo</th>
                      <th className="px-3 py-2 text-right">IRR</th>
                      <th className="px-3 py-2 text-right">NPV</th>
                      <th className="px-3 py-2 text-right">Peak kW</th>
                      <th className="px-3 py-2 text-right">Curtail kWh/y</th>
                      <th className="px-3 py-2 text-right">Unserved kWh/y</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.points.map((p:any, i:number)=> (
                      <tr key={i} className="border-t">
                        <td className="px-3 py-1 text-right">{p.cap.toFixed(0)}</td>
                        <td className="px-3 py-1 text-right">{p.pwr.toFixed(0)}</td>
                        <td className="px-3 py-1 text-right">{formatEUR(p.annualNet)}</td>
                        <td className="px-3 py-1 text-right">{(p.irr*100).toFixed(1)}%</td>
                        <td className="px-3 py-1 text-right">{formatEUR(p.npv)}</td>
                        <td className="px-3 py-1 text-right">{p.peakImportKW.toFixed(0)}</td>
                        <td className="px-3 py-1 text-right">{p.curtailed.toFixed(0)}</td>
                        <td className="px-3 py-1 text-right">{p.unserved.toFixed(0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <details className="mt-2 text-sm text-slate-600">
                <summary className="cursor-pointer font-medium">Note di modello</summary>
                <ul className="list-disc pl-6 mt-2 space-y-1">
                  <li>Dispatch orario: carica da surplus FV, scarica su deficit; limiti di potenza BESS e di scambio rete rispettati.</li>
                  <li>Prezzi: serie PUN caricabile oppure F1/F2/F3 semplificati; in assenza, TOU base o flat.</li>
                  <li>Economics: CAPEX = €/kWh·Cap + €/kW·Pot; O&M fissi; demand charge su picco import (ALL/F1); degrado lineare sui risparmi.</li>
                  <li>Scaling annuale in base alla copertura dei dati. Le festività non sono incluse nella banda F1/F2/F3.</li>
                </ul>
              </details>
            </CardContent>
          </Card>
        )}

        <Card className="border rounded-2xl shadow-sm">
          <CardContent className="p-4 md:p-6">
            <h2 className="text-xl font-semibold mb-2">Formato CSV atteso</h2>
            <p className="text-sm text-slate-600">Profili: <code>timestamp,load_kWh,pv_kWh</code> — Prezzi: <code>timestamp,price_eur_kWh</code></p>
            <pre className="bg-slate-900 text-slate-100 p-3 rounded-lg overflow-auto text-xs mt-2">{`timestamp,load_kWh,pv_kWh
2025-01-01 00:00,12.3,0
2025-01-01 01:00,11.8,0
...
`}</pre>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
