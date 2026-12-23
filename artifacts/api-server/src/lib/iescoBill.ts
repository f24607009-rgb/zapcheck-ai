/**
 * IESCO domestic bill estimator (unprotected consumers).
 *
 * A pure calculation with no database, so it is easy to test.
 * Method (checked against a real IESCO bill, Nov 2026):
 *   energy       = units x rate of the slab the TOTAL units fall in
 *   fixed        = sanctioned load (kW) x fixed charge per kW of that slab
 *   fuel + QTA   = units x two per-unit adjustments
 *   net          = energy + fixed + fuel + QTA
 *   electricity duty = % of energy charges
 *   GST          = % of (net + electricity duty)
 *   total        = net + duty + GST + other adjustments typed by the user (FFCA, arrears)
 */

export type SlabRule = {
  label: string;
  min: number;
  max: number;
  rate: number; // Rs per unit
  fixedPerKw: number; // Rs per kW of sanctioned load, per month
};

export type BillSettings = {
  fcSurchargePerUnit: number;
  quarterlyAdjustmentPerUnit: number;
  electricityDutyPercent: number;
  gstPercent: number;
  defaultSanctionedLoadKw: number;
};

export type IescoEstimate = {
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

const round2 = (n: number) => Math.round(n * 100) / 100;

export function estimateIescoBill(
  rawUnits: number,
  slabs: SlabRule[],
  settings: BillSettings,
  options: { sanctionedLoadKw?: number; otherAdjustments?: number } = {},
): IescoEstimate | { error: string } {
  const units = Math.round(rawUnits);
  if (!Number.isFinite(units) || units <= 0) return { error: "Units must be greater than 0" };
  if (slabs.length === 0) return { error: "Tariff data not available. Please contact support." };

  const sanctionedLoadKw = options.sanctionedLoadKw ?? settings.defaultSanctionedLoadKw;
  const otherAdjustments = options.otherAdjustments ?? 0;

  const sorted = [...slabs].sort((a, b) => a.min - b.min);
  const slab = sorted.find((s) => units <= s.max) ?? sorted[sorted.length - 1];

  const energy = units * slab.rate;
  const fixed = sanctionedLoadKw * slab.fixedPerKw;
  const fuel = units * settings.fcSurchargePerUnit;
  const quarterly = units * settings.quarterlyAdjustmentPerUnit;
  const net = energy + fixed + fuel + quarterly;

  const duty = (energy * settings.electricityDutyPercent) / 100;
  const gst = ((net + duty) * settings.gstPercent) / 100;
  const taxes = duty + gst;
  const currentBill = net + taxes;
  const total = currentBill + otherAdjustments;

  return {
    units,
    slabLabel: slab.label,
    ratePerUnit: slab.rate,
    sanctionedLoadKw,
    energyCharges: round2(energy),
    fixedCharges: round2(fixed),
    fuelSurcharge: round2(fuel),
    quarterlyAdjustment: round2(quarterly),
    netCharges: round2(net),
    electricityDuty: round2(duty),
    gst: round2(gst),
    taxes: round2(taxes),
    currentBill: round2(currentBill),
    otherAdjustments: round2(otherAdjustments),
    totalBill: round2(total),
    assumptions: [
      `Unprotected domestic consumer (tariff A-1a). All ${units} units are charged at Rs ${slab.rate} (${slab.label}).`,
      `Fixed charge: ${sanctionedLoadKw} kW x Rs ${slab.fixedPerKw} per kW.`,
      `Fuel surcharge Rs ${settings.fcSurchargePerUnit} and quarterly adjustment Rs ${settings.quarterlyAdjustmentPerUnit} per unit.`,
      `Electricity duty ${settings.electricityDutyPercent}% of energy charges, then GST ${settings.gstPercent}%.`,
      "FFCA, arrears and other lines on your bill are not predicted. Type them in to include them.",
    ],
  };
}