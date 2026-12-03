/**
 * `pnpm stock:check`
 *
 * Checks the stock ledger invariant (rule 10): every batch's quantity_on_hand equals the sum of
 * its stock movements. Exits 1 and lists the batch ids (opaque, no patient data) if any differ.
 * Run it after a restore and from the nightly job; any drift is an incident.
 */
import "dotenv/config";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? "", max: 1 });
try {
  const { rows } = await pool.query<{ batch_id: string; quantity_on_hand: number; ledger_sum: number }>(
    "SELECT batch_id, quantity_on_hand, ledger_sum FROM stock_ledger_drift ORDER BY batch_id",
  );
  const { rows: totals } = await pool.query<{ batches: number }>("SELECT count(*)::int AS batches FROM stock_batch");
  if (rows.length === 0) {
    console.log(`OK: ${totals[0]!.batches} batch(es); every quantity matches its ledger.`);
  } else {
    console.error(`DRIFT: ${rows.length} batch(es) differ from their ledger:`);
    for (const row of rows) console.error(`  ${row.batch_id}: on hand ${row.quantity_on_hand}, ledger ${row.ledger_sum}`);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
