import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateIescoBill, type BillSettings, type IescoEstimate, type SlabRule } from "./iescoBill";

// The same numbers as the tariff seed (IESCO unprotected domestic tariff, 2026)
const SLABS: SlabRule[] = [
  { label: "1-100 units", min: 1, max: 100, rate: 22.44, fixedPerKw: 275 },
  { label: "101-200 units", min: 101, max: 200, rate: 28.91, fixedPerKw: 300 },
  { label: "201-300 units", min: 201, max: 300, rate: 33.1, fixedPerKw: 350 },
  { label: "301-400 units", min: 301, max: 400, rate: 36.46, fixedPerKw: 400 },
  { label: "401-500 units", min: 401, max: 500, rate: 38.95, fixedPerKw: 500 },
  { label: "501-600 units", min: 501, max: 600, rate: 40.22, fixedPerKw: 675 },
  { label: "601-700 units", min: 601, max: 700, rate: 41.85, fixedPerKw: 675 },
  { label: "Above 700 units", min: 701, max: 99999, rate: 47.2, fixedPerKw: 675 },
];

const SETTINGS: BillSettings = {
  fcSurchargePerUnit: 3.23,
  quarterlyAdjustmentPerUnit: 0.5194,
  electricityDutyPercent: 1.5,
  gstPercent: 18,
  defaultSanctionedLoadKw: 2,
};

// Helper: the function returns an estimate or an error object
function estimate(units: number, options = {}): IescoEstimate {
  const result = estimateIescoBill(units, SLABS, SETTINGS, options);
  assert.ok(!("error" in result), "expected an estimate, got an error");
  return result as IescoEstimate;
}

function near(actual: number, expected: number, tolerance: number) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test("matches a real IESCO bill (Nov 2026: 58 units, 2 kW, FFCA Rs 448)", () => {
  const bill = estimate(58.01, { sanctionedLoadKw: 2, otherAdjustments: 448 });
  near(bill.netCharges, 2069, 1); // real bill: Net Electricity Charges 2069
  near(bill.taxes, 396, 1.5); // real bill: Taxes 396
  near(bill.currentBill, 2465, 1.5); // real bill: Current Bill 2465
  near(bill.totalBill, 2913, 1.5); // real bill: Grand Total 2913
});

test("fractional units are rounded to whole units", () => {
  assert.equal(estimate(58.01).units, 58);
  assert.equal(estimate(57.6).units, 58);
});

test("all units are charged at the rate of the slab the total falls in", () => {
  const bill = estimate(101);
  assert.equal(bill.slabLabel, "101-200 units");
  near(bill.energyCharges, 101 * 28.91, 0.01); // not step by step
});

test("slab edges: 100 units is the first slab and 101 units is the second", () => {
  assert.equal(estimate(100).slabLabel, "1-100 units");
  assert.equal(estimate(101).slabLabel, "101-200 units");
  assert.equal(estimate(701).slabLabel, "Above 700 units");
});

test("fixed charge grows with the sanctioned load", () => {
  const two = estimate(58, { sanctionedLoadKw: 2 });
  const three = estimate(58, { sanctionedLoadKw: 3 });
  near(three.fixedCharges, two.fixedCharges * 1.5, 0.01);
});

test("other charges (FFCA, arrears) are added exactly", () => {
  const without = estimate(150);
  const withExtra = estimate(150, { otherAdjustments: 500 });
  near(withExtra.totalBill - without.totalBill, 500, 0.01);
  assert.equal(withExtra.currentBill, without.currentBill); // they are not taxed
});

test("total is the sum of its parts", () => {
  const bill = estimate(250, { otherAdjustments: 100 });
  near(bill.netCharges, bill.energyCharges + bill.fixedCharges + bill.fuelSurcharge + bill.quarterlyAdjustment, 0.02);
  near(bill.currentBill, bill.netCharges + bill.taxes, 0.02);
  near(bill.totalBill, bill.currentBill + bill.otherAdjustments, 0.02);
});

test("bad input gives an error, not a wrong bill", () => {
  assert.deepEqual(estimateIescoBill(0, SLABS, SETTINGS), { error: "Units must be greater than 0" });
  assert.deepEqual(estimateIescoBill(-5, SLABS, SETTINGS), { error: "Units must be greater than 0" });
  assert.ok("error" in estimateIescoBill(NaN, SLABS, SETTINGS));
  assert.ok("error" in estimateIescoBill(50, [], SETTINGS));
});

test("bigger usage never gives a smaller bill", () => {
  let previous = 0;
  for (const units of [10, 50, 100, 101, 200, 201, 300, 301, 500, 700, 701, 1000]) {
    const total = estimate(units).totalBill;
    assert.ok(total > previous, `${units} units should cost more than the step before`);
    previous = total;
  }
});