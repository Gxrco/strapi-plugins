import type { Core } from '@strapi/strapi';

/**
 * What the Content Manager calls each field of a type or component.
 *
 * Editors never see "ctaUrl" if somebody labelled it "Button link", so a
 * comparison that said "ctaUrl" would be about a field they do not know. Asked
 * for on every comparison: labels can be changed while the server runs.
 */
export const createFieldLabels =
  (strapi: Core.Strapi) =>
  async (uid: string): Promise<Record<string, string>> => {
    try {
      const isComponent = Boolean((strapi.components as any)[uid]);
      const configuration = await strapi
        .plugin('content-manager')
        .service(isComponent ? 'components' : 'content-types')
        .findConfiguration(strapi.getModel(uid as never));

      return Object.fromEntries(
        Object.entries((configuration?.metadatas ?? {}) as Record<string, any>)
          .map(([field, metadata]) => [field, metadata?.edit?.label])
          .filter(([field, label]) => label && label !== field)
      );
    } catch {
      // Gone from the model, or never configured: the name of the field will do.
      return {};
    }
  };
