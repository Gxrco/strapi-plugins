import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestStrapi } from '@qkix/strapi-test-harness';
import type { TestStrapiInstance } from '@qkix/strapi-test-harness';

/**
 * Pages built from sections: what is inside a dynamic zone or a component has
 * to be versioned, compared and restored as carefully as a top-level field.
 */
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const PAGE = 'api::page.page';
const AREA = 'api::area.area';
const EXAM = 'api::exam.exam';
const GROUP = 'api::group.group';
const VERSION_UID = 'plugin::rewind.version';
const FILE_UID = 'plugin::upload.file';

let app: TestStrapiInstance;

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
const service = (name: string) => app.strapi.plugin('rewind').service(name);
const versions = async (relatedDocumentId?: string) =>
  app.strapi.db.query(VERSION_UID).findMany({
    where: relatedDocumentId ? { relatedDocumentId } : {},
    orderBy: { id: 'asc' },
  });
const file = async (name: string) =>
  app.strapi.db.query(FILE_UID).create({
    data: {
      name,
      hash: name,
      ext: '.webp',
      mime: 'image/webp',
      size: 1,
      url: `/${name}`,
      provider: 'local',
    },
  });
const page = async (documentId: string): Promise<any> =>
  app.strapi.documents(PAGE).findOne({
    documentId,
    status: 'draft',
    populate: {
      cover: true,
      seo: true,
      sections: {
        on: {
          'blocks.hero': { populate: { image: true, buttons: true } },
          'blocks.feed': { populate: { group: true, related: true } },
        },
      },
    },
  } as never);
const save = async (documentId: string, data: Record<string, unknown>) => {
  await app.strapi.documents(PAGE).update({ documentId, data } as never);
  await settle();
};
const create = async (uid: string, data: Record<string, unknown>): Promise<any> => {
  const entry = await app.strapi.documents(uid as never).create({ data } as never);
  await settle();
  return entry;
};
const hero = (title: string, extra: Record<string, unknown> = {}) => ({
  __component: 'blocks.hero',
  title,
  visible: true,
  ...extra,
});

beforeAll(async () => {
  const info = (singularName: string, pluralName: string) => ({
    singularName,
    pluralName,
    displayName: singularName,
  });
  app = await createTestStrapi({
    components: {
      'blocks.button': {
        info: { displayName: 'Button' },
        attributes: { text: { type: 'string' }, url: { type: 'string' } },
      },
      'blocks.hero': {
        info: { displayName: 'Hero' },
        attributes: {
          title: { type: 'string' },
          tone: { type: 'enumeration', enum: ['light', 'dark'] },
          visible: { type: 'boolean', default: true },
          image: { type: 'media', multiple: false, allowedTypes: ['images'] },
          buttons: { type: 'component', component: 'blocks.button', repeatable: true },
        },
      },
      'blocks.feed': {
        info: { displayName: 'Feed' },
        attributes: {
          title: { type: 'string' },
          group: { type: 'relation', relation: 'oneToOne', target: GROUP },
          related: { type: 'relation', relation: 'oneToMany', target: GROUP },
        },
      },
      'blocks.seo': {
        info: { displayName: 'Seo' },
        attributes: { description: { type: 'string' }, secret: { type: 'password' } },
      },
    },
    contentTypes: {
      page: {
        info: info('page', 'pages'),
        options: { draftAndPublish: true },
        attributes: {
          title: { type: 'string' },
          key: { type: 'password' },
          cover: { type: 'media', multiple: false, allowedTypes: ['images'] },
          seo: { type: 'component', component: 'blocks.seo' },
          sections: { type: 'dynamiczone', components: ['blocks.hero', 'blocks.feed'] },
        },
      },
      group: {
        info: info('group', 'groups'),
        attributes: { name: { type: 'string' } },
      },
      area: {
        info: info('area', 'areas'),
        options: { draftAndPublish: true },
        attributes: {
          name: { type: 'string' },
          exams: { type: 'relation', relation: 'oneToMany', target: EXAM, mappedBy: 'area' },
        },
      },
      exam: {
        info: info('exam', 'exams'),
        options: { draftAndPublish: true },
        attributes: {
          name: { type: 'string' },
          area: { type: 'relation', relation: 'manyToOne', target: AREA, inversedBy: 'exams' },
        },
      },
    } as never,
    plugins: {
      rewind: {
        enabled: true,
        resolve: PLUGIN_ROOT,
        config: { contentTypes: [PAGE, AREA, EXAM], trackApiWrites: true },
      },
    },
  });
}, 120_000);

afterAll(async () => {
  await app?.destroy();
});

beforeEach(async () => {
  for (const uid of [PAGE, EXAM, AREA, GROUP]) {
    for (const row of await app.strapi.db.query(uid).findMany({})) {
      await app.strapi.documents(uid as never).delete({ documentId: row.documentId } as never);
    }
  }
  await settle();
  await app.strapi.db.query(VERSION_UID).deleteMany({});
});

describe('restoring sections', () => {
  it('puts back order, nested components, media and relations', async () => {
    const image = await file('a.webp');
    const group = await create(GROUP, { name: 'News' });
    const doc = await create(PAGE, {
      title: 'Home',
      cover: image.id,
      sections: [
        hero('One', { image: image.id, tone: 'dark', buttons: [{ text: 'Go', url: '/go' }] }),
        {
          __component: 'blocks.feed',
          title: 'Feed',
          group: group.documentId,
          related: [group.documentId],
        },
      ],
    });
    const [first] = await versions(doc.documentId);
    await save(doc.documentId, { cover: null, sections: [hero('Other')] });

    await service('restore').apply(first.id, null);

    const now = await page(doc.documentId);
    expect(now.cover.id).toBe(image.id);
    expect(now.sections.map((s: any) => s.title)).toEqual(['One', 'Feed']);
    expect(now.sections[0]).toMatchObject({ tone: 'dark', buttons: [{ text: 'Go', url: '/go' }] });
    expect(now.sections[0].image.id).toBe(image.id);
    expect(now.sections[1].group.documentId).toBe(group.documentId);
    expect(now.sections[1].related).toHaveLength(1);
  });

  it('warns about a deleted image inside a section and restores the rest', async () => {
    const image = await file('gone.webp');
    const doc = await create(PAGE, { sections: [hero('One', { image: image.id })] });
    const [first] = await versions(doc.documentId);
    await save(doc.documentId, { sections: [hero('Two')] });
    await app.strapi.db.query(FILE_UID).delete({ where: { id: image.id } });

    const preview = await service('restore').preview(first.id);
    expect(preview.missingMedia).toMatchObject([{ label: 'gone.webp' }]);

    const { warnings } = await service('restore').apply(first.id, null);
    const now = await page(doc.documentId);
    expect(now.sections[0].title).toBe('One');
    expect(now.sections[0].image).toBeNull();
    expect(warnings.join(' ')).toContain('gone.webp');
  });

  it('warns about a deleted entry inside a section and restores the rest', async () => {
    const [gone, kept] = [
      await create(GROUP, { name: 'Gone' }),
      await create(GROUP, { name: 'Kept' }),
    ];
    const doc = await create(PAGE, {
      sections: [
        {
          __component: 'blocks.feed',
          title: 'Feed',
          group: gone.documentId,
          related: [gone.documentId, kept.documentId],
        },
      ],
    });
    const [first] = await versions(doc.documentId);
    await save(doc.documentId, { sections: [] });
    await app.strapi.documents(GROUP).delete({ documentId: gone.documentId });

    const preview = await service('restore').preview(first.id);
    expect(preview.brokenRelations[0]).toMatchObject({ label: 'Gone' });
    await service('restore').apply(first.id, null);

    const [feed] = (await page(doc.documentId)).sections;
    expect(feed.group).toBeNull();
    expect(feed.related.map((r: any) => r.documentId)).toEqual([kept.documentId]);
  });

  it('leaves out sections, fields and options the model no longer has', async () => {
    const doc = await create(PAGE, { title: 'Home', sections: [hero('One')] });
    const [first] = await versions(doc.documentId);
    await app.strapi.db.query(VERSION_UID).update({
      where: { id: first.id },
      data: {
        data: {
          ...first.data,
          sections: [
            { __component: 'blocks.removed', title: 'Old' },
            { ...hero('One'), tone: 'removed-option', oldField: 'x' },
          ],
        },
      },
    });

    const preview = await service('restore').preview(first.id);
    expect(preview.droppedSections).toEqual(['blocks.removed']);
    expect(preview.droppedInside.join(' ')).toContain('oldField');

    await service('restore').apply(first.id, null);
    const now = await page(doc.documentId);
    expect(now.sections).toHaveLength(1);
    expect(now.sections[0]).toMatchObject({ title: 'One', tone: null });
  });

  it('leaves the entries that point here alone', async () => {
    const [one, two] = [await create(AREA, { name: 'One' }), await create(AREA, { name: 'Two' })];
    const moved = await create(EXAM, { name: 'Moved', area: one.documentId });
    await app.strapi
      .documents(AREA)
      .update({ documentId: one.documentId, data: { name: 'One b' } });
    await settle();
    const version = (await versions(one.documentId)).at(-1);

    const later = await create(EXAM, { name: 'Later', area: one.documentId });
    await app.strapi
      .documents(EXAM)
      .update({ documentId: moved.documentId, data: { area: two.documentId } } as never);
    await settle();

    const preview = await service('restore').preview(version.id);
    expect(preview.managedElsewhere).toEqual(['exams']);
    await service('restore').apply(version.id, null);

    const areaOf = async (documentId: string) =>
      (
        (await app.strapi
          .documents(EXAM)
          .findOne({ documentId, populate: ['area'] } as never)) as any
      ).area?.documentId;
    expect(await areaOf(later.documentId)).toBe(one.documentId);
    expect(await areaOf(moved.documentId)).toBe(two.documentId);
  });

  it('never stores a password, and leaves the current one alone', async () => {
    const doc = await create(PAGE, {
      title: 'Home',
      key: 'hunter2hunter2',
      seo: { description: 'x', secret: 'hunter2hunter2' },
    });
    const [first] = await versions(doc.documentId);
    expect(first.data).not.toHaveProperty('key');
    expect(first.data.seo).not.toHaveProperty('secret');

    await save(doc.documentId, { key: 'another-password', title: 'Later' });
    const stored = async () =>
      (await app.strapi.db.query(PAGE).findOne({ where: { documentId: doc.documentId } })).key;
    const before = await stored();
    await service('restore').apply(first.id, null);
    expect(await stored()).toBe(before);
  });
});

describe('nothing is lost between versions', () => {
  it('keeps the state an entry had before it was first versioned', async () => {
    const doc = await create(PAGE, { title: 'Before Rewind' });
    await app.strapi.db.query(VERSION_UID).deleteMany({});

    await save(doc.documentId, { title: 'First edit' });

    expect((await versions(doc.documentId)).map((v) => [v.origin, v.data.title])).toEqual([
      ['baseline', 'Before Rewind'],
      ['update', 'First edit'],
    ]);
  });

  it('compares the edit after a restore with what was restored', async () => {
    const doc = await create(PAGE, { title: 'A' });
    const [first] = await versions(doc.documentId);
    await save(doc.documentId, { title: 'B' });
    await service('restore').apply(first.id, null);
    await settle();
    await save(doc.documentId, { title: 'C' });

    const last = (await versions(doc.documentId)).at(-1);
    const { changes } = await service('diff').between(last.id);
    expect(changes).toMatchObject([{ field: 'title', before: 'A', after: 'C' }]);
  });

  it('keeps every one of several quick saves', async () => {
    const doc = await create(PAGE, { title: '0' });
    for (const title of ['1', '2', '3']) {
      await app.strapi.documents(PAGE).update({ documentId: doc.documentId, data: { title } });
    }
    await settle();
    const titles = (await versions(doc.documentId)).map((v) => v.data.title);
    expect(new Set(titles)).toEqual(new Set(['0', '1', '2', '3']));
  });

  it('brings a deleted entry back under its own id', async () => {
    const doc = await create(PAGE, { title: 'Deleted by mistake', sections: [hero('One')] });
    await app.strapi.documents(PAGE).delete({ documentId: doc.documentId });
    await settle();

    const last = (await versions(doc.documentId)).at(-1);
    expect(last.origin).toBe('delete');
    expect(await service('deleted').list()).toMatchObject([{ id: last.id }]);

    await service('restore').apply(last.id, null);
    expect(await page(doc.documentId)).toMatchObject({
      title: 'Deleted by mistake',
      sections: [{ title: 'One' }],
    });
    expect(await service('deleted').list()).toEqual([]);
  });

  it('never thins away the only version of an old entry', async () => {
    const doc = await create(PAGE, { title: 'Untouched for years' });
    const [only] = await versions(doc.documentId);
    await service('retention').prune(new Date(Date.now() + 800 * 86_400_000));
    expect((await versions(doc.documentId)).map((v) => v.id)).toEqual([only.id]);
  });
});

describe('comparing sections', () => {
  const compare = async (from: unknown[], to: unknown[]) => {
    const doc = await create(PAGE, { title: 'Home', sections: from });
    await save(doc.documentId, { sections: to });
    const last = (await versions(doc.documentId)).at(-1);
    const { changes } = await service('diff').between(last.id);
    return changes[0]?.items ?? [];
  };

  it('names the one field that changed, whatever its type', async () => {
    const [a, b] = [await file('a.webp'), await file('b.webp')];
    const items = await compare(
      [hero('One', { image: a.id, buttons: [{ text: 'Go', url: '/old' }] }), hero('Two')],
      [
        hero('One', { image: b.id, visible: false, buttons: [{ text: 'Go', url: '/new' }] }),
        hero('Two'),
      ]
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'changed', name: 'Hero', title: 'One' });
    const by = Object.fromEntries(items[0].changes.map((c: any) => [c.field, c]));
    expect(by.visible).toMatchObject({ before: true, after: false });
    expect(by.image).toMatchObject({
      linked: [{ label: 'b.webp' }],
      unlinked: [{ label: 'a.webp' }],
    });
    expect(by.buttons.items[0].changes).toMatchObject([
      { field: 'url', before: '/old', after: '/new' },
    ]);
  });

  it('tells added, removed and moved sections apart', async () => {
    expect(
      await compare([hero('A'), hero('B')], [hero('A'), hero('New'), hero('B')])
    ).toMatchObject([{ kind: 'added', title: 'New' }]);
    expect(await compare([hero('A'), hero('B'), hero('C')], [hero('A'), hero('C')])).toMatchObject([
      { kind: 'removed', title: 'B' },
    ]);
    expect(
      await compare([hero('A'), hero('B'), hero('C')], [hero('C'), hero('A'), hero('B')])
    ).toMatchObject([{ kind: 'moved', title: 'C' }]);
  });
});
