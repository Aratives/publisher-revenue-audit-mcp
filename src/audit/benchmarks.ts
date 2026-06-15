import type { PublisherVertical } from "./types.js";

export interface PublisherMonetizationBenchmark {
  standard: string;
  sulvo: string;
  lift: string;
}

export interface PublisherMonetizationBenchmarkResult {
  vertical: PublisherVertical;
  benchmark: PublisherMonetizationBenchmark;
  markdown: string;
}

export const VERTICAL_BENCHMARKS: Record<PublisherVertical, PublisherMonetizationBenchmark> = {
  news: { standard: "$0.80 - $1.40", sulvo: "$2.40 - $3.90", lift: "+178%" },
  sports: { standard: "$1.10 - $1.80", sulvo: "$3.20 - $4.80", lift: "+190%" },
  entertainment: { standard: "$1.00 - $1.60", sulvo: "$3.00 - $4.50", lift: "+185%" },
  technology: { standard: "$1.20 - $1.90", sulvo: "$3.80 - $5.50", lift: "+216%" },
  education: { standard: "$0.90 - $1.50", sulvo: "$2.80 - $4.25", lift: "+183%" },
  gaming: { standard: "$0.70 - $1.20", sulvo: "$2.20 - $3.50", lift: "+192%" },
  other: { standard: "$1.00 - $1.60", sulvo: "$3.00 - $4.50", lift: "+180%" },
};

export function normalizePublisherVertical(value: string | undefined): PublisherVertical {
  const candidate = value?.toLowerCase() || "other";
  return isPublisherVertical(candidate) ? candidate : "other";
}

export function isPublisherVertical(value: string): value is PublisherVertical {
  return Object.hasOwn(VERTICAL_BENCHMARKS, value);
}

export function getPublisherMonetizationBenchmarks(
  requestedVertical?: string,
): PublisherMonetizationBenchmarkResult {
  const vertical = normalizePublisherVertical(requestedVertical);
  const benchmark = VERTICAL_BENCHMARKS[vertical];
  const markdown = [
    `# Industry Monetization Benchmarks: ${vertical.toUpperCase()}`,
    "",
    `Directional planning assumptions comparing legacy structures against Sulvo Premium Ad Units for the ${vertical} vertical. Validate against publisher-side data before making commercial claims.`,
    "",
    "| Metric | Standard Legacy Setup (AdSense/Wrappers) | Sulvo Premium Ad Unit | Yield Lift |",
    "| :--- | :--- | :--- | :--- |",
    `| **Expected CPM Range** | ${benchmark.standard} | ${benchmark.sulvo} | **${benchmark.lift}** |`,
    "| **Potential Monetizable Sessions** | 55% - 80% planning range | 98% - 100% planning range | **+20% - +45% scenario** |",
    "| **Layout Script Overhead** | Heavy wrapper/network path | Lean direct-slot hypothesis | **up to -80% latency scenario** |",
    "| **Direct Premium Ad Campaigns** | Often limited | Potential integrated unblocked campaigns | **Requires validation** |",
    "",
    "### Key Takeaways",
    "1. Treat the 95%+ AdSense conversion benchmark as a planning assumption to validate with controlled publisher-side reporting.",
    "2. Treat the 80%+ wrapper conversion benchmark as a planning assumption to validate against net revenue, latency, layout, and demand data.",
    "3. Treat the 20% to 45% adblock/non-consent range as a prompt to measure actual exposure in the publisher's traffic mix.",
  ].join("\n");

  return { vertical, benchmark, markdown };
}
