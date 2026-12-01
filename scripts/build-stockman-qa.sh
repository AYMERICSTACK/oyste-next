#!/bin/sh
set -eu

node --import tsx --test lib/suppliers/stockman/__tests__/maintenance.test.ts
node --import tsx scripts/test-stockman-maintenance-qa.cjs
node --import tsx scripts/seed-stockman-import-browser-qa.cjs catalogue
npm run build
node --import tsx scripts/seed-stockman-browser-qa.cjs
node --import tsx scripts/seed-stockman-import-browser-qa.cjs
