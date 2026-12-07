// @ts-check

const fs = require('node:fs');
const path = require('node:path');
const { themes } = require('prism-react-renderer');
const bundlesConfig = require('./bundles.json');

// Only bundles that scripts/collect-docs.mjs actually collected (a partial local run with --only works too).
const availableBundles = bundlesConfig.bundles
  .filter((bundle) => bundle.enabled !== false && fs.existsSync(path.join(__dirname, 'docs', bundle.slug, 'index.md')))
  .map((bundle) => bundle.slug);

/** @type {import('@docusaurus/types').Config} */
const config = {
  title: 'CORS Documentation',
  tagline: 'Documentation of the Pimcore bundles by CORS GmbH',
  favicon: 'img/favicon.png',

  url: 'https://docs.cors.gmbh',
  baseUrl: '/',
  // Every page is built as <path>/index.html, which Cloudflare's static assets serve as /<path>/.
  trailingSlash: true,

  organizationName: 'cors-gmbh',
  projectName: 'docs-generator',

  onBrokenLinks: 'throw',
  onBrokenAnchors: 'warn',

  markdown: {
    // .md files are CommonMark (READMEs contain "{", "<" etc.), only .mdx files are MDX.
    format: 'detect',
    hooks: {
      onBrokenMarkdownLinks: 'warn',
    },
  },

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  // generated-static holds images referenced from raw HTML in READMEs (written by the collect script).
  staticDirectories: ['static', 'generated-static'].filter((dir) => fs.existsSync(path.join(__dirname, dir))),

  customFields: {
    availableBundles,
  },

  presets: [
    [
      'classic',
      /** @type {import('@docusaurus/preset-classic').Options} */
      ({
        docs: {
          routeBasePath: '/',
          sidebarPath: require.resolve('./sidebars.js'),
          // Versioning works like on docs.coreshop.com: once an older branch is published as a version
          // (versioned_docs/version-<x>, versioned_sidebars, versions.json), list it here.
          lastVersion: 'current',
          versions: {
            current: {
              label: bundlesConfig.branch,
              path: '',
            },
          },
          // The bundle index page is the category link: don't list it a second time inside the category.
          // The changelog goes last.
          async sidebarItemsGenerator({ defaultSidebarItemsGenerator, ...args }) {
            const items = await defaultSidebarItemsGenerator(args);
            const isDoc = (item, name) => item.type === 'doc' && item.id === `${args.item.dirName}/${name}`;
            return items
              .filter((item) => !isDoc(item, 'index'))
              .sort((a, b) => Number(isDoc(a, 'changelog')) - Number(isDoc(b, 'changelog')));
          },
        },
        blog: false,
        theme: {
          customCss: require.resolve('./src/css/custom.css'),
        },
      }),
    ],
  ],

  themeConfig:
    /** @type {import('@docusaurus/preset-classic').ThemeConfig} */
    ({
      image: 'img/logo-dark.svg',
      colorMode: {
        respectPrefersColorScheme: true,
      },
      docs: {
        sidebar: {
          hideable: true,
          autoCollapseCategories: true,
        },
      },
      navbar: {
        title: 'Docs',
        logo: {
          alt: 'CORS',
          src: 'img/logo.svg',
          srcDark: 'img/logo-dark.svg',
        },
        items: [
          {
            type: 'docSidebar',
            sidebarId: 'docs',
            position: 'left',
            label: 'Documentation',
          },
          {
            href: 'https://www.cors.gmbh/bundles',
            label: 'Bundles',
            position: 'left',
          },
          {
            href: 'https://www.cors.gmbh/kontakt',
            label: 'Contact',
            position: 'left',
          },
          // Enable once older versions are published:
          // { type: 'docsVersionDropdown', position: 'right' },
          {
            href: 'https://github.com/cors-gmbh',
            label: 'GitHub',
            position: 'right',
          },
        ],
      },
      footer: {
        style: 'dark',
        links: [
          {
            title: 'CORS GmbH',
            items: [
              { label: 'Website', href: 'https://www.cors.gmbh' },
              { label: 'Bundles', href: 'https://www.cors.gmbh/bundles' },
              { label: 'Contact: office@cors.gmbh', href: 'mailto:office@cors.gmbh' },
            ],
          },
          {
            title: 'Community',
            items: [
              { label: 'GitHub', href: 'https://github.com/cors-gmbh' },
              { label: 'Pimcore', href: 'https://pimcore.com' },
              { label: 'CoreShop Documentation', href: 'https://docs.coreshop.com' },
            ],
          },
          {
            title: 'Legal',
            items: [
              { label: 'Imprint', href: 'https://www.cors.gmbh/impressum' },
              { label: 'Privacy', href: 'https://www.cors.gmbh/datenschutz' },
            ],
          },
        ],
        copyright: `Copyright © ${new Date().getFullYear()} <a href="https://www.cors.gmbh">CORS GmbH</a>`,
      },
      prism: {
        theme: themes.github,
        darkTheme: themes.dracula,
        additionalLanguages: ['php', 'bash', 'diff', 'sql', 'ini', 'docker', 'nginx', 'powershell', 'csharp'],
      },
    }),

  plugins: [
    [
      require.resolve('@easyops-cn/docusaurus-search-local'),
      /** @type {import('@easyops-cn/docusaurus-search-local').PluginOptions} */
      ({
        hashed: true,
        indexBlog: false,
        indexPages: true,
        docsRouteBasePath: '/',
        language: ['en'],
        highlightSearchTermsOnTargetPage: true,
      }),
    ],
  ],
};

module.exports = config;
