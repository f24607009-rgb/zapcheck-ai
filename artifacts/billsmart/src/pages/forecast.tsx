import { useEffect, useState } from "react";
import { useListBills } from "@workspace/api-client-react";
import { useAuth } from "@/lib/auth";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from "recharts";
import { Brain, Loader2, Sparkles, Camera } from "lucide-react";

// Python ML service (uvicorn app.main:app --port 8000) and the Node API
const ML_URL = "http://localhost:8000";
const API = "http://localhost:8080/api";

// Monthly units from the IESCO bill history (Nov 2025 to Nov 2026), used as a demo
const DEMO_UNITS = [78, 65, 70, 70, 74, 102, 266, 251, 229, 130, 158, 60, 58];
const DEMO_LAST_MONTH = "2026-11";

type ForecastResult = {
  dates: string[];
  mlp_daily_kwh: number[];
  lstm_daily_kwh: number[];
  mlp_total_units: number;
  lstm_total_units: number;
  recent_average_kwh_per_day: number;
  elapsed_ms: number;
};

type ModelScore = {
  MAE: number;
  RMSE: number;
  ms_per_prediction?: number;
  parameters?: number;
  train_seconds?: number;
};

type SavedReading = { reading: number; readDate: string };

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function daysBetween(from: string, to: string) {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86400000);
}

// The month before today, as "YYYY-MM"
function previousMonth(): string {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${prev.getFullYear()}-${pad(prev.getMonth() + 1)}`;
}

// Spread each month's units evenly over its days, so the network gets a daily series
function monthlyToDaily(units: number[], lastMonth: string) {
  const [year, month] = lastMonth.split("-").map(Number);
  const daily: number[] = [];
  for (let k = 0; k < units.length; k++) {
    const monthsBefore = units.length - 1 - k;
    const first = new Date(Date.UTC(year, month - 1 - monthsBefore, 1));
    const days = new Date(
      Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
    ).getUTCDate();
    for (let i = 0; i < days; i++) daily.push(units[k] / days);
  }
  const lastDate = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return { daily, lastDate };
}

// Real dated meter readings: the units between two readings are spread over the days between them
function readingsToDaily(list: SavedReading[]) {
  const daily: number[] = [];
  for (let i = 1; i < list.length; i++) {
    const days = daysBetween(list[i - 1].readDate, list[i].readDate);
    if (days <= 0) continue;
    const perDay = (list[i].reading - list[i - 1].reading) / days;
    for (let d = 0; d < days; d++) daily.push(perDay);
  }
  const lastDate = list.length > 0 ? list[list.length - 1].readDate : "";
  return { daily, lastDate };
}

export default function ForecastPage() {
  const { token } = useAuth();
  const { data: billsData } = useListBills();

  const [unitsText, setUnitsText] = useState(DEMO_UNITS.join(", "));
  const [lastMonth, setLastMonth] = useState(previousMonth());
  const [result, setResult] = useState<ForecastResult | null>(null);
  const [source, setSource] = useState("");
  const [forecastBill, setForecastBill] = useState<number | null>(null);
  const [metrics, setMetrics] = useState<Record<string, ModelScore> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the model scores once when the page opens
  useEffect(() => {
    fetch(`${ML_URL}/forecast/metrics`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setMetrics(data))
      .catch(() => setMetrics(null));
  }, []);

  function useSavedBills() {
    const saved = [...(billsData?.bills ?? [])].reverse().map((b) => b.units); // oldest first
    if (saved.length === 0) {
      setError("You have no saved bills yet. Analyze a bill first, or use the demo data.");
      return;
    }
    setError(null);
    setUnitsText(saved.join(", "));
  }

  function useDemo() {
    setError(null);
    setUnitsText(DEMO_UNITS.join(", "));
    setLastMonth(DEMO_LAST_MONTH);
  }

  // Send the daily series to the Python service and show the answer
  async function requestForecast(daily: number[], lastDate: string, sourceText: string) {
    const res = await fetch(`${ML_URL}/forecast/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ daily_kwh: daily, last_date: lastDate, horizon: 30 }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      const detail = body?.detail;
      throw new Error(
        typeof detail === "string" ? detail : detail ? JSON.stringify(detail) : `Server error ${res.status}`,
      );
    }
    const data = (await res.json()) as ForecastResult;
    setResult(data);
    setSource(sourceText);

    // Turn the forecast units into an estimated bill (same calculator as the Meter page)
    setForecastBill(null);
    try {
      let load = 2;
      try {
        load = parseFloat(localStorage.getItem("zapcheck-load") ?? "2") || 2;
      } catch {
        /* ignore */
      }
      const average = Math.round((data.mlp_total_units + data.lstm_total_units) / 2);
      const est = await fetch(`${API}/bills/estimate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ units: average, sanctionedLoadKw: load }),
      });
      if (est.ok) setForecastBill((await est.json()).totalBill);
    } catch {
      /* the bill is a bonus, ignore errors */
    }
  }

  function showError(e: unknown) {
    const message = e instanceof Error ? e.message : "Unknown error";
    setError(
      message.includes("Failed to fetch")
        ? "Cannot reach a server. Check that the ML service (port 8000) and the API (port 8080) are running."
        : message,
    );
  }

  async function runForecast() {
    setError(null);
    setResult(null);

    const tokens = unitsText.split(/[\s,;]+/).filter((t) => t.trim() !== "");
    const units = tokens.map(Number);
    if (units.some((n) => !Number.isFinite(n) || n < 0)) {
      setError("Please type only numbers (units per month), separated by commas.");
      return;
    }
    if (units.length < 3) {
      setError("Please give at least 3 months of units.");
      return;
    }

    const { daily, lastDate } = monthlyToDaily(units, lastMonth);
    setLoading(true);
    try {
      await requestForecast(daily, lastDate, `${units.length} months of units (spread evenly over each month)`);
    } catch (e) {
      showError(e);
    } finally {
      setLoading(false);
    }
  }

  async function runForecastFromReadings() {
    setError(null);
    setResult(null);
    if (!token) return;

    setLoading(true);
    try {
      const resp = await fetch(`${API}/meter/readings`, { headers: { Authorization: `Bearer ${token}` } });
      const json = await resp.json();
      const list: SavedReading[] = json.readings ?? [];
      const { daily, lastDate } = readingsToDaily(list);

      if (list.length < 2) {
        setError("You have no saved readings yet. Save at least 2 readings on the Meter Reading page first.");
        return;
      }
      if (daily.length < 30) {
        setError(
          `The forecast needs at least 30 days of readings. Your saved readings cover ${daily.length} days. Save another reading later.`,
        );
        return;
      }
      await requestForecast(
        daily,
        lastDate,
        `your ${list.length} saved meter readings (${daily.length} real days)`,
      );
    } catch (e) {
      showError(e);
    } finally {
      setLoading(false);
    }
  }

  const chartData = result
    ? result.dates.map((d, i) => ({
        date: d.slice(5),
        MLP: result.mlp_daily_kwh[i],
        LSTM: result.lstm_daily_kwh[i],
      }))
    : [];

  const average = result ? Math.round((result.mlp_total_units + result.lstm_total_units) / 2) : 0;
  const scoreRows = metrics ? Object.entries(metrics) : [];
  const bestMae = scoreRows.length ? Math.min(...scoreRows.map(([, s]) => s.MAE)) : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Brain className="h-6 w-6 text-primary" />
          Forecast
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Our neural networks (MLP and LSTM) predict how many units you will use in the next 30 days.
        </p>
      </div>

      <Card className="border-primary/40">
        <CardContent className="pt-6 flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm">
            <p className="font-medium flex items-center gap-2">
              <Camera className="h-4 w-4 text-primary" />
              Best way: use your saved meter readings
            </p>
            <p className="text-muted-foreground mt-1">
              Real dates and real units from the Meter Reading page. Needs readings that cover 30 days or more.
            </p>
          </div>
          <Button onClick={runForecastFromReadings} disabled={loading} data-testid="button-forecast-readings">
            {loading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Sparkles className="h-4 w-4 mr-2" />}
            Forecast from my readings
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Or type your monthly units</CardTitle>
          <CardDescription>
            Type your units for each month, oldest first. We spread each month evenly over its days,
            so this is an estimate.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
            <div className="space-y-2">
              <Label htmlFor="units">Units per month (separated by commas)</Label>
              <Textarea
                id="units"
                rows={3}
                value={unitsText}
                onChange={(e) => setUnitsText(e.target.value)}
                data-testid="input-units"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="lastMonth">Month of the last value</Label>
              <Input
                id="lastMonth"
                type="month"
                value={lastMonth}
                onChange={(e) => setLastMonth(e.target.value)}
                data-testid="input-last-month"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button onClick={runForecast} disabled={loading} data-testid="button-forecast">
              {loading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Sparkles className="h-4 w-4 mr-2" />}
              Forecast next 30 days
            </Button>
            <Button variant="outline" onClick={useSavedBills} data-testid="button-saved">
              Use my saved bills
            </Button>
            <Button variant="outline" onClick={useDemo} data-testid="button-demo">
              Load IESCO demo (13 months)
            </Button>
          </div>

          {error && (
            <p className="text-sm text-destructive" data-testid="forecast-error">
              {error}
            </p>
          )}
        </CardContent>
      </Card>

      {result && (
        <>
          <p className="text-sm text-muted-foreground">Forecast based on {source}.</p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Card>
              <CardContent className="pt-6">
                <p className="text-xs text-muted-foreground">MLP forecast</p>
                <p className="text-3xl font-bold" data-testid="mlp-total">{result.mlp_total_units}</p>
                <p className="text-xs text-muted-foreground">units in 30 days</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <p className="text-xs text-muted-foreground">LSTM forecast</p>
                <p className="text-3xl font-bold" data-testid="lstm-total">{result.lstm_total_units}</p>
                <p className="text-xs text-muted-foreground">units in 30 days</p>
              </CardContent>
            </Card>
            <Card className="border-primary">
              <CardContent className="pt-6">
                <p className="text-xs text-muted-foreground">Average of both</p>
                <p className="text-3xl font-bold text-primary" data-testid="average-total">{average}</p>
                <p className="text-xs text-muted-foreground">
                  units in 30 days (made in {result.elapsed_ms} ms)
                </p>
                {forecastBill != null && (
                  <p className="text-sm mt-2" data-testid="forecast-bill">
                    Estimated bill:{" "}
                    <span className="font-semibold">Rs. {Math.round(forecastBill).toLocaleString()}</span>
                    <span className="text-xs text-muted-foreground"> (without FFCA or arrears)</span>
                  </p>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Predicted units per day</CardTitle>
              <CardDescription>
                Your recent average is {result.recent_average_kwh_per_day} units per day.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Legend />
                    <Line type="monotone" dataKey="MLP" stroke="#10b981" dot={false} strokeWidth={2} />
                    <Line type="monotone" dataKey="LSTM" stroke="#3b82f6" dot={false} strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </>
      )}

      {scoreRows.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">How good are our models?</CardTitle>
            <CardDescription>
              Scores on test days the models never saw (UCI household, units per day). Lower error is better.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-muted-foreground border-b">
                    <th className="py-2 pr-4">Model</th>
                    <th className="py-2 pr-4">MAE</th>
                    <th className="py-2 pr-4">RMSE</th>
                    <th className="py-2 pr-4">Speed (ms per prediction)</th>
                    <th className="py-2 pr-4">Weights</th>
                  </tr>
                </thead>
                <tbody>
                  {scoreRows.map(([name, s]) => (
                    <tr key={name} className="border-b last:border-0">
                      <td className="py-2 pr-4 font-medium">
                        {name}
                        {s.MAE === bestMae && <Badge className="ml-2">best MAE</Badge>}
                      </td>
                      <td className="py-2 pr-4">{s.MAE.toFixed(3)}</td>
                      <td className="py-2 pr-4">{s.RMSE.toFixed(3)}</td>
                      <td className="py-2 pr-4">
                        {s.ms_per_prediction !== undefined ? s.ms_per_prediction.toFixed(4) : "-"}
                      </td>
                      <td className="py-2 pr-4">{s.parameters ?? "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      <p className="text-xs text-muted-foreground">
        This is an educational estimate, not an official bill. The networks were trained on the public UCI
        household dataset and each forecast is scaled to your own average use.
      </p>
    </div>
  );
}