import { useIntl } from 'react-intl';

import en from './translations/en.json';
import { PLUGIN_ID } from './pluginId';

type Messages = typeof en;
type Key<K = keyof Messages> = K extends `rewind.${infer Name}` ? Name : never;

export type Translate = (key: Key, values?: Record<string, string | number>) => string;

/**
 * Every text of the panel, in the language of the person reading it.
 *
 * English doubles as the default, so a language that lacks a text shows it in
 * English rather than showing its key.
 */
export const useText = (): Translate => {
  const { formatMessage } = useIntl();
  return (key, values) => {
    const id = `${PLUGIN_ID}.${key}` as keyof Messages;
    return String(formatMessage({ id, defaultMessage: en[id] }, values));
  };
};

export const useFormatWhen = (): ((iso: string) => string) => {
  const text = useText();
  const { locale } = useIntl();
  return (iso) => {
    const date = new Date(iso);
    const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
    if (minutes < 1) return text('time.now');
    if (minutes < 60) return text('time.minutes', { count: minutes });
    if (minutes < 60 * 24) return text('time.hours', { count: Math.round(minutes / 60) });
    return date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  };
};
