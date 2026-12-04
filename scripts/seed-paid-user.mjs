// Seed a paid (Flaxia+) user on the test server for CI.
// Uses the repo's own SRP test helpers; upgrades via the flaxia test API.
//   node --experimental-strip-types scripts/seed-paid-user.mjs [suffix]
const BASE_URL = process.env.BASE_URL ?? 'http://localhost:8788';
const suffix = process.argv[2] ?? 'wvfs-ci-paid';

const { seedUserAndLogin } = await import('../tests/helpers/setup.ts');

const { username } = await seedUserAndLogin(suffix);

const seeded = await fetch(`${BASE_URL}/api/test/subscription`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username, planId: 'flaxia_plus', status: 'active' }),
});
if (!seeded.ok) {
  throw new Error(`subscription seed failed ${seeded.status} ${await seeded.text()}`);
}

console.log(`seeded paid user ${username} (Flaxia+ active) on ${BASE_URL}`);
