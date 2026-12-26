<script lang="ts">
import { t } from '../i18n.ts';
import { SEO_ORIGIN } from '../seo-jsonld.ts';

const canonicalUrl = `${SEO_ORIGIN}/aboutus`;
const githubUrl = 'https://github.com/TeamFlaxia';

const VALUES = [
  { titleKey: 'aboutus.value1_title', bodyKey: 'aboutus.value1_body' },
  { titleKey: 'aboutus.value2_title', bodyKey: 'aboutus.value2_body' },
  { titleKey: 'aboutus.value3_title', bodyKey: 'aboutus.value3_body' },
];

const PRODUCTS = [
  {
    nameKey: 'aboutus.product_flaxia_name',
    descKey: 'aboutus.product_flaxia_desc',
    href: '/home',
    external: false,
  },
  {
    nameKey: 'aboutus.product_studio_name',
    descKey: 'aboutus.product_studio_desc',
    href: 'https://studio.flaxia.app',
    external: true,
  },
  {
    nameKey: 'aboutus.product_theia_name',
    descKey: 'aboutus.product_theia_desc',
    href: 'https://github.com/TeamFlaxia/theia',
    external: true,
  },
  {
    nameKey: 'aboutus.product_crowd_name',
    descKey: 'aboutus.product_crowd_desc',
    href: 'https://github.com/TeamFlaxia/flaxia-crowd',
    external: true,
  },
];
</script>

<svelte:head>
  <meta name="description" content={t('aboutus.hero_lead')} />
  <meta property="og:type" content="website" />
  <meta property="og:title" content={t('aboutus.title')} />
  <meta property="og:description" content={t('aboutus.hero_lead')} />
  <meta property="og:url" content={canonicalUrl} />
  <meta property="og:image" content={`${SEO_ORIGIN}/og-default-v2.png`} />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content={t('aboutus.title')} />
  <meta name="twitter:description" content={t('aboutus.hero_lead')} />
  <meta name="twitter:image" content={`${SEO_ORIGIN}/og-default-v2.png`} />
</svelte:head>

<div class="aboutus-page">
  <div class="aboutus-shell">
    <header class="aboutus-topbar">
      <button
        type="button"
        class="aboutus-back"
        aria-label={t('common.back')}
        onclick={() => window.history.back()}
      >←</button>
      <a class="aboutus-wordmark fx-display" href="/home">{t('legal.brand')}</a>
      <span class="aboutus-topbar-spacer"></span>
      <a
        class="aboutus-topbar-link"
        href={githubUrl}
        target="_blank"
        rel="noopener noreferrer"
      >GitHub ↗</a>
    </header>

    <main class="aboutus-main">
      <section class="aboutus-hero">
        <p class="aboutus-eyebrow">{t('aboutus.eyebrow')}</p>
        <h1 class="aboutus-hero-title fx-display">{t('aboutus.hero_title')}</h1>
        <p class="aboutus-hero-lead">{t('aboutus.hero_lead')}</p>
        <div class="aboutus-actions">
          <a
            class="fx-btn fx-btn--primary"
            href={githubUrl}
            target="_blank"
            rel="noopener noreferrer"
          >{t('aboutus.link_github')}</a>
          <a class="fx-btn fx-btn--secondary" href="/download">{t('aboutus.link_download')}</a>
        </div>
      </section>

      <section class="aboutus-section" aria-labelledby="aboutus-values-title">
        <h2 id="aboutus-values-title" class="aboutus-section-title fx-display">{t('aboutus.values_title')}</h2>
        <ul class="aboutus-values">
          {#each VALUES as value, index (value.titleKey)}
            <li class="aboutus-value">
              <span class="aboutus-value-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
              <h3 class="aboutus-value-title">{t(value.titleKey)}</h3>
              <p class="aboutus-value-body">{t(value.bodyKey)}</p>
            </li>
          {/each}
        </ul>
      </section>

      <section class="aboutus-section" aria-labelledby="aboutus-products-title">
        <h2 id="aboutus-products-title" class="aboutus-section-title fx-display">{t('aboutus.products_title')}</h2>
        <ul class="aboutus-products">
          {#each PRODUCTS as product (product.nameKey)}
            <li>
              <a
                class="aboutus-product"
                href={product.href}
                target={product.external ? '_blank' : undefined}
                rel={product.external ? 'noopener noreferrer' : undefined}
              >
                <span class="aboutus-product-name">{t(product.nameKey)}</span>
                <span class="aboutus-product-desc">{t(product.descKey)}</span>
                <span class="aboutus-product-arrow" aria-hidden="true">{product.external ? '↗' : '→'}</span>
              </a>
            </li>
          {/each}
        </ul>
      </section>

      <section class="aboutus-section" aria-labelledby="aboutus-team-title">
        <h2 id="aboutus-team-title" class="aboutus-section-title fx-display">{t('aboutus.team_title')}</h2>
        <p class="aboutus-team-body">{t('aboutus.team_body')}</p>
      </section>

      <section class="aboutus-cta" aria-labelledby="aboutus-cta-title">
        <h2 id="aboutus-cta-title" class="aboutus-cta-title fx-display">{t('aboutus.cta_title')}</h2>
        <p class="aboutus-cta-body">{t('aboutus.cta_body')}</p>
        <div class="aboutus-actions">
          <a
            class="fx-btn fx-btn--primary"
            href={githubUrl}
            target="_blank"
            rel="noopener noreferrer"
          >{t('aboutus.link_github')}</a>
          <a class="fx-btn fx-btn--secondary" href="/docs">{t('aboutus.link_docs')}</a>
        </div>
      </section>
    </main>

    <footer class="aboutus-footer">
      <span>{t('aboutus.footer')}</span>
      <nav class="aboutus-footer-links" aria-label={t('aboutus.footer_nav_label')}>
        <a href="/about">{t('legal.footer_about')}</a>
        <a href="/terms">{t('legal.footer_terms')}</a>
        <a href="/privacy">{t('legal.footer_privacy')}</a>
        <a href="/docs">{t('legal.footer_docs')}</a>
      </nav>
    </footer>
  </div>
</div>

<style>
  .aboutus-page {
    min-height: 100dvh;
    padding: 24px 16px 64px;
    background: transparent;
    animation: fx-fade-in var(--duration-slow) var(--ease-out) backwards;
  }

  .aboutus-shell {
    max-width: 760px;
    margin: 0 auto;
  }

  .aboutus-topbar {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 36px;
  }

  .aboutus-topbar-spacer {
    flex: 1;
  }

  .aboutus-back {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-muted);
    font-size: 1rem;
    line-height: 1;
    cursor: pointer;
    transition:
      background-color var(--duration-fast) var(--ease-standard),
      color var(--duration-fast) var(--ease-standard);
  }

  .aboutus-back:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .aboutus-wordmark {
    color: var(--text-primary);
    font-size: 0.9375rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    text-decoration: none;
  }

  .aboutus-topbar-link {
    color: var(--text-muted);
    font-size: 0.8125rem;
    text-decoration: none;
    transition: color var(--duration-fast) var(--ease-standard);
  }

  .aboutus-topbar-link:hover {
    color: var(--text-primary);
  }

  .aboutus-hero {
    padding-bottom: 40px;
    border-bottom: 1px solid var(--border);
  }

  .aboutus-eyebrow {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 0 18px;
    color: var(--text-muted);
    font-family: var(--font-mono);
    font-size: 0.6875rem;
    letter-spacing: var(--tracking-wide);
    text-transform: uppercase;
  }

  .aboutus-eyebrow::before {
    content: "";
    width: 6px;
    height: 6px;
    background: var(--accent);
  }

  .aboutus-hero-title {
    max-width: 18ch;
    margin: 0 0 16px;
    color: var(--text-primary);
    font-size: clamp(2rem, 1rem + 4vw, 3rem);
    font-weight: 600;
    letter-spacing: -0.03em;
    line-height: 1.08;
  }

  .aboutus-hero-lead {
    max-width: 60ch;
    margin: 0 0 24px;
    color: var(--text-secondary);
    font-size: 1.0625rem;
    line-height: 1.65;
  }

  .aboutus-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .aboutus-section {
    padding: 40px 0;
    border-bottom: 1px solid var(--border);
  }

  .aboutus-section-title {
    margin: 0;
    color: var(--text-primary);
    font-size: 1.25rem;
    font-weight: 600;
  }

  .aboutus-values {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
    gap: 12px;
    margin: 24px 0 0;
    padding: 0;
    list-style: none;
  }

  .aboutus-value {
    padding: 18px;
    border: 0;
    border-bottom: 1px solid var(--border);
    border-radius: 0;
    background: transparent;
    box-shadow: none;
  }

  .aboutus-value-index {
    display: block;
    margin-bottom: 12px;
    color: var(--text-muted);
    font-family: var(--font-mono);
    font-size: 0.6875rem;
    letter-spacing: var(--tracking-wide);
  }

  .aboutus-value-title {
    margin: 0 0 6px;
    color: var(--text-primary);
    font-size: 0.95rem;
    font-weight: 600;
  }

  .aboutus-value-body {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.875rem;
    line-height: 1.6;
  }

  .aboutus-products {
    margin: 24px 0 0;
    padding: 0;
    border-top: 1px solid var(--border);
    list-style: none;
  }

  .aboutus-product {
    display: flex;
    align-items: baseline;
    gap: 16px;
    padding: 16px 4px;
    border-bottom: 1px solid var(--border);
    color: inherit;
    text-decoration: none;
  }

  .aboutus-product-name {
    flex: 0 0 auto;
    min-width: 10.5rem;
    color: var(--text-primary);
    font-size: 0.95rem;
    font-weight: 600;
  }

  .aboutus-product-desc {
    flex: 1;
    min-width: 0;
    color: var(--text-muted);
    font-size: 0.875rem;
    line-height: 1.55;
  }

  .aboutus-product-arrow {
    flex: 0 0 auto;
    color: var(--text-muted);
    transition: transform var(--duration-base) var(--ease-out);
  }

  .aboutus-product:hover .aboutus-product-name {
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .aboutus-product:hover .aboutus-product-arrow {
    transform: translate3d(3px, -3px, 0);
  }

  .aboutus-team-body {
    max-width: 62ch;
    margin: 14px 0 0;
    color: var(--text-secondary);
    font-size: 0.9375rem;
    line-height: 1.7;
  }

  .aboutus-cta {
    margin-top: 40px;
    padding: 28px;
    border: 0;
    border-top: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    border-radius: 0;
    background: transparent;
  }

  .aboutus-cta-title {
    margin: 0 0 8px;
    color: var(--text-primary);
    font-size: 1.35rem;
    font-weight: 600;
  }

  .aboutus-cta-body {
    max-width: 60ch;
    margin: 0 0 20px;
    color: var(--text-muted);
    font-size: 0.9375rem;
    line-height: 1.65;
  }

  .aboutus-footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 32px;
    padding-top: 20px;
    border-top: 1px solid var(--border);
    color: var(--text-muted);
    font-size: 0.75rem;
  }

  .aboutus-footer-links {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
  }

  .aboutus-footer-links a {
    color: var(--text-muted);
    text-decoration: none;
    transition: color var(--duration-fast) var(--ease-standard);
  }

  .aboutus-footer-links a:hover {
    color: var(--text-primary);
  }

  @media (max-width: 35em) {
    .aboutus-product {
      flex-wrap: wrap;
      gap: 4px 12px;
    }

    .aboutus-product-name {
      min-width: 0;
    }

    .aboutus-product-desc {
      flex-basis: 100%;
      order: 1;
    }
  }
</style>
