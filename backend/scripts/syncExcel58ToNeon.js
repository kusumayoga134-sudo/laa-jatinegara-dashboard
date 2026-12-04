/**
 * Clean Sync 58 Baris Excel -> PostgreSQL Neon (Prisma)
 * Sumber: RIWAYAT PEKERJAAN JLAA WILAYAH UPT RESOR LAA 1.9 JNG_2.xlsx (Baris 4 s.d. 61)
 * Strict 1-to-1 Exact ID Binding ke ALL_TRACK_LINES (39 targetId unik, 0 duplikat).
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

require('dotenv').config({ path: path.join(__dirname, '../.env') });
const prisma = require('../src/db');

const DEFAULT_XLSX_PATH =
  'C:/Users/YOGA/.gemini/antigravity/brain/9cab1655-30f7-48f5-9398-0e382a3629b1/.user_uploaded/media_1796355267678_1c1b9191.xlsx';

const MONTH_NAMES_ID = [
  'JANUARI', 'FEBRUARI', 'MARET', 'APRIL', 'MEI', 'JUNI',
  'JULI', 'AGUSTUS', 'SEPTEMBER', 'OKTOBER', 'NOVEMBER', 'DESEMBER',
];

const SPECIAL_ALIASES = {
  'NASPAN 9 (EMPL CUK HU)': { id: 'cuk_jalur_1_empl', canonicalTitle: 'ST. CAKUNG (JALUR 2)' },
  'NASPAN 9 (EMPL CUK HI)': { id: 'cuk_jalur_4_empl', canonicalTitle: 'ST. CAKUNG (JALUR 3)' },
};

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
    const actionType = String(jenisRaw || '').trim();
    const rawLokasi = String(lokasiRaw || '').trim();
    const kilometer = String(kmRaw || '').trim();
    const description = String(uraianRaw || '').trim() || '-';

    // Rule 1: Skip empty / placeholder rows (e.g. row 63 containing only "2024")
    if (!actionType && !rawLokasi) {
      continue;
    }

    if (isNaN(tahunNum) || !bulan || !MONTH_NAMES_ID.includes(bulan) || !actionType || !rawLokasi || !kilometer) {
      errors.push({ rowNum: r.rowNum, reason: 'Incomplete fields', cells: r.cells.slice(0, 6) });
      continue;
    }

    let matchedLine = null;
    let targetCode = rawLokasi;
    const alias = SPECIAL_ALIASES[rawLokasi.toUpperCase()];
    if (alias) {
      matchedLine = trackLines.find((l) => l.id === alias.id) || null;
      targetCode = alias.canonicalTitle;
    } else {
      const norm = rawLokasi.toLowerCase().replace(/\s+/g, ' ');
      const exactMatches = trackLines.filter(
        (l) => (l.title || '').trim().toLowerCase().replace(/\s+/g, ' ') === norm
      );
      if (exactMatches.length === 1) {
        matchedLine = exactMatches[0];
        targetCode = matchedLine.title.trim();
      } else if (exactMatches.length > 1) {
        errors.push({ rowNum: r.rowNum, reason: `Ambiguous (${exactMatches.length} matches)`, rawLokasi });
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
  if (prepared.length !== 58) {
    throw new Error(`Expected 58 valid records, got ${prepared.length}`);
  }
  const uniqueTargetIds = new Set(prepared.map((p) => p.targetId));
  if (uniqueTargetIds.size !== 39) {
    throw new Error(`Expected 39 unique targetId values, got ${uniqueTargetIds.size}`);
  }

  const existing = await prisma.maintenanceLog.findMany({
    select: { id: true, tahun: true, bulan: true, targetId: true, actionType: true },
  });
  console.log(`Existing Neon DB count: ${existing.length}, years:`, [...new Set(existing.map((e) => e.tahun))]);

  if (dryRun) {
    console.log(`DRY RUN OK: ${prepared.length} valid rows, ${uniqueTargetIds.size} unique targetIds.`);
    return;
  }

  // Clean sync: delete old 2022-2023 logs (all existing old logs) and insert exact 58 records atomically
  await prisma.$transaction(async (tx) => {
    const delRes = await tx.maintenanceLog.deleteMany({
      where: {
        OR: [{ tahun: { in: [2022, 2023] } }, { tahun: null }],
      },
    });
    console.log(`Deleted ${delRes.count} existing 2022-2023 records from Neon DB.`);

    for (const rec of prepared) {
      await tx.maintenanceLog.create({
        data: {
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
        },
      });
    }
  });

  // Read back all rows from Neon PostgreSQL and verify 58/58 field-by-field
  const dbRows = await prisma.maintenanceLog.findMany({
    orderBy: { id: 'asc' },
  });
  console.log(`Verified Neon DB total count after sync: ${dbRows.length}`);
  if (dbRows.length !== 58) {
    throw new Error(`Expected 58 rows in Neon after sync, found ${dbRows.length}`);
  }

  let mismatches = 0;
  for (let i = 0; i < 58; i++) {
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
  console.log('58/58 field-by-field verification against Neon PostgreSQL PASSED!');
}

main()
  .catch((err) => {
    console.error('SYNC ERROR:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
