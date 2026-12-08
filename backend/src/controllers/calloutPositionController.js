const prisma = require('../db');

let ensureTablePromise = null;

/**
 * Retry helper for Neon serverless transient/idle connection drops
 */
async function withNeonRetry(operation) {
  try {
    return await operation();
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    const isTransient =
      err?.code === 'P1017' ||
      err?.code === 'P2024' ||
      msg.includes('closed') ||
      msg.includes('connection') ||
      msg.includes('timeout');
    if (!isTransient) throw err;
    return await operation();
  }
}

/**
 * Ensure isolated `pdf_callout_positions` table exists in PostgreSQL Neon
 * without touching any existing Prisma tables or work logs.
 */
async function ensureCalloutPositionsTable() {
  if (!ensureTablePromise) {
    ensureTablePromise = withNeonRetry(() =>
      prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS pdf_callout_positions (
          year INTEGER NOT NULL,
          target_id TEXT NOT NULL,
          x DOUBLE PRECISION NOT NULL,
          y DOUBLE PRECISION NOT NULL,
          updated_at TIMESTAMPTZ DEFAULT NOW(),
          PRIMARY KEY (year, target_id)
        )
      `)
    ).catch((err) => {
      ensureTablePromise = null;
      throw err;
    });
  }
  return ensureTablePromise;
}

/**
 * Normalize single or batch position items into validated [{ year, targetId, x, y }]
 */
function parsePositionPayloads(body) {
  let rawItems = [];

  if (Array.isArray(body)) {
    rawItems = body;
  } else if (body && Array.isArray(body.positions)) {
    rawItems = body.positions;
  } else if (body && body.positionsByYear && typeof body.positionsByYear === 'object') {
    Object.entries(body.positionsByYear).forEach(([yearKey, cards]) => {
      if (!cards || typeof cards !== 'object') return;
      Object.entries(cards).forEach(([targetId, coords]) => {
        if (!coords || typeof coords !== 'object') return;
        rawItems.push({
          year: yearKey,
          targetId,
          x: coords.x,
          y: coords.y,
        });
      });
    });
  } else if (body && typeof body === 'object') {
    rawItems = [body];
  }

  const valid = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const year = parseInt(item.year, 10);
    const targetId = String(item.targetId ?? item.target_id ?? '').trim();
    const x = Number(item.x);
    const y = Number(item.y);

    if (
      Number.isInteger(year) &&
      year >= 1900 &&
      year <= 2200 &&
      targetId.length > 0 &&
      Number.isFinite(x) &&
      Number.isFinite(y)
    ) {
      valid.push({ year, targetId, x, y });
    }
  }

  return valid;
}

/**
 * GET /api/callout-positions
 * Returns all saved callout coordinates grouped as { [year]: { [targetId]: { x, y } } }
 */
exports.getCalloutPositions = async (req, res) => {
  try {
    await ensureCalloutPositionsTable();

    const rows = await withNeonRetry(() =>
      prisma.$queryRawUnsafe(`
        SELECT year, target_id, x, y, updated_at
        FROM pdf_callout_positions
        ORDER BY year ASC, target_id ASC
      `)
    );

    const grouped = {};
    for (const row of rows) {
      const yKey = String(row.year);
      if (!grouped[yKey]) grouped[yKey] = {};
      grouped[yKey][row.target_id] = {
        x: Number(row.x),
        y: Number(row.y),
      };
    }

    res.json({
      success: true,
      count: rows.length,
      data: grouped,
    });
  } catch (error) {
    console.error('Error fetching callout positions:', error);
    res.status(500).json({
      success: false,
      message: 'Gagal mengambil posisi callout dari database',
    });
  }
};

/**
 * PUT /api/callout-positions
 * Supports saving a single coordinate { year, targetId, x, y } or batch payloads.
 */
exports.upsertCalloutPositions = async (req, res) => {
  try {
    await ensureCalloutPositionsTable();

    const items = parsePositionPayloads(req.body);
    if (items.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Payload posisi callout tidak valid (wajib berisi year, targetId, x, y)',
      });
    }

    await withNeonRetry(() =>
      prisma.$transaction(
        items.map((item) =>
          prisma.$executeRawUnsafe(
            `
              INSERT INTO pdf_callout_positions (year, target_id, x, y, updated_at)
              VALUES ($1, $2, $3, $4, NOW())
              ON CONFLICT (year, target_id)
              DO UPDATE SET x = EXCLUDED.x, y = EXCLUDED.y, updated_at = NOW()
            `,
            item.year,
            item.targetId,
            item.x,
            item.y
          )
        )
      )
    );

    res.status(200).json({
      success: true,
      saved: items.length,
      data: items,
    });
  } catch (error) {
    console.error('Error saving callout positions:', error);
    res.status(500).json({
      success: false,
      message: 'Gagal menyimpan posisi callout ke database',
    });
  }
};
