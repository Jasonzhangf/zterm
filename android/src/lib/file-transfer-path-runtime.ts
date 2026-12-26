export const EXTERNAL_STORAGE_ROOT = '/storage/emulated/0';

export function normalizeLocalDisplayPath(path: string) {
const trimmed = path.trim();
return (!trimmed || trimmed === '/') ? (EXTERNAL_STORAGE_ROOT) : (trimmed === EXTERNAL_STORAGE_ROOT) ? (EXTERNAL_STORAGE_ROOT) : (trimmed.startsWith(`${EXTERNAL_STORAGE_ROOT}/`)) ? (trimmed.replace(/\/+$/, '')) : (trimmed.startsWith('/')) ? (`${EXTERNAL_STORAGE_ROOT}/${trimmed.replace(/^\/+/, '')}`.replace(
      /\/+$/,
      '',
    )) : (`${EXTERNAL_STORAGE_ROOT}/${trimmed}`.replace(/\/+$/, ''));
}

export function joinLocalDisplayPath(parentPath: string, childName: string) {
const normalizedParent = normalizeLocalDisplayPath(parentPath);
return (normalizedParent === EXTERNAL_STORAGE_ROOT) ? (`${EXTERNAL_STORAGE_ROOT}/${childName}`) : (`${normalizedParent}/${childName}`);
}
