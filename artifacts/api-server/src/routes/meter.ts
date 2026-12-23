import { Router } from "express";
import path from "path";
import fs from "fs";
import multer from "multer";
import { and, asc, desc, eq } from "drizzle-orm";
import { db, meterReadingsTable } from "@workspace/db";
import { requireAuth, getAuthUserId } from "../lib/auth";
import { extractMeterReading } from "../lib/groq";

const router: Router = Router();

// Uploads directory setup
const workspaceRoot = process.cwd().endsWith(path.join("artifacts", "api-server"))
  ? path.resolve(process.cwd(), "../..")
  : process.cwd();
const uploadsDir = path.resolve(workspaceRoot, "artifacts/api-server/uploads");
fs.mkdirSync(uploadsDir, { recursive: true });

const upload = multer({
  dest: uploadsDir,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error("Only JPG, PNG, and WebP images are supported."));
  },
});

// ── Meter image upload endpoint ──────────────────────────────────────────────

router.post("/meter/upload", requireAuth, upload.single("file"), async (req, res): Promise<void> => {
  if (!req.file) {
    res.status(400).json({ error: "Please upload an image file." });
    return;
  }

  const filePath = req.file.path;
  const mimeType = req.file.mimetype;

  try {
    const imageBuffer = fs.readFileSync(filePath);
    const result = await extractMeterReading(imageBuffer, mimeType);
    fs.unlinkSync(filePath);
    res.json(result);
  } catch (err) {
    try { fs.unlinkSync(filePath); } catch {}
    res.status(503).json({
      success: false,
      confidence: 0,
      current_reading: null,
      error: "Could not process image. Please enter reading manually.",
    });
  }
});

// ── Saved meter readings (history) ───────────────────────────────────────────

const round2 = (n: number) => Math.round(n * 100) / 100;

function isValidDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  );
}

function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86400000);
}

function toApi(row: typeof meterReadingsTable.$inferSelect) {
  return {
    id: row.id,
    reading: Number(row.reading),
    readDate: row.readDate,
    unitsSinceLast: row.unitsSinceLast === null ? null : Number(row.unitsSinceLast),
    daysSinceLast: row.daysSinceLast,
    estimatedBill: row.estimatedBill === null ? null : Number(row.estimatedBill),
  };
}

// List all saved readings, oldest first
router.get("/meter/readings", requireAuth, async (req, res): Promise<void> => {
  const userId = getAuthUserId(req);
  const rows = await db
    .select()
    .from(meterReadingsTable)
    .where(eq(meterReadingsTable.userId, userId))
    .orderBy(asc(meterReadingsTable.readDate), asc(meterReadingsTable.id));
  res.json({ readings: rows.map(toApi) });
});

// Save a new reading
router.post("/meter/readings", requireAuth, async (req, res): Promise<void> => {
  const userId = getAuthUserId(req);

  const reading = Number(req.body?.reading);
  const readDate = req.body?.readDate;
  const rawBill = req.body?.estimatedBill;
  const estimatedBill = rawBill === undefined || rawBill === null ? null : Number(rawBill);

  if (!Number.isFinite(reading) || reading < 0 || reading > 99999999) {
    res.status(400).json({ error: "Reading must be a number of 0 or more." });
    return;
  }
  if (!isValidDate(readDate)) {
    res.status(400).json({ error: "Date must look like 2026-11-28." });
    return;
  }
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  if (readDate > tomorrow) {
    res.status(400).json({ error: "The date cannot be in the future." });
    return;
  }
  if (estimatedBill !== null && (!Number.isFinite(estimatedBill) || estimatedBill < 0)) {
    res.status(400).json({ error: "Estimated bill must be 0 or more." });
    return;
  }

  const [last] = await db
    .select()
    .from(meterReadingsTable)
    .where(eq(meterReadingsTable.userId, userId))
    .orderBy(desc(meterReadingsTable.readDate), desc(meterReadingsTable.id))
    .limit(1);

  let unitsSinceLast: number | null = null;
  let daysSinceLast: number | null = null;

  if (last) {
    const lastReading = Number(last.reading);
    daysSinceLast = daysBetween(last.readDate, readDate);

    if (daysSinceLast < 0) {
      res.status(400).json({ error: `The date is earlier than your latest saved reading (${last.readDate}).` });
      return;
    }
    if (daysSinceLast === 0) {
      res.status(409).json({ error: "You already saved a reading for this date. Use a later date or delete the latest reading first." });
      return;
    }
    if (reading < lastReading) {
      res.status(400).json({
        error: `This reading is lower than your latest saved reading (${lastReading}). Check the digits. If your meter was replaced, delete the old readings first.`,
      });
      return;
    }
    unitsSinceLast = round2(reading - lastReading);
  }

  const [saved] = await db
    .insert(meterReadingsTable)
    .values({
      userId,
      reading: reading.toFixed(2),
      readDate,
      unitsSinceLast: unitsSinceLast === null ? null : unitsSinceLast.toFixed(2),
      daysSinceLast,
      estimatedBill: estimatedBill === null ? null : estimatedBill.toFixed(2),
    })
    .returning();

  res.status(201).json(toApi(saved));
});

// Delete the latest reading only (so the "units since last" of later rows never goes wrong)
router.delete("/meter/readings/:id", requireAuth, async (req, res): Promise<void> => {
  const userId = getAuthUserId(req);
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Invalid id." });
    return;
  }

  const [latest] = await db
    .select()
    .from(meterReadingsTable)
    .where(eq(meterReadingsTable.userId, userId))
    .orderBy(desc(meterReadingsTable.readDate), desc(meterReadingsTable.id))
    .limit(1);

  if (!latest || latest.id !== id) {
    res.status(400).json({ error: "Only your latest reading can be deleted." });
    return;
  }

  await db
    .delete(meterReadingsTable)
    .where(and(eq(meterReadingsTable.id, id), eq(meterReadingsTable.userId, userId)));
  res.json({ message: "Reading deleted." });
});

export default router;