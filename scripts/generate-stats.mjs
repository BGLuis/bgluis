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
        totalCommitContributions
        totalIssueContributions
        totalPullRequestContributions
        totalRepositoriesWithContributedCommits
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
            }
          }
        }
      }
      repositories(first: 100, ownerAffiliations: OWNER, isFork: false, orderBy: { field: STARGAZERS, direction: DESC }) {
        nodes {
          stargazerCount
        }
      }
    }
  }
`;

async function fetchStats(login, token) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "bgluis-profile-stats",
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

  const user = json.data?.user;
  if (!user) {
    throw new Error(`GitHub user "${login}" not found`);
  }

  const col = user.contributionsCollection;
  const daily = col.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays)
    .map((d) => ({ date: d.date, count: d.contributionCount }))
    .sort((a, b) => a.date.localeCompare(b.date));

  let longest = 0;
  let run = 0;
  for (const d of daily) {
    run = d.count > 0 ? run + 1 : 0;
    if (run > longest) longest = run;
  }

  // If today (UTC) still has 0 contributions, keep counting an active streak from yesterday.
  let idx = daily.length - 1;
  if (idx > 0 && daily[idx].count === 0 && daily[idx - 1].count > 0) {
    idx -= 1;
  }
  let current = 0;
  for (let i = idx; i >= 0 && daily[i].count > 0; i--) {
    current += 1;
  }

  const lastActive = [...daily].reverse().find((d) => d.count > 0)?.date ?? "-";
  const series30 = daily.slice(-30).map((d) => d.count);
  const stars = user.repositories.nodes.reduce(
    (sum, r) => sum + (r.stargazerCount || 0),
    0
  );

  return {
    total: col.contributionCalendar.totalContributions,
    current,
    longest,
    lastActive,
    series30,
    stars,
    commits: col.totalCommitContributions || 0,
    prs: col.totalPullRequestContributions || 0,
    issues: col.totalIssueContributions || 0,
    contributedTo: col.totalRepositoriesWithContributedCommits || 0,
  };
}

function compact(n) {
  if (!Number.isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function buildChartPaths(values, width, height, padX, padTop, padBottom) {
  const max = Math.max(1, ...values);
  const innerW = width - padX * 2;
  const innerH = height - padTop - padBottom;
  const denom = Math.max(1, values.length - 1);

  const pts = values.map((v, i) => [
    padX + (innerW * i) / denom,
    padTop + innerH - (innerH * v) / max,
  ]);

  let lineLen = 0;
  for (let i = 1; i < pts.length; i++) {
    lineLen += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }

  const lineD = pts
    .map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`)
    .join(" ");

  const baseY = padTop + innerH;
  const lastPt = pts[pts.length - 1];
  const lastX = lastPt[0].toFixed(2);
  const firstX = pts[0][0].toFixed(2);
  const areaD = `${lineD} L ${lastX} ${baseY.toFixed(2)} L ${firstX} ${baseY.toFixed(2)} Z`;

  return { lineD, areaD, max, lineLen: Math.ceil(lineLen), lastPt };
}

function iconSvg(kind, color) {
  switch (kind) {
    case "star":
      return `<path d="M12 2.2l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.7 6.1 20.2l1.2-6.5-4.8-4.6 6.6-.9L12 2.2z" fill="${color}"/>`;
    case "commit":
      return `<path d="M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0Zm-7 0h7m6 0h7" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
    case "pr":
      return `<path d="M6 4v16M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm0 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm6-14h4a2 2 0 0 1 2 2v8m0 4a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
    case "issue":
      return `<circle cx="12" cy="12" r="9" stroke="${color}" stroke-width="2"/><circle cx="12" cy="12" r="1.5" fill="${color}"/>`;
    case "repo":
      return `<path d="M4 6h16M4 12h16M4 18h16" stroke="${color}" stroke-width="2" stroke-linecap="round"/>`;
    default:
      return "";
  }
}

const THEMES = {
  dark: {
    cardBg: "#0d1117",
    cardBorder: "#30363d",
    panelBg: "#161b22",
    panelBorder: "#30363d",
    divider: "#21262d",
    grid: "#21262d",
    textStrong: "#e6edf3",
    textMuted: "#8b949e",
    textDim: "#6e7681",
    accentStart: "#39d353",
    accentEnd: "#26a641",
    ringTrack: "#21262d",
    icon: "#39d353",
    areaTopOpacity: 0.28,
    areaBottomOpacity: 0.02,
  },
  light: {
    cardBg: "#ffffff",
    cardBorder: "#d0d7de",
    panelBg: "#f6f8fa",
    panelBorder: "#d0d7de",
    divider: "#d8dee4",
    grid: "#d8dee4",
    textStrong: "#1f2328",
    textMuted: "#656d76",
    textDim: "#8c959f",
    accentStart: "#2da44e",
    accentEnd: "#1a7f37",
    ringTrack: "#eaeef2",
    icon: "#1a7f37",
    areaTopOpacity: 0.22,
    areaBottomOpacity: 0.02,
  },
};

function renderCard(stats, theme) {
  const W = 1080;
  const H = 260;

  const chartW = 310;
  const chartH = 112;
  const { lineD, areaD, max, lineLen, lastPt } = buildChartPaths(
    stats.series30,
    chartW,
    chartH,
    14,
    24,
    26
  );

  const gridLines = [0, 1, 2, 3]
    .map((i) => {
      const y = 24 + ((chartH - 50) * i) / 3;
      return `<line x1="14" y1="${y.toFixed(2)}" x2="${chartW - 14}" y2="${y.toFixed(2)}" stroke="${theme.grid}" stroke-width="1" />`;
    })
    .join("\n      ");

  const midX = 550;
  const midY = 108;
  const ringR = 54;
  const ringCirc = 2 * Math.PI * ringR;
  const ratio = Math.min(1, Math.max(0, stats.current / Math.max(1, stats.longest, stats.current)));
  const ringArc = ratio * ringCirc;
  const ringDashOffset = (ringCirc - ringArc).toFixed(2);
  const ringCircFixed = ringCirc.toFixed(2);

  const rows = [
    { icon: "star", label: "Total Stars", value: compact(stats.stars) },
    { icon: "commit", label: "Commits (1y)", value: compact(stats.commits) },
    { icon: "pr", label: "Pull Requests", value: compact(stats.prs) },
    { icon: "issue", label: "Issues", value: compact(stats.issues) },
    { icon: "repo", label: "Contributed to", value: compact(stats.contributedTo) },
  ];

  const rowsMarkup = rows
    .map((row, idx) => {
      const y = idx * 38;
      const delay = (0.18 + idx * 0.09).toFixed(2);
      return `
      <g transform="translate(0, ${y})">
        <g class="stat-row" style="animation-delay: ${delay}s">
          <svg x="0" y="-14" width="18" height="18" viewBox="0 0 24 24" fill="none">
            ${iconSvg(row.icon, theme.icon)}
          </svg>
          <text x="30" y="0" fill="${theme.textMuted}" font-size="15" font-weight="500">${row.label}</text>
          <text x="276" y="0" text-anchor="end" fill="${theme.textStrong}" font-size="16" font-weight="700">${row.value}</text>
        </g>
      </g>`;
    })
    .join("");

  const endX = lastPt[0].toFixed(2);
  const endY = lastPt[1].toFixed(2);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none"
  xmlns="http://www.w3.org/2000/svg" role="img" aria-label="GitHub profile stats">
  <defs>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${theme.accentStart}"/>
      <stop offset="100%" stop-color="${theme.accentEnd}"/>
    </linearGradient>
    <linearGradient id="chartFill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${theme.accentStart}" stop-opacity="${theme.areaTopOpacity}"/>
      <stop offset="100%" stop-color="${theme.accentStart}" stop-opacity="${theme.areaBottomOpacity}"/>
    </linearGradient>
    <style>
      text {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
        font-variant-numeric: tabular-nums;
      }
      @keyframes drawLine {
        from { stroke-dashoffset: ${lineLen}; }
        to { stroke-dashoffset: 0; }
      }
      @keyframes fadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes fadeUp {
        from { opacity: 0; transform: translateY(6px); }
        to { opacity: 1; transform: translateY(0); }
      }
      @keyframes ringSweep {
        from { stroke-dashoffset: ${ringCircFixed}; }
        to { stroke-dashoffset: ${ringDashOffset}; }
      }
      @keyframes ringBreathe {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.72; }
      }
      @keyframes dotPing {
        0% { transform: scale(1); opacity: 0.75; }
        70%, 100% { transform: scale(2.8); opacity: 0; }
      }
      .chart-line {
        stroke-dasharray: ${lineLen};
        stroke-dashoffset: 0;
        animation: drawLine 1.2s cubic-bezier(0.22, 1, 0.36, 1) both;
      }
      .chart-area {
        animation: fadeIn 0.9s ease-out 0.35s both;
      }
      .live-dot {
        animation: fadeIn 0.3s ease-out 1.05s both;
      }
      .live-ping {
        transform-box: fill-box;
        transform-origin: center;
        animation: dotPing 2.4s cubic-bezier(0, 0, 0.2, 1) 1.2s infinite;
      }
      .fade-metric {
        animation: fadeUp 0.55s ease-out 0.25s both;
      }
      .streak-ring {
        stroke-dasharray: ${ringCircFixed};
        stroke-dashoffset: ${ringDashOffset};
        animation:
          ringSweep 1.25s cubic-bezier(0.22, 1, 0.36, 1) 0.1s both,
          ringBreathe 3.8s ease-in-out 1.5s infinite;
      }
      .streak-num {
        animation: fadeUp 0.55s ease-out 0.35s both;
      }
      .streak-meta {
        animation: fadeUp 0.55s ease-out 0.5s both;
      }
      .stat-row {
        animation: fadeUp 0.5s ease-out both;
      }
      @media (prefers-reduced-motion: reduce) {
        .chart-line, .chart-area, .live-dot, .live-ping, .fade-metric,
        .streak-ring, .streak-num, .streak-meta, .stat-row {
          animation: none !important;
        }
      }
    </style>
  </defs>

  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12"
    fill="${theme.cardBg}" stroke="${theme.cardBorder}" stroke-width="1" />

  <line x1="382" y1="30" x2="382" y2="${H - 30}" stroke="${theme.divider}" stroke-width="1" />
  <line x1="718" y1="30" x2="718" y2="${H - 30}" stroke="${theme.divider}" stroke-width="1" />

  <!-- Left column: 30-day activity & yearly contributions -->
  <g transform="translate(36, 30)">
    <rect x="0" y="0" width="${chartW}" height="${chartH}" rx="8"
      fill="${theme.panelBg}" stroke="${theme.panelBorder}" stroke-width="1" />
    ${gridLines}
    <path class="chart-area" d="${areaD}" fill="url(#chartFill)" />
    <path class="chart-line" d="${lineD}" stroke="url(#accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none" />
    <g class="live-dot">
      <circle class="live-ping" cx="${endX}" cy="${endY}" r="3.2" fill="${theme.accentStart}" />
      <circle cx="${endX}" cy="${endY}" r="3.2" fill="${theme.accentStart}" />
    </g>
    <text x="14" y="${chartH - 9}" fill="${theme.textDim}" font-size="11.5" font-weight="500">Last 30 days</text>
    <text x="${chartW - 14}" y="17" text-anchor="end" fill="${theme.textDim}" font-size="11.5" font-weight="500">max ${max}</text>

    <g transform="translate(0, 152)">
      <g class="fade-metric">
        <text x="0" y="0" fill="${theme.textStrong}" font-size="26" font-weight="700">${stats.total.toLocaleString("en-US")}</text>
        <text x="0" y="22" fill="${theme.textMuted}" font-size="13.5" font-weight="500">Contributions (last year)</text>
        <text x="${chartW}" y="0" text-anchor="end" fill="${theme.textStrong}" font-size="14" font-weight="600">${stats.lastActive}</text>
        <text x="${chartW}" y="22" text-anchor="end" fill="${theme.textDim}" font-size="12.5">Last active</text>
      </g>
    </g>
  </g>

  <!-- Center column: active streak ring -->
  <g>
    <circle cx="${midX}" cy="${midY}" r="${ringR}" stroke="${theme.ringTrack}" stroke-width="9" />
    <circle class="streak-ring" cx="${midX}" cy="${midY}" r="${ringR}" stroke="url(#accent)" stroke-width="9"
      stroke-linecap="round" transform="rotate(-90 ${midX} ${midY})" />
    <text class="streak-num" x="${midX}" y="${midY + 11}" text-anchor="middle" fill="${theme.textStrong}" font-size="32" font-weight="700">${stats.current}</text>
    <g class="streak-meta">
      <text x="${midX}" y="${midY + 86}" text-anchor="middle" fill="${theme.textStrong}" font-size="15.5" font-weight="600">${stats.current}-day commit streak</text>
      <text x="${midX}" y="${midY + 109}" text-anchor="middle" fill="${theme.textMuted}" font-size="13">Longest streak (1y): ${stats.longest} days</text>
    </g>
  </g>

  <!-- Right column: key stats -->
  <g transform="translate(758, 56)">
    ${rowsMarkup}
  </g>
</svg>
`;
}

const stats = await fetchStats(USERNAME, TOKEN);
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "stats-dark.svg"), renderCard(stats, THEMES.dark), "utf8");
writeFileSync(join(OUT_DIR, "stats-light.svg"), renderCard(stats, THEMES.light), "utf8");

console.log(
  `Generated stats-dark.svg & stats-light.svg for ${USERNAME}:`,
  JSON.stringify({
    total: stats.total,
    current: stats.current,
    longest: stats.longest,
    lastActive: stats.lastActive,
    stars: stats.stars,
    commits: stats.commits,
    prs: stats.prs,
    issues: stats.issues,
    contributedTo: stats.contributedTo,
  })
);
