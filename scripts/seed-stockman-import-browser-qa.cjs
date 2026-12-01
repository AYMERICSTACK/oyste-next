const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PrismaPg } = require('@prisma/adapter-pg');
const { PrismaClient } = require('../generated/prisma/client.ts');
const { verifiedDatabaseUrl } = require('../lib/db/verified-database-url.ts');
const { stockmanReplacementsSchema } = require('../lib/suppliers/stockman/reference-replacements.ts');

const familyCode = 'QAIMPORTCHROMIUM';
const name = 'Famille fictive import Chromium';
const sourceUrl = `https://www.stockman.fr/fr/recette--${familyCode}.aspx`;
const rows = [{ code: 'QAIMPORTCHROMIUM-A', price: 125 }, { code: 'QAIMPORTCHROMIUM-B', price: 150 }];

async function run() {
  assert.equal(process.env.VERCEL_ENV, 'preview');
  assert.equal(process.env.VERCEL_GIT_COMMIT_REF, 'recette-stockman-isolee');
  assert.equal(process.env.OYSTE_STOCKMAN_TEST, 'true');
  const connectionString = verifiedDatabaseUrl();
  if (process.argv[2] === 'catalogue') {
    const file = path.join(__dirname, '../data/stockman/catalogue-produits.json');
    const catalogue = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const { code } of rows) {
      assert(!catalogue.products.some(row => row.reference === code));
      catalogue.products.push({ reference: code, title: `${name} ${code.at(-1)}`, category: 'Transpalettes', subcategory: 'Transpalettes manuels', imageUrl: '' });
    }
    fs.writeFileSync(file, JSON.stringify(catalogue));
    return;
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    await prisma.$transaction(async tx => {
      assert.deepEqual(await tx.$queryRaw`SELECT environment FROM public."OysteQaMarker"`, [{ environment: 'recette-stockman-isolee' }]);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(193701, 5)`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(193701, 7)`;
      const stateKey = 'stockman.global-import.v299';
      const state = await tx.siteSetting.findUnique({ where: { key: stateKey } });
      assert(!state?.isPublic);
      const previous = state?.value ?? { pages: {}, failures: {}, evidence: [] };
      assert(Array.isArray(previous.evidence));
      assert(!previous.lease || previous.lease.expiresAt <= Date.now());
      const registry = await tx.siteSetting.findUniqueOrThrow({ where: { key: 'stockman.reference-replacements.v1' } });
      assert(!registry.isPublic && new Set(stockmanReplacementsSchema.parse(registry.value).map(row => row.formerReference)).size >= 38);
      const category = await tx.category.upsert({ where: { slug: 'qa-stockman-import-chromium' }, update: {}, create: {
        name: 'Catégorie fictive STOCKMAN Chromium', slug: 'qa-stockman-import-chromium', isActive: true, catalogueVisible: true,
      } });
      const now = new Date();
      for (const { code, price } of rows) {
        await tx.stockmanCatalogReference.createMany({ skipDuplicates: true, data: [{ reference: code, designation: name, sourceUrl,
          firstSeenAt: now, lastSeenAt: now, lastChangedAt: now, isActive: true }] });
        await tx.$executeRaw`INSERT INTO "StockmanSalePrice" (reference, "priceHt", "sourceVersion", "sourceSha256")
          VALUES (${code}, ${price}, 'RECETTE_FICTIVE', 'stockman-chromium-qa') ON CONFLICT (reference) DO NOTHING`;
      }
      const proof = { familyCode, name, approvedCategoryId: category.id, verifiedAt: now.toISOString(), products: rows.map(({ code, price }) => ({
        reference: code, name: `${name} ${code.at(-1)}`, description: 'Donnée synthétique pour la recette.', sourceUrl,
        images: [], documents: [], features: [], weightKg: 20, stock: null, readAt: null,
        purchaseObservation: { amountHT: price * 0.6, readAt: now.toISOString() },
      })) };
      const value = { ...previous, evidence: [...previous.evidence.filter(item => item.familyCode !== familyCode), proof] };
      await tx.siteSetting.upsert({ where: { key: stateKey }, update: { value }, create: { key: stateKey, value, isPublic: false } });
    }, { timeout: 25000 });
    console.log('Famille fictive QAIMPORTCHROMIUM disponible pour import Chromium sur Neon de recette.');
  } finally {
    await prisma.$disconnect();
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
