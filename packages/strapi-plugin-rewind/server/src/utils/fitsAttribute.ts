const TEXT = ['string', 'text', 'richtext', 'email', 'uid'];
const NUMBER = ['integer', 'float', 'decimal'];
const DATE = ['date', 'time', 'datetime', 'timestamp'];

/**
 * Whether a stored value can still go into a field.
 *
 * Judged by the value and not by comparing the old type with the new one: text
 * that became long text still fits, and an option taken off a list does not,
 * though its field never changed type.
 */
export const fitsAttribute = (
  attribute: { type?: string; enum?: string[] },
  value: unknown
): boolean => {
  if (value === null || value === undefined) return true;
  const type = attribute.type ?? '';
  if (type === 'enumeration') return Boolean(attribute.enum?.includes(value as string));
  if (TEXT.includes(type)) return typeof value === 'string';
  if (NUMBER.includes(type)) return typeof value === 'number' && Number.isFinite(value);
  // Kept as text, because JavaScript cannot hold every one of them exactly.
  if (type === 'biginteger') return ['string', 'number'].includes(typeof value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (DATE.includes(type)) return typeof value === 'string' || value instanceof Date;
  if (type === 'blocks') return Array.isArray(value);
  // JSON and custom fields take anything; their own validation has the last word.
  return true;
};
