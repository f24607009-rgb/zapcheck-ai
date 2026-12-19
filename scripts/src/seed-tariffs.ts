import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set in this terminal.");
  process.exit(1);
}

const sql = postgres(url);

async function seed() {
  console.log("Seeding tariff data...");

  // Remove old slabs so the script can be run again safely
  await sql`DELETE FROM tariffs`;

  // Energy price slabs (taken from the old project script)
  await sql`
    INSERT INTO tariffs (slab_label, min_units, max_units, rate_per_unit, is_active)
    VALUES
      ('1-100 Units', 0, 100, 19.00, true),
      ('101-200 Units', 101, 200, 24.43, true),
      ('201-300 Units', 201, 300, 29.15, true),
      ('301-400 Units', 301, 400, 34.51, true),
      ('401-500 Units', 401, 500, 40.08, true),
      ('501-600 Units', 501, 600, 42.25, true),
      ('601-700 Units', 601, 700, 42.25, true),
      ('700+ Units', 701, 99999, 45.78, true)
  `;

  // Other charges used by the bill calculator
  await sql`
    INSERT INTO fixed_charges (charge_name, charge_value, description, is_active)
    VALUES
      ('meter_rent', 35, 'Monthly meter rent (Rs)', true),
      ('gst_percent', 17, 'General sales tax (%)', true),
      ('fca_per_unit', 1.87, 'Fuel charges adjustment (Rs per unit)', true)
    ON CONFLICT (charge_name) DO UPDATE SET
      charge_value = EXCLUDED.charge_value,
      description = EXCLUDED.description,
      is_active = true
  `;

  const [slabs] = await sql`SELECT count(*)::int AS n FROM tariffs`;
  const [charges] = await sql`SELECT count(*)::int AS n FROM fixed_charges`;
  console.log(`Done. Tariff slabs: ${slabs.n}, other charges: ${charges.n}`);

  await sql.end();
}

seed().catch((e) => {
  console.error(e);
  process.exit(1);
});