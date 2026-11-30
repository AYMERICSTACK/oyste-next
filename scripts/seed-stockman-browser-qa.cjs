const assert = require('node:assert/strict');
const { PrismaPg } = require('@prisma/adapter-pg');
const { PrismaClient } = require('../generated/prisma/client.ts');
const { verifiedDatabaseUrl } = require('../lib/db/verified-database-url.ts');

const runId = 'a56d61c0-dd06-4aea-8eb1-f2140b69860f';
const productId = '5d007973-3493-42fe-b846-122a09bcb9ff';
const variantId = 'dfcc6f9e-4b48-4fc0-98bc-a2586065bcfa';
const updatedAt = new Date('2026-11-30T12:00:00.000Z');
const code = 'QA-STOCKMAN-CHROMIUM';
const label = 'Témoin fictif STOCKMAN Chromium';

async function run() {
  assert.equal(process.env.VERCEL_ENV, 'preview');
  assert.equal(process.env.VERCEL_GIT_COMMIT_REF, 'recette-stockman-isolee');
  assert.equal(process.env.OYSTE_STOCKMAN_TEST, 'true');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: verifiedDatabaseUrl() }) });
  try {
    await prisma.$transaction(async tx => {
      const marker = await tx.$queryRaw`SELECT environment FROM public."OysteQaMarker"`;
      assert.deepEqual(marker, [{ environment: 'recette-stockman-isolee' }]);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(193701, 5)`;
      const present = await tx.product.findUnique({ where: { id: productId }, select: { code: true } });
      if (present) {
        assert.equal(present.code, code);
        return;
      }
      const supplier = await tx.supplier.findUniqueOrThrow({ where: { slug: 'stockman' } });
      const sourceData = { v297: { runId }, stockman: { reference: code, description: 'Description fictive avant enrichissement.', purchasePriceExVat: 80, stock: null, stockOnRequest: true } };
      await tx.product.create({ data: {
        id: productId, code, name: label, slug: 'qa-stockman-chromium', supplierId: supplier.id,
        priceHt: 125, stock: 0, publicationStatus: 'DRAFT', shippingMode: 'QUOTE', sourceData, updatedAt,
        variants: { create: { id: variantId, code, name: label, label, priceHt: 125, stock: 0, sourceData, updatedAt } },
      } });
      await tx.auditLog.createMany({ data: [
        { action: 'STOCKMAN_V297_RUN', entityType: 'StockmanImport', entityId: runId, metadata: { runId, groups: [], qaBrowserFixture: true } },
        { action: 'STOCKMAN_V297_CREATED', entityType: 'StockmanImport', entityId: runId, metadata: { productId, qaBrowserFixture: true } },
      ] });
    }, { timeout: 25000 });
    console.log('Témoin Chromium vérifié dans Neon de recette uniquement.');
  } finally {
    await prisma.$disconnect();
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
