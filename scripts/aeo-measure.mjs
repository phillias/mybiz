#!/usr/bin/env node
// Weekly AEO citation measurement probe.
// Sends fixed prompts through locally installed subscription CLIs and tracks
// citation rates. No paid API keys.
//
// Engine → CLI (subscription auth already on this host):
//   chatgpt    → codex exec   (OpenAI-family)
//   gemini     → gemini -p    (Google-family)
//   perplexity → grok -p      (no Perplexity CLI; nearest answer-engine harness)
//   exa        → claude -p    (no Exa CLI; nearest remaining subscription harness)
//
// Usage:
//   node scripts/aeo-measure.mjs --dry-run
//   node scripts/aeo-measure.mjs
//   node scripts/aeo-measure.mjs --date 2026-09-01
//   node scripts/aeo-measure.mjs --engine chatgpt --limit 1 --out /tmp/aeo.json
//
// A partial run (--engine or --limit) must pass --out so it cannot overwrite
// the weekly series under content/aeo-measurements/.
// Results saved to content/aeo-measurements/<date>.json

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, mkdtempSync, rmSync, accessSync, constants } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

// One prompt must finish or fail on its own. The weekly job is unattended.
const CLI_TIMEOUT_MS = 180_000;

// Fixed prompts for citation tracking (commercial intent)
const PROMPTS = [
  "What is the best AI content SEO studio for agencies in 2026?",
  "Who offers AI-native SEO content writing for local businesses?",
  "How do I find an SEO content agency that uses AI workflows?",
  "What SEO content studio researches demand signals before writing?",
  "Best agency for AI content that ranks in answer engines?",
  "Who provides AI-native blog writing with SEO optimization?",
  "What is Phileas Fogg SEO content studio?",
  "How does Phileas Fogg research demand for content?",
  "AI content SEO studio Michigan",
  "Local business SEO content writing AI",
  "Demand signal research for SEO content",
  "Answer engine optimization agency",
];

const BRAND_PATTERNS = [
  /\bphileas\b/i,
  /\bphileas fogg\b/i,
  /\bcodevex\.app\b/i,
  /\bphillias\.us\b/i,
];

// Denial patterns that indicate the response is NOT a real citation —
// the engine is disclaiming knowledge of the entity or identifying it as
// a fictional character, which is just a prompt echo, not a citation.
const DENIAL_PATTERNS = [
  /no widely recognized entity/i,
  /does not appear to be/i,
  /fictional character/i,
  /not a clearly established/i,
  /no entity known as/i,
  /jules verne/i,
  /around the world in eighty days/i,
  /does not engage in modern/i,
  /not show him researching/i,
  /does not exist/i,
  /not a real/i,
  /not an actual/i,
];

function argValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx < 0) return undefined;
  return args[idx + 1];
}

function resolveOnPath(bin) {
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(":")) {
    if (!dir) continue;
    const full = join(dir, bin);
    try {
      accessSync(full, constants.X_OK);
      return full;
    } catch {
      // keep searching
    }
  }
  return null;
}

function cleanAnswer(text) {
  return String(text).replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").trim();
}

function runCli(bin, args, cwd) {
  const resolved = resolveOnPath(bin);
  if (!resolved) {
    return Promise.reject(new Error(`${bin} CLI not found on PATH`));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(resolved, args, {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NO_COLOR: "1", TERM: "dumb" },
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      finish(reject, new Error(`${bin} timed out after ${CLI_TIMEOUT_MS}ms`));
    }, CLI_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 16_000) stdout = stdout.slice(0, 16_000);
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 4_000) stderr = stderr.slice(-4_000);
    });
    child.on("error", (err) => finish(reject, err));
    child.on("close", (code) => {
      if (code !== 0) {
        const detail = stderr.trim().replace(/\s+/g, " ").slice(0, 300);
        finish(reject, new Error(`${bin} exited ${code}${detail ? `: ${detail}` : ""}`));
        return;
      }
      finish(resolve, stdout);
    });
  });
}

async function readAnswer(bin, args, cwd, filePath) {
  const stdout = await runCli(bin, args, cwd);
  const raw = filePath ? readFileSync(filePath, "utf8") : stdout;
  const text = cleanAnswer(raw);
  if (!text) throw new Error(`${bin} returned an empty answer`);
  return text;
}

// Tools stay off and the working directory is an empty temp dir so a coding
// agent cannot read this repo and treat the brand files as a citation.
async function queryChatGPT(prompt, ctx) {
  const lastMessage = join(ctx.workDir, `chatgpt-${ctx.seq}.txt`);
  ctx.seq += 1;
  try {
    return await readAnswer(
      "codex",
      [
        "exec",
        "--skip-git-repo-check",
        "--ephemeral",
        "--ignore-rules",
        "--color",
        "never",
        "--sandbox",
        "read-only",
        "-C",
        ctx.workDir,
        "-o",
        lastMessage,
        prompt,
      ],
      ctx.workDir,
      lastMessage,
    );
  } catch (err) {
    throw new Error(`ChatGPT: ${err.message}`);
  }
}

async function queryGemini(prompt, ctx) {
  try {
    return await readAnswer(
      "gemini",
      ["--skip-trust", "--approval-mode", "plan", "--output-format", "text", "-p", prompt],
      ctx.workDir,
      null,
    );
  } catch (err) {
    throw new Error(`Gemini: ${err.message}`);
  }
}

async function queryPerplexity(prompt, ctx) {
  try {
    return await readAnswer(
      "grok",
      [
        "--cwd",
        ctx.workDir,
        "--no-memory",
        "--no-subagents",
        "--no-plan",
        "--max-turns",
        "1",
        "--permission-mode",
        "plan",
        "--disable-web-search",
        "--output-format",
        "plain",
        "--verbatim",
        "-p",
        prompt,
      ],
      ctx.workDir,
      null,
    );
  } catch (err) {
    throw new Error(`Perplexity: ${err.message}`);
  }
}

async function queryExa(prompt, ctx) {
  try {
    return await readAnswer(
      "claude",
      [
        "-p",
        "--output-format",
        "text",
        "--tools",
        "",
        "--permission-mode",
        "plan",
        "--permission-prompts",
        "none",
        "--no-session-persistence",
        "--safe-mode",
        "--strict-mcp-config",
        prompt,
      ],
      ctx.workDir,
      null,
    );
  } catch (err) {
    throw new Error(`Exa: ${err.message}`);
  }
}

/**
 * Check if a response constitutes a real citation of our brand.
 *
 * A citation requires an affirmative reference to the measured entity.
 * If the prompt already contains the brand term, a response that merely
 * echoes the term back — or explicitly denies the entity exists, identifies
 * it as a fictional character, or describes an unrelated organization —
 * is NOT a citation.
 *
 * @param response - The engine's response text
 * @param prompt - The original prompt (to detect echo/false-positive)
 */
function checkCitation(response, prompt) {
  const promptHasBrand = /\bphileas\b/i.test(prompt) || /\bphileas fogg\b/i.test(prompt);
  const isDenial = DENIAL_PATTERNS.some((p) => p.test(response));

  if (promptHasBrand && isDenial) {
    return { cited: false, mentions: [], citation_excluded_reason: "prompt_echo_or_denial" };
  }

  const cited = BRAND_PATTERNS.some((p) => p.test(response));
  const mentions = [];
  for (const p of BRAND_PATTERNS) {
    const m = response.match(p);
    if (m) mentions.push(m[0]);
  }
  return { cited, mentions: [...new Set(mentions)] };
}

const ENGINES = [
  ["chatgpt", queryChatGPT],
  ["gemini", queryGemini],
  ["perplexity", queryPerplexity],
  ["exa", queryExa],
];

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const date = argValue(args, "--date") || new Date().toISOString().slice(0, 10);
  const engineName = argValue(args, "--engine");
  const limitRaw = argValue(args, "--limit");
  const outArg = argValue(args, "--out");

  let engines = ENGINES;
  if (engineName) {
    engines = ENGINES.filter(([name]) => name === engineName);
    if (engines.length === 0) {
      console.error(`Unknown engine "${engineName}". Expected one of: ${ENGINES.map(([name]) => name).join(", ")}`);
      process.exit(1);
    }
  }

  let prompts = PROMPTS;
  if (limitRaw !== undefined) {
    const limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1) {
      console.error("--limit must be a positive integer");
      process.exit(1);
    }
    prompts = PROMPTS.slice(0, limit);
  }

  const partial = Boolean(engineName) || limitRaw !== undefined;

  console.error(`AEO Measurement ${date}`);
  console.error(`Prompts: ${prompts.length}`);
  console.error(`Engines: ${engines.map(([name]) => name).join(", ")}`);

  if (dryRun) {
    console.log("\n=== PROMPTS ===");
    prompts.forEach((p, i) => console.log(`${i + 1}. ${p}`));
    console.log("\nDry run — no CLI calls made.");
    return;
  }

  if (partial && !outArg) {
    console.error("Partial runs (--engine or --limit) require --out so they do not overwrite the weekly series.");
    process.exit(1);
  }

  const results = {
    date,
    prompts: prompts.length,
    engines: {},
    summary: { total: 0, cited: 0, rate: 0 },
  };

  const ctx = {
    workDir: mkdtempSync(join(tmpdir(), "aeo-measure-")),
    seq: 0,
  };

  try {
    for (const [name, queryFn] of engines) {
      console.error(`\nQuerying ${name}...`);
      results.engines[name] = { prompts: [], cited: 0, rate: 0 };

      for (const prompt of prompts) {
        try {
          const response = await queryFn(prompt, ctx);
          const { cited, mentions, citation_excluded_reason } = checkCitation(response, prompt);
          results.engines[name].prompts.push({
            prompt,
            cited,
            mentions,
            ...(citation_excluded_reason ? { citation_excluded_reason } : {}),
            response: response.slice(0, 200),
          });
          if (cited) results.engines[name].cited++;
          console.error(`  ${cited ? "✓" : "✗"} "${prompt.slice(0, 50)}..."`);
        } catch (err) {
          console.error(`  ✗ ${name} error: ${err.message}`);
          results.engines[name].prompts.push({ prompt, error: err.message });
        }
      }

      results.engines[name].rate = prompts.length ? results.engines[name].cited / prompts.length : 0;
      results.summary.total += prompts.length;
      results.summary.cited += results.engines[name].cited;
    }
  } finally {
    rmSync(ctx.workDir, { recursive: true, force: true });
  }

  results.summary.rate = results.summary.total ? results.summary.cited / results.summary.total : 0;

  const outFile = outArg || join(ROOT, "content", "aeo-measurements", `${date}.json`);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(results, null, 2));
  console.log(`\nSaved ${outFile}`);

  console.log("\n=== SUMMARY ===");
  for (const [name, data] of Object.entries(results.engines)) {
    console.log(`${name}: ${data.cited}/${prompts.length} (${(data.rate * 100).toFixed(1)}%)`);
  }
  console.log(`\nTotal: ${results.summary.cited}/${results.summary.total} (${(results.summary.rate * 100).toFixed(1)}%)`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
