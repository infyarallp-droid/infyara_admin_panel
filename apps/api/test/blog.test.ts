// Blog: managers write articles in the admin panel. The website shows only published articles
// whose date has arrived; drafts and future-dated articles reach it only as a preview, which
// needs the website's service key.
import { TEST_SERVICE_KEY } from './setup.js';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { call, resetDatabase, tokenFor } from './helpers.js';

let admin: string;
let manager: string;
let frontDesk: string;
let trainer: string;

before(async () => {
  await resetDatabase();
  admin = await tokenFor('ADMIN');
  manager = await tokenFor('MANAGER');
  frontDesk = await tokenFor('FRONT_DESK');
  trainer = await tokenFor('TRAINER');
});

const article = (overrides: Record<string, unknown> = {}) => ({
  title: 'Five minutes of breathing before bed',
  excerpt: 'A short evening practice that helps you wind down.',
  body: 'Sit comfortably, close your eyes and breathe in for four counts. '.repeat(10),
  tags: ['breathing', 'sleep'],
  ...overrides,
});

const publicSlugs = async (): Promise<string[]> => (await call('GET', '/api/public/blog')).body.posts.map((p: any) => p.slug);

describe('Blog', () => {
  it('a draft stays off the website until published, then gets a date and its own page', async () => {
    const created = await call('POST', '/api/cms/blog', { token: manager, body: article() });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const post = created.body.item;
    assert.equal(post.status, 'DRAFT');
    assert.equal(post.slug, 'five-minutes-of-breathing-before-bed', 'web address made from the title');
    assert.equal(post.publishedAt, null);

    assert.deepEqual(await publicSlugs(), []);
    assert.equal((await call('GET', `/api/public/blog/${post.slug}`)).status, 404);
    assert.equal((await call('GET', '/api/public/site')).body.blogCount, 0, 'no Blog menu link yet');

    const published = await call('PATCH', `/api/cms/blog/${post.id}/status`, { token: manager, body: { status: 'PUBLISHED' } });
    assert.equal(published.status, 200);
    assert.ok(published.body.item.publishedAt, 'first publish sets the article date');

    const list = await call('GET', '/api/public/blog');
    assert.deepEqual(list.body.posts.map((p: any) => p.slug), [post.slug]);
    assert.ok(!('body' in list.body.posts[0]), 'the list leaves out the article text');
    assert.ok(list.body.posts[0].readMinutes >= 1);
    const page = await call('GET', `/api/public/blog/${post.slug}`);
    assert.equal(page.status, 200);
    assert.equal(page.body.post.title, post.title);
    assert.equal((await call('GET', '/api/public/site')).body.blogCount, 1);

    // Unpublishing hides it again; republishing keeps the original date.
    await call('PATCH', `/api/cms/blog/${post.id}/status`, { token: manager, body: { status: 'DRAFT' } });
    assert.equal((await call('GET', `/api/public/blog/${post.slug}`)).status, 404);
    const again = await call('PATCH', `/api/cms/blog/${post.id}/status`, { token: manager, body: { status: 'PUBLISHED' } });
    assert.equal(again.body.item.publishedAt, published.body.item.publishedAt);
  });

  it('an article dated in the future stays hidden until that date, but the website can preview it', async () => {
    const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const res = await call('POST', '/api/cms/blog', { token: admin, body: article({ title: 'Our new Pilates batch', publishedAt: nextWeek, status: 'PUBLISHED' }) });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { slug } = res.body.item;

    assert.ok(!(await publicSlugs()).includes(slug));
    assert.equal((await call('GET', `/api/public/blog/${slug}`)).status, 404);

    assert.equal((await call('GET', `/api/public/blog/${slug}?preview=1`)).status, 401, 'preview needs the website key');
    const preview = await call('GET', `/api/public/blog/${slug}?preview=1`, { headers: { 'x-service-key': TEST_SERVICE_KEY } });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.post.title, 'Our new Pilates batch');
  });

  it('keeps web addresses unique and stable, and rejects malformed ones', async () => {
    const a = await call('POST', '/api/cms/blog', { token: admin, body: article({ title: 'Yoga for beginners' }) });
    const b = await call('POST', '/api/cms/blog', { token: admin, body: article({ title: 'Yoga for Beginners!' }) });
    assert.equal(a.body.item.slug, 'yoga-for-beginners');
    assert.equal(b.body.item.slug, 'yoga-for-beginners-2');

    const renamed = await call('PUT', `/api/cms/blog/${a.body.item.id}`, { token: admin, body: article({ title: 'Yoga for complete beginners' }) });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.item.slug, 'yoga-for-beginners', 'renaming keeps existing links working');

    const custom = await call('POST', '/api/cms/blog', { token: admin, body: article({ title: 'Anything', slug: 'my-first-class' }) });
    assert.equal(custom.body.item.slug, 'my-first-class');
    assert.equal((await call('POST', '/api/cms/blog', { token: admin, body: article({ slug: 'Not A Slug!' }) })).status, 400);
  });

  it('rejects unsafe cover links, too-short text and too many tags', async () => {
    const post = (overrides: Record<string, unknown>) => call('POST', '/api/cms/blog', { token: admin, body: article(overrides) });
    assert.equal((await post({ coverImageUrl: 'javascript:alert(1)' })).status, 400);
    assert.equal((await post({ coverImageUrl: 'http://example.com/cover.jpg' })).status, 400, 'only https links');
    assert.equal((await post({ excerpt: 'Short' })).status, 400);
    assert.equal((await post({ body: 'Too short' })).status, 400);
    assert.equal((await post({ tags: Array.from({ length: 9 }, (_, i) => `tag${i}`) })).status, 400);
  });

  it('only managers and admins can write or list articles', async () => {
    for (const token of [frontDesk, trainer]) {
      assert.equal((await call('POST', '/api/cms/blog', { token, body: article() })).status, 403);
      assert.equal((await call('GET', '/api/cms/blog', { token })).status, 403);
    }
    assert.equal((await call('POST', '/api/cms/blog', { body: article() })).status, 401);
  });

  it('suggests related articles that share a tag, and archived articles disappear', async () => {
    const publish = async (title: string, tags: string[]) => {
      const res = await call('POST', '/api/cms/blog', { token: admin, body: article({ title, tags, status: 'PUBLISHED' }) });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.item;
    };
    const core = await publish('Pilates for a strong core', ['pilates', 'core']);
    const firstClass = await publish('What to expect in your first Pilates class', ['pilates']);
    await publish('Sleep better with yoga nidra', ['sleep']);

    const page = await call('GET', `/api/public/blog/${core.slug}`);
    assert.equal(page.body.related[0].slug, firstClass.slug, 'the article sharing a tag comes first');
    assert.ok(page.body.related.length <= 3);

    await call('PATCH', `/api/cms/blog/${firstClass.id}/status`, { token: admin, body: { status: 'ARCHIVED' } });
    assert.ok(!(await publicSlugs()).includes(firstClass.slug));
    const after = await call('GET', `/api/public/blog/${core.slug}`);
    assert.ok(!after.body.related.some((p: any) => p.slug === firstClass.slug));
  });

  it('orders the blog: featured first, then newest article date; republishing does not move an article up', async () => {
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    const publish = async (title: string, extra: Record<string, unknown> = {}) => {
      const res = await call('POST', '/api/cms/blog', { token: admin, body: article({ title, status: 'PUBLISHED', ...extra }) });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.item;
    };
    // Only this test's articles, in the order the website receives them.
    const orderOf = async (posts: { slug: string }[]) => {
      const mine = new Set(posts.map((p) => p.slug));
      return (await publicSlugs()).filter((s) => mine.has(s));
    };

    const old = await publish('Ten days ago', { publishedAt: daysAgo(10) });
    const recent = await publish('Two days ago', { publishedAt: daysAgo(2) });
    const today = await publish('Published today');
    assert.deepEqual(await orderOf([old, recent, today]), [today.slug, recent.slug, old.slug], 'newest article date first');

    // Same article date: the one created later comes first.
    const sameDate = daysAgo(5);
    const first = await publish('Same date, written first', { publishedAt: sameDate });
    const second = await publish('Same date, written second', { publishedAt: sameDate });
    assert.deepEqual(await orderOf([recent, first, second, old]), [recent.slug, second.slug, first.slug, old.slug]);

    // A featured article stays at the very top even though it is the oldest.
    const featured = await publish('Our studio story', { publishedAt: daysAgo(30), isFeatured: true });
    assert.equal((await publicSlugs())[0], featured.slug, 'featured comes first on the whole blog');
    assert.deepEqual(await orderOf([featured, today, old]), [featured.slug, today.slug, old.slug]);

    // Unpublishing and republishing an old article keeps its date, so it stays below newer ones.
    await call('PATCH', `/api/cms/blog/${old.id}/status`, { token: admin, body: { status: 'DRAFT' } });
    await call('PATCH', `/api/cms/blog/${old.id}/status`, { token: admin, body: { status: 'PUBLISHED' } });
    assert.deepEqual(await orderOf([featured, today, recent, old]), [featured.slug, today.slug, recent.slug, old.slug]);
  });
});
