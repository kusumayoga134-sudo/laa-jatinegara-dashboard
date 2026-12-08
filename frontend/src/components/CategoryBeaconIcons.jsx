import React, { memo } from 'react';
import { BEACON_CATEGORIES, detectLogCategories } from '../utils/workLogHelpers';

export { BEACON_CATEGORIES, detectLogCategories };

/**
 * Deteksi unik kategori pekerjaan untuk 1 segmen (tanpa duplikasi ikon)
 */
export function detectBeaconCategories(logs = []) {
  if (!Array.isArray(logs) || logs.length === 0) return [];

  const matched = new Set();
  logs.forEach((log) => {
    detectLogCategories(log).forEach((cat) => matched.add(cat.key));
  });

  return BEACON_CATEGORIES.filter((cat) => matched.has(cat.key));
}

/**
 * Tentukan arah keluar (outward) klaster ikon berdasarkan sisi rel agar celah antar-rel bersih
 * dan ikon tidak pernah melompat ke rel pasangan:
 * - Rel sisi atas -> 'UP' (-Y)
 * - Rel sisi bawah -> 'DOWN' (+Y)
 * - Belokan vertikal kanan NASPAN 8 (kiri vs kanan) -> 'LEFT' (-X) / 'RIGHT' (+X)
 */
export function getBeaconStackDirection(line, center) {
  const dotX = center?.x ?? 0;
  const dotY = center?.y ?? 0;
  const id = String(line?.id || '').toLowerCase();
  const title = String(line?.title || '').toUpperCase();

  // Belokan vertikal sisi kanan (NASPAN 8 BUA-KLDB): Hulu di sisi kiri, Hilir di sisi kanan
  if (id === 'naspan_8b_bua_kldb_hu' || (dotX > 3120 && dotX <= 3162 && dotY > 900 && dotY < 1250)) {
    return 'LEFT';
  }
  if (id === 'naspan_8b_bua_kldb_hi' || (dotX > 3162 && dotY > 900 && dotY < 1250)) {
    return 'RIGHT';
  }

  // Koridor Atas (KPB-JNG, MRI-JNG, JNG-KLD-BUA)
  if (dotY < 950) {
    if (dotY < 620) {
      return dotY >= 550 ? 'DOWN' : 'UP';
    }
    if (dotY < 785) {
      if (id === 'jng_jalur_1' || id === 'jng_jalur_2') return 'DOWN';
      return 'UP';
    }
    if (dotY >= 835) return 'DOWN';
    return 'UP';
  }

  // Koridor Bawah (KLDB-CUK-KRI-BKS-BKT)
  if (dotY >= 1402) return 'DOWN';
  if (title.includes('JALUR 3') || title.includes('JALUR 4') || title.includes('JALUR 5')) {
    return 'DOWN';
  }
  return 'UP';
}

/**
 * Tata letak klaster ikon kategori dua arah keluar (Outward Directional Grouped Stacking).
 * - Seluruh ikon pada 1 titik radar bergerak sebagai 1 klaster kompak yang utuh (tidak pernah terpecah).
 * - Hard clamp menjaga klaster tidak pernah menyeberang ke rel berlawanan atau celah antar-rel.
 */
export function computeBeaconIconLayout(linesWithLogs = []) {
  const layoutMap = new Map();
  if (!Array.isArray(linesWithLogs) || linesWithLogs.length === 0) return layoutMap;

  const ICON_R = 9.5;
  const STEP_X = 21.5;
  const STEP_Y = 21.5;
  const FIRST_OFFSET = 22;

  const allRadars = linesWithLogs.map(({ line, center }) => ({
    id: line.id,
    x: center.x,
    y: center.y,
  }));

  const placedIconCenters = [];

  // Process clusters outward-aware: UP & LEFT/RIGHT top-to-bottom, DOWN bottom-to-top or left-to-right
  const ordered = [...linesWithLogs].sort((a, b) => a.center.y - b.center.y || a.center.x - b.center.x);

  const clusterCollides = (candidatePts, selfId, direction, dotX, dotY) => {
    for (const pt of candidatePts) {
      const { cx, cy } = pt;
      // Canvas bounds guard
      if (cx < 14 || cx > 3261 || cy < 14 || cy > 1821) return true;

      // Hard directional clamp: cluster may NEVER cross to the opposite side of its own rail
      if (direction === 'UP' && cy > dotY - 14) return true;
      if (direction === 'DOWN' && cy < dotY + 14) return true;
      if (direction === 'LEFT' && cx > dotX - 14) return true;
      if (direction === 'RIGHT' && cx < dotX + 14) return true;

      // Avoid any other radar dot
      for (const r of allRadars) {
        if (r.id === selfId) continue;
        if (Math.hypot(cx - r.x, cy - r.y) < ICON_R + 10.5) return true;
      }

      // Avoid previously placed icons from other radars
      for (const prev of placedIconCenters) {
        if (Math.abs(cx - prev.x) < ICON_R * 2 + 1 && Math.abs(cy - prev.y) < ICON_R * 2 + 1) {
          return true;
        }
      }
    }
    return false;
  };

  ordered.forEach(({ line, logs: lineLogs, center }) => {
    const categories = detectBeaconCategories(lineLogs);
    const direction = getBeaconStackDirection(line, center);

    if (categories.length === 0) {
      layoutMap.set(line.id, {
        categories: [],
        placements: [],
        direction,
        minX: center.x,
        maxX: center.x,
        minY: center.y,
        maxY: center.y,
      });
      return;
    }

    const dotX = center.x;
    const dotY = center.y;
    const n = categories.length;

    // Build compact grouped grid offsets relative to (dotX, dotY)
    const relativeOffsets = [];

    if (direction === 'UP' || direction === 'DOWN') {
      const dirY = direction === 'UP' ? -1 : 1;

      // Available horizontal clearance against same-corridor neighbors so single-row fits cleanly
      let leftNeighborX = -Infinity;
      let rightNeighborX = Infinity;
      for (const r of allRadars) {
        if (r.id === line.id) continue;
        if (Math.abs(r.y - dotY) <= 26) {
          if (r.x < dotX && r.x > leftNeighborX) leftNeighborX = r.x;
          if (r.x > dotX && r.x < rightNeighborX) rightNeighborX = r.x;
        }
      }

      const leftClear = Number.isFinite(leftNeighborX) ? (dotX - leftNeighborX) / 2 - 2 : Infinity;
      const rightClear = Number.isFinite(rightNeighborX) ? (rightNeighborX - dotX) / 2 - 2 : Infinity;
      const edgeClear = Math.min(dotX - 18, 3275 - 18 - dotX);
      const maxHalfSpan = Math.max(ICON_R, Math.min(leftClear, rightClear, edgeClear));

      const maxColsBySpace = Math.max(
        1,
        Math.min(10, Math.floor((Math.max(ICON_R * 2, maxHalfSpan * 2) - ICON_R * 2) / STEP_X) + 1)
      );

      let rows = [];
      if (n <= maxColsBySpace) {
        rows = [categories];
      } else {
        const rowCount = Math.ceil(n / maxColsBySpace);
        const base = Math.floor(n / rowCount);
        const rem = n % rowCount;
        let cursor = 0;
        for (let r = 0; r < rowCount; r++) {
          const countInRow = base + (r < rem ? 1 : 0);
          rows.push(categories.slice(cursor, cursor + countInRow));
          cursor += countInRow;
        }
      }

      rows.forEach((rowCats, rIdx) => {
        const offsetY = dirY * (FIRST_OFFSET + rIdx * STEP_Y);
        const rowOffsetStartX = -((rowCats.length - 1) * STEP_X) / 2;
        rowCats.forEach((cat, cIdx) => {
          relativeOffsets.push({
            category: cat,
            dx: rowOffsetStartX + cIdx * STEP_X,
            dy: offsetY,
          });
        });
      });
    } else {
      // 'LEFT' or 'RIGHT': arrange vertically centered on dotY, expanding outward along X if > 3 icons
      const dirX = direction === 'LEFT' ? -1 : 1;
      const maxRowsPerCol = 3;
      const colCount = Math.ceil(n / maxRowsPerCol);
      const base = Math.floor(n / colCount);
      const rem = n % colCount;
      let cursor = 0;
      for (let colIdx = 0; colIdx < colCount; colIdx++) {
        const countInCol = base + (colIdx < rem ? 1 : 0);
        const colSlice = categories.slice(cursor, cursor + countInCol);
        cursor += countInCol;
        const offsetX = dirX * (FIRST_OFFSET + colIdx * STEP_X);
        const startOffsetY = -((colSlice.length - 1) * STEP_Y) / 2;
        colSlice.forEach((cat, rIdx) => {
          relativeOffsets.push({
            category: cat,
            dx: offsetX,
            dy: startOffsetY + rIdx * STEP_Y,
          });
        });
      }
    }

    // Rigid cluster placement: shift the WHOLE cluster strictly outward if needed (never break cluster apart)
    let chosenPts = null;
    if (direction === 'UP' || direction === 'DOWN') {
      const dirY = direction === 'UP' ? -1 : 1;
      for (let step = 0; step < 10; step++) {
        const shiftY = dirY * step * STEP_Y;
        const nudgesX = step === 0 ? [0] : [0, -10, 10, -20, 20];
        for (const shiftX of nudgesX) {
          const cand = relativeOffsets.map((o) => ({
            category: o.category,
            cx: dotX + o.dx + shiftX,
            cy: dotY + o.dy + shiftY,
          }));
          if (!clusterCollides(cand, line.id, direction, dotX, dotY)) {
            chosenPts = cand;
            break;
          }
        }
        if (chosenPts) break;
      }
    } else {
      const dirX = direction === 'LEFT' ? -1 : 1;
      for (let step = 0; step < 8; step++) {
        const shiftX = dirX * step * STEP_X;
        const nudgesY = step === 0 ? [0] : [0, -10, 10, -20, 20];
        for (const shiftY of nudgesY) {
          const cand = relativeOffsets.map((o) => ({
            category: o.category,
            cx: dotX + o.dx + shiftX,
            cy: dotY + o.dy + shiftY,
          }));
          if (!clusterCollides(cand, line.id, direction, dotX, dotY)) {
            chosenPts = cand;
            break;
          }
        }
        if (chosenPts) break;
      }
    }

    const placements =
      chosenPts ||
      relativeOffsets.map((o) => ({
        category: o.category,
        cx: dotX + o.dx,
        cy: dotY + o.dy,
      }));

    placements.forEach((p) => {
      placedIconCenters.push({ x: p.cx, y: p.cy });
    });

    const minX = Math.min(...placements.map((p) => p.cx - ICON_R - 2));
    const maxX = Math.max(...placements.map((p) => p.cx + ICON_R + 2));
    const minY = Math.min(...placements.map((p) => p.cy - ICON_R - 2));
    const maxY = Math.max(...placements.map((p) => p.cy + ICON_R + 2));

    layoutMap.set(line.id, { categories, placements, direction, minX, maxX, minY, maxY });
  });

  return layoutMap;
}

function renderCategorySymbol(key, monochromeWhite = false) {
  const c = (hex) => (monochromeWhite ? '#ffffff' : hex);
  const innerBg = monochromeWhite ? '#2563EB' : '#ffffff';

  switch (key) {
    case 'GROUNDING':
      return (
        <g stroke={c('#A8B018')} strokeWidth="1.35" strokeLinecap="round" fill="none">
          <line x1="0" y1="-6.5" x2="0" y2="2.5" />
          <line x1="-5.5" y1="2.5" x2="5.5" y2="2.5" />
          <line x1="-3.7" y1="4.8" x2="3.7" y2="4.8" />
          <line x1="-1.9" y1="7.0" x2="1.9" y2="7.0" />
        </g>
      );

    case 'GUY':
      return (
        <g stroke={c('#39A82C')} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" fill="none">
          <circle cx="-5.2" cy="0" r="2.4" fill={monochromeWhite ? 'rgba(255,255,255,0.22)' : '#39A82C'} fillOpacity={monochromeWhite ? 1 : 0.18} />
          <line x1="-6.7" y1="-0.8" x2="-3.7" y2="-0.8" strokeWidth="0.8" />
          <line x1="-6.7" y1="0.8" x2="-3.7" y2="0.8" strokeWidth="0.8" />
          <line x1="-5.2" y1="-2.4" x2="7.2" y2="0" />
          <line x1="-5.2" y1="2.4" x2="7.2" y2="0" />
          <polyline points="3.5,-3 7.2,0 3.5,3" />
        </g>
      );

    case 'FEEDING_BRANCH':
      // Serasi dengan Model 4: batang vertikal ungu solid dengan 2 titik bulat di garis atas solid & bawah putus-putus
      return (
        <g strokeLinecap="round">
          <line x1="-7.8" y1="-4.2" x2="7.8" y2="-4.2" stroke={c('#0f172a')} strokeWidth="1.2" />
          <line
            x1="-7.8"
            y1="4.2"
            x2="7.8"
            y2="4.2"
            stroke={c('#0f172a')}
            strokeWidth="1.2"
            strokeDasharray="2.5 1.8"
          />
          <line x1="0" y1="-4.2" x2="0" y2="4.2" stroke={c('#C026D3')} strokeWidth="1.4" />
          <circle cx="0" cy="-4.2" r="1.6" fill={c('#C026D3')} />
          <circle cx="0" cy="4.2" r="1.6" fill={c('#C026D3')} />
        </g>
      );

    case 'ISOLATOR':
      return (
        <g strokeLinecap="round" strokeLinejoin="round">
          <line x1="-8" y1="0" x2="8" y2="0" stroke={c('#0f172a')} strokeWidth="1.15" />
          <polygon points="-4.2,0 0,-3.2 0,3.2" fill={innerBg} stroke={c('#1D6FE2')} strokeWidth="1.2" />
          <polygon points="0,0 4.2,-3.2 4.2,3.2" fill={innerBg} stroke={c('#1D6FE2')} strokeWidth="1.2" />
        </g>
      );

    case 'PULLOFF_STEADY':
      return (
        <g strokeLinecap="round" strokeLinejoin="round" fill="none">
          <line x1="-7.5" y1="4.8" x2="7.5" y2="4.8" stroke={c('#0f172a')} strokeWidth="1.25" />
          <line x1="0" y1="4.6" x2="0" y2="-5.8" stroke={c('#F59E0B')} strokeWidth="1.4" />
          <polyline points="-3.2,-2.4 0,-5.8 3.2,-2.4" stroke={c('#F59E0B')} strokeWidth="1.4" />
        </g>
      );

    case 'TROLLEY_WIRE':
      return (
        <line
          x1="-7.5"
          y1="0"
          x2="7.5"
          y2="0"
          stroke={c('#DC2626')}
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      );

    case 'MESSENGER_WIRE':
      return (
        <g stroke={c('#F43F5E')} strokeWidth="1.2" strokeLinecap="round">
          <line x1="-7.5" y1="-2.1" x2="7.5" y2="-2.1" />
          <line x1="-7.5" y1="2.1" x2="7.5" y2="2.1" />
        </g>
      );

    case 'FEEDER_WIRE':
      return (
        <g stroke={c('#86B886')} strokeWidth="1.25" strokeLinecap="round">
          <line x1="-7.8" y1="0" x2="7.8" y2="0" />
          <line x1="-3.3" y1="4.6" x2="0.4" y2="-4.6" />
          <line x1="-0.2" y1="4.6" x2="3.5" y2="-4.6" />
        </g>
      );

    case 'OHGW':
      return (
        <g stroke={c('#06D6E8')} strokeWidth="1.35" strokeLinecap="round">
          <line x1="-8" y1="0" x2="8" y2="0" />
          <circle cx="-5.6" cy="0" r="1.35" fill={innerBg} strokeWidth="1.05" />
          <circle cx="-1.9" cy="0" r="1.35" fill={innerBg} strokeWidth="1.05" />
          <circle cx="1.9" cy="0" r="1.35" fill={innerBg} strokeWidth="1.05" />
          <circle cx="5.6" cy="0" r="1.35" fill={innerBg} strokeWidth="1.05" />
        </g>
      );

    case 'HANGER':
      return (
        <line
          x1="0"
          y1="-5.6"
          x2="0"
          y2="5.6"
          stroke={c('#7427E7')}
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      );

    default:
      return null;
  }
}

/**
 * Komponen ikon vektor SVG crisp di dalam lingkaran putih berborder abu-abu tipis (untuk SVG peta)
 */
export const CategoryBeaconIcon = memo(function CategoryBeaconIcon({ category, cx = 0, cy = 0 }) {
  if (!category) return null;

  return (
    <g
      transform={`translate(${cx}, ${cy})`}
      style={{ filter: 'drop-shadow(0 1.5px 2.5px rgba(15, 23, 42, 0.28))' }}
    >
      <title>{category.label}</title>
      <circle cx="0" cy="0" r="9.5" fill="#ffffff" stroke="#94a3b8" strokeWidth="1.15" />
      {renderCategorySymbol(category.key)}
    </g>
  );
});

/**
 * Komponen badge ikon SVG inline proporsional (untuk kartu DAFTAR SINGKAT PEKERJAAN & Callout Preview PDF)
 */
export const CategoryBadgeIcon = memo(function CategoryBadgeIcon({
  category,
  size = 21,
  className = '',
  monochromeWhite = false,
}) {
  if (!category) return null;

  return (
    <svg
      viewBox="-11 -11 22 22"
      width={size}
      height={size}
      className={`shrink-0 block ${className}`}
      role="img"
      aria-label={category.label}
    >
      <title>{category.label}</title>
      <circle
        cx="0"
        cy="0"
        r="9.8"
        fill={monochromeWhite ? 'rgba(255,255,255,0.16)' : '#ffffff'}
        stroke={monochromeWhite ? 'rgba(255,255,255,0.85)' : '#94a3b8'}
        strokeWidth="1.25"
      />
      {renderCategorySymbol(category.key, monochromeWhite)}
    </svg>
  );
});
