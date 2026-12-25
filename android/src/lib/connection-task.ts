// @policy-pep
interface NativeConnectionTask { setRequired(required: boolean): void }

const owners = new Set<object>();

// A receiver and its control socket may end in either order.
export function setConnectionTaskRequired(owner: object, required: boolean) {
const task = (globalThis as typeof globalThis & { ZTermConnectionTask?: NativeConnectionTask }).ZTermConnectionTask;
if ((!task)) return;
{
  const before = owners.size;
  if ((required)) { owners.add(owner); } else { owners.delete(owner); }
  if ((Boolean(before) !== Boolean(owners.size))) { task.setRequired(owners.size > 0); }
}
}
