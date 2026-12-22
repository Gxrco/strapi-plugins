import type { Core } from '@strapi/strapi';

import {
  FIELDS_TO_IGNORE,
  isManagedElsewhere,
  isMorphRelation,
  LABEL_KEY,
  MEDIA_UID,
} from './serializer';
import type { RelationRef } from './serializer';
import { VERSION_UID } from './snapshot';
import { fitsAttribute } from '../utils/fitsAttribute';
import { runAsRestore } from '../utils/captureContext';

export interface RestorePreview {
  /** Fields that will be written back. */
  fieldsToRestore: string[];
  /** In the model but not in the version - left exactly as they are. */
  fieldsKeptAsIs: string[];
  /** In the version but no longer in the model - skipped. */
  fieldsDropped: string[];
  /** Not localised, so restoring them changes every locale at once. */
  crossLocaleFields: string[];
  /** Polymorphic relations, which this version of the plugin does not carry. */
  unsupportedFields: string[];
  /** Relation targets that no longer exist. */
  brokenRelations: RelationRef[];
  /** Media that has since been deleted. */
  missingMedia: RelationRef[];
  /** Locales affected by the cross-locale fields above. */
  affectedLocales: string[];
  /** Links edited from the other entry, which a restore does not touch. */
  managedElsewhere: string[];
  /** Sections whose component is gone from the model or from the field. */
  droppedSections: string[];
  /** What is left out inside a section or component, as a readable path. */
  droppedInside: string[];
  /** The entry was deleted, so a restore creates it again. */
  recreates: boolean;
}

/** A preview and the data it describes, so that both come from one look. */
interface Plan {
  version: any;
  preview: RestorePreview;
  data: Record<string, unknown>;
  warnings: string[];
}

type Attribute = Record<string, any>;

/**
 * The targets a restore had to leave out, named where the version knows them.
 *
 * The whole reason for recording a name at snapshot time is this sentence: by
 * the time it is written the target is gone, so its id can no longer be turned
 * into anything an editor recognises. Versions taken before names were recorded
 * fall back to a count.
 */
const describeLost = (refs: RelationRef[]): string => {
  const named = refs.map((ref) => ref.label).filter(Boolean) as string[];
  if (named.length === 0) return `${refs.length} target(s)`;

  const unnamed = refs.length - named.length;
  return unnamed ? `${named.join(', ')} and ${unnamed} more` : named.join(', ');
};

const restore = ({ strapi }: { strapi: Core.Strapi }) => {
  const model = (uid: string) =>
    strapi.getModel(uid as never) as unknown as {
      attributes: Record<string, Attribute>;
    };

  const loadVersion = async (versionId: number) => {
    const version = await strapi.db.query(VERSION_UID).findOne({ where: { id: versionId } });

    if (!version) {
      throw new Error(`No version with id ${versionId}`);
    }
    return version;
  };

  /** A field is per-locale only if i18n says so; everything else is shared. */
  const isFieldLocalized = (attribute: Attribute): boolean =>
    attribute?.pluginOptions?.i18n?.localized === true;

  /**
   * Whether the content type has localisation turned on at all.
   *
   * On a content type with a single locale every field is trivially "not
   * localised", and warning that a restore will change every locale - of which
   * there is one, the one being restored - is noise that teaches editors to
   * dismiss the dialog without reading it.
   */
  const isContentTypeLocalized = (uid: string): boolean =>
    (strapi.contentTypes[uid] as any)?.pluginOptions?.i18n?.localized === true;

  const targetExists = async (ref: RelationRef): Promise<boolean> => {
    if (ref.targetUid === 'plugin::upload.file') {
      const file = await strapi.db.query('plugin::upload.file').findOne({ where: { id: ref.id } });
      return Boolean(file);
    }

    if (!ref.documentId || !strapi.contentTypes[ref.targetUid as never]) return false;
    const target = await strapi.db.query(ref.targetUid).findOne({
      where: {
        documentId: ref.documentId,
        ...(ref.locale ? { locale: ref.locale } : {}),
      },
    });
    return Boolean(target);
  };

  /** Remembers the answers: a page can use one image in every section. */
  const createExists = () => {
    const known = new Map<string, Promise<boolean>>();
    return (ref: RelationRef): Promise<boolean> => {
      const key = `${ref.targetUid}:${ref.documentId ?? ref.id}:${ref.locale ?? ''}`;
      if (!known.has(key)) known.set(key, targetExists(ref));
      return known.get(key)!;
    };
  };

  /**
   * Fits the content of a component or dynamic zone to the model of today.
   *
   * Strapi refuses a whole save over one image that was deleted or one section
   * type that no longer exists, which would make a version useless exactly when
   * it is old enough to matter. So what cannot come back is left out, and named.
   */
  const createFitter = (
    preview: RestorePreview,
    exists: (ref: RelationRef) => Promise<boolean>
  ) => {
    const componentName = (uid: string): string =>
      (strapi.components as any)[uid]?.info?.displayName ?? uid;

    const link = async (attribute: Attribute, value: unknown) => {
      const isMedia = attribute.type === 'media';
      const targetUid: string = isMedia ? MEDIA_UID : attribute.target;
      const entries = (Array.isArray(value) ? value : [value]).filter(Boolean) as any[];

      const kept: unknown[] = [];
      for (const entry of entries) {
        const label = entry[LABEL_KEY] as string | undefined;
        const ref: RelationRef = {
          ...(isMedia
            ? { id: entry.id }
            : { documentId: entry.documentId, locale: entry.locale ?? null }),
          targetUid,
          ...(label ? { label } : {}),
        };
        if (await exists(ref)) kept.push(isMedia ? ref.id : ref.documentId);
        else (isMedia ? preview.missingMedia : preview.brokenRelations).push(ref);
      }
      const takesMany = isMedia ? attribute.multiple : /ToMany$/.test(attribute.relation);
      return takesMany ? kept : (kept[0] ?? null);
    };

    const component = async (uid: string, entry: any, path: string) => {
      const attributes = model(uid).attributes;
      const result: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(entry ?? {})) {
        if (name === 'id' || name === '__component') continue;
        const attribute = attributes[name];
        if (!attribute) {
          if (value != null) preview.droppedInside.push(`${path} › ${name}`);
          continue;
        }
        if (isMorphRelation(attribute) || isManagedElsewhere(attribute)) continue;
        if (attribute.type === 'password') continue;
        result[name] = await fit(attribute, value, `${path} › ${name}`);
      }
      return result;
    };

    const fit = async (attribute: Attribute, value: unknown, path: string): Promise<unknown> => {
      if (value == null) return value;
      if (attribute.type === 'relation' || attribute.type === 'media')
        return link(attribute, value);

      if (attribute.type === 'component') {
        const entries = (Array.isArray(value) ? value : [value]).filter(
          (entry) => entry && typeof entry === 'object'
        );
        const fitted = [];
        for (const entry of attribute.repeatable ? entries : entries.slice(0, 1)) {
          fitted.push(await component(attribute.component, entry, path));
        }
        return attribute.repeatable ? fitted : (fitted[0] ?? null);
      }

      if (attribute.type === 'dynamiczone') {
        const fitted = [];
        for (const section of Array.isArray(value) ? (value as any[]) : []) {
          const uid = section?.__component as string;
          if (!attribute.components?.includes(uid) || !(strapi.components as any)[uid]) {
            preview.droppedSections.push(componentName(uid));
            continue;
          }
          fitted.push({ __component: uid, ...(await component(uid, section, componentName(uid))) });
        }
        return fitted;
      }

      if (fitsAttribute(attribute, value)) return value;
      preview.droppedInside.push(path);
      return null;
    };

    return fit;
  };

  const planFor = async (versionId: number): Promise<Plan> => {
    const version = await loadVersion(versionId);
    const uid: string = version.contentType;
    if (!strapi.contentTypes[uid as never]) {
      throw new Error(`The content type ${uid} no longer exists.`);
    }
    const attributes = model(uid).attributes;

    const versionSchema = (version.schemaSnapshot?.attributes ?? {}) as Record<string, Attribute>;
    const versionData = (version.data ?? {}) as Record<string, unknown>;
    const versionRelations = (version.relations ?? {}) as Record<string, RelationRef[]>;

    const liveFields = Object.keys(attributes).filter((name) => !FIELDS_TO_IGNORE.includes(name));
    const versionFields = Object.keys(versionSchema);
    const isLink = (attribute?: Attribute) =>
      attribute?.type === 'relation' || attribute?.type === 'media';
    const isNested = (attribute?: Attribute) =>
      attribute?.type === 'component' || attribute?.type === 'dynamiczone';

    // The name alone is not enough: a field that was text and is now a section
    // would be handed a value Strapi refuses, and the whole restore with it.
    const stillFits = (name: string): boolean => {
      const [then, now] = [versionSchema[name], attributes[name]];
      if (!now) return false;
      if (isLink(then) || isLink(now)) {
        return then.type === now.type && (then.target ?? null) === (now.target ?? null);
      }
      if (isNested(then) || isNested(now)) return then.type === now.type;
      return versionData[name] == null || fitsAttribute(now, versionData[name]);
    };

    const present = versionFields.filter((name) => liveFields.includes(name));
    const unsupportedFields = present.filter((name) => isMorphRelation(attributes[name]));
    const managedElsewhere = present.filter((name) => isManagedElsewhere(attributes[name]));
    const hidden = present.filter((name) => attributes[name].type === 'password');
    const restorable = present.filter(
      (name) => ![...unsupportedFields, ...managedElsewhere, ...hidden].includes(name)
    );
    const fieldsToRestore = restorable.filter(stillFits);

    const crossLocaleFields = isContentTypeLocalized(uid)
      ? fieldsToRestore.filter((name) => !isFieldLocalized(attributes[name]))
      : [];
    const locales: { code: string }[] = crossLocaleFields.length
      ? await strapi.plugin('i18n')?.service('locales').find()
      : [];

    const preview: RestorePreview = {
      fieldsToRestore: fieldsToRestore.filter((name) => name in versionData),
      // Rule: a field added since this version keeps whatever it holds now.
      // Strapi's own restore nulls these, which loses data silently.
      fieldsKeptAsIs: liveFields.filter((name) => !versionFields.includes(name)),
      fieldsDropped: [
        ...versionFields.filter((name) => !liveFields.includes(name)),
        ...restorable.filter((name) => !stillFits(name)),
      ],
      crossLocaleFields,
      unsupportedFields,
      managedElsewhere,
      brokenRelations: [],
      missingMedia: [],
      droppedSections: [],
      droppedInside: [],
      affectedLocales: locales.map((locale) => locale.code),
      recreates: !(await strapi.db
        .query(uid)
        .findOne({ where: { documentId: version.relatedDocumentId } })),
    };

    const warnings: string[] = [];
    const exists = createExists();
    const fit = createFitter(preview, exists);

    const data: Record<string, unknown> = {};
    for (const name of preview.fieldsToRestore) {
      data[name] = isNested(attributes[name])
        ? await fit(attributes[name], versionData[name], name)
        : versionData[name];
    }
    const nestedLosses = [...preview.brokenRelations, ...preview.missingMedia];
    if (nestedLosses.length) {
      warnings.push(`${describeLost(nestedLosses)} used inside no longer exist and were skipped.`);
    }

    for (const [name, refs] of Object.entries(versionRelations)) {
      if (!fieldsToRestore.includes(name)) continue;

      const survivors: RelationRef[] = [];
      const lost: RelationRef[] = [];
      for (const ref of refs) ((await exists(ref)) ? survivors : lost).push(ref);
      for (const ref of lost) {
        (ref.targetUid === MEDIA_UID ? preview.missingMedia : preview.brokenRelations).push(ref);
      }
      if (lost.length) {
        warnings.push(`${describeLost(lost)} of "${name}" no longer exist and were skipped.`);
      }
      data[name] = survivors.map((ref) => (ref.targetUid === MEDIA_UID ? ref.id : ref.documentId));
    }

    if (preview.fieldsDropped.length) {
      warnings.push(
        `Skipped ${preview.fieldsDropped.length} field(s) no longer in the model: ${preview.fieldsDropped.join(', ')}.`
      );
    }
    if (preview.droppedSections.length) {
      warnings.push(
        `Skipped section(s) that no longer exist: ${preview.droppedSections.join(', ')}.`
      );
    }
    if (preview.droppedInside.length) {
      warnings.push(`Skipped inside sections: ${preview.droppedInside.join(', ')}.`);
    }
    if (preview.crossLocaleFields.length) {
      warnings.push(
        `${preview.crossLocaleFields.join(', ')} are not localised, so they changed in every locale.`
      );
    }
    return { version, preview, data, warnings };
  };

  return {
    /**
     * What restoring this version would actually do.
     *
     * A separate call, and the UI shows it before asking for confirmation.
     * Restore without a preview of the consequences is a trap rather than a
     * tool - `crossLocaleFields` in particular, where restoring the Polish
     * version of a document quietly rewrites a field in every other language.
     */
    async preview(versionId: number): Promise<RestorePreview> {
      return (await planFor(versionId)).preview;
    },

    /**
     * Writes the version back, to the draft only.
     *
     * The document lands in "modified" and publishing stays a deliberate act -
     * restoring must never change what the public sees on its own. An entry
     * that was deleted is created again under its old id, so whatever stored
     * that id finds it.
     */
    async apply(
      versionId: number,
      userId: number | null
    ): Promise<{ documentId: string; warnings: string[] }> {
      const { version, preview, data, warnings } = await planFor(versionId);
      const uid: string = version.contentType;
      const documentId: string = version.relatedDocumentId;
      const locale = version.locale ?? undefined;

      if (preview.recreates) {
        const isSingle = (strapi.contentTypes[uid as never] as any).kind === 'singleType';
        if (isSingle && (await strapi.db.query(uid).count({})) > 0) {
          throw new Error('This entry was replaced by a new one. Delete that one first.');
        }
        await runAsRestore(async () => {
          await strapi
            .documents(uid as never)
            .create({ locale, status: 'draft', data: { ...data, documentId } } as never);
        });
        return { documentId, warnings };
      }

      // Everything is reversible: the state being replaced becomes a version of
      // its own before anything is written.
      await strapi.plugin('rewind').service('snapshot').capture(
        {
          uid,
          relatedDocumentId: documentId,
          locale: version.locale,
          origin: 'restore',
          before: null,
        },
        userId
      );

      // The write restore performs is itself a document-service write. Without
      // this it would be captured as an ordinary edit, on top of the version
      // just taken of the pre-restore state.
      const result = await runAsRestore(async () =>
        strapi.documents(uid as never).update({
          documentId,
          locale,
          // Explicit, though update() forces draft anyway: passing 'published'
          // here would publish, and that must never happen by accident.
          status: 'draft',
          data,
        } as never)
      );
      // Strapi answers null, not an error, when there was nothing to write to.
      if (!result) throw new Error('The entry no longer exists, so nothing was restored.');

      return { documentId, warnings };
    },
  };
};

export default restore;
