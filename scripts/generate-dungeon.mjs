import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const USERNAME = process.env.GITHUB_USER || "BGLuis";
const TOKEN = process.env.GITHUB_TOKEN;
const OUT_DIR = process.env.OUT_DIR || "dist";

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

// Deterministic hash so room variants stay stable per date without flickering on reruns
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
    hudBg: "#161b22",
    hudBorder: "#30363d",
    ditherDot: "#21262d",
    ditherStrong: "#0b0f14",
    textStrong: "#e6edf3",
    textMuted: "#8b949e",
    textDim: "#6e7681",
    accent: "#39d353",
    gold: "#f2cc60",
    goldDark: "#b08826",
    heroArmor: "#e6edf3",
    heroTunic: "#58a6ff",
    heroOutline: "#0d1117",
    trail: "#58a6ff",
    flame: "#ff9b42",
    flameCore: "#ffe082",
    slime: "#7ee787",
    slimeEye: "#0d1117",
    gem: "#d2ffe0",
    gemShade: "#56e36d",
    stoneDetail: "#262e39",
    stoneShadow: "#0b0f14",
    chestWood: "#a46a34",
    chestTrim: "#f2cc60",
    fills: ["#151b23", "#0e4429", "#006d32", "#26a641", "#39d353"],
    strokes: ["#212834", "#175e3a", "#0f8c46", "#37c454", "#7ee787"],
    bevels: ["#1e2631", "#18643e", "#129e50", "#4cd465", "#a2f5b1"],
  },
  light: {
    cardBg: "#ffffff",
    cardBorder: "#d0d7de",
    hudBg: "#f6f8fa",
    hudBorder: "#d0d7de",
    ditherDot: "#d8dee4",
    ditherStrong: "#eaeef2",
    textStrong: "#1f2328",
    textMuted: "#57606a",
    textDim: "#8c959f",
    accent: "#1a7f37",
    gold: "#bf8700",
    goldDark: "#7d4e00",
    heroArmor: "#1f2328",
    heroTunic: "#0969da",
    heroOutline: "#ffffff",
    trail: "#0969da",
    flame: "#d95d1e",
    flameCore: "#f5b82e",
    slime: "#116329",
    slimeEye: "#ffffff",
    gem: "#ffffff",
    gemShade: "#dafbe1",
    stoneDetail: "#d0d7de",
    stoneShadow: "#e6ebf1",
    chestWood: "#8a5320",
    chestTrim: "#d49b00",
    fills: ["#ebedf0", "#9be9a8", "#40c463", "#30a14e", "#216e39"],
    strokes: ["#d0d7de", "#6fd684", "#2ba84e", "#21803b", "#144d26"],
    bevels: ["#ffffff", "#c2f5cb", "#78de92", "#52c46f", "#3ea85c"],
  },
};

// Draws crisp 2px-grid pixel art inside a 14x14 dungeon room tile at (x, y)
function renderRoomDetails(x, y, lvl, variant, t, isPeak) {
  const px = (dx, dy, w, h, fill, op = 1) => {
    const opAttr = op < 1 ? ` opacity="${op}"` : "";
    return `<rect x="${(x + dx).toFixed(1)}" y="${(y + dy).toFixed(1)}" width="${w}" height="${h}" fill="${fill}"${opAttr}/>`;
  };

  if (isPeak) {
    // BOSS LAIR: golden corner brackets + 8-bit pixel crown
    return [
      px(1, 1, 12, 12, t.goldDark, 0.22),
      px(3, 8, 8, 2, t.gold),
      px(3, 4, 2, 4, t.gold),
      px(6, 3, 2, 5, t.gold),
      px(9, 4, 2, 4, t.gold),
      px(4, 9, 6, 1, t.goldDark),
      px(6, 6, 2, 1, t.cardBg),
    ].join("");
  }

  // Level 0: Empty stone dungeon floor variations (4 styles)
  if (lvl === 0) {
    switch (variant % 4) {
      case 0:
        // Dithered stone halftone floor
        return `<rect x="${(x + 1).toFixed(1)}" y="${(y + 1).toFixed(1)}" width="12" height="12" fill="url(#ditherLight)" opacity="0.65"/>`;
      case 1:
        // Cracked flagstones
        return [
          px(2, 6, 10, 1, t.stoneDetail, 0.7),
          px(6, 2, 1, 4, t.stoneDetail, 0.7),
          px(9, 7, 1, 5, t.stoneDetail, 0.7),
        ].join("");
      case 2:
        // Dungeon grate / trapdoor
        return [
          px(3, 3, 8, 8, t.stoneShadow, 0.75),
          px(5, 3, 1, 8, t.stoneDetail, 0.8),
          px(8, 3, 1, 8, t.stoneDetail, 0.8),
          px(3, 6, 8, 1, t.stoneDetail, 0.8),
        ].join("");
      default:
        // Scattered cobble dots
        return [
          px(3, 3, 2, 2, t.stoneDetail, 0.55),
          px(9, 5, 2, 1, t.stoneDetail, 0.55),
          px(5, 9, 2, 2, t.stoneDetail, 0.55),
        ].join("");
    }
  }

  // Level 1: Mossy crypt / shallow corridor variations (4 styles)
  if (lvl === 1) {
    switch (variant % 4) {
      case 0:
        // Halftone mossy floor
        return `<rect x="${(x + 1).toFixed(1)}" y="${(y + 1).toFixed(1)}" width="12" height="12" fill="url(#ditherDark)" opacity="0.4"/>`;
      case 1:
        // Pixel stone stairs
        return [
          px(3, 9, 8, 2, t.bevels[1], 0.7),
          px(5, 6, 6, 2, t.bevels[1], 0.55),
          px(7, 3, 4, 2, t.bevels[1], 0.45),
        ].join("");
      case 2:
        // Small wall torch ember
        return [
          px(6, 5, 2, 2, t.flame, 0.85),
          px(6, 7, 2, 3, t.stoneShadow, 0.7),
        ].join("");
      default:
        // Corner pillars
        return [
          px(2, 2, 2, 2, t.bevels[1], 0.55),
          px(10, 2, 2, 2, t.bevels[1], 0.55),
          px(2, 10, 2, 2, t.bevels[1], 0.55),
          px(10, 10, 2, 2, t.bevels[1], 0.55),
        ].join("");
    }
  }

  // Level 2: Active chambers (Slime, Torch, Archway, Pillar Hall)
  if (lvl === 2) {
    switch (variant % 4) {
      case 0:
        // Cute 8-bit Slime room (nod to slime-RPG!)
        return [
          px(4, 6, 6, 4, t.slime, 0.9),
          px(5, 5, 4, 1, t.slime, 0.9),
          px(5, 7, 1, 1, t.slimeEye),
          px(8, 7, 1, 1, t.slimeEye),
        ].join("");
      case 1:
        // Pixel brazier / campfire
        return [
          px(6, 3, 2, 2, t.flameCore, 0.9),
          px(5, 5, 4, 3, t.flame, 0.9),
          px(4, 8, 6, 2, t.stoneShadow, 0.8),
        ].join("");
      case 2:
        // Dungeon archway door
        return [
          px(4, 4, 6, 7, t.stoneShadow, 0.55),
          px(5, 3, 4, 1, t.bevels[2], 0.8),
          px(4, 4, 1, 7, t.bevels[2], 0.7),
          px(9, 4, 1, 7, t.bevels[2], 0.7),
        ].join("");
      default:
        // Halftone checkered chamber
        return [
          `<rect x="${(x + 2).toFixed(1)}" y="${(y + 2).toFixed(1)}" width="10" height="10" fill="url(#ditherDark)" opacity="0.32"/>`,
          px(6, 6, 2, 2, t.bevels[2], 0.85),
        ].join("");
    }
  }

  // Level 3: Treasure / Armory rooms (Chest, Mana Gem, Pixel Sword, Shield)
  if (lvl === 3) {
    switch (variant % 4) {
      case 0:
        // 8-bit Treasure Chest
        return [
          px(3, 5, 8, 6, t.chestWood),
          px(3, 5, 8, 2, t.chestTrim),
          px(6, 7, 2, 2, t.chestTrim),
        ].join("");
      case 1:
        // Pixel Mana Crystal
        return [
          px(6, 3, 2, 8, t.gem, 0.92),
          px(4, 5, 6, 4, t.gem, 0.88),
          px(5, 6, 2, 2, t.gemShade, 0.85),
        ].join("");
      case 2:
        // Pixel Sword
        return [
          px(8, 3, 2, 2, t.gem, 0.95),
          px(6, 5, 2, 2, t.gem, 0.95),
          px(4, 7, 2, 2, t.gem, 0.95),
          px(4, 5, 2, 1, t.gold),
          px(6, 7, 1, 2, t.gold),
          px(3, 9, 2, 2, t.chestWood),
        ].join("");
      default:
        // Pixel Heater Shield
        return [
          px(4, 3, 6, 5, t.gem, 0.9),
          px(5, 8, 4, 2, t.gem, 0.9),
          px(6, 10, 2, 1, t.gem, 0.9),
          px(6, 4, 2, 4, t.accent, 0.85),
        ].join("");
    }
  }

  // Level 4: Elite Vault rooms (Glowing Relic, Gold Chest, Pixel Skull Shrine)
  switch (variant % 3) {
    case 0:
      // Gleaming Pixel Relic Diamond (animated shimmer)
      return `<g class="relic">${[
        px(6, 2, 2, 10, t.gem),
        px(4, 4, 6, 6, t.gem),
        px(3, 6, 8, 2, t.gem),
        px(6, 5, 2, 2, t.gold),
      ].join("")}</g>`;
    case 1:
      // Golden Vault Chest
      return [
        px(2, 4, 10, 7, t.goldDark),
        px(3, 5, 8, 5, t.gold),
        px(2, 6, 10, 1, t.heroOutline, 0.6),
        px(6, 6, 2, 2, t.gem),
      ].join("");
    default:
      // Elite Shrine / Pixel Skull
      return [
        px(4, 3, 6, 5, t.gem),
        px(5, 8, 4, 2, t.gem),
        px(5, 5, 1, 2, t.slimeEye),
        px(8, 5, 1, 2, t.slimeEye),
        px(6, 8, 1, 2, t.slimeEye),
      ].join("");
  }
}

function renderDungeon(calendar, streak, theme, isDark) {
  const W = 1080;
  const H = 268;
  const weeks = calendar.weeks.slice(-52);
  const cols = weeks.length;
  const rows = 7;

  const cell = 14;
  const gap = 4.6;
  const step = cell + gap;
  const startX = 68;
  const startY = 86;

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

  // Orthogonal dungeon corridor route (only horizontal & vertical pixel hops!)
  const waypoints = [];
  for (let w = 0; w < cols; w += 2) {
    let best = grid[w][3];
    for (let d = 0; d < rows; d++) {
      if (grid[w][d].count > best.count) best = grid[w][d];
    }
    waypoints.push({
      x: startX + best.w * step + cell / 2,
      y: startY + best.d * step + cell / 2,
    });
  }
  // Ensure the final destination visits the Boss Lair!
  const bossX = startX + peakCell.w * step + cell / 2;
  const bossY = startY + peakCell.d * step + cell / 2;
  waypoints.push({ x: bossX, y: bossY });

  // Build Manhattan (orthogonal) pixel corridor path + relative path for <animateMotion>
  const firstPt = waypoints[0];
  let absPath = `M ${firstPt.x.toFixed(1)} ${firstPt.y.toFixed(1)}`;
  let relPath = "M 0 0";
  let prev = firstPt;
  for (let i = 1; i < waypoints.length; i++) {
    const curr = waypoints[i];
    const midX = ((prev.x + curr.x) / 2);
    absPath += ` L ${midX.toFixed(1)} ${prev.y.toFixed(1)} L ${midX.toFixed(1)} ${curr.y.toFixed(1)} L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
    relPath += ` L ${(midX - firstPt.x).toFixed(1)} ${(prev.y - firstPt.y).toFixed(1)} L ${(midX - firstPt.x).toFixed(1)} ${(curr.y - firstPt.y).toFixed(1)} L ${(curr.x - firstPt.x).toFixed(1)} ${(curr.y - firstPt.y).toFixed(1)}`;
    prev = curr;
  }

  // Render all 52x7 pixel dungeon rooms
  const tiles = [];
  for (let w = 0; w < cols; w++) {
    for (let d = 0; d < rows; d++) {
      const { lvl, count } = grid[w][d];
      const x = startX + w * step;
      const y = startY + d * step;
      const isPeak = w === peakCell.w && d === peakCell.d;
      const v = roomHash(w, d, count);

      const borderCol = isPeak ? theme.gold : theme.strokes[lvl];
      const borderW = isPeak ? 1.4 : 1;

      let room = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cell}" height="${cell}" fill="${theme.fills[lvl]}" stroke="${borderCol}" stroke-width="${borderW}"/>`;
      // Crisp 1px top pixel bevel highlight
      room += `<rect x="${(x + 1).toFixed(1)}" y="${(y + 1).toFixed(1)}" width="${cell - 2}" height="1" fill="${theme.bevels[lvl]}" opacity="${lvl === 0 ? 0.55 : 0.7}"/>`;
      // Handcrafted pixel room variation inside the tile
      room += renderRoomDetails(x, y, lvl, v, theme, isPeak);
      tiles.push(room);
    }
  }

  // Month & day labels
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

  // Segmented pixel streak bar (10 pixel blocks)
  const streakFillBlocks = Math.min(10, Math.max(1, Math.round((streak.current / Math.max(1, streak.longest, 30)) * 10)));
  const streakBar = Array.from({ length: 10 }, (_, i) => {
    const bx = 374 + i * 11;
    const filled = i < streakFillBlocks;
    return `<rect x="${bx}" y="28" width="8" height="10" fill="${filled ? theme.accent : theme.cardBg}" stroke="${theme.hudBorder}" stroke-width="1"/>`;
  }).join("");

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
      <rect x="0" y="0" width="2" height="2" fill="${theme.ditherDot}" opacity="${isDark ? 0.25 : 0.35}"/>
      <rect x="3" y="3" width="2" height="2" fill="${theme.ditherDot}" opacity="${isDark ? 0.25 : 0.35}"/>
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
      @keyframes slashPixel {
        0%, 76%, 100% { opacity: 0; }
        82%, 94% { opacity: 1; }
      }
      @keyframes stepBob {
        0%, 100% { transform: translateY(0px); }
        50% { transform: translateY(-2px); }
      }
      .boss-frame { animation: bossBlink 1.8s steps(2, end) infinite; }
      .relic { animation: relicSpark 2.4s steps(3, end) infinite; }
      .slash { animation: slashPixel 1.2s steps(2, end) infinite; }
      .hero-bob { animation: stepBob 0.45s steps(2, end) infinite; }
      @media (prefers-reduced-motion: reduce) {
        .boss-frame, .relic, .slash, .hero-bob { animation: none !important; }
      }
    </style>
  </defs>

  <!-- Outer card frame matching stats card -->
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12" fill="${theme.cardBg}" stroke="${theme.cardBorder}" stroke-width="1"/>

  <!-- Subtle halftone texture band behind the dungeon -->
  <rect x="20" y="60" width="${W - 40}" height="164" fill="url(#ditherBackdrop)" shape-rendering="crispEdges"/>

  <!-- Pixel RPG HUD bar -->
  <g shape-rendering="crispEdges">
    <rect x="20" y="16" width="${W - 40}" height="34" fill="${theme.hudBg}" stroke="${theme.hudBorder}" stroke-width="1"/>
    <!-- Pixel sword icon in HUD -->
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
  <text x="182" y="37" fill="${theme.accent}" font-size="11.5" font-weight="700" class="mono">XP ${calendar.totalContributions.toLocaleString("en-US")}</text>
  <text x="312" y="37" fill="${theme.textMuted}" font-size="11" class="mono">STREAK</text>
  <text x="494" y="37" fill="${theme.textStrong}" font-size="11.5" font-weight="700" class="mono">${streak.current}D</text>
  <text x="556" y="37" fill="${theme.textMuted}" font-size="11" class="mono">ROOMS ${roomsCleared}/365</text>
  <text x="${W - 32}" y="37" text-anchor="end" fill="${theme.gold}" font-size="11.5" font-weight="700" class="mono">BOSS PEAK: ${maxCount} COMMITS</text>

  <!-- Month & weekday labels -->
  <g>${monthLabels.join("")}</g>
  <g>${dayLabels}</g>

  <!-- Pixelated 52x7 Dungeon Map (crispEdges for authentic pixel art!) -->
  <g shape-rendering="crispEdges">
    <!-- Dotted pixel corridor path underneath tiles -->
    <path d="${absPath}" stroke="${theme.trail}" stroke-width="2" stroke-dasharray="2 4" opacity="0.4" fill="none"/>
    ${tiles.join("\n    ")}

    <!-- Blinking pixel boss target frame -->
    <rect class="boss-frame" x="${(bossX - 10).toFixed(1)}" y="${(bossY - 10).toFixed(1)}" width="20" height="20" fill="none" stroke="${theme.gold}" stroke-width="2" stroke-dasharray="4 4"/>
  </g>

  <!-- Animated 8-bit Pixel Hero anchored at firstPt so static renderers show it cleanly on the map -->
  <g transform="translate(${firstPt.x.toFixed(1)}, ${firstPt.y.toFixed(1)})" shape-rendering="crispEdges">
    <g>
      <animateMotion dur="22s" repeatCount="indefinite" path="${relPath}"/>
      <g class="hero-bob">
        <!-- Pixel drop shadow -->
        <rect x="-5" y="6" width="10" height="2" fill="${theme.heroOutline}" opacity="0.55"/>
        <!-- Helmet + visor -->
        <rect x="-5" y="-8" width="10" height="6" fill="${theme.heroOutline}"/>
        <rect x="-4" y="-7" width="8" height="4" fill="${theme.heroArmor}"/>
        <rect x="-2" y="-5" width="5" height="2" fill="${theme.heroTunic}"/>
        <!-- Tunic / body -->
        <rect x="-5" y="-2" width="10" height="7" fill="${theme.heroOutline}"/>
        <rect x="-4" y="-1" width="8" height="5" fill="${theme.heroTunic}"/>
        <rect x="-2" y="0" width="4" height="2" fill="${theme.heroArmor}"/>
        <!-- Pixel shield (left) -->
        <rect x="-7" y="-2" width="3" height="5" fill="${theme.gold}"/>
        <!-- Pixel sword (right) -->
        <rect x="5" y="-7" width="2" height="8" fill="${theme.gold}"/>
        <rect x="4" y="-1" width="4" height="2" fill="${theme.goldDark}"/>
        <!-- Stepped pixel slash effect -->
        <g class="slash">
          <rect x="8" y="-7" width="2" height="2" fill="${theme.gold}"/>
          <rect x="10" y="-5" width="2" height="4" fill="${theme.flameCore}"/>
          <rect x="10" y="-1" width="2" height="4" fill="${theme.gold}"/>
          <rect x="8" y="3" width="2" height="2" fill="${theme.gold}"/>
        </g>
      </g>
    </g>
  </g>

  <!-- Pixel Footer -->
  <text x="24" y="${H - 16}" fill="${theme.textDim}" font-size="10.5" class="mono">52W PIXEL ROGUELIKE · FLOOR / SLIME / CHEST / RELIC / BOSS</text>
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
  `Generated dungeon-dark.svg & dungeon-light.svg for ${USERNAME}: total=${calendar.totalContributions}, streak=${streak.current}d`
);
