import { useState, useRef, useCallback, useEffect } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from "recharts";
import {
  Zap, Calculator, Upload, AlertTriangle, CheckCircle2, Loader2, Camera, Save, Trash2, TrendingUp,
} from "lucide-react";

const API = "http://localhost:8080/api";

// ── Types ───────────────────────────────────────────────────────────────────

type SavedReading = {
  id: number;
  reading: number;
  readDate: string;
  unitsSinceLast: number | null;
  daysSinceLast: number | null;
  estimatedBill: number | null;
};

// The server calculates the bill (IESCO unprotected domestic tariff)
type Estimate = {
  units: number;
  slabLabel: string;
  ratePerUnit: number;
  sanctionedLoadKw: number;
  energyCharges: number;
  fixedCharges: number;
  fuelSurcharge: number;
  quarterlyAdjustment: number;
  netCharges: number;
  electricityDuty: number;
  gst: number;
  taxes: number;
  currentBill: number;
  otherAdjustments: number;
  totalBill: number;
  assumptions: string[];
};

type Analysis = {
  prev: number;
  prevDate: string;
  curr: number;
  readDate: string;
  units: number;
  days: number;
  perDay: number;
  estimate: Estimate;
  projectedUnits: number;
  projectedEstimate: Estimate | null;
  usualPerDay: number | null;
  changePct: number | null;
};

type MeterExtractionResult = {
  success: boolean;
  confidence: number;
  current_reading: number | null;
  error?: string;
};

// ── Small helpers ───────────────────────────────────────────────────────────

const round2 = (n: number) => Math.round(n * 100) / 100;

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function dateString(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function daysBetween(from: string, to: string) {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86400000);
}

function money(n: number) {
  return `Rs. ${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={cn("flex justify-between py-1.5 text-sm", bold && "font-semibold border-t mt-1 pt-2")}>
      <span className={bold ? "" : "text-muted-foreground"}>{label}</span>
      <span>{value}</span>
    </div>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

export default function MeterPage() {
  const { token } = useAuth();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  // Saved readings
  const [readings, setReadings] = useState<SavedReading[]>([]);
  const [loadingReadings, setLoadingReadings] = useState(true);
  const last = readings.length > 0 ? readings[readings.length - 1] : null;

  // Form
  const [prevReading, setPrevReading] = useState("");
  const [prevDate, setPrevDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return dateString(d);
  });
  const [currReading, setCurrReading] = useState("");
  const [readDate, setReadDate] = useState(() => dateString(new Date()));
  const [sanctionedLoad, setSanctionedLoad] = useState(() => {
    try {
      return localStorage.getItem("zapcheck-load") ?? "2";
    } catch {
      return "2";
    }
  });
  const [otherCharges, setOtherCharges] = useState("0");

  // Results
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [error, setError] = useState("");
  const [calculating, setCalculating] = useState(false);
  const [saving, setSaving] = useState(false);

  // Photo
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [extraction, setExtraction] = useState<MeterExtractionResult | null>(null);

  const authHeaders = { Authorization: `Bearer ${token}` };

  async function loadReadings() {
    if (!token) return;
    try {
      const resp = await fetch(`${API}/meter/readings`, { headers: authHeaders });
      const json = await resp.json();
      setReadings(json.readings ?? []);
    } catch {
      setReadings([]);
    } finally {
      setLoadingReadings(false);
    }
  }

  useEffect(() => {
    loadReadings();
  }, [token]);

  // First time only: suggest the reading from the latest saved bill
  useEffect(() => {
    if (!token) return;
    fetch(`${API}/bills/latest-reading`, { headers: authHeaders })
      .then((r) => r.json())
      .then((data) => {
        if (data.meterReading != null) setPrevReading((old) => old || String(data.meterReading));
      })
      .catch(() => {});
  }, [token]);

  // ── Photo upload ──────────────────────────────────────────────────────────

  async function uploadMeterImage(file: File) {
    if (!token) return;

    const allowed = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
    if (!allowed.includes(file.type)) {
      toast({ title: "Invalid file type", description: "Please upload a JPG, PNG, or WebP image.", variant: "destructive" });
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => setPreviewUrl(e.target?.result as string);
    reader.readAsDataURL(file);

    setUploading(true);
    setExtraction(null);

    try {
      const fd = new FormData();
      fd.append("file", file);

      const resp = await fetch(`${API}/meter/upload`, {
        method: "POST",
        headers: authHeaders,
        body: fd,
      });
      const json = (await resp.json()) as MeterExtractionResult;

      if (!resp.ok || !json.success) {
        toast({
          title: "Could not read meter",
          description: json.error ?? "Please type the reading below.",
          variant: "destructive",
        });
        setPreviewUrl(null);
        return;
      }

      setExtraction(json);
      if (json.current_reading != null) {
        setCurrReading(String(json.current_reading));
        toast({
          title: "Meter reading detected",
          description: `Reading: ${json.current_reading}. Please check it against your meter before saving.`,
        });
      }
    } catch {
      toast({ title: "Upload failed", description: "Network error. Please try again.", variant: "destructive" });
      setPreviewUrl(null);
    } finally {
      setUploading(false);
    }
  }

  function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (f) uploadMeterImage(f);
    if (fileRef.current) fileRef.current.value = "";
  }

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const f = e.dataTransfer.files[0];
      if (f) uploadMeterImage(f);
    },
    [token],
  );

  // ── Calculation ───────────────────────────────────────────────────────────

  async function callEstimate(units: number, load: number, other: number): Promise<Estimate> {
    const resp = await fetch(`${API}/bills/estimate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ units, sanctionedLoadKw: load, otherAdjustments: other }),
    });
    const json = await resp.json();
    if (!resp.ok) throw new Error(json.error ?? "Could not calculate the bill.");
    return json as Estimate;
  }

  async function handleCalculate() {
    setError("");
    setAnalysis(null);

    const curr = parseFloat(currReading);
    const prev = last ? last.reading : parseFloat(prevReading);
    const prevDay = last ? last.readDate : prevDate;
    const load = parseFloat(sanctionedLoad);
    const other = parseFloat(otherCharges || "0");

    if (isNaN(curr) || isNaN(prev)) {
      setError("Please enter valid numbers!");
      return;
    }
    if (curr < prev) {
      setError(`Current reading cannot be lower than the previous reading (${prev}).`);
      return;
    }
    const days = daysBetween(prevDay, readDate);
    if (days <= 0) {
      setError(`The reading date must be later than the previous date (${prevDay}).`);
      return;
    }
    if (isNaN(load) || load <= 0) {
      setError("Sanctioned load must be a number above 0 (see SAN LOAD on your bill).");
      return;
    }
    if (isNaN(other) || other < 0) {
      setError("Other charges must be 0 or more.");
      return;
    }

    const units = round2(curr - prev);
    if (Math.round(units) <= 0) {
      setError("No units were used between these two readings.");
      return;
    }

    try {
      localStorage.setItem("zapcheck-load", String(load));
    } catch {
      /* ignore */
    }

    // Usual daily use = all earlier saved intervals together
    let sumUnits = 0;
    let sumDays = 0;
    for (const r of readings) {
      if (r.unitsSinceLast != null && r.daysSinceLast != null && r.daysSinceLast > 0) {
        sumUnits += r.unitsSinceLast;
        sumDays += r.daysSinceLast;
      }
    }
    const usualPerDay = sumDays > 0 ? sumUnits / sumDays : null;
    const perDay = units / days;
    const changePct = usualPerDay && usualPerDay > 0 ? ((perDay - usualPerDay) / usualPerDay) * 100 : null;

    const projectedUnits = Math.round(perDay * 30);

    setCalculating(true);
    try {
      const estimate = await callEstimate(units, load, other);
      const projectedEstimate = projectedUnits >= 1 ? await callEstimate(projectedUnits, load, 0) : null;
      setAnalysis({
        prev, prevDate: prevDay, curr, readDate, units, days, perDay,
        estimate, projectedUnits, projectedEstimate, usualPerDay, changePct,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cannot reach the server. Is the API running on port 8080?");
    } finally {
      setCalculating(false);
    }
  }

  // ── Save / delete ─────────────────────────────────────────────────────────

  async function postReading(reading: number, date: string, estimatedBill: number | null) {
    const resp = await fetch(`${API}/meter/readings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ reading, readDate: date, estimatedBill }),
    });
    const json = await resp.json();
    if (!resp.ok) throw new Error(json.error ?? "Could not save the reading.");
  }

  async function handleSave() {
    if (!analysis) return;
    setSaving(true);
    setError("");
    try {
      // First time: save the starting (previous) reading too, so later readings have a base
      if (!last) await postReading(analysis.prev, analysis.prevDate, null);
      await postReading(analysis.curr, analysis.readDate, analysis.estimate.totalBill);
      toast({ title: "Reading saved", description: "It is now part of your history and your forecast." });
      setCurrReading("");
      setAnalysis(null);
      setPreviewUrl(null);
      setExtraction(null);
      await loadReadings();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the reading.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: number) {
    if (!window.confirm("Delete your latest reading?")) return;
    try {
      const resp = await fetch(`${API}/meter/readings/${id}`, { method: "DELETE", headers: authHeaders });
      const json = await resp.json();
      if (!resp.ok) throw new Error(json.error ?? "Could not delete.");
      await loadReadings();
    } catch (e) {
      toast({
        title: "Could not delete",
        description: e instanceof Error ? e.message : "Please try again.",
        variant: "destructive",
      });
    }
  }

  function handleReset() {
    setCurrReading("");
    setOtherCharges("0");
    setAnalysis(null);
    setError("");
    setPreviewUrl(null);
    setExtraction(null);
  }

  // ── Chart data ────────────────────────────────────────────────────────────

  const chartData = readings
    .filter((r) => r.unitsSinceLast != null && r.daysSinceLast != null && r.daysSinceLast > 0)
    .map((r) => ({
      date: r.readDate.slice(5),
      perDay: round2((r.unitsSinceLast as number) / (r.daysSinceLast as number)),
    }));

  const est = analysis?.estimate;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-foreground">Smart Meter Reading</h1>
        <p className="text-sm text-muted-foreground mt-0.5">
          Take a photo, check the number and save it. We remember your last reading, estimate your bill and warn you about high use.
        </p>
      </div>

      {/* Photo */}
      <Card>
        <CardContent className="pt-5">
          <p className="text-sm font-medium mb-3 flex items-center gap-2">
            <Camera className="h-4 w-4 text-primary" />
            Step 1: Photo of your meter (optional)
          </p>

          <div
            className={cn(
              "border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors",
              dragOver ? "border-primary bg-primary/5" : "border-border hover:border-primary/50 hover:bg-muted/30",
            )}
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
          >
            {uploading ? (
              <div className="flex flex-col items-center gap-3">
                <Loader2 className="h-8 w-8 text-primary animate-spin" />
                <p className="text-sm font-medium">Reading your meter...</p>
              </div>
            ) : previewUrl && extraction ? (
              <div className="space-y-3">
                <img src={previewUrl} alt="Meter" className="max-h-40 mx-auto rounded-lg object-contain" />
                <div className="flex items-center justify-center gap-2">
                  <Badge variant="secondary" className="gap-1">
                    <CheckCircle2 className="h-3 w-3 text-green-500" />
                    Detected: {extraction.current_reading}. Please check it against your meter.
                  </Badge>
                </div>
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 mx-auto transition-colors"
                  onClick={(e) => {
                    e.stopPropagation();
                    setPreviewUrl(null);
                    setExtraction(null);
                  }}
                >
                  <Upload className="h-3 w-3" /> Change photo
                </button>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-3">
                <div className="h-12 w-12 rounded-2xl bg-primary/10 flex items-center justify-center">
                  <Camera className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <p className="text-sm font-semibold">Drop meter photo here</p>
                  <p className="text-xs text-muted-foreground mt-1">The AI reads the number. You confirm it. JPG, PNG or WebP</p>
                </div>
                <Button variant="outline" size="sm" type="button">Browse File</Button>
              </div>
            )}
          </div>
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onFileChange} />
        </CardContent>
      </Card>

      {/* Form */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Step 2: Check the numbers</CardTitle>
          <CardDescription>
            {loadingReadings
              ? "Loading your saved readings..."
              : last
                ? `Your last saved reading is ${last.reading} on ${last.readDate}.`
                : "First time: tell us your previous reading and its date. We remember it after you save."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {!last && !loadingReadings && (
              <>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Previous reading</label>
                  <Input
                    placeholder="e.g. 3205.06"
                    value={prevReading}
                    onChange={(e) => setPrevReading(e.target.value)}
                    type="number"
                    data-testid="input-prev-reading"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Date of previous reading</label>
                  <Input
                    value={prevDate}
                    onChange={(e) => setPrevDate(e.target.value)}
                    type="date"
                    data-testid="input-prev-date"
                  />
                </div>
              </>
            )}

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Current reading</label>
              <div className="relative">
                <Zap className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  className="pl-9"
                  placeholder="e.g. 3263.07"
                  value={currReading}
                  onChange={(e) => setCurrReading(e.target.value)}
                  type="number"
                  data-testid="input-curr-reading"
                />
              </div>
              <p className="text-xs text-muted-foreground">
                The number on your meter now
                {extraction?.success && <span className="text-primary ml-1">(filled from photo)</span>}
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Date of this reading</label>
              <Input
                value={readDate}
                onChange={(e) => setReadDate(e.target.value)}
                type="date"
                data-testid="input-read-date"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Sanctioned load (kW)</label>
              <Input
                placeholder="e.g. 2"
                value={sanctionedLoad}
                onChange={(e) => setSanctionedLoad(e.target.value)}
                type="number"
                data-testid="input-sanctioned-load"
              />
              <p className="text-xs text-muted-foreground">Written as SAN LOAD on your bill. We remember it.</p>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Other charges (Rs, optional)</label>
              <Input
                placeholder="0"
                value={otherCharges}
                onChange={(e) => setOtherCharges(e.target.value)}
                type="number"
                data-testid="input-other-charges"
              />
              <p className="text-xs text-muted-foreground">FFCA, arrears or installments from your last bill</p>
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-2 text-destructive text-sm" data-testid="meter-error">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {error}
            </div>
          )}

          <div className="flex gap-2">
            <Button onClick={handleCalculate} disabled={calculating} className="gap-2 flex-1" data-testid="button-calculate">
              {calculating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Calculator className="h-4 w-4" />}
              Check my usage and bill
            </Button>
            {(analysis || previewUrl) && (
              <Button variant="outline" onClick={handleReset}>
                Reset
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Result */}
      {analysis && est && (
        <Card className="border-primary/30">
          <CardContent className="pt-6 space-y-5">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-primary" />
              <h2 className="font-semibold text-base">Your usage</h2>
              <Badge variant="secondary">Estimate</Badge>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-muted rounded-lg p-3 text-center">
                <p className="text-xs text-muted-foreground mb-1">Units used</p>
                <p className="text-xl font-bold">{analysis.units}</p>
              </div>
              <div className="bg-muted rounded-lg p-3 text-center">
                <p className="text-xs text-muted-foreground mb-1">Days</p>
                <p className="text-xl font-bold">{analysis.days}</p>
              </div>
              <div className="bg-muted rounded-lg p-3 text-center">
                <p className="text-xs text-muted-foreground mb-1">Per day</p>
                <p className="text-xl font-bold" data-testid="per-day">{round2(analysis.perDay)}</p>
              </div>
              <div className="bg-primary/10 rounded-lg p-3 text-center">
                <p className="text-xs text-muted-foreground mb-1">Estimated bill</p>
                <p className="text-xl font-bold text-primary" data-testid="estimated-total">{money(est.totalBill)}</p>
              </div>
            </div>

            {/* Warning or good news */}
            {analysis.changePct == null ? (
              <p className="text-sm text-muted-foreground">
                Save a few readings and we will compare each new one with your usual daily use, and warn you when it is high.
              </p>
            ) : analysis.changePct > 25 ? (
              <div className="flex gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" data-testid="usage-warning">
                <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
                <p>
                  <span className="font-semibold">High use:</span> you used {Math.round(analysis.changePct)}% more per day than
                  usual ({round2(analysis.usualPerDay as number)} units per day). Check the AC, geyser, iron and water motor.
                </p>
              </div>
            ) : analysis.changePct < -25 ? (
              <div className="flex gap-2 rounded-lg border p-3 text-sm">
                <TrendingUp className="h-4 w-4 text-primary shrink-0 mt-0.5 rotate-180" />
                <p>
                  Your use is {Math.round(-analysis.changePct)}% lower per day than usual ({round2(analysis.usualPerDay as number)} units per day).
                </p>
              </div>
            ) : (
              <div className="flex gap-2 rounded-lg border p-3 text-sm">
                <CheckCircle2 className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                <p>Your daily use is normal. Your usual is {round2(analysis.usualPerDay as number)} units per day.</p>
              </div>
            )}

            {/* Projection */}
            {analysis.projectedEstimate && (
              <div className="flex gap-2 rounded-lg bg-muted p-3 text-sm">
                <TrendingUp className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                <p>
                  At this rate, a 30-day month is about <span className="font-semibold">{analysis.projectedUnits} units</span> and
                  a bill of about <span className="font-semibold">{money(analysis.projectedEstimate.totalBill)}</span> (without FFCA or arrears).
                </p>
              </div>
            )}

            {/* Itemized bill */}
            <div>
              <Row label={`Energy charges (${est.units} units x Rs ${est.ratePerUnit})`} value={money(est.energyCharges)} />
              <Row label={`Fixed charges (${est.sanctionedLoadKw} kW)`} value={money(est.fixedCharges)} />
              <Row label="Fuel surcharge" value={money(est.fuelSurcharge)} />
              <Row label="Quarterly adjustment" value={money(est.quarterlyAdjustment)} />
              <Row label="Net electricity charges" value={money(est.netCharges)} bold />
              <Row label="Electricity duty" value={money(est.electricityDuty)} />
              <Row label="GST" value={money(est.gst)} />
              <Row label="Current bill" value={money(est.currentBill)} bold />
              {est.otherAdjustments > 0 && (
                <Row label="Other charges (FFCA, arrears)" value={money(est.otherAdjustments)} />
              )}
              <Row label="Estimated total" value={money(est.totalBill)} bold />
            </div>

            <ul className="text-xs text-muted-foreground space-y-1 list-disc pl-4">
              {est.assumptions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>

            <Button onClick={handleSave} disabled={saving} className="gap-2 w-full" data-testid="button-save-reading">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              Save this reading
            </Button>
          </CardContent>
        </Card>
      )}

      {/* History */}
      {readings.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Your saved readings</CardTitle>
            <CardDescription>These readings also feed your Forecast page with real dates.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {chartData.length >= 2 && (
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="perDay" name="Units per day" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-muted-foreground border-b">
                    <th className="py-2 pr-3">Date</th>
                    <th className="py-2 pr-3">Reading</th>
                    <th className="py-2 pr-3">Units</th>
                    <th className="py-2 pr-3">Days</th>
                    <th className="py-2 pr-3">Per day</th>
                    <th className="py-2 pr-3">Est. bill</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody>
                  {[...readings].reverse().map((r, index) => (
                    <tr key={r.id} className="border-b last:border-0">
                      <td className="py-2 pr-3">{r.readDate}</td>
                      <td className="py-2 pr-3">{r.reading}</td>
                      <td className="py-2 pr-3">{r.unitsSinceLast ?? "-"}</td>
                      <td className="py-2 pr-3">{r.daysSinceLast ?? "-"}</td>
                      <td className="py-2 pr-3">
                        {r.unitsSinceLast != null && r.daysSinceLast
                          ? round2(r.unitsSinceLast / r.daysSinceLast)
                          : "-"}
                      </td>
                      <td className="py-2 pr-3">{r.estimatedBill != null ? money(r.estimatedBill) : "-"}</td>
                      <td className="py-2 text-right">
                        {index === 0 && (
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => handleDelete(r.id)}
                            title="Delete latest reading"
                            data-testid="button-delete-reading"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}