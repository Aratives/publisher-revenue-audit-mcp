export const DEFAULT_AD_FIXER_URL = "https://sulvo-website-visualizer.netlify.app/";

export type AdFixerOutputFormat = "markdown" | "json";
export type AdFixerViewport = "desktop" | "wide" | "mobile";
export type AdFixerAdsTxtStatus = "pass" | "fail" | "not_checked";
export type AdFixerSiteManagementStatus = "ready_for_site_management_adapter" | "requires_site_management_connection";
export type AdFixerSlotConfidence = "high" | "medium" | "low";

export interface AdFixerLaunchInput {
  domain: string;
  visualizerUrl?: string;
  viewport?: AdFixerViewport;
  autoRender?: boolean;
}

export interface AdFixerLaunchResult {
  domain: string;
  launchUrl: string;
  autoRender: boolean;
  nextSteps: string[];
}

export interface AdFixerSelectedUnit {
  id?: string;
  type: string;
  label?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  selected?: boolean;
  sourceSlotId?: string;
  sourceSlotConfidence?: AdFixerSlotConfidence;
  sourceSlot?: {
    id?: string;
    confidence?: AdFixerSlotConfidence;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  };
  replacementLabel?: string;
}

export type PlannedSulvoAdUnitType =
  | "display"
  | "native_multi"
  | "sticky_display"
  | "sticky_mobile"
  | "sticky_display_custom"
  | "sticky_video"
  | "interstitial_desktop"
  | "interstitial_mobile"
  | "offerwall";

export interface AdFixerUnitCreationPlan {
  planId: string;
  sourceUnitId?: string;
  sourceSlotId?: string;
  sourceSlotConfidence?: AdFixerSlotConfidence;
  visualizerType: string;
  sulvoType: PlannedSulvoAdUnitType;
  custom?: string;
  focusedAd?: boolean;
  size?: { width?: number; height?: number; responsive?: string };
  confidence: "high" | "medium";
  notes: string[];
}

export interface AdFixerTagPlacementAction {
  planId: string;
  action: "place_sulvo_ad_tag";
  requiresCreatedUnitId: true;
  target: {
    sourceSlotId?: string;
    sourceSlotConfidence?: AdFixerSlotConfidence;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  };
  notes: string[];
}

export interface AdFixerSiteManagementPlan {
  status: AdFixerSiteManagementStatus;
  requiredCapability: string;
  actions: AdFixerTagPlacementAction[];
  notes: string[];
}

export interface RequiredAdsTxtLine {
  domain: string;
  accountId: string;
  relationship: "DIRECT" | "RESELLER";
  certificationAuthorityId?: string;
  variableCustomerId?: boolean;
}

export interface VerifyAdFixerAdsTxtInput {
  adsTxtContent?: string;
  customerId?: string;
}

export interface AdFixerAdsTxtVerification {
  status: AdFixerAdsTxtStatus;
  customerId?: string;
  detectedCustomerIds: string[];
  requiredLines: string[];
  foundLines: string[];
  missingLines: string[];
  notes: string[];
}

export interface AdFixerDeploymentInput extends AdFixerLaunchInput, VerifyAdFixerAdsTxtInput {
  selectedUnits?: AdFixerSelectedUnit[];
  siteManagementConnected?: boolean;
}

export interface AdFixerDeploymentPlan {
  domain: string;
  launch: AdFixerLaunchResult;
  unitCreationPlan: AdFixerUnitCreationPlan[];
  siteManagement: AdFixerSiteManagementPlan;
  adsTxt: AdFixerAdsTxtVerification;
  nextSteps: string[];
}

const VARIABLE_ADS_TXT_LINES: RequiredAdsTxtLine[] = [
  { domain: "demand.supply", accountId: "[CustomerId]", relationship: "DIRECT", variableCustomerId: true },
  { domain: "relabe.com", accountId: "[CustomerId]", relationship: "DIRECT", variableCustomerId: true },
  { domain: "sulvo.com", accountId: "[CustomerId]", relationship: "DIRECT", variableCustomerId: true },
  { domain: "surgeprice.com", accountId: "[CustomerId]", relationship: "DIRECT", variableCustomerId: true },
];

const FIXED_ADS_TXT_LINES: RequiredAdsTxtLine[] = [
  { domain: "google.com", accountId: "pub-3831894559014614", relationship: "RESELLER", certificationAuthorityId: "f08c47fec0942fa0" },
  { domain: "aps.amazon.com", accountId: "66ef05f7-ad53-48f6-873a-ac7543370392", relationship: "DIRECT" },
  { domain: "rubiconproject.com", accountId: "19818", relationship: "DIRECT", certificationAuthorityId: "0bfd66d529a55807" },
  { domain: "sovrn.com", accountId: "326635", relationship: "DIRECT", certificationAuthorityId: "fafdf38b16bf6b2b" },
  { domain: "lijit.com", accountId: "326635", relationship: "DIRECT", certificationAuthorityId: "fafdf38b16bf6b2b" },
  { domain: "lijit.com", accountId: "326635-eb", relationship: "DIRECT", certificationAuthorityId: "fafdf38b16bf6b2b" },
  { domain: "adingo.jp", accountId: "24359", relationship: "DIRECT" },
  { domain: "yahoo.com", accountId: "55774", relationship: "DIRECT" },
  { domain: "onetag.com", accountId: "769b9ae3d197a06", relationship: "DIRECT" },
  { domain: "onetag.com", accountId: "769b9ae3d197a06-OB", relationship: "DIRECT" },
  { domain: "rubiconproject.com", accountId: "23372", relationship: "DIRECT", certificationAuthorityId: "0bfd66d529a55807" },
  { domain: "rubiconproject.com", accountId: "19820", relationship: "DIRECT", certificationAuthorityId: "0bfd66d529a55807" },
  { domain: "themediagrid.com", accountId: "JTQKMP", relationship: "RESELLER", certificationAuthorityId: "35d5010d7789b49d" },
  { domain: "media.net", accountId: "8CUZ1MK22", relationship: "RESELLER" },
  { domain: "risecodes.com", accountId: "63832beef8189a00015cb6d3", relationship: "RESELLER" },
];

export const REQUIRED_AD_FIXER_ADS_TXT_LINES: readonly RequiredAdsTxtLine[] = [
  ...VARIABLE_ADS_TXT_LINES,
  ...FIXED_ADS_TXT_LINES,
];

export function buildAdFixerLaunch(input: AdFixerLaunchInput): AdFixerLaunchResult {
  const domain = normalizeDomain(input.domain);
  const launch = new URL(input.visualizerUrl || DEFAULT_AD_FIXER_URL);
  launch.searchParams.set("url", `https://${domain}`);
  if (input.viewport) launch.searchParams.set("viewport", input.viewport);
  if (input.autoRender) launch.searchParams.set("render", "1");
  launch.searchParams.set("source", "mcp");

  return {
    domain,
    launchUrl: launch.toString(),
    autoRender: input.autoRender === true,
    nextSteps: [
      "Open the ad fixer URL and render the publisher page.",
      "Review the current fake ad fills and Sulvo mock replacements.",
      "Export or pass the selected units back to the MCP/CLI deployment plan.",
    ],
  };
}

export function planAdFixerDeployment(input: AdFixerDeploymentInput): AdFixerDeploymentPlan {
  const domain = normalizeDomain(input.domain);
  const launch = buildAdFixerLaunch({
    domain,
    visualizerUrl: input.visualizerUrl,
    viewport: input.viewport,
    autoRender: input.autoRender,
  });
  const selectedUnits = (input.selectedUnits || []).filter((unit) => unit.selected !== false);
  const unitCreationPlan = selectedUnits.flatMap((unit, index) => planUnit(unit, index + 1));
  const siteManagement = buildSiteManagementPlan(selectedUnits, unitCreationPlan, input.siteManagementConnected === true);
  const adsTxt = verifyAdFixerAdsTxt({ adsTxtContent: input.adsTxtContent, customerId: input.customerId });

  return {
    domain,
    launch,
    unitCreationPlan,
    siteManagement,
    adsTxt,
    nextSteps: [
      "Launch the ad fixer and confirm the selected units with the publisher.",
      "Create the planned Sulvo ad units only after the publisher account is approved/authenticated.",
      "Place generated tags only through a connected site-management adapter or the publisher's own CMS workflow.",
      "Verify ads.txt against the Prompt 1/Prompt 2 required Sulvo lines before marking deployment complete.",
    ],
  };
}

export function verifyAdFixerAdsTxt(input: VerifyAdFixerAdsTxtInput): AdFixerAdsTxtVerification {
  const customerId = input.customerId?.trim();
  const requiredLines = requiredAdsTxtLines(customerId);
  if (input.adsTxtContent === undefined) {
    return {
      status: "not_checked",
      customerId: customerId || undefined,
      detectedCustomerIds: [],
      requiredLines,
      foundLines: [],
      missingLines: requiredLines,
      notes: ["ads.txt content was not supplied; fetch it through the audit/site-management layer before final deployment."],
    };
  }

  const records = parseAdsTxtRecords(input.adsTxtContent);
  const foundLines: string[] = [];
  const missingLines: string[] = [];
  const notes: string[] = [];
  const detectedCustomerIds = detectVariableCustomerIds(records);
  const effectiveCustomerId = customerId || (detectedCustomerIds.length === 1 ? detectedCustomerIds[0] : undefined);

  for (const required of REQUIRED_AD_FIXER_ADS_TXT_LINES) {
    const resolved = required.variableCustomerId ? { ...required, accountId: effectiveCustomerId || required.accountId } : required;
    const expectedLine = formatAdsTxtLine(resolved);
    const found = required.variableCustomerId
      ? Boolean(effectiveCustomerId) && records.some((record) => sameRecord(record, resolved))
      : records.some((record) => sameRecord(record, required));
    if (found) foundLines.push(expectedLine);
    else missingLines.push(expectedLine);
  }

  if (!customerId && detectedCustomerIds.length === 0) {
    notes.push("No Sulvo customer ID was detected in the four variable DIRECT lines.");
  }
  if (!customerId && detectedCustomerIds.length > 1) {
    notes.push(`Multiple Sulvo customer IDs were detected across variable lines: ${detectedCustomerIds.join(", ")}.`);
  }
  if (customerId && detectedCustomerIds.some((id) => id !== customerId)) {
    notes.push(`Detected Sulvo customer ID does not consistently match expected ${customerId}.`);
  }

  const status = missingLines.length === 0 && notes.length === 0 ? "pass" : "fail";
  return {
    status,
    customerId: effectiveCustomerId,
    detectedCustomerIds,
    requiredLines,
    foundLines,
    missingLines,
    notes,
  };
}

export function requiredAdsTxtLines(customerId?: string): string[] {
  const id = customerId?.trim() || "[CustomerId]";
  return REQUIRED_AD_FIXER_ADS_TXT_LINES.map((line) =>
    formatAdsTxtLine(line.variableCustomerId ? { ...line, accountId: id } : line),
  );
}

export function selectedUnitsFromJson(value: unknown): AdFixerSelectedUnit[] {
  const units = Array.isArray(value) ? value : isRecord(value) && Array.isArray(value.units) ? value.units : undefined;
  if (!units) throw new Error("Ad fixer selection JSON must be an array or an object with a units array.");
  return units.map((unit, index) => {
    if (!isRecord(unit) || typeof unit.type !== "string") {
      throw new Error(`Ad fixer unit at index ${index} must include a string type.`);
    }
    const sourceSlot = isRecord(unit.sourceSlot) ? unit.sourceSlot : undefined;
    return {
      id: stringField(unit.id),
      type: unit.type,
      label: stringField(unit.label ?? unit.name),
      x: numberField(unit.x),
      y: numberField(unit.y),
      width: numberField(unit.width),
      height: numberField(unit.height),
      selected: typeof unit.selected === "boolean" ? unit.selected : true,
      sourceSlotId: stringField(unit.sourceSlotId ?? sourceSlot?.id),
      sourceSlotConfidence: confidenceField(unit.sourceSlotConfidence ?? sourceSlot?.confidence),
      sourceSlot: sourceSlot
        ? {
            id: stringField(sourceSlot.id),
            confidence: confidenceField(sourceSlot.confidence),
            x: numberField(sourceSlot.x),
            y: numberField(sourceSlot.y),
            width: numberField(sourceSlot.width),
            height: numberField(sourceSlot.height),
          }
        : undefined,
      replacementLabel: stringField(unit.replacementLabel),
    };
  });
}

export function formatAdFixerLaunch(result: AdFixerLaunchResult, format: AdFixerOutputFormat = "markdown"): string {
  if (format === "json") return JSON.stringify(result, null, 2);
  return [
    `# Ad Fixer Launch: ${result.domain}`,
    "",
    `URL: ${result.launchUrl}`,
    "",
    "## Next Steps",
    ...result.nextSteps.map((step) => `- ${step}`),
  ].join("\n");
}

export function formatAdFixerDeploymentPlan(plan: AdFixerDeploymentPlan, format: AdFixerOutputFormat = "markdown"): string {
  if (format === "json") return JSON.stringify(plan, null, 2);
  const lines = [
    `# Ad Fixer Deployment Plan: ${plan.domain}`,
    "",
    `Launch URL: ${plan.launch.launchUrl}`,
    "",
    "## Unit Creation Plan",
  ];
  if (plan.unitCreationPlan.length === 0) lines.push("- No selected units supplied yet. Launch the ad fixer and export selected units first.");
  for (const unit of plan.unitCreationPlan) {
    lines.push(`- ${unit.planId}: create ${unit.sulvoType} from ${unit.visualizerType}${unit.size ? ` (${formatSize(unit.size)})` : ""}.`);
    for (const note of unit.notes) lines.push(`  - ${note}`);
  }
  lines.push("", "## Site Management", `- Status: ${plan.siteManagement.status}`);
  for (const note of plan.siteManagement.notes) lines.push(`- ${note}`);
  lines.push("", "## ads.txt", `- Status: ${plan.adsTxt.status}`);
  if (plan.adsTxt.customerId) lines.push(`- Customer ID: ${plan.adsTxt.customerId}`);
  if (plan.adsTxt.missingLines.length > 0) {
    lines.push("- Missing required lines:");
    for (const line of plan.adsTxt.missingLines) lines.push(`  - ${line}`);
  }
  for (const note of plan.adsTxt.notes) lines.push(`- ${note}`);
  lines.push("", "## Next Steps", ...plan.nextSteps.map((step) => `- ${step}`));
  return lines.join("\n");
}

export function formatAdFixerAdsTxtVerification(
  result: AdFixerAdsTxtVerification,
  format: AdFixerOutputFormat = "markdown",
): string {
  if (format === "json") return JSON.stringify(result, null, 2);
  const lines = ["# Ad Fixer ads.txt Verification", "", `Status: ${result.status}`];
  if (result.customerId) lines.push(`Customer ID: ${result.customerId}`);
  if (result.missingLines.length > 0) {
    lines.push("", "## Missing Lines");
    for (const line of result.missingLines) lines.push(`- ${line}`);
  }
  if (result.notes.length > 0) {
    lines.push("", "## Notes");
    for (const note of result.notes) lines.push(`- ${note}`);
  }
  return lines.join("\n");
}

function planUnit(unit: AdFixerSelectedUnit, index: number): AdFixerUnitCreationPlan[] {
  const base = {
    planId: `unit-${index}`,
    sourceUnitId: unit.id,
    sourceSlotId: unit.sourceSlotId,
    sourceSlotConfidence: unit.sourceSlotConfidence,
    visualizerType: unit.type,
    size: sizeFromUnit(unit),
  };
  switch (unit.type) {
    case "fluid-display":
    case "responsive-ads-sulvo":
      return [{ ...base, sulvoType: "display", custom: customName(unit, "Ad Fixer fluid display"), confidence: "high", notes: replacementNotes(unit) }];
    case "below-article-large":
      return [{ ...base, sulvoType: "display", custom: customName(unit, "Ad Fixer below-article large unit"), confidence: "high", notes: ["Confirm the large below-article placement stays after primary content and does not overlap navigation or recirculation modules.", ...replacementNotes(unit)] }];
    case "focused-display":
    case "focused-ads":
      return [{ ...base, sulvoType: "display", custom: customName(unit, "Ad Fixer focused display"), focusedAd: true, confidence: "medium", notes: ["Focused Display needs final publisher approval for content-pause treatment.", ...replacementNotes(unit)] }];
    case "sticky-desktop":
    case "horizontal-desktop-sticky-sulvo":
      return [{ ...base, sulvoType: "sticky_display", custom: customName(unit, "Ad Fixer desktop sticky"), confidence: "high", notes: ["Confirm sticky behavior stays above page chrome and does not overlap content controls."] }];
    case "sticky-mobile":
    case "horizontal-mobile-sticky-sulvo":
    case "mobile-anchor":
    case "collapsible-mobile-anchor":
      return [{ ...base, sulvoType: "sticky_mobile", custom: customName(unit, "Ad Fixer mobile sticky"), confidence: unit.type === "sticky-mobile" || unit.type === "horizontal-mobile-sticky-sulvo" ? "high" : "medium", notes: ["Confirm mobile anchor does not obscure navigation, consent UI, or required controls."] }];
    case "desktop-anchor-side":
    case "desktop-side-sticky-anchor":
      return [{ ...base, sulvoType: "sticky_display_custom", custom: customName(unit, "Ad Fixer side sticky"), confidence: "medium", notes: ["Side sticky should be reviewed against desktop breakpoints before tag placement."] }];
    case "video-sticky":
    case "sticky-video-sulvo":
      return [{ ...base, sulvoType: "sticky_video", custom: customName(unit, "Ad Fixer sticky video"), confidence: "high", notes: ["Confirm video demand, close control, and user-initiation policy before launch."] }];
    case "multiplex":
    case "in-feed-in-article-native":
      return [{ ...base, sulvoType: "native_multi", custom: customName(unit, "Ad Fixer native unit"), confidence: "high", notes: replacementNotes(unit) }];
    case "interstitial":
      return [
        { ...base, planId: `${base.planId}-desktop`, sulvoType: "interstitial_desktop", custom: customName(unit, "Ad Fixer desktop interstitial"), confidence: "medium", notes: ["Interstitials require frequency-cap and user-flow review before enabling."] },
        { ...base, planId: `${base.planId}-mobile`, sulvoType: "interstitial_mobile", custom: customName(unit, "Ad Fixer mobile interstitial"), confidence: "medium", notes: ["Interstitials require frequency-cap and user-flow review before enabling."] },
      ];
    case "site-entry":
    case "unblocker-site-entry-sulvo":
      return [{ ...base, sulvoType: "offerwall", custom: customName(unit, "Ad Fixer site entry"), confidence: "medium", notes: ["Site-entry units need product/policy review before placement."] }];
    default:
      return [{ ...base, sulvoType: "display", custom: customName(unit, "Ad Fixer display review"), confidence: "medium", notes: [`Unknown visualizer unit type ${unit.type}; default to display only after ad-ops review.`] }];
  }
}
function buildSiteManagementPlan(
  units: AdFixerSelectedUnit[],
  creationPlan: AdFixerUnitCreationPlan[],
  connected: boolean,
): AdFixerSiteManagementPlan {
  const unitsById = new Map(units.filter((unit) => unit.id).map((unit) => [unit.id!, unit]));
  const unitsBySourceSlotId = new Map(units.filter((unit) => unit.sourceSlotId).map((unit) => [unit.sourceSlotId!, unit]));
  const actions = creationPlan.map((plan) => {
    const ordinalMatch = /^unit-(\d+)/.exec(plan.planId);
    const ordinalUnit = ordinalMatch ? units[Number(ordinalMatch[1]) - 1] : undefined;
    const unit =
      (plan.sourceUnitId ? unitsById.get(plan.sourceUnitId) : undefined) ??
      ordinalUnit ??
      (plan.sourceSlotId ? unitsBySourceSlotId.get(plan.sourceSlotId) : undefined);
    const target: AdFixerTagPlacementAction["target"] = {
      sourceSlotId: plan.sourceSlotId,
      x: unit?.x ?? unit?.sourceSlot?.x,
      y: unit?.y ?? unit?.sourceSlot?.y,
      width: unit?.width ?? unit?.sourceSlot?.width,
      height: unit?.height ?? unit?.sourceSlot?.height,
    };
    if (plan.sourceSlotConfidence) target.sourceSlotConfidence = plan.sourceSlotConfidence;
    return {
      planId: plan.planId,
      action: "place_sulvo_ad_tag" as const,
      requiresCreatedUnitId: true as const,
      target,
      notes: [
        "Run only after Sulvo returns a created unit id/root and the site-management adapter confirms write access.",
        ...(plan.sourceSlotConfidence ? [`Visualizer source slot confidence: ${plan.sourceSlotConfidence}.`] : []),
      ],
    };
  });
  return {

    status: connected ? "ready_for_site_management_adapter" : "requires_site_management_connection",
    requiredCapability: "site-management:read-write-tags",
    actions: connected ? actions : [],
    notes: connected
      ? ["Site-management adapter is marked connected; execute actions only through that adapter's confirmation flow."]
      : ["No site-management adapter is connected, so the MCP/CLI must not edit publisher templates or CMS files directly."],
  };
}

function parseAdsTxtRecords(content: string): RequiredAdsTxtLine[] {
  const records: RequiredAdsTxtLine[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.split("#", 1)[0]?.trim();
    if (!line) continue;
    const [domain, accountId, relationship, certificationAuthorityId] = line.split(",").map((part) => part.trim());
    if (!domain || !accountId || !relationship) continue;
    const normalizedRelationship = relationship.toUpperCase();
    if (normalizedRelationship !== "DIRECT" && normalizedRelationship !== "RESELLER") continue;
    records.push({
      domain: domain.toLowerCase(),
      accountId,
      relationship: normalizedRelationship,
      certificationAuthorityId: certificationAuthorityId ? certificationAuthorityId.toLowerCase() : undefined,
    });
  }
  return records;
}

function detectVariableCustomerIds(records: RequiredAdsTxtLine[]): string[] {
  const ids = new Set<string>();
  for (const required of VARIABLE_ADS_TXT_LINES) {
    const match = records.find((record) => record.domain === required.domain && record.relationship === required.relationship);
    if (match) ids.add(match.accountId);
  }
  return [...ids].sort();
}

function sameRecord(actual: RequiredAdsTxtLine, expected: RequiredAdsTxtLine): boolean {
  return (
    actual.domain.toLowerCase() === expected.domain.toLowerCase() &&
    actual.accountId === expected.accountId &&
    actual.relationship === expected.relationship &&
    (actual.certificationAuthorityId || "") === (expected.certificationAuthorityId || "")
  );
}

function formatAdsTxtLine(line: RequiredAdsTxtLine): string {
  const parts = [line.domain, line.accountId, line.relationship];
  if (line.certificationAuthorityId) parts.push(line.certificationAuthorityId);
  return parts.join(", ");
}

function normalizeDomain(value: string): string {
  const raw = value.trim();
  if (!raw) throw new Error("A publisher domain is required.");
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let host = "";
  try {
    host = new URL(withProtocol).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    throw new Error("Publisher domain is invalid.");
  }
  if (host.startsWith("www.")) host = host.slice(4);
  if (!host.includes(".")) throw new Error("Publisher domain must include a public domain name.");
  return host;
}

function customName(unit: AdFixerSelectedUnit, fallback: string): string {
  return unit.label || unit.replacementLabel || fallback;
}

function replacementNotes(unit: AdFixerSelectedUnit): string[] {
  const notes = unit.sourceSlotId ? [`Replaces detected current slot ${unit.sourceSlotId}.`] : [];
  if (unit.sourceSlotConfidence) notes.push(`Visualizer source slot confidence: ${unit.sourceSlotConfidence}.`);
  return notes;
}

function sizeFromUnit(unit: AdFixerSelectedUnit): { width?: number; height?: number; responsive?: string } | undefined {
  const width = Number.isFinite(unit.width) && Number(unit.width) > 0 ? Math.round(Number(unit.width)) : undefined;
  const height = Number.isFinite(unit.height) && Number(unit.height) > 0 ? Math.round(Number(unit.height)) : undefined;
  if (width && height) return { width, height };
  return { responsive: "responsive_all" };
}

function formatSize(size: { width?: number; height?: number; responsive?: string }): string {
  if (size.width && size.height) return `${size.width}x${size.height}`;
  return size.responsive || "responsive";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function confidenceField(value: unknown): AdFixerSlotConfidence | undefined {
  return value === "high" || value === "medium" || value === "low" ? value : undefined;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function numberField(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
