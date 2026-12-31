const { expect } = require('chai');
const { __setFetchForTests } = require('../dist/cjs/http/client');
const { mockFetch, resetFetch } = require('./helpers');
const { reviews } = require('../dist/cjs/modules/reviews');

describe('M3: reviews (tests first)', () => {
  afterEach(() => resetFetch());

  it('retrieves reviews list', async () => {
    const json = JSON.stringify({
      feed: {
        entry: [
          {
            id: { label: 'r1' },
            author: { name: { label: 'Alice' }, uri: { label: 'https://itunes.apple.com/us/reviews/id1' } },
            'im:version': { label: '1.0.0' },
            'im:rating': { label: '5' },
            title: { label: 'Great' },
            content: { label: 'Nice app' },
            link: { attributes: { href: 'https://itunes.apple.com/us/review?id=1&type=Purple%20Software' } },
            updated: { label: '2024-01-01T00:00:00-07:00' },
            'im:voteSum': { label: '-2' },
            'im:voteCount': { label: '7' }
          }
        ]
      }
    });

    __setFetchForTests(
      mockFetch((url) => {
        if (url.includes('/rss/customerreviews/')) return { body: json };
        return { status: 404, body: '' };
      }),
    );
    const res = await reviews({ id: '553834731' });
    expect(res[0].userName).to.equal('Alice');
    expect(res[0].score).to.equal(5);
    expect(res[0].voteSum).to.equal(-2);
    expect(res[0].voteCount).to.equal(7);
  });

  it('validates page upper bound', async () => {
    try {
      await reviews({ id: '553834731', page: 11 });
      throw new Error('should not reach');
    } catch (e) {
      expect(e.message).to.equal('Page cannot be greater than 10');
    }
  });
});


describe('reviews: appId resolution', () => {
  afterEach(() => resetFetch());

  it('resolves appId (bundle id) to the numeric id before fetching reviews', async () => {
    const urls = [];
    __setFetchForTests(
      mockFetch((url) => {
        urls.push(url);
        if (url.startsWith('https://itunes.apple.com/lookup')) return { body: JSON.stringify({ results: [ { trackId: 553834731, bundleId: 'com.midasplayer.apps.candycrushsaga' } ] }) };
        if (url.includes('customerreviews')) return { body: JSON.stringify({ feed: {} }) };
        return { status: 404, body: '' };
      }),
    );
    await reviews({ appId: 'com.midasplayer.apps.candycrushsaga' });
    expect(urls[0]).to.include('bundleId=com.midasplayer.apps.candycrushsaga');
    expect(urls[1]).to.include('/id=553834731/');
  });

  it('throws NotFoundError when the appId does not exist', async () => {
    __setFetchForTests(mockFetch(() => ({ body: JSON.stringify({ results: [] }) })));
    await reviews({ appId: 'com.does.not.exist' }).then(() => { throw new Error('should fail'); }, (e) => expect(e.name).to.equal('NotFoundError'));
  });
});


describe('reviews: empty RSS feed', () => {
  afterEach(() => resetFetch());

  // Trimmed from Apple's userReviewsRow response.
  const ROW = { userReviewId: '14976368576', body: 'Nice app', date: '2026-12-30T04:30:58Z', name: 'Alice', rating: 5, title: 'Great', voteCount: 7, voteSum: -2, viewUsersUserReviewsUrl: 'https://itunes.apple.com/us/reviews?userProfileId=42' };

  function stub(row, feed = {}) {
    const calls = [];
    __setFetchForTests(mockFetch((url, init) => {
      calls.push({ url: new URL(url), storeFront: init.headers['X-Apple-Store-Front'] });
      return url.includes('/rss/customerreviews/') ? { body: JSON.stringify({ feed }) } : row;
    }));
    return calls;
  }

  it('reads the same page from userReviewsRow, in the right storefront, with RSS-shaped fields', async () => {
    const calls = stub({ body: JSON.stringify({ userReviewList: [ROW] }) });
    const res = await reviews({ id: 553834731, page: 3, country: 'fr' });
    expect(calls).to.have.length(2);
    expect(calls[1].url.pathname).to.equal('/WebObjects/MZStore.woa/wa/userReviewsRow');
    expect(Object.fromEntries(calls[1].url.searchParams)).to.deep.equal({ id: '553834731', 'displayable-kind': '11', startIndex: '100', endIndex: '150', sort: '4' });
    expect(calls[1].storeFront).to.equal('143442,29');
    expect(res).to.deep.equal([{
      id: '14976368576', userName: 'Alice', userUrl: 'https://itunes.apple.com/us/reviews/id42', score: 5, title: 'Great', text: 'Nice app',
      url: 'https://itunes.apple.com/fr/review?id=553834731&type=Purple%20Software', updated: '2026-12-30T04:30:58Z', voteSum: -2, voteCount: 7,
    }]);
  });

  it('keeps the most helpful sort', async () => {
    const calls = stub({ body: JSON.stringify({ userReviewList: [] }) });
    expect(await reviews({ id: 1, sort: 'mostHelpful' })).to.deep.equal([]);
    expect(calls[1].url.searchParams.get('sort')).to.equal('1');
  });

  it('makes no second request when RSS has reviews', async () => {
    const calls = stub({ status: 500 }, { entry: { id: { label: 'r1' } } });
    expect(await reviews({ id: 1 })).to.have.length(1);
    expect(calls).to.have.length(1);
  });

  it('returns [] for an app unknown to the storefront, but throws when the reviews could not be read', async () => {
    stub({ status: 404 });
    expect(await reviews({ id: 1 })).to.deep.equal([]);
    stub({ status: 403 });
    await reviews({ id: 1 }).then(() => { throw new Error('should fail'); }, (e) => expect(e.statusCode).to.equal(403));
  });
});
