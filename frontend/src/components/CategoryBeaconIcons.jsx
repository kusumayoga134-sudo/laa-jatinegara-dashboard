import React, { memo } from 'react';
import { BEACON_CATEGORIES, detectLogCategories } from '../utils/workLogHelpers';
import { CAD_LABEL_NO_FLY_BOXES, CAD_RAIL_SEGMENTS } from '../data/cadLabelNoFlyZones';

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
  if (
    id === 'cuk_jalur_1_empl' ||
    title.includes('JALUR 3') ||
    title.includes('JALUR 4') ||
    title.includes('JALUR 5')
  ) {
    return 'DOWN';
  }
  return 'UP';
}

const TRACK_BARRIER_SEGMENTS = CAD_RAIL_SEGMENTS.filter((seg) => {
  const id = String(seg[4] || '');
  if (id.startsWith('ds_') || id.startsWith('frp_') || id.startsWith('overlap_') || id.startsWith('wesel_')) {
    return false;
  }
  const len = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
  return len >= 24;
});

function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const ccw = (p1x, p1y, p2x, p2y, p3x, p3y) =>
    (p3y - p1y) * (p2x - p1x) > (p2y - p1y) * (p3x - p1x);
  return (
    ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) &&
    ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy)
  );
}

function pointToSegDist(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const lenSq = vx * vx + vy * vy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * vx + (py - y1) * vy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (x1 + t * vx), py - (y1 + t * vy));
}

function detectSandwichedTrack(dotX, dotY, selfId) {
  let hasAbove = false;
  let hasBelow = false;
  for (let i = 0; i < TRACK_BARRIER_SEGMENTS.length; i += 1) {
    const [x1, y1, x2, y2, id] = TRACK_BARRIER_SEGMENTS[i];
    if (id === selfId) continue;
    const minX = Math.min(x1, x2) - 8;
    const maxX = Math.max(x1, x2) + 8;
    if (dotX < minX || dotX > maxX) continue;
    // Project X onto segment for local Y
    const dx = x2 - x1;
    const t = dx === 0 ? 0.5 : Math.max(0, Math.min(1, (dotX - x1) / dx));
    const segY = y1 + (y2 - y1) * t;
    const diffY = segY - dotY;
    if (diffY < -12 && diffY > -95) hasAbove = true;
    else if (diffY > 12 && diffY < 95) hasBelow = true;
    if (hasAbove && hasBelow) return true;
  }
  return false;
}

/**
 * Tata letak klaster ikon kategori anti-timpa label & terikat dekat pada titik radar induknya.
 * - Setiap ikon dijaga dalam radius dekat radar pemiliknya dan DILARANG melompati rel tetangga.
 * - Menghindari seluruh bounding box teks CAD (ST., KM, JALUR, PERON, FRP, DS, wesel) & ikon/radar lain.
 */
export function computeBeaconIconLayout(linesWithLogs = []) {
  const layoutMap = new Map();
  if (!Array.isArray(linesWithLogs) || linesWithLogs.length === 0) return layoutMap;

  const ICON_R = 9.5;
  const STEP = 20.5;

  const allRadars = linesWithLogs.map(({ line, center }) => ({
    id: line.id,
    x: center.x,
    y: center.y,
  }));

  const placedIconCenters = [];

  // Process constrained hubs (sandwiched tracks, FRP/wesel, high icon counts) first
  const ordered = [...linesWithLogs]
    .map((entry) => {
      const idLower = String(entry.line?.id || '').toLowerCase();
      const categories = detectBeaconCategories(entry.logs);
      const isApparatus =
        idLower.startsWith('frp_') ||
        idLower.startsWith('wesel_') ||
        idLower.startsWith('ds_') ||
        idLower.startsWith('overlap_');
      const isSandwiched = detectSandwichedTrack(entry.center.x, entry.center.y, entry.line?.id);
      return {
        ...entry,
        categories,
        isApparatus,
        isSandwiched,
        priority: isSandwiched ? 0 : isApparatus ? 1 : 2,
      };
    })
    .sort((a, b) =>
      a.priority !== b.priority
        ? a.priority - b.priority
        : a.isSandwiched
        ? a.center.y - b.center.y || b.categories.length - a.categories.length
        : b.categories.length - a.categories.length || a.center.y - b.center.y || a.center.x - b.center.x
    );

  const buildRows = (cats, cols) => {
    const rows = [];
    for (let i = 0; i < cats.length; i += cols) {
      rows.push(cats.slice(i, i + cols));
    }
    return rows;
  };

  const evaluateCandidate = (pts, selfId, primaryDir, dotX, dotY, allowOpposite, isSplit, isApparatus) => {
    let sumX = 0;
    let sumY = 0;
    let maxDist = 0;
    let labelOverlapArea = 0;
    let railTouchPenalty = 0;

    const maxDistLimit = pts.length >= 6 ? 84 : 74;
    const maxCentroidLimit = pts.length >= 6 ? 60 : 54;

    for (let i = 0; i < pts.length; i += 1) {
      const { cx, cy } = pts[i];
      if (cx < 14 || cx > 3261 || cy < 14 || cy > 1821) return null;

      const distParent = Math.hypot(cx - dotX, cy - dotY);
      if (distParent < ICON_R + 8.8) return null;
      if (distParent > maxDistLimit) return null;
      if (distParent > maxDist) maxDist = distParent;

      sumX += cx;
      sumY += cy;

      // Reject crossing another separate neighbor track rail between radar dot and icon center
      for (let sIdx = 0; sIdx < TRACK_BARRIER_SEGMENTS.length; sIdx += 1) {
        const [sx1, sy1, sx2, sy2, segId] = TRACK_BARRIER_SEGMENTS[sIdx];
        if (segId === selfId) continue;
        if (
          Math.max(cx, dotX) < Math.min(sx1, sx2) - 12 ||
          Math.min(cx, dotX) > Math.max(sx1, sx2) + 12 ||
          Math.max(cy, dotY) < Math.min(sy1, sy2) - 12 ||
          Math.min(cy, dotY) > Math.max(sy1, sy2) + 12
        ) {
          continue;
        }
        // Skip co-incident rails directly passing through this radar's own junction point
        if (pointToSegDist(dotX, dotY, sx1, sy1, sx2, sy2) < 9) {
          continue;
        }
        if (segmentsIntersect(dotX, dotY, cx, cy, sx1, sy1, sx2, sy2)) {
          return null;
        }
        const dRail = pointToSegDist(cx, cy, sx1, sy1, sx2, sy2);
        if (dRail < 11.2) {
          railTouchPenalty += 1200 + (11.2 - dRail) * 200;
        }
      }

      // Avoid sitting directly on top of horizontal/vertical own rail unless apparatus/bend
      if (!isApparatus) {
        for (let sIdx = 0; sIdx < CAD_RAIL_SEGMENTS.length; sIdx += 1) {
          const [sx1, sy1, sx2, sy2, segId] = CAD_RAIL_SEGMENTS[sIdx];
          if (segId !== selfId) continue;
          const dOwn = pointToSegDist(cx, cy, sx1, sy1, sx2, sy2);
          if (dOwn < 11.0) {
            railTouchPenalty += 450;
          }
        }
      }

      // Hard avoid other radar dots
      for (let rIdx = 0; rIdx < allRadars.length; rIdx += 1) {
        const r = allRadars[rIdx];
        if (r.id === selfId) continue;
        if (Math.hypot(cx - r.x, cy - r.y) < ICON_R + 10.5) return null;
      }

      // Hard avoid icons already placed for other radars
      for (let pIdx = 0; pIdx < placedIconCenters.length; pIdx += 1) {
        const prev = placedIconCenters[pIdx];
        if (Math.hypot(cx - prev.x, cy - prev.y) < ICON_R * 2 + 1.2) return null;
      }

      // Check overlap with CAD printed labels & symbol boxes
      const ix1 = cx - ICON_R - 1;
      const ix2 = cx + ICON_R + 1;
      const iy1 = cy - ICON_R - 1;
      const iy2 = cy + ICON_R + 1;
      for (let bIdx = 0; bIdx < CAD_LABEL_NO_FLY_BOXES.length; bIdx += 1) {
        const [bx1, by1, bx2, by2] = CAD_LABEL_NO_FLY_BOXES[bIdx];
        if (ix2 <= bx1 || ix1 >= bx2 || iy2 <= by1 || iy1 >= by2) continue;
        const ox = Math.min(ix2, bx2) - Math.max(ix1, bx1);
        const oy = Math.min(iy2, by2) - Math.max(iy1, by1);
        labelOverlapArea += ox * oy;
      }
    }

    const centroidX = sumX / pts.length;
    const centroidY = sumY / pts.length;
    const centroidDist = Math.hypot(centroidX - dotX, centroidY - dotY);
    if (centroidDist > maxCentroidLimit) return null;

    // Hard outward clamp for non-sandwiched corridor/outer tracks: NEVER jump into the middle corridor gap
    if (!allowOpposite) {
      if (primaryDir === 'UP' && centroidY > dotY - 12) return null;
      if (primaryDir === 'DOWN' && centroidY < dotY + 12) return null;
      if (primaryDir === 'LEFT' && centroidX > dotX - 12) return null;
      if (primaryDir === 'RIGHT' && centroidX < dotX + 12) return null;
    }

    // Directional alignment preference
    let dirPenalty = 0;
    if (primaryDir === 'UP' && centroidY > dotY - 6) {
      dirPenalty = 16;
    } else if (primaryDir === 'DOWN' && centroidY < dotY + 6) {
      dirPenalty = 16;
    } else if (primaryDir === 'LEFT' && centroidX > dotX - 6) {
      dirPenalty = 60;
    } else if (primaryDir === 'RIGHT' && centroidX < dotX + 6) {
      dirPenalty = 60;
    }

    const score =
      labelOverlapArea * 25 +
      railTouchPenalty +
      dirPenalty +
      (isSplit ? 28 : 0) +
      centroidDist * 1.45 +
      maxDist * 0.55;

    return { pts, score };
  };

  ordered.forEach(({ line, categories, center, isApparatus, isSandwiched }) => {
    const primaryDir = getBeaconStackDirection(line, center);

    if (categories.length === 0) {
      layoutMap.set(line.id, {
        categories: [],
        placements: [],
        direction: primaryDir,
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
    const candidates = [];

    const dxShifts = [0, -14, 14, -26, 26, -38, 38, -50, 50, -62, 62];
    const upYs = [-20.5, -24, -28, -32.5, -37];
    const downYs = [20.5, 24, 28, 32.5, 37];
    const allowOpposite = isSandwiched || (isApparatus && !String(line?.id || '').toLowerCase().startsWith('overlap_'));

    const yList =
      primaryDir === 'LEFT' || primaryDir === 'RIGHT'
        ? [0, -14, 14, -24, 24]
        : primaryDir === 'UP'
        ? (allowOpposite ? [...upYs, ...downYs] : upYs)
        : (allowOpposite ? [...downYs, ...upYs] : downYs);

    // 1. Horizontal single-row and multi-row compact clusters
    if (primaryDir === 'UP' || primaryDir === 'DOWN' || isApparatus) {
      const maxCols = Math.min(n, 7);
      const colOptions = n <= 4 ? [n, Math.max(1, Math.ceil(n / 2))] : [n, Math.ceil(n / 2), 4, 3];
      const uniqCols = Array.from(new Set(colOptions.filter((c) => c >= 1 && c <= maxCols)));

      for (const baseY of yList) {
        const dirY = baseY < 0 ? -1 : 1;
        for (const cols of uniqCols) {
          const rows = buildRows(categories, cols);
          for (const dxShift of dxShifts) {
            const pts = [];
            rows.forEach((rowCats, rIdx) => {
              const yOff = baseY + dirY * rIdx * STEP;
              const startX = -((rowCats.length - 1) * STEP) / 2 + dxShift;
              rowCats.forEach((cat, cIdx) => {
                pts.push({ category: cat, cx: dotX + startX + cIdx * STEP, cy: dotY + yOff });
              });
            });
            candidates.push({ pts, isSplit: false });
          }
        }
        // Asymmetric compact 2-row shapes for dense hubs (n >= 6) to tuck row2 cleanly past labels
        if (n >= 6) {
          for (const topCols of [4, 5]) {
            if (topCols >= n) continue;
            const r1 = categories.slice(0, topCols);
            const r2 = categories.slice(topCols);
            for (const dx1 of [-24, -12, 0, 12, 20.5, 36]) {
              for (const dx2 of [0, 20.5, -20.5, 41, -41, 52, -52]) {
                const pts = [];
                const s1 = -((r1.length - 1) * STEP) / 2 + dx1;
                r1.forEach((cat, cIdx) => {
                  pts.push({ category: cat, cx: dotX + s1 + cIdx * STEP, cy: dotY + baseY });
                });
                const s2 = -((r2.length - 1) * STEP) / 2 + dx2;
                r2.forEach((cat, cIdx) => {
                  pts.push({
                    category: cat,
                    cx: dotX + s2 + cIdx * STEP,
                    cy: dotY + baseY + dirY * STEP,
                  });
                });
                candidates.push({ pts, isSplit: false });
              }
            }
          }
        }
      }
    }

    // 2. Vertical & lateral clusters (LEFT / RIGHT of dot — ideal for NASPAN 8B, FRP, wesel, sandwiched tracks)
    if (primaryDir === 'LEFT' || primaryDir === 'RIGHT' || isSandwiched || isApparatus) {
      const xBases =
        primaryDir === 'LEFT'
          ? [-21, -25, -31, 21]
          : primaryDir === 'RIGHT'
          ? [21, 25, 31, -21]
          : [-22, 22, -28, 28];
      const rowCaps = n <= 3 ? [n, 2] : [3, 2, 4];
      const uniqRowCaps = Array.from(new Set(rowCaps));
      const yFlanks =
        primaryDir === 'LEFT' || primaryDir === 'RIGHT' || isApparatus
          ? [0, -12, 12, -21, 21]
          : [-18, 18, -22, 22];

      for (const baseX of xBases) {
        const dirX = baseX < 0 ? -1 : 1;
        for (const maxR of uniqRowCaps) {
          const cols = buildRows(categories, maxR);
          for (const dyShift of yFlanks) {
            const pts = [];
            cols.forEach((colCats, cIdx) => {
              const xOff = baseX + dirX * cIdx * STEP;
              const startY = -((colCats.length - 1) * STEP) / 2 + dyShift;
              colCats.forEach((cat, rIdx) => {
                pts.push({ category: cat, cx: dotX + xOff, cy: dotY + startY + rIdx * STEP });
              });
            });
            candidates.push({ pts, isSplit: false });
          }
        }
      }
    }

    // 3. Sandwiched rail-hugging two-sided split (top + bottom tight along own rail) for n >= 4
    if ((isSandwiched || isApparatus) && n >= 4) {
      const topCounts = [Math.floor(n / 2), Math.ceil(n / 2), 2, Math.max(1, n - 4)];
      const uniqTops = Array.from(new Set(topCounts.filter((t) => t >= 1 && t < n)));
      for (const topN of uniqTops) {
        const topSlice = categories.slice(0, topN);
        const botSlice = categories.slice(topN);
        for (const dxT of [0, -14, 14, -26, 26]) {
          for (const dxB of [0, 14, -14, 26, -26]) {
            const pts = [];
            const startTopX = -((topSlice.length - 1) * STEP) / 2 + dxT;
            topSlice.forEach((cat, idx) => {
              pts.push({ category: cat, cx: dotX + startTopX + idx * STEP, cy: dotY - 20.5 });
            });
            const startBotX = -((botSlice.length - 1) * STEP) / 2 + dxB;
            botSlice.forEach((cat, idx) => {
              pts.push({ category: cat, cx: dotX + startBotX + idx * STEP, cy: dotY + 20.5 });
            });
            candidates.push({ pts, isSplit: true });
          }
        }
      }
    }

    let best = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const cand = candidates[i];
      const evaluated = evaluateCandidate(
        cand.pts,
        line.id,
        primaryDir,
        dotX,
        dotY,
        allowOpposite,
        cand.isSplit,
        isApparatus
      );
      if (!evaluated) continue;
      if (!best || evaluated.score < best.score) {
        best = evaluated;
        if (best.score < 22) break; // Optimal clean placement hugging own radar found
      }
    }

    // Fallback safe close placement if all candidates hit hard constraint
    const placements =
      best?.pts ||
      categories.map((cat, idx) => {
        const dirY = primaryDir === 'UP' ? -1 : 1;
        const startX = -((categories.length - 1) * STEP) / 2;
        return {
          category: cat,
          cx: dotX + startX + idx * STEP,
          cy: dotY + dirY * 21,
        };
      });

    placements.forEach((p) => {
      placedIconCenters.push({ x: p.cx, y: p.cy });
    });

    const minX = Math.min(...placements.map((p) => p.cx - ICON_R - 2));
    const maxX = Math.max(...placements.map((p) => p.cx + ICON_R + 2));
    const minY = Math.min(...placements.map((p) => p.cy - ICON_R - 2));
    const maxY = Math.max(...placements.map((p) => p.cy + ICON_R + 2));

    layoutMap.set(line.id, { categories, placements, direction: primaryDir, minX, maxX, minY, maxY });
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
