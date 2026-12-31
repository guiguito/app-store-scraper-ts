const { expect } = require('chai');
const store = require('../dist/cjs');
const { __setFetchForTests } = require('../dist/cjs/http/client');
const { mockFetch, resetFetch } = require('./helpers');

const shot = (name, width, height) => ({ url: `https://img/${name}.png/{w}x{h}{c}.{f}`, width, height });

// App 1 has an outdated 5.5-inch set next to newer ones, as on a real listing; 2 is Mac-only; the catalog doesn't return 3.
const PLATFORMS = {
  1: { ios: { subtitle: 'Tagline', screenshotsByType: {
    'iphone6+': [shot('old1', 1242, 2208), shot('old2', 1242, 2208), shot('old3', 1242, 2208)],
    iphone_d74: [shot('new1', 1320, 2868), shot('new2', 1320, 2868)],
    iphone_6_5: [shot('mid1', 1284, 2778)],
    ipadPro_2018: [shot('pad1', 2048, 2732)],
  } } },
  2: { osx: { screenshotsByType: { mac: [shot('mac1', 2880, 1800)] } } },
};

function stub(catalogStatus = 200) {
  const catalogUrls = [];
  __setFetchForTests(mockFetch((url) => {
    if (url.includes('/wa/search?')) return { body: JSON.stringify({ bubbles: [{ results: ['1', '2', '3'].map((id) => ({ id })) }] }) };
    if (url.startsWith('https://itunes.apple.com/lookup')) {
      const ids = new URL(url).searchParams.get('id').split(',');
      return { body: JSON.stringify({ results: ids.map((id) => ({ trackId: Number(id), screenshotUrls: [`lookup${id}`], ipadScreenshotUrls: ['lookupPad'] })) }) };
    }
    catalogUrls.push(url);
    const ids = new URL(url).searchParams.get('ids').split(',').filter((id) => PLATFORMS[id]);
    return { status: catalogStatus, body: JSON.stringify({ data: ids.map((id) => ({ id, attributes: { platformAttributes: PLATFORMS[id] } })) }) };
  }));
  return catalogUrls;
}

describe('largestScreenshots option', () => {
  afterEach(() => resetFetch());

  it('is off by default: lookup screenshots, no catalog request', async () => {
    const catalogUrls = stub();
    expect((await store.app({ id: 1 })).screenshots).to.deep.equal(['lookup1']);
    expect(catalogUrls).to.be.empty;
  });

  it('app: replaces each device\'s screenshots with its largest set', async () => {
    const catalogUrls = stub();
    const app = await store.app({ id: 1, country: 'FR', largestScreenshots: true });
    expect(app.screenshots).to.deep.equal(['https://img/new1.png/1320x2868bb.jpg', 'https://img/new2.png/1320x2868bb.jpg']);
    expect(app.ipadScreenshots).to.deep.equal(['https://img/pad1.png/2048x2732bb.jpg']);
    expect(app).to.not.have.property('subtitle');
    expect(catalogUrls).to.deep.equal(['https://apps.apple.com/api/apps/v1/catalog/fr/apps?ids=1&platform=web&additionalPlatforms=appletv,ipad,iphone,mac&extend=screenshotsByType']);
  });

  it('search: one request shared with subtitle; Mac-only and unknown apps keep the lookup screenshots', async () => {
    const catalogUrls = stub();
    const apps = await store.search({ term: 'x', largestScreenshots: true, subtitle: true });
    expect(catalogUrls).to.have.length(1);
    expect(apps[0].subtitle).to.equal('Tagline');
    expect(apps.map((a) => a.screenshots[0])).to.deep.equal(['https://img/new1.png/1320x2868bb.jpg', 'lookup2', 'lookup3']);
  });

  it('throws when the catalog request fails, rather than returning possibly outdated screenshots', async () => {
    stub(403);
    await store.app({ id: 1, largestScreenshots: true }).then(() => { throw new Error('should fail'); }, (e) => expect(e.statusCode).to.equal(403));
  });
});
