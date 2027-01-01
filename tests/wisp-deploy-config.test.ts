import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const source = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('Wisp deployment config and wiring', () => {
  it('declares the flaxia-wisp deploy unit with the custom domain and vars', () => {
    const toml = source('../wisp-worker/wrangler.toml');
    assert.match(toml, /^name = "flaxia-wisp"$/m);
    assert.match(toml, /^main = "src\/index\.ts"$/m);
    assert.match(toml, /^compatibility_date = "2026-06-02"$/m);
    assert.doesNotMatch(toml, /--compatibility-date/);
    assert.match(toml, /routes\s*=\s*\[/);
    assert.match(toml, /pattern\s*=\s*"wisp\.flaxia\.app"/);
    assert.match(toml, /custom_domain\s*=\s*true/);
    assert.match(toml, /\[vars\][\s\S]*^ENVIRONMENT = "production"$/m);
    assert.match(
      toml,
      /^WISP_ALLOWED_ORIGINS = "https:\/\/flaxia\.app,tauri:\/\/localhost,http:\/\/tauri\.localhost,https:\/\/tauri\.localhost,https:\/\/localhost,capacitor:\/\/localhost"$/m,
    );
    assert.match(toml, /wrangler secret put WISP_TICKET_SECRET --config wisp-worker\/wrangler\.toml/);
  });

  it('deploys the Wisp Worker from CI/CD on main and manual dispatch', () => {
    const workflow = source('../.github/workflows/deploy.yml');
    const match = workflow.match(/^ {2}deploy-wisp:\n([\s\S]*?)(?=^ {2}\S|$(?![\s\S]))/m);
    assert.ok(match, 'deploy-wisp job must exist in deploy.yml');
    const job = match[1];
    assert.match(job, /github\.event_name == 'workflow_dispatch'/);
    assert.match(job, /github\.event\.workflow_run\.head_branch == 'main'/);
    assert.match(job, /npm run deploy:wisp/);
    assert.match(job, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
    assert.match(job, /CLOUDFLARE_ACCOUNT_ID: \$\{\{ vars\.CLOUDFLARE_ACCOUNT_ID \}\}/);
    assert.match(job, /github\.event\.workflow_run\.head_sha \|\| github\.sha/);
  });

  it('adds deploy/dev/test scripts and typechecks wisp-worker', () => {
    const pkg = JSON.parse(source('../package.json')) as { scripts: Record<string, string> };
    assert.equal(pkg.scripts['deploy:wisp'], 'wrangler deploy --config wisp-worker/wrangler.toml');
    assert.equal(
      pkg.scripts['dev:wisp'],
      'wrangler dev --config wisp-worker/wrangler.toml --port 8791 --inspector-port 9234',
    );
    assert.match(
      pkg.scripts['test:wisp'],
      /^node --test --experimental-strip-types --test-concurrency=1 tests\/wisp-\*\.test\.ts$/,
    );

    const tsconfig = JSON.parse(source('../tsconfig.json')) as { include: string[] };
    assert.ok(tsconfig.include.includes('wisp-worker/src/**/*'));
  });

  it('declares Wisp bindings on the main Pages project config', () => {
    const toml = source('../wrangler.toml');
    assert.match(toml, /^WISP_URL = "wss:\/\/wisp\.flaxia\.app\/"$/m);
    assert.match(toml, /^WISP_LLM_URL = "https:\/\/wisp\.flaxia\.app\/llm"$/m);
    assert.match(toml, /secret put WISP_TICKET_SECRET --project-name flaxia/);
    assert.match(toml, /secret put WISP_TICKET_SECRET --config wisp-worker\/wrangler\.toml/);
  });

  it('documents the Wisp service, endpoints, ticket contract and forwarder', () => {
    const doc = source('../docs/wisp.md');
    assert.match(doc, /Status: MVP implemented/);
    assert.match(doc, /wisp-worker\/src\/protocol\.ts/);
    assert.match(doc, /wisp-worker\/src\/policy\.ts/);
    assert.match(doc, /wisp-worker\/src\/wisp\.ts/);
    assert.match(doc, /wisp-worker\/src\/index\.ts/);
    assert.match(doc, /wisp-worker\/src\/llm\.ts/);
    assert.match(doc, /shared\/wisp-ticket\.ts/);
    assert.match(doc, /functions\/api\/routes\/theia\.ts/);
    assert.match(doc, /\?ticket=/);
    assert.match(doc, /X-Flaxia-Ticket/);
    assert.match(doc, /X-Flaxia-Session/);
    assert.match(doc, /X-Flaxia-Upstream-Base/);
    assert.match(doc, /43200 s/);
    assert.match(doc, /opencode-go/);
    assert.match(doc, /commandcode/);
    assert.match(doc, /openrouter/);
    assert.match(doc, /byom/);
  });

  it('documents deployment for flaxia-wisp without a compatibility-date override', () => {
    const doc = source('../docs/deployment.md');
    assert.match(doc, /flaxia-wisp/);
    assert.match(doc, /npm run deploy:wisp/);
    assert.match(doc, /WISP_TICKET_SECRET/);
    assert.doesNotMatch(doc, /--compatibility-date/);
  });

  it('keeps the socket import at the Worker entrypoint and the runtime testable', () => {
    const runtime = source('../wisp-worker/src/wisp.ts');
    assert.doesNotMatch(runtime, /from\s+['"]cloudflare:sockets['"]/);
    const entrypoint = source('../wisp-worker/src/index.ts');
    assert.match(entrypoint, /from 'cloudflare:sockets'/);
    assert.match(entrypoint, /status:\s*101/);
    assert.match(entrypoint, /verifyWispTicket/);
    assert.doesNotMatch(entrypoint, /console\.log/);
  });

  it('issues tickets behind requireAuth and a fail-closed rate limit', () => {
    const route = source('../functions/api/routes/theia.ts');
    assert.match(route, /requireAuth/);
    assert.match(route, /checkRateLimit/);
    assert.match(route, /failureMode: 'closed'/);
    assert.match(route, /maxRequests: 30/);
    assert.match(route, /windowSeconds: 60/);
    assert.match(route, /wisp_ticket_unconfigured/);
    assert.match(route, /createWispTicket/);
    const api = source('../functions/api/[[route]].ts');
    assert.match(api, /app\.route\('\/api\/theia', theiaRouter\)/);
  });

  it('keeps the ticket module Workers/Node compatible and log-free', () => {
    const ticket = source('../shared/wisp-ticket.ts');
    assert.doesNotMatch(ticket, /Buffer\./);
    assert.match(ticket, /crypto\.subtle\.verify/);
    assert.doesNotMatch(ticket, /console\./);
    const llm = source('../wisp-worker/src/llm.ts');
    assert.doesNotMatch(llm, /console\./);
    assert.match(llm, /new Headers\(\)/);
  });
});
