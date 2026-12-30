import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const USERNAME = process.env.GITHUB_USER || "BGLuis";
const TOKEN = process.env.GITHUB_TOKEN;
const OUT_DIR = process.env.OUT_DIR || "dist";
const LOOP_SEC = 24;

if (!TOKEN) {
  console.error("Missing GITHUB_TOKEN environment variable.");
  process.exit(1);
}

const QUERY = `
  query($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
              contributionLevel
            }
          }
        }
      }
    }
  }
`;

const LEVEL_INDEX = {
  NONE: 0,
  FIRST_QUARTILE: 1,
  SECOND_QUARTILE: 2,
  THIRD_QUARTILE: 3,
  FOURTH_QUARTILE: 4,
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

async function fetchCalendar(login, token) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "bgluis-commit-dungeon",
    },
    body: JSON.stringify({ query: QUERY, variables: { login } }),
  });

  if (!res.ok) {
    throw new Error(`GitHub GraphQL HTTP ${res.status}: ${await res.text()}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GitHub GraphQL errors: ${JSON.stringify(json.errors)}`);
  }

  const cal = json.data?.user?.contributionsCollection?.contributionCalendar;
  if (!cal) {
    throw new Error(`Contribution calendar not found for "${login}"`);
  }
  return cal;
}

function computeStreak(weeks) {
  const daily = weeks
    .flatMap((w) => w.contributionDays)
    .map((d) => ({ date: d.date, count: d.contributionCount }))
    .sort((a, b) => a.date.localeCompare(b.date));

  let longest = 0;
  let run = 0;
  for (const d of daily) {
    run = d.count > 0 ? run + 1 : 0;
    if (run > longest) longest = run;
  }

  let idx = daily.length - 1;
  if (idx > 0 && daily[idx].count === 0 && daily[idx - 1].count > 0) {
    idx -= 1;
  }
  let current = 0;
  for (let i = idx; i >= 0 && daily[i].count > 0; i--) {
    current += 1;
  }
  return { current, longest };
}

function roomHash(w, d, count) {
  let h = (w * 73856093) ^ (d * 19349663) ^ (count * 83492791);
  h = ((h >>> 16) ^ h) * 0x45d9f3b;
  h = (h >>> 16) ^ h;
  return Math.abs(h);
}

const THEMES = {
  dark: {
    cardBg: "#0d1117",
    cardBorder: "#30363d",
    wallBg: "#11161d",
    wallBrick: "#1c232e",
    hudBg: "#161b22",
    hudBorder: "#30363d",
    ditherDot: "#21262d",
    ditherStrong: "#0b0f14",
    textStrong: "#e6edf3",
    textMuted: "#8b949e",
    textDim: "#6e7681",
    accent: "#39d353",
    accentBright: "#7ee787",
    gold: "#f2cc60",
    goldDark: "#b08826",
    heroArmor: "#e6edf3",
    heroTunic: "#58a6ff",
    heroCape: "#f85149",
    heroOutline: "#0d1117",
    trail: "#58a6ff",
    flame: "#ff9b42",
    flameCore: "#ffe082",
    potionRed: "#ff6b6b",
    potionCyan: "#56d4dd",
    scrollPaper: "#e6d7b3",
    slime: "#7ee787",
    slimeEye: "#0d1117",
    gem: "#d2ffe0",
    gemShade: "#56e36d",
    stoneDetail: "#262e39",
    stoneShadow: "#0b0f14",
    chestWood: "#a46a34",
    chestTrim: "#f2cc60",
    popupBg: "#0d1117",
    fills: ["#151b23", "#0e4429", "#006d32", "#26a641", "#39d353"],
    strokes: ["#212834", "#175e3a", "#0f8c46", "#37c454", "#7ee787"],
    bevels: ["#1e2631", "#18643e", "#129e50", "#4cd465", "#a2f5b1"],
  },
  light: {
    cardBg: "#ffffff",
    cardBorder: "#d0d7de",
    wallBg: "#f6f8fa",
    wallBrick: "#e1e6ec",
    hudBg: "#f6f8fa",
    hudBorder: "#d0d7de",
    ditherDot: "#d8dee4",
    ditherStrong: "#eaeef2",
    textStrong: "#1f2328",
    textMuted: "#57606a",
    textDim: "#8c959f",
    accent: "#1a7f37",
    accentBright: "#2da44e",
    gold: "#bf8700",
    goldDark: "#7d4e00",
    heroArmor: "#1f2328",
    heroTunic: "#0969da",
    heroCape: "#cf222e",
    heroOutline: "#ffffff",
    trail: "#0969da",
    flame: "#d95d1e",
    flameCore: "#f5b82e",
    potionRed: "#cf222e",
    potionCyan: "#0969da",
    scrollPaper: "#fff3c4",
    slime: "#116329",
    slimeEye: "#ffffff",
    gem: "#ffffff",
    gemShade: "#dafbe1",
    stoneDetail: "#d0d7de",
    stoneShadow: "#e6ebf1",
    chestWood: "#8a5320",
    chestTrim: "#d49b00",
    popupBg: "#ffffff",
    fills: ["#ebedf0", "#9be9a8", "#40c463", "#30a14e", "#216e39"],
    strokes: ["#d0d7de", "#6fd684", "#2ba84e", "#21803b", "#144d26"],
    bevels: ["#ffffff", "#c2f5cb", "#78de92", "#52c46f", "#3ea85c"],
  },
};

function pxRect(x, y, dx, dy, w, h, fill, op = 1) {
  const opAttr = op < 1 ? ` opacity="${op}"` : "";
  return `<rect x="${(x + dx).toFixed(1)}" y="${(y + dy).toFixed(1)}" width="${w}" height="${h}" fill="${fill}"${opAttr}/>`;
}

// Handcrafted 8-bit room interiors across all 5 GitHub contribution levels
function renderRoomDetails(x, y, lvl, variant, t, specialKind) {
  const px = (dx, dy, w, h, fill, op = 1) => pxRect(x, y, dx, dy, w, h, fill, op);

  if (specialKind === "boss") {
    return [
      px(1, 1, 12, 12, t.goldDark, 0.24),
      px(3, 8, 8, 2, t.gold),
      px(3, 4, 2, 4, t.gold),
      px(6, 3, 2, 5, t.gold),
      px(9, 4, 2, 4, t.gold),
      px(4, 9, 6, 1, t.goldDark),
      px(6, 6, 2, 1, t.cardBg),
    ].join("");
  }

  // Highlighted stop rooms where the hero pauses to pick up gear!
  if (specialKind === "shield_chest") {
    return [
      px(3, 4, 8, 7, t.chestWood),
      px(3, 4, 8, 2, t.heroTunic),
      px(6, 6, 2, 2, t.gold),
    ].join("");
  }
  if (specialKind === "blade_forge") {
    return [
      px(3, 8, 8, 3, t.stoneShadow),
      px(4, 6, 6, 2, t.heroArmor),
      px(7, 2, 2, 4, t.accentBright),
      px(6, 4, 4, 1, t.gold),
    ].join("");
  }
  if (specialKind === "relic_altar") {
    return `<g class="relic">${[
      px(6, 2, 2, 10, t.gem),
      px(4, 4, 6, 6, t.gem),
      px(3, 6, 8, 2, t.gem),
      px(6, 5, 2, 2, t.gold),
    ].join("")}</g>`;
  }

  // Level 0: Empty stone dungeon floors (5 variations)
  if (lvl === 0) {
    switch (variant % 5) {
      case 0:
        return `<rect x="${(x + 1).toFixed(1)}" y="${(y + 1).toFixed(1)}" width="12" height="12" fill="url(#ditherLight)" opacity="0.65"/>`;
      case 1:
        return [
          px(2, 6, 10, 1, t.stoneDetail, 0.72),
          px(6, 2, 1, 4, t.stoneDetail, 0.72),
          px(9, 7, 1, 5, t.stoneDetail, 0.72),
        ].join("");
      case 2:
        return [
          px(3, 3, 8, 8, t.stoneShadow, 0.75),
          px(5, 3, 1, 8, t.stoneDetail, 0.8),
          px(8, 3, 1, 8, t.stoneDetail, 0.8),
          px(3, 6, 8, 1, t.stoneDetail, 0.8),
        ].join("");
      case 3:
        // Spike trap dots
        return [
          px(3, 3, 2, 2, t.stoneDetail, 0.7),
          px(9, 3, 2, 2, t.stoneDetail, 0.7),
          px(6, 6, 2, 2, t.stoneDetail, 0.8),
          px(3, 9, 2, 2, t.stoneDetail, 0.7),
          px(9, 9, 2, 2, t.stoneDetail, 0.7),
        ].join("");
      default:
        return [
          px(3, 4, 2, 1, t.stoneDetail, 0.55),
          px(9, 5, 2, 2, t.stoneDetail, 0.55),
          px(5, 9, 2, 1, t.stoneDetail, 0.55),
        ].join("");
    }
  }

  // Level 1: Crypt / mossy corridors (5 variations)
  if (lvl === 1) {
    switch (variant % 5) {
      case 0:
        return `<rect x="${(x + 1).toFixed(1)}" y="${(y + 1).toFixed(1)}" width="12" height="12" fill="url(#ditherDark)" opacity="0.4"/>`;
      case 1:
        return [
          px(3, 9, 8, 2, t.bevels[1], 0.72),
          px(5, 6, 6, 2, t.bevels[1], 0.55),
          px(7, 3, 4, 2, t.bevels[1], 0.45),
        ].join("");
      case 2:
        return `<g class="flicker">${[
          px(6, 4, 2, 2, t.flameCore, 0.85),
          px(6, 6, 2, 1, t.flame, 0.9),
        ].join("")}</g>${px(6, 7, 2, 3, t.stoneShadow, 0.7)}`;
      case 3:
        // Small pixel scroll / note
        return [
          px(4, 4, 6, 6, t.scrollPaper, 0.55),
          px(5, 6, 4, 1, t.stoneShadow, 0.55),
          px(5, 8, 3, 1, t.stoneShadow, 0.55),
        ].join("");
      default:
        return [
          px(2, 2, 2, 2, t.bevels[1], 0.55),
          px(10, 2, 2, 2, t.bevels[1], 0.55),
          px(2, 10, 2, 2, t.bevels[1], 0.55),
          px(10, 10, 2, 2, t.bevels[1], 0.55),
        ].join("");
    }
  }

  // Level 2: Active chambers (Bouncing Slime, Brazier, Potion, Archway, Pillar Hall)
  if (lvl === 2) {
    switch (variant % 5) {
      case 0:
        return `<g class="slime-hop">${[
          px(4, 6, 6, 4, t.slime, 0.92),
          px(5, 5, 4, 1, t.slime, 0.92),
          px(5, 7, 1, 1, t.slimeEye),
          px(8, 7, 1, 1, t.slimeEye),
        ].join("")}</g>`;
      case 1:
        return `<g class="flicker">${[
          px(6, 3, 2, 2, t.flameCore, 0.95),
          px(5, 5, 4, 3, t.flame, 0.92),
        ].join("")}</g>${px(4, 8, 6, 2, t.stoneShadow, 0.8)}`;
      case 2:
        // Red health potion flask
        return [
          px(6, 3, 2, 2, t.heroArmor, 0.85),
          px(4, 5, 6, 5, t.potionRed, 0.92),
          px(5, 6, 2, 2, "#ffffff", 0.45),
        ].join("");
      case 3:
        return [
          px(4, 4, 6, 7, t.stoneShadow, 0.55),
          px(5, 3, 4, 1, t.bevels[2], 0.82),
          px(4, 4, 1, 7, t.bevels[2], 0.72),
          px(9, 4, 1, 7, t.bevels[2], 0.72),
        ].join("");
      default:
        return [
          `<rect x="${(x + 2).toFixed(1)}" y="${(y + 2).toFixed(1)}" width="10" height="10" fill="url(#ditherDark)" opacity="0.34"/>`,
          px(6, 6, 2, 2, t.bevels[2], 0.88),
        ].join("");
    }
  }

  // Level 3: Armory & Treasure rooms (Chest, Mana Potion, Sword, Shield, Anvil)
  if (lvl === 3) {
    switch (variant % 5) {
      case 0:
        return [
          px(3, 5, 8, 6, t.chestWood),
          px(3, 5, 8, 2, t.chestTrim),
          px(6, 7, 2, 2, t.chestTrim),
        ].join("");
      case 1:
        // Mana potion
        return [
          px(6, 3, 2, 2, t.gem, 0.9),
          px(4, 5, 6, 5, t.potionCyan, 0.95),
          px(5, 6, 2, 2, "#ffffff", 0.55),
        ].join("");
      case 2:
        return [
          px(8, 3, 2, 2, t.gem, 0.95),
          px(6, 5, 2, 2, t.gem, 0.95),
          px(4, 7, 2, 2, t.gem, 0.95),
          px(4, 5, 2, 1, t.gold),
          px(6, 7, 1, 2, t.gold),
          px(3, 9, 2, 2, t.chestWood),
        ].join("");
      case 3:
        return [
          px(4, 3, 6, 5, t.gem, 0.92),
          px(5, 8, 4, 2, t.gem, 0.92),
          px(6, 10, 2, 1, t.gem, 0.92),
          px(6, 4, 2, 4, t.heroTunic, 0.9),
        ].join("");
      default:
        // Blacksmith anvil
        return [
          px(3, 5, 8, 2, t.heroArmor, 0.9),
          px(5, 7, 4, 2, t.stoneDetail, 0.95),
          px(3, 9, 8, 2, t.stoneShadow, 0.85),
        ].join("");
    }
  }

  // Level 4: Elite Vault rooms (Relic, Gold Chest, Skull Shrine)
  switch (variant % 3) {
    case 0:
      return `<g class="relic">${[
        px(6, 2, 2, 10, t.gem),
        px(4, 4, 6, 6, t.gem),
        px(3, 6, 8, 2, t.gem),
        px(6, 5, 2, 2, t.gold),
      ].join("")}</g>`;
    case 1:
      return [
        px(2, 4, 10, 7, t.goldDark),
        px(3, 5, 8, 5, t.gold),
        px(2, 6, 10, 1, t.heroOutline, 0.6),
        px(6, 6, 2, 2, t.gem),
      ].join("");
    default:
      return [
        px(4, 3, 6, 5, t.gem),
        px(5, 8, 4, 2, t.gem),
        px(5, 5, 1, 2, t.slimeEye),
        px(8, 5, 1, 2, t.slimeEye),
        px(6, 8, 1, 2, t.slimeEye),
      ].join("");
  }
}

// Picks the richest room in a week range [wMin, wMax] excluding peakCell
function pickBestRoom(grid, wMin, wMax, peakCell) {
  let best = null;
  for (let w = wMin; w <= wMax && w < grid.length; w++) {
    for (let d = 0; d < grid[w].length; d++) {
      const c = grid[w][d];
      if (c.w === peakCell.w && c.d === peakCell.d) continue;
      if (!best || c.count > best.count) best = c;
    }
  }
  return best || grid[Math.min(wMin, grid.length - 1)][3];
}

// Builds exact SMIL keyPoints + keyTimes with real pauses at milestone stops
function buildTimedJourney(routePts, stopIndices, stopPauses) {
  // Expand orthogonal (Manhattan) path while tracking which vertex index corresponds to each waypoint
  const poly = [routePts[0]];
  const waypointPolyIdx = [0];

  for (let i = 1; i < routePts.length; i++) {
    const prev = routePts[i - 1];
    const curr = routePts[i];
    const midX = (prev.x + curr.x) / 2;
    if (Math.abs(prev.y - curr.y) > 0.5) {
      poly.push({ x: midX, y: prev.y });
      poly.push({ x: midX, y: curr.y });
    }
    poly.push({ x: curr.x, y: curr.y });
    waypointPolyIdx.push(poly.length - 1);
  }

  // Cumulative Euclidean length along polyline
  const cum = [0];
  for (let i = 1; i < poly.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(poly[i].x - poly[i - 1].x, poly[i].y - poly[i - 1].y));
  }
  const totalDist = cum[cum.length - 1] || 1;

  // Build SVG path strings (absolute for corridor trail, relative for <animateMotion>)
  const origin = poly[0];
  const absPath = poly
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
  const relPath = poly
    .map(
      (p, i) =>
        `${i === 0 ? "M" : "L"} ${(p.x - origin.x).toFixed(1)} ${(p.y - origin.y).toFixed(1)}`
    )
    .join(" ");

  // Compute keyPoints (kp) and keyTimes (kt) with pauses allocated cleanly out of [0, 1]
  const totalPauseFrac = stopPauses.reduce((a, b) => a + b, 0);
  const moveFrac = Math.max(0.25, 1 - totalPauseFrac);

  const keyPoints = [0];
  const keyTimes = [0];
  const stopWindows = []; // { startT, endT, pt, wpIdx }

  let prevDist = 0;
  let curTime = 0;

  for (let s = 0; s < stopIndices.length; s++) {
    const wpIdx = stopIndices[s];
    const pIdx = waypointPolyIdx[wpIdx];
    const dist = cum[pIdx];
    const segMoveT = ((dist - prevDist) / totalDist) * moveFrac;
    curTime = Math.min(0.995, curTime + segMoveT);
    const kp = dist / totalDist;

    // Arrive at stop
    keyPoints.push(kp);
    keyTimes.push(curTime);

    const startT = curTime;
    const endT = s === stopIndices.length - 1 ? 1.0 : Math.min(0.995, curTime + stopPauses[s]);
    // Hold position at stop
    keyPoints.push(kp);
    keyTimes.push(endT);

    stopWindows.push({
      startT,
      endT,
      pt: routePts[wpIdx],
      wpIdx,
    });

    prevDist = dist;
    curTime = endT;
  }

  // Ensure monotonic strictly-valid SMIL ending at 1
  if (keyTimes[keyTimes.length - 1] < 1) {
    keyPoints.push(1);
    keyTimes.push(1);
  } else {
    keyTimes[keyTimes.length - 1] = 1;
    keyPoints[keyPoints.length - 1] = 1;
  }

  return {
    origin,
    absPath,
    relPath,
    keyPointsStr: keyPoints.map((v) => v.toFixed(4)).join(";"),
    keyTimesStr: keyTimes.map((v) => v.toFixed(4)).join(";"),
    stopWindows,
  };
}

// Builds a discrete SMIL opacity toggle (0 before unlockT, 1 from unlockT until loop reset)
function smilUnlockOpacity(unlockT) {
  const t = Math.max(0.01, Math.min(0.98, unlockT)).toFixed(4);
  return `<animate attributeName="opacity" dur="${LOOP_SEC}s" repeatCount="indefinite" calcMode="discrete" keyTimes="0;${t};0.999;1" values="0;1;1;0"/>`;
}

function renderDungeon(calendar, streak, theme, isDark) {
  const W = 1080;
  const H = 278;
  const weeks = calendar.weeks.slice(-52);
  const cols = weeks.length;
  const rows = 7;

  const cell = 14;
  const gap = 4.6;
  const step = cell + gap;
  const startX = 68;
  const startY = 92;

  const grid = Array.from({ length: cols }, (_, w) =>
    Array.from({ length: rows }, (_, d) => {
      const day = weeks[w]?.contributionDays?.[d];
      return {
        w,
        d,
        date: day?.date ?? "",
        count: day?.contributionCount ?? 0,
        lvl: LEVEL_INDEX[day?.contributionLevel] ?? 0,
      };
    })
  );

  let maxCount = 0;
  let peakCell = grid[0][0];
  let roomsCleared = 0;
  for (let w = 0; w < cols; w++) {
    for (let d = 0; d < rows; d++) {
      if (grid[w][d].count > 0) roomsCleared += 1;
      if (grid[w][d].count > maxCount) {
        maxCount = grid[w][d].count;
        peakCell = grid[w][d];
      }
    }
  }

  // Pick 3 well-spaced loot rooms across the year + Boss Lair as the 4th finale stop!
  const stop1 = pickBestRoom(grid, 9, 17, peakCell); // Spring -> +SHIELD
  const stop2 = pickBestRoom(grid, 22, 31, peakCell); // Summer -> +BLADE
  const stop3 = pickBestRoom(grid, 36, 44, peakCell); // Autumn -> +RELIC
  const milestones = [
    { cell: stop1, kind: "shield_chest", label: "+SHIELD", color: theme.heroTunic, pause: 0.10 },
    { cell: stop2, kind: "blade_forge", label: "+BLADE", color: theme.accentBright, pause: 0.10 },
    { cell: stop3, kind: "relic_altar", label: "+RELIC", color: theme.gold, pause: 0.10 },
    { cell: peakCell, kind: "boss", label: `+${maxCount} XP!`, color: theme.gold, pause: 0.16 },
  ];

  // Ensure milestones are ordered cleanly left-to-right by week before the boss
  const specialMap = new Map();
  for (const m of milestones) {
    specialMap.set(`${m.cell.w},${m.cell.d}`, m.kind);
  }

  const centerOf = (c) => ({
    x: startX + c.w * step + cell / 2,
    y: startY + c.d * step + cell / 2,
  });

  // Build route waypoints stepping every ~3 weeks and hitting every milestone cell exactly!
  const milestoneByWeek = new Map(milestones.slice(0, 3).map((m) => [m.cell.w, m]));
  const routeCells = [];
  const stopIndices = [];

  for (let w = 0; w < cols; w += 3) {
    // Check if a milestone lies in [w, w+2]
    let mHit = null;
    for (let k = w; k < Math.min(cols, w + 3); k++) {
      if (milestoneByWeek.has(k)) {
        mHit = milestoneByWeek.get(k);
        break;
      }
    }
    if (mHit) {
      stopIndices.push(routeCells.length);
      routeCells.push(mHit.cell);
    } else {
      let best = grid[w][3];
      for (let d = 0; d < rows; d++) {
        if (grid[w][d].count > best.count) best = grid[w][d];
      }
      routeCells.push(best);
    }
  }
  // Final destination: Boss Lair
  stopIndices.push(routeCells.length);
  routeCells.push(peakCell);

  const journey = buildTimedJourney(
    routeCells.map(centerOf),
    stopIndices,
    milestones.map((m) => m.pause)
  );

  // Extract exact SMIL unlock timestamps for each gear upgrade
  const [winShield, winBlade, winRelic, winBoss] = journey.stopWindows;

  // Render all 52x7 dungeon room tiles
  const tiles = [];
  for (let w = 0; w < cols; w++) {
    for (let d = 0; d < rows; d++) {
      const { lvl, count } = grid[w][d];
      const x = startX + w * step;
      const y = startY + d * step;
      const specialKind = specialMap.get(`${w},${d}`) || null;
      const isBoss = specialKind === "boss";
      const isMilestone = Boolean(specialKind);
      const v = roomHash(w, d, count);

      const borderCol = isBoss
        ? theme.gold
        : isMilestone
          ? theme.accentBright
          : theme.strokes[lvl];
      const borderW = isBoss ? 1.5 : isMilestone ? 1.2 : 1;

      let room = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cell}" height="${cell}" fill="${theme.fills[lvl]}" stroke="${borderCol}" stroke-width="${borderW}"/>`;
      room += `<rect x="${(x + 1).toFixed(1)}" y="${(y + 1).toFixed(1)}" width="${cell - 2}" height="1" fill="${theme.bevels[lvl]}" opacity="${lvl === 0 ? 0.55 : 0.7}"/>`;
      room += renderRoomDetails(x, y, lvl, v, theme, specialKind);
      tiles.push(room);
    }
  }

  // Month & weekday labels
  const monthLabels = [];
  let lastM = -1;
  for (let w = 0; w < cols; w++) {
    const dt = weeks[w]?.contributionDays?.[0]?.date;
    if (!dt) continue;
    const m = Number(dt.split("-")[1]) - 1;
    if (m !== lastM) {
      lastM = m;
      const x = (startX + w * step).toFixed(1);
      monthLabels.push(`<text x="${x}" y="${startY - 10}" fill="${theme.textMuted}" font-size="10.5" class="mono">${MONTHS[m]}</text>`);
    }
  }

  const dayLabels = [
    { d: 1, label: "Mon" },
    { d: 3, label: "Wed" },
    { d: 5, label: "Fri" },
  ]
    .map(({ d, label }) => {
      const y = (startY + d * step + cell * 0.78).toFixed(1);
      return `<text x="${startX - 10}" y="${y}" text-anchor="end" fill="${theme.textMuted}" font-size="10.5" class="mono">${label}</text>`;
    })
    .join("");

  // Synchronized floating pixel loot popups + sparkle bursts at each of the 4 stops!
  const popupsMarkup = journey.stopWindows
    .map((win, idx) => {
      const m = milestones[idx];
      const cx = win.pt.x;
      const cy = win.pt.y;
      const pillW = m.label.length * 7.2 + 14;
      const boxX = Math.max(28, Math.min(W - pillW - 28, cx - pillW / 2));
      const boxY = Math.max(58, cy - 28);
      const endClamped = Math.min(0.992, win.endT);
      const tBefore = Math.max(0.001, win.startT - 0.004).toFixed(4);
      const tStart = win.startT.toFixed(4);
      const tMid = ((win.startT + endClamped) / 2).toFixed(4);
      const tEnd = endClamped.toFixed(4);
      const tAfter = Math.min(0.998, endClamped + 0.004).toFixed(4);

      return `
    <g opacity="0">
      <animate attributeName="opacity" dur="${LOOP_SEC}s" repeatCount="indefinite"
        keyTimes="0;${tBefore};${tStart};${tMid};${tEnd};${tAfter};1"
        values="0;0;1;1;0.95;0;0"/>
      <animateTransform attributeName="transform" type="translate" dur="${LOOP_SEC}s" repeatCount="indefinite"
        keyTimes="0;${tStart};${tEnd};1" values="0,4;0,4;0,-8;0,-8"/>
      <!-- Pixel sparkle burst around loot tile -->
      <g shape-rendering="crispEdges">
        <rect x="${(cx - 11).toFixed(1)}" y="${(cy - 11).toFixed(1)}" width="2" height="2" fill="${m.color}"/>
        <rect x="${(cx + 9).toFixed(1)}" y="${(cy - 11).toFixed(1)}" width="2" height="2" fill="${m.color}"/>
        <rect x="${(cx - 11).toFixed(1)}" y="${(cy + 9).toFixed(1)}" width="2" height="2" fill="${m.color}"/>
        <rect x="${(cx + 9).toFixed(1)}" y="${(cy + 9).toFixed(1)}" width="2" height="2" fill="${m.color}"/>
        <rect x="${boxX.toFixed(1)}" y="${boxY.toFixed(1)}" width="${pillW.toFixed(1)}" height="17" fill="${theme.popupBg}" stroke="${m.color}" stroke-width="1.2"/>
      </g>
      <text x="${(boxX + pillW / 2).toFixed(1)}" y="${(boxY + 12).toFixed(1)}" text-anchor="middle" fill="${m.color}" font-size="10" font-weight="700" class="mono">${m.label}</text>
    </g>`;
    })
    .join("");

  // Synchronized slash animation: ONLY slashes while paused at a stop!
  const slashTimes = [0];
  const slashVals = [0];
  for (const win of journey.stopWindows) {
    const a = Math.max(0.002, win.startT + 0.008);
    const b = Math.min(0.992, win.startT + (win.endT - win.startT) * 0.45);
    const c = Math.min(0.996, win.startT + (win.endT - win.startT) * 0.78);
    slashTimes.push(a - 0.001, a, b, c, Math.min(0.998, win.endT));
    slashVals.push(0, 1, 0, 1, 0);
  }
  slashTimes.push(1);
  slashVals.push(0);

  // Corner flickering pixel wall torches inside the dungeon frame
  const torchPositions = [
    [28, 66],
    [W - 36, 66],
    [28, H - 56],
    [W - 36, H - 56],
  ];
  const cornerTorches = torchPositions
    .map(
      ([tx, ty]) => `
    <g shape-rendering="crispEdges">
      <rect x="${tx + 2}" y="${ty + 6}" width="4" height="6" fill="${theme.chestWood}"/>
      <g class="flicker">
        <rect x="${tx + 1}" y="${ty + 2}" width="6" height="4" fill="${theme.flame}"/>
        <rect x="${tx + 2}" y="${ty}" width="4" height="3" fill="${theme.flameCore}"/>
      </g>
    </g>`
    )
    .join("");

  // Segmented pixel streak bar
  const streakFillBlocks = Math.min(10, Math.max(1, Math.round((streak.current / Math.max(1, streak.longest, 30)) * 10)));
  const streakBar = Array.from({ length: 10 }, (_, i) => {
    const bx = 336 + i * 10;
    const filled = i < streakFillBlocks;
    return `<rect x="${bx}" y="28" width="7" height="10" fill="${filled ? theme.accent : theme.cardBg}" stroke="${theme.hudBorder}" stroke-width="1"/>`;
  }).join("");

  // Live HUD GEAR slots (4 16x16 pixel slots that light up as the Hero collects Shield -> Blade -> Relic -> Crown!)
  const gearSlotX = 588;
  const hudGearSlots = `
    <g shape-rendering="crispEdges">
      <!-- Slot 1: Shield -->
      <rect x="${gearSlotX}" y="24" width="18" height="18" fill="${theme.cardBg}" stroke="${theme.hudBorder}" stroke-width="1"/>
      <g opacity="0.22">
        <rect x="${gearSlotX + 5}" y="28" width="8" height="6" fill="${theme.textDim}"/>
        <rect x="${gearSlotX + 7}" y="34" width="4" height="3" fill="${theme.textDim}"/>
      </g>
      <g opacity="0">
        ${smilUnlockOpacity(winShield.startT + 0.03)}
        <rect x="${gearSlotX}" y="24" width="18" height="18" fill="none" stroke="${theme.heroTunic}" stroke-width="1.2"/>
        <rect x="${gearSlotX + 5}" y="28" width="8" height="6" fill="${theme.heroTunic}"/>
        <rect x="${gearSlotX + 7}" y="34" width="4" height="3" fill="${theme.heroTunic}"/>
        <rect x="${gearSlotX + 8}" y="29" width="2" height="5" fill="${theme.heroArmor}"/>
      </g>

      <!-- Slot 2: Emerald Blade -->
      <rect x="${gearSlotX + 23}" y="24" width="18" height="18" fill="${theme.cardBg}" stroke="${theme.hudBorder}" stroke-width="1"/>
      <g opacity="0.22">
        <rect x="${gearSlotX + 34}" y="27" width="2" height="2" fill="${theme.textDim}"/>
        <rect x="${gearSlotX + 32}" y="29" width="2" height="2" fill="${theme.textDim}"/>
        <rect x="${gearSlotX + 30}" y="31" width="2" height="2" fill="${theme.textDim}"/>
        <rect x="${gearSlotX + 28}" y="33" width="2" height="2" fill="${theme.textDim}"/>
      </g>
      <g opacity="0">
        ${smilUnlockOpacity(winBlade.startT + 0.03)}
        <rect x="${gearSlotX + 23}" y="24" width="18" height="18" fill="none" stroke="${theme.accent}" stroke-width="1.2"/>
        <rect x="${gearSlotX + 34}" y="27" width="2" height="2" fill="${theme.accentBright}"/>
        <rect x="${gearSlotX + 32}" y="29" width="2" height="2" fill="${theme.accent}"/>
        <rect x="${gearSlotX + 30}" y="31" width="2" height="2" fill="${theme.accent}"/>
        <rect x="${gearSlotX + 28}" y="33" width="2" height="2" fill="${theme.gold}"/>
        <rect x="${gearSlotX + 27}" y="35" width="2" height="2" fill="${theme.chestWood}"/>
      </g>

      <!-- Slot 3: Relic -->
      <rect x="${gearSlotX + 46}" y="24" width="18" height="18" fill="${theme.cardBg}" stroke="${theme.hudBorder}" stroke-width="1"/>
      <g opacity="0.22">
        <rect x="${gearSlotX + 53}" y="28" width="4" height="10" fill="${theme.textDim}"/>
        <rect x="${gearSlotX + 51}" y="30" width="8" height="6" fill="${theme.textDim}"/>
      </g>
      <g opacity="0">
        ${smilUnlockOpacity(winRelic.startT + 0.03)}
        <rect x="${gearSlotX + 46}" y="24" width="18" height="18" fill="none" stroke="${theme.gold}" stroke-width="1.2"/>
        <rect x="${gearSlotX + 53}" y="28" width="4" height="10" fill="${theme.gem}"/>
        <rect x="${gearSlotX + 51}" y="30" width="8" height="6" fill="${theme.accentBright}"/>
        <rect x="${gearSlotX + 54}" y="32" width="2" height="2" fill="${theme.gold}"/>
      </g>

      <!-- Slot 4: Boss Crown -->
      <rect x="${gearSlotX + 69}" y="24" width="18" height="18" fill="${theme.cardBg}" stroke="${theme.hudBorder}" stroke-width="1"/>
      <g opacity="0.22">
        <rect x="${gearSlotX + 73}" y="34" width="10" height="3" fill="${theme.textDim}"/>
        <rect x="${gearSlotX + 73}" y="30" width="2" height="4" fill="${theme.textDim}"/>
        <rect x="${gearSlotX + 77}" y="29" width="2" height="5" fill="${theme.textDim}"/>
        <rect x="${gearSlotX + 81}" y="30" width="2" height="4" fill="${theme.textDim}"/>
      </g>
      <g opacity="0">
        ${smilUnlockOpacity(winBoss.startT + 0.04)}
        <rect x="${gearSlotX + 69}" y="24" width="18" height="18" fill="none" stroke="${theme.gold}" stroke-width="1.2"/>
        <rect x="${gearSlotX + 73}" y="34" width="10" height="3" fill="${theme.gold}"/>
        <rect x="${gearSlotX + 73}" y="30" width="2" height="4" fill="${theme.gold}"/>
        <rect x="${gearSlotX + 77}" y="29" width="2" height="5" fill="${theme.gold}"/>
        <rect x="${gearSlotX + 81}" y="30" width="2" height="4" fill="${theme.gold}"/>
      </g>
    </g>`;

  const bossX = startX + peakCell.w * step + cell / 2;
  const bossY = startY + peakCell.d * step + cell / 2;

  const legend = theme.fills
    .map((f, i) => `<rect x="${i * 15}" y="0" width="11" height="11" fill="${f}" stroke="${theme.strokes[i]}" stroke-width="1"/>`)
    .join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none"
  xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Pixel Commit Dungeon Contribution Graph">
  <defs>
    <!-- 2x2 Bayer pixel halftone / dither patterns -->
    <pattern id="ditherLight" width="4" height="4" patternUnits="userSpaceOnUse">
      <rect x="0" y="0" width="2" height="2" fill="${theme.ditherDot}"/>
      <rect x="2" y="2" width="2" height="2" fill="${theme.ditherDot}"/>
    </pattern>
    <pattern id="ditherDark" width="4" height="4" patternUnits="userSpaceOnUse">
      <rect x="0" y="0" width="2" height="2" fill="${theme.ditherStrong}"/>
      <rect x="2" y="2" width="2" height="2" fill="${theme.ditherStrong}"/>
    </pattern>
    <pattern id="ditherBackdrop" width="6" height="6" patternUnits="userSpaceOnUse">
      <rect x="0" y="0" width="2" height="2" fill="${theme.ditherDot}" opacity="${isDark ? 0.28 : 0.38}"/>
      <rect x="3" y="3" width="2" height="2" fill="${theme.ditherDot}" opacity="${isDark ? 0.28 : 0.38}"/>
    </pattern>
    <style>
      .mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-variant-numeric: tabular-nums;
      }
      @keyframes bossBlink {
        0%, 100% { opacity: 0.95; }
        50% { opacity: 0.25; }
      }
      @keyframes relicSpark {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.55; }
      }
      @keyframes torchFlicker {
        0%, 100% { opacity: 1; transform: translateY(0px); }
        50% { opacity: 0.72; transform: translateY(-1px); }
      }
      @keyframes slimeHop {
        0%, 75%, 100% { transform: translateY(0px); }
        88% { transform: translateY(-1.5px); }
      }
      @keyframes stepBob {
        0%, 100% { transform: translateY(0px); }
        50% { transform: translateY(-2px); }
      }
      .boss-frame { animation: bossBlink 1.8s steps(2, end) infinite; }
      .relic { animation: relicSpark 2.2s steps(3, end) infinite; }
      .flicker { animation: torchFlicker 0.65s steps(2, end) infinite; }
      .slime-hop { animation: slimeHop 2.6s steps(2, end) infinite; }
      .hero-bob { animation: stepBob 0.42s steps(2, end) infinite; }
      @media (prefers-reduced-motion: reduce) {
        .boss-frame, .relic, .flicker, .slime-hop, .hero-bob { animation: none !important; }
      }
    </style>
  </defs>

  <!-- Outer card matching stats card -->
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12" fill="${theme.cardBg}" stroke="${theme.cardBorder}" stroke-width="1"/>

  <!-- Dungeon chamber brick border + halftone floor backdrop -->
  <g shape-rendering="crispEdges">
    <rect x="20" y="58" width="${W - 40}" height="176" fill="${theme.wallBg}" stroke="${theme.wallBrick}" stroke-width="2"/>
    <rect x="22" y="60" width="${W - 44}" height="172" fill="url(#ditherBackdrop)"/>
  </g>
  ${cornerTorches}

  <!-- Top Pixel RPG HUD bar -->
  <g shape-rendering="crispEdges">
    <rect x="20" y="16" width="${W - 40}" height="34" fill="${theme.hudBg}" stroke="${theme.hudBorder}" stroke-width="1"/>
    <rect x="32" y="34" width="2" height="2" fill="${theme.chestWood}"/>
    <rect x="34" y="32" width="2" height="2" fill="${theme.gold}"/>
    <rect x="36" y="30" width="2" height="2" fill="${theme.textStrong}"/>
    <rect x="38" y="28" width="2" height="2" fill="${theme.textStrong}"/>
    <rect x="40" y="26" width="2" height="2" fill="${theme.accent}"/>
    <rect x="32" y="30" width="2" height="2" fill="${theme.gold}"/>
    <rect x="36" y="34" width="2" height="2" fill="${theme.gold}"/>
    ${streakBar}
  </g>

  <text x="50" y="37" fill="${theme.textStrong}" font-size="12" font-weight="700" class="mono">COMMIT DUNGEON</text>
  <text x="174" y="37" fill="${theme.accent}" font-size="11.5" font-weight="700" class="mono">XP ${calendar.totalContributions.toLocaleString("en-US")}</text>
  <text x="284" y="37" fill="${theme.textMuted}" font-size="11" class="mono">STREAK</text>
  <text x="444" y="37" fill="${theme.textStrong}" font-size="11.5" font-weight="700" class="mono">${streak.current}D</text>
  <text x="540" y="37" fill="${theme.textMuted}" font-size="11" class="mono">GEAR</text>
  ${hudGearSlots}
  <text x="${W - 32}" y="37" text-anchor="end" fill="${theme.gold}" font-size="11.5" font-weight="700" class="mono">BOSS: ${maxCount} COMMITS</text>

  <!-- Month & weekday labels -->
  <g>${monthLabels.join("")}</g>
  <g>${dayLabels}</g>

  <!-- 52x7 Pixelated Dungeon Map -->
  <g shape-rendering="crispEdges">
    <path d="${journey.absPath}" stroke="${theme.trail}" stroke-width="2" stroke-dasharray="2 4" opacity="0.38" fill="none"/>
    ${tiles.join("\n    ")}
    <rect class="boss-frame" x="${(bossX - 10).toFixed(1)}" y="${(bossY - 10).toFixed(1)}" width="20" height="20" fill="none" stroke="${theme.gold}" stroke-width="2" stroke-dasharray="4 4"/>
  </g>

  <!-- Animated 8-bit Hero with Timed Stops & Progressive Gear Upgrades -->
  <g transform="translate(${journey.origin.x.toFixed(1)}, ${journey.origin.y.toFixed(1)})" shape-rendering="crispEdges">
    <g>
      <animateMotion dur="${LOOP_SEC}s" repeatCount="indefinite" calcMode="linear"
        keyPoints="${journey.keyPointsStr}" keyTimes="${journey.keyTimesStr}" path="${journey.relPath}"/>
      <g class="hero-bob">
        <!-- Pixel ground shadow -->
        <rect x="-5" y="6" width="10" height="2" fill="${theme.heroOutline}" opacity="0.55"/>

        <!-- Stage 3 upgrade: Flowing crimson hero cape (unlocked at Relic Altar) -->
        <g opacity="0">
          ${smilUnlockOpacity(winRelic.startT + 0.03)}
          <rect x="-7" y="-2" width="3" height="7" fill="${theme.heroCape}"/>
          <rect x="-8" y="2" width="2" height="4" fill="${theme.heroCape}"/>
        </g>

        <!-- Base Hero Helmet & Tunic -->
        <rect x="-5" y="-8" width="10" height="6" fill="${theme.heroOutline}"/>
        <rect x="-4" y="-7" width="8" height="4" fill="${theme.heroArmor}"/>
        <rect x="-2" y="-5" width="5" height="2" fill="${theme.heroTunic}"/>
        <rect x="-5" y="-2" width="10" height="7" fill="${theme.heroOutline}"/>
        <rect x="-4" y="-1" width="8" height="5" fill="${theme.heroTunic}"/>
        <rect x="-2" y="0" width="4" height="2" fill="${theme.heroArmor}"/>

        <!-- Stage 1 starter weapon: short iron dagger (hidden once Emerald Blade is forged) -->
        <g opacity="1">
          <animate attributeName="opacity" dur="${LOOP_SEC}s" repeatCount="indefinite" calcMode="discrete"
            keyTimes="0;${(winBlade.startT + 0.03).toFixed(4)};0.999;1" values="1;0;0;1"/>
          <rect x="5" y="-3" width="2" height="5" fill="${theme.textMuted}"/>
          <rect x="4" y="0" width="4" height="1" fill="${theme.chestWood}"/>
        </g>

        <!-- Stage 1 upgrade: Gleaming Knight Shield (unlocked at Stop 1) -->
        <g opacity="0">
          ${smilUnlockOpacity(winShield.startT + 0.03)}
          <rect x="-8" y="-3" width="4" height="7" fill="${theme.heroOutline}"/>
          <rect x="-7" y="-2" width="3" height="5" fill="${theme.heroTunic}"/>
          <rect x="-6" y="-1" width="1" height="3" fill="${theme.gold}"/>
        </g>

        <!-- Stage 2 upgrade: Glowing Emerald Greatsword (unlocked at Stop 2) -->
        <g opacity="0">
          ${smilUnlockOpacity(winBlade.startT + 0.03)}
          <rect x="5" y="-9" width="2" height="9" fill="${theme.accentBright}"/>
          <rect x="6" y="-8" width="1" height="7" fill="${theme.gem}"/>
          <rect x="4" y="-1" width="4" height="2" fill="${theme.gold}"/>
          <rect x="5" y="1" width="2" height="2" fill="${theme.chestWood}"/>
        </g>

        <!-- Stage 4 upgrade: Golden Boss Crown (unlocked at Boss Lair!) -->
        <g opacity="0">
          ${smilUnlockOpacity(winBoss.startT + 0.04)}
          <rect x="-4" y="-11" width="8" height="2" fill="${theme.gold}"/>
          <rect x="-4" y="-13" width="2" height="2" fill="${theme.gold}"/>
          <rect x="-1" y="-14" width="2" height="3" fill="${theme.gold}"/>
          <rect x="2" y="-13" width="2" height="2" fill="${theme.gold}"/>
        </g>

        <!-- Synchronized pixel sword slash (ONLY triggers when hero stops to loot/fight!) -->
        <g opacity="0">
          <animate attributeName="opacity" dur="${LOOP_SEC}s" repeatCount="indefinite" calcMode="discrete"
            keyTimes="${slashTimes.map((v) => v.toFixed(4)).join(";")}"
            values="${slashVals.join(";")}"/>
          <rect x="8" y="-8" width="2" height="2" fill="${theme.gold}"/>
          <rect x="10" y="-6" width="2" height="4" fill="${theme.flameCore}"/>
          <rect x="10" y="-2" width="2" height="4" fill="${theme.accentBright}"/>
          <rect x="8" y="2" width="2" height="2" fill="${theme.gold}"/>
        </g>
      </g>
    </g>
  </g>

  <!-- Synchronized Floating Loot Popups & Sparkle Bursts -->
  <g>${popupsMarkup}</g>

  <!-- Pixel Footer -->
  <text x="24" y="${H - 16}" fill="${theme.textDim}" font-size="10.5" class="mono">52W PIXEL ROGUELIKE · ROOMS ${roomsCleared}/365 · SHIELD → BLADE → RELIC → BOSS</text>
  <g transform="translate(${W - 156}, ${H - 25})" shape-rendering="crispEdges">
    <text x="-8" y="9.5" text-anchor="end" fill="${theme.textMuted}" font-size="10.5" class="mono">Less</text>
    ${legend}
    <text x="80" y="9.5" fill="${theme.textMuted}" font-size="10.5" class="mono">More</text>
  </g>
</svg>
`;
}

const calendar = await fetchCalendar(USERNAME, TOKEN);
const streak = computeStreak(calendar.weeks);
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "dungeon-dark.svg"), renderDungeon(calendar, streak, THEMES.dark, true), "utf8");
writeFileSync(join(OUT_DIR, "dungeon-light.svg"), renderDungeon(calendar, streak, THEMES.light, false), "utf8");

console.log(
  `Generated upgraded dungeon-dark.svg & dungeon-light.svg for ${USERNAME}: total=${calendar.totalContributions}, streak=${streak.current}d`
);
