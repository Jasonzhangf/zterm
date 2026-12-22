// @policy-table
export const EXTERNAL_STORAGE_ROOT = '/storage/emulated/0';

export function normalizeLocalDisplayPath(path: string) {
const trimmed = path.trim();
return (!trimmed || trimmed === '/') ? (() => {
    return EXTERNAL_STORAGE_ROOT;
  })() : (trimmed === EXTERNAL_STORAGE_ROOT) ? (() => {
    return EXTERNAL_STORAGE_ROOT;
  })() : (trimmed.startsWith(`${EXTERNAL_STORAGE_ROOT}/`)) ? (() => {
    return trimmed.replace(/\/+$/, '');
  })() : (trimmed.startsWith('/')) ? (() => {
    return `${EXTERNAL_STORAGE_ROOT}/${trimmed.replace(/^\/+/, '')}`.replace(
      /\/+$/,
      '',
    );
  })() : (() => {
return `${EXTERNAL_STORAGE_ROOT}/${trimmed}`.replace(/\/+$/, '');
})();
}

export function joinLocalDisplayPath(parentPath: string, childName: string) {
const normalizedParent = normalizeLocalDisplayPath(parentPath);
return (normalizedParent === EXTERNAL_STORAGE_ROOT) ? (() => {
    return `${EXTERNAL_STORAGE_ROOT}/${childName}`;
  })() : (() => {
return `${normalizedParent}/${childName}`;
})();
}
