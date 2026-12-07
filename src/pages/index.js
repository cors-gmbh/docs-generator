import React from 'react';
import Link from '@docusaurus/Link';
import Layout from '@theme/Layout';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import bundlesConfig from '@site/bundles.json';
import styles from './index.module.css';

function BundleCard({ bundle }) {
  return (
    <Link to={`/${bundle.slug}/`} className={styles.card}>
      <div className={styles.cardHead}>
        <h3 className={styles.cardTitle}>{bundle.name}</h3>
        <span className={styles.badge}>{bundle.category === 'commercial' ? 'CORS License' : 'MIT'}</span>
      </div>
      <p className={styles.cardText}>{bundle.description}</p>
      {bundle.composer && <code className={styles.package}>{bundle.composer}</code>}
    </Link>
  );
}

export default function Home() {
  const { siteConfig } = useDocusaurusContext();
  const available = new Set(siteConfig.customFields.availableBundles);
  const bundles = bundlesConfig.bundles.filter((bundle) => available.has(bundle.slug));

  return (
    <Layout title="Pimcore bundles" description={siteConfig.tagline}>
      <header className={styles.hero}>
        <div className={styles.heroGrid} aria-hidden="true" />
        <div className={`container ${styles.heroInner}`}>
          <p className={styles.eyebrow}>Pimcore <i>/</i> Pimcore Studio <i>/</i> Symfony</p>
          <h1 className={styles.heroTitle}>
            CORS bundle <span>documentation</span>
          </h1>
          <p className={styles.heroText}>
            Installation, configuration and extension points of the Pimcore bundles by CORS GmbH, for the{' '}
            <code>{bundlesConfig.branch}</code> release line.
          </p>
        </div>
      </header>
      <main className="container margin-vert--xl">
        {Object.entries(bundlesConfig.categories).map(([key, category]) => {
          const items = bundles.filter((bundle) => bundle.category === key);
          if (items.length === 0) {
            return null;
          }
          return (
            <section key={key} className={styles.section}>
              <h2>{category.label}</h2>
              <p className={styles.sectionText}>
                {category.description}
                {key === 'commercial' && (
                  <>
                    {' '}For licensing, visit <a href="https://www.cors.gmbh">www.cors.gmbh</a> or contact{' '}
                    <a href="mailto:office@cors.gmbh">office@cors.gmbh</a>.
                  </>
                )}
              </p>
              <div className={styles.grid}>
                {items.map((bundle) => (
                  <BundleCard key={bundle.slug} bundle={bundle} />
                ))}
              </div>
            </section>
          );
        })}
      </main>
    </Layout>
  );
}
