import { readFile, writeFile } from "node:fs/promises";

const login = process.env.GH_LOGIN ?? "ArtemixArt228";
const out = process.env.OUT ?? "assets/stats.svg";

const query = `query($login: String!) {
  user(login: $login) {
    createdAt
    followers { totalCount }
    repositories(ownerAffiliations: OWNER, isFork: false, first: 100, orderBy: { field: STARGAZERS, direction: DESC }) {
      totalCount
      nodes {
        stargazerCount
        languages(first: 10, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name color } } }
      }
    }
    contributionsCollection {
      totalCommitContributions
      restrictedContributionsCount
      totalPullRequestContributions
      totalPullRequestReviewContributions
      totalIssueContributions
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount contributionLevel } }
      }
    }
  }
}`;

async function load() {
  if (process.env.FIXTURE) return JSON.parse(await readFile(process.env.FIXTURE, "utf8"));
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${process.env.GITHUB_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { login } }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) throw new Error(JSON.stringify(body.errors ?? body));
  return body.data.user;
}

async function calendar() {
  const html = process.env.CAL_FIXTURE
    ? await readFile(process.env.CAL_FIXTURE, "utf8")
    : await (await fetch(`https://github.com/users/${login}/contributions`, { headers: { "User-Agent": "profile-stats" } })).text();
  const counts = new Map();
  for (const m of html.matchAll(/<tool-tip[^>]*\bfor="([^"]+)"[^>]*>([^<]*)<\/tool-tip>/g)) {
    const c = /^\s*(\d[\d,]*) contribution/.exec(m[2]);
    counts.set(m[1], c ? Number(c[1].replace(/,/g, "")) : 0);
  }
  const days = [];
  for (const m of html.matchAll(/<td\b[^>]*ContributionCalendar-day[^>]*>/g)) {
    const tag = m[0];
    const date = /data-date="([\d-]+)"/.exec(tag)?.[1];
    if (!date) continue;
    const id = /\bid="([^"]+)"/.exec(tag)?.[1];
    const level = Number(/data-level="(\d)"/.exec(tag)?.[1] ?? 0);
    days.push({ date, level, contributionCount: counts.get(id) ?? 0 });
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  if (days.length < 300) throw new Error(`calendar parse failed: ${days.length} days`);
  const weeks = [];
  for (const d of days) {
    if (!weeks.length || new Date(d.date).getUTCDay() === 0) weeks.push({ contributionDays: [] });
    weeks.at(-1).contributionDays.push(d);
  }
  const t = /([\d,]+)\s+contributions?\s+in the last year/.exec(html);
  const total = t ? Number(t[1].replace(/,/g, "")) : days.reduce((s, d) => s + d.contributionCount, 0);
  console.log(`calendar: ${days.length} days, ${total} contributions`);
  return { total, weeks, days };
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const n = (v) => v.toLocaleString("en-US");

function streaks(days) {
  let best = 0;
  let run = 0;
  for (const d of days) {
    run = d.contributionCount > 0 ? run + 1 : 0;
    best = Math.max(best, run);
  }
  let i = days.length - 1;
  if (i >= 0 && days[i].contributionCount === 0) i--;
  let current = 0;
  for (; i >= 0 && days[i].contributionCount > 0; i--) current++;
  return { current, best };
}

function languages(repos) {
  const totals = new Map();
  for (const r of repos) {
    for (const e of r.languages.edges) {
      const t = totals.get(e.node.name) ?? { size: 0, color: e.node.color ?? "#8b949e" };
      t.size += e.size;
      totals.set(e.node.name, t);
    }
  }
  const sorted = [...totals.entries()].sort((a, b) => b[1].size - a[1].size);
  const sum = sorted.reduce((s, [, v]) => s + v.size, 0) || 1;
  const top = sorted.slice(0, 5).map(([name, v]) => ({ name, color: v.color, pct: (v.size / sum) * 100 }));
  const rest = 100 - top.reduce((s, l) => s + l.pct, 0);
  if (rest >= 0.5) top.push({ name: "other", color: "#484f58", pct: rest });
  return top;
}

const levelFill = ["#161b22", "#0e4429", "#006d32", "#26a641", "#39d353"];
const levels = { NONE: "#161b22", FIRST_QUARTILE: "#0e4429", SECOND_QUARTILE: "#006d32", THIRD_QUARTILE: "#26a641", FOURTH_QUARTILE: "#39d353" };
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function render(u, cal) {
  const c = u.contributionsCollection;
  const { weeks, days, total } = cal;
  const full = process.env.HAS_PAT === "true";
  const active = days.filter((d) => d.contributionCount > 0);
  const busiest = days.reduce((b, d) => (d.contributionCount > b.contributionCount ? d : b), days[0]);
  const month = days.at(-1).date.slice(0, 7);
  const thisMonth = days.filter((d) => d.date.startsWith(month)).reduce((s, d) => s + d.contributionCount, 0);
  const fmtDay = (iso) => `${months[new Date(iso).getUTCMonth()]} ${new Date(iso).getUTCDate()}`;
  const { current, best } = streaks(days);
  const stars = u.repositories.nodes.reduce((s, r) => s + r.stargazerCount, 0);
  const langs = languages(u.repositories.nodes);
  const since = new Date(u.createdAt).getUTCFullYear();
  const updated = new Date().toISOString().slice(0, 10);
  const prompt = (cmd) => `<tspan class="u">artemix@reykjavik</tspan>:<tspan class="p">~</tspan>$ ${cmd}`;
  const show = (t) => `<set attributeName="opacity" to="1" begin="${t}s" fill="freeze"/>`;
  const row = (y, k1, v1, k2, v2, t) =>
    `<g opacity="0">${show(t)}<text x="22" y="${y}"><tspan class="m">${k1.padEnd(14)}</tspan>${v1}</text><text x="460" y="${y}"><tspan class="m">${k2.padEnd(12)}</tspan>${v2}</text></g>`;

  const cell = 15.4;
  const gx = 22;
  const gy = 236;
  let grid = "";
  let labels = "";
  let lastMonth = -1;
  weeks.forEach((w, wi) => {
    const m = new Date(w.contributionDays[0].date).getUTCMonth();
    if (m !== lastMonth && wi < weeks.length - 2) {
      labels += `<text x="${gx + wi * cell}" y="${gy - 8}" class="t">${months[m]}</text>`;
      lastMonth = m;
    }
    const rects = w.contributionDays
      .map((d) => {
        const row = new Date(d.date).getUTCDay();
        return `<rect x="${gx + wi * cell}" y="${gy + row * cell}" width="12" height="12" rx="2" fill="${levelFill[d.level] ?? levelFill[0]}"/>`;
      })
      .join("");
    grid += `<g opacity="0">${show((2.4 + wi * 0.025).toFixed(3))}${rects}</g>`;
  });
  const legendX = gx + weeks.length * cell - 3 - 5 * cell - 70;
  const legend =
    `<text x="${legendX}" y="${gy + 7 * cell + 16}" class="t">less</text>` +
    Object.values(levels).map((f, i) => `<rect x="${legendX + 36 + i * cell}" y="${gy + 7 * cell + 7}" width="10" height="10" rx="2" fill="${f}"/>`).join("") +
    `<text x="${legendX + 36 + 5 * cell + 4}" y="${gy + 7 * cell + 16}" class="t">more</text>`;

  const barY = 426;
  const barW = 816;
  let bx = 22;
  let bar = "";
  for (const l of langs) {
    const w = (l.pct / 100) * barW;
    bar += `<rect x="${bx.toFixed(1)}" y="${barY}" width="${w.toFixed(1)}" height="10" fill="${l.color}"/>`;
    bx += w;
  }
  let lx = 22;
  let legendLangs = "";
  for (const l of langs) {
    const label = `${l.name} ${l.pct.toFixed(1)}%`;
    legendLangs += `<circle cx="${lx + 5}" cy="${barY + 31}" r="5" fill="${l.color}"/><text x="${lx + 16}" y="${barY + 36}">${esc(label)}</text>`;
    lx += 16 + label.length * 8.4 + 22;
  }

  const height = 528;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="860" height="${height}" viewBox="0 0 860 ${height}" role="img" aria-label="GitHub stats for ${esc(login)}: ${n(total)} contributions in the last year, ${stars} stars">
  <style>
    text { font: 14px ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; fill: #c9d1d9; white-space: pre; }
    .u { fill: #7ee787; } .p { fill: #79c0ff; } .o { fill: #ffa657; } .v { fill: #d2a8ff; } .m { fill: #8b949e; } .t { font-size: 12px; fill: #8b949e; }
  </style>
  <defs>
    <clipPath id="s1"><rect x="0" y="0" height="${height}" width="200"><animate attributeName="width" from="200" to="520" begin="0.2s" dur="0.6s" fill="freeze"/></rect></clipPath>
    <clipPath id="s2"><rect x="0" y="0" height="${height}" width="200"><animate attributeName="width" from="200" to="400" begin="1.8s" dur="0.5s" fill="freeze"/></rect></clipPath>
    <clipPath id="s3"><rect x="0" y="0" height="${height}" width="200"><animate attributeName="width" from="200" to="380" begin="3.9s" dur="0.5s" fill="freeze"/></rect></clipPath>
    <clipPath id="bar"><rect x="22" y="${barY}" height="10" width="0" rx="5"><animate attributeName="width" from="0" to="${barW}" begin="4.5s" dur="0.8s" fill="freeze"/></rect></clipPath>
  </defs>
  <rect width="860" height="${height}" rx="12" fill="#010409" stroke="#30363d"/>
  <path d="M1 36 V13 a12 12 0 0 1 12 -12 H847 a12 12 0 0 1 12 12 V36 Z" fill="#161b22"/>
  <line x1="1" y1="36" x2="859" y2="36" stroke="#30363d"/>
  <circle cx="22" cy="18" r="6" fill="#ff5f57"/><circle cx="42" cy="18" r="6" fill="#febc2e"/><circle cx="62" cy="18" r="6" fill="#28c840"/>
  <text x="86" y="22" class="t">artemix@reykjavik — gh stats</text>
  <text x="838" y="22" class="t" text-anchor="end">updated ${updated}</text>

  <text x="22" y="68" clip-path="url(#s1)">${prompt(`gh stats --user ${esc(login.toLowerCase())}`)}</text>
  ${row(98, "contributions", `<tspan class="u">${n(total)}</tspan> <tspan class="m">last 12 months</tspan>`, full ? "commits" : "this month", `<tspan class="o">${n(full ? c.totalCommitContributions + c.restrictedContributionsCount : thisMonth)}</tspan>`, 0.9)}
  ${row(122, full ? "pull requests" : "active days", `<tspan class="o">${n(full ? c.totalPullRequestContributions : active.length)}</tspan>${full ? "" : ` <tspan class="m">of ${days.length}</tspan>`}`, full ? "reviews" : "busiest day", full ? `<tspan class="o">${n(c.totalPullRequestReviewContributions)}</tspan>` : `<tspan class="o">${n(busiest.contributionCount)}</tspan> <tspan class="m">on ${fmtDay(busiest.date)}</tspan>`, 1.05)}
  ${row(146, "streak", `<tspan class="u">${current}d</tspan> <tspan class="m">now ·</tspan> <tspan class="v">${best}d</tspan> <tspan class="m">best</tspan>`, full ? "issues" : "daily avg", `<tspan class="o">${full ? n(c.totalIssueContributions) : (total / Math.max(active.length, 1)).toFixed(1)}</tspan>${full ? "" : ` <tspan class="m">per active day</tspan>`}`, 1.2)}
  ${row(170, "repos", `<tspan class="p">${n(u.repositories.totalCount)}</tspan> <tspan class="m">·</tspan> <tspan class="o">★ ${n(stars)}</tspan>`, "on github", `<tspan class="v">since ${since}</tspan> <tspan class="m">·</tspan> ${n(u.followers.totalCount)} followers`, 1.35)}

  <g opacity="0">${show(1.6)}<text x="22" y="206" clip-path="url(#s2)">${prompt("gh heatmap --weeks 53")}</text></g>
  <g opacity="0">${show(2.4)}${labels}</g>
  ${grid}
  <g opacity="0">${show(3.8)}${legend}</g>

  <g opacity="0">${show(3.7)}<text x="22" y="406" clip-path="url(#s3)">${prompt("gh langs --top 5")}</text></g>
  <rect x="22" y="${barY}" width="${barW}" height="10" rx="5" fill="#161b22"/>
  <g clip-path="url(#bar)">${bar}</g>
  <g opacity="0">${show(5.2)}${legendLangs}</g>

  <text x="22" y="${height - 22}" opacity="0">${prompt("")}<tspan>█<animate attributeName="opacity" values="1;0;1" dur="1s" calcMode="discrete" repeatCount="indefinite"/></tspan>${show(5.5)}</text>
</svg>
`;
}

await writeFile(out, render(await load(), await calendar()));
console.log(`wrote ${out}`);
