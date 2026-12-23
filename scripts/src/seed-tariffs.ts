import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set in this terminal.");
  process.exit(1);
}

const sql = postgres(url);

// IESCO unprotected domestic tariff (SRO 279(I)/2026, effective Feb 2026)
// [label, min units, max units, Rs per unit, fixed charge in Rs per kW per month]
const SLABS: Array<[string, number, number, number, number]> = [
  ["1-100 Units", 1, 100, 22.44, 275],
  ["101-200 Units", 101, 200, 28.91, 300],
  ["201-300 Units", 201, 300, 33.1, 350],
  ["301-400 Units", 301, 400, 36.46, 400],
  ["401-500 Units", 401, 500, 38.95, 500],
  ["501-600 Units", 501, 600, 40.22, 675],
  ["601-700 Units", 601, 700, 41.85, 675],
  ["Above 700 Units", 701, 99999, 47.2, 675],
];

// Other settings used by the bill estimator [name, value, description]
const SETTINGS: Array<[string, number, string]> = [
  ["fc_surcharge_per_unit", 3.23, "Fuel charge surcharge, Rs per unit (unprotected)"],
  ["quarterly_adjustment_per_unit", 0.5194, "Quarterly tariff adjustment, Rs per unit (Sep-Nov 2026)"],
  ["electricity_duty_percent", 1.5, "Electricity duty, percent of energy charges"],
  ["gst_percent", 18, "General sales tax, percent"],
  ["default_sanctioned_load_kw", 2, "Sanctioned load used when none is given, in kW"],
];

async function seed() {
  console.log("Seeding tariff data...");

  await sql`DELETE FROM tariffs`;
  await sql`DELETE FROM fixed_charges`;

  for (const [label, min, max, rate] of SLABS) {
    await sql`
      INSERT INTO tariffs (slab_label, min_units, max_units, rate_per_unit, is_active, effective_from)
      VALUES (${label}, ${min}, ${max}, ${rate}, true, '2026-02-01')
    `;
  }

  const charges: Array<[string, number, string]> = [
    ...SLABS.map(([label, , , , fixed], i): [string, number, string] => [
      `fixed_per_kw_slab_${i + 1}`,
      fixed,
      `Fixed charge, Rs per kW of sanctioned load (${label})`,
    ]),
    ...SETTINGS,
  ];

  for (const [name, value, description] of charges) {
    await sql`
      INSERT INTO fixed_charges (charge_name, charge_value, description, is_active)
      VALUES (${name}, ${value}, ${description}, true)
    `;
  }

  const [slabs] = await sql`SELECT count(*)::int AS n FROM tariffs`;
  const [others] = await sql`SELECT count(*)::int AS n FROM fixed_charges`;
  console.log(`Done. Tariff slabs: ${slabs.n}, charges and settings: ${others.n}`);

  await sql.end();
}

seed().catch((e) => {
  console.error(e);
  process.exit(1);
});