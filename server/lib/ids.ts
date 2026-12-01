import crypto from 'node:crypto';

export function stableId(value: string) {
  return crypto.createHash('sha1').update(value).digest('hex').slice(0, 16);
}

export function slugId(value: string) {
  return stableId(value.toLocaleLowerCase().normalize('NFKC'));
}
