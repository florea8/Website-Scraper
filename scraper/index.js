import fs from "fs/promises";
import { createWriteStream } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { scrapeDomain } from "./scraper.js";
import { normalizeDomain } from "./utils.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseArgs(argv) {
	const defaults = {
		input: "domains.csv",
		csv: "results.csv",
		concurrency: 8,
		timeoutMs: 15000,
	};

	const args = { ...defaults };
	for (let i = 2; i < argv.length; i += 1) {
		const current = argv[i];
		const next = argv[i + 1];

		if (current === "--input" && next) {
			args.input = next;
			i += 1;
			continue;
		}
		if (current === "--csv" && next) {
			args.csv = next;
			i += 1;
			continue;
		}
		if (current === "--concurrency" && next) {
			args.concurrency = Math.max(1, Number(next) || defaults.concurrency);
			i += 1;
			continue;
		}
		if (current === "--timeout" && next) {
			args.timeoutMs = Math.max(1000, Number(next) || defaults.timeoutMs);
			i += 1;
			continue;
		}
	}

	return args;
}

async function loadDomains(filePath) {
	const raw = await fs.readFile(filePath, "utf-8");
	const lines = raw
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#"))
		.map((line) => normalizeDomain(line))
		.filter(Boolean);

	return [...new Set(lines)];
}

function toCsvCell(value) {
	if (value === null || value === undefined) return "";
	const stringValue = String(value);
	if (/[",\n]/.test(stringValue)) {
		return `"${stringValue.replace(/"/g, '""')}"`;
	}
	return stringValue;
}

function formatTechnologies(technologies) {
	if (!Array.isArray(technologies) || technologies.length === 0) return "";
	return technologies.map((t) => t.name).join("|");
}

const CSV_HEADER = ["domain", "technologies_count", "technologies", "error"].join(",");

function toCsvRow(result) {
	return [
		result.domain,
		result.technologies.length,
		formatTechnologies(result.technologies),
		result.error || "",
	]
		.map(toCsvCell)
		.join(",");
}

function printSummary(results, elapsedMs) {
	const summary = {
		scannedDomains: results.length,
		successfulScans: results.filter((x) => x.success).length,
		failedScans: results.filter((x) => !x.success).length,
		totalDetectedTechnologies: results.reduce((sum, x) => sum + x.technologies.length, 0),
		elapsedMs,
	};

	console.log("\nScan complete.");
	console.log(JSON.stringify(summary, null, 2));
}

async function scrapeAll(domains, concurrency, timeoutMs, onResult) {
	const results = [];
	let completed = 0;
	const total = domains.length;

	async function worker(startIndex) {
		for (let i = startIndex; i < total; i += concurrency) {
			const domain = domains[i];
			const start = Date.now();
			const result = await scrapeDomain(domain, { timeoutMs });
			const durationMs = Date.now() - start;
			const success = !result.error;

			results[i] = {
				domain,
				success,
				technologies: result.technologies || [],
				error: result.error || null,
				durationMs,
			};
			onResult(results[i]);

			completed += 1;
			const marker = success ? "ok" : "fail";
			console.log(
				`[${completed}/${total}] ${marker} ${domain} -> ${results[i].technologies.length} technologies (${durationMs}ms)`
			);
		}
	}

	const workers = [];
	const workersCount = Math.max(1, Math.min(concurrency, total));
	for (let i = 0; i < workersCount; i += 1) {
		workers.push(worker(i));
	}

	await Promise.all(workers);
	return results;
}

async function main() {
	try {
		const args = parseArgs(process.argv);
		const inputPath = path.isAbsolute(args.input) ? args.input : path.join(__dirname, args.input);
		const csvPath = path.isAbsolute(args.csv) ? args.csv : path.join(__dirname, args.csv);

		console.log("Loading domains...");
		const domains = await loadDomains(inputPath);
		if (domains.length === 0) {
			console.error(`No domains found in ${inputPath}`);
			process.exitCode = 1;
			return;
		}

		console.log(`Loaded ${domains.length} domains.`);
		console.log(`Using concurrency=${args.concurrency}`);
		console.log(`Timeout=${args.timeoutMs}ms`);

		// rows are written as each domain finishes, so a crash or Ctrl+C keeps the work done so far
		await fs.mkdir(path.dirname(csvPath), { recursive: true });
		const csv = createWriteStream(csvPath, "utf-8");
		csv.write(`${CSV_HEADER}\n`);

		const startedAt = Date.now();
		const results = await scrapeAll(domains, args.concurrency, args.timeoutMs, (result) =>
			csv.write(`${toCsvRow(result)}\n`)
		);
		const elapsedMs = Date.now() - startedAt;
		await new Promise((resolve, reject) => csv.end((error) => (error ? reject(error) : resolve())));

		console.log(`\nCSV: ${csvPath}`);
		printSummary(results, elapsedMs);
	} catch (error) {
		console.error("Fatal error:", error?.message || error);
		process.exitCode = 1;
	}
}

main();

