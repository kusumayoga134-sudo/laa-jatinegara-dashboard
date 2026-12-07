/**
 * Clean Sync 171 Baris Excel (2022 - 2026) -> PostgreSQL Neon (Prisma)
 * Sumber: RIWAYAT PEKERJAAN JLAA WILAYAH UPT RESOR LAA 1.9 JNG_2.xlsx (media_1796658761060_a6d2b67f.xlsx)
 * Strict 1-to-1 Exact ID Binding ke ALL_TRACK_LINES (62 targetId unik, 0 duplikat).
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

require('dotenv').config({ path: path.join(__dirname, '../.env') });
const prisma = require('../src/db');

const DEFAULT_XLSX_PATH =
  'C:/Users/YOGA/.gemini/antigravity/brain/9cab1655-30f7-48f5-9398-0e382a3629b1/.user_uploaded/media_1796658761060_a6d2b67f.xlsx';

const MONTH_NAMES_ID = [
  'JANUARI', 'FEBRUARI', 'MARET', 'APRIL', 'MEI', 'JUNI',
  'JULI', 'AGUSTUS', 'SEPTEMBER', 'OKTOBER', 'NOVEMBER', 'DESEMBER',
];

function readZipEntries(buffer) {
  const entries = new Map();
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('File XLSX tidak valid (EOCD ZIP tidak ditemukan)');
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) break;
    const cm = buffer.readUInt16LE(ptr + 10);
    const cs = buffer.readUInt32LE(ptr + 20);
    const fnLen = buffer.readUInt16LE(ptr + 28);
    const exLen = buffer.readUInt16LE(ptr + 30);
    const cmLen = buffer.readUInt16LE(ptr + 32);
    const lho = buffer.readUInt32LE(ptr + 42);
    const fn = buffer.toString('utf8', ptr + 46, ptr + 46 + fnLen);
    ptr += 46 + fnLen + exLen + cmLen;
    if (buffer.readUInt32LE(lho) !== 0x04034b50) continue;
    const lnl = buffer.readUInt16LE(lho + 26);
    const lel = buffer.readUInt16LE(lho + 28);
    const ds = lho + 30 + lnl + lel;
    const slice = buffer.subarray(ds, ds + cs);
    entries.set(fn, cm === 0 ? slice : zlib.inflateRawSync(slice));
  }
  return entries;
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function colRefToIndex(ref) {
  const m = String(ref || '').match(/^([A-Za-z]+)/);
  if (!m) return -1;
  let idx = 0;
  for (const ch of m[1].toUpperCase()) idx = idx * 26 + (ch.charCodeAt(0) - 64);
  return idx - 1;
}

function parseSharedStrings(xmlText) {
  const list = [];
  if (!xmlText) return list;
  const siMatches = xmlText.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) || [];
  for (const si of siMatches) {
    const tMatches = si.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || [];
    list.push(tMatches.map((tTag) => decodeXmlEntities(tTag.replace(/^<t\b[^>]*>/, '').replace(/<\/t>$/, ''))).join(''));
  }
  return list;
}

function parseSheetRows(xmlText, sharedStrings) {
  const rows = [];
  const rowMatches = xmlText.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || [];
  for (const rowXml of rowMatches) {
    const rowNum = parseInt((rowXml.match(/\br="(\d+)"/) || [])[1] || '0', 10);
    const cells = [];
    let maxCol = -1;
    const cellMatches = rowXml.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || [];
    for (const cXml of cellMatches) {
      const refMatch = cXml.match(/\br="([^"]+)"/);
      const typeMatch = cXml.match(/\bt="([^"]+)"/);
      const colIdx = refMatch ? colRefToIndex(refMatch[1]) : maxCol + 1;
      if (colIdx > maxCol) maxCol = colIdx;
      const cellType = typeMatch ? typeMatch[1] : '';
      let value = '';
      if (cellType === 'inlineStr') {
        const tMatches = cXml.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || [];
        value = tMatches.map((tTag) => decodeXmlEntities(tTag.replace(/^<t\b[^>]*>/, '').replace(/<\/t>$/, ''))).join('');
      } else {
        const vMatch = cXml.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        if (vMatch) {
          const rawVal = decodeXmlEntities(vMatch[1]);
          value = cellType === 's' ? (sharedStrings[parseInt(rawVal, 10)] ?? '') : rawVal;
        }
      }
      cells[colIdx] = String(value).trim();
    }
    if (maxCol >= 0) {
      rows.push({
        rowNum,
        cells: Array.from({ length: maxCol + 1 }, (_, i) => (cells[i] !== undefined ? cells[i] : '')),
      });
    }
  }
  return rows;
}

function loadTrackLines() {
  const viewerPath = path.join(__dirname, '../../frontend/src/components/SchematicViewer.jsx');
  const src = fs.readFileSync(viewerPath, 'utf8');
  const match = src.match(/export const ALL_TRACK_LINES = (\[[\s\S]*?\n\]);/);
  if (!match) throw new Error('ALL_TRACK_LINES tidak ditemukan');
  return new Function(`return ${match[1]}`)();
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL tidak ditemukan di backend/.env');
  }
  const xlsxPath = process.argv.find((a) => a.endsWith('.xlsx')) || DEFAULT_XLSX_PATH;
  const entries = readZipEntries(fs.readFileSync(xlsxPath));
  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml')?.toString('utf8') || '');
  const sheetXml = entries.get('xl/worksheets/sheet1.xml')?.toString('utf8');
  const rawRows = parseSheetRows(sheetXml, sharedStrings);
  const trackLines = loadTrackLines();

  const prepared = [];
  const errors = [];

  for (const r of rawRows) {
    if (r.rowNum <= 3) continue;
    const [tahunRaw, bulanRaw, jenisRaw, lokasiRaw, kmRaw, uraianRaw] = r.cells;
    const tahunNum = parseInt(String(tahunRaw || '').trim(), 10);
    const bulan = String(bulanRaw || '').trim().toUpperCase();
    let actionType = String(jenisRaw || '').trim();
    const rawLokasi = String(lokasiRaw || '').trim();
    let kilometer = String(kmRaw || '').trim();
    const description = String(uraianRaw || '').trim() || '-';

    // Rule 1: Skip empty separator rows (Baris 6, 63, 90, 107, trailing blank rows)
    if (!actionType && !rawLokasi) {
      continue;
    }

    // Rule 2: Safe Normalization (Baris 48-52 typo + Baris 117 KM prefix)
    if (/^PENGGANTIAN KAWAT TROLLEY TIPIS TIPIS$/i.test(actionType)) {
      actionType = 'PENGGANTIAN KAWAT TROLLEY TIPIS';
    }
    if (kilometer === 'KM 20+5/6 s.d 21+1/2') {
      kilometer = 'KM 20+5/6 s.d KM 21+1/2';
    }

    if (isNaN(tahunNum) || !bulan || !MONTH_NAMES_ID.includes(bulan) || !actionType || !rawLokasi || !kilometer) {
      errors.push({ rowNum: r.rowNum, reason: 'Incomplete fields', cells: r.cells.slice(0, 6) });
      continue;
    }

    let matchedLine = null;
    let targetCode = rawLokasi;

    // Explicit disambiguation for duplicate titles in ALL_TRACK_LINES:
    // 1. Row 80 ("ST. JATINEGARA (JALUR 3)") -> jng_jalur_3_ext (KM 11+900 - KM 12+384, east throat)
    // 2. "ST. BEKASI (JALUR 7)" (KM 26+214 s.d KM 26+760) -> bks_jalur_simpan_1012 (main Jalur 7 track, vs wesel_frp_73_bks crossing)
    if (
      r.rowNum === 80 ||
      (rawLokasi.toUpperCase() === 'ST. JATINEGARA (JALUR 3)' && kilometer.toUpperCase().includes('12+300'))
    ) {
      matchedLine = trackLines.find((l) => l.id === 'jng_jalur_3_ext') || null;
      if (matchedLine) targetCode = matchedLine.title.trim();
    } else if (
      rawLokasi.toUpperCase() === 'ST. BEKASI (JALUR 7)' &&
      kilometer.toUpperCase().includes('26+214')
    ) {
      matchedLine = trackLines.find((l) => l.id === 'bks_jalur_simpan_1012') || null;
      if (matchedLine) targetCode = matchedLine.title.trim();
    } else {
      const norm = rawLokasi.toLowerCase().replace(/\s+/g, ' ');
      const exactMatches = trackLines.filter(
        (l) => (l.title || '').trim().toLowerCase().replace(/\s+/g, ' ') === norm
      );
      if (exactMatches.length === 1) {
        matchedLine = exactMatches[0];
        targetCode = matchedLine.title.trim();
      } else if (exactMatches.length > 1) {
        errors.push({
          rowNum: r.rowNum,
          reason: `Ambiguous (${exactMatches.length} matches: ${exactMatches.map((m) => m.id).join(', ')})`,
          rawLokasi,
          kilometer,
        });
        continue;
      }
    }

    if (!matchedLine) {
      errors.push({ rowNum: r.rowNum, reason: 'No exact match in ALL_TRACK_LINES', rawLokasi, actionType });
      continue;
    }

    const monthIdx = MONTH_NAMES_ID.indexOf(bulan);
    const timestamp = new Date(Date.UTC(tahunNum, monthIdx, 15, 5, 0, 0));

    prepared.push({
      excelRow: r.rowNum,
      tahun: tahunNum,
      bulan,
      actionType,
      targetType: 'LINE',
      targetCode,
      targetId: matchedLine.id,
      kilometer,
      description,
      timestamp,
      status: 'COMPLETED',
    });
  }

  if (errors.length > 0) {
    console.error('VALIDATION FAILED:', JSON.stringify(errors, null, 2));
    process.exit(1);
  }
  if (prepared.length !== 171) {
    throw new Error(`Expected 171 valid records, got ${prepared.length}`);
  }
  const uniqueTargetIds = new Set(prepared.map((p) => p.targetId));
  if (uniqueTargetIds.size !== 62) {
    throw new Error(`Expected 62 unique targetId values, got ${uniqueTargetIds.size}`);
  }

  // Exact aggregate checks
  const yearCounts = {};
  const actionCounts = {};
  for (const p of prepared) {
    yearCounts[p.tahun] = (yearCounts[p.tahun] || 0) + 1;
    actionCounts[p.actionType] = (actionCounts[p.actionType] || 0) + 1;
  }
  console.log('Year breakdown:', yearCounts);
  console.log('Action breakdown:', actionCounts);
  console.log('Unique targetIds:', uniqueTargetIds.size);

  const expectedYears = { 2022: 2, 2023: 56, 2024: 26, 2025: 16, 2026: 71 };
  for (const [yr, cnt] of Object.entries(expectedYears)) {
    if (yearCounts[yr] !== cnt) {
      throw new Error(`Year ${yr} count mismatch: expected ${cnt}, got ${yearCounts[yr]}`);
    }
  }

  if (dryRun) {
    console.log(`DRY RUN OK: ${prepared.length} valid rows, ${uniqueTargetIds.size} unique targetIds.`);
    return;
  }

  // Clean sync atomically: replace all old logs with exact 171 records
  const [delRes, createRes] = await prisma.$transaction([
    prisma.maintenanceLog.deleteMany({}),
    prisma.maintenanceLog.createMany({
      data: prepared.map((rec) => ({
        timestamp: rec.timestamp,
        tahun: rec.tahun,
        bulan: rec.bulan,
        kilometer: rec.kilometer,
        targetType: rec.targetType,
        targetCode: rec.targetCode,
        targetId: rec.targetId,
        actionType: rec.actionType,
        technician: null,
        description: rec.description,
        status: rec.status,
      })),
    }),
  ]);
  console.log(`Deleted ${delRes.count} old records, inserted ${createRes.count} new records in Neon DB.`);

  // Read back all 171 rows from Neon PostgreSQL and verify 171/171 field-by-field
  const dbRows = await prisma.maintenanceLog.findMany({
    orderBy: { id: 'asc' },
  });
  console.log(`Verified Neon DB total count after sync: ${dbRows.length}`);
  if (dbRows.length !== 171) {
    throw new Error(`Expected 171 rows in Neon after sync, found ${dbRows.length}`);
  }

  let mismatches = 0;
  for (let i = 0; i < 171; i++) {
    const src = prepared[i];
    const db = dbRows[i];
    const ok =
      db.tahun === src.tahun &&
      db.bulan === src.bulan &&
      db.actionType === src.actionType &&
      db.targetCode === src.targetCode &&
      db.targetId === src.targetId &&
      db.kilometer === src.kilometer &&
      db.description === src.description;
    if (!ok) {
      mismatches++;
      console.error(`Mismatch at index ${i} (Excel row ${src.excelRow}):`, { src, db });
    }
  }
  if (mismatches > 0) {
    throw new Error(`Found ${mismatches} field mismatches after DB readback!`);
  }
  console.log('171/171 field-by-field verification against Neon PostgreSQL PASSED!');
}

main()
  .catch((err) => {
    console.error('SYNC ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
