/** Brief + exact rows marked PRODUIT ARRÊTÉ on STOCKMAN LP page, checked 2026-11-05.
 * No family/prefix blocking. See audit evidence; revalidate before release. */
export function isBlockedStockmanReference(reference: string): boolean {
  return ["LP180", "LP280", "LP150", "LP250", "LP-BC05M2", "LP-FCA04"].includes(reference.trim().toUpperCase());
}

export function hasStockmanPriceHold(...references: Array<string | null | undefined>): boolean {
  return references.some(reference => ["CT420", "CT420S", "E250"].includes(reference?.trim().toUpperCase() ?? ""));
}

export function isHistoricalStockmanShipping(product: {
  publicationStatus?: string; publishedAt?: Date | null; createdAt?: Date;
}, variantCreatedAt?: Date, cutover = process.env.STOCKMAN_FREIGHT_CUTOVER_AT): boolean {
  const release = cutover ? Date.parse(cutover) : NaN;
  const published = (product.publishedAt ?? product.createdAt)?.getTime();
  return product.publicationStatus === "PUBLISHED" && Number.isFinite(release) && published !== undefined
    && published < release && (!variantCreatedAt || variantCreatedAt.getTime() < release);
}

export function stockmanSellingPriceHT(purchase: number): number | null {
  if (!Number.isFinite(purchase) || purchase <= 0) return null;
  return Math.round((purchase / 0.8 + Number.EPSILON) * 100) / 100;
}

export function stockmanSource(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = (value as Record<string, unknown>).stockman;
  return source && typeof source === "object" && !Array.isArray(source)
    ? source as Record<string, unknown> : {};
}

export function stockmanStockUnknown(value: unknown): boolean {
  const source = stockmanSource(value);
  return source.stockOnRequest === true || source.stock === null || source.stockLabel === "Nous consulter";
}
export function stockmanPriceUnknown(value: unknown): boolean {
  const source = stockmanSource(value);
  return source.priceOnRequest === true || source.purchasePriceUnavailable === true;
}

/** Legacy INCLUDED alone is not proof of actual freight coverage. */
export function stockmanFreightValidated(sourceData: unknown, shippingMode: unknown): boolean {
  return shippingMode === "INCLUDED" && stockmanSource(sourceData).freightIncludedValidated === true;
}

export function isStockmanSupplier(value: unknown): boolean {
  return typeof value === "string" && value.trim().toUpperCase() === "STOCKMAN";
}

export function isCollectiveStockmanImport(value: unknown): boolean {
  if (!value || typeof value !== "object" || !("v297" in value)) return false;
  const audit = value.v297;
  return Boolean(audit && typeof audit === "object" && "runId" in audit && typeof audit.runId === "string");
}

export function collectiveStockmanRequiresQuote(sourceData: unknown, mode: unknown, quantity = 1, now = Date.now()): boolean {
  const { stock, stockReadAt } = stockmanSource(sourceData);
  const readAt = typeof stockReadAt === "string" ? Date.parse(stockReadAt) : NaN;
  return stockmanShippingMode(sourceData, mode) === "QUOTE" || stockmanStockUnknown(sourceData) ||
    typeof stock !== "number" || !Number.isSafeInteger(stock) || stock < quantity ||
    !Number.isFinite(readAt) || readAt > now || now - readAt >= 86_400_000;
}

export function stockmanShippingMode(sourceData: unknown, mode: unknown, historical = false): "INCLUDED" | "MESSAGERIE" | "AFFRETEMENT" | "QUOTE" {
  if (mode === "MESSAGERIE" || mode === "AFFRETEMENT") return mode;
  return stockmanFreightValidated(sourceData, mode) || (historical && mode === "INCLUDED") ? "INCLUDED" : "QUOTE";
}
