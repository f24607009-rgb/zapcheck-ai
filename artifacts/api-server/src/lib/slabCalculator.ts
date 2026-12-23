import { db, tariffsTable, fixedChargesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  estimateIescoBill,
  type BillSettings,
  type IescoEstimate,
  type SlabRule,
} from "./iescoBill";

type SlabBreakdown = { label: string; units: number; rate: number; charge: number };

// The old field names are kept so the rest of the app keeps working:
//   meterRent = fixed charges, fca = fuel surcharge + quarterly adjustment,
//   subtotal = net electricity charges, gst = electricity duty + GST.
export type BillCalculation = {
  units: number;
  energyCharges: number;
  meterRent: number;
  fca: number;
  subtotal: number;
  gst: number;
  totalBill: number;
  slabBreakdown: SlabBreakdown[];
  detail: IescoEstimate;
};

type OverchargeResult = BillCalculation & {
  billedAmount: number;
  expectedAmount: number;
  difference: number;
  isOvercharged: boolean;
  message: string;
};

type Config = { slabs: SlabRule[]; settings: BillSettings };

const round2 = (n: number) => Math.round(n * 100) / 100;

let cache: Config | null = null;

export function invalidateCache(): void {
  cache = null;
}

async function loadConfig(): Promise<Config> {
  if (cache) return cache;

  const slabRows = await db
    .select()
    .from(tariffsTable)
    .where(eq(tariffsTable.isActive, true))
    .orderBy(tariffsTable.minUnits);

  const chargeRows = await db
    .select()
    .from(fixedChargesTable)
    .where(eq(fixedChargesTable.isActive, true));

  const charges: Record<string, number> = {};
  for (const c of chargeRows) charges[c.chargeName] = parseFloat(c.chargeValue);

  // The fixed charge per kW of each slab is stored as fixed_per_kw_slab_1, _2, ...
  const slabs: SlabRule[] = slabRows.map((s, i) => ({
    label: s.slabLabel,
    min: s.minUnits,
    max: s.maxUnits,
    rate: parseFloat(s.ratePerUnit),
    fixedPerKw: charges[`fixed_per_kw_slab_${i + 1}`] ?? 0,
  }));

  const settings: BillSettings = {
    fcSurchargePerUnit: charges["fc_surcharge_per_unit"] ?? 3.23,
    quarterlyAdjustmentPerUnit: charges["quarterly_adjustment_per_unit"] ?? 0.5194,
    electricityDutyPercent: charges["electricity_duty_percent"] ?? 1.5,
    gstPercent: charges["gst_percent"] ?? 18,
    defaultSanctionedLoadKw: charges["default_sanctioned_load_kw"] ?? 2,
  };

  cache = { slabs, settings };
  return cache;
}

export async function calculateBill(
  units: number,
  options: { sanctionedLoadKw?: number; otherAdjustments?: number } = {},
): Promise<BillCalculation | { error: string }> {
  const { slabs, settings } = await loadConfig();
  const detail = estimateIescoBill(units, slabs, settings, options);
  if ("error" in detail) return detail;

  return {
    units: detail.units,
    energyCharges: detail.energyCharges,
    meterRent: detail.fixedCharges,
    fca: round2(detail.fuelSurcharge + detail.quarterlyAdjustment),
    subtotal: detail.netCharges,
    gst: detail.taxes,
    totalBill: detail.totalBill,
    slabBreakdown: [
      {
        label: detail.slabLabel,
        units: detail.units,
        rate: detail.ratePerUnit,
        charge: detail.energyCharges,
      },
    ],
    detail,
  };
}

export async function checkOvercharge(
  units: number,
  billedAmount: number,
): Promise<OverchargeResult | { error: string }> {
  const calc = await calculateBill(units);
  if ("error" in calc) return calc;

  const expected = calc.totalBill;
  const diff = round2(billedAmount - expected);
  const over = diff > 50;

  return {
    ...calc,
    billedAmount,
    expectedAmount: expected,
    difference: diff,
    isOvercharged: over,
    message: over
      ? `Billed amount is Rs. ${diff} higher than our estimate. Check your bill for FFCA, arrears or other adjustments, which this estimate does not include.`
      : "Bill amount looks correct",
  };
}